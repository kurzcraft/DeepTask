import {
	dispatchSubagentsTool,
	inheritOptionalString,
	normalizeSubagentSpec,
	workspaceStatusTool,
	workspaceCreateTool,
	workspaceMergeTool,
} from "../ParallelTools"
import { checkAutoApproval } from "../../auto-approval"

const makeCallbacks = () => ({
	askApproval: async () => true,
	handleError: async () => {},
	pushToolResult: vi.fn(),
	removeClosingTag: (tag: string, text?: string) => text ?? "",
	toolProtocol: "xml" as const,
})

const makeTask = (provider: unknown) =>
	({
		taskId: "task-1",
		cwd: "/repo",
		providerRef: { deref: () => provider },
		consecutiveMistakeCount: 0,
		recordToolError: () => {},
		didToolFailInCurrentTurn: false,
		say: async () => {},
		abort: false,
		switchWorkspace: vi.fn(async () => {}),
	}) as any

const makeProvider = (state: Record<string, unknown>) => {
	const provider: any = {
		getState: async () => state,
		parallelManager: undefined,
		workspaceService: undefined,
	}
	provider.getWorkspaceService = () => provider.workspaceService
	provider.postMessageToWebview = vi.fn(async () => undefined)
	return provider
}

const isolatedWorkspace = (name: string) => ({
	name,
	path: `/repo/.kilocode/worktrees/${name}`,
	branch: `deeptask/${name}`,
})

/** Every successful dispatch now requires an isolated git workspace. */
const attachIsolatedWorkspace = (provider: any) => {
	provider.workspaceService = {
		create: vi.fn(async ({ name }: { name: string }) => isolatedWorkspace(name)),
		claim: vi.fn(async () => undefined),
		summaries: vi.fn(async () => []),
		merge: vi.fn(async () => ({ ok: true, reason: "merged 1 commit" })),
		undoMerge: vi.fn(async () => ({ ok: true, reason: "restored parent tree" })),
		findByNameOrPath: vi.fn(async () => undefined),
	}
	return provider
}

const makeDispatchProvider = (state: Record<string, unknown> = {}) => {
	const provider = makeProvider({
		agentSubagentDispatchEnabled: true,
		agentWorkspaceManagementEnabled: true,
		...state,
	})
	return attachIsolatedWorkspace(provider)
}

describe("DispatchSubagentsTool", () => {
	test("parseLegacy parses the tasks JSON array", () => {
		const params = dispatchSubagentsTool.parseLegacy({
			tasks: '[{"task":"a","needs_workspace":true},{"task":"b"}]',
		})
		expect(params.tasks).toHaveLength(2)
		expect(params.tasks[0].needs_workspace).toBe(true)
	})

	test("parseLegacy returns empty array for invalid JSON", () => {
		expect(dispatchSubagentsTool.parseLegacy({ tasks: "not json" }).tasks).toEqual([])
	})

	test("inheritOptionalString treats JSON null and host-stringified null as inherit", () => {
		expect(inheritOptionalString(null)).toBeUndefined()
		expect(inheritOptionalString(undefined)).toBeUndefined()
		expect(inheritOptionalString("")).toBeUndefined()
		expect(inheritOptionalString("null")).toBeUndefined()
		expect(inheritOptionalString("undefined")).toBeUndefined()
		expect(inheritOptionalString(" code ")).toBe("code")
	})

	test("normalizeSubagentSpec maps strict-schema null inherit fields to undefined", () => {
		expect(
			normalizeSubagentSpec({
				task: "read files",
				label: null,
				mode: "null",
				provider_profile: null,
				model_id: "undefined",
				needs_workspace: null,
				workspace: "",
			}),
		).toEqual({
			task: "read files",
			label: undefined,
			mode: undefined,
			provider_profile: undefined,
			model_id: undefined,
			needs_workspace: undefined,
			workspace: undefined,
		})
	})

	test("parseLegacy strips stringified null inherit fields", () => {
		const params = dispatchSubagentsTool.parseLegacy({
			tasks: JSON.stringify([
				{
					task: "inherit parent",
					label: null,
					mode: null,
					provider_profile: "null",
					model_id: null,
					needs_workspace: null,
					workspace: null,
				},
			]),
		})
		expect(params.tasks[0]).toMatchObject({
			task: "inherit parent",
			label: undefined,
			mode: undefined,
			provider_profile: undefined,
			model_id: undefined,
			needs_workspace: undefined,
			workspace: undefined,
		})
	})

	test("execute inherits parent provider/model when inherit fields are null", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.providerSettingsManager = {
			listConfig: vi.fn(async () => {
				throw new Error("must not load a profile when inheriting")
			}),
			getProfile: vi.fn(async () => {
				throw new Error("must not load a profile when inheriting")
			}),
		}
		provider.customModesManager = { getCustomModes: vi.fn(async () => []) }
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-inherit",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: {
					label: "subagent-1",
					status: "completed",
					result: "ok",
					workspaceName: "subagent-1",
					branch: "deeptask/subagent-1",
				},
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{
				tasks: [
					{
						task: "inherit parent config",
						label: null,
						mode: null,
						provider_profile: null,
						model_id: null,
						needs_workspace: false,
						workspace: null,
					},
				],
			},
			makeTask(provider),
			callbacks,
		)
		expect(provider.providerSettingsManager.listConfig).not.toHaveBeenCalled()
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "subagent-1",
			description: "inherit parent config",
			folderPath: "/repo",
		})
		expect(provider.parallelManager.spawn).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				label: "subagent-1",
				mode: undefined,
				apiConfiguration: undefined,
				providerProfileName: undefined,
				workspaceName: "subagent-1",
				workspacePath: "/repo/.kilocode/worktrees/subagent-1",
			}),
		)
		expect(provider.parallelManager.spawn.mock.calls[0][1].sharedWorkspace).toBeUndefined()
	})

	test("execute rejects an empty tasks list", async () => {
		const callbacks = makeCallbacks()
		await dispatchSubagentsTool.execute({ tasks: [] }, makeTask(makeProvider({})), callbacks)
		expect(callbacks.pushToolResult).toHaveBeenCalledTimes(1)
		const result = callbacks.pushToolResult.mock.calls[0][0]
		expect(JSON.stringify(result)).toContain("non-empty `tasks` array")
	})

	test("execute rejects more than five subagents", async () => {
		const callbacks = makeCallbacks()
		const tasks = Array.from({ length: 6 }, (_, i) => ({ task: `t${i}` }))
		await dispatchSubagentsTool.execute({ tasks }, makeTask(makeProvider({})), callbacks)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("At most 5")
	})

	test("execute fails fast when the parallel manager is unavailable", async () => {
		const callbacks = makeCallbacks()
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "do" }] },
			makeTask(makeProvider({ agentSubagentDispatchEnabled: true })),
			callbacks,
		)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("Parallel manager unavailable")
	})

	test("execute reports when dispatch is disabled by settings", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentSubagentDispatchEnabled: false })
		provider.parallelManager = {}
		await dispatchSubagentsTool.execute({ tasks: [{ task: "do" }] }, makeTask(provider), callbacks)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("disabled in settings")
	})

	test("execute allows nested dispatch from a subagent (no depth gate)", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-grandchild",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: {
					label: "grandchild",
					status: "completed",
					result: "nested ok",
					workspaceName: "subagent-1",
					branch: "deeptask/subagent-1",
				},
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		// A depth-1 subagent (i.e. a child spawned by another subagent's parent)
		// must be allowed to dispatch its own subagents — nesting is unbounded.
		task.subagent = { sessionId: "sa-1", depth: 1, manager: {} }
		await dispatchSubagentsTool.execute({ tasks: [{ task: "grandchild work" }] }, task, callbacks)
		expect(provider.parallelManager.spawn).toHaveBeenCalledTimes(1)
		const result = JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("nested ok")
		expect(result).not.toContain("depth limit")
	})

	test("auto-jump focuses the live child before activating the rail row", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		let status = "running"
		let resolveDone!: () => void
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({ sessionId: "child-1", done, ready: Promise.resolve() })),
			getSession: () => ({
				info: { label: "reader", status, result: "ok" },
			}),
			conversationForSession: (id: string) =>
				id === "child-1"
					? { id: "cv-child", sessionId: "child-1" }
					: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => undefined,
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const executePromise = dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read files", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		await vi.waitFor(() => {
			expect(order).toEqual(["focus:child-1", "activate:cv-child"])
		})
		status = "completed"
		resolveDone()
		await executePromise
		expect(order).toEqual([
			"focus:child-1",
			"activate:cv-child",
			"focus:task-1",
			"activate:cv-parent",
		])
	})

	test("first auto-jump still focuses a child that already completed after ready", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "child-1",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "reader", status: "completed", result: "ok", workspaceName: "reader" },
			}),
			conversationForSession: (id: string) =>
				id === "child-1"
					? { id: "cv-child", sessionId: "child-1" }
					: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => undefined,
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read files", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		expect(order[0]).toBe("focus:child-1")
		expect(order[1]).toBe("activate:cv-child")
	})

	test("auto-jump stays on a running grandchild instead of returning to the parent", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		let childStatus = "running"
		let resolveDone!: () => void
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({ sessionId: "child-1", done, ready: Promise.resolve() })),
			getSession: (id: string) =>
				id === "child-1"
					? { info: { label: "reader", status: childStatus, result: "ok" } }
					: { info: { label: "grandchild", status: "running" } },
			conversationForSession: (id: string) =>
				id === "grandchild-1"
					? { id: "cv-grandchild", sessionId: "grandchild-1" }
					: id === "child-1"
						? { id: "cv-child", sessionId: "child-1" }
						: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => undefined,
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			firstRunningDescendantSessionId: vi.fn((rootId: string) =>
				childStatus === "completed" && (rootId === "task-1" || rootId === "child-1")
					? "grandchild-1"
					: undefined,
			),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const executePromise = dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read files", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		await vi.waitFor(() => {
			expect(order).toEqual(["focus:child-1", "activate:cv-child"])
		})
		childStatus = "completed"
		resolveDone()
		await executePromise
		expect(order).toEqual([
			"focus:child-1",
			"activate:cv-child",
			"focus:grandchild-1",
			"activate:cv-grandchild",
		])
		expect(order).not.toContain("focus:task-1")
		expect(provider.parallelManager.firstRunningDescendantSessionId).toHaveBeenCalledWith("task-1")
	})

	test("auto-jump scans spawned child ids when the outer parent scan misses the grandchild", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		let childStatus = "running"
		let resolveDone!: () => void
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({ sessionId: "child-1", done, ready: Promise.resolve() })),
			getSession: (id: string) =>
				id === "child-1"
					? { info: { label: "reader", status: childStatus, result: "ok" } }
					: { info: { label: "grandchild", status: "running" } },
			conversationForSession: (id: string) =>
				id === "grandchild-1"
					? { id: "cv-grandchild", sessionId: "grandchild-1" }
					: id === "child-1"
						? { id: "cv-child", sessionId: "child-1" }
						: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => undefined,
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			firstRunningDescendantSessionId: vi.fn((rootId: string) =>
				rootId === "child-1" && childStatus === "completed" ? "grandchild-1" : undefined,
			),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const executePromise = dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read files", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		await vi.waitFor(() => {
			expect(order).toEqual(["focus:child-1", "activate:cv-child"])
		})
		childStatus = "completed"
		resolveDone()
		await executePromise
		expect(order).toEqual([
			"focus:child-1",
			"activate:cv-child",
			"focus:grandchild-1",
			"activate:cv-grandchild",
		])
		expect(order).not.toContain("focus:task-1")
	})

	test("auto-jump stays on the remaining sibling until every spawned done settles", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		let resolveA!: () => void
		let resolveB!: () => void
		const doneA = new Promise<void>((resolve) => {
			resolveA = resolve
		})
		const doneB = new Promise<void>((resolve) => {
			resolveB = resolve
		})
		const statuses: Record<string, string> = { "child-a": "running", "child-b": "running" }
		let spawnIndex = 0
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => {
				spawnIndex += 1
				return spawnIndex === 1
					? { sessionId: "child-a", done: doneA, ready: Promise.resolve() }
					: { sessionId: "child-b", done: doneB, ready: Promise.resolve() }
			}),
			getSession: (id: string) => ({
				info: { label: id, status: statuses[id] ?? "completed", result: "ok" },
			}),
			conversationForSession: (id: string) =>
				id === "child-a"
					? { id: "cv-a", sessionId: "child-a" }
					: id === "child-b"
						? { id: "cv-b", sessionId: "child-b" }
						: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => undefined,
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			firstRunningDescendantSessionId: vi.fn(() => undefined),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const executePromise = dispatchSubagentsTool.execute(
			{
				tasks: [
					{ task: "a", label: "a", needs_workspace: false },
					{ task: "b", label: "b", needs_workspace: false },
				],
			},
			makeTask(provider),
			callbacks,
		)
		await vi.waitFor(() => {
			expect(order[0]).toBe("focus:child-a")
		})
		statuses["child-a"] = "completed"
		resolveA()
		await vi.waitFor(() => {
			expect(order).toContain("focus:child-b")
		})
		expect(order).not.toContain("focus:task-1")
		statuses["child-b"] = "completed"
		resolveB()
		await executePromise
		expect(order).toContain("focus:task-1")
	})

	test("auto-jump does not steal focus when the rail is already on a descendant", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		let childStatus = "running"
		let resolveDone!: () => void
		const done = new Promise<void>((resolve) => {
			resolveDone = resolve
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({ sessionId: "child-1", done, ready: Promise.resolve() })),
			getSession: () => ({ info: { label: "reader", status: childStatus, result: "ok" } }),
			conversationForSession: (id: string) =>
				id === "child-1" ? { id: "cv-child", sessionId: "child-1" } : { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => "cv-grandchild",
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			firstRunningDescendantSessionId: vi.fn(() => undefined),
			isFocusOnDescendantOf: vi.fn((rootId: string) => rootId === "task-1"),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const executePromise = dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read files", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		await vi.waitFor(() => {
			expect(order).toEqual(["focus:child-1", "activate:cv-child"])
		})
		childStatus = "completed"
		resolveDone()
		await executePromise
		expect(order).toEqual(["focus:child-1", "activate:cv-child"])
		expect(order).not.toContain("focus:task-1")
		expect(provider.parallelManager.isFocusOnDescendantOf).toHaveBeenCalledWith("task-1")
	})

	test("first auto-jump still fires after ready even if the child already completed", async () => {
		const callbacks = makeCallbacks()
		const order: string[] = []
		const provider = makeDispatchProvider()
		provider.focusTask = vi.fn(async (id: string) => {
			order.push(`focus:${id}`)
		})
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "child-fast",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({ info: { label: "fast", status: "completed", result: "ok" } }),
			conversationForSession: (id: string) =>
				id === "child-fast"
					? { id: "cv-fast", sessionId: "child-fast" }
					: { id: "cv-parent", sessionId: "task-1" },
			getActiveConversationId: () => "cv-parent",
			setActiveConversation: vi.fn(async (id: string) => {
				order.push(`activate:${id}`)
			}),
			firstRunningDescendantSessionId: vi.fn(() => undefined),
			isFocusOnDescendantOf: vi.fn(() => false),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "fast complete", label: "fast", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		expect(order[0]).toBe("focus:child-fast")
		expect(order[1]).toBe("activate:cv-fast")
	})

	test("parent abort does not cancel still-running children", async () => {
		const callbacks = makeCallbacks()
		const done = new Promise<void>(() => undefined)
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({ sessionId: "sa-keep", done, ready: Promise.resolve() })),
			getSession: () => ({
				info: { label: "keep", status: "running", workspaceName: "keep" },
			}),
			conversationForSession: () => undefined,
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		const executePromise = dispatchSubagentsTool.execute(
			{ tasks: [{ task: "keep running", label: "keep", needs_workspace: false }] },
			task,
			callbacks,
		)
		await new Promise((resolve) => setTimeout(resolve, 200))
		task.abort = true
		await executePromise
		expect(provider.parallelManager.cancelChildrenOf).not.toHaveBeenCalled()
		expect(callbacks.pushToolResult).not.toHaveBeenCalled()
	})

	test("an explicit workspace field is ignored; a fresh isolated workspace is always created", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-impl",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "impl", status: "completed", workspaceName: "impl", result: "ok" },
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "write files", label: "impl", workspace: "ws" }] },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "impl",
			description: "write files",
			folderPath: "/repo",
		})
		expect(provider.workspaceService.claim).toHaveBeenCalledWith("impl", "dispatch:task-1")
		expect(provider.parallelManager.spawn).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceName: "impl",
				workspacePath: "/repo/.kilocode/worktrees/impl",
			}),
		)
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
	})

	test("subagents always get a fresh isolated workspace even without needs_workspace", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-default",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "default-ws", status: "completed", workspaceName: "default-ws", result: "ok" },
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "maybe writes", label: "default-ws" }] },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "default-ws",
			description: "maybe writes",
			folderPath: "/repo",
		})
		expect(provider.parallelManager.spawn).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				workspaceName: "default-ws",
				workspacePath: "/repo/.kilocode/worktrees/default-ws",
			}),
		)
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("were NOT merged")
	})

	test("needs_workspace:false is ignored; a fresh isolated workspace is still created", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-readonly",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "reader", status: "completed", workspaceName: "reader", result: "read ok" },
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read only", label: "reader", needs_workspace: false }] },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "reader",
			description: "read only",
			folderPath: "/repo",
		})
		const spec = (provider.parallelManager.spawn as ReturnType<typeof vi.fn>).mock.calls[0][1]
		expect(spec.workspaceName).toBe("reader")
		expect(spec.workspacePath).toBe("/repo/.kilocode/worktrees/reader")
		expect(spec.sharedWorkspace).toBeUndefined()
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
	})

	test("execute passes toolCallId into spawn and prefers durable inbox results", async () => {
		const os = await import("node:os")
		const fs = await import("node:fs/promises")
		const path = await import("node:path")
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "928-dispatch-"))
		const { persistSubagentResult, inboxMarker } = await import("../../kilocode/parallel/subagentResultInbox")
		await persistSubagentResult({
			globalStoragePath: tmp,
			parentTaskId: "task-1",
			childSessionId: "sa-inbox",
			label: "inbox-child",
			status: "completed",
			result: "from-disk",
			toolCallId: "call-9",
		})
		const callbacks = { ...makeCallbacks(), toolCallId: "call-9" }
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-inbox",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: {
					label: "stale",
					status: "completed",
					result: "from-memory",
					workspaceName: "inbox-child",
				},
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		task.taskGlobalStoragePath = tmp
		task.instanceId = "inst-1"
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "read only", label: "inbox-child", needs_workspace: false }] },
			task,
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "inbox-child",
			description: "read only",
			folderPath: "/repo",
		})
		expect(provider.parallelManager.spawn).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({
				toolCallId: "call-9",
				workspaceName: "inbox-child",
			}),
		)
		const result = String(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("from-disk")
		expect(result).toContain(inboxMarker("sa-inbox"))
		expect(result).not.toContain("from-memory")
		expect(result).toContain("were NOT merged")
		expect(task.pendingSubagentInboxDelivery).toEqual({
			childSessionIds: ["sa-inbox"],
			toolUseId: "call-9",
		})
		await fs.rm(tmp, { recursive: true, force: true })
	})

	test("needs_workspace:false plus workspace:main still creates a fresh isolated workspace", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-ro-main",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "reader-main", status: "completed", workspaceName: "reader-main", result: "read ok" },
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{
				tasks: [
					{
						task: "read only in parent cwd",
						label: "reader-main",
						needs_workspace: false,
						workspace: "main",
					},
				],
			},
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "reader-main",
			description: "read only in parent cwd",
			folderPath: "/repo",
		})
		expect(provider.workspaceService.claim).toHaveBeenCalledWith("reader-main", "dispatch:task-1")
		const spec = (provider.parallelManager.spawn as ReturnType<typeof vi.fn>).mock.calls[0][1]
		expect(spec.workspaceName).toBe("reader-main")
		expect(spec.workspacePath).toBe("/repo/.kilocode/worktrees/reader-main")
		expect(spec.sharedWorkspace).toBeUndefined()
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
	})

	test("completed isolated workspaces stay unmerged until workspace_merge", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-write",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: {
					label: "writer",
					status: "completed",
					workspaceName: "writer",
					branch: "deeptask/writer",
					result: "wrote file",
				},
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "write a file", label: "writer" }] },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "writer",
			description: "write a file",
			folderPath: "/repo",
		})
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		const result = JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("were NOT merged")
		expect(result).toContain("workspace_merge")
	})

	test("error children also leave their workspace unmerged", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-err",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: { label: "broken", status: "error", workspaceName: "broken", error: "boom" },
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "fail", label: "broken" }] },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalled()
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
	})

	test("dispatch fails fast when workspace service is unavailable", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({
			agentSubagentDispatchEnabled: true,
			agentWorkspaceManagementEnabled: true,
		})
		provider.workspaceService = undefined
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(),
			getSession: () => undefined,
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute({ tasks: [{ task: "do", label: "iso" }] }, makeTask(provider), callbacks)
		expect(provider.parallelManager.spawn).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain(
			"workspace service unavailable",
		)
	})

	test("dispatch fails fast when workspace management is disabled", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({
			agentSubagentDispatchEnabled: true,
			agentWorkspaceManagementEnabled: false,
		})
		provider.workspaceService = {
			create: vi.fn(),
			claim: vi.fn(),
			merge: vi.fn(),
		}
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(),
			getSession: () => undefined,
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute({ tasks: [{ task: "do", label: "iso" }] }, makeTask(provider), callbacks)
		expect(provider.workspaceService.create).not.toHaveBeenCalled()
		expect(provider.parallelManager.spawn).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain(
			"workspace management is disabled",
		)
	})

	test("empty child completion still returns a non-empty fallback to the parent", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn(() => ({
				sessionId: "sa-silent",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: () => ({
				info: {
					label: "silent",
					status: "completed",
					workspaceName: "silent",
					branch: "deeptask/silent",
				},
			}),
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{ tasks: [{ task: "finish without text", label: "silent" }] },
			makeTask(provider),
			callbacks,
		)
		const result = String(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("no completion text")
		expect(result).toContain("silent")
		expect(result).not.toContain("Result: (none)")
		expect(result).toContain("were NOT merged")
	})

	test("two subagents each get an isolated workspace, stay unmerged, and empty completion still returns fallback", async () => {
		const callbacks = makeCallbacks()
		const provider = makeDispatchProvider()
		const sessions: Record<string, { info: Record<string, unknown> }> = {
			"sa-writer": {
				info: {
					label: "writer",
					status: "completed",
					workspaceName: "writer",
					branch: "deeptask/writer",
					result: "wrote file",
				},
			},
			"sa-silent": {
				info: {
					label: "silent",
					status: "completed",
					workspaceName: "silent",
					branch: "deeptask/silent",
				},
			},
		}
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			spawn: vi.fn((_parent: unknown, spec: { label: string }) => ({
				sessionId: spec.label === "writer" ? "sa-writer" : "sa-silent",
				done: Promise.resolve(),
				ready: Promise.resolve(),
			})),
			getSession: (sessionId: string) => sessions[sessionId],
			cancelChildrenOf: vi.fn(),
			broadcast: vi.fn(async () => undefined),
		}
		await dispatchSubagentsTool.execute(
			{
				tasks: [
					{ task: "write a file", label: "writer" },
					{ task: "finish without text", label: "silent" },
				],
			},
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.create).toHaveBeenCalledTimes(2)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "writer",
			description: "write a file",
			folderPath: "/repo",
		})
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "silent",
			description: "finish without text",
			folderPath: "/repo",
		})
		const spawned = (provider.parallelManager.spawn as ReturnType<typeof vi.fn>).mock.calls.map(
			(call: unknown[]) => call[1] as { workspaceName: string; workspacePath: string },
		)
		expect(spawned.map((spec) => spec.workspaceName).sort()).toEqual(["silent", "writer"])
		expect(new Set(spawned.map((spec) => spec.workspacePath)).size).toBe(2)
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		const result = String(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("wrote file")
		expect(result).toContain("no completion text")
		expect(result).not.toContain("Result: (none)")
		expect(result).toContain("were NOT merged")
	})
})

describe("Workspace tools execute guards", () => {
	test("workspace_status returns guidance when no workspaces exist", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({})
		provider.workspaceService = { summaries: async () => [] }
		await workspaceStatusTool.execute({}, makeTask(provider), callbacks)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("No parallel workspaces exist yet")
	})

	test("workspace_create reports when workspace management is disabled", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: false })
		provider.workspaceService = {}
		await workspaceCreateTool.execute({ name: "x" }, makeTask(provider), callbacks)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("disabled in settings")
	})

	test("workspace_create switches the calling task and migrates its conversation", async () => {
		const callbacks = makeCallbacks()
		const created = {
			name: "feature-x",
			path: "/repo/.kilocode/worktrees/feature-x",
			branch: "deeptask/feature-x",
			baseBranch: "main",
		}
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = {
			create: vi.fn(async () => created),
			claim: vi.fn(async () => created),
		}
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			conversationForSession: () => ({ id: "cv-1", folderPath: "/repo", workspacePath: "/repo" }),
			syncSessionWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		provider.postMessageToWebview = vi.fn(async () => undefined)
		const task = makeTask(provider)
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceCreateTool.execute({ name: "feature-x" }, task, callbacks)
		expect(provider.workspaceService.create).toHaveBeenCalledWith({
			name: "feature-x",
			description: undefined,
			folderPath: "/repo",
		})
		expect(task.switchWorkspace).toHaveBeenCalledWith(created.path)
		expect(provider.parallelManager.syncSessionWorkspace).toHaveBeenCalledWith("task-1", created.path)
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("moved this conversation")
	})

	test("workspace_create binds an unbound session then moves it under the new worktree", async () => {
		const callbacks = makeCallbacks()
		const created = {
			name: "feature-x",
			path: "/repo/.kilocode/worktrees/feature-x",
			branch: "deeptask/feature-x",
			baseBranch: "main",
		}
		const createdConversation = { id: "cv-new", folderPath: "/repo", workspacePath: created.path }
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = {
			create: vi.fn(async () => created),
			claim: vi.fn(async () => created),
		}
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			conversationForSession: vi.fn(() => undefined),
			ensureTaskConversation: vi.fn(async () => createdConversation),
			syncSessionWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		provider.postMessageToWebview = vi.fn(async () => undefined)
		const task = makeTask(provider)
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceCreateTool.execute({ name: "feature-x" }, task, callbacks)
		expect(provider.parallelManager.syncSessionWorkspace).toHaveBeenCalledWith("task-1", created.path)
	})

	test("workspace_status reports occupancy by workspacePath", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({})
		provider.workspaceService = { summaries: async () => [] }
		provider.parallelManager = {
			folderPathForPath: (cwd: string) => cwd,
			listRunning: () => [],
			listConversations: async () => [
				{
					id: "cv-1",
					folderPath: "/repo",
					workspacePath: "/repo",
					title: "first",
					sessionId: "task-2",
				},
			],
			occupantsOf: async () => [{ kind: "conversation", id: "cv-1", label: "first" }],
		}
		await workspaceStatusTool.execute({}, makeTask(provider), callbacks)
		const result = JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])
		expect(result).toContain("workspace=/repo")
		expect(result).toContain("also used by")
		expect(result).toContain("Stay here")
		expect(result).not.toContain("OCCUPIED")
		expect(result).toContain("first")
	})

	test("workspace_merge never substitutes the current workspace for an unknown name", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async (value: string) =>
				value === "/repo" ? { name: "current", path: "/repo" } : undefined,
			),
			merge: vi.fn(),
		}
		await workspaceMergeTool.execute({ name: "typo" }, makeTask(provider), callbacks)
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls)).toContain("Unknown workspace")
	})

	test("workspace_merge requires a name", async () => {
		const callbacks = makeCallbacks()
		const task = makeTask(makeProvider({}))
		const missingParam = vi.fn(async () => ({}) as any)
		task.sayAndCreateMissingParamError = missingParam
		await workspaceMergeTool.execute({ name: "" }, task, callbacks)
		expect(missingParam).toHaveBeenCalledWith("workspace_merge", "name")
	})

	test("workspace_merge parseLegacy accepts JSON or comma-separated paths", () => {
		expect(
			workspaceMergeTool.parseLegacy({
				name: "writer",
				paths: '["src/keep.ts","src/keep/"]',
			}).paths,
		).toEqual(["src/keep.ts", "src/keep/"])
		expect(workspaceMergeTool.parseLegacy({ name: "writer", paths: "src/keep.ts, notes.md" }).paths).toEqual([
			"src/keep.ts",
			"notes.md",
		])
		expect(workspaceMergeTool.parseLegacy({ name: "writer", paths: "null" }).paths).toBeUndefined()
	})

	test("workspace_merge forwards selected paths without deleting the worktree", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		const source = { name: "writer", path: "/repo/.kilocode/worktrees/writer" }
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async () => source),
			merge: vi.fn(async () => ({ ok: true, reason: "selected paths merged" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			moveConversationsToWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		await workspaceMergeTool.execute({ name: source.name, paths: ["src/keep.ts"] }, makeTask(provider), callbacks)
		expect(provider.workspaceService.merge).toHaveBeenCalledWith({
			name: source.name,
			removeAfter: false,
			allowOwner: "task-1",
			paths: ["src/keep.ts"],
		})
		expect(provider.parallelManager.moveConversationsToWorkspace).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("selected paths merged")
	})

	test("workspace_merge refuses paths plus delete_after before touching the workspace", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		const source = { name: "writer", path: "/repo/.kilocode/worktrees/writer" }
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async () => source),
			merge: vi.fn(),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			moveConversationsToWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		await workspaceMergeTool.execute(
			{ name: source.name, paths: ["src/keep.ts"], delete_after: true },
			makeTask(provider),
			callbacks,
		)
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(provider.parallelManager.moveConversationsToWorkspace).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("Cannot delete")
	})

	test("workspace_merge switches the caller then merges and can delete the old worktree", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		const source = { name: "workspace-old", path: "/repo/.kilocode/worktrees/workspace-old" }
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async (value: string) =>
				value === source.name || value === source.path ? source : undefined,
			),
			merge: vi.fn(async () => ({ ok: true, reason: "merged" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			conversationForSession: () => ({ id: "cv-1" }),
			syncSessionWorkspace: vi.fn(async () => undefined),
			moveConversationsToWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		task.cwd = source.path
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceMergeTool.execute({ name: source.name, switch_to: "main", delete_after: true }, task, callbacks)
		expect(task.switchWorkspace).toHaveBeenCalledWith("/repo")
		expect(provider.parallelManager.syncSessionWorkspace).toHaveBeenCalledWith("task-1", "/repo")
		expect(provider.workspaceService.merge).toHaveBeenCalledWith({
			name: source.name,
			removeAfter: true,
			allowOwner: "task-1",
		})
		expect(provider.parallelManager.moveConversationsToWorkspace).toHaveBeenCalledWith(source.path, "/repo")
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("This conversation is now in /repo")
	})

	// kilocode_change: defect K - literal "null" switch_to must be rejected, never
	// turned into a real path (host bridges stringify JSON null into "null").
	test("workspace_merge refuses a literal null switch_to without merging", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		const source = { name: "workspace-old", path: "/repo/.kilocode/worktrees/workspace-old" }
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async () => source),
			merge: vi.fn(async () => ({ ok: true, reason: "merged" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			syncSessionWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		task.cwd = source.path
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceMergeTool.execute(
			{ name: source.name, switch_to: "null" as unknown as undefined },
			task,
			callbacks,
		)
		expect(task.switchWorkspace).not.toHaveBeenCalled()
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("Ignoring invalid switch_to")
	})

	test("workspace_merge refuses a non-absolute unregistered switch_to target", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		const source = { name: "workspace-old", path: "/repo/.kilocode/worktrees/workspace-old" }
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async (value: string) =>
				value === source.name || value === source.path ? source : undefined,
			),
			merge: vi.fn(async () => ({ ok: true, reason: "merged" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			syncSessionWorkspace: vi.fn(async () => undefined),
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		task.cwd = source.path
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceMergeTool.execute({ name: source.name, switch_to: "junk-relative-name" }, task, callbacks)
		expect(task.switchWorkspace).not.toHaveBeenCalled()
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("Refusing to switch")
	})

	test("workspace_create refuses a non-absolute junk cwd without creating", async () => {
		const callbacks = makeCallbacks()
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = { create: vi.fn(async () => ({})), claim: vi.fn(async () => undefined) }
		const task = makeTask(provider)
		task.cwd = "null"
		await workspaceCreateTool.execute({ name: "bad-root" }, task, callbacks)
		expect(provider.workspaceService.create).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain(
			"not a valid absolute repository path",
		)
	})

	test("workspace_merge undo:true restores the parent tree without merging", async () => {
		const callbacks = makeCallbacks()
		const source = { name: "writer", path: "/repo/.kilocode/worktrees/writer" }
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async () => source),
			merge: vi.fn(async () => ({ ok: true, reason: "merged" })),
			undoMerge: vi.fn(async () => ({ ok: true, reason: "restored parent tree" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			broadcast: vi.fn(async () => undefined),
		}
		const task = makeTask(provider)
		task.switchWorkspace = vi.fn(async () => undefined)
		await workspaceMergeTool.execute({ name: source.name, undo: true }, task, callbacks)
		expect(provider.workspaceService.undoMerge).toHaveBeenCalledWith("writer")
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(task.switchWorkspace).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("Undo succeeded")
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("restored parent tree")
	})

	test("workspace_merge undo:true reports a failed restore without merging", async () => {
		const callbacks = makeCallbacks()
		const source = { name: "writer", path: "/repo/.kilocode/worktrees/writer" }
		const provider = makeProvider({ agentWorkspaceManagementEnabled: true })
		provider.workspaceService = {
			findByNameOrPath: vi.fn(async () => source),
			merge: vi.fn(),
			undoMerge: vi.fn(async () => ({ ok: false, reason: "no merge snapshot" })),
		}
		provider.parallelManager = {
			folderPathForPath: () => "/repo",
			broadcast: vi.fn(async () => undefined),
		}
		await workspaceMergeTool.execute({ name: source.name, undo: true }, makeTask(provider), callbacks)
		expect(provider.workspaceService.undoMerge).toHaveBeenCalledWith("writer")
		expect(provider.workspaceService.merge).not.toHaveBeenCalled()
		expect(JSON.stringify(callbacks.pushToolResult.mock.calls[0][0])).toContain("no merge snapshot")
	})
})

describe("parallel tool auto-approval", () => {
	test("dispatch is denied when the subagent permission is off", async () => {
		const decision = await checkAutoApproval({
			state: { autoApprovalEnabled: true, agentSubagentDispatchEnabled: false } as any,
			ask: "tool",
			text: JSON.stringify({ tool: "dispatchSubagents", count: 1 }),
		})
		expect(decision.decision).toBe("deny")
	})

	test("dispatch is approved by default (permission on)", async () => {
		const decision = await checkAutoApproval({
			state: { autoApprovalEnabled: true, agentSubagentDispatchEnabled: true } as any,
			ask: "tool",
			text: JSON.stringify({ tool: "dispatchSubagents", count: 2 }),
		})
		expect(decision.decision).toBe("approve")
	})

	test("workspace status is always approved (read-only)", async () => {
		const decision = await checkAutoApproval({
			state: { autoApprovalEnabled: true } as any,
			ask: "tool",
			text: JSON.stringify({ tool: "workspaceStatus" }),
		})
		expect(decision.decision).toBe("approve")
	})

	test("workspace create/merge auto-approve unless workspace management is disabled", async () => {
		const denied = await checkAutoApproval({
			state: { autoApprovalEnabled: true, agentWorkspaceManagementEnabled: false } as any,
			ask: "tool",
			text: JSON.stringify({ tool: "workspaceMerge", workspace: "x" }),
		})
		expect(denied.decision).toBe("deny")

		const approved = await checkAutoApproval({
			state: { autoApprovalEnabled: true } as any,
			ask: "tool",
			text: JSON.stringify({ tool: "workspaceMerge", workspace: "x" }),
		})
		expect(approved.decision).toBe("approve")
	})
})
