// kilocode_change - new file
import * as vscode from "vscode"

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

import { TelemetryService } from "@roo-code/telemetry"

import { ContextProxy } from "../../config/ContextProxy"
import { ClineProvider } from "../ClineProvider"

vi.mock("fs/promises", () => ({
	mkdir: vi.fn().mockResolvedValue(undefined),
	writeFile: vi.fn().mockResolvedValue(undefined),
	readFile: vi.fn().mockResolvedValue(""),
	unlink: vi.fn().mockResolvedValue(undefined),
	rmdir: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("../../../utils/storage", () => ({
	getSettingsDirectoryPath: vi.fn().mockResolvedValue("/test/settings/path"),
	getTaskDirectoryPath: vi.fn().mockResolvedValue("/test/task/path"),
	getGlobalStoragePath: vi.fn().mockResolvedValue("/test/storage/path"),
}))

const { readUiMessagesPage } = vi.hoisted(() => ({
	readUiMessagesPage: vi.fn(),
}))

vi.mock("../../task-persistence", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../task-persistence")>()
	return {
		...actual,
		readUiMessagesPage,
	}
})

vi.mock("p-wait-for", () => ({
	__esModule: true,
	default: vi.fn().mockResolvedValue(undefined),
}))

vi.mock("vscode", () => ({
	ExtensionContext: vi.fn(),
	OutputChannel: vi.fn(),
	WebviewView: vi.fn(),
	Uri: {
		joinPath: vi.fn(),
		file: vi.fn(),
	},
	commands: {
		executeCommand: vi.fn().mockResolvedValue(undefined),
	},
	window: {
		showInformationMessage: vi.fn(),
		showWarningMessage: vi.fn(),
		showErrorMessage: vi.fn(),
		onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: vi.fn() })),
		createTextEditorDecorationType: vi.fn(() => ({
			key: "mock-decoration",
			dispose: vi.fn(),
		})),
	},
	workspace: {
		getConfiguration: vi.fn().mockReturnValue({
			get: vi.fn().mockReturnValue([]),
			update: vi.fn(),
		}),
		onDidChangeConfiguration: vi.fn().mockImplementation(() => ({
			dispose: vi.fn(),
		})),
	},
	env: {
		uriScheme: "vscode",
		language: "en",
		appName: "Visual Studio Code",
		uiKind: 1,
		machineId: "test-machine",
	},
	UIKind: {
		Desktop: 1,
		Web: 2,
		1: "Desktop",
		2: "Web",
	},
	ExtensionMode: {
		Production: 1,
		Development: 2,
		Test: 3,
	},
	version: "1.85.0",
}))

vi.mock("../../../utils/tts", () => ({
	setTtsEnabled: vi.fn(),
	setTtsSpeed: vi.fn(),
}))

vi.mock("../../../api", () => ({
	buildApiHandler: vi.fn(),
}))

vi.mock("../../../integrations/workspace/WorkspaceTracker", () => ({
	default: vi.fn().mockImplementation(() => ({
		initializeFilePaths: vi.fn(),
		dispose: vi.fn(),
	})),
}))

vi.mock("../../task/Task", () => ({
	Task: vi.fn(),
}))

vi.mock("../../kilocode/parallel/ParallelManager", () => ({
	ParallelManager: vi.fn().mockImplementation(() => ({
		broadcast: vi.fn().mockResolvedValue(undefined),
		registerMainFolder: vi.fn().mockResolvedValue(false),
		hydrateRegisteredWorkspaces: vi.fn().mockResolvedValue(undefined),
	})),
}))

vi.mock("@roo-code/cloud", () => ({
	CloudService: {
		hasInstance: vi.fn().mockReturnValue(true),
		get instance() {
			return {
				isAuthenticated: vi.fn().mockReturnValue(false),
				isCloudAgent: true,
				off: vi.fn(),
			}
		},
	},
	BridgeOrchestrator: {
		isEnabled: vi.fn().mockReturnValue(false),
	},
	getRooCodeApiUrl: vi.fn().mockReturnValue("https://app.roocode.com"),
}))

vi.mock("../../../shared/kilocode/cli-sessions/core/SessionManager", () => ({
	SessionManager: {
		init: vi.fn().mockReturnValue({
			startTimer: vi.fn(),
			setPath: vi.fn(),
			setWorkspaceDirectory: vi.fn(),
			destroy: vi.fn().mockResolvedValue(undefined),
		}),
	},
}))

describe("ClineProvider postStateToWebview coalesce", () => {
	let provider: ClineProvider
	let mockContext: vscode.ExtensionContext
	let mockOutputChannel: vscode.OutputChannel

	beforeEach(() => {
		vi.clearAllMocks()

		if (!TelemetryService.hasInstance()) {
			TelemetryService.createInstance([])
		}

		const globalState: Record<string, unknown> = {
			mode: "code",
			currentApiConfigName: "test-config",
		}

		mockContext = {
			extensionPath: "/test/path",
			extensionUri: {} as vscode.Uri,
			globalState: {
				get: vi.fn().mockImplementation((key: string) => globalState[key]),
				update: vi.fn().mockImplementation((key: string, value: unknown) => {
					globalState[key] = value
				}),
				keys: vi.fn().mockImplementation(() => Object.keys(globalState)),
			},
			workspaceState: {
				get: vi.fn().mockResolvedValue(undefined),
				update: vi.fn().mockResolvedValue(undefined),
				keys: vi.fn().mockReturnValue([]),
			},
			secrets: {
				get: vi.fn(),
				store: vi.fn(),
				delete: vi.fn(),
			},
			subscriptions: [],
			extension: {
				packageJSON: { version: "1.0.0" },
			},
			globalStorageUri: {
				fsPath: "/test/storage/path",
			},
		} as unknown as vscode.ExtensionContext

		mockOutputChannel = {
			appendLine: vi.fn(),
			clear: vi.fn(),
			dispose: vi.fn(),
		} as unknown as vscode.OutputChannel

		provider = new ClineProvider(mockContext, mockOutputChannel, "sidebar", new ContextProxy(mockContext))
		;(provider as any).customModesManager = {
			updateCustomMode: vi.fn(),
			getCustomModes: vi.fn().mockResolvedValue([]),
			dispose: vi.fn(),
		}
		;(provider as any)._parallelManager = {
			broadcast: vi.fn().mockResolvedValue(undefined),
			registerMainFolder: vi.fn().mockResolvedValue(false),
			hydrateRegisteredWorkspaces: vi.fn().mockResolvedValue(undefined),
		}
		;(provider as any)._parallelInit = Promise.resolve()
	})

	afterEach(async () => {
		await provider.dispose()
	})

	it("awaits the real postMessage and preserves clineMessages", async () => {
		const posted: unknown[] = []
		vi.spyOn(provider, "getStateToPostToWebview").mockResolvedValue({
			clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }],
		} as any)
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			await delay(15)
			posted.push(message)
		})

		await provider.postStateToWebview()

		expect(posted).toEqual([
			{
				type: "state",
				state: { clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }] },
			},
		])
	})

	it("rebuilds the trailing snapshot after concurrent mutations instead of holding the queued state", async () => {
		const snapshots: string[] = []
		let current = "first"
		let releaseFirst!: () => void
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})
		let builds = 0

		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async () => {
			builds += 1
			const captured = current
			if (builds === 1) {
				await firstGate
			}
			return { clineMessages: [{ ts: builds, type: "say", say: "text", text: captured }] } as any
		})
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			if (message.type === "state") {
				snapshots.push((message.state as any).clineMessages[0].text)
			}
			await delay(5)
		})

		const first = provider.postStateToWebview()
		await delay(5)
		current = "second"
		const second = provider.postStateToWebview()
		current = "latest"
		const third = provider.postStateToWebview()
		releaseFirst()
		await Promise.all([first, second, third])

		expect(snapshots).toEqual(["first", "latest"])
		expect(builds).toBe(2)
	})

	it("keeps at most one in-flight send while coalescing concurrent callers", async () => {
		let inFlight = 0
		let maxInFlight = 0
		let sends = 0
		let releaseFirst!: () => void
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})

		vi.spyOn(provider, "getStateToPostToWebview").mockResolvedValue({ clineMessages: [] } as any)
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			if (message.type !== "state") {
				return
			}
			inFlight += 1
			maxInFlight = Math.max(maxInFlight, inFlight)
			sends += 1
			if (sends === 1) {
				await firstGate
			} else {
				await delay(10)
			}
			inFlight -= 1
		})

		const first = provider.postStateToWebview()
		await delay(5)
		const callers = [
			first,
			provider.postStateToWebview(),
			provider.postStateToWebview(),
			provider.postStateToWebview(),
		]
		releaseFirst()
		await Promise.all(callers)

		expect(maxInFlight).toBe(1)
		expect(sends).toBe(2)
	})

	it("propagates send errors without permanently blocking a later retry", async () => {
		let shouldFail = true
		vi.spyOn(provider, "getStateToPostToWebview").mockResolvedValue({ clineMessages: [] } as any)
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async () => {
			await delay(8)
			if (shouldFail) {
				throw new Error("webview post failed")
			}
		})

		await expect(provider.postStateToWebview()).rejects.toThrow("webview post failed")
		shouldFail = false
		await expect(provider.postStateToWebview()).resolves.toBeUndefined()
	})

	it("redirects to the account tab when MDM requires cloud auth", async () => {
		const posted: Array<{ type: string; action?: string }> = []
		;(provider as any).mdmService = {
			requiresCloudAuth: () => true,
			isCompliant: () => ({ compliant: false }),
		}
		vi.spyOn(provider, "getStateToPostToWebview").mockResolvedValue({ clineMessages: [] } as any)
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			posted.push({ type: message.type, action: (message as any).action })
			await delay(5)
		})
		await delay(20)
		posted.length = 0

		await provider.postStateToWebview()

		expect(posted).toEqual([
			{ type: "state", action: undefined },
			{ type: "action", action: "cloudButtonClicked" },
		])
	})

	it("schedules a real parallel broadcast after the coalesced state send", async () => {
		const broadcast = vi.fn().mockResolvedValue(undefined)
		;(provider as any)._parallelManager = { broadcast }
		;(provider as any)._parallelInit = Promise.resolve()
		vi.spyOn(provider, "getStateToPostToWebview").mockResolvedValue({ clineMessages: [] } as any)
		vi.spyOn(provider, "postMessageToWebview").mockResolvedValue(undefined)
		await delay(20)
		broadcast.mockClear()

		await provider.postStateToWebview()
		await delay(10)

		expect(broadcast).toHaveBeenCalledTimes(1)
	})

	function mockFocusedTask(overrides?: {
		taskId?: string
		instanceId?: string
		epoch?: number
		clineMessages?: Array<{ ts: number; type: string; say: string; text: string }>
	}) {
		vi.spyOn(provider, "getFocusedChatTask").mockReturnValue({
			taskId: overrides?.taskId ?? "task-a",
			instanceId: overrides?.instanceId ?? "inst-1",
			clineMessagesEpoch: overrides?.epoch ?? 3,
			clineMessages: overrides?.clineMessages ?? [{ ts: 1, type: "say", say: "text", text: "hello" }],
		} as any)
	}

	it("posts the newest 256-row page on recycle rehydrate, not a compact head+tail", async () => {
		const stored = Array.from({ length: 400 }, (_, index) => ({
			ts: index + 1,
			type: "say",
			say: index === 0 ? "task" : "text",
			text: index === 0 ? "original prompt" : `row-${index + 1}`,
		}))
		mockFocusedTask({ clineMessages: stored })
		vi.spyOn(provider as any, "hasFileBasedSystemPromptOverride").mockResolvedValue(false)

		const state = await provider.getStateToPostToWebview({ includeClineMessages: true })
		expect(state.clineMessages).toHaveLength(256)
		expect(state.clineMessages?.[0]?.ts).toBe(145)
		expect(state.clineMessages?.at(-1)?.ts).toBe(400)
		expect(state.clineMessagesTombstoned).toBe(0)
		expect(state.transcriptPageStartIndex).toBe(144)
		expect(state.transcriptPageHasPrevious).toBe(true)
		expect(state.transcriptPageHasNext).toBe(false)
		expect(state.transcriptLength).toBe(400)
		expect(state.taskMessage).toEqual({
			ts: 1,
			type: "say",
			say: "task",
			text: "original prompt",
		})
		expect(state.transcriptPageTaskId).toBe("task-a")
		expect(state.transcriptPageInstanceId).toBe("inst-1")
	})

	it("rehydrates an aborted in-memory Task from the persisted ui_messages tail", async () => {
		const persisted = Array.from({ length: 4 }, (_, index) => ({
			ts: index + 1,
			type: "say",
			say: index === 0 ? "task" : "text",
			text: index === 0 ? "original prompt" : `row-${index + 1}`,
		}))
		readUiMessagesPage.mockResolvedValue({
			records: persisted,
			startIndex: 0,
			endIndexExclusive: 4,
			totalRecords: 4,
			bytesRead: 40,
			previousAnchorIndex: null,
			nextAnchorIndex: null,
		})
		mockFocusedTask({ clineMessages: [], epoch: 9 })
		vi.spyOn(provider as any, "hasFileBasedSystemPromptOverride").mockResolvedValue(false)

		const state = await provider.getStateToPostToWebview({ includeClineMessages: true })
		expect(readUiMessagesPage).toHaveBeenCalled()
		expect(state.clineMessages).toEqual(persisted)
		expect(state.transcriptLength).toBe(4)
		expect(state.taskMessage).toEqual(persisted[0])
		expect(state.transcriptPageTaskId).toBe("task-a")
	})

	it("keeps the leading taskMessage when the persisted page is only the tail", async () => {
		const head = { ts: 1, type: "say", say: "task", text: "original prompt" }
		const tail = Array.from({ length: 4 }, (_, index) => ({
			ts: 145 + index,
			type: "say",
			say: "text",
			text: `row-${145 + index}`,
		}))
		readUiMessagesPage.mockImplementation(async (_filePath: string, options?: { direction?: string; anchorIndex?: number }) => {
			if (options?.direction === "forward" && options?.anchorIndex === 0) {
				return {
					records: [head],
					startIndex: 0,
					endIndexExclusive: 1,
					totalRecords: 400,
					bytesRead: 20,
					previousAnchorIndex: null,
					nextAnchorIndex: 1,
				}
			}
			return {
				records: tail,
				startIndex: 144,
				endIndexExclusive: 148,
				totalRecords: 400,
				bytesRead: 80,
				previousAnchorIndex: 143,
				nextAnchorIndex: null,
			}
		})
		mockFocusedTask({ clineMessages: [], epoch: 9 })
		vi.spyOn(provider as any, "hasFileBasedSystemPromptOverride").mockResolvedValue(false)
		vi.spyOn(provider, "getTaskHistory").mockReturnValue([
			{ id: "task-a", number: 1, ts: 1, task: "original prompt" },
		] as any)

		const state = await provider.getStateToPostToWebview({ includeClineMessages: true })
		expect(readUiMessagesPage).toHaveBeenCalledWith(
			expect.stringContaining("ui_messages"),
			expect.objectContaining({ direction: "backward" }),
		)
		expect(readUiMessagesPage).toHaveBeenCalledWith(
			expect.stringContaining("ui_messages"),
			expect.objectContaining({ direction: "forward", anchorIndex: 0, maxRows: 1 }),
		)
		expect(state.clineMessages).toEqual(tail)
		expect(state.transcriptPageStartIndex).toBe(144)
		expect(state.transcriptLength).toBe(400)
		expect(state.taskMessage).toEqual(head)
		expect(state.transcriptPageTaskId).toBe("task-a")
		expect(state.transcriptPageInstanceId).toBe("inst-1")
		expect(state.currentTaskItem).toMatchObject({ id: "task-a", task: "original prompt" })
	})

	it("still posts an empty transcript for an intentional pending new chat", async () => {
		readUiMessagesPage.mockClear()
		;(provider as any).pendingNewConversation = { id: "cv-new", folderPath: "/repo" }
		vi.spyOn(provider as any, "hasFileBasedSystemPromptOverride").mockResolvedValue(false)

		const state = await provider.getStateToPostToWebview({ includeClineMessages: true })
		expect(readUiMessagesPage).not.toHaveBeenCalled()
		expect(state.clineMessages).toEqual([])
		expect(state.transcriptLength).toBe(0)
		expect(state.taskMessage).toBeUndefined()
		;(provider as any).pendingNewConversation = undefined
	})

	it("omits an abort-empty bound transcript instead of posting clineMessages: []", async () => {
		readUiMessagesPage.mockRejectedValue(new Error("ui_messages not ready"))
		mockFocusedTask({ clineMessages: [], epoch: 9 })
		vi.spyOn(provider as any, "hasFileBasedSystemPromptOverride").mockResolvedValue(false)
		vi.spyOn(provider, "getTaskHistory").mockReturnValue([
			{ id: "task-a", number: 1, ts: 1, task: "original prompt" },
		] as any)

		const state = await provider.getStateToPostToWebview({ includeClineMessages: true })
		expect(state.clineMessages).toBeUndefined()
		expect(state.userMessageRail).toBeUndefined()
		expect(state.currentTaskItem).toMatchObject({ id: "task-a", task: "original prompt" })
	})

	it("omits clineMessages on an incremental post when the transcript cursor is unchanged", async () => {
		mockFocusedTask()
		const includes: Array<boolean | undefined> = []
		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async (options) => {
			includes.push(options?.includeClineMessages)
			return options?.includeClineMessages === false
				? ({ soundEnabled: false } as any)
				: ({ clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }] } as any)
		})
		const posted: unknown[] = []
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			posted.push(message)
		})

		await provider.postStateToWebview()
		await provider.postStateToWebview()

		expect(includes).toEqual([true, false])
		expect(posted).toEqual([
			{
				type: "state",
				state: { clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }] },
			},
			{ type: "state", state: { soundEnabled: false } },
		])
	})

	it("does not omit clineMessages when the focused task changes during getStateToPostToWebview", async () => {
		mockFocusedTask({ taskId: "task-a", instanceId: "inst-1" })
		const includes: Array<boolean | undefined> = []
		let releaseSecond!: () => void
		const secondGate = new Promise<void>((resolve) => {
			releaseSecond = resolve
		})
		let builds = 0
		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async (options) => {
			builds += 1
			includes.push(options?.includeClineMessages)
			if (builds === 2) {
				await secondGate
			}
			const focused = provider.getFocusedChatTask() as { taskId?: string } | undefined
			return options?.includeClineMessages === false
				? ({
						currentTaskItem: { id: focused?.taskId },
						isActivelyRunning: true,
					} as any)
				: ({
						currentTaskItem: { id: focused?.taskId },
						clineMessages: [{ ts: 1, type: "say", say: "text", text: focused?.taskId }],
						transcriptPageTaskId: focused?.taskId,
						isActivelyRunning: true,
					} as any)
		})
		const posted: Array<{ type?: string; state?: { currentTaskItem?: { id?: string }; clineMessages?: unknown } }> =
			[]
		vi.spyOn(provider, "postMessageToWebview").mockImplementation(async (message) => {
			posted.push(message as any)
		})

		await provider.postStateToWebview()
		const second = provider.postStateToWebview()
		await delay(5)
		mockFocusedTask({ taskId: "task-b", instanceId: "inst-2", epoch: 1 })
		releaseSecond()
		await second

		const last = posted.at(-1)?.state
		expect(last?.currentTaskItem?.id).toBe("task-b")
		expect(last?.clineMessages).toEqual([{ ts: 1, type: "say", say: "text", text: "task-b" }])
		expect(includes).toContain(true)
	})

	it("posts clineMessages on force even when a later non-force request shares the coalesced batch", async () => {
		mockFocusedTask()
		const includes: Array<boolean | undefined> = []
		let releaseFirst!: () => void
		const firstGate = new Promise<void>((resolve) => {
			releaseFirst = resolve
		})
		let builds = 0
		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async (options) => {
			builds += 1
			includes.push(options?.includeClineMessages)
			if (builds === 1) {
				await firstGate
			}
			return { clineMessages: [{ ts: builds, type: "say", say: "text", text: "hello" }] } as any
		})
		vi.spyOn(provider, "postMessageToWebview").mockResolvedValue(undefined)

		const first = provider.postStateToWebview()
		await delay(5)
		const tail = provider.postStateToWebview({ force: true })
		const dropped = provider.postStateToWebview()
		releaseFirst()
		await Promise.all([first, tail, dropped])

		expect(includes).toEqual([true, true])
	})

	it("posts an empty transcript after abort clears the posted cursor", async () => {
		mockFocusedTask()
		const includes: Array<boolean | undefined> = []
		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async (options) => {
			includes.push(options?.includeClineMessages)
			return options?.includeClineMessages === false
				? ({ soundEnabled: false } as any)
				: ({ clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }] } as any)
		})
		vi.spyOn(provider, "postMessageToWebview").mockResolvedValue(undefined)

		await provider.postStateToWebview()
		vi.spyOn(provider, "getFocusedChatTask").mockReturnValue(undefined)
		await provider.postStateToWebview()
		expect(includes).toEqual([true, true])

		includes.length = 0
		await provider.postStateToWebview()
		expect(includes).toEqual([false])

		provider.invalidatePostedClineMessagesCursor()
		includes.length = 0
		await provider.postStateToWebview()
		expect(includes).toEqual([true])
	})

	it("rewrites webview.html and rehydrates the next snapshot from the compact host cursor", async () => {
		mockFocusedTask()
		const includes: Array<boolean | undefined> = []
		vi.spyOn(provider, "getStateToPostToWebview").mockImplementation(async (options) => {
			includes.push(options?.includeClineMessages)
			return options?.includeClineMessages === false
				? ({ soundEnabled: false } as any)
				: ({ clineMessages: [{ ts: 1, type: "say", say: "text", text: "hello" }] } as any)
		})
		vi.spyOn(provider, "postMessageToWebview").mockResolvedValue(undefined)
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")

		await provider.postStateToWebview()
		await provider.postStateToWebview()
		expect(includes).toEqual([true, false])

		const view = { webview: { html: "<html>stale</html>" }, visible: false }
		;(provider as any).view = view
		;(provider as any).isViewLaunched = true

		expect(await provider.recycleWebviewDocument()).toBe(true)
		expect(view.webview.html).toBe("<html>recycled</html>")
		expect((provider as any).isViewLaunched).toBe(false)

		includes.length = 0
		await provider.postStateToWebview()
		expect(includes).toEqual([true])
	})

	it("cools down so a second rewrite cannot loop with the recycle itself", async () => {
		const postState = vi.spyOn(provider, "postStateToWebview").mockResolvedValue(undefined)
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		;(provider as any).view = { webview: { html: "<html>stale</html>" }, visible: false }

		expect(await provider.recycleWebviewDocument()).toBe(true)
		expect(postState).not.toHaveBeenCalled()
		expect(await provider.recycleWebviewDocument()).toBe(false)
	})

	it("drops a gray document without waiting on a compact snapshot post", async () => {
		const postState = vi.spyOn(provider, "postStateToWebview").mockRejectedValue(new Error("compact snapshot failed"))
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		const view = { webview: { html: "<html>stale</html>" }, visible: false }
		;(provider as any).view = view

		expect(await provider.recycleWebviewDocument()).toBe(true)
		expect(postState).not.toHaveBeenCalled()
		expect(view.webview.html).toBe("<html>recycled</html>")
		expect((provider as any).pendingHiddenHeapRecycle).toBe(false)
	})

	it("recycles the document from a blank sensor and ignores a later tick", async () => {
		const recycle = vi.spyOn(provider, "recycleWebviewDocument").mockResolvedValue(true)

		provider.ingestRuntimeSensor({ kind: "blank" })
		provider.ingestRuntimeSensor({ kind: "tick" })

		expect(recycle).toHaveBeenCalledTimes(1)
	})

	it("does not rewrite webview.html on freeze or moderate used-heap", async () => {
		const recycle = vi.spyOn(provider, "recycleWebviewDocument").mockResolvedValue(true)
		const compact = vi.spyOn(provider, "compactRendererInPlace").mockResolvedValue(true)

		provider.ingestRuntimeSensor({ kind: "freeze" })
		provider.ingestRuntimeSensor({
			kind: "tick",
			webview: { heapUsedMb: 512, heapPercent: 40 },
		})

		expect(recycle).not.toHaveBeenCalled()
		expect(compact).toHaveBeenCalledTimes(1)
	})

	it("parks a visible 80% heap and rewrites only after the panel hides", async () => {
		const recycle = vi.spyOn(provider, "recycleWebviewDocument")
		const compact = vi.spyOn(provider, "compactRendererInPlace").mockResolvedValue(true)
		const postState = vi.spyOn(provider, "postStateToWebview").mockResolvedValue(undefined)
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		const view = { webview: { html: "<html>live</html>" }, visible: true }
		;(provider as any).view = view

		provider.ingestRuntimeSensor({
			kind: "tick",
			webview: { heapUsedMb: 800, heapPercent: 80 },
		})

		expect(recycle).not.toHaveBeenCalled()
		expect(view.webview.html).toBe("<html>live</html>")
		expect(compact).toHaveBeenCalledTimes(1)
		expect((provider as any).pendingHiddenHeapRecycle).toBe(true)

		view.visible = false
		await (provider as any).flushPendingHiddenHeapRecycle()

		expect(recycle).toHaveBeenCalledTimes(1)
		expect(view.webview.html).toBe("<html>recycled</html>")
		expect((provider as any).pendingHiddenHeapRecycle).toBe(false)
		expect(postState).not.toHaveBeenCalled()
	})

	it("rewrites a visible 90% heap immediately so the V8 arena cannot OOM-die", async () => {
		const compact = vi.spyOn(provider, "compactRendererInPlace").mockResolvedValue(true)
		const recycle = vi.spyOn(provider, "recycleWebviewDocument")
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		const view = { webview: { html: "<html>live</html>" }, visible: true }
		;(provider as any).view = view
		;(provider as any).isViewLaunched = true

		provider.ingestRuntimeSensor({
			kind: "tick",
			webview: { heapUsedMb: 800, heapPercent: 90 },
		})

		expect(recycle).toHaveBeenCalledWith({ allowVisible: true, skipCooldown: false })
		expect(compact).not.toHaveBeenCalled()
		await recycle.mock.results[0]!.value
		expect(view.webview.html).toBe("<html>recycled</html>")
		expect((provider as any).isViewLaunched).toBe(false)
		expect((provider as any).pendingHiddenHeapRecycle).toBe(false)
	})

	it("rewrites webview.html when a hidden renderer heap percent crosses 80", async () => {
		const recycle = vi.spyOn(provider, "recycleWebviewDocument").mockResolvedValue(true)
		const compact = vi.spyOn(provider, "compactRendererInPlace").mockResolvedValue(true)
		;(provider as any).view = { webview: { html: "<html>live</html>" }, visible: false }

		provider.ingestRuntimeSensor({
			kind: "tick",
			webview: { heapUsedMb: 800, heapPercent: 90, hidden: true },
		})

		expect(recycle).toHaveBeenCalledTimes(1)
		expect(compact).not.toHaveBeenCalled()
	})

	it("does not rewrite a visible live panel from recycleWebviewDocument", async () => {
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		const view = { webview: { html: "<html>live</html>" }, visible: true }
		;(provider as any).view = view

		expect(await provider.recycleWebviewDocument()).toBe(false)
		expect(view.webview.html).toBe("<html>live</html>")
		expect((provider as any).pendingHiddenHeapRecycle).toBe(true)
	})

	it("rewrites a visible dead document so the gray panel can rehydrate", async () => {
		const recycle = vi.spyOn(provider, "recycleWebviewDocument").mockResolvedValue(true)
		;(provider as any).view = { webview: { html: "<html>dead</html>" }, visible: true }

		provider.ingestRuntimeSensor({ kind: "blank" })

		expect(recycle).toHaveBeenCalledWith({ allowVisible: true, skipCooldown: true })
	})

	it("rewrites a gray document even inside the heap-recycle cooldown", async () => {
		vi.spyOn(provider as any, "getHtmlContent").mockResolvedValue("<html>recycled</html>")
		const view = { webview: { html: "<html>stale</html>" }, visible: true }
		;(provider as any).view = view
		;(provider as any).lastWebviewRecycleAt = Date.now()

		expect(await provider.recycleWebviewDocument()).toBe(false)
		expect(view.webview.html).toBe("<html>stale</html>")
		expect(await provider.recycleWebviewDocument({ allowVisible: true, skipCooldown: true })).toBe(true)
		expect(view.webview.html).toBe("<html>recycled</html>")
	})

	it("compacts in place without rewriting html, posting a tail page, or omitting the middle", async () => {
		mockFocusedTask()
		const getState = vi.spyOn(provider, "getStateToPostToWebview")
		const postState = vi.spyOn(provider, "postStateToWebview")
		const postMessage = vi.spyOn(provider, "postMessageToWebview").mockResolvedValue(undefined)
		const view = { webview: { html: "<html>live</html>" } }
		;(provider as any).view = view
		;(provider as any).isViewLaunched = true

		expect(await provider.compactRendererInPlace()).toBe(true)
		expect(view.webview.html).toBe("<html>live</html>")
		expect((provider as any).isViewLaunched).toBe(true)
		expect(getState).not.toHaveBeenCalled()
		expect(postState).not.toHaveBeenCalled()
		expect(postMessage).toHaveBeenCalledTimes(1)
		expect(postMessage).toHaveBeenCalledWith({ type: "compactRenderer" })

		expect(await provider.compactRendererInPlace()).toBe(false)
	})
})
