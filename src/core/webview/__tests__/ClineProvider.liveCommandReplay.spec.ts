import { spawn } from "child_process"
import { describe, expect, it, vi, beforeEach } from "vitest"

vi.mock("vscode", () => ({
	ExtensionContext: vi.fn(),
	Uri: { joinPath: vi.fn(), file: vi.fn() },
	commands: { executeCommand: vi.fn().mockResolvedValue(undefined) },
	window: {
		showInformationMessage: vi.fn(),
		showWarningMessage: vi.fn(),
		showErrorMessage: vi.fn(),
		createTextEditorDecorationType: vi.fn(() => ({ dispose: vi.fn() })),
	},
	workspace: {
		getConfiguration: vi.fn().mockReturnValue({ get: vi.fn().mockReturnValue([]), update: vi.fn() }),
		onDidChangeConfiguration: vi.fn(() => ({ dispose: vi.fn() })),
	},
	env: { uriScheme: "vscode", language: "en", appName: "VSCodium", uiKind: 1 },
	ExtensionMode: { Production: 1, Development: 2, Test: 3 },
}))

vi.mock("@roo-code/telemetry", () => ({
	TelemetryService: { instance: { captureModeSwitch: vi.fn() } },
}))

// Borrow the real prototype so focusTask, the live-command registry, and the
// sticky mode/profile restoration run as production code against mock fields.

const postMessageToWebview = vi.fn().mockResolvedValue(undefined)
const parallelManager = {
	conversationForSession: vi.fn(),
	setActiveConversation: vi.fn().mockResolvedValue(undefined),
	broadcast: vi.fn().mockResolvedValue(undefined),
}

const provider: any = {
	postMessageToWebview,
	postStateToWebview: vi.fn().mockResolvedValue(undefined),
	parallelManager,
	pendingNewConversation: undefined,
	clineStack: [],
	getGlobalState: vi.fn().mockReturnValue(undefined),
	updateGlobalState: vi.fn().mockResolvedValue(undefined),
	emit: vi.fn(),
}

import { ClineProvider } from "../ClineProvider"

Object.setPrototypeOf(provider, ClineProvider.prototype)

describe("ClineProvider live-command registry (fix 6)", () => {
	beforeEach(() => {
		;(ClineProvider as any).activeCommandExecutionsByTask = new Map()
		postMessageToWebview.mockClear()
	})

	it("tracks started/output as live and removes them on exit or timeout", () => {
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "sleep 1")
		provider.trackCommandExecutionStatus("task-a", "e1", "output")
		provider.trackCommandExecutionStatus("task-a", "e2", "started", "sleep 2")
		expect((ClineProvider as any).activeCommandExecutionsByTask.get("task-a")).toEqual([
			{ executionId: "e1", command: "sleep 1", status: "started" },
			{ executionId: "e2", command: "sleep 2", status: "started" },
		])
		expect(provider.getActiveCommands()).toEqual([])

		provider.trackCommandExecutionStatus("task-a", "e1", "exited")
		expect((ClineProvider as any).activeCommandExecutionsByTask.get("task-a")).toHaveLength(1)

		provider.trackCommandExecutionStatus("task-a", "e2", "timeout")
		expect((ClineProvider as any).activeCommandExecutionsByTask.has("task-a")).toBe(false)
	})

	it("lists only backgrounded commands on the folder rail", () => {
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "sleep 1")
		provider.trackCommandExecutionStatus("task-a", "e2", "backgrounded", "sleep 999")
		provider.trackCommandExecutionStatus("task-a", "e3", "fallback", "npm test")
		expect((ClineProvider as any).activeCommandExecutionsByTask.get("task-a")).toEqual([
			{ executionId: "e1", command: "sleep 1", status: "started" },
			{ executionId: "e2", command: "sleep 999", status: "backgrounded" },
		])
		expect(provider.getActiveCommands()).toEqual([
			{ taskId: "task-a", executionId: "e2", command: "sleep 999", status: "backgrounded" },
		])

		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "sleep 1")
		expect(provider.getActiveCommands()).toEqual([
			{ taskId: "task-a", executionId: "e1", command: "sleep 1", status: "backgrounded" },
			{ taskId: "task-a", executionId: "e2", command: "sleep 999", status: "backgrounded" },
		])
	})

	it("keeps a detached daemon on the rail after the parent exits", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "self_wake.py start")
		provider.trackCommandExecutionStatus("task-a", "e1", "exited", "self_wake.py start", child.pid)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
		expect(provider.killTrackedCommandPid("task-a", "missing")).toBe(false)
	})

	it("restores a daemon on the rail when pid arrives after exited", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "self_wake.py start")
		provider.trackCommandExecutionStatus("task-a", "e1", "exited")
		expect(provider.getActiveCommands()).toEqual([])
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "self_wake.py start", child.pid)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("keeps a live backgrounded daemon when a later pid-less exited arrives", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "self_wake.py start")
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "self_wake.py start", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "exited")
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("promotes a started row with a live pid when a pid-less exited arrives", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "bg_rail_probe_start.sh", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "exited")
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "bg_rail_probe_start.sh",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("keeps a backgrounded daemon when a later exited event has no pid", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "self_wake.py start")
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "self_wake.py start", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "exited")
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("keeps a backgrounded daemon when a later exited event carries a dead pid", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "self_wake.py start")
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "self_wake.py start", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "exited", "self_wake.py start", 1)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("does not overwrite a backgrounded daemon pid with a still-alive parent pid on exited", () => {
		const daemon = { pid: process.pid }
		const parentPid = process.ppid
		expect(parentPid).toBeGreaterThan(1)
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "restart_rail_bg_daemon.sh")
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "restart_rail_bg_daemon.sh", daemon.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "exited", "restart_rail_bg_daemon.sh", parentPid)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "restart_rail_bg_daemon.sh",
				status: "backgrounded",
				pid: daemon.pid,
			},
		])
	})

	it("lets another ClineProvider instance read a backgrounded daemon from the shared map", () => {
		const child = { pid: process.pid }
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "self_wake.py start", child.pid)
		const other: any = {
			postStateToWebview: vi.fn().mockResolvedValue(undefined),
		}
		Object.setPrototypeOf(other, ClineProvider.prototype)
		expect(other.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "self_wake.py start",
				status: "backgrounded",
				pid: child.pid,
			},
		])
	})

	it("drops the row on exit when no live pid remains", () => {
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "echo done")
		provider.trackCommandExecutionStatus("task-a", "e1", "exited", "echo done", 1)
		expect((ClineProvider as any).activeCommandExecutionsByTask.has("task-a")).toBe(false)
		expect(provider.getActiveCommands()).toEqual([])
	})

	it("promotes a live-pid started command to the rail on inference timeout", () => {
		const child = spawn("sleep", ["30"], { stdio: "ignore" })
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "sleep 30", child.pid)
		expect(provider.getActiveCommands()).toEqual([])
		provider.trackCommandExecutionStatus("task-a", "e1", "timeout", "sleep 30", child.pid)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "sleep 30",
				status: "backgrounded",
				pid: child.pid,
			},
		])
		try {
			process.kill(child.pid!, "SIGKILL")
		} catch {
			// already gone
		}
	})

	it("does not drop a live backgrounded daemon on inference timeout", () => {
		const child = spawn("sleep", ["30"], { stdio: "ignore" })
		provider.trackCommandExecutionStatus("task-a", "e1", "started", "sleep 30", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "sleep 30", child.pid)
		provider.trackCommandExecutionStatus("task-a", "e1", "timeout", "sleep 30", child.pid)
		expect(provider.getActiveCommands()).toEqual([
			{
				taskId: "task-a",
				executionId: "e1",
				command: "sleep 30",
				status: "backgrounded",
				pid: child.pid,
			},
		])
		try {
			process.kill(child.pid!, "SIGKILL")
		} catch {
			// already gone
		}
	})

	it("untrackCommandExecution removes a backgrounded rail row", () => {
		const child = spawn("sleep", ["30"], { stdio: "ignore" })
		provider.trackCommandExecutionStatus("task-a", "e1", "backgrounded", "sleep 30", child.pid)
		expect(provider.getActiveCommands()).toHaveLength(1)
		provider.untrackCommandExecution("task-a", "e1")
		expect(provider.getActiveCommands()).toEqual([])
		try {
			process.kill(child.pid!, "SIGKILL")
		} catch {
			// already gone
		}
	})

	it("ignores events without a taskId (legacy hosts)", () => {
		provider.trackCommandExecutionStatus(undefined, "e1", "started")
		expect((ClineProvider as any).activeCommandExecutionsByTask.size).toBe(0)
	})

	it("replays live commands to the webview for the focused task only", () => {
		const taskA = { taskId: "task-a", getTaskMode: vi.fn(), getTaskApiConfigName: vi.fn() }
		provider.clineStack = [taskA]
		provider.getFocusedChatTask = () => taskA

		provider.trackCommandExecutionStatus("task-a", "e1", "started")
		provider.trackCommandExecutionStatus("task-b", "e9", "started")

		provider.replayFocusedTaskLiveCommands()

		expect(postMessageToWebview).toHaveBeenCalledTimes(1)
		const payload = JSON.parse(postMessageToWebview.mock.calls[0][0].text)
		expect(payload.executionId).toBe("e1")
		expect(payload.status).toBe("started")
		expect(payload.taskId).toBe("task-a")
	})

	it("replays nothing when the focused task has no live commands", () => {
		const taskB = { taskId: "task-b" }
		provider.clineStack = [taskB]
		provider.getFocusedChatTask = () => taskB

		provider.replayFocusedTaskLiveCommands()
		expect(postMessageToWebview).not.toHaveBeenCalled()
	})

	it("does not treat leftover live commands as occupancy after the loop is idle", () => {
		const waitTask = {
			taskId: "task-wait",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isStreaming: false,
			isActivelyRunningTaskLoop: () => false,
		}
		provider.clineStack = [waitTask]
		provider._liveTaskCoordinator = undefined
		provider.trackCommandExecutionStatus("task-wait", "e-wait", "started")

		const live = provider.getLiveTasks()
		expect(live).toEqual([
			expect.objectContaining({
				taskId: "task-wait",
				isActivelyRunning: false,
			}),
		])
	})

	it("still counts an active wait-command loop as occupancy", () => {
		const waitTask = {
			taskId: "task-wait-loop",
			cwd: "/repo",
			abort: false,
			abandoned: false,
			isStreaming: false,
			isActivelyRunningTaskLoop: () => true,
		}
		provider.clineStack = [waitTask]
		provider._liveTaskCoordinator = undefined

		const live = provider.getLiveTasks()
		expect(live).toEqual([
			expect.objectContaining({
				taskId: "task-wait-loop",
				isActivelyRunning: true,
			}),
		])
	})
})

describe("ClineProvider commandExecutionStatus chat isolation", () => {
	const postToWebview = async (message: { type: string; text: string }) =>
		ClineProvider.prototype.postMessageToWebview.call(provider, message as any)

	beforeEach(() => {
		provider.pendingNewConversation = undefined
		provider.view = { webview: { postMessage: vi.fn().mockResolvedValue(undefined) } }
		provider.getFocusedChatTask = () => ({ taskId: "focused-task" })
	})

	it("broadcasts only the focused task's command chrome", () => {
		expect(provider.shouldBroadcastCommandExecutionToChat("focused-task")).toBe(true)
		expect(provider.shouldBroadcastCommandExecutionToChat("background-task")).toBe(false)
		expect(provider.shouldBroadcastCommandExecutionToChat(undefined)).toBe(false)
	})

	it("drops background commandExecutionStatus before the webview", async () => {
		await postToWebview({
			type: "commandExecutionStatus",
			text: JSON.stringify({
				executionId: "bg-1",
				status: "started",
				command: "sleep 999",
				taskId: "background-task",
			}),
		})

		expect(provider.view.webview.postMessage).not.toHaveBeenCalled()
	})

	it("drops unscoped commandExecutionStatus when the focused chat is known", async () => {
		await postToWebview({
			type: "commandExecutionStatus",
			text: JSON.stringify({
				executionId: "legacy-1",
				status: "started",
				command: "sleep 999",
			}),
		})

		expect(provider.view.webview.postMessage).not.toHaveBeenCalled()
	})

	it("posts the focused task's live command status to the webview", async () => {
		const payload = {
			executionId: "fg-1",
			status: "started",
			command: "sleep 1",
			taskId: "focused-task",
		}

		await postToWebview({
			type: "commandExecutionStatus",
			text: JSON.stringify(payload),
		})

		expect(provider.view.webview.postMessage).toHaveBeenCalledTimes(1)
		expect(JSON.parse(provider.view.webview.postMessage.mock.calls[0][0].text)).toEqual(payload)
	})
})

describe("handleModeSwitch targets the focused conversation (fix 7A)", () => {
	beforeEach(() => {
		provider.updateGlobalState.mockClear()
	})

	it("does not write the mode into a background stack-top task when a focused task exists", async () => {
		const focusedTask = { taskId: "task-focused" }
		const stackTopTask = { taskId: "task-stack-top" }
		provider.clineStack = [stackTopTask]
		provider.getCurrentTask = () => stackTopTask
		provider.getFocusedChatTask = () => focusedTask
		provider.resolveStickyTaskTarget = () => focusedTask
		provider.getGlobalState = vi.fn().mockReturnValue([])
		provider.updateTaskHistory = vi.fn().mockResolvedValue(undefined)
		provider.providerSettingsManager = {
			getModeConfigId: vi.fn().mockResolvedValue(undefined),
			listConfig: vi.fn().mockResolvedValue([]),
		}
		provider.telemetry = { captureModeSwitch: vi.fn() }
		;(focusedTask as any).emit = vi.fn()

		await provider.handleModeSwitch("code" as any)

		// No taskHistory entry for the stack-top task was rewritten.
		const historyWrite = provider.updateTaskHistory.mock.calls?.[0]?.[0]
		expect(historyWrite?.id).not.toBe("task-stack-top")
	})

	it("switching modes on a pending new conversation touches no task at all", async () => {
		provider.pendingNewConversation = { id: "cv-new" }
		provider.resolveStickyTaskTarget = ClineProvider.prototype["resolveStickyTaskTarget"]
		// Force the pending branch through the real resolver.
		provider.resolveStickyTaskTarget = () => undefined

		const stackTopTask = { taskId: "task-stack-top", emit: vi.fn() }
		provider.clineStack = [stackTopTask]
		provider.getCurrentTask = () => stackTopTask
		provider.getGlobalState = vi.fn().mockReturnValue([])
		provider.updateTaskHistory = vi.fn().mockResolvedValue(undefined)
		provider.providerSettingsManager = {
			getModeConfigId: vi.fn().mockResolvedValue(undefined),
			listConfig: vi.fn().mockResolvedValue([]),
		}

		await provider.handleModeSwitch("code" as any)

		expect(provider.updateTaskHistory).not.toHaveBeenCalled()
		// Only the global mode selector follows: exactly the state.mode write.
		const stateWrites = provider.updateGlobalState.mock.calls.filter(([key]: [string]) => key === "mode")
		expect(stateWrites).toHaveLength(1)
		provider.pendingNewConversation = undefined
	})
})
