import * as fs from "fs"
import * as fsp from "fs/promises"
import * as path from "path"
import * as vscode from "vscode"
import os from "os"
import crypto from "crypto"
import { v7 as uuidv7 } from "uuid"
import EventEmitter from "events"

import { AskIgnoredError } from "./AskIgnoredError"

import { Anthropic } from "@anthropic-ai/sdk"
import OpenAI from "openai"
import debounce from "lodash.debounce"
import delay from "delay"
import pWaitFor from "p-wait-for"
import { serializeError } from "serialize-error"
import { Package } from "../../shared/package"
import { formatToolInvocation } from "../tools/helpers/toolResultFormatting"

import {
	type TaskLike,
	type TaskMetadata,
	type TaskEvents,
	type ProviderSettings,
	type TokenUsage,
	type ToolUsage,
	type ToolName,
	type ContextCondense,
	type ContextTruncation,
	type ClineMessage,
	type ClineSay,
	type ClineAsk,
	type ToolProgressStatus,
	type HistoryItem,
	type CreateTaskOptions,
	type ModelInfo,
	type ToolProtocol,
	type ClineApiReqCancelReason,
	type ClineApiReqInfo,
	RooCodeEventName,
	TelemetryEventName,
	TaskStatus,
	TodoItem,
	getApiProtocol,
	getModelId,
	isIdleAsk,
	isInteractiveAsk,
	isResumableAsk,
	isNativeProtocol,
	QueuedMessage,
	DEFAULT_CONSECUTIVE_MISTAKE_LIMIT,
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
	MAX_CHECKPOINT_TIMEOUT_SECONDS,
	MIN_CHECKPOINT_TIMEOUT_SECONDS,
	TOOL_PROTOCOL,
	ConsecutiveMistakeError,
} from "@roo-code/types"
import { TelemetryService } from "@roo-code/telemetry"
import { CloudService, BridgeOrchestrator } from "@roo-code/cloud"
import { resolveToolProtocol, detectToolProtocolFromHistory } from "../../utils/resolveToolProtocol"

// api
import { ApiHandler, ApiHandlerCreateMessageMetadata, buildApiHandler } from "../../api"
import { ApiStream, GroundingSource } from "../../api/transform/stream"
import { maybeRemoveImageBlocks } from "../../api/transform/image-cleaning"
import { VirtualQuotaFallbackHandler } from "../../api/providers/virtual-quota-fallback" // kilocode_change: Import VirtualQuotaFallbackHandler for model change notifications

// shared
import { findLast, findLastIndex } from "../../shared/array"
import { safeJsonParse } from "../../shared/safeJsonParse"
import { combineApiRequests } from "../../shared/combineApiRequests"
import { combineCommandSequences } from "../../shared/combineCommandSequences"
import { t } from "../../i18n"
import { getApiMetrics, hasTokenUsageChanged, hasToolUsageChanged } from "../../shared/getApiMetrics"
import { ClineAskResponse } from "../../shared/WebviewMessage"
import { defaultModeSlug, getModeBySlug, getGroupName } from "../../shared/modes"
import { DiffStrategy, type ToolUse, type ToolParamName, toolParamNames } from "../../shared/tools"
import { EXPERIMENT_IDS, experiments } from "../../shared/experiments"
import { getModelMaxOutputTokens } from "../../shared/api"

// services
import { UrlContentFetcher } from "../../services/browser/UrlContentFetcher"
import { BrowserSession } from "../../services/browser/BrowserSession"
import { McpHub } from "../../services/mcp/McpHub"
import { McpServerManager } from "../../services/mcp/McpServerManager"
import { RepoPerTaskCheckpointService } from "../../services/checkpoints"

// integrations
import { DiffViewProvider } from "../../integrations/editor/DiffViewProvider"
import { findToolName } from "../../integrations/misc/export-markdown"
import { RooTerminalProcess } from "../../integrations/terminal/types"
import { TerminalRegistry } from "../../integrations/terminal/TerminalRegistry"

// utils
import { calculateApiCostAnthropic, calculateApiCostOpenAI } from "../../shared/cost"
import { arePathsEqual, getWorkspacePath } from "../../utils/path"
import { getGlobalRooDirectory } from "../../services/roo-config" // kilocode_change: unified config dir

// prompts
import { formatResponse } from "../prompts/responses"
import { SYSTEM_PROMPT } from "../prompts/system"
import { SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS } from "../prompts/sections/subagent-workspace" // kilocode_change
import { buildNativeToolsArrayWithRestrictions } from "./build-tools"

// core modules
import { ToolRepetitionDetector } from "../tools/ToolRepetitionDetector"
import { parseMarkdownChecklist, restoreTodoListForTask } from "../tools/UpdateTodoListTool"
import { isActiveTaskProgressMarkdownPath, isTaskProgressMarkdownPath } from "../tools/helpers/taskProgressLimits"
import { FileContextTracker } from "../context-tracking/FileContextTracker"
import { RooIgnoreController } from "../ignore/RooIgnoreController"
import { RooProtectedController } from "../protect/RooProtectedController"
import { type AssistantMessageContent, presentAssistantMessage } from "../assistant-message"
import { AssistantMessageParser } from "../assistant-message/AssistantMessageParser"
import { NativeToolCallParser } from "../assistant-message/NativeToolCallParser"
import { appendNativeStreamText, sealPrecedingPartialText } from "../assistant-message/nativeStreamText"
import { buildNativeAssistantApiContent } from "../assistant-message/nativeAssistantHistory"
import { manageContext, willManageContext, type ContextManagementResult } from "../context-management"
import { ClineProvider } from "../webview/ClineProvider"
import { MultiSearchReplaceDiffStrategy } from "../diff/strategies/multi-search-replace"
import { MultiFileSearchReplaceDiffStrategy } from "../diff/strategies/multi-file-search-replace"
import {
	type ApiMessage,
	readApiMessages,
	saveApiMessages,
	readTaskMessages,
	saveTaskMessages,
	taskMetadata,
} from "../task-persistence"
import { getTaskDirectoryPath } from "../../utils/storage"
import {
	buildInboxResumeInjection,
	confirmInboxDeliveryFromMessages,
	extractAssistantToolUses,
	isInterruptedToolResultText,
	listInboxEntries,
	messagesContainInboxMarker,
	persistSubagentResult,
	SubagentResultInboxError,
	toolResultText,
	undeliveredEntries,
} from "../kilocode/parallel/subagentResultInbox"
import { getEnvironmentDetails } from "../environment/getEnvironmentDetails"
import { checkContextWindowExceededError } from "../context/context-management/context-error-handling"
import {
	type CheckpointDiffOptions,
	type CheckpointRestoreOptions,
	getCheckpointService,
	checkpointSave,
	checkpointRestore,
	checkpointDiff,
} from "../checkpoints"
import { processKiloUserContentMentions } from "../mentions/processKiloUserContentMentions" // kilocode_change
import { refreshWorkflowToggles } from "../context/instructions/workflows" // kilocode_change
import { parseMentions } from "../mentions" // kilocode_change
import { parseKiloSlashCommands } from "../slash-commands/kilo" // kilocode_change
import { GlobalFileNames } from "../../shared/globalFileNames" // kilocode_change
import { ensureLocalKilorulesDirExists } from "../context/instructions/kilo-rules" // kilocode_change
import { processUserContentMentions } from "../mentions/processUserContentMentions"
import {
	getMessagesSinceLastSummary,
	summarizeConversation,
	getEffectiveApiHistory,
	reshapeCondensedApiHistory,
	applyHostTaskStateToMessage,
	sanitizeHostTaskState,
	HOST_TASK_STATE_OPEN,
	HOST_TASK_STATE_CLOSE,
} from "../condense"
import { MessageQueueService } from "../message-queue/MessageQueueService"

import {
	isAnyRecognizedKiloCodeError,
	isPaymentRequiredError,
	isUnauthorizedError,
} from "../../shared/kilocode/errorUtils"
import { getAppUrl } from "@roo-code/types"
import { getKilocodeDefaultModel } from "../../api/providers/kilocode/getKilocodeDefaultModel" // kilocode_change
import { addOrMergeUserContent } from "./kilocode"
import { AutoApprovalHandler, checkAutoApproval } from "../auto-approval"
import { MessageManager } from "../message-manager"
import { validateAndFixToolResultIds } from "./validateToolResultIds"

const DEFAULT_TOOL_RESULT_WAIT_TIMEOUT_MS = 30_000

function getToolResultWaitTimeoutMs(): number {
	const configured = Number(process.env.DEEPTASK_TOOL_RESULT_WAIT_TIMEOUT_MS)
	return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_TOOL_RESULT_WAIT_TIMEOUT_MS
}

export async function waitForToolResultReady(
	task: Pick<Task, "userMessageContentReady" | "isWaitingForUserApproval">,
	timeoutMs?: number,
): Promise<void> {
	if (timeoutMs === undefined) {
		await pWaitFor(() => task.userMessageContentReady, { interval: 100 })
		return
	}

	let remainingMs = timeoutMs
	let lastTickAt = Date.now()
	while (!task.userMessageContentReady) {
		await new Promise((resolve) => setTimeout(resolve, Math.min(10, Math.max(1, remainingMs))))
		const now = Date.now()
		if (!task.isWaitingForUserApproval) {
			remainingMs -= now - lastTickAt
		}
		lastTickAt = now

		if (remainingMs <= 0 && !task.userMessageContentReady) {
			throw new Error(`Tool result wait timed out after ${timeoutMs}ms`)
		}
	}
}

const MAX_EXPONENTIAL_BACKOFF_SECONDS = 600 // 10 minutes
const DEFAULT_USAGE_COLLECTION_TIMEOUT_MS = 5000 // 5 seconds
const FORCED_CONTEXT_REDUCTION_PERCENT = 75 // Keep 75% of context (remove 25%) on context window errors
const MAX_CONTEXT_WINDOW_RETRIES = 3 // Maximum retries for context window errors

// kilocode_change start
export interface UserContinuationOptions {
	kind?: "continuation" | "edited_resend"
}
// kilocode_change end

export interface TaskOptions extends CreateTaskOptions {
	context: vscode.ExtensionContext // kilocode_change
	provider: ClineProvider
	apiConfiguration: ProviderSettings
	enableDiff?: boolean
	enableCheckpoints?: boolean
	checkpointTimeout?: number
	enableBridge?: boolean
	fuzzyMatchThreshold?: number
	consecutiveMistakeLimit?: number
	task?: string
	images?: string[]
	historyItem?: HistoryItem
	experiments?: Record<string, boolean>
	startTask?: boolean
	rootTask?: Task
	parentTask?: Task
	// kilocode_change start: DEFECT W — explicit id-only lineage for in-process
	// parallel subagents. Passing the parent Task REFERENCE would activate
	// new_task delegation semantics (AttemptCompletionTool reopenParentFromDelegation),
	// which dispatch_subagents does not use. Plain ids keep history lineage
	// (parentTaskId/rootTaskId persist into taskHistory for hierarchical display)
	// without triggering the metadata-delegation flow.
	rootTaskIdOverride?: string
	parentTaskIdOverride?: string
	taskNumber?: number
	onCreated?: (task: Task) => void
	initialTodos?: TodoItem[]
	workspacePath?: string
	/** Initial status for the task's history item (e.g., "active" for child tasks) */
	initialStatus?: "active" | "delegated" | "completed"
	// kilocode_change start: parallel subagent routing
	/** When set, this task runs as a parallel subagent: its webview messages are
	 * routed to the parallel session sink instead of the main chat stream, and
	 * its approval asks are auto-resolved. */
	subagent?: {
		sessionId: string
		depth: number
		manager: SubagentMessageSink
		/** Optional mode override for the subagent; undefined inherits the parent's mode. */
		mode?: string
		/** Human-readable parent identity (mode/provider/model) for the subagent's system prompt banner. */
		parentIdentity?: string
		/** Dispatch-time provider profile override; seeds the child's sticky
		 * identity so async global-state backfill cannot clobber it. */
		providerProfileName?: string
	}
	// kilocode_change end
}

// kilocode_change start: parallel subagent routing
export interface SubagentMessageSink {
	recordMessageCreated(sessionId: string, message: ClineMessage): void
	recordMessageUpdated(sessionId: string, message: ClineMessage): void
	/** Optional lifecycle hook: the manager flips the tracked session back to
	 * running and rebinds the live Task instance when a rehydrated/continued
	 * subagent conversation resumes inference. */
	markSessionRunning?(sessionId: string, task: Task): void
}

/** Subagent tasks run sandboxed; their asks are auto-resolved with this state override. */
function subagentAutoApprovalState<T extends object | undefined>(state: T): T {
	return {
		...(state ?? {}),
		autoApprovalEnabled: true,
		yoloMode: true,
		alwaysAllowReadOnly: true,
		alwaysAllowReadOnlyOutsideWorkspace: true,
		alwaysAllowWrite: true,
		alwaysAllowWriteOutsideWorkspace: true,
		alwaysAllowWriteProtected: true,
		alwaysAllowDelete: true,
		alwaysAllowBrowser: true,
		alwaysAllowMcp: true,
		alwaysAllowModeSwitch: true,
		alwaysAllowProviderProfileSwitch: true,
		alwaysAllowSubtasks: true,
		alwaysAllowExecute: true,
		alwaysAllowFollowupQuestions: false,
	} as T
}
// kilocode_change end

type UserContent = Array<Anthropic.ContentBlockParam> // kilocode_change

export class Task extends EventEmitter<TaskEvents> implements TaskLike {
	private context: vscode.ExtensionContext // kilocode_change

	readonly taskId: string
	private taskIsFavorited?: boolean // kilocode_change
	readonly rootTaskId?: string
	readonly parentTaskId?: string
	/**
	 * kilocode_change: true when this Task runs inside a forked agent-runtime
	 * child process (dispatch_subagents). Such agents share the parent's
	 * workspace but have no parentTaskId (they live in a separate process), so
	 * every parent-checklist gate must exempt them via this flag as well.
	 */
	readonly isDelegatedChildProcess: boolean = !!process.env.AGENT_CONFIG
	childTaskId?: string
	pendingNewTaskToolCallId?: string

	readonly instanceId: string
	/**
	 * Structural transcript generation. Incremented on overwrite/hydrate/abort
	 * so the webview snapshot can omit unchanged clineMessages; incremental
	 * rows still travel through messageUpdated. Abort must bump this after
	 * releasing the array, or an incremental postState would omit the empty
	 * snapshot and leave the renderer holding the previous 7k-row transcript.
	 * Same taskId with a new instance must not reuse a stale epoch.
	 */
	clineMessagesEpoch = 0
	readonly metadata: TaskMetadata
	// kilocode_change start: parallel subagent routing
	readonly subagent?: {
		sessionId: string
		depth: number
		manager: SubagentMessageSink
		/** Optional mode override for the subagent; undefined inherits the parent's mode. */
		mode?: string
		/** Human-readable parent identity (mode/provider/model) for the subagent's system prompt banner. */
		parentIdentity?: string
		/** Dispatch-time provider profile override; seeds the child's sticky
		 * identity so async global-state backfill cannot clobber it. */
		providerProfileName?: string
	}
	// kilocode_change end

	/**
	 * kilocode_change: unified predicate for every child-agent exemption.
	 * Three delegation paths must all bypass the parent-owned EXTRA/task
	 * checklist gate (they share the parent's workspace but never own the
	 * durable progress file):
	 *  1. metadata-delegated children (new_task) -> parentTaskId
	 *  2. forked agent-runtime child processes -> isDelegatedChildProcess
	 *  3. in-process parallel subagents (dispatch_subagents) -> subagent
	 */
	get isChildAgent(): boolean {
		return !!this.parentTaskId || this.isDelegatedChildProcess || !!this.subagent
	}

	todoList?: TodoItem[]

	readonly rootTask: Task | undefined
	readonly parentTask: Task | undefined
	readonly taskNumber: number
	workspacePath: string // kilocode_change: mutable for manual workspace switching

	/**
	 * The mode associated with this task. Persisted across sessions
	 * to maintain user context when reopening tasks from history.
	 *
	 * ## Lifecycle
	 *
	 * ### For new tasks:
	 * 1. Initially `undefined` during construction
	 * 2. Asynchronously initialized from provider state via `initializeTaskMode()`
	 * 3. Falls back to `defaultModeSlug` if provider state is unavailable
	 *
	 * ### For history items:
	 * 1. Immediately set from `historyItem.mode` during construction
	 * 2. Falls back to `defaultModeSlug` if mode is not stored in history
	 *
	 * ## Important
	 * This property should NOT be accessed directly until `taskModeReady` promise resolves.
	 * Use `getTaskMode()` for async access or `taskMode` getter for sync access after initialization.
	 *
	 * @private
	 * @see {@link getTaskMode} - For safe async access
	 * @see {@link taskMode} - For sync access after initialization
	 * @see {@link waitForModeInitialization} - To ensure initialization is complete
	 */
	private _taskMode: string | undefined

	/**
	 * The tool protocol locked to this task. Once set, the task will continue
	 * using this protocol even if user settings change.
	 *
	 * ## Why This Matters
	 * When NTC (Native Tool Calling) is enabled, XML parsing does NOT occur.
	 * If a task previously used XML tools, resuming it with NTC enabled would
	 * break because the tool calls in the history would not be parseable.
	 *
	 * ## Lifecycle
	 *
	 * ### For new tasks:
	 * 1. Set immediately in constructor via `resolveToolProtocol()`
	 * 2. Locked for the lifetime of the task
	 *
	 * ### For history items:
	 * 1. If `historyItem.toolProtocol` exists, use it
	 * 2. Otherwise, detect from API history via `detectToolProtocolFromHistory()`
	 * 3. If no tools in history, use `resolveToolProtocol()` from current settings
	 *
	 * @private
	 */
	private _taskToolProtocol: ToolProtocol | undefined

	/**
	 * Promise that resolves when the task mode has been initialized.
	 * This ensures async mode initialization completes before the task is used.
	 *
	 * ## Purpose
	 * - Prevents race conditions when accessing task mode
	 * - Ensures provider state is properly loaded before mode-dependent operations
	 * - Provides a synchronization point for async initialization
	 *
	 * ## Resolution timing
	 * - For history items: Resolves immediately (sync initialization)
	 * - For new tasks: Resolves after provider state is fetched (async initialization)
	 *
	 * @private
	 * @see {@link waitForModeInitialization} - Public method to await this promise
	 */
	private taskModeReady: Promise<void>

	/**
	 * The API configuration name (provider profile) associated with this task.
	 * Persisted across sessions to maintain the provider profile when reopening tasks from history.
	 *
	 * ## Lifecycle
	 *
	 * ### For new tasks:
	 * 1. Initially `undefined` during construction
	 * 2. Asynchronously initialized from provider state via `initializeTaskApiConfigName()`
	 * 3. Falls back to "default" if provider state is unavailable
	 *
	 * ### For history items:
	 * 1. Immediately set from `historyItem.apiConfigName` during construction
	 * 2. Falls back to undefined if not stored in history (for backward compatibility)
	 *
	 * ## Important
	 * If you need a non-`undefined` provider profile (e.g., for profile-dependent operations),
	 * wait for `taskApiConfigReady` first (or use `getTaskApiConfigName()`).
	 * The sync `taskApiConfigName` getter may return `undefined` for backward compatibility.
	 *
	 * @private
	 * @see {@link getTaskApiConfigName} - For safe async access
	 * @see {@link taskApiConfigName} - For sync access after initialization
	 */
	private _taskApiConfigName: string | undefined

	/**
	 * Model ID the task is bound to (kilocode_change).
	 *
	 * Parallel conversations share one ClineProvider; switching the model inside
	 * one conversation updates the global profile, which would otherwise leak to
	 * every other conversation. This field records the exact model this task
	 * uses so focus switches can restore it, mirroring `_taskApiConfigName`.
	 */
	private _taskApiModelId: string | undefined

	/**
	 * Promise that resolves when the task API config name has been initialized.
	 * This ensures async API config name initialization completes before the task is used.
	 *
	 * ## Purpose
	 * - Prevents race conditions when accessing task API config name
	 * - Ensures provider state is properly loaded before profile-dependent operations
	 * - Provides a synchronization point for async initialization
	 *
	 * ## Resolution timing
	 * - For history items: Resolves immediately (sync initialization)
	 * - For new tasks: Resolves after provider state is fetched (async initialization)
	 *
	 * @private
	 */
	private taskApiConfigReady: Promise<void>

	// kilocode_change start
	private taskProgressFileWatchers: vscode.FileSystemWatcher[] = []
	private taskProgressSaveListener?: vscode.Disposable
	private taskProgressChangeListener?: vscode.Disposable
	private taskProgressRefreshInFlight?: Promise<void>
	private taskProgressRefreshQueued = false
	private taskProgressFilePath?: string
	private taskProgressInstanceId?: string
	// kilocode_change end

	providerRef: WeakRef<ClineProvider>
	private readonly globalStoragePath: string
	// kilocode_change start
	// A persisted task can be restored after an edited resend while retaining its
	// taskId. Keep the Provider session separate so a compatible backend cannot
	// reattach the new branch to server-side context owned by the discarded Task.
	private readonly providerSessionId: string
	// kilocode_change end
	abort: boolean = false
	currentRequestAbortController?: AbortController
	skipPrevResponseIdOnce: boolean = false
	// kilocode_change start
	private static readonly DEFAULT_API_STREAM_IDLE_TIMEOUT_MS = 60_000
	// kilocode_change end

	// TaskStatus
	idleAsk?: ClineMessage
	resumableAsk?: ClineMessage
	interactiveAsk?: ClineMessage

	didFinishAbortingStream = false
	abandoned = false
	abortReason?: ClineApiReqCancelReason
	// kilocode_change start
	// Tracks whether initiateTaskLoop is currently running so mid-task user
	// messages can interrupt the live loop even between stream chunks / tools.
	private isTaskLoopActive = false
	// True after startTask/resumeTaskFromHistory. A restored mirror in another
	// window stays false until that window takes over inference.
	public hasStartedInference = false
	// kilocode_change: dispatch_subagents results are marked delivered only after
	// the parent API history containing the inbox marker is persisted.
	public pendingSubagentInboxDelivery?: { childSessionIds: string[]; toolUseId?: string }
	// kilocode_change end
	isInitialized = false
	isPaused: boolean = false

	// API
	apiConfiguration: ProviderSettings
	api: ApiHandler
	// kilocode_change start
	// Settings can be saved while an API stream is active. Replacing the handler
	// mid-stream makes the current request and its retry/continuation state observe
	// different credentials. Commit such updates only at the next request boundary.
	private pendingApiConfiguration?: ProviderSettings
	// kilocode_change end
	private static lastGlobalApiRequestTime?: number
	private autoApprovalHandler: AutoApprovalHandler

	/**
	 * Reset the global API request timestamp. This should only be used for testing.
	 * @internal
	 */
	static resetGlobalApiRequestTime(): void {
		Task.lastGlobalApiRequestTime = undefined
	}

	toolRepetitionDetector: ToolRepetitionDetector
	rooIgnoreController?: RooIgnoreController
	rooProtectedController?: RooProtectedController
	fileContextTracker: FileContextTracker
	urlContentFetcher: UrlContentFetcher
	terminalProcess?: RooTerminalProcess

	// Computer User
	browserSession: BrowserSession

	// Editing
	diffViewProvider: DiffViewProvider
	diffStrategy?: DiffStrategy
	diffEnabled: boolean = false
	fuzzyMatchThreshold: number
	didEditFile: boolean = false

	// LLM Messages & Chat Messages
	apiConversationHistory: ApiMessage[] = []
	clineMessages: ClineMessage[] = []
	// kilocode_change: startTask seeds the user prompt before the first await so
	// auto-jump cannot paint an empty subagent chat. say() upgrades this seed
	// instead of inserting a duplicate row.
	private userPromptSeeded = false
	// A branch-replacement edit freezes the discarded Task instance before its
	// histories are rewound. Late stream/tool callbacks may still finish, but they
	// must never overwrite the persisted prefix that the replacement Task restores.
	private historyPersistenceFrozen = false
	// kilocode_change: cancellation blocks new writes but preserves captured saves;
	// a branch replacement invalidates those queued snapshots as well.
	private allowPendingHistoryWritesAfterAbort = false
	private apiConversationHistorySaveChain: Promise<void> = Promise.resolve()
	private clineMessagesSaveChain: Promise<void> = Promise.resolve()

	// Ask
	private askResponse?: ClineAskResponse
	// A user-controlled approval is intentionally unbounded. Tool watchdogs use
	// this flag to pause their execution budget while the task is awaiting input.
	public isWaitingForUserApproval = false
	private askResponseText?: string
	private askResponseImages?: string[]
	public lastMessageTs?: number
	// kilocode_change start
	private lastContinuationRequest?: { signature: string; timestamp: number }
	// kilocode_change end
	// kilocode_change start
	// `lastMessageTs` is a timeline cursor, not proof that an ask is still
	// actively blocking. Track the live blocking ask explicitly so completed
	// history rows (notably completion_result) cannot consume future input.
	private pendingWebviewAskTs?: number
	// kilocode_change end
	private autoApprovalTimeoutRef?: NodeJS.Timeout
	// kilocode_change start
	private commandOutputFeedbackAlreadyShown = false
	private pendingCommandOutputFeedback?: { text?: string; images?: string[] }
	// kilocode_change end

	// Tool Use
	consecutiveMistakeCount: number = 0
	consecutiveMistakeLimit: number
	consecutiveMistakeCountForApplyDiff: Map<string, number> = new Map()
	consecutiveMistakeCountForEditFile: Map<string, number> = new Map()
	consecutiveNoToolUseCount: number = 0
	consecutiveNoAssistantMessagesCount: number = 0
	toolUsage: ToolUsage = {}

	// Checkpoints
	enableCheckpoints: boolean
	checkpointTimeout: number
	checkpointService?: RepoPerTaskCheckpointService
	checkpointServiceInitializing = false

	// Task Bridge
	enableBridge: boolean

	// Message Queue Service
	public readonly messageQueueService: MessageQueueService
	private messageQueueStateChangedHandler: (() => void) | undefined

	// Streaming
	isWaitingForFirstChunk = false
	isStreaming = false
	currentStreamingContentIndex = 0
	currentStreamingDidCheckpoint = false
	assistantMessageContent: AssistantMessageContent[] = []
	presentAssistantMessageLocked = false
	presentAssistantMessageHasPendingUpdates = false
	userMessageContent: (
		| Anthropic.TextBlockParam
		| Anthropic.ImageBlockParam
		| Anthropic.ToolResultBlockParam // kilocode_change
	)[] = []
	userMessageContentReady = false

	/**
	 * Push a tool_result block to userMessageContent, preventing duplicates.
	 * This is critical for native tool protocol where duplicate tool_use_ids cause API errors.
	 *
	 * @param toolResult - The tool_result block to add
	 * @returns true if added, false if duplicate was skipped
	 */
	public pushToolResultToUserContent(toolResult: Anthropic.ToolResultBlockParam): boolean {
		const existingResult = this.userMessageContent.find(
			(block): block is Anthropic.ToolResultBlockParam =>
				block.type === "tool_result" && block.tool_use_id === toolResult.tool_use_id,
		)
		if (existingResult) {
			console.warn(
				`[Task#pushToolResultToUserContent] Skipping duplicate tool_result for tool_use_id: ${toolResult.tool_use_id}`,
			)
			return false
		}
		this.userMessageContent.push(toolResult)
		return true
	}
	didRejectTool = false
	didAlreadyUseTool = false
	didToolFailInCurrentTurn = false
	didCompleteReadingStream = false
	assistantMessageParser?: AssistantMessageParser
	private providerProfileChangeListener?: (config: { name: string; provider?: string }) => void

	// Native tool call streaming state (track which index each tool is at)
	private streamingToolCallIndices: Map<string, number> = new Map()

	// Cached model info for current streaming session (set at start of each API request)
	// This prevents excessive getModel() calls during tool execution
	cachedStreamingModel?: { id: string; info: ModelInfo }

	// Token Usage Cache
	private tokenUsageSnapshot?: TokenUsage
	private tokenUsageSnapshotAt?: number

	// Tool Usage Cache
	private toolUsageSnapshot?: ToolUsage

	// Token Usage Throttling - Debounced emit function
	private readonly TOKEN_USAGE_EMIT_INTERVAL_MS = 2000 // 2 seconds
	private debouncedEmitTokenUsage: ReturnType<typeof debounce>

	// Cloud Sync Tracking
	private cloudSyncedMessageTimestamps: Set<number> = new Set()

	// Initial status for the task's history item (set at creation time to avoid race conditions)
	private readonly initialStatus?: "active" | "delegated" | "completed"

	// kilocode_change start
	// Once a completed task receives a new user continuation, every subsequent
	// metadata save must explicitly write active so updateTaskHistory() cannot
	// preserve a stale completed status from the previous turn.
	private continuationStatusOverride?: "active"
	private shouldKeepNextCompletionActive = false
	private activeContinuationWorkToolUsed = false
	private endCurrentLoopAfterActiveCompletion = false
	// kilocode_change start
	// Circuit breaker for the premature-completion rejection gate: if the model
	// keeps retrying attempt_completion in an actionable continuation without
	// ever doing work, unlimited rejections would burn the mistake limit and
	// dead-loop the conversation. After MAX consecutive rejections, the gate
	// stands down and lets the (possibly thin) completion through so the user
	// always gets a reply. Reset on every fresh continuation turn.
	private prematureCompletionRejectionCount = 0
	// kilocode_change end
	// Soft completion stays "pending" until the old initiateTaskLoop finally exits.
	// Clearing endCurrentLoopAfterActiveCompletion at break is not enough: a user
	// message can arrive between break and finally while isTaskLoopActive is still
	// true, and must still be treated as post-completion continuation.
	private softCompletionBoundaryPending = false
	// A hard completion ends the current API loop after its terminal UI event is
	// persisted. Without this separate flag, the tool result can be sent back to
	// the model and produce repeated summaries/completion events.
	private taskCompletedInCurrentLoop = false
	// Generation counter so an older loop's finally cannot clear isTaskLoopActive
	// after a newer continuation has already started.
	private taskLoopGeneration = 0
	// Prevent a provider retry or duplicate completion callback from persisting the
	// same final summary twice within one request loop. A new loop resets this key.
	private lastCompletionResultKey?: string
	// Context compression is a history rewrite. Reusing one in-flight result prevents
	// overlapping requests from committing summaries from stale history snapshots.
	private contextManagementInFlight?: Promise<Awaited<ReturnType<typeof manageContext>>>
	private apiConversationHistoryRevision = 0
	// Serialize user continuations so post-completion sends never start two loops.
	private continuationChain: Promise<void> = Promise.resolve()
	// Exact latest user intent is retained only for continuation routing. The user
	// message itself is sent to the model; it is never converted into a Todo item.
	private latestUserContinuationFocus?: string
	// Legacy gate retained for compatibility with restored tasks created by older
	// builds. It only asks the model to author a list and never creates one itself.
	private requiresProgressListExpansion = false
	// Keep the content identity of the checklist that existed at the continuation
	// boundary. Status-only replay must not count as intelligent task expansion.
	private supersededContinuationTodoSignature?: string
	// kilocode_change end

	// MessageManager for high-level message operations (lazy initialized)
	private _messageManager?: MessageManager

	constructor({
		context, // kilocode_change
		provider,
		apiConfiguration,
		enableDiff = false,
		enableCheckpoints = true,
		checkpointTimeout = DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
		enableBridge = false,
		fuzzyMatchThreshold = 1.0,
		consecutiveMistakeLimit = DEFAULT_CONSECUTIVE_MISTAKE_LIMIT,
		task,
		images,
		historyItem,
		experiments: experimentsConfig,
		startTask = true,
		rootTask,
		parentTask,
		// kilocode_change: DEFECT W id-only lineage overrides (see options comment)
		rootTaskIdOverride,
		parentTaskIdOverride,
		taskNumber = -1,
		onCreated,
		initialTodos,
		workspacePath,
		initialStatus,
		subagent, // kilocode_change: parallel subagent routing
	}: TaskOptions) {
		super()
		this.context = context // kilocode_change

		if (startTask && !task && !images && !historyItem) {
			throw new Error("Either historyItem or task/images must be provided")
		}

		if (
			!checkpointTimeout ||
			checkpointTimeout > MAX_CHECKPOINT_TIMEOUT_SECONDS ||
			checkpointTimeout < MIN_CHECKPOINT_TIMEOUT_SECONDS
		) {
			throw new Error(
				"checkpointTimeout must be between " +
					MIN_CHECKPOINT_TIMEOUT_SECONDS +
					" and " +
					MAX_CHECKPOINT_TIMEOUT_SECONDS +
					" seconds",
			)
		}

		this.taskId = historyItem ? historyItem.id : uuidv7()
		// kilocode_change start
		// Request-session identity must not survive branch replacement. Progress-file
		// identity does: it belongs to the durable checklist instance, not this host run.
		this.providerSessionId = crypto.randomUUID()
		this.taskProgressFilePath = historyItem?.taskProgressFilePath
		this.taskProgressInstanceId = historyItem?.taskProgressInstanceId
		this.taskIsFavorited = historyItem?.isFavorited
		// kilocode_change end
		this.rootTaskId = historyItem
			? historyItem.rootTaskId
			: // kilocode_change: DEFECT W — explicit id overrides win for in-process
				// subagents so parentTaskId/rootTaskId persist to taskHistory without
				// activating new_task delegation semantics (which need the Task refs).
				(rootTaskIdOverride ?? rootTask?.taskId)
		this.parentTaskId = historyItem ? historyItem.parentTaskId : (parentTaskIdOverride ?? parentTask?.taskId)
		// kilocode_change end
		this.childTaskId = undefined

		this.metadata = {
			task: historyItem ? historyItem.task : task,
			images: historyItem ? [] : images,
		}

		// kilocode_change start: parallel subagent routing
		this.subagent = subagent
		// kilocode_change end

		// Prefer an explicit workspacePath so parallel subagents can run in
		// isolated worktrees even when they keep a parentTask for lineage.
		this.workspacePath =
			workspacePath ?? parentTask?.workspacePath ?? getWorkspacePath(path.join(os.homedir(), "Documents")) // kilocode_change: use Documents instead of Desktop as default

		this.instanceId = crypto.randomUUID().slice(0, 8)
		this.taskNumber = -1

		this.rooIgnoreController = new RooIgnoreController(this.cwd)
		this.rooProtectedController = new RooProtectedController(this.cwd)
		this.fileContextTracker = new FileContextTracker(provider, this.taskId, () => this.cwd)

		this.rooIgnoreController.initialize().catch((error) => {
			console.error("Failed to initialize RooIgnoreController:", error)
		})

		this.apiConfiguration = apiConfiguration
		this.api = buildApiHandler(this.apiConfiguration)
		// kilocode_change start: Listen for model changes in virtual quota fallback
		if (this.api instanceof VirtualQuotaFallbackHandler) {
			this.api.on("handlerChanged", () => {
				this.emit("modelChanged")
			})
		}
		// kilocode_change end
		this.autoApprovalHandler = new AutoApprovalHandler()

		this.urlContentFetcher = new UrlContentFetcher(provider.context)
		this.browserSession = new BrowserSession(provider.context, (isActive: boolean) => {
			// Add a message to indicate browser session status change
			this.say("browser_session_status", isActive ? "Browser session opened" : "Browser session closed")
			// Broadcast to browser panel
			this.broadcastBrowserSessionUpdate()

			// When a browser session becomes active, automatically open/reveal the Browser Session tab
			if (isActive) {
				try {
					// Lazy-load to avoid circular imports at module load time
					const { BrowserSessionPanelManager } = require("../webview/BrowserSessionPanelManager")
					const providerRef = this.providerRef.deref()
					if (providerRef) {
						BrowserSessionPanelManager.getInstance(providerRef)
							.show()
							.catch(() => {})
					}
				} catch (err) {
					console.error("[Task] Failed to auto-open Browser Session panel:", err)
				}
			}
		})
		this.diffEnabled = enableDiff
		this.fuzzyMatchThreshold = fuzzyMatchThreshold
		this.consecutiveMistakeLimit = consecutiveMistakeLimit ?? DEFAULT_CONSECUTIVE_MISTAKE_LIMIT
		this.providerRef = new WeakRef(provider)
		// kilocode_change start: Handle CLI mode where globalStorageUri might not be properly set
		this.globalStoragePath = provider.context?.globalStorageUri?.fsPath ?? this.getCliGlobalStoragePath()
		// kilocode_change end
		this.diffViewProvider = new DiffViewProvider(this.cwd, this)
		this.enableCheckpoints = enableCheckpoints
		this.checkpointTimeout = checkpointTimeout
		this.enableBridge = enableBridge

		this.rootTask = rootTask
		this.parentTask = parentTask
		this.taskNumber = taskNumber
		this.initialStatus = initialStatus

		// Store the task's mode and API config name when it's created.
		// For history items, use the stored values; for new tasks, we'll set them
		// after getting state.
		if (historyItem) {
			this._taskMode = historyItem.mode || defaultModeSlug
			this._taskApiConfigName = historyItem.apiConfigName
			// kilocode_change: sticky model isolation for parallel conversations
			this._taskApiModelId = historyItem.apiModelId
			// kilocode_change start: evolve auto-upgrade on RESUME. History items
			// used to lock the persisted mode forever (taskModeReady resolved
			// immediately), so an old evolve-N conversation NEVER picked up the
			// latest evolved prompt — the new-task upgrade in initializeTaskMode
			// was bypassed entirely. Run the same lineage upgrade here (async, so
			// construction stays synchronous) for ROOT tasks only: subagents and
			// child tasks keep their dispatcher-assigned mode.
			if (!this.subagent && !this.parentTaskId && !this.isDelegatedChildProcess) {
				this.taskModeReady = this.upgradeEvolveModeOnResume(provider)
			} else {
				this.taskModeReady = Promise.resolve()
			}
			// kilocode_change end
			this.taskApiConfigReady = Promise.resolve()
			TelemetryService.instance.captureTaskRestarted(this.taskId)

			// For history items, use the persisted tool protocol if available.
			// If not available (old tasks), it will be detected in resumeTaskFromHistory.
			this._taskToolProtocol = historyItem.toolProtocol
		} else {
			// For new tasks, don't set the mode/apiConfigName yet - wait for async initialization.
			this._taskMode = undefined
			this._taskApiConfigName = undefined
			this._taskApiModelId = undefined // kilocode_change
			// kilocode_change start: a parallel subagent with a dispatch-time
			// provider override must lock its identity BEFORE the async
			// global-state backfill runs; otherwise initializeTaskApiConfigName
			// overwrites the banner/sticky fields with the parent conversation's
			// profile name and model (silent override loss).
			if (subagent?.providerProfileName) {
				this._taskApiConfigName = subagent.providerProfileName
				this._taskApiModelId = this.api?.getModel?.().id
			}
			// kilocode_change end
			this.taskModeReady = this.initializeTaskMode(provider)
			this.taskApiConfigReady = this.initializeTaskApiConfigName(provider)
			TelemetryService.instance.captureTaskCreated(this.taskId)

			// For new tasks, resolve and lock the tool protocol immediately.
			// This ensures the task will continue using this protocol even if
			// user settings change.
			const modelInfo = this.api.getModel().info
			this._taskToolProtocol = resolveToolProtocol(this.apiConfiguration, modelInfo)
		}

		// Initialize the assistant message parser based on the locked tool protocol.
		// For native protocol, tool calls come as tool_call chunks, not XML.
		// For history items without a persisted protocol, we default to XML parser
		// and will update it in resumeTaskFromHistory after detection.
		const effectiveProtocol = this._taskToolProtocol || "xml"
		this.assistantMessageParser = effectiveProtocol !== "native" ? new AssistantMessageParser() : undefined

		this.messageQueueService = new MessageQueueService()
		this.setupTaskProgressFileWatcher()

		this.messageQueueStateChangedHandler = () => {
			this.emit(RooCodeEventName.TaskUserMessage, this.taskId)
			this.providerRef.deref()?.postStateToWebview()
			this.emit("modelChanged") // kilocode_change: Emit modelChanged for virtual quota fallback UI updates
		}

		this.messageQueueService.on("stateChanged", this.messageQueueStateChangedHandler)

		// Listen for provider profile changes to update parser state
		this.setupProviderProfileChangeListener(provider)

		// Only set up diff strategy if diff is enabled.
		if (this.diffEnabled) {
			// Default to old strategy, will be updated if experiment is enabled.
			this.diffStrategy = new MultiSearchReplaceDiffStrategy(this.fuzzyMatchThreshold)

			// Check experiment asynchronously and update strategy if needed.
			provider.getState().then((state) => {
				const isMultiFileApplyDiffEnabled = experiments.isEnabled(
					state.experiments ?? {},
					EXPERIMENT_IDS.MULTI_FILE_APPLY_DIFF,
				)

				if (isMultiFileApplyDiffEnabled) {
					this.diffStrategy = new MultiFileSearchReplaceDiffStrategy(this.fuzzyMatchThreshold)
				}
			})
		}

		this.toolRepetitionDetector = new ToolRepetitionDetector(this.consecutiveMistakeLimit)

		// Initialize todo list if provided
		if (initialTodos && initialTodos.length > 0) {
			this.todoList = initialTodos
		}

		// Initialize debounced token usage emit function
		// Uses debounce with maxWait to achieve throttle-like behavior:
		// - leading: true  - Emit immediately on first call
		// - trailing: true - Emit final state when updates stop
		// - maxWait        - Ensures at most one emit per interval during rapid updates (throttle behavior)
		this.debouncedEmitTokenUsage = debounce(
			(tokenUsage: TokenUsage, toolUsage: ToolUsage) => {
				const tokenChanged = hasTokenUsageChanged(tokenUsage, this.tokenUsageSnapshot)
				const toolChanged = hasToolUsageChanged(toolUsage, this.toolUsageSnapshot)

				if (tokenChanged || toolChanged) {
					this.emit(RooCodeEventName.TaskTokenUsageUpdated, this.taskId, tokenUsage, toolUsage)
					this.tokenUsageSnapshot = tokenUsage
					this.tokenUsageSnapshotAt = this.clineMessages.at(-1)?.ts
					// Deep copy tool usage for snapshot
					this.toolUsageSnapshot = JSON.parse(JSON.stringify(toolUsage))
				}
			},
			this.TOKEN_USAGE_EMIT_INTERVAL_MS,
			{ leading: true, trailing: true, maxWait: this.TOKEN_USAGE_EMIT_INTERVAL_MS },
		)

		onCreated?.(this)

		if (startTask) {
			let startupPromise: Promise<void>
			if (task || images) {
				startupPromise = this.startTask(task, images)
			} else if (historyItem) {
				startupPromise = this.resumeTaskFromHistory()
			} else {
				throw new Error("Either historyItem or task/images must be provided")
			}

			// kilocode_change start: direct construction has no caller-owned startup promise.
			// Always observe it so cancellation while cold-start initialization is pending cannot
			// become an unhandled rejection. Task.create() still returns the original promise.
			void startupPromise.catch((error) => {
				if (this.abort || this.abandoned || this.abortReason === "user_cancelled") {
					return
				}
				console.error(
					`[Task] Failed to start task ${this.taskId}.${this.instanceId}:`,
					error instanceof Error ? error : new Error(String(error)),
				)
			})
			// kilocode_change end
		}
	}

	// kilocode_change start
	private getContext(): vscode.ExtensionContext {
		const context = this.context
		if (!context) {
			throw new Error("Unable to access extension context")
		}
		return context
	}

	/**
	 * Get global storage path for CLI mode when vscode context is not available.
	 * Uses KiloCodePaths utility if available, otherwise falls back to home directory.
	 */
	private getCliGlobalStoragePath(): string {
		// Use the unified global config dir resolver (.deeptask > .kilocode, auto-migrating)
		const cliStoragePath = path.join(getGlobalRooDirectory(), "cli", "global") // kilocode_change: unified config dir

		// Ensure directory exists
		try {
			if (!fs.existsSync(cliStoragePath)) {
				fs.mkdirSync(cliStoragePath, { recursive: true })
			}
		} catch (error) {
			console.error(`[Task] Failed to create CLI storage path ${cliStoragePath}:`, error)
		}

		return cliStoragePath
	}
	// kilocode_change end
	/**
	 * Initialize the task mode from the provider state.
	 * This method handles async initialization with proper error handling.
	 *
	 * ## Flow
	 * 1. Attempts to fetch the current mode from provider state
	 * 2. Sets `_taskMode` to the fetched mode or `defaultModeSlug` if unavailable
	 * 3. Handles errors gracefully by falling back to default mode
	 * 4. Logs any initialization errors for debugging
	 *
	 * ## Error handling
	 * - Network failures when fetching provider state
	 * - Provider not yet initialized
	 * - Invalid state structure
	 *
	 * All errors result in fallback to `defaultModeSlug` to ensure task can proceed.
	 *
	 * @private
	 * @param provider - The ClineProvider instance to fetch state from
	 * @returns Promise that resolves when initialization is complete
	 */
	private async upgradeEvolveModeOnResume(provider: ClineProvider): Promise<void> {
		try {
			const current = this._taskMode
			if (!current) {
				return
			}
			const { isEvolveSlug, resolveLatestEvolve, parseEvolveVersion } = await import(
				"../../shared/evolve-upgrade"
			)
			if (!isEvolveSlug(current)) {
				return
			}
			const customModes = (await provider.customModesManager?.getCustomModes?.()) ?? []
			const currentVersion = parseEvolveVersion(customModes.find((m) => m.slug === current)?.name, current)
			const latest = resolveLatestEvolve(customModes)
			if (!latest || latest.version <= currentVersion || latest.slug === current) {
				return
			}
			this._taskMode = latest.slug
			provider.log?.(
				`[evolve-upgrade] resumed task ${this.taskId}: ${current} -> ${latest.slug} (Evolve-${latest.version})`,
			)
		} catch (error) {
			provider.log?.(
				`[evolve-upgrade] resume upgrade failed: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
	}

	private async initializeTaskMode(provider: ClineProvider): Promise<void> {
		try {
			// kilocode_change start: a subagent's explicit mode override wins;
			// otherwise the task mode falls back to provider state as before.
			if (this.subagent?.mode) {
				this._taskMode = this.subagent.mode
				return
			}
			// kilocode_change end
			const state = await provider.getState()
			let mode = state?.mode || defaultModeSlug
			// kilocode_change start: evolve-N auto-upgrade at conversation start
			// A new root conversation starting in an older evolve-N custom mode (or
			// the base "evolve" mode, which the old ^evolve-(\d+)$ regex never
			// matched) is transparently upgraded to the highest installed evolve-M
			// mode, so the latest evolved prompt is always active from the first
			// message. Child agents (subtasks / subagents / delegated child
			// processes) are excluded: their mode is dictated by the dispatcher.
			// Ranking uses the slug digit; evolve-N must display as Evolve-N.
			if (!this.subagent && !this.parentTaskId && !this.isDelegatedChildProcess) {
				const { isEvolveSlug, resolveLatestEvolve, parseEvolveVersion } = await import(
					"../../shared/evolve-upgrade"
				)
				if (isEvolveSlug(mode)) {
					try {
						const customModes = (await provider.customModesManager?.getCustomModes?.()) ?? []
						const currentVersion = parseEvolveVersion(customModes.find((m) => m.slug === mode)?.name, mode)
						const latest = resolveLatestEvolve(customModes)
						if (latest && latest.version > currentVersion && latest.slug !== mode) {
							await provider.setMode?.(latest.slug)
							mode = latest.slug
						}
					} catch (upgradeError) {
						// Non-fatal: keep the persisted mode when the upgrade check fails.
						provider.log?.(
							`Failed to auto-upgrade evolve mode: ${upgradeError instanceof Error ? upgradeError.message : String(upgradeError)}`,
						)
					}
				}
			}
			// kilocode_change end
			this._taskMode = mode
		} catch (error) {
			// If there's an error getting state, use the default mode
			this._taskMode = defaultModeSlug
			// Use the provider's log method for better error visibility
			const errorMessage = `Failed to initialize task mode: ${error instanceof Error ? error.message : String(error)}`
			provider.log(errorMessage)
		}
	}

	/**
	 * Initialize the task API config name from the provider state.
	 * This method handles async initialization with proper error handling.
	 *
	 * ## Flow
	 * 1. Attempts to fetch the current API config name from provider state
	 * 2. Sets `_taskApiConfigName` to the fetched name or "default" if unavailable
	 * 3. Handles errors gracefully by falling back to "default"
	 * 4. Logs any initialization errors for debugging
	 *
	 * ## Error handling
	 * - Network failures when fetching provider state
	 * - Provider not yet initialized
	 * - Invalid state structure
	 *
	 * All errors result in fallback to "default" to ensure task can proceed.
	 *
	 * @private
	 * @param provider - The ClineProvider instance to fetch state from
	 * @returns Promise that resolves when initialization is complete
	 */
	private async initializeTaskApiConfigName(provider: ClineProvider): Promise<void> {
		try {
			const state = await provider.getState()

			// Avoid clobbering a newer value that may have been set while awaiting provider state
			// (e.g., user switches provider profile immediately after task creation).
			if (this._taskApiConfigName === undefined) {
				if (this.subagent) {
					// kilocode_change: a nameless subagent must not adopt the
					// leftover globally-active provider from an unrelated
					// conversation. Spawn-time identity is locked above when
					// subagent.providerProfileName is set; otherwise stay
					// unnamed so restore/inherit can seed from the parent.
					this._taskApiConfigName = this.subagent.providerProfileName
				} else {
					this._taskApiConfigName = state?.currentApiConfigName ?? "default"
				}
			}
			// kilocode_change: capture the model id the task starts with so later
			// in-profile model switches in another conversation cannot leak here.
			// Subagents keep spawn-time identity; do not copy leftover global model.
			if (this._taskApiModelId === undefined && !this.subagent && state?.apiConfiguration) {
				this._taskApiModelId = getModelId(state.apiConfiguration)
			}
		} catch (error) {
			// If there's an error getting state, use the default profile (unless a newer value was set).
			// Subagents stay unnamed rather than adopting leftover global/"default".
			if (this._taskApiConfigName === undefined && !this.subagent) {
				this._taskApiConfigName = "default"
			}
			// Use the provider's log method for better error visibility
			const errorMessage = `Failed to initialize task API config name: ${error instanceof Error ? error.message : String(error)}`
			provider.log(errorMessage)
		}
	}

	/**
	 * Sets up a listener for provider profile changes to automatically update the parser state.
	 * This ensures the XML/native protocol parser stays synchronized with the current model.
	 *
	 * @private
	 * @param provider - The ClineProvider instance to listen to
	 */
	private setupProviderProfileChangeListener(provider: ClineProvider): void {
		// Only set up listener if provider has the on method (may not exist in test mocks)
		if (typeof provider.on !== "function") {
			return
		}

		this.providerProfileChangeListener = async () => {
			try {
				// kilocode_change start: per-session provider profile stickiness
				// Only the focused task follows global provider profile switches.
				// Background tasks keep their own sticky profiles untouched; when
				// the user refocuses them, focusTask() ->
				// restoreFocusedTaskProviderProfile() re-activates their profile.
				// Without this guard, activating a profile in a new conversation
				// would re-point every running background conversation's API
				// handler at the new profile (silent cross-conversation pollution).
				// Prefer getFocusedChatTask() (pending-aware): while a brand-new
				// conversation is pending (no Task yet) the stack top is still an
				// older conversation, and that older conversation must NOT adopt
				// the model the user is picking for the pending one.
				// Falls back to legacy follow-global behavior for test mocks that
				// do not implement these methods.
				const focusedTask =
					typeof provider.getFocusedChatTask === "function"
						? (provider.getFocusedChatTask() ?? null)
						: typeof provider.getCurrentTask === "function"
							? provider.getCurrentTask()
							: this
				if (focusedTask !== this) {
					return
				}
				// kilocode_change end
				const newState = await provider.getState()
				if (newState?.apiConfiguration) {
					// kilocode_change start: per-session provider profile stickiness
					// Re-check focus after the await: the focused conversation may
					// have changed while state was loading; never apply a foreign
					// profile to this task.
					const focusedTaskAfterAwait =
						typeof provider.getFocusedChatTask === "function"
							? (provider.getFocusedChatTask() ?? null)
							: typeof provider.getCurrentTask === "function"
								? provider.getCurrentTask()
								: this
					if (focusedTaskAfterAwait !== this) {
						return
					}
					// kilocode_change end
					this.updateApiConfiguration(newState.apiConfiguration)
				}
			} catch (error) {
				console.error(
					`[Task#${this.taskId}.${this.instanceId}] Failed to update API configuration on profile change:`,
					error,
				)
			}
		}

		provider.on(RooCodeEventName.ProviderProfileChanged, this.providerProfileChangeListener)
	}

	/**
	 * Wait for the task mode to be initialized before proceeding.
	 * This method ensures that any operations depending on the task mode
	 * will have access to the correct mode value.
	 *
	 * ## When to use
	 * - Before accessing mode-specific configurations
	 * - When switching between tasks with different modes
	 * - Before operations that depend on mode-based permissions
	 *
	 * ## Example usage
	 * ```typescript
	 * // Wait for mode initialization before mode-dependent operations
	 * await task.waitForModeInitialization();
	 * const mode = task.taskMode; // Now safe to access synchronously
	 *
	 * // Or use with getTaskMode() for a one-liner
	 * const mode = await task.getTaskMode(); // Internally waits for initialization
	 * ```
	 *
	 * @returns Promise that resolves when the task mode is initialized
	 * @public
	 */
	public async waitForModeInitialization(): Promise<void> {
		return this.taskModeReady
	}

	/**
	 * Get the task mode asynchronously, ensuring it's properly initialized.
	 * This is the recommended way to access the task mode as it guarantees
	 * the mode is available before returning.
	 *
	 * ## Async behavior
	 * - Internally waits for `taskModeReady` promise to resolve
	 * - Returns the initialized mode or `defaultModeSlug` as fallback
	 * - Safe to call multiple times - subsequent calls return immediately if already initialized
	 *
	 * ## Example usage
	 * ```typescript
	 * // Safe async access
	 * const mode = await task.getTaskMode();
	 * console.log(`Task is running in ${mode} mode`);
	 *
	 * // Use in conditional logic
	 * if (await task.getTaskMode() === 'architect') {
	 *   // Perform architect-specific operations
	 * }
	 * ```
	 *
	 * @returns Promise resolving to the task mode string
	 * @public
	 */
	public async getTaskMode(): Promise<string> {
		await this.taskModeReady
		return this._taskMode || defaultModeSlug
	}

	/**
	 * Get the task mode synchronously. This should only be used when you're certain
	 * that the mode has already been initialized (e.g., after waitForModeInitialization).
	 *
	 * ## When to use
	 * - In synchronous contexts where async/await is not available
	 * - After explicitly waiting for initialization via `waitForModeInitialization()`
	 * - In event handlers or callbacks where mode is guaranteed to be initialized
	 *
	 * ## Example usage
	 * ```typescript
	 * // After ensuring initialization
	 * await task.waitForModeInitialization();
	 * const mode = task.taskMode; // Safe synchronous access
	 *
	 * // In an event handler after task is started
	 * task.on('taskStarted', () => {
	 *   console.log(`Task started in ${task.taskMode} mode`); // Safe here
	 * });
	 * ```
	 *
	 * @throws {Error} If the mode hasn't been initialized yet
	 * @returns The task mode string
	 * @public
	 */
	public get taskMode(): string {
		if (this._taskMode === undefined) {
			throw new Error("Task mode accessed before initialization. Use getTaskMode() or wait for taskModeReady.")
		}

		return this._taskMode
	}

	/**
	 * Wait for the task API config name to be initialized before proceeding.
	 * This method ensures that any operations depending on the task's provider profile
	 * will have access to the correct value.
	 *
	 * ## When to use
	 * - Before accessing provider profile-specific configurations
	 * - When switching between tasks with different provider profiles
	 * - Before operations that depend on the provider profile
	 *
	 * @returns Promise that resolves when the task API config name is initialized
	 * @public
	 */
	public async waitForApiConfigInitialization(): Promise<void> {
		return this.taskApiConfigReady
	}

	/**
	 * Get the task API config name asynchronously, ensuring it's properly initialized.
	 * This is the recommended way to access the task's provider profile as it guarantees
	 * the value is available before returning.
	 *
	 * ## Async behavior
	 * - Internally waits for `taskApiConfigReady` promise to resolve
	 * - Returns the initialized API config name or undefined as fallback
	 * - Safe to call multiple times - subsequent calls return immediately if already initialized
	 *
	 * @returns Promise resolving to the task API config name string or undefined
	 * @public
	 */
	public async getTaskApiConfigName(): Promise<string | undefined> {
		await this.taskApiConfigReady
		return this._taskApiConfigName
	}

	/**
	 * Get the task API config name synchronously. This should only be used when you're certain
	 * that the value has already been initialized (e.g., after waitForApiConfigInitialization).
	 *
	 * ## When to use
	 * - In synchronous contexts where async/await is not available
	 * - After explicitly waiting for initialization via `waitForApiConfigInitialization()`
	 * - In event handlers or callbacks where API config name is guaranteed to be initialized
	 *
	 * Note: Unlike taskMode, this getter does not throw if uninitialized since the API config
	 * name can legitimately be undefined (backward compatibility with tasks created before
	 * this feature was added).
	 *
	 * @returns The task API config name string or undefined
	 * @public
	 */
	public get taskApiConfigName(): string | undefined {
		return this._taskApiConfigName
	}

	/**
	 * Update the task's API config name. This is called when the user switches
	 * provider profiles while a task is active, allowing the task to remember
	 * its new provider profile.
	 *
	 * @param apiConfigName - The new API config name to set
	 * @internal
	 */
	public setTaskApiConfigName(apiConfigName: string | undefined): void {
		this._taskApiConfigName = apiConfigName
	}

	/**
	 * The model this task is bound to (kilocode_change). Used by
	 * `restoreFocusedTaskProviderProfile` to bring the focused parallel
	 * conversation back to its own model after another conversation switched
	 * models inside the same provider profile.
	 */
	public get taskApiModelId(): string | undefined {
		return this._taskApiModelId
	}

	public setTaskApiModelId(apiModelId: string | undefined): void {
		this._taskApiModelId = apiModelId
	}

	static create(options: TaskOptions): [Task, Promise<void>] {
		const instance = new Task({ ...options, startTask: false })
		const { images, task, historyItem } = options
		let promise

		if (images || task) {
			promise = instance.startTask(task, images)
		} else if (historyItem) {
			promise = instance.resumeTaskFromHistory()
		} else {
			throw new Error("Either historyItem or task/images must be provided")
		}

		return [instance, promise]
	}

	// API Messages

	private async getSavedApiConversationHistory(): Promise<ApiMessage[]> {
		return readApiMessages({ taskId: this.taskId, globalStoragePath: this.globalStoragePath })
	}

	/**
	 * Prevent a superseded task instance from publishing late stream or tool state.
	 * Forced writes are reserved for the synchronous rewind that establishes the
	 * replacement task's durable UI/API prefix.
	 */
	public freezeHistoryPersistenceForBranchReplacement(): void {
		this.allowPendingHistoryWritesAfterAbort = false
		this.historyPersistenceFrozen = true
		this.apiConversationHistoryRevision++
	}

	private async addToApiConversationHistory(message: Anthropic.MessageParam, reasoning?: string) {
		if (this.historyPersistenceFrozen) {
			return
		}
		// Capture the encrypted_content / thought signatures from the provider (e.g., OpenAI Responses API, Google GenAI) if present.
		// We only persist data reported by the current response body.
		const handler = this.api as ApiHandler & {
			getResponseId?: () => string | undefined
			getEncryptedContent?: () => { encrypted_content: string; id?: string } | undefined
			getThoughtSignature?: () => string | undefined
			getSummary?: () => any[] | undefined
			getReasoningDetails?: () => any[] | undefined
		}

		if (message.role === "assistant") {
			const responseId = handler.getResponseId?.()
			const reasoningData = handler.getEncryptedContent?.()
			const thoughtSignature = handler.getThoughtSignature?.()
			const reasoningSummary = handler.getSummary?.()
			const reasoningDetails = handler.getReasoningDetails?.()

			// Only Anthropic's API expects/validates the special `thinking` content block signature.
			// Other providers (notably Gemini 3) use different signature semantics (e.g. `thoughtSignature`)
			// and require round-tripping the signature in their own format.
			const modelId = getModelId(this.apiConfiguration)
			const apiProtocol = getApiProtocol(this.apiConfiguration.apiProvider, modelId)
			const isAnthropicProtocol = apiProtocol === "anthropic"

			// Start from the original assistant message
			const messageWithTs: any = {
				...message,
				...(responseId ? { id: responseId } : {}),
				ts: Date.now(),
			}

			// Store reasoning_details array if present (for models like Gemini 3)
			if (reasoningDetails) {
				messageWithTs.reasoning_details = reasoningDetails
			}

			// kilocode_change start: DeepSeek thinking responses require the exact
			// reasoning_content to be replayed with the assistant tool-call message.
			// Dynamic DeepSeek model IDs do not necessarily contain "reasoner", so the
			// provider plus an actually received reasoning stream is the reliable gate.
			if (this.apiConfiguration.apiProvider === "deepseek" && reasoning) {
				messageWithTs.reasoning_content = reasoning
			}
			// kilocode_change end

			// Store provider-replayable reasoning only. Plain reasoning text from
			// OpenAI-compatible providers is display metadata, not valid Anthropic-style
			// conversation content, and replaying it can cause provider errors.
			if (isAnthropicProtocol && reasoning && thoughtSignature && !reasoningDetails) {
				// Anthropic provider with extended thinking: Store as proper `thinking` block
				// This format passes through anthropic-filter.ts and is properly round-tripped
				// for interleaved thinking with tool use (required by Anthropic API)
				const thinkingBlock = {
					type: "thinking",
					thinking: reasoning,
					signature: thoughtSignature,
				}

				if (typeof messageWithTs.content === "string") {
					messageWithTs.content = [
						thinkingBlock,
						{ type: "text", text: messageWithTs.content } satisfies Anthropic.Messages.TextBlockParam,
					]
				} else if (Array.isArray(messageWithTs.content)) {
					messageWithTs.content = [thinkingBlock, ...messageWithTs.content]
				} else if (!messageWithTs.content) {
					messageWithTs.content = [thinkingBlock]
				}
			} else if (reasoningData?.encrypted_content) {
				// OpenAI Native encrypted reasoning
				const reasoningBlock = {
					type: "reasoning",
					summary: [] as any[],
					encrypted_content: reasoningData.encrypted_content,
					...(reasoningData.id ? { id: reasoningData.id } : {}),
				}

				if (typeof messageWithTs.content === "string") {
					messageWithTs.content = [
						reasoningBlock,
						{ type: "text", text: messageWithTs.content } satisfies Anthropic.Messages.TextBlockParam,
					]
				} else if (Array.isArray(messageWithTs.content)) {
					messageWithTs.content = [reasoningBlock, ...messageWithTs.content]
				} else if (!messageWithTs.content) {
					messageWithTs.content = [reasoningBlock]
				}
			}

			// For non-Anthropic providers (e.g., Gemini 3), persist the thought signature as its own
			// content block so converters can attach it back to the correct provider-specific fields.
			// Note: For Anthropic extended thinking, the signature is already included in the thinking block above.
			if (thoughtSignature && !isAnthropicProtocol) {
				const thoughtSignatureBlock = {
					type: "thoughtSignature",
					thoughtSignature,
				}

				if (typeof messageWithTs.content === "string") {
					messageWithTs.content = [
						{ type: "text", text: messageWithTs.content } satisfies Anthropic.Messages.TextBlockParam,
						thoughtSignatureBlock,
					]
				} else if (Array.isArray(messageWithTs.content)) {
					messageWithTs.content = [...messageWithTs.content, thoughtSignatureBlock]
				} else if (!messageWithTs.content) {
					messageWithTs.content = [thoughtSignatureBlock]
				}
			}

			this.apiConversationHistory.push(messageWithTs)
		} else {
			// For user messages, validate and fix tool_result IDs against the previous assistant message
			const validatedMessage = validateAndFixToolResultIds(message, this.apiConversationHistory)
			const messageWithTs = { ...validatedMessage, ts: Date.now() }
			this.apiConversationHistory.push(messageWithTs)
		}

		await this.saveApiConversationHistory()
	}

	async overwriteApiConversationHistory(newHistory: ApiMessage[], options: { force?: boolean } = {}) {
		if (this.historyPersistenceFrozen && !options.force) {
			return
		}

		this.apiConversationHistory = newHistory
		await this.saveApiConversationHistory(options)
	}

	/**
	 * Flush any pending tool results to the API conversation history.
	 *
	 * This is critical for native tool protocol when the task is about to be
	 * delegated (e.g., via new_task). Before delegation, if other tools were
	 * called in the same turn before new_task, their tool_result blocks are
	 * accumulated in `userMessageContent` but haven't been saved to the API
	 * history yet. If we don't flush them before the parent is disposed,
	 * the API conversation will be incomplete and cause 400 errors when
	 * the parent resumes (missing tool_result for tool_use blocks).
	 *
	 * NOTE: The assistant message is typically already in history by the time
	 * tools execute (added in recursivelyMakeClineRequests after streaming completes).
	 * So we usually only need to flush the pending user message with tool_results.
	 */
	public async flushPendingToolResultsToHistory(): Promise<void> {
		// A branch-replacement rewind owns the durable history boundary. Pending
		// results from the discarded loop are intentionally not replayed into it.
		if (this.historyPersistenceFrozen || this.userMessageContent.length === 0) {
			return
		}

		// Save the user message with tool_result blocks
		const userMessage: Anthropic.MessageParam = {
			role: "user",
			content: this.userMessageContent,
		}

		// Validate and fix tool_result IDs against the previous assistant message
		const validatedMessage = validateAndFixToolResultIds(userMessage, this.apiConversationHistory)
		const userMessageWithTs = { ...validatedMessage, ts: Date.now() }
		this.apiConversationHistory.push(userMessageWithTs as ApiMessage)

		await this.saveApiConversationHistory()

		// Clear the pending content since it's now saved
		this.userMessageContent = []
	}

	// kilocode_change start
	private async appendCondenseDebugEvent(event: Record<string, unknown>): Promise<void> {
		try {
			const taskDir = await getTaskDirectoryPath(this.globalStoragePath, this.taskId)
			await fsp.mkdir(taskDir, { recursive: true })

			const model = this.api.getModel()
			const entry = {
				timestamp: new Date().toISOString(),
				taskId: this.taskId,
				instanceId: this.instanceId,
				workspace: this.cwd,
				apiProvider: this.apiConfiguration.apiProvider,
				modelId: model.id ?? getModelId(this.apiConfiguration),
				...event,
			}

			await fsp.appendFile(
				path.join(taskDir, "context_condense_debug.jsonl"),
				`${JSON.stringify(entry)}\n`,
				"utf8",
			)
		} catch (error) {
			console.warn(`[Task#${this.taskId}] Failed to write context condense debug log:`, error)
		}
	}

	private async appendContextManagementDebugResult(
		trigger: "automatic" | "forced",
		result: ContextManagementResult,
		transaction: { canCommit: boolean; reusedInFlight: boolean },
	): Promise<void> {
		const outcome = transaction.reusedInFlight
			? "reused_in_flight"
			: !result.error && !transaction.canCommit
				? "stale_discarded"
				: result.error
					? "error"
					: result.summary
						? "condensed"
						: result.truncationId
							? "sliding_window_truncation"
							: "unchanged"

		await this.appendCondenseDebugEvent({
			phase: "context_management_result",
			trigger,
			outcome,
			canCommit: transaction.canCommit,
			reusedInFlight: transaction.reusedInFlight,
			error: result.error,
			condenseError: result.condenseError,
			prevContextTokens: result.prevContextTokens,
			newContextTokens: result.newContextTokens,
			newContextTokensAfterTruncation: result.newContextTokensAfterTruncation,
			messagesBefore: this.apiConversationHistory.length,
			messagesAfter: result.messages.length,
			messagesRemoved: result.messagesRemoved,
			condenseId: result.condenseId,
			truncationId: result.truncationId,
			summaryLength: result.summary?.length ?? 0,
		})
	}
	// kilocode_change end

	// kilocode_change start
	private async manageContextOnce(
		options: Parameters<typeof manageContext>[0],
	): Promise<{ result: ContextManagementResult; canCommit: boolean; reusedInFlight: boolean }> {
		const historyAtManagementStart = this.apiConversationHistory
		const historySnapshot = historyAtManagementStart.slice()
		const historyRevisionAtManagementStart = this.apiConversationHistoryRevision
		const inFlightManagement = this.contextManagementInFlight
		// Context management must operate on an immutable array snapshot. The live task
		// may append tool/user turns while the provider is producing the summary.
		const managementPromise = inFlightManagement ?? manageContext({ ...options, messages: historySnapshot })

		if (!inFlightManagement) {
			this.contextManagementInFlight = managementPromise
			const clearInFlightManagement = () => {
				if (this.contextManagementInFlight === managementPromise) {
					this.contextManagementInFlight = undefined
				}
			}
			void managementPromise.then(clearInFlightManagement, clearInFlightManagement)
		}

		const result = await managementPromise
		if (inFlightManagement) {
			return { result, reusedInFlight: true, canCommit: false }
		}

		const historyIsUnchanged =
			this.apiConversationHistory === historyAtManagementStart &&
			this.apiConversationHistoryRevision === historyRevisionAtManagementStart
		if (historyIsUnchanged) {
			return { result, reusedInFlight: false, canCommit: true }
		}

		// Appending messages is safe to rebase: the summary rewrites only the immutable
		// prefix it was created from, and the exact new suffix remains visible after it.
		// This prevents a long summary request from being discarded on every active tool
		// turn, which otherwise leaves the old token baseline and causes a condense storm.
		const liveHistory = this.apiConversationHistory
		const hasUnchangedPrefix =
			liveHistory === historyAtManagementStart &&
			liveHistory.length >= historySnapshot.length &&
			historySnapshot.every((message, index) => liveHistory[index] === message)
		if (hasUnchangedPrefix && !result.error && result.messages !== historySnapshot) {
			return {
				result: {
					...result,
					messages: [...result.messages, ...liveHistory.slice(historySnapshot.length)],
				},
				reusedInFlight: false,
				canCommit: true,
			}
		}

		return { result, reusedInFlight: false, canCommit: false }
	}
	// kilocode_change end

	private async saveApiConversationHistory(options: { force?: boolean } = {}) {
		if (this.historyPersistenceFrozen && !options.force) {
			return
		}

		// Every persisted mutation invalidates in-flight history rewrites. Capture a
		// snapshot and serialize writes so an already-started old save completes before
		// the forced rewind commit, never after it.
		this.apiConversationHistoryRevision++
		const messages = [...this.apiConversationHistory]
		const force = options.force === true
		const write = async () => {
			if (this.historyPersistenceFrozen && !force && !this.allowPendingHistoryWritesAfterAbort) {
				return
			}

			try {
				await saveApiMessages({
					messages,
					taskId: this.taskId,
					globalStoragePath: this.globalStoragePath,
				})

				// kilocode_change start
				// Post directly to webview for CLI to react to file save.
				// This must not prevent saving history or emitting usage events if
				// storage is unavailable (e.g., during unit tests).
				try {
					const taskDir = await getTaskDirectoryPath(this.globalStoragePath, this.taskId)
					const filePath = path.join(taskDir, GlobalFileNames.apiConversationHistory)
					const provider = this.providerRef.deref()
					if (provider) {
						await provider.postMessageToWebview({
							type: "apiMessagesSaved",
							payload: [this.taskId, filePath],
						})
					}
				} catch (error) {
					console.warn("Failed to notify webview about saved API messages:", error)
				}
				await this.confirmPendingSubagentInboxDelivery(messages)
				// kilocode_change end
			} catch (error) {
				// In the off chance this fails, we don't want to stop the task.
				console.error("Failed to save API conversation history:", error)
			}
		}

		this.apiConversationHistorySaveChain = this.apiConversationHistorySaveChain
			.catch((error) => console.error("Failed to serialize API history save:", error))
			.then(write)
		await this.apiConversationHistorySaveChain
	}

	// kilocode_change start: mark inbox delivered only after API history with
	// the inbox marker is on disk. Never confirm from in-memory pushToolResult.
	private async confirmPendingSubagentInboxDelivery(messages: Array<{ content?: unknown }>): Promise<void> {
		const pending = this.pendingSubagentInboxDelivery
		const pendingConfirmed = pending?.childSessionIds.filter((id) => messagesContainInboxMarker(messages, id)) ?? []
		if (pendingConfirmed.length === 0 && !this.globalStoragePath) {
			return
		}
		try {
			const confirmed = await confirmInboxDeliveryFromMessages({
				globalStoragePath: this.globalStoragePath,
				parentTaskId: this.taskId,
				parentInstanceId: this.instanceId,
				messages,
				toolUseId: pending?.toolUseId,
			})
			if (pending) {
				const remaining = pending.childSessionIds.filter((id) => !confirmed.includes(id))
				this.pendingSubagentInboxDelivery =
					remaining.length > 0 ? { ...pending, childSessionIds: remaining } : undefined
			}
		} catch (error) {
			const message =
				error instanceof SubagentResultInboxError
					? error.message
					: error instanceof Error
						? error.message
						: String(error)
			console.error("[Task] failed to confirm subagent inbox delivery after API history save:", message, error)
		}
	}

	private extractChildInboxResult(messages: ClineMessage[]): string | undefined {
		const completion = [...messages]
			.reverse()
			.find(
				(message) =>
					message.type === "say" &&
					message.say === "completion_result" &&
					message.partial !== true &&
					!!message.text?.trim(),
			)
		if (completion?.text?.trim()) {
			return completion.text
		}
		const lastText = [...messages]
			.reverse()
			.find(
				(message) =>
					message.type === "say" &&
					(message.say === "text" || message.say === "subtask_result") &&
					message.partial !== true &&
					!!message.text?.trim(),
			)
		return lastText?.text?.trim() || undefined
	}

	/**
	 * Child completion used to wait for ParallelManager's in-memory runPromise.
	 * After a host restart that chain is gone, so a finished child must write
	 * the parent inbox itself as soon as a durable completion_result is saved.
	 */
	private async persistChildInboxIfCompleted(messages: ClineMessage[]): Promise<void> {
		if (!this.parentTaskId || !this.globalStoragePath || (!this.subagent && !this.isDelegatedChildProcess)) {
			return
		}
		const result = this.extractChildInboxResult(messages)
		if (!result) {
			return
		}
		const session = this.providerRef.deref()?.parallelManager?.getSession(this.taskId)
		try {
			await persistSubagentResult({
				globalStoragePath: this.globalStoragePath,
				parentTaskId: this.parentTaskId,
				parentInstanceId: session?.parentInstanceId,
				childSessionId: this.subagent?.sessionId ?? this.taskId,
				childTaskId: this.taskId,
				label: session?.info.label ?? this.taskId,
				status: "completed",
				result,
				workspaceName: session?.info.workspaceName,
				branch: session?.info.branch,
				toolCallId: session?.toolCallId,
			})
			if (session) {
				session.info.status = "completed"
				session.info.result = result
				await this.providerRef
					.deref()
					?.parallelManager?.notifyLiveParentOfChildSettlement?.(this.taskId, this.parentTaskId, result)
			}
		} catch (error) {
			const message =
				error instanceof SubagentResultInboxError
					? error.message
					: error instanceof Error
						? error.message
						: String(error)
			console.error("[Task] failed to persist child inbox on completion:", message, error)
		}
	}

	private async injectUndeliveredSubagentInbox(
		userContent: Anthropic.Messages.ContentBlockParam[],
		history: ApiMessage[],
	): Promise<Anthropic.Messages.ContentBlockParam[]> {
		if (!this.globalStoragePath) {
			return userContent
		}
		let entries
		try {
			entries = undeliveredEntries(await listInboxEntries(this.globalStoragePath, this.taskId))
		} catch (error) {
			const message =
				error instanceof SubagentResultInboxError
					? error.message
					: error instanceof Error
						? error.message
						: String(error)
			console.error("[Task] failed to read subagent result inbox on resume:", message, error)
			return addOrMergeUserContent(userContent, [
				{
					type: "text",
					text: `[SUBAGENT INBOX RECOVERY ERROR] ${message}`,
				},
			])
		}
		if (entries.length === 0) {
			return userContent
		}
		const scanMessages = [...history, { content: userContent }]
		const lastAssistant = [...history].reverse().find((message) => message.role === "assistant")
		const existingToolResultIds = userContent
			.filter((block) => block.type === "tool_result")
			.map((block) => (block as Anthropic.ToolResultBlockParam).tool_use_id)
		const existingToolResultTextById: Record<string, string> = {}
		for (const block of userContent) {
			if (block.type !== "tool_result") {
				continue
			}
			const result = block as Anthropic.ToolResultBlockParam
			existingToolResultTextById[result.tool_use_id] = toolResultText(result)
		}
		const injection = buildInboxResumeInjection({
			entries,
			messages: scanMessages,
			assistantToolUses: extractAssistantToolUses(lastAssistant),
			existingToolResultIds,
			existingToolResultTextById,
		})
		if (injection.childSessionIds.length === 0) {
			return userContent
		}
		let next = [...userContent]
		for (const native of injection.nativeResults) {
			const existingIndex = next.findIndex(
				(block) => block.type === "tool_result" && block.tool_use_id === native.toolUseId,
			)
			const replacement: Anthropic.ToolResultBlockParam = {
				type: "tool_result",
				tool_use_id: native.toolUseId,
				content: native.content,
			}
			if (existingIndex >= 0) {
				const existing = next[existingIndex] as Anthropic.ToolResultBlockParam
				const existingText = toolResultText(existing)
				if (!existingText || isInterruptedToolResultText(existingText)) {
					next[existingIndex] = replacement
				}
			} else {
				next.push(replacement)
			}
		}
		if (injection.userText) {
			next = addOrMergeUserContent(next, [{ type: "text", text: injection.userText }])
		}
		this.pendingSubagentInboxDelivery = {
			childSessionIds: [
				...new Set([
					...(this.pendingSubagentInboxDelivery?.childSessionIds ?? []),
					...injection.childSessionIds,
				]),
			],
			toolUseId: injection.nativeResults[0]?.toolUseId ?? this.pendingSubagentInboxDelivery?.toolUseId,
		}
		return next
	}
	// kilocode_change end

	// Cline Messages

	private async getSavedClineMessages(): Promise<ClineMessage[]> {
		return readTaskMessages({ taskId: this.taskId, globalStoragePath: this.globalStoragePath })
	}

	/** Load persisted chat without starting inference. Used by extra windows that only mirror a live task. */
	public async hydratePersistedMessages(): Promise<void> {
		// Mirror windows only need the UI transcript. Parsing api_conversation_history
		// here clones ~100MB into a non-inference host and is the remaining amplifier
		// after postState omit. Resume still loads the API transcript for model I/O.
		this.clineMessages = await this.getSavedClineMessages()
		this.clineMessagesEpoch += 1
		// abort/dispose tears down EXTRA/task watchers. Extra windows and
		// rehydrated hosts must listen again so unsaved editor edits still project.
		this.setupTaskProgressFileWatcher()
	}

	private async addToClineMessages(message: ClineMessage) {
		if (this.historyPersistenceFrozen) {
			return
		}

		if (this.clineMessages.at(-1) !== message) {
			this.clineMessages.push(message)
		}
		// kilocode_change start: parallel subagents route messages to their session sink
		if (this.subagent) {
			this.subagent.manager.recordMessageCreated(this.subagent.sessionId, message)
			// kilocode_change: when the subagent is the FOCUSED conversation
			// (auto-jump after dispatch), also stream into the main chat view so
			// the user watching the child session sees live output.
			const provider = this.providerRef.deref()
			if (provider?.shouldBroadcastTaskToChat?.(this) === true) {
				await provider?.postMessageToWebview?.({ type: "messageUpdated", clineMessage: message })
			}
		} else {
			const provider = this.providerRef.deref()
			provider?.syncLiveTask?.(this)
			if (provider?.shouldBroadcastTaskToChat?.(this) !== false) {
				// kilocode_change: memory optimization — post the single new
				// message incrementally instead of cloning the whole state
				// (incl. the full clineMessages array) through postStateToWebview
				// for every message in long conversations. The webview appends
				// messages newer than its tail via the messageUpdated handler;
				// full-state pushes still happen for ask panels, todo updates,
				// task switches, and every other state-mutating flow, so the
				// snapshot path remains the authoritative fallback.
				await provider?.postMessageToWebview?.({ type: "messageUpdated", clineMessage: message })
			}
		}
		// kilocode_change end
		this.emit(RooCodeEventName.Message, { action: "created", message })
		await this.saveClineMessages()

		// kilocode_change start: no cloud service
		// const shouldCaptureMessage = message.partial !== true && CloudService.isEnabled()

		// if (shouldCaptureMessage) {
		// 	CloudService.instance.captureEvent({
		// 		event: TelemetryEventName.TASK_MESSAGE,
		// 		properties: { taskId: this.taskId, message },
		// 	})
		// }
		// kilocode_change end
	}

	public async overwriteClineMessages(newMessages: ClineMessage[], options: { force?: boolean } = {}) {
		if (this.historyPersistenceFrozen && !options.force) {
			return
		}

		this.clineMessages = newMessages
		this.clineMessagesEpoch += 1
		restoreTodoListForTask(this)
		await this.saveClineMessages(options)

		// When overwriting messages (e.g., during task resume), repopulate the cloud sync tracking Set
		// with timestamps from all non-partial messages to prevent re-syncing previously synced messages
		this.cloudSyncedMessageTimestamps.clear()
		for (const msg of newMessages) {
			if (msg.partial !== true) {
				this.cloudSyncedMessageTimestamps.add(msg.ts)
			}
		}
	}

	private async updateClineMessage(message: ClineMessage) {
		if (this.historyPersistenceFrozen) {
			return
		}

		// kilocode_change start: parallel subagents route message updates to their session sink
		if (this.subagent) {
			this.subagent.manager.recordMessageUpdated(this.subagent.sessionId, message)
			// kilocode_change: focused subagents also stream updates into the chat view.
			const provider = this.providerRef.deref()
			if (provider?.shouldBroadcastTaskToChat?.(this) === true) {
				await provider?.postMessageToWebview({ type: "messageUpdated", clineMessage: message })
			}
		} else {
			const provider = this.providerRef.deref()
			provider?.syncLiveTask?.(this)
			if (provider?.shouldBroadcastTaskToChat?.(this) !== false) {
				await provider?.postMessageToWebview({ type: "messageUpdated", clineMessage: message })
			}
		}
		// kilocode_change end
		this.emit(RooCodeEventName.Message, { action: "updated", message })

		// Check if we should sync to cloud and haven't already synced this message
		const shouldCaptureMessage = message.partial !== true && CloudService.isEnabled()
		const hasNotBeenSynced = !this.cloudSyncedMessageTimestamps.has(message.ts)

		// kilocode_change start: no cloud service
		// if (shouldCaptureMessage && hasNotBeenSynced) {
		// 	CloudService.instance.captureEvent({
		// 		event: TelemetryEventName.TASK_MESSAGE,
		// 		properties: { taskId: this.taskId, message },
		// 	})
		// 	// Track that this message has been synced to cloud
		// 	this.cloudSyncedMessageTimestamps.add(message.ts)
		// }
		// kilocode_change end
	}

	private async saveClineMessages(options: { force?: boolean } = {}) {
		if (this.historyPersistenceFrozen && !options.force) {
			return
		}

		const messages = [...this.clineMessages]
		const force = options.force === true
		const write = async () => {
			if (this.historyPersistenceFrozen && !force && !this.allowPendingHistoryWritesAfterAbort) {
				return
			}

			try {
				await saveTaskMessages({
					messages,
					taskId: this.taskId,
					globalStoragePath: this.globalStoragePath,
				})

				if (this._taskApiConfigName === undefined) {
					await this.taskApiConfigReady
				}

				// kilocode_change start
				// Post directly to webview for CLI to react to file save.
				// Keep this isolated so filesystem issues don't prevent token usage
				// updates (important for unit tests and degraded environments).
				try {
					const taskDir = await getTaskDirectoryPath(this.globalStoragePath, this.taskId)
					const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
					const provider = this.providerRef.deref()
					if (provider) {
						await provider.postMessageToWebview({
							type: "taskMessagesSaved",
							payload: [this.taskId, filePath],
						})
					}
				} catch (error) {
					console.warn("Failed to notify webview about saved task messages:", error)
				}
				// kilocode_change end

				const { historyItem, tokenUsage } = await taskMetadata({
					taskId: this.taskId,
					rootTaskId: this.rootTaskId,
					parentTaskId: this.parentTaskId,
					taskNumber: this.taskNumber,
					messages,
					globalStoragePath: this.globalStoragePath,
					workspace: this.cwd,
					mode: this._taskMode || defaultModeSlug, // Use the task's own mode, not the current provider mode.
					apiConfigName: this._taskApiConfigName, // Use the task's own provider profile, not the current provider profile.
					apiModelId: this._taskApiModelId ?? getModelId(this.apiConfiguration), // kilocode_change: sticky model isolation
					taskProgressFilePath: this.taskProgressFilePath,
					taskProgressInstanceId: this.taskProgressInstanceId,
					initialStatus: this.continuationStatusOverride ?? this.initialStatus,
					toolProtocol: this._taskToolProtocol, // Persist the locked tool protocol.
				})

				// Emit token/tool usage updates using debounced function
				// The debounce with maxWait ensures:
				// - Immediate first emit (leading: true)
				// - At most one emit per interval during rapid updates (maxWait)
				// - Final state is emitted when updates stop (trailing: true)
				this.debouncedEmitTokenUsage(tokenUsage, this.toolUsage)

				await this.providerRef.deref()?.updateTaskHistory(historyItem)
				await this.persistChildInboxIfCompleted(messages)
			} catch (error) {
				console.error("Failed to save messages:", error)
			}
		}

		this.clineMessagesSaveChain = this.clineMessagesSaveChain
			.catch((error) => console.error("Failed to serialize UI history save:", error))
			.then(write)
		await this.clineMessagesSaveChain
	}

	// kilocode_change start: used by webview routing to inspect pending ask kinds
	public findMessageByTimestamp(ts: number): ClineMessage | undefined {
		// kilocode_change end
		for (let i = this.clineMessages.length - 1; i >= 0; i--) {
			if (this.clineMessages[i].ts === ts) {
				return this.clineMessages[i]
			}
		}

		return undefined
	}

	async nextClineMessageTimestamp_kilocode() {
		let ts = Date.now()
		while (ts <= (this.clineMessages?.at(-1)?.ts ?? 0)) {
			console.warn("nextClineMessageTimeStamp: timestamp already taken", ts)
			await new Promise<void>((resolve) => setTimeout(() => resolve(), 1))
			ts = Date.now()
		}
		return ts
	}

	// Note that `partial` has three valid states true (partial message),
	// false (completion of partial message), undefined (individual complete
	// message).
	async ask(
		type: ClineAsk,
		text?: string,
		partial?: boolean,
		progressStatus?: ToolProgressStatus,
		isProtected?: boolean,
	): Promise<{ response: ClineAskResponse; text?: string; images?: string[] }> {
		// If this Cline instance was aborted by the provider, then the only
		// thing keeping us alive is a promise still running in the background,
		// in which case we don't want to send its result to the webview as it
		// is attached to a new instance of Cline now. So we can safely ignore
		// the result of any active promises, and this class will be
		// deallocated. (Although we set Cline = undefined in provider, that
		// simply removes the reference to this instance, but the instance is
		// still alive until this promise resolves or rejects.)
		if (this.abort) {
			throw new Error(`[KiloCode#ask] task ${this.taskId}.${this.instanceId} aborted`)
		}

		let askTs: number

		if (partial !== undefined) {
			const lastMessage = this.clineMessages.at(-1)

			const isUpdatingPreviousPartial =
				lastMessage && lastMessage.partial && lastMessage.type === "ask" && lastMessage.ask === type

			if (partial) {
				if (isUpdatingPreviousPartial) {
					// Existing partial message, so update it.
					lastMessage.text = text
					lastMessage.partial = partial
					lastMessage.progressStatus = progressStatus
					lastMessage.isProtected = isProtected
					// TODO: Be more efficient about saving and posting only new
					// data or one whole message at a time so ignore partial for
					// saves, and only post parts of partial message instead of
					// whole array in new listener.
					this.updateClineMessage(lastMessage)
					// console.log("Task#ask: current ask promise was ignored (#1)")
					throw new AskIgnoredError("updating existing partial")
				} else {
					// This is a new partial message, so add it with partial
					// state.
					askTs = await this.nextClineMessageTimestamp_kilocode()
					this.lastMessageTs = askTs
					await this.addToClineMessages({ ts: askTs, type: "ask", ask: type, text, partial, isProtected })
					// console.log("Task#ask: current ask promise was ignored (#2)")
					throw new AskIgnoredError("new partial")
				}
			} else {
				if (isUpdatingPreviousPartial) {
					// This is the complete version of a previously partial
					// message, so replace the partial with the complete version.
					this.askResponse = undefined
					this.askResponseText = undefined
					this.askResponseImages = undefined

					// Bug for the history books:
					// In the webview we use the ts as the chatrow key for the
					// virtuoso list. Since we would update this ts right at the
					// end of streaming, it would cause the view to flicker. The
					// key prop has to be stable otherwise react has trouble
					// reconciling items between renders, causing unmounting and
					// remounting of components (flickering).
					// The lesson here is if you see flickering when rendering
					// lists, it's likely because the key prop is not stable.
					// So in this case we must make sure that the message ts is
					// never altered after first setting it.
					askTs = lastMessage.ts
					this.lastMessageTs = askTs
					lastMessage.text = text
					lastMessage.partial = false
					lastMessage.progressStatus = progressStatus
					lastMessage.isProtected = isProtected
					await this.saveClineMessages()
					this.updateClineMessage(lastMessage)
				} else {
					// This is a new and complete message, so add it like normal.
					this.askResponse = undefined
					this.askResponseText = undefined
					this.askResponseImages = undefined
					askTs = await this.nextClineMessageTimestamp_kilocode() // kilocode_change
					this.lastMessageTs = askTs
					await this.addToClineMessages({ ts: askTs, type: "ask", ask: type, text, isProtected })
				}
			}
		} else {
			// This is a new non-partial message, so add it like normal.
			this.askResponse = undefined
			this.askResponseText = undefined
			this.askResponseImages = undefined
			askTs = await this.nextClineMessageTimestamp_kilocode() // kilocode_change
			this.lastMessageTs = askTs
			await this.addToClineMessages({ ts: askTs, type: "ask", ask: type, text, isProtected })
		}

		// kilocode_change start: auto-answer for asks that can never reach a human
		// (1) Forked agent-runtime child processes (isDelegatedChildProcess): a
		// resume_task / resume_completed_task ask issued during a delegated
		// child's history restoration has no user to answer it — the child
		// would hang forever, blocking dispatch_subagents' allSettled.
		// Self-answer so the child proceeds autonomously with its original
		// task text.
		// DEFECT S (9.2.8): in-process parallel subagents (this.subagent) were
		// ALSO auto-answered here, which resurrected a STOPPED subagent the
		// moment the user merely VIEWED its conversation: rail click ->
		// focusTask -> createTaskWithHistoryItem -> resumeTaskFromHistory ->
		// ask(resume_task) -> auto-answered with metadata.task -> inference
		// restarted with the parent's prompt shown as a user message. In-process
		// subagent conversations DO have a user (the rail viewer), so they now
		// keep the normal Resume/Terminate UI instead of silently reviving.
		if (this.isDelegatedChildProcess && (type === "resume_task" || type === "resume_completed_task")) {
			const autoAnswer = this.metadata?.task?.slice(0, 200) || "Continue the assigned subagent task."
			this.handleWebviewAskResponse("messageResponse", autoAnswer, undefined)
			const result = { response: this.askResponse!, text: autoAnswer, images: undefined }
			this.askResponse = undefined
			this.askResponseText = undefined
			this.askResponseImages = undefined
			return result
		}
		if (type === "followup" && text && !partial) {
			try {
				const state = await this.providerRef.deref()?.getState()
				if (state?.yoloMode) {
					// Parse the follow-up JSON to extract suggestions
					const followUpData = JSON.parse(text)
					if (
						followUpData.suggest &&
						Array.isArray(followUpData.suggest) &&
						followUpData.suggest.length > 0
					) {
						// Auto-select the first suggestion
						const firstSuggestion = followUpData.suggest[0]
						const autoAnswer = firstSuggestion.answer || firstSuggestion

						// Immediately set the response as if the user clicked the first suggestion
						this.handleWebviewAskResponse("messageResponse", autoAnswer, undefined)

						// Return immediately with the auto-selected answer
						const result = { response: this.askResponse!, text: autoAnswer, images: undefined }
						this.askResponse = undefined
						this.askResponseText = undefined
						this.askResponseImages = undefined
						return result
					}
				}
			} catch (error) {
				// If parsing fails or YOLO check fails, continue with normal flow
				console.warn("Failed to auto-answer follow-up question in YOLO mode:", error)
			}
		}
		// kilocode_change end
		let timeouts: NodeJS.Timeout[] = []
		// kilocode_change start
		const clearPendingWebviewAsk = () => {
			if (this.pendingWebviewAskTs === askTs) {
				this.pendingWebviewAskTs = undefined
			}
		}
		// kilocode_change end

		// Automatically approve if the ask according to the user's settings.
		const provider = this.providerRef.deref()
		const state = provider ? await provider.getState() : undefined
		// kilocode_change start: parallel subagents never reach the main approval UI;
		// they run sandboxed in their own workspace (or read-only) so every ask is
		// resolved automatically using an all-approvals state override.
		// DEFECT S round 2 (9.2.7): resume_task / resume_completed_task asks for
		// in-process subagents must NEVER be auto-approved. Auto-approving them is
		// equivalent to clicking "Continue" on the user's behalf — merely VIEWING a
		// cancelled subagent conversation (rail click -> focusTask ->
		// resumeTaskFromHistory -> ask(resume_task)) resurrected its inference.
		// Design axiom: user cancellation is the terminal intent; the ONLY way a
		// cancelled subagent runs again is an explicit user "Continue" answer.
		const isResumeAsk = type === "resume_task" || type === "resume_completed_task"
		const effectiveState = this.subagent && !isResumeAsk ? subagentAutoApprovalState(state) : state
		const approval = await checkAutoApproval({ state: effectiveState, ask: type, text, isProtected })
		if (this.subagent && approval.decision === "ask" && !isResumeAsk) {
			if (type === "followup") {
				// In-process subagents share the rail; a follow-up must wait
				// for the user. Auto-answering here settles runPromise and
				// auto-jumps the outer parent while the grandchild is still
				// supposed to occupy the chat.
			} else {
				this.approveAsk()
			}
		}
		// kilocode_change end

		if (approval.decision === "approve") {
			this.approveAsk()
		} else if (approval.decision === "deny") {
			this.denyAsk()
		} else if (approval.decision === "timeout") {
			// Store the auto-approval timeout so it can be cancelled if user interacts
			this.autoApprovalTimeoutRef = setTimeout(() => {
				const { askResponse, text, images } = approval.fn()
				this.handleWebviewAskResponse(askResponse, text, images)
				this.autoApprovalTimeoutRef = undefined
			}, approval.timeout)
			timeouts.push(this.autoApprovalTimeoutRef)
		}

		// The state is mutable if the message is complete and the task will
		// block (via the `pWaitFor`).
		const isBlocking = !(this.askResponse !== undefined || this.lastMessageTs !== askTs)
		const isMessageQueued = !this.messageQueueService.isEmpty()
		if (!partial && isBlocking) {
			this.pendingWebviewAskTs = askTs
		}
		const isStatusMutable = !partial && isBlocking && !isMessageQueued && approval.decision === "ask"

		if (isStatusMutable) {
			const statusMutationTimeout = 2_000

			if (isInteractiveAsk(type)) {
				timeouts.push(
					setTimeout(() => {
						const message = this.findMessageByTimestamp(askTs)

						if (message) {
							this.interactiveAsk = message
							this.emit(RooCodeEventName.TaskInteractive, this.taskId)
							provider?.postMessageToWebview({ type: "interactionRequired" })
						}
					}, statusMutationTimeout),
				)
			} else if (isResumableAsk(type)) {
				timeouts.push(
					setTimeout(() => {
						const message = this.findMessageByTimestamp(askTs)

						if (message) {
							this.resumableAsk = message
							this.emit(RooCodeEventName.TaskResumable, this.taskId)
						}
					}, statusMutationTimeout),
				)
			} else if (isIdleAsk(type)) {
				timeouts.push(
					setTimeout(() => {
						const message = this.findMessageByTimestamp(askTs)

						if (message) {
							this.idleAsk = message
							this.emit(RooCodeEventName.TaskIdle, this.taskId)
						}
					}, statusMutationTimeout),
				)
			}
		} else if (isMessageQueued) {
			// kilocode_change start
			// Stale queue entries must not be replayed as the current ask response.
			// Replaying them can consume the wrong ask after message edits/resends and
			// leave the real prompt stuck behind the queue. Direct send paths handle
			// current user input explicitly, so only clear legacy queue state here.
			this.messageQueueService.clear()
			// kilocode_change end
		}

		// Wait for askResponse to be set. This is user-controlled and intentionally
		// unbounded; external tool watchdogs pause while this flag is true.
		this.isWaitingForUserApproval = true
		try {
			// kilocode_change start
			// A blocking ask can lose its webview broadcast: the pending-new-conversation
			// window, a focus race in shouldBroadcastTaskToChat, or a hidden/not-yet-ready
			// webview all drop postStateToWebview silently. Without a retry the task hangs
			// on this ask forever with no buttons rendered, and typed messages carrying a
			// stale askTs get dropped by routing (freeze with no recovery). Periodically
			// re-post the full state while still blocked so the webview can rebuild the
			// ask controls from clineMessages. First retry only after a grace period so
			// normal delivery stays untouched.
			let lastAskBroadcastRetryAt = Date.now()
			const askBroadcastRetryInterval = 2_500
			// kilocode_change end
			await pWaitFor(
				() => {
					if (this.askResponse !== undefined || this.lastMessageTs !== askTs) {
						return true
					}

					// kilocode_change start
					// Do not auto-consume queued messages while blocked on an ask. The queued
					// text may belong to an older UI state and can steal the response slot from
					// the real prompt. Clear it so direct message paths can proceed.
					if (!this.messageQueueService.isEmpty()) {
						this.messageQueueService.clear()
					}
					// kilocode_change end

					// kilocode_change start
					if (Date.now() - lastAskBroadcastRetryAt >= askBroadcastRetryInterval) {
						lastAskBroadcastRetryAt = Date.now()
						try {
							const retryProvider = this.providerRef.deref()
							if (retryProvider) {
								void retryProvider.postStateToWebview()
							}
						} catch {
							// State re-post is best-effort recovery; the ask itself stays valid.
						}
					}
					// kilocode_change end

					return false
				},
				{ interval: 100 },
			)
		} finally {
			this.isWaitingForUserApproval = false
		}

		if (this.lastMessageTs !== askTs) {
			// Could happen if we send multiple asks in a row i.e. with
			// command_output. It's important that when we know an ask could
			// fail, it is handled gracefully.
			clearPendingWebviewAsk()
			throw new AskIgnoredError("superseded")
		}

		const result = { response: this.askResponse!, text: this.askResponseText, images: this.askResponseImages }
		this.askResponse = undefined
		this.askResponseText = undefined
		this.askResponseImages = undefined
		clearPendingWebviewAsk()

		// Cancel the timeouts if they are still running.
		timeouts.forEach((timeout) => clearTimeout(timeout))

		// Switch back to an active state.
		if (this.idleAsk || this.resumableAsk || this.interactiveAsk) {
			this.idleAsk = undefined
			this.resumableAsk = undefined
			this.interactiveAsk = undefined
			this.emit(RooCodeEventName.TaskActive, this.taskId)
		}

		this.emit(RooCodeEventName.TaskAskResponded)
		return result
	}

	handleWebviewAskResponse(askResponse: ClineAskResponse, text?: string, images?: string[]) {
		// Clear any pending auto-approval timeout when user responds
		this.cancelAutoApprovalTimeout()

		// this.askResponse = askResponse kilocode_change
		this.askResponseText = text
		this.askResponseImages = images

		// kilocode_change start
		// the askResponse assignment needs to happen last to avoid the async
		// callbacks triggering before we assign the data above
		this.askResponse = askResponse // this triggers async callbacks
		// kilocode_change end

		// Create a checkpoint whenever the user sends a message.
		// Use allowEmpty=true to ensure a checkpoint is recorded even if there are no file changes.
		// Suppress the checkpoint_saved chat row for this particular checkpoint to keep the timeline clean.
		if (askResponse === "messageResponse") {
			void this.checkpointSave(false, true)
		}

		// Mark the consumed ask row as answered before the webview receives the next
		// state snapshot. This is required for automatic approvals: the response can
		// settle before React processes the ask row, otherwise its old buttons remain
		// clickable and a late click can be misrouted as a fresh continuation.
		// Also covers follow-up and command/command_output asks that stay latest while
		// the shell is still running.
		if (
			askResponse === "messageResponse" ||
			askResponse === "yesButtonClicked" ||
			askResponse === "noButtonClicked"
		) {
			const lastAskIndex = findLastIndex(
				this.clineMessages,
				(msg) => msg.type === "ask" && msg.partial !== true && !msg.isAnswered,
			)
			if (lastAskIndex !== -1) {
				const answeredAsk = this.clineMessages[lastAskIndex]
				answeredAsk.isAnswered = true
				void this.saveClineMessages().catch((error) => {
					console.error("Failed to save answered ask state:", error)
				})
				void this.updateClineMessage(answeredAsk)
			}
		}
	}

	/**
	 * Cancel any pending auto-approval timeout.
	 * Called when user interacts (types, clicks buttons, etc.) to prevent the timeout from firing.
	 */
	public cancelAutoApprovalTimeout(): void {
		if (this.autoApprovalTimeoutRef) {
			clearTimeout(this.autoApprovalTimeoutRef)
			this.autoApprovalTimeoutRef = undefined
		}
	}

	public approveAsk({ text, images }: { text?: string; images?: string[] } = {}) {
		this.handleWebviewAskResponse("yesButtonClicked", text, images)
	}

	public denyAsk({ text, images }: { text?: string; images?: string[] } = {}) {
		this.handleWebviewAskResponse("noButtonClicked", text, images)
	}

	public supersedePendingAsk(): void {
		this.lastMessageTs = Date.now()
		// kilocode_change start
		this.pendingWebviewAskTs = undefined
		// kilocode_change end
	}

	// kilocode_change start
	public getPendingWebviewAskTs(): number | undefined {
		if (this.askResponse !== undefined || this.pendingWebviewAskTs === undefined) {
			return undefined
		}

		const pendingAsk = this.findMessageByTimestamp(this.pendingWebviewAskTs)
		return pendingAsk?.type === "ask" && pendingAsk.partial !== true ? pendingAsk.ts : undefined
	}

	public hasPendingWebviewAskResponse(): boolean {
		return this.getPendingWebviewAskTs() !== undefined
	}

	public clearStaleWebviewAskResponse(): void {
		this.askResponse = undefined
		this.askResponseText = undefined
		this.askResponseImages = undefined
		this.pendingWebviewAskTs = undefined
		// kilocode_change start
		// A rewind/resend invalidates task-status asks from the discarded tail too.
		// Leaving one populated makes the restarted task appear Idle/Interactive and
		// can route the next message back into an ask that no longer exists.
		this.idleAsk = undefined
		this.resumableAsk = undefined
		this.interactiveAsk = undefined
		// kilocode_change end
	}

	public consumeCommandOutputFeedbackAlreadyShown(): boolean {
		const alreadyShown = this.commandOutputFeedbackAlreadyShown
		this.commandOutputFeedbackAlreadyShown = false
		return alreadyShown
	}

	public consumePendingCommandOutputFeedback(): { text?: string; images?: string[] } | undefined {
		const feedback = this.pendingCommandOutputFeedback
		this.pendingCommandOutputFeedback = undefined
		return feedback
	}
	// kilocode_change end

	/**
	 * Updates the API configuration but preserves the locked tool protocol.
	 * The task's tool protocol is locked at creation time and should NOT change
	 * even when switching between models/profiles with different settings.
	 *
	 * @param newApiConfiguration - The new API configuration to use
	 */
	public updateApiConfiguration(newApiConfiguration: ProviderSettings): void {
		// kilocode_change start
		// Never replace credentials/client state underneath an active stream. A
		// settings save remains durable immediately, while the live task adopts the
		// newest saved snapshot at the next API request boundary.
		if (this.isStreaming || this.isWaitingForFirstChunk || this.currentRequestAbortController) {
			this.pendingApiConfiguration = newApiConfiguration
			return
		}

		this.applyApiConfiguration(newApiConfiguration)
		// kilocode_change end
	}

	// kilocode_change start
	/**
	 * Config the UI and sticky persistence must observe. During a stream the
	 * live handler stays on the in-flight snapshot, but a profile switch has
	 * already been accepted into `pendingApiConfiguration`. Posting the stale
	 * live object under the new profile name lets Settings/retry upsert the
	 * previous credentials onto the target profile.
	 */
	public getEffectiveApiConfiguration(): ProviderSettings {
		return this.pendingApiConfiguration ?? this.apiConfiguration
	}

	private applyApiConfiguration(newApiConfiguration: ProviderSettings): void {
		this.apiConfiguration = newApiConfiguration
		this.api = buildApiHandler(this.apiConfiguration)
		// Record the model this task now runs on so a later focus switch can
		// restore it even when the global profile itself changed models.
		this._taskApiModelId = getModelId(newApiConfiguration)
	}

	private applyPendingApiConfiguration(): void {
		if (!this.pendingApiConfiguration) {
			return
		}

		const pendingApiConfiguration = this.pendingApiConfiguration
		this.pendingApiConfiguration = undefined
		this.applyApiConfiguration(pendingApiConfiguration)
	}
	// kilocode_change end

	public async submitUserMessage(
		text: string,
		images?: string[],
		mode?: string,
		providerProfile?: string,
	): Promise<void> {
		try {
			text = (text ?? "").trim()
			images = images ?? []

			if (text.length === 0 && images.length === 0) {
				return
			}

			const provider = this.providerRef.deref()

			if (provider) {
				if (mode) {
					await provider.setMode(mode)
				}

				if (providerProfile) {
					await provider.setProviderProfile(providerProfile)

					// Update this task's API configuration to match the new profile
					// This ensures the parser state is synchronized with the selected model
					const newState = await provider.getState()
					if (newState?.apiConfiguration) {
						this.updateApiConfiguration(newState.apiConfiguration)
					}
				}

				this.emit(RooCodeEventName.TaskUserMessage, this.taskId)

				provider.postMessageToWebview({ type: "invoke", invoke: "sendMessage", text, images })
			} else {
				console.error("[Task#submitUserMessage] Provider reference lost")
			}
		} catch (error) {
			console.error("[Task#submitUserMessage] Failed to submit user message:", error)
		}
	}

	// kilocode_change start
	private stripCompletedAttemptCompletionFromHistory(
		history?: ApiMessage[],
		stripTextAssistantTails = true,
	): ApiMessage[] {
		const source = history ?? this.apiConversationHistory
		const isAttemptCompletionAssistantMessage = (message: ApiMessage | undefined): boolean => {
			if (!message || message.role !== "assistant") {
				return false
			}

			const content = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]
			return content.some(
				(block) => block.type === "tool_use" && "name" in block && block.name === "attempt_completion",
			)
		}

		const completionIndex = findLastIndex(source, isAttemptCompletionAssistantMessage)
		if (completionIndex !== -1) {
			// Any API messages after attempt_completion are completion approval,
			// visible summaries, or stale follow-up residue, not live task context.
			const stripped = source.slice(0, completionIndex)
			if (history === undefined) {
				this.apiConversationHistory = stripped
			}
			return stripped
		}

		if (!stripTextAssistantTails) {
			// A plain assistant text turn is not sufficient evidence of completion while
			// restoring or resending history. Removing it here shortens valid context.
			return source
		}

		// Live continuation after a DeepTask soft completion has an explicit UI/task
		// boundary, so trailing text-only assistant summaries belong to the completed
		// turn and should not bias the next instruction.
		let stripped = [...source]
		while (true) {
			const lastMessage = stripped.at(-1)
			if (!lastMessage || lastMessage.role !== "assistant") break
			const content: Anthropic.Messages.ContentBlockParam[] = Array.isArray(lastMessage.content)
				? lastMessage.content
				: [{ type: "text", text: lastMessage.content }]
			if (content.some((block) => block.type === "tool_use")) break
			stripped = stripped.slice(0, -1)
		}
		if (history === undefined) this.apiConversationHistory = stripped
		return stripped
	}

	private async markTaskActiveForUserContinuation(): Promise<void> {
		this.continuationStatusOverride = "active"

		const provider = this.providerRef.deref()
		const historyItem = provider?.getTaskHistory?.().find((item) => item.id === this.taskId)

		if (historyItem) {
			await provider?.updateTaskHistory({ ...historyItem, status: "active" })
		}
	}

	public async shouldDowngradeCompletionToActiveResponse(): Promise<boolean> {
		// kilocode_change start: delegated children must complete through the parent
		// restoration transaction. Soft completion would return before
		// reopenParentFromDelegation(), leaving the child focused indefinitely after a
		// continuation, model switch, or context condensation marked it active.
		// Uses the unified isChildAgent predicate: in-process parallel subagents
		// (task.subagent) must hard-complete the same way as metadata children.
		if (this.isChildAgent) {
			return false
		}
		// kilocode_change end

		// Completion and continued conversation are separate concerns. An initial
		// DeepTask response must reach a real completed boundary so the next human
		// message can start with fresh task state. Only concrete work performed in an
		// explicit same-task continuation remains active for another follow-up turn.
		// kilocode_change start
		// Pure conversational follow-ups (questions, acknowledgements, discussion) do
		// not use work tools by nature: their answer IS the deliverable. Requiring a
		// work tool for those leaves the model unable to finish the turn through any
		// path (attempt_completion is rejected AND downgrade requires a tool), which
		// dead-loops the conversation with no reply to the user. So: either real
		// work happened, or the continuation was never actionable in the first place.
		// A bound EXTRA/task tree that is fully done (or archived) must still emit a
		// real completion. Soft-completing after work tools ran kept the task active
		// and looped attempt_completion after the owned checklist was already empty.
		// Unbound continuations with no EXTRA/task still soft-complete so the next
		// human message stays in the same conversation.
		if (this.taskProgressFilePath || this.taskProgressInstanceId) {
			const incomplete = await this.getIncompleteTaskProgressItems()
			if (incomplete.length === 0) {
				return false
			}
		}
		return (
			this.shouldKeepNextCompletionActive &&
			(this.activeContinuationWorkToolUsed || !this.requiresProgressListExpansion)
		)
		// kilocode_change end
	}

	public shouldRejectPrematureActiveContinuationCompletion(): boolean {
		// kilocode_change: continuation quality gates apply to root sessions, not to
		// delegated child completion, whose result must always be returned to its parent.
		// Uses the unified isChildAgent predicate (parentTaskId / isDelegatedChildProcess /
		// subagent): in-process parallel subagents carry no parentTaskId and were
		// previously misjudged as root sessions, trapping them in an unfinishable turn.
		// kilocode_change start
		// Non-actionable continuations (pure questions, acknowledgements, discussion)
		// have no work tool to demand: their conversational answer is the deliverable,
		// so the "no work tool yet" rejection would trap the model in an unfinishable
		// turn. Only actionable work continuations require concrete tools first.
		// Circuit breaker: after repeated rejections the model may never switch to a
		// work tool; unlimited rejection would dead-loop the turn with no user reply.
		// Standing down after MAX retries guarantees the user always gets an answer.
		// NOTE: this is a pure read — the counter is only incremented at the actual
		// rejection point (recordPrematureCompletionRejection) because this method
		// is also called from streaming handlePartial, where side effects would
		// inflate the count once per streamed block.
		const MAX_PREMATURE_COMPLETION_REJECTIONS = 3
		if (this.prematureCompletionRejectionCount >= MAX_PREMATURE_COMPLETION_REJECTIONS) {
			return false
		}
		// Bound EXTRA/task is the completion gate. Checklist edits and
		// bind_task_progress are not "work tools", so demanding one here looped
		// attempt_completion after every owned item was already checked.
		if (this.taskProgressFilePath || this.taskProgressInstanceId) {
			return false
		}
		return (
			!this.isChildAgent &&
			this.shouldKeepNextCompletionActive &&
			this.requiresProgressListExpansion &&
			!this.activeContinuationWorkToolUsed
		)
		// kilocode_change end
	}

	// kilocode_change start
	// Called only from the attempt_completion execute rejection branch (one
	// increment per real rejected completion attempt, never from handlePartial).
	public recordPrematureCompletionRejection(): void {
		this.prematureCompletionRejectionCount++
	}
	// kilocode_change end

	public markTaskCompletedInCurrentLoop(): void {
		this.taskCompletedInCurrentLoop = true
	}

	public hasTaskCompletedInCurrentLoop(): boolean {
		return this.taskCompletedInCurrentLoop
	}

	public markActiveContinuationWorkToolUsed(toolName: string): void {
		if (!this.shouldKeepNextCompletionActive) {
			return
		}

		if (["attempt_completion", "bind_task_progress", "update_todo_list"].includes(toolName)) {
			return
		}

		this.activeContinuationWorkToolUsed = true
		// kilocode_change: real work resets the rejection circuit breaker — the
		// model re-engaged with tools, so a later completion attempt is judged
		// fresh rather than riding a stale rejection streak.
		this.prematureCompletionRejectionCount = 0
	}

	public normalizeTodoListForActiveContinuation(todos: TodoItem[]): TodoItem[] {
		// A continuation is a new work turn. Never manufacture an in-progress item
		// from a completed checklist: doing so reopens the old task and makes a
		// completion-shaped status receipt look like progress on the new request.
		return todos
	}

	public markActiveResponseCompletionHandled(): void {
		// Soft completion must leave the history item active even if a previous
		// completed status still exists. Otherwise the next user send can be treated
		// as completion feedback instead of a fresh continuation.
		this.continuationStatusOverride = "active"
		this.endCurrentLoopAfterActiveCompletion = true
		this.softCompletionBoundaryPending = true
		void this.markTaskActiveForUserContinuation()
	}

	private async promoteLastAssistantTextToSoftCompletion(): Promise<boolean> {
		// A provider can return a final-looking answer without calling
		// attempt_completion. That fallback must obey the same durable task-progress
		// barrier as the tool path; otherwise it silently bypasses EXTRA/task.
		// kilocode_change: child agents (delegated children, forked child processes,
		// and in-process parallel subagents) share the parent workspace and must not
		// be gated by the parent's active progress file (same exemption as the
		// attempt_completion tool path); their deliverable returns to the parent.
		if (!this.isChildAgent && (await this.getIncompleteTaskProgressItems()).length > 0) {
			return false
		}

		const index = findLastIndex(
			this.clineMessages,
			(message) => message.type === "say" && message.say === "text" && message.partial !== true,
		)
		if (index === -1) {
			return false
		}

		const message = this.clineMessages[index]
		if (message.type !== "say" || !message.text?.trim()) {
			return false
		}

		message.say = "completion_result"
		await this.saveClineMessages()
		await this.updateClineMessage(message)
		return true
	}

	public isSoftCompletionBoundaryPending(): boolean {
		// The green completion_result is posted before the old request loop finishes
		// unwinding. During that short window isStreaming can still be true, but a new
		// user message belongs after the soft boundary and must not cancel/rehydrate
		// the task as if it interrupted an ordinary live model response.
		return this.softCompletionBoundaryPending || this.endCurrentLoopAfterActiveCompletion
	}

	private getTodoContentSignature(todos: TodoItem[]): string {
		return JSON.stringify(todos.map((todo) => (todo.content ?? "").toLowerCase().replace(/\s+/g, " ").trim()))
	}

	private isMeaninglessProgressListItem(content: string): boolean {
		const normalized = content
			.toLowerCase()
			.replace(/[`*_#>\-\[\]()]/g, " ")
			.replace(/\s+/g, " ")
			.trim()

		if (!normalized) {
			return true
		}

		// Pure recap / summary / terminal-delivery items do not represent new work
		// and must not release the post-completion expansion gate.
		const meaninglessPatterns = [
			/^(summary|summarize|summarizing|recap|overview|conclusion|final result|final summary)\b/,
			/\b(summarize|summary of|recap of|overview of)\b.*\b(previous|prior|old|completed|finished|done)\b/,
			/\b(what (i|we) (already )?(completed|finished|did|done))\b/,
			/\b(report|restate|review)\b.*\b(previous|prior|old|completed|finished)\b/,
			/\b(completed|finished|done)\b.*\b(previous|prior|old)\b.*\b(task|work|items?|milestones?)\b/,
			/\b(final|terminal)\b.{0,20}\b(delivery|handoff|acceptance|verification|check)\b/,
			/(无意义|总结|汇总|复述|回顾).{0,12}(任务|进度|结果|完成)/,
			/(之前|先前|旧).{0,12}(完成|已完成|结果|进度).{0,12}(总结|汇总|复述|汇报)/,
			/(终态|最终).{0,8}(交付|验收|检查|完成)/,
		]

		return meaninglessPatterns.some((pattern) => pattern.test(normalized))
	}

	public hasActionableProgressListForContinuation(todos?: TodoItem[]): boolean {
		if (!todos || todos.length === 0) {
			return false
		}

		if (this.getTodoContentSignature(todos) === this.supersededContinuationTodoSignature) {
			return false
		}

		const unfinished = todos.filter((todo) => todo.status !== "completed")
		if (unfinished.length === 0) {
			return false
		}

		// Require at least one unfinished item that looks like real new work, not a
		// recap/summary placeholder.
		return unfinished.some((todo) => !this.isMeaninglessProgressListItem(todo.content ?? ""))
	}

	private isLikelyActionableContinuation(continuationText: string): boolean {
		const normalized = continuationText.toLowerCase().replace(/\s+/g, " ").trim()
		if (!normalized) {
			return false
		}

		// This is intentionally a high-precision host gate, not a replacement for
		// semantic model judgment. Explicit implementation verbs and direct defect
		// feedback must establish milestones before the agent can merely discuss them.
		const actionablePatterns = [
			/(修复|解决|处理|实现|添加|新增|改进|改善|优化|调整|更新|修改|重做|重新|继续|执行|排查|定位|检查|验证|补充|删除|移除|同步|安装|打包|发布)/,
			/(不够|不及时|不积极|不正确|不一致|有问题|出错|错误|失败|缺失|遗漏|漏掉|没有生效|没生效|怎么不|为什么不)/,
			// Bare negative outcome feedback on a previous fix (e.g. after a repair
			// attempt): these short replies state the fix failed and are executable
			// defect reports, not acknowledgements or small talk.
			/(没有用|没用|不管用|没效果|没反应|没声音|没输出|没结果|不行|不好使|没用啦|无效|失灵|卡住|还是没|仍然没|依旧没|没用啊)/,
			/\b(fix|resolve|handle|implement|add|create|improve|optimize|adjust|update|change|modify|redo|continue|run|execute|investigate|diagnose|verify|validate|remove|delete|sync|install|package|publish)\b/,
			/\b(not enough|too slow|incorrect|inconsistent|broken|failing|missing|omitted|does not work|doesn't work|why (?:did|do|does)n?'?t)\b/,
			/\b(doesn'?t work|didn'?t work|did not work|not working|no effect|no luck|useless|still broken|still not|no sound|no output|no result|failed again|nothing changed|nothing happened)\b/,
		]

		return actionablePatterns.some((pattern) => pattern.test(normalized))
	}

	private establishUserFeedbackWorkTurn(continuationText: string): void {
		this.latestUserContinuationFocus = continuationText.trim()
		this.supersededContinuationTodoSignature = this.todoList?.length
			? this.getTodoContentSignature(this.todoList)
			: undefined
		// The host records only the routing gate. The model must explicitly author
		// milestones in EXTRA/task Markdown, then bind native todos; no feedback
		// text becomes a Todo here.
		this.requiresProgressListExpansion = this.isLikelyActionableContinuation(continuationText)
	}

	public shouldRequireProgressListExpansion(): boolean {
		// Any continuation that set the expansion flag must keep the hard gate,
		// including DeepTask soft-completion turns where the model otherwise
		// restates old completions without binding native todos to EXTRA/task.
		return this.requiresProgressListExpansion
	}

	public getProgressListExpansionRequiredMessage(protocol?: string): string {
		const protocolHint =
			protocol === "native"
				? "Call the native tool bind_task_progress now."
				: "Use the bind_task_progress tool now."

		return `[ERROR] You must expand the progress list before any other work.

CRITICAL:
1. Before the first native TODO synchronization, write the authoritative EXTRA/task Markdown checklist and read it back to verify its marker and items.
2. During that preparation, only write_to_file and read_file on that EXTRA/task checklist are allowed.
3. Then call bind_task_progress once to bind native todos to that file. Call it again only to rebind a different root or light file.
4. Do NOT restate, summarize, edit project files, execute commands, or call attempt_completion before bind_task_progress succeeds.
5. Do NOT reply with plain text only.

${protocolHint}
(This is an automated message, so do not respond to it conversationally.)`
	}

	public shouldRejectToolUntilProgressListExpanded(_toolName: string, _params?: Record<string, unknown>): boolean {
		// Progress-list expansion remains an advisory environment reminder. It must not
		// reject the user's first concrete tool call: rejecting that call interrupts the
		// stream and can make the continuation appear permanently stuck behind TODO sync.
		return false
	}

	public markProgressListExpandedForContinuation(todos?: TodoItem[]): void {
		if (!this.requiresProgressListExpansion) {
			return
		}

		// Only release the gate after a real new checklist exists. Empty lists,
		// all-completed lists, and pure recap/summary placeholders still bias the
		// model into restating old work instead of solving the new instruction.
		if (!this.hasActionableProgressListForContinuation(todos)) {
			return
		}

		this.requiresProgressListExpansion = false
	}

	private buildUserContinuationText(continuationText: string): string {
		// kilocode_change start
		// Put the human's words first. Do not force a recap: the old "first show
		// you understood / reply FIRST" rule made every uncompressed turn open
		// by restating the original task or paraphrasing the latest message
		// (2026-11-06 field report). Continue the current work instead.
		return `<latest_human_message>\n${continuationText}\n</latest_human_message>\n\nThis is the user's newest statement. Continue the current work from it. Do not recap the original opening task, do not restate old status, and do not start with an "I understood" paraphrase. Text and tool calls may appear in the same response; a bare tool call is allowed when the next action is obvious. If a tool was interrupted, resume that work. A short negative reply (e.g. "没有用", "不行", "没效果", "didn't work", "still broken") is a defect report stating the previous fix failed — state why it failed, then pursue a materially different approach and record it as a new milestone in the task progress list before further tool work. Do not repeat the failed approach, and do not ask the user to re-confirm it. A pure question or social remark needs only a direct answer. Never call attempt_completion merely because earlier work was completed or because the message is short.`
		// kilocode_change end
	}

	private static readonly MAX_HOST_TASK_STATE_CHARS = 12_000

	private async buildHostTaskStateSnapshot(): Promise<string> {
		const lines: string[] = []

		// kilocode_change start
		// EXTRA/task records remaining requirements. Do not recopy historical
		// user prompts as "Newest user instruction": completed items stay in
		// the file as [x], and condensation inherits the continuity anchor plus
		// incomplete checklist rows. The in-memory todoList is a mirror of that
		// file, so the old double write doubled the snapshot, and the old
		// head-biased slice then kept the oldest entries while cutting the
		// newest tail milestones.
		let progressBody: string | undefined
		if (!this.isChildAgent) {
			try {
				const progressPath = await this.findOwnedTaskProgressFilePath()
				if (progressPath) {
					const relative = path.relative(this.cwd, progressPath)
					const content = (await fsp.readFile(progressPath, "utf8")).trim()
					lines.push(`Authoritative EXTRA/task file: ${relative}`)
					progressBody = content
				}
			} catch (error) {
				console.error(
					`[Task#${this.taskId}] Failed to snapshot EXTRA/task for condensation:`,
					error instanceof Error ? error.message : String(error),
				)
			}
		}

		if (progressBody) {
			lines.push(progressBody)
		} else if (this.todoList && this.todoList.length > 0) {
			lines.push("Native checklist:")
			lines.push(this.serializeTaskProgressChecklist(this.todoList))
		}
		// kilocode_change end

		if (lines.length === 0) {
			return ""
		}

		let body = lines.join("\n").trim()
		if (body.length > Task.MAX_HOST_TASK_STATE_CHARS) {
			// kilocode_change start: tail-biased truncation. Keep the file head
			// (task-id marker + title + original request) and spend the rest of
			// the budget on the newest milestones at the tail, which are the
			// live continuation state after condensation.
			const headBudget = 1_200
			const markerBudget = 120
			const tailBudget = Math.max(0, Task.MAX_HOST_TASK_STATE_CHARS - headBudget - markerBudget)
			const head = body.slice(0, headBudget)
			let tailStart = Math.max(headBudget, body.length - tailBudget)
			// Align the tail to the next line boundary so no milestone line is
			// bisected mid-text by the budget cut.
			if (tailStart > headBudget && tailStart < body.length) {
				const nextLine = body.indexOf("\n", tailStart)
				tailStart = nextLine === -1 ? body.length : nextLine + 1
			}
			const tail = body.slice(tailStart)
			const omitted = Math.max(0, tailStart - headBudget)
			body = `${head}\n[truncated ${omitted} chars of older milestones; the newest milestones are preserved below; read the EXTRA/task file for full history]\n${tail}`
			// kilocode_change end
		}

		return sanitizeHostTaskState(`${HOST_TASK_STATE_OPEN}\n${body}\n${HOST_TASK_STATE_CLOSE}`)
	}

	private async preserveLatestContinuationFocus(messages: ApiMessage[]): Promise<ApiMessage[]> {
		// kilocode_change start
		// Older builds appended the full latest feedback as a synthetic role:user
		// message after each context rewrite. "visibility=silent" was only prose:
		// providers still treated that newest user message as an instruction to answer,
		// which caused the agent to repeat the same focus on later turns. Real feedback
		// already persists as user_feedback. Remove those capsules, then pin the
		// host-owned EXTRA/task snapshot onto the live summary so flattening cannot
		// squash pre-compression progress back to an earlier checkpoint.
		const marker = '<current_task_focus source="latest_user_continuation">'
		const withoutCapsules = messages.filter(
			(message) =>
				!(message.role === "user" && typeof message.content === "string" && message.content.startsWith(marker)),
		)
		const hostState = await this.buildHostTaskStateSnapshot()
		if (!hostState) {
			return withoutCapsules
		}

		const summaryIndex = findLastIndex(withoutCapsules, (message) => message.isSummary === true)
		if (summaryIndex === -1) {
			return withoutCapsules
		}

		const next = [...withoutCapsules]
		next[summaryIndex] = applyHostTaskStateToMessage(next[summaryIndex], hostState)
		return next
		// kilocode_change end
	}

	private buildEditedResendText(editedText: string): string {
		return `\n\nEdited user message resubmitted after rewinding the conversation:\n<explicit_instructions type="edited_resend">The message below replaces the original user message at this point in the conversation. Answer it directly using the preserved history before this point. Do not treat it as a new task continuation, do not require a new progress list solely because it was resent, and do not refer to the discarded response or later history.</explicit_instructions>\n<user_message>\n${editedText}\n</user_message>`
	}

	public isActivelyRunningTaskLoop(): boolean {
		// Stay live until the request loop actually exits. Treating
		// user_cancelled as idle while isTaskLoopActive is still true painted
		// Resume/Terminate over Cancel and dropped the first typed message
		// after pause as a resume ask.
		return this.isTaskLoopActive && !this.abandoned
	}

	public async continueTaskFromUserMessage(
		text: string,
		images?: string[],
		options: UserContinuationOptions = {},
	): Promise<void> {
		// Serialize only the setup phase of user continuations. The actual task
		// loop is fire-and-forget so a later mid-stream interrupt can still park
		// and cancel without waiting for the previous loop to finish.
		const run = this.continuationChain
			.catch(() => undefined)
			.then(() => this.runContinueTaskFromUserMessage(text, images, options))
		this.continuationChain = run.catch(() => undefined)
		await run
	}

	private async runContinueTaskFromUserMessage(
		text: string,
		images: string[] | undefined,
		options: UserContinuationOptions,
	): Promise<void> {
		text = (text ?? "").trim()
		images = images ?? []
		const isEditedResend = options.kind === "edited_resend"
		const parkContinuationForRehydration = async () => {
			const provider = this.providerRef.deref()
			if (options.kind) {
				provider?.setPendingCancelledTaskContinuation?.(continuationText, images, options, this.taskId)
			} else {
				provider?.setPendingCancelledTaskContinuation?.(continuationText, images, undefined, this.taskId)
			}
			await provider?.cancelTask?.()
		}

		const hasUserPayload = text.length > 0 || images.length > 0
		// Empty host wake/resume must not impersonate a user utterance. Wrapping a
		// canned "Please continue..." string in <latest_human_message> made the
		// model treat a system continuation as the user's newest statement.
		const systemContinuationText =
			'[TASK RESUMPTION] Resuming task...\nThis is a host continuation, not a user message. Do not treat it as the user saying continue. Do not recap the original opening task, do not restate old status, and do not start with an "I understood" paraphrase. Continue the current work from the last incomplete step. If a tool was interrupted, resume that work.'
		const continuationText = hasUserPayload ? text : systemContinuationText

		// A soft completion becomes visible before initiateTaskLoop() reaches its
		// finally block. Wait for that old loop to settle before starting the next
		// turn; otherwise two loops race over shared assistant/user content and the
		// new request can produce no reply. This is intentionally not cancelTask():
		// the visible completion already ended the previous response normally.
		const followedSoftCompletionBoundary = this.isSoftCompletionBoundaryPending()
		if (followedSoftCompletionBoundary && this.isTaskLoopActive) {
			try {
				await pWaitFor(() => !this.isTaskLoopActive, { timeout: 10_000, interval: 20 })
			} catch (error) {
				console.error(
					`[Task#continueTaskFromUserMessage] Soft-completion loop did not settle before continuation: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}

		// If a soft-completion loop never settled, do not start a second loop on
		// top of shared mutable state. Park the message and rehydrate instead.
		if (followedSoftCompletionBoundary && this.isTaskLoopActive) {
			await parkContinuationForRehydration()
			return
		}

		const continuationSignature = JSON.stringify({ text: continuationText, images, kind: options.kind })
		const now = Date.now()
		const duplicateWindowMs = 1_500

		if (
			this.lastContinuationRequest?.signature === continuationSignature &&
			now - this.lastContinuationRequest.timestamp < duplicateWindowMs
		) {
			return
		}

		this.lastContinuationRequest = { signature: continuationSignature, timestamp: now }

		// A Task owns mutable parser, tool-result, and ask state, so it must never run
		// two initiateTaskLoop instances concurrently. askResponse and terminal routes
		// consume their input before reaching this method; any remaining continuation
		// while a loop is active must be parked and rehydrated on a fresh Task.
		if (!followedSoftCompletionBoundary && this.isActivelyRunningTaskLoop()) {
			await parkContinuationForRehydration()
			return
		}

		// Do not project an unchanged native checklist into the task file here. Explicit
		// work and defect feedback are gated below until the model authors a milestone;
		// ambiguous messages still reach the model for semantic classification first.
		await this.markTaskActiveForUserContinuation()
		this.shouldKeepNextCompletionActive = true
		this.activeContinuationWorkToolUsed = false
		// kilocode_change: fresh continuation turn — reset the premature-completion
		// rejection circuit breaker so the new turn gets its full retry budget.
		this.prematureCompletionRejectionCount = 0
		// The previous soft completion has been consumed by this user turn.
		this.softCompletionBoundaryPending = false
		this.endCurrentLoopAfterActiveCompletion = false
		if (!isEditedResend && hasUserPayload) {
			this.establishUserFeedbackWorkTurn(text)
		}
		this.stripCompletedAttemptCompletionFromHistory()
		await this.saveApiConversationHistory()

		this.emit(RooCodeEventName.TaskUserMessage, this.taskId)
		if (hasUserPayload) {
			await this.say("user_feedback", text, images)
		}

		const newUserContent = addOrMergeUserContent(
			[],
			[
				{
					type: "text",
					text: isEditedResend
						? this.buildEditedResendText(continuationText)
						: hasUserPayload
							? this.buildUserContinuationText(continuationText)
							: continuationText,
				},
			],
		)

		if (images.length > 0) {
			newUserContent.push(...formatResponse.imageBlocks(images))
		}

		// Start the loop without awaiting its full lifetime so continuation setup
		// can return and later messages remain interruptible.
		void this.initiateTaskLoop(newUserContent).catch(async (error) => {
			const errorMessage = error instanceof Error ? error.message : String(error)
			console.error(`[Task#continueTaskFromUserMessage] Continuation loop failed: ${errorMessage}`)

			// kilocode_change start
			// A rejected fire-and-forget loop previously left the resent message visible
			// but produced no assistant response. Surface the failure in chat and refresh
			// task state so the input does not remain in a misleading busy state.
			try {
				await this.say("error", `Failed to continue after resending the message: ${errorMessage}`)
				await this.providerRef.deref()?.postStateToWebview()
			} catch (reportError) {
				console.error(
					`[Task#continueTaskFromUserMessage] Failed to report continuation error: ${reportError instanceof Error ? reportError.message : String(reportError)}`,
				)
			}
			// kilocode_change end
		})
	}
	// kilocode_change end

	async handleTerminalOperation(terminalOperation: "continue" | "abort", text?: string, images?: string[]) {
		// kilocode_change start
		// command_output buttons can outlive the ask that rendered them, especially
		// when a fast command exits while the webview still shows the run/continue UI.
		// Only feed a response into the ask state machine if a current command_output
		// ask is still pending; otherwise just wake/abort the process and clear stale
		// response data so the next ask cannot consume this old button click.
		const pendingAskTs = this.getPendingWebviewAskTs()
		const pendingAsk = pendingAskTs === undefined ? undefined : this.findMessageByTimestamp(pendingAskTs)
		const hasPendingCommandOutputAsk = pendingAsk?.type === "ask" && pendingAsk.ask === "command_output"
		const shouldShowFeedback = (text?.trim()?.length ?? 0) > 0 || (images?.length ?? 0) > 0

		if (terminalOperation === "continue") {
			if (shouldShowFeedback) {
				this.commandOutputFeedbackAlreadyShown = true
				void this.say("user_feedback", text, images)
				// Always park typed feedback for the command tool result. Auto-continue
				// can settle the command_output ask before the user types; without this
				// the model only sees "command finished / continue" and never the text.
				this.pendingCommandOutputFeedback = { text, images }
			}

			if (hasPendingCommandOutputAsk) {
				this.handleWebviewAskResponse("messageResponse", text, images)
			} else {
				this.clearStaleWebviewAskResponse()
			}

			this.terminalProcess?.continue()
		} else if (terminalOperation === "abort") {
			if (shouldShowFeedback) {
				this.commandOutputFeedbackAlreadyShown = true
				void this.say("user_feedback", text, images)
				this.pendingCommandOutputFeedback = { text, images }
			}

			if (hasPendingCommandOutputAsk) {
				this.handleWebviewAskResponse("noButtonClicked", text, images)
			} else {
				this.clearStaleWebviewAskResponse()
			}

			this.terminalProcess?.abort()
			this.terminalProcess?.continue()
		}
		// kilocode_change end
	}

	public async condenseContext(): Promise<boolean> {
		// CRITICAL: Flush any pending tool results before condensing
		// to ensure tool_use/tool_result pairs are complete in history
		await this.flushPendingToolResultsToHistory()

		const systemPrompt = await this.getSystemPrompt()

		// Get condensing configuration
		const state = await this.providerRef.deref()?.getState()
		// These properties may not exist in the state type yet, but are used for condensing configuration
		const customCondensingPrompt = state?.customCondensingPrompt
		const condensingApiConfigId = state?.condensingApiConfigId
		const listApiConfigMeta = state?.listApiConfigMeta

		// Determine API handler to use
		let condensingApiHandler: ApiHandler | undefined
		if (condensingApiConfigId && listApiConfigMeta && Array.isArray(listApiConfigMeta)) {
			// Find matching config by ID
			const matchingConfig = listApiConfigMeta.find((config) => config.id === condensingApiConfigId)
			if (matchingConfig) {
				const profile = await this.providerRef.deref()?.providerSettingsManager.getProfile({
					id: condensingApiConfigId,
				})
				// Ensure profile and apiProvider exist before trying to build handler
				if (profile && profile.apiProvider) {
					condensingApiHandler = buildApiHandler(profile)
				}
			}
		}

		const { contextTokens: prevContextTokens } = this.getTokenUsage()

		// Determine if we're using native tool protocol for proper message handling
		// Use the task's locked protocol, NOT the current settings (fallback to xml if not set)
		const useNativeTools = isNativeProtocol(this._taskToolProtocol ?? "xml")

		await this.appendCondenseDebugEvent({
			phase: "manual_start",
			trigger: "manual",
			prevContextTokens,
			messagesBefore: this.apiConversationHistory.length,
			customCondensingPrompt: !!customCondensingPrompt?.trim(),
			condensingApiConfigId,
			condensingApiHandlerSelected: !!condensingApiHandler,
			useNativeTools,
		})

		// kilocode_change start
		const historyAtCondenseStart = this.apiConversationHistory
		const historyRevisionAtCondenseStart = this.apiConversationHistoryRevision
		// kilocode_change end
		const { messages, summary, cost, newContextTokens, error, condenseId } = await summarizeConversation(
			historyAtCondenseStart,
			this.api,
			systemPrompt,
			this.taskId,
			prevContextTokens,
			false,
			customCondensingPrompt,
			condensingApiHandler,
			useNativeTools,
		)

		// kilocode_change start
		if (
			this.apiConversationHistory !== historyAtCondenseStart ||
			this.apiConversationHistoryRevision !== historyRevisionAtCondenseStart
		) {
			await this.appendCondenseDebugEvent({
				phase: "manual_result",
				trigger: "manual",
				outcome: "stale_discarded",
				prevContextTokens,
				newContextTokens,
				messagesBefore: historyAtCondenseStart.length,
				messagesNow: this.apiConversationHistory.length,
				condenseId,
			})
			return false
		}
		// kilocode_change end

		if (error) {
			await this.appendCondenseDebugEvent({
				phase: "manual_result",
				trigger: "manual",
				outcome: "error",
				error,
				prevContextTokens,
				newContextTokens,
				messagesBefore: this.apiConversationHistory.length,
				messagesAfter: messages.length,
				summaryLength: summary.length,
				condenseId,
			})
			await this.say("condense_context_error", error, undefined, false, undefined, undefined, {
				isNonInteractive: true,
			})
			return false
		}

		if (typeof newContextTokens !== "number" || newContextTokens <= 0) {
			const invalidTokenError = `Context condense returned an invalid token count: ${newContextTokens ?? "missing"}`
			await this.appendCondenseDebugEvent({
				phase: "manual_result",
				trigger: "manual",
				outcome: "invalid_token_count",
				error: invalidTokenError,
				prevContextTokens,
				newContextTokens,
				messagesBefore: this.apiConversationHistory.length,
				messagesAfter: messages.length,
				summaryLength: summary.length,
				condenseId,
			})
			await this.say("condense_context_error", invalidTokenError, undefined, false, undefined, undefined, {
				isNonInteractive: true,
			})
			return false
		}

		await this.appendCondenseDebugEvent({
			phase: "manual_result",
			trigger: "manual",
			outcome: "condensed",
			prevContextTokens,
			newContextTokens,
			messagesBefore: this.apiConversationHistory.length,
			messagesAfter: messages.length,
			summaryLength: summary.length,
			condenseId,
			cost,
		})

		await this.overwriteApiConversationHistory(await this.preserveLatestContinuationFocus(messages))

		const contextCondense: ContextCondense = {
			summary,
			cost,
			newContextTokens,
			prevContextTokens,
			condenseId,
		}
		await this.say(
			"condense_context",
			undefined /* text */,
			undefined /* images */,
			false /* partial */,
			undefined /* checkpoint */,
			undefined /* progressStatus */,
			{ isNonInteractive: true } /* options */,
			contextCondense,
		)

		// Process any queued messages after condensing completes
		this.processQueuedMessages()
		return true
	}

	async say(
		type: ClineSay,
		text?: string,
		images?: string[],
		partial?: boolean,
		checkpoint?: Record<string, unknown>,
		progressStatus?: ToolProgressStatus,
		options: {
			isNonInteractive?: boolean
			metadata?: Record<string, unknown> // kilocode_change
		} = {},
		contextCondense?: ContextCondense,
		contextTruncation?: ContextTruncation,
	): Promise<undefined> {
		// A branch-replacement edit has already committed a replacement prefix for a
		// new Task instance. Old stream, tool, usage, and retry callbacks must become
		// no-ops instead of adding a late UI message that could be restored as context.
		if (this.historyPersistenceFrozen) {
			return undefined
		}

		if (this.abort) {
			throw new Error(`[Kilo Code#say] task ${this.taskId}.${this.instanceId} aborted`)
		}

		// kilocode_change: upgrade the synchronous startTask seed in place so
		// auto-jump sees the user prompt immediately without a duplicate row.
		// The first stored row is say:"task" (display projection keeps it
		// verbatim). Accept a legacy say:"text" seed and normalize it.
		if (this.userPromptSeeded && (type === "task" || type === "text") && partial === undefined) {
			const seed = this.clineMessages[0]
			if (seed?.type === "say" && (seed.say === "task" || seed.say === "text")) {
				this.userPromptSeeded = false
				seed.say = "task"
				seed.text = text
				seed.images = images
				if (checkpoint) {
					seed.checkpoint = checkpoint
				}
				if (contextCondense) {
					seed.contextCondense = contextCondense
				}
				if (contextTruncation) {
					seed.contextTruncation = contextTruncation
				}
				if (options.metadata) {
					seed.metadata = Object.assign(seed.metadata ?? {}, options.metadata)
				}
				if (!options.isNonInteractive) {
					this.lastMessageTs = seed.ts
				}
				await this.addToClineMessages(seed)
				return undefined
			}
			this.userPromptSeeded = false
		}

		if (type === "completion_result" && partial !== true && text) {
			const completionResultKey = `${this.taskLoopGeneration}:${text}`
			if (this.lastCompletionResultKey === completionResultKey) {
				return undefined
			}
			this.lastCompletionResultKey = completionResultKey
		}

		if (partial !== undefined) {
			// Reasoning and text can interleave. Updating only clineMessages.at(-1)
			// would start a second text bubble and recopy the opening sentence.
			const lastMatchingPartial = findLast(
				this.clineMessages,
				(message) => message.partial === true && message.type === "say" && message.say === type,
			)
			const isUpdatingPreviousPartial = lastMatchingPartial !== undefined

			if (partial) {
				if (isUpdatingPreviousPartial) {
					// Existing partial message, so update it.
					lastMatchingPartial.text = text
					lastMatchingPartial.images = images
					lastMatchingPartial.partial = partial
					lastMatchingPartial.progressStatus = progressStatus
					this.updateClineMessage(lastMatchingPartial)
				} else {
					// This is a new partial message, so add it with partial state.
					const sayTs = await this.nextClineMessageTimestamp_kilocode()

					if (!options.isNonInteractive) {
						this.lastMessageTs = sayTs
					}

					await this.addToClineMessages({
						ts: sayTs,
						type: "say",
						say: type,
						text,
						images,
						partial,
						contextCondense,
						contextTruncation,
						metadata: options.metadata,
					})
				}
			} else {
				// New now have a complete version of a previously partial message.
				// This is the complete version of a previously partial
				// message, so replace the partial with the complete version.
				if (isUpdatingPreviousPartial) {
					if (!options.isNonInteractive) {
						this.lastMessageTs = lastMatchingPartial.ts
					}

					lastMatchingPartial.text = text
					lastMatchingPartial.images = images
					lastMatchingPartial.partial = false
					lastMatchingPartial.progressStatus = progressStatus
					// kilocode_change start
					if (options.metadata) {
						lastMatchingPartial.metadata = Object.assign(
							lastMatchingPartial.metadata ?? {},
							options.metadata,
						)
					}
					// kilocode_change end

					// Instead of streaming partialMessage events, we do a save
					// and post like normal to persist to disk.
					await this.saveClineMessages()

					// More performant than an entire `postStateToWebview`.
					this.updateClineMessage(lastMatchingPartial)
				} else {
					// This is a new and complete message, so add it like normal.
					const sayTs = await this.nextClineMessageTimestamp_kilocode()

					if (!options.isNonInteractive) {
						this.lastMessageTs = sayTs
					}

					await this.addToClineMessages({
						ts: sayTs,
						type: "say",
						say: type,
						text,
						images,
						contextCondense,
						metadata: options.metadata, // kilocode_csouhange
						contextTruncation,
					})
				}
			}
		} else {
			// This is a new non-partial message, so add it like normal.
			const sayTs = await this.nextClineMessageTimestamp_kilocode()

			// A "non-interactive" message is a message is one that the user
			// does not need to respond to. We don't want these message types
			// to trigger an update to `lastMessageTs` since they can be created
			// asynchronously and could interrupt a pending ask.
			if (!options.isNonInteractive) {
				this.lastMessageTs = sayTs
			}

			await this.addToClineMessages({
				ts: sayTs,
				type: "say",
				say: type,
				text,
				images,
				checkpoint,
				contextCondense,
				metadata: options.metadata, // kilocode_change
				contextTruncation,
			})
		}

		// Broadcast browser session updates to panel when browser-related messages are added
		if (type === "browser_action" || type === "browser_action_result" || type === "browser_session_status") {
			this.broadcastBrowserSessionUpdate()
		}
	}

	async sayAndCreateMissingParamError(toolName: ToolName, paramName: string, relPath?: string) {
		const kilocodeExtraText = (() => {
			switch (toolName) {
				case "apply_diff":
					return t("kilocode:task.disableApplyDiff") + " "
				case "fast_edit_file":
					return t("kilocode:task.disableEditFile") + " "
				default:
					return ""
			}
		})()
		await this.say(
			"error",
			`Kilo Code tried to use ${toolName}${
				relPath ? ` for '${relPath.toPosix()}'` : ""
			} without value for required parameter '${paramName}'. ${kilocodeExtraText}Retrying...`,
		)
		// Use the task's locked protocol, NOT the current settings (fallback to xml if not set)
		return formatResponse.toolError(
			formatResponse.missingToolParameterError(paramName, this._taskToolProtocol ?? "xml"),
		)
	}

	// Lifecycle
	// Start / Resume / Abort / Dispose

	private async startTask(task?: string, images?: string[]): Promise<void> {
		this.hasStartedInference = true

		// kilocode_change: seed the user prompt SYNCHRONOUSLY before any await.
		// Auto-jump can focus this Task while bridge/mode/profile promises are
		// still pending; an empty clineMessages array paints a blank subagent
		// chat that stays blank if say() races. say() later upgrades this seed
		// (persist + broadcast) instead of inserting a duplicate.
		this.apiConversationHistory = []
		if (task || images) {
			this.clineMessages = [
				{
					ts: Date.now(),
					type: "say",
					say: "task",
					text: task,
					images,
				},
			]
			this.userPromptSeeded = true
		} else {
			this.clineMessages = []
			this.userPromptSeeded = false
		}
		this.clineMessagesEpoch += 1

		if (this.enableBridge) {
			try {
				await BridgeOrchestrator.subscribeToTask(this)
			} catch (error) {
				console.error(
					`[Task#startTask] BridgeOrchestrator.subscribeToTask() failed: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}

		// kilocode_change start: make cold-start state deterministic before the first request.
		// New conversations have no prior turn to correct a stale mode/profile snapshot, so
		// wait for both task-scoped identities before generating tools and the system prompt.
		await Promise.all([this.taskModeReady, this.taskApiConfigReady])
		if (this.abort || this.abandoned || this.abortReason === "user_cancelled") {
			return
		}
		// kilocode_change end

		// The todo list is already set in the constructor if initialTodos were provided
		// No need to add any messages - the todoList property is already set. The
		// focused task file is written only after the model judges new work and
		// binds native todos with bind_task_progress.

		// kilocode_change: a freshly spawned subagent has an empty transcript until
		// the first say(). Auto-jump may already have focused this child; posting
		// state here would paint a blank chat and stay blank if say() races.
		// The subsequent say() streams the first message via messageUpdated.
		if (!this.subagent) {
			await this.providerRef.deref()?.postStateToWebview()
		}

		await this.say("task", task, images)
		this.isInitialized = true

		let imageBlocks: Anthropic.ImageBlockParam[] = formatResponse.imageBlocks(images)

		// Task starting

		await this.initiateTaskLoop([
			{
				type: "text",
				text: `<task>\n${task}\n</task>`,
			},
			...imageBlocks,
		]).catch((error) => {
			// Swallow loop rejection when the task was intentionally abandoned/aborted
			// during delegation or user cancellation to prevent unhandled rejections.
			if (this.abandoned === true || this.abortReason === "user_cancelled") {
				return
			}
			throw error
		})
	}

	public async resumeTaskFromHistory(pendingContinuation?: {
		text: string
		images?: string[]
		options?: UserContinuationOptions
	}) {
		this.hasStartedInference = true
		// kilocode_change start
		// Restoration is a new transaction on THIS instance. Always clear inherited
		// cancellation before ask()/say(). A sibling (RSI) as getCurrentTask(), or
		// getFocusedChatTask() still pointing at the aborted predecessor, used to
		// skip this clear; ask() then threw "aborted" and the host rebound the
		// window cwd. A later cancel still sets abort on this instance.
		this.abort = false
		this.abandoned = false
		this.abortReason = undefined
		this.didFinishAbortingStream = false
		const provider = this.providerRef.deref()
		// kilocode_change end

		// kilocode_change start: subagent resume continuity — DEFERRED (DEFECT S
		// round 2, 9.2.7). markSessionRunning used to fire here unconditionally,
		// flipping the folder rail back to "running" the moment the user merely
		// VIEWED a cancelled subagent conversation, before any resume decision.
		// Per the design axiom (user cancellation is terminal), the session only
		// flips back to running after the resume ask is actually answered with a
		// continuation (see markSessionRunning call after resumeResponse below).
		// kilocode_change end

		if (this.enableBridge) {
			try {
				await BridgeOrchestrator.subscribeToTask(this)
			} catch (error) {
				console.error(
					`[Task#resumeTaskFromHistory] BridgeOrchestrator.subscribeToTask() failed: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
		}

		const savedClineMessages = await this.getSavedClineMessages()
		const inMemoryClineMessages = this.clineMessages ?? []
		const lastSavedTs = savedClineMessages.at(-1)?.ts ?? 0
		const lastInMemoryTs = inMemoryClineMessages.at(-1)?.ts ?? 0
		const modifiedClineMessages =
			inMemoryClineMessages.length > savedClineMessages.length || lastInMemoryTs > lastSavedTs
				? [...inMemoryClineMessages]
				: savedClineMessages

		// Remove any resume messages that may have been added before.
		const lastRelevantMessageIndex = findLastIndex(
			modifiedClineMessages,
			(m) => !(m.ask === "resume_task" || m.ask === "resume_completed_task"),
		)

		if (lastRelevantMessageIndex !== -1) {
			modifiedClineMessages.splice(lastRelevantMessageIndex + 1)
		}

		// Remove any trailing reasoning-only UI messages that were not part of the persisted API conversation
		while (modifiedClineMessages.length > 0) {
			const last = modifiedClineMessages[modifiedClineMessages.length - 1]
			if (last.type === "say" && last.say === "reasoning") {
				modifiedClineMessages.pop()
			} else {
				break
			}
		}

		// Since we don't use `api_req_finished` anymore, we need to check if the
		// last `api_req_started` has a cost value, if it doesn't and no
		// cancellation reason to present, then we remove it since it indicates
		// an api request without any partial content streamed.
		const lastApiReqStartedIndex = findLastIndex(
			modifiedClineMessages,
			(m) => m.type === "say" && m.say === "api_req_started",
		)

		if (lastApiReqStartedIndex !== -1) {
			const lastApiReqStarted = modifiedClineMessages[lastApiReqStartedIndex]
			const { cost, cancelReason }: ClineApiReqInfo = safeJsonParse<ClineApiReqInfo>(
				lastApiReqStarted.text || "{}",
				{},
			)

			if (cost === undefined && cancelReason === undefined) {
				modifiedClineMessages.splice(lastApiReqStartedIndex, 1)
			}
		}

		await this.overwriteClineMessages(modifiedClineMessages)
		const reloadedClineMessages = await this.getSavedClineMessages()
		const lastReloadedTs = reloadedClineMessages.at(-1)?.ts ?? 0
		const lastModifiedTs = modifiedClineMessages.at(-1)?.ts ?? 0
		this.clineMessages =
			reloadedClineMessages.length >= modifiedClineMessages.length && lastReloadedTs >= lastModifiedTs
				? reloadedClineMessages
				: modifiedClineMessages
		// kilocode_change start
		// Rehydrate the persisted checklist before a resumed user message establishes
		// its model-judged work turn. The existing file is read for context; native
		// todos follow that file after bind_task_progress, not a checklist payload.
		restoreTodoListForTask(this)
		// kilocode_change end

		// Now present the cline messages to the user and ask if they want to
		// resume (NOTE: we ran into a bug before where the
		// apiConversationHistory wouldn't be initialized when opening a old
		// task, and it was because we were waiting for resume).
		// This is important in case the user deletes messages without resuming
		// the task first. During cancellation rehydration, retain the current
		// in-memory history because storage may still contain the pre-rewind snapshot.
		if (this.apiConversationHistory.length === 0) {
			this.apiConversationHistory = await this.getSavedApiConversationHistory()
		}

		// If we don't have a persisted tool protocol (old tasks before this feature),
		// detect it from the API history. This ensures tasks that previously used
		// XML tools will continue using XML even if NTC is now enabled.
		if (!this._taskToolProtocol) {
			const detectedProtocol = detectToolProtocolFromHistory(this.apiConversationHistory)
			if (detectedProtocol) {
				// Found tool calls in history - lock to that protocol
				this._taskToolProtocol = detectedProtocol
			} else {
				// No tool calls in history yet - use current settings
				const modelInfo = this.api.getModel().info
				this._taskToolProtocol = resolveToolProtocol(this.apiConfiguration, modelInfo)
			}

			// Update parser state to match the detected/resolved protocol
			const shouldUseXmlParser = this._taskToolProtocol === "xml"
			if (shouldUseXmlParser && !this.assistantMessageParser) {
				this.assistantMessageParser = new AssistantMessageParser()
			} else if (!shouldUseXmlParser && this.assistantMessageParser) {
				this.assistantMessageParser.reset()
				this.assistantMessageParser = undefined
			}
		} else {
		}

		const lastClineMessage = this.clineMessages
			.slice()
			.reverse()
			.find((m) => !(m.ask === "resume_task" || m.ask === "resume_completed_task")) // Could be multiple resume tasks.

		let askType: ClineAsk
		// kilocode_change start
		// DeepTask soft completions are persisted as say:completion_result. History
		// restoration previously recognized only the legacy ask form, so reopening a
		// completed task in another workspace incorrectly produced resume_task. The
		// next typed message then followed ordinary-resume state and could stop without
		// a useful response. Treat both persisted completion shapes identically.
		const lastMessageIsCompletion =
			(lastClineMessage?.type === "ask" && lastClineMessage.ask === "completion_result") ||
			(lastClineMessage?.type === "say" && lastClineMessage.say === "completion_result")
		if (lastMessageIsCompletion) {
			askType = "resume_completed_task"
		} else {
			askType = "resume_task"
		}
		// kilocode_change end

		this.isInitialized = true

		// kilocode_change start
		// Paint the restored transcript BEFORE the blocking resume ask.
		// focusTask awaits createTaskWithHistoryItem -> resumeTaskFromHistory ->
		// ask(resume_task), so the postState after create never runs on the first
		// rail click. The webview already switched currentTaskItem (and often
		// cleared the previous chat); without this snapshot the first click stays
		// blank until the user clicks again and takes the already-stacked path.
		// Do not wait for shouldBroadcastTaskToChat: the first click can still
		// have getFocusedChatTask() === undefined after setActiveConversation.
		if (provider && !provider.pendingNewConversation) {
			await provider.postStateToWebview({ force: true })
		}
		// kilocode_change end

		// kilocode_change start
		// Cancellation rehydration can already own the next user payload. Inject it
		// into history restoration instead of starting resumeTaskFromHistory() and
		// continueTaskFromUserMessage() concurrently on the new Task. The previous
		// race persisted user_feedback -> resume_task -> api_req_started and left a
		// blocking resume ask alive after the continuation loop had started.
		//
		// Explicit cancel/pause also parks the last already-persisted user turn.
		// Re-injecting that text auto-answers resume_task, paints a duplicate
		// user_feedback row, and restarts inference — the chat never actually pauses.
		const lastUserFeedback = [...this.clineMessages]
			.reverse()
			.find((message) => message.type === "say" && message.say === "user_feedback")
		const continuationMatchesLastUser =
			pendingContinuation !== undefined &&
			pendingContinuation.options?.kind !== "edited_resend" &&
			lastUserFeedback !== undefined &&
			lastUserFeedback.text === pendingContinuation.text
		const isInjectedContinuation = pendingContinuation !== undefined && !continuationMatchesLastUser
		const isEditedResend = pendingContinuation?.options?.kind === "edited_resend"
		const resumeResponse = isInjectedContinuation
			? {
					response: "messageResponse" as ClineAskResponse,
					text: pendingContinuation.text,
					images: pendingContinuation.images,
				}
			: await this.ask(askType) // Calls `postStateToWebview`.
		const { response, text, images } = resumeResponse

		let responseText: string | undefined
		let responseImages: string[] | undefined

		if (response === "messageResponse") {
			const continuationText = text || "Continue from the latest user feedback"
			// kilocode_change start: subagent resume continuity — the resume ask
			// was actually answered with a continuation (explicit user "Continue"
			// or an injected user-initiated continuation), so NOW the subagent
			// session is genuinely running again. Flip the manager state (rail
			// live icon + stop button) and rebind routing to this Task instance.
			// DEFECT S round 2 (9.2.7): moved here from the top of
			// resumeTaskFromHistory so merely viewing a cancelled subagent
			// conversation never flips it back to running.
			if (this.subagent) {
				this.subagent.manager.markSessionRunning?.(this.subagent.sessionId, this)
			}
			// kilocode_change end
			await this.markTaskActiveForUserContinuation()
			this.shouldKeepNextCompletionActive = true
			this.activeContinuationWorkToolUsed = false
			// kilocode_change: reset the rejection circuit breaker for the injected
			// continuation turn as well (same budget as a live user turn).
			this.prematureCompletionRejectionCount = 0
			// Restored human input has the same priority as live input. Do not gate it on
			// archived progress state before the model can understand the message.
			this.requiresProgressListExpansion = false
			if (!isEditedResend) {
				this.establishUserFeedbackWorkTurn(continuationText)
			}
			const lastUi = this.clineMessages.at(-1)
			const alreadyPaintedSameFeedback =
				lastUi?.type === "say" && lastUi.say === "user_feedback" && (lastUi.text ?? "") === (text ?? "")
			if (!alreadyPaintedSameFeedback) {
				await this.say("user_feedback", text, images)
			}
			responseText = text
			responseImages = images
		}
		// kilocode_change end

		// Make sure that the api conversation history can be resumed by the API,
		// even if it goes out of sync with cline messages. During cancellation
		// rehydration, the current Task already owns the latest in-memory history;
		// reading storage again here can resurrect a stale snapshot written before
		// the resend rewind and make the restored context appear much shorter.
		let existingApiConversationHistory: ApiMessage[] =
			this.apiConversationHistory.length > 0
				? [...this.apiConversationHistory]
				: await this.getSavedApiConversationHistory()

		// v2.0 xml tags refactor caveat: since we don't use tools anymore for XML protocol,
		// we need to replace all tool use blocks with a text block since the API disallows
		// conversations with tool uses and no tool schema.
		// For native protocol, we preserve tool_use and tool_result blocks as they're expected by the API.
		// IMPORTANT: Use the task's locked protocol, NOT the current settings!
		const useNative = isNativeProtocol(this._taskToolProtocol)

		// Only convert tool blocks to text for XML protocol
		// For native protocol, the API expects proper tool_use/tool_result structure
		if (!useNative) {
			// kilocode_change start
			// const conversationWithoutToolBlocks = existingApiConversationHistory.map((message) => {
			// 	if (Array.isArray(message.content)) {
			// 		const newContent = message.content.map((block) => {
			// 			if (block.type === "tool_use") {
			// 				// Format tool invocation based on protocol
			// 				const params = block.input as Record<string, any>
			// 				const formattedText = formatToolInvocation(block.name, params, protocol)
			// 				return {
			// 					type: "text",
			// 					text: formattedText,
			// 				} as Anthropic.Messages.TextBlockParam
			// 			} else if (block.type === "tool_result") {
			// 				// Convert block.content to text block array, removing images
			// 				const contentAsTextBlocks = Array.isArray(block.content)
			// 					? block.content.filter((item) => item.type === "text")
			// 					: [{ type: "text", text: block.content }]
			// 				const textContent = contentAsTextBlocks.map((item) => item.text).join("\n\n")
			// 				const toolName = findToolName(block.tool_use_id, existingApiConversationHistory)
			// 				return {
			// 					type: "text",
			// 					text: `[${toolName} Result]\n\n${textContent}`,
			// 				} as Anthropic.Messages.TextBlockParam
			// 			}
			// 			return block
			// 		})
			// 		return { ...message, content: newContent }
			// 	}
			// 	return message
			// })
			// existingApiConversationHistory = conversationWithoutToolBlocks
			// kilocode_change end
		}

		// FIXME: remove tool use blocks altogether

		// if the last message is an assistant message, we need to check if there's tool use since every tool use has to have a tool response
		// if there's no tool use and only a text block, then we can just add a user message
		// (note this isn't relevant anymore since we use custom tool prompts instead of tool use blocks, but this is here for legacy purposes in case users resume old tasks)

		// if the last message is a user message, we can need to get the assistant message before it to see if it made tool calls, and if so, fill in the remaining tool responses with 'interrupted'

		let modifiedOldUserContent: Anthropic.Messages.ContentBlockParam[] // either the last message if its user message, or the user message before the last (assistant) message
		let modifiedApiConversationHistory: ApiMessage[] // need to remove the last user message to replace with new modified user message
		const isAttemptCompletionAssistantMessage = (message: ApiMessage | undefined): boolean => {
			if (!message || message.role !== "assistant") {
				return false
			}

			const content = Array.isArray(message.content) ? message.content : [{ type: "text", text: message.content }]
			return content.some(
				(block) => block.type === "tool_use" && "name" in block && block.name === "attempt_completion",
			)
		}

		const completionIndex = findLastIndex(existingApiConversationHistory, isAttemptCompletionAssistantMessage)
		if (completionIndex !== -1) {
			// kilocode_change start
			// Any user message after attempt_completion is feedback to a completed task,
			// not reusable work context. Drop the completed tail before adding the new
			// continuation so the model cannot answer by summarizing/finishing again.
			modifiedApiConversationHistory = existingApiConversationHistory.slice(0, completionIndex)
			modifiedOldUserContent = []
			// kilocode_change end
		} else if (existingApiConversationHistory.length > 0) {
			const lastMessage = existingApiConversationHistory[existingApiConversationHistory.length - 1]

			if (lastMessage.role === "assistant") {
				const content = Array.isArray(lastMessage.content)
					? lastMessage.content
					: [{ type: "text", text: lastMessage.content }]
				const hasToolUse = content.some((block) => block.type === "tool_use")

				if (isAttemptCompletionAssistantMessage(lastMessage)) {
					// kilocode_change start
					// A completed task continuation is a new user turn after the finished work,
					// not a response to the old attempt_completion tool call. Keeping that
					// tool call in history requires a matching tool_result and biases the model
					// to immediately complete again.
					modifiedApiConversationHistory = existingApiConversationHistory.slice(0, -1)
					modifiedOldUserContent = []
					// kilocode_change end
				} else if (hasToolUse) {
					const toolUseBlocks = content.filter(
						(block) => block.type === "tool_use",
					) as Anthropic.Messages.ToolUseBlock[]
					const toolResponses: Anthropic.ToolResultBlockParam[] = toolUseBlocks.map((block) => ({
						type: "tool_result",
						tool_use_id: block.id,
						content: "Task was interrupted before this tool call could be completed.",
					}))
					modifiedApiConversationHistory = [...existingApiConversationHistory] // no changes
					modifiedOldUserContent = [...toolResponses]
				} else {
					modifiedApiConversationHistory = [...existingApiConversationHistory]
					modifiedOldUserContent = []
				}
			} else if (lastMessage.role === "user") {
				const previousAssistantMessage: ApiMessage | undefined =
					existingApiConversationHistory[existingApiConversationHistory.length - 2]

				const existingUserContent: Anthropic.Messages.ContentBlockParam[] = Array.isArray(lastMessage.content)
					? lastMessage.content
					: [{ type: "text", text: lastMessage.content }]
				if (previousAssistantMessage && previousAssistantMessage.role === "assistant") {
					const assistantContent = Array.isArray(previousAssistantMessage.content)
						? previousAssistantMessage.content
						: [{ type: "text", text: previousAssistantMessage.content }]

					const toolUseBlocks = assistantContent.filter(
						(block) => block.type === "tool_use",
					) as Anthropic.Messages.ToolUseBlock[]

					if (isAttemptCompletionAssistantMessage(previousAssistantMessage)) {
						// kilocode_change start
						// Drop the completed attempt_completion assistant turn and its tool result
						// before appending new instructions. Reusing the old result makes the next
						// model turn look like a continuation of completion approval and can cause
						// an immediate second attempt_completion.
						modifiedApiConversationHistory = existingApiConversationHistory.slice(0, -2)
						modifiedOldUserContent = []
						// kilocode_change end
					} else if (toolUseBlocks.length > 0) {
						const existingToolResults = existingUserContent.filter(
							(block) => block.type === "tool_result",
						) as Anthropic.ToolResultBlockParam[]

						const missingToolResponses: Anthropic.ToolResultBlockParam[] = toolUseBlocks
							.filter(
								(toolUse) => !existingToolResults.some((result) => result.tool_use_id === toolUse.id),
							)
							.map((toolUse) => ({
								type: "tool_result",
								tool_use_id: toolUse.id,
								content: "Task was interrupted before this tool call could be completed.",
							}))

						modifiedApiConversationHistory = existingApiConversationHistory.slice(0, -1) // removes the last user message
						modifiedOldUserContent = [...existingUserContent, ...missingToolResponses]
					} else {
						modifiedApiConversationHistory = existingApiConversationHistory.slice(0, -1)
						modifiedOldUserContent = [...existingUserContent]
					}
				} else {
					modifiedApiConversationHistory = existingApiConversationHistory.slice(0, -1)
					modifiedOldUserContent = [...existingUserContent]
				}
			} else {
				throw new Error("Unexpected: Last message is not a user or assistant message")
			}
			// kilocode_change start: Handle empty API conversation history for CLI session restoration
		} else {
			// Empty API conversation history - this can happen when restoring an empty session
			// (e.g., a session created but not yet used). Treat it like a fresh start.
			modifiedApiConversationHistory = []
			modifiedOldUserContent = []
		}
		// kilocode_change end

		// Pause/cancel resume is a NEW user turn. Reusing the previous user
		// text/images would resend the last prompt as if it were typed again
		// (yesButtonClicked and parked continuations both hit this). Edited
		// resends still replace that same user turn and must keep the prefix.
		if (!isEditedResend) {
			modifiedOldUserContent = modifiedOldUserContent.filter((block) => block.type === "tool_result")
		}

		let newUserContent: Anthropic.Messages.ContentBlockParam[] = [...modifiedOldUserContent]

		const agoText = ((): string => {
			const timestamp = lastClineMessage?.ts ?? Date.now()
			const now = Date.now()
			const diff = now - timestamp
			const minutes = Math.floor(diff / 60000)
			const hours = Math.floor(minutes / 60)
			const days = Math.floor(hours / 24)

			if (days > 0) {
				return `${days} day${days > 1 ? "s" : ""} ago`
			}
			if (hours > 0) {
				return `${hours} hour${hours > 1 ? "s" : ""} ago`
			}
			if (minutes > 0) {
				return `${minutes} minute${minutes > 1 ? "s" : ""} ago`
			}
			return "just now"
		})()

		if (responseText) {
			// kilocode_change start
			newUserContent = addOrMergeUserContent(newUserContent, [
				{
					type: "text",
					text: isEditedResend
						? this.buildEditedResendText(responseText)
						: this.buildUserContinuationText(responseText),
				},
			])
			// kilocode_change end
		}

		if (responseImages && responseImages.length > 0) {
			newUserContent = addOrMergeUserContent(newUserContent, formatResponse.imageBlocks(responseImages)) // kilocode_change
		}

		// Ensure we have at least some content to send to the API.
		// If newUserContent is empty, add a minimal resumption message.
		if (newUserContent.length === 0) {
			newUserContent.push({
				type: "text",
				text: "[TASK RESUMPTION] Resuming task...",
			})
		}

		// When a completed task receives a new human instruction, preserve the valid
		// pre-completion context but remove the completion control tail. The latest
		// message is appended as a distinct user turn below, matching edited resend:
		// history remains available while the new instruction owns the next turn.
		if (responseText) {
			modifiedApiConversationHistory = this.stripCompletedAttemptCompletionFromHistory(
				modifiedApiConversationHistory,
				false,
			)
		}

		await this.overwriteApiConversationHistory(modifiedApiConversationHistory)

		// kilocode_change: parent interrupt leaves children running. Wait for
		// their settlement (and durable inbox persist) before replacing the
		// interrupted placeholder with the final tool_result.
		try {
			await this.providerRef.deref()?.parallelManager?.waitForChildrenOf?.(this.taskId)
		} catch (error) {
			console.error("[Task] failed waiting for subagent children before inbox resume:", error)
		}

		// kilocode_change: redeliver truly undelivered inbox results without
		// respawning completed/cancelled work or creating orphan tool_result.
		newUserContent = await this.injectUndeliveredSubagentInbox(newUserContent, modifiedApiConversationHistory)

		// Task resuming from history item.
		await this.initiateTaskLoop(newUserContent)
	}

	/**
	 * Cancels the current HTTP request if one is in progress.
	 * This immediately aborts the underlying stream rather than waiting for the next chunk.
	 */
	public cancelCurrentRequest(): void {
		// kilocode_change start: mark user cancel BEFORE aborting HTTP.
		// Pause/cancel used to abort the controller first; the stream catch
		// then saw AbortError with this.abort still false and retried as
		// streaming_failed, so the model kept reasoning after Pause.
		this.abort = true
		this.abortReason = this.abortReason ?? "user_cancelled"
		// kilocode_change end
		if (this.currentRequestAbortController) {
			console.log(`[Task#${this.taskId}.${this.instanceId}] Aborting current HTTP request`)
			this.currentRequestAbortController.abort()
			this.currentRequestAbortController = undefined
		}
	}

	// kilocode_change start
	// Only a deliberate task cancel/replace must stop retry. Transport
	// AbortError, idle-timeout abort(), and abortSignal.aborted without
	// this.abort were being written as user_cancelled (grey X, no retry).
	private isNonRetryableCancelledStream(_error?: unknown, _abortSignal?: AbortSignal): boolean {
		return this.abort === true || this.abortReason === "user_cancelled"
	}
	// kilocode_change end

	// kilocode_change start
	private isApiRequestTimeoutDisabled(): boolean {
		// Default to unlimited waiting when the setting is unset so new profiles
		// match the checked "no timeout" checkbox.
		return this.apiConfiguration?.disableApiRequestTimeout !== false
	}

	private getApiStreamIdleTimeoutMs(): number | undefined {
		const timeoutOverride = Number(process.env.KILOCODE_API_STREAM_IDLE_TIMEOUT_MS)

		if (Number.isFinite(timeoutOverride) && timeoutOverride > 0) {
			return timeoutOverride
		}

		if (this.isApiRequestTimeoutDisabled()) {
			return undefined
		}

		return Task.DEFAULT_API_STREAM_IDLE_TIMEOUT_MS
	}

	private createApiStreamTimeoutPromise(phase: string): { promise: Promise<never>; cleanup: () => void } {
		let timeoutId: NodeJS.Timeout | undefined
		const timeoutMs = this.getApiStreamIdleTimeoutMs()
		if (timeoutMs === undefined) {
			return {
				promise: new Promise<never>(() => {}),
				cleanup: () => {},
			}
		}

		const promise = new Promise<never>((_, reject) => {
			timeoutId = setTimeout(() => {
				const error = new Error(
					`API stream timed out after ${timeoutMs}ms while waiting for ${phase}; no model output was received.`,
				)
				this.currentRequestAbortController?.abort()
				reject(error)
			}, timeoutMs)
		})

		return {
			promise,
			cleanup: () => {
				if (timeoutId) {
					clearTimeout(timeoutId)
				}
			},
		}
	}

	private async waitForNextApiStreamChunk<T>(
		iterator: AsyncIterator<T>,
		abortPromise?: Promise<never>,
	): Promise<IteratorResult<T>> {
		const nextPromise = iterator.next()
		return abortPromise ? Promise.race([nextPromise, abortPromise]) : nextPromise
	}
	// kilocode_change end

	/**
	 * Force emit a final token usage update, ignoring throttle.
	 * Called before task completion or abort to ensure final stats are captured.
	 * Triggers the debounce with current values and immediately flushes to ensure emit.
	 */
	public emitFinalTokenUsageUpdate(): void {
		const tokenUsage = this.getTokenUsage()
		this.debouncedEmitTokenUsage(tokenUsage, this.toolUsage)
		this.debouncedEmitTokenUsage.flush()
	}

	public async abortTask(isAbandoned = false) {
		// Aborting task

		// Will stop any autonomously running promises.
		if (isAbandoned) {
			this.abandoned = true
		}

		this.abort = true
		this.abortReason = this.abortReason ?? "user_cancelled"

		// Persist cancel evidence on the last API row before the snapshot is
		// saved. After pause the last visible row is often an answered
		// dispatch_subagents ask, so Resume must key off this stamp rather
		// than treating every idle answered-tool transcript as cancelled.
		const lastApiReqIndex = findLastIndex(this.clineMessages, (message) => message.say === "api_req_started")
		if (lastApiReqIndex >= 0 && this.clineMessages[lastApiReqIndex]) {
			const existingData = safeJsonParse<ClineApiReqInfo>(this.clineMessages[lastApiReqIndex].text || "{}") ?? {}
			if (existingData.cancelReason === undefined) {
				this.clineMessages[lastApiReqIndex].text = JSON.stringify({
					...existingData,
					cancelReason: this.abortReason,
				})
			}
		}

		// Reset consecutive error counters on abort (manual intervention)
		this.consecutiveNoToolUseCount = 0
		this.consecutiveNoAssistantMessagesCount = 0

		// Force final token usage update before abort event
		this.emitFinalTokenUsageUpdate()

		this.emit(RooCodeEventName.TaskAborted)

		try {
			this.dispose() // Call the centralized dispose method
		} catch (error) {
			console.error(`Error during task ${this.taskId}.${this.instanceId} disposal:`, error)
			// Don't rethrow - we want abort to always succeed
		}
		// kilocode_change start: bounded persistence during abort.
		// Preserve the final UI snapshot and already-queued API writes before
		// freezing this instance. A branch replacement already froze its history;
		// never force a cancellation snapshot over its explicitly rewound prefix.
		const ABORT_SAVE_TIMEOUT_MS = 5_000
		let saveTimeout: ReturnType<typeof setTimeout> | undefined
		try {
			await Promise.race([
				Promise.all([this.saveClineMessages(), this.apiConversationHistorySaveChain]),
				new Promise<void>((resolve) => {
					saveTimeout = setTimeout(() => {
						console.warn(
							`History persistence timed out during abort for task ${this.taskId}.${this.instanceId}`,
						)
						resolve()
					}, ABORT_SAVE_TIMEOUT_MS)
					saveTimeout.unref?.()
				}),
			])
		} catch (error) {
			console.error(`Error saving messages during abort for task ${this.taskId}.${this.instanceId}:`, error)
		} finally {
			if (saveTimeout !== undefined) {
				clearTimeout(saveTimeout)
			}
			// Fence new writes before releasing buffers, even on timeout. Unlike a
			// branch replacement, ordinary cancellation must still commit snapshots
			// already queued before this fence (including the final UI snapshot).
			// Never reopen a branch-replacement barrier or a repeated cancellation.
			if (!this.historyPersistenceFrozen) {
				this.allowPendingHistoryWritesAfterAbort = true
				this.historyPersistenceFrozen = true
				this.apiConversationHistoryRevision++
			}
			this.clineMessages.length = 0
			this.apiConversationHistory.length = 0
			this.clineMessagesEpoch += 1
		}
		// kilocode_change end
	}

	public dispose(): void {
		console.log(`[Task#dispose] disposing task ${this.taskId}.${this.instanceId}`)

		// Cancel any in-progress HTTP request
		try {
			this.cancelCurrentRequest()
		} catch (error) {
			console.error("Error cancelling current request:", error)
		}

		// Remove provider profile change listener
		try {
			if (this.providerProfileChangeListener) {
				const provider = this.providerRef.deref()
				if (provider) {
					provider.off(RooCodeEventName.ProviderProfileChanged, this.providerProfileChangeListener)
				}
				this.providerProfileChangeListener = undefined
			}
		} catch (error) {
			console.error("Error removing provider profile change listener:", error)
		}

		// kilocode_change start
		this.disposeTaskProgressFileWatchers()
		// kilocode_change end

		// Dispose message queue and remove event listeners.
		try {
			if (this.messageQueueStateChangedHandler) {
				this.messageQueueService.removeListener("stateChanged", this.messageQueueStateChangedHandler)
				this.messageQueueStateChangedHandler = undefined
			}

			this.messageQueueService.dispose()
		} catch (error) {
			console.error("Error disposing message queue:", error)
		}

		// Remove all event listeners to prevent memory leaks.
		try {
			this.removeAllListeners()
		} catch (error) {
			console.error("Error removing event listeners:", error)
		}

		if (this.enableBridge) {
			BridgeOrchestrator.getInstance()
				?.unsubscribeFromTask(this.taskId)
				.catch((error) =>
					console.error(
						`[Task#dispose] BridgeOrchestrator#unsubscribeFromTask() failed: ${error instanceof Error ? error.message : String(error)}`,
					),
				)
		}

		// Release any terminals associated with this task.
		try {
			// Release any terminals associated with this task.
			TerminalRegistry.releaseTerminalsForTask(this.taskId)
		} catch (error) {
			console.error("Error releasing terminals:", error)
		}

		try {
			this.urlContentFetcher.closeBrowser()
		} catch (error) {
			console.error("Error closing URL content fetcher browser:", error)
		}

		try {
			this.browserSession.closeBrowser()
		} catch (error) {
			console.error("Error closing browser session:", error)
		}
		// Also close the Browser Session panel when the task is disposed
		try {
			const provider = this.providerRef.deref()
			if (provider) {
				const { BrowserSessionPanelManager } = require("../webview/BrowserSessionPanelManager")
				BrowserSessionPanelManager.getInstance(provider).dispose()
			}
		} catch (error) {
			console.error("Error closing browser session panel:", error)
		}

		try {
			if (this.rooIgnoreController) {
				this.rooIgnoreController.dispose()
				this.rooIgnoreController = undefined
			}
		} catch (error) {
			console.error("Error disposing RooIgnoreController:", error)
			// This is the critical one for the leak fix.
		}

		try {
			this.fileContextTracker.dispose()
		} catch (error) {
			console.error("Error disposing file context tracker:", error)
		}

		try {
			// If we're not streaming then `abortStream` won't be called.
			if (this.isStreaming && this.diffViewProvider.isEditing) {
				this.diffViewProvider.revertChanges().catch(console.error)
			}
		} catch (error) {
			console.error("Error reverting diff changes:", error)
		}

		// kilocode_change start: memory optimization — release message histories.
		// dispose() must NOT truncate clineMessages here: abortTask() calls
		// dispose() and THEN persists a final saveClineMessages() snapshot, so
		// clearing here would write an empty history to disk. It also must not
		// truncate apiConversationHistory: a late presentAssistantMessage
		// branch (stripCompletedAttemptCompletionFromHistory +
		// saveApiConversationHistory) can still run after dispose within the
		// abort race window and would likewise persist an empty array.
		// Both arrays are released by GC once the stack/listeners drop the Task
		// reference; clineMessages is explicitly cleared in abortTask AFTER its
		// bounded final save (whose synchronous snapshot already captured the
		// full array before any I/O), and auxiliary buffers below are never
		// written to disk again after disposal.
		this.todoList = undefined
		this.cloudSyncedMessageTimestamps.clear()
		this.userMessageContent.length = 0
		// kilocode_change end
	}

	// Subtasks
	// Spawn / Wait / Complete

	public async startSubtask(message: string, initialTodos: TodoItem[], mode: string) {
		const provider = this.providerRef.deref()

		if (!provider) {
			throw new Error("Provider not available")
		}

		const child = await (provider as any).delegateParentAndOpenChild({
			parentTaskId: this.taskId,
			message,
			initialTodos,
			mode,
		})
		return child
	}

	/**
	 * Resume parent task after delegation completion without showing resume ask.
	 * Used in metadata-driven subtask flow.
	 *
	 * This method:
	 * - Clears any pending ask states
	 * - Resets abort and streaming flags
	 * - Ensures next API call includes full context
	 * - Immediately continues task loop without user interaction
	 */
	public async resumeAfterDelegation(): Promise<void> {
		// Clear any ask states that might have been set during history load
		this.idleAsk = undefined
		this.resumableAsk = undefined
		this.interactiveAsk = undefined

		// Reset abort and streaming state to ensure clean continuation
		this.abort = false
		this.abandoned = false
		this.abortReason = undefined
		this.didFinishAbortingStream = false
		this.isStreaming = false
		this.isWaitingForFirstChunk = false

		// Ensure next API call includes full context after delegation
		this.skipPrevResponseIdOnce = true

		// Mark as initialized and active
		this.isInitialized = true
		this.emit(RooCodeEventName.TaskActive, this.taskId)

		// Load conversation history if not already loaded
		if (this.apiConversationHistory.length === 0) {
			this.apiConversationHistory = await this.getSavedApiConversationHistory()
		}

		// Add environment details to the existing last user message (which contains the tool_result)
		// This avoids creating a new user message which would cause consecutive user messages
		const environmentDetails = await getEnvironmentDetails(this, true)
		let lastUserMsgIndex = -1
		for (let i = this.apiConversationHistory.length - 1; i >= 0; i--) {
			if (this.apiConversationHistory[i].role === "user") {
				lastUserMsgIndex = i
				break
			}
		}
		if (lastUserMsgIndex >= 0) {
			const lastUserMsg = this.apiConversationHistory[lastUserMsgIndex]
			if (Array.isArray(lastUserMsg.content)) {
				// Remove any existing environment_details blocks before adding fresh ones
				const contentWithoutEnvDetails = lastUserMsg.content.filter(
					(block: Anthropic.Messages.ContentBlockParam) => {
						if (block.type === "text" && typeof block.text === "string") {
							const isEnvironmentDetailsBlock =
								block.text.trim().startsWith("<environment_details>") &&
								block.text.trim().endsWith("</environment_details>")
							return !isEnvironmentDetailsBlock
						}
						return true
					},
				)
				// Add fresh environment details
				lastUserMsg.content = [...contentWithoutEnvDetails, { type: "text" as const, text: environmentDetails }]
			}
		}

		// Save the updated history
		await this.saveApiConversationHistory()

		// Continue task loop - pass empty array to signal no new user content needed
		// The initiateTaskLoop will handle this by skipping user message addition
		await this.initiateTaskLoop([])
	}

	// Task Loop

	private async initiateTaskLoop(userContent: Anthropic.Messages.ContentBlockParam[]): Promise<void> {
		// Kicks off the checkpoints initialization process in the background.
		getCheckpointService(this)

		let nextUserContent = userContent
		let includeFileDetails = true

		// kilocode_change start
		// Each loop owns a generation id. An older loop's finally must not clear
		// isTaskLoopActive after a newer continuation has already begun.
		const loopGeneration = ++this.taskLoopGeneration
		this.lastCompletionResultKey = undefined
		this.isTaskLoopActive = true
		// kilocode_change end
		this.emit(RooCodeEventName.TaskStarted)

		try {
			while (!this.abort) {
				this.endCurrentLoopAfterActiveCompletion = false
				const didEndLoop = await this.recursivelyMakeClineRequests(nextUserContent, includeFileDetails)
				if (this.endCurrentLoopAfterActiveCompletion) {
					this.endCurrentLoopAfterActiveCompletion = false
					break
				}
				includeFileDetails = false // We only need file details the first time.

				// The way this agentic loop works is that cline will be given a
				// task that he then calls tools to complete. Unless there's an
				// attempt_completion call, we keep responding back to him with his
				// tool's responses until he either attempt_completion or does not
				// use anymore tools. If he does not use anymore tools, we ask him
				// to consider if he's completed the task and then call
				// attempt_completion, otherwise proceed with completing the task.
				// There is a MAX_REQUESTS_PER_TASK limit to prevent infinite
				// requests, but Cline is prompted to finish the task as efficiently
				// as he can.

				if (didEndLoop) {
					// For now a task never 'completes'. This will only happen if
					// the user hits max requests and denies resetting the count.
					break
				} else {
					// Use the task's locked protocol, NOT the current settings (fallback to xml if not set)
					// kilocode_change start
					// A progress-list reminder is advisory. Do not turn a no-tool response into
					// a hard TODO precondition that can starve the latest user instruction.
					const noToolsText = formatResponse.noToolsUsed(this._taskToolProtocol ?? "xml")
					// kilocode_change end
					nextUserContent = [{ type: "text", text: noToolsText }]
				}
			}
		} finally {
			// kilocode_change start
			if (this.taskLoopGeneration === loopGeneration) {
				this.isTaskLoopActive = false
				// Soft boundary only ends when the loop that produced it fully exits.
				this.softCompletionBoundaryPending = false
				this.providerRef.deref()?.syncLiveTask?.(this)
			}
			// kilocode_change end
		}
	}

	public async recursivelyMakeClineRequests(
		userContent: Anthropic.Messages.ContentBlockParam[],
		includeFileDetails: boolean = false,
	): Promise<boolean> {
		interface StackItem {
			userContent: Anthropic.Messages.ContentBlockParam[]
			includeFileDetails: boolean
			retryAttempt?: number
			userMessageWasRemoved?: boolean // Track if user message was removed due to empty response
		}

		const stack: StackItem[] = [{ userContent, includeFileDetails, retryAttempt: 0 }]

		while (stack.length > 0) {
			const currentItem = stack.pop()!
			const currentUserContent = currentItem.userContent
			const currentIncludeFileDetails = currentItem.includeFileDetails

			if (this.abort) {
				throw new Error(
					`[KiloCode#recursivelyMakeClineRequests] task ${this.taskId}.${this.instanceId} aborted`,
				)
			}

			if (this.consecutiveMistakeLimit > 0 && this.consecutiveMistakeCount >= this.consecutiveMistakeLimit) {
				// Track consecutive mistake errors in telemetry via event and PostHog exception tracking.
				// The reason is "no_tools_used" because this limit is reached via initiateTaskLoop
				// which increments consecutiveMistakeCount when the model doesn't use any tools.
				TelemetryService.instance.captureConsecutiveMistakeError(this.taskId)
				TelemetryService.instance.captureException(
					new ConsecutiveMistakeError(
						`Task reached consecutive mistake limit (${this.consecutiveMistakeLimit})`,
						this.taskId,
						this.consecutiveMistakeCount,
						this.consecutiveMistakeLimit,
						"no_tools_used",
						this.apiConfiguration.apiProvider,
						getModelId(this.apiConfiguration),
					),
				)

				const { response, text, images } = await this.ask(
					"mistake_limit_reached",
					t("common:errors.mistake_limit_guidance"),
				)

				if (response === "messageResponse") {
					currentUserContent.push(
						...[
							{ type: "text" as const, text: formatResponse.tooManyMistakes(text) },
							...formatResponse.imageBlocks(images),
						],
					)

					await this.say("user_feedback", text, images)
				}

				this.consecutiveMistakeCount = 0
			}

			// Getting verbose details is an expensive operation, it uses ripgrep to
			// top-down build file structure of project which for large projects can
			// take a few seconds. For the best UX we show a placeholder api_req_started
			// message with a loading spinner as this happens.

			// Determine API protocol based on provider and model
			const modelId = getModelId(this.apiConfiguration)
			const apiProtocol = getApiProtocol(this.apiConfiguration.apiProvider, modelId)

			// Respect user-configured provider rate limiting BEFORE we emit api_req_started.
			// This prevents the UI from showing an "API Request..." spinner while we are
			// intentionally waiting due to the rate limit slider.
			//
			// NOTE: We also set Task.lastGlobalApiRequestTime here to reserve this slot
			// before we build environment details (which can take time).
			// This ensures subsequent requests (including subtasks) still honour the
			// provider rate-limit window.
			await this.maybeWaitForProviderRateLimit(currentItem.retryAttempt ?? 0)
			Task.lastGlobalApiRequestTime = performance.now()

			await this.say(
				"api_req_started",
				JSON.stringify({
					apiProtocol,
				}),
			)

			const {
				showRooIgnoredFiles = false,
				includeDiagnosticMessages = true,
				maxDiagnosticMessages = 50,
				maxReadFileLine = 500 /*kilocode_change*/,
			} = (await this.providerRef.deref()?.getState()) ?? {}

			// kilocode_change start
			const [parsedUserContent, needsRulesFileCheck] = await processKiloUserContentMentions({
				context: this.getContext(),
				userContent: currentUserContent,
				cwd: this.cwd,
				urlContentFetcher: this.urlContentFetcher,
				fileContextTracker: this.fileContextTracker,
				rooIgnoreController: this.rooIgnoreController,
				showRooIgnoredFiles,
				includeDiagnosticMessages,
				maxDiagnosticMessages,
				maxReadFileLine,
			})

			if (needsRulesFileCheck) {
				await this.say(
					"error",
					"Issue with processing the /newrule command. Double check that, if '.kilocode/rules' already exists, it's a directory and not a file. Otherwise there was an issue referencing this file/directory",
				)
			}
			// kilocode_change end

			const environmentDetails = await getEnvironmentDetails(this, currentIncludeFileDetails)

			// Remove any existing environment_details blocks before adding fresh ones.
			// This prevents duplicate environment details when resuming tasks with XML tool calls,
			// where the old user message content may already contain environment details from the previous session.
			// We check for both opening and closing tags to ensure we're matching complete environment detail blocks,
			// not just mentions of the tag in regular content.
			const contentWithoutEnvDetails = parsedUserContent.filter((block) => {
				if (block.type === "text" && typeof block.text === "string") {
					// Check if this text block is a complete environment_details block
					// by verifying it starts with the opening tag and ends with the closing tag
					const isEnvironmentDetailsBlock =
						block.text.trim().startsWith("<environment_details>") &&
						block.text.trim().endsWith("</environment_details>")
					return !isEnvironmentDetailsBlock
				}
				return true
			})

			// Add environment details as its own text block, separate from tool
			// results.
			// kilocode_change start: support interleaved thinking for environment details
			const finalUserContent = addOrMergeUserContent(contentWithoutEnvDetails, [
				{ type: "text" as const, text: environmentDetails },
			])
			// kilocode_change end

			// Only add user message to conversation history if:
			// 1. This is the first attempt (retryAttempt === 0), AND
			// 2. The original userContent was not empty (empty signals delegation resume where
			//    the user message with tool_result and env details is already in history), OR
			// 3. The message was removed in a previous iteration (userMessageWasRemoved === true)
			// This prevents consecutive user messages while allowing re-add when needed
			const isEmptyUserContent = currentUserContent.length === 0
			const shouldAddUserMessage =
				((currentItem.retryAttempt ?? 0) === 0 && !isEmptyUserContent) || currentItem.userMessageWasRemoved
			if (shouldAddUserMessage) {
				await this.addToApiConversationHistory({ role: "user", content: finalUserContent })
				TelemetryService.instance.captureConversationMessage(this.taskId, "user")
			}

			// Since we sent off a placeholder api_req_started message to update the
			// webview while waiting to actually start the API request (to load
			// potential details for example), we need to update the text of that
			// message.
			const lastApiReqIndex = findLastIndex(this.clineMessages, (m) => m.say === "api_req_started")

			this.clineMessages[lastApiReqIndex].text = JSON.stringify({
				apiProtocol,
			} satisfies ClineApiReqInfo)

			await this.saveClineMessages()
			await this.providerRef.deref()?.postStateToWebview()

			try {
				let cacheWriteTokens = 0
				let cacheReadTokens = 0
				let inputTokens = 0
				let outputTokens = 0
				let totalCost: number | undefined

				// kilocode_change start
				let inferenceProvider: string | undefined
				let usageMissing = false
				const apiRequestStartTime = performance.now()
				// kilocode_change end

				// We can't use `api_req_finished` anymore since it's a unique case
				// where it could come after a streaming message (i.e. in the middle
				// of being updated or executed).
				// Fortunately `api_req_finished` was always parsed out for the GUI
				// anyways, so it remains solely for legacy purposes to keep track
				// of prices in tasks from history (it's worth removing a few months
				// from now).
				const updateApiReqMsg = (cancelReason?: ClineApiReqCancelReason, streamingFailedMessage?: string) => {
					if (lastApiReqIndex < 0 || !this.clineMessages[lastApiReqIndex]) {
						return
					}

					const existingData = JSON.parse(this.clineMessages[lastApiReqIndex].text || "{}")

					// Calculate total tokens and cost using provider-aware function
					const modelId = getModelId(this.apiConfiguration)
					const apiProtocol = getApiProtocol(this.apiConfiguration.apiProvider, modelId)

					const costResult =
						apiProtocol === "anthropic"
							? calculateApiCostAnthropic(
									streamModelInfo,
									inputTokens,
									outputTokens,
									cacheWriteTokens,
									cacheReadTokens,
								)
							: calculateApiCostOpenAI(
									streamModelInfo,
									inputTokens,
									outputTokens,
									cacheWriteTokens,
									cacheReadTokens,
								)

					this.clineMessages[lastApiReqIndex].text = JSON.stringify({
						...existingData,
						tokensIn: costResult.totalInputTokens,
						tokensOut: costResult.totalOutputTokens,
						cacheWrites: cacheWriteTokens,
						cacheReads: cacheReadTokens,
						cost: totalCost ?? costResult.totalCost,
						// kilocode_change start
						usageMissing,
						inferenceProvider,
						// kilocode_change end
						cancelReason,
						streamingFailedMessage,
					} satisfies ClineApiReqInfo)
				}

				const abortStream = async (cancelReason: ClineApiReqCancelReason, streamingFailedMessage?: string) => {
					if (this.diffViewProvider.isEditing) {
						await this.diffViewProvider.revertChanges() // closes diff view
					}

					// if last message is a partial we need to update and save it
					const lastMessage = this.clineMessages.at(-1)

					if (lastMessage && lastMessage.partial) {
						// lastMessage.ts = Date.now() DO NOT update ts since it is used as a key for virtuoso list
						lastMessage.partial = false
						// instead of streaming partialMessage events, we do a save and post like normal to persist to disk
					}

					// Update `api_req_started` to have cancelled and cost, so that
					// we can display the cost of the partial stream and the cancellation reason
					updateApiReqMsg(cancelReason, streamingFailedMessage)
					await this.saveClineMessages()

					// Signals to provider that it can retrieve the saved messages
					// from disk, as abortTask can not be awaited on in nature.
					this.didFinishAbortingStream = true
				}

				// Reset streaming state for each new API request
				this.taskCompletedInCurrentLoop = false
				this.currentStreamingContentIndex = 0
				this.currentStreamingDidCheckpoint = false
				this.assistantMessageContent = []
				this.didCompleteReadingStream = false
				this.userMessageContent = []
				this.userMessageContentReady = false
				this.didRejectTool = false
				this.didAlreadyUseTool = false
				// Reset tool failure flag for each new assistant turn - this ensures that tool failures
				// only prevent attempt_completion within the same assistant message, not across turns
				// (e.g., if a tool fails, then user sends a message saying "just complete anyway")
				this.didToolFailInCurrentTurn = false
				this.presentAssistantMessageLocked = false
				this.presentAssistantMessageHasPendingUpdates = false
				this.assistantMessageParser?.reset()
				this.streamingToolCallIndices.clear()
				// kilocode_change: each request owns its parser, including retry and cancellation.
				const nativeToolCallParser = NativeToolCallParser.createSession()

				await this.diffViewProvider.reset()

				// Cache model info once per API request to avoid repeated calls during streaming
				// This is especially important for tools and background usage collection
				this.cachedStreamingModel = this.api.getModel()
				const streamModelInfo = this.cachedStreamingModel.info
				const cachedModelId = this.cachedStreamingModel.id
				// Use the task's locked protocol instead of resolving fresh.
				// This ensures task resumption works correctly even if NTC settings changed.
				// Fallback to resolving if somehow _taskToolProtocol is not set (should not happen).
				const streamProtocol = resolveToolProtocol(
					this.apiConfiguration,
					streamModelInfo,
					this._taskToolProtocol,
				)
				const shouldUseXmlParser = streamProtocol === "xml"

				// Yields only if the first chunk is successful, otherwise will
				// allow the user to retry the request (most likely due to rate
				// limit error, which gets thrown on the first chunk).
				const stream = this.attemptApiRequest(currentItem.retryAttempt ?? 0, { skipProviderRateLimit: true })
				let assistantMessage = ""
				let reasoningMessage = ""
				let pendingGroundingSources: GroundingSource[] = []
				this.isStreaming = true

				// kilocode_change start
				const antThinkingContent = new Array<
					Anthropic.Messages.RedactedThinkingBlock | Anthropic.Messages.ThinkingBlock
				>()
				// kilocode_change end

				let streamAbortSignal: AbortSignal | undefined
				let streamAbortListener: (() => void) | undefined
				let streamAbortPromise: Promise<never> | undefined

				try {
					const iterator = stream[Symbol.asyncIterator]()

					const ensureAbortPromise = (): void => {
						if (streamAbortPromise || !this.currentRequestAbortController) {
							return
						}

						streamAbortSignal = this.currentRequestAbortController.signal
						streamAbortPromise = new Promise<never>((_, reject) => {
							if (streamAbortSignal!.aborted) {
								reject(new Error("Request cancelled by user"))
							} else {
								streamAbortListener = () => reject(new Error("Request cancelled by user"))
								streamAbortSignal!.addEventListener("abort", streamAbortListener)
							}
						})
					}

					// Do not impose an application-level timeout between chunks: reasoning
					// providers may legitimately pause longer than the first-byte timeout.
					const nextChunkWithAbort = async () => {
						ensureAbortPromise()
						return this.waitForNextApiStreamChunk(iterator, streamAbortPromise)
					}

					let item = await nextChunkWithAbort()
					while (!item.done) {
						const chunk = item.value
						item = await nextChunkWithAbort()
						if (!chunk) {
							// Sometimes chunk is undefined, no idea that can cause
							// it, but this workaround seems to fix it.
							continue
						}

						switch (chunk.type) {
							case "reasoning": {
								reasoningMessage += chunk.text
								// Only apply formatting if the message contains sentence-ending punctuation followed by **
								let formattedReasoning = reasoningMessage
								if (reasoningMessage.includes("**")) {
									// Add line breaks before **Title** patterns that appear after sentence endings
									// This targets section headers like "...end of sentence.**Title Here**"
									// Handles periods, exclamation marks, and question marks
									formattedReasoning = reasoningMessage.replace(
										/([.!?])\*\*([^*\n]+)\*\*/g,
										"$1\n\n**$2**",
									)
								}
								await this.say("reasoning", formattedReasoning, undefined, true)
								break
							}
							case "usage":
								inputTokens += chunk.inputTokens
								outputTokens += chunk.outputTokens
								cacheWriteTokens += chunk.cacheWriteTokens ?? 0
								cacheReadTokens += chunk.cacheReadTokens ?? 0
								totalCost = chunk.totalCost
								inferenceProvider = chunk.inferenceProvider // kilocode_change
								break
							case "grounding":
								// Handle grounding sources separately from regular content
								// to prevent state persistence issues - store them separately
								if (chunk.sources && chunk.sources.length > 0) {
									pendingGroundingSources.push(...chunk.sources)
								}
								break
							// kilocode_change start
							case "ant_thinking":
								antThinkingContent.push({
									type: "thinking",
									thinking: chunk.thinking,
									signature: chunk.signature,
								})
								break
							case "ant_redacted_thinking":
								antThinkingContent.push({
									type: "redacted_thinking",
									data: chunk.data,
								})
								break
							// kilocode_change end
							case "tool_call_partial": {
								// Process raw tool call chunk through NativeToolCallParser
								// which handles tracking, buffering, and emits events
								const events = nativeToolCallParser.processRawChunk({
									index: chunk.index,
									id: chunk.id,
									name: chunk.name,
									arguments: chunk.arguments,
								})

								for (const event of events) {
									if (event.type === "tool_call_start") {
										// Guard against duplicate tool_call_start events for the same tool ID.
										// This can occur due to stream retry, reconnection, or API quirks.
										// Without this check, duplicate tool_use blocks with the same ID would
										// be added to assistantMessageContent, causing API 400 errors:
										// "tool_use ids must be unique"
										if (this.streamingToolCallIndices.has(event.id)) {
											console.warn(
												`[Task#${this.taskId}] Ignoring duplicate tool_call_start for ID: ${event.id} (tool: ${event.name})`,
											)
											continue
										}

										// Initialize streaming in NativeToolCallParser
										nativeToolCallParser.startStreamingToolCall(event.id, event.name as ToolName)

										// Before adding a new tool, finalize any preceding text block
										// This prevents the text block from blocking tool presentation
										sealPrecedingPartialText(this.assistantMessageContent)

										// Track the index where this tool will be stored
										const toolUseIndex = this.assistantMessageContent.length
										this.streamingToolCallIndices.set(event.id, toolUseIndex)

										// Create initial partial tool use
										const partialToolUse: ToolUse = {
											type: "tool_use",
											name: event.name as ToolName,
											params: {},
											partial: true,
										}

										// Store the ID for native protocol
										;(partialToolUse as any).id = event.id

										// Add to content and present
										this.assistantMessageContent.push(partialToolUse)
										this.userMessageContentReady = false
										presentAssistantMessage(this)
									} else if (event.type === "tool_call_delta") {
										// Process chunk using streaming JSON parser
										const partialToolUse = nativeToolCallParser.processStreamingChunk(
											event.id,
											event.delta,
										)

										if (partialToolUse) {
											// Get the index for this tool call
											const toolUseIndex = this.streamingToolCallIndices.get(event.id)
											if (toolUseIndex !== undefined) {
												// Store the ID for native protocol
												;(partialToolUse as any).id = event.id

												// Update the existing tool use with new partial data
												this.assistantMessageContent[toolUseIndex] = partialToolUse

												// Present updated tool use
												presentAssistantMessage(this)
											}
										}
									} else if (event.type === "tool_call_end") {
										// Finalize the streaming tool call
										const finalToolUse = nativeToolCallParser.finalizeStreamingToolCall(event.id)

										// Get the index for this tool call
										const toolUseIndex = this.streamingToolCallIndices.get(event.id)

										if (finalToolUse) {
											// Store the tool call ID
											;(finalToolUse as any).id = event.id

											// Get the index and replace partial with final
											if (toolUseIndex !== undefined) {
												this.assistantMessageContent[toolUseIndex] = finalToolUse
											}

											// Clean up tracking
											this.streamingToolCallIndices.delete(event.id)

											// Mark that we have new content to process
											this.userMessageContentReady = false

											// Present the finalized tool call
											presentAssistantMessage(this)
										} else if (toolUseIndex !== undefined) {
											// finalizeStreamingToolCall returned null (malformed JSON or missing args)
											// We still need to mark the tool as non-partial so it gets executed
											// The tool's validation will catch any missing required parameters
											const existingToolUse = this.assistantMessageContent[toolUseIndex]
											if (existingToolUse && existingToolUse.type === "tool_use") {
												existingToolUse.partial = false
												// Ensure it has the ID for native protocol
												;(existingToolUse as any).id = event.id
											}

											// Clean up tracking
											this.streamingToolCallIndices.delete(event.id)

											// Mark that we have new content to process
											this.userMessageContentReady = false

											// Present the tool call - validation will handle missing params
											presentAssistantMessage(this)
										}
									}
								}
								break
							}

							case "tool_call": {
								// Legacy: Handle complete tool calls (for backward compatibility)
								// Convert native tool call to ToolUse format
								const toolUse = NativeToolCallParser.parseToolCall({
									id: chunk.id,
									name: chunk.name as ToolName,
									arguments: chunk.arguments,
								})

								// Seal preceding text before the tool so later native text
								// chunks do not recopy the opening sentence into a new block.
								sealPrecedingPartialText(this.assistantMessageContent)

								if (!toolUse) {
									// Keep malformed native calls inside the normal tool-result path. Dropping
									// the call here leaves userMessageContentReady false forever and makes the
									// task appear frozen with no recovery controls.
									console.error(`Failed to parse tool call for task ${this.taskId}:`, chunk)
									const fallbackToolUse: ToolUse = {
										type: "tool_use",
										id: chunk.id,
										name: chunk.name as ToolName,
										params: {},
										partial: false,
									}
									this.assistantMessageContent.push(fallbackToolUse)
									this.userMessageContentReady = false
									void presentAssistantMessage(this)
									break
								}

								// Store the tool call ID on the ToolUse object for later reference
								// This is needed to create tool_result blocks that reference the correct tool_use_id
								toolUse.id = chunk.id

								// Add the tool use to assistant message content
								this.assistantMessageContent.push(toolUse)

								// Mark that we have new content to process
								this.userMessageContentReady = false

								// Present the tool call to user - presentAssistantMessage will execute
								// tools sequentially and accumulate all results in userMessageContent
								void presentAssistantMessage(this)
								break
							}
							case "text": {
								assistantMessage += chunk.text

								// Use the protocol determined at the start of streaming
								// Don't rely solely on parser existence - parser might exist from previous state
								if (shouldUseXmlParser && this.assistantMessageParser) {
									// XML protocol: Parse raw assistant message chunk into content blocks
									const prevLength = this.assistantMessageContent.length
									this.assistantMessageContent = this.assistantMessageParser.processChunk(chunk.text)

									if (this.assistantMessageContent.length > prevLength) {
										// New content we need to present, reset to
										// false in case previous content set this to true.
										this.userMessageContentReady = false
									}

									// Present content to user.
									presentAssistantMessage(this)
								} else {
									// Native protocol: Text chunks are plain text, not XML tool calls.
									// After a tool the last block is no longer partial text, so assigning
									// the full accumulated string would recopy the opening sentence.
									const { created } = appendNativeStreamText(
										this.assistantMessageContent,
										assistantMessage,
									)
									if (created) {
										this.userMessageContentReady = false
									}

									// Present content to user
									presentAssistantMessage(this)
								}
								break
							}
						}

						if (this.abort) {
							console.log(`aborting stream, this.abandoned = ${this.abandoned}`)

							if (!this.abandoned) {
								// Only need to gracefully abort if this instance
								// isn't abandoned (sometimes OpenRouter stream
								// hangs, in which case this would affect future
								// instances of Cline).
								await abortStream("user_cancelled")
							}

							break // Aborts the stream.
						}

						if (this.didRejectTool) {
							// `userContent` has a tool rejection, so interrupt the
							// assistant's response to present the user's feedback.
							assistantMessage += "\n\n[Response interrupted by user feedback]"
							// Instead of setting this preemptively, we allow the
							// present iterator to finish and set
							// userMessageContentReady when its ready.
							// this.userMessageContentReady = true
							break
						}

						if (this.didAlreadyUseTool) {
							assistantMessage +=
								"\n\n[Response interrupted by a tool use result. Only one tool may be used at a time and should be placed at the end of the message.]"
							break
						}
					}

					// Finalize any remaining streaming tool calls that weren't explicitly ended
					// This is critical for MCP tools which need tool_call_end events to be properly
					// converted from ToolUse to McpToolUse via finalizeStreamingToolCall()
					const finalizeEvents = nativeToolCallParser.finalizeRawChunks()
					for (const event of finalizeEvents) {
						if (event.type === "tool_call_end") {
							// Finalize the streaming tool call
							const finalToolUse = nativeToolCallParser.finalizeStreamingToolCall(event.id)

							// Get the index for this tool call
							const toolUseIndex = this.streamingToolCallIndices.get(event.id)

							if (finalToolUse) {
								// Store the tool call ID
								;(finalToolUse as any).id = event.id

								// Get the index and replace partial with final
								if (toolUseIndex !== undefined) {
									this.assistantMessageContent[toolUseIndex] = finalToolUse
								}

								// Clean up tracking
								this.streamingToolCallIndices.delete(event.id)

								// Mark that we have new content to process
								this.userMessageContentReady = false

								// Present the finalized tool call
								presentAssistantMessage(this)
							} else if (toolUseIndex !== undefined) {
								// finalizeStreamingToolCall returned null (malformed JSON or missing args)
								// We still need to mark the tool as non-partial so it gets executed
								// The tool's validation will catch any missing required parameters
								const existingToolUse = this.assistantMessageContent[toolUseIndex]
								if (existingToolUse && existingToolUse.type === "tool_use") {
									existingToolUse.partial = false
									// Ensure it has the ID for native protocol
									;(existingToolUse as any).id = event.id
								}

								// Clean up tracking
								this.streamingToolCallIndices.delete(event.id)

								// Mark that we have new content to process
								this.userMessageContentReady = false

								// Present the tool call - validation will handle missing params
								presentAssistantMessage(this)
							}
						}
					}

					// Create a copy of current token values to avoid race conditions
					const currentTokens = {
						input: inputTokens,
						output: outputTokens,
						cacheWrite: cacheWriteTokens,
						cacheRead: cacheReadTokens,
						total: totalCost,
					}

					const drainStreamInBackgroundToFindAllUsage = async (apiReqIndex: number) => {
						const timeoutMs = DEFAULT_USAGE_COLLECTION_TIMEOUT_MS
						const startTime = performance.now()
						const modelId = getModelId(this.apiConfiguration)

						// Local variables to accumulate usage data without affecting the main flow
						let bgInputTokens = currentTokens.input
						let bgOutputTokens = currentTokens.output
						let bgCacheWriteTokens = currentTokens.cacheWrite
						let bgCacheReadTokens = currentTokens.cacheRead
						let bgTotalCost = currentTokens.total

						// kilocode_change start
						const refreshApiReqMsg = async (messageIndex: number) => {
							// Update the API request message with the latest usage data
							updateApiReqMsg()
							await this.saveClineMessages()

							// Update the specific message in the webview
							const apiReqMessage = this.clineMessages[messageIndex]
							if (apiReqMessage) {
								await this.updateClineMessage(apiReqMessage)
							}
						}
						// kilocode_change end

						// Helper function to capture telemetry and update messages
						const captureUsageData = async (
							tokens: {
								input: number
								output: number
								cacheWrite: number
								cacheRead: number
								total?: number
							},
							messageIndex: number = apiReqIndex,
						) => {
							if (
								tokens.input > 0 ||
								tokens.output > 0 ||
								tokens.cacheWrite > 0 ||
								tokens.cacheRead > 0
							) {
								// Update the shared variables atomically
								inputTokens = tokens.input
								outputTokens = tokens.output
								cacheWriteTokens = tokens.cacheWrite
								cacheReadTokens = tokens.cacheRead
								totalCost = tokens.total

								// Update the API request message with the latest usage data
								updateApiReqMsg()
								await this.saveClineMessages()

								// Update the specific message in the webview
								const apiReqMessage = this.clineMessages[messageIndex]
								if (apiReqMessage) {
									await this.updateClineMessage(apiReqMessage)
								}

								// Capture telemetry with provider-aware cost calculation
								const modelId = getModelId(this.apiConfiguration)
								const apiProtocol = getApiProtocol(this.apiConfiguration.apiProvider, modelId)

								// Use the appropriate cost function based on the API protocol
								const costResult =
									apiProtocol === "anthropic"
										? calculateApiCostAnthropic(
												streamModelInfo,
												tokens.input,
												tokens.output,
												tokens.cacheWrite,
												tokens.cacheRead,
											)
										: calculateApiCostOpenAI(
												streamModelInfo,
												tokens.input,
												tokens.output,
												tokens.cacheWrite,
												tokens.cacheRead,
											)

								TelemetryService.instance.captureLlmCompletion(this.taskId, {
									inputTokens: costResult.totalInputTokens,
									outputTokens: costResult.totalOutputTokens,
									cacheWriteTokens: tokens.cacheWrite,
									cacheReadTokens: tokens.cacheRead,
									cost: tokens.total ?? costResult.totalCost,
									// kilocode_change start
									completionTime: performance.now() - apiRequestStartTime,
									inferenceProvider,
									// kilocode_change end
								})
							}
						}

						try {
							// Continue processing the original stream from where the main loop left off
							let usageFound = false
							let chunkCount = 0

							// Use the same iterator that the main loop was using
							while (!item.done) {
								// Check for timeout
								if (performance.now() - startTime > timeoutMs) {
									console.warn(
										`[Background Usage Collection] Timed out after ${timeoutMs}ms for model: ${modelId}, processed ${chunkCount} chunks`,
									)
									// Clean up the iterator before breaking
									if (iterator.return) {
										await iterator.return(undefined)
									}
									break
								}

								const chunk = item.value
								item = await iterator.next()
								chunkCount++

								if (chunk && chunk.type === "usage") {
									usageFound = true
									bgInputTokens += chunk.inputTokens
									bgOutputTokens += chunk.outputTokens
									bgCacheWriteTokens += chunk.cacheWriteTokens ?? 0
									bgCacheReadTokens += chunk.cacheReadTokens ?? 0
									bgTotalCost = chunk.totalCost
									inferenceProvider = chunk.inferenceProvider // kilocode_change
								}
							}

							if (
								usageFound ||
								bgInputTokens > 0 ||
								bgOutputTokens > 0 ||
								bgCacheWriteTokens > 0 ||
								bgCacheReadTokens > 0
							) {
								// We have usage data either from a usage chunk or accumulated tokens
								await captureUsageData(
									{
										input: bgInputTokens,
										output: bgOutputTokens,
										cacheWrite: bgCacheWriteTokens,
										cacheRead: bgCacheReadTokens,
										total: bgTotalCost,
									},
									lastApiReqIndex,
								)
							} else {
								console.warn(
									`[Background Usage Collection] Suspicious: request ${apiReqIndex} is complete, but no usage info was found. Model: ${modelId}`,
								)
								// kilocode_change start
								usageMissing = true
								await refreshApiReqMsg(apiReqIndex)
								// kilocode_change end
							}
						} catch (error) {
							console.error("Error draining stream for usage data:", error)
							// Still try to capture whatever usage data we have collected so far
							if (
								bgInputTokens > 0 ||
								bgOutputTokens > 0 ||
								bgCacheWriteTokens > 0 ||
								bgCacheReadTokens > 0
							) {
								await captureUsageData(
									{
										input: bgInputTokens,
										output: bgOutputTokens,
										cacheWrite: bgCacheWriteTokens,
										cacheRead: bgCacheReadTokens,
										total: bgTotalCost,
									},
									lastApiReqIndex,
								)
								// kilocode_change start
							} else {
								usageMissing = true
								await refreshApiReqMsg(apiReqIndex)
								// kilocode_change end
							}
						}
					}

					// Start the background task and handle any errors
					drainStreamInBackgroundToFindAllUsage(lastApiReqIndex).catch((error) => {
						console.error("Background usage collection failed:", error)
					})
				} catch (error) {
					// Abandoned happens when extension is no longer waiting for the
					// Cline instance to finish aborting (error is thrown here when
					// any function in the for loop throws due to this.abort).
					if (!this.abandoned) {
						// kilocode_change: only a deliberate cancel/replace is
						// non-retryable. Transport AbortError must auto-retry.
						const cancelled = this.isNonRetryableCancelledStream(error, streamAbortSignal)
						const cancelReason: ClineApiReqCancelReason = cancelled ? "user_cancelled" : "streaming_failed"

						const rawErrorMessage = error.message ?? JSON.stringify(serializeError(error), null, 2)
						const streamingFailedMessage = cancelled
							? undefined
							: `${t("common:interruption.streamTerminatedByProvider")}: ${rawErrorMessage}`

						// Clean up partial state
						await abortStream(cancelReason, streamingFailedMessage)

						if (cancelled) {
							this.abortReason = cancelReason
							await this.abortTask()
						} else {
							console.error(
								`[Task#${this.taskId}.${this.instanceId}] Stream failed, will retry: ${streamingFailedMessage}`,
							)

							await this.backoffAndAnnounce(currentItem.retryAttempt ?? 0, error)

							if (this.abort) {
								console.log(
									`[Task#${this.taskId}.${this.instanceId}] Task aborted during mid-stream retry backoff`,
								)
								this.abortReason = "user_cancelled"
								await this.abortTask()
								break
							}

							stack.push({
								userContent: currentUserContent,
								includeFileDetails: false,
								retryAttempt: (currentItem.retryAttempt ?? 0) + 1,
							})
							continue
						}
					}
				} finally {
					// kilocode_change: release incomplete argument buffers even after a failed stream.
					nativeToolCallParser.clearAllStreamingToolCalls()
					nativeToolCallParser.clearRawChunkState()
					this.isStreaming = false
					if (streamAbortSignal && streamAbortListener) {
						streamAbortSignal.removeEventListener("abort", streamAbortListener)
					}
					// Clean up the abort controller when streaming completes
					this.currentRequestAbortController = undefined
				}

				// Need to call here in case the stream was aborted.
				if (this.abort || this.abandoned) {
					throw new Error(
						`[KiloCode#recursivelyMakeClineRequests] task ${this.taskId}.${this.instanceId} aborted`,
					)
				}

				this.didCompleteReadingStream = true

				// Set any blocks to be complete to allow `presentAssistantMessage`
				// to finish and set `userMessageContentReady` to true.
				// (Could be a text block that had no subsequent tool uses, or a
				// text block at the very end, or an invalid tool use, etc. Whatever
				// the case, `presentAssistantMessage` relies on these blocks either
				// to be completed or the user to reject a block in order to proceed
				// and eventually set userMessageContentReady to true.)
				const partialBlocks = this.assistantMessageContent.filter((block) => block.partial)
				partialBlocks.forEach((block) => (block.partial = false))

				// Can't just do this b/c a tool could be in the middle of executing.
				// this.assistantMessageContent.forEach((e) => (e.partial = false))

				// Now that the stream is complete, finalize any remaining partial content blocks (XML protocol only)
				// Use the protocol determined at the start of streaming
				if (shouldUseXmlParser && this.assistantMessageParser) {
					this.assistantMessageParser.finalizeContentBlocks()
					const parsedBlocks = this.assistantMessageParser.getContentBlocks()
					// For XML protocol: Use only parsed blocks (includes both text and tool_use parsed from XML)
					this.assistantMessageContent = parsedBlocks
				}

				// Present any partial blocks that were just completed
				// For XML protocol: includes both text and tool_use blocks parsed from the text stream
				// For native protocol: tool_use blocks were already presented during streaming via
				// tool_call_partial events, but we still need to present them if they exist (e.g., malformed)
				if (partialBlocks.length > 0) {
					// If there is content to update then it will complete and
					// update `this.userMessageContentReady` to true, which we
					// `pWaitFor` before making the next request.
					presentAssistantMessage(this)
				}

				// Note: updateApiReqMsg() is now called from within drainStreamInBackgroundToFindAllUsage
				// to ensure usage data is captured even when the stream is interrupted. The background task
				// uses local variables to accumulate usage data before atomically updating the shared state.

				// Complete the reasoning message if it exists
				// We can't use say() here because the reasoning message may not be the last message
				// (other messages like text blocks or tool uses may have been added after it during streaming)
				if (reasoningMessage) {
					const lastReasoningIndex = findLastIndex(
						this.clineMessages,
						(m) => m.type === "say" && m.say === "reasoning",
					)

					if (lastReasoningIndex !== -1 && this.clineMessages[lastReasoningIndex].partial) {
						this.clineMessages[lastReasoningIndex].partial = false
						await this.updateClineMessage(this.clineMessages[lastReasoningIndex])
					}
				}

				await this.saveClineMessages()
				await this.providerRef.deref()?.postStateToWebview()

				// Reset parser after each complete conversation round (XML protocol only)
				this.assistantMessageParser?.reset()

				// Now add to apiConversationHistory.
				// Need to save assistant responses to file before proceeding to
				// tool use since user can exit at any moment and we wouldn't be
				// able to save the assistant's response.

				// Check if we have any content to process (text or tool uses)
				const hasTextContent = assistantMessage.length > 0

				const hasToolUses = this.assistantMessageContent.some(
					(block) => block.type === "tool_use" || block.type === "mcp_tool_use",
				)

				if (hasTextContent || hasToolUses) {
					// Reset counter when we get a successful response with content
					this.consecutiveNoAssistantMessagesCount = 0
					// Display grounding sources to the user if they exist
					if (pendingGroundingSources.length > 0) {
						const citationLinks = pendingGroundingSources.map((source, i) => `[${i + 1}](${source.url})`)
						const sourcesText = `${t("common:gemini.sources")} ${citationLinks.join(", ")}`

						await this.say("text", sourcesText, undefined, false, undefined, undefined, {
							isNonInteractive: true,
						})
					}

					// Native protocol must keep text and tools in stream order.
					// XML protocol still stores the raw assistant string because
					// tools live in the text, not as native tool_use blocks.
					const assistantContent = shouldUseXmlParser
						? [
								...antThinkingContent,
								...(assistantMessage ? [{ type: "text" as const, text: assistantMessage }] : []),
							]
						: buildNativeAssistantApiContent(this.assistantMessageContent, antThinkingContent)

					await this.addToApiConversationHistory(
						{ role: "assistant", content: assistantContent },
						reasoningMessage || undefined,
					)

					TelemetryService.instance.captureConversationMessage(this.taskId, "assistant")

					// NOTE: This comment is here for future reference - this was a
					// workaround for `userMessageContent` not getting set to true.
					// It was due to it not recursively calling for partial blocks
					// when `didRejectTool`, so it would get stuck waiting for a
					// partial block to complete before it could continue.
					// In case the content blocks finished it may be the api stream
					// finished after the last parsed content block was executed, so
					// we are able to detect out of bounds and set
					// `userMessageContentReady` to true (note you should not call
					// `presentAssistantMessage` since if the last block i
					//  completed it will be presented again).
					// const completeBlocks = this.assistantMessageContent.filter((block) => !block.partial) // If there are any partial blocks after the stream ended we can consider them invalid.
					// if (this.currentStreamingContentIndex >= completeBlocks.length) {
					// 	this.userMessageContentReady = true
					// }

					const hasUnboundedToolWait = this.assistantMessageContent.some(
						(content) =>
							content.type === "tool_use" &&
							(content.name === "execute_command" || content.name === "dispatch_subagents"),
					)

					try {
						// Commands, parallel subagents, and user-controlled approvals are
						// intentionally unbounded. For other tool states, keep a watchdog that
						// only consumes active execution time.
						await waitForToolResultReady(
							this,
							hasUnboundedToolWait ? undefined : getToolResultWaitTimeoutMs(),
						)
					} catch (error) {
						const message =
							error instanceof Error ? error.message : `Tool result wait failed: ${String(error)}`
						console.error(`[Task#${this.taskId}] ${message}`)
						this.didToolFailInCurrentTurn = true

						const existingToolResultIds = new Set(
							this.userMessageContent
								.filter((content) => content.type === "tool_result")
								.map((content) => content.tool_use_id),
						)
						for (const content of this.assistantMessageContent) {
							if (
								(content.type === "tool_use" || content.type === "mcp_tool_use") &&
								content.id &&
								!existingToolResultIds.has(content.id)
							) {
								this.pushToolResultToUserContent({
									type: "tool_result",
									tool_use_id: content.id,
									content: `Tool execution did not finish in time: ${message}`,
									is_error: true,
								})
							}
						}

						this.userMessageContentReady = true
						this.userMessageContent.push({
							type: "text",
							text: `Tool execution did not finish in time. ${message}`,
						})
					}

					// If the model did not tool use, then we need to tell it to
					// either use a tool or attempt_completion.
					const didToolUse = this.assistantMessageContent.some(
						(block) => block.type === "tool_use" || block.type === "mcp_tool_use",
					)

					if (!didToolUse) {
						// Some providers return a complete final answer without the required
						// attempt_completion tool. In DeepTask, promote that already-rendered
						// answer to the green soft-completion state instead of stopping with
						// plain text and a resume_task prompt.
						const promotedToSoftCompletion =
							(await this.shouldDowngradeCompletionToActiveResponse()) &&
							assistantMessage.trim() &&
							(await this.promoteLastAssistantTextToSoftCompletion())
						if (promotedToSoftCompletion) {
							this.markActiveResponseCompletionHandled()
						} else {
							// Increment consecutive no-tool-use counter
							this.consecutiveNoToolUseCount++

							// Only show error and count toward mistake limit after 2 consecutive failures
							if (this.consecutiveNoToolUseCount >= 2) {
								await this.say("error", "MODEL_NO_TOOLS_USED")
								// Only count toward mistake limit after second consecutive failure
								this.consecutiveMistakeCount++
							}

							// Use the task's locked protocol for consistent behavior. Progress-list
							// expansion remains visible as an environment reminder, not a hard retry
							// barrier after a real human instruction.
							const noToolsText = formatResponse.noToolsUsed(this._taskToolProtocol ?? "xml")
							this.userMessageContent.push({
								type: "text",
								text: noToolsText,
							})
						}
					} else {
						// Reset counter when tools are used successfully
						this.consecutiveNoToolUseCount = 0
					}

					if (this.taskCompletedInCurrentLoop) {
						// Hard completion is terminal for this request loop. Do not replay the
						// tool result into the model, which can trigger duplicate summaries.
						this.userMessageContent = []
						return true
					}

					// kilocode_change start
					// Soft completion already rendered a green completion_result and ends
					// this loop. Do NOT keep the attempt_completion tool_use in API history:
					// the next user message would re-see that final result/release link and
					// often restate it instead of adding new task items.
					// Also discard any synthetic tool_result so the protocol does not force
					// another empty tool call after the soft boundary.
					if (this.endCurrentLoopAfterActiveCompletion) {
						this.userMessageContent = []
						this.stripCompletedAttemptCompletionFromHistory()
						await this.saveApiConversationHistory()
						return true
					}
					// kilocode_change end

					// Push to stack if there's content OR if we're paused waiting for a subtask.
					// When paused, we push an empty item so the loop continues to the pause check.
					if (this.userMessageContent.length > 0 || this.isPaused) {
						stack.push({
							userContent: [...this.userMessageContent], // Create a copy to avoid mutation issues
							includeFileDetails: false, // Subsequent iterations don't need file details
						})

						// Add periodic yielding to prevent blocking
						await new Promise((resolve) => setImmediate(resolve))
					}

					continue
				} else {
					// If there's no assistant_responses, that means we got no text
					// or tool_use content blocks from API which we should assume is
					// an error.

					// kilocode_change start
					TelemetryService.instance.captureEvent(TelemetryEventName.NO_ASSISTANT_MESSAGES)
					// kilocode_change end
					// Increment consecutive no-assistant-messages counter
					this.consecutiveNoAssistantMessagesCount++

					// Only show error and count toward mistake limit after 2 consecutive failures
					// This provides a "grace retry" - first failure retries silently
					if (this.consecutiveNoAssistantMessagesCount >= 2) {
						await this.say("error", "MODEL_NO_ASSISTANT_MESSAGES")
					}

					// IMPORTANT: For native tool protocol, we already added the user message to
					// apiConversationHistory at line 1876. Since the assistant failed to respond,
					// we need to remove that message before retrying to avoid having two consecutive
					// user messages (which would cause tool_result validation errors).
					let state = await this.providerRef.deref()?.getState()
					// Use the task's locked protocol, NOT current settings
					if (isNativeProtocol(this._taskToolProtocol ?? "xml") && this.apiConversationHistory.length > 0) {
						const lastMessage = this.apiConversationHistory[this.apiConversationHistory.length - 1]
						if (lastMessage.role === "user") {
							// Remove the last user message that we added earlier
							this.apiConversationHistory.pop()
						}
					}

					// kilocode_change: empty assistant output auto-retries.
					await this.backoffAndAnnounce(
						currentItem.retryAttempt ?? 0,
						new Error(
							"Unexpected API Response: The language model did not provide any assistant messages. This may indicate an issue with the API or the model's output.",
						),
					)

					if (this.abort) {
						console.log(
							`[Task#${this.taskId}.${this.instanceId}] Task aborted during empty-assistant retry backoff`,
						)
						break
					}

					stack.push({
						userContent: currentUserContent,
						includeFileDetails: false,
						retryAttempt: (currentItem.retryAttempt ?? 0) + 1,
						userMessageWasRemoved: true,
					})
					continue
				}

				// If we reach here without continuing, return false (will always be false for now)
				return false
			} catch (error) {
				// This should never happen since the only thing that can throw an
				// error is the attemptApiRequest, which is wrapped in a try catch
				// that sends an ask where if noButtonClicked, will clear current
				// task and destroy this instance. However to avoid unhandled
				// promise rejection, we will end this loop which will end execution
				// of this instance (see `startTask`).
				return true // Needs to be true so parent loop knows to end task.
			}
		}

		// If we exit the while loop normally (stack is empty), return false
		return false
	}

	// kilocode_change start
	async loadContext(
		userContent: UserContent,
		includeFileDetails: boolean = false,
	): Promise<[UserContent, string, boolean]> {
		// Track if we need to check clinerulesFile
		let needsClinerulesFileCheck = false

		// bookmark
		const { localWorkflowToggles, globalWorkflowToggles } = await refreshWorkflowToggles(
			this.getContext(),
			this.cwd,
		)

		const processUserContent = async () => {
			// This is a temporary solution to dynamically load context mentions from tool results. It checks for the presence of tags that indicate that the tool was rejected and feedback was provided (see formatToolDeniedFeedback, attemptCompletion, executeCommand, and consecutiveMistakeCount >= 3) or "<answer>" (see askFollowupQuestion), we place all user generated content in these tags so they can effectively be used as markers for when we should parse mentions). However if we allow multiple tools responses in the future, we will need to parse mentions specifically within the user content tags.
			// (Note: this caused the @/ import alias bug where file contents were being parsed as well, since v2 converted tool results to text blocks)
			return await Promise.all(
				userContent.map(async (block) => {
					if (block.type === "text") {
						// We need to ensure any user generated content is wrapped in one of these tags so that we know to parse mentions
						// FIXME: Only parse text in between these tags instead of the entire text block which may contain other tool results. This is part of a larger issue where we shouldn't be using regex to parse mentions in the first place (ie for cases where file paths have spaces)
						if (
							block.text.includes("<feedback>") ||
							block.text.includes("<answer>") ||
							block.text.includes("<task>") ||
							block.text.includes("<user_message>")
						) {
							const parsedText = await parseMentions(
								block.text,
								this.cwd,
								this.urlContentFetcher,
								this.fileContextTracker,
							)

							// when parsing slash commands, we still want to allow the user to provide their desired context
							const { processedText, needsRulesFileCheck: needsCheck } = await parseKiloSlashCommands(
								parsedText.text,
								localWorkflowToggles,
								globalWorkflowToggles,
							)

							if (needsCheck) {
								needsClinerulesFileCheck = true
							}

							return {
								...block,
								text: processedText,
							}
						}
					}
					return block
				}),
			)
		}

		// Run initial promises in parallel
		const [processedUserContent, environmentDetails] = await Promise.all([
			processUserContent(),
			getEnvironmentDetails(this, includeFileDetails),
		])
		// const [parsedUserContent, environmentDetails, clinerulesError] = await this.loadContext(
		// 	userContent,
		// 	includeFileDetails,
		// )

		// After processing content, check clinerulesData if needed
		let clinerulesError = false
		if (needsClinerulesFileCheck) {
			clinerulesError = await ensureLocalKilorulesDirExists(this.cwd, GlobalFileNames.kiloRules)
		}

		// Return all results
		return [processedUserContent, environmentDetails, clinerulesError]
	}
	// kilocode_change end

	/*private kilocode_change*/ async getSystemPrompt(): Promise<string> {
		const { mcpEnabled } = (await this.providerRef.deref()?.getState()) ?? {}
		let mcpHub: McpHub | undefined
		if (mcpEnabled ?? true) {
			const provider = this.providerRef.deref()

			if (!provider) {
				throw new Error("Provider reference lost during view transition")
			}

			// Wait for MCP hub initialization through McpServerManager
			mcpHub = await McpServerManager.getInstance(provider.context, provider)

			if (!mcpHub) {
				throw new Error("Failed to get MCP hub from server manager")
			}

			// Wait for MCP servers to be connected before generating system prompt
			await pWaitFor(() => !mcpHub!.isConnecting, { timeout: 10_000 }).catch(() => {
				console.error("MCP servers failed to connect in time")
			})
		}

		const rooIgnoreInstructions = this.rooIgnoreController?.getInstructions()

		const state = await this.providerRef.deref()?.getState()

		const {
			browserViewportSize,
			customModes,
			customModePrompts,
			customInstructions,
			experiments,
			enableMcpServerCreation,
			browserToolEnabled,
			language,
			maxConcurrentFileReads,
			maxReadFileLine,
			apiConfiguration,
			enableSubfolderRules,
		} = state ?? {}

		return await (async () => {
			const provider = this.providerRef.deref()

			if (!provider) {
				throw new Error("Provider not available")
			}

			// kilocode_change start: use the task's own resolved mode (_taskMode) instead
			// of provider state's mode. state.mode is a race for new tasks — the evolve-N
			// auto-upgrade writes the provider state AFTER initializeTaskMode resolves,
			// so reading state.mode here can resurrect the stale pre-upgrade mode.
			const mode = this._taskMode ?? (await this.getTaskMode())
			// Align browser tool enablement with generateSystemPrompt: require model image support,
			// mode to include the browser group, and the user setting to be enabled.
			const modeConfig = getModeBySlug(mode ?? defaultModeSlug, customModes)
			const modeSupportsBrowser = modeConfig?.groups.some((group) => getGroupName(group) === "browser") ?? false

			// Check if model supports browser capability (images)
			const modelInfo = this.api.getModel().info
			const modelSupportsBrowser = (modelInfo as any)?.supportsImages === true

			const canUseBrowserTool = modelSupportsBrowser && modeSupportsBrowser && (browserToolEnabled ?? true)

			// Use the task's locked protocol for system prompt consistency.
			// This ensures the system prompt matches the protocol the task was started with,
			// even if user settings have changed since then.
			const toolProtocol = resolveToolProtocol(
				apiConfiguration ?? this.apiConfiguration,
				modelInfo,
				this._taskToolProtocol,
			)

			return SYSTEM_PROMPT(
				provider.context,
				this.cwd,
				canUseBrowserTool,
				mcpHub,
				this.diffStrategy,
				browserViewportSize ?? "900x600",
				mode ?? defaultModeSlug,
				customModePrompts,
				customModes,
				// kilocode_change start: subagent identity banner. Prepend the runtime
				// identity (mode / provider profile / model / subagent depth + lineage)
				// so every child agent knows exactly what configuration it runs with,
				// without having to self-report in its prompts.
				this.subagent
					? `${this.buildSubagentIdentityBanner(mode ?? defaultModeSlug)}\n\n${customInstructions ?? ""}`
					: customInstructions,
				// kilocode_change end
				this.diffEnabled,
				experiments,
				enableMcpServerCreation,
				language,
				rooIgnoreInstructions,
				maxReadFileLine !== -1,
				{
					maxConcurrentFileReads: maxConcurrentFileReads ?? 5,
					todoListEnabled: apiConfiguration?.todoListEnabled ?? true,
					taskProgressFileEnabled: state?.taskProgressFileEnabled ?? true,
					useAgentRules:
						vscode.workspace.getConfiguration(Package.name).get<boolean>("useAgentRules") ?? true,
					enableSubfolderRules: enableSubfolderRules ?? false,
					newTaskRequireTodos: vscode.workspace
						.getConfiguration(Package.name)
						.get<boolean>("newTaskRequireTodos", false),
					toolProtocol,
					isStealthModel: modelInfo?.isStealthModel,
				},
				this.todoList,
				this.api.getModel().id,
				provider.getSkillsManager(),
				state, // kilocode_change
				this.taskId, // kilocode_change: bind first task progress file to the host task
			)
		})()
	}

	private getCurrentProfileId(state: any): string {
		return (
			state?.listApiConfigMeta?.find((profile: any) => profile.name === state?.currentApiConfigName)?.id ??
			"default"
		)
	}

	// kilocode_change start: subagent identity banner. Runtime identity injected
	// into the subagent's system prompt so the child knows its mode / provider
	// profile / model / depth without self-reporting.
	private buildSubagentIdentityBanner(mode: string): string {
		const depth = this.subagent?.depth ?? 0
		const profile = this.taskApiConfigName ?? this.apiConfiguration?.apiProvider ?? "default"
		const model = this.api?.getModel?.().id ?? "unknown"
		const lineage = this.subagent?.parentIdentity ? `\nParent agent: ${this.subagent.parentIdentity}` : ""
		return [
			`# Agent Identity (runtime-injected)`,
			`- Role: parallel subagent (dispatch_subagents child)`,
			`- Mode: ${mode}`,
			`- Provider profile: ${profile}`,
			`- Model: ${model}`,
			`- Subagent depth: ${depth}${lineage}`,
			``,
			`This identity is injected by the host at runtime; do not restate it in your replies.`,
			`Assigned workspace: ${this.cwd}. Keep file and command tool targets in this workspace unless the task explicitly requires external access; do not migrate to main. The parent handles merging.`,
			SUBAGENT_DEPENDENCY_REUSE_INSTRUCTIONS,
		].join("\n")
	}
	// kilocode_change end

	private async handleContextWindowExceededError(): Promise<void> {
		const state = await this.providerRef.deref()?.getState()
		const { profileThresholds = {} } = state ?? {}

		const { contextTokens } = this.getTokenUsage()
		// kilocode_change start: Initialize virtual quota fallback handler
		if (this.api instanceof VirtualQuotaFallbackHandler) {
			await this.api.initialize()
		}
		// kilocode_change end
		const modelInfo = this.api.getModel().info

		const maxTokens = getModelMaxOutputTokens({
			modelId: this.api.getModel().id,
			model: modelInfo,
			settings: this.apiConfiguration,
		})

		const contextWindow = this.api.contextWindow ?? modelInfo.contextWindow // kilocode_change: Use contextWindow from API handler if available

		// Get the current profile ID using the helper method
		const currentProfileId = this.getCurrentProfileId(state)

		// Log the context window error for debugging
		console.warn(
			`[Task#${this.taskId}] Context window exceeded for model ${this.api.getModel().id}. ` +
				`Current tokens: ${contextTokens}, Context window: ${contextWindow}. ` +
				`Forcing truncation to ${FORCED_CONTEXT_REDUCTION_PERCENT}% of current context.`,
		)

		// Determine if we're using native tool protocol for proper message handling
		// Use the task's locked protocol, NOT the current settings
		const useNativeTools = isNativeProtocol(this._taskToolProtocol ?? "xml")

		await this.appendCondenseDebugEvent({
			phase: "context_management_start",
			trigger: "forced",
			contextTokens,
			contextWindow,
			maxTokens,
			autoCondenseContextPercent: FORCED_CONTEXT_REDUCTION_PERCENT,
			profileThresholds,
			currentProfileId,
			messagesBefore: this.apiConversationHistory.length,
			useNativeTools,
		})

		// Send condenseTaskContextStarted to show in-progress indicator
		await this.providerRef.deref()?.postMessageToWebview({ type: "condenseTaskContextStarted", text: this.taskId })

		// kilocode_change start
		try {
			// Force aggressive truncation by keeping only 75% of the conversation history.
			// Forced and automatic recovery share the same in-flight transaction.
			const {
				result: truncateResult,
				canCommit,
				reusedInFlight,
			} = await this.manageContextOnce({
				messages: this.apiConversationHistory,
				totalTokens: contextTokens || 0,
				maxTokens,
				contextWindow,
				apiHandler: this.api,
				autoCondenseContext: true,
				autoCondenseContextPercent: FORCED_CONTEXT_REDUCTION_PERCENT,
				systemPrompt: await this.getSystemPrompt(),
				taskId: this.taskId,
				profileThresholds,
				currentProfileId,
				useNativeTools,
			})

			await this.appendContextManagementDebugResult("forced", truncateResult, { canCommit, reusedInFlight })

			if (reusedInFlight || (!truncateResult.error && !canCommit)) {
				return
			}

			// kilocode_change start
			// Validate a summary before committing its rewritten history. Previously the
			// automatic/forced paths overwrote history first and only then rejected a
			// missing/zero token count, leaving a failed compression persisted while the
			// UI correctly reported an error. Manual compression already treated this as
			// one transaction; automatic compression must provide the same guarantee.
			const invalidSummaryTokenError =
				truncateResult.summary &&
				(typeof truncateResult.newContextTokens !== "number" || truncateResult.newContextTokens <= 0)
					? `Context condense returned an invalid token count: ${truncateResult.newContextTokens ?? "missing"}`
					: undefined

			if (
				!truncateResult.error &&
				!invalidSummaryTokenError &&
				truncateResult.messages !== this.apiConversationHistory
			) {
				await this.overwriteApiConversationHistory(
					await this.preserveLatestContinuationFocus(truncateResult.messages),
				)
			}

			if (invalidSummaryTokenError) {
				await this.say(
					"condense_context_error",
					invalidSummaryTokenError,
					undefined,
					false,
					undefined,
					undefined,
					{
						isNonInteractive: true,
					},
				)
				return
			}
			// kilocode_change end

			if (truncateResult.error) {
				await this.say("condense_context_error", truncateResult.error, undefined, false, undefined, undefined, {
					isNonInteractive: true,
				})
				// Do not continue into the ordinary provider request after forced
				// context recovery failed. The failed compression must remain an
				// isolated, user-visible error rather than becoming a second API error.
				return
			} else if (truncateResult.summary) {
				const { summary, cost, prevContextTokens, newContextTokens, condenseId } = truncateResult
				const contextCondense: ContextCondense = {
					summary,
					cost,
					newContextTokens: newContextTokens!,
					prevContextTokens,
					condenseId,
				}
				await this.say(
					"condense_context",
					undefined /* text */,
					undefined /* images */,
					false /* partial */,
					undefined /* checkpoint */,
					undefined /* progressStatus */,
					{ isNonInteractive: true } /* options */,
					contextCondense,
				)
			} else if (truncateResult.truncationId) {
				// Sliding window truncation occurred (fallback when condensing fails or is disabled)
				const contextTruncation: ContextTruncation = {
					truncationId: truncateResult.truncationId,
					messagesRemoved: truncateResult.messagesRemoved ?? 0,
					prevContextTokens: truncateResult.prevContextTokens,
					newContextTokens:
						truncateResult.newContextTokensAfterTruncation ?? truncateResult.prevContextTokens,
				}
				await this.say(
					"sliding_window_truncation",
					undefined /* text */,
					undefined /* images */,
					false /* partial */,
					undefined /* checkpoint */,
					undefined /* progressStatus */,
					{ isNonInteractive: true } /* options */,
					undefined /* contextCondense */,
					contextTruncation,
				)
			}
		} finally {
			// Notify webview on success, stale discard, provider failure, or exception.
			await this.providerRef.deref()?.postMessageToWebview({
				type: "condenseTaskContextResponse",
				text: this.taskId,
			})
		}
		// kilocode_change end
	}

	/**
	 * Enforce the user-configured provider rate limit.
	 *
	 * NOTE: This is intentionally treated as expected behavior and is surfaced via
	 * the `api_req_rate_limit_wait` say type (not an error).
	 */
	private async maybeWaitForProviderRateLimit(retryAttempt: number): Promise<void> {
		const state = await this.providerRef.deref()?.getState()
		const apiConfiguration = state?.apiConfiguration ?? this.apiConfiguration
		if (apiConfiguration?.disableApiRequestTimeout !== false) {
			return
		}

		const rateLimitSeconds = apiConfiguration?.rateLimitSeconds ?? 0

		if (rateLimitSeconds <= 0 || !Task.lastGlobalApiRequestTime) {
			return
		}

		const now = performance.now()
		const timeSinceLastRequest = now - Task.lastGlobalApiRequestTime
		const rateLimitDelay = Math.ceil(
			Math.min(rateLimitSeconds, Math.max(0, rateLimitSeconds * 1000 - timeSinceLastRequest) / 1000),
		)

		// Only show the countdown UX on the first attempt. Retry flows have their own delay messaging.
		if (rateLimitDelay > 0 && retryAttempt === 0) {
			for (let i = rateLimitDelay; i > 0; i--) {
				// Send structured JSON data for i18n-safe transport
				const delayMessage = JSON.stringify({ seconds: i })
				await this.say("api_req_rate_limit_wait", delayMessage, undefined, true)
				await delay(1000)
			}
			// Finalize the partial message so the UI doesn't keep rendering an in-progress spinner.
			await this.say("api_req_rate_limit_wait", undefined, undefined, false)
		}
	}

	public async *attemptApiRequest(
		retryAttempt: number = 0,
		options: { skipProviderRateLimit?: boolean } = {},
	): ApiStream {
		// kilocode_change start
		// This is the single commit point for configuration changes made while the
		// previous request was active. Last save wins without aborting or restarting
		// the conversation.
		this.applyPendingApiConfiguration()
		// kilocode_change end
		const state = await this.providerRef.deref()?.getState()

		const {
			apiConfiguration,
			requestDelaySeconds,
			mode,
			autoCondenseContext = true,
			autoCondenseContextPercent = 100,
			profileThresholds = {},
		} = state ?? {}

		// Get condensing configuration for automatic triggers.
		const customCondensingPrompt = state?.customCondensingPrompt
		const condensingApiConfigId = state?.condensingApiConfigId
		const listApiConfigMeta = state?.listApiConfigMeta

		// Determine API handler to use for condensing.
		let condensingApiHandler: ApiHandler | undefined

		if (condensingApiConfigId && listApiConfigMeta && Array.isArray(listApiConfigMeta)) {
			// Find matching config by ID
			const matchingConfig = listApiConfigMeta.find((config) => config.id === condensingApiConfigId)

			if (matchingConfig) {
				const profile = await this.providerRef.deref()?.providerSettingsManager.getProfile({
					id: condensingApiConfigId,
				})

				// Ensure profile and apiProvider exist before trying to build handler.
				if (profile && profile.apiProvider) {
					condensingApiHandler = buildApiHandler(profile)
				}
			}
		}

		if (!options.skipProviderRateLimit) {
			await this.maybeWaitForProviderRateLimit(retryAttempt)
		}

		// Update last request time right before making the request so that subsequent
		// requests — even from new subtasks — will honour the provider's rate-limit.
		//
		// NOTE: When recursivelyMakeClineRequests handles rate limiting, it sets the
		// timestamp earlier to include the environment details build. We still set it
		// here for direct callers (tests) and for the case where we didn't rate-limit
		// in the caller.
		Task.lastGlobalApiRequestTime = performance.now()

		const systemPrompt = await this.getSystemPrompt()
		const { contextTokens } = this.getTokenUsage()
		const taskUsesNativeTools = isNativeProtocol(this._taskToolProtocol ?? "xml")

		if (contextTokens) {
			// kilocode_change start: Initialize and adjust virtual quota fallback handler
			if (this.api instanceof VirtualQuotaFallbackHandler) {
				await this.api.initialize()
				await this.api.adjustActiveHandler("Pre-Request Adjustment")
			}
			// kilocode_change end
			const modelInfo = this.api.getModel().info

			const maxTokens = getModelMaxOutputTokens({
				modelId: this.api.getModel().id,
				model: modelInfo,
				settings: this.apiConfiguration,
			})

			const contextWindow = this.api.contextWindow ?? modelInfo.contextWindow // kilocode_change

			// Get the current profile ID using the helper method
			const currentProfileId = this.getCurrentProfileId(state)

			// Determine if we're using native tool protocol for proper message handling
			// Use the task's locked protocol, NOT the current settings
			const useNativeTools = taskUsesNativeTools

			// Check if context management will likely run (threshold check)
			// This allows us to show an in-progress indicator to the user
			// We use the centralized willManageContext helper to avoid duplicating threshold logic
			const lastMessage = this.apiConversationHistory[this.apiConversationHistory.length - 1]
			const lastMessageContent = lastMessage?.content
			let lastMessageTokens = 0
			if (lastMessageContent) {
				lastMessageTokens = Array.isArray(lastMessageContent)
					? await this.api.countTokens(lastMessageContent)
					: await this.api.countTokens([{ type: "text", text: lastMessageContent as string }])
			}

			const contextManagementWillRun = willManageContext({
				totalTokens: contextTokens,
				contextWindow,
				maxTokens,
				autoCondenseContext,
				autoCondenseContextPercent,
				profileThresholds,
				currentProfileId,
				lastMessageTokens,
			})

			// Send condenseTaskContextStarted BEFORE manageContext to show in-progress indicator
			// This notification must be sent here (not earlier) because the early check uses stale token count
			// (before user message is added to history), which could incorrectly skip showing the indicator
			if (contextManagementWillRun && autoCondenseContext) {
				await this.appendCondenseDebugEvent({
					phase: "context_management_start",
					trigger: "automatic",
					contextTokens,
					lastMessageTokens,
					contextWindow,
					maxTokens,
					autoCondenseContext,
					autoCondenseContextPercent,
					profileThresholds,
					currentProfileId,
					messagesBefore: this.apiConversationHistory.length,
					customCondensingPrompt: !!customCondensingPrompt?.trim(),
					condensingApiConfigId,
					condensingApiHandlerSelected: !!condensingApiHandler,
					useNativeTools,
				})
				await this.providerRef
					.deref()
					?.postMessageToWebview({ type: "condenseTaskContextStarted", text: this.taskId })
			}

			try {
				const {
					result: truncateResult,
					canCommit,
					reusedInFlight,
				} = await this.manageContextOnce({
					messages: this.apiConversationHistory,
					totalTokens: contextTokens,
					maxTokens,
					contextWindow,
					apiHandler: this.api,
					autoCondenseContext,
					autoCondenseContextPercent,
					systemPrompt,
					taskId: this.taskId,
					customCondensingPrompt,
					condensingApiHandler,
					profileThresholds,
					currentProfileId,
					useNativeTools,
				})
				if (contextManagementWillRun) {
					await this.appendContextManagementDebugResult("automatic", truncateResult, {
						canCommit,
						reusedInFlight,
					})
				}
				if (reusedInFlight || (!truncateResult.error && !canCommit)) {
					// Another request changed history while this compression was running, or
					// this call only observed an older in-flight rewrite. Never continue with
					// that stale result; the live task loop will retry from current history.
					return
				}
				// kilocode_change start: keep automatic compression transactional.
				const invalidSummaryTokenError =
					truncateResult.summary &&
					(typeof truncateResult.newContextTokens !== "number" || truncateResult.newContextTokens <= 0)
						? `Context condense returned an invalid token count: ${truncateResult.newContextTokens ?? "missing"}`
						: undefined
				if (
					!truncateResult.error &&
					!invalidSummaryTokenError &&
					truncateResult.messages !== this.apiConversationHistory
				) {
					await this.overwriteApiConversationHistory(
						await this.preserveLatestContinuationFocus(truncateResult.messages),
					)
				}
				if (invalidSummaryTokenError) {
					await this.say(
						"condense_context_error",
						invalidSummaryTokenError,
						undefined,
						false,
						undefined,
						undefined,
						{
							isNonInteractive: true,
						},
					)
					return
				}
				// kilocode_change end
				if (truncateResult.error) {
					await this.say(
						"condense_context_error",
						truncateResult.error,
						undefined,
						false,
						undefined,
						undefined,
						{
							isNonInteractive: true,
						},
					)
					// A failed automatic condense must stop this API attempt. Continuing
					// with the unchanged history leaks the compression failure into the
					// normal reasoning/provider error path.
					return
				} else if (truncateResult.summary) {
					const { summary, cost, prevContextTokens, newContextTokens, condenseId } = truncateResult
					const contextCondense: ContextCondense = {
						summary,
						cost,
						newContextTokens: newContextTokens!,
						prevContextTokens,
						condenseId,
					}
					await this.say(
						"condense_context",
						undefined /* text */,
						undefined /* images */,
						false /* partial */,
						undefined /* checkpoint */,
						undefined /* progressStatus */,
						{ isNonInteractive: true } /* options */,
						contextCondense,
					)
				} else if (truncateResult.truncationId) {
					// Sliding window truncation occurred (fallback when condensing fails or is disabled)
					const contextTruncation: ContextTruncation = {
						truncationId: truncateResult.truncationId,
						messagesRemoved: truncateResult.messagesRemoved ?? 0,
						prevContextTokens: truncateResult.prevContextTokens,
						newContextTokens:
							truncateResult.newContextTokensAfterTruncation ?? truncateResult.prevContextTokens,
					}
					await this.say(
						"sliding_window_truncation",
						undefined /* text */,
						undefined /* images */,
						false /* partial */,
						undefined /* checkpoint */,
						undefined /* progressStatus */,
						{ isNonInteractive: true } /* options */,
						undefined /* contextCondense */,
						contextTruncation,
					)
				}
			} finally {
				// Always clear the webview condensing spinner, even if token counting or fallback throws.
				if (contextManagementWillRun && autoCondenseContext) {
					await this.providerRef
						.deref()
						?.postMessageToWebview({ type: "condenseTaskContextResponse", text: this.taskId })
				}
			}
		}

		// Get the effective API history by filtering out condensed messages
		// This allows non-destructive condensing where messages are tagged but not deleted,
		// enabling accurate rewind operations while still sending condensed history to the API.
		const effectiveHistory = getEffectiveApiHistory(this.apiConversationHistory, taskUsesNativeTools)
		const messagesSinceLastSummary = getMessagesSinceLastSummary(effectiveHistory)
		// kilocode_change start: request-time reshape only. Storage stays
		// [original first, summary, keep]; uncompressed turns are a no-op.
		const requestHistory = reshapeCondensedApiHistory(messagesSinceLastSummary)
		const messagesWithoutImages = maybeRemoveImageBlocks(requestHistory, this.api)
		const cleanConversationHistory = this.buildCleanConversationHistory(messagesWithoutImages as ApiMessage[])
		// kilocode_change end

		// kilocode_change start
		// Fetch project properties for KiloCode provider tracking
		const kiloConfig = this.providerRef.deref()?.getKiloConfig()
		// kilocode_change end

		// Check auto-approval limits. Request counts and cost only read
		// api_req_started/finished (plus condense/fast-apply). The leading task
		// say is skipped by those filters, so scanning the original array avoids
		// a per-turn pointer copy. Command sequence merging still concatenates
		// terminal/MCP output that the handler never inspects.
		const approvalResult = await this.autoApprovalHandler.checkAutoApprovalLimits(
			state,
			combineApiRequests(this.clineMessages),
			async (type, data) => this.ask(type, data),
		)

		if (!approvalResult.shouldProceed) {
			// User did not approve, task should be aborted
			throw new Error("Auto-approval limit reached and user did not approve continuation")
		}

		// Determine if we should include native tools based on:
		// 1. Task's locked tool protocol is set to NATIVE
		// 2. Model supports native tools
		// CRITICAL: Use the task's locked protocol to ensure tasks that started with XML
		// tools continue using XML even if NTC settings have since changed.
		const modelInfo = this.api.getModel().info
		const taskProtocol = this._taskToolProtocol ?? "xml"
		const shouldIncludeTools = taskProtocol === TOOL_PROTOCOL.NATIVE && (modelInfo.supportsNativeTools ?? false)

		// Build complete tools array: native tools + dynamic MCP tools
		// When includeAllToolsWithRestrictions is true, returns all tools but provides
		// allowedFunctionNames for providers (like Gemini) that need to see all tool
		// definitions in history while restricting callable tools for the current mode.
		// Only Gemini currently supports this - other providers filter tools normally.
		let allTools: OpenAI.Chat.ChatCompletionTool[] = []
		let allowedFunctionNames: string[] | undefined

		// Gemini requires all tool definitions to be present for history compatibility,
		// but uses allowedFunctionNames to restrict which tools can be called.
		// Other providers (Anthropic, OpenAI, etc.) don't support this feature yet,
		// so they continue to receive only the filtered tools for the current mode.
		const supportsAllowedFunctionNames = apiConfiguration?.apiProvider === "gemini"

		if (shouldIncludeTools) {
			const provider = this.providerRef.deref()
			if (!provider) {
				throw new Error("Provider reference lost during tool building")
			}

			const toolsResult = await buildNativeToolsArrayWithRestrictions({
				provider,
				cwd: this.cwd,
				mode,
				customModes: state?.customModes,
				experiments: state?.experiments,
				apiConfiguration,
				maxReadFileLine: state?.maxReadFileLine ?? 500 /*kilocode_change*/,
				maxConcurrentFileReads: state?.maxConcurrentFileReads ?? 5,
				browserToolEnabled: state?.browserToolEnabled ?? true,
				// kilocode_change start
				state,
				// kilocode_change end
				modelInfo,
				diffEnabled: this.diffEnabled,
				includeAllToolsWithRestrictions: supportsAllowedFunctionNames,
			})
			allTools = toolsResult.tools
			allowedFunctionNames = toolsResult.allowedFunctionNames
		}

		// Parallel tool calls are disabled - feature is on hold
		// Previously resolved from experiments.isEnabled(..., EXPERIMENT_IDS.MULTIPLE_NATIVE_TOOL_CALLS)
		const parallelToolCallsEnabled = false

		const metadata: ApiHandlerCreateMessageMetadata = {
			mode: mode,
			taskId: this.taskId,
			// kilocode_change: preserve task tracking while isolating this Task instance's provider session.
			sessionId: this.providerSessionId,
			suppressPreviousResponseId: this.skipPrevResponseIdOnce,
			// Include tools and tool protocol when using native protocol and model supports it
			...(shouldIncludeTools
				? {
						tools: allTools,
						tool_choice: "auto",
						toolProtocol: taskProtocol,
						parallelToolCalls: parallelToolCallsEnabled,
						// When mode restricts tools, provide allowedFunctionNames so providers
						// like Gemini can see all tools in history but only call allowed ones
						...(allowedFunctionNames ? { allowedFunctionNames } : {}),
					}
				: {}),
			projectId: (await kiloConfig)?.project?.id, // kilocode_change: pass projectId for backend tracking (ignored by other providers)
		}

		// Create an AbortController to allow cancelling the request mid-stream
		this.currentRequestAbortController = new AbortController()
		const abortSignal = this.currentRequestAbortController.signal
		// Reset the flag after using it
		this.skipPrevResponseIdOnce = false

		// The provider accepts reasoning items alongside standard messages; cast to the expected parameter type.
		const stream = this.api.createMessage(
			systemPrompt,
			cleanConversationHistory as unknown as Anthropic.Messages.MessageParam[],
			metadata,
		)
		const iterator = stream[Symbol.asyncIterator]()

		// Set up abort handling - store listener reference for cleanup
		// to avoid accumulating listeners on the AbortSignal
		const abortCleanupListener = () => {
			console.log(`[Task#${this.taskId}.${this.instanceId}] AbortSignal triggered for current request`)
			this.currentRequestAbortController = undefined
		}
		abortSignal.addEventListener("abort", abortCleanupListener)

		// Create a single abort promise/listener for racing with first chunk
		// to avoid accumulating listeners per attempt
		let firstChunkAbortListener: (() => void) | undefined
		const abortPromise = new Promise<never>((_, reject) => {
			if (abortSignal.aborted) {
				reject(new Error("Request cancelled by user"))
			} else {
				firstChunkAbortListener = () => reject(new Error("Request cancelled by user"))
				abortSignal.addEventListener("abort", firstChunkAbortListener)
			}
		})

		try {
			// Awaiting first chunk to see if it will throw an error.
			this.isWaitingForFirstChunk = true

			// Race between the first chunk and the abort signal
			const firstChunkPromise = iterator.next()
			const firstChunkTimeout = this.createApiStreamTimeoutPromise("the first chunk")

			try {
				const firstChunk = await Promise.race([firstChunkPromise, abortPromise, firstChunkTimeout.promise])
				yield firstChunk.value
			} finally {
				firstChunkTimeout.cleanup()
			}
			this.isWaitingForFirstChunk = false
		} catch (error) {
			this.isWaitingForFirstChunk = false

			// kilocode_change start
			// Aborting the in-flight request (focus switch, cancel, handler rebuild)
			// must not be classified as a retryable first-chunk 5xx. That path
			// auto-resubmits against the same provider and surfaces as 5xx loops.
			if (this.isNonRetryableCancelledStream(error, abortSignal)) {
				throw error
			}
			// kilocode_change end

			// kilocode_change start
			// Match upstream Kilo's overflow recovery semantics: context-window failures
			// should trigger compaction/truncation before retrying the provider request,
			// with a bounded attempt count so repeated provider overflow cannot loop forever.
			const isContextWindowExceededError = checkContextWindowExceededError(error)
			if (isContextWindowExceededError) {
				if (retryAttempt >= MAX_CONTEXT_WINDOW_RETRIES) {
					throw new Error(
						`Context window exceeded after ${MAX_CONTEXT_WINDOW_RETRIES} recovery attempts. ` +
							"Please start a new task or manually reduce the conversation context.",
					)
				}

				await this.handleContextWindowExceededError()
				yield* this.attemptApiRequest(retryAttempt + 1, options)
				return
			}
			// kilocode_change end

			// kilocode_change start
			if (apiConfiguration?.apiProvider === "kilocode" && isAnyRecognizedKiloCodeError(error)) {
				const defaultFreeModel = (
					await getKilocodeDefaultModel(
						apiConfiguration.kilocodeToken,
						apiConfiguration.kilocodeOrganizationId,
					)
				).defaultFreeModel
				const { response } = await (isPaymentRequiredError(error)
					? this.ask(
							"payment_required_prompt",
							JSON.stringify({
								title: error.error?.title ?? t("kilocode:lowCreditWarning.title"),
								message: error.error?.message ?? t("kilocode:lowCreditWarning.message"),
								balance: error.error?.balance ?? "0.00",
								buyCreditsUrl: error.error?.buyCreditsUrl ?? getAppUrl("/profile"),
								defaultFreeModel,
							}),
						)
					: isUnauthorizedError(error)
						? this.ask(
								"unauthorized_prompt",
								JSON.stringify({
									modelId: apiConfiguration.kilocodeModel,
								}),
							)
						: this.ask(
								"invalid_model",
								JSON.stringify({
									modelId: apiConfiguration.kilocodeModel,
									error: {
										status: error.status,
										message: error.message,
									},
								}),
							))
				this.currentRequestAbortController = undefined

				if (response === "retry_clicked") {
					yield* this.attemptApiRequest(retryAttempt + 1, options)
				} else {
					// Handle other responses or cancellations if necessary
					// If the user cancels the dialog, we should probably abort.
					throw error // Rethrow to signal failure upwards
				}
				return
			}
			// kilocode_change end
			// kilocode_change: first-chunk transport/provider failures auto-retry
			// forever. A continue/retry button is not the recovery path.
			await this.backoffAndAnnounce(retryAttempt, error)

			if (this.abort) {
				throw new Error(`[Task#attemptApiRequest] task ${this.taskId}.${this.instanceId} aborted during retry`)
			}

			yield* this.attemptApiRequest(retryAttempt + 1, options)
			return
		}

		// No error, so we can continue to yield all remaining chunks.
		// (Needs to be placed outside of try/catch since it we want caller to
		// handle errors not with api_req_failed as that is reserved for first
		// chunk failures only.)
		// This delegates to another generator or iterable object. In this case,
		// it's saying "yield all remaining values from this iterator". This
		// effectively passes along all subsequent chunks from the original
		// stream.
		yield* iterator

		// kilocode_change start
		if (apiConfiguration?.rateLimitAfter) {
			Task.lastGlobalApiRequestTime = performance.now()
		}
		// kilocode_change end

		// Clean up abort listeners to prevent memory leaks
		abortSignal.removeEventListener("abort", abortCleanupListener)
		if (firstChunkAbortListener) {
			abortSignal.removeEventListener("abort", firstChunkAbortListener)
		}
	}

	// Shared exponential backoff for retries (first-chunk and mid-stream)
	private async backoffAndAnnounce(retryAttempt: number, error: any): Promise<void> {
		try {
			const state = await this.providerRef.deref()?.getState()
			const baseDelay = state?.requestDelaySeconds || 5

			let exponentialDelay = Math.min(
				Math.ceil(baseDelay * Math.pow(2, retryAttempt)),
				MAX_EXPONENTIAL_BACKOFF_SECONDS,
			)

			// Respect provider rate limit window unless unlimited waiting is enabled.
			let rateLimitDelay = 0
			const apiConfiguration = state?.apiConfiguration ?? this.apiConfiguration
			const rateLimit =
				apiConfiguration?.disableApiRequestTimeout === false ? apiConfiguration?.rateLimitSeconds || 0 : 0
			if (Task.lastGlobalApiRequestTime && rateLimit > 0) {
				const elapsed = performance.now() - Task.lastGlobalApiRequestTime
				rateLimitDelay = Math.ceil(Math.min(rateLimit, Math.max(0, rateLimit * 1000 - elapsed) / 1000))
			}

			// Prefer RetryInfo on 429 if present
			if (error?.status === 429) {
				const retryInfo = error?.errorDetails?.find(
					(d: any) => d["@type"] === "type.googleapis.com/google.rpc.RetryInfo",
				)
				const match = retryInfo?.retryDelay?.match?.(/^(\d+)s$/)
				if (match) {
					exponentialDelay = Number(match[1]) + 1
				}
			}

			const finalDelay = Math.max(exponentialDelay, rateLimitDelay)
			if (finalDelay <= 0) {
				return
			}

			// Build header text; fall back to error message if none provided
			let headerText
			if (error.status) {
				// Include both status code (for ChatRow parsing) and detailed message (for error details)
				// Format: "<status>\n<message>" allows ChatRow to extract status via parseInt(text.substring(0,3))
				// while preserving the full error message in errorDetails for debugging
				const errorMessage = error?.message || "Unknown error"
				headerText = `${error.status}\n${errorMessage}`
			} else if (error?.message) {
				headerText = error.message
			} else {
				headerText = "Unknown error"
			}

			headerText = headerText ? `${headerText}\n` : ""

			// Show countdown timer with exponential backoff
			for (let i = finalDelay; i > 0; i--) {
				// Check abort flag during countdown to allow early exit
				if (this.abort) {
					throw new Error(`[Task#${this.taskId}] Aborted during retry countdown`)
				}

				await this.say("api_req_retry_delayed", `${headerText}<retry_timer>${i}</retry_timer>`, undefined, true)
				await delay(1000)
			}

			await this.say("api_req_retry_delayed", headerText, undefined, false)
		} catch (err) {
			console.error("Exponential backoff failed:", err)
		}
	}

	// Checkpoints

	public async checkpointSave(force: boolean = false, suppressMessage: boolean = false) {
		return checkpointSave(this, force, suppressMessage)
	}

	private buildCleanConversationHistory(
		messages: ApiMessage[],
	): Array<
		Anthropic.Messages.MessageParam | { type: "reasoning"; encrypted_content: string; id?: string; summary?: any[] }
	> {
		type ReasoningItemForRequest = {
			type: "reasoning"
			encrypted_content: string
			id?: string
			summary?: any[]
		}

		const cleanConversationHistory: (Anthropic.Messages.MessageParam | ReasoningItemForRequest)[] = []

		for (const msg of messages) {
			// Standalone reasoning: send encrypted, skip plain text
			if (msg.type === "reasoning") {
				if (msg.encrypted_content) {
					cleanConversationHistory.push({
						type: "reasoning",
						summary: msg.summary,
						encrypted_content: msg.encrypted_content!,
						...(msg.id ? { id: msg.id } : {}),
					})
				}
				continue
			}

			// Preferred path: assistant message with embedded reasoning as first content block
			if (msg.role === "assistant") {
				const rawContent = msg.content

				// A summary is generated context, not an original model turn. Older task
				// histories may contain reasoning metadata or reasoning blocks on summaries
				// created before the compression boundary was sanitized. Never replay those
				// fields, even for models whose normal turns preserve reasoning.
				if (msg.isSummary) {
					const summaryContent = Array.isArray(rawContent)
						? rawContent.filter((block) => (block as any).type !== "reasoning")
						: rawContent

					cleanConversationHistory.push({
						role: "assistant",
						content: summaryContent as Anthropic.Messages.MessageParam["content"],
					})
					continue
				}

				const contentArray: Anthropic.Messages.ContentBlockParam[] = Array.isArray(rawContent)
					? (rawContent as Anthropic.Messages.ContentBlockParam[])
					: rawContent !== undefined
						? ([
								{ type: "text", text: rawContent } satisfies Anthropic.Messages.TextBlockParam,
							] as Anthropic.Messages.ContentBlockParam[])
						: []

				const [first, ...rest] = contentArray

				// Check if this message has reasoning_details (OpenRouter format for Gemini 3, etc.)
				const msgWithDetails = msg
				if (msgWithDetails.reasoning_details && Array.isArray(msgWithDetails.reasoning_details)) {
					// Keep provider-native reasoning metadata, but never replay plain reasoning
					// text that may have been retained in a mixed content array.
					const replayableContent = contentArray.filter((block) => (block as any).type !== "reasoning")
					let assistantContent: Anthropic.Messages.MessageParam["content"]

					if (replayableContent.length === 0) {
						assistantContent = ""
					} else if (replayableContent.length === 1 && replayableContent[0].type === "text") {
						assistantContent = (replayableContent[0] as Anthropic.Messages.TextBlockParam).text
					} else {
						assistantContent = replayableContent
					}

					// Create message with reasoning_details property
					cleanConversationHistory.push({
						role: "assistant",
						content: assistantContent,
						reasoning_details: msgWithDetails.reasoning_details,
					} as any)

					continue
				}

				// Embedded reasoning: encrypted (send) or plain text (skip)
				const hasEncryptedReasoning =
					first && (first as any).type === "reasoning" && typeof (first as any).encrypted_content === "string"
				const hasPlainTextReasoning =
					first && (first as any).type === "reasoning" && typeof (first as any).text === "string"

				if (hasEncryptedReasoning) {
					const reasoningBlock = first as any

					// Send as separate reasoning item (OpenAI Native)
					cleanConversationHistory.push({
						type: "reasoning",
						summary: reasoningBlock.summary ?? [],
						encrypted_content: reasoningBlock.encrypted_content,
						...(reasoningBlock.id ? { id: reasoningBlock.id } : {}),
					})

					// Send assistant message without reasoning
					let assistantContent: Anthropic.Messages.MessageParam["content"]

					if (rest.length === 0) {
						assistantContent = ""
					} else if (rest.length === 1 && rest[0].type === "text") {
						assistantContent = (rest[0] as Anthropic.Messages.TextBlockParam).text
					} else {
						assistantContent = rest
					}

					cleanConversationHistory.push({
						role: "assistant",
						content: assistantContent,
					} satisfies Anthropic.Messages.MessageParam)

					continue
				} else if (hasPlainTextReasoning) {
					// Check if the model's preserveReasoning flag is set
					// If true, include the reasoning block in API requests
					// If false/undefined, strip it out (stored for history only, not sent back to API)
					const shouldPreserveForApi = this.api.getModel().info.preserveReasoning === true
					let assistantContent: Anthropic.Messages.MessageParam["content"]

					if (shouldPreserveForApi) {
						// Include reasoning block in the content sent to API
						assistantContent = contentArray
					} else {
						// Strip reasoning out - stored for history only, not sent back to API
						if (rest.length === 0) {
							assistantContent = ""
						} else if (rest.length === 1 && rest[0].type === "text") {
							assistantContent = (rest[0] as Anthropic.Messages.TextBlockParam).text
						} else {
							assistantContent = rest
						}
					}

					cleanConversationHistory.push({
						role: "assistant",
						content: assistantContent,
					} satisfies Anthropic.Messages.MessageParam)

					continue
				}
			}

			// Default path for regular messages (no embedded reasoning)
			if (msg.role) {
				cleanConversationHistory.push({
					role: msg.role,
					content: msg.content as Anthropic.Messages.ContentBlockParam[] | string,
				})
			}
		}

		return cleanConversationHistory
	}
	public async checkpointRestore(options: CheckpointRestoreOptions) {
		return checkpointRestore(this, options)
	}

	public async checkpointDiff(options: CheckpointDiffOptions) {
		return checkpointDiff(this, options)
	}

	// Metrics

	public combineMessages(messages: ClineMessage[]) {
		return combineApiRequests(combineCommandSequences(messages))
	}

	public getTokenUsage(): TokenUsage {
		// kilocode_change: metrics do not read merged terminal/MCP text.
		// The leading task say is skipped by getApiMetrics, so scanning the
		// original array avoids a per-call pointer copy.
		return getApiMetrics(combineApiRequests(this.clineMessages))
	}

	public recordToolUsage(toolName: ToolName) {
		if (!this.toolUsage[toolName]) {
			this.toolUsage[toolName] = { attempts: 0, failures: 0 }
		}

		this.toolUsage[toolName].attempts++
	}

	public recordToolError(toolName: ToolName, error?: string) {
		if (!this.toolUsage[toolName]) {
			this.toolUsage[toolName] = { attempts: 0, failures: 0 }
		}

		this.toolUsage[toolName].failures++

		if (error) {
			this.emit(RooCodeEventName.TaskToolFailed, this.taskId, toolName, error)
		}
		TelemetryService.instance.captureEvent(TelemetryEventName.TOOL_ERROR, { toolName, error }) // kilocode_change
	}

	// Getters

	public get taskStatus(): TaskStatus {
		if (this.interactiveAsk) {
			return TaskStatus.Interactive
		}

		if (this.resumableAsk) {
			return TaskStatus.Resumable
		}

		if (this.idleAsk) {
			return TaskStatus.Idle
		}

		return TaskStatus.Running
	}

	public get taskAsk(): ClineMessage | undefined {
		return this.idleAsk || this.resumableAsk || this.interactiveAsk
	}

	public get queuedMessages(): QueuedMessage[] {
		return this.messageQueueService.messages
	}

	public get tokenUsage(): TokenUsage | undefined {
		if (this.tokenUsageSnapshot && this.tokenUsageSnapshotAt) {
			return this.tokenUsageSnapshot
		}

		this.tokenUsageSnapshot = this.getTokenUsage()
		this.tokenUsageSnapshotAt = this.clineMessages.at(-1)?.ts

		return this.tokenUsageSnapshot
	}

	/**
	 * Projects a model-written Markdown checklist into native state. The file is
	 * authoritative: this boundary never creates, renames, deletes, or rewrites a
	 * task file. Requiring the file to exist prevents a native TODO call from
	 * bypassing the model's write-and-verify-before-sync protocol.
	 */
	public async syncTaskProgressWithTodoList(todos: TodoItem[] = this.todoList ?? []): Promise<TodoItem[]> {
		// kilocode_change: child agents (delegated children, forked child
		// processes, and in-process parallel subagents) share the parent's
		// workspace, so file discovery would bind them to the parent's active
		// checklist — swallowing the child's own todos and, via the file watcher,
		// projecting the child's edits back into the parent's native state.
		// Children keep an in-memory todo list only; the parent owns the durable
		// EXTRA/task checklist.
		if (this.isChildAgent) {
			return todos
		}
		const progressPath = await this.findOwnedTaskProgressFilePath()
		if (!progressPath) {
			// kilocode_change start: archived-checklist grace. After the model moves
			// its fully-completed checklist into EXTRA/task/finished/, there is no
			// active file left to discover. A subsequent native TODO sync with an
			// all-completed payload is the legitimate end-of-task projection; it must
			// not throw "No verified task progress file" and break attempt_completion's
			// final state push. A payload with any non-completed item still fails hard —
			// unfinished work can never hide behind the archive grace.
			const archivedOk =
				this.taskProgressFilePath === undefined &&
				(todos.length === 0 || todos.every((todo) => todo.status === "completed"))
			if (archivedOk) {
				return todos
			}
			throw new Error(
				`No verified task progress file for host task ${this.taskId}. ` +
					"Write the authoritative EXTRA/task Markdown checklist first, read it back to verify its marker and items, then retry bind_task_progress.",
			)
		}
		// kilocode_change end

		const content = await fsp.readFile(progressPath, "utf8")
		const fileTodos = parseMarkdownChecklist(content)
		if (fileTodos.length === 0) {
			throw new Error(`The active task progress file has no Markdown checklist: ${progressPath}`)
		}

		// The Markdown file is authoritative after its first creation. A stale native
		// payload is recoverable drift: project the file into native state without
		// rewriting its marker, title, or checklist.
		return fileTodos
	}

	private serializeTaskProgressChecklist(todos: TodoItem[]): string {
		return todos
			.map((todo) => {
				const marker = todo.status === "completed" ? "x" : todo.status === "in_progress" ? "-" : " "
				return `${"    ".repeat(todo.depth ?? 0)}- [${marker}] ${todo.content.trim()}`
			})
			.join("\n")
	}

	private disposeTaskProgressFileWatchers(): void {
		for (const watcher of this.taskProgressFileWatchers) {
			try {
				watcher.dispose()
			} catch (error) {
				console.error("Error disposing task progress file watcher:", error)
			}
		}
		this.taskProgressFileWatchers = []
		try {
			this.taskProgressSaveListener?.dispose()
		} catch (error) {
			console.error("Error disposing task progress save listener:", error)
		}
		this.taskProgressSaveListener = undefined
		try {
			this.taskProgressChangeListener?.dispose()
		} catch (error) {
			console.error("Error disposing task progress change listener:", error)
		}
		this.taskProgressChangeListener = undefined
	}

	private setupTaskProgressFileWatcher(): void {
		// kilocode_change start: watch EXTRA/task/*.md, EXTRA/task/<title>/*.md
		// (light files), and EXTRA/task/finished/*.md. Manual editor saves of
		// nested light files must project into native todos without waiting
		// for bind_task_progress. Also listen to onDidSaveTextDocument because
		// some editors do not fire FileSystemWatcher onDidChange for in-place
		// saves of already-open documents, and onDidChangeTextDocument so
		// unsaved buffer edits project before the next save.
		this.disposeTaskProgressFileWatchers()
		const refresh = () => this.queueTaskProgressFileRefresh()
		const taskDir = path.join(this.cwd, "EXTRA", "task")
		this.taskProgressFileWatchers = [
			vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(taskDir, "*.md"), false, false, false),
			vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(taskDir, "*/*.md"),
				false,
				false,
				false,
			),
			vscode.workspace.createFileSystemWatcher(
				new vscode.RelativePattern(path.join(taskDir, "finished"), "*.md"),
				false,
				false,
				false,
			),
		]
		for (const watcher of this.taskProgressFileWatchers) {
			watcher.onDidCreate(refresh)
			watcher.onDidChange(refresh)
			watcher.onDidDelete(refresh)
		}
		this.taskProgressSaveListener = vscode.workspace.onDidSaveTextDocument((document) => {
			const relPath = path.relative(this.cwd, document.uri.fsPath)
			this.notifyTaskProgressFileChanged(relPath)
		})
		if (typeof vscode.workspace.onDidChangeTextDocument === "function") {
			this.taskProgressChangeListener = vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document.uri.scheme !== "file") return
				const relPath = path.relative(this.cwd, event.document.uri.fsPath)
				this.notifyTaskProgressFileChanged(relPath)
			})
		}
		// kilocode_change end
	}

	public queueTaskProgressFileRefresh(): void {
		if (this.taskProgressRefreshInFlight) {
			this.taskProgressRefreshQueued = true
			return
		}
		this.taskProgressRefreshQueued = false
		this.taskProgressRefreshInFlight = this.refreshNativeTodoListFromTaskProgressFile()
			.catch((error) => {
				console.error(`[Task#${this.taskId}] Failed to refresh native todos from task progress file:`, error)
			})
			.finally(() => {
				this.taskProgressRefreshInFlight = undefined
				if (this.taskProgressRefreshQueued) {
					this.taskProgressRefreshQueued = false
					this.queueTaskProgressFileRefresh()
				}
			})
	}

	public async refreshNativeTodoListFromTaskProgressFile(): Promise<void> {
		// kilocode_change: child agents (delegated children, forked child
		// processes, and in-process parallel subagents) never bind to the shared
		// workspace's parent-owned checklist; the watcher must not project the
		// parent's file into the child's native todo state.
		if (this.isChildAgent) return
		let progressPath: string | undefined
		try {
			progressPath = await this.findOwnedTaskProgressFilePath()
		} catch (error) {
			console.error(
				`[Task#${this.taskId}] Failed to resolve EXTRA/task binding for native refresh:`,
				error instanceof Error ? error.message : String(error),
			)
			progressPath = this.resolveBoundTaskProgressPathForRefresh()
		}
		if (!progressPath) {
			progressPath = this.resolveBoundTaskProgressPathForRefresh()
		}
		if (progressPath) {
			const content = await this.readTaskProgressFileContent(progressPath)
			const fileTodos = parseMarkdownChecklist(content)
			if (fileTodos.length === 0) return
			this.todoList = fileTodos
			await this.providerRef.deref()?.postStateToWebview()
			return
		}
		// After the model archives a fully-completed checklist, there is no
		// active EXTRA/task file left. Project the in-memory items as completed
		// so the native UI does not keep unchecked boxes from the last active
		// snapshot.
		if ((this.todoList?.length ?? 0) === 0) return
		this.todoList = this.todoList!.map((todo) => ({ ...todo, status: "completed" as const }))
		await this.providerRef.deref()?.postStateToWebview()
	}

	public notifyTaskProgressFileChanged(relPath?: string): void {
		if (this.isChildAgent) return
		if (relPath && !isTaskProgressMarkdownPath(this.cwd, relPath)) return
		this.queueTaskProgressFileRefresh()
	}

	private async readTaskProgressFileContent(progressPath: string): Promise<string> {
		const openDocument = vscode.workspace.textDocuments?.find(
			(document) => document.uri.scheme === "file" && arePathsEqual(document.uri.fsPath, progressPath),
		)
		if (openDocument) {
			return openDocument.getText()
		}
		return fsp.readFile(progressPath, "utf8")
	}

	private resolveBoundTaskProgressPathForRefresh(): string | undefined {
		if (!this.taskProgressFilePath) return undefined
		const boundPath = path.resolve(this.cwd, this.taskProgressFilePath)
		const relativeBoundPath = path.relative(this.cwd, boundPath)
		if (!isActiveTaskProgressMarkdownPath(this.cwd, relativeBoundPath)) return undefined
		return boundPath
	}

	private async hasActiveTaskProgressFile(): Promise<boolean> {
		return (await this.findOwnedTaskProgressFilePath()) !== undefined
	}

	private getTaskProgressIdentity(content: string): string | undefined {
		return content.match(/<!--\s*deeptask-task-id:([^>]+?)\s*-->/)?.[1]?.trim()
	}

	/** Host taskId or a later `taskId:<non-empty suffix>` instance. Foreign persisted IDs are not owned. */
	private isOwnedTaskProgressIdentity(identity: string | undefined): boolean {
		return this.matchesHostTaskProgressIdentity(identity)
	}

	private matchesHostTaskProgressIdentity(identity: string | undefined): identity is string {
		if (!identity || !this.taskId) return false
		if (identity === this.taskId) return true
		// Require an explicit instance separator so host `task-1` cannot own
		// `task-10:...`, and reject an empty suffix (`task-1:`).
		const prefix = `${this.taskId}:`
		return identity.startsWith(prefix) && identity.length > prefix.length && !/\s/.test(identity)
	}

	private isNestedLightTaskProgressPath(progressPath: string): boolean {
		const relative = path
			.relative(path.join(this.cwd, "EXTRA", "task"), progressPath)
			.split(path.sep)
			.join("/")
		return (
			Boolean(relative) &&
			!relative.startsWith("..") &&
			relative.includes("/") &&
			!relative.startsWith("finished/")
		)
	}

	/**
	 * Bind native todos to an EXTRA/task Markdown file, then project that file.
	 * Omit path to keep the current binding (or discover the unique owned root).
	 * Pass a different root or light file to rebind a multi-file checklist.
	 */
	public async bindTaskProgressFile(requestedPath?: string): Promise<TodoItem[]> {
		if (this.isChildAgent) {
			return this.todoList ?? []
		}

		const requested = requestedPath?.trim()
		if (!requested) {
			return this.syncTaskProgressWithTodoList()
		}

		if (!isActiveTaskProgressMarkdownPath(this.cwd, requested)) {
			throw new Error(
				`Cannot bind host task ${this.taskId} to ${requested}. ` +
					"Pass an active EXTRA/task Markdown file (root checklist or a light file under EXTRA/task/<title>/).",
			)
		}

		const absolutePath = path.resolve(this.cwd, requested)
		const relativePath = path.relative(this.cwd, absolutePath)
		const content = await fsp.readFile(absolutePath, "utf8")
		const fileTodos = parseMarkdownChecklist(content)
		if (fileTodos.length === 0) {
			throw new Error(`The task progress file has no Markdown checklist: ${relativePath}`)
		}

		const identity = this.getTaskProgressIdentity(content)
		const isLightFile = this.isNestedLightTaskProgressPath(absolutePath)
		if (isLightFile) {
			if (identity) {
				throw new Error(
					`Light files MUST NOT contain deeptask-task-id: ${relativePath}. ` +
						"Keep the marker on the root pointer and rebind native todos to the light file by path.",
				)
			}
		} else if (!this.matchesHostTaskProgressIdentity(identity)) {
			throw new Error(
				`Cannot bind host task ${this.taskId} to ${relativePath}: marker ${identity ?? "(missing)"} is not this host.`,
			)
		}

		const nextIdentity = identity ?? this.taskId
		if (this.taskProgressFilePath !== relativePath || this.taskProgressInstanceId !== nextIdentity) {
			await this.persistTaskProgressBinding(absolutePath, nextIdentity)
		}
		return fileTodos
	}

	private async persistTaskProgressBinding(progressPath: string, identity: string): Promise<void> {
		const relativePath = path.relative(this.cwd, progressPath)
		if (!isActiveTaskProgressMarkdownPath(this.cwd, relativePath)) {
			throw new Error(`Task ${this.taskId} has an invalid task progress file binding: ${relativePath}`)
		}
		const isLightFile = this.isNestedLightTaskProgressPath(progressPath)
		if (!isLightFile && !this.matchesHostTaskProgressIdentity(identity)) {
			throw new Error(
				`Refusing to bind host task ${this.taskId} to foreign progress identity ${identity} at ${progressPath}`,
			)
		}
		if (isLightFile && identity && !this.matchesHostTaskProgressIdentity(identity)) {
			throw new Error(
				`Refusing to bind host task ${this.taskId} to foreign progress identity ${identity} at ${progressPath}`,
			)
		}
		this.taskProgressFilePath = relativePath
		this.taskProgressInstanceId = identity
		const provider = this.providerRef?.deref()
		const historyItem = provider?.getTaskHistory?.().find((item) => item.id === this.taskId)
		if (historyItem) {
			await provider?.updateTaskHistory({
				...historyItem,
				taskProgressFilePath: this.taskProgressFilePath,
				taskProgressInstanceId: identity,
			})
		}
	}

	private async clearTaskProgressBinding(): Promise<void> {
		this.taskProgressFilePath = undefined
		this.taskProgressInstanceId = undefined
		const provider = this.providerRef?.deref()
		const historyItem = provider?.getTaskHistory?.().find((item) => item.id === this.taskId)
		if (historyItem) {
			await provider?.updateTaskHistory({
				...historyItem,
				taskProgressFilePath: undefined,
				taskProgressInstanceId: undefined,
			})
		}
	}

	private async findOwnedTaskProgressFilePath(): Promise<string | undefined> {
		const taskDirectory = path.join(this.cwd, "EXTRA", "task")
		const finishedTaskDirectory = path.join(taskDirectory, "finished")
		if (this.taskProgressFilePath || this.taskProgressInstanceId) {
			if (!this.taskProgressFilePath || !this.taskProgressInstanceId) {
				throw new Error(`Task ${this.taskId} has an incomplete task progress binding`)
			}
			const boundPath = path.resolve(this.cwd, this.taskProgressFilePath)
			const relativeBoundPath = path.relative(this.cwd, boundPath)
			const isArchivedBinding =
				boundPath.startsWith(`${finishedTaskDirectory}${path.sep}`) && path.extname(boundPath) === ".md"
			if (isArchivedBinding) {
				// Archived checklists are historical records, never active bindings. Clear
				// the durable identity and continue discovering the current active file.
				await this.clearTaskProgressBinding()
			} else if (!isActiveTaskProgressMarkdownPath(this.cwd, relativeBoundPath)) {
				throw new Error(`Task ${this.taskId} has an invalid task progress file binding`)
			}
			if (!isArchivedBinding) {
				try {
					const content = await fsp.readFile(boundPath, "utf8")
					const identity = this.getTaskProgressIdentity(content)
					const isLightFile = this.isNestedLightTaskProgressPath(boundPath)
					const ownedIdentity = this.matchesHostTaskProgressIdentity(identity)
					const hasChecklist = parseMarkdownChecklist(content).length > 0
					// Root files keep the host marker. Light files under EXTRA/task/<title>/
					// must not contain deeptask-task-id; they stay bound by path once chosen.
					if (hasChecklist && (ownedIdentity || (isLightFile && !identity))) {
						if (ownedIdentity && identity !== this.taskProgressInstanceId) {
							await this.persistTaskProgressBinding(boundPath, identity)
						}
						return boundPath
					}
					await this.clearTaskProgressBinding()
				} catch (error) {
					if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
					// A removed binding is no longer authoritative. Continue into
					// active-candidate discovery during the same synchronization attempt.
					await this.clearTaskProgressBinding()
				}
			}
		}

		const activeCandidates: Array<{ path: string; identity: string }> = []
		try {
			const entries = await fsp.readdir(taskDirectory, { withFileTypes: true })
			for (const entry of entries) {
				if (!entry.isFile() || !entry.name.endsWith(".md")) continue
				const candidatePath = path.join(taskDirectory, entry.name)
				const candidateContent = await fsp.readFile(candidatePath, "utf8")
				const identity = this.getTaskProgressIdentity(candidateContent)
				if (!identity || parseMarkdownChecklist(candidateContent).length === 0) continue
				// kilocode_change: never adopt another conversation's checklist. A
				// unique foreign marker (e.g. a sibling Qoder file) is not this host.
				if (!this.matchesHostTaskProgressIdentity(identity)) continue
				activeCandidates.push({ path: candidatePath, identity })
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
		}
		if (activeCandidates.length > 1) {
			const details = activeCandidates
				.sort((left, right) => left.path.localeCompare(right.path))
				.map((candidate) => `${candidate.identity} at ${candidate.path}`)
				.join(", ")
			throw new Error(`Multiple active task progress files belong to host task ${this.taskId}: ${details}`)
		}
		const match = activeCandidates[0]
		if (match) await this.persistTaskProgressBinding(match.path, match.identity)
		return match?.path
	}

	/**
	 * Returns unchecked EXTRA/task checklist items that block completion.
	 * `forceContinueEnabled` (default true) scans every active EXTRA/task
	 * Markdown file in the workspace. When disabled, only this host's owned
	 * root checklist and its light files block. The `finished` archive never
	 * blocks. Light files live under EXTRA/task/<stem>/ of a root checklist.
	 */
	async getIncompleteTaskProgressItems(): Promise<string[]> {
		const taskDirectory = path.join(this.cwd, "EXTRA", "task")
		const finishedTaskDirectory = path.join(taskDirectory, "finished")
		const incompleteItems: string[] = []
		const lightDirectories = new Set<string>()
		const forceContinueEnabled =
			((await this.providerRef?.deref?.()?.getState?.())?.forceContinueEnabled as boolean | undefined) ?? true

		const collectIncompleteLines = (entryPath: string, content: string): void => {
			for (const line of content.split(/\r?\n/)) {
				const match = line.match(/^\s*(?:[-*+]\s+)?\[\s*([ -])\s*\]\s+(.+)$/)
				if (match) {
					incompleteItems.push(`${path.relative(taskDirectory, entryPath)}: ${match[2]}`)
				}
			}
		}

		const collectLightDirectory = async (directory: string): Promise<void> => {
			let entries: fs.Dirent[]
			try {
				entries = await fsp.readdir(directory, { withFileTypes: true })
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") return
				throw error
			}
			for (const entry of entries) {
				const entryPath = path.join(directory, entry.name)
				if (entry.isDirectory()) {
					if (entryPath === finishedTaskDirectory) continue
					await collectLightDirectory(entryPath)
					continue
				}
				if (!entry.isFile() || !entry.name.endsWith(".md")) continue
				const content = await fsp.readFile(entryPath, "utf8")
				const identity = this.getTaskProgressIdentity(content)
				if (!forceContinueEnabled && identity && !this.isOwnedTaskProgressIdentity(identity)) {
					continue
				}
				collectIncompleteLines(entryPath, content)
			}
		}

		let rootEntries: fs.Dirent[]
		try {
			rootEntries = await fsp.readdir(taskDirectory, { withFileTypes: true })
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return incompleteItems
			throw error
		}

		for (const entry of rootEntries) {
			const entryPath = path.join(taskDirectory, entry.name)
			if (entry.isDirectory()) {
				if (forceContinueEnabled && entryPath !== finishedTaskDirectory) {
					lightDirectories.add(entryPath)
				}
				continue
			}
			if (!entry.isFile() || !entry.name.endsWith(".md")) continue
			const content = await fsp.readFile(entryPath, "utf8")
			const identity = this.getTaskProgressIdentity(content)
			if (!forceContinueEnabled && !this.matchesHostTaskProgressIdentity(identity)) continue
			collectIncompleteLines(entryPath, content)
			lightDirectories.add(path.join(taskDirectory, path.parse(entry.name).name))
		}

		for (const lightDirectory of lightDirectories) {
			await collectLightDirectory(lightDirectory)
		}
		return incompleteItems
	}

	public get cwd() {
		return this.workspacePath
	}

	// kilocode_change: durable subagent result inbox lives under the parent task
	// directory; ParallelManager/DispatchSubagentsTool persist there on settle.
	public get taskGlobalStoragePath(): string {
		return this.globalStoragePath
	}

	// kilocode_change start: manual workspace switching from the chat header
	/**
	 * Switches this task's working directory (e.g. into a parallel worktree
	 * workspace) and re-initializes the path-scoped controllers. Subsequent
	 * file tools, terminals, and environment details use the new cwd.
	 */
	public async switchWorkspace(nextWorkspacePath: string): Promise<void> {
		// kilocode_change: defect K - refuse literal "null"/"undefined" or
		// non-absolute junk so a stray stringified JSON null can never become
		// this task's cwd (it once exiled a conversation into /home/kurz/null).
		if (
			!nextWorkspacePath ||
			nextWorkspacePath === this.workspacePath ||
			!path.isAbsolute(nextWorkspacePath) ||
			["null", "undefined"].includes(nextWorkspacePath)
		) {
			return
		}
		this.workspacePath = nextWorkspacePath
		this.rooIgnoreController?.dispose?.()
		this.rooIgnoreController = new RooIgnoreController(this.cwd)
		this.rooIgnoreController.initialize().catch((error) => {
			console.error("Failed to initialize RooIgnoreController:", error)
		})
		this.rooProtectedController = new RooProtectedController(this.cwd)
		this.disposeTaskProgressFileWatchers()
		this.setupTaskProgressFileWatcher()
		const provider = this.providerRef.deref()
		const manager = provider?.parallelManager
		if (manager && typeof manager.syncSessionWorkspace === "function") {
			await manager.syncSessionWorkspace(this.taskId, nextWorkspacePath)
		}
		provider?.syncLiveTask?.(this)
		if (provider?.shouldBroadcastTaskToChat?.(this) !== false) {
			provider?.postStateToWebview().catch(() => undefined)
		}
	}
	// kilocode_change end

	/**
	 * Get the tool protocol locked to this task.
	 * Returns undefined only if the task hasn't been fully initialized yet.
	 *
	 * @see {@link _taskToolProtocol} for lifecycle details
	 */
	public get taskToolProtocol() {
		return this._taskToolProtocol
	}

	/**
	 * Provides convenient access to high-level message operations.
	 * Uses lazy initialization - the MessageManager is only created when first accessed.
	 * Subsequent accesses return the same cached instance.
	 *
	 * ## Important: Single Coordination Point
	 *
	 * **All MessageManager operations must go through this getter** rather than
	 * instantiating `new MessageManager(task)` directly. This ensures:
	 * - A single shared instance for consistent behavior
	 * - Centralized coordination of all rewind/message operations
	 * - Ability to add internal state or instrumentation in the future
	 *
	 * @example
	 * ```typescript
	 * // Correct: Use the getter
	 * await task.messageManager.rewindToTimestamp(ts)
	 *
	 * // Incorrect: Do NOT create new instances directly
	 * // const manager = new MessageManager(task) // Don't do this!
	 * ```
	 */
	get messageManager(): MessageManager {
		if (!this._messageManager) {
			this._messageManager = new MessageManager(this)
		}
		return this._messageManager
	}

	/**
	 * Broadcast browser session updates to the browser panel (if open)
	 */
	private broadcastBrowserSessionUpdate(): void {
		const provider = this.providerRef.deref()
		if (!provider) {
			return
		}

		try {
			const { BrowserSessionPanelManager } = require("../webview/BrowserSessionPanelManager")
			const panelManager = BrowserSessionPanelManager.getInstance(provider)

			// Get browser session messages
			const browserSessionStartIndex = this.clineMessages.findIndex(
				(m) =>
					m.ask === "browser_action_launch" ||
					(m.say === "browser_session_status" && m.text?.includes("opened")),
			)

			const browserSessionMessages =
				browserSessionStartIndex !== -1 ? this.clineMessages.slice(browserSessionStartIndex) : []

			const isBrowserSessionActive = this.browserSession?.isSessionActive() ?? false

			// Update the panel asynchronously
			panelManager.updateBrowserSession(browserSessionMessages, isBrowserSessionActive).catch((error: Error) => {
				console.error("Failed to broadcast browser session update:", error)
			})
		} catch (error) {
			// Silently fail if panel manager is not available
			console.debug("Browser panel not available for update:", error)
		}
	}

	/**
	 * Process any queued messages by dequeuing and submitting them.
	 * This ensures that queued user messages are sent when appropriate,
	 * preventing them from getting stuck in the queue.
	 *
	 * @param context - Context string for logging (e.g., the calling tool name)
	 */
	public processQueuedMessages(): void {
		try {
			// kilocode_change start
			// Queue replay is unsafe after edits/resends and command-output feedback:
			// it can re-submit stale text and block the real prompt. New user input is
			// delivered through direct send/askResponse paths, so clear legacy queue.
			if (!this.messageQueueService.isEmpty()) {
				this.messageQueueService.clear()
			}
			// kilocode_change end
		} catch (e) {
			console.error(`[Task] Queue processing error:`, e)
		}
	}
}
