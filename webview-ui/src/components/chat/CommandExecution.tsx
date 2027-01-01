import { useCallback, useEffect, useState, memo, useMemo, useRef } from "react"
import { useEvent } from "react-use"
import { t } from "i18next"
import { ChevronDown, OctagonX } from "lucide-react"

import { type ExtensionMessage, type CommandExecutionStatus, commandExecutionStatusSchema } from "@roo-code/types"

import { safeJsonParse } from "@roo/core"
import { COMMAND_OUTPUT_STRING } from "@roo/combineCommandSequences"
import { parseCommand } from "@roo/parse-command"

import { vscode } from "@src/utils/vscode"
import { extractPatternsFromCommand } from "@src/utils/command-parser"
import { useExtensionState } from "@src/context/ExtensionStateContext"
import { cn } from "@src/lib/utils"

import { Button, StandardTooltip } from "@src/components/ui"
import CodeBlock from "../kilocode/common/CodeBlock" // kilocode_change
import { CommandPatternSelector } from "./CommandPatternSelector"

const latchedExitCodes = new Map<string, number>()

function latchKey(executionId: string, messageTs?: number): string {
	return messageTs !== undefined ? `${executionId}:${messageTs}` : executionId
}

interface CommandPattern {
	pattern: string
	description?: string
}

interface CommandExecutionProps {
	executionId: string
	text?: string
	icon?: JSX.Element | null
	title?: JSX.Element | null
	commandOutputTruncated?: boolean
	messageTs?: number
	/** Live last row may auto-expand; historical rows must stay collapsed. */
	isLast?: boolean
	/** Persisted shell exit code from the command message. */
	exitCode?: number
}

export const CommandExecution = ({
	executionId,
	text,
	icon,
	title,
	commandOutputTruncated,
	messageTs,
	isLast = false,
	exitCode,
}: CommandExecutionProps) => {
	const {
		terminalShellIntegrationDisabled = true, // kilocode_change: default
		allowedCommands = [],
		deniedCommands = [],
		setAllowedCommands,
		setDeniedCommands,
	} = useExtensionState()

	const { command, output: parsedOutput } = useMemo(() => parseCommandAndOutput(text), [text])

	// kilocode_change: historical command rows used to default-expand and run
	// language="shell" Shiki on every mounted ChatRow. Only the live last row
	// auto-expands when the VS Code terminal is not showing the output.
	const [isExpanded, setIsExpanded] = useState(
		Boolean(isLast) && !commandOutputTruncated && terminalShellIntegrationDisabled,
	)
	const previousMessageTsRef = useRef(messageTs) // kilocode_change
	const [streamingOutput, setStreamingOutput] = useState("")
	const [fullOutput, setFullOutput] = useState<string | undefined>(undefined)
	const [status, setStatus] = useState<CommandExecutionStatus | null>(null)

	// The command's output can either come from the text associated with the
	// task message (this is the case for completed commands) or from the
	// streaming output (this is the case for running commands).
	const output = streamingOutput || fullOutput || parsedOutput
	const inferredExitCode = useMemo(() => parseExitCodeFromOutput(output), [output])
	const liveExitCode =
		status?.status === "exited" && typeof status.exitCode === "number" ? status.exitCode : undefined
	const persistedExitCode = typeof exitCode === "number" ? exitCode : undefined
	const key = latchKey(executionId, messageTs)
	const incomingExitCode = liveExitCode ?? persistedExitCode ?? inferredExitCode
	useEffect(() => {
		if (incomingExitCode !== undefined) {
			latchedExitCodes.set(key, incomingExitCode)
		}
	}, [incomingExitCode, key])
	const resolvedExitCode = incomingExitCode ?? latchedExitCodes.get(key)
	const displayStatus =
		resolvedExitCode !== undefined ? { status: "exited" as const, exitCode: resolvedExitCode, executionId } : null

	// Extract command patterns from the actual command that was executed
	const commandPatterns = useMemo<CommandPattern[]>(() => {
		// First get all individual commands (including subshell commands) using parseCommand
		const allCommands = parseCommand(command)

		// Then extract patterns from each command using the existing pattern extraction logic
		const allPatterns = new Set<string>()

		// Add all individual commands first
		allCommands.forEach((cmd) => {
			if (cmd.trim()) {
				allPatterns.add(cmd.trim())
			}
		})

		// Then add extracted patterns for each command
		allCommands.forEach((cmd) => {
			const patterns = extractPatternsFromCommand(cmd)
			patterns.forEach((pattern) => allPatterns.add(pattern))
		})

		return Array.from(allPatterns).map((pattern) => ({
			pattern,
		}))
	}, [command])

	// Handle pattern changes
	const handleAllowPatternChange = (pattern: string) => {
		const isAllowed = allowedCommands.includes(pattern)
		const newAllowed = isAllowed ? allowedCommands.filter((p) => p !== pattern) : [...allowedCommands, pattern]
		const newDenied = deniedCommands.filter((p) => p !== pattern)

		setAllowedCommands(newAllowed)
		setDeniedCommands(newDenied)

		vscode.postMessage({
			type: "updateSettings",
			updatedSettings: { allowedCommands: newAllowed, deniedCommands: newDenied },
		})
	}

	const handleDenyPatternChange = (pattern: string) => {
		const isDenied = deniedCommands.includes(pattern)
		const newDenied = isDenied ? deniedCommands.filter((p) => p !== pattern) : [...deniedCommands, pattern]
		const newAllowed = allowedCommands.filter((p) => p !== pattern)

		setAllowedCommands(newAllowed)
		setDeniedCommands(newDenied)

		vscode.postMessage({
			type: "updateSettings",
			updatedSettings: { allowedCommands: newAllowed, deniedCommands: newDenied },
		})
	}

	// kilocode_change start: only reset output/expansion when the command identity changes.
	useEffect(() => {
		if (previousMessageTsRef.current === messageTs) {
			return
		}
		previousMessageTsRef.current = messageTs
		setFullOutput(undefined)
		setIsExpanded(false)
	}, [messageTs])
	// kilocode_change end

	useEffect(() => {
		if (commandOutputTruncated || !isLast) {
			setIsExpanded(false)
		}
	}, [commandOutputTruncated, isLast])

	useEffect(() => {
		if (!isExpanded || !commandOutputTruncated || fullOutput !== undefined || typeof messageTs !== "number") {
			return
		}

		vscode.postMessage({ type: "requestCommandOutput", messageTs })
	}, [isExpanded, commandOutputTruncated, fullOutput, messageTs])

	const onMessage = useCallback(
		(event: MessageEvent) => {
			const message: ExtensionMessage = event.data

			if (
				message.type === "commandOutputFull" &&
				message.messageTs === messageTs &&
				typeof message.text === "string"
			) {
				const index = message.text.indexOf(COMMAND_OUTPUT_STRING)
				setFullOutput(index === -1 ? message.text : message.text.slice(index + COMMAND_OUTPUT_STRING.length))
				return
			}

			if (message.type === "commandExecutionStatus") {
				const result = commandExecutionStatusSchema.safeParse(safeJsonParse(message.text, {}))

				if (result.success) {
					const data = result.data

					if (data.executionId !== executionId) {
						return
					}

					switch (data.status) {
						case "started":
							setStatus(data)
							break
						case "output":
							setStreamingOutput(data.output)
							break
						case "fallback":
							setIsExpanded(true)
							break
						default:
							setStatus(data)
							break
					}
				}
			}
		},
		[executionId, messageTs],
	)

	useEvent("message", onMessage)

	return (
		<>
			<div className="flex flex-row items-center justify-between gap-2 mb-1">
				<div className="flex flex-row items-center gap-2">
					{icon}
					{title}
					{displayStatus?.status === "exited" && (
						<div className="flex flex-row items-center gap-2 font-mono text-xs">
							<StandardTooltip
								content={t("chat.commandExecution.exitStatus", { exitStatus: displayStatus.exitCode })}>
								<div
									className={cn(
										"rounded-full size-2",
										displayStatus.exitCode === 0 ? "bg-green-600" : "bg-red-600",
									)}
								/>
							</StandardTooltip>
						</div>
					)}
				</div>
				<div className=" flex flex-row items-center justify-between gap-2 px-1">
					<div className="flex flex-row items-center gap-1">
						{status?.status === "started" && (
							<div className="flex flex-row items-center gap-2 font-mono text-xs">
								{status.pid && <div className="whitespace-nowrap">(PID: {status.pid})</div>}
								<StandardTooltip content={t("chat:commandExecution.abort")}>
									<Button
										variant="ghost"
										size="icon"
										onClick={() =>
											vscode.postMessage({
												type: "terminalOperation",
												terminalOperation: "abort",
											})
										}>
										<OctagonX className="size-4" />
									</Button>
								</StandardTooltip>
							</div>
						)}
						{output.length > 0 && (
							<Button variant="ghost" size="icon" onClick={() => setIsExpanded(!isExpanded)}>
								<ChevronDown
									className={cn(
										"size-4 transition-transform duration-300",
										isExpanded && "rotate-180",
									)}
								/>
							</Button>
						)}
					</div>
				</div>
			</div>

			<div className="bg-vscode-editor-background border border-vscode-border rounded-xs ml-6 mt-2">
				<div className="p-2">
					{/* kilocode_change: keep txt so finishing a command does not re-highlight as shell. */}
					<CodeBlock source={command} language="txt" />
					<OutputContainer isExpanded={isExpanded} output={output} />
				</div>
				{command && command.trim() && (
					<CommandPatternSelector
						patterns={commandPatterns}
						allowedCommands={allowedCommands}
						deniedCommands={deniedCommands}
						onAllowPatternChange={handleAllowPatternChange}
						onDenyPatternChange={handleDenyPatternChange}
					/>
				)}
			</div>
		</>
	)
}

CommandExecution.displayName = "CommandExecution"

const OutputContainerInternal = ({ isExpanded, output }: { isExpanded: boolean; output: string }) => {
	if (!isExpanded || output.length === 0) {
		return null
	}

	return (
		<div
			data-independent-scroll
			className="overflow-auto max-h-48 mt-1 pt-1 border-t border-border/25 independent-scroll">
			{/* kilocode_change: plain pre, not CodeBlock — skip-Shiki still remounts highlighted HTML and flashes. */}
			<pre
				data-testid="code-block"
				data-language="log"
				className="m-0 max-h-48 overflow-auto whitespace-pre-wrap break-words bg-transparent p-2 font-mono text-vscode-editor-foreground text-xs leading-snug">
				{output}
			</pre>
		</div>
	)
}

const OutputContainer = memo(OutputContainerInternal)

const parseCommandAndOutput = (text: string | undefined) => {
	if (!text) {
		return { command: "", output: "" }
	}

	const index = text.indexOf(COMMAND_OUTPUT_STRING)

	if (index === -1) {
		return { command: text, output: "" }
	}

	return {
		command: text.slice(0, index),
		output: text.slice(index + COMMAND_OUTPUT_STRING.length),
	}
}

const parseExitCodeFromOutput = (output: string | undefined): number | undefined => {
	if (!output) {
		return undefined
	}

	const matches = [...output.matchAll(/(?:^|\n)\s*(?:EXIT|Exit code)\s*[:=]\s*(-?\d+)\s*$/gim)]
	const last = matches.at(-1)
	if (!last) {
		return undefined
	}

	const parsed = Number(last[1])
	return Number.isNaN(parsed) ? undefined : parsed
}
