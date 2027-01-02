import { beforeEach, describe, expect, it, vi } from "vitest"
import type { ClineProvider } from "../../core/webview/ClineProvider"

const webviewMessageHandler = vi.fn().mockResolvedValue(undefined)
const getVisibleInstance = vi.fn()
const getActiveInstances = vi.fn((): unknown[] => [])
const readFile = vi.fn()
const unlink = vi.fn()
const stat = vi.fn()
const mkdir = vi.fn()
const writeFile = vi.fn()
const rename = vi.fn()

vi.mock("../../core/webview/webviewMessageHandler", () => ({
	webviewMessageHandler: (...args: unknown[]) => webviewMessageHandler(...args),
}))

vi.mock("../../core/webview/ClineProvider", () => ({
	ClineProvider: {
		getVisibleInstance: () => getVisibleInstance(),
		getActiveInstances: () => getActiveInstances(),
	},
}))

vi.mock("fs/promises", () => ({
	readFile: (filePath: string, encoding?: BufferEncoding) => readFile(filePath, encoding),
	unlink: (filePath: string) => unlink(filePath),
	stat: (filePath: string) => stat(filePath),
	mkdir: (...args: unknown[]) => mkdir(...args),
	writeFile: (...args: unknown[]) => writeFile(...args),
	rename: (...args: unknown[]) => rename(...args),
}))

import {
	consumeWakePayloadAfterSidebarReady,
	isFreshWakePayload,
	discardDefaultSendPayload,
	isEmptySiblingConversation,
	parseSendPayloadBody,
	resolveProviderForConversation,
	selectParallelConversation,
	selectSendPayloadForAck,
	sendParallelConversationMessage,
	sendPayloadAndAck,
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
		expect(webviewMessageHandler).toHaveBeenCalledTimes(2)
		expect(provider.postMessageToWebview).not.toHaveBeenCalled()
	})

	it("does not treat a titled restored chat without sessionId as an empty sibling", async () => {
		expect(isEmptySiblingConversation({ title: "自唤醒 skill 与打包安装" })).toBe(false)
		expect(isEmptySiblingConversation({ sessionId: "task-1" })).toBe(false)
		expect(isEmptySiblingConversation(undefined)).toBe(false)
		expect(isEmptySiblingConversation({})).toBe(true)

		const restored = {
			id: "01a2cb12-3f1b-7289-8e17-eb81c5ea9216",
			title: "自唤醒 skill 与打包安装",
			folderPath: "/media/kurz/aleber/vscode/deeptask",
		}
		const getConversation = vi.fn().mockResolvedValue(restored)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
			},
			getTaskFromStack: vi.fn().mockReturnValue(undefined),
			showTaskWithId: vi.fn().mockResolvedValue(undefined),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, restored.id, "你已被自动程序激活")
		expect(webviewMessageHandler).not.toHaveBeenCalledWith(provider, {
			type: "newTask",
			text: "你已被自动程序激活",
		})
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "你已被自动程序激活",
		})
	})

	it("answers only a live webview waiter, not a leftover unanswered history ask", async () => {
		const live = {
			id: "cv-live",
			sessionId: "task-live",
			folderPath: "/media/kurz/aleber/RSI",
		}
		const handleWebviewAskResponse = vi.fn()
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
			getTaskFromStack: vi.fn().mockReturnValue({
				isInitialized: true,
				clineMessages: [{ type: "ask", isAnswered: false }],
				getPendingWebviewAskTs: () => 42,
				handleWebviewAskResponse,
			}),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "follow up")
		expect(focusTask).not.toHaveBeenCalled()
		expect(setActiveConversation).not.toHaveBeenCalled()
		expect(sendUserMessage).not.toHaveBeenCalled()
		expect(handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-live")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "follow up",
		})
	})
	it("host-sends a stacked Task with no live waiter, without focusTask", async () => {
		const live = {
			id: "cv-live",
			sessionId: "task-live",
			folderPath: "/media/kurz/aleber/RSI",
		}
		const handleWebviewAskResponse = vi.fn()
		const continueTaskFromUserMessage = vi.fn().mockResolvedValue(undefined)
		const getConversation = vi.fn().mockResolvedValue(live)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation,
				conversationForSession: vi.fn(),
				setActiveConversation,
				sendUserMessage: vi.fn(),
			},
			focusTask,
			showTaskWithId: vi.fn(),
			getTaskFromStack: vi.fn().mockReturnValue({
				isInitialized: true,
				clineMessages: [{ type: "ask", isAnswered: false }],
				getPendingWebviewAskTs: () => undefined,
				handleWebviewAskResponse,
				continueTaskFromUserMessage,
			}),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "follow up")
		expect(focusTask).not.toHaveBeenCalled()
		expect(handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(continueTaskFromUserMessage).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-live")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "follow up",
		})
	})
	it("host-sends a running task without waiting for pause", async () => {
		const continueTaskFromUserMessage = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-live",
					sessionId: "task-live",
					folderPath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			getTaskFromStack: vi.fn().mockReturnValue({
				isActivelyRunningTaskLoop: () => true,
				getPendingWebviewAskTs: () => undefined,
				continueTaskFromUserMessage,
			}),
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "wake")
		expect(continueTaskFromUserMessage).not.toHaveBeenCalled()
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-live")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "wake",
		})
	})
	it("host-sends a paused live ask via messageResponse", async () => {
		const handleWebviewAskResponse = vi.fn()
		const continueTaskFromUserMessage = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-live",
					sessionId: "task-live",
					folderPath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			getTaskFromStack: vi.fn().mockReturnValue({
				isActivelyRunningTaskLoop: () => true,
				getPendingWebviewAskTs: () => 42,
				handleWebviewAskResponse,
				continueTaskFromUserMessage,
			}),
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "cv-live", "wake")
		expect(handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(continueTaskFromUserMessage).not.toHaveBeenCalled()
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-live")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "wake",
		})
	})
	it("falls back to invoke sendMessage when the child is not on the stack", async () => {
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
		expect(focusTask).not.toHaveBeenCalled()
		expect(sendUserMessage).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-child")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "resume input",
		})
	})

	it("host-sends a host task-id stacked Task without focusTask", async () => {
		const handleWebviewAskResponse = vi.fn()
		const continueTaskFromUserMessage = vi.fn().mockResolvedValue(undefined)
		const getTaskFromStack = vi.fn().mockReturnValue({
			isInitialized: true,
			clineMessages: [{ type: "ask", isAnswered: false }],
			getPendingWebviewAskTs: () => undefined,
			handleWebviewAskResponse,
			continueTaskFromUserMessage,
		})
		const getFocusedChatTask = vi.fn()
		const getCurrentTask = vi.fn()
		const showTaskWithId = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue(undefined),
				conversationForSession: vi.fn().mockReturnValue(undefined),
			},
			showTaskWithId,
			getTaskFromStack,
			getFocusedChatTask,
			getCurrentTask,
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await sendParallelConversationMessage(provider, "01a2b6c4-e2ef-7649-ae6b-3e7080615dc8", "你已被自动程序激活")
		expect(showTaskWithId).toHaveBeenCalledWith("01a2b6c4-e2ef-7649-ae6b-3e7080615dc8")
		expect(handleWebviewAskResponse).not.toHaveBeenCalled()
		expect(continueTaskFromUserMessage).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "你已被自动程序激活",
		})
		expect(getCurrentTask).not.toHaveBeenCalled()
	})

	it("does not wait for a stacked task before resume on cold start", async () => {
		const getTaskFromStack = vi.fn().mockReturnValue(undefined)
		const showTaskWithId = vi.fn().mockResolvedValue(undefined)
		const provider = {
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue(undefined),
				conversationForSession: vi.fn().mockReturnValue(undefined),
			},
			showTaskWithId,
			getTaskFromStack,
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		const started = Date.now()
		await sendParallelConversationMessage(provider, "01a2bbd5-6171-70ad-bf53-99e89866d89c", "你已被自动程序激活")
		expect(Date.now() - started).toBeLessThan(500)
		expect(showTaskWithId).toHaveBeenCalledWith("01a2bbd5-6171-70ad-bf53-99e89866d89c")
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "你已被自动程序激活",
		})
	})
})

describe("parseSendPayloadBody", () => {
	it("reads id and text together from a JSON payload file", () => {
		expect(
			parseSendPayloadBody(
				JSON.stringify({
					id: "01a2bbd5-6171-70ad-bf53-99e89866d89c",
					text: "你已被自动程序激活",
				}),
			),
		).toEqual({
			id: "01a2bbd5-6171-70ad-bf53-99e89866d89c",
			text: "你已被自动程序激活",
		})
	})

	it("treats a plain string as the message body", () => {
		expect(parseSendPayloadBody("你已被自动程序激活")).toEqual({
			text: "你已被自动程序激活",
		})
	})
})

describe("readSendPayload", () => {
	it("does not treat a missing payload path as the message body", async () => {
		const { readSendPayload } = await import("../selectParallelConversation")
		await expect(readSendPayload("/tmp/deeptask-missing-send-payload.json")).resolves.toEqual({
			text: "",
		})
	})
})

describe("consumeWakePayloadAfterSidebarReady", () => {
	beforeEach(() => {
		vi.clearAllMocks()
		getVisibleInstance.mockReturnValue(undefined)
		getActiveInstances.mockReturnValue([])
		readFile.mockReset()
		unlink.mockReset()
		stat.mockReset()
		stat.mockResolvedValue({ isFile: () => true, mtimeMs: Date.now() })
	})

	it("does not consume the payload file when no provider is available", async () => {
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-empty", text: "你已被自动程序激活", createdAt: Date.now() }),
		)
		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1)).resolves.toBe(false)
		expect(unlink).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
	})

	it("does not inject into the visible chat when the sibling is missing", async () => {
		const visible = {
			isViewVisible: true,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue(undefined),
				conversationForSession: vi.fn().mockReturnValue(undefined),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		getVisibleInstance.mockReturnValue(visible)
		getActiveInstances.mockReturnValue([visible])
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-missing", text: "不应打进本对话", token: "ghost-token", createdAt: Date.now() }),
		)
		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1, visible)).resolves.toBe(false)
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(visible.postMessageToWebview).not.toHaveBeenCalled()
		expect(unlink).not.toHaveBeenCalled()
	})

	it("resolveProviderForConversation does not fall back to the visible instance", async () => {
		const visible = {
			isViewVisible: true,
			cwd: "/media/kurz/aleber/vscode/deeptask",
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue(undefined),
				conversationForSession: vi.fn().mockReturnValue(undefined),
			},
		} as unknown as ClineProvider
		getVisibleInstance.mockReturnValue(visible)
		getActiveInstances.mockReturnValue([visible])
		await expect(resolveProviderForConversation("cv-missing", visible)).resolves.toBeUndefined()
	})
	it("sends immediately through a registered provider even if the sidebar is not yet visible", async () => {
		const provider = {
			isViewVisible: false,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-empty",
					folderPath: "/media/kurz/aleber/RSI",
					workspacePath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-empty", text: "你已被自动程序激活", token: "fast-wake", createdAt: Date.now() }),
		)
		unlink.mockResolvedValue(undefined)
		mkdir.mockResolvedValue(undefined)
		writeFile.mockResolvedValue(undefined)
		rename.mockResolvedValue(undefined)
		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1, provider)).resolves.toBe(true)
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "newTask",
			text: "你已被自动程序激活",
		})
		expect(unlink).toHaveBeenCalled()
	})
	it("sends into a running stacked task without waiting for pause", async () => {
		const continueTaskFromUserMessage = vi.fn().mockResolvedValue(undefined)
		const provider = {
			isViewVisible: true,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-live",
					sessionId: "task-live",
					folderPath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			getTaskFromStack: vi.fn().mockReturnValue({
				isActivelyRunningTaskLoop: () => true,
				getPendingWebviewAskTs: () => undefined,
				continueTaskFromUserMessage,
			}),
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-live", text: "wake", token: "busy-token", createdAt: Date.now() }),
		)
		unlink.mockResolvedValue(undefined)
		mkdir.mockResolvedValue(undefined)
		writeFile.mockResolvedValue(undefined)
		rename.mockResolvedValue(undefined)
		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 80, provider)).resolves.toBe(true)
		expect(provider.showTaskWithId).toHaveBeenCalledWith("task-live")
		expect(continueTaskFromUserMessage).not.toHaveBeenCalled()
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "invoke",
			invoke: "sendMessage",
			text: "wake",
		})
		expect(unlink).toHaveBeenCalled()
		expect(writeFile).toHaveBeenCalled()
	})

	it("selects the runner file payload token when URI arguments have no token", () => {
		const filePayload = { id: "cv-empty", text: "wake", token: "runner-file-token" }
		expect(selectSendPayloadForAck({ id: "cv-empty", text: "wake" }, { text: "" }, filePayload)).toBe(filePayload)
	})

	it("writes the payload token ack only after a successful send", async () => {
		const provider = {
			parallelManager: { getConversation: vi.fn(), conversationForSession: vi.fn() },
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		mkdir.mockResolvedValue(undefined)
		writeFile.mockResolvedValue(undefined)
		rename.mockResolvedValue(undefined)

		await sendPayloadAndAck(
			provider,
			"cv-empty",
			"wake",
			{ id: "cv-empty", text: "wake", token: "uri-wake-token" },
			{ appendLine: vi.fn() },
		)

		expect(writeFile).toHaveBeenCalledWith(
			expect.stringContaining("send-ack-uri-wake-token.json."),
			expect.stringContaining('"token":"uri-wake-token"'),
			"utf8",
		)
		expect(rename).toHaveBeenCalledWith(
			expect.stringContaining("send-ack-uri-wake-token.json."),
			expect.stringContaining("send-ack-uri-wake-token.json"),
		)
	})

	it("does not write an ack when sending the wake payload fails", async () => {
		const provider = {
			isViewVisible: true,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-empty",
					folderPath: "/media/kurz/aleber/RSI",
					workspacePath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-empty", text: "wake", token: "failed-wake-token", createdAt: Date.now() }),
		)
		unlink.mockResolvedValue(undefined)
		webviewMessageHandler.mockRejectedValueOnce(new Error("send failed"))

		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1000, provider)).rejects.toThrow(
			"send failed",
		)
		expect(writeFile).not.toHaveBeenCalled()
		expect(rename).not.toHaveBeenCalled()
	})

	it("consumes and sends only after the sidebar is visible", async () => {
		const provider = {
			isViewVisible: true,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-empty",
					folderPath: "/media/kurz/aleber/RSI",
					workspacePath: "/media/kurz/aleber/RSI",
				}),
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])
		readFile.mockResolvedValue(
			JSON.stringify({
				id: "cv-empty",
				text: "你已被自动程序激活",
				token: "wake-token-1",
				createdAt: Date.now(),
			}),
		)
		unlink.mockResolvedValue(undefined)
		mkdir.mockResolvedValue(undefined)
		writeFile.mockResolvedValue(undefined)
		rename.mockResolvedValue(undefined)
		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1000, provider)).resolves.toBe(true)
		expect(unlink).toHaveBeenCalled()
		expect(writeFile).toHaveBeenCalledWith(
			expect.stringContaining("send-ack-wake-token-1.json."),
			expect.stringContaining('"token":"wake-token-1"'),
			"utf8",
		)
		expect(rename).toHaveBeenCalledWith(
			expect.stringContaining("send-ack-wake-token-1.json."),
			expect.stringContaining("send-ack-wake-token-1.json"),
		)
		const dispatch = vi.mocked(webviewMessageHandler).mock.invocationCallOrder[0]
		const ackWrite = writeFile.mock.invocationCallOrder[0]
		expect(dispatch).toBeLessThan(ackWrite)
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "newTask",
			text: "你已被自动程序激活",
		})
	})

	it("treats missing createdAt as stale unless the file mtime is still fresh", () => {
		const now = Date.now()
		expect(isFreshWakePayload({ text: "wake" }, now)).toBe(false)
		expect(isFreshWakePayload({ text: "wake" }, now, now)).toBe(true)
		expect(isFreshWakePayload({ text: "wake" }, now, now - 120_000)).toBe(false)
		expect(isFreshWakePayload({ text: "wake", createdAt: now }, now)).toBe(true)
		expect(isFreshWakePayload({ text: "wake", createdAt: now - 120_000 }, now, now)).toBe(false)
	})

	it("unlinks a stale mtime payload without parsing the prompt body", async () => {
		const appendLine = vi.fn()
		const provider = {
			isViewVisible: true,
			parallelManager: { getConversation: vi.fn(), conversationForSession: vi.fn() },
		} as unknown as ClineProvider
		stat.mockResolvedValue({ isFile: () => true, mtimeMs: Date.now() - 120_000 })
		unlink.mockResolvedValue(undefined)
		readFile.mockRejectedValue(new Error("must not parse stale payload"))
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])

		await expect(consumeWakePayloadAfterSidebarReady({ appendLine }, 20, provider)).resolves.toBe(false)

		expect(unlink).toHaveBeenCalled()
		expect(readFile).not.toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
		expect(appendLine).toHaveBeenCalledWith(expect.stringContaining("unlink without parse"))
	})

	it("does not send a just-consumed payload whose createdAt is stale", async () => {
		const provider = {
			isViewVisible: true,
			parallelManager: { getConversation: vi.fn(), conversationForSession: vi.fn() },
		} as unknown as ClineProvider
		stat.mockResolvedValue({ isFile: () => true, mtimeMs: Date.now() })
		readFile.mockResolvedValue(
			JSON.stringify({ id: "cv-stale", text: "stale wake", createdAt: Date.now() - 120_000 }),
		)
		unlink.mockResolvedValue(undefined)
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])

		await expect(consumeWakePayloadAfterSidebarReady(undefined, 20, provider)).resolves.toBe(false)
		expect(unlink).toHaveBeenCalled()
		expect(webviewMessageHandler).not.toHaveBeenCalled()
	})

	it("sends a just-written payload that omits createdAt when the file mtime is still fresh", async () => {
		const provider = {
			isViewVisible: true,
			parallelManager: {
				getConversation: vi.fn().mockResolvedValue({
					id: "cv-empty",
					folderPath: "/media/kurz/aleber/vscode/deeptask",
					workspacePath: "/media/kurz/aleber/vscode/deeptask",
				}),
				conversationForSession: vi.fn(),
			},
			showTaskWithId: vi.fn(),
			postMessageToWebview: vi.fn(),
		} as unknown as ClineProvider
		stat.mockResolvedValue({ isFile: () => true, mtimeMs: Date.now() })
		readFile.mockResolvedValue(JSON.stringify({ id: "cv-empty", text: "关窗后激活", token: "wake-mtime-1" }))
		unlink.mockResolvedValue(undefined)
		mkdir.mockResolvedValue(undefined)
		writeFile.mockResolvedValue(undefined)
		rename.mockResolvedValue(undefined)
		getVisibleInstance.mockReturnValue(provider)
		getActiveInstances.mockReturnValue([provider])

		await expect(consumeWakePayloadAfterSidebarReady({ appendLine: vi.fn() }, 1000, provider)).resolves.toBe(true)
		expect(webviewMessageHandler).toHaveBeenCalledWith(provider, {
			type: "newTask",
			text: "关窗后激活",
		})
		expect(writeFile).toHaveBeenCalledWith(
			expect.stringContaining("send-ack-wake-mtime-1.json."),
			expect.stringContaining('"token":"wake-mtime-1"'),
			"utf8",
		)
	})
})
