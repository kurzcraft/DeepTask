// kilocode_change - new file
import { describe, it, expect, vi, beforeEach } from "vitest"
import * as vscode from "vscode"

import {
	captureScreenshotWithComment,
	darwinCaptureCommand,
	encodeImageBuffer,
	linuxCaptureCandidates,
	promptScreenshotComment,
	windowsCaptureCommand,
	type CaptureScreenshotDeps,
} from "../capture-screenshot"

vi.mock("vscode", () => ({
	window: {
		showInputBox: vi.fn(),
		showWarningMessage: vi.fn(),
		withProgress: vi.fn(),
	},
	ProgressLocation: {
		Notification: 15,
	},
}))

vi.mock("../../../i18n", () => ({
	t: vi.fn((key: string) => key),
}))

function createDeps(overrides: Partial<CaptureScreenshotDeps> = {}): CaptureScreenshotDeps {
	return {
		execFile: vi.fn(),
		showWarningMessage: vi.fn(),
		withProgress: vi.fn(async (_opts, task) => task({ report() {} } as never)),
		platform: "linux",
		tmpdir: () => "/tmp",
		readFile: vi.fn(),
		unlink: vi.fn().mockResolvedValue(undefined),
		stat: vi.fn(),
		now: () => 123,
		...overrides,
	}
}

describe("capture screenshot helpers", () => {
	it("encodes png buffers as data URIs", () => {
		expect(encodeImageBuffer(Buffer.from("abc"), ".png")).toBe("data:image/png;base64,YWJj")
		expect(encodeImageBuffer(Buffer.from("abc"), ".jpg")).toBe("data:image/jpeg;base64,YWJj")
	})

	it("uses region capture tools on linux and native tools on other platforms", () => {
		expect(linuxCaptureCandidates("/tmp/shot.png")).toEqual([
			{ cmd: "gnome-screenshot", args: ["-a", "-f", "/tmp/shot.png"] },
			{ cmd: "import", args: ["/tmp/shot.png"] },
		])
		expect(darwinCaptureCommand("/tmp/shot.png")).toEqual({
			cmd: "screencapture",
			args: ["-i", "-t", "png", "/tmp/shot.png"],
		})
		expect(windowsCaptureCommand("/tmp/shot.png").cmd).toBe("powershell.exe")
	})
})

describe("captureScreenshotWithComment", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("returns the captured image before any comment UI", async () => {
		const deps = createDeps({
			execFile: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }),
			stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 12 }),
			readFile: vi.fn().mockResolvedValue(Buffer.from("png-bytes")),
		})

		const result = await captureScreenshotWithComment(deps)

		expect(result).toEqual({
			status: "ok",
			image: encodeImageBuffer(Buffer.from("png-bytes")),
		})
		expect(deps.execFile).toHaveBeenCalledWith(
			"gnome-screenshot",
			["-a", "-f", "/tmp/deeptask-screenshot-123.png"],
			expect.objectContaining({ timeout: expect.any(Number) }),
		)
		expect(deps.unlink).toHaveBeenCalledWith("/tmp/deeptask-screenshot-123.png")
		expect(vscode.window.showInputBox).not.toHaveBeenCalled()
		expect(vscode.window.showWarningMessage).not.toHaveBeenCalled()
	})

	it("falls back to import when gnome-screenshot is missing", async () => {
		const missing = Object.assign(new Error("missing"), { code: "ENOENT" })
		const execFile = vi.fn().mockRejectedValueOnce(missing).mockResolvedValueOnce({ stdout: "", stderr: "" })
		const deps = createDeps({
			execFile,
			stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 8 }),
			readFile: vi.fn().mockResolvedValue(Buffer.from("fallback")),
		})

		const result = await captureScreenshotWithComment(deps)

		expect(result.status).toBe("ok")
		expect(execFile).toHaveBeenNthCalledWith(1, "gnome-screenshot", expect.any(Array), expect.any(Object))
		expect(execFile).toHaveBeenNthCalledWith(2, "import", ["/tmp/deeptask-screenshot-123.png"], expect.any(Object))
	})

	it("treats a cancelled region selection as cancelled", async () => {
		const cancelled = Object.assign(new Error("cancel"), { code: 1 })
		const deps = createDeps({
			execFile: vi.fn().mockRejectedValue(cancelled),
			stat: vi.fn().mockRejectedValue(new Error("missing")),
		})

		await expect(captureScreenshotWithComment(deps)).resolves.toEqual({ status: "cancelled" })
		expect(deps.showWarningMessage).not.toHaveBeenCalled()
		expect(vscode.window.showInputBox).not.toHaveBeenCalled()
	})

	it("reports unavailable when no screenshot tool exists", async () => {
		const missing = Object.assign(new Error("missing"), { code: "ENOENT" })
		const deps = createDeps({
			execFile: vi.fn().mockRejectedValue(missing),
		})

		await expect(captureScreenshotWithComment(deps)).resolves.toEqual({ status: "unavailable" })
		expect(deps.showWarningMessage).toHaveBeenCalledWith("common:screenshot.unavailable")
	})

	it("uses screencapture on macOS", async () => {
		const deps = createDeps({
			platform: "darwin",
			execFile: vi.fn().mockResolvedValue({ stdout: "", stderr: "" }),
			stat: vi.fn().mockResolvedValue({ isFile: () => true, size: 2 }),
			readFile: vi.fn().mockResolvedValue(Buffer.from("osx")),
		})

		const result = await captureScreenshotWithComment(deps)

		expect(result.status).toBe("ok")
		expect(deps.execFile).toHaveBeenCalledWith(
			"screencapture",
			["-i", "-t", "png", "/tmp/deeptask-screenshot-123.png"],
			expect.any(Object),
		)
	})
})

describe("promptScreenshotComment", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("returns a trimmed comment", async () => {
		vi.mocked(vscode.window.showInputBox).mockResolvedValue("  focus the red button  ")

		await expect(promptScreenshotComment()).resolves.toBe("focus the red button")
		expect(vscode.window.showInputBox).toHaveBeenCalledWith(
			expect.objectContaining({
				ignoreFocusOut: true,
				title: "common:screenshot.commentTitle",
			}),
		)
	})

	it("drops blank or cancelled comments", async () => {
		vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce("   ")
		await expect(promptScreenshotComment()).resolves.toBeUndefined()

		vi.mocked(vscode.window.showInputBox).mockResolvedValueOnce(undefined)
		await expect(promptScreenshotComment()).resolves.toBeUndefined()
	})
})
