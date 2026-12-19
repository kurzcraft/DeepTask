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

	it("routes a live sibling prompt through that Task's continuation transaction", async () => {
		const live = {
			id: "cv-live",
			sessionId: "task-live",
			folderPath: "/media/kurz/aleber/RSI",
		}
		const getConversation = vi.fn().mockResolvedValue(live)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const sendUserMessage = vi.fn().mockResolvedValue(true)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
				setActiveConversation,
				sendUserMessage,
			},
			focusTask,
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "follow up")
		expect(focusTask).toHaveBeenCalledWith("task-live")
		expect(setActiveConversation).toHaveBeenCalledWith("cv-live")
		expect(sendUserMessage).toHaveBeenCalledWith("task-live", "follow up")
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "parallel.selectConversation",
			text: "cv-live",
		})
		expect(webviewMessageHandler).toHaveBeenCalledTimes(1)
		expect(provider.postMessageToWebview).not.toHaveBeenCalled()
	})
	it("resumes a cancelled child with the prompt in the same transaction", async () => {
		const live = { id: "cv-child", sessionId: "task-child", folderPath: "/workspace" }
		const getConversation = vi.fn().mockResolvedValue(live)
		const sendUserMessage = vi.fn().mockResolvedValue(false)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
				setActiveConversation,
				sendUserMessage,
			},
			focusTask,
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-child", "resume input")
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "parallelSession.resume",
			text: "task-child",
			continuationText: "resume input",
		})
		expect(focusTask).toHaveBeenCalledTimes(1)
		expect(sendUserMessage).toHaveBeenCalledTimes(1)
		expect(webviewMessageHandler).toHaveBeenCalledTimes(2)
	})
})
