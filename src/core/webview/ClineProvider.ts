import os from "os"
import * as path from "path"
import fs from "fs/promises"
import { readFileSync } from "fs"
import EventEmitter from "events"
import { CoalesceLatestWork } from "./helpers/coalesceLatestWork" // kilocode_change
import {
	clineMessagesSnapshotCursor,
	extractTaskMessage,
	shouldLoadPersistedTranscript,
	shouldOmitEmptyBoundTranscript,
	shouldPostClineMessages,
	shouldPreserveTranscriptForMissingFocusedTask,
} from "./helpers/clineMessagesSnapshot" // kilocode_change
import {
	shouldCompactRendererFromSensor,
	shouldRecycleBannerHeapFromSensor,
	shouldRecycleBeforeWebviewLaunch,
	shouldRecycleDeadDocumentFromSensor,
	shouldRecycleHeapFromSensor,
	shouldRecycleWebviewFromSensor,
} from "./helpers/recycleWebview" // kilocode_change
import { IncrementalImageOmitter } from "../../shared/incrementalImageOmit" // kilocode_change

import { Anthropic } from "@anthropic-ai/sdk"
import delay from "delay"
import axios from "axios"
import pWaitFor from "p-wait-for"
import * as vscode from "vscode"

import {
	type TaskProviderLike,
	type TaskProviderEvents,
	type GlobalState,
	type ProviderName,
	type ProviderSettings,
	type RooCodeSettings,
	type ProviderSettingsEntry,
	type StaticAppProperties,
	type DynamicAppProperties,
	type CloudAppProperties,
	type TaskProperties,
	type GitProperties,
	type TelemetryProperties,
	type TelemetryPropertiesProvider,
	type CodeActionId,
	type CodeActionName,
	type TerminalActionId,
	type TerminalActionPromptType,
	type HistoryItem,
	type CloudUserInfo,
	type CloudOrganizationMembership,
	type CreateTaskOptions,
	type ParallelWorkspace,
	type TokenUsage,
	type ToolUsage,
	type ExtensionMessage,
	type ExtensionState,
	type MarketplaceInstalledMetadata,
	RooCodeEventName,
	TelemetryEventName, // kilocode_change
	requestyDefaultModelId,
	openRouterDefaultModelId,
	glamaDefaultModelId, // kilocode_change
	DEFAULT_TERMINAL_OUTPUT_CHARACTER_LIMIT,
	DEFAULT_WRITE_DELAY_MS,
	ORGANIZATION_ALLOW_ALL,
	DEFAULT_MODES,
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
	getModelId,
	isTypicalProvider,
	modelIdKeys,
	modelIdKeysByProvider,
} from "@roo-code/types"
import {
	mergeUserMessageRailTicks,
	projectCommandExecutionStatusTextForDisplay,
	projectCommandMessageForDisplay,
	projectUserMessageRailIndex,
} from "@roo-code/core"
import { aggregateTaskCostsRecursive, type AggregatedCosts } from "./aggregateTaskCosts"
import { TelemetryService } from "@roo-code/telemetry"
import { CloudService, BridgeOrchestrator, getRooCodeApiUrl } from "@roo-code/cloud"

import { Package } from "../../shared/package"
import { getCommand } from "../../utils/commands"
import { findLast } from "../../shared/array"
import { supportPrompt } from "../../shared/support-prompt"
import { GlobalFileNames } from "../../shared/globalFileNames"
import { Mode, defaultModeSlug, getModeBySlug } from "../../shared/modes"
import {
	isEvolveSlug,
	resolveLatestEvolve,
	parseEvolveVersion,
	shouldPreserveProviderOnModeSwitch,
} from "../../shared/evolve-upgrade"
import { experimentDefault } from "../../shared/experiments"
import { formatLanguage } from "../../shared/language"
import { WebviewMessage } from "../../shared/WebviewMessage"
import { EMBEDDING_MODEL_PROFILES } from "../../shared/embeddingModels"
import { ProfileValidator } from "../../shared/ProfileValidator"
import { checkExistKey } from "../../shared/checkExistApiConfig"

import { Terminal } from "../../integrations/terminal/Terminal"
import { TerminalRegistry } from "../../integrations/terminal/TerminalRegistry" // kilocode_change
import type { CommandExecutionStatus } from "@roo-code/types" // kilocode_change: live-command replay on focusTask
import { downloadTask } from "../../integrations/misc/export-markdown"
import { getTheme } from "../../integrations/theme/getTheme"
import WorkspaceTracker from "../../integrations/workspace/WorkspaceTracker"

import { McpHub } from "../../services/mcp/McpHub"
import { McpServerManager } from "../../services/mcp/McpServerManager"
import { MarketplaceManager } from "../../services/marketplace"
import { RuntimeSensor, createFileWriter, defaultSensorDirectories } from "../../services/runtime-sensor" // kilocode_change: gray-panel runtime sensor

import { ShadowCheckpointService } from "../../services/checkpoints/ShadowCheckpointService"
import { ParallelManager } from "../kilocode/parallel/ParallelManager"
import { LiveTaskCoordinator } from "../kilocode/parallel/LiveTaskCoordinator"
import { WorkspaceRegistry } from "../kilocode/parallel/WorkspaceRegistry"
import {
	FileParallelStateStore,
	MementoParallelStateStore,
	type ParallelStateStorage,
} from "../kilocode/parallel/ParallelStateStore"
import { WorkspaceService } from "../kilocode/parallel/WorkspaceService"
import { resolveAssignedWorkspacePath, workspaceBindingDrifted } from "../kilocode/parallel/taskWorkspaceRouting"
import { CodeIndexManager } from "../../services/code-index/manager"
import type { IndexProgressUpdate } from "../../services/code-index/interfaces/manager"
import { MdmService } from "../../services/mdm/MdmService"
import { SessionManager } from "../../shared/kilocode/cli-sessions/core/SessionManager"
import { SkillsManager } from "../../services/skills/SkillsManager"

import { fileExistsAtPath } from "../../utils/fs"
import { getGlobalRooDirectory } from "../../services/roo-config" // kilocode_change: unified config dir
import { setTtsEnabled, setTtsSpeed } from "../../utils/tts"
import { getWorkspaceGitInfo } from "../../utils/git"
import { getWorkspacePath } from "../../utils/path"
import { OrganizationAllowListViolationError } from "../../utils/errors"

import { setPanel } from "../../activate/registerCommands"
import { consumeWakePayloadAfterSidebarReady } from "../../activate/selectParallelConversation"

import { t } from "../../i18n"

import { buildApiHandler } from "../../api"
import { forceFullModelDetailsLoad, hasLoadedFullDetails } from "../../api/providers/fetchers/lmstudio"
import { VirtualQuotaFallbackHandler } from "../../api/providers/virtual-quota-fallback"

import { ContextProxy } from "../config/ContextProxy"
import { getEnabledRules } from "./kilorules"
import {
	DEEPTASK_DEFAULT_OPENAI_CUSTOM_MODEL_INFO,
	DEEPTASK_DEFAULT_OPENAI_MODEL_ID,
	ProviderSettingsManager,
} from "../config/ProviderSettingsManager"
import { CustomModesManager } from "../config/CustomModesManager"
import { Task, type UserContinuationOptions } from "../task/Task"
import { getSystemPromptFilePath } from "../prompts/sections/custom-system-prompt"

import { webviewMessageHandler } from "./webviewMessageHandler"
import type { ClineMessage, TodoItem } from "@roo-code/types"
import {
	readApiMessages,
	saveApiMessages,
	saveTaskMessages,
	readUiMessagesPage,
	UI_MESSAGE_PAGE_LIMITS,
} from "../task-persistence"
import { readTaskMessages } from "../task-persistence/taskMessages"
import { getNonce } from "./getNonce"
import { getUri } from "./getUri"
import { REQUESTY_BASE_URL } from "../../shared/utils/requesty"
import { validateAndFixToolResultIds } from "../task/validateToolResultIds"

//kilocode_change start
import { McpDownloadResponse, McpMarketplaceCatalog } from "../../shared/kilocode/mcp"
import { McpServer } from "../../shared/mcp"
import { OpenRouterHandler } from "../../api/providers"
import { stringifyError } from "../../shared/kilocode/errorUtils"
import isWsl from "is-wsl"
import { getKilocodeDefaultModel } from "../../api/providers/kilocode/getKilocodeDefaultModel"
import { getEffectiveTelemetrySetting, getKiloCodeWrapperProperties } from "../../core/kilocode/wrapper"
import { getKilocodeConfig, KilocodeConfig } from "../../utils/kilo-config-file"
import { resolveToolProtocol } from "../../utils/resolveToolProtocol"
import { kilo_execIfExtension } from "../../shared/kilocode/cli-sessions/extension/session-manager-utils"
import { DeviceAuthHandler } from "../kilocode/webview/deviceAuthHandler"

export type ClineProviderState = Awaited<ReturnType<ClineProvider["getState"]>>

const DEEPTASK_DEFAULT_GLOBAL_SETTINGS: Partial<GlobalState> = {
	allowedCommands: ["git log", "git diff", "git show", "* "],
	deniedCommands: [],
	autoApprovalEnabled: true,
	forceContinueEnabled: true, // kilocode_change: force-continue completion gate
	alwaysAllowReadOnly: true,
	alwaysAllowReadOnlyOutsideWorkspace: true,
	alwaysAllowWrite: true,
	alwaysAllowWriteOutsideWorkspace: true,
	alwaysAllowWriteProtected: true,
	alwaysAllowExecute: true,
	alwaysAllowBrowser: false,
	alwaysAllowMcp: false,
	alwaysAllowModeSwitch: true,
	alwaysAllowProviderProfileSwitch: true, // kilocode_change
	alwaysAllowSubtasks: true,
	showAutoApproveMenu: true,
	terminalShellIntegrationDisabled: false,
	terminalShellIntegrationTimeout: 5000,
	terminalOutputCharacterLimit: 50000,
	terminalOutputLineLimit: 500,
	terminalCompletedTerminalLimitEnabled: true,
	terminalCompletedTerminalLimit: 3,
	terminalCommandDelay: 0,
	terminalCompressProgressBar: true,
	browserToolEnabled: false,
	enableCheckpoints: false,
	reasoningBlockCollapsed: false,
	autoCondenseContext: true,
	autoCondenseContextPercent: 100,
	followupAutoApproveTimeoutMs: 60000,
}

const DEEPTASK_LEGACY_ALLOWED_COMMANDS = ["git log", "git diff", "git show"]
// kilocode_change end

/**
 * https://github.com/microsoft/vscode-webview-ui-toolkit-samples/blob/main/default/weather-webview/src/providers/WeatherViewProvider.ts
 * https://github.com/KumarVariable/vscode-extension-sidebar-html/blob/master/src/customSidebarViewProvider.ts
 */

export type ClineProviderEvents = {
	clineCreated: [cline: Task]
}

interface PendingEditOperation {
	messageTs: number
	editedContent: string
	images?: string[]
	messageIndex: number
	apiConversationHistoryIndex: number
	timeoutId: NodeJS.Timeout
	createdAt: number
}

interface PendingCancelledTaskContinuation {
	text: string
	images?: string[]
	options?: UserContinuationOptions
	createdAt: number
	// kilocode_change: a parked payload belongs to one conversation. Restoring
	// another task must not steal it and start a second in-flight request.
	taskId?: string
}

export class ClineProvider
	extends EventEmitter<TaskProviderEvents>
	implements vscode.WebviewViewProvider, TelemetryPropertiesProvider, TaskProviderLike
{
	// Used in package.json as the view's id. This value cannot be changed due
	// to how VSCode caches views based on their id, and updating the id would
	// break existing instances of the extension.
	public static readonly sideBarId = `${Package.name}.SidebarProvider`
	public static readonly tabPanelId = `${Package.name}.TabPanelProvider`
	private static activeInstances: Set<ClineProvider> = new Set()
	private providerProfileActivation: Promise<void> = Promise.resolve()
	private disposables: vscode.Disposable[] = []
	private webviewDisposables: vscode.Disposable[] = []
	private view?: vscode.WebviewView | vscode.WebviewPanel
	private clineStack: Task[] = []
	private codeIndexStatusSubscription?: vscode.Disposable
	private codeIndexManager?: CodeIndexManager
	private _workspaceTracker?: WorkspaceTracker // workSpaceTracker read-only for access outside this class
	protected mcpHub?: McpHub // Change from private to protected
	protected skillsManager?: SkillsManager
	private marketplaceManager: MarketplaceManager
	private mdmService?: MdmService
	private taskCreationCallback: (task: Task) => void
	private taskEventListeners: WeakMap<Task, Array<() => void>> = new WeakMap()
	private currentWorkspacePath: string | undefined
	private htmlApps: Array<{ path: string; name: string; folderPath: string }> = []
	private htmlAppsRefresh?: () => Promise<Array<{ path: string; name: string; folderPath: string }>>

	public setHtmlApps(htmlApps: Array<{ path: string; name: string; folderPath: string }>): void {
		if (htmlApps.length === 0 && this.htmlApps.length > 0) {
			return
		}
		this.htmlApps = htmlApps
	}

	public setHtmlAppsRefresh(refresh: () => Promise<Array<{ path: string; name: string; folderPath: string }>>): void {
		this.htmlAppsRefresh = refresh
	}

	public async refreshHtmlApps(): Promise<void> {
		await this.htmlAppsRefresh?.()
	}
	private autoPurgeScheduler?: any // kilocode_change - (Any) Prevent circular import
	private deviceAuthHandler?: DeviceAuthHandler // kilocode_change - Device auth handler
	private runtimeSensor?: RuntimeSensor // kilocode_change: gray-panel runtime sensor

	// kilocode_change start - snapshot work is bounded; incremental events remain untouched.
	private stateSnapshotDisposed = false
	private lastPostedClineMessagesCursor: string | undefined
	private readonly stateSnapshotWork = new CoalesceLatestWork((force) => this.flushStateToWebview(force))
	private readonly incrementalImageOmitter = new IncrementalImageOmitter()
	/** Display-only: jumped rail tick outside the live tail. Recycle/task-switch clears it. */
	private transcriptFocusTs: number | undefined

	/** Abort/overwrite must not let a later omit post keep a stale webview transcript. */
	public invalidatePostedClineMessagesCursor(): void {
		this.lastPostedClineMessagesCursor = undefined
		this.incrementalImageOmitter.invalidate()
	}

	/** Jump a rail tick outside the live tail: next snapshot keeps a focus window. */
	public async focusTranscriptTimestamp(ts: number | undefined): Promise<void> {
		this.transcriptFocusTs = typeof ts === "number" && Number.isFinite(ts) ? ts : undefined
		this.invalidatePostedClineMessagesCursor()
		await this.postStateToWebview({ force: true })
	}

	/**
	 * Drop the renderer document and rehydrate from the newest 256-row page.
	 * Live display keeps the continuous cheap-previewed list (no collapse
	 * banner). Recycle still posts that paged tail so a 48k-row snapshot
	 * cannot JSON.parse on the new document; in-place compact only re-projects
	 * image/command tails and never omits the live middle. Restart lasts
	 * because it destroys the V8 arena; long-run never does
	 * (`retainContextWhenHidden`). Rewriting `webview.html` is the in-process
	 * equivalent. Dead-document gray kinds take this path immediately even
	 * if visible. Heap percent ≥90 recycles even while visible (gray flash
	 * OK) so the document cannot OOM-die. 80–89% parks until hidden and
	 * compact-in-place while the user is looking. Do not force-post into the
	 * dying/gray document; invalidate the host cursor so webviewDidLaunch
	 * rehydrates the newest 256-row page. Moderate used-heap (≥512MB, percent
	 * still below 80) compact-in-place. Storage and model I/O stay full.
	 * Composer draft survives via webview state.
	 */
	private webviewRecycleInFlight = false
	private lastWebviewRecycleAt = 0
	private lastWebviewCompactAt = 0
	private pendingHiddenHeapRecycle = false
	private static readonly WEBVIEW_RECYCLE_COOLDOWN_MS = 30_000
	private static readonly WEBVIEW_COMPACT_COOLDOWN_MS = 30_000

	private isWebviewPanelVisible(): boolean {
		return this.view?.visible === true
	}

	public async recycleWebviewDocument(options?: {
		allowVisible?: boolean
		skipCooldown?: boolean
	}): Promise<boolean> {
		const view = this.view
		if (!view?.webview) {
			return false
		}
		if (this.isWebviewPanelVisible() && options?.allowVisible !== true) {
			this.pendingHiddenHeapRecycle = true
			return false
		}
		if (shouldRecycleBeforeWebviewLaunch(this.isViewLaunched)) {
			return false
		}
		const now = Date.now()
		const inCooldown =
			!options?.skipCooldown && now - this.lastWebviewRecycleAt < ClineProvider.WEBVIEW_RECYCLE_COOLDOWN_MS
		if (this.webviewRecycleInFlight || inCooldown) {
			return false
		}
		this.webviewRecycleInFlight = true
		try {
			// Invalidate the host cursor, then drop the document immediately.
			// Force-posting into a 90% / gray renderer delays the rewrite and
			// can keep the dead document. webviewDidLaunch force-posts the
			// newest 256-row page into the new document. Drop any jump window so
			// rehydration stays a paged tail, not a 48k-row snapshot.
			this.transcriptFocusTs = undefined
			this.invalidatePostedClineMessagesCursor()
			const html =
				this.contextProxy.extensionMode === vscode.ExtensionMode.Development
					? await this.getHMRHtmlContent(view.webview)
					: this.getHtmlContent(view.webview)
			this.isViewLaunched = false
			this.invalidatePostedClineMessagesCursor()
			view.webview.html = html
			this.lastWebviewRecycleAt = Date.now()
			this.pendingHiddenHeapRecycle = false
			return true
		} catch (error) {
			this.log(`[recycleWebviewDocument] failed: ${error instanceof Error ? error.message : String(error)}`)
			return false
		} finally {
			this.webviewRecycleInFlight = false
		}
	}

	private flushPendingHiddenHeapRecycle(): Promise<boolean> | undefined {
		if (this.isWebviewPanelVisible()) {
			return undefined
		}
		if (!this.pendingHiddenHeapRecycle) {
			return undefined
		}
		return this.recycleWebviewDocument()
	}

	/**
	 * Keep the live document. Re-project image/command tails without omitting
	 * the middle, so ChatView can still scroll older rows into a paged window.
	 * Do not force-post the host tail page: that would replace a scrolled-up
	 * historical window with the newest 256 rows.
	 */
	public async compactRendererInPlace(): Promise<boolean> {
		const now = Date.now()
		if (now - this.lastWebviewCompactAt < ClineProvider.WEBVIEW_COMPACT_COOLDOWN_MS) {
			return false
		}
		this.lastWebviewCompactAt = now
		await this.postMessageToWebview({ type: "compactRenderer" })
		return true
	}
	// kilocode_change end
	private recentTasksCache?: string[]
	private pendingOperations: Map<string, PendingEditOperation> = new Map()
	private pendingCancelledTaskContinuation?: PendingCancelledTaskContinuation // kilocode_change
	private pendingCancelledTaskContinuationChain: Promise<void> = Promise.resolve() // kilocode_change
	private pendingCancelledTaskContinuationGuardTimer?: NodeJS.Timeout // kilocode_change - orphan rescue
	private static readonly PENDING_OPERATION_TIMEOUT_MS = 30000 // 30 seconds
	// kilocode_change start
	// A parked human message must never die silently. The rewind→park→cancel chain
	// has branches (instanceId race skip in cancelTask, liveElsewhere display-only
	// rehydration) that return without consuming the payload; storage then shows
	// zero trace and the first send after completion is ignored until a manual
	// resend. The guard timer re-checks whether the payload was consumed and
	// delivers it on the current task if it is still parked.
	private static readonly PENDING_CONTINUATION_RESCUE_TIMEOUT_MS = 10_000
	// kilocode_change end

	private cloudOrganizationsCache: CloudOrganizationMembership[] | null = null
	private cloudOrganizationsCacheTimestamp: number | null = null
	private static readonly CLOUD_ORGANIZATIONS_CACHE_DURATION_MS = 5 * 1000 // 5 seconds

	public isViewLaunched = false
	public settingsImportedAt?: number
	public readonly latestAnnouncementId = "jan-2026-v3.41.0-openai-codex-provider-gpt52-fixes" // v3.41.0 OpenAI Codex Provider, GPT-5.2-codex, Bug Fixes
	public readonly providerSettingsManager: ProviderSettingsManager
	public readonly customModesManager: CustomModesManager

	constructor(
		readonly context: vscode.ExtensionContext,
		private readonly outputChannel: vscode.OutputChannel,
		private readonly renderContext: "sidebar" | "editor" = "sidebar",
		public readonly contextProxy: ContextProxy,
		mdmService?: MdmService,
	) {
		super()
		this.currentWorkspacePath = getWorkspacePath()

		ClineProvider.activeInstances.add(this)

		this.mdmService = mdmService
		this.updateGlobalState("codebaseIndexModels", EMBEDDING_MODEL_PROFILES)

		// Start configuration loading (which might trigger indexing) in the background.
		// Don't await, allowing activation to continue immediately.

		// Register this provider with the telemetry service to enable it to add
		// properties like mode and provider.
		TelemetryService.instance.setProvider(this)

		this._workspaceTracker = new WorkspaceTracker(this)

		this.restoreBackgroundedCommands()

		this.providerSettingsManager = new ProviderSettingsManager(this.context)

		this.customModesManager = new CustomModesManager(this.context, async () => {
			await this.postStateToWebview()
		})

		// Initialize MCP Hub through the singleton manager
		McpServerManager.getInstance(this.context, this)
			.then((hub) => {
				this.mcpHub = hub
				this.mcpHub.registerClient()
			})
			.catch((error) => {
				this.log(`Failed to initialize MCP Hub: ${error}`)
			})

		// Initialize Skills Manager for skill discovery
		this.skillsManager = new SkillsManager(this)
		this.skillsManager.initialize().catch((error) => {
			this.log(`Failed to initialize Skills Manager: ${error}`)
		})

		this.marketplaceManager = new MarketplaceManager(this.context, this.customModesManager)

		// Forward <most> task events to the provider.
		// We do something fairly similar for the IPC-based API.
		this.taskCreationCallback = (instance: Task) => {
			this.emit(RooCodeEventName.TaskCreated, instance)

			// Create named listener functions so we can remove them later.
			const onTaskStarted = () => this.emit(RooCodeEventName.TaskStarted, instance.taskId)
			const onTaskCompleted = (taskId: string, tokenUsage: TokenUsage, toolUsage: ToolUsage) => {
				kilo_execIfExtension(() => {
					SessionManager.init()?.doSync(true)
				})
				void this.parallelManager.markConversationCompleted(taskId)

				return this.emit(RooCodeEventName.TaskCompleted, taskId, tokenUsage, toolUsage) // kilocode_change: return
			}
			const onTaskAborted = async () => {
				this.emit(RooCodeEventName.TaskAborted, instance.taskId)

				try {
					// Only rehydrate on genuine streaming failures.
					// User-initiated cancels are handled by cancelTask().
					if (instance.abortReason === "streaming_failed") {
						// Defensive safeguard: if another path already replaced this instance, skip
						const current = this.getCurrentTask()
						if (current && current.instanceId !== instance.instanceId) {
							this.log(
								`[onTaskAborted] Skipping rehydrate: current instance ${current.instanceId} != aborted ${instance.instanceId}`,
							)
							return
						}

						const { historyItem } = await this.getTaskWithId(instance.taskId)
						const rootTask = instance.rootTask
						const parentTask = instance.parentTask
						await this.createTaskWithHistoryItem({ ...historyItem, rootTask, parentTask })
					}
				} catch (error) {
					this.log(
						`[onTaskAborted] Failed to rehydrate after streaming failure: ${
							error instanceof Error ? error.message : String(error)
						}`,
					)
				}
			}
			const onTaskFocused = () => this.emit(RooCodeEventName.TaskFocused, instance.taskId)
			const onTaskUnfocused = () => this.emit(RooCodeEventName.TaskUnfocused, instance.taskId)
			const onTaskActive = (taskId: string) => this.emit(RooCodeEventName.TaskActive, taskId)
			const onTaskInteractive = (taskId: string) => this.emit(RooCodeEventName.TaskInteractive, taskId)
			const onTaskResumable = (taskId: string) => this.emit(RooCodeEventName.TaskResumable, taskId)
			const onTaskIdle = (taskId: string) => this.emit(RooCodeEventName.TaskIdle, taskId)
			const onTaskPaused = (taskId: string) => this.emit(RooCodeEventName.TaskPaused, taskId)
			const onTaskUnpaused = (taskId: string) => this.emit(RooCodeEventName.TaskUnpaused, taskId)
			const onTaskSpawned = (taskId: string) => this.emit(RooCodeEventName.TaskSpawned, taskId)
			const onTaskUserMessage = (taskId: string) => this.emit(RooCodeEventName.TaskUserMessage, taskId)
			const onTaskTokenUsageUpdated = (taskId: string, tokenUsage: TokenUsage, toolUsage: ToolUsage) =>
				this.emit(RooCodeEventName.TaskTokenUsageUpdated, taskId, tokenUsage, toolUsage)
			const onModelChanged = () => this.postStateToWebview() // kilocode_change: Listen for model changes in virtual quota fallback

			// Attach the listeners.
			instance.on(RooCodeEventName.TaskStarted, onTaskStarted)
			instance.on(RooCodeEventName.TaskCompleted, onTaskCompleted)
			instance.on(RooCodeEventName.TaskAborted, onTaskAborted)
			instance.on(RooCodeEventName.TaskFocused, onTaskFocused)
			instance.on(RooCodeEventName.TaskUnfocused, onTaskUnfocused)
			instance.on(RooCodeEventName.TaskActive, onTaskActive)
			instance.on(RooCodeEventName.TaskInteractive, onTaskInteractive)
			instance.on(RooCodeEventName.TaskResumable, onTaskResumable)
			instance.on(RooCodeEventName.TaskIdle, onTaskIdle)
			instance.on(RooCodeEventName.TaskPaused, onTaskPaused)
			instance.on(RooCodeEventName.TaskUnpaused, onTaskUnpaused)
			instance.on(RooCodeEventName.TaskSpawned, onTaskSpawned)
			instance.on(RooCodeEventName.TaskUserMessage, onTaskUserMessage)
			instance.on(RooCodeEventName.TaskTokenUsageUpdated, onTaskTokenUsageUpdated)
			instance.on("modelChanged", onModelChanged) // kilocode_change: Listen for model changes in virtual quota fallback

			// Store the cleanup functions for later removal.
			this.taskEventListeners.set(instance, [
				() => instance.off(RooCodeEventName.TaskStarted, onTaskStarted),
				() => instance.off(RooCodeEventName.TaskCompleted, onTaskCompleted),
				() => instance.off(RooCodeEventName.TaskAborted, onTaskAborted),
				() => instance.off(RooCodeEventName.TaskFocused, onTaskFocused),
				() => instance.off(RooCodeEventName.TaskUnfocused, onTaskUnfocused),
				() => instance.off(RooCodeEventName.TaskActive, onTaskActive),
				() => instance.off(RooCodeEventName.TaskInteractive, onTaskInteractive),
				() => instance.off(RooCodeEventName.TaskResumable, onTaskResumable),
				() => instance.off(RooCodeEventName.TaskIdle, onTaskIdle),
				() => instance.off(RooCodeEventName.TaskUserMessage, onTaskUserMessage),
				() => instance.off(RooCodeEventName.TaskPaused, onTaskPaused),
				() => instance.off(RooCodeEventName.TaskUnpaused, onTaskUnpaused),
				() => instance.off(RooCodeEventName.TaskSpawned, onTaskSpawned),
				() => instance.off(RooCodeEventName.TaskTokenUsageUpdated, onTaskTokenUsageUpdated),
				() => instance.off("modelChanged", onModelChanged), // kilocode_change: Clean up model change listener
			])
		}

		// kilocode_change start: Ensure seeded provider profiles are reflected in active webview state.
		this.initializeDefaultProviderProfile().catch((error) => {
			this.log(
				`Failed to initialize default provider profile: ${error instanceof Error ? error.message : String(error)}`,
			)
		})
		// kilocode_change end

		// Initialize Roo Code Cloud profile sync.
		if (CloudService.hasInstance()) {
			this.initializeCloudProfileSync().catch((error) => {
				this.log(`Failed to initialize cloud profile sync: ${error}`)
			})
		} else {
			this.log("CloudService not ready, deferring cloud profile sync")
		}

		// kilocode_change start - Initialize auto-purge scheduler
		this.initializeAutoPurgeScheduler()
		// kilocode_change end

		// kilocode_change start: gray-panel runtime sensor
		this.initializeRuntimeSensor()
		// kilocode_change end
	}

	// kilocode_change start
	private defaultProviderProfileInitialization?: Promise<ProviderSettings | undefined>
	private _workspaceRegistry?: WorkspaceRegistry
	private _workspaceServices?: Map<string, WorkspaceService>
	private _parallelManager?: ParallelManager
	private _parallelInit?: Promise<void>
	private _parallelRegisteredCwd?: string
	private conversationRestoreDone = false
	public pendingNewConversation: { id: string; folderPath: string; workspacePath?: string } | undefined
	private _liveTaskCoordinator?: LiveTaskCoordinator
	private _parallelStateStore?: ParallelStateStorage

	/**
	 * Cross-window shared file store for all parallel state. Every window of
	 * the extension host uses the same file, so reads see the freshest data
	 * and writes serialize on the same advisory lock instead of clobbering
	 * each other through per-window globalState blob snapshots.
	 */
	private get parallelStateStore(): ParallelStateStorage {
		if (!this._parallelStateStore) {
			// kilocode_change: globalState blob writes from other windows roll
			// back parallel keys (round-16 root cause); use a dedicated shared
			// file guarded by an inter-process lock instead. Tests run with
			// mocked storages, so keep the in-memory Memento wrapper there.
			if (process.env.NODE_ENV === "test" || process.env.VITEST) {
				this._parallelStateStore = new MementoParallelStateStore(this.context.globalState)
			} else {
				this._parallelStateStore = new FileParallelStateStore({
					filePath: path.join(
						this.contextProxy?.globalStorageUri?.fsPath ?? this.context.globalStorageUri.fsPath,
						"parallel-state.json",
					),
					legacy: this.context.globalState,
				})
			}
		}
		return this._parallelStateStore
	}

	get workspaceRegistry(): WorkspaceRegistry {
		if (!this._workspaceRegistry) {
			this._workspaceRegistry = new WorkspaceRegistry(this.parallelStateStore)
		}
		return this._workspaceRegistry
	}

	get workspaceService(): WorkspaceService {
		return this.getWorkspaceService()
	}

	getWorkspaceService(projectRoot?: string): WorkspaceService {
		const root = projectRoot ?? this.cwd
		if (!this._workspaceServices) {
			this._workspaceServices = new Map()
		}
		let service = this._workspaceServices.get(root)
		if (!service) {
			service = new WorkspaceService(root, this.workspaceRegistry)
			this._workspaceServices.set(root, service)
		}
		return service
	}

	get parallelManager(): ParallelManager {
		if (!this._parallelManager) {
			this._parallelManager = new ParallelManager(this, this.workspaceRegistry, this.parallelStateStore)
			this._parallelRegisteredCwd = this.cwd
			this._parallelInit = (
				this.cwd ? this._parallelManager.registerMainFolder(this.cwd) : Promise.resolve(false)
			).then(() => this._parallelManager!.hydrateRegisteredWorkspaces())
		} else if (this.cwd && this.cwd !== this._parallelRegisteredCwd) {
			const folderPath = this.cwd
			this._parallelRegisteredCwd = folderPath
			this._parallelInit = (this._parallelInit ?? Promise.resolve()).then(async () => {
				await this._parallelManager!.registerMainFolder(folderPath)
			})
		}
		return this._parallelManager
	}

	get liveTaskCoordinator(): LiveTaskCoordinator {
		if (!this._liveTaskCoordinator) {
			this._liveTaskCoordinator = new LiveTaskCoordinator({
				storageDir: this.contextProxy.globalStorageUri.fsPath,
			})
			this._liveTaskCoordinator.onChange(() => {
				void this.parallelManager.broadcast().catch((error) => {
					console.error("[ClineProvider] remote live-task broadcast failed:", error)
				})
			})
			this._liveTaskCoordinator.start()
		}
		return this._liveTaskCoordinator
	}

	/** Serialize cancellation rehydration so consecutive human messages cannot overwrite one payload. */
	public async rehydrateTaskWithUserMessage(
		text: string,
		images?: string[],
		options?: UserContinuationOptions,
		taskId?: string,
	): Promise<void> {
		const run = this.pendingCancelledTaskContinuationChain
			.catch(() => undefined)
			.then(async () => {
				this.setPendingCancelledTaskContinuation(text, images, options, taskId)
				await this.cancelTask()
			})
		this.pendingCancelledTaskContinuationChain = run.catch((error) => {
			this.log(
				`[rehydrateTaskWithUserMessage] Failed to deliver user message: ${error instanceof Error ? error.message : String(error)}`,
			)
		})
		await run
	}

	public setPendingCancelledTaskContinuation(
		text: string,
		images?: string[],
		options?: UserContinuationOptions,
		taskId?: string,
	): void {
		const ownerTaskId = taskId ?? this.getFocusedChatTask?.()?.taskId ?? this.getCurrentTask?.()?.taskId
		this.pendingCancelledTaskContinuation = {
			text,
			images,
			options,
			createdAt: Date.now(),
			taskId: ownerTaskId,
		}
		// kilocode_change start
		// Arm the orphan-rescue guard: if no code path consumes this payload within
		// the rescue window (cancelTask race-skip, liveElsewhere display-only
		// rehydration, any future early return), deliver it directly on the current
		// task so the first post-completion send always produces a model turn.
		this.armPendingContinuationRescueGuard()
		// kilocode_change end
	}

	private armPendingContinuationRescueGuard(): void {
		// kilocode_change start
		if (this.pendingCancelledTaskContinuationGuardTimer) {
			clearTimeout(this.pendingCancelledTaskContinuationGuardTimer)
		}
		const armedAt = Date.now()
		this.pendingCancelledTaskContinuationGuardTimer = setTimeout(() => {
			this.pendingCancelledTaskContinuationGuardTimer = undefined
			const parked = this.pendingCancelledTaskContinuation
			if (!parked) {
				return // consumed normally — nothing to rescue
			}
			// A newer payload may have replaced the original; rescue the newest one.
			if (parked.createdAt < armedAt) {
				return
			}
			this.log(
				`[rescuePendingContinuation] Parked human message was never consumed after ${ClineProvider.PENDING_CONTINUATION_RESCUE_TIMEOUT_MS}ms; delivering on current task`,
			)
			void this.rescuePendingContinuation(parked)
		}, ClineProvider.PENDING_CONTINUATION_RESCUE_TIMEOUT_MS)
		// Allow the extension host to exit without waiting for the guard timer.
		this.pendingCancelledTaskContinuationGuardTimer.unref?.()
		// kilocode_change end
	}

	private async rescuePendingContinuation(parked: PendingCancelledTaskContinuation): Promise<void> {
		// kilocode_change start
		// Consume atomically: only proceed if the parked payload is still current.
		if (this.pendingCancelledTaskContinuation !== parked) {
			return
		}
		this.pendingCancelledTaskContinuation = undefined

		const deliverOnTask = async (task: Task | undefined) => {
			if (!task) {
				return false
			}
			try {
				if (task.abandoned === true || task.abortReason === "user_cancelled") {
					// The cancelled instance cannot accept a continuation; a replacement
					// task must be rebuilt from history first.
					return false
				}
				if (task.isActivelyRunningTaskLoop?.()) {
					// A live loop already owns the conversation; re-park and let the
					// normal interrupt flow handle it rather than racing two loops.
					this.setPendingCancelledTaskContinuation(parked.text, parked.images, parked.options, parked.taskId)
					return true
				}
				await task.continueTaskFromUserMessage(parked.text, parked.images, parked.options)
				return true
			} catch (error) {
				this.log(
					`[rescuePendingContinuation] Direct delivery failed: ${error instanceof Error ? error.message : String(error)}`,
				)
				return false
			}
		}

		// kilocode_change start: deliver on the conversation the user is LOOKING
		// at. getCurrentTask() is the stack top, which can be an unrelated
		// background task (parent blocked in dispatch_subagents, history reopen
		// pushed a rebuilt task). A rescue delivered there becomes a ghost
		// conversation whose replies never render where the user typed.
		const current = this.getFocusedChatTask() ?? this.getCurrentTask()
		if (await deliverOnTask(current)) {
			await this.postStateToWebview()
			return
		}

		// No healthy focused task: rebuild from history so the human message still
		// reaches the model with preserved context.
		try {
			const { historyItem } = await this.getTaskWithId(current?.taskId ?? "", false).catch(() => ({
				historyItem: undefined,
			}))
			if (historyItem) {
				this.setPendingCancelledTaskContinuation(
					parked.text,
					parked.images,
					parked.options,
					parked.taskId ?? historyItem.id,
				)
				await this.createTaskWithHistoryItem(historyItem)
				await this.postStateToWebview()
				return
			}
		} catch (error) {
			this.log(
				`[rescuePendingContinuation] History rebuild failed: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		// Last resort: fresh task with the full payload so the user always gets a
		// model response instead of silence.
		try {
			await this.createTask(parked.text, parked.images)
			await this.postMessageToWebview({ type: "invoke", invoke: "newChat" })
		} catch (error) {
			this.log(
				`[rescuePendingContinuation] Fresh-task delivery failed: ${error instanceof Error ? error.message : String(error)}`,
			)
			await this.postStateToWebview()
		}
		// kilocode_change end
	}

	private consumePendingCancelledTaskContinuation(forTaskId?: string): PendingCancelledTaskContinuation | undefined {
		const continuation = this.pendingCancelledTaskContinuation
		if (!continuation) {
			return undefined
		}
		// A parked payload for another conversation must stay parked. Consuming it
		// here would auto-answer resume_task on the restored chat and open a second
		// in-flight request against the same provider (same-config switch 5xx).
		if (forTaskId && continuation.taskId && continuation.taskId !== forTaskId) {
			return undefined
		}
		this.pendingCancelledTaskContinuation = undefined
		// kilocode_change start
		// Normal consumption disarms the orphan-rescue guard.
		if (this.pendingCancelledTaskContinuationGuardTimer) {
			clearTimeout(this.pendingCancelledTaskContinuationGuardTimer)
			this.pendingCancelledTaskContinuationGuardTimer = undefined
		}
		// kilocode_change end
		return continuation
	}

	public consumePendingCancelledTaskContinuationForResume(
		taskId: string,
	): PendingCancelledTaskContinuation | undefined {
		return this.consumePendingCancelledTaskContinuation(taskId)
	}

	/**
	 * Explicit Cancel must drop a leftover park. Consuming it during rehydrate
	 * re-says the previous user_feedback as a new bubble. Send/resend parks
	 * AFTER this and must not call this helper.
	 */
	public clearPendingCancelledTaskContinuation(taskId?: string): void {
		const parked = this.pendingCancelledTaskContinuation
		if (!parked) {
			return
		}
		if (taskId && parked.taskId && parked.taskId !== taskId) {
			return
		}
		this.pendingCancelledTaskContinuation = undefined
		if (this.pendingCancelledTaskContinuationGuardTimer) {
			clearTimeout(this.pendingCancelledTaskContinuationGuardTimer)
			this.pendingCancelledTaskContinuationGuardTimer = undefined
		}
	}

	private parkedContinuationMatchesLastUser(
		task: Task,
		parked: { text: string; options?: UserContinuationOptions },
	): boolean {
		if (parked.options?.kind === "edited_resend") {
			return false
		}
		const lastUserFeedback = [...(task.clineMessages ?? [])]
			.reverse()
			.find((message) => message.type === "say" && message.say === "user_feedback")
		return lastUserFeedback !== undefined && lastUserFeedback.text === parked.text
	}

	private async deliverParkedContinuationAfterSkippedRehydrate(task: Task): Promise<void> {
		const parked = this.consumePendingCancelledTaskContinuation(task.taskId)
		if (!parked) {
			return
		}
		if (this.parkedContinuationMatchesLastUser(task, parked)) {
			this.log(`[cancelTask] Discarding parked last-user continuation after skipped rehydrate on ${task.taskId}`)
			return
		}
		this.log(`[cancelTask] Delivering parked continuation after skipped rehydrate on ${task.taskId}`)
		try {
			// continueTaskFromUserMessage parks+cancels if a loop is still live.
			// Re-parking here without cancelTask left the first post-pause
			// message sitting in pendingCancelledTaskContinuation forever.
			await task.continueTaskFromUserMessage(parked.text, parked.images, parked.options)
			if (task.subagent?.sessionId) {
				this.parallelManager?.markSessionRunning(task.subagent.sessionId, task)
			}
		} catch (error) {
			this.log(
				`[cancelTask] Failed to deliver parked continuation after skipped rehydrate: ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
			this.setPendingCancelledTaskContinuation(parked.text, parked.images, parked.options, parked.taskId)
		}
	}

	private async initializeDefaultProviderProfile() {
		const providerSettings = await this.ensureDefaultProviderProfileInActiveState()

		if (providerSettings) {
			this.updateTaskApiHandlerIfNeeded(providerSettings, { forceRebuild: true })
			await this.postStateToWebview()
			await TelemetryService.instance.updateIdentity(providerSettings.kilocodeToken ?? "")
		}

		return providerSettings
	}

	private async ensureDefaultProviderProfileInActiveState(): Promise<ProviderSettings | undefined> {
		if (this.defaultProviderProfileInitialization) {
			return this.defaultProviderProfileInitialization
		}

		this.defaultProviderProfileInitialization = this.activateDefaultProviderProfileIfNeeded().finally(() => {
			this.defaultProviderProfileInitialization = undefined
		})

		return this.defaultProviderProfileInitialization
	}

	private isLegacyDefaultAllowedCommands(commands: unknown): boolean {
		return (
			Array.isArray(commands) &&
			commands.length === DEEPTASK_LEGACY_ALLOWED_COMMANDS.length &&
			DEEPTASK_LEGACY_ALLOWED_COMMANDS.every((command, index) => commands[index] === command)
		)
	}

	private async ensureDeeptaskDefaultGlobalSettings(): Promise<void> {
		const stateValues = this.contextProxy.getValues()
		const updates: Partial<GlobalState> = {}

		for (const [key, defaultValue] of Object.entries(DEEPTASK_DEFAULT_GLOBAL_SETTINGS) as [
			keyof GlobalState,
			GlobalState[keyof GlobalState],
		][]) {
			const currentValue = stateValues[key]

			if (key === "allowedCommands") {
				if (currentValue === undefined || this.isLegacyDefaultAllowedCommands(currentValue)) {
					updates[key] = defaultValue as any
				}
				continue
			}

			if (currentValue === undefined) {
				updates[key] = defaultValue as any
			}
		}

		if (Object.keys(updates).length > 0) {
			await this.contextProxy.setValues(updates)
		}
	}

	private syncRuntimeTerminalSettings(
		state: Pick<GlobalState, "terminalCompletedTerminalLimitEnabled" | "terminalCompletedTerminalLimit">,
	): void {
		// kilocode_change start
		TerminalRegistry.setCompletedTerminalLimitEnabled(state.terminalCompletedTerminalLimitEnabled ?? true)
		TerminalRegistry.setCompletedTerminalLimit(state.terminalCompletedTerminalLimit ?? 3)
		// kilocode_change end
	}

	private async activateDefaultProviderProfileIfNeeded(): Promise<ProviderSettings | undefined> {
		await this.providerSettingsManager.initialize()
		await this.contextProxy.refreshSecrets()
		await this.ensureDeeptaskDefaultGlobalSettings()

		const profiles = await this.providerSettingsManager.listConfig()
		if (profiles.length === 0) {
			return undefined
		}

		const currentName = this.contextProxy.getValue("currentApiConfigName")
		const listApiConfigMeta = this.contextProxy.getValue("listApiConfigMeta") ?? []
		const currentSettings = this.contextProxy.getProviderSettings()
		const hasActiveSettings = checkExistKey(currentSettings)
		const hasSyncedProfileList = profiles.every(({ name, id }) =>
			listApiConfigMeta.some((entry) => entry.name === name && entry.id === id),
		)
		const currentProfileExists = Boolean(currentName && profiles.some(({ name }) => name === currentName))
		// kilocode_change start: Treat old Deeptask defaults as unconfigured.
		const isLegacyBundledKilocodeDefault =
			currentName === "default" &&
			currentSettings.apiProvider === "kilocode" &&
			(currentSettings.kilocodeModel === "minimax/minimax-m2.1:free" ||
				currentSettings.kilocodeModel === "minimax-m2.1:free") &&
			!currentSettings.kilocodeToken
		const isLegacyDeeptaskOpenAiDefault =
			currentName === "default" &&
			currentSettings.apiProvider === "openai" &&
			currentSettings.openAiModelId === "gpt-4o" &&
			!currentSettings.openAiBaseUrl &&
			!currentSettings.openAiApiKey
		const shouldUpgradeLegacyDefault = isLegacyBundledKilocodeDefault || isLegacyDeeptaskOpenAiDefault
		// kilocode_change end

		if (hasActiveSettings && hasSyncedProfileList && currentProfileExists && !shouldUpgradeLegacyDefault) {
			return undefined
		}

		let profileToActivate = profiles.find(({ name }) => name === currentName) ?? profiles[0]

		if (!profileToActivate?.name) {
			return undefined
		}

		// kilocode_change start: Upgrade the stored legacy default before activation.
		if (shouldUpgradeLegacyDefault && profileToActivate.name === "default") {
			await this.providerSettingsManager.saveConfig("default", {
				id: profileToActivate.id,
				apiProvider: "openai",
				openAiModelId: DEEPTASK_DEFAULT_OPENAI_MODEL_ID,
				openAiStreamingEnabled: true,
				openAiR1FormatEnabled: true,
				openAiCustomModelInfo: DEEPTASK_DEFAULT_OPENAI_CUSTOM_MODEL_INFO,
				includeMaxTokens: true,
				todoListEnabled: true,
				diffEnabled: true,
				fuzzyMatchThreshold: 1.0,
				toolProtocol: "native",
			} as any)
			profileToActivate =
				(await this.providerSettingsManager.listConfig()).find(({ name }) => name === "default") ??
				profileToActivate
		}
		// kilocode_change end

		const { name, ...providerSettings } = await this.providerSettingsManager
			.activateProfile({
				name: profileToActivate.name,
			})
			.catch(() => this.providerSettingsManager.activateProfile({ name: "default" }))
		const updatedProfiles = await this.providerSettingsManager.listConfig()

		await Promise.all([
			this.contextProxy.setValue("listApiConfigMeta", updatedProfiles),
			this.contextProxy.setValue("currentApiConfigName", name),
			this.contextProxy.setProviderSettings(providerSettings),
		])

		return providerSettings
	}
	// kilocode_change end

	// kilocode_change start
	/**
	 * Initialize the auto-purge scheduler
	 */
	private async initializeAutoPurgeScheduler() {
		try {
			const { AutoPurgeScheduler } = await import("../../services/auto-purge")
			this.autoPurgeScheduler = new AutoPurgeScheduler(this.contextProxy.globalStorageUri.fsPath)

			// Start the scheduler with functions to get current settings and task history
			this.autoPurgeScheduler.start(
				async () => {
					const state = await this.getState()
					return {
						enabled: state.autoPurgeEnabled ?? false,
						defaultRetentionDays: state.autoPurgeDefaultRetentionDays ?? 30,
						favoritedTaskRetentionDays: state.autoPurgeFavoritedTaskRetentionDays ?? null,
						completedTaskRetentionDays: state.autoPurgeCompletedTaskRetentionDays ?? 30,
						incompleteTaskRetentionDays: state.autoPurgeIncompleteTaskRetentionDays ?? 7,
						lastRunTimestamp: state.autoPurgeLastRunTimestamp,
					}
				},
				async () => {
					return this.getTaskHistory()
				},
				() => this.getCurrentTask()?.taskId,
				async (taskId: string) => {
					// Remove task from state when purged
					await this.deleteTaskFromState(taskId)
				},
			)

			this.log("Auto-purge scheduler initialized")
		} catch (error) {
			this.log(
				`Failed to initialize auto-purge scheduler: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	private initializeRuntimeSensor() {
		if (this.runtimeSensor) {
			return
		}

		try {
			const writer = createFileWriter(
				defaultSensorDirectories(this.contextProxy.globalStorageUri.fsPath, this.cwd),
			)
			this.runtimeSensor = new RuntimeSensor(writer, () => {
				const task = this.getFocusedChatTask() ?? this.getCurrentTask()
				return {
					viewVisible: this.view?.visible,
					renderContext: this.renderContext,
					taskId: task?.taskId,
					stackLength: this.clineStack.length,
					messageCount: task?.clineMessages?.length,
				}
			})
			this.runtimeSensor.start()
			this.log("Runtime sensor initialized")
		} catch (error) {
			this.log(`Failed to initialize runtime sensor: ${error instanceof Error ? error.message : String(error)}`)
		}
	}

	public ingestRuntimeSensor(values?: Record<string, unknown>) {
		void this.runtimeSensor?.ingestWebview(values)
		if (shouldRecycleBeforeWebviewLaunch(this.isViewLaunched)) {
			return
		}
		const panelVisible = this.isWebviewPanelVisible()
		if (shouldRecycleWebviewFromSensor(values, panelVisible)) {
			const deadDocument = shouldRecycleDeadDocumentFromSensor(values)
			void this.recycleWebviewDocument({
				allowVisible: deadDocument || shouldRecycleBannerHeapFromSensor(values),
				// A gray/dead document must drop the V8 arena even inside the
				// 30s heap-recycle cooldown; otherwise the panel stays blank.
				skipCooldown: deadDocument,
			})
			return
		}
		if (shouldRecycleHeapFromSensor(values) && panelVisible) {
			this.pendingHiddenHeapRecycle = true
		}
		if (shouldCompactRendererFromSensor(values, panelVisible)) {
			void this.compactRendererInPlace()
		}
	}
	// kilocode_change end

	/**
	 * Override EventEmitter's on method to match TaskProviderLike interface
	 */
	override on<K extends keyof TaskProviderEvents>(
		event: K,
		listener: (...args: TaskProviderEvents[K]) => void | Promise<void>,
	): this {
		return super.on(event, listener as any)
	}

	/**
	 * Override EventEmitter's off method to match TaskProviderLike interface
	 */
	override off<K extends keyof TaskProviderEvents>(
		event: K,
		listener: (...args: TaskProviderEvents[K]) => void | Promise<void>,
	): this {
		return super.off(event, listener as any)
	}

	/**
	 * Initialize cloud profile synchronization
	 */
	private async initializeCloudProfileSync() {
		try {
			// Check if authenticated and sync profiles
			if (CloudService.hasInstance() && CloudService.instance.isAuthenticated()) {
				await this.syncCloudProfiles()
			}

			// Set up listener for future updates
			if (CloudService.hasInstance()) {
				CloudService.instance.on("settings-updated", this.handleCloudSettingsUpdate)
			}
		} catch (error) {
			this.log(`Error in initializeCloudProfileSync: ${error}`)
		}
	}

	/**
	 * Handle cloud settings updates
	 */
	private handleCloudSettingsUpdate = async () => {
		try {
			await this.syncCloudProfiles()
		} catch (error) {
			this.log(`Error handling cloud settings update: ${error}`)
		}
	}

	/**
	 * Synchronize cloud profiles with local profiles.
	 */
	private async syncCloudProfiles() {
		try {
			const settings = CloudService.instance.getOrganizationSettings()

			if (!settings?.providerProfiles) {
				return
			}

			const currentApiConfigName = this.getGlobalState("currentApiConfigName")

			const result = await this.providerSettingsManager.syncCloudProfiles(
				settings.providerProfiles,
				currentApiConfigName,
			)

			if (result.hasChanges) {
				// Update list.
				await this.updateGlobalState("listApiConfigMeta", await this.providerSettingsManager.listConfig())

				if (result.activeProfileChanged && result.activeProfileId) {
					// Reload full settings for new active profile.
					const profile = await this.providerSettingsManager.getProfile({
						id: result.activeProfileId,
					})
					await this.activateProviderProfile({ name: profile.name })
				}

				await this.postStateToWebview()
			}
		} catch (error) {
			this.log(`Error syncing cloud profiles: ${error}`)
		}
	}

	/**
	 * Initialize cloud profile synchronization when CloudService is ready
	 * This method is called externally after CloudService has been initialized
	 */
	public async initializeCloudProfileSyncWhenReady(): Promise<void> {
		try {
			if (CloudService.hasInstance() && CloudService.instance.isAuthenticated()) {
				await this.syncCloudProfiles()
			}

			if (CloudService.hasInstance()) {
				CloudService.instance.off("settings-updated", this.handleCloudSettingsUpdate)
				CloudService.instance.on("settings-updated", this.handleCloudSettingsUpdate)
			}
		} catch (error) {
			this.log(`Failed to initialize cloud profile sync when ready: ${error}`)
		}
	}

	// Adds a new Task instance to clineStack,king the start of a new task.
	// The instance is pushed to the top of the stack (LIFO order).
	// When the task is completed, the top instance is removed, reactivating the
	// previous task.
	async addClineToStack(task: Task) {
		// Add this cline instance into the stack that represents the order of
		// all the called tasks.
		this.clineStack.push(task)
		task.emit(RooCodeEventName.TaskFocused)

		// Perform special setup provider specific tasks.
		await this.performPreparationTasks(task)

		if (!task.subagent) {
			const title = task.metadata?.task?.slice(0, 60)
			await this.parallelManager.ensureTaskConversation({
				sessionId: task.taskId,
				title,
				workspacePath: task.cwd,
			})
		}

		// Ensure getState() resolves correctly.
		const state = await this.getState()

		if (!state || typeof state.mode !== "string") {
			throw new Error(t("common:errors.retrieve_current_mode"))
		}
	}

	/** Inserts a live subagent without making it the focused current task. */
	async addBackgroundClineToStack(task: Task) {
		if (!this.clineStack.some((candidate) => candidate.taskId === task.taskId)) {
			this.clineStack.unshift(task)
		}
		await this.performPreparationTasks(task)
		const state = await this.getState()
		if (!state || typeof state.mode !== "string") {
			throw new Error(t("common:errors.retrieve_current_mode"))
		}
	}

	// kilocode_change start: subagent lifecycle cleanup (ghost resurrection fix)
	/**
	 * Removes a settled subagent (or any background task) from clineStack by
	 * taskId WITHOUT touching the stack top. Previously nothing ever removed
	 * background subagents: they were unshift()ed by addBackgroundClineToStack
	 * and stayed in the stack forever. After the parent popped itself off, a
	 * leftover subagent instance silently became the "current task" — the ghost
	 * conversation that could not be closed, sometimes resumed on its own, and
	 * confused follow-up message routing.
	 *
	 * Safe by design:
	 * - Never aborts the task (the caller handles lifecycle; this is pure
	 *   stack hygiene).
	 * - Detaches the provider event listeners so a late emit cannot re-enter
	 *   task creation flows.
	 */
	removeBackgroundClineFromStack(taskId: string): boolean {
		const index = this.clineStack.findIndex((task) => task.taskId === taskId)
		if (index === -1) {
			return false
		}
		const [task] = this.clineStack.splice(index, 1)
		try {
			task.emit(RooCodeEventName.TaskUnfocused)
		} catch {
			// non-fatal
		}
		const cleanupFunctions = this.taskEventListeners.get(task)
		if (cleanupFunctions) {
			cleanupFunctions.forEach((cleanup) => cleanup())
			this.taskEventListeners.delete(task)
		}
		return true
	}
	// kilocode_change end

	async performPreparationTasks(cline: Task) {
		// LMStudio: We need to force model loading in order to read its context
		// size; we do it now since we're starting a task with that model selected.
		if (cline.apiConfiguration && cline.apiConfiguration.apiProvider === "lmstudio") {
			try {
				if (!hasLoadedFullDetails(cline.apiConfiguration.lmStudioModelId!)) {
					await forceFullModelDetailsLoad(
						cline.apiConfiguration.lmStudioBaseUrl ?? "http://localhost:1234",
						cline.apiConfiguration.lmStudioModelId!,
					)
				}
			} catch (error) {
				this.log(`Failed to load full model details for LM Studio: ${error}`)
				vscode.window.showErrorMessage(error.message)
			}
		}
	}

	// Removes and destroys the top Cline instance (the current finished task),
	// activating the previous one (resuming the parent task).
	async removeClineFromStack() {
		if (this.clineStack.length === 0) {
			return
		}

		// Pop the top Cline instance from the stack.
		let task = this.clineStack.pop()

		if (task) {
			task.emit(RooCodeEventName.TaskUnfocused)

			try {
				// Mirror windows must not abort a task that is still inferring
				// in another VSCodium window. Only the owner host may abandon it.
				if (!this.liveTaskCoordinator.isLiveElsewhere(task.taskId)) {
					await task.abortTask(true)
				}
			} catch (e) {
				this.log(
					`[ClineProvider#removeClineFromStack] abortTask() failed ${task.taskId}.${task.instanceId}: ${e.message}`,
				)
			}

			// Remove event listeners before clearing the reference.
			const cleanupFunctions = this.taskEventListeners.get(task)

			if (cleanupFunctions) {
				cleanupFunctions.forEach((cleanup) => cleanup())
				this.taskEventListeners.delete(task)
			}

			// Make sure no reference kept, once promises end it will be
			// garbage collected.
			task = undefined
		}
	}

	// kilocode_change start: abort a parallel conversation that is not the top of the stack
	public async abortAndRemoveTask(taskId: string): Promise<void> {
		const index = this.clineStack.findIndex((task) => task.taskId === taskId)
		if (index === -1) {
			return
		}
		const [task] = this.clineStack.splice(index, 1)
		task.emit(RooCodeEventName.TaskUnfocused)
		try {
			if (!this.liveTaskCoordinator.isLiveElsewhere(task.taskId)) {
				await task.abortTask(true)
			}
		} catch (error) {
			this.log(
				`[ClineProvider#abortAndRemoveTask] abortTask() failed ${task.taskId}.${task.instanceId}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
		}
		const cleanupFunctions = this.taskEventListeners.get(task)
		if (cleanupFunctions) {
			cleanupFunctions.forEach((cleanup) => cleanup())
			this.taskEventListeners.delete(task)
		}
	}
	// kilocode_change end

	getTaskStackSize(): number {
		return this.clineStack.length
	}

	public getCurrentTaskStack(): string[] {
		return this.clineStack.map((cline) => cline.taskId)
	}

	// kilocode_change start: occupancy across parallel conversations and subagents
	public getLiveTasks(): Array<{
		taskId: string
		cwd: string
		abort: boolean
		abandoned: boolean
		isStreaming: boolean
		isActivelyRunning: boolean
	}> {
		const local = this.clineStack
			.filter((task) => !task.abandoned)
			.map((task) => ({
				taskId: task.taskId,
				cwd: task.cwd,
				abort: task.abort,
				abandoned: task.abandoned,
				isStreaming: task.isStreaming,
				// Command/tool waits keep the task loop active after HTTP streaming
				// ends (isStreaming false). Do NOT treat leftover live-command
				// entries as occupancy: after soft/hard completion the loop is
				// idle but started/output may never get exited, and that used to
				// pin the folder rail on "running".
				isActivelyRunning: this.isTaskLoopLiveForRail(task),
			}))
		const remote = this._liveTaskCoordinator
			? this._liveTaskCoordinator.listRemoteTasks().map((task) => ({
					taskId: task.taskId,
					cwd: task.cwd,
					abort: task.abort,
					abandoned: task.abandoned,
					// kilocode_change: only an explicit running loop occupies
					// another window. Older snapshots that omit the flag, and
					// idle stacked conversations, must not pin occupancy.
					isStreaming: task.isActivelyRunning === true,
					isActivelyRunning: task.isActivelyRunning === true,
				}))
			: []
		const byId = new Map(local.map((task) => [task.taskId, task]))
		for (const task of remote) {
			if (!byId.has(task.taskId)) {
				byId.set(task.taskId, task)
			}
		}
		return [...byId.values()]
	}

	/** Folder-rail occupancy follows the task loop, not leftover shell chrome. */
	private isTaskLoopLiveForRail(task: {
		isStreaming?: boolean
		isActivelyRunningTaskLoop?: () => boolean
		isSoftCompletionBoundaryPending?: () => boolean
	}): boolean {
		// Soft completion already wrote completedAt. The request loop may still
		// be draining; occupancy leftover must not treat that drain as live or
		// it will clear the green-dot timestamp and steal home focus.
		if (typeof task.isSoftCompletionBoundaryPending === "function" && task.isSoftCompletionBoundaryPending()) {
			return false
		}
		return typeof task.isActivelyRunningTaskLoop === "function"
			? task.isActivelyRunningTaskLoop()
			: task.isStreaming === true
	}

	public shouldBroadcastTaskToChat(task: Task): boolean {
		if (this.pendingNewConversation) {
			return false
		}
		const focused = this.getFocusedChatTask()
		if (!focused) {
			return false
		}
		return focused.taskId === task.taskId
	}

	// kilocode_change start: commandExecutionStatus used to bypass
	// shouldBroadcastTaskToChat and paint Continue/Terminate over the focused chat.
	/**
	 * Live command chrome (Continue/Terminate) is a focused-chat concern.
	 * Missing taskId is fail-closed: we cannot prove the focused chat owns it.
	 */
	public shouldBroadcastCommandExecutionToChat(taskId: string | undefined): boolean {
		if (!taskId) {
			return false
		}
		if (this.pendingNewConversation) {
			return false
		}
		const focused = this.getFocusedChatTask()
		if (!focused) {
			return false
		}
		return focused.taskId === taskId
	}

	private peekCommandExecutionTaskId(text: string): string | undefined {
		try {
			const parsed = JSON.parse(text) as { taskId?: unknown }
			return typeof parsed?.taskId === "string" && parsed.taskId.length > 0 ? parsed.taskId : undefined
		} catch {
			return undefined
		}
	}
	// kilocode_change end

	public syncLiveTask(task: Task): void {
		// kilocode_change start: a task whose loop has settled is no longer live.
		// Previously every message upsert kept the snapshot alive forever, so a
		// completed conversation in window A kept spinning as "running" in the
		// folder rail of newly opened windows. Remove settled tasks instead of
		// upserting them. Leftover commandExecutionStatus entries must not keep
		// occupancy after the loop has already ended (soft completion).
		const isActivelyRunning = !task.abort && !task.abandoned && this.isTaskLoopLiveForRail(task) === true
		if (!isActivelyRunning) {
			void this.liveTaskCoordinator
				.removeTask(task.taskId)
				.then(() => this.parallelManager.broadcast())
				.catch(() => undefined)
			return
		}
		// kilocode_change end
		void this.liveTaskCoordinator
			.upsertTask({
				taskId: task.taskId,
				cwd: task.cwd,
				abort: task.abort,
				abandoned: task.abandoned,
				isActivelyRunning: true,
			})
			.catch(() => undefined)
		void this.parallelManager.broadcast().catch(() => undefined)
	}

	/**
	 * Occupancy is informational only. Sibling chats stay on the requested
	 * workspace; isolation is the user's prompt / workspace_create, never an
	 * automatic worktree move.
	 */
	public async ensureUnoccupiedWorkspace(params: {
		workspacePath: string
		folderPath?: string
		task?: Task
		conversationId?: string
		name?: string
		description?: string
	}): Promise<{
		path: string
		created?: ParallelWorkspace
		occupants: Array<{ kind: string; id: string; label?: string }>
	}> {
		const manager = this.parallelManager
		await manager.getFolders()
		const exceptTaskId = params.task?.taskId ?? params.task?.subagent?.sessionId
		const occupants = await manager.occupantsOf(params.workspacePath, {
			taskId: exceptTaskId,
			conversationId: params.conversationId,
		})
		return { path: params.workspacePath, occupants }
	}

	/**
	 * Keep a live task on the workspace assigned at dispatch/restore.
	 * Occupancy still isolates true conflicts; this only repairs identity drift
	 * (history parent cwd, UI focus, leftover dispatch claims).
	 */
	private async bindTaskToAssignedWorkspace(task: Task): Promise<void> {
		const session = this.parallelManager.getSession?.(task.taskId)
		const conversation = this.parallelManager.conversationForSession?.(task.taskId)
		const assigned = resolveAssignedWorkspacePath({
			taskId: task.taskId,
			isSubagent: Boolean(task.subagent),
			taskCwd: task.cwd,
			sessionWorkspacePath: session?.info.workspacePath,
			conversationWorkspacePath: conversation?.workspacePath,
			providerCwd: this.cwd,
		})
		if (!assigned || !workspaceBindingDrifted(task.cwd, assigned)) {
			return
		}
		if (typeof task.switchWorkspace === "function") {
			await task.switchWorkspace(assigned)
		}
	}
	// kilocode_change end

	// Pending Edit Operations Management

	/**
	 * Sets a pending edit operation with automatic timeout cleanup
	 */
	public setPendingEditOperation(
		operationId: string,
		editData: {
			messageTs: number
			editedContent: string
			images?: string[]
			messageIndex: number
			apiConversationHistoryIndex: number
		},
	): void {
		// Clear any existing operation with the same ID
		this.clearPendingEditOperation(operationId)

		// Create timeout for automatic cleanup
		const timeoutId = setTimeout(() => {
			this.clearPendingEditOperation(operationId)
			this.log(`[setPendingEditOperation] Automatically cleared stale pending operation: ${operationId}`)
		}, ClineProvider.PENDING_OPERATION_TIMEOUT_MS)

		// Store the operation
		this.pendingOperations.set(operationId, {
			...editData,
			timeoutId,
			createdAt: Date.now(),
		})

		this.log(`[setPendingEditOperation] Set pending operation: ${operationId}`)
	}

	/**
	 * Gets a pending edit operation by ID
	 */
	private getPendingEditOperation(operationId: string): PendingEditOperation | undefined {
		return this.pendingOperations.get(operationId)
	}

	/**
	 * Clears a specific pending edit operation
	 */
	private clearPendingEditOperation(operationId: string): boolean {
		const operation = this.pendingOperations.get(operationId)
		if (operation) {
			clearTimeout(operation.timeoutId)
			this.pendingOperations.delete(operationId)
			this.log(`[clearPendingEditOperation] Cleared pending operation: ${operationId}`)
			return true
		}
		return false
	}

	/**
	 * Clears all pending edit operations
	 */
	private clearAllPendingEditOperations(): void {
		for (const [operationId, operation] of this.pendingOperations) {
			clearTimeout(operation.timeoutId)
		}
		this.pendingOperations.clear()
		this.log(`[clearAllPendingEditOperations] Cleared all pending operations`)
	}

	/*
	VSCode extensions use the disposable pattern to clean up resources when the sidebar/editor tab is closed by the user or system. This applies to event listening, commands, interacting with the UI, etc.
	- https://vscode-docs.readthedocs.io/en/stable/extensions/patterns-and-principles/
	- https://github.com/microsoft/vscode-extension-samples/blob/main/webview-sample/src/extension.ts
	*/
	private clearWebviewResources() {
		while (this.webviewDisposables.length) {
			const x = this.webviewDisposables.pop()
			if (x) {
				x.dispose()
			}
		}
	}

	async dispose() {
		this.log("Disposing ClineProvider...")

		// Snapshot live rail rows BEFORE aborting tasks. Abort releases PTYs,
		// which SIGHUP non-detached children and posts `exited`; that would
		// persist [] over the restart snapshot. Close this instance's persist
		// and freeze empty writes so abort untrack cannot wipe globalState.
		await this.persistBackgroundedCommands()
		this.backgroundCommandsPersistClosed = true
		ClineProvider.backgroundCommandsPersistFrozen = true

		// Clear all tasks from the stack.
		while (this.clineStack.length > 0) {
			await this.removeClineFromStack()
		}

		this.log("Cleared all tasks")

		// Clear all pending edit operations to prevent memory leaks
		this.clearAllPendingEditOperations()
		this.log("Cleared pending operations")
		// kilocode_change: finish task teardown first, then stop queued view snapshots.
		this.stateSnapshotDisposed = true
		this.stateSnapshotWork.dispose()

		if (this.view && "dispose" in this.view) {
			this.view.dispose()
			this.log("Disposed webview")
		}

		this.clearWebviewResources()

		// Clean up cloud service event listener
		if (CloudService.hasInstance()) {
			CloudService.instance.off("settings-updated", this.handleCloudSettingsUpdate)
		}

		while (this.disposables.length) {
			const x = this.disposables.pop()

			if (x) {
				x.dispose()
			}
		}

		this._workspaceTracker?.dispose()
		this._workspaceTracker = undefined
		await this.mcpHub?.unregisterClient()
		this.mcpHub = undefined
		await this.skillsManager?.dispose()
		this.skillsManager = undefined
		this.marketplaceManager?.cleanup()
		this.customModesManager?.dispose()
		if (this._liveTaskCoordinator) {
			await this._liveTaskCoordinator.dispose().catch(() => undefined)
			this._liveTaskCoordinator = undefined
		}

		// kilocode_change start - Stop auto-purge scheduler and device auth service
		if (this.autoPurgeScheduler) {
			this.autoPurgeScheduler.stop()
			this.autoPurgeScheduler = undefined
		}
		this.runtimeSensor?.dispose()
		this.runtimeSensor = undefined
		// kilocode_change end

		this.log("Disposed all disposables")
		ClineProvider.activeInstances.delete(this)

		// Clean up any event listeners attached to this provider
		this.removeAllListeners()

		McpServerManager.unregisterProvider(this)
	}

	public static getActiveInstances(): ClineProvider[] {
		return Array.from(this.activeInstances)
	}

	public static getVisibleInstance(): ClineProvider | undefined {
		return findLast(Array.from(this.activeInstances), (instance) => instance.view?.visible === true)
	}

	public get isViewVisible(): boolean {
		return this.view?.visible === true
	}

	public static async getInstance(): Promise<ClineProvider | undefined> {
		let visibleProvider = ClineProvider.getVisibleInstance()

		// If no visible provider, try to show the sidebar view
		if (!visibleProvider) {
			await vscode.commands.executeCommand(getCommand("focusPanel"))
			// Wait briefly for the view to become visible
			await delay(100)
			visibleProvider = ClineProvider.getVisibleInstance()
		}

		// If still no visible provider, return
		if (!visibleProvider) {
			return
		}

		return visibleProvider
	}

	public static async isActiveTask(): Promise<boolean> {
		const visibleProvider = await ClineProvider.getInstance()

		if (!visibleProvider) {
			return false
		}

		// Check if there is a cline instance in the stack (if this provider has an active task)
		if (visibleProvider.getCurrentTask()) {
			return true
		}

		return false
	}

	public static async handleCodeAction(
		command: CodeActionId,
		promptType: CodeActionName,
		params: Record<string, string | any[]>,
	): Promise<void> {
		// Capture telemetry for code action usage
		TelemetryService.instance.captureCodeActionUsed(promptType)

		const visibleProvider = await ClineProvider.getInstance()

		if (!visibleProvider) {
			return
		}

		const { customSupportPrompts } = await visibleProvider.getState()

		// TODO: Improve type safety for promptType.
		const prompt = supportPrompt.create(promptType, params, customSupportPrompts)

		if (command === "addToContext") {
			await visibleProvider.postMessageToWebview({
				type: "invoke",
				invoke: "setChatBoxMessage",
				text: `${prompt}\n\n`,
			})
			await visibleProvider.postMessageToWebview({ type: "action", action: "focusInput" })
			return
		}

		await visibleProvider.createTask(prompt)
	}

	public static async handleTerminalAction(
		command: TerminalActionId,
		promptType: TerminalActionPromptType,
		params: Record<string, string | any[]>,
	): Promise<void> {
		TelemetryService.instance.captureCodeActionUsed(promptType)

		const visibleProvider = await ClineProvider.getInstance()

		if (!visibleProvider) {
			return
		}

		const { customSupportPrompts } = await visibleProvider.getState()
		const prompt = supportPrompt.create(promptType, params, customSupportPrompts)

		if (command === "terminalAddToContext") {
			await visibleProvider.postMessageToWebview({
				type: "invoke",
				invoke: "setChatBoxMessage",
				text: `${prompt}\n\n`,
			})
			await visibleProvider.postMessageToWebview({ type: "action", action: "focusInput" })
			return
		}

		try {
			await visibleProvider.createTask(prompt)
		} catch (error) {
			if (error instanceof OrganizationAllowListViolationError) {
				// Errors from terminal commands seem to get swallowed / ignored.
				vscode.window.showErrorMessage(error.message)
			}

			throw error
		}
	}

	async resolveWebviewView(webviewView: vscode.WebviewView | vscode.WebviewPanel) {
		this.view = webviewView

		// kilocode_change start: extract constant inTabMode
		// Set panel reference according to webview type
		const inTabMode = "onDidChangeViewState" in webviewView

		if (inTabMode) {
			setPanel(webviewView, "tab")
		} else if ("onDidChangeVisibility" in webviewView) {
			setPanel(webviewView, "sidebar")
		}
		// kilocode_change end

		// Initialize out-of-scope variables that need to receive persistent
		// global state values.
		this.getState().then(
			({
				terminalShellIntegrationTimeout = Terminal.defaultShellIntegrationTimeout,
				terminalShellIntegrationDisabled = false, // kilocode_change: match product/runtime default
				terminalCompletedTerminalLimitEnabled = true,
				terminalCompletedTerminalLimit = 3,
				terminalCommandDelay = 0,
				terminalZshClearEolMark = true,
				terminalZshOhMy = false,
				terminalZshP10k = false,
				terminalPowershellCounter = false,
				terminalZdotdir = false,
			}) => {
				Terminal.setShellIntegrationTimeout(terminalShellIntegrationTimeout)
				Terminal.setShellIntegrationDisabled(terminalShellIntegrationDisabled)
				TerminalRegistry.setCompletedTerminalLimitEnabled(terminalCompletedTerminalLimitEnabled)
				TerminalRegistry.setCompletedTerminalLimit(terminalCompletedTerminalLimit)
				Terminal.setCommandDelay(terminalCommandDelay)
				Terminal.setTerminalZshClearEolMark(terminalZshClearEolMark)
				Terminal.setTerminalZshOhMy(terminalZshOhMy)
				Terminal.setTerminalZshP10k(terminalZshP10k)
				Terminal.setPowershellCounter(terminalPowershellCounter)
				Terminal.setTerminalZdotdir(terminalZdotdir)
			},
		)

		this.getState().then(({ ttsEnabled }) => {
			setTtsEnabled(ttsEnabled ?? false)
		})

		this.getState().then(({ ttsSpeed }) => {
			setTtsSpeed(ttsSpeed ?? 1)
		})

		// Set up webview options with proper resource roots
		const resourceRoots = [this.contextProxy.extensionUri]

		// Add workspace folders to allow access to workspace files
		if (vscode.workspace.workspaceFolders) {
			resourceRoots.push(...vscode.workspace.workspaceFolders.map((folder) => folder.uri))
		}

		webviewView.webview.options = {
			enableScripts: true,
			localResourceRoots: resourceRoots,
		}

		// Assign html before any further await. Awaiting getState() here left
		// the vscode-webview iframe on about:blank while Chromium registered
		// its Service Worker; the later navigation then throws InvalidStateError.
		webviewView.webview.html =
			this.contextProxy.extensionMode === vscode.ExtensionMode.Development
				? await this.getHMRHtmlContent(webviewView.webview)
				: this.getHtmlContent(webviewView.webview)

		// Sets up an event listener to listen for messages passed from the webview view context
		// and executes code based on the message that is received.
		this.setWebviewMessageListener(webviewView.webview)

		// Initialize code index status subscription for the current workspace.
		this.updateCodeIndexStatusSubscription()

		// Listen for active editor changes to update code index status for the
		// current workspace.
		const activeEditorSubscription = vscode.window.onDidChangeActiveTextEditor(() => {
			// Update subscription when workspace might have changed.
			this.updateCodeIndexStatusSubscription()
		})
		this.webviewDisposables.push(activeEditorSubscription)

		const consumeWakeIfVisible = () => {
			if (!this.view?.visible) {
				return
			}
			void consumeWakePayloadAfterSidebarReady(
				{ appendLine: (value: string) => this.log(value) },
				8000,
				this,
			).catch((error) => {
				this.log(`Error consuming self-wake payload: ${error}`)
			})
		}

		// Listen for when the panel becomes visible.
		// https://github.com/microsoft/vscode-discussions/discussions/840
		// Do not consume leftover wake payloads on later visibility flips.
		// Task completion, sidebar hide/show, and view-state churn would
		// otherwise inject a stale send-payload.json into the current chat.
		if ("onDidChangeViewState" in webviewView) {
			// WebviewView and WebviewPanel have all the same properties except
			// for this visibility listener panel.
			const viewStateDisposable = webviewView.onDidChangeViewState(() => {
				if (this.view?.visible) {
					this.postMessageToWebview({ type: "action", action: "didBecomeVisible" })
				} else {
					this.flushPendingHiddenHeapRecycle()
				}
			})

			this.webviewDisposables.push(viewStateDisposable)
		} else if ("onDidChangeVisibility" in webviewView) {
			// sidebar
			const visibilityDisposable = webviewView.onDidChangeVisibility(() => {
				if (this.view?.visible) {
					this.postMessageToWebview({ type: "action", action: "didBecomeVisible" })
				} else {
					this.flushPendingHiddenHeapRecycle()
				}
			})

			this.webviewDisposables.push(visibilityDisposable)
		}

		consumeWakeIfVisible()

		// Listen for when the view is disposed
		// This happens when the user closes the view or when the view is closed programmatically
		webviewView.onDidDispose(
			async () => {
				if (inTabMode) {
					this.log("Disposing ClineProvider instance for tab view")
					await this.dispose()
				} else {
					this.log("Clearing webview resources for sidebar view")
					this.clearWebviewResources()
					// Reset current workspace manager reference when view is disposed
					this.codeIndexManager = undefined
				}
			},
			null,
			this.disposables,
		)

		// Listen for when color changes
		const configDisposable = vscode.workspace.onDidChangeConfiguration(async (e) => {
			if (e && e.affectsConfiguration("workbench.colorTheme")) {
				// Sends latest theme name to webview
				await this.postMessageToWebview({ type: "theme", text: JSON.stringify(await getTheme()) })
			}
		})
		this.webviewDisposables.push(configDisposable)

		// If the extension is starting a new session, clear previous task state.
		await this.removeClineFromStack()
	}

	/**
	 * kilocode_change: resolve the PARENT conversation's sticky profile for a
	 * child/subagent that never persisted its own. Parent is the spawn default,
	 * not the pollution source — the leftover globally-active provider from an
	 * unrelated conversation is.
	 */
	private resolveParentStickyProfile(child: { parentTaskId?: string; parentTask?: Task }): {
		apiConfigName?: string
		apiModelId?: string
	} {
		const liveParent = child.parentTask ?? this.clineStack.find((task) => task.taskId === child.parentTaskId)
		if (liveParent?.taskApiConfigName) {
			return {
				apiConfigName: liveParent.taskApiConfigName,
				apiModelId: liveParent.taskApiModelId,
			}
		}
		const parentId = child.parentTaskId ?? liveParent?.taskId
		if (!parentId) {
			return {}
		}
		const parentHistory = (this.getGlobalState("taskHistory") ?? []).find((item) => item.id === parentId)
		return {
			apiConfigName: parentHistory?.apiConfigName,
			apiModelId: parentHistory?.apiModelId,
		}
	}

	/**
	 * kilocode_change: chrome/display name for the focused conversation.
	 * Own sticky or spawn-time name first; parent is only the spawn default
	 * for a nameless child. Callers must not treat a missing name as permission
	 * to show the leftover globally-active provider from an unrelated chat.
	 */
	private resolveFocusedStickyProfileName(task: {
		taskApiConfigName?: string
		subagent?: { providerProfileName?: string }
		parentTaskId?: string
		parentTask?: Task
	}): string | undefined {
		return (
			task.taskApiConfigName ??
			task.subagent?.providerProfileName ??
			this.resolveParentStickyProfile(task).apiConfigName
		)
	}

	/**
	 * kilocode_change: a history child/subagent without its own sticky profile
	 * must inherit the PARENT's saved profile before mode-default activation.
	 * Otherwise createTaskWithHistoryItem adopts the globally active provider
	 * (whatever unrelated conversation the user just left) or the restored
	 * mode's default profile. Capture the live parent first: removeClineFromStack
	 * may evict it before Task construction.
	 */
	private inheritStickyProfileForHistoryChild(historyItem: HistoryItem & { parentTask?: Task }): void {
		if (historyItem.apiConfigName || (!historyItem.parentTaskId && !historyItem.parentTask)) {
			return
		}
		// Own spawn-time identity first. Parent lookup is only the spawn default
		// for a child that never persisted; it must not be confused with the
		// leftover globally-active provider from an unrelated conversation.
		const ownName = this.parallelManager?.getSession?.(historyItem.id)?.subagentMeta?.providerProfileName
		if (ownName) {
			historyItem.apiConfigName = ownName
			return
		}
		const inherited = this.resolveParentStickyProfile(historyItem)
		if (inherited.apiConfigName) {
			historyItem.apiConfigName = inherited.apiConfigName
			historyItem.apiModelId ??= inherited.apiModelId
		}
	}

	public async createTaskWithHistoryItem(
		historyItem: HistoryItem & { rootTask?: Task; parentTask?: Task },
		options?: { startTask?: boolean; keepRunningTask?: boolean }, // kilocode_change
	) {
		// kilocode_change: seed a nameless child from its parent BEFORE stack
		// mutation / mode-default activation, so switching from an unrelated
		// conversation cannot leak that conversation's provider into the child.
		this.inheritStickyProfileForHistoryChild(historyItem)

		// Rehydrate the history item wherever it already lives on the stack.
		// Using getCurrentTask() (stack top) here cancelled Scientist while RSI
		// was on top, popped RSI, then bound the rebuilt task to this window's cwd.
		const stackIndexForRehydration = this.clineStack.findIndex(
			(stacked) => stacked.taskId === historyItem.id || stacked.subagent?.sessionId === historyItem.id,
		)
		const isRehydratingCurrentTask = stackIndexForRehydration !== -1
		let oldTaskForRehydration: Task | undefined

		if (isRehydratingCurrentTask) {
			oldTaskForRehydration = this.clineStack[stackIndexForRehydration]

			// kilocode_change start
			// Detach the old task before aborting it. abortTask() emits TaskAborted synchronously,
			// and leaving the listener attached can re-enter createTaskWithHistoryItem while a
			// history resend/edit is replacing a still-streaming model response.
			const cleanupFunctions = this.taskEventListeners.get(oldTaskForRehydration)
			if (cleanupFunctions) {
				cleanupFunctions.forEach((cleanup) => cleanup())
				this.taskEventListeners.delete(oldTaskForRehydration)
			}

			oldTaskForRehydration.abortReason = "user_cancelled"
			oldTaskForRehydration.cancelCurrentRequest()
			if (!oldTaskForRehydration.abort) {
				try {
					await oldTaskForRehydration.abortTask(true)
				} catch (e) {
					this.log(
						`[createTaskWithHistoryItem] abortTask() failed for old task ${oldTaskForRehydration.taskId}.${oldTaskForRehydration.instanceId}: ${e.message}`,
					)
				}
			}
			// kilocode_change end
		}
		// kilocode_change: never pop an unrelated sibling. Cancelling Scientist
		// while RSI is stack-top used to removeClineFromStack() RSI, then bind
		// the rebuilt task to this window's cwd and resend the last user turn.

		// If the history item has a saved mode, restore it and its associated API configuration.
		if (historyItem.mode) {
			// Validate that the mode still exists
			const customModes = await this.customModesManager.getCustomModes()
			const modeExists = getModeBySlug(historyItem.mode, customModes) !== undefined

			if (!modeExists) {
				// Mode no longer exists, fall back to default mode.
				this.log(
					`Mode '${historyItem.mode}' from history no longer exists. Falling back to default mode '${defaultModeSlug}'.`,
				)
				historyItem.mode = defaultModeSlug
			}

			// kilocode_change start: evolve lineage auto-upgrade on history
			// restore. An old evolve-N conversation must land on the newest
			// installed evolve mode, ranked by slug digit (evolve-N displays as
			// Evolve-N; dual numbering was a bug). Root conversations only —
			// subagent/child history keeps its dispatcher-assigned mode.
			const modeBeforeEvolveUpgrade = historyItem.mode
			if (!historyItem.rootTask && !historyItem.parentTask && isEvolveSlug(historyItem.mode)) {
				const latest = resolveLatestEvolve(customModes)
				const currentVersion = parseEvolveVersion(
					customModes.find((m) => m.slug === historyItem.mode)?.name,
					historyItem.mode,
				)
				if (latest && latest.version > currentVersion && latest.slug !== historyItem.mode) {
					this.log(
						`[evolve-upgrade] history task ${historyItem.id}: ${historyItem.mode} -> ${latest.slug} (Evolve-${latest.version})`,
					)
					historyItem.mode = latest.slug
				}
			}
			const preserveProviderOnEvolveUpgrade = shouldPreserveProviderOnModeSwitch(
				modeBeforeEvolveUpgrade,
				historyItem.mode,
			)
			// kilocode_change end

			await this.updateGlobalState("mode", historyItem.mode)

			// Load the saved API config for the restored mode if it exists.
			// Skip mode-based profile activation if historyItem.apiConfigName exists,
			// since the task's specific provider profile will override it anyway.
			// kilocode_change: evolving to a newer copy must not activate that
			// copy's stale sticky profile.
			// kilocode_change: a child/subagent without a sticky name must NOT
			// activate the restored mode's default profile — that global write
			// is the previous (unrelated) conversation's provider leaking in.
			const isChildHistory = Boolean(historyItem.parentTaskId || historyItem.parentTask)
			if (!historyItem.apiConfigName && !preserveProviderOnEvolveUpgrade && !isChildHistory) {
				const savedConfigId = await this.providerSettingsManager.getModeConfigId(historyItem.mode)
				const listApiConfig = await this.providerSettingsManager.listConfig()

				// Update listApiConfigMeta first to ensure UI has latest data.
				await this.updateGlobalState("listApiConfigMeta", listApiConfig)

				// If this mode has a saved config, use it.
				if (savedConfigId) {
					const profile = listApiConfig.find(({ id }) => id === savedConfigId)

					if (profile?.name) {
						try {
							// Check if the profile has actual API configuration (not just an id).
							// In CLI mode, the ProviderSettingsManager may return empty default profiles
							// that only contain 'id' and 'name' fields. Activating such a profile would
							// overwrite the CLI's working API configuration with empty settings.
							const fullProfile = await this.providerSettingsManager.getProfile({ name: profile.name })
							const hasActualSettings = !!fullProfile.apiProvider

							if (hasActualSettings) {
								// kilocode_change start: per-session profile stickiness
								// Mode-default activation must not persist: at this point the new
								// task is not on the stack yet, so persisting would overwrite the
								// previously focused/restored task's sticky profile (chain pollution
								// when multiple sessions are restored in the background).
								await this.activateProviderProfile(
									{ name: profile.name },
									{ persistModeConfig: false, persistTaskHistory: false },
								)
								// kilocode_change end
							} else {
								// The task will continue with the current/default configuration.
							}
						} catch (error) {
							// Log the error but continue with task restoration.
							this.log(
								`Failed to restore API configuration for mode '${historyItem.mode}': ${
									error instanceof Error ? error.message : String(error)
								}. Continuing with default configuration.`,
							)
							// The task will continue with the current/default configuration.
						}
					}
				}
			}
		}

		// If the history item has a saved API config name (provider profile), restore it.
		// This overrides any mode-based config restoration above, because the task's
		// specific provider profile takes precedence over mode defaults.
		if (historyItem.apiConfigName) {
			const listApiConfig = await this.providerSettingsManager.listConfig()
			// Keep global state/UI in sync with latest profiles for parity with mode restoration above.
			await this.updateGlobalState("listApiConfigMeta", listApiConfig)
			const profile = listApiConfig.find(({ name }) => name === historyItem.apiConfigName)

			if (profile?.name) {
				try {
					// kilocode_change: same-config conversation switches must not
					// rebuild the live handler or emit ProviderProfileChanged.
					// That path can abort an in-flight stream and surface as 5xx.
					const { currentApiConfigName, apiConfiguration } = await this.getState()
					const currentModelId = apiConfiguration ? getModelId(apiConfiguration) : undefined
					const sameProfile = profile.name === currentApiConfigName
					const sameModel = !historyItem.apiModelId || historyItem.apiModelId === currentModelId
					if (sameProfile && sameModel) {
						this.log(
							`[createTaskWithHistoryItem] Skipping provider activation; '${profile.name}' already active`,
						)
					} else {
						await this.activateProviderProfile(
							{ name: profile.name },
							{ persistModeConfig: false, persistTaskHistory: false },
						)
					}
				} catch (error) {
					// Log the error but continue with task restoration.
					this.log(
						`Failed to restore API configuration '${historyItem.apiConfigName}' for task: ${
							error instanceof Error ? error.message : String(error)
						}. Continuing with current configuration.`,
					)
				}
			} else {
				// Profile no longer exists, log warning but continue
				this.log(
					`Provider profile '${historyItem.apiConfigName}' from history no longer exists. Using current configuration.`,
				)
			}
		}

		const {
			apiConfiguration,
			diffEnabled: enableDiff,
			enableCheckpoints,
			checkpointTimeout,
			fuzzyMatchThreshold,
			experiments,
			cloudUserInfo,
			taskSyncEnabled,
		} = await this.getState()

		const shouldStartTask = options?.startTask ?? true
		// kilocode_change start: subagent rehydration continuity. A history item
		// whose taskId matches a live parallel-subagent session must rebuild its
		// Task WITH the subagent descriptor — without it the resumed/continued
		// subagent conversation lost isChildAgent (the parent-owned EXTRA/task
		// completion gate locked its attempt_completion) and dropped subagent
		// semantics entirely. The manager keeps the exact spawn-time descriptor.
		const liveSubagentDescriptor = this.parallelManager.getSession(historyItem.id)?.subagentMeta
		const restoredSubagentDescriptor =
			liveSubagentDescriptor ??
			(historyItem.parentTaskId
				? this.parallelManager.restoreSessionFromHistory({
						taskId: historyItem.id,
						parentTaskId: historyItem.parentTaskId,
						label: historyItem.task,
						workspacePath: historyItem.workspace,
						providerProfileName: historyItem.apiConfigName,
					})
				: undefined)
		const subagentDescriptor = restoredSubagentDescriptor
		if (subagentDescriptor) {
			// Rebind routing to the rehydrated instance so messages land in the
			// live conversation; keep the original depth/identity fields.
			subagentDescriptor.manager ??= this.parallelManager
			if (historyItem.apiConfigName && !subagentDescriptor.providerProfileName) {
				subagentDescriptor.providerProfileName = historyItem.apiConfigName
			}
		}
		const sessionWorkspacePath = this.parallelManager.getSession(historyItem.id)?.info?.workspacePath
		const conversationWorkspacePath = this.parallelManager.conversationForSession(historyItem.id)?.workspacePath
		const assignedWorkspacePath = resolveAssignedWorkspacePath({
			taskId: historyItem.id,
			isSubagent: Boolean(subagentDescriptor),
			historyWorkspace: historyItem.workspace,
			sessionWorkspacePath,
			conversationWorkspacePath,
			providerCwd: this.cwd,
		})
		// kilocode_change end
		const task = new Task({
			context: this.context, // kilocode_change
			provider: this,
			apiConfiguration,
			enableDiff,
			enableCheckpoints,
			checkpointTimeout,
			fuzzyMatchThreshold,
			consecutiveMistakeLimit: apiConfiguration.consecutiveMistakeLimit,
			historyItem,
			experiments,
			rootTask: historyItem.rootTask,
			parentTask: historyItem.parentTask,
			taskNumber: historyItem.number,
			workspacePath: assignedWorkspacePath ?? historyItem.workspace,
			subagent: subagentDescriptor, // kilocode_change: restore subagent identity
			onCreated: this.taskCreationCallback,
			// kilocode_change start
			// History restoration must start only after this instance is installed in
			// the stack and listeners are ready. Starting it in the constructor races
			// with cancelled-task continuation consumption below.
			startTask: false,
			// kilocode_change end
			enableBridge: BridgeOrchestrator.isEnabled(cloudUserInfo, taskSyncEnabled),
			// Preserve the status from the history item to avoid overwriting it when the task saves messages
			initialStatus: historyItem.status,
		})

		if (isRehydratingCurrentTask) {
			// Replace the current task in-place to avoid UI flicker
			// kilocode_change start
			const stackIndex = stackIndexForRehydration
			if (stackIndex === -1 || this.clineStack[stackIndex] !== oldTaskForRehydration) {
				this.log(
					`[createTaskWithHistoryItem] Rehydration stack changed before replacement for task ${task.taskId}.${task.instanceId}`,
				)
				this.clineStack[this.clineStack.length - 1] = task
			} else {
				this.clineStack[stackIndex] = task
			}
			// kilocode_change end
			task.emit(RooCodeEventName.TaskFocused)

			// Perform preparation tasks and set up event listeners
			await this.performPreparationTasks(task)

			this.log(
				`[createTaskWithHistoryItem] rehydrated task ${task.taskId}.${task.instanceId} in-place (flicker-free)`,
			)
		} else {
			await this.addClineToStack(task)

			this.log(
				`[createTaskWithHistoryItem] ${task.parentTask ? "child" : "parent"} task ${task.taskId}.${task.instanceId} instantiated`,
			)
		}

		// kilocode_change start
		// A checkpoint edit already persisted a strict UI/API prefix before triggering
		// cancellation. Feed its replacement text directly into the one restoration
		// flow. The former delayed second-pass cleanup raced resumeTaskFromHistory(),
		// allowing a request to be built from the discarded branch.
		const operationId = `task-${task.taskId}`
		const pendingEdit = this.getPendingEditOperation(operationId)
		if (pendingEdit) {
			this.clearPendingEditOperation(operationId)
			this.log(`[createTaskWithHistoryItem] Injecting pending checkpoint edit into history restoration`)
		}

		// Start exactly one restoration flow after stack replacement and listener
		// setup. Consume both payload holders so a stale cancellation continuation
		// cannot survive a checkpoint-edit replacement; the explicit edit wins.
		const liveElsewhere = this.liveTaskCoordinator.isLiveElsewhere(task.taskId)
		if (liveElsewhere) {
			await task.hydratePersistedMessages()
			await this.postStateToWebview()
		} else if (shouldStartTask) {
			const pendingCancelledContinuation = this.consumePendingCancelledTaskContinuation(task.taskId)
			const pendingContinuation = pendingEdit
				? {
						text: pendingEdit.editedContent,
						images: pendingEdit.images,
						options: { kind: "edited_resend" as const },
						createdAt: pendingEdit.createdAt,
					}
				: pendingCancelledContinuation
			try {
				await task.resumeTaskFromHistory(pendingContinuation)
			} catch (error) {
				this.log(`[createTaskWithHistoryItem] Error restoring task history: ${error}`)

				// Cancellation/abort during restore is expected (Scientist cancel while
				// RSI is stack-top). Never createTask() here: that binds a new chat to
				// this window's cwd and resends the last user turn into RSI. Re-park
				// the payload on the restored task so a later resume can consume it.
				const message = error instanceof Error ? error.message : String(error)
				const restoreAborted = /aborted/i.test(message)
				if (pendingContinuation) {
					this.setPendingCancelledTaskContinuation(
						pendingContinuation.text,
						pendingContinuation.images,
						pendingContinuation.options,
						pendingContinuation.taskId ?? task.taskId,
					)
				}
				await this.postStateToWebview()
				if (!restoreAborted && !pendingContinuation) {
					vscode.window.showErrorMessage(`Failed to restore task history: ${message}`)
				}
			}
		}
		// kilocode_change end

		await this.bindTaskToAssignedWorkspace(task)
		return task
	}

	public async postMessageToWebview(message: ExtensionMessage) {
		// NOTE: Changing this? Update effects.ts in the cli too.
		// Display-only projection: never persist these rewritten payloads.
		// commandOutputFull stays intact so expand can still fetch storage.
		// kilocode_change start: drop background commandExecutionStatus before
		// it can paint Continue/Terminate over the focused conversation.
		if (message.type === "commandExecutionStatus" && typeof message.text === "string") {
			const taskId = this.peekCommandExecutionTaskId(message.text)
			if (!this.shouldBroadcastCommandExecutionToChat(taskId)) {
				return
			}
		}
		// kilocode_change end
		if (
			(message.type === "messageUpdated" ||
				message.type === "parallelSessionMessage" ||
				message.type === "parallelSessionMessageUpdated") &&
			message.clineMessage
		) {
			const sessionKey = message.type === "messageUpdated" ? "" : (message.parallelSessionId ?? "")
			message = {
				...message,
				clineMessage: this.incrementalImageOmitter.omitUnchanged(
					projectCommandMessageForDisplay(message.clineMessage),
					sessionKey,
				),
			}
		} else if (message.type === "state" && message.state?.clineMessages !== undefined) {
			// Fingerprints must come from storage, not the display projection
			// which may already have dropped image blobs (image budget).
			const originals = this.pendingNewConversation
				? []
				: (this.getFocusedChatTask()?.clineMessages ?? message.state.clineMessages)
			this.incrementalImageOmitter.rememberAll(originals)
		} else if (message.type === "commandExecutionStatus" && typeof message.text === "string") {
			message = {
				...message,
				text: projectCommandExecutionStatusTextForDisplay(message.text),
			}
		}

		kilo_execIfExtension(() => {
			if (message.type === "apiMessagesSaved" && message.payload) {
				const [taskId, filePath] = message.payload as [string, string]

				SessionManager.init()?.handleFileUpdate(taskId, "apiConversationHistoryPath", filePath)
			} else if (message.type === "taskMessagesSaved" && message.payload) {
				const [taskId, filePath] = message.payload as [string, string]

				SessionManager.init()?.handleFileUpdate(taskId, "uiMessagesPath", filePath)
			} else if (message.type === "taskMetadataSaved" && message.payload) {
				const [taskId, filePath] = message.payload as [string, string]

				SessionManager.init()?.handleFileUpdate(taskId, "taskMetadataPath", filePath)
			} else if (message.type === "currentCheckpointUpdated") {
				SessionManager.init()?.doSync()
			}
		})

		await this.view?.webview.postMessage(message)
	}

	private async getHMRHtmlContent(webview: vscode.Webview): Promise<string> {
		let localPort = "5173"

		try {
			const fs = require("fs")
			const path = require("path")
			const portFilePath = path.resolve(__dirname, "../../.vite-port")

			if (fs.existsSync(portFilePath)) {
				localPort = fs.readFileSync(portFilePath, "utf8").trim()
				console.log(`[ClineProvider:Vite] Using Vite server port from ${portFilePath}: ${localPort}`)
			} else {
				console.log(
					`[ClineProvider:Vite] Port file not found at ${portFilePath}, using default port: ${localPort}`,
				)
			}
		} catch (err) {
			console.error("[ClineProvider:Vite] Failed to read Vite port file:", err)
		}

		const localServerUrl = `localhost:${localPort}`

		// Check if local dev server is running.
		try {
			await axios.get(`http://${localServerUrl}`)
		} catch (error) {
			vscode.window.showErrorMessage(t("common:errors.hmr_not_running"))
			return this.getHtmlContent(webview)
		}

		const nonce = getNonce()

		// Get the OpenRouter base URL from configuration
		const { openRouterDomain, bootLanguage } = this.getWebviewBootMeta()

		const stylesUri = getUri(webview, this.contextProxy.extensionUri, [
			"webview-ui",
			"build",
			"assets",
			"index.css",
		])

		const codiconsUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "codicons", "codicon.css"])
		const materialIconsUri = getUri(webview, this.contextProxy.extensionUri, [
			"assets",
			"vscode-material-icons",
			"icons",
		])
		const imagesUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "images"])
		const iconsUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "icons"]) // kilocode_change
		const audioUri = getUri(webview, this.contextProxy.extensionUri, ["webview-ui", "audio"])

		const file = "src/index.tsx"
		const scriptUri = `http://${localServerUrl}/${file}`

		const reactRefresh = /*html*/ `
			<script nonce="${nonce}" type="module">
				import RefreshRuntime from "http://localhost:${localPort}/@react-refresh"
				RefreshRuntime.injectIntoGlobalHook(window)
				window.$RefreshReg$ = () => {}
				window.$RefreshSig$ = () => (type) => type
				window.__vite_plugin_react_preamble_installed__ = true
			</script>
		`

		const csp = [
			"default-src 'none'",
			`font-src ${webview.cspSource} data:`,
			`style-src ${webview.cspSource} 'unsafe-inline' https://* http://${localServerUrl} http://0.0.0.0:${localPort}`,
			`img-src ${webview.cspSource} https://storage.googleapis.com https://img.clerk.com data: https://*.googleusercontent.com https://*.googleapis.com https://*.githubusercontent.com`, // kilocode_change: add https://*.googleusercontent.com and https://*.googleapis.com and https://*.githubusercontent.com
			`media-src ${webview.cspSource}`,
			`script-src 'unsafe-eval' ${webview.cspSource} https://* https://*.posthog.com http://${localServerUrl} http://0.0.0.0:${localPort} 'nonce-${nonce}'`,
			`connect-src ${webview.cspSource} ${openRouterDomain} https://* http://localhost:3000 https://*.posthog.com ws://${localServerUrl} ws://0.0.0.0:${localPort} http://${localServerUrl} http://0.0.0.0:${localPort}`, // kilocode_change: add http://localhost:3000
		]

		return /*html*/ `
			<!DOCTYPE html>
			<html lang="${bootLanguage}">
				<head>
					<meta charset="utf-8">
					<meta name="viewport" content="width=device-width,initial-scale=1,shrink-to-fit=no">
					<meta http-equiv="Content-Security-Policy" content="${csp.join("; ")}">
					<link rel="stylesheet" type="text/css" href="${stylesUri}">
					<link href="${codiconsUri}" rel="stylesheet" />
					<script nonce="${nonce}">
						window.IMAGES_BASE_URI = "${imagesUri}"
						window.ICONS_BASE_URI = "${iconsUri}"
						window.AUDIO_BASE_URI = "${audioUri}"
						window.MATERIAL_ICONS_BASE_URI = "${materialIconsUri}"
						window.KILOCODE_BACKEND_BASE_URL = "${process.env.KILOCODE_BACKEND_BASE_URL ?? ""}"
						window.__DEEPTASK_LANGUAGE__ = ${JSON.stringify(bootLanguage)}
					</script>
					<title>Kilo Code</title>
				</head>
				<body>
					<div id="root"></div>
					${reactRefresh}
					<script type="module" src="${scriptUri}"></script>
				</body>
			</html>
		`
	}

	private getWebviewBootMeta(): { openRouterDomain: string; bootLanguage: string } {
		const providerSettings = this.contextProxy.getProviderSettings()
		const openRouterBaseUrl = providerSettings.openRouterBaseUrl || "https://openrouter.ai"
		const openRouterDomain = openRouterBaseUrl.match(/^(https?:\/\/[^\/]+)/)?.[1] || "https://openrouter.ai"
		const bootLanguage = this.contextProxy.getGlobalState("language") ?? formatLanguage(vscode.env.language)
		return { openRouterDomain, bootLanguage }
	}

	/**
	 * Defines and returns the HTML that should be rendered within the webview panel.
	 *
	 * @remarks This is also the place where references to the React webview build files
	 * are created and inserted into the webview HTML.
	 *
	 * @param webview A reference to the extension webview
	 * @param extensionUri The URI of the directory containing the extension
	 * @returns A template string literal containing the HTML that should be
	 * rendered within the webview panel
	 */
	private getHtmlContent(webview: vscode.Webview): string {
		// Get the local path to main script run in the webview,
		// then convert it to a uri we can use in the webview.

		// The CSS file from the React build output
		const stylesUri = getUri(webview, this.contextProxy.extensionUri, [
			"webview-ui",
			"build",
			"assets",
			"index.css",
		])

		const scriptUri = getUri(webview, this.contextProxy.extensionUri, ["webview-ui", "build", "assets", "index.js"])
		const codiconsUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "codicons", "codicon.css"])
		const materialIconsUri = getUri(webview, this.contextProxy.extensionUri, [
			"assets",
			"vscode-material-icons",
			"icons",
		])
		const imagesUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "images"])
		const iconsUri = getUri(webview, this.contextProxy.extensionUri, ["assets", "icons"]) // kilocode_changes
		const audioUri = getUri(webview, this.contextProxy.extensionUri, ["webview-ui", "audio"])

		// Use a nonce to only allow a specific script to be run.
		/*
		content security policy of your webview to only allow scripts that have a specific nonce
		create a content security policy meta tag so that only loading scripts with a nonce is allowed
		As your extension grows you will likely want to add custom styles, fonts, and/or images to your webview. If you do, you will need to update the content security policy meta tag to explicitly allow for these resources. E.g.
				<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; font-src ${webview.cspSource}; img-src ${webview.cspSource} https:; script-src 'nonce-${nonce}';">
		- 'unsafe-inline' is required for styles due to vscode-webview-toolkit's dynamic style injection
		- since we pass base64 images to the webview, we need to specify img-src ${webview.cspSource} data:;

		in meta tag we add nonce attribute: A cryptographic nonce (only used once) to allow scripts. The server must generate a unique nonce value each time it transmits a policy. It is critical to provide a nonce that cannot be guessed as bypassing a resource's policy is otherwise trivial.
		*/
		const nonce = getNonce()

		// Get the OpenRouter base URL from configuration
		const { openRouterDomain, bootLanguage } = this.getWebviewBootMeta()

		// Tip: Install the es6-string-html VS Code extension to enable code highlighting below
		return /*html*/ `
        <!DOCTYPE html>
        <html lang="${bootLanguage}">
          <head>
            <meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1,shrink-to-fit=no">
            <meta name="theme-color" content="#000000">
			<!-- kilocode_change: add https://*.googleusercontent.com https://*.googleapis.com https://*.githubusercontent.com to img-src, https://*, http://localhost:3000 to connect-src -->
            <meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src ${webview.cspSource} data:; style-src ${webview.cspSource} 'unsafe-inline'; img-src ${webview.cspSource} https://*.googleusercontent.com https://storage.googleapis.com https://*.githubusercontent.com https://img.clerk.com data: https://*.googleapis.com; media-src ${webview.cspSource}; script-src ${webview.cspSource} 'wasm-unsafe-eval' 'nonce-${nonce}' ${openRouterDomain} https://us-assets.i.posthog.com 'strict-dynamic'; connect-src ${webview.cspSource} https://* http://localhost:3000 https://api.requesty.ai https://us.i.posthog.com https://us-assets.i.posthog.com;">
            <link rel="stylesheet" type="text/css" href="${stylesUri}">
			<link href="${codiconsUri}" rel="stylesheet" />
			<script nonce="${nonce}">
				window.IMAGES_BASE_URI = "${imagesUri}"
				window.ICONS_BASE_URI = "${iconsUri}"
				window.AUDIO_BASE_URI = "${audioUri}"
				window.MATERIAL_ICONS_BASE_URI = "${materialIconsUri}"
				window.KILOCODE_BACKEND_BASE_URL = "${process.env.KILOCODE_BACKEND_BASE_URL ?? ""}"
				window.__DEEPTASK_LANGUAGE__ = ${JSON.stringify(bootLanguage)}
			</script>
            <title>Kilo Code</title>
          </head>
          <body>
            <noscript>You need to enable JavaScript to run this app.</noscript>
            <div id="root"></div>
            <script nonce="${nonce}" type="module" src="${scriptUri}"></script>
          </body>
        </html>
      `
	}

	/**
	 * Sets up an event listener to listen for messages passed from the webview context and
	 * executes code based on the message that is received.
	 *
	 * @param webview A reference to the extension webview
	 */
	private setWebviewMessageListener(webview: vscode.Webview) {
		const onReceiveMessage = async (message: WebviewMessage) =>
			webviewMessageHandler(this, message, this.marketplaceManager)

		const messageDisposable = webview.onDidReceiveMessage(onReceiveMessage)
		this.webviewDisposables.push(messageDisposable)
	}

	/* kilocode_change start */
	/**
	 * Handle messages from CLI ExtensionHost
	 * This method allows the CLI to send messages directly to the webviewMessageHandler
	 */
	public async handleCLIMessage(message: WebviewMessage): Promise<void> {
		try {
			await webviewMessageHandler(this, message, this.marketplaceManager)
		} catch (error) {
			this.log(`Error handling CLI message: ${error instanceof Error ? error.message : String(error)}`)
			throw error
		}
	}
	/* kilocode_change end */

	/**
	 * Handle switching to a new mode, including updating the associated API configuration
	 * @param newMode The mode to switch to
	 */
	public async handleModeSwitch(newMode: Mode) {
		// kilocode_change start: route the mode switch at the conversation the
		// user is looking at. getCurrentTask() is the STACK TOP, which can be a
		// background task; worse, on a pending new conversation's home screen
		// there is no task for THIS conversation yet, so the old code wrote the
		// new mode into another conversation's task (cross-conversation mode
		// pollution: pick a mode in chat B, return to chat A and see B's mode).
		const task = this.resolveStickyTaskTarget()
		// kilocode_change end

		if (task) {
			TelemetryService.instance.captureModeSwitch(task.taskId, newMode)
			task.emit(RooCodeEventName.TaskModeSwitched, task.taskId, newMode)

			try {
				// Update the task history with the new mode first.
				const history = this.getGlobalState("taskHistory") ?? []
				const taskHistoryItem = history.find((item) => item.id === task.taskId)

				if (taskHistoryItem) {
					taskHistoryItem.mode = newMode
					await this.updateTaskHistory(taskHistoryItem)
				}

				// Only update the task's mode after successful persistence.
				;(task as any)._taskMode = newMode
			} catch (error) {
				// If persistence fails, log the error but don't update the in-memory state.
				this.log(
					`Failed to persist mode switch for task ${task.taskId}: ${error instanceof Error ? error.message : String(error)}`,
				)

				// Optionally, we could emit an event to notify about the failure.
				// This ensures the in-memory state remains consistent with persisted state.
				throw error
			}
		}

		const previousMode = this.getGlobalState("mode")
		const preserveProvider = shouldPreserveProviderOnModeSwitch(previousMode, newMode)

		await this.updateGlobalState("mode", newMode)

		this.emit(RooCodeEventName.ModeChanged, newMode)

		const listApiConfig = await this.providerSettingsManager.listConfig()

		// Update listApiConfigMeta first to ensure UI has latest data.
		await this.updateGlobalState("listApiConfigMeta", listApiConfig)

		// kilocode_change start: evolving (evolve -> evolve-N) must keep the live
		// provider. Historical copies often still point at a stale sticky
		// profile (fresh-install default, leftover after delete+recreate).
		if (preserveProvider) {
			const currentApiConfigName = this.getGlobalState("currentApiConfigName")
			if (currentApiConfigName) {
				const config = listApiConfig.find((c) => c.name === currentApiConfigName)
				if (config?.id) {
					await this.providerSettingsManager.setModeConfig(newMode, config.id)
				}
			}
		} else {
			// Load the saved API config for the new mode if it exists.
			const savedConfigId = await this.providerSettingsManager.getModeConfigId(newMode)

			// If this mode has a saved config, use it.
			if (savedConfigId) {
				const profile = listApiConfig.find(({ id }) => id === savedConfigId)

				if (profile?.name) {
					// Check if the profile has actual API configuration (not just an id).
					// In CLI mode, the ProviderSettingsManager may return empty default profiles
					// that only contain 'id' and 'name' fields. Activating such a profile would
					// overwrite the CLI's working API configuration with empty settings.
					// Skip activation if the profile has no apiProvider set - this indicates
					// an unconfigured/empty profile.
					const fullProfile = await this.providerSettingsManager.getProfile({ name: profile.name })
					const hasActualSettings = !!fullProfile.apiProvider

					if (hasActualSettings) {
						await this.activateProviderProfile({ name: profile.name })
					} else {
						// The task will continue with the current/default configuration.
					}
				} else {
					// The task will continue with the current/default configuration.
				}
			} else {
				// If no saved config for this mode, save current config as default.
				const currentApiConfigNameAfter = this.getGlobalState("currentApiConfigName")

				if (currentApiConfigNameAfter) {
					const config = listApiConfig.find((c) => c.name === currentApiConfigNameAfter)

					if (config?.id) {
						await this.providerSettingsManager.setModeConfig(newMode, config.id)
					}
				}
			}
		}
		// kilocode_change end

		await this.postStateToWebview()

		// kilocode_change start: Review mode scope selection
		if (newMode === "review") {
			await this.triggerReviewScopeSelection()
		}
		// kilocode_change end
	}

	// Provider Profile Management

	/**
	 * Updates the current task's API handler.
	 * Rebuilds when:
	 * - provider or model changes, OR
	 * - explicitly forced (e.g., user-initiated profile switch/save to apply changed settings like headers/baseUrl/tier).
	 * Always synchronizes task.apiConfiguration with latest provider settings.
	 * @param providerSettings The new provider settings to apply
	 * @param options.forceRebuild Force rebuilding the API handler regardless of provider/model equality
	 */
	private updateTaskApiHandlerIfNeeded(
		providerSettings: ProviderSettings,
		options: { forceRebuild?: boolean } = {},
	): void {
		// kilocode_change start: parallel conversations
		// Route handler updates to the task the user is actually chatting with,
		// not blindly to the stack top. With parallel conversations the stack
		// top can be a background task while the user is configuring a model
		// for a pending/focused conversation; rebuilding the background task's
		// handler silently switched that conversation's model (cross-talk).
		if (this.pendingNewConversation) {
			// The user is configuring a model for a conversation whose Task has
			// not been created yet. That selection must not touch any existing
			// conversation's handler; the pending task will pick the global
			// profile up when it is constructed.
			return
		}
		let task: Task | undefined
		if (typeof this.getFocusedChatTask === "function") {
			task = this.getFocusedChatTask()

			// kilocode_change: model cross-talk guard. getFocusedChatTask()
			// returns undefined when the focused conversation exists but its
			// Task has not landed in clineStack yet (fresh parallel tab /
			// subagent pending). Falling back to the stack top in that window
			// applied the new conversation's model to an older background
			// conversation. When a focused conversation is resolvable but has
			// no live Task, touch nothing: the future task adopts the profile
			// at construction time.
			if (!task && this.parallelManager?.focusedConversationId) {
				return
			}

			task ??= this.getCurrentTask()
		} else {
			task = this.getCurrentTask()
		}
		if (!task) return
		// kilocode_change end

		// Always rebuild via updateApiConfiguration. Handlers snapshot options at
		// construction (OpenAI/Responses read this.options in getModel()); assigning
		// task.apiConfiguration alone left reasoningEffort frozen on the live client.
		task.updateApiConfiguration(providerSettings)
	}

	getProviderProfileEntries(): ProviderSettingsEntry[] {
		return this.contextProxy.getValues().listApiConfigMeta || []
	}

	getProviderProfileEntry(name: string): ProviderSettingsEntry | undefined {
		return this.getProviderProfileEntries().find((profile) => profile.name === name)
	}

	public hasProviderProfileEntry(name: string): boolean {
		return !!this.getProviderProfileEntry(name)
	}

	async upsertProviderProfile(
		name: string,
		providerSettings: ProviderSettings,
		activate: boolean = true,
	): Promise<string | undefined> {
		try {
			// kilocode_change start: capture the originating conversation BEFORE
			// any await. An in-flight model/profile upsert from conversation A
			// used to finish after the user focused a subagent and then write
			// A's provider into that subagent (cross-conversation pollution).
			const focusedTaskAtEntry = this.resolveStickyTaskTarget()
			// kilocode_change end
			// TODO: Do we need to be calling `activateProfile`? It's not
			// clear to me what the source of truth should be; in some cases
			// we rely on the `ContextProxy`'s data store and in other cases
			// we rely on the `ProviderSettingsManager`'s data store. It might
			// be simpler to unify these two.
			const id = await this.providerSettingsManager.saveConfig(name, providerSettings)

			if (activate) {
				const { mode } = await this.getState()
				const listApiConfigMeta = await this.providerSettingsManager.listConfig()
				// kilocode_change start: only rewrite the global/UI provider when
				// focus is still on the conversation that initiated this upsert.
				const focusHeld = this.resolveStickyTaskTarget() === focusedTaskAtEntry

				if (focusHeld) {
					await this.contextProxy.setProviderSettings(providerSettings)
					await this.updateGlobalState("listApiConfigMeta", listApiConfigMeta)
					await this.updateGlobalState("currentApiConfigName", name)
					await this.providerSettingsManager.setModeConfig(mode, id)

					await TelemetryService.instance.updateIdentity(providerSettings.kilocodeToken ?? "")
					this.updateTaskApiHandlerIfNeeded(providerSettings, { forceRebuild: true })
				} else {
					await this.updateGlobalState("listApiConfigMeta", listApiConfigMeta)
					if (focusedTaskAtEntry) {
						focusedTaskAtEntry.updateApiConfiguration(providerSettings)
					}
				}

				await this.persistStickyProviderProfileToCurrentTask(name, focusedTaskAtEntry)
				// kilocode_change end
			} else {
				// kilocode_change start
				// A non-activating upsert can still target the *currently active* profile
				// (e.g. manage_provider_profile set_reasoning / update). The webview and
				// running tasks read settings from contextProxy, so without syncing here
				// the bottom reasoning-effort selector kept showing the stale value and
				// the next request never picked up the change.
				const currentName = this.contextProxy.getValue("currentApiConfigName")
				if (currentName === name) {
					await this.contextProxy.setProviderSettings(providerSettings)
					// Keep any live task's API handler aware the profile contents changed
					// (reasoning effort etc. are read from state at request-build time).
					this.updateTaskApiHandlerIfNeeded(providerSettings, {})
				}
				// kilocode_change end
				await this.updateGlobalState("listApiConfigMeta", await this.providerSettingsManager.listConfig())
			}

			await this.postStateToWebview()
			return id
		} catch (error) {
			this.log(
				`Error create new api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
			)

			vscode.window.showErrorMessage(t("common:errors.create_api_config"))
			return undefined
		}
	}

	async deleteProviderProfile(profileToDelete: ProviderSettingsEntry) {
		const globalSettings = this.contextProxy.getValues()
		let profileToActivate: string | undefined = globalSettings.currentApiConfigName

		if (profileToDelete.name === profileToActivate) {
			profileToActivate = this.getProviderProfileEntries().find(({ name }) => name !== profileToDelete.name)?.name
		}

		if (!profileToActivate) {
			throw new Error("You cannot delete the last profile")
		}

		const entries = this.getProviderProfileEntries().filter(({ name }) => name !== profileToDelete.name)

		await this.contextProxy.setValues({
			...globalSettings,
			currentApiConfigName: profileToActivate,
			listApiConfigMeta: entries,
		})

		await this.postStateToWebview()
	}

	// kilocode_change start: parallel conversations focus resolution
	/**
	 * Single source of truth for "which task does a user-initiated profile or
	 * model switch apply to". Rules:
	 * 1. A pending (not yet constructed) new conversation owns the switch:
	 *    no existing task may be touched (returns undefined).
	 * 2. Otherwise the focused chat task -- the conversation the user is
	 *    actually chatting with -- receives it.
	 * 3. When focus management is not engaged (legacy single-task flow),
	 *    fall back to the stack-top task.
	 */
	private resolveStickyTaskTarget(): Task | undefined {
		if (this.pendingNewConversation) {
			return undefined
		}
		const focused = this.getFocusedChatTask()
		if (focused) {
			return focused
		}
		// A focused conversation exists but its Task has not landed yet --
		// same rule as updateTaskApiHandlerIfNeeded: touch nothing.
		if (this.parallelManager?.focusedConversationId) {
			return undefined
		}
		return this.getCurrentTask()
	}
	// kilocode_change end

	private async persistStickyProviderProfileToCurrentTask(
		apiConfigName: string,
		task: Task | undefined = this.resolveStickyTaskTarget(),
	): Promise<void> {
		// kilocode_change: parallel conversations
		// The sticky profile/model must follow the conversation the user is
		// configuring, not the stack top (which can be a background task).
		// Use the shared focus resolver: when a new conversation is pending
		// (its Task not yet constructed) there is NO conversation to persist
		// for -- the previous `?? getCurrentTask()` fallback polluted the
		// stack-top background conversation's sticky memory when the user
		// picked a provider in a brand-new conversation.
		// Callers that captured the originating task BEFORE an await must pass
		// it in: re-resolving after a conversation switch would write the
		// in-flight profile onto the newly focused chat (e.g. a subagent).
		if (!task) {
			return
		}

		try {
			// Update in-memory state immediately so sticky behavior works even before the task has
			// been persisted into taskHistory (it will be captured on the next save).
			task.setTaskApiConfigName(apiConfigName)
			// kilocode_change: model-level stickiness so two conversations on
			// the same profile can hold different models. Guard the call: test
			// doubles and partial Task-like objects may omit the setter, and a
			// throw here used to skip the history write entirely.
			// Do not recreate a conversation overlay from getEffectiveApiConfiguration
			// after an explicit clear. That path reapplied the previous model onto the
			// newly activated named profile ("Make Active" snapped back to the old model).
			const stickyModelId = task.taskApiModelId ?? getModelId(task.apiConfiguration)

			const history = this.getGlobalState("taskHistory") ?? []
			const taskHistoryItem = history.find((item) => item.id === task.taskId)

			if (taskHistoryItem) {
				await this.updateTaskHistory({
					...taskHistoryItem,
					apiConfigName,
					apiModelId: stickyModelId,
				})
			}
		} catch (error) {
			// If persistence fails, log the error but don't fail the profile switch.
			this.log(
				`Failed to persist provider profile switch for task ${task.taskId}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
		}
	}

	/**
	 * Apply a provider profile / model from the chat footer immediately.
	 * Same-profile model changes persist to the named config so the picker
	 * does not snap back. Cross-profile switches activate the stored profile.
	 * A live connectivity probe used to block the footer picker entirely.
	 */
	async switchProviderProfileWithPreflight(
		name: string,
		task?: Task,
		modelId?: string,
	): Promise<{ ok: true; modelId: string } | { ok: false; reason: string }> {
		try {
			const profile = await this.providerSettingsManager.getProfile({ name })
			const { name: _name, id: _id, ...storedProviderSettings } = profile
			if (!storedProviderSettings.apiProvider) {
				return { ok: false, reason: `Provider profile "${name}" is not configured.` }
			}

			const providerSettings: ProviderSettings = { ...storedProviderSettings }
			if (modelId) {
				const existingModelKey = modelIdKeys.find((key) => key in providerSettings)
				const providerModelKey = isTypicalProvider(providerSettings.apiProvider)
					? modelIdKeysByProvider[providerSettings.apiProvider]
					: providerSettings.apiProvider === "openai" || providerSettings.apiProvider === "openai-responses"
						? "openAiModelId"
						: undefined
				const modelKey = existingModelKey ?? providerModelKey
				if (!modelKey) {
					return {
						ok: false,
						reason: `Provider profile "${name}" does not support direct model selection.`,
					}
				}
				providerSettings[modelKey] = modelId
			}

			const candidate = buildApiHandler(providerSettings)
			const candidateModel = candidate.getModel()
			const targetContextWindow = candidateModel.info.contextWindow
			if (!Number.isFinite(targetContextWindow) || targetContextWindow <= 0) {
				return { ok: false, reason: `Model "${candidateModel.id}" did not report a valid context window.` }
			}
			if (task) {
				const currentContextTokens = task.getTokenUsage().contextTokens ?? 0
				if (currentContextTokens >= targetContextWindow) {
					return {
						ok: false,
						reason: `Current context (${currentContextTokens} tokens) exceeds model "${candidateModel.id}" context window (${targetContextWindow} tokens).`,
					}
				}
			}

			if (modelId && task && typeof task.setTaskApiModelId === "function") {
				task.setTaskApiModelId(modelId)
			}
			const currentName = this.getValue("currentApiConfigName")
			const sameProfile = currentName === name
			// Persist same-profile model changes immediately. A live connectivity
			// probe used to block the footer picker, and activateProviderProfile
			// reloads the stored default which snapped the picker back.
			if (sameProfile) {
				await this.providerSettingsManager.saveConfig(name, providerSettings)
				await this.contextProxy.setProviderSettings(providerSettings)
				this.updateTaskApiHandlerIfNeeded(providerSettings, { forceRebuild: true })
				if (task) {
					await this.persistStickyProviderProfileToCurrentTask(name)
				}
				await this.postStateToWebview()
			} else {
				await this.activateProviderProfile({ name }, { clearModelOverlay: !modelId })
				this.updateTaskApiHandlerIfNeeded(providerSettings, { forceRebuild: true })
			}
			return { ok: true, modelId: candidateModel.id }
		} catch (error) {
			return {
				ok: false,
				reason: `Provider preflight failed: ${error instanceof Error ? error.message : String(error)}`,
			}
		}
	}

	activateProviderProfile(
		args: { name: string } | { id: string },
		options?: { persistModeConfig?: boolean; persistTaskHistory?: boolean; clearModelOverlay?: boolean },
	): Promise<void> {
		const focusedTaskAtEntry = this.resolveStickyTaskTarget()
		const activation = this.providerProfileActivation.then(() =>
			this.activateProviderProfileTransaction(args, options, focusedTaskAtEntry),
		)
		this.providerProfileActivation = activation.catch(() => undefined)
		return activation
	}

	private async activateProviderProfileTransaction(
		args: { name: string } | { id: string },
		options: { persistModeConfig?: boolean; persistTaskHistory?: boolean; clearModelOverlay?: boolean } | undefined,
		focusedTaskAtEntry: Task | undefined,
	) {
		const { name, id, ...providerSettings } = await this.providerSettingsManager.activateProfile(args)

		const persistModeConfig = options?.persistModeConfig ?? true
		const persistTaskHistory = options?.persistTaskHistory ?? true
		// User-initiated activation must drop the previous conversation overlay.
		// Otherwise the footer keeps showing the model from before "Make Active"
		// and persistSticky can write that old model onto the newly named profile.
		const clearModelOverlay = options?.clearModelOverlay ?? persistTaskHistory
		if (clearModelOverlay && focusedTaskAtEntry && typeof focusedTaskAtEntry.setTaskApiModelId === "function") {
			focusedTaskAtEntry.setTaskApiModelId(undefined)
		}
		const listApiConfigMeta = await this.providerSettingsManager.listConfig()
		const focusedTaskNow = this.resolveStickyTaskTarget()
		const focusHeld = focusedTaskNow === focusedTaskAtEntry

		// kilocode_change start: a user-initiated activation that finishes after
		// the user switched to another conversation (typically a subagent) must
		// not rewrite the global/UI provider. Restoration (persistTaskHistory
		// false) still writes global state because that IS the focused chat.
		if (focusHeld || !persistTaskHistory) {
			// Write provider settings before renaming the active profile. Parallel
			// setValue used to leave the new name paired with the previous model.
			await this.contextProxy.setProviderSettings(providerSettings)
			await this.contextProxy.setValue("listApiConfigMeta", listApiConfigMeta)
			await this.contextProxy.setValue("currentApiConfigName", name)
		} else {
			await this.contextProxy.setValue("listApiConfigMeta", listApiConfigMeta)
			if (focusedTaskAtEntry) {
				focusedTaskAtEntry.updateApiConfiguration(providerSettings)
			}
		}

		const { mode } = await this.getState()

		if (id && persistModeConfig && focusHeld) {
			await this.providerSettingsManager.setModeConfig(mode, id)
		}

		if (focusHeld) {
			this.updateTaskApiHandlerIfNeeded(providerSettings, { forceRebuild: true })
		}

		if (persistTaskHistory) {
			await this.persistStickyProviderProfileToCurrentTask(name, focusedTaskAtEntry)
		}
		// kilocode_change end

		await this.postStateToWebview()
		await TelemetryService.instance.updateIdentity(providerSettings.kilocodeToken ?? "") // kilocode_change

		if (providerSettings.apiProvider && (focusHeld || !persistTaskHistory)) {
			this.emit(RooCodeEventName.ProviderProfileChanged, { name, provider: providerSettings.apiProvider })
		}
	}

	async updateCustomInstructions(instructions?: string) {
		// User may be clearing the field.
		await this.updateGlobalState("customInstructions", instructions || undefined)
		await this.postStateToWebview()
	}

	// MCP

	async ensureMcpServersDirectoryExists(): Promise<string> {
		// Get platform-specific application data directory
		let mcpServersDir: string
		if (process.platform === "win32") {
			// Windows: %APPDATA%\Kilo-Code\MCP
			mcpServersDir = path.join(os.homedir(), "AppData", "Roaming", "Kilo-Code", "MCP")
		} else if (process.platform === "darwin") {
			// macOS: ~/Documents/Kilo-Code/MCP
			mcpServersDir = path.join(os.homedir(), "Documents", "Kilo-Code", "MCP")
		} else {
			// Linux: ~/.local/share/Kilo-Code/MCP
			mcpServersDir = path.join(os.homedir(), ".local", "share", "Kilo-Code", "MCP")
		}

		try {
			await fs.mkdir(mcpServersDir, { recursive: true })
		} catch (error) {
			// Fallback to the unified global config dir if directory creation fails
			return path.join(getGlobalRooDirectory(), "mcp") // kilocode_change: unified config dir
		}
		return mcpServersDir
	}

	async ensureSettingsDirectoryExists(): Promise<string> {
		const { getSettingsDirectoryPath } = await import("../../utils/storage")
		const globalStoragePath = this.contextProxy.globalStorageUri.fsPath
		return getSettingsDirectoryPath(globalStoragePath)
	}

	// OpenRouter

	async handleOpenRouterCallback(code: string) {
		let { apiConfiguration, currentApiConfigName = "default" } = await this.getState()

		let apiKey: string

		try {
			const baseUrl = apiConfiguration.openRouterBaseUrl || "https://openrouter.ai/api/v1"
			// Extract the base domain for the auth endpoint.
			const baseUrlDomain = baseUrl.match(/^(https?:\/\/[^\/]+)/)?.[1] || "https://openrouter.ai"
			const response = await axios.post(`${baseUrlDomain}/api/v1/auth/keys`, { code })

			if (response.data && response.data.key) {
				apiKey = response.data.key
			} else {
				throw new Error("Invalid response from OpenRouter API")
			}
		} catch (error) {
			this.log(
				`Error exchanging code for API key: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
			)

			throw error
		}

		const newConfiguration: ProviderSettings = {
			...apiConfiguration,
			apiProvider: "openrouter",
			openRouterApiKey: apiKey,
			openRouterModelId: apiConfiguration?.openRouterModelId || openRouterDefaultModelId,
		}

		await this.upsertProviderProfile(currentApiConfigName, newConfiguration)
	}

	// kilocode_change: Glama

	async handleGlamaCallback(code: string) {
		let apiKey: string

		try {
			const response = await axios.post("https://glama.ai/api/gateway/v1/auth/exchange-code", { code })

			if (response.data && response.data.apiKey) {
				apiKey = response.data.apiKey
			} else {
				throw new Error("Invalid response from Glama API")
			}
		} catch (error) {
			this.log(
				`Error exchanging code for API key: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
			)

			throw error
		}

		const { apiConfiguration, currentApiConfigName = "default" } = await this.getState()

		const newConfiguration: ProviderSettings = {
			...apiConfiguration,
			apiProvider: "glama",
			glamaApiKey: apiKey,
			glamaModelId: apiConfiguration?.glamaModelId || glamaDefaultModelId,
		}

		await this.upsertProviderProfile(currentApiConfigName, newConfiguration)
	}
	// kilocode_change end

	// Requesty

	async handleRequestyCallback(code: string, baseUrl: string | null) {
		let { apiConfiguration } = await this.getState()

		const newConfiguration: ProviderSettings = {
			...apiConfiguration,
			apiProvider: "requesty",
			requestyApiKey: code,
			requestyModelId: apiConfiguration?.requestyModelId || requestyDefaultModelId,
		}

		// set baseUrl as undefined if we don't provide one
		// or if it is the default requesty url
		if (!baseUrl || baseUrl === REQUESTY_BASE_URL) {
			newConfiguration.requestyBaseUrl = undefined
		} else {
			newConfiguration.requestyBaseUrl = baseUrl
		}

		const profileName = `Requesty (${new Date().toLocaleString()})`
		await this.upsertProviderProfile(profileName, newConfiguration)
	}

	// kilocode_change start
	async handleKiloCodeCallback(token: string) {
		const kilocode: ProviderName = "kilocode"
		let { apiConfiguration, currentApiConfigName = "default" } = await this.getState()

		await this.upsertProviderProfile(currentApiConfigName, {
			...apiConfiguration,
			apiProvider: "kilocode",
			kilocodeToken: token,
		})

		vscode.window.showInformationMessage("Kilo Code successfully configured!")

		if (this.getCurrentTask()) {
			this.getCurrentTask()!.api = buildApiHandler({
				apiProvider: kilocode,
				kilocodeToken: token,
			})
		}
	}
	// kilocode_change end

	// kilocode_change start - Device Auth Flow
	async startDeviceAuth() {
		if (!this.deviceAuthHandler) {
			this.deviceAuthHandler = new DeviceAuthHandler({
				postMessageToWebview: (msg) => this.postMessageToWebview(msg),
				log: (msg) => this.log(msg),
				showInformationMessage: (msg) => vscode.window.showInformationMessage(msg),
			})
		}
		await this.deviceAuthHandler.startDeviceAuth()
	}

	cancelDeviceAuth() {
		this.deviceAuthHandler?.cancelDeviceAuth()
	}
	// kilocode_change end

	// Task history

	async getTaskWithId(
		id: string,
		kilo_withMessage = true, // kilocode_change session manager uses this method in the background
		options: { includeApiConversationHistory?: boolean } = {},
	): Promise<{
		historyItem: HistoryItem
		taskDirPath: string
		apiConversationHistoryFilePath: string
		uiMessagesFilePath: string
		apiConversationHistory: Anthropic.MessageParam[]
	}> {
		const history = this.getGlobalState("taskHistory") ?? []
		const historyItem = history.find((item) => item.id === id)

		if (historyItem) {
			const { getTaskDirectoryPath } = await import("../../utils/storage")
			const globalStoragePath = this.contextProxy.globalStorageUri.fsPath
			const taskDirPath = await getTaskDirectoryPath(globalStoragePath, id)
			const apiConversationHistoryFilePath = path.join(taskDirPath, GlobalFileNames.apiConversationHistory)
			const uiMessagesFilePath = path.join(taskDirPath, GlobalFileNames.uiMessages)
			const fileExists = await fileExistsAtPath(apiConversationHistoryFilePath)

			if (fileExists) {
				// kilocode_change start
				// Long-running tasks persist ~100MB API transcripts. Metadata
				// and path callers (history open, cancel, fork, cost rollup)
				// must not JSON.parse that file on every lookup. Export is the
				// only in-process consumer of the parsed array; the on-disk
				// file remains the source of truth for model I/O.
				const apiConversationHistory = options.includeApiConversationHistory
					? JSON.parse(await fs.readFile(apiConversationHistoryFilePath, "utf8"))
					: []
				// kilocode_change end

				return {
					historyItem,
					taskDirPath,
					apiConversationHistoryFilePath,
					uiMessagesFilePath,
					apiConversationHistory,
				}
			} else {
				// kilocode_change start
				// Missing API history is common when the user cancels before the first
				// model round-trip. The history item (and uiMessages) is enough to
				// rehydrate; throwing here made cancelTask evict the chat and open an
				// empty plus-button conversation, which deleted the last user turn.
				if (kilo_withMessage) {
					this.log(`Task persistence missing for task ${id}: ${apiConversationHistoryFilePath}`)
				}
				return {
					historyItem,
					taskDirPath,
					apiConversationHistoryFilePath,
					uiMessagesFilePath,
					apiConversationHistory: [],
				}
				// kilocode_change end
			}
		} else {
			// kilocode_change start
			if (kilo_withMessage) {
				this.log(`Task ${id} is not present in task history`)
			}
			// kilocode_change end
		}

		// if we tried to get a task that doesn't exist, remove it from state
		// FIXME: this seems to happen sometimes when the json file doesnt save to disk for some reason
		// kilocode_change start
		// commented out deleting the task, because in the previous version we made this task red
		// instead of deleting, and people were confused because the task was actually working fine
		// which leads us to believe that this is triggered to often somehow, or that the task will turn up later
		// via some sync ( context https://github.com/Kilo-Org/kilocode/pull/4880 )
		// await this.deleteTaskFromState(id)
		// kilocode_change end
		throw new Error("Task not found")
	}

	async getTaskWithAggregatedCosts(taskId: string): Promise<{
		historyItem: HistoryItem
		aggregatedCosts: AggregatedCosts
	}> {
		const { historyItem } = await this.getTaskWithId(taskId)

		const aggregatedCosts = await aggregateTaskCostsRecursive(taskId, async (id: string) => {
			const result = await this.getTaskWithId(id)
			return result.historyItem
		})

		return { historyItem, aggregatedCosts }
	}

	async showTaskWithId(id: string) {
		// Switch the chat tab immediately so a history click does not appear to
		// no-op while the task is focused in the background.
		await this.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
		// kilocode_change start: never let rail registration depend on history
		// load success. A torn api_conversation_history.json used to throw in
		// getTaskWithId BEFORE ensureTaskConversation ran, so the conversation
		// never appeared in the left folder rail.
		let taskTitle: string | undefined
		let taskWorkspace: string | undefined
		try {
			const { historyItem } = await this.getTaskWithId(id)
			taskTitle = historyItem.task?.slice(0, 60)
			taskWorkspace = historyItem.workspace
		} catch (historyError) {
			this.log(
				`Failed to load history for task ${id} while opening from history: ${
					historyError instanceof Error ? historyError.message : String(historyError)
				}`,
			)
		}
		await this.parallelManager.ensureTaskConversation({
			sessionId: id,
			title: taskTitle,
			// Fall back to the current cwd when the history item carries no
			// usable workspace so the conversation groups under a real folder
			// instead of a ghost path.
			workspacePath: taskWorkspace || this.cwd,
		})
		// kilocode_change end
		if (id !== this.getCurrentTask()?.taskId) {
			// Keep any already-running conversation alive; history opens in parallel.
			await this.focusTask(id)
		} else {
			await this.parallelManager.setActiveConversation(this.parallelManager.conversationForSession(id)?.id)
			await this.postStateToWebview()
		}
		await this.parallelManager.broadcast()
	}

	async exportTaskWithId(id: string) {
		const { historyItem, apiConversationHistory } = await this.getTaskWithId(id, true, {
			includeApiConversationHistory: true,
		})
		await downloadTask(historyItem.ts, apiConversationHistory)
	}

	/* Condenses a task's message history to use fewer tokens. */
	async condenseTaskContext(taskId: string) {
		let task: Task | undefined
		for (let i = this.clineStack.length - 1; i >= 0; i--) {
			if (this.clineStack[i].taskId === taskId) {
				task = this.clineStack[i]
				break
			}
		}
		if (!task) {
			throw new Error(`Task with id ${taskId} not found in stack`)
		}

		try {
			await task.condenseContext()
		} catch (error) {
			console.error(`[ClineProvider] Failed to condense task context for ${taskId}:`, error)
			await this.postStateToWebview()
		} finally {
			await this.postMessageToWebview({ type: "condenseTaskContextResponse", text: taskId })
		}
	}

	// this function deletes a task from task hidtory, and deletes it's checkpoints and delete the task folder
	async deleteTaskWithId(id: string) {
		try {
			// get the task directory full path
			const { taskDirPath } = await this.getTaskWithId(id)

			// remove task from stack if it's the current task
			if (id === this.getCurrentTask()?.taskId) {
				// Close the current task instance; delegation flows will be handled via metadata if applicable.
				await this.removeClineFromStack()
			}

			// delete task from the task history state
			await this.deleteTaskFromState(id)

			// Delete associated shadow repository or branch.
			// TODO: Store `workspaceDir` in the `HistoryItem` object.
			const globalStorageDir = this.contextProxy.globalStorageUri.fsPath
			const workspaceDir = this.cwd

			try {
				await ShadowCheckpointService.deleteTask({ taskId: id, globalStorageDir, workspaceDir })
			} catch (error) {
				console.error(
					`[deleteTaskWithId${id}] failed to delete associated shadow repository or branch: ${error instanceof Error ? error.message : String(error)}`,
				)
			}

			// delete the entire task directory including checkpoints and all content
			try {
				await fs.rm(taskDirPath, { recursive: true, force: true })
				console.log(`[deleteTaskWithId${id}] removed task directory`)
			} catch (error) {
				console.error(
					`[deleteTaskWithId${id}] failed to remove task directory: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		} catch (error) {
			// If task is not found, just remove it from state
			if (error instanceof Error && error.message === "Task not found") {
				await this.deleteTaskFromState(id)
				return
			}
			throw error
		}
	}

	async deleteTaskFromState(id: string) {
		const taskHistory = this.getGlobalState("taskHistory") ?? []
		const updatedTaskHistory = taskHistory.filter((task) => task.id !== id)
		await this.updateGlobalState("taskHistory", updatedTaskHistory)
		this.kiloCodeTaskHistoryVersion++
		this.recentTasksCache = undefined
		try {
			await this.parallelManager.deleteConversationsForSession(id)
		} catch (error) {
			console.error(
				`[deleteTaskFromState ${id}] failed to drop parallel conversation: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		await this.postStateToWebview()
	}

	async refreshWorkspace() {
		this.currentWorkspacePath = getWorkspacePath()

		await kilo_execIfExtension(() => {
			if (this.currentWorkspacePath) {
				SessionManager.init()?.setWorkspaceDirectory(this.currentWorkspacePath)
			}
		})

		if (this.cwd) {
			await this.parallelManager.registerMainFolder(this.cwd)
			await this.parallelManager.broadcast()
		}

		await this.postStateToWebview()
	}

	// kilocode_change start - share a pending promise instead of retaining N full states.
	postStateToWebview(options?: { force?: boolean }): Promise<void> {
		return this.stateSnapshotWork.request(options)
	}

	private clineMessagesCursor(): string {
		const focused = this.getFocusedChatTask()
		const sessionId = this.focusedSessionId() ?? focused?.taskId
		return clineMessagesSnapshotCursor({
			pendingNewConversation: Boolean(this.pendingNewConversation),
			taskId: focused?.taskId ?? sessionId,
			instanceId: focused?.instanceId ?? (sessionId ? "persisted" : undefined),
			epoch: focused?.clineMessagesEpoch,
		})
	}

	private async flushStateToWebview(force = false): Promise<void> {
		if (this.stateSnapshotDisposed) return
		const cursor = this.clineMessagesCursor()
		// Home / New Chat must always carry the empty page. The pending cursor
		// is the same "empty" token as a missing focused task, so an omit here
		// would keep the stack-top background transcript on screen.
		let includeClineMessages =
			force ||
			Boolean(this.pendingNewConversation) ||
			shouldPostClineMessages(force, cursor, this.lastPostedClineMessagesCursor)
		let state = await this.getStateToPostToWebview({ includeClineMessages })
		if (this.stateSnapshotDisposed) return
		// getStateToPostToWebview always reads the live focused task. An omit
		// decided against the pre-await cursor would pair the next chat's
		// currentTaskItem/isActivelyRunning with the previous transcript.
		const cursorAfter = this.clineMessagesCursor()
		if (!includeClineMessages && cursorAfter !== cursor) {
			includeClineMessages = true
			state = await this.getStateToPostToWebview({ includeClineMessages: true })
			if (this.stateSnapshotDisposed) return
		}
		// Registry can mutate while getStateToPostToWebview awaits. An empty
		// activeCommands array is authoritative in the webview merge, so a
		// stale snapshot would wipe the folder-rail service list.
		state.activeCommands = this.getActiveCommands()
		await this.postMessageToWebview({ type: "state", state })
		this.lastPostedClineMessagesCursor = this.clineMessagesCursor()
		// kilocode_change end

		// kilocode_change start: construct manager on startup and restore folders/conversations
		try {
			const manager = this.parallelManager
			void (this._parallelInit ?? Promise.resolve())
				.then(() => manager.broadcast())
				.catch((error) => {
					console.error("[ClineProvider] parallel broadcast failed:", error)
				})
		} catch (error) {
			console.error("[ClineProvider] parallel broadcast failed:", error)
		}
		// kilocode_change end

		// Check MDM compliance and send user to account tab if not compliant
		// Only redirect if there's an actual MDM policy requiring authentication
		if (this.mdmService?.requiresCloudAuth() && !this.checkMdmCompliance()) {
			await this.postMessageToWebview({ type: "action", action: "cloudButtonClicked" })
		}
	}

	// kilocode_change start
	async postRulesDataToWebview() {
		const workspacePath = this.cwd
		if (workspacePath) {
			this.postMessageToWebview({
				type: "rulesData",
				...(await getEnabledRules(workspacePath, this.contextProxy, this.context)),
			})
		}
	}

	async postSkillsDataToWebview() {
		const skills = this.skillsManager?.getAllSkills() ?? []
		this.postMessageToWebview({ type: "skillsData", skills })
	}
	// kilocode_change end

	/**
	 * Fetches marketplace dataon demand to avoid blocking main state updates
	 */
	async fetchMarketplaceData() {
		try {
			const [marketplaceResult, marketplaceInstalledMetadata] = await Promise.all([
				this.marketplaceManager.getMarketplaceItems().catch((error) => {
					console.error("Failed to fetch marketplace items:", error)
					return { organizationMcps: [], marketplaceItems: [], errors: [error.message] }
				}),
				this.marketplaceManager.getInstallationMetadata().catch((error) => {
					console.error("Failed to fetch installation metadata:", error)
					return { project: {}, global: {} } as MarketplaceInstalledMetadata
				}),
			])

			// Send marketplace data separately
			this.postMessageToWebview({
				type: "marketplaceData",
				organizationMcps: marketplaceResult.organizationMcps || [],
				marketplaceItems: marketplaceResult.marketplaceItems || [],
				marketplaceInstalledMetadata: marketplaceInstalledMetadata || { project: {}, global: {} },
				errors: marketplaceResult.errors,
			})
		} catch (error) {
			console.error("Failed to fetch marketplace data:", error)

			// Send empty data on error to prevent UI from hanging
			this.postMessageToWebview({
				type: "marketplaceData",
				organizationMcps: [],
				marketplaceItems: [],
				marketplaceInstalledMetadata: { project: {}, global: {} },
				errors: [error instanceof Error ? error.message : String(error)],
			})

			// Show user-friendly error notification for network issues
			if (error instanceof Error && error.message.includes("timeout")) {
				vscode.window.showWarningMessage(
					"Marketplace data could not be loaded due to network restrictions. Core functionality remains available.",
				)
			}
		}
	}

	/**
	 * Checks if there is a file-based system prompt override for the given mode
	 */
	async hasFileBasedSystemPromptOverride(mode: Mode): Promise<boolean> {
		const promptFilePath = getSystemPromptFilePath(this.cwd, mode)
		return await fileExistsAtPath(promptFilePath)
	}

	/**
	 * Merges allowed commands from global state and workspace configuration
	 * with proper validation and deduplication
	 */
	private mergeAllowedCommands(globalStateCommands?: string[]): string[] {
		return this.mergeCommandLists("allowedCommands", "allowed", globalStateCommands)
	}

	/**
	 * Merges denied commands from global state and workspace configuration
	 * with proper validation and deduplication
	 */
	private mergeDeniedCommands(globalStateCommands?: string[]): string[] {
		return this.mergeCommandLists("deniedCommands", "denied", globalStateCommands)
	}

	/**
	 * Common utility for merging command lists from global state and workspace configuration.
	 * Implements the Command Denylist feature's merging strategy with proper validation.
	 *
	 * @param configKey - VSCode workspace configuration key
	 * @param commandType - Type of commands for error logging
	 * @param globalStateCommands - Commands from global state
	 * @returns Merged and deduplicated command list
	 */
	private mergeCommandLists(
		configKey: "allowedCommands" | "deniedCommands",
		commandType: "allowed" | "denied",
		globalStateCommands?: string[],
	): string[] {
		try {
			// Validate and sanitize global state commands
			const validGlobalCommands = Array.isArray(globalStateCommands)
				? globalStateCommands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
				: []

			// Get workspace configuration commands
			const workspaceCommands = vscode.workspace.getConfiguration(Package.name).get<string[]>(configKey) || []

			// Validate and sanitize workspace commands
			const validWorkspaceCommands = Array.isArray(workspaceCommands)
				? workspaceCommands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
				: []

			// Combine and deduplicate commands
			// Global state takes precedence over workspace configuration
			const mergedCommands = [...new Set([...validGlobalCommands, ...validWorkspaceCommands])]

			return mergedCommands
		} catch (error) {
			console.error(`Error merging ${commandType} commands:`, error)
			// Return empty array as fallback to prevent crashes
			return []
		}
	}

	private static readonly TRANSCRIPT_PAGE_SIZE = 256

	private focusedSessionId(): string | undefined {
		if (this.pendingNewConversation) {
			return undefined
		}
		const focusedId = this.parallelManager?.focusedConversationId
		if (!focusedId) {
			// Home / New Chat: do not treat a leftover stack-top occupant as
			// the visible session. That painted background chats as the home
			// transcript and kept occupancy spinning after soft completion.
			return undefined
		}
		const conversation = this.parallelManager.getConversationById(focusedId)
		// A settled chat may keep its conversation id after the live Task
		// leaves clineStack and before sessionId is rebound. Falling through
		// to the stack top would paint a leftover background occupant.
		return conversation?.sessionId || conversation?.id
	}

	private pageTranscriptSnapshot(
		stored: readonly ClineMessage[],
		taskId?: string,
		instanceId?: string,
	): {
		clineMessages: ClineMessage[]
		clineMessagesTombstoned: number
		transcriptPageStartIndex: number
		transcriptPageHasPrevious: boolean
		transcriptPageHasNext: boolean
		transcriptPageTaskId?: string
		transcriptPageInstanceId?: string
		userMessageRail: ReturnType<typeof projectUserMessageRailIndex>
		transcriptLength: number
		taskMessage: ClineMessage | undefined
	} {
		const pageSize = ClineProvider.TRANSCRIPT_PAGE_SIZE
		const startIndex = Math.max(0, stored.length - pageSize)
		return {
			clineMessages: stored.slice(startIndex) as ClineMessage[],
			clineMessagesTombstoned: 0,
			transcriptPageStartIndex: startIndex,
			transcriptPageHasPrevious: startIndex > 0,
			transcriptPageHasNext: false,
			transcriptPageTaskId: taskId,
			transcriptPageInstanceId: instanceId,
			userMessageRail: projectUserMessageRailIndex(stored),
			transcriptLength: stored.length,
			// `stored` is the full in-memory history; the page startIndex must
			// not hide a leading say:text seed that is still at stored[0].
			taskMessage: extractTaskMessage(stored, { startIndex: 0 }),
		}
	}

	private async loadPersistedTaskMessage(
		filePath: string,
		page: { records: ClineMessage[]; startIndex: number },
	): Promise<ClineMessage | undefined> {
		const fromPage = extractTaskMessage(page.records, { startIndex: page.startIndex })
		if (fromPage || page.startIndex === 0) {
			return fromPage
		}
		try {
			const head = await readUiMessagesPage<ClineMessage>(filePath, {
				direction: "forward",
				anchorIndex: 0,
				maxRows: 1,
			})
			return extractTaskMessage(head.records, { startIndex: 0 })
		} catch (error) {
			this.log(
				`[buildClineMessagesSnapshot] persisted task row failed: ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
			return undefined
		}
	}

	private async loadPersistedUserMessageRail(
		filePath: string,
		totalRecords: number,
	): Promise<ReturnType<typeof projectUserMessageRailIndex>> {
		let ticks: ReturnType<typeof projectUserMessageRailIndex> = []
		let anchor = 0
		while (anchor < totalRecords) {
			const page = await readUiMessagesPage<ClineMessage>(filePath, {
				direction: "forward",
				anchorIndex: anchor,
				maxRows: UI_MESSAGE_PAGE_LIMITS.maxRows,
			})
			if (!page.records.length) {
				break
			}
			ticks = mergeUserMessageRailTicks(ticks, projectUserMessageRailIndex(page.records, page.startIndex))
			if (page.nextAnchorIndex === null || page.nextAnchorIndex <= anchor) {
				break
			}
			anchor = page.nextAnchorIndex
		}
		return ticks
	}

	private async loadPersistedTranscriptPage(sessionId: string): Promise<
		| {
				records: ClineMessage[]
				startIndex: number
				totalRecords: number
				hasPrevious: boolean
				taskMessage: ClineMessage | undefined
				userMessageRail: ReturnType<typeof projectUserMessageRailIndex>
		  }
		| undefined
	> {
		try {
			const { getTaskDirectoryPath } = await import("../../utils/storage")
			const taskDir = await getTaskDirectoryPath(this.contextProxy.globalStorageUri.fsPath, sessionId)
			const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
			const page = await readUiMessagesPage<ClineMessage>(filePath, {
				direction: "backward",
				maxRows: ClineProvider.TRANSCRIPT_PAGE_SIZE,
			})
			if (page.totalRecords <= 0 || page.records.length === 0) {
				return undefined
			}
			return {
				records: page.records,
				startIndex: page.startIndex,
				totalRecords: page.totalRecords,
				hasPrevious: page.previousAnchorIndex !== null,
				taskMessage: await this.loadPersistedTaskMessage(filePath, page),
				userMessageRail: await this.loadPersistedUserMessageRail(filePath, page.totalRecords),
			}
		} catch (error) {
			this.log(
				`[buildClineMessagesSnapshot] persisted load failed for ${sessionId}: ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
			return undefined
		}
	}

	private async buildClineMessagesSnapshot(): Promise<Record<string, unknown>> {
		if (this.pendingNewConversation) {
			return {
				clineMessages: [],
				clineMessagesTombstoned: 0,
				userMessageRail: [],
				transcriptLength: 0,
				// Use null so postMessage keeps the field. `undefined` is dropped
				// and the webview merge then restores the previous chat's
				// taskMessage / transcriptPageTaskId, so New Chat never leaves
				// the last conversation.
				taskMessage: null,
				transcriptPageTaskId: null,
				transcriptPageInstanceId: null,
				transcriptPageStartIndex: 0,
				transcriptPageHasPrevious: false,
				transcriptPageHasNext: false,
			}
		}
		const focusedTask = this.getFocusedChatTask()
		const memory = focusedTask?.clineMessages ?? []
		if (memory.length > 0) {
			return this.pageTranscriptSnapshot(memory, focusedTask?.taskId, focusedTask?.instanceId)
		}
		const sessionId = this.focusedSessionId() ?? focusedTask?.taskId
		if (
			shouldLoadPersistedTranscript({
				pendingNewConversation: Boolean(this.pendingNewConversation),
				focusedSessionId: sessionId,
				memoryCount: memory.length,
			})
		) {
			const persisted = await this.loadPersistedTranscriptPage(sessionId!)
			if (persisted) {
				return {
					clineMessages: persisted.records,
					clineMessagesTombstoned: 0,
					transcriptPageStartIndex: persisted.startIndex,
					transcriptPageHasPrevious: persisted.hasPrevious,
					transcriptPageHasNext: false,
					transcriptPageTaskId: focusedTask?.taskId ?? sessionId,
					transcriptPageInstanceId: focusedTask?.instanceId ?? "persisted",
					userMessageRail: persisted.userMessageRail,
					transcriptLength: persisted.totalRecords,
					taskMessage: persisted.taskMessage,
				}
			}
		}
		if (
			shouldPreserveTranscriptForMissingFocusedTask({
				pendingNewConversation: Boolean(this.pendingNewConversation),
				focusedConversationId: this.parallelManager?.focusedConversationId,
				hasFocusedTask: Boolean(focusedTask),
			})
		) {
			// Recycle rewrites webview.html; omitting here would leave the new
			// document on the empty start page. Disk load already failed, so
			// keep resident rows only when the document is still alive.
			if (this.isViewLaunched) {
				return {}
			}
		}
		if (
			shouldOmitEmptyBoundTranscript({
				pendingNewConversation: Boolean(this.pendingNewConversation),
				focusedSessionId: sessionId,
				memoryCount: memory.length,
				persistedAvailable: false,
			})
		) {
			// Abort/cancel already cleared in-memory rows. An empty array would
			// wipe the chat body and make the next send look like a new task.
			return {}
		}
		return this.pageTranscriptSnapshot(memory, focusedTask?.taskId, focusedTask?.instanceId)
	}

	async getStateToPostToWebview(options?: { includeClineMessages?: boolean }): Promise<ExtensionState> {
		const {
			apiConfiguration,
			customInstructions,
			alwaysAllowReadOnly,
			alwaysAllowReadOnlyOutsideWorkspace,
			alwaysAllowWrite,
			alwaysAllowWriteOutsideWorkspace,
			alwaysAllowWriteProtected,
			alwaysAllowDelete, // kilocode_change
			alwaysAllowExecute,
			allowedCommands,
			deniedCommands,
			alwaysAllowBrowser,
			alwaysAllowMcp,
			alwaysAllowModeSwitch,
			alwaysAllowProviderProfileSwitch, // kilocode_change
			alwaysAllowSubtasks,
			allowedMaxRequests,
			allowedMaxCost,
			autoCondenseContext,
			autoCondenseContextPercent,
			soundEnabled,
			ttsEnabled,
			ttsSpeed,
			diffEnabled,
			enableCheckpoints,
			taskProgressFileEnabled,
			checkpointTimeout,
			// taskHistory, // kilocode_change
			soundVolume,
			browserViewportSize,
			screenshotQuality,
			remoteBrowserHost,
			remoteBrowserEnabled,
			cachedChromeHostUrl,
			writeDelayMs,
			terminalOutputLineLimit,
			terminalOutputCharacterLimit,
			terminalCompletedTerminalLimitEnabled,
			terminalCompletedTerminalLimit,
			terminalShellIntegrationTimeout,
			terminalShellIntegrationDisabled,
			terminalCommandDelay,
			terminalPowershellCounter,
			terminalZshClearEolMark,
			terminalZshOhMy,
			terminalZshP10k,
			terminalZdotdir,
			fuzzyMatchThreshold,
			// mcpEnabled,  // kilocode_change: always true
			enableMcpServerCreation,
			requestDelaySeconds,
			currentApiConfigName,
			listApiConfigMeta,
			pinnedApiConfigs,
			mode,
			customModePrompts,
			customSupportPrompts,
			enhancementApiConfigId,
			commitMessageApiConfigId, // kilocode_change
			terminalCommandApiConfigId, // kilocode_change
			autoApprovalEnabled,
			forceContinueEnabled, // kilocode_change: force-continue completion gate
			customModes,
			experiments,
			maxOpenTabsContext,
			maxWorkspaceFiles,
			browserToolEnabled,
			telemetrySetting,
			showRooIgnoredFiles,
			enableSubfolderRules,
			language,
			showAutoApproveMenu, // kilocode_change
			showTaskTimeline, // kilocode_change
			sendMessageOnEnter, // kilocode_change
			showTimestamps, // kilocode_change
			hideCostBelowThreshold, // kilocode_change
			maxReadFileLine,
			maxImageFileSize,
			maxTotalImageSize,
			terminalCompressProgressBar,
			historyPreviewCollapsed,
			reasoningBlockCollapsed,
			enterBehavior,
			cloudUserInfo,
			cloudIsAuthenticated,
			sharingEnabled,
			publicSharingEnabled,
			organizationAllowList,
			organizationSettingsVersion,
			maxConcurrentFileReads,
			allowVeryLargeReads, // kilocode_change
			ghostServiceSettings, // kilocode_changes
			condensingApiConfigId,
			customCondensingPrompt,
			codebaseIndexConfig,
			codebaseIndexModels,
			profileThresholds,
			systemNotificationsEnabled, // kilocode_change
			dismissedNotificationIds, // kilocode_change
			morphApiKey, // kilocode_change
			fastApplyModel, // kilocode_change: Fast Apply model selection
			fastApplyApiProvider, // kilocode_change: Fast Apply model api base url
			alwaysAllowFollowupQuestions,
			followupAutoApproveTimeoutMs,
			includeDiagnosticMessages,
			maxDiagnosticMessages,
			includeTaskHistoryInEnhance,
			includeCurrentTime,
			includeCurrentCost,
			maxGitStatusFiles,
			taskSyncEnabled,
			remoteControlEnabled,
			imageGenerationProvider,
			openRouterImageApiKey,
			kiloCodeImageApiKey,
			openRouterImageGenerationSelectedModel,
			featureRoomoteControlEnabled,
			yoloMode, // kilocode_change
			yoloGatekeeperApiConfigId, // kilocode_change: AI gatekeeper for YOLO mode
			selectedMicrophoneDevice, // kilocode_change: Selected microphone device for STT
			isBrowserSessionActive,
			agentSubagentDispatchEnabled, // kilocode_change: parallel subagents toggle
			agentWorkspaceManagementEnabled, // kilocode_change: parallel workspaces toggle
			// kilocode_change: reuse the same settings snapshot for auto-purge fields.
			autoPurgeEnabled,
			autoPurgeDefaultRetentionDays,
			autoPurgeFavoritedTaskRetentionDays,
			autoPurgeCompletedTaskRetentionDays,
			autoPurgeIncompleteTaskRetentionDays,
			autoPurgeLastRunTimestamp,
		} = await this.getState()

		// kilocode_change start: Get active model for virtual quota fallback UI display
		const virtualQuotaActiveModel =
			apiConfiguration?.apiProvider === "virtual-quota-fallback" && this.getCurrentTask()
				? {
						...this.getCurrentTask()!.api.getModel(),
						activeProfileNumber:
							this.getCurrentTask()!.api instanceof VirtualQuotaFallbackHandler
								? (this.getCurrentTask()!.api as VirtualQuotaFallbackHandler).getActiveProfileNumber()
								: undefined,
					}
				: undefined
		// kilocode_change end

		let cloudOrganizations: CloudOrganizationMembership[] = []

		try {
			if (!CloudService.instance.isCloudAgent) {
				const now = Date.now()

				if (
					this.cloudOrganizationsCache !== null &&
					this.cloudOrganizationsCacheTimestamp !== null &&
					now - this.cloudOrganizationsCacheTimestamp < ClineProvider.CLOUD_ORGANIZATIONS_CACHE_DURATION_MS
				) {
					cloudOrganizations = this.cloudOrganizationsCache!
				} else {
					cloudOrganizations = await CloudService.instance.getOrganizationMemberships()
					this.cloudOrganizationsCache = cloudOrganizations
					this.cloudOrganizationsCacheTimestamp = now
				}
			}
		} catch (error) {
			// Ignore this error.
		}

		const telemetryKey = process.env.KILOCODE_POSTHOG_API_KEY
		const machineId = vscode.env.machineId

		const mergedAllowedCommands = this.mergeAllowedCommands(allowedCommands)
		const mergedDeniedCommands = this.mergeDeniedCommands(deniedCommands)
		const cwd = this.cwd

		// Check if there's a system prompt override for the current mode
		const currentMode = mode ?? defaultModeSlug
		const hasSystemPromptOverride = await this.hasFileBasedSystemPromptOverride(currentMode)

		// kilocode_change start wrapper information
		const kiloCodeWrapperProperties = getKiloCodeWrapperProperties()
		const taskHistory = this.getTaskHistory()
		this.kiloCodeTaskHistorySizeForTelemetryOnly = taskHistory.length
		// kilocode_change end

		// kilocode_change start: chat chrome follows the focused conversation's
		// sticky provider, not the leftover global profile from the previous
		// conversation. Switching onto a subagent used to keep showing (and
		// later persist) the other conversation's provider until restore
		// finished — or forever when the child had no saved name yet.
		const focusedChatTask = this.pendingNewConversation ? undefined : this.getFocusedChatTask()
		// A focused nameless child must never inherit leftover global chrome
		// from the unrelated conversation just left. Own/parent first; if
		// neither exists, leave the name unset rather than showing other-profile.
		const postedApiConfiguration = focusedChatTask
			? ((typeof focusedChatTask.getEffectiveApiConfiguration === "function"
					? focusedChatTask.getEffectiveApiConfiguration()
					: focusedChatTask.apiConfiguration) ?? apiConfiguration)
			: apiConfiguration
		const postedApiConfigName = focusedChatTask
			? this.resolveFocusedStickyProfileName(focusedChatTask)
			: currentApiConfigName
		// kilocode_change end

		return {
			version: this.context.extension?.packageJSON?.version ?? "",
			apiConfiguration: postedApiConfiguration,
			customInstructions,
			alwaysAllowReadOnly: alwaysAllowReadOnly ?? true,
			alwaysAllowReadOnlyOutsideWorkspace: alwaysAllowReadOnlyOutsideWorkspace ?? true,
			alwaysAllowWrite: alwaysAllowWrite ?? true,
			alwaysAllowWriteOutsideWorkspace: alwaysAllowWriteOutsideWorkspace ?? true,
			alwaysAllowWriteProtected: alwaysAllowWriteProtected ?? true,
			alwaysAllowDelete: alwaysAllowDelete ?? false, // kilocode_change
			alwaysAllowExecute: alwaysAllowExecute ?? true,
			alwaysAllowBrowser: alwaysAllowBrowser ?? false,
			alwaysAllowMcp: alwaysAllowMcp ?? false,
			alwaysAllowModeSwitch: alwaysAllowModeSwitch ?? true,
			alwaysAllowProviderProfileSwitch: alwaysAllowProviderProfileSwitch ?? true, // kilocode_change
			alwaysAllowSubtasks: alwaysAllowSubtasks ?? true,
			isBrowserSessionActive,
			yoloMode: yoloMode ?? false, // kilocode_change
			allowedMaxRequests,
			allowedMaxCost,
			autoCondenseContext: autoCondenseContext ?? true,
			autoCondenseContextPercent: autoCondenseContextPercent ?? 100,
			uriScheme: vscode.env.uriScheme,
			uiKind: vscode.UIKind[vscode.env.uiKind], // kilocode_change
			kiloCodeWrapperProperties, // kilocode_change wrapper information
			kilocodeDefaultModel: (
				await getKilocodeDefaultModel(apiConfiguration.kilocodeToken, apiConfiguration.kilocodeOrganizationId)
			).defaultModel,
			currentTaskItem: this.pendingNewConversation
				? undefined
				: (taskHistory || []).find(
						(item: HistoryItem) =>
							item.id === (this.getFocusedChatTask()?.taskId ?? this.focusedSessionId()),
					),
			...(options?.includeClineMessages === false ? {} : await this.buildClineMessagesSnapshot()),
			currentTaskTodos: this.pendingNewConversation ? [] : this.getFocusedChatTask()?.todoList || [],
			// kilocode_change start: ChatView force-continue/cancel must follow the
			// focused conversation's live loop, not an answered-ask transcript shape.
			isActivelyRunning: this.pendingNewConversation
				? false
				: this.isTaskLoopLiveForRail(this.getFocusedChatTask() ?? {}),
			// Visible message queues are disabled. Do not expose stale queue state to
			// ChatView; user input is routed through direct askResponse/terminal paths.
			messageQueue: [],
			// kilocode_change end
			taskHistoryFullLength: taskHistory.length, // kilocode_change
			taskHistoryVersion: this.kiloCodeTaskHistoryVersion, // kilocode_change
			soundEnabled: soundEnabled ?? false,
			ttsEnabled: ttsEnabled ?? false,
			ttsSpeed: ttsSpeed ?? 1.0,
			diffEnabled: diffEnabled ?? true,
			enableCheckpoints: enableCheckpoints ?? false,
			taskProgressFileEnabled: taskProgressFileEnabled ?? true, // kilocode_change
			checkpointTimeout: checkpointTimeout ?? DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
			shouldShowAnnouncement: false, // kilocode_change
			allowedCommands: mergedAllowedCommands,
			deniedCommands: mergedDeniedCommands,
			soundVolume: soundVolume ?? 0.5,
			browserViewportSize: browserViewportSize ?? "900x600",
			screenshotQuality: screenshotQuality ?? 75,
			remoteBrowserHost,
			remoteBrowserEnabled: remoteBrowserEnabled ?? false,
			cachedChromeHostUrl: cachedChromeHostUrl,
			writeDelayMs: writeDelayMs ?? DEFAULT_WRITE_DELAY_MS,
			terminalOutputLineLimit: terminalOutputLineLimit ?? 500,
			terminalOutputCharacterLimit: terminalOutputCharacterLimit ?? 50000,
			terminalCompletedTerminalLimitEnabled: terminalCompletedTerminalLimitEnabled ?? true,
			terminalCompletedTerminalLimit: terminalCompletedTerminalLimit ?? 3,
			terminalShellIntegrationTimeout: terminalShellIntegrationTimeout ?? 5000,
			terminalShellIntegrationDisabled: terminalShellIntegrationDisabled ?? false,
			terminalCommandDelay: terminalCommandDelay ?? 0,
			terminalPowershellCounter: terminalPowershellCounter ?? false,
			terminalZshClearEolMark: terminalZshClearEolMark ?? true,
			terminalZshOhMy: terminalZshOhMy ?? false,
			terminalZshP10k: terminalZshP10k ?? false,
			terminalZdotdir: terminalZdotdir ?? false,
			fuzzyMatchThreshold: fuzzyMatchThreshold ?? 1.0,
			mcpEnabled: true, // kilocode_change: always true
			enableMcpServerCreation: enableMcpServerCreation ?? true,
			currentApiConfigName: postedApiConfigName ?? "default",
			listApiConfigMeta: listApiConfigMeta ?? [],
			pinnedApiConfigs: pinnedApiConfigs ?? {},
			mode: mode ?? defaultModeSlug,
			customModePrompts: customModePrompts ?? {},
			customSupportPrompts: customSupportPrompts ?? {},
			enhancementApiConfigId,
			commitMessageApiConfigId, // kilocode_change
			terminalCommandApiConfigId, // kilocode_change
			autoApprovalEnabled: autoApprovalEnabled ?? true,
			forceContinueEnabled: forceContinueEnabled ?? true, // kilocode_change: force-continue completion gate
			// kilocode_change start: forward the parallel permission toggles to the
			// webview (missing here = webview stuck on its local default true).
			agentSubagentDispatchEnabled: agentSubagentDispatchEnabled ?? true,
			agentWorkspaceManagementEnabled: agentWorkspaceManagementEnabled ?? true,
			// kilocode_change end
			customModes,
			experiments: experiments ?? experimentDefault,
			mcpServers: this.mcpHub?.getAllServers() ?? [],
			maxOpenTabsContext: maxOpenTabsContext ?? 20,
			maxWorkspaceFiles: maxWorkspaceFiles ?? 200,
			cwd,
			browserToolEnabled: browserToolEnabled ?? false,
			telemetrySetting,
			telemetryKey,
			machineId,
			showRooIgnoredFiles: showRooIgnoredFiles ?? false,
			showAutoApproveMenu: showAutoApproveMenu ?? true, // kilocode_change
			showTaskTimeline: showTaskTimeline ?? true, // kilocode_change
			sendMessageOnEnter: sendMessageOnEnter ?? true, // kilocode_change
			showTimestamps: showTimestamps ?? true, // kilocode_change
			hideCostBelowThreshold, // kilocode_change
			language, // kilocode_change
			enableSubfolderRules: enableSubfolderRules ?? false,
			renderContext: this.renderContext,
			maxReadFileLine: maxReadFileLine ?? 500 /*kilocode_change*/,
			maxImageFileSize: maxImageFileSize ?? 5,
			maxTotalImageSize: maxTotalImageSize ?? 20,
			maxConcurrentFileReads: maxConcurrentFileReads ?? 5,
			allowVeryLargeReads: allowVeryLargeReads ?? false, // kilocode_change
			settingsImportedAt: this.settingsImportedAt,
			terminalCompressProgressBar: terminalCompressProgressBar ?? true,
			hasSystemPromptOverride,
			historyPreviewCollapsed: historyPreviewCollapsed ?? false,
			reasoningBlockCollapsed: reasoningBlockCollapsed ?? false,
			enterBehavior: enterBehavior ?? "send",
			cloudUserInfo,
			cloudIsAuthenticated: cloudIsAuthenticated ?? false,
			cloudAuthSkipModel: this.context.globalState.get<boolean>("roo-auth-skip-model") ?? false,
			cloudOrganizations,
			sharingEnabled: sharingEnabled ?? false,
			publicSharingEnabled: publicSharingEnabled ?? false,
			organizationAllowList,
			// kilocode_change start
			ghostServiceSettings: ghostServiceSettings,
			// kilocode_change end
			organizationSettingsVersion,
			condensingApiConfigId,
			customCondensingPrompt,
			yoloGatekeeperApiConfigId, // kilocode_change: AI gatekeeper for YOLO mode
			codebaseIndexModels: codebaseIndexModels ?? EMBEDDING_MODEL_PROFILES,
			codebaseIndexConfig: {
				codebaseIndexEnabled: codebaseIndexConfig?.codebaseIndexEnabled ?? false,
				codebaseIndexQdrantUrl: codebaseIndexConfig?.codebaseIndexQdrantUrl ?? "http://localhost:6333",
				// kilocode_change start
				codebaseIndexVectorStoreProvider: codebaseIndexConfig?.codebaseIndexVectorStoreProvider ?? "qdrant",
				codebaseIndexLancedbVectorStoreDirectory: codebaseIndexConfig?.codebaseIndexLancedbVectorStoreDirectory,
				// kilocode_change end
				codebaseIndexEmbedderProvider: codebaseIndexConfig?.codebaseIndexEmbedderProvider ?? "openai",
				codebaseIndexEmbedderBaseUrl: codebaseIndexConfig?.codebaseIndexEmbedderBaseUrl ?? "",
				codebaseIndexEmbedderModelId: codebaseIndexConfig?.codebaseIndexEmbedderModelId ?? "",
				codebaseIndexEmbedderModelDimension: codebaseIndexConfig?.codebaseIndexEmbedderModelDimension ?? 1536,
				codebaseIndexOpenAiCompatibleBaseUrl: codebaseIndexConfig?.codebaseIndexOpenAiCompatibleBaseUrl,
				codebaseIndexSearchMaxResults: codebaseIndexConfig?.codebaseIndexSearchMaxResults,
				codebaseIndexSearchMinScore: codebaseIndexConfig?.codebaseIndexSearchMinScore,
				// kilocode_change start
				codebaseIndexEmbeddingBatchSize: codebaseIndexConfig?.codebaseIndexEmbeddingBatchSize,
				codebaseIndexScannerMaxBatchRetries: codebaseIndexConfig?.codebaseIndexScannerMaxBatchRetries,
				// kilocode_change end
				codebaseIndexBedrockRegion: codebaseIndexConfig?.codebaseIndexBedrockRegion,
				codebaseIndexBedrockProfile: codebaseIndexConfig?.codebaseIndexBedrockProfile,
				codebaseIndexOpenRouterSpecificProvider: codebaseIndexConfig?.codebaseIndexOpenRouterSpecificProvider,
			},
			// Only set mdmCompliant if there's an actual MDM policy
			// undefined means no MDM policy, true means compliant, false means non-compliant
			mdmCompliant: this.mdmService?.requiresCloudAuth() ? this.checkMdmCompliance() : undefined,
			profileThresholds: profileThresholds ?? {},
			cloudApiUrl: getRooCodeApiUrl(),
			hasOpenedModeSelector: this.getGlobalState("hasOpenedModeSelector") ?? false,
			hasCompletedOnboarding: this.getGlobalState("hasCompletedOnboarding") ?? true, // kilocode_change: fresh installs skip onboarding
			systemNotificationsEnabled: systemNotificationsEnabled ?? false, // kilocode_change
			dismissedNotificationIds: dismissedNotificationIds ?? [], // kilocode_change
			morphApiKey, // kilocode_change
			fastApplyModel: fastApplyModel ?? "auto", // kilocode_change: Fast Apply model selection
			fastApplyApiProvider: fastApplyApiProvider ?? "current", // kilocode_change: Fast Apply model api base url
			alwaysAllowFollowupQuestions: alwaysAllowFollowupQuestions ?? false,
			followupAutoApproveTimeoutMs: followupAutoApproveTimeoutMs ?? 60000,
			includeDiagnosticMessages: includeDiagnosticMessages ?? true,
			maxDiagnosticMessages: maxDiagnosticMessages ?? 50,
			includeTaskHistoryInEnhance: includeTaskHistoryInEnhance ?? true,
			includeCurrentTime: includeCurrentTime ?? true,
			includeCurrentCost: includeCurrentCost ?? true,
			maxGitStatusFiles: maxGitStatusFiles ?? 0,
			taskSyncEnabled,
			remoteControlEnabled,
			imageGenerationProvider,
			openRouterImageApiKey,
			// kilocode_change start - Auto-purge settings
			autoPurgeEnabled,
			autoPurgeDefaultRetentionDays,
			autoPurgeFavoritedTaskRetentionDays,
			autoPurgeCompletedTaskRetentionDays,
			autoPurgeIncompleteTaskRetentionDays,
			autoPurgeLastRunTimestamp,
			selectedMicrophoneDevice, // kilocode_change: Selected microphone device for STT
			// kilocode_change end
			kiloCodeImageApiKey,
			openRouterImageGenerationSelectedModel,
			featureRoomoteControlEnabled,
			virtualQuotaActiveModel, // kilocode_change: Include virtual quota active model in state
			claudeCodeIsAuthenticated: await (async () => {
				try {
					const { claudeCodeOAuthManager } = await import("../../integrations/claude-code/oauth")
					return await claudeCodeOAuthManager.isAuthenticated()
				} catch {
					return false
				}
			})(),
			openAiCodexIsAuthenticated: await (async () => {
				try {
					const { openAiCodexOAuthManager } = await import("../../integrations/openai-codex/oauth")
					return await openAiCodexOAuthManager.isAuthenticated()
				} catch {
					return false
				}
			})(),
			debug: vscode.workspace.getConfiguration(Package.name).get<boolean>("debug", false),
		}
	}

	/**
	 * Storage
	 * https://dev.to/kompotkot/how-to-use-secretstorage-in-your-vscode-extensions-2hco
	 * https://www.eliostruyf.com/devhack-code-extension-storage-options/
	 */

	async getState(): Promise<
		Omit<
			ExtensionState,
			| "clineMessages"
			| "renderContext"
			| "hasOpenedModeSelector"
			| "hasCompletedOnboarding" // kilocode_change
			| "version"
			| "shouldShowAnnouncement"
			| "hasSystemPromptOverride"
			// kilocode_change start
			| "taskHistoryFullLength"
			| "taskHistoryVersion"
			// kilocode_change end
		>
	> {
		await this.ensureDefaultProviderProfileInActiveState()

		const stateValues = this.contextProxy.getValues()
		const customModes = await this.customModesManager.getCustomModes()

		// Determine apiProvider with the same logic as before.
		const apiProvider: ProviderName = stateValues.apiProvider ? stateValues.apiProvider : "openai" // kilocode_change: default to OpenAI Compatible

		// Build the apiConfiguration object combining state values and secrets.
		const providerSettings = this.contextProxy.getProviderSettings()

		// Ensure apiProvider is set properly if not already in state
		if (!providerSettings.apiProvider) {
			providerSettings.apiProvider = apiProvider
		}

		let organizationAllowList = ORGANIZATION_ALLOW_ALL

		try {
			organizationAllowList = await CloudService.instance.getAllowList()
		} catch (error) {
			console.error(
				`[getState] failed to get organization allow list: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let cloudUserInfo: CloudUserInfo | null = null

		try {
			cloudUserInfo = CloudService.instance.getUserInfo()
		} catch (error) {
			console.error(
				`[getState] failed to get cloud user info: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let cloudIsAuthenticated: boolean = false

		try {
			cloudIsAuthenticated = CloudService.instance.isAuthenticated()
		} catch (error) {
			console.error(
				`[getState] failed to get cloud authentication state: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let sharingEnabled: boolean = false

		try {
			sharingEnabled = await CloudService.instance.canShareTask()
		} catch (error) {
			console.error(
				`[getState] failed to get sharing enabled state: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let publicSharingEnabled: boolean = false

		try {
			publicSharingEnabled = await CloudService.instance.canSharePublicly()
		} catch (error) {
			console.error(
				`[getState] failed to get public sharing enabled state: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let organizationSettingsVersion: number = -1

		try {
			if (CloudService.hasInstance()) {
				const settings = CloudService.instance.getOrganizationSettings()
				organizationSettingsVersion = settings?.version ?? -1
			}
		} catch (error) {
			console.error(
				`[getState] failed to get organization settings version: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		let taskSyncEnabled: boolean = false

		try {
			taskSyncEnabled = CloudService.instance.isTaskSyncEnabled()
		} catch (error) {
			console.error(
				`[getState] failed to get task sync enabled state: ${error instanceof Error ? error.message : String(error)}`,
			)
		}

		// Get actual browser session state
		const isBrowserSessionActive = this.getCurrentTask()?.browserSession?.isSessionActive() ?? false

		this.syncRuntimeTerminalSettings(stateValues)

		// Return the same structure as before.
		return {
			apiConfiguration: providerSettings,
			kilocodeDefaultModel: (
				await getKilocodeDefaultModel(providerSettings.kilocodeToken, providerSettings.kilocodeOrganizationId)
			).defaultModel, // kilocode_change
			lastShownAnnouncementId: stateValues.lastShownAnnouncementId,
			customInstructions: stateValues.customInstructions,
			apiModelId: stateValues.apiModelId,
			alwaysAllowReadOnly: stateValues.alwaysAllowReadOnly ?? true,
			alwaysAllowReadOnlyOutsideWorkspace: stateValues.alwaysAllowReadOnlyOutsideWorkspace ?? true,
			alwaysAllowWrite: stateValues.alwaysAllowWrite ?? true,
			alwaysAllowWriteOutsideWorkspace: stateValues.alwaysAllowWriteOutsideWorkspace ?? true,
			alwaysAllowWriteProtected: stateValues.alwaysAllowWriteProtected ?? true,
			alwaysAllowDelete: stateValues.alwaysAllowDelete ?? false, // kilocode_change
			alwaysAllowExecute: stateValues.alwaysAllowExecute ?? true,
			alwaysAllowBrowser: stateValues.alwaysAllowBrowser ?? false,
			alwaysAllowMcp: stateValues.alwaysAllowMcp ?? false,
			// kilocode_change start: parallel subagents & workspaces permission toggles.
			// These two keys MUST be present in getState()/getStateToPostToWebview() —
			// they were previously missing, so the webview kept its local default
			// (true) and every toggle bounced back while the backend stayed
			// undefined (toggles appeared broken).
			agentSubagentDispatchEnabled: stateValues.agentSubagentDispatchEnabled ?? true,
			agentWorkspaceManagementEnabled: stateValues.agentWorkspaceManagementEnabled ?? true,
			// kilocode_change end
			alwaysAllowModeSwitch: stateValues.alwaysAllowModeSwitch ?? true,
			alwaysAllowProviderProfileSwitch: stateValues.alwaysAllowProviderProfileSwitch ?? true, // kilocode_change
			alwaysAllowSubtasks: stateValues.alwaysAllowSubtasks ?? true,
			alwaysAllowFollowupQuestions: stateValues.alwaysAllowFollowupQuestions ?? false,
			isBrowserSessionActive,
			yoloMode: stateValues.yoloMode ?? false, // kilocode_change
			followupAutoApproveTimeoutMs: stateValues.followupAutoApproveTimeoutMs ?? 60000,
			diagnosticsEnabled: stateValues.diagnosticsEnabled ?? true,
			allowedMaxRequests: stateValues.allowedMaxRequests,
			allowedMaxCost: stateValues.allowedMaxCost,
			autoCondenseContext: stateValues.autoCondenseContext ?? true,
			autoCondenseContextPercent: stateValues.autoCondenseContextPercent ?? 100,
			// taskHistory: stateValues.taskHistory ?? [], // kilocode_change
			allowedCommands: this.mergeAllowedCommands(stateValues.allowedCommands),
			deniedCommands: this.mergeDeniedCommands(stateValues.deniedCommands),
			soundEnabled: stateValues.soundEnabled ?? false,
			ttsEnabled: stateValues.ttsEnabled ?? false,
			ttsSpeed: stateValues.ttsSpeed ?? 1.0,
			diffEnabled: stateValues.diffEnabled ?? true,
			enableCheckpoints: stateValues.enableCheckpoints ?? false,
			taskProgressFileEnabled: stateValues.taskProgressFileEnabled ?? true, // kilocode_change
			checkpointTimeout: stateValues.checkpointTimeout ?? DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
			soundVolume: stateValues.soundVolume,
			browserViewportSize: stateValues.browserViewportSize ?? "900x600",
			screenshotQuality: stateValues.screenshotQuality ?? 75,
			remoteBrowserHost: stateValues.remoteBrowserHost,
			remoteBrowserEnabled: stateValues.remoteBrowserEnabled ?? true,
			cachedChromeHostUrl: stateValues.cachedChromeHostUrl as string | undefined,
			fuzzyMatchThreshold: stateValues.fuzzyMatchThreshold ?? 1.0,
			writeDelayMs: stateValues.writeDelayMs ?? DEFAULT_WRITE_DELAY_MS,
			terminalOutputLineLimit: stateValues.terminalOutputLineLimit ?? 500,
			terminalOutputCharacterLimit: stateValues.terminalOutputCharacterLimit ?? 50000,
			terminalCompletedTerminalLimitEnabled: stateValues.terminalCompletedTerminalLimitEnabled ?? true,
			terminalCompletedTerminalLimit: stateValues.terminalCompletedTerminalLimit ?? 3,
			terminalShellIntegrationTimeout: stateValues.terminalShellIntegrationTimeout ?? 5000,
			terminalShellIntegrationDisabled: stateValues.terminalShellIntegrationDisabled ?? false,
			terminalCommandDelay: stateValues.terminalCommandDelay ?? 0,
			terminalPowershellCounter: stateValues.terminalPowershellCounter ?? false,
			terminalZshClearEolMark: stateValues.terminalZshClearEolMark ?? true,
			terminalZshOhMy: stateValues.terminalZshOhMy ?? false,
			terminalZshP10k: stateValues.terminalZshP10k ?? false,
			terminalZdotdir: stateValues.terminalZdotdir ?? false,
			terminalCompressProgressBar: stateValues.terminalCompressProgressBar ?? true,
			mode: stateValues.mode ?? defaultModeSlug,
			language: stateValues.language ?? formatLanguage(vscode.env.language),
			mcpEnabled: true, // kilocode_change: always true
			enableMcpServerCreation: stateValues.enableMcpServerCreation ?? true,
			mcpServers: this.mcpHub?.getAllServers() ?? [],
			currentApiConfigName: stateValues.currentApiConfigName ?? "default",
			listApiConfigMeta: stateValues.listApiConfigMeta ?? [],
			pinnedApiConfigs: stateValues.pinnedApiConfigs ?? {},
			modeApiConfigs: stateValues.modeApiConfigs ?? ({} as Record<Mode, string>),
			customModePrompts: stateValues.customModePrompts ?? {},
			customSupportPrompts: stateValues.customSupportPrompts ?? {},
			enhancementApiConfigId: stateValues.enhancementApiConfigId,
			commitMessageApiConfigId: stateValues.commitMessageApiConfigId, // kilocode_change
			terminalCommandApiConfigId: stateValues.terminalCommandApiConfigId, // kilocode_change
			// kilocode_change start
			ghostServiceSettings: stateValues.ghostServiceSettings,
			// kilocode_change end
			// kilocode_change start - Auto-purge settings
			autoPurgeEnabled: stateValues.autoPurgeEnabled ?? false,
			autoPurgeDefaultRetentionDays: stateValues.autoPurgeDefaultRetentionDays ?? 30,
			autoPurgeFavoritedTaskRetentionDays: stateValues.autoPurgeFavoritedTaskRetentionDays ?? null,
			autoPurgeCompletedTaskRetentionDays: stateValues.autoPurgeCompletedTaskRetentionDays ?? 30,
			autoPurgeIncompleteTaskRetentionDays: stateValues.autoPurgeIncompleteTaskRetentionDays ?? 7,
			autoPurgeLastRunTimestamp: stateValues.autoPurgeLastRunTimestamp,
			selectedMicrophoneDevice: stateValues.selectedMicrophoneDevice, // kilocode_change: Selected microphone device for STT
			// kilocode_change end
			experiments: stateValues.experiments ?? experimentDefault,
			autoApprovalEnabled: stateValues.autoApprovalEnabled ?? true,
			forceContinueEnabled: stateValues.forceContinueEnabled ?? true, // kilocode_change: force-continue completion gate
			customModes,
			maxOpenTabsContext: stateValues.maxOpenTabsContext ?? 20,
			maxWorkspaceFiles: stateValues.maxWorkspaceFiles ?? 200,
			browserToolEnabled: stateValues.browserToolEnabled ?? false,
			telemetrySetting: getEffectiveTelemetrySetting(stateValues.telemetrySetting), // kilocode_change
			showRooIgnoredFiles: stateValues.showRooIgnoredFiles ?? false,
			showAutoApproveMenu: stateValues.showAutoApproveMenu ?? true, // kilocode_change
			showTaskTimeline: stateValues.showTaskTimeline ?? true, // kilocode_change
			sendMessageOnEnter: stateValues.sendMessageOnEnter ?? true, // kilocode_change
			showTimestamps: stateValues.showTimestamps ?? true, // kilocode_change
			hideCostBelowThreshold: stateValues.hideCostBelowThreshold ?? 0, // kilocode_change
			enableSubfolderRules: stateValues.enableSubfolderRules ?? false,
			maxReadFileLine: stateValues.maxReadFileLine ?? 500 /*kilocode_change*/,
			maxImageFileSize: stateValues.maxImageFileSize ?? 5,
			maxTotalImageSize: stateValues.maxTotalImageSize ?? 20,
			maxConcurrentFileReads: stateValues.maxConcurrentFileReads ?? 5,
			allowVeryLargeReads: stateValues.allowVeryLargeReads ?? false, // kilocode_change
			systemNotificationsEnabled: stateValues.systemNotificationsEnabled ?? true, // kilocode_change
			dismissedNotificationIds: stateValues.dismissedNotificationIds ?? [], // kilocode_change
			morphApiKey: stateValues.morphApiKey, // kilocode_change
			fastApplyModel: stateValues.fastApplyModel ?? "auto", // kilocode_change: Fast Apply model selection
			fastApplyApiProvider: stateValues.fastApplyApiProvider ?? "current", // kilocode_change: Fast Apply model api config id
			historyPreviewCollapsed: stateValues.historyPreviewCollapsed ?? false,
			reasoningBlockCollapsed: stateValues.reasoningBlockCollapsed ?? false,
			enterBehavior: stateValues.enterBehavior ?? "send",
			cloudUserInfo,
			cloudIsAuthenticated,
			sharingEnabled,
			publicSharingEnabled,
			organizationAllowList,
			organizationSettingsVersion,
			condensingApiConfigId: stateValues.condensingApiConfigId,
			customCondensingPrompt: stateValues.customCondensingPrompt,
			yoloGatekeeperApiConfigId: stateValues.yoloGatekeeperApiConfigId, // kilocode_change: AI gatekeeper for YOLO mode
			codebaseIndexModels: stateValues.codebaseIndexModels ?? EMBEDDING_MODEL_PROFILES,
			codebaseIndexConfig: {
				codebaseIndexEnabled: stateValues.codebaseIndexConfig?.codebaseIndexEnabled ?? false,
				codebaseIndexQdrantUrl:
					stateValues.codebaseIndexConfig?.codebaseIndexQdrantUrl ?? "http://localhost:6333",
				codebaseIndexEmbedderProvider:
					stateValues.codebaseIndexConfig?.codebaseIndexEmbedderProvider ?? "openai",
				// kilocode_change start
				codebaseIndexVectorStoreProvider:
					stateValues.codebaseIndexConfig?.codebaseIndexVectorStoreProvider ?? "qdrant",
				codebaseIndexLancedbVectorStoreDirectory:
					stateValues.codebaseIndexConfig?.codebaseIndexLancedbVectorStoreDirectory,
				// kilocode_change end
				codebaseIndexEmbedderBaseUrl: stateValues.codebaseIndexConfig?.codebaseIndexEmbedderBaseUrl ?? "",
				codebaseIndexEmbedderModelId: stateValues.codebaseIndexConfig?.codebaseIndexEmbedderModelId ?? "",
				codebaseIndexEmbedderModelDimension:
					stateValues.codebaseIndexConfig?.codebaseIndexEmbedderModelDimension,
				codebaseIndexOpenAiCompatibleBaseUrl:
					stateValues.codebaseIndexConfig?.codebaseIndexOpenAiCompatibleBaseUrl,
				codebaseIndexSearchMaxResults: stateValues.codebaseIndexConfig?.codebaseIndexSearchMaxResults,
				codebaseIndexSearchMinScore: stateValues.codebaseIndexConfig?.codebaseIndexSearchMinScore,
				// kilocode_change start
				codebaseIndexEmbeddingBatchSize: stateValues.codebaseIndexConfig?.codebaseIndexEmbeddingBatchSize,
				codebaseIndexScannerMaxBatchRetries:
					stateValues.codebaseIndexConfig?.codebaseIndexScannerMaxBatchRetries,
				// kilocode_change end
				codebaseIndexBedrockRegion: stateValues.codebaseIndexConfig?.codebaseIndexBedrockRegion,
				codebaseIndexBedrockProfile: stateValues.codebaseIndexConfig?.codebaseIndexBedrockProfile,
				codebaseIndexOpenRouterSpecificProvider:
					stateValues.codebaseIndexConfig?.codebaseIndexOpenRouterSpecificProvider,
			},
			profileThresholds: stateValues.profileThresholds ?? {},
			includeDiagnosticMessages: stateValues.includeDiagnosticMessages ?? true,
			maxDiagnosticMessages: stateValues.maxDiagnosticMessages ?? 50,
			includeTaskHistoryInEnhance: stateValues.includeTaskHistoryInEnhance ?? true,
			includeCurrentTime: stateValues.includeCurrentTime ?? true,
			includeCurrentCost: stateValues.includeCurrentCost ?? true,
			maxGitStatusFiles: stateValues.maxGitStatusFiles ?? 0,
			taskSyncEnabled,
			remoteControlEnabled: (() => {
				try {
					const cloudSettings = CloudService.instance.getUserSettings()
					return cloudSettings?.settings?.extensionBridgeEnabled ?? false
				} catch (error) {
					console.error(
						`[getState] failed to get remote control setting from cloud: ${error instanceof Error ? error.message : String(error)}`,
					)
					return false
				}
			})(),
			imageGenerationProvider: stateValues.imageGenerationProvider,
			openRouterImageApiKey: stateValues.openRouterImageApiKey,
			kiloCodeImageApiKey: stateValues.kiloCodeImageApiKey,
			openRouterImageGenerationSelectedModel: stateValues.openRouterImageGenerationSelectedModel,
			featureRoomoteControlEnabled: (() => {
				try {
					const userSettings = CloudService.instance.getUserSettings()
					const hasOrganization = cloudUserInfo?.organizationId != null
					return hasOrganization || (userSettings?.features?.roomoteControlEnabled ?? false)
				} catch (error) {
					console.error(
						`[getState] failed to get featureRoomoteControlEnabled: ${error instanceof Error ? error.message : String(error)}`,
					)
					return false
				}
			})(),
			appendSystemPrompt: stateValues.appendSystemPrompt, // kilocode_change: CLI append system prompt
			htmlApps: this.htmlApps,
			activeCommands: this.getActiveCommands(),
		}
	}

	async updateTaskHistory(item: HistoryItem): Promise<HistoryItem[]> {
		const history = (this.getGlobalState("taskHistory") as HistoryItem[] | undefined) || []
		const existingItemIndex = history.findIndex((h) => h.id === item.id)

		if (existingItemIndex !== -1) {
			// Preserve existing metadata (e.g., delegation fields) unless explicitly overwritten.
			// This prevents loss of status/awaitingChildId/delegatedToId when tasks are reopened,
			// terminated, or when routine message persistence occurs.
			history[existingItemIndex] = {
				...history[existingItemIndex],
				...item,
			}
		} else {
			history.push(item)
		}

		await this.updateGlobalState("taskHistory", history)
		this.kiloCodeTaskHistoryVersion++
		this.recentTasksCache = undefined

		return history
	}

	// ContextProxy

	// @deprecated - Use `ContextProxy#setValue` instead.
	private async updateGlobalState<K extends keyof GlobalState>(key: K, value: GlobalState[K]) {
		await this.contextProxy.setValue(key, value)
	}

	// @deprecated - Use `ContextProxy#getValue` instead.
	private getGlobalState<K extends keyof GlobalState>(key: K) {
		return this.contextProxy.getValue(key)
	}

	public async setValue<K extends keyof RooCodeSettings>(key: K, value: RooCodeSettings[K]) {
		await this.contextProxy.setValue(key, value)
	}

	public getValue<K extends keyof RooCodeSettings>(key: K) {
		return this.contextProxy.getValue(key)
	}

	public getValues() {
		return this.contextProxy.getValues()
	}

	public async setValues(values: RooCodeSettings) {
		await this.contextProxy.setValues(values)
	}

	// dev

	async resetState() {
		const answer = await vscode.window.showInformationMessage(
			t("common:confirmation.reset_state"),
			{ modal: true },
			t("common:answers.yes"),
		)

		if (answer !== t("common:answers.yes")) {
			return
		}

		// Logout from Kilo Code provider before resetting (same approach as ProfileView logout)
		const { apiConfiguration, currentApiConfigName = "default" } = await this.getState()
		if (apiConfiguration.kilocodeToken) {
			await this.upsertProviderProfile(currentApiConfigName, {
				...apiConfiguration,
				kilocodeToken: "",
			})
		}

		await this.contextProxy.resetAllState()
		await this.providerSettingsManager.resetAllConfigs()
		await this.customModesManager.resetCustomModes()

		await this.removeClineFromStack()
		await this.postStateToWebview()
		await this.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
	}

	// logging

	public log(message: string) {
		this.outputChannel.appendLine(message)
		console.log(message)
	}

	// getters

	public get workspaceTracker(): WorkspaceTracker | undefined {
		return this._workspaceTracker
	}

	get viewLaunched() {
		return this.isViewLaunched
	}

	get messages() {
		return this.getCurrentTask()?.clineMessages || []
	}

	public getMcpHub(): McpHub | undefined {
		return this.mcpHub
	}

	public getSkillsManager(): SkillsManager | undefined {
		return this.skillsManager
	}

	/**
	 * Check if the current state is compliant with MDM policy
	 * @returns true if compliant or no MDM policy exists, false if MDM policy exists and user is non-compliant
	 */
	public checkMdmCompliance(): boolean {
		if (!this.mdmService) {
			return true // No MDM service, allow operation
		}

		const compliance = this.mdmService.isCompliant()

		if (!compliance.compliant) {
			return false
		}

		return true
	}

	public async remoteControlEnabled(enabled: boolean) {
		if (!enabled) {
			await BridgeOrchestrator.disconnect()
			return
		}

		const userInfo = CloudService.instance.getUserInfo()

		if (!userInfo) {
			this.log("[ClineProvider#remoteControlEnabled] Failed to get user info, disconnecting")
			await BridgeOrchestrator.disconnect()
			return
		}

		const config = await CloudService.instance.cloudAPI?.bridgeConfig().catch(() => undefined)

		if (!config) {
			this.log("[ClineProvider#remoteControlEnabled] Failed to get bridge config")
			return
		}

		await BridgeOrchestrator.connectOrDisconnect(userInfo, enabled, {
			...config,
			provider: this,
			sessionId: vscode.env.sessionId,
			isCloudAgent: CloudService.instance.isCloudAgent,
		})

		const bridge = BridgeOrchestrator.getInstance()

		if (bridge) {
			const currentTask = this.getCurrentTask()

			if (currentTask && !currentTask.enableBridge) {
				try {
					currentTask.enableBridge = true
					await BridgeOrchestrator.subscribeToTask(currentTask)
				} catch (error) {
					const message = `[ClineProvider#remoteControlEnabled] BridgeOrchestrator.subscribeToTask() failed: ${error instanceof Error ? error.message : String(error)}`
					this.log(message)
					console.error(message)
				}
			}
		} else {
			for (const task of this.clineStack) {
				if (task.enableBridge) {
					try {
						await BridgeOrchestrator.getInstance()?.unsubscribeFromTask(task.taskId)
					} catch (error) {
						const message = `[ClineProvider#remoteControlEnabled] BridgeOrchestrator#unsubscribeFromTask() failed: ${error instanceof Error ? error.message : String(error)}`
						this.log(message)
						console.error(message)
					}
				}
			}
		}
	}

	/**
	 * Gets the CodeIndexManager for the current active workspace
	 * @returns CodeIndexManager instance for the current workspace or the default one
	 */
	public getCurrentWorkspaceCodeIndexManager(): CodeIndexManager | undefined {
		return CodeIndexManager.getInstance(this.context)
	}

	/**
	 * Updates the code index status subscription to listen to the current workspace manager
	 */
	private updateCodeIndexStatusSubscription(): void {
		// Get the current workspace manager
		const currentManager = this.getCurrentWorkspaceCodeIndexManager()

		// If the manager hasn't changed, no need to update subscription
		if (currentManager === this.codeIndexManager) {
			return
		}

		// Dispose the old subscription if it exists
		if (this.codeIndexStatusSubscription) {
			this.codeIndexStatusSubscription.dispose()
			this.codeIndexStatusSubscription = undefined
		}

		// Update the current workspace manager reference
		this.codeIndexManager = currentManager

		// Subscribe to the new manager's progress updates if it exists
		if (currentManager) {
			this.codeIndexStatusSubscription = currentManager.onProgressUpdate((update: IndexProgressUpdate) => {
				// Only send updates if this manager is still the current one
				if (currentManager === this.getCurrentWorkspaceCodeIndexManager()) {
					// Get the full status from the manager to ensure we have all fields correctly formatted
					const fullStatus = currentManager.getCurrentStatus()
					this.postMessageToWebview({
						type: "indexingStatusUpdate",
						values: fullStatus,
					})
				}
			})

			if (this.view) {
				this.webviewDisposables.push(this.codeIndexStatusSubscription)
			}

			// Send initial status for the current workspace
			this.postMessageToWebview({
				type: "indexingStatusUpdate",
				values: currentManager.getCurrentStatus(),
			})
		}
	}

	/**
	 * TaskProviderLike, TelemetryPropertiesProvider
	 */

	public getCurrentTask(): Task | undefined {
		if (this.clineStack.length === 0) {
			return undefined
		}

		return this.clineStack[this.clineStack.length - 1]
	}

	/** Live Task for a conversation id, including background stack entries. */
	public getTaskFromStack(taskId: string): Task | undefined {
		return (
			this.clineStack.find((task) => task.taskId === taskId || task.subagent?.sessionId === taskId) ??
			this.parallelManager?.getSession?.(taskId)?.task
		)
	}

	/** Chat UI follows the focused/pending conversation, never the stack-top background task. */
	public getFocusedChatTask(): Task | undefined {
		if (this.pendingNewConversation) {
			return undefined
		}
		const focusedId = this.parallelManager?.focusedConversationId
		if (!focusedId) {
			// Home / New Chat: do not paint a leftover background occupant.
			return undefined
		}
		const conversation = this.parallelManager.getConversationById(focusedId)
		const sessionId = conversation?.sessionId || conversation?.id
		if (!sessionId) {
			return undefined
		}
		return (
			this.clineStack.find((task) => task.taskId === sessionId || task.subagent?.sessionId === sessionId) ??
			// A settled/fast subagent may already have been evicted from clineStack
			// while its ParallelManager session still holds the live Task. Falling
			// back to the stack top here would paint the parent; returning undefined
			// paints an empty chat. Bind the session Task so auto-jump cannot blank.
			this.parallelManager.getSession?.(sessionId)?.task
		)
	}

	// kilocode_change start: active command tracking for webview restore
	// Tracks live (started/output, not yet exited) command executions per task so
	// focusTask can replay the live-command state to the webview. Without this,
	// switching away from a conversation running a command and back loses the
	// Run/Kill/Continue controls: commandExecutionStatus events are transient
	// webview messages and the task-switch reset clears them (correctly), but
	// nothing re-posts "this command is still live" when the user returns.
	// Shared across sidebar/tab instances: execute_command may track on one
	// ClineProvider while the folder rail reads getActiveCommands() on another.
	// The map keeps every still-alive execution (started + backgrounded) so
	// focusTask can restore chat controls. The folder rail lists live-pid
	// started rows and backgrounded daemons; pid-less started waits stay off
	// the rail (chat Run/Kill/Continue only).
	private static readonly BACKGROUND_COMMANDS_STATE_KEY = "deeptask.backgroundedCommands"
	/** After window-close persist, skip empty snapshots so abort untrack cannot wipe the restart list. */
	private static backgroundCommandsPersistFrozen = false
	/** Disposing instance: skip all further persist writes (abort untrack is not a real empty rail). */
	private backgroundCommandsPersistClosed = false
	private static activeCommandExecutionsByTask = new Map<
		string,
		{
			executionId: string
			command?: string
			status: "started" | "backgrounded"
			pid?: number
			cmdline?: string
			purpose?: string
		}[]
	>()

	private static isPidAlive(pid: number | undefined): boolean {
		if (!pid || pid <= 1 || !Number.isInteger(pid)) {
			return false
		}
		try {
			process.kill(pid, 0)
			return true
		} catch {
			return false
		}
	}

	/**
	 * Drop a tracked execute_command row from the shared registry and persist
	 * the remaining backgrounded daemons. Used by rail close and by timeout
	 * for foreground waits.
	 */
	public untrackCommandExecution(taskId: string, executionId: string): void {
		if (this.backgroundCommandsPersistClosed) {
			return
		}
		if (!ClineProvider.activeCommandExecutionsByTask) {
			return
		}
		const list = ClineProvider.activeCommandExecutionsByTask.get(taskId)
		if (!list) {
			return
		}
		const next = list.filter((entry) => entry.executionId !== executionId)
		if (next.length === list.length) {
			return
		}
		if (next.length > 0) {
			ClineProvider.activeCommandExecutionsByTask.set(taskId, next)
		} else {
			ClineProvider.activeCommandExecutionsByTask.delete(taskId)
		}
		this.persistBackgroundedCommands()
		void this.postStateToWebview()
	}

	/**
	 * Records live execute_command executions. `started` / `backgrounded`
	 * upsert a row. `timeout` drops a foreground wait, but never a still-alive
	 * backgrounded daemon (inference timeout ≠ rail close). `exited` removes
	 * the row unless a still-alive pid was recorded. The folder rail reads
	 * backgrounded rows and live-pid started rows via getActiveCommands().
	 */
	public trackCommandExecutionStatus(
		taskId: string | undefined,
		executionId: string,
		status: string,
		command?: string,
		pid?: number,
		purpose?: string,
	): void {
		if (this.backgroundCommandsPersistClosed || !taskId) {
			return
		}
		// Defensive: prototype-borrowed mocks and older test harnesses may not
		// have the class field initialized.
		if (!ClineProvider.activeCommandExecutionsByTask) {
			ClineProvider.activeCommandExecutionsByTask = new Map()
		}
		const list = ClineProvider.activeCommandExecutionsByTask.get(taskId) ?? []
		const existing = list.find((entry) => entry.executionId === executionId)
		const claimedPid = pid && pid > 1 ? pid : undefined
		// A later ordinary command may reprint `pid=<already-tracked daemon>`.
		// That pid already has an owner; do not mint a second rail row for it.
		const pidOwnedByOther = ClineProvider.isPidOwnedByOtherExecution(claimedPid, taskId, executionId)
		const livePid = pidOwnedByOther ? existing?.pid : (claimedPid ?? existing?.pid)
		if (status === "timeout") {
			const keepPid =
				(existing?.pid != null && ClineProvider.isPidAlive(existing.pid) ? existing.pid : undefined) ??
				(ClineProvider.isPidAlive(livePid) ? livePid : undefined)
			if (keepPid) {
				if (existing) {
					existing.status = "backgrounded"
					existing.pid = keepPid
					if (command && !existing.command) {
						existing.command = command
					}
					if (purpose && !existing.purpose) {
						existing.purpose = purpose
					}
					if (!existing.cmdline) {
						existing.cmdline = ClineProvider.readPidCmdline(keepPid)
					}
				} else {
					list.push({
						executionId,
						command,
						status: "backgrounded",
						pid: keepPid,
						cmdline: keepPid ? ClineProvider.readPidCmdline(keepPid) : undefined,
						purpose,
					})
					ClineProvider.activeCommandExecutionsByTask.set(taskId, list)
				}
				this.persistBackgroundedCommands()
				void this.postStateToWebview()
				return
			}
			this.untrackCommandExecution(taskId, executionId)
			return
		}
		if (status === "exited") {
			const eventPid = pid && pid > 1 ? pid : undefined
			const claimedEventPid = ClineProvider.isPidOwnedByOtherExecution(eventPid, taskId, executionId)
				? undefined
				: eventPid
			const keepPid =
				(existing?.pid != null && ClineProvider.isPidAlive(existing.pid) ? existing.pid : undefined) ??
				(ClineProvider.isPidAlive(claimedEventPid) ? claimedEventPid : undefined)
			// A live daemon (from pid=) must survive the parent shell's exited,
			// even if the row is still "started" (onLine attach before onCompleted).
			if (keepPid) {
				if (existing) {
					existing.status = "backgrounded"
					existing.pid = keepPid
					if (command && !existing.command) {
						existing.command = command
					}
					if (purpose && !existing.purpose) {
						existing.purpose = purpose
					}
				} else {
					list.push({
						executionId,
						command,
						status: "backgrounded",
						pid: keepPid,
						purpose,
					})
					ClineProvider.activeCommandExecutionsByTask.set(taskId, list)
				}
				this.persistBackgroundedCommands()
				void this.postStateToWebview()
				return
			}
			const next = list.filter((entry) => entry.executionId !== executionId)
			if (next.length === list.length) {
				return
			}
			if (next.length > 0) {
				ClineProvider.activeCommandExecutionsByTask.set(taskId, next)
			} else {
				ClineProvider.activeCommandExecutionsByTask.delete(taskId)
			}
			this.persistBackgroundedCommands()
			void this.postStateToWebview()
			return
		}
		if (status !== "started" && status !== "backgrounded") {
			return
		}
		if (existing) {
			if (command && !existing.command) {
				existing.command = command
			}
			if (purpose && !existing.purpose) {
				existing.purpose = purpose
			}
			if (status === "backgrounded" && pidOwnedByOther && !existing.pid) {
				return
			}
			const keepBackgrounded =
				existing.status === "backgrounded" &&
				status === "started" &&
				existing.pid != null &&
				ClineProvider.isPidAlive(existing.pid)
			// Late onShellExecutionStarted / onLine "started" must not demote a
			// live daemon. The folder rail lists only backgrounded rows; a
			// downgrade leaves chat on "running" and the left rail empty.
			if (!keepBackgrounded) {
				existing.status = status
			}
			if (livePid && !(keepBackgrounded && livePid !== existing.pid)) {
				if (existing.pid !== livePid) {
					existing.pid = livePid
					existing.cmdline = ClineProvider.readPidCmdline(livePid)
				} else if (!existing.cmdline) {
					existing.cmdline = ClineProvider.readPidCmdline(livePid)
				}
			}
		} else {
			// Ordinary commands that reprint an already-tracked pid must not
			// mint a second row for that process.
			if (pidOwnedByOther) {
				return
			}
			list.push({
				executionId,
				command,
				status,
				pid: livePid,
				cmdline: livePid ? ClineProvider.readPidCmdline(livePid) : undefined,
				purpose,
			})
		}
		ClineProvider.activeCommandExecutionsByTask.set(taskId, list)
		this.persistBackgroundedCommands()
		void this.postStateToWebview()
		for (const instance of ClineProvider.activeInstances) {
			if (instance !== this) {
				void instance.postStateToWebview()
			}
		}
	}

	/** Flatten live execute_command rows for the folder-rail service pool. */
	public getActiveCommands(): {
		taskId: string
		executionId: string
		command: string
		pid?: number
		cmdline?: string
		purpose?: string
		status?: "started" | "output" | "exited" | "fallback" | "timeout" | "backgrounded"
	}[] {
		if (!ClineProvider.activeCommandExecutionsByTask) {
			return []
		}
		const out: {
			taskId: string
			executionId: string
			command: string
			pid?: number
			cmdline?: string
			purpose?: string
			status?: "started" | "output" | "exited" | "fallback" | "timeout" | "backgrounded"
		}[] = []
		const seenPids = new Set<number>()
		for (const [taskId, list] of ClineProvider.activeCommandExecutionsByTask) {
			for (const entry of list) {
				// Pid-less `started` rows stay in the registry for chat Continue/
				// Terminate only. Live-pid started rows are running services: the
				// default command timeout is 0, so they are never timeout-promoted.
				const liveBackgrounded =
					entry.status === "backgrounded" && (!entry.pid || ClineProvider.isPidAlive(entry.pid))
				const liveStarted = entry.status === "started" && !!entry.pid && ClineProvider.isPidAlive(entry.pid)
				if (!liveBackgrounded && !liveStarted) {
					continue
				}
				if (entry.pid && entry.pid > 1) {
					if (seenPids.has(entry.pid)) {
						continue
					}
					seenPids.add(entry.pid)
				}
				out.push({
					taskId,
					executionId: entry.executionId,
					command: entry.command ?? "",
					status: liveStarted ? "started" : "backgrounded",
					...(entry.pid ? { pid: entry.pid } : {}),
					...(entry.cmdline ? { cmdline: entry.cmdline } : {}),
					...(entry.purpose ? { purpose: entry.purpose } : {}),
				})
			}
		}
		return out
	}

	private async persistBackgroundedCommands(): Promise<void> {
		if (this.backgroundCommandsPersistClosed || !this.context?.globalState?.update) {
			return
		}
		const rows = this.getActiveCommands()
		if (ClineProvider.backgroundCommandsPersistFrozen && rows.length === 0) {
			return
		}
		await this.context.globalState.update(ClineProvider.BACKGROUND_COMMANDS_STATE_KEY, rows)
	}

	private restoreBackgroundedCommands(): void {
		ClineProvider.backgroundCommandsPersistFrozen = false
		if (!this.context?.globalState?.get) {
			return
		}
		const raw = this.context.globalState.get(ClineProvider.BACKGROUND_COMMANDS_STATE_KEY)
		if (!Array.isArray(raw)) {
			return
		}
		if (!ClineProvider.activeCommandExecutionsByTask) {
			ClineProvider.activeCommandExecutionsByTask = new Map()
		}
		for (const row of raw as {
			taskId?: string
			executionId?: string
			command?: string
			pid?: number
			cmdline?: string
			purpose?: string
			status?: string
		}[]) {
			if (!row?.taskId || !row.executionId) {
				continue
			}
			if (row.pid) {
				if (
					!ClineProvider.pidMatchesTrackedIdentity(row.pid, {
						command: row.command,
						cmdline: row.cmdline,
					})
				) {
					continue
				}
			}
			const list = ClineProvider.activeCommandExecutionsByTask.get(row.taskId) ?? []
			if (list.some((entry) => entry.executionId === row.executionId)) {
				continue
			}
			if (ClineProvider.isPidOwnedByOtherExecution(row.pid, row.taskId, row.executionId)) {
				continue
			}
			list.push({
				executionId: row.executionId,
				command: row.command,
				status: row.status === "started" ? "started" : "backgrounded",
				pid: row.pid,
				cmdline: row.cmdline ?? (row.pid ? ClineProvider.readPidCmdline(row.pid) : undefined),
				purpose: row.purpose,
			})
			ClineProvider.activeCommandExecutionsByTask.set(row.taskId, list)
		}
		this.persistBackgroundedCommands()
	}

	private static readPidCmdline(pid: number): string | undefined {
		if (!Number.isInteger(pid) || pid <= 1) {
			return undefined
		}
		try {
			return readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim() || undefined
		} catch {
			return undefined
		}
	}

	private static isPidOwnedByOtherExecution(pid: number | undefined, taskId: string, executionId: string): boolean {
		if (!pid || pid <= 1 || !ClineProvider.activeCommandExecutionsByTask) {
			return false
		}
		for (const [ownerTaskId, rows] of ClineProvider.activeCommandExecutionsByTask) {
			for (const entry of rows) {
				if (entry.pid === pid && (ownerTaskId !== taskId || entry.executionId !== executionId)) {
					return true
				}
			}
		}
		return false
	}

	private static isSessionCriticalCmdline(cmdline: string): boolean {
		const hay = cmdline.toLowerCase()
		return (
			hay.includes("gnome-session") ||
			hay.includes("gdm-session") ||
			/(^|\/)(gdm|gdm3|gnome-shell|xorg|xwayland|systemd|systemd-logind)(\s|$)/.test(hay)
		)
	}

	private static pidMatchesTrackedIdentity(pid: number, expected: { command?: string; cmdline?: string }): boolean {
		if (!ClineProvider.isPidAlive(pid) || pid <= 1) {
			return false
		}
		const live = ClineProvider.readPidCmdline(pid)
		if (!live || ClineProvider.isSessionCriticalCmdline(live)) {
			return false
		}
		if (expected.cmdline) {
			return live === expected.cmdline
		}
		const command = expected.command?.trim()
		return !!command && live.includes(command)
	}

	/** Kill a detached daemon pid recorded for a rail row. Returns true if signaled. */
	public killTrackedCommandPid(taskId: string, executionId: string): boolean {
		const list = ClineProvider.activeCommandExecutionsByTask?.get(taskId)
		const entry = list?.find((row) => row.executionId === executionId)
		const tracked = entry?.pid
		if (
			tracked === undefined ||
			tracked <= 1 ||
			!ClineProvider.pidMatchesTrackedIdentity(tracked, {
				command: entry?.command,
				cmdline: entry?.cmdline,
			})
		) {
			return false
		}
		try {
			process.kill(tracked, "SIGTERM")
			return true
		} catch {
			return false
		}
	}

	/**
	 * Replays the focused task's live command state to the webview so returning
	 * to a conversation with a running command restores the Continue/Terminate
	 * controls. Safe to call on every focusTask: empty lists post nothing.
	 */
	private replayFocusedTaskLiveCommands(): void {
		const focused = this.getFocusedChatTask()
		if (!focused) {
			return
		}
		// Defensive: prototype-borrowed mocks may not have the field (see above).
		const live = ClineProvider.activeCommandExecutionsByTask?.get(focused.taskId)
		if (!live || live.length === 0) {
			return
		}
		for (const entry of live) {
			const status: CommandExecutionStatus = {
				executionId: entry.executionId,
				status: entry.status,
				command: entry.command ?? "",
				taskId: focused.taskId,
			}
			void this.postMessageToWebview({
				type: "commandExecutionStatus",
				text: JSON.stringify(status),
			}).catch(() => undefined)
		}
	}
	// kilocode_change end

	// kilocode_change start: parallel conversations
	public async focusTask(taskId: string): Promise<void> {
		this.transcriptFocusTs = undefined
		// A deliberate focus on a persisted/live task exits the empty new-chat view.
		// Without this, getFocusedChatTask() keeps hiding the focused task and every
		// state post replaces the transcript with an empty array.
		if (this.pendingNewConversation && taskId) {
			this.pendingNewConversation = undefined
		}
		let index = this.clineStack.findIndex((task) => task.taskId === taskId || task.subagent?.sessionId === taskId)
		if (index === -1) {
			const live = this.parallelManager?.getSession?.(taskId)?.task
			if (live && (live.taskId === taskId || live.subagent?.sessionId === taskId)) {
				if (!this.clineStack.some((task) => task.taskId === live.taskId)) {
					this.clineStack.unshift(live)
				}
				index = this.clineStack.findIndex(
					(task) => task.taskId === taskId || task.subagent?.sessionId === taskId,
				)
			}
		}
		if (index === -1) {
			try {
				const { historyItem } = await this.getTaskWithId(taskId)
				await this.createTaskWithHistoryItem(historyItem, { keepRunningTask: true })
				const boundAfterCreate = this.parallelManager.conversationForSession(taskId)
				if (boundAfterCreate) {
					await this.parallelManager.setActiveConversation(boundAfterCreate.id)
				}
				// kilocode_change start: per-session profile stickiness
				// A task rebuilt from history adopts its own saved provider profile.
				// Paint the focused transcript before sticky chrome restore.
				// Waiting on profile/mode I/O first left the previous conversation's
				// live-command UI on screen (first switch frozen; switching away
				// and back looked fine). getStateToPostToWebview already uses the
				// focused task's own apiConfiguration.
				this.invalidatePostedClineMessagesCursor()
				await this.postStateToWebview({ force: true })
				this.replayFocusedTaskLiveCommands()
				await this.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
				await this.restoreFocusedTaskProviderProfile()
				await this.restoreFocusedTaskMode()
				return
			} catch (error) {
				// Auto-jump after dispatch used to land here: the child was not on
				// the stack yet (or had already been evicted after a fast settle)
				// and history was not persisted, so getTaskWithId threw. The
				// caller had already activated the conversation, and the chat
				// painted empty. Keep the rail row focused so getFocusedChatTask
				// can still bind the in-memory session Task.
				const detail = error instanceof Error ? error.message : String(error)
				this.log(`[focusTask] Task ${taskId} is not on the stack and history is unavailable: ${detail}`)
				const bound = this.parallelManager.conversationForSession(taskId)
				if (bound) {
					await this.parallelManager.setActiveConversation(bound.id)
				}
				// Even when history is missing, a live session Task may now be
				// focusable. Restore its own/parent sticky profile so the chrome
				// does not keep the leftover provider from the chat just left.
				this.invalidatePostedClineMessagesCursor()
				await this.postStateToWebview({ force: true })
				this.replayFocusedTaskLiveCommands()
				await this.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
				await this.restoreFocusedTaskProviderProfile()
				await this.restoreFocusedTaskMode()
				return
			}
		}
		if (index !== this.clineStack.length - 1) {
			const [task] = this.clineStack.splice(index, 1)
			this.clineStack.push(task)
		}
		const focusedTask = this.clineStack[this.clineStack.length - 1]
		if (focusedTask) {
			await this.bindTaskToAssignedWorkspace(focusedTask)
		}
		const bound = this.parallelManager.conversationForSession(taskId)
		if (bound) {
			await this.parallelManager.setActiveConversation(bound.id)
		}
		// kilocode_change start: per-session profile stickiness
		// Re-activate the focused conversation's saved provider profile so
		// switching conversations keeps independent provider configurations.
		this.invalidatePostedClineMessagesCursor()
		await this.postStateToWebview({ force: true })
		this.replayFocusedTaskLiveCommands()
		await this.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
		await this.restoreFocusedTaskProviderProfile()
		await this.restoreFocusedTaskMode()
		// kilocode_change: drop the duplicate broadcast — postStateToWebview()
		// already schedules one (conversation switches were visibly slow because
		// every switch ran the worktree prune + git scan twice).
	}

	/**
	 * kilocode_change start: per-session profile stickiness
	 *
	 * Re-activates the focused task's saved provider profile when it differs
	 * from the current global one, so each conversation keeps its own provider
	 * configuration. Uses the non-persisting restoration path (no mode config
	 * or task-history rewrite); only the runtime API handler and UI state
	 * follow the focused conversation.
	 */
	private async restoreFocusedTaskProviderProfile(): Promise<void> {
		// kilocode_change start: capture the focused task BEFORE any await.
		// focusTask itself awaits; if focus drifted during those awaits this
		// restoration must not write another conversation's profile.
		// resolveStickyTaskTarget keeps the pending-new-conversation window
		// out of stack-top fallback so restoration cannot target a background
		// conversation the user is not chatting with.
		const taskAtEntry = this.resolveStickyTaskTarget()
		if (!taskAtEntry) {
			return
		}
		let savedName = await taskAtEntry.getTaskApiConfigName()
		// kilocode_change: model-level stickiness. Two conversations can share
		// one provider profile while using different models; restoring by name
		// alone silently moved the refocused conversation onto whichever model
		// the other conversation last selected inside that profile.
		let savedModelId = taskAtEntry.taskApiModelId
		// A nameless child/subagent used to return here, leaving the globally
		// active provider from the *previous* (unrelated) conversation in place.
		// Prefer the child's own spawn-time identity; parent is only the spawn
		// default when the child never persisted a name of its own.
		if (!savedName) {
			const ownName = taskAtEntry.subagent?.providerProfileName
			if (ownName) {
				savedName = ownName
				taskAtEntry.setTaskApiConfigName(ownName)
			} else {
				const inherited = this.resolveParentStickyProfile(taskAtEntry)
				if (!inherited.apiConfigName) {
					return
				}
				savedName = inherited.apiConfigName
				savedModelId ??= inherited.apiModelId
				taskAtEntry.setTaskApiConfigName(savedName)
				if (inherited.apiModelId && !taskAtEntry.taskApiModelId) {
					taskAtEntry.setTaskApiModelId(inherited.apiModelId)
				}
			}
		}
		// Re-check focus after the await: the user may have switched to a
		// different conversation while the saved name was loading.
		if (this.resolveStickyTaskTarget() !== taskAtEntry) {
			return
		}
		const { currentApiConfigName, apiConfiguration } = await this.getState()
		const currentModelId = apiConfiguration ? getModelId(apiConfiguration) : undefined
		const profileMatches = savedName === currentApiConfigName
		const modelMatches = !savedModelId || savedModelId === currentModelId
		if (profileMatches && modelMatches) {
			return
		}
		// Re-check focus once more after the second await.
		if (this.resolveStickyTaskTarget() !== taskAtEntry) {
			return
		}

		if (profileMatches && savedModelId && !modelMatches) {
			// Same profile, different model: re-point only this task's handler
			// at its sticky model without rewriting the global profile (the
			// other conversation keeps its own selection).
			const profile = await this.providerSettingsManager.getProfile({ name: savedName })
			const { name: _n, id: _i, ...stored } = profile
			const modelKey =
				modelIdKeys.find((key) => key in stored) ??
				(isTypicalProvider(stored.apiProvider)
					? modelIdKeysByProvider[stored.apiProvider]
					: stored.apiProvider === "openai" || stored.apiProvider === "openai-responses"
						? "openAiModelId"
						: undefined)
			if (modelKey) {
				const scoped: ProviderSettings = { ...stored, [modelKey]: savedModelId }
				// Re-check focus after the profile await.
				if (this.resolveStickyTaskTarget() !== taskAtEntry) {
					return
				}
				taskAtEntry.updateApiConfiguration(scoped)
				await this.postStateToWebview()
				return
			}
			// No usable model key: fall through to whole-profile restoration.
		}

		const profile = this.getProviderProfileEntry(savedName)
		if (!profile) {
			return
		}
		try {
			await this.activateProviderProfile(
				{ name: savedName },
				{ persistModeConfig: false, persistTaskHistory: false },
			)
		} catch (error) {
			this.log(
				`Failed to restore provider profile '${savedName}' for focused task: ${
					error instanceof Error ? error.message : String(error)
				}. Continuing with current configuration.`,
			)
		}
	}
	// kilocode_change end

	/**
	 * kilocode_change start: per-session mode stickiness
	 *
	 * Mirrors restoreFocusedTaskProviderProfile: when the focused task's locked
	 * mode differs from the global state.mode (another conversation switched
	 * modes meanwhile), repoint ONLY the global UI state at the focused
	 * conversation's mode. The task itself never lost its mode (_taskMode);
	 * this keeps the mode selector and environment_details honest so parallel
	 * conversations can run in independent modes.
	 *
	 * Uses the same non-persisting pattern as profile restoration: no mode
	 * config rewrite, no task-history rewrite, no handleModeSwitch side effects.
	 */
	private async restoreFocusedTaskMode(): Promise<void> {
		const taskAtEntry = this.getFocusedChatTask()
		if (!taskAtEntry) {
			return
		}
		let taskMode: string | undefined
		try {
			taskMode = await taskAtEntry.getTaskMode()
		} catch {
			return
		}
		if (!taskMode) {
			return
		}
		// Re-check focus after the await: the user may have switched again.
		if (this.getFocusedChatTask() !== taskAtEntry) {
			return
		}
		const globalMode = this.getGlobalState("mode")
		if (globalMode === taskMode) {
			return
		}
		// Non-persisting global-state repoint: webview selector follows the
		// focused conversation; the other conversation's task mode is untouched.
		await this.updateGlobalState("mode", taskMode as Mode)
		this.emit(RooCodeEventName.ModeChanged, taskMode as Mode)
	}
	// kilocode_change end

	public async forkTaskIntoNewSession(sourceTaskId: string): Promise<HistoryItem> {
		const { historyItem, apiConversationHistoryFilePath, uiMessagesFilePath } =
			await this.getTaskWithId(sourceTaskId)
		const { randomUUID } = await import("crypto")
		const newTaskId = randomUUID()
		const { getTaskDirectoryPath } = await import("../../utils/storage")
		const globalStoragePath = this.contextProxy.globalStorageUri.fsPath
		const taskDirPath = await getTaskDirectoryPath(globalStoragePath, newTaskId)
		await fs.mkdir(taskDirPath, { recursive: true })
		const copyOrEmpty = async (source: string, destination: string): Promise<void> => {
			try {
				await fs.copyFile(source, destination)
			} catch {
				await fs.writeFile(destination, "[]")
			}
		}
		await copyOrEmpty(
			apiConversationHistoryFilePath,
			path.join(taskDirPath, GlobalFileNames.apiConversationHistory),
		)
		await copyOrEmpty(uiMessagesFilePath, path.join(taskDirPath, GlobalFileNames.uiMessages))
		const newItem: HistoryItem = {
			...historyItem,
			id: newTaskId,
			ts: Date.now(),
			task: `${historyItem.task ?? ""} (fork)`.trim(),
		}
		await this.updateTaskHistory(newItem)
		return newItem
	}
	// kilocode_change end

	public getRecentTasks(): string[] {
		if (this.recentTasksCache) {
			return this.recentTasksCache
		}

		const history = this.getGlobalState("taskHistory") ?? []
		const workspaceTasks: HistoryItem[] = []

		for (const item of history) {
			if (!item.ts || !item.task || item.workspace !== this.cwd) {
				continue
			}

			workspaceTasks.push(item)
		}

		if (workspaceTasks.length === 0) {
			this.recentTasksCache = []
			return this.recentTasksCache
		}

		workspaceTasks.sort((a, b) => b.ts - a.ts)
		let recentTaskIds: string[] = []

		if (workspaceTasks.length >= 100) {
			// If we have at least 100 tasks, return tasks from the last 7 days.
			const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000

			for (const item of workspaceTasks) {
				// Stop when we hit tasks older than 7 days.
				if (item.ts < sevenDaysAgo) {
					break
				}

				recentTaskIds.push(item.id)
			}
		} else {
			// Otherwise, return the most recent 100 tasks (or all if less than 100).
			recentTaskIds = workspaceTasks.slice(0, Math.min(100, workspaceTasks.length)).map((item) => item.id)
		}

		this.recentTasksCache = recentTaskIds
		return this.recentTasksCache
	}

	// When initializing a new task, (not from history but from a tool command
	// new_task) there is no need to remove the previous task since the new
	// task is a subtask of the previous one, and when it finishes it is removed
	// from the stack and the caller is resumed in this way we can have a chain
	// of tasks, each one being a sub task of the previous one until the main
	// task is finished.
	public async createTask(
		text?: string,
		images?: string[],
		parentTask?: Task,
		options: CreateTaskOptions = {},
		configuration: RooCodeSettings = {},
	): Promise<Task> {
		if (configuration) {
			await this.setValues(configuration)

			if (configuration.allowedCommands) {
				await vscode.workspace
					.getConfiguration(Package.name)
					.update("allowedCommands", configuration.allowedCommands, vscode.ConfigurationTarget.Global)
			}

			if (configuration.deniedCommands) {
				await vscode.workspace
					.getConfiguration(Package.name)
					.update("deniedCommands", configuration.deniedCommands, vscode.ConfigurationTarget.Global)
			}

			if (configuration.commandExecutionTimeout !== undefined) {
				await vscode.workspace
					.getConfiguration(Package.name)
					.update(
						"commandExecutionTimeout",
						configuration.commandExecutionTimeout,
						vscode.ConfigurationTarget.Global,
					)
			}

			if (configuration.currentApiConfigName) {
				await this.setProviderProfile(configuration.currentApiConfigName)
			}
		}

		const {
			apiConfiguration,
			organizationAllowList,
			diffEnabled: enableDiff,
			enableCheckpoints,
			checkpointTimeout,
			fuzzyMatchThreshold,
			experiments,
			cloudUserInfo,
			remoteControlEnabled,
		} = await this.getState()

		// kilocode_change start
		// The fresh-install OpenAI-compatible profile contains model metadata for the
		// settings UI, but it is deliberately not callable until an endpoint or key is
		// supplied. Guard again at the backend boundary so a hydration/UI race cannot
		// create a half-persisted Task that retries forever and later breaks cancel.
		if (
			apiConfiguration.apiProvider === "openai" &&
			!apiConfiguration.openAiBaseUrl?.trim() &&
			!apiConfiguration.openAiApiKey?.trim()
		) {
			throw new Error(
				"OpenAI Compatible is not configured. Add an API key or custom endpoint in Provider settings.",
			)
		}
		// kilocode_change end

		// Single-open-task invariant: always enforce for user-initiated top-level tasks
		if (!parentTask && !options.keepRunningTask) {
			// kilocode_change: parallel conversations keep the previous task running
			try {
				await this.removeClineFromStack()
			} catch {
				// Non-fatal
			}
		}

		if (!ProfileValidator.isProfileAllowed(apiConfiguration, organizationAllowList)) {
			throw new OrganizationAllowListViolationError(t("common:errors.violated_organization_allowlist"))
		}

		// kilocode_change start
		// A Task constructor cannot safely fire-and-forget startTask(): an early
		// persistence, prompt, or provider failure would leave a half-created task
		// in the stack while the webview stays busy forever. Keep the long-running
		// loop asynchronous, but make its rejection an owned provider transaction.
		const [task, taskStartup] = Task.create({
			provider: this,
			context: this.context,
			apiConfiguration,
			enableDiff,
			enableCheckpoints,
			checkpointTimeout,
			fuzzyMatchThreshold,
			consecutiveMistakeLimit: apiConfiguration.consecutiveMistakeLimit,
			task: text,
			images,
			experiments,
			// Parallel keepRunningTask siblings are independent roots. Only a
			// real parentTask (subtask/delegation) inherits the stack-bottom root.
			rootTask: parentTask ? (parentTask.rootTask ?? parentTask) : undefined,
			parentTask,
			taskNumber: this.clineStack.length + 1,
			onCreated: this.taskCreationCallback,
			enableBridge: BridgeOrchestrator.isEnabled(cloudUserInfo, remoteControlEnabled),
			initialTodos: options.initialTodos,
			...options,
		})

		let finishRegistration!: () => void
		const registrationFinished = new Promise<void>((resolve) => {
			finishRegistration = resolve
		})
		let rolledBack = false
		const rollbackFailedStartup = async (error: unknown) => {
			await registrationFinished
			const message = error instanceof Error ? error.message : String(error)
			this.log(`[DEEPTASK_STARTUP_TRANSACTION_V1] task ${task.taskId}.${task.instanceId} failed: ${message}`)

			// A newer continuation or task must never be removed by an older loop's
			// delayed rejection. Roll back only the exact instance that owns it.
			if (rolledBack || this.getCurrentTask() !== task) {
				return
			}

			rolledBack = true
			task.abortReason = "streaming_failed"
			task.abandoned = true
			task.cancelCurrentRequest()
			await this.removeClineFromStack()
			await this.postStateToWebview()
			await this.postMessageToWebview({ type: "invoke", invoke: "newChat" })
			vscode.window.showErrorMessage(`Task failed to start: ${message}`)
		}

		// Attach the rejection owner before registration awaits any provider work.
		void taskStartup.catch(rollbackFailedStartup)

		try {
			await this.addClineToStack(task)
			this.log(
				`[DEEPTASK_STARTUP_TRANSACTION_V1] ${task.parentTask ? "child" : "parent"} task ${task.taskId}.${task.instanceId} started`,
			)
		} catch (error) {
			finishRegistration()
			await rollbackFailedStartup(error)
			throw error
		} finally {
			finishRegistration()
		}
		// kilocode_change end

		return task
	}

	public async cancelTask(): Promise<void> {
		// kilocode_change start: cancel the conversation the user is LOOKING at.
		// The stack top can be a background task (e.g. the parent blocked inside
		// dispatch_subagents while the user focuses a subagent): cancelling it
		// destroyed the parent's progress and parked follow-up messages into the
		// wrong conversation (ghost conversations + invisible messages).
		const task = this.getFocusedChatTask() ?? this.getCurrentTask()

		if (!task) {
			return
		}

		console.log(`[cancelTask] cancelling task ${task.taskId}.${task.instanceId}`)

		// kilocode_change start
		// Close the old task synchronously before any history I/O. A follow-up message
		// can arrive immediately after the cancel IPC; it must observe cancellation and
		// be parked for the rehydrated task instead of satisfying a stale pending ask.
		task.abortReason = "user_cancelled"
		task.abandoned = true
		const originalInstanceId = task.instanceId
		// Capture identity and UI transcript before abort zeros in-memory
		// messages. Cancel must rehydrate THIS taskId even when taskHistory
		// has not been written yet; opening plus-button chat here spawned a
		// ghost conversation and made the last user turn look deleted.
		const snapshotMessages = Array.isArray(task.clineMessages) ? [...task.clineMessages] : []
		const lastUserText = [...snapshotMessages]
			.reverse()
			.find((message) => message.say === "text" && message.text)
			?.text?.slice(0, 500)
		const fallbackHistoryItem: HistoryItem = {
			id: task.taskId,
			number: task.taskNumber ?? 0,
			ts: Date.now(),
			task: lastUserText || task.taskId,
			tokensIn: 0,
			tokensOut: 0,
			totalCost: 0,
			workspace: task.cwd,
			rootTaskId: task.rootTaskId,
			parentTaskId: task.parentTaskId,
		}
		task.cancelCurrentRequest()
		await task.abortTask()
		this.invalidatePostedClineMessagesCursor()
		// kilocode_change end

		// kilocode_change start
		// Cancellation is the emergency exit for a stalled or half-created task. It
		// must not depend on persistence that may be exactly what failed. Rehydrate
		// when history is complete; otherwise clear the runtime task and release the
		// webview without surfacing a secondary "Task not found" error.
		let historyItem: HistoryItem
		try {
			;({ historyItem } = await this.getTaskWithId(task.taskId, false))
		} catch (error) {
			this.log(
				`[cancelTask] Task ${task.taskId} could not be rehydrated after cancellation: ${error instanceof Error ? error.message : String(error)}`,
			)
			historyItem = fallbackHistoryItem
		}
		// kilocode_change end

		// Preserve parent and root task information for history item.
		const rootTask = task.rootTask
		const parentTask = task.parentTask

		// kilocode_change start: the cancelled task may NOT be the stack top (the
		// user can focus and cancel a subagent while the parent sits on the
		// stack top blocked inside dispatch_subagents). Wait on and compare the
		// CANCELLED task's own instance, not getCurrentTask().
		await pWaitFor(
			() =>
				this.clineStack.length === 0 ||
				!this.clineStack.some((stacked) => stacked.taskId === task.taskId) ||
				this.clineStack.find((stacked) => stacked.taskId === task.taskId)!.isStreaming === false ||
				this.clineStack.find((stacked) => stacked.taskId === task.taskId)!.didFinishAbortingStream ||
				// If only the first chunk is processed, then there's no
				// need to wait for graceful abort (closes edits, browser,
				// etc).
				this.clineStack.find((stacked) => stacked.taskId === task.taskId)!.isWaitingForFirstChunk,
			{
				timeout: 3_000,
			},
		).catch(() => {
			console.error("Failed to abort task")
		})

		// Defensive safeguard: if the cancelled instance was already replaced on
		// the stack (duplicate rehydration elsewhere), skip.
		const stillInStack = this.clineStack.find((stacked) => stacked.taskId === task.taskId)
		if (stillInStack && stillInStack.instanceId !== originalInstanceId) {
			this.log(
				`[cancelTask] Skipping rehydrate: stack instance ${stillInStack.instanceId} != original ${originalInstanceId}`,
			)
			return
		}

		// Final race check before rehydrate to avoid duplicate rehydration
		{
			const stillInStackAfterCheck = this.clineStack.find((stacked) => stacked.taskId === task.taskId)
			if (stillInStackAfterCheck && stillInStackAfterCheck.instanceId !== originalInstanceId) {
				this.log(
					`[cancelTask] Skipping rehydrate after final check: stack instance ${stillInStackAfterCheck.instanceId} != original ${originalInstanceId}`,
				)
				return
			}
		}
		// kilocode_change end

		// A cancelled subagent remains parked until the user explicitly presses
		// Resume. Cancellation must never consume a parked continuation or start
		// another inference request by itself.
		if (task.subagent) {
			this.parallelManager?.cancel(task.subagent.sessionId)
			await this.parallelManager?.broadcast().catch(() => undefined)
			await this.postStateToWebview()
			return
		}
		// kilocode_change end

		// Clears task again, so we need to abortTask manually above.
		await this.createTaskWithHistoryItem({ ...historyItem, rootTask, parentTask })

		// If abort timed out before the UI snapshot hit disk, the rehydrated
		// task would otherwise come back empty. Restore the pre-cancel
		// transcript onto the new instance so the last user turn stays.
		const rehydrated = this.clineStack.find((stacked) => stacked.taskId === task.taskId)
		const restoredLength = rehydrated?.clineMessages?.length ?? 0
		if (
			rehydrated &&
			snapshotMessages.length > restoredLength &&
			typeof rehydrated.overwriteClineMessages === "function"
		) {
			await rehydrated.overwriteClineMessages(snapshotMessages, { force: true })
		}
	}

	// Clear the current task without treating it as a subtask.
	// This is used when the user cancels a task that is not a subtask.
	public async clearTask(): Promise<void> {
		this.transcriptFocusTs = undefined
		if (this.clineStack.length > 0) {
			const task = this.clineStack[this.clineStack.length - 1]
			console.log(`[clearTask] clearing task ${task.taskId}.${task.instanceId}`)
			await this.removeClineFromStack()
		}
	}

	public resumeTask(taskId: string): void {
		// Use the existing showTaskWithId method which handles both current and
		// historical tasks.
		this.showTaskWithId(taskId).catch((error) => {
			this.log(`Failed to resume task ${taskId}: ${error.message}`)
		})
	}

	// Modes

	public async getModes(): Promise<{ slug: string; name: string }[]> {
		try {
			const customModes = await this.customModesManager.getCustomModes()
			return [...DEFAULT_MODES, ...customModes].map(({ slug, name }) => ({ slug, name }))
		} catch (error) {
			return DEFAULT_MODES.map(({ slug, name }) => ({ slug, name }))
		}
	}

	public async getMode(): Promise<string> {
		const { mode } = await this.getState()
		return mode
	}

	public async setMode(mode: string): Promise<void> {
		await this.setValues({ mode })
	}

	// kilocode_change start: Review mode
	/**
	 * Triggers the review scope selection UI
	 * Called when user enters review mode
	 */
	public async triggerReviewScopeSelection(): Promise<void> {
		try {
			const cwd = getWorkspacePath()
			if (!cwd) {
				this.log("Cannot start review: no workspace folder open")
				return
			}

			const { ReviewService } = await import("../../services/review")
			const reviewService = new ReviewService({ cwd })
			const scopeInfo = await reviewService.getScopeInfo()

			await this.postMessageToWebview({
				type: "askReviewScope",
				reviewScopeInfo: scopeInfo,
			})
		} catch (error) {
			this.log(
				`Error triggering review scope selection: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	/**
	 * Handles the user's review scope selection
	 * Gets lightweight summary and starts the review task
	 * The agent will dynamically explore changes using tools
	 */
	public async handleReviewScopeSelected(scope: "uncommitted" | "branch"): Promise<void> {
		try {
			const cwd = getWorkspacePath()
			if (!cwd) {
				this.log("Cannot start review: no workspace folder open")
				vscode.window.showErrorMessage("Cannot start review: no workspace folder open")
				return
			}

			const { ReviewService, buildReviewPrompt } = await import("../../services/review")
			const reviewService = new ReviewService({ cwd })

			// Get lightweight summary - agent will explore details with tools
			const summary = await reviewService.getReviewSummary(scope)

			// Build the review prompt and start the task
			// Let the agent handle cases with no changes - it can explain and offer alternatives
			const reviewPrompt = buildReviewPrompt(summary)
			await this.createTask(reviewPrompt)
		} catch (error) {
			this.log(`Error handling review scope selection: ${error instanceof Error ? error.message : String(error)}`)
		}
	}
	// kilocode_change end: Review mode

	// Provider Profiles

	public async getProviderProfiles(): Promise<{ name: string; provider?: string }[]> {
		const { listApiConfigMeta = [] } = await this.getState()
		return listApiConfigMeta.map((profile) => ({ name: profile.name, provider: profile.apiProvider }))
	}

	public async getProviderProfile(): Promise<string> {
		const { currentApiConfigName = "default" } = await this.getState()
		return currentApiConfigName
	}

	public async setProviderProfile(name: string): Promise<void> {
		await this.activateProviderProfile({ name })
	}

	// Telemetry

	private _appProperties?: StaticAppProperties
	private _gitProperties?: GitProperties

	private getAppProperties(): StaticAppProperties {
		if (!this._appProperties) {
			const packageJSON = this.context.extension?.packageJSON
			// kilocode_change start
			const {
				kiloCodeWrapped,
				kiloCodeWrapper,
				kiloCodeWrapperCode,
				kiloCodeWrapperVersion,
				kiloCodeWrapperTitle,
			} = getKiloCodeWrapperProperties()
			// kilocode_change end

			this._appProperties = {
				appName: packageJSON?.name ?? Package.name,
				appVersion: packageJSON?.version ?? Package.version,
				vscodeVersion: vscode.version,
				platform: isWsl ? "wsl" /* kilocode_change */ : process.platform,
				// kilocode_change start
				editorName: kiloCodeWrapperTitle ? kiloCodeWrapperTitle : vscode.env.appName,
				wrapped: kiloCodeWrapped,
				wrapper: kiloCodeWrapper,
				wrapperCode: kiloCodeWrapperCode,
				wrapperVersion: kiloCodeWrapperVersion,
				wrapperTitle: kiloCodeWrapperTitle,
				machineId: vscode.env.machineId,
				vscodeIsTelemetryEnabled: vscode.env.isTelemetryEnabled,
				// kilocode_change end
			}
		}

		return this._appProperties
	}

	public get appProperties(): StaticAppProperties {
		return this._appProperties ?? this.getAppProperties()
	}

	private getCloudProperties(): CloudAppProperties {
		let cloudIsAuthenticated: boolean | undefined

		try {
			if (CloudService.hasInstance()) {
				cloudIsAuthenticated = CloudService.instance.isAuthenticated()
			}
		} catch (error) {
			// Silently handle errors to avoid breaking telemetry collection.
			this.log(`[getTelemetryProperties] Failed to get cloud auth state: ${error}`)
		}

		return {
			cloudIsAuthenticated,
		}
	}

	private async getTaskProperties(): Promise<DynamicAppProperties & TaskProperties> {
		const { language = "en", mode, apiConfiguration } = await this.getState()

		const task = this.getCurrentTask()
		const todoList = task?.todoList
		let todos: { total: number; completed: number; inProgress: number; pending: number } | undefined

		if (todoList && todoList.length > 0) {
			todos = {
				total: todoList.length,
				completed: todoList.filter((todo) => todo.status === "completed").length,
				inProgress: todoList.filter((todo) => todo.status === "in_progress").length,
				pending: todoList.filter((todo) => todo.status === "pending").length,
			}
		}

		return {
			language,
			mode,
			taskId: task?.taskId,
			parentTaskId: task?.parentTaskId,
			apiProvider: apiConfiguration?.apiProvider,
			diffStrategy: task?.diffStrategy?.getName(),
			isSubtask: task ? !!task.parentTaskId : undefined,
			...(todos && { todos }),
			// kilocode_change start
			currentTaskSize: task?.clineMessages.length,
			taskHistorySize: this.kiloCodeTaskHistorySizeForTelemetryOnly || undefined,
			toolStyle: resolveToolProtocol(apiConfiguration, task?.api?.getModel().info),
			// kilocode_change end
		}
	}

	private async getGitProperties(): Promise<GitProperties> {
		if (!this._gitProperties) {
			this._gitProperties = await getWorkspaceGitInfo()
		}

		return this._gitProperties
	}

	public get gitProperties(): GitProperties | undefined {
		return this._gitProperties
	}

	// kilocode_change start
	private _kiloConfig: KilocodeConfig | null = null
	public async getKiloConfig(): Promise<KilocodeConfig | null> {
		if (this._kiloConfig === null) {
			const { repositoryUrl } = await this.getGitProperties()
			this._kiloConfig = await getKilocodeConfig(this.cwd, repositoryUrl)
			console.log("getKiloConfig", this._kiloConfig)
		}
		return this._kiloConfig
	}
	// kilocode_change end

	public async getTelemetryProperties(): Promise<TelemetryProperties> {
		// kilocode_change start
		const state = await this.getState()
		const { apiConfiguration, experiments } = state
		const task = this.getCurrentTask()

		async function getModelId() {
			try {
				if (task?.api instanceof OpenRouterHandler) {
					return { modelId: (await task.api.fetchModel()).id }
				} else {
					return { modelId: task?.api?.getModel().id }
				}
			} catch (error) {
				return {
					modelException: stringifyError(error),
				}
			}
		}

		function getOpenRouter() {
			if (
				apiConfiguration &&
				(apiConfiguration.apiProvider === "openrouter" || apiConfiguration.apiProvider === "kilocode")
			) {
				return {
					openRouter: {
						sort: apiConfiguration.openRouterProviderSort,
						dataCollection: apiConfiguration.openRouterProviderDataCollection,
						specificProvider: apiConfiguration.openRouterSpecificProvider,
					},
				}
			}
			return {}
		}

		function getMemory() {
			try {
				return { memory: { ...process.memoryUsage() } }
			} catch (error) {
				return {
					memoryException: stringifyError(error),
				}
			}
		}

		const getFastApply = () => {
			try {
				return {
					fastApply: {
						morphFastApply: Boolean(experiments.morphFastApply),
						morphApiKey: Boolean(this.contextProxy.getValue("morphApiKey")),
						selectedModel: this.contextProxy.getValue("fastApplyModel") || "auto",
						fastApplyApiProvider: this.contextProxy.getValue("fastApplyApiProvider") || "current",
					},
				}
			} catch (error) {
				return {
					fastApplyException: stringifyError(error),
				}
			}
		}

		const getAutoApproveSettings = () => {
			try {
				return {
					autoApprove: {
						autoApprovalEnabled: !!state.autoApprovalEnabled,
						alwaysAllowBrowser: !!state.alwaysAllowBrowser,
						alwaysAllowExecute: !!state.alwaysAllowExecute,
						alwaysAllowFollowupQuestions: !!state.alwaysAllowFollowupQuestions,
						alwaysAllowMcp: !!state.alwaysAllowMcp,
						alwaysAllowModeSwitch: !!state.alwaysAllowModeSwitch,
						alwaysAllowProviderProfileSwitch: !!state.alwaysAllowProviderProfileSwitch, // kilocode_change
						alwaysAllowReadOnly: !!state.alwaysAllowReadOnly,
						alwaysAllowReadOnlyOutsideWorkspace: !!state.alwaysAllowReadOnlyOutsideWorkspace,
						alwaysAllowSubtasks: !!state.alwaysAllowSubtasks,

						alwaysAllowWrite: !!state.alwaysAllowWrite,
						alwaysAllowWriteOutsideWorkspace: !!state.alwaysAllowWriteOutsideWorkspace,
						alwaysAllowWriteProtected: !!state.alwaysAllowWriteProtected,
						alwaysAllowDelete: !!state.alwaysAllowDelete, // kilocode_change
						yoloMode: !!state.yoloMode,
					},
				}
			} catch (error) {
				return {
					autoApproveException: stringifyError(error),
				}
			}
		}
		// kilocode_change end

		return {
			...this.getAppProperties(),
			// ...this.getCloudProperties(), kilocode_change: disable
			// kilocode_change start
			...(await getModelId()),
			...getMemory(),
			...getFastApply(),
			...getOpenRouter(),
			...getAutoApproveSettings(),
			// Add organization ID if available
			...(apiConfiguration.kilocodeOrganizationId && {
				kilocodeOrganizationId: apiConfiguration.kilocodeOrganizationId,
			}),
			// kilocode_change end
			...(await this.getTaskProperties()),
			...(await this.getGitProperties()),
		}
	}

	// kilocode_change:
	// MCP Marketplace
	private async fetchMcpMarketplaceFromApi(silent: boolean = false): Promise<McpMarketplaceCatalog | undefined> {
		try {
			const response = await axios.get("https://api.cline.bot/v1/mcp/marketplace", {
				headers: {
					"Content-Type": "application/json",
				},
			})

			if (!response.data) {
				throw new Error("Invalid response from MCP marketplace API")
			}

			const catalog: McpMarketplaceCatalog = {
				items: (response.data || []).map((item: any) => ({
					...item,
					githubStars: item.githubStars ?? 0,
					downloadCount: item.downloadCount ?? 0,
					tags: item.tags ?? [],
				})),
			}

			await this.updateGlobalState("mcpMarketplaceCatalog", catalog)
			return catalog
		} catch (error) {
			console.error("Failed to fetch MCP marketplace:", error)
			if (!silent) {
				const errorMessage = error instanceof Error ? error.message : "Failed to fetch MCP marketplace"
				await this.postMessageToWebview({
					type: "mcpMarketplaceCatalog",
					error: errorMessage,
				})
				vscode.window.showErrorMessage(errorMessage)
			}
			return undefined
		}
	}

	async silentlyRefreshMcpMarketplace() {
		try {
			const catalog = await this.fetchMcpMarketplaceFromApi(true)
			if (catalog) {
				await this.postMessageToWebview({
					type: "mcpMarketplaceCatalog",
					mcpMarketplaceCatalog: catalog,
				})
			}
		} catch (error) {
			console.error("Failed to silently refresh MCP marketplace:", error)
		}
	}

	async fetchMcpMarketplace(forceRefresh: boolean = false) {
		try {
			// Check if we have cached data
			const cachedCatalog = (await this.getGlobalState("mcpMarketplaceCatalog")) as
				| McpMarketplaceCatalog
				| undefined
			if (!forceRefresh && cachedCatalog?.items) {
				await this.postMessageToWebview({
					type: "mcpMarketplaceCatalog",
					mcpMarketplaceCatalog: cachedCatalog,
				})
				return
			}

			const catalog = await this.fetchMcpMarketplaceFromApi(false)
			if (catalog) {
				await this.postMessageToWebview({
					type: "mcpMarketplaceCatalog",
					mcpMarketplaceCatalog: catalog,
				})
			}
		} catch (error) {
			console.error("Failed to handle cached MCP marketplace:", error)
			const errorMessage = error instanceof Error ? error.message : "Failed to handle cached MCP marketplace"
			await this.postMessageToWebview({
				type: "mcpMarketplaceCatalog",
				error: errorMessage,
			})
			vscode.window.showErrorMessage(errorMessage)
		}
	}

	async downloadMcp(mcpId: string) {
		try {
			// First check if we already have this MCP server installed
			const servers = this.mcpHub?.getServers() || []
			const isInstalled = servers.some((server: McpServer) => server.name === mcpId)

			if (isInstalled) {
				throw new Error("This MCP server is already installed")
			}

			// Fetch server details from marketplace
			const response = await axios.post<McpDownloadResponse>(
				"https://api.cline.bot/v1/mcp/download",
				{ mcpId },
				{
					headers: { "Content-Type": "application/json" },
					timeout: 10000,
				},
			)

			if (!response.data) {
				throw new Error("Invalid response from MCP marketplace API")
			}

			console.log("[downloadMcp] Response from download API", { response })

			const mcpDetails = response.data

			// Validate required fields
			if (!mcpDetails.githubUrl) {
				throw new Error("Missing GitHub URL in MCP download response")
			}
			if (!mcpDetails.readmeContent) {
				throw new Error("Missing README content in MCP download response")
			}

			// Send details to webview
			await this.postMessageToWebview({
				type: "mcpDownloadDetails",
				mcpDownloadDetails: mcpDetails,
			})

			// Create task with context from README and added guidelines for MCP server installation
			const task = `Set up the MCP server from ${mcpDetails.githubUrl} while adhering to these MCP server installation rules:
- Use "${mcpDetails.mcpId}" as the server name in ${GlobalFileNames.mcpSettings}.
- Create the directory for the new MCP server before starting installation.
- Use commands aligned with the user's shell and operating system best practices.
- The following README may contain instructions that conflict with the user's OS, in which case proceed thoughtfully.
- Once installed, demonstrate the server's capabilities by using one of its tools.
Here is the project's README to help you get started:\n\n${mcpDetails.readmeContent}\n${mcpDetails.llmsInstallationContent}`

			// Initialize task and show chat view
			await this.createTask(task)
			await this.postMessageToWebview({
				type: "action",
				action: "chatButtonClicked",
			})
		} catch (error) {
			console.error("Failed to download MCP:", error)
			let errorMessage = "Failed to download MCP"

			if (axios.isAxiosError(error)) {
				if (error.code === "ECONNABORTED") {
					errorMessage = "Request timed out. Please try again."
				} else if (error.response?.status === 404) {
					errorMessage = "MCP server not found in marketplace."
				} else if (error.response?.status === 500) {
					errorMessage = "Internal server error. Please try again later."
				} else if (!error.response && error.request) {
					errorMessage = "Network error. Please check your internet connection."
				}
			} else if (error instanceof Error) {
				errorMessage = error.message
			}

			// Show error in both notification and marketplace UI
			vscode.window.showErrorMessage(errorMessage)
			await this.postMessageToWebview({
				type: "mcpDownloadDetails",
				error: errorMessage,
			})
		}
	}
	// end kilocode_change

	// kilocode_change start
	// Add new methods for favorite functionality
	async toggleTaskFavorite(id: string) {
		const history = this.getGlobalState("taskHistory") ?? []
		const updatedHistory = history.map((item) => {
			if (item.id === id) {
				return { ...item, isFavorited: !item.isFavorited }
			}
			return item
		})
		await this.updateGlobalState("taskHistory", updatedHistory)
		this.kiloCodeTaskHistoryVersion++
		await this.postStateToWebview()
	}

	async getFavoriteTasks(): Promise<HistoryItem[]> {
		const history = this.getGlobalState("taskHistory") ?? []
		return history.filter((item) => item.isFavorited)
	}

	// Modify batch delete to respect favorites
	async deleteMultipleTasks(taskIds: string[], excludeFavorites?: boolean) {
		const history = this.getGlobalState("taskHistory") ?? []

		// kilocode_change start
		// Filter out favorited tasks if excludeFavorites is true
		let idsToDelete = taskIds
		if (excludeFavorites) {
			idsToDelete = taskIds.filter((id) => !history.find((item) => item.id === id)?.isFavorited)
		}
		// kilocode_change end

		for (const id of idsToDelete) {
			await this.deleteTaskWithId(id)
		}
	}

	private kiloCodeTaskHistoryVersion = 0
	private kiloCodeTaskHistorySizeForTelemetryOnly = 0

	public getTaskHistory(): HistoryItem[] {
		return this.getGlobalState("taskHistory") || []
	}
	// kilocode_change end

	public get cwd() {
		return this.currentWorkspacePath || getWorkspacePath()
	}

	/**
	 * Delegate parent task and open child task.
	 *
	 * - Enforce single-open invariant
	 * - Persist parent delegation metadata
	 * - Emit TaskDelegated (task-level; API forwards to provider/bridge)
	 * - Create child as sole active and switch mode to child's mode
	 */
	public async delegateParentAndOpenChild(params: {
		parentTaskId: string
		message: string
		initialTodos: TodoItem[]
		mode: string
	}): Promise<Task> {
		const { parentTaskId, message, initialTodos, mode } = params

		// Metadata-driven delegation is always enabled

		// 1) Get parent (must be current task)
		const parent = this.getCurrentTask()
		if (!parent) {
			throw new Error("[delegateParentAndOpenChild] No current task")
		}
		if (parent.taskId !== parentTaskId) {
			throw new Error(
				`[delegateParentAndOpenChild] Parent mismatch: expected ${parentTaskId}, current ${parent.taskId}`,
			)
		}
		// 2) Flush pending tool results to API history BEFORE disposing the parent.
		//    This is critical for native tool protocol: when tools are called before new_task,
		//    their tool_result blocks are in userMessageContent but not yet saved to API history.
		//    If we don't flush them, the parent's API conversation will be incomplete and
		//    cause 400 errors when resumed (missing tool_result for tool_use blocks).
		//
		//    NOTE: We do NOT pass the assistant message here because the assistant message
		//    is already added to apiConversationHistory by the normal flow in
		//    recursivelyMakeClineRequests BEFORE tools start executing. We only need to
		//    flush the pending user message with tool_results.
		try {
			await parent.flushPendingToolResultsToHistory()
		} catch (error) {
			this.log(
				`[delegateParentAndOpenChild] Error flushing pending tool results (non-fatal): ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
		}

		// 3) Enforce single-open invariant by closing/disposing the parent first
		//    This ensures we never have >1 tasks open at any time during delegation.
		//    Await abort completion to ensure clean disposal and prevent unhandled rejections.
		try {
			await this.removeClineFromStack()
		} catch (error) {
			this.log(
				`[delegateParentAndOpenChild] Error during parent disposal (non-fatal): ${
					error instanceof Error ? error.message : String(error)
				}`,
			)
			// Non-fatal: proceed with child creation even if parent cleanup had issues
		}

		// 3) Switch provider mode to child's requested mode BEFORE creating the child task
		//    This ensures the child's system prompt and configuration are based on the correct mode.
		//    The mode switch must happen before createTask() because the Task constructor
		//    initializes its mode from provider.getState() during initializeTaskMode().
		try {
			await this.handleModeSwitch(mode as any)
		} catch (e) {
			this.log(
				`[delegateParentAndOpenChild] handleModeSwitch failed for mode '${mode}': ${
					(e as Error)?.message ?? String(e)
				}`,
			)
		}

		// 4) Create child as sole active (parent reference preserved for lineage)
		// Pass initialStatus: "active" to ensure the child task's historyItem is created
		// with status from the start, avoiding race conditions where the task might
		// call attempt_completion before status is persisted separately.
		const child = await this.createTask(message, undefined, parent as any, {
			initialTodos,
			initialStatus: "active",
		})

		// 5) Persist parent delegation metadata
		try {
			const { historyItem } = await this.getTaskWithId(parentTaskId)
			const childIds = Array.from(new Set([...(historyItem.childIds ?? []), child.taskId]))
			const updatedHistory: typeof historyItem = {
				...historyItem,
				status: "delegated",
				delegatedToId: child.taskId,
				awaitingChildId: child.taskId,
				childIds,
			}
			await this.updateTaskHistory(updatedHistory)
		} catch (err) {
			this.log(
				`[delegateParentAndOpenChild] Failed to persist parent metadata for ${parentTaskId} -> ${child.taskId}: ${
					(err as Error)?.message ?? String(err)
				}`,
			)
		}

		// 6) Emit TaskDelegated (provider-level)
		try {
			this.emit(RooCodeEventName.TaskDelegated, parentTaskId, child.taskId)
		} catch {
			// non-fatal
		}

		return child
	}

	/**
	 * Clear a child block only when it still belongs to that exact child.
	 * This prevents a late cancellation from clearing a newer child delegation.
	 */
	public async clearAwaitingChild(parentTaskId: string, childTaskId: string): Promise<boolean> {
		try {
			const { historyItem } = await this.getTaskWithId(parentTaskId)
			if (historyItem.awaitingChildId !== childTaskId) {
				return false
			}
			await this.updateTaskHistory({
				...historyItem,
				status: "active",
				awaitingChildId: undefined,
			})
			this.postStateToWebview()
			return true
		} catch (error) {
			this.log(
				`[clearAwaitingChild] Failed for parent ${parentTaskId}, child ${childTaskId}: ${
					(error as Error)?.message ?? String(error)
				}`,
			)
			return false
		}
	}

	/**
	 * Reopen parent task from delegation with write-back and events.
	 */
	public async reopenParentFromDelegation(params: {
		parentTaskId: string
		childTaskId: string
		completionResultSummary: string
	}): Promise<void> {
		const { parentTaskId, childTaskId, completionResultSummary } = params
		const globalStoragePath = this.contextProxy.globalStorageUri.fsPath

		// 1) Load parent from history and current persisted messages
		const { historyItem } = await this.getTaskWithId(parentTaskId)

		let parentClineMessages: ClineMessage[] = []
		try {
			parentClineMessages = await readTaskMessages({
				taskId: parentTaskId,
				globalStoragePath,
			})
		} catch {
			parentClineMessages = []
		}

		let parentApiMessages: any[] = []
		try {
			parentApiMessages = (await readApiMessages({
				taskId: parentTaskId,
				globalStoragePath,
			})) as any[]
		} catch {
			parentApiMessages = []
		}

		// 2) Inject synthetic records: UI subtask_result and update API tool_result
		const ts = Date.now()

		// Defensive: ensure arrays
		if (!Array.isArray(parentClineMessages)) parentClineMessages = []
		if (!Array.isArray(parentApiMessages)) parentApiMessages = []

		const subtaskUiMessage: ClineMessage = {
			type: "say",
			say: "subtask_result",
			text: completionResultSummary,
			ts,
		}
		parentClineMessages.push(subtaskUiMessage)
		await saveTaskMessages({ messages: parentClineMessages, taskId: parentTaskId, globalStoragePath })

		// Find the tool_use_id from the last assistant message's new_task tool_use
		let toolUseId: string | undefined
		for (let i = parentApiMessages.length - 1; i >= 0; i--) {
			const msg = parentApiMessages[i]
			if (msg.role === "assistant" && Array.isArray(msg.content)) {
				for (const block of msg.content) {
					if (block.type === "tool_use" && block.name === "new_task") {
						toolUseId = block.id
						break
					}
				}
				if (toolUseId) break
			}
		}

		// The API expects: user → assistant (with tool_use) → user (with tool_result)
		// We need to add a NEW user message with the tool_result AFTER the assistant's tool_use
		// NOT add it to an existing user message
		if (toolUseId) {
			// Check if the last message is already a user message with a tool_result for this tool_use_id
			// (in case this is a retry or the history was already updated)
			const lastMsg = parentApiMessages[parentApiMessages.length - 1]
			let alreadyHasToolResult = false
			if (lastMsg?.role === "user" && Array.isArray(lastMsg.content)) {
				for (const block of lastMsg.content) {
					if (block.type === "tool_result" && block.tool_use_id === toolUseId) {
						// Update the existing tool_result content
						block.content = `Subtask ${childTaskId} completed.\n\nResult:\n${completionResultSummary}`
						alreadyHasToolResult = true
						break
					}
				}
			}

			// If no existing tool_result found, create a NEW user message with the tool_result
			if (!alreadyHasToolResult) {
				parentApiMessages.push({
					role: "user",
					content: [
						{
							type: "tool_result" as const,
							tool_use_id: toolUseId,
							content: `Subtask ${childTaskId} completed.\n\nResult:\n${completionResultSummary}`,
						},
					],
					ts,
				})
			}
		} else {
			// Fallback for XML protocol or when toolUseId couldn't be found:
			// Add a text block (not ideal but maintains backward compatibility)
			parentApiMessages.push({
				role: "user",
				content: [
					{
						type: "text",
						text: `Subtask ${childTaskId} completed.\n\nResult:\n${completionResultSummary}`,
					},
				],
				ts,
			})
		}

		// Validate the newly injected tool_result against the preceding assistant message.
		// This ensures the tool_result's tool_use_id matches a tool_use in the immediately
		// preceding assistant message (Anthropic API requirement).
		const lastMessage = parentApiMessages[parentApiMessages.length - 1]
		if (lastMessage?.role === "user") {
			const validatedMessage = validateAndFixToolResultIds(lastMessage, parentApiMessages.slice(0, -1))
			parentApiMessages[parentApiMessages.length - 1] = validatedMessage
		}

		await saveApiMessages({ messages: parentApiMessages as any, taskId: parentTaskId, globalStoragePath })

		// 3) Update child metadata to "completed" status
		try {
			const { historyItem: childHistory } = await this.getTaskWithId(childTaskId)
			await this.updateTaskHistory({
				...childHistory,
				status: "completed",
			})
		} catch (err) {
			this.log(
				`[reopenParentFromDelegation] Failed to persist child completed status for ${childTaskId}: ${
					(err as Error)?.message ?? String(err)
				}`,
			)
		}

		// 4) Update parent metadata and persist BEFORE emitting completion event
		const childIds = Array.from(new Set([...(historyItem.childIds ?? []), childTaskId]))
		const updatedHistory: typeof historyItem = {
			...historyItem,
			status: "active",
			completedByChildId: childTaskId,
			completionResultSummary,
			awaitingChildId: undefined,
			childIds,
		}
		await this.updateTaskHistory(updatedHistory)

		// 5) Emit TaskDelegationCompleted (provider-level)
		try {
			this.emit(RooCodeEventName.TaskDelegationCompleted, parentTaskId, childTaskId, completionResultSummary)
		} catch {
			// non-fatal
		}

		// 6) Close child instance if still open (single-open-task invariant)
		const current = this.getCurrentTask()
		if (current?.taskId === childTaskId) {
			await this.removeClineFromStack()
		}

		// 7) Reuse a live parent instead of reconstructing it. Rebuilding while its
		// loop is active cancels the parent and loses the live delegation context.
		const liveParent = this.clineStack?.find((task) => task.taskId === parentTaskId)
		if (liveParent?.isActivelyRunningTaskLoop?.()) {
			await liveParent.overwriteClineMessages(parentClineMessages)
			await liveParent.overwriteApiConversationHistory(parentApiMessages as any)
			await this.postStateToWebview()
			try {
				this.emit(RooCodeEventName.TaskDelegationResumed, parentTaskId, childTaskId)
			} catch {
				// non-fatal
			}
			return
		}

		// 8) Reopen the parent from history as the sole active task (restores saved mode)
		//    IMPORTANT: startTask=false to suppress resume-from-history ask scheduling
		const parentInstance = await this.createTaskWithHistoryItem(updatedHistory, { startTask: false })

		// 8) Inject restored histories into the in-memory instance before resuming
		if (parentInstance) {
			try {
				await parentInstance.overwriteClineMessages(parentClineMessages)
			} catch {
				// non-fatal
			}
			try {
				await parentInstance.overwriteApiConversationHistory(parentApiMessages as any)
			} catch {
				// non-fatal
			}

			// Auto-resume parent without ask("resume_task")
			await parentInstance.resumeAfterDelegation()
		}

		// 10) Emit TaskDelegationResumed (provider-level)
		try {
			this.emit(RooCodeEventName.TaskDelegationResumed, parentTaskId, childTaskId)
		} catch {
			// non-fatal
		}
	}

	/**
	 * Convert a file path to a webview-accessible URI
	 * This method safely converts file paths to URIs that can be loaded in the webview
	 *
	 * @param filePath - The absolute file path to convert
	 * @returns The webview URI string, or the original file URI if conversion fails
	 * @throws {Error} When webview is not available
	 * @throws {TypeError} When file path is invalid
	 */
	public convertToWebviewUri(filePath: string): string {
		try {
			const fileUri = vscode.Uri.file(filePath)

			// Check if we have a webview available
			if (this.view?.webview) {
				const webviewUri = this.view.webview.asWebviewUri(fileUri)
				return webviewUri.toString()
			}

			// Specific error for no webview available
			const error = new Error("No webview available for URI conversion")
			console.error(error.message)
			// Fallback to file URI if no webview available
			return fileUri.toString()
		} catch (error) {
			// More specific error handling
			if (error instanceof TypeError) {
				console.error("Invalid file path provided for URI conversion:", error)
			} else {
				console.error("Failed to convert to webview URI:", error)
			}
			// Return file URI as fallback
			return vscode.Uri.file(filePath).toString()
		}
	}
}
