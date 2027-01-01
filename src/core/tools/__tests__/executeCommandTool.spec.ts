// npx vitest run src/core/tools/__tests__/executeCommandTool.spec.ts

import type { ToolUsage } from "@roo-code/types"
import * as vscode from "vscode"

import { Task } from "../../task/Task"
import { formatResponse } from "../../prompts/responses"
import { ToolUse, AskApproval, HandleError, PushToolResult, RemoveClosingTag } from "../../../shared/tools"
import { unescapeHtmlEntities } from "../../../utils/text-normalization"
// kilocode_change: isolate terminal unit tests from the separately tested Bash checker.
import { getCommandSyntaxError, MAX_EXECUTE_COMMAND_BYTES } from "../helpers/commandPreflight"
vi.mock("../../../utils/shell", () => ({ getShell: () => "/bin/bash" }))
vi.mock("../helpers/commandPreflight", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../helpers/commandPreflight")>()
	return { ...actual, getCommandSyntaxError: vi.fn().mockResolvedValue(undefined) }
})

// Mock dependencies
vitest.mock("execa", () => ({
	execa: vitest.fn(),
}))

vitest.mock("fs/promises", () => ({
	default: {
		access: vitest.fn().mockResolvedValue(undefined),
		readFile: vitest.fn().mockResolvedValue(""),
	},
}))

vitest.mock("vscode", () => ({
	workspace: {
		getConfiguration: vitest.fn(),
	},
	window: {
		createTerminal: vitest.fn(),
		createTextEditorDecorationType: vitest.fn(() => ({ dispose: vitest.fn() })),
		onDidCloseTerminal: vitest.fn(() => ({ dispose: vitest.fn() })),
		onDidStartTerminalShellExecution: vitest.fn(() => ({ dispose: vitest.fn() })),
		onDidEndTerminalShellExecution: vitest.fn(() => ({ dispose: vitest.fn() })),
	},
}))

let mockTerminal: any

vitest.mock("../../../integrations/terminal/TerminalRegistry", () => ({
	TerminalRegistry: {
		getOrCreateTerminal: vitest.fn().mockImplementation(async () => mockTerminal),
	},
}))

vitest.mock("../../task/Task")
vitest.mock("../../prompts/responses")

// Import the module
import * as executeCommandModule from "../ExecuteCommandTool"
const { executeCommandTool } = executeCommandModule

describe("executeCommandTool", () => {
	// Setup common test variables
	let mockCline: any & { consecutiveMistakeCount: number; didRejectTool: boolean }
	let mockAskApproval: any
	let mockHandleError: any
	let mockPushToolResult: any
	let mockRemoveClosingTag: any
	let mockToolUse: ToolUse<"execute_command">

	beforeEach(() => {
		// Reset mocks
		vitest.clearAllMocks()
		vi.mocked(getCommandSyntaxError).mockResolvedValue(undefined)
		mockTerminal = {
			runCommand: vitest.fn((_command: string, callbacks: any) => {
				callbacks.onShellExecutionStarted(undefined)
				callbacks.onShellExecutionComplete({ exitCode: 0 })
				callbacks.onCompleted("Command executed")
				return Promise.resolve()
			}),
			getCurrentWorkingDirectory: vitest.fn().mockReturnValue({
				toString: () => "/test/workspace",
				toPosix: () => "/test/workspace",
			}),
		}

		// Create mock implementations with eslint directives to handle the type issues
		mockCline = {
			ask: vitest.fn().mockResolvedValue(undefined),
			say: vitest.fn().mockResolvedValue(undefined),
			sayAndCreateMissingParamError: vitest.fn().mockResolvedValue("Missing parameter error"),
			handleWebviewAskResponse: vitest.fn(),
			processQueuedMessages: vitest.fn(),
			consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
			consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
			supersedePendingAsk: vitest.fn(),
			consecutiveMistakeCount: 0,
			didRejectTool: false,
			rooIgnoreController: {
				validateCommand: vitest.fn().mockReturnValue(null),
			},
			recordToolUsage: vitest.fn().mockReturnValue({} as ToolUsage),
			recordToolError: vitest.fn(),
			providerRef: {
				deref: vitest.fn().mockResolvedValue({
					getState: vitest.fn().mockResolvedValue({
						terminalOutputLineLimit: 500,
						terminalOutputCharacterLimit: 100000,
						terminalShellIntegrationDisabled: true,
					}),
					postMessageToWebview: vitest.fn(),
				}),
			},
			lastMessageTs: Date.now(),
			cwd: "/test/workspace",
		}

		mockAskApproval = vitest.fn().mockResolvedValue(true)
		mockHandleError = vitest.fn().mockResolvedValue(undefined)
		mockPushToolResult = vitest.fn()
		mockRemoveClosingTag = vitest.fn().mockReturnValue("command")

		// Setup vscode config mock
		const mockConfig = {
			get: vitest.fn().mockImplementation((key: string, defaultValue: any) => defaultValue),
		}
		;(vscode.workspace.getConfiguration as any).mockReturnValue(mockConfig)

		// Create a mock tool use object
		mockToolUse = {
			type: "tool_use",
			name: "execute_command",
			params: {
				command: "echo test",
			},
			partial: false,
		}
	})

	/**
	 * Tests for HTML entity unescaping in commands
	 * This verifies that HTML entities are properly converted to their actual characters
	 */
	describe("HTML entity unescaping", () => {
		it("should unescape &lt; to < character", () => {
			const input = "echo &lt;test&gt;"
			const expected = "echo <test>"
			expect(unescapeHtmlEntities(input)).toBe(expected)
		})

		it("should unescape &gt; to > character", () => {
			const input = "echo test &gt; output.txt"
			const expected = "echo test > output.txt"
			expect(unescapeHtmlEntities(input)).toBe(expected)
		})

		it("should unescape &amp; to & character", () => {
			const input = "echo foo &amp;&amp; echo bar"
			const expected = "echo foo && echo bar"
			expect(unescapeHtmlEntities(input)).toBe(expected)
		})

		it("should handle multiple mixed HTML entities", () => {
			const input = "grep -E 'pattern' &lt;file.txt &gt;output.txt 2&gt;&amp;1"
			const expected = "grep -E 'pattern' <file.txt >output.txt 2>&1"
			expect(unescapeHtmlEntities(input)).toBe(expected)
		})
	})

	// kilocode_change start
	describe("native fidelity and preflight boundaries", () => {
		async function run(command: string, toolProtocol: "native" | "xml" = "native") {
			mockToolUse.params.command = command
			if (toolProtocol === "native") mockToolUse.nativeArgs = { command }
			await executeCommandTool.handle(mockCline as Task, mockToolUse, {
				askApproval: mockAskApproval,
				handleError: mockHandleError,
				pushToolResult: mockPushToolResult,
				removeClosingTag: mockRemoveClosingTag,
				toolProtocol,
			})
		}

		it("preserves native entities and backslashes through approval and execution", async () => {
			const command = "printf '%s' '" + String.fromCharCode(38) + "amp; " + String.fromCharCode(92) + "n'"
			await run(command)
			expect(getCommandSyntaxError).toHaveBeenCalledWith(command, "/bin/bash")
			expect(mockCline.rooIgnoreController.validateCommand).toHaveBeenCalledWith(command)
			expect(mockAskApproval).toHaveBeenCalledWith("command", command)
			expect(mockTerminal.runCommand).toHaveBeenCalledWith(command, expect.any(Object))
			expect(mockHandleError).not.toHaveBeenCalled()
		})

		it("validates the decoded legacy command before approval", async () => {
			const command =
				"echo first " + String.fromCharCode(38) + "amp;" + String.fromCharCode(38) + "amp; echo second"
			await run(command, "xml")
			const expected = "echo first && echo second"
			expect(getCommandSyntaxError).toHaveBeenCalledWith(expected, "/bin/bash")
			expect(mockCline.rooIgnoreController.validateCommand).toHaveBeenCalledWith(expected)
			expect(mockAskApproval).toHaveBeenCalledWith("command", expected)
			expect(mockTerminal.runCommand).toHaveBeenCalledWith(expected, expect.any(Object))
		})

		it("rejects oversized single-line commands before syntax checking and approval", async () => {
			await run("x".repeat(MAX_EXECUTE_COMMAND_BYTES + 1))
			expect(formatResponse.toolError).toHaveBeenCalledWith(expect.stringContaining("inline limit"), "native")
			expect(getCommandSyntaxError).not.toHaveBeenCalled()
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it("returns syntax errors without approval or terminal allocation", async () => {
			const { TerminalRegistry } = await import("../../../integrations/terminal/TerminalRegistry")
			vi.mocked(getCommandSyntaxError).mockResolvedValue("syntax preflight rejected")
			await run("python -c 'unfinished")
			expect(formatResponse.toolError).toHaveBeenCalledWith("syntax preflight rejected", "native")
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(TerminalRegistry.getOrCreateTerminal).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
			expect(mockCline.recordToolError).toHaveBeenCalledWith("execute_command")
		})

		it("rejects missing purpose for background start before approval", async () => {
			await run("python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start --on text-editor")
			expect(formatResponse.toolError).toHaveBeenCalledWith(
				expect.stringContaining("must set a non-empty purpose"),
				"native",
			)
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
			expect(mockCline.recordToolError).toHaveBeenCalledWith("execute_command")
		})

		it("rejects a kilo-history pid=$! wrapper before approval", async () => {
			const fs = await import("fs/promises")
			vi.mocked(fs.default.readFile).mockResolvedValue('setsid python3 "$SW" start &\necho "pid=$!"\n')
			await run("bash EXTRA/bash/window_restart_self_wake_start.sh")
			expect(formatResponse.toolError).toHaveBeenCalledWith(
				expect.stringContaining("must set a non-empty purpose"),
				"native",
			)
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it('rejects python3 "$SW" start wrapper before approval', async () => {
			const fs = await import("fs/promises")
			vi.mocked(fs.default.readFile).mockResolvedValue(
				'SW=/home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py\npython3 "$SW" start --on text-editor\n',
			)
			await run("bash EXTRA/bash/start_text_editor_wake_nopurpose.sh")
			expect(formatResponse.toolError).toHaveBeenCalledWith(
				expect.stringContaining("must set a non-empty purpose"),
				"native",
			)
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it("does not syntax-check incomplete streamed prefixes", async () => {
			mockToolUse.partial = true
			await run("python -c 'unfinished")
			expect(getCommandSyntaxError).not.toHaveBeenCalled()
			expect(mockPushToolResult).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it("does not open a command card for background start without purpose while streaming", async () => {
			mockToolUse.partial = true
			await executeCommandTool.handlePartial(
				mockCline as Task,
				{
					...mockToolUse,
					params: {
						command:
							"python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start --on text-editor",
					},
				} as any,
			)
			expect(mockCline.ask).not.toHaveBeenCalled()
		})

		it("opens a command card for a streamed bash prefix without purpose", async () => {
			mockToolUse.partial = true
			await executeCommandTool.handlePartial(
				mockCline as Task,
				{
					...mockToolUse,
					params: { command: "bash" },
				} as any,
			)
			expect(mockCline.ask).toHaveBeenCalled()
		})

		it("does not reject self_wake.py status without purpose", async () => {
			await run("python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py status --task-id tid")
			expect(formatResponse.toolError).not.toHaveBeenCalledWith(
				expect.stringContaining("must set a non-empty purpose"),
				"native",
			)
			expect(mockAskApproval).toHaveBeenCalled()
		})
	})
	// kilocode_change end

	// Now we can run these tests
	describe("Basic functionality", () => {
		it("should execute a command normally", async () => {
			// Setup
			mockToolUse.params.command = "echo test"

			// Execute using the class-based handle method
			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			// Verify
			expect(mockAskApproval).toHaveBeenCalledWith("command", "echo test")
			expect(mockPushToolResult).toHaveBeenCalled()
			// The exact message depends on the terminal mock's behavior
			const result = mockPushToolResult.mock.calls[0][0]
			expect(result).toContain("Command")
		})

		it("should pass along custom working directory if provided", async () => {
			// Setup
			mockToolUse.params.command = "echo test"
			mockToolUse.params.cwd = "/custom/path"
			mockTerminal.getCurrentWorkingDirectory.mockReturnValue({
				toString: () => "/custom/path",
				toPosix: () => "/custom/path",
			})

			// Execute
			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			// Verify - confirm the command was approved and result was pushed
			// The custom path handling is tested in integration tests
			expect(mockAskApproval).toHaveBeenCalledWith("command", "echo test")
			expect(mockPushToolResult).toHaveBeenCalled()
			const result = mockPushToolResult.mock.calls[0][0]
			expect(result).toContain("/custom/path")
		})
	})

	describe("Error handling", () => {
		it("should handle missing command parameter", async () => {
			// Setup
			mockToolUse.params.command = undefined

			// Execute
			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			// Verify
			expect(mockCline.consecutiveMistakeCount).toBe(1)
			expect(mockCline.sayAndCreateMissingParamError).toHaveBeenCalledWith("execute_command", "command")
			expect(mockPushToolResult).toHaveBeenCalledWith("Missing parameter error")
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it("should handle command rejection", async () => {
			// Setup
			mockToolUse.params.command = "echo test"
			mockAskApproval.mockResolvedValue(false)

			// Execute
			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			// Verify
			expect(mockAskApproval).toHaveBeenCalledWith("command", "echo test")
			// executeCommandInTerminal should not be called since approval was denied
			expect(mockPushToolResult).not.toHaveBeenCalled()
		})

		it("should handle rooignore validation failures", async () => {
			// Setup
			mockToolUse.params.command = "cat .env"
			// Override the validateCommand mock to return a filename
			const validateCommandMock = vitest.fn().mockReturnValue(".env")
			mockCline.rooIgnoreController = {
				validateCommand: validateCommandMock,
			}

			const mockRooIgnoreError = "RooIgnore error"
			;(formatResponse.rooIgnoreError as any).mockReturnValue(mockRooIgnoreError)

			// Execute
			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			// Verify
			expect(validateCommandMock).toHaveBeenCalledWith("cat .env")
			expect(mockCline.say).toHaveBeenCalledWith("rooignore_error", ".env")
			expect(formatResponse.rooIgnoreError).toHaveBeenCalledWith(".env", "xml")
			expect(mockPushToolResult).toHaveBeenCalledWith(mockRooIgnoreError)
			expect(mockAskApproval).not.toHaveBeenCalled()
			// executeCommandInTerminal should not be called since rooignore blocked it
		})

		it("rejects commands with more than two physical lines before approval or terminal creation", async () => {
			const { TerminalRegistry } = await import("../../../integrations/terminal/TerminalRegistry")
			const overLimit = "echo a\necho b\necho c"
			mockToolUse.params.command = overLimit
			;(formatResponse.toolError as any).mockReturnValue("physical-line-limit-error")

			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			expect(formatResponse.toolError).toHaveBeenCalled()
			const errorArg = (formatResponse.toolError as any).mock.calls[0][0] as string
			expect(errorArg).toContain("3 physical lines")
			expect(errorArg).toContain("Do not wait for approval or a terminal")
			expect(mockPushToolResult).toHaveBeenCalledWith("physical-line-limit-error")
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockCline.ask).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
			expect(TerminalRegistry.getOrCreateTerminal).not.toHaveBeenCalled()
			expect(mockCline.consecutiveMistakeCount).toBe(1)
			expect(mockCline.recordToolError).toHaveBeenCalledWith("execute_command")
		})

		it("rejects native-protocol over-limit commands without creating a terminal", async () => {
			const { TerminalRegistry } = await import("../../../integrations/terminal/TerminalRegistry")
			;(formatResponse.toolError as any).mockReturnValue("native-physical-line-limit-error")
			mockToolUse.params = {}
			mockToolUse.nativeArgs = {
				command: "cat <<'EOF'\nhello\nworld\nEOF",
			}

			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "native",
			})

			expect(mockPushToolResult).toHaveBeenCalledWith("native-physical-line-limit-error")
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
			expect(TerminalRegistry.getOrCreateTerminal).not.toHaveBeenCalled()
		})

		it("rejects over-limit commands on a subagent task without hanging", async () => {
			const { TerminalRegistry } = await import("../../../integrations/terminal/TerminalRegistry")
			mockCline.subagent = { label: "child" }
			mockToolUse.params.command = "echo a\r\necho b\r\necho c"
			;(formatResponse.toolError as any).mockReturnValue("subagent-physical-line-limit-error")

			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			expect(mockPushToolResult).toHaveBeenCalledWith("subagent-physical-line-limit-error")
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(TerminalRegistry.getOrCreateTerminal).not.toHaveBeenCalled()
		})

		it("does not open a streaming approval ask for over-limit partial commands", async () => {
			mockToolUse.partial = true
			mockToolUse.params.command = "echo a\necho b\necho c"

			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			expect(mockCline.ask).not.toHaveBeenCalled()
			expect(mockAskApproval).not.toHaveBeenCalled()
			expect(mockPushToolResult).not.toHaveBeenCalled()
			expect(mockTerminal.runCommand).not.toHaveBeenCalled()
		})

		it("still executes two-line commands", async () => {
			mockToolUse.params.command = "echo a\necho b"

			await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
				askApproval: mockAskApproval as unknown as AskApproval,
				handleError: mockHandleError as unknown as HandleError,
				pushToolResult: mockPushToolResult as unknown as PushToolResult,
				removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
				toolProtocol: "xml",
			})

			expect(mockAskApproval).toHaveBeenCalledWith("command", "echo a\necho b")
			expect(mockPushToolResult).toHaveBeenCalled()
			expect(mockTerminal.runCommand).toHaveBeenCalled()
		})

		it("retries through child-process execution when the integrated terminal fails to launch", async () => {
			const { TerminalRegistry } = await import("../../../integrations/terminal/TerminalRegistry")
			const { Terminal } = await import("../../../integrations/terminal/Terminal")
			const postMessageToWebview = vitest.fn()
			const setDisabledSpy = vitest.spyOn(Terminal, "setShellIntegrationDisabled")
			mockCline.providerRef.deref = vitest.fn().mockResolvedValue({
				getState: vitest.fn().mockResolvedValue({
					terminalOutputLineLimit: 500,
					terminalOutputCharacterLimit: 100000,
					terminalShellIntegrationDisabled: false,
				}),
				postMessageToWebview,
			})
			vi.mocked(TerminalRegistry.getOrCreateTerminal)
				.mockRejectedValueOnce(new Error("The terminal process failed to launch (exit code: 1)"))
				.mockImplementation(async () => mockTerminal)
			mockToolUse.params.command = "echo recovered"

			try {
				await executeCommandTool.handle(mockCline as unknown as Task, mockToolUse, {
					askApproval: mockAskApproval as unknown as AskApproval,
					handleError: mockHandleError as unknown as HandleError,
					pushToolResult: mockPushToolResult as unknown as PushToolResult,
					removeClosingTag: mockRemoveClosingTag as unknown as RemoveClosingTag,
					toolProtocol: "xml",
				})

				expect(mockAskApproval).toHaveBeenCalledWith("command", "echo recovered")
				expect(mockCline.say).toHaveBeenCalledWith("shell_integration_warning")
				expect(postMessageToWebview).toHaveBeenCalledWith(
					expect.objectContaining({
						type: "commandExecutionStatus",
						text: expect.stringContaining('"status":"fallback"'),
					}),
				)
				expect(TerminalRegistry.getOrCreateTerminal).toHaveBeenCalledTimes(2)
				expect(setDisabledSpy).toHaveBeenCalledWith(true)
				expect(mockPushToolResult).toHaveBeenCalled()
				const result = String(mockPushToolResult.mock.calls[0][0])
				expect(result).not.toContain("Command was not executed")
				expect(result).toContain("Command")
				expect(mockHandleError).not.toHaveBeenCalled()
			} finally {
				setDisabledSpy.mockRestore()
			}
		})
	})

	describe("command output waiting state", () => {
		it("auto-clears pending command_output ask without detaching output capture", async () => {
			const handleWebviewAskResponse = vitest.fn()
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			let resolveProcess: () => void
			const processPromise: any = new Promise<void>((resolve) => {
				resolveProcess = resolve
			})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse,
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(true),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "echo test",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			void capturedCallbacks.onLine("output\n", processPromise)
			await vi.waitFor(() => expect(task.ask).toHaveBeenCalledWith("command_output", ""))
			await vi.waitFor(() => expect(handleWebviewAskResponse).toHaveBeenCalledWith("yesButtonClicked"))
			expect(processPromise.continue).not.toHaveBeenCalled()
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("output\n", processPromise)
			resolveProcess!()

			await resultPromise

			expect(task.ask).toHaveBeenCalledWith("command_output", "")
			expect(say).toHaveBeenCalledWith("command_output", "output\n", undefined, undefined, undefined, undefined, {
				isNonInteractive: true,
			})
			expect(handleWebviewAskResponse).toHaveBeenCalledWith("yesButtonClicked")
			expect(processPromise.continue).not.toHaveBeenCalled()
		})

		it("auto-clears a fast command_output ask without detaching terminal output capture", async () => {
			const handleWebviewAskResponse = vitest.fn()
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			let resolveProcess: () => void
			const processPromise: any = new Promise<void>((resolve) => {
				resolveProcess = resolve
			})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse,
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "cat >> /tmp/progress.md <<'MD'\n- [x] done\nMD",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			void capturedCallbacks.onLine("first chunk\n", processPromise)
			await vi.waitFor(() => expect(handleWebviewAskResponse).toHaveBeenCalledWith("yesButtonClicked"))

			let settled = false
			void resultPromise.then(() => {
				settled = true
			})
			await new Promise((resolve) => setTimeout(resolve, 10))
			expect(settled).toBe(false)
			expect(processPromise.continue).not.toHaveBeenCalled()

			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("first chunk\nfinal chunk\n", processPromise)
			resolveProcess!()

			const [, toolResult] = await resultPromise

			expect(String(toolResult)).toContain("final chunk")
			expect(task.hasPendingWebviewAskResponse).toHaveReturnedWith(false)
		})

		it("clears a still-pending command_output ask even after the local ask promise settled", async () => {
			const handleWebviewAskResponse = vitest.fn()
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			let resolveProcess: () => void
			const processPromise: any = new Promise<void>((resolve) => {
				resolveProcess = resolve
			})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockResolvedValue({ response: "yesButtonClicked" }),
				say,
				handleWebviewAskResponse,
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(true),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "printf done",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			void capturedCallbacks.onLine("done\n", processPromise)
			await vi.waitFor(() => expect(task.ask).toHaveBeenCalledWith("command_output", ""))
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("done\n", processPromise)
			resolveProcess!()

			await resultPromise

			expect(handleWebviewAskResponse).toHaveBeenCalledWith("yesButtonClicked")
			expect(processPromise.continue).not.toHaveBeenCalled()
		})

		it("finishes when completion is emitted even if continue is missed", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn(),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "python3 -m py_compile a.py && python3 - <<'PY'\nprint('done')\nPY",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("done\n", processPromise)

			const [, toolResult] = await resultPromise

			expect(String(toolResult)).toContain("Exit code: 0")
			expect(task.processQueuedMessages).toHaveBeenCalled()
			expect(processPromise.continue).not.toHaveBeenCalled()
		})

		it("waits for the final command_output message before returning the tool result", async () => {
			let capturedCallbacks: any
			let resolveOutput: () => void
			const outputPersisted = new Promise<void>((resolve) => {
				resolveOutput = resolve
			})
			const say = vitest.fn().mockImplementation(async (type: string) => {
				if (type === "command_output") {
					await outputPersisted
				}
			})
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()
			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn(),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: { deref: () => ({ postMessageToWebview: vitest.fn() }) },
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "ps -eo pid,lstart,cmd | rg VSCodium; python3 - <<'PY'\nprint('done')\nPY",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("done\n", processPromise)
			await Promise.resolve()

			let settled = false
			void resultPromise.then(() => {
				settled = true
			})
			await new Promise((resolve) => setTimeout(resolve, 10))
			expect(settled).toBe(false)

			resolveOutput!()
			await resultPromise
			expect(say).toHaveBeenCalledWith("command_output", "done\n", undefined, undefined, undefined, undefined, {
				isNonInteractive: true,
			})
		})

		it("finishes after shell exit even if the terminal process promise does not resolve", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn(),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command:
					"out=任务记录/check.txt; { python3 - <<'PY'\nprint('ok')\nPY\n} > \"$out\"; printf '%s\\n' \"$out\"",
				terminalShellIntegrationDisabled: false,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })

			const [, toolResult] = await resultPromise

			expect(String(toolResult)).toContain("Exit code: 0")
			expect(processPromise.continue).not.toHaveBeenCalled()
			expect(task.processQueuedMessages).toHaveBeenCalled()
		})

		it("posts a terminal exit status and persists empty output when only shell exit arrives", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				askId: "task-1",
				cwd: "/test/workspace",
				terminalProcess: undefined,
				ask: vitest.fn(),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: { deref: () => ({ postMessageToWebview }) },
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-shell-only",
				command: "./scripts_long_task.sh",
				terminalShellIntegrationDisabled: false,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			vi.useFakeTimers()
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			await vi.advanceTimersByTimeAsync(5_050)

			const [, toolResult] = await resultPromise
			const statuses = postMessageToWebview.mock.calls
				.map(([message]) => message)
				.filter((message) => message.type === "commandExecutionStatus")
				.map((message) => JSON.parse(message.text))

			expect(statuses).toContainEqual({ executionId: "exec-shell-only", status: "exited", exitCode: 0 })
			expect(say).toHaveBeenCalledWith("command_output", "", undefined, undefined, undefined, undefined, {
				isNonInteractive: true,
			})
			expect(String(toolResult)).toContain("Exit code: 0")
			expect(task.processQueuedMessages).toHaveBeenCalled()
			vi.useRealTimers()
		})

		it("does not hang after command completion when final output persistence never settles", async () => {
			vi.useFakeTimers()
			const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
			let capturedCallbacks: any
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()
			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				askId: "task-1",
				cwd: "/test/workspace",
				terminalProcess: undefined,
				ask: vitest.fn(),
				say: vitest.fn().mockImplementation(() => new Promise<undefined>(() => {})),
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: { deref: () => ({ postMessageToWebview: vitest.fn() }) },
			} as unknown as Task

			try {
				const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
					executionId: "exec-persistence-stall",
					command: "pnpm exec vitest run cli-utils-tests",
					terminalShellIntegrationDisabled: false,
				})

				await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
				capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
				capturedCallbacks.onCompleted("26 tests passed\n")
				await vi.advanceTimersByTimeAsync(2_100)

				const [rejected, toolResult] = await resultPromise
				expect(rejected).toBe(false)
				expect(String(toolResult)).toContain("Exit code: 0")
				expect(String(toolResult)).toContain("26 tests passed")
				expect(task.processQueuedMessages).toHaveBeenCalled()
				expect(consoleError).toHaveBeenCalledWith(
					"[ExecuteCommandTool] Final command output persistence did not settle within 2000ms; continuing with the captured tool result.",
				)
			} finally {
				vi.useRealTimers()
				consoleError.mockRestore()
			}
		})

		it("ignores duplicate completion callbacks", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			let capturedCallbacks: any
			const processPromise: any = new Promise<void>(() => {})
			processPromise.continue = vitest.fn()
			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})
			const task = {
				askId: "task-1",
				cwd: "/test/workspace",
				terminalProcess: undefined,
				ask: vitest.fn(),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: { deref: () => ({ postMessageToWebview: vitest.fn() }) },
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-duplicate",
				command: "printf done",
			})
			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("first\n")
			capturedCallbacks.onCompleted("second\n")

			const [, toolResult] = await resultPromise
			expect(String(toolResult)).toContain("first")
			expect(String(toolResult)).not.toContain("second")
			expect(say).toHaveBeenCalledTimes(1)
		})

		it("returns finished tool result with output when force-continue feedback arrives after exit", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			let resolveProcess: () => void
			const processPromise: any = new Promise<void>((resolve) => {
				resolveProcess = resolve
			})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue({
					text: "force continue after long command",
					images: undefined,
				}),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(true),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "python3 - <<'PY'\nprint('long-command-output')\nPY",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			void capturedCallbacks.onLine("long-command-output\n", processPromise)
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			capturedCallbacks.onCompleted("long-command-output\n", processPromise)
			resolveProcess!()

			const [rejected, toolResult] = await resultPromise

			expect(rejected).toBe(false)
			expect(String(toolResult)).toContain("Exit code: 0")
			expect(String(toolResult)).toContain("long-command-output")
			expect(String(toolResult)).toContain("force continue after long command")
			expect(String(toolResult)).not.toContain("still running")
			expect(task.processQueuedMessages).toHaveBeenCalled()
		})

		it("falls back to streamed output when completed payload is empty after continue", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			let capturedCallbacks: any
			let resolveProcess: () => void
			const processPromise: any = new Promise<void>((resolve) => {
				resolveProcess = resolve
			})
			processPromise.continue = vitest.fn()

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: any) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "printf 'streamed-only\\n'",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			void capturedCallbacks.onLine("streamed-only\n", processPromise)
			capturedCallbacks.onShellExecutionComplete({ exitCode: 0 })
			// Simulate continue() detaching listeners so completed payload is empty.
			capturedCallbacks.onCompleted("", processPromise)
			resolveProcess!()

			const [, toolResult] = await resultPromise

			expect(String(toolResult)).toContain("streamed-only")
			expect(String(toolResult)).toContain("Exit code: 0")
		})
		it("attaches pid= after an empty first onCompleted", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			const trackCommandExecutionStatus = vitest.fn()
			let capturedCallbacks:
				| {
						onLine: (lines: string, process: { continue: () => void }) => unknown
						onCompleted: (output: string | undefined) => unknown
						onShellExecutionComplete: (details: { exitCode?: number }) => void
				  }
				| undefined
			const continueFn = vitest.fn()
			let resolveProcess: () => void = () => {}
			const processPromise = Object.assign(
				new Promise<void>((resolve) => {
					resolveProcess = resolve
				}),
				{ continue: continueFn },
			)

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: typeof capturedCallbacks) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview, trackCommandExecutionStatus }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-1",
				command: "bash EXTRA/bash/run_attached_bg.sh",
				purpose: "Keep the attached background process on the rail",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			const livePid = process.pid
			await capturedCallbacks!.onCompleted("")
			capturedCallbacks!.onShellExecutionComplete({ exitCode: 0 })
			void capturedCallbacks!.onLine(`pid=${livePid}\n`, { continue: continueFn })

			await vi.waitFor(() => {
				expect(trackCommandExecutionStatus).toHaveBeenCalledWith(
					"task-1",
					"exec-1",
					"backgrounded",
					expect.any(String),
					livePid,
					"Keep the attached background process on the rail",
				)
			})

			const statusPayloads = postMessageToWebview.mock.calls
				.map((call: unknown[]) => call[0] as { type?: string; text?: string })
				.filter((msg) => msg?.type === "commandExecutionStatus")
				.map((msg) => JSON.parse(msg.text ?? "{}") as { status?: string; pid?: number })

			expect(statusPayloads.some((s) => s.status === "backgrounded")).toBe(true)
			expect(statusPayloads.filter((s) => s.status === "exited" && s.pid === undefined)).toHaveLength(0)

			resolveProcess()
			await resultPromise
		})

		it("posts backgrounded with the started shell pid on continue", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			const trackCommandExecutionStatus = vitest.fn()
			let capturedCallbacks:
				| {
						onLine: (lines: string, process: { continue: () => void }) => unknown
						onCompleted: (output: string | undefined) => unknown
						onShellExecutionComplete: (details: { exitCode?: number }) => void
						onShellExecutionStarted?: (pid: number | undefined) => void
				  }
				| undefined
			const continueFn = vitest.fn()
			let resolveProcess: () => void = () => {}
			const processPromise = Object.assign(
				new Promise<void>((resolve) => {
					resolveProcess = resolve
				}),
				{ continue: continueFn },
			)

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: typeof capturedCallbacks) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockResolvedValue({ response: "messageResponse" }),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview, trackCommandExecutionStatus }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-continue-pid",
				command: "sleep 30",
				purpose: "Keep the long-running sleep on the rail",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			const livePid = process.pid
			capturedCallbacks!.onShellExecutionStarted?.(livePid)
			void capturedCallbacks!.onLine("running\n", processPromise)

			await vi.waitFor(() => {
				expect(trackCommandExecutionStatus).toHaveBeenCalledWith(
					"task-1",
					"exec-continue-pid",
					"backgrounded",
					expect.any(String),
					livePid,
					"Keep the long-running sleep on the rail",
				)
			})
			expect(continueFn).toHaveBeenCalled()

			resolveProcess()
			await resultPromise
		})

		it("attaches pid= after empty onCompleted even with shell integration on", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			const trackCommandExecutionStatus = vitest.fn()
			let capturedCallbacks:
				| {
						onLine: (lines: string, process: { continue: () => void }) => unknown
						onCompleted: (output: string | undefined) => unknown
						onShellExecutionComplete: (details: { exitCode?: number }) => void
				  }
				| undefined
			const continueFn = vitest.fn()
			let resolveProcess: () => void = () => {}
			const processPromise = Object.assign(
				new Promise<void>((resolve) => {
					resolveProcess = resolve
				}),
				{ continue: continueFn },
			)

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: typeof capturedCallbacks) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview, trackCommandExecutionStatus }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-si",
				command: "bash EXTRA/bash/bg_rail_probe.sh",
				purpose: "Keep the background rail probe on the rail",
				terminalShellIntegrationDisabled: false,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			const livePid = process.pid
			await capturedCallbacks!.onCompleted("")
			capturedCallbacks!.onShellExecutionComplete({ exitCode: 0 })
			void capturedCallbacks!.onLine(`pid=${livePid}\n`, { continue: continueFn })

			await vi.waitFor(() => {
				expect(trackCommandExecutionStatus).toHaveBeenCalledWith(
					"task-1",
					"exec-si",
					"backgrounded",
					expect.any(String),
					livePid,
					"Keep the background rail probe on the rail",
				)
			})

			const statusPayloads = postMessageToWebview.mock.calls
				.map((call: unknown[]) => call[0] as { type?: string; text?: string })
				.filter((msg) => msg?.type === "commandExecutionStatus")
				.map((msg) => JSON.parse(msg.text ?? "{}") as { status?: string; pid?: number })

			expect(statusPayloads.some((s) => s.status === "backgrounded")).toBe(true)
			expect(statusPayloads.filter((s) => s.status === "exited" && s.pid === undefined)).toHaveLength(0)

			resolveProcess()
			await resultPromise
		})

		it("does not post pid-less exited after the 5s empty wait, and still attaches a late pid=", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			const trackCommandExecutionStatus = vitest.fn()
			let capturedCallbacks:
				| {
						onLine: (lines: string, process: { continue: () => void }) => unknown
						onCompleted: (output: string | undefined) => unknown
						onShellExecutionComplete: (details: { exitCode?: number }) => void
				  }
				| undefined
			const continueFn = vitest.fn()
			let resolveProcess: () => void = () => {}
			const processPromise = Object.assign(
				new Promise<void>((resolve) => {
					resolveProcess = resolve
				}),
				{ continue: continueFn },
			)

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: typeof capturedCallbacks) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview, trackCommandExecutionStatus }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-5s",
				command: "python3 self_wake.py start",
				purpose: "Keep the self-wake start on the rail",
				terminalShellIntegrationDisabled: true,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			vi.useFakeTimers()
			capturedCallbacks!.onShellExecutionComplete({ exitCode: 0 })
			await vi.advanceTimersByTimeAsync(5_000)
			await vi.advanceTimersByTimeAsync(50)

			const livePid = process.pid
			void capturedCallbacks!.onLine(`pid=${livePid}\n`, { continue: continueFn })
			capturedCallbacks!.onCompleted(`pid=${livePid}\n`)

			await vi.waitFor(() => {
				expect(trackCommandExecutionStatus).toHaveBeenCalledWith(
					"task-1",
					"exec-5s",
					"backgrounded",
					expect.any(String),
					livePid,
					"Keep the self-wake start on the rail",
				)
			})

			const statusPayloads = postMessageToWebview.mock.calls
				.map((call: unknown[]) => call[0] as { type?: string; text?: string })
				.filter((msg) => msg?.type === "commandExecutionStatus")
				.map((msg) => JSON.parse(msg.text ?? "{}") as { status?: string; pid?: number })

			expect(statusPayloads.filter((s) => s.status === "exited")).toHaveLength(0)
			expect(statusPayloads.some((s) => s.status === "backgrounded")).toBe(true)
			expect(continueFn).toHaveBeenCalled()

			resolveProcess()
			await resultPromise
			vi.useRealTimers()
		})

		it("posts exited after the 5s wait when output already streamed and there is no detached pid", async () => {
			const say = vitest.fn().mockResolvedValue(undefined)
			const postMessageToWebview = vitest.fn()
			const trackCommandExecutionStatus = vitest.fn()
			let capturedCallbacks:
				| {
						onLine: (lines: string, process: { continue: () => void }) => unknown
						onCompleted: (output: string | undefined) => unknown
						onShellExecutionComplete: (details: { exitCode?: number }) => void
				  }
				| undefined
			const continueFn = vitest.fn()
			let resolveProcess: () => void = () => {}
			const processPromise = Object.assign(
				new Promise<void>((resolve) => {
					resolveProcess = resolve
				}),
				{ continue: continueFn },
			)

			mockTerminal.runCommand = vitest.fn((_command: string, callbacks: typeof capturedCallbacks) => {
				capturedCallbacks = callbacks
				return processPromise
			})

			const task = {
				ask: vitest.fn().mockImplementation(() => new Promise(() => {})),
				say,
				handleWebviewAskResponse: vitest.fn(),
				hasPendingWebviewAskResponse: vitest.fn().mockReturnValue(false),
				processQueuedMessages: vitest.fn(),
				consumePendingCommandOutputFeedback: vitest.fn().mockReturnValue(undefined),
				consumeCommandOutputFeedbackAlreadyShown: vitest.fn().mockReturnValue(false),
				providerRef: {
					deref: () => ({ postMessageToWebview, trackCommandExecutionStatus }),
				},
				cwd: "/test/workspace",
				taskId: "task-1",
				terminalProcess: undefined,
			} as unknown as Task

			const resultPromise = executeCommandModule.executeCommandInTerminal(task, {
				executionId: "exec-5s-output",
				command: "echo hello",
				purpose: "Echo a short foreground command",
				terminalShellIntegrationDisabled: false,
			})

			await vi.waitFor(() => expect(capturedCallbacks).toBeDefined())
			vi.useFakeTimers()
			void capturedCallbacks!.onLine("hello\n", { continue: continueFn })
			await vi.advanceTimersByTimeAsync(250)
			capturedCallbacks!.onShellExecutionComplete({ exitCode: 0 })
			await vi.advanceTimersByTimeAsync(5_000)
			await vi.advanceTimersByTimeAsync(550)

			const statusPayloads = postMessageToWebview.mock.calls
				.map((call: unknown[]) => call[0] as { type?: string; text?: string })
				.filter((msg) => msg?.type === "commandExecutionStatus")
				.map((msg) => JSON.parse(msg.text ?? "{}") as { status?: string })

			expect(statusPayloads.filter((s) => s.status === "exited")).toHaveLength(1)
			expect(trackCommandExecutionStatus).toHaveBeenCalledWith(
				"task-1",
				"exec-5s-output",
				"exited",
				undefined,
				undefined,
				undefined,
			)

			resolveProcess()
			await resultPromise
			vi.useRealTimers()
		})
	})

	describe("Command execution timeout configuration", () => {
		it("should include timeout parameter in ExecuteCommandOptions", () => {
			// This test verifies that the timeout configuration is properly typed
			// The actual timeout logic is tested in integration tests
			// Note: timeout is stored internally in milliseconds but configured in seconds
			const timeoutSeconds = 15
			const options = {
				executionId: "test-id",
				command: "echo test",
				commandExecutionTimeout: timeoutSeconds * 1000, // Convert to milliseconds
			}

			// Verify the options object has the expected structure
			expect(options.commandExecutionTimeout).toBe(15000)
			expect(typeof options.commandExecutionTimeout).toBe("number")
		})

		it("should handle timeout parameter in function signature", () => {
			// Test that the executeCommandInTerminal function accepts timeout parameter
			// This is a compile-time check that the types are correct
			const mockOptions = {
				executionId: "test-id",
				command: "echo test",
				customCwd: undefined,
				terminalShellIntegrationDisabled: false,
				terminalOutputLineLimit: 500,
				commandExecutionTimeout: 0,
			}

			// Verify all required properties exist
			expect(mockOptions.executionId).toBeDefined()
			expect(mockOptions.command).toBeDefined()
			expect(mockOptions.commandExecutionTimeout).toBeDefined()
		})
	})
})
