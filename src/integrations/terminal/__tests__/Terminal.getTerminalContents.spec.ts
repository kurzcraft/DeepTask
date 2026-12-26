import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { executeCommand, readText, writeText } = vi.hoisted(() => ({
	executeCommand: vi.fn<(command: string) => Promise<void>>(async () => undefined),
	readText: vi.fn(async () => ""),
	writeText: vi.fn(async () => undefined),
}))

vi.mock("vscode", () => ({
	commands: { executeCommand },
	env: { clipboard: { readText, writeText } },
}))

import { Terminal } from "../Terminal"

function lastCommand(): string | undefined {
	const calls = executeCommand.mock.calls
	return calls[calls.length - 1]?.[0]
}

describe("Terminal.getTerminalContents viewport restore", () => {
	beforeEach(() => {
		executeCommand.mockClear()
		executeCommand.mockImplementation(async () => undefined)
		readText.mockReset()
		writeText.mockReset()
		readText.mockResolvedValueOnce("old-clipboard").mockResolvedValueOnce("prompt$\noutput\nprompt$")
		writeText.mockResolvedValue(undefined)
	})

	afterEach(() => {
		vi.clearAllMocks()
	})

	it("scrolls to the bottom after selectAll clipboard recovery", async () => {
		const contents = await Terminal.getTerminalContents(-1)

		expect(contents).toContain("output")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.selectAll")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.copySelection")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.clearSelection")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.scrollToBottom")
		expect(lastCommand()).toBe("workbench.action.terminal.scrollToBottom")
	})

	it("still scrolls to the bottom when clipboard recovery throws", async () => {
		executeCommand.mockImplementation(async (command: string) => {
			if (command === "workbench.action.terminal.copySelection") {
				throw new Error("copy failed")
			}
		})

		await expect(Terminal.getTerminalContents(1)).rejects.toThrow("copy failed")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.selectToPreviousCommand")
		expect(executeCommand).toHaveBeenCalledWith("workbench.action.terminal.scrollToBottom")
		expect(lastCommand()).toBe("workbench.action.terminal.scrollToBottom")
	})

	it("keeps the captured LOG=/EXIT= tail so the model does not need the log file", async () => {
		readText.mockReset()
		readText.mockResolvedValueOnce("old-clipboard").mockResolvedValueOnce(
			["prompt$", "running...", "LOG=EXTRA/output/run.log", "EXIT=0"].join("\n"),
		)

		const contents = await Terminal.getTerminalContents(-1)

		expect(contents).toContain("LOG=EXTRA/output/run.log")
		expect(contents).toContain("EXIT=0")
		expect(contents.trim().endsWith("EXIT=0")).toBe(true)
	})
})
