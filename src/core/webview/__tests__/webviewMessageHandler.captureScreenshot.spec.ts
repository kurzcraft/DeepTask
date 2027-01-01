// kilocode_change - new file
vi.mock("../../../api/providers/fetchers/modelCache")
vi.mock("vscode")
vi.mock("../../../integrations/misc/capture-screenshot", () => ({
	captureScreenshotWithComment: vi.fn(),
}))

import * as vscode from "vscode"
import { webviewMessageHandler } from "../webviewMessageHandler"
import type { ClineProvider } from "../ClineProvider"
import { captureScreenshotWithComment } from "../../../integrations/misc/capture-screenshot"

describe("webviewMessageHandler - captureScreenshot", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		vi.mocked(vscode.commands.executeCommand).mockResolvedValue(undefined)
	})

	it("opens the overlay editor instead of ingesting the raw screenshot", async () => {
		vi.mocked(captureScreenshotWithComment).mockResolvedValue({
			status: "ok",
			image: "data:image/png;base64,abc",
		})

		const postMessageToWebview = vi.fn().mockResolvedValue(undefined)
		const mockProvider = {
			postMessageToWebview,
		} as unknown as ClineProvider

		await webviewMessageHandler(mockProvider, { type: "captureScreenshot" } as any)

		expect(vscode.commands.executeCommand).toHaveBeenCalled()
		expect(postMessageToWebview).toHaveBeenCalledWith({
			type: "openScreenshotAnnotate",
			image: "data:image/png;base64,abc",
		})
		expect(postMessageToWebview).not.toHaveBeenCalledWith(expect.objectContaining({ type: "selectedImages" }))
		expect(postMessageToWebview).not.toHaveBeenCalledWith(expect.objectContaining({ type: "insertTextToChatArea" }))
	})

	it("still opens the overlay when focusing the panel fails", async () => {
		vi.mocked(captureScreenshotWithComment).mockResolvedValue({
			status: "ok",
			image: "data:image/png;base64,abc",
		})
		vi.mocked(vscode.commands.executeCommand).mockRejectedValue(new Error("no panel"))

		const postMessageToWebview = vi.fn().mockResolvedValue(undefined)
		const mockProvider = {
			postMessageToWebview,
		} as unknown as ClineProvider

		await webviewMessageHandler(mockProvider, { type: "captureScreenshot" } as any)

		expect(postMessageToWebview).toHaveBeenCalledWith({
			type: "openScreenshotAnnotate",
			image: "data:image/png;base64,abc",
		})
	})

	it("does not open the overlay when capture is cancelled", async () => {
		vi.mocked(captureScreenshotWithComment).mockResolvedValue({ status: "cancelled" })
		const postMessageToWebview = vi.fn().mockResolvedValue(undefined)
		const mockProvider = {
			postMessageToWebview,
		} as unknown as ClineProvider

		await webviewMessageHandler(mockProvider, { type: "captureScreenshot" } as any)

		expect(postMessageToWebview).not.toHaveBeenCalled()
	})
})
