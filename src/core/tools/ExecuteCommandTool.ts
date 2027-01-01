import fs from "fs/promises"
import * as path from "path"
import * as vscode from "vscode"

import delay from "delay"

import { CommandExecutionStatus, DEFAULT_TERMINAL_OUTPUT_CHARACTER_LIMIT } from "@roo-code/types"
import { TelemetryService } from "@roo-code/telemetry"

import { Task } from "../task/Task"
import { ClineProvider } from "../webview/ClineProvider" // kilocode_change: command status registry

import { ToolUse, ToolResponse } from "../../shared/tools"
import { formatResponse } from "../prompts/responses"
import { unescapeHtmlEntities } from "../../utils/text-normalization"
import { ExitCodeDetails, RooTerminalCallbacks, RooTerminalProcess } from "../../integrations/terminal/types"
import { TerminalRegistry } from "../../integrations/terminal/TerminalRegistry"
import { Terminal } from "../../integrations/terminal/Terminal"
import { MAX_TERMINAL_BUFFER_CHARS, appendBoundedBuffer } from "../../integrations/terminal/BaseTerminalProcess" // kilocode_change: bounded live output
import { Package } from "../../shared/package"
import { t } from "../../i18n"
import { BaseTool, ToolCallbacks } from "./BaseTool"
import {
	countCommandPhysicalLines,
	getExecuteCommandPhysicalLineLimitError,
	isExecuteCommandOverPhysicalLineLimit,
} from "./helpers/commandPhysicalLines" // kilocode_change: hard 2-line command guard
// kilocode_change start: bounded input preflight, not a timeout for actual work.
import { getCommandInputError, getCommandSyntaxError } from "./helpers/commandPreflight"
import { getShell } from "../../utils/shell"
import { parseDetachedPid } from "./parseDetachedPid"
import { stripShellControlCodes } from "../kilocode/agent-manager/ShellOutput"
// kilocode_change end

const COMMAND_OUTPUT_PERSISTENCE_TIMEOUT_MS = 2_000 // kilocode_change

class ShellIntegrationError extends Error {}

interface ExecuteCommandParams {
	command: string
	cwd?: string
	purpose?: string
}

export class ExecuteCommandTool extends BaseTool<"execute_command"> {
	readonly name = "execute_command" as const

	parseLegacy(params: Partial<Record<string, string>>): ExecuteCommandParams {
		return {
			command: params.command || "",
			...(params.cwd !== undefined ? { cwd: params.cwd } : {}),
			...(params.purpose !== undefined ? { purpose: params.purpose } : {}),
		}
	}

	async execute(params: ExecuteCommandParams, task: Task, callbacks: ToolCallbacks): Promise<void> {
		const { command: rawCommand, cwd: customCwd, purpose } = params // kilocode_change
		const { handleError, pushToolResult, askApproval, removeClosingTag, toolProtocol } = callbacks

		try {
			if (!rawCommand) {
				task.consecutiveMistakeCount++
				task.recordToolError("execute_command")
				pushToolResult(await task.sayAndCreateMissingParamError("execute_command", "command"))
				return
			}

			// kilocode_change start: decode legacy entities only; validate exactly what will execute.
			const command = toolProtocol === "native" ? rawCommand : unescapeHtmlEntities(rawCommand)
			const inputError =
				getCommandInputError(command) ??
				(isExecuteCommandOverPhysicalLineLimit(command)
					? getExecuteCommandPhysicalLineLimitError(countCommandPhysicalLines(command))
					: undefined)
			if (inputError) {
				task.consecutiveMistakeCount++
				task.recordToolError("execute_command")
				pushToolResult(formatResponse.toolError(inputError, toolProtocol))
				return
			}
			// kilocode_change end

			const ignoredFileAttemptedToAccess = task.rooIgnoreController?.validateCommand(command)

			if (ignoredFileAttemptedToAccess) {
				await task.say("rooignore_error", ignoredFileAttemptedToAccess)
				pushToolResult(formatResponse.rooIgnoreError(ignoredFileAttemptedToAccess, toolProtocol))
				return
			}

			// kilocode_change start: syntax checker never executes the command or starts a terminal.
			const syntaxError = await getCommandSyntaxError(command, getShell())
			if (syntaxError) {
				task.consecutiveMistakeCount++
				task.recordToolError("execute_command")
				pushToolResult(formatResponse.toolError(syntaxError, toolProtocol))
				return
			}
			task.consecutiveMistakeCount = 0
			const unescapedCommand = command
			const purposeText = typeof purpose === "string" ? purpose.trim() : ""
			const workingDirForGate = customCwd
				? path.isAbsolute(customCwd)
					? customCwd
					: path.resolve(task.cwd, customCwd)
				: task.cwd
			if (!purposeText && (await commandImpliesBackgroundWithoutPurpose(unescapedCommand, workingDirForGate))) {
				task.consecutiveMistakeCount++
				task.recordToolError("execute_command")
				pushToolResult(
					formatResponse.toolError(
						"execute_command rejected: a background command that prints pid= must set a non-empty purpose so it stays on the left-rail Background Commands list.",
						toolProtocol,
					),
				)
				return
			}
			const didApprove = await askApproval("command", unescapedCommand)
			// kilocode_change end

			if (!didApprove) {
				return
			}

			const executionId = task.lastMessageTs?.toString() ?? Date.now().toString()
			const provider = await task.providerRef.deref()
			const providerState = await provider?.getState()

			const {
				terminalOutputLineLimit = 500,
				terminalOutputCharacterLimit = DEFAULT_TERMINAL_OUTPUT_CHARACTER_LIMIT,
				terminalShellIntegrationDisabled = false, // kilocode_change: match product/runtime default
			} = providerState ?? {}

			// Get command execution timeout from VSCode configuration (in seconds)
			const commandExecutionTimeoutSeconds = vscode.workspace
				.getConfiguration(Package.name)
				.get<number>("commandExecutionTimeout", 0)

			// Get command timeout allowlist from VSCode configuration
			const commandTimeoutAllowlist = vscode.workspace
				.getConfiguration(Package.name)
				.get<string[]>("commandTimeoutAllowlist", [])

			// Check if command matches any prefix in the allowlist
			const isCommandAllowlisted = commandTimeoutAllowlist.some((prefix) =>
				unescapedCommand.startsWith(prefix.trim()),
			)

			// Convert seconds to milliseconds for internal use, but skip timeout if command is allowlisted
			const commandExecutionTimeout = isCommandAllowlisted ? 0 : commandExecutionTimeoutSeconds * 1000

			const options: ExecuteCommandOptions = {
				executionId,
				command: unescapedCommand,
				purpose: typeof purpose === "string" ? purpose.trim() || undefined : undefined,
				customCwd,
				terminalShellIntegrationDisabled,
				terminalOutputLineLimit,
				terminalOutputCharacterLimit,
				commandExecutionTimeout,
			}

			try {
				const [rejected, result] = await executeCommandInTerminal(task, options)

				if (rejected) {
					task.didRejectTool = true
				}

				pushToolResult(result)
			} catch (error: unknown) {
				// kilocode_change start: a broken integrated terminal (633;A
				// handshake stall, default profile exit 1) must not veto the
				// command. Retry through the child-process executor so the
				// model still receives output and an exit code.
				console.warn(
					`[ExecuteCommandTool] Integrated terminal failed; retrying through child-process execution: ${
						error instanceof Error ? error.message : String(error)
					}`,
				)
				postCommandStatusToWebview(provider, {
					executionId,
					status: "fallback",
					taskId: task.taskId,
					command: unescapedCommand,
				})
				await task.say("shell_integration_warning")

				const [rejected, result] = await executeCommandInTerminal(task, {
					...options,
					terminalShellIntegrationDisabled: true,
				})

				if (rejected) {
					task.didRejectTool = true
				}

				pushToolResult(result)
				// kilocode_change end
			}

			return
		} catch (error) {
			await handleError("executing command", error as Error)
			return
		}
	}

	override async handlePartial(task: Task, block: ToolUse<"execute_command">): Promise<void> {
		const command = block.params.command
		// kilocode_change start: never open approval UI for over-limit streaming commands
		if (getCommandInputError(command) || isExecuteCommandOverPhysicalLineLimit(command)) {
			return
		}
		const purposeText =
			typeof block.params.purpose === "string"
				? block.params.purpose.trim()
				: typeof block.nativeArgs?.purpose === "string"
					? block.nativeArgs.purpose.trim()
					: ""
		if (
			command &&
			!purposeText &&
			(looksLikePossibleBackgroundPrefix(command) ||
				(await commandImpliesBackgroundWithoutPurpose(command, task.cwd)))
		) {
			return
		}
		// kilocode_change end
		await task
			.ask("command", this.removeClosingTag("command", command, block.partial), block.partial)
			.catch(() => {})
	}
}

// kilocode_change start: single choke point for commandExecutionStatus events.
// Posts to the webview AND mirrors the live/terminal state into the provider's
// per-task registry so focusTask can restore Continue/Terminate controls after
// the user switches conversations and back (transient events are otherwise lost
// to the task-switch reset with no replay source).

function resolveCommandStatusProvider(provider: (ClineProvider | undefined) | null): ClineProvider | undefined {
	if (provider) {
		return provider
	}
	return ClineProvider.getVisibleInstance()
}

function postCommandStatusToWebview(
	provider: (ClineProvider | undefined) | null,
	status: CommandExecutionStatus,
	detachedPid?: number,
): void {
	const target = resolveCommandStatusProvider(provider)
	target?.postMessageToWebview({ type: "commandExecutionStatus", text: JSON.stringify(status) })
	const statusPid = "pid" in status && typeof status.pid === "number" ? status.pid : undefined
	// Never attach a pid to `exited`. That value is the parent/shell pid;
	// filling it makes the rail delete a still-running daemon after 5s.
	const trackPid = status.status === "exited" ? undefined : (detachedPid ?? statusPid)
	const purpose = "purpose" in status && typeof status.purpose === "string" ? status.purpose : undefined
	target?.trackCommandExecutionStatus?.(
		status.taskId,
		status.executionId,
		status.status,
		"command" in status ? status.command : undefined,
		trackPid,
		purpose,
	)
}

function backgroundRowMissingFromRail(
	provider: (ClineProvider | undefined) | null,
	executionId: string,
	pid: number,
): boolean {
	const target = resolveCommandStatusProvider(provider)
	const rows = target?.getActiveCommands?.() ?? []
	return !rows.some(
		(row) =>
			row.executionId === executionId &&
			row.status === "backgrounded" &&
			row.pid === pid &&
			Boolean(row.purpose?.trim()),
	)
}

const BACKGROUND_INTENT_RE =
	/\bself_wake\.py\s+(?:start|daemon)\b|python3?\s+"\$[^"]+"\s+(?:start|daemon)\b|\bsetsid\b|\bnohup\b|echo\s+["']?pid=\$!/

function looksLikeBackgroundIntent(text: string): boolean {
	return BACKGROUND_INTENT_RE.test(text)
}

function looksLikePossibleBackgroundPrefix(command: string): boolean {
	const trimmed = command.trim()
	if (!trimmed) {
		return false
	}
	if (looksLikeBackgroundIntent(trimmed)) {
		return true
	}
	return /^(?:setsid|nohup)(?:\s|$)/.test(trimmed)
}

async function commandImpliesBackgroundWithoutPurpose(command: string, workingDir: string): Promise<boolean> {
	if (looksLikeBackgroundIntent(command)) {
		return true
	}
	const scriptMatch = command.match(/(?:^|[;&|]\s*)(?:bash|sh|dash|zsh|ksh)\s+((?:\.\/)?\S+\.sh)\b/)
	if (!scriptMatch?.[1]) {
		return false
	}
	const scriptPath = path.isAbsolute(scriptMatch[1]) ? scriptMatch[1] : path.resolve(workingDir, scriptMatch[1])
	try {
		const body = await fs.readFile(scriptPath, "utf8")
		return looksLikeBackgroundIntent(body.slice(0, 32_768))
	} catch {
		return false
	}
}
// kilocode_change end

export type ExecuteCommandOptions = {
	executionId: string
	command: string
	purpose?: string
	customCwd?: string
	terminalShellIntegrationDisabled?: boolean
	terminalOutputLineLimit?: number
	terminalOutputCharacterLimit?: number
	commandExecutionTimeout?: number
}

export async function executeCommandInTerminal(
	task: Task,
	{
		executionId,
		command,
		purpose,
		customCwd,
		terminalShellIntegrationDisabled = false, // kilocode_change: match product/runtime default
		terminalOutputLineLimit = 500,
		terminalOutputCharacterLimit = DEFAULT_TERMINAL_OUTPUT_CHARACTER_LIMIT,
		commandExecutionTimeout = 0,
	}: ExecuteCommandOptions,
): Promise<[boolean, ToolResponse]> {
	// Convert milliseconds back to seconds for display purposes.
	const commandExecutionTimeoutSeconds = commandExecutionTimeout / 1000
	let workingDir: string

	if (!customCwd) {
		workingDir = task.cwd
	} else if (path.isAbsolute(customCwd)) {
		workingDir = customCwd
	} else {
		workingDir = path.resolve(task.cwd, customCwd)
	}

	try {
		await fs.access(workingDir)
	} catch (error) {
		return [false, `Working directory '${workingDir}' does not exist.`]
	}

	if (!purpose?.trim() && (await commandImpliesBackgroundWithoutPurpose(command, workingDir))) {
		return [
			false,
			"execute_command rejected: a background command that prints pid= must set a non-empty purpose so it stays on the left-rail Background Commands list.",
		]
	}

	let message: { text?: string; images?: string[] } | undefined
	let runInBackground = false
	let completed = false
	let commandOutputAskSettled = false
	let finalStatusPosted = false
	let skipPidlessExited = false
	let startedPid: number | undefined
	let result: string = ""
	let exitDetails: ExitCodeDetails | undefined
	let shellIntegrationError: string | undefined
	let hasAskedForCommandOutput = false
	let finalCommandOutputPersisted: Promise<undefined> | undefined
	let resolveShellExecutionSettled: (() => void) | undefined
	let resolveProcessCompleted: (() => void) | undefined
	const shellExecutionSettled = new Promise<void>((resolve) => {
		resolveShellExecutionSettled = resolve
	})
	const processCompleted = new Promise<void>((resolve) => {
		resolveProcessCompleted = resolve
	})

	// Commands must always use the VS Code integrated terminal. The former
	// Execa branch silently changed the shell, environment, working directory,
	// and visible terminal state when this preference was enabled. Child-process
	// fallback still runs inside that terminal (echo pty) when integration is
	// disabled or the 633;A handshake stalls.
	const terminalProvider = "vscode"
	const provider = await task.providerRef.deref()

	// kilocode_change: honor the per-command fallback flag. ClineProvider also
	// writes the static from persisted state, but a retry after an integrated
	// terminal failure must skip the 633;A wait even when that state is false.
	Terminal.setShellIntegrationDisabled(terminalShellIntegrationDisabled)

	let accumulatedOutput = ""
	// kilocode_change: live-output ring cap + postMessage throttle. Before this,
	// every onLine tick (>=100ms) ran a full O(n) compress pass over an unbounded
	// accumulatedOutput and posted the result to the webview; a multi-gigabyte
	// training log froze the extension host and grayed out the webview.
	let accumulatedDroppedChars = 0
	let lastOutputPostMs = 0
	const liveOutputTombstone = () =>
		accumulatedDroppedChars > 0
			? `[... ${accumulatedDroppedChars} older characters dropped by the live output ring buffer ...]\n`
			: ""
	const callbacks: RooTerminalCallbacks = {
		onLine: async (lines: string, process: RooTerminalProcess) => {
			const nextAccumulatedLength = accumulatedOutput.length + lines.length
			if (nextAccumulatedLength > MAX_TERMINAL_BUFFER_CHARS) {
				accumulatedDroppedChars += nextAccumulatedLength - MAX_TERMINAL_BUFFER_CHARS
			}
			accumulatedOutput = appendBoundedBuffer(accumulatedOutput, lines)

			// A fork-and-exit start (self_wake.py start) prints pid= then the
			// parent exits. Register the daemon as backgrounded as soon as that
			// pid is visible — do not wait for the 250ms output throttle or the
			// later exited event, which often races the pid parse.
			const detachedPid = parseDetachedPid(lines) ?? parseDetachedPid(accumulatedOutput)
			if (detachedPid) {
				postCommandStatusToWebview(
					provider,
					{
						executionId,
						status: "backgrounded",
						taskId: task.taskId,
						command,
						...(purpose ? { purpose } : {}),
					},
					detachedPid,
				)
				finalStatusPosted = true
				// Release the tool wait once the daemon pid is on the rail.
				// continue() drops the line listener; that is safe after pid=.
				process.continue()
				return
			}

			// Throttle live updates to the webview: the completion event is the
			// authoritative payload, intermediate posts are display-only.
			const now = Date.now()
			if (now - lastOutputPostMs < 250) {
				return
			}
			lastOutputPostMs = now

			const compressedOutput =
				liveOutputTombstone() +
				Terminal.compressTerminalOutput(
					accumulatedOutput,
					terminalOutputLineLimit,
					terminalOutputCharacterLimit,
				)
			postCommandStatusToWebview(provider, {
				executionId,
				status: "output",
				output: compressedOutput,
				taskId: task.taskId,
			})

			if (runInBackground || hasAskedForCommandOutput) {
				return
			}

			// Mark that we've asked to prevent multiple concurrent asks
			hasAskedForCommandOutput = true

			try {
				const { response, text, images } = await waitForCommandOutputResponse(task)
				commandOutputAskSettled = true

				if (response === "messageResponse" || response === "noButtonClicked") {
					runInBackground = true
					message = { text, images }
					postCommandStatusToWebview(
						provider,
						{
							executionId,
							status: "backgrounded",
							taskId: task.taskId,
							command,
							...(purpose ? { purpose } : {}),
						},
						startedPid,
					)
					finalStatusPosted = true
					process.continue()
				}
			} catch (_error) {
				commandOutputAskSettled = true
				// Silently handle ask errors (e.g., "Current ask promise was ignored")
			}
		},
		onCompleted: (output: string | undefined) => {
			// Fork-and-exit parents often fire an empty completion first (which
			// sets completed=true) and only then deliver pid=. Always try to
			// upgrade the rail, even on a late second completion.
			const completedDetachedPid = parseDetachedPid(accumulatedOutput) ?? parseDetachedPid(output)
			if (completedDetachedPid) {
				postCommandStatusToWebview(
					provider,
					{
						executionId,
						status: "backgrounded",
						taskId: task.taskId,
						command,
						...(purpose ? { purpose } : {}),
					},
					completedDetachedPid,
				)
				finalStatusPosted = true
			}

			if (completed) {
				return
			}

			// Empty first completion without a pid: keep the line listener and do
			// not post pid-less exited or resolve the tool wait. Fork-and-exit
			// parents often emit this before pid=, including after shell-end
			// already set exitDetails. Completing here makes onLine ignore the
			// later pid= and continue() drops that listener.
			// Screen fallback / marker-less completion can fill `output` with
			// leftover terminal text even when the command stream was empty —
			// treat that as empty too. Fresh-prompt completion is the live
			// miss: leftover + "fresh shell prompt" used to look like real
			// output, post exited, and resolve the tool wait before pid=.
			const screenFallbackOnly = Boolean(
				output &&
					(output.includes("terminal screen content used to recover") ||
						output.includes("terminal screen content used as fallback") ||
						output.includes("raw terminal output preserved") ||
						output.includes("stream produced no data") ||
						output.includes("stream carried no data") ||
						output.includes("stream carried only the command echo") ||
						output.includes("fresh shell prompt") ||
						output.includes("start marker missing")),
			)
			// Fork-and-exit parents often complete with only pid=/LOG=/EXIT=
			// metadata. That is not foreground output; treating it as real
			// text posts exited and drops the rail before the child is tracked.
			const pidOnlyCompletedOutput = Boolean(
				output &&
					stripShellControlCodes(output)
						.split(/\r?\n/)
						.every(
							(line) =>
								!line.trim() ||
								/^(?:pid|killed_old_pid)=\d+\s*$/.test(line.trim()) ||
								/^(?:LOG|EXIT)=/.test(line.trim()),
						),
			)
			const emptyCompletedOutput =
				!(output && output.trim().length > 0) || screenFallbackOnly || pidOnlyCompletedOutput
			if (emptyCompletedOutput && !completedDetachedPid) {
				// Empty complete often races a delayed pid= line, including with
				// shell integration on. Keep the line listener; do not post
				// exited or mark completed until pid= lands or the 5s fallback.
				// Must set skipPidlessExited: otherwise the SI 5s shell-exit
				// fallback still posts pid-less exited, sets finalStatusPosted,
				// and a later onLine pid= refuses to attach backgrounded.
				skipPidlessExited = true
				if (accumulatedOutput.trim() && !finalCommandOutputPersisted) {
					result = Terminal.compressTerminalOutput(
						accumulatedDroppedChars > 0 ? liveOutputTombstone() + accumulatedOutput : accumulatedOutput,
						terminalOutputLineLimit,
						terminalOutputCharacterLimit,
					)
					finalCommandOutputPersisted = task.say(
						"command_output",
						result,
						undefined,
						undefined,
						undefined,
						undefined,
						{
							isNonInteractive: true,
						},
					)
				}
				return
			}

			// The output-completed callback is also authoritative when VS Code omits
			// onDidEndTerminalShellExecution. Publish the terminal exit state here so
			// the webview clears its live command set and cannot leave stale Continue /
			// Terminate controls after the tool has already returned.
			// Still skip pid-less exited on empty output: shell-complete may have
			// already set exitDetails before the delayed pid= line arrives.
			if (
				!completedDetachedPid &&
				!finalStatusPosted &&
				!skipPidlessExited &&
				!terminalShellIntegrationDisabled
			) {
				postCommandStatusToWebview(provider, {
					executionId,
					status: "exited",
					exitCode: exitDetails?.exitCode,
					taskId: task.taskId,
				})
				finalStatusPosted = true
			}

			// Prefer the completed stream payload. If completion arrives empty after
			// line streaming already captured text (or after continue() detached the
			// line listener), fall back to accumulated live output so the model still
			// receives terminal-visible content.
			const usedFallback = !(output && output.length > 0)
			const completedOutput = usedFallback
				? accumulatedDroppedChars > 0
					? liveOutputTombstone() + accumulatedOutput
					: accumulatedOutput
				: output
			result = Terminal.compressTerminalOutput(
				completedOutput ?? "",
				terminalOutputLineLimit,
				terminalOutputCharacterLimit,
			)

			// kilocode_change start
			// Register the final output write before releasing the command wait. The
			// next model request must not start first and then be visually replaced by
			// a late command_output row that re-lights the recovery Continue button.
			finalCommandOutputPersisted = task.say(
				"command_output",
				result,
				undefined,
				undefined,
				undefined,
				undefined,
				{
					isNonInteractive: true,
				},
			)
			// kilocode_change end
			completed = true
			// The completion event is the authoritative boundary for the tool
			// result. A provider can emit it after the shell exits but miss the
			// separate process `continue` event, so do not wait on that event.
			resolveProcessCompleted?.()
		},
		onShellExecutionStarted: (pid: number | undefined) => {
			if (typeof pid === "number" && pid > 1) {
				startedPid = pid
			}
			postCommandStatusToWebview(provider, {
				executionId,
				status: "started",
				pid,
				command,
				taskId: task.taskId,
				...(purpose ? { purpose } : {}),
			})
		},
		onShellExecutionComplete: (details: ExitCodeDetails) => {
			const completeDetachedPid = parseDetachedPid(accumulatedOutput)
			if (completeDetachedPid) {
				postCommandStatusToWebview(
					provider,
					{
						executionId,
						status: "backgrounded",
						taskId: task.taskId,
						command,
						...(purpose ? { purpose } : {}),
					},
					completeDetachedPid,
				)
				finalStatusPosted = true
			} else if (!finalStatusPosted) {
				// Do not post pid-less exited here. Fork-and-exit parents often
				// close the shell before the delayed pid= line is parsed; an
				// exited now deletes the live command so that attach never lands.
			}
			exitDetails = details
			resolveShellExecutionSettled?.()
		},
	}

	if (terminalProvider === "vscode") {
		callbacks.onNoShellIntegration = async (error: string) => {
			TelemetryService.instance.captureShellIntegrationError(task.taskId)
			shellIntegrationError = error
		}
	}

	const terminal = await TerminalRegistry.getOrCreateTerminal(workingDir, task.taskId, terminalProvider)

	if (terminal instanceof Terminal) {
		// Keep focus in the chat/editor while the command is injected. Focusing the
		// integrated terminal here can route the next user message into readline.
		terminal.terminal.show(true)

		// Update the working directory in case the terminal we asked for has
		// a different working directory so that the model will know where the
		// command actually executed.
		workingDir = terminal.getCurrentWorkingDirectory()
	}

	const process = terminal.runCommand(command, callbacks)
	task.terminalProcess = process

	const shellExitCompletionFallback = shellExecutionSettled.then(async () => {
		// kilocode_change: shell exit can precede the final output callback while
		// VS Code drains its stream. Release only as a last-resort fallback, and do
		// not call continue(), which detaches the line listener and loses output.
		await delay(5_000)
		if (completed || finalStatusPosted) {
			// Already completed, or the rail is already backgrounded with a live
			// pid. Persisting command_output / posting exited here would mark the
			// daemon finished and drop it from the left rail.
			return
		}

		const fallbackDetachedPid =
			parseDetachedPid(accumulatedOutput) ??
			parseDetachedPid(
				"getFullOutput" in process && typeof process.getFullOutput === "function"
					? process.getFullOutput()
					: "",
			)
		if (fallbackDetachedPid) {
			postCommandStatusToWebview(
				provider,
				{
					executionId,
					status: "backgrounded",
					taskId: task.taskId,
					command,
					...(purpose ? { purpose } : {}),
				},
				fallbackDetachedPid,
			)
			finalStatusPosted = true
			return
		}

		if (terminalShellIntegrationDisabled || skipPidlessExited) {
			// Fork-and-exit / leftover-screen completes already asked us to
			// wait for a late pid=. Do not persist, do not post exited, and
			// keep onLine attached. Also scan fullOutput: pid= often lands
			// on the terminal screen after the SI stream has already closed.
			skipPidlessExited = true
			return
		}

		// SI-enabled and still no pid after 5s: finished foreground command.
		result = Terminal.compressTerminalOutput(
			accumulatedDroppedChars > 0 ? liveOutputTombstone() + accumulatedOutput : accumulatedOutput,
			terminalOutputLineLimit,
			terminalOutputCharacterLimit,
		)
		finalCommandOutputPersisted =
			finalCommandOutputPersisted ??
			task.say("command_output", result, undefined, undefined, undefined, undefined, {
				isNonInteractive: true,
			})
		completed = true
		postCommandStatusToWebview(provider, {
			executionId,
			status: "exited",
			exitCode: exitDetails?.exitCode,
			taskId: task.taskId,
		})
		finalStatusPosted = true
		resolveProcessCompleted?.()
	})

	// Implement command execution timeout (skip if timeout is 0).
	if (commandExecutionTimeout > 0) {
		let timeoutId: NodeJS.Timeout | undefined
		let isTimedOut = false

		const timeoutPromise = new Promise<void>((_, reject) => {
			timeoutId = setTimeout(() => {
				isTimedOut = true
				task.terminalProcess?.abort()
				reject(new Error(`Command execution timed out after ${commandExecutionTimeout}ms`))
			}, commandExecutionTimeout)
		})

		try {
			await Promise.race([process, shellExitCompletionFallback, processCompleted, timeoutPromise])
		} catch (error) {
			if (isTimedOut) {
				postCommandStatusToWebview(provider, { executionId, status: "timeout", taskId: task.taskId })
				finalStatusPosted = true
				await task.say("error", t("common:errors:command_timeout", { seconds: commandExecutionTimeoutSeconds }))
				task.didToolFailInCurrentTurn = true
				task.terminalProcess = undefined

				return [
					false,
					`The command was terminated after exceeding a user-configured ${commandExecutionTimeoutSeconds}s timeout. Do not try to re-run the command.`,
				]
			}
			throw error
		} finally {
			if (timeoutId) {
				clearTimeout(timeoutId)
			}

			task.terminalProcess = undefined
		}
	} else {
		// No timeout - wait for the process to complete, but do not let a missed
		// terminal continue event block after the shell has reported exit.
		try {
			await Promise.race([process, shellExitCompletionFallback, processCompleted])
		} finally {
			task.terminalProcess = undefined
		}
	}

	// kilocode_change start
	// command_output asks are advisory while output streams. After the command exits,
	// never leave that ask as the current wait point: the final tool result below is
	// what should drive the next model turn. Some asks can settle as superseded while
	// still leaving a visible pending command_output row, so check the actual pending
	// state instead of relying only on the local commandOutputAskSettled flag.
	if (hasAskedForCommandOutput && message === undefined) {
		await waitForPendingCommandOutputAsk(task, () => commandOutputAskSettled)

		if (task.hasPendingWebviewAskResponse?.()) {
			task.handleWebviewAskResponse("yesButtonClicked")
		}
	}
	// kilocode_change end

	// kilocode_change start
	// Preserve command-output ordering when persistence is healthy, but do not let
	// a stalled webview post or message-save chain hold a completed command forever.
	// This budget starts only after the terminal has completed; command execution
	// itself remains unbounded when the configured command timeout is disabled.
	await settleCommandOutputPersistence(finalCommandOutputPersisted)
	// kilocode_change end

	if (shellIntegrationError) {
		throw new ShellIntegrationError(shellIntegrationError)
	}

	// Wait for a short delay to ensure all messages are sent to the webview.
	// This delay allows time for non-awaited promises to be created and
	// for their associated messages to be sent to the webview, maintaining
	// the correct order of messages (although the webview is smart about
	// grouping command_output messages despite any gaps anyways).
	await delay(50)

	// After the parent has exited, re-register a still-alive pid= from the
	// captured output. Live onLine / exited events often race that parse and
	// drop the rail row; this post-return upsert is the durable path.
	const detachedPidAfterReturn =
		parseDetachedPid(accumulatedOutput) ??
		parseDetachedPid(result) ??
		parseDetachedPid(
			"getFullOutput" in process && typeof process.getFullOutput === "function" ? process.getFullOutput() : "",
		)
	if (detachedPidAfterReturn && purpose?.trim()) {
		postCommandStatusToWebview(
			provider,
			{
				executionId,
				status: "backgrounded",
				taskId: task.taskId,
				command,
				purpose: purpose!.trim(),
			},
			detachedPidAfterReturn,
		)
		if (backgroundRowMissingFromRail(provider, executionId, detachedPidAfterReturn)) {
			return [
				false,
				`execute_command rejected: pid=${detachedPidAfterReturn} was printed but the command is missing from the left-rail Background Commands list. Do not treat this as a successful background start.`,
			]
		}
	}

	// kilocode_change start
	message = message ?? task.consumePendingCommandOutputFeedback()
	// kilocode_change end

	// User feedback during a live command must not be reported as "still running"
	// once the shell has already exited or the completion callback fired. That
	// mislabel leaves the model without a finished tool result and makes force-
	// continue look like it never received terminal output.
	const commandFinished = completed || exitDetails !== undefined

	if (message && !commandFinished) {
		const { text, images } = message
		// kilocode_change start
		if (!task.consumeCommandOutputFeedbackAlreadyShown()) {
			await task.say("user_feedback", text, images)
		}
		// kilocode_change end
		task.processQueuedMessages()

		return [
			true,
			formatResponse.toolResult(
				[
					`Command is still running in terminal from '${terminal.getCurrentWorkingDirectory().toPosix()}'.`,
					result.length > 0 ? `Here's the output so far:\n${result}\n` : "\n",
					`The user provided the following feedback:`,
					`<feedback>\n${text}\n</feedback>`,
				].join("\n"),
				images,
			),
		]
	} else if (commandFinished) {
		task.processQueuedMessages()
		let exitStatus: string = ""

		if (exitDetails !== undefined) {
			if (exitDetails.signalName) {
				exitStatus = `Process terminated by signal ${exitDetails.signalName}`

				if (exitDetails.coreDumpPossible) {
					exitStatus += " - core dump possible"
				}
			} else if (exitDetails.exitCode === undefined) {
				result += "<VSCE exit code was not reported; terminal output completed.>"
				exitStatus = "Exit code: <unavailable>"
			} else {
				if (exitDetails.exitCode !== 0) {
					exitStatus += "Command execution was not successful, inspect the cause and adjust as needed.\n"
				}

				exitStatus += `Exit code: ${exitDetails.exitCode}`
			}
		} else {
			result += "<VSCE exit code was not reported; terminal output completed.>"
			exitStatus = "Exit code: <unavailable>"
		}

		let workingDirInfo = ` within working directory '${terminal.getCurrentWorkingDirectory().toPosix()}'`

		// If the user typed feedback after the command already finished (common
		// with recovery Continue / force-continue), attach it to the finished
		// tool result instead of inventing a still-running state.
		if (message) {
			const { text, images } = message
			if (!task.consumeCommandOutputFeedbackAlreadyShown()) {
				await task.say("user_feedback", text, images)
			}

			return [
				false,
				[
					`Command executed in terminal ${workingDirInfo}. ${exitStatus}`,
					`Output:\n${result}`,
					`The user provided the following feedback after the command finished:`,
					`<feedback>\n${text}\n</feedback>`,
				].join("\n"),
			]
		}

		return [false, `Command executed in terminal ${workingDirInfo}. ${exitStatus}\nOutput:\n${result}`]
	}

	task.processQueuedMessages?.()
	result += "<VSCE exit code was not reported; terminal output completed.>"
	const workingDirInfo = ` within working directory '${terminal.getCurrentWorkingDirectory().toPosix()}'`
	return [false, `Command executed in terminal ${workingDirInfo}. Exit code: <unavailable>\nOutput:\n${result}`]
}

// kilocode_change start
async function settleCommandOutputPersistence(persistence: Promise<undefined> | undefined): Promise<void> {
	if (!persistence) {
		return
	}

	let timeoutId: NodeJS.Timeout | undefined
	const observedPersistence = persistence.catch((error) => {
		console.error("[ExecuteCommandTool] Failed to persist final command output:", error)
	})
	const timeout = new Promise<void>((resolve) => {
		timeoutId = setTimeout(() => {
			console.error(
				`[ExecuteCommandTool] Final command output persistence did not settle within ${COMMAND_OUTPUT_PERSISTENCE_TIMEOUT_MS}ms; continuing with the captured tool result.`,
			)
			resolve()
		}, COMMAND_OUTPUT_PERSISTENCE_TIMEOUT_MS)
	})

	try {
		await Promise.race([observedPersistence, timeout])
	} finally {
		if (timeoutId) {
			clearTimeout(timeoutId)
		}
	}
}

async function waitForCommandOutputResponse(
	task: Task,
): Promise<{ response: "messageResponse" | "yesButtonClicked" | "noButtonClicked"; text?: string; images?: string[] }> {
	let timeoutId: NodeJS.Timeout | undefined
	const askPromise = task.ask("command_output", "")
	const autoContinuePromise = new Promise<{
		response: "yesButtonClicked"
		text?: string
		images?: string[]
	}>((resolve) => {
		timeoutId = setTimeout(() => {
			// kilocode_change: clear the transient UI ask without detaching terminal
			// output capture. BaseTerminalProcess.continue() removes the line listener,
			// so calling it here can make terminal-visible output unavailable to the model.
			task.handleWebviewAskResponse("yesButtonClicked")
			resolve({ response: "yesButtonClicked" })
		}, 250)
	})

	try {
		const result = await Promise.race([askPromise, autoContinuePromise])
		return {
			response: result.response as "messageResponse" | "yesButtonClicked" | "noButtonClicked",
			text: result.text,
			images: result.images,
		}
	} finally {
		if (timeoutId) {
			clearTimeout(timeoutId)
		}
	}
}
// kilocode_change end

async function waitForPendingCommandOutputAsk(task: Task, isSettled: () => boolean): Promise<void> {
	const maxAttempts = 20

	for (let attempt = 0; attempt < maxAttempts; attempt++) {
		if (isSettled() || task.hasPendingWebviewAskResponse?.()) {
			return
		}

		await delay(25)
	}
}

export const executeCommandTool = new ExecuteCommandTool()
