import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClineProvider } from "../../core/webview/ClineProvider"

const webviewMessageHandler = vi.fn().mockResolvedValue(undefined)

vi.mock("../../core/webview/webviewMessageHandler", () => ({
	webviewMessageHandler: (...args: unknown[]) => webviewMessageHandler(...args),
}))

import {
	selectParallelConversation,
	sendParallelConversationMessage,
} from "../selectParallelConversation"

describe("selectParallelConversation", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("clicks the empty sibling through parallel.selectConversation, not setActiveConversation", async () => {
		const getConversation = vi.fn().mockResolvedValue({
			id: "cv-empty",
			folderPath: "/media/kurz/aleber/RSI",
			workspacePath: "/media/kurz/aleber/RSI",
		})
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider

		await expect(selectParallelConversation(provider, "cv:cv-empty")).resolves.toBe("cv-empty")
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "parallel.selectConversation",
			text: "cv-empty",
		})
		expect(provider.showTaskWithId).not.toHaveBeenCalled()
	})

	it("sends the first empty-sibling message as newTask so pendingNewConversation binds it", async () => {
		const empty = {
			id: "cv-empty",
			folderPath: "/media/kurz/aleber/RSI",
			workspacePath: "/media/kurz/aleber/RSI",
		}
		const getConversation = vi.fn().mockResolvedValue(empty)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-empty", "续1")
		expect(webviewMessageHandler).toHaveBeenNthCalledWith(1, provider, {
			type: "parallel.selectConversation",
			text: "cv-empty",
		})
		expect(webviewMessageHandler).toHaveBeenNthCalledWith(2, provider, {
			type: "newTask",
			text: "续1",
		})
		expect(provider.postMessageToWebview).not.toHaveBeenCalled()
	})

	it("does not clipboard-paste into a live sibling; it uses sendMessage invoke", async () => {
		const live = {
			id: "cv-live",
			sessionId: "task-live",
			folderPath: "/media/kurz/aleber/RSI",
		}
		const getConversation = vi.fn().mockResolvedValue(live)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "follow up")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "follow up",
		})
		expect(webviewMessageHandler).not.toHaveBeenCalledWith(provider, {
			type: "newTask",
			text: "follow up",
		})
	})
})
