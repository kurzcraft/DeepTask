import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react"
import { useDeepCompareEffect, useEvent } from "react-use"
import debounce from "debounce"
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso"
import removeMd from "remove-markdown"
import { VSCodeButton as Button } from "@vscode/webview-ui-toolkit/react" // kilocode_change: do not use rounded Roo buttons
import useSound from "use-sound"
import { LRUCache } from "lru-cache"
import { Trans } from "react-i18next"

import { useDebounceEffect } from "@src/utils/useDebounceEffect"
import { appendImages } from "@src/utils/imageUtils"

import type {
	ClineAsk,
	ClineApiReqInfo,
	ClineSayTool,
	ClineMessage,
	CommandExecutionStatus,
	ExtensionMessage,
	AudioType,
} from "@roo-code/types"
import { commandExecutionStatusSchema } from "@roo-code/types"

import { findLast } from "@roo/array"
import { SuggestionItem } from "@roo-code/types"
import { combineApiRequests } from "@roo/combineApiRequests"
import { foldCommandsForDisplay } from "@roo/combineCommandSequences"
import { getApiMetricsIncremental, type TokenUsageIncrementalCache } from "@roo/getApiMetrics"
import { filterVisibleMessagesIncremental } from "./visibleMessages"
import { getAllModes } from "@roo/modes"
import { ProfileValidator } from "@roo/ProfileValidator"
import { getPreferredTodos } from "@roo/todo"

import { safeJsonParse } from "@roo/core"

import { vscode } from "@src/utils/vscode"
import { readChatDraft, writeChatDraft } from "./chatDraft"
import { useAppTranslation } from "@src/i18n/TranslationContext"
import { useExtensionState } from "@src/context/ExtensionStateContext"
import { useSelectedModel } from "@src/components/ui/hooks/useSelectedModel"
// import RooHero from "@src/components/welcome/RooHero" // kilocode_change: unused
// import RooTips from "@src/components/welcome/RooTips" // kilocode_change: unused
import { StandardTooltip } from "@src/components/ui"

// import VersionIndicator from "../common/VersionIndicator" // kilocode_change: unused
// kilocode_change: commercial organization selector removed from Deeptask.
// import { useTaskSearch } from "../history/useTaskSearch" // kilocode_change: unused
// import { CloudUpsellDialog } from "@src/components/cloud/CloudUpsellDialog" // kilocode_change: unused

import TelemetryBanner from "../common/TelemetryBanner"
import { GitHubStarButton } from "../common/GitHubStarButton" // kilocode_change
import HistoryPreview from "../history/HistoryPreview"
import Announcement from "./Announcement"
import BrowserActionRow from "./BrowserActionRow"
import BrowserSessionStatusRow from "./BrowserSessionStatusRow"
import ChatRow from "./ChatRow"
import { buildChatRowListMeta, buildPreviousTodosByTs } from "./chatRowListMeta"
import { ChatTextArea } from "./ChatTextArea"
import { ScreenshotAnnotateOverlay } from "./ScreenshotAnnotateOverlay" // kilocode_change
// import TaskHeader from "./TaskHeader"// kilocode_change
import KiloTaskHeader from "../kilocode/KiloTaskHeader" // kilocode_change
import AutoApproveMenu from "./AutoApproveMenu"
import BottomControls from "../kilocode/BottomControls" // kilocode_change
// kilocode_change start: parallel subagents & workspaces
import { ParallelRail } from "../kilocode/parallel/ParallelRail"
import { resolveParallelSelectTarget } from "../kilocode/parallel/resolveParallelSelect"
import { UserMessageRail } from "../kilocode/parallel/UserMessageRail"
import { WorkspaceBar } from "../kilocode/parallel/WorkspaceBar"
// kilocode_change end
import SystemPromptWarning from "./SystemPromptWarning"
// import ProfileViolationWarning from "./ProfileViolationWarning" kilocode_change: unused
import { CheckpointWarning } from "./CheckpointWarning"
import { IdeaSuggestionsBox } from "../kilocode/chat/IdeaSuggestionsBox" // kilocode_change
import { KilocodeNotifications } from "../kilocode/KilocodeNotifications" // kilocode_change
import { ReviewScopeSelector, type ReviewScopeInfo } from "./ReviewScopeSelector" // kilocode_change: Review mode
import { buildDocLink } from "@/utils/docLinks"
// import DismissibleUpsell from "../common/DismissibleUpsell" // kilocode_change: unused
// import { useCloudUpsell } from "@src/hooks/useCloudUpsell" // kilocode_change: unused
// import { Cloud } from "lucide-react" // kilocode_change: unused

export interface ChatViewProps {
	isHidden: boolean
	showAnnouncement: boolean
	hideAnnouncement: () => void
}

export interface ChatViewRef {
	acceptInput: () => void
	focusInput: () => void // kilocode_change
}

export const MAX_IMAGES_PER_MESSAGE = 20 // This is the Anthropic limit.

// kilocode_change start
// Control watchdog dead-letter grace: after the user clicks a primary action
// (e.g. forced continue), the host should broadcast a fresh ask or resume
// streaming within this window; if nothing changes we force fallback controls.
export const DEAD_LETTER_GRACE_MS = 4000

function getApiReqCancelReason(message: ClineMessage | undefined): ClineApiReqInfo["cancelReason"] {
	if (message?.type !== "say" || message.say !== "api_req_started" || message.text == null) {
		return undefined
	}
	return safeJsonParse<ClineApiReqInfo>(message.text)?.cancelReason
}

// Auto-retry is the primary recovery path while the task loop is alive.
// Resume is only a fallback after the loop has already stopped on a cancelled
// or delayed API row (grey-X / countdown freeze with no resume_task ask).
function isSettledApiInterrupt(message: ClineMessage | undefined, isActivelyRunning?: boolean): boolean {
	if (!message || isActivelyRunning === true) {
		return false
	}
	// Cancelled streams often keep partial:true on the last api_req_started.
	// That leftover partial must still light Resume once the loop is idle.
	if (getApiReqCancelReason(message) !== undefined) {
		return true
	}
	if (message.partial === true) {
		return false
	}
	return message.say === "api_req_retry_delayed" || message.say === "api_req_rate_limit_wait"
}

function hasCancelledApiRequest(messages: ClineMessage[]): boolean {
	return getApiReqCancelReason(findLast(messages, (message) => message.say === "api_req_started")) !== undefined
}

function hasApiStartedAfterLastCommandAsk(messages: ClineMessage[]): boolean {
	const lastApiReqStarted = findLast(messages, (message) => message.say === "api_req_started")
	if (!lastApiReqStarted) {
		return false
	}
	const lastCommandAsk = findLast(messages, (message) => message.ask === "command")
	return lastCommandAsk !== undefined && lastApiReqStarted.ts > lastCommandAsk.ts
}

function apiReqStartedHasError(message: ClineMessage | undefined): boolean {
	if (message?.say !== "api_req_started" || !message.text) {
		return false
	}
	try {
		const info = JSON.parse(message.text) as { error?: unknown }
		return Boolean(info.error)
	} catch {
		return false
	}
}

function _shouldUnlockApiConfig(clineAsk: string | undefined, messages: ClineMessage[]): boolean {
	if (clineAsk === "api_req_failed") {
		return true
	}
	const last = messages.at(-1)
	if (!last) {
		return false
	}
	return (
		last.ask === "api_req_failed" ||
		last.say === "api_req_retry_delayed" ||
		last.say === "api_req_rate_limit_wait" ||
		last.say === "error" ||
		apiReqStartedHasError(last)
	)
}
// kilocode_change end

const platform = navigator.platform.toUpperCase()
const isMac = platform.includes("MAC")
const isLinux = platform.includes("LINUX")

// kilocode_change start: Deeptask home logo component
const KiloLogo = () => {
	const iconsBaseUri = (window as any).ICONS_BASE_URI || ""
	const isLightTheme =
		document.body.classList.contains("vscode-light") ||
		document.body.classList.contains("vscode-high-contrast-light")
	const iconFile = isLightTheme ? "kilo-light.svg" : "kilo-dark.svg"
	return (
		<div className="flex items-center justify-center" style={{ width: "56px", height: "56px", margin: "0 auto" }}>
			<img
				src={`${iconsBaseUri}/${iconFile}`}
				alt="Deeptask"
				className="w-full h-full object-contain"
				style={{ opacity: 0.85 }}
			/>
		</div>
	)
}
// kilocode_change end

const ChatViewComponent: React.ForwardRefRenderFunction<ChatViewRef, ChatViewProps> = (
	{ isHidden, showAnnouncement, hideAnnouncement },
	ref,
) => {
	const isMountedRef = useRef(true)

	const [audioBaseUri] = useState(() => {
		const w = window as any
		return w.AUDIO_BASE_URI || ""
	})

	const { t } = useAppTranslation()
	const modeShortcutText = `${isMac ? "⌘" : "Ctrl"} + . ${t("chat:forNextMode")}, ${isMac ? "⌘" : "Ctrl"} + Shift + . ${t("chat:forPreviousMode")}`

	const {
		clineMessages: messages,
		requestTranscriptPage,
		transcriptWindowStartIndex,
		transcriptHasPreviousPage,
		transcriptHasNextPage,
		userMessageRail, // kilocode_change: full-history light index
		transcriptLength, // kilocode_change: stored length for rail placement
		taskMessage, // kilocode_change: leading prompt, independent of the page window
		currentTaskItem,
		transcriptTaskInstance,
		currentTaskTodos,
		taskHistoryFullLength, // kilocode_change
		taskHistoryVersion, // kilocode_change
		apiConfiguration,
		organizationAllowList,
		mode,
		setMode,
		showAutoApproveMenu, // kilocode_change
		enableCheckpoints, // kilocode_change
		customModes,
		telemetrySetting,
		hasSystemPromptOverride,
		historyPreviewCollapsed, // kilocode_change
		soundEnabled,
		soundVolume,
		// cloudIsAuthenticated, // kilocode_change
		sendMessageOnEnter, // kilocode_change
		isBrowserSessionActive,
		// kilocode_change: focused loop liveness from the host. Historical
		// answered-ask transcripts share the dispatch-wait shape and must not
		// keep force-continue/cancel after a conversation switch.
		isActivelyRunning,
		parallelActiveConversationId,
	} = useExtensionState()

	const messagesRef = useRef(messages)
	// kilocode_change: reject accidental duplicate submits before host state can round-trip.
	const lastSubmittedMessageRef = useRef<{ signature: string; timestamp: number }>()

	// kilocode_change start
	// Dead-letter control watchdog refs/state (declared early so click
	// handlers below can arm it; resolution logic lives near the render
	// derivation where hasVisibleControl is computed).
	const deadLetterArmedAtRef = useRef<number | undefined>(undefined)
	const deadLetterLastMsgTsRef = useRef<number | undefined>(undefined)
	const deadLetterArmedAskTsRef = useRef<number | undefined>(undefined)
	const deadLetterCancelArmedRef = useRef(false)
	// kilocode_change: refs alone do not schedule an effect on repeated clicks.
	const [deadLetterGeneration, setDeadLetterGeneration] = useState(0)
	const [deadLetterForceControls, setDeadLetterForceControls] = useState(false)
	// kilocode_change: mirror force-controls in a ref so the arm callback can
	// read the current verdict without re-subscribing handlers.
	const deadLetterForceControlsRef = useRef(false)
	useEffect(() => {
		deadLetterForceControlsRef.current = deadLetterForceControls
	}, [deadLetterForceControls])
	const armDeadLetterWatchdog = useCallback((fromCancel = false) => {
		deadLetterArmedAtRef.current = Date.now()
		const latest = messagesRef.current.at(-1)
		deadLetterLastMsgTsRef.current = latest?.ts
		deadLetterArmedAskTsRef.current = latest?.type === "ask" ? latest.ts : undefined
		deadLetterCancelArmedRef.current = fromCancel
		setDeadLetterGeneration((generation) => generation + 1)
		// kilocode_change: a repeated cancel while a previous cancel is already
		// stuck must NOT clear the already-forced fallback row — that made the
		// row blink away and left a dead UI. Only a fresh non-cancel arm resets.
		if (!(fromCancel && deadLetterForceControlsRef.current)) {
			setDeadLetterForceControls(false)
		}
	}, [])
	// kilocode_change end

	const [optimisticHomeTask, setOptimisticHomeTask] = useState<ClineMessage | undefined>(undefined)

	useEffect(() => {
		messagesRef.current = messages
		if (messages.length > 0) {
			setOptimisticHomeTask(undefined)
		}
	}, [messages])

	// kilocode_change: the host publishes the leading say:"task" independently of
	// the bounded page window. messages.at(0) is only a fallback for the first
	// screen that still contains that row, never a mid-history page header.
	const task = useMemo(() => {
		const historyTitle = currentTaskItem?.task?.trim()
		const hostTitle =
			taskMessage?.type === "say" && (taskMessage.say === "task" || taskMessage.say === "text")
				? taskMessage
				: undefined
		// Recycle/switch can leave another conversation's taskMessage. Only
		// keep the host title when it matches the focused history item.
		if (hostTitle && (!historyTitle || hostTitle.text?.trim() === historyTitle)) {
			return hostTitle
		}
		const first = messages.at(0)
		// Compact head+tail still keeps say:"task" at the window head even when
		// the computed startIndex is not 0. Only refuse a non-task first row.
		if (first?.type === "say" && first.say === "task") {
			return first
		}
		const windowStart = transcriptWindowStartIndex ?? 0
		if (first?.type === "say" && first.say === "text" && windowStart === 0) {
			return first
		}
		if (!first) {
			if (!historyTitle) return optimisticHomeTask
			return {
				ts: currentTaskItem?.ts ?? -1,
				type: "say" as const,
				say: "task" as const,
				text: historyTitle,
			}
		}
		return {
			ts: first.ts ?? currentTaskItem?.ts ?? -1,
			type: "say" as const,
			say: "task" as const,
			text: historyTitle || first.text || "",
		}
	}, [
		taskMessage,
		messages,
		optimisticHomeTask,
		transcriptWindowStartIndex,
		currentTaskItem?.task,
		currentTaskItem?.ts,
	])

	// kilocode_change start
	// Initialize expanded state based on the persisted setting (default to expanded if undefined)
	const [isExpanded, setIsExpanded] = useState(
		historyPreviewCollapsed === undefined ? true : !historyPreviewCollapsed,
	)

	const toggleExpanded = useCallback(() => {
		const newState = !isExpanded
		setIsExpanded(newState)
		// Send message to extension to persist the new collapsed state
		vscode.postMessage({ type: "setHistoryPreviewCollapsed", bool: !newState })
	}, [isExpanded])
	// kilocode_change end

	const latestTodos = useMemo(() => {
		// Bound EXTRA/task projection is authoritative. Historical updateTodoList
		// messages are only a fallback when no bound native list has been published.
		return getPreferredTodos(currentTaskTodos, messages)
	}, [messages, currentTaskTodos])

	// kilocode_change: the host message history is the only rendered source of truth.
	// Edited resends must not create a temporary local row because the rewind can make
	// the pre-edit text look like a queued message before the accepted replacement arrives.
	// Combine the original transcript so no-op folds can reuse it. The leading
	// task say is rendered by the task header and skipped in visibleMessages.
	// Folding concatenates already-truncated 8k command_output/MCP chunks with no
	// cap; re-project after the fold so the cache holds the capped objects.
	const commandFoldInputRef = useRef<ClineMessage[]>([])
	const commandFoldOutputRef = useRef<ClineMessage[]>([])
	const visibleInputRef = useRef<ClineMessage[]>([])
	const visibleOutputRef = useRef<ClineMessage[]>([])
	const apiMetricsCacheRef = useRef<TokenUsageIncrementalCache | undefined>(undefined)
	const modifiedMessages = useMemo(() => {
		const folded = foldCommandsForDisplay(messages, commandFoldInputRef.current, commandFoldOutputRef.current)
		commandFoldInputRef.current = messages
		commandFoldOutputRef.current = folded
		return combineApiRequests(folded)
	}, [messages])

	// Has to be after api_req_finished are all reduced into api_req_started messages.
	// Streaming ticks keep prefix object identity, so freeze historical totals
	// and only rescan the replaced/appended tail.
	const apiMetrics = useMemo(() => {
		const next = getApiMetricsIncremental(modifiedMessages, apiMetricsCacheRef.current)
		apiMetricsCacheRef.current = next
		return next.usage
	}, [modifiedMessages])

	const [inputValue, setInputValue] = useState(() => readChatDraft(parallelActiveConversationId))
	const inputValueRef = useRef(inputValue)
	const conversationIdRef = useRef<string | undefined>(parallelActiveConversationId)
	const skipDraftWriteRef = useRef(false)
	const textAreaRef = useRef<HTMLTextAreaElement>(null)
	const [sendingDisabled, setSendingDisabled] = useState(false)
	const [selectedImages, setSelectedImages] = useState<string[]>([])
	// kilocode_change: draft-preservation ref for conversation switches (newChat)
	const selectedImagesRef = useRef(selectedImages)

	// We need to hold on to the ask because useEffect > lastMessage will always
	// let us know when an ask comes in and handle it, but by the time
	// handleMessage is called, the last message might not be the ask anymore
	// (it could be a say that followed).
	const [clineAsk, setClineAsk] = useState<ClineAsk | undefined>(undefined)
	const [enableButtons, setEnableButtons] = useState<boolean>(false)
	const [primaryButtonText, setPrimaryButtonText] = useState<string | undefined>(undefined)
	const [secondaryButtonText, setSecondaryButtonText] = useState<string | undefined>(undefined)
	const [didClickCancel, setDidClickCancel] = useState(false)
	// Survives dropping didClickCancel. After settle, leftover partial text
	// must still restore Resume/Terminate instead of wiping back to Cancel.
	const cancelSettledThisConversationRef = useRef(false)
	const virtuosoRef = useRef<VirtuosoHandle>(null)
	const [expandedRows, setExpandedRows] = useState<Record<number, boolean>>({})
	const prevExpandedRowsRef = useRef<Record<number, boolean>>()
	const scrollContainerRef = useRef<HTMLDivElement>(null)
	// kilocode_change start: preserve explicit user scroll intent during streaming output
	const chatScrollerRef = useRef<HTMLElement | null>(null)
	const stickyFollowRef = useRef<boolean>(true)
	const followOutputFrameRef = useRef<number>()
	const lastTouchYRef = useRef<number>()
	const pinnedJumpTsRef = useRef<number | null>(null)
	const pinAlignRef = useRef<"start" | "center" | "end">("center")
	const isAtBottomRef = useRef(false)
	const wantLiveTailRef = useRef(false)
	// kilocode_change end
	const [showScrollToBottom, setShowScrollToBottom] = useState(false)
	const [isAtBottom, setIsAtBottom] = useState(false)
	const lastTtsRef = useRef<string>("")
	const [wasStreaming, setWasStreaming] = useState<boolean>(false)
	const [checkpointWarning, setCheckpointWarning] = useState<
		{ type: "WAIT_TIMEOUT" | "INIT_TIMEOUT"; timeout: number } | undefined
	>(undefined)
	const [isCondensing, setIsCondensing] = useState<boolean>(false)
	const [showAnnouncementModal, setShowAnnouncementModal] = useState(false)
	const [screenshotAnnotateImage, setScreenshotAnnotateImage] = useState<string | null>(null) // kilocode_change
	const everVisibleMessagesTsRef = useRef<LRUCache<number, boolean>>(
		new LRUCache({
			max: 100,
			ttl: 1000 * 60 * 5,
		}),
	)
	const autoApproveTimeoutRef = useRef<NodeJS.Timeout | null>(null)
	const userRespondedRef = useRef<boolean>(false)
	// kilocode_change start
	// Keep live shell IDs in both a ref (sync checks) and state (re-render isStreaming /
	// button visibility when start/exit events arrive).
	const activeCommandExecutionIdsRef = useRef<Set<string>>(new Set())
	// Shell exit can precede the final drained output. Tombstones prevent late output
	// from resurrecting Continue/Terminate controls for an already settled command.
	const settledCommandExecutionIdsRef = useRef<Set<string>>(new Set())
	const [activeCommandCount, setActiveCommandCount] = useState(0)
	// A task has at most one terminal command in flight. This task-level barrier handles
	// providers that deliver an exit event with a different/missing execution ID, then
	// replay a stale started/output event after the shell has already exited.
	const commandExitBarrierRef = useRef(false)
	// Same-frame focusTask replay can arrive before React commits the new
	// currentTaskItem. Stash those events and drain them after the task-switch
	// reset; otherwise the first switch looks frozen and only the second works.
	const pendingLiveCommandEventsRef = useRef<CommandExecutionStatus[]>([])
	const currentTaskItemIdRef = useRef(currentTaskItem?.id)
	currentTaskItemIdRef.current = currentTaskItem?.id
	const focusedTaskTargetId = useCallback(
		() => currentTaskItemIdRef.current ?? conversationIdRef.current ?? parallelActiveConversationId,
		[parallelActiveConversationId],
	)
	const applyCommandExecutionStatus = useCallback(
		(event: CommandExecutionStatus) => {
			const { executionId, status } = event
			if (status === "started") {
				if (settledCommandExecutionIdsRef.current.has(executionId)) {
					return
				}
				commandExitBarrierRef.current = false
				activeCommandExecutionIdsRef.current.add(executionId)
				setActiveCommandCount(activeCommandExecutionIdsRef.current.size)
				setSendingDisabled(false)
				const latest = messagesRef.current
				const lastCommandAsk = findLast(latest, (message) => message.ask === "command")
				if (lastCommandAsk && !hasApiStartedAfterLastCommandAsk(latest)) {
					setClineAsk("command")
					setEnableButtons(true)
					setPrimaryButtonText(t("chat:proceedWhileRunning.title"))
					setSecondaryButtonText(undefined)
				}
				return
			}
			if (status === "output") {
				if (commandExitBarrierRef.current || settledCommandExecutionIdsRef.current.has(executionId)) {
					return
				}
				activeCommandExecutionIdsRef.current.add(executionId)
				setActiveCommandCount(activeCommandExecutionIdsRef.current.size)
				setSendingDisabled(false)
				return
			}
			commandExitBarrierRef.current = true
			settledCommandExecutionIdsRef.current.add(executionId)
			activeCommandExecutionIdsRef.current.clear()
			setActiveCommandCount(0)
			setClineAsk(undefined)
			setEnableButtons(false)
			setPrimaryButtonText(undefined)
			setSecondaryButtonText(undefined)
		},
		[t],
	)
	const stashCommandExecutionStatus = (event: CommandExecutionStatus) => {
		const pending = pendingLiveCommandEventsRef.current
		// Match by executionId only. Host exit/fallback/timeout can omit taskId
		// while the queued started/output still carries the focused conversation;
		// requiring both keys left the started event queued, and drain revived it.
		for (let i = pending.length - 1; i >= 0; i--) {
			if (pending[i].executionId === event.executionId) {
				pending.splice(i, 1)
			}
		}
		if (event.status === "exited" || event.status === "fallback" || event.status === "timeout") {
			settledCommandExecutionIdsRef.current.add(event.executionId)
			return
		}
		pending.push(event)
		if (pending.length > 32) {
			pending.splice(0, pending.length - 32)
		}
	}
	const drainPendingLiveCommandsForFocusedTask = useCallback(() => {
		const focusedId = currentTaskItemIdRef.current
		if (!focusedId) {
			return
		}
		const pending = pendingLiveCommandEventsRef.current
		for (const event of pending) {
			if (event.taskId === focusedId) {
				applyCommandExecutionStatus(event)
			}
		}
		// Consume only after a real transcript is resident. An identity-changing
		// empty snapshot can still clear live IDs; the next full snapshot must
		// be able to drain the same started/output event.
		if (messagesRef.current.length > 0) {
			pendingLiveCommandEventsRef.current = pending.filter((event) => event.taskId !== focusedId)
		}
	}, [applyCommandExecutionStatus])
	// kilocode_change end
	const currentAskTsRef = useRef<number | undefined>(undefined) // kilocode_change
	const [currentFollowUpTs, setCurrentFollowUpTs] = useState<number | null>(null)
	// kilocode_change: keep map for `taskWithAggregatedCosts` updates (even if not currently displayed)
	const [_aggregatedCostsMap, setAggregatedCostsMap] = useState<
		Map<
			string,
			{
				totalCost: number
				ownCost: number
				childrenCost: number
			}
		>
	>(new Map())

	// kilocode_change start: Review mode state
	const [showReviewScopeSelector, setShowReviewScopeSelector] = useState(false)
	const [reviewScopeInfo, setReviewScopeInfo] = useState<ReviewScopeInfo | null>(null)
	// kilocode_change end: Review mode state

	const clineAskRef = useRef(clineAsk)
	useEffect(() => {
		clineAskRef.current = clineAsk
	}, [clineAsk])

	// kilocode_change start: unused
	// const {
	// 	isOpen: isUpsellOpen,
	// 	openUpsell,
	// 	closeUpsell,
	// 	handleConnect,
	// } = useCloudUpsell({
	// 	autoOpenOnAuth: false,
	// })
	// kilocode_change end

	// Recycle remount restores via readChatDraft() (global fallback).
	// Conversation switches load that id's own draft so an empty sibling
	// cannot inherit the previous chat's unsent text.
	useEffect(() => {
		inputValueRef.current = inputValue
		if (skipDraftWriteRef.current) {
			skipDraftWriteRef.current = false
			return
		}
		writeChatDraft(inputValue, conversationIdRef.current)
	}, [inputValue])

	useEffect(() => {
		const nextId = parallelActiveConversationId
		const leavingId = conversationIdRef.current
		if (leavingId === nextId) {
			return
		}
		const leavingText = inputValueRef.current
		if (leavingText) {
			writeChatDraft(leavingText, leavingId)
		}
		const restored = readChatDraft(nextId)
		conversationIdRef.current = nextId
		inputValueRef.current = restored
		skipDraftWriteRef.current = true
		setInputValue(restored)
		writeChatDraft(restored, nextId)
		setSelectedImages([])
		setOptimisticHomeTask(undefined)
	}, [parallelActiveConversationId])

	// kilocode_change: keep the images draft ref in sync for conversation switches
	useEffect(() => {
		selectedImagesRef.current = selectedImages
	}, [selectedImages])

	// Compute whether auto-approval is paused (user is typing in a followup)
	const isFollowUpAutoApprovalPaused = useMemo(() => {
		return !!(inputValue && inputValue.trim().length > 0 && clineAsk === "followup")
	}, [inputValue, clineAsk])

	// Cancel auto-approval timeout when user starts typing
	useEffect(() => {
		// Only send cancel if there's actual input (user is typing)
		// and we have a pending follow-up question
		if (isFollowUpAutoApprovalPaused) {
			vscode.postMessage({ type: "cancelAutoApproval" })
		}
	}, [isFollowUpAutoApprovalPaused])

	useEffect(() => {
		isMountedRef.current = true
		return () => {
			isMountedRef.current = false
		}
	}, [])

	const isProfileDisabled = useMemo(
		() => !!apiConfiguration && !ProfileValidator.isProfileAllowed(apiConfiguration, organizationAllowList),
		[apiConfiguration, organizationAllowList],
	)

	// UI layout depends on the last 2 messages (since it relies on the content
	// of these messages, we are deep comparing) i.e. the button state after
	// hitting button sets enableButtons to false,  and this effect otherwise
	// would have to true again even if messages didn't change.
	const lastMessage = useMemo(() => messages.at(-1), [messages])
	const secondLastMessage = useMemo(() => messages.at(-2), [messages])
	// Host stamps every transcript page with transcriptPageTaskId. Do not infer
	// ownership from lastMessage.ts: a newer page can arrive before currentTaskItem
	// updates, and that sticky stamp permanently hides Cancel after the switch.
	const transcriptPageTaskId = transcriptTaskInstance?.taskId
	const transcriptBelongsToFocusedTask =
		!currentTaskItem?.id || !transcriptPageTaskId || transcriptPageTaskId === currentTaskItem.id

	const volume = typeof soundVolume === "number" ? soundVolume : 0.5
	const [playNotification] = useSound(`${audioBaseUri}/notification.wav`, { volume, soundEnabled })
	const [playCelebration] = useSound(`${audioBaseUri}/celebration.wav`, { volume, soundEnabled })
	const [playProgressLoop] = useSound(`${audioBaseUri}/progress_loop.wav`, { volume, soundEnabled })

	const playSound = useCallback(
		(audioType: AudioType) => {
			if (!soundEnabled) {
				return
			}

			// kilocode_change start
			// Linux Electron webviews can block event-driven WebAudio playback before a
			// user gesture. Route through the extension host's PipeWire/Pulse/ALSA player.
			if (isLinux) {
				vscode.postMessage({ type: "playSound", audioType, value: volume })
				return
			}
			// kilocode_change end

			switch (audioType) {
				case "notification":
					playNotification()
					break
				case "celebration":
					playCelebration()
					break
				case "progress_loop":
					playProgressLoop()
					break
				default:
					console.warn(`Unknown audio type: ${audioType}`)
			}
		},
		[soundEnabled, volume, playNotification, playCelebration, playProgressLoop],
	)

	function playTts(text: string) {
		vscode.postMessage({ type: "playTts", text })
	}

	// kilocode_change start: drop the PREVIOUS task's ask/buttons BEFORE the
	// lastMessage restore effect below runs. React executes effects in
	// definition order within one commit, so this reset-then-restore sequence
	// keeps the newly focused conversation's own controls while never flashing
	// the old conversation's buttons on another conversation's start screen.
	// CRITICAL: this effect MUST stay defined BEFORE the useDeepCompareEffect
	// below. 9.2.5 originally put this reset inside the task-switch effect that
	// is defined AFTER the restore effect — the same commit then ran
	// restore-first/clear-second, wiping freshly restored buttons so
	// Continue/Cancel were permanently missing after entering a conversation.
	// Deps intentionally exclude isHidden: panel hide/show must not clear
	// buttons (the restore effect does not re-run when messages are unchanged).
	useEffect(() => {
		setClineAsk(undefined)
		setEnableButtons(false)
		setPrimaryButtonText(undefined)
		setSecondaryButtonText(undefined)
		setSendingDisabled(false)
		currentAskTsRef.current = undefined
		// kilocode_change: cancellation recovery belongs to this conversation only.
		// Bump generation so a previous chat's watchdog timer cannot paint
		// Force Continue / Proceed on the newly focused conversation.
		deadLetterArmedAtRef.current = undefined
		deadLetterCancelArmedRef.current = false
		deadLetterLastMsgTsRef.current = undefined
		deadLetterArmedAskTsRef.current = undefined
		deadLetterForceControlsRef.current = false
		setDeadLetterForceControls(false)
		setDeadLetterGeneration((generation) => generation + 1)
		setDidClickCancel(false)
		cancelSettledThisConversationRef.current = false
		// kilocode_change: live-command IDs belong to the previous conversation.
		// This effect MUST run before lastMessage restore in the same commit.
		// Leaving the previous shell in the ref made restore paint Continue/
		// Terminate on the newly focused chat (first switch frozen; switching
		// away and back looked fine because the ref was already empty).
		activeCommandExecutionIdsRef.current.clear()
		settledCommandExecutionIdsRef.current.clear()
		commandExitBarrierRef.current = false
		setActiveCommandCount(0)
		// Same-frame focusTask replay was dropped by the stale currentTaskItem
		// guard, then this reset wiped any IDs that did land. Drain after the
		// clear so the first switch restores Continue/Terminate like the second.
		// currentTaskItem.id is part of the switch key: an identity-changing
		// empty snapshot can keep task.ts undefined, so ts alone would skip drain.
		drainPendingLiveCommandsForFocusedTask()
	}, [task?.ts, currentTaskItem?.id, drainPendingLiveCommandsForFocusedTask])
	// kilocode_change end

	useDeepCompareEffect(() => {
		// Drain before interpreting lastMessage so a same-frame focusTask replay
		// is already in the live set when restore decides Continue/Terminate.
		drainPendingLiveCommandsForFocusedTask()
		// Incremental posts omit clineMessages. Rows from the previous chat
		// must not restore Cancel / force-continue onto the newly focused one.
		// if last message is an ask, show user ask UI
		// if user finished a task, then start a new task with a new conversation history since in this moment that the extension is waiting for user response, the user could close the extension and the conversation history would be lost.
		// basically as long as a task is active, the conversation history will be persisted
		if (lastMessage && transcriptBelongsToFocusedTask) {
			switch (lastMessage.type) {
				case "ask":
					// Reset user response flag when a new ask arrives to allow auto-approval
					userRespondedRef.current = false
					currentAskTsRef.current = lastMessage.ts // kilocode_change
					const isPartial = lastMessage.partial === true
					switch (lastMessage.ask) {
						case "api_req_failed":
							playSound("progress_loop")
							setSendingDisabled(true)
							setClineAsk("api_req_failed")
							setEnableButtons(true)
							setPrimaryButtonText(t("chat:retry.title"))
							setSecondaryButtonText(t("chat:startNewTask.title"))
							break
						case "mistake_limit_reached":
							playSound("progress_loop")
							setSendingDisabled(false)
							setClineAsk("mistake_limit_reached")
							setEnableButtons(true)
							setPrimaryButtonText(t("chat:proceedAnyways.title"))
							setSecondaryButtonText(t("chat:startNewTask.title"))
							break
						case "followup":
							setSendingDisabled(isPartial)
							setClineAsk("followup")
							// setting enable buttons to `false` would trigger a focus grab when
							// the text area is enabled which is undesirable.
							// We have no buttons for this tool, so no problem having them "enabled"
							// to workaround this issue.  See #1358.
							setEnableButtons(true)
							setPrimaryButtonText(undefined)
							setSecondaryButtonText(undefined)
							break
						case "tool":
							// kilocode_change start
							// Auto-approved tool asks are already answered by the host.
							// A live loop must keep Cancel only (isStreaming). After
							// pause/cancel the same answered dispatch_subagents row used
							// to wipe every button, so Resume never appeared.
							if (lastMessage.isAnswered) {
								setSendingDisabled(false)
								if (isActivelyRunning === true) {
									setClineAsk(undefined)
									setEnableButtons(false)
									setPrimaryButtonText(undefined)
									setSecondaryButtonText(undefined)
								} else if (hasCancelledApiRequest(messages) || didClickCancel) {
									setClineAsk("resume_task")
									setEnableButtons(true)
									setPrimaryButtonText(t("chat:resumeTask.title"))
									setSecondaryButtonText(t("chat:startNewTask.title"))
									setDidClickCancel(false)
								} else {
									setClineAsk(undefined)
									setEnableButtons(false)
									setPrimaryButtonText(undefined)
									setSecondaryButtonText(undefined)
								}
								break
							}
							// kilocode_change end
							setSendingDisabled(isPartial)
							setClineAsk("tool")
							setEnableButtons(!isPartial)
							const tool = (safeJsonParse<ClineSayTool>(lastMessage.text || "{}") ?? {}) as ClineSayTool
							switch (tool.tool) {
								case "editedExistingFile":
								case "appliedDiff":
								case "newFileCreated":
								case "generateImage":
									setPrimaryButtonText(t("chat:save.title"))
									setSecondaryButtonText(t("chat:reject.title"))
									break
								case "finishTask":
									setPrimaryButtonText(t("chat:completeSubtaskAndReturn"))
									setSecondaryButtonText(undefined)
									break
								case "readFile":
									if (tool.batchFiles && Array.isArray(tool.batchFiles)) {
										setPrimaryButtonText(t("chat:read-batch.approve.title"))
										setSecondaryButtonText(t("chat:read-batch.deny.title"))
									} else {
										setPrimaryButtonText(t("chat:approve.title"))
										setSecondaryButtonText(t("chat:reject.title"))
									}
									break
								default:
									setPrimaryButtonText(t("chat:approve.title"))
									setSecondaryButtonText(t("chat:reject.title"))
									break
							}
							break
						case "browser_action_launch":
							setSendingDisabled(isPartial)
							setClineAsk("browser_action_launch")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("chat:approve.title"))
							setSecondaryButtonText(t("chat:reject.title"))
							break
						case "command":
							// kilocode_change start
							// Live IDs win over an answered command row. Same-frame focusTask
							// replay is drained after this restore; a later answered restore
							// must not wipe Continue/Terminate once those IDs are present.
							// An answered command ask alone is not evidence that a shell is
							// still live — only the live set may keep the controls.
							if (
								activeCommandExecutionIdsRef.current.size > 0 &&
								!hasApiStartedAfterLastCommandAsk(messages)
							) {
								setSendingDisabled(false)
								setClineAsk("command")
								setEnableButtons(true)
								setPrimaryButtonText(t("chat:proceedWhileRunning.title"))
								setSecondaryButtonText(undefined)
								break
							}
							if (lastMessage.isAnswered) {
								setSendingDisabled(false)
								setClineAsk(undefined)
								setEnableButtons(false)
								setPrimaryButtonText(undefined)
								setSecondaryButtonText(undefined)
								break
							}
							// kilocode_change end
							setSendingDisabled(isPartial)
							setClineAsk("command")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("chat:runCommand.title"))
							setSecondaryButtonText(t("chat:reject.title"))
							break
						case "command_output":
							// kilocode_change start
							// A live command wait is Cancel + 强制继续. Historical
							// unanswered command_output after exited must not
							// resurrect either control.
							if (
								activeCommandExecutionIdsRef.current.size > 0 &&
								!hasApiStartedAfterLastCommandAsk(messages)
							) {
								setSendingDisabled(false)
								setClineAsk("command")
								setEnableButtons(true)
								setPrimaryButtonText(t("chat:proceedWhileRunning.title"))
								setSecondaryButtonText(undefined)
							} else {
								setClineAsk(undefined)
								setEnableButtons(false)
								setPrimaryButtonText(undefined)
								setSecondaryButtonText(undefined)
							}
							// kilocode_change end
							break
						case "use_mcp_server":
							setSendingDisabled(isPartial)
							setClineAsk("use_mcp_server")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("chat:approve.title"))
							setSecondaryButtonText(t("chat:reject.title"))
							break
						case "completion_result":
							// Extension waiting for feedback, but we can just present a new task button.
							if (!isPartial) {
								playSound("celebration")
							}
							setSendingDisabled(isPartial)
							setClineAsk("completion_result")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("chat:startNewTask.title"))
							setSecondaryButtonText(undefined)
							break
						case "resume_task":
							// kilocode_change start
							// A live request loop owns this conversation. Historical resume_task
							// rows must not paint Resume/Terminate over Cancel, or a first typed
							// message after pause is answered as resume while the old loop is
							// still aborting. After Cancel, keep Cancel-only until the loop
							// actually stops — do not stack Resume/Terminate on the live row.
							// didClickCancel must not latch this branch after the host
							// omits isActivelyRunning: the render-time liveLoopCancelOnly
							// already hides Resume while streaming/commands are live.
							if (isActivelyRunning === true) {
								setSendingDisabled(true)
								setClineAsk(undefined)
								setEnableButtons(false)
								setPrimaryButtonText(undefined)
								setSecondaryButtonText(undefined)
								break
							}
							// Returning from settings (e.g. after fixing an API key) can leave the
							// same resume_task row as lastMessage. Always re-light Resume even if
							// the row was briefly marked answered during a failed click/save race.
							setSendingDisabled(false)
							setClineAsk("resume_task")
							setEnableButtons(true)
							// For completed subtasks, show "Start New Task" instead of "Resume"
							// A subtask is considered completed if:
							// - It has a parentTaskId AND
							// - Its messages contain a completion_result (either ask or say)
							const isCompletedSubtask =
								currentTaskItem?.parentTaskId &&
								messages.some(
									(msg) => msg.ask === "completion_result" || msg.say === "completion_result",
								)
							if (isCompletedSubtask) {
								setPrimaryButtonText(t("chat:startNewTask.title"))
								setSecondaryButtonText(undefined)
							} else {
								setPrimaryButtonText(t("chat:resumeTask.title"))
								setSecondaryButtonText(t("chat:terminate.title"))
							}
							setDidClickCancel(false) // special case where we reset the cancel button state
							// kilocode_change end
							break
						case "resume_completed_task":
							setSendingDisabled(false)
							setClineAsk("resume_completed_task")
							setEnableButtons(true)
							setPrimaryButtonText(t("chat:startNewTask.title"))
							setSecondaryButtonText(undefined)
							setDidClickCancel(false)
							break
						// kilocode_change begin
						case "report_bug":
							if (!isPartial) {
								playSound("notification")
							}
							setSendingDisabled(isPartial)
							setClineAsk("report_bug")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("chat:reportBug.title"))
							break
						case "condense":
							setSendingDisabled(isPartial)
							setClineAsk("condense")
							setEnableButtons(!isPartial)
							setPrimaryButtonText(t("kilocode:chat.condense.condenseConversation"))
							setSecondaryButtonText(undefined)
							break
						// kilocode_change end
					}
					break
				case "say":
					// Don't want to reset since there could be a "say" after
					// an "ask" while ask is waiting for response.
					switch (lastMessage.say) {
						case "api_req_retry_delayed":
						case "api_req_rate_limit_wait":
							if (isSettledApiInterrupt(lastMessage, isActivelyRunning)) {
								setSendingDisabled(false)
								setClineAsk("resume_task")
								currentAskTsRef.current = undefined
								setEnableButtons(true)
								setPrimaryButtonText(t("chat:resumeTask.title"))
								setSecondaryButtonText(t("chat:startNewTask.title"))
								setDidClickCancel(false)
							} else {
								setSendingDisabled(true)
							}
							break
						case "api_req_started":
							if (isSettledApiInterrupt(lastMessage, isActivelyRunning)) {
								setSendingDisabled(false)
								setClineAsk("resume_task")
								currentAskTsRef.current = undefined
								setEnableButtons(true)
								setPrimaryButtonText(t("chat:resumeTask.title"))
								setSecondaryButtonText(t("chat:startNewTask.title"))
								setDidClickCancel(false)
								break
							}
							// A new API round-trip is no longer a command wait.
							// Live-shell IDs may remain for Cancel, but 执行时继续
							// must not follow into the next model turn.
							setSendingDisabled(true)
							setSelectedImages([])
							setClineAsk(undefined)
							setEnableButtons(false)
							setPrimaryButtonText(undefined)
							setSecondaryButtonText(undefined)
							// kilocode_change: a new API round-trip must also reset the
							// cancel-click flag. Without this, a Cancel clicked during a
							// previous round (e.g. while a dispatched subagent ran) keeps
							// didClickCancel=true and the NEXT round's Cancel button stays
							// permanently grayed (isStreaming && !didClickCancel can never
							// re-enable it).
							setDidClickCancel(false)
							break
						case "command_output":
							// kilocode_change start
							// Finished output is evidence, not a wait point — unless
							// the shell is still tracked as live, in which case keep
							// 强制继续 + Cancel.
							if (!lastMessage.partial) {
								if (
									activeCommandExecutionIdsRef.current.size > 0 &&
									!hasApiStartedAfterLastCommandAsk(messages)
								) {
									setSendingDisabled(false)
									setClineAsk("command")
									setEnableButtons(true)
									setPrimaryButtonText(t("chat:proceedWhileRunning.title"))
									setSecondaryButtonText(undefined)
								} else {
									setClineAsk(undefined)
									setEnableButtons(false)
									setPrimaryButtonText(undefined)
									setSecondaryButtonText(undefined)
								}
							}
							// kilocode_change end
							break
						case "error":
							// kilocode_change start
							// A tool/model failure is a recovery boundary, not a terminal UI state.
							// Reuse resume_task button semantics so an empty Resume click starts a
							// fresh continuation, while Start New Task remains an explicit escape.
							if (!lastMessage.partial) {
								setSendingDisabled(false)
								setClineAsk("resume_task")
								currentAskTsRef.current = undefined
								setEnableButtons(true)
								setPrimaryButtonText(t("chat:resumeTask.title"))
								setSecondaryButtonText(t("chat:startNewTask.title"))
								setDidClickCancel(false)
							}
							// kilocode_change end
							break
						case "api_req_finished":
						case "text":
						case "browser_action":
						case "browser_action_result":
						case "mcp_server_request_started":
						case "mcp_server_response":
							// kilocode_change start
							// A settled non-ask assistant text/tool result must leave the
							// composer interactive. Soft completion and ordinary text answers
							// both end the model turn without a new ask, so clear stale busy
							// state here; otherwise the next user send never continues work.
							if (!lastMessage.partial) {
								setSendingDisabled(false)
								setClineAsk(undefined)
								setEnableButtons(false)
								setPrimaryButtonText(undefined)
								setSecondaryButtonText(undefined)
							}
							// kilocode_change end
							break
						case "completion_result":
							// Soft completion is a green final-looking answer that must not
							// end the Deeptask lifecycle. Keep the composer open for the next
							// user instruction instead of waiting on a completed-task ask.
							if (!lastMessage.partial) {
								setSendingDisabled(false)
								setClineAsk(undefined)
								setEnableButtons(false)
								setPrimaryButtonText(undefined)
								setSecondaryButtonText(undefined)
							}
							break
					}
					break
			}
		}
		// Live command wait: last row is often answered command / partial text,
		// not command_output. Keep 强制继续 even when the switch above cleared
		// it. Do not override a pending tool/followup approval.
		const liveCommandIds = activeCommandExecutionIdsRef.current.size > 0
		const cancelledIdle = (didClickCancel || cancelSettledThisConversationRef.current) && isActivelyRunning !== true
		const pendingApproval =
			lastMessage?.type === "ask" &&
			lastMessage.isAnswered !== true &&
			lastMessage.ask !== "command" &&
			lastMessage.ask !== "command_output" &&
			lastMessage.ask !== "resume_task" &&
			lastMessage.ask !== "resume_completed_task"
		if (liveCommandIds && !cancelledIdle && !pendingApproval && !hasApiStartedAfterLastCommandAsk(messages)) {
			setSendingDisabled(false)
			setClineAsk("command")
			setEnableButtons(true)
			setPrimaryButtonText(t("chat:proceedWhileRunning.title"))
			setSecondaryButtonText(undefined)
		}
		// After Cancel, the last row is often leftover partial text / api_req
		// / command_output, not resume_task. Restore Resume/Terminate once
		// the host is idle. Do not key this only on didClickCancel: the latch
		// drops on idle, then leftover text would wipe the restored actions.
		// Only the user-cancel latch (not a historical cancelled API row)
		// owns Resume/Terminate. Grey-X history keeps Start New Task.
		// Leftover shell IDs without exited must not block Resume.
		if ((didClickCancel || cancelSettledThisConversationRef.current) && isActivelyRunning !== true) {
			const pendingAsk = lastMessage?.type === "ask" && lastMessage.isAnswered !== true
			const otherAskOwnsRow =
				!!pendingAsk && lastMessage.ask !== "resume_task" && lastMessage.ask !== "resume_completed_task"
			const liveApiReq =
				lastMessage?.type === "say" &&
				lastMessage.say === "api_req_started" &&
				!isSettledApiInterrupt(lastMessage, isActivelyRunning)
			if (!otherAskOwnsRow && !liveApiReq) {
				cancelSettledThisConversationRef.current = true
				setSendingDisabled(false)
				setClineAsk("resume_task")
				currentAskTsRef.current = undefined
				setEnableButtons(true)
				setPrimaryButtonText(t("chat:resumeTask.title"))
				setSecondaryButtonText(t("chat:terminate.title"))
			}
		}
	}, [
		lastMessage,
		secondLastMessage,
		messages,
		isActivelyRunning,
		activeCommandCount,
		didClickCancel,
		t,
		currentTaskItem?.id,
		transcriptBelongsToFocusedTask,
	])

	// Update button text when messages change (e.g., completion_result is added) for subtasks in resume_task state
	useEffect(() => {
		if (clineAsk === "resume_task" && currentTaskItem?.parentTaskId) {
			const hasCompletionResult = messages.some(
				(msg) => msg.ask === "completion_result" || msg.say === "completion_result",
			)
			if (hasCompletionResult) {
				setPrimaryButtonText(t("chat:startNewTask.title"))
				setSecondaryButtonText(undefined)
			}
		}
	}, [clineAsk, currentTaskItem?.parentTaskId, isActivelyRunning, messages, t])

	useEffect(() => {
		if (messages.length === 0) {
			// Empty transcripts must clear stale task controls even when a pending
			// shell event remains queued for the focused task.
			setSendingDisabled(false)
			setClineAsk(undefined)
			currentAskTsRef.current = undefined
			setEnableButtons(false)
			setPrimaryButtonText(undefined)
			setSecondaryButtonText(undefined)
			setDidClickCancel(false)
			cancelSettledThisConversationRef.current = false
			deadLetterArmedAtRef.current = undefined
			deadLetterCancelArmedRef.current = false
			deadLetterLastMsgTsRef.current = undefined
			deadLetterArmedAskTsRef.current = undefined
			deadLetterForceControlsRef.current = false
			setDeadLetterForceControls(false)
			setDeadLetterGeneration((generation) => generation + 1)

			// Returning to the home / history-list screen must drop any leftover live-shell
			// tracking. Otherwise the first typed message is misrouted as terminal continue
			// and handleChatReset() only empties the input with no new task.
			activeCommandExecutionIdsRef.current.clear()
			settledCommandExecutionIdsRef.current.clear()
			commandExitBarrierRef.current = false
			setActiveCommandCount(0)
			if (currentTaskItemIdRef.current) {
				drainPendingLiveCommandsForFocusedTask()
			}
		}
	}, [messages.length, drainPendingLiveCommandsForFocusedTask])

	useEffect(() => {
		// Reset UI states only when task changes
		setExpandedRows({})
		everVisibleMessagesTsRef.current.clear() // Clear for new task
		commandFoldInputRef.current = []
		commandFoldOutputRef.current = []
		visibleInputRef.current = []
		visibleOutputRef.current = []
		apiMetricsCacheRef.current = undefined
		setCurrentFollowUpTs(null) // Clear follow-up answered state for new task
		setIsCondensing(false) // Reset condensing state when switching tasks
		// kilocode_change start: ask/button state for a task switch is reset by
		// the effect defined BEFORE the lastMessage restore effect (reset must
		// run first, restore second). Do NOT clear button or live-command state
		// here — this effect is defined AFTER the restore effect, so clearing
		// here wiped freshly restored Continue/Terminate and left the first
		// switch frozen (9.2.5 / 9.4.6 regressions).
		// kilocode_change end
		// Note: sendingDisabled is not reset here as it's managed by message effects

		// Clear any pending auto-approval timeout from previous task
		if (autoApproveTimeoutRef.current) {
			clearTimeout(autoApproveTimeoutRef.current)
			autoApproveTimeoutRef.current = null
		}
		// Reset user response flag for new task
		userRespondedRef.current = false

		// A task switch can happen immediately after condensation or completion while
		// the old terminal still owns focus. Restore the composer after React commits
		// the new task state so the first instruction cannot enter the shell.
		if (!isHidden && task?.ts) {
			const focusTimer = window.setTimeout(() => {
				textAreaRef.current?.focus()
			}, 0)
			return () => window.clearTimeout(focusTimer)
		}
	}, [task?.ts, isHidden])

	const taskTs = task?.ts

	// Request aggregated costs when task changes and has childIds
	useEffect(() => {
		if (taskTs && currentTaskItem?.childIds && currentTaskItem.childIds.length > 0) {
			vscode.postMessage({
				type: "getTaskWithAggregatedCosts",
				text: currentTaskItem.id,
			})
		}
	}, [taskTs, currentTaskItem?.id, currentTaskItem?.childIds])

	useEffect(() => {
		if (isHidden) {
			everVisibleMessagesTsRef.current.clear()
			return
		}

		// kilocode_change start
		// Returning from settings (API key save, profile edit, etc.) keeps the same
		// lastMessage object, so the deep-compare effect may not re-run. Re-derive
		// actionable controls from the latest row so Resume/Retry cannot stay blank.
		const latest = messagesRef.current.at(-1)
		if (!latest) {
			setSendingDisabled(false)
			setClineAsk(undefined)
			setEnableButtons(false)
			setPrimaryButtonText(undefined)
			setSecondaryButtonText(undefined)
			return
		}

		if (latest.type === "ask" && latest.partial !== true) {
			currentAskTsRef.current = latest.ts
			switch (latest.ask) {
				case "api_req_failed":
					setSendingDisabled(true)
					setClineAsk("api_req_failed")
					setEnableButtons(true)
					setPrimaryButtonText(t("chat:retry.title"))
					setSecondaryButtonText(t("chat:startNewTask.title"))
					break
				case "resume_task": {
					setSendingDisabled(false)
					setClineAsk("resume_task")
					setEnableButtons(true)
					const isCompletedSubtask =
						currentTaskItem?.parentTaskId &&
						messagesRef.current.some(
							(msg) => msg.ask === "completion_result" || msg.say === "completion_result",
						)
					if (isCompletedSubtask) {
						setPrimaryButtonText(t("chat:startNewTask.title"))
						setSecondaryButtonText(undefined)
					} else {
						setPrimaryButtonText(t("chat:resumeTask.title"))
						setSecondaryButtonText(t("chat:terminate.title"))
					}
					setDidClickCancel(false)
					break
				}
				case "resume_completed_task":
					setSendingDisabled(false)
					setClineAsk("resume_completed_task")
					setEnableButtons(true)
					setPrimaryButtonText(t("chat:startNewTask.title"))
					setSecondaryButtonText(undefined)
					setDidClickCancel(false)
					break
				case "mistake_limit_reached":
					setSendingDisabled(false)
					setClineAsk("mistake_limit_reached")
					setEnableButtons(true)
					setPrimaryButtonText(t("chat:proceedAnyways.title"))
					setSecondaryButtonText(t("chat:startNewTask.title"))
					break
				default:
					// Answered dispatch_subagents / tool rows: live loop = Cancel
					// only; after pause/cancel = Resume. Do not leave a wiped
					// action row after a conversation switch.
					if (latest.ask === "tool" && latest.isAnswered) {
						setSendingDisabled(false)
						if (isActivelyRunning === true) {
							setClineAsk(undefined)
							setEnableButtons(false)
							setPrimaryButtonText(undefined)
							setSecondaryButtonText(undefined)
						} else if (hasCancelledApiRequest(messagesRef.current) || didClickCancel) {
							setClineAsk("resume_task")
							setEnableButtons(true)
							setPrimaryButtonText(t("chat:resumeTask.title"))
							setSecondaryButtonText(t("chat:startNewTask.title"))
							setDidClickCancel(false)
						} else {
							setClineAsk(undefined)
							setEnableButtons(false)
							setPrimaryButtonText(undefined)
							setSecondaryButtonText(undefined)
						}
						break
					}
					// Keep other non-resume asks as-is; only force composer open if
					// controls were wiped into a dead empty state while hidden.
					if (!enableButtons && !primaryButtonText && sendingDisabled) {
						setSendingDisabled(false)
					}
					break
			}
		} else if (latest.type === "say" && latest.partial !== true) {
			if (isSettledApiInterrupt(latest, isActivelyRunning)) {
				setSendingDisabled(false)
				setClineAsk("resume_task")
				currentAskTsRef.current = undefined
				setEnableButtons(true)
				setPrimaryButtonText(t("chat:resumeTask.title"))
				setSecondaryButtonText(t("chat:startNewTask.title"))
				setDidClickCancel(false)
			} else {
				// Settled assistant rows must leave the composer interactive after settings.
				setSendingDisabled(false)
				if (!enableButtons) {
					setClineAsk(undefined)
					setPrimaryButtonText(undefined)
					setSecondaryButtonText(undefined)
				}
			}
		}
		// kilocode_change end
	}, [
		isHidden,
		currentTaskItem?.parentTaskId,
		enableButtons,
		primaryButtonText,
		sendingDisabled,
		isActivelyRunning,
		didClickCancel,
		t,
	])

	useEffect(() => {
		const cache = everVisibleMessagesTsRef.current
		return () => {
			cache.clear()
		}
	}, [])

	useEffect(() => {
		const prev = prevExpandedRowsRef.current
		let wasAnyRowExpandedByUser = false
		if (prev) {
			// Check if any row transitioned from false/undefined to true
			for (const [tsKey, isExpanded] of Object.entries(expandedRows)) {
				const ts = Number(tsKey)
				if (isExpanded && !(prev[ts] ?? false)) {
					wasAnyRowExpandedByUser = true
					break
				}
			}
		}

		// Expanding a row indicates the user is browsing; disable sticky follow
		if (wasAnyRowExpandedByUser) {
			stickyFollowRef.current = false
		}

		prevExpandedRowsRef.current = expandedRows // Store current state for next comparison
	}, [expandedRows])

	const hasFreshApiRequestAfterCommand = useMemo(
		() => hasApiStartedAfterLastCommandAsk(modifiedMessages),
		[modifiedMessages],
	)

	useEffect(() => {
		if (hasFreshApiRequestAfterCommand && primaryButtonText === t("chat:proceedWhileRunning.title")) {
			setClineAsk(undefined)
			setEnableButtons(false)
			setPrimaryButtonText(undefined)
			setSecondaryButtonText(undefined)
		}
	}, [hasFreshApiRequestAfterCommand, primaryButtonText, t])

	const isStreaming = useMemo(() => {
		// Checking clineAsk isn't enough since messages effect may be called
		// again for a tool for example, set clineAsk to its value, and if the
		// next message is not an ask then it doesn't reset. This is likely due
		// to how much more often we're updating messages as compared to before,
		// and should be resolved with optimizations as it's likely a rendering
		// bug. But as a final guard for now, the cancel button will show if the
		// last message is not an ask.

		// kilocode_change start
		// Two mismatch races share belongs=false + isActivelyRunning=true:
		// 1. Page leads identity — new live rows, currentTaskItem still old.
		//    Keep Cancel from THIS page's own live rows (partial), not the flag.
		// 2. Identity leads page — currentTaskItem switched, transcript omitted.
		//    Do not inherit the new shell's running flag onto a stale page
		//    (unfinished api_req / leftover ask chrome).
		// Idle / historical mismatch: hide leftover streaming entirely.
		if (!transcriptBelongsToFocusedTask) {
			if (isActivelyRunning !== true) {
				return false
			}
			return modifiedMessages.at(-1)?.partial === true
		}
		// After the user clicks Cancel, leftover partial / unfinished
		// api_req_started / leftover shell IDs must not keep Cancel.
		// Only the user-cancel latch owns this settle — a historical
		// cancelled API row (grey-X) must not idle a live command wait
		// or another conversation's shell when isActivelyRunning is omitted.
		// This must run BEFORE the tracked-shell early return: otherwise
		// activeCommandCount > 0 steals the settle path and Resume never
		// appears (no exited event after user cancel).
		if ((didClickCancel || cancelSettledThisConversationRef.current) && isActivelyRunning !== true) {
			return false
		}
		// A live shell is a running focused loop: show Cancel only.
		// This must run before isToolCurrentlyAsking. Command waits keep
		// HTTP isStreaming=false; a tracked shell must still show Cancel.
		if (activeCommandCount > 0) {
			return true
		}
		// Folding absorbs command_output into the command ask, or drops a
		// lone output row. HTTP isStreaming is already false. A tracked
		// shell or an explicit running flag keeps Cancel; a historical
		// command_output with omitted isActivelyRunning is idle (the
		// dead-letter case after Resume into silence).
		if (messages.at(-1)?.ask === "command_output" && isActivelyRunning !== false) {
			return true
		}
		// kilocode_change end

		const lastApiReqStarted = findLast(
			modifiedMessages,
			(message: ClineMessage) => message.say === "api_req_started",
		)
		const lastCommandRelatedMessage = findLast(
			modifiedMessages,
			(message: ClineMessage) =>
				message.ask === "command" || message.ask === "command_output" || message.say === "command_output",
		)
		const hasFreshApiRequestAfterCommand =
			!!lastApiReqStarted &&
			(lastCommandRelatedMessage === undefined || lastApiReqStarted.ts > lastCommandRelatedMessage.ts)

		const isLastAsk = !!modifiedMessages.at(-1)?.ask

		const isToolCurrentlyAsking =
			isLastAsk && clineAsk !== undefined && enableButtons && primaryButtonText !== undefined

		if (isToolCurrentlyAsking) {
			// Live loop: Cancel only. command_output / "执行时继续" used to
			// return false here and hide Cancel behind Force Continue,
			// especially after switching into a running conversation.
			// Command waits keep HTTP isStreaming=false after the request
			// cost is written; still treat them as live so Cancel is not
			// hidden behind Continue. Do not require isActivelyRunning===true:
			// the host often posts undefined during the wait.
			// resume_task / resume_completed_task are paused chrome — only
			// treat them as live when the host explicitly says the loop is
			// still running (conversation switch into a live task).
			if (clineAsk === "command_output" || primaryButtonText === t("chat:proceedWhileRunning.title")) {
				if (isActivelyRunning === true || activeCommandCount > 0) {
					return true
				}
			}
			if ((clineAsk === "resume_task" || clineAsk === "resume_completed_task") && isActivelyRunning === true) {
				return true
			}
			return false
		}

		// Command wait after HTTP ends: the ask row may still be last even
		// after we wipe Continue chrome. Keep Cancel only.
		if (
			isLastAsk &&
			modifiedMessages.at(-1)?.ask === "command_output" &&
			(isActivelyRunning === true || activeCommandCount > 0)
		) {
			return true
		}

		// Live focused loop: Cancel only. Do not wait for last-row shape.
		// Leftover shell IDs after pause already returned above only when
		// the host has not marked this conversation idle. A mismatched page
		// must not inherit this shortcut — fall through to that page's rows.
		if (transcriptBelongsToFocusedTask && isActivelyRunning === true) {
			return true
		}

		// A cancelled/failed API row is settled history, not a live stream.
		// Treating it as streaming hid Resume and left only a grey X.
		if (getApiReqCancelReason(modifiedMessages.at(-1))) {
			return false
		}

		// A settled command can leave the preceding API request row unfinished until
		// the final tool result is persisted. It must not keep the action row in a
		// streaming/cancel state after the command exit barrier has closed.
		if (
			!hasFreshApiRequestAfterCommand &&
			activeCommandCount === 0 &&
			settledCommandExecutionIdsRef.current.size > 0
		) {
			return false
		}
		// kilocode_change end

		if (
			lastApiReqStarted &&
			lastApiReqStarted.text !== null &&
			lastApiReqStarted.text !== undefined &&
			lastApiReqStarted.say === "api_req_started"
		) {
			const cost = safeJsonParse<{ cost?: number }>(lastApiReqStarted.text)?.cost

			if (cost === undefined) {
				if (isActivelyRunning === false) {
					return false
				}
				return true
			}
		}

		const isLastMessagePartial = modifiedMessages.at(-1)?.partial === true

		if (isLastMessagePartial) {
			// Reached only when the host has not marked this request live:
			// a persisted partial row is history, not a live stream.
			return false
		}

		return false
	}, [
		messages,
		modifiedMessages,
		clineAsk,
		enableButtons,
		primaryButtonText,
		transcriptBelongsToFocusedTask,
		activeCommandCount,
		isActivelyRunning,
		didClickCancel,
		t,
	])

	const markFollowUpAsAnswered = useCallback(() => {
		const lastFollowUpMessage = messagesRef.current.findLast((msg: ClineMessage) => msg.ask === "followup")
		if (lastFollowUpMessage) {
			setCurrentFollowUpTs(lastFollowUpMessage.ts)
		}
	}, [])

	// kilocode_change start
	// User input must stay actionable while the task is running. The submit button
	// should only be disabled for profile/config problems, not because a command or
	// model request is active; handleSendMessage routes busy input directly.
	const disableChatSubmit = isProfileDisabled
	// kilocode_change end

	const handleChatReset = useCallback(() => {
		// Clear any pending auto-approval timeout
		if (autoApproveTimeoutRef.current) {
			clearTimeout(autoApproveTimeoutRef.current)
			autoApproveTimeoutRef.current = null
		}
		// Reset user response flag for new message
		userRespondedRef.current = false
		// Only reset message-specific state, preserving mode.
		setInputValue("")
		setSendingDisabled(true)
		setSelectedImages([])
		setClineAsk(undefined)
		setEnableButtons(false)
		// kilocode_change: DEFECT S5 — conversation switches reuse this single
		// ChatView instance; a Cancel clicked in subagent A's view left
		// didClickCancel=true, so switching to subagent B rendered its Cancel
		// button permanently grayed (!(isStreaming && !didClickCancel) can
		// never re-enable it). Reset the click flag at every conversation
		// boundary, same semantics as the api_req_started reset.
		setDidClickCancel(false)
		// Do not reset mode here as it should persist.
		// setPrimaryButtonText(undefined)
		// setSecondaryButtonText(undefined)
	}, [])

	/**
	 * Handles sending messages to the extension
	 * @param text - The message text to send
	 * @param images - Array of image data URLs to send with the message
	 */
	const handleSendMessage = useCallback(
		(text: string, images: string[]) => {
			text = text.trim()

			if (text || images.length > 0) {
				// kilocode_change start
				// React state and extension state both update asynchronously. A fast double
				// Enter used to post the same payload twice, producing duplicate feedback
				// cards and competing continuation/cancellation paths. Suppress only exact
				// duplicates in a short window; distinct follow-up instructions remain valid.
				const submissionSignature = JSON.stringify({ text, images })
				const submittedAt = Date.now()
				if (
					lastSubmittedMessageRef.current?.signature === submissionSignature &&
					submittedAt - lastSubmittedMessageRef.current.timestamp < 1_500
				) {
					return
				}
				lastSubmittedMessageRef.current = { signature: submissionSignature, timestamp: submittedAt }

				// A new instruction starts a fresh live tail, even if the user had
				// scrolled up during the previous response.
				pinnedJumpTsRef.current = null
				stickyFollowRef.current = true
				wantLiveTailRef.current = true
				isAtBottomRef.current = true
				setIsAtBottom(true)
				setShowScrollToBottom(false)

				// Home / history list has no conversation. Always create a new task first.
				// Never let leftover activeCommand IDs or sticky busy state route the first
				// message into terminal continue / askResponse (input would only clear).
				// A recycled long chat can post a tail page without a leading say:"task"
				// row. Only the focused history item binds the conversation — leftover
				// taskMessage from another chat must not look like a live task.
				const hasBoundConversation = Boolean(currentTaskItemIdRef.current)
				if (messagesRef.current.length === 0 && !hasBoundConversation) {
					userRespondedRef.current = true
					activeCommandExecutionIdsRef.current.clear()
					settledCommandExecutionIdsRef.current.clear()
					commandExitBarrierRef.current = false
					setActiveCommandCount(0)
					setOptimisticHomeTask({
						ts: Date.now(),
						type: "say",
						say: "text",
						text,
						images,
					})
					vscode.postMessage({ type: "newTask", text, images })
					handleChatReset()
					return
				}

				// Command output waits are special: a user message should resume immediately.
				// Only treat a live shell or an unanswered command_output ask as a wait.
				// Recovery Continue buttons can remain after the shell exits so the user has
				// a manual resume path; that UI state must NOT swallow typed text as terminal
				// feedback. Finished `say:command_output` rows are never live waits.
				//
				// If force-continue already started a fresher api_req_started while a shell
				// ID is still tracked, prefer askResponse interrupt so the model receives the
				// typed instruction instead of only a terminal wake/"continue".
				const latestMessage = messagesRef.current.at(-1)
				const hasLiveCommandExecution =
					!commandExitBarrierRef.current &&
					activeCommandExecutionIdsRef.current.size > 0 &&
					isActivelyRunning !== false
				const hasPendingCommandOutputAsk =
					!commandExitBarrierRef.current &&
					latestMessage?.type === "ask" &&
					latestMessage.ask === "command_output" &&
					latestMessage.partial !== true &&
					!latestMessage.isAnswered
				const lastApiReqStarted = findLast(
					messagesRef.current,
					(message: ClineMessage) => message.say === "api_req_started",
				)
				const lastCommandRelatedMessage = findLast(
					messagesRef.current,
					(message: ClineMessage) =>
						message.ask === "command" ||
						message.ask === "command_output" ||
						message.say === "command_output",
				)
				const hasFreshApiRequestAfterCommand =
					!!lastApiReqStarted &&
					(lastCommandRelatedMessage === undefined || lastApiReqStarted.ts > lastCommandRelatedMessage.ts)
				const isCommandOutputWait =
					(hasLiveCommandExecution && !hasFreshApiRequestAfterCommand) || hasPendingCommandOutputAsk

				if (isCommandOutputWait) {
					userRespondedRef.current = true
					// The host persists accepted feedback. Do not render a local waiting card:
					// long messages obstruct the conversation and can duplicate the host echo.
					vscode.postMessage({
						type: "terminalOperation",
						terminalOperation: "continue",
						terminalOperationText: text,
						terminalOperationImages: images,
					})
					handleChatReset()
					return
				}
				// kilocode_change end

				// When busy, route input directly without creating a local queue/feedback card.
				// The authoritative host echo appears only after the message is accepted, which
				// prevents long waiting messages from covering the active conversation.
				// kilocode_change start
				// Dead-letter guard: in the exact window after a primary click (buttons
				// wiped, no fresh ask/api_req_started yet), an askResponse routed by
				// askTs can be dropped by the host. After the shell has already exited,
				// typed text must not go to terminal stdin — send a real continuation.
				const hasAnyVisibleControl = !!(clineAskRef.current || primaryButtonText || isStreaming)
				if (!hasAnyVisibleControl && (sendingDisabled || isStreaming) && messagesRef.current.length > 0) {
					if (commandExitBarrierRef.current) {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "messageResponse",
							text,
							images,
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
					} else {
						vscode.postMessage({
							type: "terminalOperation",
							terminalOperation: "continue",
							terminalOperationText: text,
							terminalOperationImages: images.length > 0 ? images : undefined,
						})
					}
					setInputValue("")
					setSelectedImages([])
					return
				}
				// kilocode_change end
				if ((sendingDisabled || isStreaming) && messagesRef.current.length > 0) {
					try {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "messageResponse",
							text,
							images,
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
						setInputValue("")
						setSelectedImages([])
					} catch (error) {
						console.error(
							`Failed to send busy feedback: ${error instanceof Error ? error.message : String(error)}`,
						)
					}

					return
				}

				// Mark that user has responded - this prevents any pending auto-approvals.
				userRespondedRef.current = true

				if (clineAskRef.current) {
					if (clineAskRef.current === "followup") {
						markFollowUpAsAnswered()
					}

					// Use clineAskRef.current
					switch (
						clineAskRef.current // Use clineAskRef.current
					) {
						case "command_output": {
							// kilocode_change start
							// Live shell waits wake the terminal. Recovery Continue buttons
							// after exit should deliver a real user continuation instead.
							// Same fresh-api guard as the early command-wait path: once a newer
							// model turn has started, do not demote typed text to terminal-only.
							const lastApiReqForCommandOutput = findLast(
								messagesRef.current,
								(message: ClineMessage) => message.say === "api_req_started",
							)
							const lastCommandForCommandOutput = findLast(
								messagesRef.current,
								(message: ClineMessage) =>
									message.ask === "command" ||
									message.ask === "command_output" ||
									message.say === "command_output",
							)
							const hasFreshApiForCommandOutput =
								!!lastApiReqForCommandOutput &&
								(lastCommandForCommandOutput === undefined ||
									lastApiReqForCommandOutput.ts > lastCommandForCommandOutput.ts)
							if (
								!commandExitBarrierRef.current &&
								activeCommandExecutionIdsRef.current.size > 0 &&
								isActivelyRunning !== false &&
								!hasFreshApiForCommandOutput
							) {
								vscode.postMessage({
									type: "terminalOperation",
									terminalOperation: "continue",
									terminalOperationText: text,
									terminalOperationImages: images,
								})
							} else {
								vscode.postMessage({
									type: "askResponse",
									askResponse: "messageResponse",
									text,
									images,
									askTs: currentAskTsRef.current,
									targetSessionId: focusedTaskTargetId(),
								})
							}
							// kilocode_change end
							break
						}
						case "followup":
						case "tool":
						case "browser_action_launch":
						case "command": // User can provide feedback to a tool or command use.
						case "use_mcp_server":
						case "completion_result": // If this happens then the user has feedback for the completion result.
						case "resume_task":
						case "resume_completed_task":
						case "mistake_limit_reached":
							vscode.postMessage({
								type: "askResponse",
								askResponse: "messageResponse",
								text,
								images,
								askTs: currentAskTsRef.current,
								targetSessionId: focusedTaskTargetId(),
							})
							break
						// There is no other case that a textfield should be enabled.
					}
				} else {
					// This is a new message in an ongoing task.
					vscode.postMessage({
						type: "askResponse",
						askResponse: "messageResponse",
						text,
						images,
						askTs: currentAskTsRef.current,
						targetSessionId: focusedTaskTargetId(),
					})
				}

				handleChatReset()
			}
		},
		[
			handleChatReset,
			markFollowUpAsAnswered,
			sendingDisabled,
			isStreaming,
			primaryButtonText,
			isActivelyRunning,
			focusedTaskTargetId,
		],
	)

	const handleSetChatBoxMessage = useCallback(
		(text: string, images: string[]) => {
			// Avoid nested template literals by breaking down the logic
			let newValue = text

			if (inputValue !== "") {
				newValue = inputValue + " " + text
			}

			setInputValue(newValue)
			setSelectedImages([...selectedImages, ...images])
		},
		[inputValue, selectedImages],
	)

	const startNewTask = useCallback(() => vscode.postMessage({ type: "clearTask" }), [])

	// This logic depends on the useEffect[messages] above to set clineAsk,
	// after which buttons are shown and we then send an askResponse to the
	// extension.
	const handlePrimaryButtonClick = useCallback(
		(text?: string, images?: string[]) => {
			// Mark that user has responded
			userRespondedRef.current = true
			// kilocode_change: arm the dead-letter control watchdog — if the
			// host never follows up this click with fresh controls/messages,
			// fallback controls must appear instead of a blank action row.
			armDeadLetterWatchdog()

			const trimmedInput = text?.trim()
			const proceedLiveShell =
				!commandExitBarrierRef.current &&
				activeCommandExecutionIdsRef.current.size > 0 &&
				(clineAsk === "command" ||
					clineAsk === "command_output" ||
					primaryButtonText === t("chat:proceedWhileRunning.title"))
			if (proceedLiveShell) {
				if (trimmedInput || (images && images.length > 0)) {
					vscode.postMessage({
						type: "terminalOperation",
						terminalOperation: "continue",
						terminalOperationText: trimmedInput,
						terminalOperationImages: images,
					})
					setInputValue("")
					setSelectedImages([])
				} else {
					vscode.postMessage({ type: "terminalOperation", terminalOperation: "continue" })
				}
				return
			}

			switch (clineAsk) {
				case "api_req_failed":
				case "command": {
					// kilocode_change start
					// If the shell is already running, a leftover Run button must act like
					// Continue instead of replaying a settled yesButtonClicked.
					if (
						clineAsk === "command" &&
						!commandExitBarrierRef.current &&
						activeCommandExecutionIdsRef.current.size > 0
					) {
						if (trimmedInput || (images && images.length > 0)) {
							vscode.postMessage({
								type: "terminalOperation",
								terminalOperation: "continue",
								terminalOperationText: trimmedInput,
								terminalOperationImages: images,
							})
							setInputValue("")
							setSelectedImages([])
						} else {
							vscode.postMessage({ type: "terminalOperation", terminalOperation: "continue" })
						}
						break
					}
					// kilocode_change end

					// Only send text/images if they exist
					if (trimmedInput || (images && images.length > 0)) {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "yesButtonClicked",
							text: trimmedInput,
							images: images,
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
						// Clear input state after sending
						setInputValue("")
						setSelectedImages([])
					} else {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "yesButtonClicked",
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
					}
					break
				}
				case "tool":
				case "browser_action_launch":
				case "use_mcp_server":
				case "mistake_limit_reached":
				case "report_bug":
					// Only send text/images if they exist
					if (trimmedInput || (images && images.length > 0)) {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "yesButtonClicked",
							text: trimmedInput,
							images: images,
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
						// Clear input state after sending
						setInputValue("")
						setSelectedImages([])
					} else {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "yesButtonClicked",
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
					}
					break
				case "resume_task":
					// For completed subtasks (tasks with a parentTaskId and a completion_result),
					// start a new task instead of resuming since the subtask is done
					const isCompletedSubtaskForClick =
						currentTaskItem?.parentTaskId &&
						messagesRef.current.some(
							(msg) => msg.ask === "completion_result" || msg.say === "completion_result",
						)
					if (isCompletedSubtaskForClick) {
						startNewTask()
					} else {
						// Only send text/images if they exist
						if (trimmedInput || (images && images.length > 0)) {
							// kilocode_change start
							// The resume ask's continuation path (resumeTaskFromHistory)
							// only consumes text from messageResponse responses; a
							// yesButtonClicked carrying typed text dropped the payload
							// and the input was silently swallowed. Send the typed text
							// exactly like pressing Enter would (messageResponse) so
							// "Resume Task" with input == resume + send the message.
							vscode.postMessage({
								type: "askResponse",
								askResponse: "messageResponse",
								text: trimmedInput,
								images: images,
								askTs: currentAskTsRef.current,
								targetSessionId: focusedTaskTargetId(),
							})
							// kilocode_change end
							// Clear input state after sending
							setInputValue("")
							setSelectedImages([])
						} else {
							vscode.postMessage({
								type: "askResponse",
								askResponse: "yesButtonClicked",
								askTs: currentAskTsRef.current,
								targetSessionId: focusedTaskTargetId(),
							})
						}
					}
					break
				case "completion_result":
				case "resume_completed_task":
					// Waiting for feedback, but we can just present a new task button
					startNewTask()
					break
				case "command_output":
					// kilocode_change start
					// Live shell: wake terminal (optionally with typed feedback).
					// After exit, recovery Continue must start a real continuation so the
					// model receives finished command output already in history, not a
					// terminal-only wake that can race an empty still-running tool path.
					if (trimmedInput || (images && images.length > 0)) {
						if (!commandExitBarrierRef.current && activeCommandExecutionIdsRef.current.size > 0) {
							vscode.postMessage({
								type: "terminalOperation",
								terminalOperation: "continue",
								terminalOperationText: trimmedInput,
								terminalOperationImages: images,
							})
						} else {
							vscode.postMessage({
								type: "askResponse",
								askResponse: "messageResponse",
								text: trimmedInput,
								images,
								askTs: currentAskTsRef.current,
								targetSessionId: focusedTaskTargetId(),
							})
						}
						setInputValue("")
						setSelectedImages([])
					} else if (!commandExitBarrierRef.current && activeCommandExecutionIdsRef.current.size > 0) {
						vscode.postMessage({ type: "terminalOperation", terminalOperation: "continue" })
					} else {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "yesButtonClicked",
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
					}
					// kilocode_change end
					break
				// kilocode_change start
				case "condense":
					vscode.postMessage({
						type: "condense",
						text: lastMessage?.text,
					})
					break
				// kilocode_change end
			}

			setSendingDisabled(true)
			setClineAsk(undefined)
			setEnableButtons(false)
			setPrimaryButtonText(undefined)
			setSecondaryButtonText(undefined)
		},
		[
			clineAsk,
			startNewTask,
			currentTaskItem?.parentTaskId,
			lastMessage?.text,
			armDeadLetterWatchdog,
			primaryButtonText,
			t,
			focusedTaskTargetId,
		], // kilocode_change: add lastMessage?.text + dead-letter watchdog + live-shell proceed
	)

	const handleSecondaryButtonClick = useCallback(
		(text?: string, images?: string[]) => {
			// Mark that user has responded
			userRespondedRef.current = true
			// kilocode_change: arm the dead-letter control watchdog for the
			// secondary (usually Terminate) path as well.
			armDeadLetterWatchdog()

			// Pause/cancel must never treat leftover composer text as a new
			// user turn. Passing inputValue into this handler used to re-insert
			// the previous prompt when Cancel raced past isStreaming.
			const isPauseOrCancel =
				isStreaming ||
				isActivelyRunning === true ||
				activeCommandCount > 0 ||
				didClickCancel ||
				clineAsk === "command_output"
			const trimmedInput = isPauseOrCancel ? "" : text?.trim()

			if (clineAsk === "command_output" || activeCommandCount > 0) {
				// Abort the foreground command and cancel the owning task. The command-only
				// path left the task occupied after the terminal stopped, making the Cancel
				// button appear clickable while every subsequent click was ignored.
				vscode.postMessage({ type: "terminalOperation", terminalOperation: "abort" })
				vscode.postMessage({ type: "cancelTask", targetSessionId: focusedTaskTargetId() })
				setDidClickCancel(true)
				cancelSettledThisConversationRef.current = true
				armDeadLetterWatchdog(true)
				return
			}

			if (isStreaming || isActivelyRunning === true || activeCommandCount > 0 || didClickCancel) {
				vscode.postMessage({ type: "cancelTask", targetSessionId: focusedTaskTargetId() })
				setDidClickCancel(true)
				cancelSettledThisConversationRef.current = true
				// kilocode_change: cancel-click dead-letter guard. If the host never
				// ends the stream or broadcasts anything after this cancel, the
				// still-true isStreaming must NOT count as progress — the watchdog
				// fires so the user is not stuck with a grayed-out cancel forever.
				armDeadLetterWatchdog(true)
				return
			}

			switch (clineAsk) {
				case "api_req_failed":
				case "mistake_limit_reached":
				case "resume_task":
					startNewTask()
					break
				case "command":
				case "tool":
				case "browser_action_launch":
				case "use_mcp_server":
					// Only send text/images if they exist
					if (trimmedInput || (images && images.length > 0)) {
						vscode.postMessage({
							type: "askResponse",
							askResponse: "noButtonClicked",
							text: trimmedInput,
							images: images,
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
						// Clear input state after sending
						setInputValue("")
						setSelectedImages([])
					} else {
						// Responds to the API with a "This operation failed" and lets it try again
						vscode.postMessage({
							type: "askResponse",
							askResponse: "noButtonClicked",
							askTs: currentAskTsRef.current,
							targetSessionId: focusedTaskTargetId(),
						})
					}
					break
			}
			setSendingDisabled(true)
			setClineAsk(undefined)
			setEnableButtons(false)
		},
		[
			clineAsk,
			startNewTask,
			isStreaming,
			isActivelyRunning,
			activeCommandCount,
			didClickCancel,
			armDeadLetterWatchdog,
			focusedTaskTargetId,
		],
	)

	const handleTaskCloseButtonClick = useCallback(() => startNewTask(), [startNewTask]) // kilocode_change

	// kilocode_change start
	// Watchdog fallback: Cancel only. Proceed / Force Continue was abused,
	// errored after conversation switches, and delayed the new chat's
	// Cancel-only row. A stuck host is recovered by cancel, not by forging
	// a continuation.
	const handleWatchdogCancel = useCallback(() => {
		// Keep the watchdog path task-level and idempotent so a stale command ask
		// cannot swallow the user's explicit cancellation.
		vscode.postMessage({ type: "cancelTask", targetSessionId: focusedTaskTargetId() })
		setDidClickCancel(true)
		cancelSettledThisConversationRef.current = true
		// Keep sendingDisabled true so the composer stays consistent with a
		// cancel-in-flight; the host's state broadcast will settle it.
		// Re-arm the cancel dead-letter guard: if this repeat cancel is also
		// swallowed (host fully dead), the fallback row must stay rendered so
		// the user can keep retrying or recover another way.
		armDeadLetterWatchdog(true)
	}, [armDeadLetterWatchdog, focusedTaskTargetId])
	// kilocode_change end

	const { info: model } = useSelectedModel(apiConfiguration)

	const selectImages = useCallback(() => vscode.postMessage({ type: "selectImages" }), [])

	const shouldDisableImages = !model?.supportsImages || selectedImages.length >= MAX_IMAGES_PER_MESSAGE

	const handleMessage = useCallback(
		(e: MessageEvent) => {
			const message: ExtensionMessage = e.data

			switch (message.type) {
				case "action":
					switch (message.action!) {
						case "didBecomeVisible":
							if (!isHidden && !sendingDisabled && !enableButtons) {
								textAreaRef.current?.focus()
							}
							break
						case "focusInput":
							textAreaRef.current?.focus()
							break
					}
					break
				case "selectedImages":
					// Only handle selectedImages if it's not for editing context
					// When context is "edit", ChatRow will handle the images
					if (message.context !== "edit") {
						setSelectedImages((prevImages: string[]) =>
							appendImages(prevImages, message.images, MAX_IMAGES_PER_MESSAGE),
						)
					}
					break
				case "openScreenshotAnnotate": // kilocode_change
					if (message.image) {
						setScreenshotAnnotateImage(message.image)
					}
					break
				case "invoke":
					switch (message.invoke!) {
						case "newChat": {
							// Recycle remount never sends newChat; it restores via
							// readChatDraft(currentId). Persist the leaving composer so
							// that remount still recovers it. Same-id chrome reset
							// restores this conversation; an empty sibling restores the
							// already-broadcast focused id (usually empty).
							const leavingId = conversationIdRef.current
							const focusedId = parallelActiveConversationId
							if (inputValueRef.current && leavingId && leavingId !== focusedId) {
								writeChatDraft(inputValueRef.current, leavingId)
							} else if (inputValueRef.current && leavingId === focusedId) {
								writeChatDraft(inputValueRef.current, leavingId)
							}
							skipDraftWriteRef.current = true
							handleChatReset()
							setOptimisticHomeTask(undefined)
							// Opening a pending empty conversation must land on a
							// blank composer. Restoring the leaving chat's draft
							// made New Chat look like the previous prompt was
							// re-inserted, and kept the UI on that conversation.
							const restoreId = leavingId === focusedId ? leavingId : focusedId
							const restored = leavingId && leavingId === focusedId ? readChatDraft(restoreId) : ""
							inputValueRef.current = restored
							skipDraftWriteRef.current = true
							setInputValue(restored)
							setSelectedImages([])
							break
						}
						case "sendMessage":
							handleSendMessage(message.text ?? "", message.images ?? [])
							break
						case "setChatBoxMessage":
							handleSetChatBoxMessage(message.text ?? "", message.images ?? [])
							break
						case "primaryButtonClick":
							handlePrimaryButtonClick(message.text ?? "", message.images ?? [])
							break
						case "secondaryButtonClick":
							handleSecondaryButtonClick(message.text ?? "", message.images ?? [])
							break
					}
					break
				case "commandExecutionStatus": {
					const result = commandExecutionStatusSchema.safeParse(safeJsonParse(message.text, {}))
					if (result.success) {
						const event = result.data
						const focusedId = currentTaskItemIdRef.current
						// kilocode_change start: cross-conversation guard.
						// Host already drops background commandExecutionStatus, but
						// the webview must still fail-closed when the focused task
						// id is known: unscoped started/output must not replace Cancel
						// with Continue/Terminate. A same-frame focusTask replay can
						// arrive before React commits the new currentTaskItem; stash
						// it and drain after the task-switch reset instead of dropping.
						// Unscoped exit/fallback/timeout must settle even when started
						// is still only in the pending queue (same-frame focusTask).
						// Dropping it left drain to revive the started event, so typed
						// input after exit was still posted as terminalOperation.
						if (!event.taskId) {
							const isExit =
								event.status === "exited" || event.status === "fallback" || event.status === "timeout"
							if (isExit) {
								stashCommandExecutionStatus(event)
								applyCommandExecutionStatus(event)
								break
							}
							if (focusedId) {
								break
							}
							applyCommandExecutionStatus(event)
							break
						}
						stashCommandExecutionStatus(event)
						if (event.taskId === focusedId) {
							applyCommandExecutionStatus(event)
						}
						// kilocode_change end
					}
					break
				}
				case "condenseTaskContextStarted":
					// kilocode_change start: cross-conversation guard. Parallel
					// conversations make the old "only one active task" assumption
					// false: a background conversation condensing must not light
					// the condensing indicator nor block the focused view. The
					// payload IS the condensing task's id; when the focused
					// currentTaskItem is known and differs, ignore the event.
					// Legacy/unknown focused id keeps the old trusting behavior.
					if (message.text && currentTaskItem?.id && message.text !== currentTaskItem.id) {
						break
					}
					// kilocode_change end
					// Handle both manual and automatic condensation start
					if (message.text) {
						setIsCondensing(true)
						// Note: sendingDisabled is only set for manual condensation via handleCondenseContext
						// Automatic condensation doesn't disable sending since the task is already running
					}
					break
				case "condenseTaskContextResponse":
					// kilocode_change start: same cross-conversation guard — a
					// background conversation finishing its condensation must
					// not clear the focused conversation's indicator or re-
					// enable sending while it is still condensing.
					if (message.text && currentTaskItem?.id && message.text !== currentTaskItem.id) {
						break
					}
					// kilocode_change end
					if (message.text) {
						if (isCondensing && sendingDisabled) {
							setSendingDisabled(false)
						}
						setIsCondensing(false)
					}
					break
				case "checkpointInitWarning":
					setCheckpointWarning(message.checkpointWarning)
					break
				case "interactionRequired":
					playSound("notification")
					break
				case "taskWithAggregatedCosts":
					if (message.text && message.aggregatedCosts) {
						setAggregatedCostsMap(
							(prev: Map<string, { totalCost: number; ownCost: number; childrenCost: number }>) => {
								const newMap = new Map(prev)
								newMap.set(message.text!, message.aggregatedCosts!)
								return newMap
							},
						)
					}
					break
				// kilocode_change start: Review mode
				case "askReviewScope":
					if (message.reviewScopeInfo) {
						setReviewScopeInfo(message.reviewScopeInfo)
						setShowReviewScopeSelector(true)
					}
					break
				// kilocode_change end: Review mode
			}
			// textAreaRef.current is not explicitly required here since React
			// guarantees that ref will be stable across re-renders, and we're
			// not using its value but its reference.
		},
		[
			currentTaskItem?.id, // kilocode_change: keep cross-conversation event guards current.
			parallelActiveConversationId,
			isCondensing,
			isHidden,
			sendingDisabled,
			enableButtons,
			applyCommandExecutionStatus,
			handleChatReset,
			handleSendMessage,
			handleSetChatBoxMessage,
			handlePrimaryButtonClick,
			handleSecondaryButtonClick,
			setCheckpointWarning,
			playSound,
		],
	)

	useEvent("message", handleMessage)

	const liveVisibleMessages = useMemo(() => {
		const next = filterVisibleMessagesIncremental(
			modifiedMessages,
			visibleInputRef.current,
			visibleOutputRef.current,
			task?.ts,
			everVisibleMessagesTsRef.current,
		)
		visibleInputRef.current = modifiedMessages
		visibleOutputRef.current = next
		return next
	}, [modifiedMessages, task])

	const bodyModifiedMessages = modifiedMessages
	const visibleMessages = liveVisibleMessages

	useEffect(() => {
		const cleanupInterval = setInterval(() => {
			const cache = everVisibleMessagesTsRef.current
			const current = visibleInputRef.current
			const visible = visibleOutputRef.current
			const currentMessageIds = new Set(current.map((m: ClineMessage) => m.ts))
			const viewportMessages = visible.slice(Math.max(0, visible.length - 100))
			const viewportMessageIds = new Set(viewportMessages.map((m: ClineMessage) => m.ts))

			cache.forEach((_value: boolean, key: number) => {
				if (!currentMessageIds.has(key) && !viewportMessageIds.has(key)) {
					cache.delete(key)
				}
			})
		}, 60000)

		return () => clearInterval(cleanupInterval)
	}, [])

	useDebounceEffect(
		() => {
			if (!isHidden && !sendingDisabled && !enableButtons) {
				textAreaRef.current?.focus()
			}
		},
		50,
		[isHidden, sendingDisabled, enableButtons],
	)

	useEffect(() => {
		// This ensures the first message is not read, future user messages are
		// labeled as `user_feedback`.
		if (lastMessage && messages.length > 1) {
			if (
				typeof lastMessage.text === "string" && // has text (must be string for startsWith)
				(lastMessage.say === "text" || lastMessage.say === "completion_result") && // is a text message
				!lastMessage.partial && // not a partial message
				typeof lastMessage.text === "string" && // kilocode_change: is a string
				!lastMessage.text.startsWith("{") // not a json object
			) {
				let text = lastMessage?.text || ""
				const mermaidRegex = /```mermaid[\s\S]*?```/g
				// remove mermaid diagrams from text
				text = text.replace(mermaidRegex, "")
				// remove markdown from text
				text = removeMd(text)

				// ensure message is not a duplicate of last read message
				if (text !== lastTtsRef.current) {
					try {
						playTts(text)
						lastTtsRef.current = text
					} catch (error) {
						console.error("Failed to execute text-to-speech:", error)
					}
				}
			}
		}

		// Update previous value.
		setWasStreaming(isStreaming)
	}, [isStreaming, lastMessage, wasStreaming, messages.length])

	// Find the FIRST browser session from the beginning to show ALL sessions.
	const browserSessionStartIndex = useMemo(() => {
		for (let i = 0; i < messages.length; i++) {
			if (messages[i].ask === "browser_action_launch") {
				return i
			}
		}
		return -1
	}, [messages])

	// Show globe toggle only when in a task that has a browser session (active or inactive)
	const showBrowserDockToggle = useMemo(
		() => Boolean(task && (browserSessionStartIndex !== -1 || isBrowserSessionActive)),
		[task, browserSessionStartIndex, isBrowserSessionActive],
	)

	const isBrowserSessionMessage = useCallback((message: ClineMessage): boolean => {
		// Only the launch ask should be hidden from chat (it's shown in the drawer header)
		if (message.type === "ask" && message.ask === "browser_action_launch") {
			return true
		}
		// browser_action_result messages are paired with browser_action and should not appear independently
		if (message.type === "say" && message.say === "browser_action_result") {
			return true
		}
		return false
	}, [])

	const groupedMessages = useMemo(() => {
		// Only filter out the launch ask and result messages - browser actions appear in chat.
		// Reuse the visible list when nothing needs hiding so streaming updates keep the same array.
		let result: ClineMessage[] = visibleMessages
		if (visibleMessages.some(isBrowserSessionMessage)) {
			result = visibleMessages.filter((msg) => !isBrowserSessionMessage(msg))
		}

		if (isCondensing) {
			return [
				...result,
				{
					type: "say",
					say: "condense_context",
					ts: Date.now(),
					partial: true,
				} as ClineMessage,
			]
		}
		return result
	}, [isCondensing, visibleMessages, isBrowserSessionMessage])

	const chatRowListMeta = useMemo(() => buildChatRowListMeta(bodyModifiedMessages), [bodyModifiedMessages])
	const previousTodosByTs = useMemo(() => buildPreviousTodosByTs(bodyModifiedMessages), [bodyModifiedMessages])

	// scrolling

	const scrollToBottomSmooth = useMemo(
		() =>
			debounce(() => virtuosoRef.current?.scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior: "smooth" }), 10, {
				immediate: true,
			}),
		[],
	)

	useEffect(() => {
		return () => {
			if (scrollToBottomSmooth && typeof (scrollToBottomSmooth as any).cancel === "function") {
				;(scrollToBottomSmooth as any).cancel()
			}
		}
	}, [scrollToBottomSmooth])

	const scrollToBottomAuto = useCallback(() => {
		virtuosoRef.current?.scrollTo({
			top: Number.MAX_SAFE_INTEGER,
			behavior: "auto", // Instant causes crash.
		})
	}, [])

	const scrollToLiveTail = useCallback(() => {
		if (followOutputFrameRef.current !== undefined) {
			window.cancelAnimationFrame(followOutputFrameRef.current)
			followOutputFrameRef.current = undefined
		}
		pinnedJumpTsRef.current = null
		stickyFollowRef.current = true
		wantLiveTailRef.current = true
		isAtBottomRef.current = true
		setIsAtBottom(true)
		setShowScrollToBottom(false)
		// A rail jump may have replaced the live tail with a historical focus
		// page. Scrolling the current Virtuoso list only reaches that page's
		// end; request the newest page (backward, no anchor) to restore the tail.
		if (transcriptHasNextPage) {
			requestTranscriptPage("backward")
		}
		scrollToBottomAuto()
	}, [requestTranscriptPage, scrollToBottomAuto, transcriptHasNextPage])

	const scrollToPinnedMessage = useCallback(
		(behavior: "auto" | "smooth" = "auto") => {
			const ts = pinnedJumpTsRef.current
			if (ts == null) {
				return
			}
			const index = groupedMessages.findIndex((message) => message.ts === ts)
			if (index < 0) {
				return
			}
			// Pin the first newly revealed visible row at the top. Pinning the
			// overlap landmark with align:end left a tall ChatRow filling the
			// viewport, so page-up looked unchanged.
			virtuosoRef.current?.scrollToIndex({ index, align: pinAlignRef.current, behavior })
		},
		[groupedMessages],
	)

	// kilocode_change start: coalesce streaming height changes into one bottom correction per frame
	const keepFollowingOutput = useCallback(() => {
		if (followOutputFrameRef.current !== undefined) {
			return
		}
		if (!stickyFollowRef.current || pinnedJumpTsRef.current != null) {
			return
		}

		// Hold the lock until after this turn. Sync rAF (and jsdom rAF
		// flushed by fake timers) would otherwise clear the lock, scroll,
		// re-enter from totalListHeightChanged, and recurse until OOM.
		followOutputFrameRef.current = window.requestAnimationFrame(() => {
			try {
				if (!stickyFollowRef.current || pinnedJumpTsRef.current != null) {
					return
				}
				scrollToBottomAuto()
			} finally {
				const unlock = () => {
					followOutputFrameRef.current = undefined
				}
				if (typeof queueMicrotask === "function") {
					queueMicrotask(unlock)
				} else {
					unlock()
				}
			}
		})
	}, [scrollToBottomAuto])

	useEffect(
		() => () => {
			if (followOutputFrameRef.current !== undefined) {
				window.cancelAnimationFrame(followOutputFrameRef.current)
			}
		},
		[],
	)
	// kilocode_change end

	// kilocode_change start
	// Animated "blink" to highlight a specific message. Used by the TaskTimeline
	const highlightClearTimerRef = useRef<NodeJS.Timeout | undefined>()
	const [highlightedMessageIndex, setHighlightedMessageIndex] = useState<number | null>(null)
	// kilocode_change start: parallel subagents & workspaces left rail + right panel
	const {
		cwd,
		parallelSessions,
		parallelWorkspaces,
		parallelFolders,
		parallelConversations,
		htmlApps,
		activeCommands,
	} = useExtensionState()
	const parallelSessionList = useMemo(
		() => Object.values(parallelSessions ?? {}).sort((a, b) => b.startedAt - a.startedAt),
		[parallelSessions],
	)
	const parallelWorkspaceList = useMemo(() => parallelWorkspaces ?? [], [parallelWorkspaces])
	const parallelFolderList = useMemo(() => parallelFolders ?? [], [parallelFolders])
	const parallelConversationList = useMemo(() => parallelConversations ?? [], [parallelConversations])
	const htmlAppList = useMemo(() => htmlApps ?? [], [htmlApps])
	const activeCommandList = useMemo(() => activeCommands ?? [], [activeCommands])
	const handleParallelSelect = useCallback(
		(id: string) => {
			const resolved = resolveParallelSelectTarget(id, parallelConversationList, parallelSessionList)
			if (resolved.kind === "conversation") {
				vscode.postMessage({ type: "parallel.selectConversation", text: resolved.targetId })
			}
		},
		[parallelConversationList, parallelSessionList],
	)
	// kilocode_change end

	const jumpToTimestamp = useCallback(
		(ts: number) => {
			if (followOutputFrameRef.current !== undefined) {
				window.cancelAnimationFrame(followOutputFrameRef.current)
				followOutputFrameRef.current = undefined
			}
			stickyFollowRef.current = false
			pinnedJumpTsRef.current = ts
			wantLiveTailRef.current = false
			pinAlignRef.current = "center"
			isAtBottomRef.current = false
			setShowScrollToBottom(true)
			setIsAtBottom(false)
			const localIndex = groupedMessages.findIndex((message) => message.ts === ts)
			if (localIndex >= 0) {
				setHighlightedMessageIndex(localIndex)
				scrollToPinnedMessage("auto")
			} else {
				// Head+tail omits the middle. Request a focused persisted window.
				requestTranscriptPage("backward", undefined, ts)
			}

			if (highlightClearTimerRef.current) {
				clearTimeout(highlightClearTimerRef.current)
			}
			highlightClearTimerRef.current = setTimeout(() => {
				setHighlightedMessageIndex(null)
				highlightClearTimerRef.current = undefined
			}, 1000)
		},
		[groupedMessages, requestTranscriptPage, scrollToPinnedMessage],
	)

	const handleMessageClick = useCallback(
		(index: number) => {
			const ts = groupedMessages[index]?.ts
			if (typeof ts === "number") {
				jumpToTimestamp(ts)
			}
		},
		[groupedMessages, jumpToTimestamp],
	)

	useEffect(() => {
		if (pinnedJumpTsRef.current != null) {
			scrollToPinnedMessage("auto")
			return
		}
		if (!wantLiveTailRef.current) {
			return
		}
		// The down-arrow may have been clicked while a rail-jump page was still
		// in flight. Retry until the resident window is the live tail, then pin.
		if (transcriptHasNextPage) {
			requestTranscriptPage("backward")
			return
		}
		wantLiveTailRef.current = false
		scrollToBottomAuto()
	}, [groupedMessages, requestTranscriptPage, scrollToBottomAuto, scrollToPinnedMessage, transcriptHasNextPage])

	// Cleanup highlight timer on unmount
	useEffect(() => {
		return () => {
			if (highlightClearTimerRef.current) {
				clearTimeout(highlightClearTimerRef.current)
			}
		}
	}, [])
	// kilocode_change end

	const handleSetExpandedRow = useCallback(
		(ts: number, expand?: boolean) => {
			setExpandedRows((prev: Record<number, boolean>) => ({
				...prev,
				[ts]: expand === undefined ? !prev[ts] : expand,
			}))
		},
		[setExpandedRows], // setExpandedRows is stable
	)

	// Scroll when user toggles certain rows.
	const toggleRowExpansion = useCallback(
		(ts: number) => {
			handleSetExpandedRow(ts)
			// The logic to set disableAutoScrollRef.current = true on expansion
			// is now handled by the useEffect hook that observes expandedRows.
		},
		[handleSetExpandedRow],
	)

	const handleRowHeightChange = useCallback(
		(isTaller: boolean) => {
			if (pinnedJumpTsRef.current != null) {
				scrollToPinnedMessage("auto")
				return
			}
			if (stickyFollowRef.current || isAtBottom) {
				if (isTaller) {
					scrollToBottomSmooth()
				} else {
					keepFollowingOutput()
				}
			}
		},
		[scrollToBottomSmooth, keepFollowingOutput, isAtBottom, scrollToPinnedMessage],
	)

	// kilocode_change start: only explicit upward input releases following; content
	// growth can temporarily move Virtuoso away from the bottom without user intent.
	useEffect(() => {
		stickyFollowRef.current = true
		pinnedJumpTsRef.current = null
		wantLiveTailRef.current = false
		pinAlignRef.current = "center"
	}, [task?.ts])

	const releaseOutputFollowing = useCallback((target: EventTarget | null) => {
		// kilocode_change: any deliberate user scroll inside the chat (wheel in
		// either direction, touch, keys) releases BOTH sticky-follow AND the
		// pinned jump target, so the user can freely scroll away from a rail
		// jump without being snapped back to the pinned message.
		const node = target as Node | null
		// kilocode_change start: keep sticky follow when the wheel is inside command output.
		if (
			node instanceof Element &&
			(node.closest(".independent-scroll") || node.closest("[data-independent-scroll]"))
		) {
			return
		}
		// kilocode_change end
		if (scrollContainerRef.current?.contains(node)) {
			stickyFollowRef.current = false
			pinnedJumpTsRef.current = null
			setShowScrollToBottom((prev) => prev || true)
		}
	}, [])
	const handleWheel = useCallback(
		(event: Event) => {
			const wheelEvent = event as WheelEvent
			// kilocode_change: release on BOTH directions — scrolling down away
			// from a pinned jump must also unpin, not only scrolling up.
			if (wheelEvent.deltaY !== 0) {
				releaseOutputFollowing(wheelEvent.target)
			}
		},
		[releaseOutputFollowing],
	)
	const handleTouchStart = useCallback((event: Event) => {
		lastTouchYRef.current = (event as TouchEvent).touches[0]?.clientY
	}, [])
	const handleTouchMove = useCallback(
		(event: Event) => {
			const touchY = (event as TouchEvent).touches[0]?.clientY
			// kilocode_change: direction-aware release — a finger moving toward
			// newer output (clientY decreasing) KEEPS following, only moving
			// toward older output (clientY increasing) releases. The old
			// both-directions release fought the established spec semantics
			// (see ChatView.spec "keeps following when a touch gesture moves
			// toward newer output"); pinned jumps are still freed when the
			// user reaches the bottom via atBottomStateChange.
			if (touchY !== undefined && lastTouchYRef.current !== undefined && touchY > lastTouchYRef.current) {
				releaseOutputFollowing(event.target)
			}
			lastTouchYRef.current = touchY
		},
		[releaseOutputFollowing],
	)
	const handlePointerDown = useCallback(
		(event: Event) => {
			const pointerEvent = event as PointerEvent
			const scroller = chatScrollerRef.current
			if (scroller && pointerEvent.target === scroller && pointerEvent.clientX >= scroller.clientWidth) {
				releaseOutputFollowing(pointerEvent.target)
			}
		},
		[releaseOutputFollowing],
	)
	const handleScrollKey = useCallback(
		(event: Event) => {
			const keyboardEvent = event as KeyboardEvent
			// kilocode_change: any arrow/page/home/end key releases a pinned jump,
			// not only upward ones.
			if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(keyboardEvent.key)) {
				releaseOutputFollowing(keyboardEvent.target)
			}
		},
		[releaseOutputFollowing],
	)
	useEvent("wheel", handleWheel, window, { passive: true })
	useEvent("touchstart", handleTouchStart, window, { passive: true })
	useEvent("touchmove", handleTouchMove, window, { passive: true })
	useEvent("pointerdown", handlePointerDown, window, { passive: true })
	useEvent("keydown", handleScrollKey, window)
	// kilocode_change end

	//kilocode_change
	// Effect to clear checkpoint warning when messages appear or task changes
	useEffect(() => {
		if (isHidden || !task) {
			setCheckpointWarning(undefined)
		}
	}, [modifiedMessages.length, isStreaming, isHidden, task])

	const placeholderText = task ? t("chat:typeMessage") : t("chat:typeTask")

	const switchToMode = useCallback(
		(modeSlug: string): void => {
			// Update local state and notify extension to sync mode change.
			setMode(modeSlug)

			// Send the mode switch message.
			vscode.postMessage({ type: "mode", text: modeSlug })
		},
		[setMode],
	)

	const handleSuggestionClickInRow = useCallback(
		(suggestion: SuggestionItem, event?: React.MouseEvent) => {
			// Mark that user has responded if this is a manual click (not auto-approval)
			if (event) {
				userRespondedRef.current = true
			}

			// Mark the current follow-up question as answered when a suggestion is clicked
			if (clineAsk === "followup" && !event?.shiftKey) {
				markFollowUpAsAnswered()
			}

			// kilocode_change: selecting a follow-up answer must never switch
			// mode or provider. Native ask_followup_question is strict and
			// requires a `mode` field, so models often fill a slug even when
			// the user only picked an answer. handleModeSwitch would then load
			// that mode's sticky provider profile.

			if (event?.shiftKey) {
				// Always append to existing text, don't overwrite
				setInputValue((currentValue: string) => {
					return currentValue !== "" ? `${currentValue} \n${suggestion.answer}` : suggestion.answer
				})
			} else {
				// Don't clear the input value when sending a follow-up choice
				// The message should be sent but the text area should preserve what the user typed
				const preservedInput = inputValueRef.current
				handleSendMessage(suggestion.answer, [])
				// Restore the input value after sending
				setInputValue(preservedInput)
			}
		},
		[handleSendMessage, setInputValue, clineAsk, markFollowUpAsAnswered],
	)

	const handleBatchFileResponse = useCallback(
		(response: { [key: string]: boolean }) => {
			// Handle batch file response, e.g., for file uploads
			vscode.postMessage({
				type: "askResponse",
				askResponse: "objectResponse",
				text: JSON.stringify(response),
				targetSessionId: focusedTaskTargetId(),
			})
		},
		[focusedTaskTargetId],
	)

	const itemContent = useCallback(
		(index: number, messageOrGroup: ClineMessage) => {
			const isLast = index === groupedMessages.length - 1

			// Check if this is a browser action message
			if (messageOrGroup.type === "say" && messageOrGroup.say === "browser_action") {
				const nextMessage = chatRowListMeta.nextBrowserActionResultByActionTs.get(messageOrGroup.ts)
				const actionIndex = (chatRowListMeta.browserActionIndexByTs.get(messageOrGroup.ts) ?? 0) + 1
				const totalActions = chatRowListMeta.browserActions.length

				return (
					<BrowserActionRow
						key={messageOrGroup.ts}
						message={messageOrGroup}
						nextMessage={nextMessage}
						actionIndex={actionIndex}
						totalActions={totalActions}
					/>
				)
			}

			// Check if this is a browser session status message
			if (messageOrGroup.type === "say" && messageOrGroup.say === "browser_session_status") {
				return <BrowserSessionStatusRow key={messageOrGroup.ts} message={messageOrGroup} />
			}

			// regular message
			return (
				<ChatRow
					key={messageOrGroup.ts}
					message={messageOrGroup}
					isExpanded={expandedRows[messageOrGroup.ts] || false}
					onToggleExpand={toggleRowExpansion} // This was already stabilized
					lastModifiedMessage={isLast ? chatRowListMeta.lastModifiedMessage : undefined}
					isLast={isLast}
					onHeightChange={handleRowHeightChange}
					isStreaming={isLast ? isStreaming : false}
					previousTodos={previousTodosByTs.get(messageOrGroup.ts)}
					onSuggestionClick={handleSuggestionClickInRow} // This was already stabilized
					onBatchFileResponse={handleBatchFileResponse}
					highlighted={highlightedMessageIndex === index} // kilocode_change: add highlight prop
					enableCheckpoints={enableCheckpoints} // kilocode_change
					isFollowUpAnswered={messageOrGroup.isAnswered === true || messageOrGroup.ts === currentFollowUpTs}
					isFollowUpAutoApprovalPaused={isFollowUpAutoApprovalPaused}
					editable={
						messageOrGroup.type === "ask" &&
						messageOrGroup.ask === "tool" &&
						(() => {
							let tool: any = {}
							try {
								tool = JSON.parse(messageOrGroup.text || "{}")
							} catch (_) {
								if (messageOrGroup.text?.includes("updateTodoList")) {
									tool = { tool: "updateTodoList" }
								}
							}
							return tool.tool === "updateTodoList" && enableButtons && !!primaryButtonText
						})()
					}
					hasCheckpoint={chatRowListMeta.hasCheckpoint}
				/>
			)
		},
		[
			expandedRows,
			toggleRowExpansion,
			chatRowListMeta,
			previousTodosByTs,
			groupedMessages.length,
			handleRowHeightChange,
			isStreaming,
			handleSuggestionClickInRow,
			handleBatchFileResponse,
			highlightedMessageIndex, // kilocode_change: add highlightedMessageIndex
			enableCheckpoints, // kilocode_change
			currentFollowUpTs,
			isFollowUpAutoApprovalPaused,
			enableButtons,
			primaryButtonText,
		],
	)

	// Function to handle mode switching
	const switchToNextMode = useCallback(() => {
		const allModes = getAllModes(customModes)
		const currentModeIndex = allModes.findIndex((m) => m.slug === mode)
		const nextModeIndex = (currentModeIndex + 1) % allModes.length
		// Update local state and notify extension to sync mode change
		switchToMode(allModes[nextModeIndex].slug)
	}, [mode, customModes, switchToMode])

	// Function to handle switching to previous mode
	const switchToPreviousMode = useCallback(() => {
		const allModes = getAllModes(customModes)
		const currentModeIndex = allModes.findIndex((m) => m.slug === mode)
		const previousModeIndex = (currentModeIndex - 1 + allModes.length) % allModes.length
		// Update local state and notify extension to sync mode change
		switchToMode(allModes[previousModeIndex].slug)
	}, [mode, customModes, switchToMode])

	// Add keyboard event handler
	const handleKeyDown = useCallback(
		(event: KeyboardEvent) => {
			// Check for Command/Ctrl + Period (with or without Shift)
			// Using event.key to respect keyboard layouts (e.g., Dvorak)
			if ((event.metaKey || event.ctrlKey) && event.key === ".") {
				event.preventDefault() // Prevent default browser behavior

				if (event.shiftKey) {
					// Shift + Period = Previous mode
					switchToPreviousMode()
				} else {
					// Just Period = Next mode
					switchToNextMode()
				}
			}
		},
		[switchToNextMode, switchToPreviousMode],
	)

	useEffect(() => {
		window.addEventListener("keydown", handleKeyDown)
		window.addEventListener("wheel", handleWheel, { passive: true }) // kilocode_change
		return () => {
			window.removeEventListener("keydown", handleKeyDown)
			window.removeEventListener("wheel", handleWheel) // kilocode_change
		}
	}, [handleKeyDown, handleWheel]) // kilocode_change

	useImperativeHandle(ref, () => ({
		acceptInput: () => {
			if (enableButtons && primaryButtonText) {
				handlePrimaryButtonClick(inputValue, selectedImages)
			} else if (!sendingDisabled && !isProfileDisabled && (inputValue.trim() || selectedImages.length > 0)) {
				handleSendMessage(inputValue, selectedImages)
			}
		},
		// kilocode_change start
		focusInput: () => {
			if (textAreaRef.current) {
				textAreaRef.current.focus()
			}
		},
		// kilocode_change end
	}))

	const handleCondenseContext = (taskId: string) => {
		if (isCondensing || sendingDisabled) {
			return
		}
		setIsCondensing(true)
		setSendingDisabled(true)
		vscode.postMessage({ type: "condenseTaskContextRequest", text: taskId })
	}

	// kilocode_change start
	// Control watchdog: a busy task must never render with zero actionable
	// controls. Two layers:
	// 1) Immediate: a pending ask (clineAsk) or a live shell keeps a fallback
	//    row alive even when ask broadcasts were lost and button texts are
	//    wiped (the exact "no buttons at all" freeze).
	// 2) Dead-letter timer: any primary/secondary click arms a timestamp plus
	//    the last message ts. If, after a grace period, no visible control has
	//    appeared AND the message list has not advanced, the host continuation
	//    was lost — force the fallback row so the user is never stranded.
	// Cancel-only while the focused row is live. Do not key this on
	// isActivelyRunning: a tool/command/followup approval keeps the host
	// loop live, and that flag would hide Approve/Reject behind Cancel.
	// isStreaming already covers command waits (isStreaming=false after
	// HTTP ends) via activeCommandCount / the live-loop branch above.
	const cancelSettledIdle = (didClickCancel || cancelSettledThisConversationRef.current) && isActivelyRunning !== true
	const liveCommandWait = activeCommandCount > 0 && !cancelSettledIdle && !hasFreshApiRequestAfterCommand
	const liveLoopCancelOnly =
		isStreaming ||
		// Tracked shells still own Cancel while this conversation has not
		// settled a user cancel. After pause, leftover IDs without exited
		// must not keep Cancel-only — isStreaming already returned false.
		(activeCommandCount > 0 && !cancelSettledIdle) ||
		// Keep Cancel during abort, but drop it the moment Resume/Terminate
		// (or any restored action) is ready. didClickCancel plus an omitted
		// isActivelyRunning used to deadlock this flag: Resume texts were
		// set, then hidden, so the settle effect never cleared the latch and
		// a latched watchdog stacked on top.
		(didClickCancel && !primaryButtonText && !secondaryButtonText)
	// Live command wait must still show 强制继续 beside Cancel. Do not
	// paint it over a pending approval (primary already set) or after
	// a later API turn (hasFreshApiRequestAfterCommand).
	const dispatchProceedFallbackVisible = liveCommandWait && !primaryButtonText
	const hasVisibleControl = !!(
		showScrollToBottom ||
		primaryButtonText ||
		secondaryButtonText ||
		// Live Cancel is already an actionable control. Do not let a frozen
		// isStreaming or an armed cancel latch hide it and then stack a
		// watchdog row on top of Resume/Terminate/Cancel.
		liveLoopCancelOnly
	)
	const lastMessageIsSettledCompletion =
		!!lastMessage &&
		lastMessage.partial !== true &&
		(lastMessage.say === "completion_result" || lastMessage.ask === "completion_result")
	// kilocode_change: dispatch-wait Proceed fallback is liveCommandWait
	// above. Do not redeclare it as false — that hid 强制继续 on a live
	// shell (Cancel-only). Historical answered-ask transcripts still
	// cannot keep force-continue after the host is idle because
	// liveCommandWait requires activeCommandCount and !cancelSettledIdle.
	// (deadLetter refs/state/armDeadLetterWatchdog are declared at the top of
	// the component so click handlers can arm them before this derivation.)
	// Resolve the armed timer. Host progress is defined strictly: streaming
	// resumed, a NEW ask arrived (ts differs from the one visible at arm
	// time), or the task settled. A mere re-derivation that refills button
	// texts from the SAME lingering ask is NOT progress — the ask the user
	// just answered must not disarm the watchdog; only the grace window
	// rebasing keeps it honest, and true silence fires the fallback row.
	// The cancel-click path is special: late output is not an acknowledgement.
	// Keep recovery armed until streaming ends or the task settles.
	useEffect(() => {
		if (deadLetterArmedAtRef.current === undefined) {
			return
		}
		const occupied = !!(liveLoopCancelOnly || primaryButtonText || secondaryButtonText)
		const latest = messagesRef.current.at(-1)
		const hostMadeProgress = deadLetterCancelArmedRef.current
			? lastMessageIsSettledCompletion
			: isStreaming ||
				lastMessageIsSettledCompletion ||
				(latest?.type === "ask" && latest.ts !== deadLetterArmedAskTsRef.current)
		if (hostMadeProgress || lastMessageIsSettledCompletion) {
			deadLetterArmedAtRef.current = undefined
			deadLetterCancelArmedRef.current = false
			if (deadLetterForceControls) {
				setDeadLetterForceControls(false)
			}
			return
		}
		// A real action row is already on screen. Never latch a second row on
		// top of it. Do not disarm the arm timestamp while occupied: clicking
		// Resume still paints the same ask until the host drops it, and that
		// click must keep the grace window running.
		if (deadLetterForceControls) {
			if (occupied) {
				deadLetterArmedAtRef.current = undefined
				deadLetterCancelArmedRef.current = false
				setDeadLetterForceControls(false)
			}
			return
		}
		if (occupied) {
			return
		}
		deadLetterLastMsgTsRef.current = latest?.ts
		const delay = deadLetterCancelArmedRef.current
			? Math.max(0, DEAD_LETTER_GRACE_MS - (Date.now() - (deadLetterArmedAtRef.current ?? 0)))
			: DEAD_LETTER_GRACE_MS
		// Grace already elapsed: latch once. A 0-delay timer re-enters this
		// effect under fake timers (advanceTimersByTime flushes the new
		// timeout in the same turn) and OOMs.
		if (delay === 0) {
			if (!lastMessageIsSettledCompletion) {
				setDeadLetterForceControls(true)
			}
			return
		}
		const timer = setTimeout(() => {
			if (liveLoopCancelOnly || primaryButtonText || secondaryButtonText) {
				return
			}
			const nowLatest = messagesRef.current.at(-1)
			if (
				(deadLetterCancelArmedRef.current ||
					(nowLatest?.ts === deadLetterLastMsgTsRef.current && !isStreaming)) &&
				!lastMessageIsSettledCompletion
			) {
				setDeadLetterForceControls(true)
			}
		}, delay)
		return () => clearTimeout(timer)
	}, [
		hasVisibleControl,
		liveLoopCancelOnly,
		primaryButtonText,
		secondaryButtonText,
		lastMessage?.ts,
		deadLetterForceControls,
		isStreaming,
		lastMessageIsSettledCompletion,
		deadLetterGeneration,
		task?.ts,
	])
	const watchdogControlsVisible =
		!lastMessageIsSettledCompletion &&
		isActivelyRunning !== true &&
		!primaryButtonText &&
		!secondaryButtonText &&
		!liveLoopCancelOnly &&
		// Frozen isStreaming is already liveLoopCancelOnly (clickable Cancel).
		// Never stack this fallback on Cancel, Resume, or Terminate.
		// A restored clineAsk after switching chats is that conversation's own
		// ask, not a dead-letter stall. Only the armed watchdog may paint
		// Force Continue; otherwise switching into an idle chat keeps the
		// leftover button forever.
		deadLetterForceControls
	// kilocode_change end

	// kilocode_change start: cancel-stuck hard recovery.
	// After a cancel click, if streaming never ends the action row used to
	// gray Cancel forever and then paint a second watchdog Cancel on top of
	// Resume. Keep the live Cancel clickable for a repeat attempt; do not
	// stack a fallback row while that button is already on screen.
	const cancelPendingStuck = liveLoopCancelOnly && !lastMessageIsSettledCompletion
	// kilocode_change end

	// kilocode_change: drop the cancel latch after the host is idle.
	// Waiting for Resume text first deadlocked: didClickCancel pinned
	// Cancel-only, and lastMessage was often leftover partial, not
	// resume_task, so the restored actions never appeared.
	// Leftover shell IDs without exited must not keep the latch: host idle
	// is the authority. Tombstone them so a late started replay cannot
	// resurrect Cancel-only.
	useEffect(() => {
		if (!didClickCancel) return
		if (isActivelyRunning === true) return
		cancelSettledThisConversationRef.current = true
		if (activeCommandExecutionIdsRef.current.size > 0) {
			for (const id of activeCommandExecutionIdsRef.current) {
				settledCommandExecutionIdsRef.current.add(id)
			}
			activeCommandExecutionIdsRef.current.clear()
			commandExitBarrierRef.current = true
			setActiveCommandCount(0)
		}
		setDidClickCancel(false)
	}, [didClickCancel, isActivelyRunning])
	const areButtonsVisible = showScrollToBottom || primaryButtonText || secondaryButtonText || liveLoopCancelOnly

	const showTelemetryBanner = telemetrySetting === "unset" // kilocode_change

	return (
		<div
			data-testid="chat-view"
			className={
				isHidden
					? "hidden"
					: "fixed top-0 left-0 right-0 max-w-5xl mx-auto bottom-0 flex flex-row min-h-0 overflow-hidden" // kilocode_change; add max-w-5xl + parallel rails
			}>
			{/* kilocode_change start: parallel subagents & workspaces */}
			<ParallelRail
				sessions={parallelSessionList}
				workspaces={parallelWorkspaceList}
				folders={parallelFolderList}
				conversations={parallelConversationList}
				htmlApps={htmlAppList}
				activeCommands={activeCommandList}
				activeConversationId={parallelActiveConversationId}
				currentFolderPath={cwd}
				onSelect={handleParallelSelect}
			/>
			{/* min-h-0 is mandatory: without it this column's min-height:auto grows
			    to the 800-row ChatRow stack, Virtuoso thinks the viewport is the
			    full transcript, and Markdown/Shiki amplify ~2MB into ~4GB. */}
			<div className="flex flex-col flex-1 min-h-0 min-w-0 h-full">
				<WorkspaceBar />
				{/* kilocode_change end */}
				{(showAnnouncement || showAnnouncementModal) && (
					<Announcement
						hideAnnouncement={() => {
							if (showAnnouncementModal) {
								setShowAnnouncementModal(false)
							}
							if (showAnnouncement) {
								hideAnnouncement()
							}
						}}
					/>
				)}
				{task ? (
					<>
						{/* kilocode_change start */}
						{/* <TaskHeader
						task={task}
						tokensIn={apiMetrics.totalTokensIn}
						tokensOut={apiMetrics.totalTokensOut}
						cacheWrites={apiMetrics.totalCacheWrites}
						cacheReads={apiMetrics.totalCacheReads}
						totalCost={apiMetrics.totalCost}
						aggregatedCost={
							currentTaskItem?.id && aggregatedCostsMap.has(currentTaskItem.id)
								? aggregatedCostsMap.get(currentTaskItem.id)!.totalCost
								: undefined
						}
						hasSubtasks={
							!!(
								currentTaskItem?.id &&
								aggregatedCostsMap.has(currentTaskItem.id) &&
								aggregatedCostsMap.get(currentTaskItem.id)!.childrenCost > 0
							)
						}
						costBreakdown={
							currentTaskItem?.id && aggregatedCostsMap.has(currentTaskItem.id)
								? getCostBreakdownIfNeeded(aggregatedCostsMap.get(currentTaskItem.id)!, {
										own: t("common:costs.own"),
										subtasks: t("common:costs.subtasks"),
									})
								: undefined
						}
						contextTokens={apiMetrics.contextTokens}
						buttonsDisabled={sendingDisabled}
						handleCondenseContext={handleCondenseContext}
						todos={latestTodos}
					/> */}
						<KiloTaskHeader
							task={task}
							tokensIn={apiMetrics.totalTokensIn}
							tokensOut={apiMetrics.totalTokensOut}
							cacheWrites={apiMetrics.totalCacheWrites}
							cacheReads={apiMetrics.totalCacheReads}
							totalCost={apiMetrics.totalCost}
							contextTokens={apiMetrics.contextTokens}
							buttonsDisabled={sendingDisabled}
							handleCondenseContext={handleCondenseContext}
							onClose={handleTaskCloseButtonClick}
							groupedMessages={groupedMessages}
							onMessageClick={handleMessageClick}
							isTaskActive={sendingDisabled}
							todos={latestTodos}
						/>
						{/* kilocode_change start */}

						{hasSystemPromptOverride && (
							<div className="px-3">
								<SystemPromptWarning />
							</div>
						)}

						{checkpointWarning && (
							<div className="px-3">
								<CheckpointWarning warning={checkpointWarning} />
							</div>
						)}
					</>
				) : (
					<div className="flex-1 min-h-0 overflow-y-auto flex flex-col gap-4 relative">
						{/* Moved Task Bar Header Here */}
						{taskHistoryFullLength !== 0 && (
							<div className="flex text-vscode-descriptionForeground w-full mx-auto px-5 pt-3">
								<div className="flex items-center gap-1 cursor-pointer" onClick={toggleExpanded}>
									{taskHistoryFullLength < 10 && (
										<span className={`font-medium text-xs `}>{t("history:recentTasks")}</span>
									)}
									<span
										className={`codicon  ${isExpanded ? "codicon-eye" : "codicon-eye-closed"} scale-90`}
									/>
								</div>
							</div>
						)}
						{/* kilocode_change: commercial organization selector removed from Deeptask. */}
						{/* kilocode_change start: changed the classes to support notifications */}
						<div className="w-full h-full flex flex-col gap-4 px-3.5 transition-all duration-300">
							{/* kilocode_change end */}
							{/* Version indicator in top-right corner - only on welcome screen */}
							{/* kilocode_change: do not show */}
							{/* <VersionIndicator
							onClick={() => setShowAnnouncementModal(true)}
							className="absolute top-2 right-3 z-10"
						/>

						<RooHero /> */}

							{/* kilocode_change start: KilocodeNotifications + Layout fixes */}
							{showTelemetryBanner && <TelemetryBanner />}
							{!showTelemetryBanner && (
								<div className={taskHistoryFullLength === 0 ? "mt-10" : undefined}>
									<KilocodeNotifications />
								</div>
							)}
							<div className="flex flex-grow flex-col justify-center gap-2">
								<KiloLogo />
								{/* kilocode_change end */}
								<p className="text-vscode-editor-foreground leading-normal font-vscode-font-family text-center text-balance max-w-[380px] mx-auto my-0">
									<Trans
										i18nKey="chat:about"
										components={{
											DocsLink: (
												<a
													href={buildDocLink("", "welcome")}
													target="_blank"
													rel="noopener noreferrer">
													the docs
												</a>
											),
										}}
									/>
								</p>
								{/* kilocode_change start: prominent repository Star CTA */}
								<div className="flex justify-center my-1">
									<GitHubStarButton className="min-w-[210px] justify-center font-semibold" />
								</div>
								{/* kilocode_change end */}
								<IdeaSuggestionsBox /> {/* kilocode_change */}
								{/*<div className="mb-2.5">
								{cloudIsAuthenticated || taskHistory.length < 4 ? <RooTips /> : <RooCloudCTA />}
							</div> kilocode_change: do not show */}
								{/* Show the task history preview if expanded and tasks exist */}
								{taskHistoryFullLength > 0 && isExpanded && (
									<HistoryPreview taskHistoryVersion={taskHistoryVersion} />
								)}
								{/* kilocode_change start: KilocodeNotifications + Layout fixes */}
							</div>
							{/* kilocode_change end */}
						</div>
					</div>
				)}

				{/*
			// Flex layout explanation:
			// 1. Content div above uses flex: "1 1 0" to:
			//    - Grow to fill available space (flex-grow: 1)
			//    - Shrink when AutoApproveMenu needs space (flex-shrink: 1)
			//    - Start from zero size (flex-basis: 0) to ensure proper distribution
			//    minHeight: 0 allows it to shrink below its content height
			//
			// 2. AutoApproveMenu uses flex: "0 1 auto" to:
			//    - Not grow beyond its content (flex-grow: 0)
			//    - Shrink when viewport is small (flex-shrink: 1)
			//    - Use its content size as basis (flex-basis: auto)
			//    This ensures it takes its natural height when there's space
			//    but becomes scrollable when the viewport is too small
			*/}
				{/* kilocode_change: added settings toggle for this */}
				{!task && showAutoApproveMenu && (
					<div className="mb-1 flex-initial min-h-0">
						<AutoApproveMenu />
					</div>
				)}

				{task && (
					<>
						<div className="grow flex flex-row min-h-0">
							<UserMessageRail
								messages={groupedMessages}
								ticks={userMessageRail}
								totalCount={transcriptLength}
								onJump={jumpToTimestamp}
							/>
							<div className="grow flex flex-col min-h-0" ref={scrollContainerRef}>
								{/* kilocode_change: Virtuoso only virtualizes when its viewport is height-bounded.
								    A non-flex flex-auto wrapper lets the list grow with content and mounts every ChatRow.
								    defaultItemHeight is required: without a seed height Virtuoso measures every
								    ChatRow on first paint and Markdown/Shiki inflate the 800-row tail into GBs. */}
								<div className="flex-1 min-h-0 overflow-hidden">
									<Virtuoso
										ref={virtuosoRef}
										scrollerRef={(element) => {
											chatScrollerRef.current = element instanceof HTMLElement ? element : null
										}}
										key={task.ts}
										className="scrollable h-full overflow-y-scroll mb-1"
										style={{ height: "100%" }}
										defaultItemHeight={72}
										increaseViewportBy={{ top: 240, bottom: 240 }}
										data={groupedMessages}
										computeItemKey={(_index, message) => message.ts}
										itemContent={itemContent}
										followOutput={(isAtBottom: boolean) => {
											if (pinnedJumpTsRef.current != null) {
												return false
											}
											return isAtBottom || stickyFollowRef.current
										}}
										// kilocode_change: cover same-message streaming and asynchronous Markdown reflow
										totalListHeightChanged={keepFollowingOutput}
										atTopStateChange={(isAtTop: boolean) => {
											if (isAtTop && transcriptHasPreviousPage) {
												requestTranscriptPage(
													"backward",
													Math.max(0, (transcriptWindowStartIndex ?? 0) - 1),
												)
											}
										}}
										atBottomStateChange={(isAtBottom: boolean) => {
											// kilocode_change: a rail jump pins a message. Virtuoso can
											// still report atBottom=true (stale callback, short list,
											// center-align near the end, or a focused page that fits).
											// Do not treat that as "user returned to bottom" or the pin
											// is cleared and sticky follow yanks the viewport.
											if (pinnedJumpTsRef.current != null) {
												if (isAtBottom) {
													setShowScrollToBottom(true)
													return
												}
												isAtBottomRef.current = false
												setIsAtBottom(false)
												setShowScrollToBottom(true)
												return
											}
											if (isAtBottom && transcriptHasNextPage) {
												requestTranscriptPage(
													"forward",
													(transcriptWindowStartIndex ?? 0) + messages.length,
												)
											}
											isAtBottomRef.current = isAtBottom
											setIsAtBottom(isAtBottom)
											if (!isAtBottom) {
												setShowScrollToBottom(true)
												return
											}
											pinnedJumpTsRef.current = null
											stickyFollowRef.current = true
											setShowScrollToBottom(false)
										}}
										atBottomThreshold={10}
										initialTopMostItemIndex={(() => {
											const pinnedTs = pinnedJumpTsRef.current
											const pinnedIndex =
												pinnedTs == null
													? -1
													: groupedMessages.findIndex((message) => message.ts === pinnedTs)
											if (pinnedIndex >= 0) {
												return { index: pinnedIndex, align: pinAlignRef.current }
											}
											return Math.max(0, groupedMessages.length - 1)
										})()}
									/>
								</div>
							</div>
						</div>
						<div className={`flex-initial min-h-0 ${!areButtonsVisible ? "mb-1" : ""}`}>
							{/* kilocode_change: added settings toggle for this */}
							{showAutoApproveMenu && <AutoApproveMenu />}
						</div>
						{areButtonsVisible && (
							<div
								className={`flex h-9 items-center mb-1 px-[15px] ${
									showScrollToBottom
										? "opacity-100"
										: enableButtons || (isStreaming && !didClickCancel) // kilocode_change
											? "opacity-100"
											: "opacity-50"
								}`}>
								{/* kilocode_change start
							    Keep Cancel available while streaming even if the user scrolled
							    up. Replacing the whole action row with only scroll-to-bottom
							    made post-force-continue reasoning turns unstoppable. */}
								{showScrollToBottom && (
									<StandardTooltip content={t("chat:scrollToBottom")}>
										<Button
											className={isStreaming ? "flex-1 mr-[6px]" : "flex-[2]"}
											data-testid="scroll-to-bottom"
											onClick={() => {
												// A rail jump may have replaced the live tail with a
												// historical focus page. Restore the newest page, then
												// pin to the true conversation end.
												scrollToLiveTail()
											}}>
											<span className="codicon codicon-chevron-down"></span>
										</Button>
									</StandardTooltip>
								)}
								{!showScrollToBottom && (
									<>
										{/* kilocode_change: Cancel while the focused API loop is
											    live. Force-continue is command-wait only: leftover
											    proceedWhileRunning text must not keep the button
											    after the shell exits or the API turn starts. */}
										{((primaryButtonText &&
											!liveLoopCancelOnly &&
											primaryButtonText !== t("chat:proceedWhileRunning.title")) ||
											liveCommandWait ||
											dispatchProceedFallbackVisible) && (
											<StandardTooltip
												content={
													primaryButtonText === t("chat:retry.title")
														? t("chat:retry.tooltip")
														: primaryButtonText === t("chat:save.title")
															? t("chat:save.tooltip")
															: primaryButtonText === t("chat:approve.title")
																? t("chat:approve.tooltip")
																: primaryButtonText === t("chat:runCommand.title")
																	? t("chat:runCommand.tooltip")
																	: primaryButtonText === t("chat:startNewTask.title")
																		? t("chat:startNewTask.tooltip")
																		: primaryButtonText ===
																			  t("chat:resumeTask.title")
																			? t("chat:resumeTask.tooltip")
																			: primaryButtonText ===
																				  t("chat:proceedAnyways.title")
																				? t("chat:proceedAnyways.tooltip")
																				: primaryButtonText ===
																					  t(
																							"chat:proceedWhileRunning.title",
																					  )
																					? t(
																							"chat:proceedWhileRunning.tooltip",
																						)
																					: undefined
												}>
												<Button
													disabled={
														!(
															enableButtons ||
															dispatchProceedFallbackVisible ||
															liveCommandWait
														)
													}
													className={
														secondaryButtonText || isStreaming
															? "flex-1 mr-[6px]"
															: "flex-[2] mr-0"
													}
													onClick={() =>
														handlePrimaryButtonClick(inputValue, selectedImages)
													}>
													{primaryButtonText || t("chat:proceedWhileRunning.title")}
												</Button>
											</StandardTooltip>
										)}
									</>
								)}
								{(liveLoopCancelOnly || (!showScrollToBottom && secondaryButtonText)) && (
									<StandardTooltip
										content={
											liveLoopCancelOnly
												? t("chat:cancel.tooltip")
												: secondaryButtonText === t("chat:startNewTask.title")
													? t("chat:startNewTask.tooltip")
													: secondaryButtonText === t("chat:reject.title")
														? t("chat:reject.tooltip")
														: secondaryButtonText === t("chat:terminate.title")
															? t("chat:terminate.tooltip")
															: secondaryButtonText === t("chat:killCommand.title")
																? t("chat:killCommand.tooltip")
																: undefined
										}>
										<Button
											disabled={
												liveLoopCancelOnly ? false : !enableButtons && !cancelPendingStuck
											}
											className={
												liveLoopCancelOnly
													? showScrollToBottom
														? "flex-1 ml-0"
														: // kilocode_change: when the primary button also renders
															// (command_output ask: Proceed-While-Running + Cancel),
															// keep the pair symmetric 1:1 with the shared 6px gap.
															// The old flex-[2] made Cancel twice as wide as the
															// proceed button — the reported asymmetry.
															// DEFECT S6: the S5 dispatch-wait Proceed fallback is
															// the same situation (a flex-1 sibling rendering next
															// to Cancel) — include it so the pair stays 1:1 there
															// too instead of falling into the lone-wide-cancel
															// flex-[2] branch.
															primaryButtonText || dispatchProceedFallbackVisible
															? "flex-1 ml-[6px]"
															: "flex-[2] ml-0"
													: "flex-1 ml-[6px]"
											}
											onClick={() =>
												liveLoopCancelOnly
													? handleSecondaryButtonClick()
													: handleSecondaryButtonClick(inputValue, selectedImages)
											}>
											{liveLoopCancelOnly ? t("chat:cancel.title") : secondaryButtonText}
										</Button>
									</StandardTooltip>
								)}
								{/* kilocode_change end */}
							</div>
						)}
					</>
				)}

				{/* kilocode_change start
				    Control watchdog fallback row: Cancel only. Proceed / Force
				    Continue leaked across conversation switches and was clicked
				    as a substitute for Cancel. */}
				{watchdogControlsVisible && !primaryButtonText && !secondaryButtonText && (
					<div className="flex h-9 items-center mb-1 px-[15px]" data-testid="watchdog-controls">
						<StandardTooltip content={t("chat:cancel.tooltip")}>
							<Button
								data-testid="watchdog-cancel"
								className="flex-1"
								onClick={() => handleWatchdogCancel()}>
								{t("chat:cancel.title")}
							</Button>
						</StandardTooltip>
					</div>
				)}
				{/* kilocode_change end */}

				{/* kilocode_change: waiting/queued message cards are intentionally absent. */}
				<ChatTextArea
					ref={textAreaRef}
					inputValue={inputValue}
					setInputValue={setInputValue}
					sendingDisabled={disableChatSubmit}
					selectApiConfigDisabled={false} // kilocode_change: keep provider switching available while streaming
					placeholderText={placeholderText}
					selectedImages={selectedImages}
					setSelectedImages={setSelectedImages}
					onSend={() => handleSendMessage(inputValue, selectedImages)}
					onSelectImages={selectImages}
					shouldDisableImages={shouldDisableImages}
					onHeightChange={() => {
						if (pinnedJumpTsRef.current != null) {
							scrollToPinnedMessage("auto")
							return
						}
						if (stickyFollowRef.current || isAtBottom) {
							keepFollowingOutput()
						}
					}}
					mode={mode}
					setMode={setMode}
					modeShortcutText={modeShortcutText}
					sendMessageOnEnter={sendMessageOnEnter} // kilocode_change
					showBrowserDockToggle={showBrowserDockToggle}
				/>
				{/* kilocode_change: added settings toggle the profile and model selection */}
				<BottomControls showApiConfig />
				{/* kilocode_change: end */}

				{/* kilocode_change: disable {isProfileDisabled && (
				<div className="px-3">
					<ProfileViolationWarning />
				</div>
			)} */}
			</div>
			{/* kilocode_change: subagent conversations reuse the main chat, not a side process panel */}
			<div id="roo-portal" />
			{/* kilocode_change: disable  */}
			{/* <CloudUpsellDialog open={isUpsellOpen} onOpenChange={closeUpsell} onConnect={handleConnect} /> */}

			{/* kilocode_change: Review mode scope selector */}
			<ReviewScopeSelector
				open={showReviewScopeSelector}
				onOpenChange={setShowReviewScopeSelector}
				scopeInfo={reviewScopeInfo}
			/>
			{/* kilocode_change: screenshot overlay annotation editor */}
			<ScreenshotAnnotateOverlay
				image={screenshotAnnotateImage}
				onClose={() => setScreenshotAnnotateImage(null)}
				onAddToChat={({ image, prompt }) => {
					setSelectedImages((prevImages: string[]) =>
						appendImages(prevImages, [image], MAX_IMAGES_PER_MESSAGE),
					)
					if (prompt) {
						const next = inputValueRef.current ? `${inputValueRef.current}\n${prompt}` : prompt
						inputValueRef.current = next
						setInputValue(next)
					}
					setScreenshotAnnotateImage(null)
				}}
			/>
		</div>
	)
}

const ChatView = forwardRef(ChatViewComponent)

export default ChatView
