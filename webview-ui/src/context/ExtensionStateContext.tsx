import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react" // kilocode_change: useRef
import type { ModelRecord } from "@roo/api"

import {
	type ProviderSettings,
	type ProviderSettingsEntry,
	type CustomModePrompts,
	type ModeConfig,
	type ExperimentId,
	GhostServiceSettings, // kilocode_change
	openRouterDefaultModelId, // kilocode_change
	type TodoItem,
	type TelemetrySetting,
	type OrganizationAllowList,
	type CloudOrganizationMembership,
	type ExtensionMessage,
	type ExtensionState,
	// kilocode_change start: parallel subagents & workspaces
	type ParallelConversation,
	type ParallelFolder,
	type ParallelSession,
	type ParallelWorkspace,
	type ClineMessage,
	// kilocode_change end
	type MarketplaceInstalledMetadata,
	type Command,
	type McpServer,
	RouterModels,
	ORGANIZATION_ALLOW_ALL,
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
} from "@roo-code/types"

import { findLastIndex } from "@roo/array"

import { checkExistKey } from "@roo/checkExistApiConfig"
import { Mode, defaultModeSlug, defaultPrompts } from "@roo/modes"
import { CustomSupportPrompts } from "@roo/support-prompt"
import { experimentDefault } from "@roo/experiments"
import { McpMarketplaceCatalog } from "../../../src/shared/kilocode/mcp" // kilocode_change
import { getWebviewBootLanguage } from "@/i18n/bootLanguage" // kilocode_change

import { vscode } from "@src/utils/vscode"
import { convertTextMateToHljs } from "@src/utils/textMateToHljs"
import { ClineRulesToggles } from "@roo/cline-rules" // kilocode_change
import { mergeIncrementalClineMessage } from "@roo/incrementalImageOmit" // kilocode_change
// kilocode_change start: bounded transcript projection
import {
	appendLiveTranscriptMessage,
	BOUND_TRANSCRIPT_WINDOW_ROWS,
	createBoundTranscriptProjector,
	mergeTranscriptPage,
	type BoundTranscriptProjector,
	type TranscriptWindow,
	getParallelProjector,
	pruneParallelProjectors,
} from "./boundTranscript"
// kilocode_change end

export interface ExtensionStateContextType extends ExtensionState {
	requestTranscriptPage: (direction: "forward" | "backward", anchorIndex?: number, messageTs?: number) => void
	transcriptWindowStartIndex?: number
	transcriptHasPreviousPage?: boolean
	transcriptHasNextPage?: boolean
	transcriptTaskInstance?: { taskId: string; instanceId: string }
	// The host may omit clineMessages on incremental state posts. The webview
	// slice always keeps an array so ChatView never sees undefined.
	clineMessages: ClineMessage[]
	// kilocode_change: rows already outside the resident page (0 = live continuous list).
	clineMessagesTombstoned?: number
	userMessageRail?: Array<{ ts: number; index: number; preview: string }>
	transcriptLength?: number
	// kilocode_change start: parallel subagents & workspaces (webview-maintained)
	parallelSessions?: Record<string, ParallelSession>
	parallelSessionMessages?: Record<string, ClineMessage[]>
	parallelWorkspaces?: ParallelWorkspace[]
	parallelFolders?: ParallelFolder[]
	parallelConversations?: ParallelConversation[]
	parallelActiveConversationId?: string
	parallelActiveWorkspace?: string
	htmlApps?: Array<{ path: string; name: string; folderPath: string }>
	activeCommands?: Array<{ taskId: string; executionId: string; command: string }>
	// kilocode_change end
	historyPreviewCollapsed?: boolean
	showTaskTimeline?: boolean // kilocode_change
	sendMessageOnEnter?: boolean // kilocode_change New state property for Enter key behavior
	setShowTaskTimeline: (value: boolean) => void // kilocode_change
	setSendMessageOnEnter: (value: boolean) => void // kilocode_change
	showTimestamps?: boolean // kilocode_change
	setShowTimestamps: (value: boolean) => void // kilocode_change
	showDiffStats?: boolean // kilocode_change
	setShowDiffStats: (value: boolean) => void // kilocode_change
	hideCostBelowThreshold?: number // kilocode_change
	setHideCostBelowThreshold: (value: number) => void // kilocode_change
	hoveringTaskTimeline?: boolean // kilocode_change
	setHoveringTaskTimeline: (value: boolean) => void // kilocode_change
	systemNotificationsEnabled?: boolean // kilocode_change
	setSystemNotificationsEnabled: (value: boolean) => void // kilocode_change
	dismissedNotificationIds: string[] // kilocode_change
	yoloMode?: boolean // kilocode_change
	setYoloMode: (value: boolean) => void // kilocode_Change
	// kilocode_change start - Auto-purge settings
	autoPurgeEnabled?: boolean
	setAutoPurgeEnabled: (value: boolean) => void
	autoPurgeDefaultRetentionDays?: number
	setAutoPurgeDefaultRetentionDays: (value: number) => void
	autoPurgeFavoritedTaskRetentionDays?: number | null
	setAutoPurgeFavoritedTaskRetentionDays: (value: number | null) => void
	autoPurgeCompletedTaskRetentionDays?: number
	setAutoPurgeCompletedTaskRetentionDays: (value: number) => void
	autoPurgeIncompleteTaskRetentionDays?: number
	setAutoPurgeIncompleteTaskRetentionDays: (value: number) => void
	autoPurgeLastRunTimestamp?: number
	setAutoPurgeLastRunTimestamp: (value: number) => void
	// kilocode_change end
	didHydrateState: boolean
	showWelcome: boolean
	theme: any
	mcpServers: McpServer[]
	mcpMarketplaceCatalog: McpMarketplaceCatalog // kilocode_change
	hasSystemPromptOverride?: boolean
	currentCheckpoint?: string
	currentTaskTodos?: TodoItem[] // Initial todos for the current task
	filePaths: string[]
	openedTabs: Array<{ label: string; isActive: boolean; path?: string }>
	// kilocode_change start
	globalRules: ClineRulesToggles
	localRules: ClineRulesToggles
	globalWorkflows: ClineRulesToggles
	localWorkflows: ClineRulesToggles
	// kilocode_change start
	commands: Command[]
	organizationAllowList: OrganizationAllowList
	organizationSettingsVersion: number
	cloudIsAuthenticated: boolean
	cloudOrganizations?: CloudOrganizationMembership[]
	sharingEnabled: boolean
	publicSharingEnabled: boolean
	maxConcurrentFileReads?: number
	allowVeryLargeReads?: boolean // kilocode_change
	mdmCompliant?: boolean
	hasOpenedModeSelector: boolean // New property to track if user has opened mode selector
	setHasOpenedModeSelector: (value: boolean) => void // Setter for the new property
	hasCompletedOnboarding?: boolean // kilocode_change: Track if user has completed onboarding flow
	setHasCompletedOnboarding: (value: boolean) => void // kilocode_change
	alwaysAllowFollowupQuestions: boolean // New property for follow-up questions auto-approve
	setAlwaysAllowFollowupQuestions: (value: boolean) => void // Setter for the new property
	followupAutoApproveTimeoutMs: number | undefined // Timeout in ms for auto-approving follow-up questions
	setFollowupAutoApproveTimeoutMs: (value: number) => void // Setter for the timeout
	condensingApiConfigId?: string
	setCondensingApiConfigId: (value: string) => void
	customCondensingPrompt?: string
	setCustomCondensingPrompt: (value: string) => void
	yoloGatekeeperApiConfigId?: string // kilocode_change: AI gatekeeper for YOLO mode
	setYoloGatekeeperApiConfigId: (value: string) => void // kilocode_change: AI gatekeeper for YOLO mode
	speechToTextStatus?: { available: boolean; reason?: "openaiKeyMissing" | "ffmpegNotInstalled" } // kilocode_change: Speech-to-text availability status with failure reason
	marketplaceItems?: any[]
	marketplaceInstalledMetadata?: MarketplaceInstalledMetadata
	profileThresholds: Record<string, number>
	setProfileThresholds: (value: Record<string, number>) => void
	setApiConfiguration: (config: ProviderSettings) => void
	setCustomInstructions: (value?: string) => void
	setAlwaysAllowReadOnly: (value: boolean) => void
	setAlwaysAllowReadOnlyOutsideWorkspace: (value: boolean) => void
	setAlwaysAllowWrite: (value: boolean) => void
	setAlwaysAllowWriteOutsideWorkspace: (value: boolean) => void
	setAlwaysAllowDelete: (value: boolean) => void // kilocode_change
	setAlwaysAllowExecute: (value: boolean) => void
	setAlwaysAllowBrowser: (value: boolean) => void
	setAlwaysAllowMcp: (value: boolean) => void
	setAlwaysAllowModeSwitch: (value: boolean) => void
	setAlwaysAllowProviderProfileSwitch: (value: boolean) => void // kilocode_change
	setAlwaysAllowSubtasks: (value: boolean) => void
	setBrowserToolEnabled: (value: boolean) => void
	setShowRooIgnoredFiles: (value: boolean) => void
	setShowAutoApproveMenu: (value: boolean) => void // kilocode_change
	setEnableSubfolderRules: (value: boolean) => void
	setShowAnnouncement: (value: boolean) => void
	setAllowedCommands: (value: string[]) => void
	setDeniedCommands: (value: string[]) => void
	setAllowedMaxRequests: (value: number | undefined) => void
	setAllowedMaxCost: (value: number | undefined) => void
	setSoundEnabled: (value: boolean) => void
	setSoundVolume: (value: number) => void
	terminalShellIntegrationTimeout?: number
	setTerminalShellIntegrationTimeout: (value: number) => void
	terminalShellIntegrationDisabled?: boolean
	setTerminalShellIntegrationDisabled: (value: boolean) => void
	terminalZdotdir?: boolean
	setTerminalZdotdir: (value: boolean) => void
	setTtsEnabled: (value: boolean) => void
	setTtsSpeed: (value: number) => void
	setDiffEnabled: (value: boolean) => void
	setEnableCheckpoints: (value: boolean) => void
	taskProgressFileEnabled?: boolean // kilocode_change
	setTaskProgressFileEnabled: (value: boolean) => void // kilocode_change
	checkpointTimeout: number
	setCheckpointTimeout: (value: number) => void
	setBrowserViewportSize: (value: string) => void
	setFuzzyMatchThreshold: (value: number) => void
	setWriteDelayMs: (value: number) => void
	screenshotQuality?: number
	setScreenshotQuality: (value: number) => void
	terminalOutputLineLimit?: number
	setTerminalOutputLineLimit: (value: number) => void
	terminalOutputCharacterLimit?: number
	setTerminalOutputCharacterLimit: (value: number) => void
	terminalCompletedTerminalLimitEnabled?: boolean
	setTerminalCompletedTerminalLimitEnabled: (value: boolean) => void
	terminalCompletedTerminalLimit?: number
	setTerminalCompletedTerminalLimit: (value: number) => void
	mcpEnabled: boolean
	setMcpEnabled: (value: boolean) => void
	enableMcpServerCreation: boolean
	setEnableMcpServerCreation: (value: boolean) => void
	remoteControlEnabled: boolean
	setRemoteControlEnabled: (value: boolean) => void
	taskSyncEnabled: boolean
	setTaskSyncEnabled: (value: boolean) => void
	featureRoomoteControlEnabled: boolean
	setFeatureRoomoteControlEnabled: (value: boolean) => void
	setCurrentApiConfigName: (value: string) => void
	setListApiConfigMeta: (value: ProviderSettingsEntry[]) => void
	mode: Mode
	setMode: (value: Mode) => void
	setCustomModePrompts: (value: CustomModePrompts) => void
	setCustomSupportPrompts: (value: CustomSupportPrompts) => void
	enhancementApiConfigId?: string
	setEnhancementApiConfigId: (value: string) => void
	commitMessageApiConfigId?: string // kilocode_change
	setCommitMessageApiConfigId: (value: string) => void // kilocode_change
	markNotificationAsDismissed: (notificationId: string) => void // kilocode_change
	ghostServiceSettings?: GhostServiceSettings // kilocode_change
	setGhostServiceSettings: (value: GhostServiceSettings) => void // kilocode_change
	setExperimentEnabled: (id: ExperimentId, enabled: boolean) => void
	setAutoApprovalEnabled: (value: boolean) => void
	setForceContinueEnabled: (value: boolean) => void // kilocode_change: force-continue completion gate
	customModes: ModeConfig[]
	setCustomModes: (value: ModeConfig[]) => void
	setMaxOpenTabsContext: (value: number) => void
	maxWorkspaceFiles: number
	setMaxWorkspaceFiles: (value: number) => void
	setTelemetrySetting: (value: TelemetrySetting) => void
	remoteBrowserEnabled?: boolean
	setRemoteBrowserEnabled: (value: boolean) => void
	awsUsePromptCache?: boolean
	setAwsUsePromptCache: (value: boolean) => void
	maxReadFileLine: number
	setMaxReadFileLine: (value: number) => void
	maxImageFileSize: number
	setMaxImageFileSize: (value: number) => void
	maxTotalImageSize: number
	setMaxTotalImageSize: (value: number) => void
	machineId?: string
	pinnedApiConfigs?: Record<string, boolean>
	setPinnedApiConfigs: (value: Record<string, boolean>) => void
	togglePinnedApiConfig: (configName: string) => void
	terminalCompressProgressBar?: boolean
	setTerminalCompressProgressBar: (value: boolean) => void
	setHistoryPreviewCollapsed: (value: boolean) => void
	setReasoningBlockCollapsed: (value: boolean) => void
	enterBehavior?: "send" | "newline"
	setEnterBehavior: (value: "send" | "newline") => void
	autoCondenseContext: boolean
	setAutoCondenseContext: (value: boolean) => void
	autoCondenseContextPercent: number
	setAutoCondenseContextPercent: (value: number) => void
	routerModels?: RouterModels
	dynamicProviderModels: Partial<Record<string, ModelRecord>>
	includeDiagnosticMessages?: boolean
	setIncludeDiagnosticMessages: (value: boolean) => void
	maxDiagnosticMessages?: number
	setMaxDiagnosticMessages: (value: number) => void
	includeTaskHistoryInEnhance?: boolean
	setIncludeTaskHistoryInEnhance: (value: boolean) => void
	includeCurrentTime?: boolean
	setIncludeCurrentTime: (value: boolean) => void
	includeCurrentCost?: boolean
	setIncludeCurrentCost: (value: boolean) => void
}

// kilocode_change start: parallel subagents & workspaces (webview-maintained slices)
export type WebviewState = Omit<ExtensionState, "clineMessages"> & {
	parallelSessions?: Record<string, ParallelSession>
	parallelWorkspaces?: ParallelWorkspace[]
	parallelFolders?: ParallelFolder[]
	parallelConversations?: ParallelConversation[]
	parallelActiveConversationId?: string
	parallelActiveWorkspace?: string
	htmlApps?: Array<{ path: string; name: string; folderPath: string }>
	activeCommands?: Array<{ taskId: string; executionId: string; command: string }>
}
// kilocode_change end

// kilocode_change start: isolate high-churn message slices so chat rows that only
// need settings do not re-render on every streaming messageUpdated.
export type ExtensionSettingsContextType = Omit<
	ExtensionStateContextType,
	| "clineMessages"
	| "parallelSessionMessages"
	| "requestTranscriptPage"
	| "transcriptWindowStartIndex"
	| "transcriptHasPreviousPage"
	| "transcriptHasNextPage"
	| "transcriptTaskInstance"
>

export interface ExtensionMessageSlice {
	clineMessages: ClineMessage[]
	requestTranscriptPage: (direction: "forward" | "backward", anchorIndex?: number, messageTs?: number) => void
	transcriptWindowStartIndex?: number
	transcriptHasPreviousPage?: boolean
	transcriptHasNextPage?: boolean
	transcriptTaskInstance?: { taskId: string; instanceId: string }
	parallelSessionMessages?: Record<string, ClineMessage[]>
	// kilocode_change start: bounded transcript diagnostics
	/** Rows already outside the resident page (0 = live continuous list). */
	clineMessagesTombstoned?: number
	userMessageRail?: Array<{ ts: number; index: number; preview: string }>
	transcriptLength?: number
	// kilocode_change end
}

export const ExtensionStateContext = createContext<ExtensionSettingsContextType | undefined>(undefined)

export const ExtensionMessageSliceContext = createContext<ExtensionMessageSlice | undefined>(undefined)
// kilocode_change end

// kilocode_change start: bounded transcript projection
// Module-level singleton: the webview renders one focused conversation; the
// projector's identity cache must survive across provider re-mounts (StrictMode
// double-render in dev) and must be shared by both ingest paths below.
const boundTranscriptProjector: BoundTranscriptProjector = createBoundTranscriptProjector()
// kilocode_change end

export const mergeExtensionState = (
	prevState: ExtensionState | WebviewState,
	newState: ExtensionState,
): WebviewState => {
	const {
		customModePrompts: prevCustomModePrompts,
		experiments: prevExperiments,
		clineMessages: _prevClineMessages,
		htmlApps: prevHtmlApps,
		activeCommands: prevActiveCommands,
		...prevRest
	} = prevState as ExtensionState

	const {
		apiConfiguration,
		customModePrompts: newCustomModePrompts,
		customSupportPrompts,
		experiments: newExperiments,
		clineMessages: _newClineMessages,
		clineMessagesTombstoned: _newTombstoned,
		userMessageRail: _newRail,
		transcriptLength: _newTranscriptLength,
		...newRest
	} = newState

	const customModePrompts = { ...prevCustomModePrompts, ...newCustomModePrompts }
	const experiments = { ...prevExperiments, ...newExperiments }
	const rest = { ...prevRest, ...newRest }
	const incomingHtmlApps = Array.isArray((newRest as WebviewState).htmlApps)
		? ((newRest as WebviewState).htmlApps ?? [])
		: []
	const incomingActiveCommands = Array.isArray((newRest as WebviewState).activeCommands)
		? ((newRest as WebviewState).activeCommands ?? [])
		: undefined
	const prevTaskItem = (prevRest as ExtensionState).currentTaskItem
	const prevTaskId = prevTaskItem?.id
	const boundPageTaskId = (newRest as { transcriptPageTaskId?: string }).transcriptPageTaskId
	// JSON drops `taskMessage: undefined` / `currentTaskItem: undefined`. An
	// explicit empty transcript with no current task is the empty start page —
	// do not keep the previous prompt or history item. A cancel/abort empty
	// page still carries transcriptPageTaskId for the bound chat; keep the
	// previous history item so the next send cannot look like a new task.
	if (
		Array.isArray(_newClineMessages) &&
		_newClineMessages.length === 0 &&
		newRest.currentTaskItem == null &&
		!boundPageTaskId
	) {
		delete rest.taskMessage
		delete rest.currentTaskItem
	} else if (rest.currentTaskItem == null && boundPageTaskId && prevTaskItem?.id === boundPageTaskId) {
		rest.currentTaskItem = prevTaskItem
	}
	// Incremental posts omit taskMessage. A leftover prompt from the previous
	// conversation must not become the next chat's header. Omitting
	// currentTaskItem on a still-bound page is not a conversation change.
	const effectiveTaskId = (rest as ExtensionState).currentTaskItem?.id
	if (effectiveTaskId !== prevTaskId && newRest.taskMessage === undefined) {
		delete rest.taskMessage
	}
	// Incremental posts also omit isActivelyRunning. A leftover true from the
	// previous conversation would keep Cancel on the newly focused chat.
	if (effectiveTaskId !== prevTaskId && (newRest as ExtensionState).isActivelyRunning === undefined) {
		delete (rest as { isActivelyRunning?: boolean }).isActivelyRunning
	}

	// Note that we completely replace the previous apiConfiguration and customSupportPrompts objects
	// with new ones since the state that is broadcast is the entire objects so merging is not necessary.
	// kilocode_change: drop clineMessages here; the webview keeps transcripts in a
	// dedicated slice so settings context identity stays stable during streaming.
	return {
		...rest,
		apiConfiguration,
		customModePrompts,
		customSupportPrompts,
		experiments,
		htmlApps: incomingHtmlApps.length > 0 ? incomingHtmlApps : (prevHtmlApps ?? []),
		// Empty array is authoritative (command exited); omit keeps previous.
		activeCommands: incomingActiveCommands ?? prevActiveCommands ?? [],
	} as WebviewState
}

export const ExtensionStateContextProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
	const [state, setState] = useState<WebviewState>({
		// kilocode_change: parallel slices
		apiConfiguration: {},
		version: "",
		taskHistoryFullLength: 0, // kilocode_change
		taskHistoryVersion: 0, // kilocode_change
		shouldShowAnnouncement: false,
		allowedCommands: [],
		deniedCommands: [],
		soundEnabled: false,
		soundVolume: 0.5,
		isBrowserSessionActive: false,
		ttsEnabled: false,
		ttsSpeed: 1.0,
		diffEnabled: false,
		enableCheckpoints: true,
		checkpointTimeout: DEFAULT_CHECKPOINT_TIMEOUT_SECONDS, // Default to 15 seconds
		fuzzyMatchThreshold: 1.0,
		language: getWebviewBootLanguage(), // kilocode_change: host HTML language, not hardcoded en
		writeDelayMs: 1000,
		browserViewportSize: "900x600",
		screenshotQuality: 75,
		terminalOutputLineLimit: 500,
		terminalOutputCharacterLimit: 50000,
		terminalCompletedTerminalLimitEnabled: true,
		terminalCompletedTerminalLimit: 3,
		terminalShellIntegrationTimeout: 4000,
		mcpEnabled: true,
		enableMcpServerCreation: false,
		remoteControlEnabled: false,
		taskSyncEnabled: false,
		featureRoomoteControlEnabled: false,
		alwaysAllowWrite: true, // kilocode_change
		alwaysAllowReadOnly: true, // kilocode_change
		requestDelaySeconds: 5,
		currentApiConfigName: "default",
		listApiConfigMeta: [],
		mode: defaultModeSlug,
		customModePrompts: defaultPrompts,
		customSupportPrompts: {},
		experiments: experimentDefault,
		enhancementApiConfigId: "",
		dismissedNotificationIds: [], // kilocode_change
		commitMessageApiConfigId: "", // kilocode_change
		ghostServiceSettings: {}, // kilocode_change
		condensingApiConfigId: "", // Default empty string for condensing API config ID
		customCondensingPrompt: "", // Default empty string for custom condensing prompt
		taskProgressFileEnabled: true, // kilocode_change
		// kilocode_change start: parallel subagents & workspaces
		agentSubagentDispatchEnabled: true,
		agentWorkspaceManagementEnabled: true,
		parallelSessions: {},
		parallelWorkspaces: [],
		parallelFolders: [],
		parallelConversations: [],
		htmlApps: [],
		activeCommands: [],
		parallelActiveConversationId: undefined,
		parallelActiveWorkspace: undefined,
		// kilocode_change end
		yoloGatekeeperApiConfigId: "", // kilocode_change: Default empty string for gatekeeper API config ID
		hasOpenedModeSelector: false, // Default to false (not opened yet)
		hasCompletedOnboarding: undefined, // kilocode_change: Leave unset until extension sends value
		autoApprovalEnabled: true,
		forceContinueEnabled: true, // kilocode_change: force-continue completion gate
		customModes: [],
		maxOpenTabsContext: 20,
		maxWorkspaceFiles: 200,
		cwd: "",
		browserToolEnabled: true,
		telemetrySetting: "unset",
		showRooIgnoredFiles: true, // Default to showing .rooignore'd files with lock symbol (current behavior).
		showAutoApproveMenu: false, // kilocode_change
		enableSubfolderRules: false, // Default to disabled - must be enabled to load rules from subdirectories
		renderContext: "sidebar",
		maxReadFileLine: 500 /*kilocode_change*/, // Default max read file line limit
		maxImageFileSize: 5, // Default max image file size in MB
		maxTotalImageSize: 20, // Default max total image size in MB
		pinnedApiConfigs: {}, // Empty object for pinned API configs
		terminalZshOhMy: false, // Default Oh My Zsh integration setting
		maxConcurrentFileReads: 5, // Default concurrent file reads
		allowVeryLargeReads: false, // kilocode_change
		terminalZshP10k: false, // Default Powerlevel10k integration setting
		terminalZdotdir: false, // Default ZDOTDIR handling setting
		terminalCompressProgressBar: true, // Default to compress progress bar output
		historyPreviewCollapsed: false, // Initialize the new state (default to expanded)
		showTaskTimeline: true, // kilocode_change
		sendMessageOnEnter: true, // kilocode_change
		showTimestamps: true, // kilocode_change
		showDiffStats: true, // kilocode_change
		kilocodeDefaultModel: openRouterDefaultModelId,
		reasoningBlockCollapsed: false, // kilocode_change: default thinking expanded
		enterBehavior: "send", // Default: Enter sends, Shift+Enter creates newline
		cloudUserInfo: null,
		cloudIsAuthenticated: false,
		cloudOrganizations: [],
		sharingEnabled: false,
		publicSharingEnabled: false,
		organizationAllowList: ORGANIZATION_ALLOW_ALL,
		organizationSettingsVersion: -1,
		autoCondenseContext: true,
		autoCondenseContextPercent: 100,
		profileThresholds: {},
		codebaseIndexConfig: {
			codebaseIndexEnabled: true,
			codebaseIndexQdrantUrl: "http://localhost:6333",
			codebaseIndexEmbedderProvider: "openai",
			// kilocode_change start
			codebaseIndexVectorStoreProvider: "qdrant",
			codebaseIndexLancedbVectorStoreDirectory: undefined,
			// kilocode_change end
			codebaseIndexEmbedderBaseUrl: "",
			codebaseIndexEmbedderModelId: "",
			codebaseIndexSearchMaxResults: undefined,
			codebaseIndexSearchMinScore: undefined,
		},
		codebaseIndexModels: { ollama: {}, openai: {} },
		includeDiagnosticMessages: true,
		maxDiagnosticMessages: 50,
		openRouterImageApiKey: "",
		kiloCodeImageApiKey: "",
		// kilocode_change start - Auto Purge
		autoPurgeEnabled: false,
		autoPurgeDefaultRetentionDays: 30,
		autoPurgeFavoritedTaskRetentionDays: null,
		autoPurgeCompletedTaskRetentionDays: 30,
		autoPurgeIncompleteTaskRetentionDays: 7,
		autoPurgeLastRunTimestamp: undefined,
		// kilocode_change end
		openRouterImageGenerationSelectedModel: "",
		includeCurrentTime: true,
		includeCurrentCost: true,
	})

	// kilocode_change start: keep high-churn transcripts out of the settings
	// useState so streaming messageUpdated cannot change the settings object
	// identity or the memoized settings context value.
	const [clineMessages, setClineMessages] = useState<ClineMessage[]>([])
	const [parallelSessionMessages, setParallelSessionMessages] = useState<Record<string, ClineMessage[]>>({})
	const [userMessageRail, setUserMessageRail] = useState<Array<{ ts: number; index: number; preview: string }>>([])
	const [transcriptLength, setTranscriptLength] = useState<number | undefined>(undefined)
	const [transcriptTaskInstance, setTranscriptTaskInstance] = useState<{ taskId: string; instanceId: string }>()
	const clineMessagesRef = useRef<ClineMessage[]>([])
	const transcriptLengthRef = useRef(0)
	const skippedLiveTailTsRef = useRef<number | undefined>(undefined)
	const transcriptTaskInstanceRef = useRef<{ taskId: string; instanceId: string }>()
	const transcriptRequestSequenceRef = useRef(0)
	const transcriptWindowRef = useRef<TranscriptWindow>({
		startIndex: 0,
		messages: [],
		hasPrevious: false,
		hasNext: false,
	})
	const activeTranscriptRequestRef = useRef<{ requestId: string; taskId: string; instanceId: string }>()
	// kilocode_change end

	const [didHydrateState, setDidHydrateState] = useState(false)
	const [showWelcome, setShowWelcome] = useState(false)
	const [theme, setTheme] = useState<any>(undefined)
	const [filePaths, setFilePaths] = useState<string[]>([])
	const [openedTabs, setOpenedTabs] = useState<Array<{ label: string; isActive: boolean; path?: string }>>([])
	const [commands, setCommands] = useState<Command[]>([])
	const [mcpServers, setMcpServers] = useState<McpServer[]>([])
	const [mcpMarketplaceCatalog, setMcpMarketplaceCatalog] = useState<McpMarketplaceCatalog>({ items: [] }) // kilocode_change
	const [currentCheckpoint, setCurrentCheckpoint] = useState<string>()
	const [extensionRouterModels, setExtensionRouterModels] = useState<RouterModels | undefined>(undefined)
	const [dynamicProviderModels, setDynamicProviderModels] = useState<Partial<Record<string, ModelRecord>>>({})
	// kilocode_change start: ignore OpenAI catalogs fetched for inactive profiles
	const activeOpenAiBaseUrlRef = useRef(state.apiConfiguration?.openAiBaseUrl)
	activeOpenAiBaseUrlRef.current = state.apiConfiguration?.openAiBaseUrl
	// kilocode_change end
	// kilocode_change start
	const [globalRules, setGlobalRules] = useState<ClineRulesToggles>({})
	const [localRules, setLocalRules] = useState<ClineRulesToggles>({})
	const [globalWorkflows, setGlobalWorkflows] = useState<ClineRulesToggles>({})
	const [localWorkflows, setLocalWorkflows] = useState<ClineRulesToggles>({})
	// kilocode_change end
	const [marketplaceItems, setMarketplaceItems] = useState<any[]>([])
	const [alwaysAllowFollowupQuestions, setAlwaysAllowFollowupQuestions] = useState(false) // Add state for follow-up questions auto-approve
	const [followupAutoApproveTimeoutMs, setFollowupAutoApproveTimeoutMs] = useState<number | undefined>(undefined) // Will be set from global settings
	const [marketplaceInstalledMetadata, setMarketplaceInstalledMetadata] = useState<MarketplaceInstalledMetadata>({
		project: {},
		global: {},
	})
	const [includeTaskHistoryInEnhance, setIncludeTaskHistoryInEnhance] = useState(true)
	const [prevCloudIsAuthenticated, setPrevCloudIsAuthenticated] = useState(false)
	const [includeCurrentTime, setIncludeCurrentTime] = useState(true)
	const [includeCurrentCost, setIncludeCurrentCost] = useState(true)

	const setListApiConfigMeta = useCallback(
		(value: ProviderSettingsEntry[]) => setState((prevState) => ({ ...prevState, listApiConfigMeta: value })),
		[],
	)

	const setApiConfiguration = useCallback((value: ProviderSettings) => {
		setState((prevState) => ({
			...prevState,
			apiConfiguration: {
				...prevState.apiConfiguration,
				...value,
			},
		}))
	}, [])

	const handleMessage = useCallback(
		(event: MessageEvent) => {
			const message: ExtensionMessage = event.data
			switch (message.type) {
				case "state": {
					const newState = message.state!
					// kilocode_change: preserve parallel slices through merges
					setState((prevState) => mergeExtensionState(prevState, newState))
					// kilocode_change: incremental state posts omit clineMessages when
					// the host transcript cursor is unchanged. Do not treat a missing
					// field as an empty conversation.
					let conversationChanged = false
					if (newState.transcriptPageTaskId && newState.transcriptPageInstanceId) {
						const taskInstance = {
							taskId: newState.transcriptPageTaskId,
							instanceId: newState.transcriptPageInstanceId,
						}
						const previousTask = transcriptTaskInstanceRef.current
						conversationChanged = !!previousTask && previousTask.taskId !== taskInstance.taskId
						const instanceChanged = !!previousTask && previousTask.instanceId !== taskInstance.instanceId
						if (conversationChanged || instanceChanged) {
							activeTranscriptRequestRef.current = undefined
							skippedLiveTailTsRef.current = undefined
						}
						// Recycle of the same chat mints a new instanceId. Clearing the
						// resident rows on that change paints a blank body while the
						// leftover taskMessage from another chat stays in merge.
						if (conversationChanged) {
							transcriptWindowRef.current = {
								startIndex: 0,
								messages: [],
								hasPrevious: false,
								hasNext: false,
							}
							if (newState.clineMessages === undefined) {
								clineMessagesRef.current = []
								setClineMessages([])
							}
						}
						setTranscriptTaskInstance(taskInstance)
						transcriptTaskInstanceRef.current = taskInstance
						const emptyBoundSameChat =
							Array.isArray(newState.clineMessages) &&
							newState.clineMessages.length === 0 &&
							!conversationChanged &&
							clineMessagesRef.current.length > 0
						if (newState.clineMessages !== undefined && !emptyBoundSameChat) {
							const incoming: TranscriptWindow = {
								startIndex: newState.transcriptPageStartIndex ?? 0,
								messages: newState.clineMessages,
								hasPrevious: newState.transcriptPageHasPrevious === true,
								hasNext: newState.transcriptPageHasNext === true,
							}
							transcriptWindowRef.current = incoming
							const projected = boundTranscriptProjector.project(incoming.messages, undefined, false)
							clineMessagesRef.current = projected
							setClineMessages(projected)
						}
						if (emptyBoundSameChat) {
							// Cancel/abort posts an empty page for the same chat before
							// resume rehydrates. Applying it blanks the body and makes
							// the next send look like a new conversation.
							if (newState.userMessageRail !== undefined && newState.userMessageRail.length === 0) {
								delete (newState as { userMessageRail?: unknown }).userMessageRail
							}
							if (newState.transcriptLength === 0) {
								delete (newState as { transcriptLength?: unknown }).transcriptLength
							}
						}
					} else if (newState.clineMessages !== undefined) {
						const incomingTaskId = newState.currentTaskItem?.id
						const previousTaskId = transcriptTaskInstanceRef.current?.taskId
						const emptyBoundSameChat =
							newState.clineMessages.length === 0 &&
							Boolean(incomingTaskId) &&
							incomingTaskId === previousTaskId &&
							clineMessagesRef.current.length > 0
						if (emptyBoundSameChat) {
							if (newState.userMessageRail !== undefined && newState.userMessageRail.length === 0) {
								delete (newState as { userMessageRail?: unknown }).userMessageRail
							}
							if (newState.transcriptLength === 0) {
								delete (newState as { transcriptLength?: unknown }).transcriptLength
							}
						} else {
							activeTranscriptRequestRef.current = undefined
							skippedLiveTailTsRef.current = undefined
							transcriptTaskInstanceRef.current = undefined
							setTranscriptTaskInstance(undefined)
							const messages = boundTranscriptProjector.project(
								newState.clineMessages,
								newState.clineMessagesTombstoned,
								false,
							)
							transcriptWindowRef.current = {
								startIndex: Math.max(
									0,
									(newState.transcriptLength ?? messages.length) - messages.length,
								),
								messages,
								hasPrevious: false,
								hasNext: false,
							}
							clineMessagesRef.current = messages
							setClineMessages(messages)
						}
					} else {
						// Incremental posts omit clineMessages. Do not blank the
						// chat when currentTaskItem already moved: the first rail
						// click used to paint an empty transcript until a second
						// click forced a full page. Keep the previous rows until
						// a later state actually includes the new transcript.
						const incomingTaskId = newState.currentTaskItem?.id
						const previousTaskId = transcriptTaskInstanceRef.current?.taskId
						if (incomingTaskId && previousTaskId && incomingTaskId !== previousTaskId) {
							conversationChanged = true
							activeTranscriptRequestRef.current = undefined
							skippedLiveTailTsRef.current = undefined
						}
					}
					if (newState.userMessageRail !== undefined) {
						// A paged snapshot only indexes the visible window. Merge by ts
						// so older ticks survive until a full-history post arrives.
						setUserMessageRail((prev) => {
							if (conversationChanged || prev.length === 0) {
								return newState.userMessageRail ?? []
							}
							const byTs = new Map(prev.map((tick) => [tick.ts, tick]))
							for (const tick of newState.userMessageRail ?? []) {
								const existing = byTs.get(tick.ts)
								if (!existing || tick.index >= existing.index) {
									byTs.set(tick.ts, tick)
								}
							}
							return [...byTs.values()].sort((a, b) => a.index - b.index || a.ts - b.ts)
						})
					}
					if (newState.transcriptLength !== undefined) {
						transcriptLengthRef.current = newState.transcriptLength
						setTranscriptLength(newState.transcriptLength)
					}
					setShowWelcome(!checkExistKey(newState.apiConfiguration))
					setDidHydrateState(true)
					// Update alwaysAllowFollowupQuestions if present in state message
					if ((newState as any).alwaysAllowFollowupQuestions !== undefined) {
						setAlwaysAllowFollowupQuestions((newState as any).alwaysAllowFollowupQuestions)
					}
					// Update followupAutoApproveTimeoutMs if present in state message
					if ((newState as any).followupAutoApproveTimeoutMs !== undefined) {
						setFollowupAutoApproveTimeoutMs((newState as any).followupAutoApproveTimeoutMs)
					}
					// Update includeTaskHistoryInEnhance if present in state message
					if ((newState as any).includeTaskHistoryInEnhance !== undefined) {
						setIncludeTaskHistoryInEnhance((newState as any).includeTaskHistoryInEnhance)
					}
					// Update includeCurrentTime if present in state message
					if ((newState as any).includeCurrentTime !== undefined) {
						setIncludeCurrentTime((newState as any).includeCurrentTime)
					}
					// Update includeCurrentCost if present in state message
					if ((newState as any).includeCurrentCost !== undefined) {
						setIncludeCurrentCost((newState as any).includeCurrentCost)
					}
					// Handle marketplace data if present in state message
					if (newState.marketplaceItems !== undefined) {
						setMarketplaceItems(newState.marketplaceItems)
					}
					if (newState.marketplaceInstalledMetadata !== undefined) {
						setMarketplaceInstalledMetadata(newState.marketplaceInstalledMetadata)
					}
					break
				}
				case "compactRenderer": {
					// Heap-pressure compact: re-project image/command tails
					// without omitting the live middle. History older than the
					// resident window loads by scrolling up, not a collapse banner.
					setClineMessages((prevMessages) => {
						const projected = boundTranscriptProjector.project(prevMessages, undefined, false)
						clineMessagesRef.current = projected
						return projected
					})
					setParallelSessionMessages((prevMessages) =>
						Object.fromEntries(
							Object.entries(prevMessages).map(([sessionId, list]) => [
								sessionId,
								getParallelProjector(sessionId).project(list, undefined, false),
							]),
						),
					)
					break
				}
				// kilocode_change start: parallel subagents & workspaces
				case "htmlAppsUpdated": {
					setState((prevState) => ({
						...prevState,
						htmlApps: message.htmlApps ?? [],
					}))
					break
				}
				case "parallelSessionsUpdated": {
					const sessions = message.parallelSessions ?? []
					const workspaces = message.parallelWorkspaces ?? []
					const folders = message.parallelFolders ?? []
					const conversations = message.parallelConversations ?? []
					setState((prevState) => ({
						...prevState,
						parallelSessions: Object.fromEntries(sessions.map((session) => [session.sessionId, session])),
						parallelWorkspaces: workspaces,
						parallelFolders: folders,
						parallelConversations: conversations,
						parallelActiveConversationId: message.parallelActiveConversationId,
					}))
					// Keep messages only for sessions that still exist.
					setParallelSessionMessages((prevMessages) =>
						Object.fromEntries(
							Object.entries(prevMessages).filter(([id]) =>
								sessions.some((session) => session.sessionId === id),
							),
						),
					)
					// kilocode_change: release per-session transcript projectors for
					// removed subagent sessions so their identity caches don't leak.
					pruneParallelProjectors(sessions.map((session) => session.sessionId))
					break
				}
				case "parallelSessionMessage":
				case "parallelSessionMessageUpdated": {
					const sessionId = message.parallelSessionId!
					const clineMessage = message.clineMessage!
					const isUpdate = message.type === "parallelSessionMessageUpdated"
					setParallelSessionMessages((prevMessages) => {
						const list = [...(prevMessages[sessionId] ?? [])]
						if (isUpdate) {
							const index = list.findIndex((m) => m.ts === clineMessage.ts)
							if (index === -1) {
								list.push(mergeIncrementalClineMessage(clineMessage, undefined))
							} else {
								list[index] = mergeIncrementalClineMessage(clineMessage, list[index])
							}
						} else {
							list.push(mergeIncrementalClineMessage(clineMessage, undefined))
						}
						// kilocode_change: project the subagent transcript through its
						// own bounded projector — identical contract to the main
						// conversation (tombstones + image budget). Without this a
						// 3-day subagent image-reading run accumulated MB-scale
						// base64 blobs verbatim and pushed the renderer to 5.4GB.
						return {
							...prevMessages,
							[sessionId]: getParallelProjector(sessionId).project(list),
						}
					})
					break
				}
				case "parallelWorkspaceChanged": {
					setState((prevState) => ({ ...prevState, parallelActiveWorkspace: message.text }))
					break
				}
				// kilocode_change end
				case "action": {
					if (message.action === "toggleAutoApprove") {
						// Toggle the auto-approval state
						setState((prevState) => {
							const newValue = !(prevState.autoApprovalEnabled ?? false)
							// Also send the update to the extension
							vscode.postMessage({ type: "autoApprovalEnabled", bool: newValue })
							return { ...prevState, autoApprovalEnabled: newValue }
						})
					}
					break
				}
				case "theme": {
					if (message.text) {
						setTheme(convertTextMateToHljs(JSON.parse(message.text)))
					}
					break
				}
				case "workspaceUpdated": {
					const paths = message.filePaths ?? []
					const tabs = message.openedTabs ?? []

					setFilePaths(paths)
					setOpenedTabs(tabs)
					break
				}
				case "commands": {
					setCommands(message.commands ?? [])
					break
				}
				case "transcriptPageResponse": {
					const pending = activeTranscriptRequestRef.current
					if (
						pending &&
						message.transcriptPageRequestId === pending.requestId &&
						message.transcriptPageTaskId === pending.taskId &&
						message.transcriptPageInstanceId === pending.instanceId &&
						typeof message.text === "string"
					) {
						activeTranscriptRequestRef.current = undefined
						break
					}
					if (
						!pending ||
						message.transcriptPageRequestId !== pending.requestId ||
						message.transcriptPageTaskId !== pending.taskId ||
						message.transcriptPageInstanceId !== pending.instanceId ||
						transcriptTaskInstance?.taskId !== pending.taskId ||
						transcriptTaskInstance.instanceId !== pending.instanceId ||
						!Array.isArray(message.transcriptPageMessages) ||
						typeof message.transcriptPageStartIndex !== "number"
					) {
						break
					}
					const incoming: TranscriptWindow = {
						startIndex: message.transcriptPageStartIndex,
						messages: message.transcriptPageMessages,
						hasPrevious: message.transcriptPageHasPrevious === true,
						hasNext: message.transcriptPageHasNext === true,
					}
					const current = transcriptWindowRef.current
					const merged = mergeTranscriptPage(current, incoming, BOUND_TRANSCRIPT_WINDOW_ROWS)
					transcriptWindowRef.current = merged
					activeTranscriptRequestRef.current = undefined
					transcriptLengthRef.current = Math.max(
						transcriptLengthRef.current,
						merged.startIndex + merged.messages.length,
					)
					setTranscriptLength(transcriptLengthRef.current)
					const projectedPage = boundTranscriptProjector.project(merged.messages, undefined, false)
					clineMessagesRef.current = projectedPage
					setClineMessages(projectedPage)
					break
				}
				case "messageUpdated": {
					const clineMessage = message.clineMessage!
					const prevMessages = clineMessagesRef.current
					// worth noting it will never be possible for a more up-to-date message to be sent here or in normal messages post since the presentAssistantContent function uses lock
					const lastIndex = findLastIndex(prevMessages, (msg) => msg.ts === clineMessage.ts)
					if (lastIndex !== -1) {
						const updatedMessage = mergeIncrementalClineMessage(clineMessage, prevMessages[lastIndex])
						const newClineMessages = [...prevMessages]
						newClineMessages[lastIndex] = updatedMessage
						const window = transcriptWindowRef.current
						const windowIndex = window.messages.findIndex((row) => row.ts === clineMessage.ts)
						if (windowIndex !== -1) {
							const windowMessages = [...window.messages]
							windowMessages[windowIndex] = updatedMessage
							transcriptWindowRef.current = { ...window, messages: windowMessages }
						}
						// kilocode_change: in-place replace must re-enter the projector.
						// Host incremental payloads still carry full images; skipping
						// project() re-inflated previously stripped rows inside the
						// 800-row window (Scientist 3.83GB / 1521 collapsed banner).
						// Same-ts omitted images are merged back onto the resident row
						// so JSON.parse never has to re-inflate the blob.
						const projected = boundTranscriptProjector.project(newClineMessages)
						clineMessagesRef.current = projected
						setClineMessages(projected)
						break
					}
					// kilocode_change start: incremental append for new messages
					// The extension host streams newly created messages through this
					// same message type instead of re-posting the full state (which
					// cloned the entire clineMessages array on every message for
					// long conversations). A message strictly newer than the current
					// tail is an append; anything else (out-of-order/legacy replay)
					// stays a no-op so the full-state snapshot remains authoritative.
					const tail = prevMessages.at(-1)
					if (!tail || clineMessage.ts > tail.ts) {
						const window = transcriptWindowRef.current
						if (transcriptTaskInstanceRef.current && window.messages.length) {
							const nextWindow = appendLiveTranscriptMessage(
								window,
								clineMessage,
								BOUND_TRANSCRIPT_WINDOW_ROWS,
							)
							if (!nextWindow) {
								// Historical page: keep the resident rows. Count a live
								// tail row once by ts so partial/same-ts updates and
								// StrictMode replays cannot inflate the global length.
								if (skippedLiveTailTsRef.current !== clineMessage.ts) {
									skippedLiveTailTsRef.current = clineMessage.ts
									transcriptLengthRef.current = Math.max(
										transcriptLengthRef.current + 1,
										window.startIndex + window.messages.length + 1,
									)
									setTranscriptLength(transcriptLengthRef.current)
								}
								break
							}
							skippedLiveTailTsRef.current = undefined
							transcriptWindowRef.current = nextWindow
							transcriptLengthRef.current = Math.max(
								transcriptLengthRef.current,
								nextWindow.startIndex + nextWindow.messages.length,
							)
							setTranscriptLength(transcriptLengthRef.current)
							const projected = boundTranscriptProjector.project(
								[...prevMessages, clineMessage].slice(-nextWindow.messages.length),
							)
							clineMessagesRef.current = projected
							setClineMessages(projected)
							break
						}
						const projected = boundTranscriptProjector.project([...prevMessages, clineMessage])
						clineMessagesRef.current = projected
						setClineMessages(projected)
					}
					// kilocode_change end
					break
				}
				case "mcpServers": {
					setMcpServers(message.mcpServers ?? [])
					break
				}
				// kilocode_change
				case "mcpMarketplaceCatalog": {
					if (message.mcpMarketplaceCatalog) {
						setMcpMarketplaceCatalog(message.mcpMarketplaceCatalog)
					}
					break
				}
				case "rulesData": {
					if (message.globalRules) setGlobalRules(message.globalRules)
					if (message.localRules) setLocalRules(message.localRules)
					if (message.globalWorkflows) setGlobalWorkflows(message.globalWorkflows)
					if (message.localWorkflows) setLocalWorkflows(message.localWorkflows)
					break
				}
				// end kilocode_change
				case "currentCheckpointUpdated": {
					setCurrentCheckpoint(message.text)
					break
				}
				case "listApiConfig": {
					setListApiConfigMeta(message.listApiConfig ?? [])
					break
				}
				case "routerModels": {
					setExtensionRouterModels(message.routerModels)
					break
				}
				case "openAiModels": {
					// kilocode_change start: keep the chat catalog on the active profile
					const responseBaseUrl = message.values?.baseUrl as string | undefined
					const activeBaseUrl = activeOpenAiBaseUrlRef.current
					if (responseBaseUrl && activeBaseUrl && responseBaseUrl !== activeBaseUrl) {
						break
					}
					// kilocode_change end
					const models = Object.fromEntries(
						(message.openAiModels ?? []).map((modelId) => [
							modelId,
							message.openAiModelInfos?.[modelId] ?? {
								displayName: modelId,
								contextWindow: 0,
								supportsPromptCache: false,
							},
						]),
					)
					setDynamicProviderModels((previous) => ({ ...previous, openai: models }))
					break
				}
				case "ollamaModels": {
					setDynamicProviderModels((previous) => ({ ...previous, ollama: message.ollamaModels ?? {} }))
					break
				}
				case "lmStudioModels": {
					setDynamicProviderModels((previous) => ({ ...previous, lmstudio: message.lmStudioModels ?? {} }))
					break
				}
				case "vsCodeLmModels": {
					const models = Object.fromEntries(
						(message.vsCodeLmModels ?? []).map((model) => {
							const modelId = model.id ?? `${model.vendor ?? ""}/${model.family ?? ""}`
							return [modelId, { displayName: modelId, contextWindow: 0, supportsPromptCache: false }]
						}),
					)
					setDynamicProviderModels((previous) => ({ ...previous, "vscode-lm": models }))
					break
				}
				case "marketplaceData": {
					if (message.marketplaceItems !== undefined) {
						setMarketplaceItems(message.marketplaceItems)
					}
					if (message.marketplaceInstalledMetadata !== undefined) {
						setMarketplaceInstalledMetadata(message.marketplaceInstalledMetadata)
					}
					break
				}
			}
		},
		[setListApiConfigMeta, transcriptTaskInstance],
	)

	useEffect(() => {
		window.addEventListener("message", handleMessage)
		return () => {
			window.removeEventListener("message", handleMessage)
		}
	}, [handleMessage])

	useEffect(() => {
		vscode.postMessage({ type: "webviewDidLaunch" })
	}, [])

	// Watch for authentication state changes and refresh Roo models
	useEffect(() => {
		const currentAuth = state.cloudIsAuthenticated ?? false
		const currentProvider = state.apiConfiguration?.apiProvider
		if (!prevCloudIsAuthenticated && currentAuth && currentProvider === "roo") {
			// User just authenticated and Roo is the active provider - refresh Roo models
			vscode.postMessage({ type: "requestRooModels" })
		}
		setPrevCloudIsAuthenticated(currentAuth)
	}, [state.cloudIsAuthenticated, prevCloudIsAuthenticated, state.apiConfiguration?.apiProvider])

	const requestTranscriptPage = useCallback(
		(direction: "forward" | "backward", anchorIndex?: number, messageTs?: number) => {
			const taskInstance = transcriptTaskInstanceRef.current
			if (!taskInstance || activeTranscriptRequestRef.current) return
			const requestId = `${taskInstance.instanceId}:${++transcriptRequestSequenceRef.current}`
			activeTranscriptRequestRef.current = { requestId, ...taskInstance }
			vscode.postMessage({
				type: "requestTranscriptPage",
				pageDirection: direction,
				pageRequestId: requestId,
				pageStartIndex: anchorIndex,
				messageTs,
			})
		},
		[],
	)

	const messageSlice = useMemo<ExtensionMessageSlice>(
		() => ({
			clineMessages,
			requestTranscriptPage,
			transcriptWindowStartIndex: transcriptWindowRef.current.startIndex,
			transcriptHasPreviousPage: transcriptWindowRef.current.hasPrevious,
			transcriptHasNextPage: transcriptWindowRef.current.hasNext,
			transcriptTaskInstance,
			parallelSessionMessages,
			// Projector keeps the host omittedHint as a count; live/fallback
			// snapshots stay continuous (omitMiddle=false).
			clineMessagesTombstoned: boundTranscriptProjector.tombstonedCount,
			userMessageRail,
			transcriptLength,
		}),
		[
			clineMessages,
			parallelSessionMessages,
			userMessageRail,
			transcriptLength,
			requestTranscriptPage,
			transcriptTaskInstance,
		],
	)

	const contextValue = useMemo<ExtensionSettingsContextType>(
		() => ({
			...state,
			reasoningBlockCollapsed: state.reasoningBlockCollapsed ?? false,
			didHydrateState,
			showWelcome,
			theme,
			mcpServers,
			mcpMarketplaceCatalog, // kilocode_change
			currentCheckpoint,
			filePaths,
			openedTabs,
			// kilocode_change start
			globalRules,
			localRules,
			globalWorkflows,
			localWorkflows,
			// kilocode_change end
			commands,
			soundVolume: state.soundVolume,
			ttsSpeed: state.ttsSpeed,
			fuzzyMatchThreshold: state.fuzzyMatchThreshold,
			writeDelayMs: state.writeDelayMs,
			screenshotQuality: state.screenshotQuality,
			routerModels: extensionRouterModels,
			dynamicProviderModels,
			cloudIsAuthenticated: state.cloudIsAuthenticated ?? false,
			cloudOrganizations: state.cloudOrganizations ?? [],
			organizationSettingsVersion: state.organizationSettingsVersion ?? -1,
			marketplaceItems,
			marketplaceInstalledMetadata,
			profileThresholds: state.profileThresholds ?? {},
			alwaysAllowFollowupQuestions,
			followupAutoApproveTimeoutMs,
			remoteControlEnabled: state.remoteControlEnabled ?? false,
			taskSyncEnabled: state.taskSyncEnabled,
			featureRoomoteControlEnabled: state.featureRoomoteControlEnabled ?? false,
			setExperimentEnabled: (id, enabled) =>
				setState((prevState) => ({ ...prevState, experiments: { ...prevState.experiments, [id]: enabled } })),
			setApiConfiguration,
			setCustomInstructions: (value) => setState((prevState) => ({ ...prevState, customInstructions: value })),
			setAlwaysAllowReadOnly: (value) => setState((prevState) => ({ ...prevState, alwaysAllowReadOnly: value })),
			setAlwaysAllowReadOnlyOutsideWorkspace: (value) =>
				setState((prevState) => ({ ...prevState, alwaysAllowReadOnlyOutsideWorkspace: value })),
			setAlwaysAllowWrite: (value) => setState((prevState) => ({ ...prevState, alwaysAllowWrite: value })),
			setAlwaysAllowWriteOutsideWorkspace: (value) =>
				setState((prevState) => ({ ...prevState, alwaysAllowWriteOutsideWorkspace: value })),
			setAlwaysAllowDelete: (value) => setState((prevState) => ({ ...prevState, alwaysAllowDelete: value })), // kilocode_change
			setAlwaysAllowExecute: (value) => setState((prevState) => ({ ...prevState, alwaysAllowExecute: value })),
			setAlwaysAllowBrowser: (value) => setState((prevState) => ({ ...prevState, alwaysAllowBrowser: value })),
			setAlwaysAllowMcp: (value) => setState((prevState) => ({ ...prevState, alwaysAllowMcp: value })),
			setAlwaysAllowModeSwitch: (value) =>
				setState((prevState) => ({ ...prevState, alwaysAllowModeSwitch: value })),
			setAlwaysAllowProviderProfileSwitch: (value) =>
				setState((prevState) => ({ ...prevState, alwaysAllowProviderProfileSwitch: value })), // kilocode_change
			setAlwaysAllowSubtasks: (value) => setState((prevState) => ({ ...prevState, alwaysAllowSubtasks: value })),
			setAlwaysAllowFollowupQuestions,
			setFollowupAutoApproveTimeoutMs: (value) =>
				setState((prevState) => ({ ...prevState, followupAutoApproveTimeoutMs: value })),
			setShowAnnouncement: (value) => setState((prevState) => ({ ...prevState, shouldShowAnnouncement: value })),
			setAllowedCommands: (value) => setState((prevState) => ({ ...prevState, allowedCommands: value })),
			setDeniedCommands: (value) => setState((prevState) => ({ ...prevState, deniedCommands: value })),
			setAllowedMaxRequests: (value) => setState((prevState) => ({ ...prevState, allowedMaxRequests: value })),
			setAllowedMaxCost: (value) => setState((prevState) => ({ ...prevState, allowedMaxCost: value })),
			setSoundEnabled: (value) => setState((prevState) => ({ ...prevState, soundEnabled: value })),
			setSoundVolume: (value) => setState((prevState) => ({ ...prevState, soundVolume: value })),
			setTtsEnabled: (value) => setState((prevState) => ({ ...prevState, ttsEnabled: value })),
			setTtsSpeed: (value) => setState((prevState) => ({ ...prevState, ttsSpeed: value })),
			setDiffEnabled: (value) => setState((prevState) => ({ ...prevState, diffEnabled: value })),
			setEnableCheckpoints: (value) => setState((prevState) => ({ ...prevState, enableCheckpoints: value })),
			setTaskProgressFileEnabled: (value) =>
				setState((prevState) => ({ ...prevState, taskProgressFileEnabled: value })), // kilocode_change
			setCheckpointTimeout: (value) => setState((prevState) => ({ ...prevState, checkpointTimeout: value })),
			setBrowserViewportSize: (value: string) =>
				setState((prevState) => ({ ...prevState, browserViewportSize: value })),
			setFuzzyMatchThreshold: (value) => setState((prevState) => ({ ...prevState, fuzzyMatchThreshold: value })),
			setWriteDelayMs: (value) => setState((prevState) => ({ ...prevState, writeDelayMs: value })),
			setScreenshotQuality: (value) => setState((prevState) => ({ ...prevState, screenshotQuality: value })),
			setTerminalOutputLineLimit: (value) =>
				setState((prevState) => ({ ...prevState, terminalOutputLineLimit: value })),
			setTerminalOutputCharacterLimit: (value) =>
				setState((prevState) => ({ ...prevState, terminalOutputCharacterLimit: value })),
			setTerminalCompletedTerminalLimitEnabled: (value) =>
				setState((prevState) => ({ ...prevState, terminalCompletedTerminalLimitEnabled: value })),
			setTerminalCompletedTerminalLimit: (value) =>
				setState((prevState) => ({ ...prevState, terminalCompletedTerminalLimit: value })),
			setTerminalShellIntegrationTimeout: (value) =>
				setState((prevState) => ({ ...prevState, terminalShellIntegrationTimeout: value })),
			setTerminalShellIntegrationDisabled: (value) =>
				setState((prevState) => ({ ...prevState, terminalShellIntegrationDisabled: value })),
			setTerminalZdotdir: (value) => setState((prevState) => ({ ...prevState, terminalZdotdir: value })),
			setMcpEnabled: (value) => setState((prevState) => ({ ...prevState, mcpEnabled: value })),
			setEnableMcpServerCreation: (value) =>
				setState((prevState) => ({ ...prevState, enableMcpServerCreation: value })),
			setRemoteControlEnabled: (value) =>
				setState((prevState) => ({ ...prevState, remoteControlEnabled: value })),
			setTaskSyncEnabled: (value) => setState((prevState) => ({ ...prevState, taskSyncEnabled: value }) as any),
			setFeatureRoomoteControlEnabled: (value) =>
				setState((prevState) => ({ ...prevState, featureRoomoteControlEnabled: value })),
			setCurrentApiConfigName: (value) =>
				setState((prevState) => ({ ...prevState, currentApiConfigName: value })),
			setListApiConfigMeta,
			setMode: (value: Mode) => setState((prevState) => ({ ...prevState, mode: value })),
			setCustomModePrompts: (value) => setState((prevState) => ({ ...prevState, customModePrompts: value })),
			setCustomSupportPrompts: (value) =>
				setState((prevState) => ({ ...prevState, customSupportPrompts: value })),
			setEnhancementApiConfigId: (value) =>
				setState((prevState) => ({ ...prevState, enhancementApiConfigId: value })),
			// kilocode_change start
			markNotificationAsDismissed: (notificationId) => {
				setState((prevState) => {
					return {
						...prevState,
						dismissedNotificationIds: [notificationId, ...(prevState.dismissedNotificationIds || [])],
					}
				})
			},
			setGhostServiceSettings: (value) =>
				setState((prevState) => ({ ...prevState, ghostServiceSettings: value })),
			setCommitMessageApiConfigId: (value) =>
				setState((prevState) => ({ ...prevState, commitMessageApiConfigId: value })),
			setShowAutoApproveMenu: (value) => setState((prevState) => ({ ...prevState, showAutoApproveMenu: value })),
			setShowTaskTimeline: (value) => setState((prevState) => ({ ...prevState, showTaskTimeline: value })),
			setSendMessageOnEnter: (value) => setState((prevState) => ({ ...prevState, sendMessageOnEnter: value })), // kilocode_change
			setHideCostBelowThreshold: (value) =>
				setState((prevState) => ({ ...prevState, hideCostBelowThreshold: value })),
			setHoveringTaskTimeline: (value) =>
				setState((prevState) => ({ ...prevState, hoveringTaskTimeline: value })),
			setShowTimestamps: (value) => setState((prevState) => ({ ...prevState, showTimestamps: value })),
			setShowDiffStats: (value) => setState((prevState) => ({ ...prevState, showDiffStats: value })), // kilocode_change
			setYoloMode: (value) => setState((prevState) => ({ ...prevState, yoloMode: value })), // kilocode_change
			// kilocode_change end
			setAutoApprovalEnabled: (value) => setState((prevState) => ({ ...prevState, autoApprovalEnabled: value })),
			setForceContinueEnabled: (value) =>
				setState((prevState) => ({ ...prevState, forceContinueEnabled: value })),
			setCustomModes: (value) => setState((prevState) => ({ ...prevState, customModes: value })),
			setMaxOpenTabsContext: (value) => setState((prevState) => ({ ...prevState, maxOpenTabsContext: value })),
			setMaxWorkspaceFiles: (value) => setState((prevState) => ({ ...prevState, maxWorkspaceFiles: value })),
			setBrowserToolEnabled: (value) => setState((prevState) => ({ ...prevState, browserToolEnabled: value })),
			setTelemetrySetting: (value) => setState((prevState) => ({ ...prevState, telemetrySetting: value })),
			setShowRooIgnoredFiles: (value) => setState((prevState) => ({ ...prevState, showRooIgnoredFiles: value })),
			setEnableSubfolderRules: (value) =>
				setState((prevState) => ({ ...prevState, enableSubfolderRules: value })),
			setRemoteBrowserEnabled: (value) =>
				setState((prevState) => ({ ...prevState, remoteBrowserEnabled: value })),
			setAwsUsePromptCache: (value) => setState((prevState) => ({ ...prevState, awsUsePromptCache: value })),
			setMaxReadFileLine: (value) => setState((prevState) => ({ ...prevState, maxReadFileLine: value })),
			setMaxImageFileSize: (value) => setState((prevState) => ({ ...prevState, maxImageFileSize: value })),
			setMaxTotalImageSize: (value) => setState((prevState) => ({ ...prevState, maxTotalImageSize: value })),
			setPinnedApiConfigs: (value) => setState((prevState) => ({ ...prevState, pinnedApiConfigs: value })),
			setTerminalCompressProgressBar: (value) =>
				setState((prevState) => ({ ...prevState, terminalCompressProgressBar: value })),
			togglePinnedApiConfig: (configId) =>
				setState((prevState) => {
					const currentPinned = prevState.pinnedApiConfigs || {}
					const newPinned = {
						...currentPinned,
						[configId]: !currentPinned[configId],
					}

					// If the config is now unpinned, remove it from the object
					if (!newPinned[configId]) {
						delete newPinned[configId]
					}

					return { ...prevState, pinnedApiConfigs: newPinned }
				}),
			setHistoryPreviewCollapsed: (value) =>
				setState((prevState) => ({ ...prevState, historyPreviewCollapsed: value })),
			setReasoningBlockCollapsed: (value) =>
				setState((prevState) => ({ ...prevState, reasoningBlockCollapsed: value })),
			enterBehavior: state.enterBehavior ?? "send",
			setEnterBehavior: (value) => setState((prevState) => ({ ...prevState, enterBehavior: value })),
			setHasOpenedModeSelector: (value) =>
				setState((prevState) => ({ ...prevState, hasOpenedModeSelector: value })),
			hasCompletedOnboarding: state.hasCompletedOnboarding, // kilocode_change
			setHasCompletedOnboarding: (value) =>
				setState((prevState) => ({ ...prevState, hasCompletedOnboarding: value })), // kilocode_change
			setAutoCondenseContext: (value) => setState((prevState) => ({ ...prevState, autoCondenseContext: value })),
			setAutoCondenseContextPercent: (value) =>
				setState((prevState) => ({ ...prevState, autoCondenseContextPercent: value })),
			setCondensingApiConfigId: (value) =>
				setState((prevState) => ({ ...prevState, condensingApiConfigId: value })),
			setCustomCondensingPrompt: (value) =>
				setState((prevState) => ({ ...prevState, customCondensingPrompt: value })),
			setYoloGatekeeperApiConfigId: (value) =>
				setState((prevState) => ({ ...prevState, yoloGatekeeperApiConfigId: value })), // kilocode_change: AI gatekeeper for YOLO mode
			setProfileThresholds: (value) => setState((prevState) => ({ ...prevState, profileThresholds: value })),
			// kilocode_change start
			setSystemNotificationsEnabled: (value) =>
				setState((prevState) => ({ ...prevState, systemNotificationsEnabled: value })),
			dismissedNotificationIds: state.dismissedNotificationIds || [], // kilocode_change
			// kilocode_change end
			includeDiagnosticMessages: state.includeDiagnosticMessages,
			setIncludeDiagnosticMessages: (value) => {
				setState((prevState) => ({ ...prevState, includeDiagnosticMessages: value }))
			},
			maxDiagnosticMessages: state.maxDiagnosticMessages,
			setMaxDiagnosticMessages: (value) => {
				setState((prevState) => ({ ...prevState, maxDiagnosticMessages: value }))
			},
			// kilocode_change start - Auto-purge setters
			setAutoPurgeEnabled: (value) => setState((prevState) => ({ ...prevState, autoPurgeEnabled: value })),
			setAutoPurgeDefaultRetentionDays: (value) =>
				setState((prevState) => ({ ...prevState, autoPurgeDefaultRetentionDays: value })),
			setAutoPurgeFavoritedTaskRetentionDays: (value) =>
				setState((prevState) => ({ ...prevState, autoPurgeFavoritedTaskRetentionDays: value })),
			setAutoPurgeCompletedTaskRetentionDays: (value) =>
				setState((prevState) => ({ ...prevState, autoPurgeCompletedTaskRetentionDays: value })),
			setAutoPurgeIncompleteTaskRetentionDays: (value) =>
				setState((prevState) => ({ ...prevState, autoPurgeIncompleteTaskRetentionDays: value })),
			setAutoPurgeLastRunTimestamp: (value) =>
				setState((prevState) => ({ ...prevState, autoPurgeLastRunTimestamp: value })),
			// kilocode_change end
			includeTaskHistoryInEnhance,
			setIncludeTaskHistoryInEnhance,
			includeCurrentTime,
			setIncludeCurrentTime,
			includeCurrentCost,
			setIncludeCurrentCost,
		}),
		[
			state,
			didHydrateState,
			showWelcome,
			theme,
			mcpServers,
			mcpMarketplaceCatalog,
			currentCheckpoint,
			filePaths,
			openedTabs,
			globalRules,
			localRules,
			globalWorkflows,
			localWorkflows,
			commands,
			extensionRouterModels,
			dynamicProviderModels,
			marketplaceItems,
			marketplaceInstalledMetadata,
			alwaysAllowFollowupQuestions,
			followupAutoApproveTimeoutMs,
			includeTaskHistoryInEnhance,
			includeCurrentTime,
			includeCurrentCost,
			setApiConfiguration,
			setListApiConfigMeta,
		],
	)

	return (
		<ExtensionStateContext.Provider value={contextValue}>
			<ExtensionMessageSliceContext.Provider value={messageSlice}>
				{children}
			</ExtensionMessageSliceContext.Provider>
		</ExtensionStateContext.Provider>
	)
}

export const useExtensionSettings = () => {
	const context = useContext(ExtensionStateContext)

	if (context === undefined) {
		throw new Error("useExtensionSettings must be used within an ExtensionStateContextProvider")
	}

	return context
}

export const useExtensionMessages = () => {
	const context = useContext(ExtensionMessageSliceContext)

	if (context === undefined) {
		throw new Error("useExtensionMessages must be used within an ExtensionStateContextProvider")
	}

	return context
}

export const useExtensionState = (): ExtensionStateContextType => {
	const settings = useContext(ExtensionStateContext)
	const messages = useContext(ExtensionMessageSliceContext)

	if (settings === undefined || messages === undefined) {
		throw new Error("useExtensionState must be used within an ExtensionStateContextProvider")
	}

	return useMemo(
		() => ({
			...settings,
			clineMessages: messages.clineMessages,
			requestTranscriptPage: messages.requestTranscriptPage,
			transcriptWindowStartIndex: messages.transcriptWindowStartIndex,
			transcriptHasPreviousPage: messages.transcriptHasPreviousPage,
			transcriptHasNextPage: messages.transcriptHasNextPage,
			transcriptTaskInstance: messages.transcriptTaskInstance,
			parallelSessionMessages: messages.parallelSessionMessages,
			// kilocode_change: bounded transcript diagnostics
			clineMessagesTombstoned: messages.clineMessagesTombstoned,
			userMessageRail: messages.userMessageRail,
			transcriptLength: messages.transcriptLength,
		}),
		[settings, messages],
	)
}
