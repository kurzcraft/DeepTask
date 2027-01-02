// kilocode_change - new file: tests for the parallel conversation registry
import { EventEmitter } from "node:events"

import type { ExtensionMessage, ParallelConversation } from "@roo-code/types"

import { Task } from "../../../task/Task"
import { ParallelManager, worktreeWatchTargets } from "../ParallelManager"
import { WorkspaceRegistry } from "../WorkspaceRegistry"

const makeStorage = (store: Map<string, unknown>) => ({
	get: (key: string, defaultValue?: unknown) => (store.has(key) ? store.get(key) : defaultValue),
	update: (key: string, value: unknown) => {
		store.set(key, value)
		return Promise.resolve(undefined)
	},
})

const setup = () => {
	const store = new Map<string, unknown>()
	const posted: ExtensionMessage[] = []
	const provider = {
		context: { globalState: makeStorage(store) },
		postMessageToWebview: async (message: ExtensionMessage) => {
			posted.push(message)
		},
	} as unknown as ConstructorParameters<typeof ParallelManager>[0]
	const registry = new WorkspaceRegistry(makeStorage(store) as never)
	const manager = new ParallelManager(provider, registry)
	return { manager, store, posted }
}

describe("ParallelManager conversations", () => {
	test("createConversation persists, activates, and lists newest first", async () => {
		const { manager } = setup()
		const first = await manager.createConversation("/repo", { sessionId: "t1", title: "first task" })
		const second = await manager.createConversation("/repo")

		expect(second.id).not.toBe(first.id)
		expect(manager.getActiveConversationId()).toBe(second.id)

		const list = await manager.listConversations()
		expect(list.map((c) => c.id)).toEqual([second.id, first.id])
		expect(list[1].title).toBe("first task")
		expect(list[1].sessionId).toBe("t1")
		expect(list[0].sessionId).toBeUndefined()
		expect(list[0].folderPath).toBe("/repo")
		expect(list[0].workspacePath).toBe("/repo")
	})

	test("conversations survive a new manager instance (global state)", async () => {
		const { manager, store } = setup()
		const created = await manager.createConversation("/repo", { sessionId: "t1", title: "keep" })

		const resurrectedStore = new Map(store)
		const provider2 = {
			context: { globalState: makeStorage(resurrectedStore) },
			postMessageToWebview: async () => {},
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager2 = new ParallelManager(provider2, new WorkspaceRegistry(makeStorage(resurrectedStore) as never))

		const conversation = await manager2.getConversation(created.id)
		expect(conversation?.title).toBe("keep")
		expect(conversation?.sessionId).toBe("t1")
	})

	test("restoreSessionFromHistory rebuilds child identity after a host restart", async () => {
		const { manager } = setup()
		await manager.createConversation("/repo/worktree", { sessionId: "child-1", title: "write probe" })

		const restored = manager.restoreSessionFromHistory({
			taskId: "child-1",
			parentTaskId: "parent-1",
			label: "write probe",
			workspacePath: "/repo/worktree",
		})
		expect(restored?.sessionId).toBe("child-1")
		expect(restored?.manager).toBe(manager)

		const session = manager.getSession("child-1")
		expect(session?.info.parentTaskId).toBe("parent-1")
		expect(session?.info.workspacePath).toBe("/repo/worktree")
		expect(session?.subagentMeta?.sessionId).toBe("child-1")
		expect(session?.info.status).toBe("completed")
		expect(manager.listRunning()).toEqual([])

		const again = manager.restoreSessionFromHistory({
			taskId: "child-1",
			parentTaskId: "parent-1",
		})
		expect(again).toBe(restored)
	})

	test("restoreSessionFromHistory does not occupy the workspace until the user continues", async () => {
		const { manager } = setup()
		await manager.createConversation("/repo/worktree", { sessionId: "child-1", title: "write probe" })
		manager.restoreSessionFromHistory({
			taskId: "child-1",
			parentTaskId: "parent-1",
			workspacePath: "/repo/worktree",
		})

		expect(await manager.occupantsOf("/repo/worktree")).toEqual([])
		expect(await manager.isWorkspaceOccupied("/repo/worktree")).toBe(false)
	})

	test("restoreSessionFromHistory seeds a nameless child's sticky profile so resume does not adopt the leftover global provider", async () => {
		const { manager } = setup()
		await manager.createConversation("/repo/worktree", { sessionId: "child-1", title: "write probe" })

		const restored = manager.restoreSessionFromHistory({
			taskId: "child-1",
			parentTaskId: "parent-1",
			providerProfileName: "parent-profile",
		})
		expect(restored?.providerProfileName).toBe("parent-profile")

		const again = manager.restoreSessionFromHistory({
			taskId: "child-1",
			parentTaskId: "parent-1",
			providerProfileName: "parent-profile",
		})
		expect(again?.providerProfileName).toBe("parent-profile")
	})

	test("createConversation reuses an existing session instead of duplicating the rail row", async () => {
		const { manager } = setup()
		const first = await manager.createConversation("/repo", { sessionId: "same-task", title: "first" })
		const second = await manager.createConversation("/repo", { sessionId: "same-task", title: "second" })
		expect(second.id).toBe(first.id)
		expect(
			(await manager.listConversations()).filter((conversation) => conversation.sessionId === "same-task"),
		).toHaveLength(1)
	})

	test("ensureTaskConversation reuses an existing session and activates it", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo", { sessionId: "hist-1", title: "old" })
		await manager.createConversation("/other")
		const ensured = await manager.ensureTaskConversation({
			sessionId: "hist-1",
			title: "old",
			workspacePath: "/repo",
		})
		expect(ensured.id).toBe(created.id)
		expect(manager.getActiveConversationId()).toBe(created.id)
	})

	// kilocode_change start: reopening a completed task must clear its stale
	// completedAt marker so the rail spinner and broadcast backfill treat it as
	// running again instead of skipping it.
	test("ensureTaskConversation clears a stale completedAt marker on reopen", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo", { sessionId: "hist-2", title: "done once" })
		await manager.markConversationCompleted("hist-2")
		expect((await manager.getConversation(created.id))?.completedAt).toBeTruthy()
		const ensured = await manager.ensureTaskConversation({
			sessionId: "hist-2",
			title: "done once",
			workspacePath: "/repo",
		})
		expect(ensured.id).toBe(created.id)
		expect(ensured.completedAt).toBeUndefined()
		expect((await manager.getConversation(created.id))?.completedAt).toBeUndefined()
	})

	test("background completion leaves lastViewedAt behind completedAt", async () => {
		const { manager } = setup()
		const foreground = await manager.createConversation("/repo", { sessionId: "fg", title: "foreground" })
		const background = await manager.createConversation("/repo", { sessionId: "bg", title: "background" })
		await manager.setActiveConversation(foreground.id)
		const viewed = (await manager.getConversation(background.id))?.lastViewedAt
		expect(viewed).toBeTruthy()
		await manager.markConversationCompleted("bg")
		const completed = await manager.getConversation(background.id)
		expect(completed?.completedAt).toBeGreaterThan(completed?.lastViewedAt ?? 0)
		const active = await manager.getConversation(foreground.id)
		expect(active?.completedAt).toBeUndefined()
	})

	test("foreground completion stamps lastViewedAt so the green dot stays off", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo", { sessionId: "fg", title: "foreground" })
		await manager.markConversationCompleted("fg")
		const completed = await manager.getConversation(created.id)
		expect(completed?.completedAt).toBeTruthy()
		expect(completed?.lastViewedAt).toBeGreaterThanOrEqual(completed?.completedAt ?? 0)
	})
	// kilocode_change end

	// kilocode_change start: the no-attempt_completion fallback must keep the
	// tail of a long final answer (8000 chars, not 2000) so the parent model
	// receives the actual conclusion instead of a mid-sentence cut.
	test("extractResult fallback keeps an 8000-char tail of the final text", async () => {
		const { manager } = setup()
		const sessionId = "sa-fallback"
		// Register a session state with messages via the internal map, then call
		// the private extractor through a spawned-less path.
		const longTail = "TAIL".repeat(2500) // 10000 chars, conclusion at the end
		const finalAnswer = `${"HEAD".repeat(2500)}\n结论：${longTail.slice(-4000)}`
		const state = {
			info: {
				sessionId,
				taskId: sessionId,
				parentTaskId: "parent",
				label: "probe",
				task: "probe",
				status: "completed",
				startedAt: 1,
			},
			messages: [{ type: "say", say: "text", partial: false, ts: 1, text: finalAnswer } as never],
		}
		;(manager as unknown as { sessions: Map<string, unknown> }).sessions.set(sessionId, state)
		const extracted = (manager as unknown as { extractResult: (s: unknown) => string | undefined }).extractResult(
			state,
		)
		expect(extracted).toBeDefined()
		expect(extracted!.length).toBeLessThanOrEqual(8000)
		expect(extracted!.length).toBeGreaterThan(2000)
		expect(extracted!.endsWith(finalAnswer.slice(-8000))).toBe(true)
	})

	test("extractResult never returns empty when the child has no completion text", () => {
		const { manager } = setup()
		const state = {
			info: {
				sessionId: "sa-silent",
				taskId: "sa-silent",
				parentTaskId: "parent",
				label: "silent",
				task: "finish without text",
				status: "completed",
				workspaceName: "silent",
				startedAt: 1,
			},
			messages: [],
		}
		const extracted = (manager as unknown as { extractResult: (s: unknown) => string }).extractResult(state)
		expect(extracted).toContain("no completion text")
		expect(extracted).toContain("silent")
		expect(extracted).not.toContain("(none)")
	})
	// kilocode_change end

	test("ensureTaskConversation creates a conversation for a history task", async () => {
		const { manager } = setup()
		const created = await manager.ensureTaskConversation({
			sessionId: "hist-new",
			title: "from history",
			workspacePath: "/repo",
		})
		expect(created.sessionId).toBe("hist-new")
		expect(created.title).toBe("from history")
		expect(created.folderPath).toBe("/repo")
		expect(manager.getActiveConversationId()).toBe(created.id)
		expect((await manager.getFolders()).some((folder) => folder.path === "/repo")).toBe(true)
	})

	test("bindConversation attaches the session and updates the title", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo")

		await manager.bindConversation(created.id, "task-9", "Fix login")
		const conversation = await manager.getConversation(created.id)
		expect(conversation?.sessionId).toBe("task-9")
		expect(conversation?.title).toBe("Fix login")
		expect(manager.conversationForSession("task-9")?.id).toBe(created.id)
	})

	test("bindConversation merges a placeholder row into the existing session row", async () => {
		const { manager } = setup()
		await manager.createConversation("/repo", { sessionId: "task-dup", title: "real" })
		const placeholder = await manager.createConversation("/repo")

		await manager.bindConversation(placeholder.id, "task-dup", "real")
		const list = await manager.listConversations()
		expect(list.filter((conversation) => conversation.sessionId === "task-dup")).toHaveLength(1)
		expect(manager.conversationForSession("task-dup")?.title).toBe("real")
	})

	test("createConversation nests under the folder's main workspace by default", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const created = await manager.createConversation("/repo")
		expect(created.folderPath).toBe("/repo")
		expect(created.workspacePath).toBe("/repo")
	})

	test("createConversation binds a subagent task under its worktree node", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const created = await manager.createConversation("/repo", {
			sessionId: "child-task-id",
			title: "term-a",
			workspacePath: "/repo/.kilocode/worktrees/subagent-term-a",
			activate: false,
		})
		expect(created.folderPath).toBe("/repo")
		expect(created.workspacePath).toBe("/repo/.kilocode/worktrees/subagent-term-a")
		expect(created.sessionId).toBe("child-task-id")
		expect(manager.getActiveConversationId()).not.toBe(created.id)
		expect(manager.conversationForSession("child-task-id")?.workspacePath).toBe(
			"/repo/.kilocode/worktrees/subagent-term-a",
		)
	})

	test("updateConversationWorkspace keeps the parent folder and moves the conversation into a worktree", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const created = await manager.createConversation("/repo")

		await manager.updateConversationWorkspace(created.id, "/repo", "/repo/.kilocode/worktrees/ws-1")
		const conversation = await manager.getConversation(created.id)
		expect(conversation?.folderPath).toBe("/repo")
		expect(conversation?.workspacePath).toBe("/repo/.kilocode/worktrees/ws-1")
		expect(conversation?.sessionId).toBeUndefined()
	})

	test("syncSessionWorkspace creates a conversation for an unbound session under the new workspace", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")

		await manager.syncSessionWorkspace("task-9", "/repo/.kilocode/worktrees/ws-9")

		const conversation = manager.conversationForSession("task-9")
		expect(conversation).toBeDefined()
		expect(conversation?.folderPath).toBe("/repo")
		expect(conversation?.workspacePath).toBe("/repo/.kilocode/worktrees/ws-9")
	})

	test("syncSessionWorkspace re-parents an already bound session conversation", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		await manager.ensureTaskConversation({ sessionId: "task-10", folderPath: "/repo" })

		await manager.syncSessionWorkspace("task-10", "/repo/.kilocode/worktrees/ws-10")

		const conversations = manager.conversationForSession("task-10")
		expect(conversations?.folderPath).toBe("/repo")
		expect(conversations?.workspacePath).toBe("/repo/.kilocode/worktrees/ws-10")
		const listed = await manager.listConversations(true)
		expect(listed.filter((c) => c.sessionId === "task-10")).toHaveLength(1)
	})

	test("getFolders lists only main folders, not worktree workspaces", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const folders = await manager.getFolders()
		expect(folders.map((f) => f.path)).toEqual(["/repo"])
		expect(folders.every((f) => f.kind === "main")).toBe(true)
	})

	test("legacy worktree conversations migrate under their parent folder", async () => {
		const { store } = setup()
		store.set("parallelFolders", [{ name: "repo", path: "/repo", kind: "main", createdAt: 1 }])
		store.set("parallelConversations", [
			{
				id: "cv-legacy",
				folderPath: "/repo/.kilocode/worktrees/ws-1",
				title: "old",
				createdAt: 1,
				lastActiveAt: 1,
			},
		])
		const resurrected = new ParallelManager(
			{
				context: { globalState: makeStorage(new Map(store)) },
				postMessageToWebview: async () => {},
			} as unknown as ConstructorParameters<typeof ParallelManager>[0],
			new WorkspaceRegistry(makeStorage(new Map(store)) as never),
		)
		const conversation = await resurrected.getConversation("cv-legacy")
		expect(conversation?.folderPath).toBe("/repo")
		expect(conversation?.workspacePath).toBe("/repo/.kilocode/worktrees/ws-1")
	})

	test("broadcast includes conversations and the active conversation id", async () => {
		const { manager, posted } = setup()
		const created = await manager.createConversation("/repo")

		await manager.broadcast()
		const message = posted.find((m) => m.type === "parallelSessionsUpdated")
		expect(message?.parallelConversations?.map((c) => c.id)).toEqual([created.id])
		expect(message?.parallelActiveConversationId).toBe(created.id)
	})

	test("broadcast upgrades a stale completed session when the live task is still running", async () => {
		const store = new Map<string, unknown>()
		const posted: ExtensionMessage[] = []
		const liveTasks = [
			{
				taskId: "task-wait",
				cwd: "/repo",
				abort: false,
				abandoned: false,
				isStreaming: false,
				isActivelyRunning: true,
			},
		]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		await manager.createConversation("/repo", { sessionId: "task-wait", title: "wait cmd" })
		;(
			manager as unknown as { sessions: Map<string, { info: Record<string, unknown>; messages: unknown[] }> }
		).sessions.set("task-wait", {
			info: {
				sessionId: "task-wait",
				taskId: "task-wait",
				parentTaskId: "parent",
				label: "wait cmd",
				task: "wait cmd",
				status: "completed",
				startedAt: 1,
				endedAt: 2,
			},
			messages: [],
		})
		posted.length = 0
		await manager.broadcast()
		const message = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		const session = message?.parallelSessions?.find(
			(entry) => entry.sessionId === "task-wait" || entry.taskId === "task-wait",
		)
		expect(session?.status).toBe("running")
		expect(session?.endedAt).toBeUndefined()
	})

	test("broadcast clears completedAt when the live task loop is running again", async () => {
		const store = new Map<string, unknown>()
		const posted: ExtensionMessage[] = []
		const liveTasks = [
			{
				taskId: "task-resume",
				cwd: "/repo",
				abort: false,
				abandoned: false,
				isStreaming: true,
				isActivelyRunning: true,
			},
		]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		const created = await manager.createConversation("/repo", {
			sessionId: "task-resume",
			title: "resume chat",
		})
		await manager.markConversationCompleted(created.id)
		;(
			manager as unknown as { sessions: Map<string, { info: Record<string, unknown>; messages: unknown[] }> }
		).sessions.set("task-resume", {
			info: {
				sessionId: "task-resume",
				taskId: "task-resume",
				parentTaskId: "parent",
				label: "resume chat",
				task: "resume chat",
				status: "completed",
				startedAt: 1,
				endedAt: 2,
			},
			messages: [],
		})
		posted.length = 0
		await manager.broadcast()
		const conversations = store.get("parallelConversations") as Array<{ id: string; completedAt?: number }>
		expect(conversations.find((entry) => entry.id === created.id)?.completedAt).toBeUndefined()
		const message = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		const session = message?.parallelSessions?.find(
			(entry) => entry.sessionId === "task-resume" || entry.taskId === "task-resume",
		)
		expect(session?.status).toBe("running")
	})

	test("broadcast rewrites a stale live-root parentTaskId so the row stays running, not waiting", async () => {
		const store = new Map<string, unknown>()
		const posted: ExtensionMessage[] = []
		const liveTasks = [
			{
				taskId: "task-abc",
				cwd: "/repo",
				abort: false,
				abandoned: false,
				isStreaming: false,
				isActivelyRunning: true,
			},
		]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		const created = await manager.createConversation("/repo", { title: "root chat" })
		;(
			manager as unknown as { sessions: Map<string, { info: Record<string, unknown>; messages: unknown[] }> }
		).sessions.set("task-abc", {
			info: {
				sessionId: "task-abc",
				taskId: "task-abc",
				parentTaskId: created.id,
				label: "root chat",
				task: "root chat",
				status: "running",
				startedAt: 1,
			},
			messages: [],
		})
		posted.length = 0
		await manager.broadcast()
		const first = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		const firstSession = first?.parallelSessions?.find((entry) => entry.taskId === "task-abc")
		expect(firstSession?.parentTaskId).toBe("task-abc")
		expect(firstSession?.status).toBe("running")
		expect(
			firstSession?.sessionId === created.id ||
				firstSession?.sessionId === created.sessionId ||
				firstSession?.taskId === created.id ||
				firstSession?.taskId === created.sessionId,
		).toBe(true)
		posted.length = 0
		await manager.broadcast()
		const second = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		const secondSession = second?.parallelSessions?.find((entry) => entry.taskId === "task-abc")
		expect(secondSession?.parentTaskId).toBe("task-abc")
		expect(secondSession?.status).toBe("running")
		expect(manager.getSession("task-abc")?.info.parentTaskId).toBe("task-abc")
	})

	test("broadcast downgrades a running session when the live task is idle", async () => {
		const store = new Map<string, unknown>()
		const posted: ExtensionMessage[] = []
		const liveTasks = [
			{
				taskId: "task-done",
				cwd: "/repo",
				abort: false,
				abandoned: false,
				isStreaming: false,
				isActivelyRunning: false,
			},
		]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		await manager.createConversation("/repo", { sessionId: "task-done", title: "done cmd" })
		;(
			manager as unknown as { sessions: Map<string, { info: Record<string, unknown>; messages: unknown[] }> }
		).sessions.set("task-done", {
			info: {
				sessionId: "task-done",
				taskId: "task-done",
				parentTaskId: "parent",
				label: "done cmd",
				task: "done cmd",
				status: "running",
				startedAt: 1,
			},
			messages: [],
		})
		posted.length = 0
		await manager.broadcast()
		const message = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		const session = message?.parallelSessions?.find(
			(entry) => entry.sessionId === "task-done" || entry.taskId === "task-done",
		)
		expect(session?.status).toBe("completed")
		expect(session?.endedAt).toEqual(expect.any(Number))
	})

	test("setConversationArchived hides from the default list but remains in broadcast", async () => {
		const { manager, posted } = setup()
		const created = await manager.createConversation("/repo", { title: "keep" })
		await manager.setConversationArchived(created.id, true)

		expect((await manager.listConversations()).map((c) => c.id)).toEqual([])
		expect((await manager.listConversations(true)).map((c) => c.id)).toEqual([created.id])

		await manager.broadcast()
		const message = posted.find((m) => m.type === "parallelSessionsUpdated")
		expect(message?.parallelConversations?.[0]?.archivedAt).toBeTypeOf("number")
	})

	// kilocode_change start: reopening a task from history must unarchive its
	// rail conversation so the rail (which filters on archivedAt) shows it.
	test("ensureTaskConversation unarchives an archived conversation on reopen", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo", { sessionId: "task-9", title: "archived chat" })
		await manager.setConversationArchived(created.id, true)
		expect((await manager.listConversations()).map((c) => c.id)).toEqual([])

		const ensured = await manager.ensureTaskConversation({
			sessionId: "task-9",
			title: "archived chat",
			workspacePath: "/repo",
		})

		expect(ensured.id).toBe(created.id)
		expect(ensured.archivedAt).toBeUndefined()
		expect((await manager.listConversations()).map((c) => c.id)).toContain(created.id)
	})
	// kilocode_change end

	// kilocode_change start: loadConversations must not clobber a dirty
	// in-memory list with a stale storage snapshot when the load suspends on
	// globalState.get while attachSubagentConversation inserts synchronously.
	// This reproduced subagent conversations vanishing from the rail.
	test("forced reload keeps dirty in-memory conversations added while the load was suspended", async () => {
		const { manager, store } = setup()
		await manager.createConversation("/repo", { sessionId: "t1", title: "base" })
		// Storage snapshot is now "t1 only".
		expect(store.get("parallelConversations")).toHaveLength(1)

		// Start a forced reload that suspends on globalState.get...
		let releaseGet!: () => void
		let gate: Promise<void> | undefined = new Promise<void>((resolve) => {
			releaseGet = resolve
		})
		const store2 = store as Map<string, unknown>
		const originalGet = store2.get.bind(store2) as (key?: unknown) => unknown
		store2.get = ((key: unknown) => {
			if (key === "parallelConversations" && gate) {
				const pending = gate
				gate = undefined
				return Promise.resolve(pending).then(() => originalGet(key))
			}
			return originalGet(key)
		}) as typeof store2.get

		const reload = manager.reloadConversationsFromStorage()
		await Promise.resolve()
		await Promise.resolve()

		// ...simulate the synchronous attach that happens in spawn() while
		// the reload is suspended: insert directly + mark dirty, exactly like
		// attachSubagentConversation does.
		const dirtyList: ParallelConversation[] = [
			{
				id: "cv-race-subagent",
				folderPath: "/repo",
				workspacePath: "/repo/.kilocode/worktrees/ws-race",
				title: "race subagent",
				sessionId: "sa-race",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
		]
		// Access privates through the same path production code uses.
		const internals = manager as unknown as {
			conversations: ParallelConversation[] | undefined
			conversationsDirty: boolean
		}
		internals.conversations = [...dirtyList, ...(internals.conversations ?? [])]
		internals.conversationsDirty = true

		releaseGet()
		await reload

		// The dirty subagent conversation must survive the reload and be
		// persisted, not overwritten by the stale "t1 only" snapshot.
		const stored = store.get("parallelConversations") as Array<{ id: string }>
		expect(stored.map((c) => c.id)).toContain("cv-race-subagent")
		expect((await manager.listConversations(true)).map((c) => c.id)).toContain("cv-race-subagent")
	})
	// kilocode_change end

	test("renameConversation updates the title", async () => {
		const { manager } = setup()
		const created = await manager.createConversation("/repo")
		await manager.renameConversation(created.id, "  renamed  ")
		expect((await manager.getConversation(created.id))?.title).toBe("renamed")
	})

	test("setFolderArchived persists and round-trips through a new manager", async () => {
		const { manager, store } = setup()
		await manager.registerMainFolder("/repo")
		await manager.setFolderArchived("/repo", true)

		const folders = await manager.getFolders()
		expect(folders.find((f) => f.path === "/repo")?.archivedAt).toBeTruthy()

		const resurrected = new ParallelManager(
			{
				context: { globalState: makeStorage(new Map(store)) },
				postMessageToWebview: async () => {},
			} as unknown as ConstructorParameters<typeof ParallelManager>[0],
			new WorkspaceRegistry(makeStorage(new Map(store)) as never),
		)
		const restored = await resurrected.getFolders()
		expect(restored.find((f) => f.path === "/repo")?.archivedAt).toBeTruthy()
	})

	test("registerMainFolder unarchives the current window folder", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		await manager.setFolderArchived("/repo", true)
		expect((await manager.getFolders()).find((f) => f.path === "/repo")?.archivedAt).toBeTruthy()

		await manager.registerMainFolder("/repo")
		expect((await manager.getFolders()).find((f) => f.path === "/repo")?.archivedAt).toBeUndefined()
	})

	test("restoreActiveConversation reads the persisted id", async () => {
		const { manager, store } = setup()
		const created = await manager.createConversation("/repo")

		const resurrected = new ParallelManager(
			{
				context: { globalState: makeStorage(new Map(store)) },
				postMessageToWebview: async () => {},
			} as unknown as ConstructorParameters<typeof ParallelManager>[0],
			new WorkspaceRegistry(makeStorage(new Map(store)) as never),
		)
		expect(await resurrected.restoreActiveConversation()).toBe(created.id)
	})

	test("occupantsOf reports a live sibling conversation in the same workspace", async () => {
		const store = new Map<string, unknown>()
		const liveTasks = [{ taskId: "task-1", cwd: "/repo", abort: false, abandoned: false, isStreaming: true }]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async () => {},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		await manager.registerMainFolder("/repo")
		const first = await manager.createConversation("/repo", { sessionId: "task-1", title: "running" })
		const second = await manager.createConversation("/repo")

		expect(await manager.isWorkspaceOccupied("/repo", { conversationId: second.id })).toBe(true)
		const occupants = await manager.occupantsOf("/repo", { conversationId: second.id })
		expect(occupants.some((occupant) => occupant.id === first.id)).toBe(true)
	})

	test("occupantsOf does not isolate a later conversation from an idle stacked sibling", async () => {
		const store = new Map<string, unknown>()
		const liveTasks = [{ taskId: "task-1", cwd: "/repo", abort: false, abandoned: false, isStreaming: false }]
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async () => {},
			getLiveTasks: () => liveTasks,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))
		await manager.registerMainFolder("/repo")
		await manager.createConversation("/repo", { sessionId: "task-1", title: "idle" })
		const second = await manager.createConversation("/repo")

		expect(await manager.isWorkspaceOccupied("/repo", { conversationId: second.id })).toBe(false)
		const occupants = await manager.occupantsOf("/repo", { conversationId: second.id })
		expect(occupants).toEqual([])
	})

	test("broadcast hydrates persisted workspaces on window open", async () => {
		const store = new Map<string, unknown>()
		store.set("parallelFolders", [{ name: "repo", path: "/repo", kind: "main", createdAt: 1 }])
		store.set("parallelWorkspaceRegistry", [
			{
				name: "feature",
				path: "/repo/.kilocode/worktrees/feature",
				branch: "deeptask/feature",
				baseBranch: "main",
				status: "available",
				folderPath: "/repo",
				createdAt: 1,
				updatedAt: 1,
			},
		])
		const posted: ExtensionMessage[] = []
		const hydrateFromDisk = vi.fn().mockResolvedValue([])
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getWorkspaceService: () => ({ hydrateFromDisk }),
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(store) as never))

		await manager.broadcast()
		const message = posted.find((entry) => entry.type === "parallelSessionsUpdated")
		expect(message?.parallelWorkspaces?.map((workspace) => workspace.name)).toEqual(["feature"])
		expect(hydrateFromDisk).toHaveBeenCalled()
	})

	test("broadcast prunes missing worktrees after the first hydrate", async () => {
		const store = new Map<string, unknown>()
		store.set("parallelFolders", [{ name: "repo", path: "/repo", kind: "main", createdAt: 1 }])
		store.set("parallelWorkspaceRegistry", [
			{
				name: "feature",
				path: "/repo/.kilocode/worktrees/feature",
				branch: "deeptask/feature",
				baseBranch: "main",
				status: "available",
				folderPath: "/repo",
				createdAt: 1,
				updatedAt: 1,
			},
		])
		const posted: ExtensionMessage[] = []
		const hydrateFromDisk = vi.fn().mockResolvedValue([])
		const provider = {
			context: { globalState: makeStorage(store) },
			postMessageToWebview: async (message: ExtensionMessage) => {
				posted.push(message)
			},
			getWorkspaceService: () => ({ hydrateFromDisk }),
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const registry = new WorkspaceRegistry(makeStorage(store) as never)
		const prune = vi.spyOn(registry, "prune").mockResolvedValue(["feature"])
		const manager = new ParallelManager(provider, registry)

		await manager.broadcast()
		hydrateFromDisk.mockClear()
		posted.length = 0
		await manager.broadcast()

		expect(hydrateFromDisk).not.toHaveBeenCalled()
		expect(prune).toHaveBeenCalled()
	})

	test("deleteConversationsInWorkspace removes only that workspace's conversations", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const keep = await manager.createConversation("/repo")
		const gone = await manager.createConversation("/repo", {
			workspacePath: "/repo/.kilocode/worktrees/ws",
		})
		await manager.createConversation("/repo", {
			workspacePath: "/repo/.kilocode/worktrees/ws",
		})

		const removed = await manager.deleteConversationsInWorkspace("/repo/.kilocode/worktrees/ws")
		expect(removed).toHaveLength(2)
		expect(removed.every((conversation) => conversation.workspacePath === "/repo/.kilocode/worktrees/ws")).toBe(
			true,
		)
		expect((await manager.listConversations()).map((conversation) => conversation.id)).toEqual([keep.id])
		expect(manager.getActiveConversationId()).toBe(keep.id)
	})

	test("deleteConversationsForSession removes the matching rail conversation", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const keep = await manager.createConversation("/repo", { sessionId: "keep-task", title: "keep" })
		await manager.createConversation("/repo", { sessionId: "gone-task", title: "gone" })

		const removed = await manager.deleteConversationsForSession("gone-task")
		expect(removed).toHaveLength(1)
		expect(removed[0]?.sessionId).toBe("gone-task")
		expect((await manager.listConversations()).map((conversation) => conversation.id)).toEqual([keep.id])
	})

	test("broadcast reloads conversations written by another window", async () => {
		const { manager, store, posted } = setup()
		await manager.registerMainFolder("/repo")
		await manager.createConversation("/repo", { title: "local" })

		store.set("parallelConversations", [
			{
				id: "cv-remote",
				folderPath: "/repo",
				workspacePath: "/repo",
				title: "from other window",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
		])

		await manager.broadcast()
		const list = await manager.listConversations()
		expect(list.map((conversation) => conversation.id)).toEqual(["cv-remote"])
		const last = posted.at(-1)
		expect(last?.type).toBe("parallelSessionsUpdated")
		expect(last?.parallelConversations?.map((conversation) => conversation.id)).toEqual(["cv-remote"])
	})

	test("spawn inherits parent checkpoint and diff settings", () => {
		const { manager } = setup()
		const created: Array<Record<string, unknown>> = []
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			created.push(options as unknown as Record<string, unknown>)
			const child = {
				taskId: "child-task",
				enableCheckpoints: options.enableCheckpoints,
				diffEnabled: options.enableDiff,
				checkpointTimeout: options.checkpointTimeout,
			} as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		manager.spawn(parent, { label: "probe", task: "do not enable checkpoints" })

		expect(created[0]?.enableCheckpoints).toBe(false)
		expect(created[0]?.enableDiff).toBe(false)
		expect(created[0]?.checkpointTimeout).toBe(42)
		createSpy.mockRestore()
	})

	test("spawn immediately attaches a conversation under the worktree", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		manager.spawn(parent, {
			label: "term-a",
			task: "write files",
			workspaceName: "term-a",
			workspacePath: "/repo/.kilocode/worktrees/term-a",
		})

		const conversation = manager.conversationForSession("child-task")
		expect(conversation?.title).toBe("term-a")
		expect(conversation?.workspacePath).toBe("/repo/.kilocode/worktrees/term-a")
		expect(conversation?.folderPath).toBe("/repo")
		createSpy.mockRestore()
	})

	// kilocode_change start: re-key regression for defect H — everything the
	// user touches (spawn return, info.sessionId, map key, sink sessionId)
	// must live under the child's real taskId so conversationForSession /
	// focusTask / rail clicks / parallelSessionMessages all resolve.
	test("spawn re-keys the session under the child's real taskId", async () => {
		const { manager, posted } = setup()
		await manager.registerMainFolder("/repo")
		let sinkRef: { sessionId: string } | undefined
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			// Keep the live sink object reference the manager handed to the child.
			const subagent = (options as { subagent?: { sessionId: string } }).subagent
			sinkRef = subagent
			// Mirror the real Task constructor: this.subagent = subagent.
			const child = { taskId: "child-task", subagent } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = manager.spawn(parent, { label: "rekey", task: "verify public key" })

		// The public key must be the child's taskId, never the internal sa- key.
		expect(spawned.sessionId).toBe("child-task")
		// info.sessionId must match the public key (rail rows + focus chain).
		expect(manager.getSession("child-task")?.info.sessionId).toBe("child-task")
		const aliases = (manager as unknown as { sessionAliases: Map<string, string> }).sessionAliases
		expect([...aliases.values()]).toEqual(["child-task"])
		const saKey = [...aliases.keys()][0]
		expect(saKey).toMatch(/^sa-/)
		expect(manager.getSession(saKey)?.info.sessionId).toBe("child-task")
		// The map holds exactly one entry, keyed by the public taskId.
		const sessionsMap = (manager as unknown as { sessions: Map<string, unknown> }).sessions
		expect([...sessionsMap.keys()]).toEqual(["child-task"])
		// The child Task's sink object was re-keyed in place to the public key.
		expect(sinkRef?.sessionId).toBe("child-task")
		// Messages broadcast under the public key so the webview store matches.
		manager.recordMessageCreated("child-task", { ts: 1, say: "text", text: "hello" } as never)
		const last = posted.at(-1)
		expect(last?.type).toBe("parallelSessionMessage")
		expect(last?.parallelSessionId).toBe("child-task")
		createSpy.mockRestore()
	})

	test("spawn.ready waits until the child is stacked and the rail conversation exists", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		let releaseStack: (() => void) | undefined
		const stacked = new Promise<void>((resolve) => {
			releaseStack = resolve
		})
		;(
			manager as unknown as { provider: { addBackgroundClineToStack: (task: Task) => Promise<void> } }
		).provider.addBackgroundClineToStack = () => stacked
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			const subagent = (options as { subagent?: { sessionId: string } }).subagent
			return [{ taskId: "child-ready", subagent } as Task, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-ready",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = manager.spawn(parent, { label: "ready", task: "wait for stack" })
		let readySettled = false
		void spawned.ready.then(() => {
			readySettled = true
		})
		await Promise.resolve()
		expect(readySettled).toBe(false)
		releaseStack?.()
		await spawned.ready
		expect(readySettled).toBe(true)
		expect(manager.conversationForSession("child-ready")?.sessionId).toBe("child-ready")
		createSpy.mockRestore()
	})
	// kilocode_change end

	// kilocode_change start: inheritance seed regression for defect I — when a
	// spec has NO explicit provider_profile, the child's sticky identity must
	// be seeded with the PARENT TASK's profile name (not left undefined, which
	// lets async global-state backfill pollute the banner with a sibling
	// subagent's provider override, e.g. after auto-jump focus switches).
	test("spawn seeds inherited provider profile from the parent task when the spec omits one", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		let handedSubagent: { providerProfileName?: string } | undefined
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			handedSubagent = (options as { subagent?: { providerProfileName?: string } }).subagent
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			taskApiConfigName: "AIHUBMIX",
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		manager.spawn(parent, { label: "inherit", task: "no explicit profile" })

		expect(handedSubagent?.providerProfileName).toBe("AIHUBMIX")
		createSpy.mockRestore()
	})

	test("spawn keeps the explicit dispatch-time provider profile over inheritance", async () => {
		const { manager } = setup()
		await manager.registerMainFolder("/repo")
		let handedSubagent: { providerProfileName?: string } | undefined
		const createSpy = vi.spyOn(Task, "create").mockImplementation((options) => {
			handedSubagent = (options as { subagent?: { providerProfileName?: string } }).subagent
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			taskApiConfigName: "AIHUBMIX",
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		manager.spawn(parent, { label: "override", task: "explicit profile", providerProfileName: "AIHUBMIX-VL" })

		expect(handedSubagent?.providerProfileName).toBe("AIHUBMIX-VL")
		createSpy.mockRestore()
	})
	// kilocode_change end

	// kilocode_change start: ghost resurrection root-fix regression (9.2.7).
	// A settled subagent must be evicted from the provider's clineStack so it
	// can never silently become the "current task" (ghost conversation).
	test("spawn evicts the settled child from the provider stack", async () => {
		const { manager } = setup()
		const removed: string[] = []
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => {},
			removeBackgroundClineFromStack: (taskId: string) => {
				removed.push(taskId)
				return true
			},
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const managerWithEviction = new ParallelManager(
			provider,
			new WorkspaceRegistry(makeStorage(new Map()) as never),
		)
		await managerWithEviction.registerMainFolder("/repo")
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = managerWithEviction.spawn(parent, { label: "ghost", task: "settle then vanish" })
		await spawned.done

		expect(removed).toContain("child-task")
		createSpy.mockRestore()
	})

	// A settled-but-still-listed zombie session (the "cannot close subagent
	// from the panel" defect) must be evicted by cancel(), not ignored.
	test("cancel evicts a settled zombie session holding a task instance", async () => {
		const { manager } = setup()
		const removed: string[] = []
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => {},
			removeBackgroundClineFromStack: (taskId: string) => {
				removed.push(taskId)
				return true
			},
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const managerWithEviction = new ParallelManager(
			provider,
			new WorkspaceRegistry(makeStorage(new Map()) as never),
		)
		await managerWithEviction.registerMainFolder("/repo")
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = managerWithEviction.spawn(parent, { label: "zombie", task: "settle" })
		await spawned.done
		// Settled spawn already evicted once; simulate the legacy zombie case
		// where the session entry still holds the task instance.
		const cancelled = managerWithEviction.cancel("child-task")

		// 9.2.7 defect-B semantics: cancel keeps the session entry (rail
		// continuity for a later Continue) but marks it cancelled and evicts
		// the provider-stack instance.
		expect(cancelled).toBe(true)
		expect(removed).toContain("child-task")
		const kept = managerWithEviction.getSession("child-task")
		expect(kept?.info.status).toBe("cancelled")
		createSpy.mockRestore()
	})

	test("cancel watchdog publishes cancelled and ignores late settlement after resume", async () => {
		vi.useFakeTimers()
		const { manager, posted } = setup()
		await manager.registerMainFolder("/repo")
		let finishRun!: () => void
		const runPromise = new Promise<void>((resolve) => {
			finishRun = resolve
		})
		const child = {
			taskId: "stuck-child",
			abort: false,
			abortTask: vi.fn(async () => {
				child.abort = true
			}),
		} as unknown as Task
		const createSpy = vi.spyOn(Task, "create").mockReturnValue([child, runPromise])
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		try {
			const spawned = manager.spawn(parent, { label: "stuck", task: "wait forever" })
			expect(manager.cancel("stuck-child")).toBe(true)
			await vi.advanceTimersByTimeAsync(3_000)
			await spawned.done
			expect(manager.getSession("stuck-child")?.info.status).toBe("cancelled")
			expect(
				posted.some(
					(message) =>
						message.type === "parallelSessionsUpdated" &&
						message.parallelSessions?.some(
							(session) => session.taskId === "stuck-child" && session.status === "cancelled",
						),
				),
			).toBe(true)

			const resumedTask = { taskId: "stuck-child" } as Task
			manager.markSessionRunning("stuck-child", resumedTask)
			finishRun()
			await Promise.resolve()
			await Promise.resolve()
			expect(manager.getSession("stuck-child")?.info.status).toBe("running")
			expect(manager.getSession("stuck-child")?.task).toBe(resumedTask)
		} finally {
			createSpy.mockRestore()
			vi.useRealTimers()
		}
	})

	test("markSessionRunning flips a cancelled session back to running", () => {
		const { manager } = setup()
		manager.restoreSessionFromHistory({
			taskId: "child-task",
			parentTaskId: "parent-1",
			label: "paused",
			workspacePath: "/repo",
		})
		const session = manager.getSession("child-task")
		expect(session).toBeTruthy()
		session!.info.status = "cancelled"
		session!.info.endedAt = Date.now()

		const resumedTask = { taskId: "child-task" } as Task
		manager.markSessionRunning("child-task", resumedTask)

		const restored = manager.getSession("child-task")
		expect(restored?.info.status).toBe("running")
		expect(restored?.info.endedAt).toBeUndefined()
		expect(restored?.task).toBe(resumedTask)
	})
	// kilocode_change end

	// kilocode_change start: 9.2.8 — parent interrupt must NOT cancel children.
	// Host abort used to bind TaskAborted → cancel(child), so resume only saw
	// interrupted placeholders. Children now keep running; waitForChildrenOf
	// lets the parent resume inject the durable inbox result.
	test("parent task abort leaves a still-running child session running", async () => {
		const { manager, posted } = setup()
		await manager.registerMainFolder("/repo")
		let settleChild: () => void = () => undefined
		const runPromise = new Promise<void>((resolve) => {
			settleChild = resolve
		})
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, runPromise]
		})
		const parentEmitter = new EventEmitter()
		const parent = parentEmitter as unknown as Task
		Object.assign(parent, {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		})
		const cancelSpy = vi.spyOn(manager, "cancel")

		manager.spawn(parent, { label: "reader", task: "read files" })
		parentEmitter.emit("taskAborted")

		expect(cancelSpy).not.toHaveBeenCalled()
		expect(manager.getSession("child-task")?.info.status).toBe("running")
		;(manager as any).sessions.set("parent-task", {
			info: {
				sessionId: "parent-task",
				taskId: "parent-task",
				parentTaskId: "parent-task",
				label: "parent",
				task: "parent",
				status: "running",
				startedAt: 1,
			},
			messages: [],
		})

		const waited = manager.waitForChildrenOf("parent-task")
		expect((manager as any).waitingParentTaskIds.has("parent-task")).toBe(true)
		await vi.waitFor(() => {
			const message = posted.filter((item) => item.type === "parallelSessionsUpdated").at(-1)
			const parentSession = message?.parallelSessions?.find((session) => session.taskId === "parent-task")
			expect(parentSession?.waitingForChildren).toBe(true)
		})
		settleChild()
		await waited
		expect((manager as any).waitingParentTaskIds.has("parent-task")).toBe(false)
		const finalMessage = posted.filter((item) => item.type === "parallelSessionsUpdated").at(-1)
		const parentSession = finalMessage?.parallelSessions?.find((session) => session.taskId === "parent-task")
		expect(parentSession?.waitingForChildren).toBe(false)
		expect(manager.getSession("child-task")?.info.status).toBe("completed")
		createSpy.mockRestore()
	})

	test("markWaitingForChildren broadcasts waiting even without waitForChildrenOf", async () => {
		const { manager, posted } = setup()
		;(manager as any).sessions.set("parent-task", {
			info: {
				sessionId: "parent-task",
				taskId: "parent-task",
				parentTaskId: "parent-task",
				label: "parent",
				task: "parent",
				status: "running",
				startedAt: 1,
			},
			messages: [],
		})
		manager.markWaitingForChildren("parent-task")
		expect((manager as any).waitingParentTaskIds.has("parent-task")).toBe(true)
		await vi.waitFor(() => {
			const message = posted.filter((item) => item.type === "parallelSessionsUpdated").at(-1)
			const parentSession = message?.parallelSessions?.find((session) => session.taskId === "parent-task")
			expect(parentSession?.waitingForChildren).toBe(true)
		})
		manager.clearWaitingForChildren("parent-task")
		expect((manager as any).waitingParentTaskIds.has("parent-task")).toBe(false)
		await vi.waitFor(() => {
			const message = posted.filter((item) => item.type === "parallelSessionsUpdated").at(-1)
			const parentSession = message?.parallelSessions?.find((session) => session.taskId === "parent-task")
			expect(parentSession?.waitingForChildren).toBe(false)
		})
	})

	test("parent abort still persists the child inbox after waitForChildrenOf", async () => {
		const { manager } = setup()
		const os = await import("node:os")
		const fs = await import("node:fs/promises")
		const path = await import("node:path")
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "928-keep-"))
		let settleChild: () => void = () => undefined
		const runPromise = new Promise<void>((resolve) => {
			settleChild = resolve
		})
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, runPromise]
		})
		const parentEmitter = new EventEmitter()
		const parent = parentEmitter as unknown as Task
		Object.assign(parent, {
			taskId: "parent-task",
			instanceId: "parent-inst",
			cwd: "/repo",
			taskGlobalStoragePath: tmp,
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		})
		manager.spawn(parent, { label: "keep", task: "finish", toolCallId: "tool-keep" })
		manager.getSession("child-task")?.messages.push({
			ts: 1,
			type: "say",
			say: "completion_result",
			text: "final-after-parent-abort",
		} as never)
		parentEmitter.emit("taskAborted")
		expect(manager.getSession("child-task")?.info.status).toBe("running")
		const waited = manager.waitForChildrenOf("parent-task")
		settleChild()
		await waited
		const { listInboxEntries } = await import("../subagentResultInbox")
		const entries = await listInboxEntries(tmp, "parent-task")
		expect(entries).toHaveLength(1)
		expect(entries[0].result).toBe("final-after-parent-abort")
		expect(entries[0].status).toBe("completed")
		expect(entries[0].toolCallId).toBe("tool-keep")
		createSpy.mockRestore()
		await fs.rm(tmp, { recursive: true, force: true })
	})
	// kilocode_change end

	test("spawn persists the child result to the parent inbox before clearing messages", async () => {
		const { manager } = setup()
		const os = await import("node:os")
		const fs = await import("node:fs/promises")
		const path = await import("node:path")
		const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "928-pm-"))
		let settleChild: () => void = () => undefined
		const runPromise = new Promise<void>((resolve) => {
			settleChild = resolve
		})
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, runPromise]
		})
		const parent = {
			taskId: "parent-task",
			instanceId: "parent-inst",
			cwd: "/repo",
			taskGlobalStoragePath: tmp,
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = manager.spawn(parent, {
			label: "inbox",
			task: "write result",
			toolCallId: "tool-1",
		})
		const session = manager.getSession("child-task")
		session?.messages.push({
			ts: 1,
			type: "say",
			say: "completion_result",
			text: "durable-result",
		} as never)
		settleChild()
		await spawned.done

		const { listInboxEntries } = await import("../subagentResultInbox")
		const entries = await listInboxEntries(tmp, "parent-task")
		expect(entries).toHaveLength(1)
		expect(entries[0].childSessionId).toBe("child-task")
		expect(entries[0].result).toBe("durable-result")
		expect(entries[0].deliveryState).toBe("pending")
		expect(entries[0].toolCallId).toBe("tool-1")
		expect(session?.messages).toEqual([])
		expect(session?.info.status).toBe("completed")
		createSpy.mockRestore()
		await fs.rm(tmp, { recursive: true, force: true })
	})

	test("inbox persist failure is recorded without mutating child status", async () => {
		const { manager } = setup()
		const createSpy = vi.spyOn(Task, "create").mockImplementation(() => {
			const child = { taskId: "child-task" } as Task
			return [child, Promise.resolve()]
		})
		const parent = {
			taskId: "parent-task",
			cwd: "/repo",
			apiConfiguration: { apiProvider: "openai" },
			enableCheckpoints: false,
			diffEnabled: false,
			checkpointTimeout: 42,
			subagent: undefined,
		} as unknown as Task

		const spawned = manager.spawn(parent, { label: "fail-inbox", task: "still complete" })
		await spawned.done
		const session = manager.getSession("child-task")
		expect(session?.info.status).toBe("completed")
		expect(session?.inboxPersistError).toMatch(/parent storage path missing/)
		createSpy.mockRestore()
	})

	test("worktreeWatchTargets watches only unarchived .kilocode/worktrees children", () => {
		const targets = worktreeWatchTargets(
			[
				{ name: "deeptask", path: "/media/kurz/aleber/vscode/deeptask", kind: "main", createdAt: 1 },
				{ name: "vscode", path: "/media/kurz/aleber/vscode", kind: "main", createdAt: 1, archivedAt: 2 },
				{ name: "AgentMCPS", path: "/media/kurz/aleber/AgentMCPS", kind: "main", createdAt: 1 },
			],
			new Set(["/media/kurz/aleber/AgentMCPS"]),
		)

		expect(targets).toEqual([
			{
				folderPath: "/media/kurz/aleber/vscode/deeptask",
				watchBase: "/media/kurz/aleber/vscode/deeptask/.kilocode/worktrees",
				pattern: "*",
			},
		])
		expect(
			targets.every((target) => !target.pattern.includes("/") && !target.watchBase.endsWith("/deeptask")),
		).toBe(true)
		expect(targets[0].watchBase.endsWith("/.kilocode/worktrees")).toBe(true)
	})

	test("archiveAndMoveConversationsToWorkspace hides chats under dest without a follow-up move", async () => {
		const { manager } = setup()
		const worktree = "/repo/.kilocode/worktrees/feature"
		const created = await manager.createConversation("/repo", {
			workspacePath: worktree,
			title: "feature chat",
		})

		const archived = await manager.archiveAndMoveConversationsToWorkspace(worktree, "/repo")
		expect(archived).toHaveLength(1)
		expect(archived[0].id).toBe(created.id)
		expect(archived[0].workspacePath).toBe("/repo")
		expect(archived[0].archivedAt).toEqual(expect.any(Number))

		const visible = await manager.listConversations()
		expect(visible.map((conversation) => conversation.id)).not.toContain(created.id)

		const hidden = await manager.listConversations(true)
		const moved = hidden.find((conversation) => conversation.id === created.id)
		expect(moved?.workspacePath).toBe("/repo")
		expect(moved?.archivedAt).toEqual(expect.any(Number))

		const lastActiveAt = moved?.lastActiveAt
		await manager.moveConversationsToWorkspace("/repo", "/repo")
		const afterMove = (await manager.listConversations(true)).find((conversation) => conversation.id === created.id)
		expect(afterMove?.archivedAt).toBe(moved?.archivedAt)
		expect(afterMove?.lastActiveAt).toBe(lastActiveAt)
		expect((await manager.listConversations()).map((conversation) => conversation.id)).not.toContain(created.id)
	})
})

describe("ParallelManager live parent settlement push", () => {
	test("notifyLiveParentOfChildSettlement focuses parent and says subtask_result once", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "running",
				createdAt: Date.now(),
			},
		})

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")
		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).toHaveBeenCalledWith("parent-task")
		expect(say).toHaveBeenCalledTimes(1)
		expect(say).toHaveBeenCalledWith("subtask_result", "child finished work")
	})

	test("does not focus parent while a grandchild is still running", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})
		;(manager as any).sessions.set("grandchild-task", {
			info: {
				sessionId: "grandchild-task",
				taskId: "grandchild-task",
				parentTaskId: "child-task",
				label: "grandchild",
				task: "grandchild",
				status: "running",
				createdAt: Date.now(),
			},
		})

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).not.toHaveBeenCalled()
		expect(say).toHaveBeenCalledWith("subtask_result", "child finished work")
	})

	test("does not focus parent while the nested dispatcher is waiting for children", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		manager.markWaitingForChildren("parent-task")
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).not.toHaveBeenCalled()
	})

	test("does not focus parent while a grandchild has an unanswered followup", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})
		;(manager as any).sessions.set("grandchild-task", {
			info: {
				sessionId: "grandchild-task",
				taskId: "grandchild-task",
				parentTaskId: "child-task",
				label: "grandchild",
				task: "grandchild",
				status: "completed",
				createdAt: Date.now(),
			},
			messages: [{ type: "ask", ask: "followup", text: "stay?", isAnswered: false }],
		})

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).not.toHaveBeenCalled()
		expect(manager.firstRunningDescendantSessionId("parent-task")).toBe("grandchild-task")
	})

	test("walks parentTaskId from conversations after the middle session is gone", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).conversations = [
			{
				id: "cv-child",
				folderPath: "/repo",
				sessionId: "child-task",
				parentTaskId: "parent-task",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
			{
				id: "cv-grand",
				folderPath: "/repo",
				sessionId: "grandchild-task",
				parentTaskId: "child-task",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
		]
		;(manager as any).sessions.set("grandchild-task", {
			info: {
				sessionId: "grandchild-task",
				taskId: "grandchild-task",
				parentTaskId: "child-task",
				label: "grandchild",
				task: "grandchild",
				status: "running",
				createdAt: Date.now(),
			},
			messages: [{ type: "ask", ask: "followup", text: "stay?", isAnswered: false }],
		})

		expect(manager.firstRunningDescendantSessionId("parent-task")).toBe("grandchild-task")
		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")
		expect(focusTask).not.toHaveBeenCalled()
	})

	test("does not treat a conversation-only descendant as live after every session settled", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).conversations = [
			{
				id: "cv-child",
				folderPath: "/repo",
				sessionId: "child-task",
				parentTaskId: "parent-task",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
			{
				id: "cv-grand",
				folderPath: "/repo",
				sessionId: "grandchild-task",
				parentTaskId: "child-task",
				createdAt: Date.now(),
				lastActiveAt: Date.now(),
			},
		]
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})

		expect(manager.firstRunningDescendantSessionId("parent-task")).toBeUndefined()
		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")
		expect(focusTask).toHaveBeenCalledWith("parent-task")
	})

	test("does not focus parent when the rail is already on a live descendant", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})
		;(manager as any).sessions.set("grandchild-task", {
			info: {
				sessionId: "grandchild-task",
				taskId: "grandchild-task",
				parentTaskId: "child-task",
				label: "grandchild",
				task: "grandchild",
				status: "running",
				createdAt: Date.now(),
			},
		})
		;(manager as any).conversations = [{ id: "cv-grandchild", sessionId: "grandchild-task" }]
		;(manager as any).activeConversationId = "cv-grandchild"

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).not.toHaveBeenCalled()
		expect(manager.isFocusOnDescendantOf("parent-task")).toBe(true)
	})

	test("focuses parent when the rail is on a completed descendant", async () => {
		const say = vi.fn().mockResolvedValue(undefined)
		const focusTask = vi.fn().mockResolvedValue(undefined)
		const parent = {
			taskId: "parent-task",
			clineMessages: [],
			say,
		}
		const provider = {
			context: { globalState: makeStorage(new Map()) },
			postMessageToWebview: async () => undefined,
			focusTask,
			getCurrentTask: () => parent,
		} as unknown as ConstructorParameters<typeof ParallelManager>[0]
		const manager = new ParallelManager(provider, new WorkspaceRegistry(makeStorage(new Map()) as never))
		;(manager as any).sessions.set("child-task", {
			info: {
				sessionId: "child-task",
				taskId: "child-task",
				parentTaskId: "parent-task",
				label: "child",
				task: "child",
				status: "completed",
				createdAt: Date.now(),
			},
		})
		;(manager as any).sessions.set("grandchild-task", {
			info: {
				sessionId: "grandchild-task",
				taskId: "grandchild-task",
				parentTaskId: "child-task",
				label: "grandchild",
				task: "grandchild",
				status: "completed",
				createdAt: Date.now(),
			},
		})
		;(manager as any).conversations = [{ id: "cv-grandchild", sessionId: "grandchild-task" }]
		;(manager as any).activeConversationId = "cv-grandchild"

		await manager.notifyLiveParentOfChildSettlement("child-task", "parent-task", "child finished work")

		expect(focusTask).toHaveBeenCalledWith("parent-task")
		expect(manager.isFocusOnDescendantOf("parent-task")).toBe(false)
	})
})
