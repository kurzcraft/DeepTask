// kilocode_change - new file
import { describe, it, expect, vi, beforeEach } from "vitest"
import { ClineProvider } from "../ClineProvider"

function makeProvider(overrides?: Record<string, unknown>) {
	const create = vi.fn().mockResolvedValue({
		name: "isolated",
		path: "/repo/.kilocode/worktrees/isolated",
	})
	const claim = vi.fn()
	const provider: any = {
		cwd: "/repo",
		pendingNewConversation: undefined,
		getState: vi.fn().mockResolvedValue({ agentWorkspaceManagementEnabled: true }),
		getWorkspaceService: vi.fn().mockReturnValue({ create, claim }),
		incrementalImageOmitter: { invalidate: vi.fn() },
		postMessageToWebview: vi.fn(),
		log: vi.fn(),
		parallelManager: {
			getFolders: vi.fn().mockResolvedValue([]),
			folderPathForPath: vi.fn().mockReturnValue("/repo"),
			occupantsOf: vi.fn().mockResolvedValue([]),
			updateConversationWorkspace: vi.fn(),
			broadcast: vi.fn(),
			getSession: vi.fn(),
			conversationForSession: vi.fn(),
			setActiveConversation: vi.fn(),
		},
		...overrides,
	}
	Object.setPrototypeOf(provider, ClineProvider.prototype)
	return { provider, create, claim }
}

describe("ClineProvider workspace routing", () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it("does not relocate when occupancy excepts the assigned write subagent", async () => {
		const assigned = "/repo/.kilocode/worktrees/928-workspace-routing"
		const { provider, create } = makeProvider()
		provider.parallelManager.occupantsOf.mockResolvedValue([])
		const task = { taskId: "child-1", cwd: assigned, subagent: { sessionId: "child-1" } }

		const result = await provider.ensureUnoccupiedWorkspace({
			workspacePath: assigned,
			task,
		})

		expect(provider.parallelManager.occupantsOf).toHaveBeenCalledWith(assigned, {
			taskId: "child-1",
			conversationId: undefined,
		})
		expect(create).not.toHaveBeenCalled()
		expect(result.path).toBe(assigned)
	})

	it("does not isolate a second writer; occupancy stays informational", async () => {
		const assigned = "/repo/.kilocode/worktrees/child-ws"
		const { provider, create } = makeProvider()
		provider.parallelManager.occupantsOf.mockResolvedValue([{ kind: "subagent", id: "other-child" }])
		const task = { taskId: "new-task", cwd: assigned, switchWorkspace: vi.fn() }

		const result = await provider.ensureUnoccupiedWorkspace({
			workspacePath: assigned,
			task,
			conversationId: "cv-new",
		})

		expect(create).not.toHaveBeenCalled()
		expect(task.switchWorkspace).not.toHaveBeenCalled()
		expect(result.path).toBe(assigned)
		expect(result.occupants).toEqual([{ kind: "subagent", id: "other-child" }])
	})

	it("keeps a later writer on the requested workspace when the first occupant is live", async () => {
		const { provider, create } = makeProvider()
		provider.parallelManager.occupantsOf.mockResolvedValue([{ kind: "conversation", id: "cv-first", label: "first" }])
		const first = { taskId: "task-first", cwd: "/repo", switchWorkspace: vi.fn() }
		const later = { taskId: "task-later", cwd: "/repo", switchWorkspace: vi.fn() }

		const result = await provider.ensureUnoccupiedWorkspace({
			workspacePath: "/repo",
			task: later,
			conversationId: "cv-later",
		})

		expect(create).not.toHaveBeenCalled()
		expect(later.switchWorkspace).not.toHaveBeenCalled()
		expect(first.switchWorkspace).not.toHaveBeenCalled()
		expect(result.path).toBe("/repo")
		expect(result.occupants).toEqual([{ kind: "conversation", id: "cv-first", label: "first" }])
	})

	it("createTask treats keepRunning siblings as independent roots", () => {
		const src = ClineProvider.prototype.createTask.toString()
		expect(src).toMatch(/parentTask\.rootTask\s*\?\?\s*parentTask/)
		expect(src).not.toMatch(/this\.clineStack\.length\s*>\s*0\s*\?\s*this\.clineStack\[0\]/)
	})

	it("focusTask exits the pending empty-chat state before publishing a restored task", async () => {
		const task = {
			taskId: "task-scientist",
			cwd: "/repo",
			getTaskApiConfigName: vi.fn().mockResolvedValue(undefined),
		}
		const { provider } = makeProvider({
			pendingNewConversation: { id: "cv-new", folderPath: "/repo" },
			clineStack: [task],
			getCurrentTask: vi.fn(() => task),
			bindTaskToAssignedWorkspace: vi.fn().mockResolvedValue(undefined),
			restoreFocusedTaskProviderProfile: vi.fn().mockResolvedValue(undefined),
			restoreFocusedTaskMode: vi.fn().mockResolvedValue(undefined),
			replayFocusedTaskLiveCommands: vi.fn(),
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
		})
		provider.parallelManager.conversationForSession.mockReturnValue({ id: "cv-scientist", sessionId: task.taskId })
		provider.parallelManager.focusedConversationId = "cv-scientist"
		provider.parallelManager.getConversationById = vi.fn(() => ({ sessionId: task.taskId }))

		expect(provider.getFocusedChatTask()).toBeUndefined()

		await provider.focusTask(task.taskId)

		expect(provider.pendingNewConversation).toBeUndefined()
		expect(provider.getFocusedChatTask()).toBe(task)
		expect(provider.postStateToWebview).toHaveBeenCalled()
	})

	it("focusTask paints the focused transcript before restoring sticky chrome", async () => {
		const task = {
			taskId: "task-idle",
			cwd: "/repo",
			getTaskApiConfigName: vi.fn().mockResolvedValue(undefined),
		}
		const order: string[] = []
		const { provider } = makeProvider({
			clineStack: [task],
			getCurrentTask: vi.fn(() => task),
			bindTaskToAssignedWorkspace: vi.fn().mockResolvedValue(undefined),
			restoreFocusedTaskProviderProfile: vi.fn(async () => {
				order.push("restoreProfile")
			}),
			restoreFocusedTaskMode: vi.fn(async () => {
				order.push("restoreMode")
			}),
			replayFocusedTaskLiveCommands: vi.fn(() => {
				order.push("replayCommands")
			}),
			postStateToWebview: vi.fn(async () => {
				order.push("postState")
			}),
			postMessageToWebview: vi.fn(async () => {
				order.push("chatButton")
			}),
		})
		provider.parallelManager.conversationForSession.mockReturnValue({
			id: "cv-idle",
			sessionId: task.taskId,
		})

		await provider.focusTask(task.taskId)

		expect(order.slice(0, 3)).toEqual(["postState", "replayCommands", "chatButton"])
		expect(order.indexOf("restoreProfile")).toBeGreaterThan(order.indexOf("postState"))
		expect(order.indexOf("restoreMode")).toBeGreaterThan(order.indexOf("postState"))
	})

	it("focusTask rebinds a restored subagent to its assigned worktree instead of UI cwd", async () => {
		const assigned = "/repo/.kilocode/worktrees/928-workspace-routing"
		const switchWorkspace = vi.fn()
		const task = {
			taskId: "child-1",
			cwd: "/repo",
			subagent: { sessionId: "child-1" },
			switchWorkspace,
			getTaskApiConfigName: vi.fn().mockResolvedValue(undefined),
		}
		const { provider } = makeProvider({
			clineStack: [task],
			getCurrentTask: vi.fn(() => task),
			getFocusedChatTask: vi.fn(() => task),
			restoreFocusedTaskProviderProfile: vi.fn(),
			restoreFocusedTaskMode: vi.fn(),
			replayFocusedTaskLiveCommands: vi.fn(),
			postStateToWebview: vi.fn(),
		})
		provider.parallelManager.getSession.mockReturnValue({
			info: { workspacePath: assigned, sessionId: "child-1" },
		})
		provider.parallelManager.conversationForSession.mockReturnValue({
			id: "cv-child",
			workspacePath: assigned,
			sessionId: "child-1",
		})

		await provider.focusTask("child-1")

		expect(switchWorkspace).toHaveBeenCalledWith(assigned)
		expect(task.cwd).toBe("/repo")
	})

	it("focusTask restacks a live subagent from the session map instead of opening empty history", async () => {
		const child = {
			taskId: "child-1",
			cwd: "/repo/.kilocode/worktrees/child",
			subagent: { sessionId: "child-1" },
			switchWorkspace: vi.fn(),
			getTaskApiConfigName: vi.fn().mockResolvedValue(undefined),
			clineMessages: [{ type: "say", say: "text", text: "child is live" }],
		}
		const parent = { taskId: "parent-1", cwd: "/repo" }
		const getTaskWithId = vi.fn().mockRejectedValue(new Error("Task not found"))
		const { provider } = makeProvider({
			clineStack: [parent],
			getTaskWithId,
			restoreFocusedTaskProviderProfile: vi.fn(),
			restoreFocusedTaskMode: vi.fn(),
			replayFocusedTaskLiveCommands: vi.fn(),
			postStateToWebview: vi.fn(),
		})
		provider.parallelManager.getSession.mockReturnValue({
			task: child,
			info: { workspacePath: child.cwd, sessionId: "child-1" },
		})
		provider.parallelManager.conversationForSession.mockReturnValue({
			id: "cv-child",
			workspacePath: child.cwd,
			sessionId: "child-1",
		})

		await provider.focusTask("child-1")

		expect(getTaskWithId).not.toHaveBeenCalled()
		expect(provider.clineStack.at(-1)).toBe(child)
		expect(provider.parallelManager.setActiveConversation).toHaveBeenCalledWith("cv-child")
	})

	it("focusTask keeps the rail row focused when history is missing and no live task exists", async () => {
		const { provider } = makeProvider({
			clineStack: [{ taskId: "parent-1" }],
			getTaskWithId: vi.fn().mockRejectedValue(new Error("Task not found")),
			restoreFocusedTaskProviderProfile: vi.fn(),
			restoreFocusedTaskMode: vi.fn(),
			replayFocusedTaskLiveCommands: vi.fn(),
			postStateToWebview: vi.fn(),
		})
		provider.parallelManager.getSession.mockReturnValue(undefined)
		provider.parallelManager.conversationForSession.mockReturnValue({
			id: "cv-child",
			sessionId: "child-missing",
		})

		await expect(provider.focusTask("child-missing")).resolves.toBeUndefined()

		expect(provider.parallelManager.setActiveConversation).toHaveBeenCalledWith("cv-child")
		expect(provider.restoreFocusedTaskProviderProfile).toHaveBeenCalled()
		expect(provider.restoreFocusedTaskMode).toHaveBeenCalled()
		expect(provider.postStateToWebview).toHaveBeenCalled()
		expect(provider.postMessageToWebview).toHaveBeenCalledWith({
			type: "action",
			action: "chatButtonClicked",
		})
	})

	it("getFocusedChatTask binds session.task when the child is off the stack", () => {
		const child = { taskId: "child-1", clineMessages: [{ text: "hello" }] }
		const { provider } = makeProvider({
			clineStack: [{ taskId: "parent-1" }],
		})
		provider.parallelManager.focusedConversationId = "cv-child"
		provider.parallelManager.getConversationById = vi.fn(() => ({ sessionId: "child-1" }))
		provider.parallelManager.getSession.mockReturnValue({ task: child })

		expect(provider.getFocusedChatTask()).toBe(child)
	})

	it("getFocusedChatTask matches a settled task by conversation id after sessionId is cleared", () => {
		const settled = { taskId: "cv-done", clineMessages: [{ text: "done" }] }
		const { provider } = makeProvider({
			clineStack: [settled],
		})
		provider.parallelManager.focusedConversationId = "cv-done"
		provider.parallelManager.getConversationById = vi.fn(() => ({ id: "cv-done" }))
		provider.parallelManager.getSession.mockReturnValue(undefined)

		expect(provider.getFocusedChatTask()).toBe(settled)
	})

	it("focusedSessionId falls back to conversation id so a settled chat is not posted as New Chat", () => {
		const { provider } = makeProvider({
			clineStack: [],
		})
		provider.parallelManager.focusedConversationId = "cv-done"
		provider.parallelManager.getConversationById = vi.fn(() => ({ id: "cv-done" }))

		expect((provider as any).focusedSessionId()).toBe("cv-done")
	})
})
