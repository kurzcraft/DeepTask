// npx vitest core/webview/__tests__/webviewMessageHandler.parallel.spec.ts

import type { ParallelWorkspace } from "@roo-code/types"

import { webviewMessageHandler } from "../webviewMessageHandler"
import type { ClineProvider } from "../ClineProvider"

vi.mock("../../mentions/resolveImageMentions", () => ({
	resolveImageMentions: vi.fn(async ({ text, images }: { text: string; images?: string[] }) => ({ text, images })),
}))

vi.mock("vscode", () => ({
	window: {
		showWarningMessage: vi.fn(),
		showErrorMessage: vi.fn(),
		showInformationMessage: vi.fn(),
		createTextEditorDecorationType: vi.fn(() => ({ dispose: vi.fn() })),
	},
	workspace: {
		workspaceFolders: [{ uri: { fsPath: "/repo" } }],
	},
}))

vi.mock("../../../i18n", () => ({
	t: vi.fn((key: string) => {
		if (key === "common:answers.yes") {
			return "Yes"
		}
		if (key === "common:answers.delete_directly") {
			return "直接删除"
		}
		if (key === "common:confirmation.delete_workspace") {
			return "Delete workspace?"
		}
		return key
	}),
}))

import * as vscode from "vscode"

const makeWorkspace = (overrides: Partial<ParallelWorkspace> = {}): ParallelWorkspace => ({
	name: "feature",
	path: "/repo/.kilocode/worktrees/feature",
	branch: "deeptask/feature",
	baseBranch: "main",
	status: "available",
	folderPath: "/repo",
	createdAt: 1,
	updatedAt: 1,
	...overrides,
})

describe("webviewMessageHandler - parallel.deleteWorkspace", () => {
	const deleteWorkspace = vi.fn().mockResolvedValue(undefined)
	const moveConversationsToWorkspace = vi.fn().mockResolvedValue(undefined)
	const deleteConversationsInWorkspace = vi.fn().mockResolvedValue([
		{
			id: "cv-1",
			folderPath: "/repo",
			workspacePath: "/repo/.kilocode/worktrees/feature",
			sessionId: "task-1",
			createdAt: 1,
			lastActiveAt: 1,
		},
	])
	const abortAndRemoveTask = vi.fn().mockResolvedValue(undefined)
	const deleteTaskWithId = vi.fn().mockResolvedValue(undefined)
	const broadcast = vi.fn().mockResolvedValue(undefined)
	const switchWorkspace = vi.fn().mockResolvedValue(undefined)

	const provider = {
		parallelManager: {
			getFolders: vi.fn().mockResolvedValue([]),
			folderPathForWorkspace: vi.fn().mockReturnValue("/repo"),
			folderPathForPath: vi.fn().mockReturnValue("/repo"),
			moveConversationsToWorkspace,
			deleteConversationsInWorkspace,
			broadcast,
		},
		workspaceRegistry: {
			get: vi.fn().mockResolvedValue(makeWorkspace()),
		},
		getWorkspaceService: vi.fn().mockReturnValue({ deleteWorkspace }),
		abortAndRemoveTask,
		deleteTaskWithId,
		getCurrentTask: vi.fn().mockReturnValue({ cwd: "/repo/.kilocode/worktrees/feature", switchWorkspace }),
		postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		pendingNewConversation: undefined as { id: string; folderPath: string; workspacePath?: string } | undefined,
	} as unknown as ClineProvider

	beforeEach(() => {
		vi.clearAllMocks()
		provider.pendingNewConversation = undefined
		vi.mocked(provider.workspaceRegistry.get).mockResolvedValue(makeWorkspace())
		vi.mocked(provider.getWorkspaceService).mockReturnValue({ deleteWorkspace } as never)
	})

	test("Yes force-deletes the worktree and moves conversations to main", async () => {
		vi.mocked(vscode.window.showWarningMessage).mockResolvedValue("Yes" as never)

		await webviewMessageHandler(provider, { type: "parallel.deleteWorkspace", text: "feature" })

		expect(vscode.window.showWarningMessage).toHaveBeenCalledWith(
			"Delete workspace?",
			{ modal: true },
			"Yes",
			"直接删除",
		)
		expect(deleteWorkspace).toHaveBeenCalledWith("feature")
		expect(moveConversationsToWorkspace).toHaveBeenCalledWith("/repo/.kilocode/worktrees/feature", "/repo")
		expect(deleteConversationsInWorkspace).not.toHaveBeenCalled()
		expect(switchWorkspace).toHaveBeenCalledWith("/repo")
		expect(broadcast).toHaveBeenCalled()
	})

	test("直接删除 force-deletes the worktree and deletes its conversations", async () => {
		vi.mocked(vscode.window.showWarningMessage).mockResolvedValue("直接删除" as never)

		await webviewMessageHandler(provider, { type: "parallel.deleteWorkspace", text: "feature" })

		expect(deleteWorkspace).toHaveBeenCalledWith("feature")
		expect(deleteConversationsInWorkspace).toHaveBeenCalledWith("/repo/.kilocode/worktrees/feature")
		expect(moveConversationsToWorkspace).not.toHaveBeenCalled()
		expect(abortAndRemoveTask).toHaveBeenCalledWith("task-1")
		expect(deleteTaskWithId).toHaveBeenCalledWith("task-1")
		expect(switchWorkspace).not.toHaveBeenCalled()
		expect(broadcast).toHaveBeenCalled()
	})

	test("switching workspace re-parents the bound conversation of the running task", async () => {
		const syncSessionWorkspace = vi.fn().mockResolvedValue(undefined)
		const conversationForSession = vi.fn().mockReturnValue({ id: "cv-1", sessionId: "task-1" })
		vi.mocked(provider.parallelManager).syncSessionWorkspace = syncSessionWorkspace
		vi.mocked(provider.parallelManager).conversationForSession = conversationForSession
		vi.mocked(provider.getCurrentTask).mockReturnValue({
			cwd: "/repo/.kilocode/worktrees/feature",
			taskId: "task-1",
			switchWorkspace,
		} as never)

		await webviewMessageHandler(provider, { type: "parallel.switchWorkspace", text: "/repo" })

		expect(switchWorkspace).toHaveBeenCalledWith("/repo")
		expect(syncSessionWorkspace).toHaveBeenCalledWith("task-1", "/repo")
		expect(provider.pendingNewConversation).toBeUndefined()
	})

	test("dismissing the confirm dialog does not delete", async () => {
		vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never)

		await webviewMessageHandler(provider, { type: "parallel.deleteWorkspace", text: "feature" })

		expect(deleteWorkspace).not.toHaveBeenCalled()
		expect(broadcast).not.toHaveBeenCalled()
	})
})

describe("webviewMessageHandler - parallel.purgeNonMainWorkspaces", () => {
	const deleteWorkspace = vi.fn().mockResolvedValue(undefined)
	const archiveAndMoveConversationsToWorkspace = vi.fn().mockResolvedValue([])
	const broadcast = vi.fn().mockResolvedValue(undefined)
	const isWorkspaceOccupied = vi.fn().mockResolvedValue(false)
	const switchWorkspace = vi.fn().mockResolvedValue(undefined)
	const feature = makeWorkspace()
	const main = makeWorkspace({ name: "main", path: "/repo" })

	const provider = {
		parallelManager: {
			getFolders: vi.fn().mockResolvedValue([]),
			folderPathForWorkspace: vi.fn().mockReturnValue("/repo"),
			folderPathForPath: vi.fn().mockReturnValue("/repo"),
			archiveAndMoveConversationsToWorkspace,
			isWorkspaceOccupied,
			broadcast,
		},
		workspaceRegistry: {
			load: vi.fn().mockResolvedValue(undefined),
			list: vi.fn().mockReturnValue([main, feature]),
		},
		getWorkspaceService: vi.fn().mockReturnValue({ deleteWorkspace }),
		getCurrentTask: vi.fn().mockReturnValue({ cwd: "/repo", switchWorkspace }),
		postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		pendingNewConversation: undefined as { id: string; folderPath: string; workspacePath?: string } | undefined,
	} as unknown as ClineProvider

	beforeEach(() => {
		vi.clearAllMocks()
		provider.pendingNewConversation = undefined
		vi.mocked(provider.workspaceRegistry.list).mockReturnValue([main, feature])
		vi.mocked(provider.getWorkspaceService).mockReturnValue({ deleteWorkspace } as never)
		isWorkspaceOccupied.mockResolvedValue(false)
	})

	test("archives chats and deletes every non-main worktree without touching main", async () => {
		await webviewMessageHandler(provider, {
			type: "parallel.purgeNonMainWorkspaces",
			values: { folderPath: "/repo" },
		})

		expect(vscode.window.showWarningMessage).not.toHaveBeenCalled()
		expect(archiveAndMoveConversationsToWorkspace).toHaveBeenCalledWith(feature.path, "/repo")
		expect(deleteWorkspace).toHaveBeenCalledWith("feature")
		expect(deleteWorkspace).not.toHaveBeenCalledWith("main")
		expect(broadcast).toHaveBeenCalled()
	})

	test("asks before deleting when a subagent occupies a non-main workspace", async () => {
		isWorkspaceOccupied.mockResolvedValue(true)
		vi.mocked(vscode.window.showWarningMessage).mockResolvedValue(undefined as never)

		await webviewMessageHandler(provider, {
			type: "parallel.purgeNonMainWorkspaces",
			values: { folderPath: "/repo" },
		})

		expect(vscode.window.showWarningMessage).toHaveBeenCalled()
		expect(deleteWorkspace).not.toHaveBeenCalled()
		expect(archiveAndMoveConversationsToWorkspace).not.toHaveBeenCalled()
	})

	test("continues purge after confirming occupied workspaces", async () => {
		isWorkspaceOccupied.mockResolvedValue(true)
		vi.mocked(vscode.window.showWarningMessage).mockResolvedValue("Yes" as never)

		await webviewMessageHandler(provider, {
			type: "parallel.purgeNonMainWorkspaces",
			values: { folderPath: "/repo" },
		})

		expect(vscode.window.showWarningMessage).toHaveBeenCalled()
		expect(archiveAndMoveConversationsToWorkspace).toHaveBeenCalledWith(feature.path, "/repo")
		expect(deleteWorkspace).toHaveBeenCalledWith("feature")
		expect(deleteWorkspace).not.toHaveBeenCalledWith("main")
	})
})

describe("webviewMessageHandler - parallel.archiveFolder", () => {
	const setFolderArchived = vi.fn().mockResolvedValue(undefined)
	const broadcast = vi.fn().mockResolvedValue(undefined)
	const deleteWorkspace = vi.fn().mockResolvedValue(undefined)
	const deleteConversationsInWorkspace = vi.fn().mockResolvedValue([])
	const deleteTaskWithId = vi.fn().mockResolvedValue(undefined)

	const provider = {
		parallelManager: {
			setFolderArchived,
			broadcast,
			deleteConversationsInWorkspace,
		},
		getWorkspaceService: vi.fn().mockReturnValue({ deleteWorkspace }),
		deleteTaskWithId,
	} as unknown as ClineProvider

	beforeEach(() => {
		vi.clearAllMocks()
	})

	test("archives the folder without deleting the repo or conversations", async () => {
		await webviewMessageHandler(provider, {
			type: "parallel.archiveFolder",
			text: "/repo",
			archived: true,
		})

		expect(setFolderArchived).toHaveBeenCalledWith("/repo", true)
		expect(broadcast).toHaveBeenCalled()
		expect(deleteWorkspace).not.toHaveBeenCalled()
		expect(deleteConversationsInWorkspace).not.toHaveBeenCalled()
		expect(deleteTaskWithId).not.toHaveBeenCalled()
	})
})

describe("webviewMessageHandler - pending new conversation", () => {
	test("keeps pendingNewConversation until the new task is stacked", async () => {
		const pending = { id: "cv-new", folderPath: "/repo", workspacePath: "/repo" }
		let pendingDuringCreate: typeof pending | undefined
		const createTask = vi.fn().mockImplementation(async () => {
			pendingDuringCreate = { ...(provider.pendingNewConversation as typeof pending) }
			return { taskId: "task-new" }
		})
		const bindConversation = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const broadcast = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const provider = {
			pendingNewConversation: pending,
			getCurrentTask: vi.fn().mockReturnValue(undefined),
			getState: vi.fn().mockResolvedValue({}),
			cwd: "/repo",
			createTask,
			focusTask,
			parallelManager: { bindConversation, setActiveConversation, broadcast },
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, { type: "newTask", text: "second conversation" })

		expect(pendingDuringCreate).toEqual(pending)
		expect(createTask).toHaveBeenCalledWith("second conversation", undefined, undefined, {
			keepRunningTask: true,
			workspacePath: "/repo",
		})
		expect(provider.pendingNewConversation).toBeUndefined()
		expect(bindConversation).toHaveBeenCalledWith("cv-new", "task-new", "second conversation")
		expect(setActiveConversation).toHaveBeenCalledWith("cv-new")
		expect(focusTask).toHaveBeenCalledWith("task-new")
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({ type: "action", action: "chatButtonClicked" })
		expect(provider.postMessageToWebview).not.toHaveBeenCalledWith({ type: "invoke", invoke: "newChat" })
	})
})

describe("webviewMessageHandler - select live subagent conversation", () => {
	test("focuses the running subagent in the main chat", async () => {
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const broadcast = vi.fn().mockResolvedValue(undefined)
		const getConversation = vi.fn().mockResolvedValue({
			id: "cv-sa",
			folderPath: "/repo",
			workspacePath: "/repo/.kilocode/worktrees/sa",
			sessionId: "sa-1",
		})
		const provider = {
			pendingNewConversation: undefined,
			focusTask,
			getCurrentTask: vi.fn().mockReturnValue({ cwd: "/repo/.kilocode/worktrees/sa" }),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: {
				getConversation,
				setActiveConversation,
				broadcast,
				getSession: vi.fn().mockReturnValue({ sessionId: "sa-1", status: "running" }),
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, { type: "parallel.selectConversation", text: "cv-sa" })

		expect(setActiveConversation).toHaveBeenCalledWith("cv-sa")
		expect(focusTask).toHaveBeenCalledWith("sa-1")
		expect(broadcast).toHaveBeenCalled()
	})

	test("selecting an empty sibling shows the start page instead of the previous chat", async () => {
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const setActiveConversation = vi.fn().mockResolvedValue(undefined)
		const broadcast = vi.fn().mockResolvedValue(undefined)
		const getConversation = vi.fn().mockResolvedValue({
			id: "cv-empty",
			folderPath: "/media/kurz/aleber/RSI",
			workspacePath: "/media/kurz/aleber/RSI",
		})
		const provider = {
			pendingNewConversation: undefined as
				| { id: string; folderPath: string; workspacePath?: string }
				| undefined,
			focusTask,
			getCurrentTask: vi.fn().mockReturnValue({ cwd: "/media/kurz/aleber/RSI", taskId: "old" }),
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: {
				getConversation,
				setActiveConversation,
				broadcast,
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, { type: "parallel.selectConversation", text: "cv-empty" })

		expect(setActiveConversation).toHaveBeenCalledWith("cv-empty")
		expect(focusTask).not.toHaveBeenCalled()
		expect(provider.pendingNewConversation).toEqual({
			id: "cv-empty",
			folderPath: "/media/kurz/aleber/RSI",
			workspacePath: "/media/kurz/aleber/RSI",
		})
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({ type: "invoke", invoke: "newChat" })
		expect(broadcast).toHaveBeenCalled()
	})
})

describe("webviewMessageHandler - askResponse focused-conversation rebuild", () => {
	test("rebuilds the focused stopped conversation before delivering a typed message", async () => {
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const stoppedSubagentTask = {
			taskId: "task-stopped-sa",
			clineMessages: [],
			hasPendingWebviewAskResponse: vi.fn().mockReturnValue(false),
			getPendingWebviewAskTs: vi.fn().mockReturnValue(undefined),
			findMessageByTimestamp: vi.fn().mockReturnValue(undefined),
			isSoftCompletionBoundaryPending: vi.fn().mockReturnValue(false),
			clearStaleWebviewAskResponse: vi.fn(),
			messageQueueService: { clear: vi.fn(), queue: [] },
			continueTaskFromUserMessage: vi.fn().mockResolvedValue(undefined),
			handleWebviewAskResponse: vi.fn(),
			isStreaming: false,
			isTaskLoopActive: false,
		}
		// After focusTask rebuilds the focused conversation's task, the focused
		// lookup returns it and the message is delivered there (not the stack top).
		let focusedTask: unknown = undefined
		const backgroundParentTask = {
			taskId: "task-parent-bg",
			clineMessages: [],
			hasPendingWebviewAskResponse: vi.fn().mockReturnValue(false),
			getPendingWebviewAskTs: vi.fn().mockReturnValue(undefined),
			findMessageByTimestamp: vi.fn().mockReturnValue(undefined),
			isStreaming: true,
		}
		const provider = {
			pendingNewConversation: undefined,
			focusTask,
			getState: vi.fn().mockResolvedValue({}),
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			cancelTask: vi.fn().mockResolvedValue(undefined),
			setPendingCancelledTaskContinuation: vi.fn(),
			getFocusedChatTask: vi.fn(() => focusedTask as never),
			getCurrentTask: vi.fn(() => backgroundParentTask as never),
			// The focused conversation points at the stopped subagent's session.
			parallelManager: {
				focusedConversationId: "cv-stopped-sa",
				getConversationById: vi.fn().mockReturnValue({
					id: "cv-stopped-sa",
					sessionId: "task-stopped-sa",
					folderPath: "/repo",
					workspacePath: "/repo",
				}),
			},
		} as unknown as ClineProvider
		focusTask.mockImplementation(async () => {
			focusedTask = stoppedSubagentTask
		})

		await webviewMessageHandler(provider, {
			type: "askResponse",
			askResponse: "messageResponse",
			text: "hello after stop",
		})

		expect(focusTask).toHaveBeenCalledWith("task-stopped-sa")
		// No ghost: the message must not create a brand-new top-level task.
		const createTask = vi.fn()
		;(provider as unknown as { createTask?: unknown }).createTask = createTask
		expect(createTask).not.toHaveBeenCalled()
	})

	test("parallel resume answers only the focused task's pending resume ask", async () => {
		const resumeTask = {
			taskId: "task-resume-sa",
			subagent: { sessionId: "task-resume-sa" },
			cwd: "/repo/sa",
			getPendingWebviewAskTs: vi.fn().mockReturnValue(123),
			findMessageByTimestamp: vi.fn().mockReturnValue({
				ts: 123,
				type: "ask",
				ask: "resume_task",
				partial: false,
			}),
			handleWebviewAskResponse: vi.fn().mockResolvedValue(undefined),
		}
		const parentTask = {
			taskId: "task-parent",
			handleWebviewAskResponse: vi.fn(),
		}
		const provider = {
			focusTask: vi.fn().mockResolvedValue(undefined),
			getCurrentTask: vi.fn().mockReturnValue(resumeTask),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: {
				conversationForSession: vi.fn().mockReturnValue({
					id: "cv-resume-sa",
					sessionId: "task-resume-sa",
				}),
				setActiveConversation: vi.fn().mockResolvedValue(undefined),
				markSessionRunning: vi.fn(),
				broadcast: vi.fn().mockResolvedValue(undefined),
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, {
			type: "parallelSession.resume",
			text: "task-resume-sa",
			continuationText: "resume answer",
		})

		expect(resumeTask.handleWebviewAskResponse).toHaveBeenCalledWith("messageResponse", "resume answer", [])
		expect(parentTask.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	test("parallel resume rebuilds and starts a cancelled child without a pending resume ask", async () => {
		const stoppedTask = {
			taskId: "task-cancelled-sa",
			subagent: { sessionId: "task-cancelled-sa" },
			abandoned: true,
			abortReason: "user_cancelled",
			getPendingWebviewAskTs: vi.fn().mockReturnValue(undefined),
			findMessageByTimestamp: vi.fn(),
		}
		const resumedTask = {
			taskId: "task-cancelled-sa",
			subagent: { sessionId: "task-cancelled-sa" },
			cwd: "/repo/sa",
			resumeTaskFromHistory: vi.fn().mockResolvedValue(undefined),
		}
		let focusedTask: typeof stoppedTask | typeof resumedTask = stoppedTask
		const getTaskWithId = vi.fn().mockResolvedValue({ historyItem: { id: "task-cancelled-sa" } })
		const createTaskWithHistoryItem = vi.fn().mockImplementation(async (_history: unknown, options: unknown) => {
			expect(options).toEqual({ startTask: false, keepRunningTask: true })
			focusedTask = resumedTask
		})
		const markSessionRunning = vi.fn()
		const provider = {
			focusTask: vi.fn().mockResolvedValue(undefined),
			getCurrentTask: vi.fn(() => focusedTask),
			getTaskWithId,
			createTaskWithHistoryItem,
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: {
				conversationForSession: vi.fn().mockReturnValue({
					id: "cv-cancelled-sa",
					sessionId: "task-cancelled-sa",
				}),
				setActiveConversation: vi.fn().mockResolvedValue(undefined),
				markSessionRunning,
				broadcast: vi.fn().mockResolvedValue(undefined),
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, {
			type: "parallelSession.resume",
			text: "task-cancelled-sa",
			continuationText: "resume with this input",
		})

		expect(getTaskWithId).toHaveBeenCalledWith("task-cancelled-sa")
		expect(createTaskWithHistoryItem).toHaveBeenCalledWith(
			{ id: "task-cancelled-sa" },
			{ startTask: false, keepRunningTask: true },
		)
		expect(resumedTask.resumeTaskFromHistory).toHaveBeenCalledWith({
			text: "resume with this input",
			images: [],
		})
		expect(markSessionRunning).toHaveBeenCalledWith("task-cancelled-sa", resumedTask)
	})

	test("routes the first new-chat payload away from a stale stack-top task", async () => {
		const createTask = vi.fn().mockResolvedValue(undefined)
		const staleTask = {
			getPendingWebviewAskTs: vi.fn().mockReturnValue(123),
			findMessageByTimestamp: vi.fn(),
			handleWebviewAskResponse: vi.fn(),
			messageQueueService: { clear: vi.fn() },
		}
		const provider = {
			pendingNewConversation: { id: "new-chat", folderPath: "/repo" },
			getCurrentTask: vi.fn().mockReturnValue(staleTask),
			getState: vi.fn().mockResolvedValue({ maxImageFileSize: 10_000_000, maxTotalImageSize: 20_000_000 }),
			createTask,
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: undefined,
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, {
			type: "askResponse",
			askResponse: "messageResponse",
			text: "first prompt",
		})

		expect(createTask).toHaveBeenCalledWith("first prompt", undefined)
		expect(staleTask.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	test("does not answer a non-resume ask from the parallel resume action", async () => {
		const task = {
			taskId: "task-resume-sa",
			subagent: { sessionId: "task-resume-sa" },
			cwd: "/repo/sa",
			getPendingWebviewAskTs: vi.fn().mockReturnValue(123),
			findMessageByTimestamp: vi.fn().mockReturnValue({
				ts: 123,
				type: "ask",
				ask: "tool",
				partial: false,
			}),
			handleWebviewAskResponse: vi.fn(),
		}
		const provider = {
			focusTask: vi.fn().mockResolvedValue(undefined),
			getCurrentTask: vi.fn().mockReturnValue(task),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			parallelManager: {
				conversationForSession: vi.fn().mockReturnValue({
					id: "cv-resume-sa",
					sessionId: "task-resume-sa",
				}),
				setActiveConversation: vi.fn().mockResolvedValue(undefined),
				markSessionRunning: vi.fn(),
				broadcast: vi.fn().mockResolvedValue(undefined),
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, { type: "parallelSession.resume", text: "task-resume-sa" })

		expect(task.handleWebviewAskResponse).not.toHaveBeenCalled()
	})

	test("does not rebuild when the focused conversation's task is already current", async () => {
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const liveTask = {
			taskId: "task-focused",
			clineMessages: [],
			hasPendingWebviewAskResponse: vi.fn().mockReturnValue(true),
			getPendingWebviewAskTs: vi.fn().mockReturnValue(undefined),
			findMessageByTimestamp: vi.fn().mockReturnValue(undefined),
			isSoftCompletionBoundaryPending: vi.fn().mockReturnValue(false),
			clearStaleWebviewAskResponse: vi.fn(),
			messageQueueService: { clear: vi.fn(), queue: [] },
			continueTaskFromUserMessage: vi.fn().mockResolvedValue(undefined),
			handleWebviewAskResponse: vi.fn(),
			isStreaming: true,
		}
		const provider = {
			pendingNewConversation: undefined,
			focusTask,
			getState: vi.fn().mockResolvedValue({}),
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
			postMessageToWebview: vi.fn().mockResolvedValue(undefined),
			cancelTask: vi.fn().mockResolvedValue(undefined),
			setPendingCancelledTaskContinuation: vi.fn(),
			getFocusedChatTask: vi.fn().mockReturnValue(liveTask as never),
			getCurrentTask: vi.fn().mockReturnValue(liveTask as never),
			parallelManager: {
				focusedConversationId: "cv-focused",
				getConversationById: vi.fn().mockReturnValue({
					id: "cv-focused",
					sessionId: "task-focused",
					folderPath: "/repo",
					workspacePath: "/repo",
				}),
			},
		} as unknown as ClineProvider

		await webviewMessageHandler(provider, {
			type: "askResponse",
			askResponse: "messageResponse",
			text: "normal send",
		})

		expect(focusTask).not.toHaveBeenCalled()
	})
})
