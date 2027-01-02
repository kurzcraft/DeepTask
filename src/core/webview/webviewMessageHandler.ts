import { safeWriteJson } from "../../utils/safeWriteJson"
import * as path from "path"
import * as os from "os"
import * as fs from "fs/promises"
import { writeLastNewConversation } from "../kilocode/parallel/lastNewConversation"
import {
	getRooDirectoriesForCwd,
	getGlobalRooDirectory, // kilocode_change: unified config dir
	getProjectRooDirectoryForCwd, // kilocode_change: unified config dir
} from "../../services/roo-config/index.js"
import pWaitFor from "p-wait-for"
import * as vscode from "vscode"
// kilocode_change start
import axios from "axios"
import { fastApplyApiProviderSchema, getKiloUrlFromToken, isGlobalStateKey } from "@roo-code/types"
import { getAppUrl } from "@roo-code/types"
import {
	MaybeTypedWebviewMessage,
	ProfileData,
	SeeNewChangesPayload,
	TaskHistoryRequestPayload,
	TasksByIdRequestPayload,
	UpdateGlobalStateMessage,
} from "../../shared/WebviewMessage"
// kilocode_change end

import {
	type Language,
	type GlobalState,
	type ClineMessage,
	type TelemetrySetting,
	type UserSettingsConfig,
	type ModelRecord,
	type WebviewMessage,
	TelemetryEventName,
	// kilocode_change start
	ghostServiceSettingsSchema,
	fastApplyModelSchema,
	zaiApiLineConfigs,
	// kilocode_change end
	DEFAULT_CHECKPOINT_TIMEOUT_SECONDS,
	RooCodeSettings,
	ExperimentId,
	checkoutDiffPayloadSchema,
	checkoutRestorePayloadSchema,
	requestCheckpointRestoreApprovalPayloadSchema, // kilocode_change
} from "@roo-code/types"
import { customToolRegistry } from "@roo-code/core"
import { CloudService } from "@roo-code/cloud"
import { TelemetryService } from "@roo-code/telemetry"

import { type ApiMessage } from "../task-persistence/apiMessages"
import { readTaskMessages, readUiMessagesPage, saveTaskMessages, UI_MESSAGE_PAGE_LIMITS } from "../task-persistence"
import { GlobalFileNames } from "../../shared/globalFileNames"
import { getTaskDirectoryPath } from "../../utils/storage"

import { ClineProvider } from "./ClineProvider"
import { BrowserSessionPanelManager } from "./BrowserSessionPanelManager"
import { handleCheckpointRestoreOperation } from "./checkpointRestoreHandler"
import { generateErrorDiagnostics } from "./diagnosticsHandler"
import { changeLanguage, t } from "../../i18n"
import { Package } from "../../shared/package"
import { type RouterName, toRouterName } from "../../shared/api"
import { MessageEnhancer } from "./messageEnhancer"

import { checkExistKey } from "../../shared/checkExistApiConfig"
import { experimentDefault } from "../../shared/experiments"
import { Terminal } from "../../integrations/terminal/Terminal"
import { TerminalRegistry } from "../../integrations/terminal/TerminalRegistry" // kilocode_change
import { openFile } from "../../integrations/misc/open-file"
import { openHtmlAppInEditor } from "../../activate/htmlAppsExplorer"
import { openImage, saveImage } from "../../integrations/misc/image-handler"
import { selectImages } from "../../integrations/misc/process-images"
import { captureScreenshotWithComment } from "../../integrations/misc/capture-screenshot"
import { getTheme } from "../../integrations/theme/getTheme"
import { discoverChromeHostUrl, tryChromeHostUrl } from "../../services/browser/browserDiscovery"
import { searchWorkspaceFiles } from "../../services/search/file-search"
import { fileExistsAtPath } from "../../utils/fs"
import { playTts, setTtsEnabled, setTtsSpeed, stopTts } from "../../utils/tts"
import { playLinuxSound } from "../../integrations/audio/playSound" // kilocode_change
import { showSystemNotification } from "../../integrations/notifications" // kilocode_change
import { singleCompletionHandler } from "../../utils/single-completion-handler" // kilocode_change
import { searchCommits } from "../../utils/git"
import { exportSettings, importSettingsWithFeedback } from "../config/importExport"
import { getOpenAiModels } from "../../api/providers/openai"
import { getVsCodeLmModels } from "../../api/providers/vscode-lm"
import { openMention } from "../mentions"
import { resolveImageMentions } from "../mentions/resolveImageMentions"
import { RooIgnoreController } from "../ignore/RooIgnoreController"
import { getWorkspacePath } from "../../utils/path"
import { Mode, defaultModeSlug } from "../../shared/modes"
import { getModels, flushModels } from "../../api/providers/fetchers/modelCache"
import { GetModelsOptions } from "../../shared/api"
import { generateSystemPrompt } from "./generateSystemPrompt"
import { getCommand } from "../../utils/commands"
import { toggleWorkflow, toggleRule, createRuleFile, deleteRuleFile } from "./kilorules"
import { mermaidFixPrompt } from "../prompts/utilities/mermaid" // kilocode_change
// kilocode_change start
import {
	fetchKilocodeNotificationsHandler,
	deviceAuthMessageHandler,
} from "../kilocode/webview/webviewMessageHandlerUtils"
import { GhostServiceManager } from "../../services/ghost/GhostServiceManager"
import { handleChatCompletionRequest } from "../../services/ghost/chat-autocomplete/handleChatCompletionRequest"
import { handleChatCompletionAccepted } from "../../services/ghost/chat-autocomplete/handleChatCompletionAccepted"
// kilocode_change end

const ALLOWED_VSCODE_SETTINGS = new Set(["terminal.integrated.inheritEnv"])

function isLiveTerminalSession(task: { terminalProcess?: { hasCompleted?: boolean } }): boolean {
	// ExecuteCommandTool keeps terminalProcess for a short persistence budget
	// after the shell exits. isHot stays true for a few seconds of compile
	// detection and must not keep intercepting chat sends as terminal stdin.
	return !!task.terminalProcess && task.terminalProcess.hasCompleted !== true
}

import { MarketplaceManager, MarketplaceItemType } from "../../services/marketplace"
import { UsageTracker } from "../../utils/usage-tracker" // kilocode_change
import { seeNewChanges } from "../checkpoints/kilocode/seeNewChanges" // kilocode_change
import { getTaskHistory } from "../../shared/kilocode/getTaskHistory" // kilocode_change
import { fetchAndRefreshOrganizationModesOnStartup, refreshOrganizationModes } from "./kiloWebviewMessgeHandlerHelpers" // kilocode_change
import { getSapAiCoreDeployments } from "../../api/providers/fetchers/sap-ai-core" // kilocode_change
import { AutoPurgeScheduler } from "../../services/auto-purge" // kilocode_change
import { setPendingTodoList } from "../tools/UpdateTodoListTool"
import { ManagedIndexer } from "../../services/code-index/managed/ManagedIndexer"
import { SessionManager } from "../../shared/kilocode/cli-sessions/core/SessionManager" // kilocode_change
import { getEffectiveTelemetrySetting } from "../kilocode/wrapper"

export const webviewMessageHandler = async (
	provider: ClineProvider,
	message: MaybeTypedWebviewMessage, // kilocode_change switch to MaybeTypedWebviewMessage for better type-safety
	marketplaceManager?: MarketplaceManager,
) => {
	// Utility functions provided for concise get/update of global state via contextProxy API.
	const getGlobalState = <K extends keyof GlobalState>(key: K) => provider.contextProxy.getValue(key)
	const updateGlobalState = async <K extends keyof GlobalState>(key: K, value: GlobalState[K]) =>
		await provider.contextProxy.setValue(key, value)

	const getCurrentCwd = () => {
		return provider.getCurrentTask()?.cwd || provider.cwd
	}

	/**
	 * Resolves image file mentions in incoming messages.
	 * Matches read_file behavior: respects size limits and model capabilities.
	 */
	const resolveIncomingImages = async (payload: { text?: string; images?: string[] }) => {
		const text = payload.text ?? ""
		const images = payload.images
		const currentTask = provider.getCurrentTask()
		const state = await provider.getState()
		const resolved = await resolveImageMentions({
			text,
			images,
			cwd: getCurrentCwd(),
			rooIgnoreController: currentTask?.rooIgnoreController,
			maxImageFileSize: state.maxImageFileSize,
			maxTotalImageSize: state.maxTotalImageSize,
		})
		return resolved
	}
	/**
	 * Cancellation is a UI recovery boundary. Always await it and publish a final
	 * state, including when persistence/history rehydration fails, so the webview
	 * cannot lose its cancel or composer controls after an unhandled rejection.
	 */
	const cancelTaskAndRestoreUi = async (reason: string): Promise<void> => {
		// kilocode_change start
		// Bounded-cancel guarantee: cancelTask() awaits abortTask() and task
		// rehydration, either of which can hang forever on a half-dead task
		// (stuck provider stream, locked history I/O). If that happens the
		// finally-broadcast below never runs, the webview keeps grayed-out
		// controls, and the user cannot even send a message. Race the cancel
		// against a hard deadline: win or lose, always publish fresh state so
		// the composer and cancel button recover.
		const CANCEL_STATE_BROADCAST_TIMEOUT_MS = 10_000
		try {
			await Promise.race([
				provider.cancelTask(),
				new Promise<void>((resolve) => setTimeout(resolve, CANCEL_STATE_BROADCAST_TIMEOUT_MS).unref?.()),
			])
		} catch (error) {
			provider.log(
				`[cancelTaskAndRestoreUi] ${reason} failed: ${error instanceof Error ? error.message : String(error)}`,
			)
			await provider.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
		} finally {
			await provider.postStateToWebview()
		}
		// kilocode_change end
	}

	/**
	 * Shared utility to find message indices based on timestamp.
	 * When multiple messages share the same timestamp (e.g., after condense),
	 * this function prefers non-summary messages to ensure user operations
	 * target the intended message rather than the summary.
	 */
	const findMessageIndices = (messageTs: number, currentCline: any) => {
		// Find the exact message by timestamp, not the first one after a cutoff
		const clineMessages = Array.isArray(currentCline.clineMessages) ? currentCline.clineMessages : []
		const messageIndex = clineMessages.findIndex((msg: ClineMessage) => msg.ts === messageTs)

		// Find all matching API messages by timestamp
		// kilocode_change start
		const apiConversationHistory = Array.isArray(currentCline.apiConversationHistory)
			? currentCline.apiConversationHistory
			: []
		const allApiMatches = apiConversationHistory
			.map((msg: ApiMessage, idx: number) => ({ msg, idx }))
			.filter(({ msg }: { msg: ApiMessage }) => msg.ts === messageTs)
		// kilocode_change end

		// Prefer non-summary message if multiple matches exist (handles timestamp collision after condense)
		const preferred = allApiMatches.find(({ msg }: { msg: ApiMessage }) => !msg.isSummary) || allApiMatches[0]
		const apiConversationHistoryIndex = preferred?.idx ?? -1

		return { messageIndex, apiConversationHistoryIndex }
	}

	/**
	 * Fallback: find first API history index at or after a timestamp.
	 * Used when the exact user message isn't present in apiConversationHistory (e.g., after condense).
	 */
	const findFirstApiIndexAtOrAfter = (ts: number, currentCline: any) => {
		if (typeof ts !== "number") return -1
		return currentCline.apiConversationHistory.findIndex(
			(msg: ApiMessage) => typeof msg?.ts === "number" && (msg.ts as number) >= ts,
		)
	}

	/**
	 * Handles message deletion operations with user confirmation
	 */
	const handleDeleteOperation = async (messageTs: number): Promise<void> => {
		// Check if there's a checkpoint before this message
		const currentCline = provider.getCurrentTask()
		let hasCheckpoint = false

		if (!currentCline) {
			await vscode.window.showErrorMessage(t("common:errors.message.no_active_task_to_delete"))
			return
		}

		const { messageIndex } = findMessageIndices(messageTs, currentCline)

		if (messageIndex !== -1) {
			// Find the last checkpoint before this message
			const checkpoints = currentCline.clineMessages.filter(
				(msg) => msg.say === "checkpoint_saved" && msg.ts > messageTs,
			)
			hasCheckpoint = checkpoints.length > 0
		}

		// Send message to webview to show delete confirmation dialog
		await provider.postMessageToWebview({
			type: "showDeleteMessageDialog",
			messageTs,
			hasCheckpoint,
		})
	}

	/**
	 * Handles confirmed message deletion from webview dialog
	 */
	const handleDeleteMessageConfirm = async (messageTs: number, restoreCheckpoint?: boolean): Promise<void> => {
		const currentCline = provider.getCurrentTask()
		if (!currentCline) {
			console.error("[handleDeleteMessageConfirm] No current cline available")
			return
		}

		const { messageIndex, apiConversationHistoryIndex } = findMessageIndices(messageTs, currentCline)
		// Determine API truncation index with timestamp fallback if exact match not found
		let apiIndexToUse = apiConversationHistoryIndex
		const tsThreshold = currentCline.clineMessages[messageIndex]?.ts
		if (apiIndexToUse === -1 && typeof tsThreshold === "number") {
			apiIndexToUse = findFirstApiIndexAtOrAfter(tsThreshold, currentCline)
		}

		if (messageIndex === -1) {
			// kilocode_change start
			// Stale delete confirmations can arrive after a resend/interrupt rewrote the
			// visible timeline. Treat them as already obsolete instead of surfacing an
			// error that leaves the user in a confusing duplicate-message state.
			currentCline.clearStaleWebviewAskResponse?.()
			currentCline.messageQueueService?.clear?.()
			await provider.postStateToWebview()
			return
			// kilocode_change end
		}

		try {
			const targetMessage = currentCline.clineMessages[messageIndex]

			// If checkpoint restoration is requested, find and restore to the last checkpoint before this message
			if (restoreCheckpoint) {
				// Find the last checkpoint before this message
				const checkpoints = currentCline.clineMessages.filter(
					(msg) => msg.say === "checkpoint_saved" && msg.ts > messageTs,
				)

				const nextCheckpoint = checkpoints[0]

				if (nextCheckpoint && nextCheckpoint.text) {
					await handleCheckpointRestoreOperation({
						provider,
						currentCline,
						messageTs: targetMessage.ts!,
						messageIndex,
						checkpoint: { hash: nextCheckpoint.text },
						operation: "delete",
					})
				} else {
					// No checkpoint found before this message
					console.log("[handleDeleteMessageConfirm] No checkpoint found before message")
					vscode.window.showWarningMessage("No checkpoint found before this message")
				}
			} else {
				// For non-checkpoint deletes, preserve checkpoint associations for remaining messages
				// Store checkpoints from messages that will be preserved
				const preservedCheckpoints = new Map<number, any>()
				for (let i = 0; i < messageIndex; i++) {
					const msg = currentCline.clineMessages[i]
					if (msg?.checkpoint && msg.ts) {
						preservedCheckpoints.set(msg.ts, msg.checkpoint)
					}
				}

				// Delete this message and all subsequent messages using MessageManager
				await currentCline.messageManager.rewindToTimestamp(targetMessage.ts!, { includeTargetMessage: false })

				// Restore checkpoint associations for preserved messages
				for (const [ts, checkpoint] of preservedCheckpoints) {
					const msgIndex = currentCline.clineMessages.findIndex((msg) => msg.ts === ts)
					if (msgIndex !== -1) {
						currentCline.clineMessages[msgIndex].checkpoint = checkpoint
					}
				}

				// Save the updated messages with restored checkpoints
				await saveTaskMessages({
					messages: currentCline.clineMessages,
					taskId: currentCline.taskId,
					globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
				})

				// kilocode_change start
				// A delete rewinds the visible timeline but leaves the live Task
				// without a pending ask. ChatView then sees a settled say row and
				// wipes Resume/Terminate. Freeze the rewound prefix so abort cannot
				// overwrite it, then cancel+rehydrate so resumeTaskFromHistory
				// injects resume_task — the same recovery boundary as abort/cancel.
				currentCline.clearStaleWebviewAskResponse?.()
				currentCline.messageQueueService?.clear?.()
				currentCline.freezeHistoryPersistenceForBranchReplacement?.()
				await provider.postStateToWebview()
				await cancelTaskAndRestoreUi("deleted user message")
				// kilocode_change end
			}
		} catch (error) {
			console.error("Error in delete message:", error)
			vscode.window.showErrorMessage(
				t("common:errors.message.error_deleting_message", {
					error: error instanceof Error ? error.message : String(error),
				}),
			)
		}
	}

	/**
	 * Handles message editing operations with user confirmation
	 */
	const handleEditOperation = async (messageTs: number, editedContent: string, images?: string[]): Promise<void> => {
		// Check if there's a checkpoint before this message
		const currentCline = provider.getCurrentTask()
		let hasCheckpoint = false
		if (currentCline) {
			const { messageIndex } = findMessageIndices(messageTs, currentCline)
			if (messageIndex !== -1) {
				// Find the last checkpoint before this message
				const checkpoints = currentCline.clineMessages.filter(
					(msg) => msg.say === "checkpoint_saved" && msg.ts > messageTs,
				)

				hasCheckpoint = checkpoints.length > 0
			} else {
				console.log("[webviewMessageHandler] Edit - Message not found in clineMessages!")
			}
		} else {
			console.log("[webviewMessageHandler] Edit - No currentCline available!")
		}

		// Send message to webview to show edit confirmation dialog
		await provider.postMessageToWebview({
			type: "showEditMessageDialog",
			messageTs,
			text: editedContent,
			hasCheckpoint,
			images,
		})
	}

	/**
	 * Handles confirmed message editing from webview dialog
	 */
	const handleEditMessageConfirm = async (
		messageTs: number,
		editedContent: string,
		restoreCheckpoint?: boolean,
		images?: string[],
		isInlineResend = false,
		// kilocode_change start
		// Post-completion boundary continuations reuse the rewind transaction but are
		// NEW user messages, not edits. This selects which continuation semantics the
		// parked payload carries through rehydration.
		continuationKind: "continuation" | "edited_resend" = "edited_resend",
	): Promise<void> => {
		// kilocode_change start
		// Route by the focused chat conversation, not the stack top. A history
		// reopen can push a rebuilt task onto the stack top while the user is
		// chatting in another focused conversation; rewinding the stack-top task
		// would deliver the first post-completion message into the background task
		// and the focused chat would never see a reply until a manual resend.
		const focusedTask = provider.getFocusedChatTask?.()
		const currentCline = focusedTask ?? provider.getCurrentTask()
		// kilocode_change end
		if (!currentCline) {
			console.error("[handleEditMessageConfirm] No current cline available")
			return
		}

		// Match the original Kilo flow: the UI row identifies the edit target, while
		// the API index is only an optimization. RewindToTimestamp owns the durable
		// boundary when persistence is delayed or condensed.
		const { messageIndex, apiConversationHistoryIndex } = findMessageIndices(messageTs, currentCline)

		if (messageIndex === -1) {
			// kilocode_change start
			currentCline.clearStaleWebviewAskResponse?.()
			currentCline.messageQueueService?.clear?.()

			// A second inline resend can arrive after the first one already rewound this
			// timestamp. Keep that explicit retry, but continue ignoring delayed confirmation
			// dialog callbacks because they are stale UI events rather than new submissions.
			if (isInlineResend) {
				const isCancellingOrAbandoned =
					currentCline.abortReason === "user_cancelled" || currentCline.abandoned === true
				const isPaused = currentCline.isPaused === true

				if (isCancellingOrAbandoned || isPaused || currentCline.isActivelyRunningTaskLoop?.()) {
					provider.setPendingCancelledTaskContinuation?.(
						editedContent,
						images,
						{
							kind: continuationKind,
						},
						currentCline.taskId,
					)
					await cancelTaskAndRestoreUi("stale inline edit resend")
				} else {
					await currentCline.continueTaskFromUserMessage(editedContent, images, {
						kind: continuationKind,
					})
				}
			}

			await provider.postStateToWebview()
			return
			// kilocode_change end
		}

		try {
			// kilocode_change start
			// Editing/resending rewinds conversation state. Any old queued message or ask
			// now belongs to the pre-rewind tail and must not block, preempt, or consume
			// the edited prompt after the history has been restarted.
			currentCline.messageQueueService.clear()
			currentCline.clearStaleWebviewAskResponse()
			// kilocode_change end

			const targetMessage = currentCline.clineMessages[messageIndex]

			// If checkpoint restoration is requested, find and restore to the last checkpoint before this message
			if (restoreCheckpoint) {
				// Find the last checkpoint before this message
				const checkpoints = currentCline.clineMessages.filter(
					(msg) => msg.say === "checkpoint_saved" && msg.ts > messageTs,
				)

				const nextCheckpoint = checkpoints[0]

				if (nextCheckpoint && nextCheckpoint.text) {
					await handleCheckpointRestoreOperation({
						provider,
						currentCline,
						messageTs: targetMessage.ts!,
						messageIndex,
						checkpoint: { hash: nextCheckpoint.text },
						operation: "edit",
						editData: {
							editedContent,
							images,
							apiConversationHistoryIndex,
						},
					})
					// The task will be cancelled and reinitialized by checkpointRestore
					// The pending edit will be processed in the reinitialized task
					return
				} else {
					// No checkpoint found before this message
					console.log("[handleEditMessageConfirm] No checkpoint found before message")
					vscode.window.showWarningMessage("No checkpoint found before this message")
					// Continue with non-checkpoint edit
				}
			}

			// For non-checkpoint edits, keep only the context before the edited message.
			// The edited message itself and every later message are discarded so stale
			// follow-up context cannot leak into the restarted model request.
			const deleteFromMessageIndex = messageIndex

			// Store checkpoints from messages that will be preserved
			const preservedCheckpoints = new Map<number, any>()
			for (let i = 0; i < deleteFromMessageIndex; i++) {
				const msg = currentCline.clineMessages[i]
				if (msg?.checkpoint && msg.ts) {
					preservedCheckpoints.set(msg.ts, msg.checkpoint)
				}
			}

			// Delete the original user message and later messages using the same boundary
			// as the original Kilo implementation. The manager handles delayed API rows.
			const rewindTs = currentCline.clineMessages[deleteFromMessageIndex]?.ts
			// kilocode_change start
			// An inline resend anchored on a soft-completion row rewinds away the green
			// completion summary. Keep that row visible as a display-only tail: the API
			// history stays strictly stripped by the rewind, but the panel must keep
			// showing what was already delivered.
			const preserveCompletionRowForInlineResend =
				isInlineResend &&
				(targetMessage.say === "completion_result" || targetMessage.ask === "completion_result")
			// kilocode_change end
			if (rewindTs) {
				await currentCline.messageManager.rewindToTimestamp(rewindTs, {
					includeTargetMessage: false,
					strictCutoff: true,
				})
				// kilocode_change start
				if (
					preserveCompletionRowForInlineResend &&
					currentCline.clineMessages.at(-1)?.ts !== targetMessage.ts
				) {
					await currentCline.overwriteClineMessages([...currentCline.clineMessages, targetMessage], {
						force: true,
					})
				}
				// kilocode_change end
			}

			// Restore checkpoint associations for preserved messages
			for (const [ts, checkpoint] of preservedCheckpoints) {
				const msgIndex = currentCline.clineMessages.findIndex((msg) => msg.ts === ts)
				if (msgIndex !== -1) {
					currentCline.clineMessages[msgIndex].checkpoint = checkpoint
				}
			}

			// Save the updated messages with restored checkpoints
			await saveTaskMessages({
				messages: currentCline.clineMessages,
				taskId: currentCline.taskId,
				globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
			})
			await provider.postStateToWebview()
			provider.setPendingCancelledTaskContinuation?.(
				editedContent,
				images,
				{
					kind: continuationKind,
				},
				currentCline.taskId,
			)
			await cancelTaskAndRestoreUi("edited user message resend")
			return
		} catch (error) {
			console.error("Error in edit message:", error)
			vscode.window.showErrorMessage(
				t("common:errors.message.error_editing_message", {
					error: error instanceof Error ? error.message : String(error),
				}),
			)
		}
	}

	const appendEditableContinuePrompt = (messages: ClineMessage[], images?: string[]): ClineMessage[] => {
		return [
			...messages,
			{
				ts: Date.now(),
				type: "say",
				say: "user_feedback",
				text: "继续",
				images,
				editPrompt: true,
			},
		]
	}

	/**
	 * Replaces an assistant response in place, drops every later turn, then
	 * inserts an editable user "继续" row. Do not auto-send that prompt.
	 */
	const handleAssistantMessageEdit = async (messageTs: number, editedContent: string, images?: string[]) => {
		// kilocode_change start
		// Same focused-conversation routing as handleEditMessageConfirm: an edit
		// must never be rewound into a background stack-top task while the user is
		// working in a focused conversation.
		const focusedAssistantTask = provider.getFocusedChatTask?.()
		const currentCline = focusedAssistantTask ?? provider.getCurrentTask()
		// kilocode_change end
		if (!currentCline) return

		const { messageIndex, apiConversationHistoryIndex: exactApiIndex } = findMessageIndices(messageTs, currentCline)
		if (messageIndex === -1) {
			// kilocode_change start
			// The edited assistant row is already gone (prior rewind, resume, or
			// condensation). Do not drop the edit silently: deliver it as an
			// edited_resend continuation on the current history tail so the user's
			// edit still produces a model turn.
			provider.log(
				`[handleAssistantMessageEdit] assistant row ts=${messageTs} not found; delivering edit as edited_resend`,
			)
			currentCline.clearStaleWebviewAskResponse?.()
			currentCline.messageQueueService?.clear?.()
			const isCancellingOrAbandoned =
				currentCline.abortReason === "user_cancelled" || currentCline.abandoned === true
			if (isCancellingOrAbandoned) {
				provider.setPendingCancelledTaskContinuation?.(
					editedContent,
					images,
					{ kind: "edited_resend" },
					currentCline.taskId,
				)
			} else if (currentCline.isActivelyRunningTaskLoop?.()) {
				provider.setPendingCancelledTaskContinuation?.(
					editedContent,
					images,
					{ kind: "edited_resend" },
					currentCline.taskId,
				)
				await cancelTaskAndRestoreUi("stale assistant edit resend")
			} else {
				await currentCline.continueTaskFromUserMessage(editedContent, images, { kind: "edited_resend" })
			}
			await provider.postStateToWebview()
			return
			// kilocode_change end
		}

		const targetMessage = currentCline.clineMessages[messageIndex]
		const apiConversationHistory = Array.isArray(currentCline.apiConversationHistory)
			? currentCline.apiConversationHistory
			: []
		// Streaming and condensation can change API timestamps. Resolve the assistant
		// by its rendered payload before treating the edit as stale.
		const apiConversationHistoryIndex =
			exactApiIndex !== -1
				? exactApiIndex
				: apiConversationHistory.findIndex((apiMessage: ApiMessage) => {
						if (apiMessage.role !== "assistant") return false
						if (typeof apiMessage.content === "string") return apiMessage.content === targetMessage.text
						return apiMessage.content?.some(
							(block: any) =>
								(block.type === "text" && block.text === targetMessage.text) ||
								(block.type === "tool_use" &&
									block.name === "attempt_completion" &&
									block.input?.result === targetMessage.text),
						)
					})
		if (apiConversationHistoryIndex === -1) {
			// kilocode_change start
			// The UI row exists but its API counterpart cannot be located (delayed
			// persistence or condensation). Still apply the visible UI replacement and
			// keep the API tail untouched rather than returning without any effect.
			provider.log(
				`[handleAssistantMessageEdit] no API match for assistant row ts=${messageTs}; replacing UI row only`,
			)
			await currentCline.overwriteClineMessages(
				appendEditableContinuePrompt(
					[
						...currentCline.clineMessages.slice(0, messageIndex),
						{ ...targetMessage, text: editedContent, images },
					],
					images,
				),
				{ force: true },
			)
			await saveTaskMessages({
				messages: currentCline.clineMessages,
				taskId: currentCline.taskId,
				globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
			})
			currentCline.freezeHistoryPersistenceForBranchReplacement?.()
			await provider.postStateToWebview()
			return
			// kilocode_change end
		}

		// kilocode_change start
		// The webview only renders edit buttons for text/completion_result rows, but a
		// stale webview bundle can still submit other say types. Apply the same UI
		// replacement instead of silently returning so the edit is never a no-op.
		if (targetMessage.type !== "say" || !["text", "completion_result"].includes(targetMessage.say || "")) {
			provider.log(
				`[handleAssistantMessageEdit] unexpected say type "${targetMessage.say}" for ts=${messageTs}; replacing UI row only`,
			)
			await currentCline.overwriteClineMessages(
				appendEditableContinuePrompt(
					[
						...currentCline.clineMessages.slice(0, messageIndex),
						{ ...targetMessage, text: editedContent, images },
					],
					images,
				),
				{ force: true },
			)
			await saveTaskMessages({
				messages: currentCline.clineMessages,
				taskId: currentCline.taskId,
				globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
			})
			currentCline.freezeHistoryPersistenceForBranchReplacement?.()
			await provider.postStateToWebview()
			return
		}
		// kilocode_change end

		const apiMessage = currentCline.apiConversationHistory[apiConversationHistoryIndex]
		if (apiMessage.role !== "assistant") return

		const editedApiMessage: ApiMessage = { ...apiMessage }
		if (Array.isArray(apiMessage.content)) {
			let replaced = false
			const content = apiMessage.content.map((block: any) => {
				if (block.type === "text") {
					replaced = true
					return { ...block, text: editedContent }
				}
				if (block.type === "tool_use" && block.name === "attempt_completion") {
					replaced = true
					return { ...block, input: { ...block.input, result: editedContent } }
				}
				return block
			})
			// kilocode_change start
			// An assistant API message without text/attempt_completion blocks (pure
			// tool calls) previously returned without any UI effect. Replace the UI
			// row and append the editable continue prompt so the edit visibly lands.
			if (!replaced) {
				provider.log(
					`[handleAssistantMessageEdit] no text/attempt_completion block in API row ts=${messageTs}; replacing UI row only`,
				)
				await currentCline.overwriteClineMessages(
					appendEditableContinuePrompt(
						[
							...currentCline.clineMessages.slice(0, messageIndex),
							{ ...targetMessage, text: editedContent, images },
						],
						images,
					),
					{ force: true },
				)
				await saveTaskMessages({
					messages: currentCline.clineMessages,
					taskId: currentCline.taskId,
					globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
				})
				currentCline.freezeHistoryPersistenceForBranchReplacement?.()
				await provider.postStateToWebview()
				return
			}
			// kilocode_change end
			editedApiMessage.content = content
		} else {
			editedApiMessage.content = editedContent
		}

		await currentCline.overwriteClineMessages(
			appendEditableContinuePrompt(
				[
					...currentCline.clineMessages.slice(0, messageIndex),
					{ ...targetMessage, text: editedContent, images },
				],
				images,
			),
			{ force: true },
		)
		await currentCline.overwriteApiConversationHistory(
			[...currentCline.apiConversationHistory.slice(0, apiConversationHistoryIndex), editedApiMessage],
			{ force: true },
		)
		await saveTaskMessages({
			messages: currentCline.clineMessages,
			taskId: currentCline.taskId,
			globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
		})
		currentCline.freezeHistoryPersistenceForBranchReplacement?.()
		await provider.postStateToWebview()
	}

	/**
	 * Handles message modification operations (delete or edit) with confirmation dialog
	 * @param messageTs Timestamp of the message to operate on
	 * @param operation Type of operation ('delete' or 'edit')
	 * @param editedContent New content for edit operations
	 * @returns Promise<void>
	 */
	const handleMessageModificationsOperation = async (
		messageTs: number,
		operation: "delete" | "edit",
		editedContent?: string,
		images?: string[],
	): Promise<void> => {
		if (operation === "delete") {
			await handleDeleteOperation(messageTs)
		} else if (operation === "edit" && editedContent) {
			await handleEditOperation(messageTs, editedContent, images)
		}
	}

	switch (message.type) {
		case "webviewDidLaunch":
			// Load custom modes first
			const customModes = await provider.customModesManager.getCustomModes()
			await updateGlobalState("customModes", customModes)

			// kilocode_change start: Fetch organization modes on startup
			// Fetch organization modes on startup if an organization is selected
			await fetchAndRefreshOrganizationModesOnStartup(provider, updateGlobalState)
			// kilocode_change end

			// Refresh workflow toggles
			const { refreshWorkflowToggles } = await import("../context/instructions/workflows") // kilocode_change
			await refreshWorkflowToggles(provider.context, provider.cwd) // kilocode_change

			provider.postStateToWebview({ force: true })
			void provider.refreshHtmlApps()
			provider.postRulesDataToWebview() // kilocode_change: send workflows and rules immediately
			provider.workspaceTracker?.initializeFilePaths() // Don't await.

			getTheme().then((theme) => provider.postMessageToWebview({ type: "theme", text: JSON.stringify(theme) }))

			// If MCP Hub is already initialized, update the webview with
			// current server list.
			const mcpHub = provider.getMcpHub()

			if (mcpHub) {
				provider.postMessageToWebview({ type: "mcpServers", mcpServers: mcpHub.getAllServers() })
			}

			provider.providerSettingsManager
				.listConfig()
				.then(async (listApiConfig) => {
					if (!listApiConfig) {
						return
					}

					if (listApiConfig.length === 1) {
						// Check if first time init then sync with exist config.
						if (!checkExistKey(listApiConfig[0])) {
							const { apiConfiguration } = await provider.getState()

							await provider.providerSettingsManager.saveConfig(
								listApiConfig[0].name ?? "default",
								apiConfiguration,
							)

							listApiConfig[0].apiProvider = apiConfiguration.apiProvider
						}
					}

					const currentConfigName = getGlobalState("currentApiConfigName")

					if (currentConfigName) {
						if (!(await provider.providerSettingsManager.hasConfig(currentConfigName))) {
							// Current config name not valid, get first config in list.
							const name = listApiConfig[0]?.name
							await updateGlobalState("currentApiConfigName", name)

							if (name) {
								await provider.activateProviderProfile({ name })
								return
							}
						}
					}

					await Promise.all([
						await updateGlobalState("listApiConfigMeta", listApiConfig),
						await provider.postMessageToWebview({ type: "listApiConfig", listApiConfig }),
					])
				})
				.catch((error) =>
					provider.log(
						`Error list api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					),
				)

			// If user already opted in to telemetry, enable telemetry service
			provider.getStateToPostToWebview().then(async (/*kilocode_change*/ state) => {
				const { telemetrySetting } = state
				const isOptedIn = getEffectiveTelemetrySetting(telemetrySetting) === "enabled" // kilocode_change
				TelemetryService.instance.updateTelemetryState(isOptedIn)
				await TelemetryService.instance.updateIdentity(state.apiConfiguration.kilocodeToken ?? "") // kilocode_change
			})

			provider.isViewLaunched = true
			break
		case "newTask":
			// Initializing new instance of Cline will make sure that any
			// agentically running promises in old instance don't affect our new
			// task. This essentially creates a fresh slate for the new task.
			try {
				const resolved = await resolveIncomingImages({ text: message.text, images: message.images })
				// kilocode_change start: a pending parallel conversation starts alongside
				// the still-running task instead of replacing it. Keep pendingNewConversation
				// until the new task is stacked so background state/messageUpdated cannot
				// flash the previous chat onto the empty start screen.
				const pendingConversation = provider.pendingNewConversation
				if (pendingConversation) {
					const requestedWorkspace = pendingConversation.workspacePath ?? pendingConversation.folderPath
					const task = await provider.createTask(resolved.text, resolved.images, undefined, {
						keepRunningTask: true,
						workspacePath: requestedWorkspace,
					})
					await provider.parallelManager.bindConversation(
						pendingConversation.id,
						task.taskId,
						resolved.text.slice(0, 60),
					)
					provider.pendingNewConversation = undefined
					await provider.parallelManager.setActiveConversation(pendingConversation.id)
					await provider.focusTask(task.taskId)
					await provider.parallelManager.broadcast()
					await provider.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
					break
				} else {
					await provider.createTask(resolved.text, resolved.images)
				}
				await provider.postMessageToWebview({ type: "action", action: "chatButtonClicked" })
				// kilocode_change end
				// Keep the newly created task visible. newChat would reset the
				// start screen after the first message from the home view.
			} catch (error) {
				provider.pendingNewConversation = undefined // kilocode_change
				// For all errors, reset the UI and show error
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				// Show error to user
				vscode.window.showErrorMessage(
					`Failed to create task: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
			break
		// kilocode_change start
		case "condense":
			provider.getCurrentTask()?.handleWebviewAskResponse("yesButtonClicked")
			break
		// kilocode_change end
		case "customInstructions":
			await provider.updateCustomInstructions(message.text)
			break

		// kilocode_change start: sidebar folder picker & manual workspace switch
		case "parallel.openFolder": {
			const picked = await vscode.window.showOpenDialog({
				canSelectFiles: false,
				canSelectFolders: true,
				canSelectMany: false,
			})
			const folder = picked?.[0]?.fsPath
			if (folder) {
				await provider.parallelManager.registerMainFolder(folder)
				const conversation = await provider.parallelManager.createConversation(folder, {
					workspacePath: folder,
				})
				provider.pendingNewConversation = {
					id: conversation.id,
					folderPath: folder,
					workspacePath: folder,
				}
				await provider.postStateToWebview()
				await provider.parallelManager.broadcast()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: folder })
			}
			break
		}
		case "parallel.switchWorkspace": {
			const nextPath = message.text
			if (!nextPath) {
				break
			}
			const manager = provider.parallelManager
			const folderPath = manager.folderPathForPath(nextPath)
			const currentTask = provider.getCurrentTask()
			if (currentTask) {
				await currentTask.switchWorkspace(nextPath)
			}
			// kilocode_change start: bind-or-reuse the conversation, then re-parent it so
			// the left rail always groups this session under the switched workspace.
			if (currentTask) {
				await manager.syncSessionWorkspace(currentTask.taskId, nextPath)
			}
			// kilocode_change end
			if (provider.pendingNewConversation) {
				await manager.updateConversationWorkspace(provider.pendingNewConversation.id, folderPath, nextPath)
				provider.pendingNewConversation = {
					...provider.pendingNewConversation,
					folderPath,
					workspacePath: nextPath,
				}
			}
			await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: nextPath })
			break
		}
		// kilocode_change end
		// kilocode_change start: parallel conversations & manual workspace creation
		case "parallel.newConversation": {
			const manager = provider.parallelManager
			await manager.getFolders()
			const requestedFolder =
				typeof message.values?.folderPath === "string" ? message.values.folderPath : undefined
			const requestedWorkspace =
				typeof message.values?.workspacePath === "string" ? message.values.workspacePath : undefined
			const currentTask = provider.getCurrentTask()
			const currentBound = currentTask ? manager.conversationForSession(currentTask.taskId) : undefined
			const folderPath =
				requestedFolder ??
				provider.pendingNewConversation?.folderPath ??
				currentBound?.folderPath ??
				manager.folderPathForPath(currentTask?.cwd ?? provider.cwd)
			const workspacePath =
				requestedWorkspace ??
				(requestedFolder ? folderPath : undefined) ??
				provider.pendingNewConversation?.workspacePath ??
				currentBound?.workspacePath ??
				folderPath
			if (provider.pendingNewConversation && !requestedFolder && !requestedWorkspace) {
				await provider.postStateToWebview()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				break
			}
			if (
				provider.pendingNewConversation &&
				provider.pendingNewConversation.folderPath === folderPath &&
				(provider.pendingNewConversation.workspacePath ?? folderPath) === workspacePath
			) {
				await provider.postStateToWebview()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				break
			}
			if (
				currentTask &&
				currentTask.clineMessages.length > 0 &&
				!manager.conversationForSession(currentTask.taskId)
			) {
				const firstUserText = currentTask.clineMessages.find(
					(m) => m.type === "say" && m.say === "user_feedback" && m.text,
				)?.text
				let title = firstUserText?.slice(0, 60)
				if (!title) {
					try {
						const { historyItem } = await provider.getTaskWithId(currentTask.taskId)
						title = historyItem.task?.slice(0, 60)
					} catch {
						// Title stays generic when history cannot be read.
					}
				}
				await manager.createConversation(manager.folderPathForPath(currentTask.cwd), {
					sessionId: currentTask.taskId,
					title,
					workspacePath: currentTask.cwd,
				})
			}
			const conversation = await manager.createConversation(folderPath, { workspacePath })
			provider.pendingNewConversation = {
				id: conversation.id,
				folderPath,
				workspacePath,
			}
			try {
				writeLastNewConversation({
					id: conversation.id,
					folderPath,
					workspacePath,
				})
			} catch {
				// URI callers cannot read the command return; disk is best-effort.
			}
			await provider.postStateToWebview()
			await manager.broadcast()
			await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
			await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: workspacePath })
			break
		}
		case "parallel.selectConversation": {
			const manager = provider.parallelManager
			const conversationId = message.text ?? ""
			if (!conversationId) {
				break
			}
			if (provider.pendingNewConversation?.id === conversationId) {
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				break
			}
			const conversation = await manager.getConversation(conversationId)
			provider.pendingNewConversation = undefined
			await manager.setActiveConversation(conversationId)
			const workspacePath = conversation?.workspacePath ?? conversation?.folderPath
			if (conversation?.sessionId) {
				await provider.focusTask(conversation.sessionId)
				const focused = provider.getCurrentTask()
				if (focused) {
					await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: focused.cwd })
				} else if (workspacePath) {
					await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: workspacePath })
				}
			} else if (conversation) {
				provider.pendingNewConversation = {
					id: conversation.id,
					folderPath: conversation.folderPath,
					workspacePath,
				}
				await provider.postStateToWebview()
				await manager.broadcast()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				if (workspacePath) {
					await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: workspacePath })
				}
				break
			}
			await manager.broadcast()
			break
		}
		case "parallel.createWorkspace": {
			const name = (message.text ?? "").trim()
			if (!name) {
				break
			}
			const manager = provider.parallelManager
			await manager.getFolders()
			const folderPath =
				(typeof message.values?.folderPath === "string" && message.values.folderPath) ||
				manager.folderPathForPath(provider.getCurrentTask()?.cwd ?? provider.cwd)
			try {
				const workspace = await provider.getWorkspaceService(folderPath).create({ name, folderPath })
				const conversation = await manager.createConversation(folderPath, {
					workspacePath: workspace.path,
				})
				provider.pendingNewConversation = {
					id: conversation.id,
					folderPath,
					workspacePath: workspace.path,
				}
				try {
					writeLastNewConversation({
						id: conversation.id,
						folderPath,
						workspacePath: workspace.path,
					})
				} catch {
					// URI callers cannot read the command return; disk is best-effort.
				}
				await provider.postStateToWebview()
				await manager.broadcast()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: workspace.path })
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(
					`Failed to create git-worktree workspace "${name}" from ${folderPath}: ${detail}`,
				)
			}
			break
		}
		case "parallel.forkWorkspace": {
			const manager = provider.parallelManager
			await manager.getFolders()
			const folderPath =
				(typeof message.values?.folderPath === "string" && message.values.folderPath) ||
				manager.folderPathForPath(provider.getCurrentTask()?.cwd ?? provider.cwd)
			const sourceName = (message.text ?? "").trim()
			try {
				const service = provider.getWorkspaceService(folderPath)
				const workspace =
					!sourceName || sourceName === "main"
						? await service.create({ name: "fork", folderPath })
						: await service.fork(sourceName)
				const conversation = await manager.createConversation(folderPath, {
					workspacePath: workspace.path,
				})
				provider.pendingNewConversation = {
					id: conversation.id,
					folderPath,
					workspacePath: workspace.path,
				}
				await provider.postStateToWebview()
				await manager.broadcast()
				await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
				await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: workspace.path })
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to fork workspace: ${detail}`)
			}
			break
		}
		case "parallel.deleteWorkspace": {
			const name = (message.text ?? "").trim()
			if (!name || name === "main") {
				break
			}
			const manager = provider.parallelManager
			await manager.getFolders()
			const entry = await provider.workspaceRegistry.get(name)
			if (!entry) {
				vscode.window.showErrorMessage(`Unknown workspace "${name}".`)
				break
			}
			const yes = t("common:answers.yes")
			const deleteDirectly = t("common:answers.delete_directly")
			const confirmed = await vscode.window.showWarningMessage(
				t("common:confirmation.delete_workspace", { name }),
				{ modal: true },
				yes,
				deleteDirectly,
			)
			if (confirmed !== yes && confirmed !== deleteDirectly) {
				break
			}
			const deleteAllConversations = confirmed === deleteDirectly
			const folderPath = manager.folderPathForWorkspace(entry) ?? manager.folderPathForPath(entry.path)
			try {
				await provider.getWorkspaceService(folderPath).deleteWorkspace(name)
				if (deleteAllConversations) {
					const removed = await manager.deleteConversationsInWorkspace(entry.path)
					for (const conversation of removed) {
						if (!conversation.sessionId) {
							continue
						}
						try {
							await provider.abortAndRemoveTask(conversation.sessionId)
							await provider.deleteTaskWithId(conversation.sessionId)
						} catch (error) {
							console.error(
								`[parallel.deleteWorkspace] failed to delete conversation ${conversation.id}:`,
								error,
							)
						}
					}
					if (provider.pendingNewConversation?.workspacePath === entry.path) {
						provider.pendingNewConversation = undefined
					}
				} else {
					await manager.moveConversationsToWorkspace(entry.path, folderPath)
					if (provider.pendingNewConversation?.workspacePath === entry.path) {
						provider.pendingNewConversation = {
							...provider.pendingNewConversation,
							folderPath,
							workspacePath: folderPath,
						}
					}
					const currentTask = provider.getCurrentTask()
					if (currentTask?.cwd === entry.path) {
						await currentTask.switchWorkspace(folderPath)
					}
				}
				await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: folderPath })
				await manager.broadcast()
			} catch (error) {
				const detail = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to delete workspace "${name}": ${detail}`)
			}
			break
		}
		case "parallel.purgeNonMainWorkspaces": {
			const folderPath = String(message.values?.folderPath ?? message.text ?? "").trim()
			const manager = provider.parallelManager
			await manager.getFolders()
			await provider.workspaceRegistry.load()
			const targets = provider.workspaceRegistry
				.list()
				.filter(
					(workspace) => workspace.name !== "main" && (!folderPath || workspace.folderPath === folderPath),
				)
			if (targets.length === 0) {
				break
			}
			let occupied = false
			for (const workspace of targets) {
				if (await manager.isWorkspaceOccupied(workspace.path)) {
					occupied = true
					break
				}
			}
			if (occupied) {
				const yes = t("common:answers.yes")
				const confirmed = await vscode.window.showWarningMessage(
					t("common:confirmation.purge_non_main_workspaces_running", { count: targets.length }),
					{ modal: true },
					yes,
				)
				if (confirmed !== yes) {
					break
				}
			}
			for (const entry of targets) {
				const dest = manager.folderPathForWorkspace(entry) ?? manager.folderPathForPath(entry.path)
				try {
					await manager.archiveAndMoveConversationsToWorkspace(entry.path, dest)
					await provider.getWorkspaceService(dest).deleteWorkspace(entry.name)
					if (provider.pendingNewConversation?.workspacePath === entry.path) {
						provider.pendingNewConversation = {
							...provider.pendingNewConversation,
							folderPath: dest,
							workspacePath: dest,
						}
					}
					const currentTask = provider.getCurrentTask()
					if (currentTask?.cwd === entry.path) {
						await currentTask.switchWorkspace(dest)
					}
				} catch (error) {
					const detail = error instanceof Error ? error.message : String(error)
					vscode.window.showErrorMessage(`Failed to delete workspace "${entry.name}": ${detail}`)
				}
			}
			await provider.postMessageToWebview({
				type: "parallelWorkspaceChanged",
				text: folderPath || undefined,
			})
			await manager.broadcast()
			break
		}
		case "parallel.archiveFolder": {
			if (!message.text) {
				break
			}
			await provider.parallelManager.setFolderArchived(message.text, message.archived !== false)
			await provider.parallelManager.broadcast()
			break
		}
		case "parallel.archiveConversation": {
			if (!message.text) {
				break
			}
			await provider.parallelManager.setConversationArchived(message.text, message.archived !== false)
			await provider.parallelManager.broadcast()
			break
		}
		case "parallel.renameConversation": {
			if (!message.text || !message.editedMessageContent?.trim()) {
				break
			}
			await provider.parallelManager.renameConversation(message.text, message.editedMessageContent.trim())
			await provider.parallelManager.broadcast()
			break
		}
		case "parallel.forkConversation": {
			const sourceId = message.text ?? ""
			const source = await provider.parallelManager.getConversation(sourceId)
			if (!source?.sessionId) {
				vscode.window.showErrorMessage("Only a started conversation can be forked.")
				break
			}
			try {
				const newItem = await provider.forkTaskIntoNewSession(source.sessionId)
				const forked = await provider.parallelManager.createConversation(source.folderPath, {
					sessionId: newItem.id,
					title: `${source.title ?? newItem.task ?? ""} · fork`.slice(0, 60),
					workspacePath: source.workspacePath ?? source.folderPath,
				})
				await provider.focusTask(newItem.id)
				const focused = provider.getCurrentTask()
				if (focused) {
					await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: focused.cwd })
				}
				await provider.parallelManager.setActiveConversation(forked.id)
				await provider.parallelManager.broadcast()
			} catch (error) {
				vscode.window.showErrorMessage(
					`Failed to fork conversation: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
			break
		}
		// kilocode_change end
		// kilocode_change start: stop a running parallel subagent from its detail panel
		case "parallelSession.stop": {
			const stopped = provider.parallelManager?.cancel(message.text ?? "")
			if (!stopped) {
				await provider.parallelManager?.broadcast()
			}
			break
		}
		case "parallelSession.resume": {
			const sessionId = message.text ?? ""
			if (!sessionId) {
				break
			}
			const manager = provider.parallelManager
			const conversation = manager?.conversationForSession(sessionId)
			if (conversation) {
				await manager?.setActiveConversation(conversation.id)
			}
			await provider.focusTask(sessionId)
			let focused = provider.getCurrentTask()
			const parkedContinuation = focused
				? provider.consumePendingCancelledTaskContinuationForResume?.(focused.taskId)
				: undefined
			const continuationText = message.continuationText ?? parkedContinuation?.text ?? ""
			const continuationImages = parkedContinuation?.images ?? []
			let focusedMatchesSession =
				!!focused && (focused.taskId === sessionId || focused.subagent?.sessionId === sessionId)
			if (focusedMatchesSession && focused) {
				const pendingAskTs = focused.getPendingWebviewAskTs()
				const pendingAsk = pendingAskTs === undefined ? undefined : focused.findMessageByTimestamp(pendingAskTs)
				if (
					pendingAsk?.type === "ask" &&
					(pendingAsk.ask === "resume_task" || pendingAsk.ask === "resume_completed_task")
				) {
					// The resume transaction rehydrates history and starts inference. Await it
					// before broadcasting the session as running; otherwise the rail can show a
					// usable Continue button while the task is still parked on the old ask.
					await focused.handleWebviewAskResponse("messageResponse", continuationText, continuationImages)
				} else if (focused.abandoned || focused.abortReason === "user_cancelled") {
					// A cancelled child can remain on the stack after its ask was settled. Rebuild
					// it without starting the ordinary interactive resume ask, then inject the
					// Resume action as a continuation into the new Task loop.
					const { historyItem } = await provider.getTaskWithId(sessionId)
					await provider.createTaskWithHistoryItem(historyItem, { startTask: false, keepRunningTask: true })
					focused = provider.getCurrentTask()
					focusedMatchesSession =
						!!focused && (focused.taskId === sessionId || focused.subagent?.sessionId === sessionId)
					if (focusedMatchesSession && focused) {
						await focused.resumeTaskFromHistory({
							text: continuationText.trim() || "Continue the assigned subagent task.",
							images: continuationImages,
						})
					}
				} else if (continuationText.trim()) {
					// Cold-start idle session: sendUserMessage returns false because status
					// is not "running". Resume must still inject the URI payload.
					await focused.continueTaskFromUserMessage(continuationText, continuationImages)
				}
			}
			// Flip cancelled/paused sessions back to running only after the resumed Task
			// exists. A failed focus must not attach the previous chat.
			manager?.markSessionRunning(sessionId, focusedMatchesSession ? focused : undefined)
			if (focusedMatchesSession && focused) {
				await provider.postMessageToWebview({ type: "parallelWorkspaceChanged", text: focused.cwd })
			} else if (conversation?.workspacePath || conversation?.folderPath) {
				await provider.postMessageToWebview({
					type: "parallelWorkspaceChanged",
					text: conversation.workspacePath ?? conversation.folderPath,
				})
			}
			await manager?.broadcast()
			break
		}
		// kilocode_change end
		case "askResponse":
			{
				const resolved = await resolveIncomingImages({ text: message.text, images: message.images })
				// kilocode_change start
				// Route by the focused chat conversation, not the stack-top background task.
				// A history reopen can push a rebuilt task to the stack top while the user is
				// still chatting in another focused conversation; getCurrentTask() then
				// delivers button clicks and typed text into the wrong task, freezing the
				// focused one. Fall back to getCurrentTask() when focus is unavailable.
				//
				// When the FOCUSED conversation exists but its Task is no longer on the
				// stack (e.g. the user manually stopped a subagent conversation), rebuild
				// that task from history FIRST (focusTask semantics) so the message lands
				// in the conversation the user is looking at. The old fallback delivered
				// the text to the stack-top background task — the message became a ghost
				// reply the user never saw and could cancel the running parent.
				if (message.targetSessionId && !provider.pendingNewConversation) {
					const currentTask = provider.getCurrentTask()
					const currentTaskMatchesTarget =
						currentTask?.taskId === message.targetSessionId ||
						currentTask?.subagent?.sessionId === message.targetSessionId
					if (!currentTaskMatchesTarget) {
						try {
							await provider.focusTask(message.targetSessionId)
						} catch (focusError) {
							provider.log(
								`[askResponse] Failed to focus target session ${message.targetSessionId}: ${
									focusError instanceof Error ? focusError.message : String(focusError)
								}`,
							)
						}
					}
				} else if (!provider.pendingNewConversation && provider.parallelManager?.focusedConversationId) {
					const focusedConversationId = provider.parallelManager.focusedConversationId
					const focusedConversation = provider.parallelManager.getConversationById(focusedConversationId)
					if (
						focusedConversation?.sessionId &&
						provider.getFocusedChatTask?.() === undefined &&
						provider.getCurrentTask()?.taskId !== focusedConversation.sessionId
					) {
						try {
							await provider.focusTask(focusedConversation.sessionId)
						} catch (focusError) {
							provider.log?.(
								`[askResponse] Failed to rebuild focused conversation task: ${
									focusError instanceof Error ? focusError.message : String(focusError)
								}`,
							)
						}
					}
				}
				const focusedTask = provider.getFocusedChatTask?.()
				// A parallel-session message is pinned to its target. Never fall back to
				// the parent or another stack-top task if that target could not be focused.
				const currentTask = provider.getCurrentTask()
				const targetTaskMatches =
					currentTask?.taskId === message.targetSessionId ||
					currentTask?.subagent?.sessionId === message.targetSessionId
				const task = provider.pendingNewConversation
					? undefined
					: message.targetSessionId
						? targetTaskMatches
							? currentTask
							: undefined
						: (focusedTask ?? currentTask)
				// kilocode_change end
				// kilocode_change start
				// A webview response is only safe to consume while a task is actively
				// blocked on an ask. Resend/busy-send paths can otherwise leave a stale
				// askResponse that the next ask consumes immediately, graying out controls
				// and stalling reasoning. Soft completion leaves a green completion_result
				// row without ending the task; later idle messages must continue as a fresh
				// instruction. Mid-stream typed text must interrupt the live loop and be
				// rehydrated as a continuation, otherwise it is only parked forever.
				const taskMessages = task?.clineMessages ?? []
				const lastMessage = taskMessages.at(-1)
				let lastStableCompletionIndex = -1
				for (let index = taskMessages.length - 1; index >= 0; index--) {
					const clineMessage = taskMessages[index]
					if (
						clineMessage.partial !== true &&
						((clineMessage.type === "ask" && clineMessage.ask === "completion_result") ||
							(clineMessage.type === "say" && clineMessage.say === "completion_result"))
					) {
						lastStableCompletionIndex = index
						break
					}
				}
				const messagesAfterCompletion = taskMessages.slice(lastStableCompletionIndex + 1)
				const hasOnlyNonInteractiveCompletionTail =
					lastStableCompletionIndex >= 0 &&
					messagesAfterCompletion.every(
						(clineMessage) => clineMessage.type === "say" && clineMessage.partial !== true,
					)
				const hasMessagePayload = !!(resolved.text?.trim() || resolved.images?.length)
				const pendingAskTs = task?.getPendingWebviewAskTs?.()
				const hasPendingAsk =
					pendingAskTs !== undefined || (message.askTs === undefined && task?.hasPendingWebviewAskResponse())
				const isAskResponseForCurrentAsk = message.askTs === undefined || message.askTs === pendingAskTs
				const pendingAskMessage =
					pendingAskTs === undefined
						? undefined
						: (task?.findMessageByTimestamp?.(pendingAskTs) ??
							task?.clineMessages?.find((clineMessage) => clineMessage.ts === pendingAskTs))
				const isCompletionResultPendingAsk =
					hasPendingAsk &&
					(pendingAskMessage?.ask === "completion_result" ||
						pendingAskMessage?.ask === "resume_completed_task")
				const hasCompletedTask = hasOnlyNonInteractiveCompletionTail
				const isCancellingOrAbandoned = task?.abortReason === "user_cancelled" || task?.abandoned === true
				const isPaused = task?.isPaused === true
				const isPendingCommandAsk =
					hasPendingAsk &&
					(pendingAskMessage?.ask === "command" || pendingAskMessage?.ask === "command_output")
				// Only model HTTP streaming is a hard interrupt. Tool/command execution keeps
				// isTaskLoopActive true, but those waits must still answer pending asks /
				// terminal feedback instead of cancelling the whole task into a parked queue.
				// A completion result is a human-conversation boundary even while the old
				// request is unwinding. The completion row is the durable rewind anchor for
				// routing the next human message through the strict resend transaction.
				const isSoftCompletionBoundaryPending = task?.isSoftCompletionBoundaryPending?.() === true
				const completionMessage =
					lastStableCompletionIndex >= 0 ? taskMessages[lastStableCompletionIndex] : undefined
				const hasStaleAskBeforeCompletion =
					hasPendingAsk &&
					pendingAskTs !== undefined &&
					completionMessage?.ts !== undefined &&
					pendingAskTs <= completionMessage.ts
				const isCompletionBoundaryContinuation =
					message.askResponse === "messageResponse" &&
					hasCompletedTask &&
					hasMessagePayload &&
					!isCancellingOrAbandoned &&
					(!hasPendingAsk || isCompletionResultPendingAsk || hasStaleAskBeforeCompletion)
				const isActivelyStreaming =
					task?.isStreaming === true &&
					!isCancellingOrAbandoned &&
					!isPendingCommandAsk &&
					!isSoftCompletionBoundaryPending &&
					!isCompletionBoundaryContinuation
				const isContinueWithoutPendingAsk =
					message.askResponse === "messageResponse" &&
					!hasPendingAsk &&
					!hasMessagePayload &&
					lastMessage?.partial !== true
				// Soft completion makes hasCompletedTask true for the rest of the session.
				// Only treat typed text as a post-completion resend when the task is not
				// blocked on a newer non-completion ask.
				const isCompletionContinuation = isCompletionBoundaryContinuation
				const isLiveStreamingUserInterrupt =
					message.askResponse === "messageResponse" && hasMessagePayload && isActivelyStreaming
				const isCancelledStreamingContinuation =
					message.askResponse === "messageResponse" &&
					hasMessagePayload &&
					isCancellingOrAbandoned &&
					!isPendingCommandAsk
				const isPausedUserContinuation =
					message.askResponse === "messageResponse" && hasMessagePayload && isPaused && !isPendingCommandAsk

				// Home / history list screen can still post askResponse if the webview had
				// stale sendingDisabled state. Without a current task those messages were
				// cleared and dropped, so the first typed instruction never started work.
				// Do not let pendingNewConversation suppress the first payload: that flag
				// marks UI initialization, not message ownership. The payload itself is the
				// authoritative request to create the task.
				if (!task && message.askResponse === "messageResponse" && hasMessagePayload) {
					try {
						await provider.createTask(resolved.text ?? "", resolved.images)
					} catch (error) {
						await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
						vscode.window.showErrorMessage(
							`Failed to create task: ${error instanceof Error ? error.message : String(error)}`,
						)
					}
					break
				}

				if (
					task &&
					(isLiveStreamingUserInterrupt || isCancelledStreamingContinuation || isPausedUserContinuation)
				) {
					// Ordinary composer send must reuse the edit/resend transaction.
					// A standalone park+cancel left the first non-resend message undelivered
					// (no model turn). Pass a timestamp that is not in history so the
					// inline-resend fallback parks with continuationKind and cancels/rebuilds.
					const boundaryTs = Date.now() + 1
					await handleEditMessageConfirm(
						boundaryTs,
						resolved.text ?? "",
						false,
						resolved.images,
						true,
						"continuation",
					)
				} else if (task && isCompletionContinuation && completionMessage?.ts !== undefined) {
					// A post-completion message is a resend from the final stable boundary. Use
					// the exact strict edit/resend transaction: rewind the completion tail,
					// persist the prefix, park an edited_resend continuation, then replace the
					// old Task. Keeping a separate completion rehydrate path allowed late
					// finalization to consume the human message without starting a model turn.
					// kilocode_change start
					// The rewind transaction is reused for state integrity, but the payload is
					// a NEW user message after a completed boundary, not an edit of an older
					// message. Tag it as a plain continuation so the model classifies the
					// message semantically (discussion vs. actionable work) instead of being
					// forced into "answer directly, no task work" edited_resend semantics that
					// ended the turn with an empty attempt_completion.
					await handleEditMessageConfirm(
						completionMessage.ts,
						resolved.text ?? "",
						false,
						resolved.images,
						true,
						"continuation",
					)
					// kilocode_change end
				} else if (task && hasPendingAsk && isAskResponseForCurrentAsk) {
					task.handleWebviewAskResponse(message.askResponse!, resolved.text, resolved.images)
				} else if (
					// kilocode_change start
					// A blocking ask whose broadcast was lost (focus race / pending-new-
					// conversation window / hidden webview) never updated the webview's
					// currentAskTsRef, so typed text arrives with a stale askTs and used to
					// fall through to dead-end branches that cleared the queue and dropped
					// the payload entirely — chat froze with no buttons and no recovery.
					// When a blocking ask IS pending and the payload carries real content,
					// answer that ask instead of discarding the message. Empty clicks keep
					// the old protective semantics (drop-only-for-auto-approved-tool-ask).
					task &&
					hasPendingAsk &&
					!isAskResponseForCurrentAsk &&
					hasMessagePayload &&
					message.askResponse === "messageResponse"
				) {
					task.handleWebviewAskResponse(message.askResponse!, resolved.text, resolved.images)
				} else if (
					task &&
					!hasPendingAsk &&
					!hasMessagePayload &&
					(message.askResponse === "yesButtonClicked" || message.askResponse === "noButtonClicked")
				) {
					// kilocode_change start
					// Auto-approved tool asks can leave a brief window where the webview still
					// shows Approve. A late click for that already-settled *tool* ask must be
					// dropped, not rewritten into an empty "continue" user message.
					// Headless runners (A1 agent-runtime) often omit askTs; resolve the last
					// ask row in that case. Sending continue while the tool loop is still
					// active parks the empty payload and cancelTask()s the live turn.
					//
					// Do NOT drop resume_task / api_req_failed / mistake_limit_reached the same
					// way: after an API-key edit the user often returns and clicks Continue on a
					// row that was brieflyked answered during a failed race. Dropping those
					// clicks clears the webview buttons and freezes the chat with no recovery.
					const messages = task.clineMessages ?? []
					let answeredAsk =
						message.askTs !== undefined
							? (task.findMessageByTimestamp?.(message.askTs) ??
								messages.find((clineMessage) => clineMessage.ts === message.askTs))
							: undefined
					if (answeredAsk === undefined) {
						for (let index = messages.length - 1; index >= 0; index--) {
							if (messages[index]?.type === "ask") {
								answeredAsk = messages[index]
								break
							}
						}
					}
					const isDropOnlyAutoApprovedToolAsk =
						answeredAsk?.type === "ask" &&
						answeredAsk.ask === "tool" &&
						(answeredAsk.isAnswered === true || task.isActivelyRunningTaskLoop?.() === true)
					if (isDropOnlyAutoApprovedToolAsk) {
						task.clearStaleWebviewAskResponse()
						task.messageQueueService.clear()
						await provider.postStateToWebview()
						break
					}
					// kilocode_change end
					if (isLiveTerminalSession(task)) {
						task.clearStaleWebviewAskResponse()
						task.messageQueueService.clear()
						void task.handleTerminalOperation(
							message.askResponse === "noButtonClicked" ? "abort" : "continue",
							resolved.text,
							resolved.images,
						)
						await provider.postStateToWebview()
					} else {
						task.clearStaleWebviewAskResponse()
						task.messageQueueService.clear()
						await task.continueTaskFromUserMessage("")
						await provider.postStateToWebview()
					}
				} else if (
					task &&
					isLiveTerminalSession(task) &&
					(hasMessagePayload ||
						message.askResponse === "yesButtonClicked" ||
						message.askResponse === "noButtonClicked")
				) {
					// kilocode_change start
					// Stale Run/Continue buttons can arrive after the original ask already
					// settled. If the shell is still live, treat button clicks as terminal
					// wake/abort instead of clearing UI into a dead state.
					// After the command has completed, leftover terminalProcess (held
					// for command-output ordering) must not swallow a typed send.
					task.clearStaleWebviewAskResponse()
					task.messageQueueService.clear()
					void task.handleTerminalOperation(
						message.askResponse === "noButtonClicked" ? "abort" : "continue",
						resolved.text,
						resolved.images,
					)
					await provider.postStateToWebview()
					// kilocode_change end
				} else if (task && isContinueWithoutPendingAsk) {
					// kilocode_change start
					// A stale Continue click can arrive after the message it referred to was
					// deleted or after cancellation rehydrated the task. Do not clear the UI
					// into a disabled state without starting work; resume with an explicit
					// minimal continuation instead.
					task.clearStaleWebviewAskResponse()
					task.messageQueueService.clear()
					await task.continueTaskFromUserMessage("")
					await provider.postStateToWebview()
					// kilocode_change end
				} else if (task && message.askResponse === "messageResponse" && hasMessagePayload) {
					// Ordinary user text must use the same parked-continuation/rebuild path
					// as edited resends so stale Task state cannot consume the message.
					task.clearStaleWebviewAskResponse()
					task.messageQueueService.clear()
					provider.setPendingCancelledTaskContinuation?.(
						resolved.text ?? "",
						resolved.images,
						undefined,
						task.taskId,
					)
					await cancelTaskAndRestoreUi("ordinary user message continuation")
					// kilocode_change end
				} else if (
					task &&
					!hasMessagePayload &&
					(message.askResponse === "yesButtonClicked" || message.askResponse === "noButtonClicked")
				) {
					// kilocode_change start
					// Empty button clicks without a live ask or terminal process still need to
					// resume the task loop. Otherwise the UI clears buttons and freezes.
					task.clearStaleWebviewAskResponse()
					task.messageQueueService.clear()
					await task.continueTaskFromUserMessage("")
					await provider.postStateToWebview()
					// kilocode_change end
				} else {
					task?.clearStaleWebviewAskResponse()
					task?.messageQueueService.clear()
					await provider.postStateToWebview()
				}
				// kilocode_change end
			}
			break

		case "updateSettings":
			if (message.updatedSettings) {
				for (const [key, value] of Object.entries(message.updatedSettings)) {
					let newValue = value

					if (key === "language") {
						newValue = value ?? "en"
						changeLanguage(newValue as Language)
					} else if (key === "allowedCommands") {
						const commands = value ?? []

						newValue = Array.isArray(commands)
							? commands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
							: []

						await vscode.workspace
							.getConfiguration(Package.name)
							.update("allowedCommands", newValue, vscode.ConfigurationTarget.Global)
					} else if (key === "deniedCommands") {
						const commands = value ?? []

						newValue = Array.isArray(commands)
							? commands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
							: []

						await vscode.workspace
							.getConfiguration(Package.name)
							.update("deniedCommands", newValue, vscode.ConfigurationTarget.Global)
					} else if (key === "ttsEnabled") {
						newValue = value ?? true
						setTtsEnabled(newValue as boolean)
					} else if (key === "ttsSpeed") {
						newValue = value ?? 1.0
						setTtsSpeed(newValue as number)
					} else if (key === "terminalShellIntegrationTimeout") {
						if (value !== undefined) {
							Terminal.setShellIntegrationTimeout(value as number)
						}
					} else if (key === "terminalCompletedTerminalLimitEnabled") {
						// kilocode_change start
						if (value !== undefined) {
							TerminalRegistry.setCompletedTerminalLimitEnabled(value as boolean)
						}
						// kilocode_change end
					} else if (key === "terminalCompletedTerminalLimit") {
						// kilocode_change start
						if (value !== undefined) {
							TerminalRegistry.setCompletedTerminalLimit(value as number)
						}
						// kilocode_change end
					} else if (key === "terminalShellIntegrationDisabled") {
						if (value !== undefined) {
							Terminal.setShellIntegrationDisabled(value as boolean)
						}
					} else if (key === "terminalCommandDelay") {
						if (value !== undefined) {
							Terminal.setCommandDelay(value as number)
						}
					} else if (key === "terminalPowershellCounter") {
						if (value !== undefined) {
							Terminal.setPowershellCounter(value as boolean)
						}
					} else if (key === "terminalZshClearEolMark") {
						if (value !== undefined) {
							Terminal.setTerminalZshClearEolMark(value as boolean)
						}
					} else if (key === "terminalZshOhMy") {
						if (value !== undefined) {
							Terminal.setTerminalZshOhMy(value as boolean)
						}
					} else if (key === "terminalZshP10k") {
						if (value !== undefined) {
							Terminal.setTerminalZshP10k(value as boolean)
						}
					} else if (key === "terminalZdotdir") {
						if (value !== undefined) {
							Terminal.setTerminalZdotdir(value as boolean)
						}
					} else if (key === "terminalCompressProgressBar") {
						if (value !== undefined) {
							Terminal.setCompressProgressBar(value as boolean)
						}
					} else if (key === "mcpEnabled") {
						newValue = value ?? true
						const mcpHub = provider.getMcpHub()

						if (mcpHub) {
							await mcpHub.handleMcpEnabledChange(newValue as boolean)
						}
					} else if (key === "experiments") {
						if (!value) {
							continue
						}

						newValue = {
							...(getGlobalState("experiments") ?? experimentDefault),
							...(value as Record<ExperimentId, boolean>),
						}
					} else if (key === "customSupportPrompts") {
						if (!value) {
							continue
						}
					}

					await provider.contextProxy.setValue(key as keyof RooCodeSettings, newValue)
				}

				await provider.postStateToWebview()
			}

			break

		case "terminalOperation":
			if (message.terminalOperation) {
				// kilocode_change start
				// After a command finishes, the webview may still emit terminalOperation for a
				// stale command_output row. If there is no live terminal process:
				// - typed text becomes a real continuation
				// - empty Continue must also resume the task loop (manual recovery button)
				// Otherwise the UI shows Continue, the click clears buttons, and nothing runs.
				// Route abort from the folder-rail process list by taskId.
				// Missing live task is fail-closed: never kill the focused chat instead.
				// Continue/watchdog still prefers the focused conversation so a
				// history reopen cannot swallow the click into an unrelated stack top.
				const focusedTerminalTask = message.taskId
					? provider.getTaskFromStack(message.taskId)
					: (provider.getFocusedChatTask?.() ?? provider.getCurrentTask())
				const task = message.taskId ? focusedTerminalTask : (focusedTerminalTask ?? provider.getCurrentTask())
				const text = message.terminalOperationText
				const images = message.terminalOperationImages
				const hasMessagePayload = !!(text?.trim() || images?.length)

				if (message.terminalOperation === "abort" && message.taskId && message.executionId) {
					provider.killTrackedCommandPid?.(message.taskId, message.executionId)
					provider.untrackCommandExecution?.(message.taskId, message.executionId)
					await provider.postStateToWebview()
				} else if (task && isLiveTerminalSession(task)) {
					await task.handleTerminalOperation(message.terminalOperation, text, images)
				} else if (task && message.terminalOperation === "continue") {
					task.clearStaleWebviewAskResponse()
					task.messageQueueService.clear()
					await task.continueTaskFromUserMessage(text ?? "", images)
					await provider.postStateToWebview()
				} else if (task) {
					task.clearStaleWebviewAskResponse()
					await provider.postStateToWebview()
				}
				// kilocode_change end
			}
			break
		case "requestCommandOutput": {
			const task = provider.getFocusedChatTask?.() ?? provider.getCurrentTask()
			const ts = message.messageTs
			const stored =
				typeof ts === "number"
					? (task?.findMessageByTimestamp?.(ts) ??
						task?.clineMessages?.find((clineMessage) => clineMessage.ts === ts))
					: undefined
			await provider.postMessageToWebview({
				type: "commandOutputFull",
				messageTs: ts,
				text: stored?.text,
			})
			break
		}
		case "requestTranscriptPage": {
			const task = provider.getFocusedChatTask?.() ?? provider.getCurrentTask()
			const requestId = message.pageRequestId
			if (!task || !requestId) break
			const taskId = task.taskId
			const instanceId = task.instanceId
			const direction = message.pageDirection ?? "backward"
			try {
				const taskDir = await getTaskDirectoryPath(provider.contextProxy.globalStorageUri.fsPath, taskId)
				const filePath = path.join(taskDir, GlobalFileNames.uiMessages)
				let anchorIndex = message.pageStartIndex
				if (anchorIndex === undefined && typeof message.messageTs === "number") {
					const focusIndex = task.clineMessages.findIndex((row) => row.ts === message.messageTs)
					anchorIndex = focusIndex < 0 ? undefined : focusIndex
				}
				const page = await readUiMessagesPage<ClineMessage>(filePath, {
					anchorIndex,
					direction,
					maxRows: UI_MESSAGE_PAGE_LIMITS.maxRows,
					maxPageBytes: UI_MESSAGE_PAGE_LIMITS.maxPageBytes,
				})
				const focused = provider.getFocusedChatTask?.() ?? provider.getCurrentTask()
				if (focused?.taskId !== taskId || focused.instanceId !== instanceId) break
				await provider.postMessageToWebview({
					type: "transcriptPageResponse",
					transcriptPageRequestId: requestId,
					transcriptPageTaskId: taskId,
					transcriptPageInstanceId: instanceId,
					transcriptPageMessages: page.records,
					transcriptPageStartIndex: page.startIndex,
					transcriptPageHasPrevious: page.previousAnchorIndex !== null,
					transcriptPageHasNext: page.nextAnchorIndex !== null,
				})
			} catch (error) {
				provider.log(`[requestTranscriptPage] ${error instanceof Error ? error.message : String(error)}`)
				await provider.postMessageToWebview({
					type: "transcriptPageResponse",
					transcriptPageRequestId: requestId,
					transcriptPageTaskId: taskId,
					transcriptPageInstanceId: instanceId,
					text: error instanceof Error ? error.message : String(error),
				})
			}
			break
		}
		case "clearTask":
			// Clear task resets the current session. Delegation flows are
			// handled via metadata; parent resumption occurs through
			// reopenParentFromDelegation, not via finishSubTask.
			await provider.clearTask()
			await provider.postStateToWebview()
			break
		case "didShowAnnouncement":
			await updateGlobalState("lastShownAnnouncementId", provider.latestAnnouncementId)
			await provider.postStateToWebview()
			break
		case "selectImages":
			const images = await selectImages()
			await provider.postMessageToWebview({
				type: "selectedImages",
				images,
				context: message.context,
				messageTs: message.messageTs,
			})
			break
		case "captureScreenshot": {
			const capture = await captureScreenshotWithComment()
			if (capture.status !== "ok") {
				break
			}
			// Open the overlay editor instead of a native InputBox. The
			// annotated image is ingested only after the user confirms.
			try {
				await vscode.commands.executeCommand(getCommand("focusPanel"))
			} catch (error) {
				console.error("Failed to focus panel after screenshot", error)
			}
			await provider.postMessageToWebview({
				type: "openScreenshotAnnotate",
				image: capture.image,
			})
			break
		}
		case "exportCurrentTask":
			const currentTaskId = provider.getCurrentTask()?.taskId
			if (currentTaskId) {
				provider.exportTaskWithId(currentTaskId)
			}
			break
		case "shareCurrentTask":
			const shareTaskId = provider.getCurrentTask()?.taskId
			const clineMessages = provider.getCurrentTask()?.clineMessages

			if (!shareTaskId) {
				vscode.window.showErrorMessage(t("common:errors.share_no_active_task"))
				break
			}

			try {
				const visibility = message.visibility || "organization"
				const result = await CloudService.instance.shareTask(shareTaskId, visibility)

				if (result.success && result.shareUrl) {
					// Show success notification
					const messageKey =
						visibility === "public"
							? "common:info.public_share_link_copied"
							: "common:info.organization_share_link_copied"
					vscode.window.showInformationMessage(t(messageKey))

					// Send success feedback to webview for inline display
					await provider.postMessageToWebview({
						type: "shareTaskSuccess",
						visibility,
						text: result.shareUrl,
					})
				} else {
					// Handle error
					const errorMessage = result.error || "Failed to create share link"
					if (errorMessage.includes("Authentication")) {
						vscode.window.showErrorMessage(t("common:errors.share_auth_required"))
					} else if (errorMessage.includes("sharing is not enabled")) {
						vscode.window.showErrorMessage(t("common:errors.share_not_enabled"))
					} else if (errorMessage.includes("not found")) {
						vscode.window.showErrorMessage(t("common:errors.share_task_not_found"))
					} else {
						vscode.window.showErrorMessage(errorMessage)
					}
				}
			} catch (error) {
				provider.log(`[shareCurrentTask] Unexpected error: ${error}`)
				vscode.window.showErrorMessage(t("common:errors.share_task_failed"))
			}
			break
		case "showTaskWithId":
			provider.showTaskWithId(message.text!)
			break
		case "condenseTaskContextRequest":
			provider.condenseTaskContext(message.text!)
			break
		case "deleteTaskWithId":
			provider.deleteTaskWithId(message.text!)
			break
		case "deleteMultipleTasksWithIds": {
			const ids = message.ids
			const excludeFavorites = message.excludeFavorites

			if (Array.isArray(ids)) {
				// kilocode_change start: Use deleteMultipleTasks which handles excludeFavorites
				try {
					await provider.deleteMultipleTasks(ids, excludeFavorites)
					await provider.postStateToWebview()
					console.log(`Batch deletion completed: ${ids.length} tasks processed`)
				} catch (error) {
					console.log(`Batch deletion failed: ${error instanceof Error ? error.message : String(error)}`)
				}
				// kilocode_change end
			}
			break
		}
		case "exportTaskWithId":
			provider.exportTaskWithId(message.text!)
			break
		case "getTaskWithAggregatedCosts": {
			try {
				const taskId = message.text
				if (!taskId) {
					throw new Error("Task ID is required")
				}
				const result = await provider.getTaskWithAggregatedCosts(taskId)
				await provider.postMessageToWebview({
					type: "taskWithAggregatedCosts",
					// IMPORTANT: ChatView stores aggregatedCostsMap keyed by message.text (taskId)
					// so we must include it here.
					text: taskId,
					historyItem: result.historyItem,
					aggregatedCosts: result.aggregatedCosts,
				})
			} catch (error) {
				console.error("Error getting task with aggregated costs:", error)
				await provider.postMessageToWebview({
					type: "taskWithAggregatedCosts",
					// Include taskId when available for correlation in UI logs.
					text: message.text,
					error: error instanceof Error ? error.message : String(error),
				})
			}
			break
		}
		case "importSettings": {
			await importSettingsWithFeedback({
				providerSettingsManager: provider.providerSettingsManager,
				contextProxy: provider.contextProxy,
				customModesManager: provider.customModesManager,
				provider: provider,
			})
			await provider.postMessageToWebview({ type: "settingsImported" })
			break
		}
		case "exportSettings":
			await exportSettings({
				providerSettingsManager: provider.providerSettingsManager,
				contextProxy: provider.contextProxy,
			})

			break
		case "resetState":
			await provider.resetState()
			break
		case "flushRouterModels":
			const routerNameFlush: RouterName = toRouterName(message.text)
			// Note: flushRouterModels is a generic flush without credentials
			// For providers that need credentials, use their specific handlers
			await flushModels({ provider: routerNameFlush } as GetModelsOptions, true)
			break
		case "requestRouterModels":
			const { apiConfiguration } = await provider.getState()

			// Optional single provider filter from webview
			const requestedProvider = message?.values?.provider
			const providerFilter = requestedProvider ? toRouterName(requestedProvider) : undefined

			// Optional refresh flag to flush cache before fetching (useful for providers requiring credentials)
			const shouldRefresh = message?.values?.refresh === true

			const routerModels: Record<RouterName, ModelRecord> = providerFilter
				? ({ [providerFilter]: {} } as Record<RouterName, ModelRecord>)
				: {
						// kilocode_change start
						ovhcloud: {},
						inception: {},
						kilocode: {},
						gemini: {},
						deepseek: {},
						groq: {},
						mistral: {},
						cerebras: {},
						zai: {},
						xai: {}, // kilocode_change: xAI discoverable vendor
						// kilocode_change end
						openrouter: {},
						"vercel-ai-gateway": {},
						huggingface: {},
						litellm: {},
						deepinfra: {},
						"io-intelligence": {},
						requesty: {},
						unbound: {},
						glama: {}, // kilocode_change
						ollama: {},
						lmstudio: {},
						roo: {},
						synthetic: {}, // kilocode_change
						"sap-ai-core": {}, // kilocode_change
						chutes: {},
						"nano-gpt": {}, // kilocode_change
					}

			const safeGetModels = async (options: GetModelsOptions): Promise<ModelRecord> => {
				try {
					return await getModels(options)
				} catch (error) {
					console.error(
						`Failed to fetch models in webviewMessageHandler requestRouterModels for ${options.provider}:`,
						error,
					)

					throw error // Re-throw to be caught by Promise.allSettled.
				}
			}

			// kilocode_change start: openrouter auth, kilocode provider
			const openRouterApiKey = apiConfiguration.openRouterApiKey || message?.values?.openRouterApiKey
			const openRouterBaseUrl = apiConfiguration.openRouterBaseUrl || message?.values?.openRouterBaseUrl

			// Base candidates (only those handled by this aggregate fetcher)
			const candidates: { key: RouterName; options: GetModelsOptions }[] = [
				{
					key: "openrouter",
					options: { provider: "openrouter", apiKey: openRouterApiKey, baseUrl: openRouterBaseUrl },
				},
				{
					key: "gemini",
					options: {
						provider: "gemini",
						apiKey: apiConfiguration.geminiApiKey,
						baseUrl: apiConfiguration.googleGeminiBaseUrl,
					},
				},
				{
					key: "requesty",
					options: {
						provider: "requesty",
						apiKey: apiConfiguration.requestyApiKey,
						baseUrl: apiConfiguration.requestyBaseUrl,
					},
				},
				{ key: "glama", options: { provider: "glama" } }, // kilocode_change
				{ key: "unbound", options: { provider: "unbound", apiKey: apiConfiguration.unboundApiKey } },
				{
					key: "kilocode",
					options: {
						provider: "kilocode",
						kilocodeToken: apiConfiguration.kilocodeToken,
						kilocodeOrganizationId: apiConfiguration.kilocodeOrganizationId,
					},
				},
				{ key: "ollama", options: { provider: "ollama", baseUrl: apiConfiguration.ollamaBaseUrl } },
				{ key: "vercel-ai-gateway", options: { provider: "vercel-ai-gateway" } },
				{
					key: "deepinfra",
					options: {
						provider: "deepinfra",
						apiKey: apiConfiguration.deepInfraApiKey,
						baseUrl: apiConfiguration.deepInfraBaseUrl,
					},
				},
				// kilocode_change start
				{
					key: "nano-gpt",
					options: {
						provider: "nano-gpt",
						apiKey: apiConfiguration.nanoGptApiKey,
						nanoGptModelList: apiConfiguration.nanoGptModelList,
					},
				},
				// kilocode_change end
				{
					key: "ovhcloud",
					options: {
						provider: "ovhcloud",
						apiKey: apiConfiguration.ovhCloudAiEndpointsApiKey,
						baseUrl: apiConfiguration.ovhCloudAiEndpointsBaseUrl,
					},
				},
				{
					key: "inception",
					options: {
						provider: "inception",
						apiKey: apiConfiguration.inceptionLabsApiKey,
						baseUrl: apiConfiguration.inceptionLabsBaseUrl,
					},
				},
				{ key: "synthetic", options: { provider: "synthetic", apiKey: apiConfiguration.syntheticApiKey } }, // kilocode_change
				{
					key: "roo",
					options: {
						provider: "roo",
						baseUrl: process.env.ROO_CODE_PROVIDER_URL ?? "https://api.roocode.com/proxy",
						apiKey: CloudService.hasInstance()
							? CloudService.instance.authService?.getSessionToken()
							: undefined,
					},
				},
				{
					key: "chutes",
					options: { provider: "chutes", apiKey: apiConfiguration.chutesApiKey },
				},
			]
			// kilocode_change end

			// kilocode_change start: authenticated dedicated vendor model directories
			// Request values represent the currently edited form and must win over saved state.
			const requestedApiKey = message?.values?.apiKey
			const requestedBaseUrl = message?.values?.baseUrl
			// kilocode_change (defect T, 9.2.8): anonymous discovery — the vendor
			// /models endpoints answer without auth, so these candidates are
			// ALWAYS pushed. A present key upgrades the call to authenticated
			// discovery (may reveal account-specific availability), but its
			// absence no longer hides the whole model list (grok-4.7 etc. now
			// auto-detect before any key is typed).
			const deepSeekApiKey = requestedApiKey ?? apiConfiguration.deepSeekApiKey
			candidates.push({
				key: "deepseek",
				options: {
					provider: "deepseek",
					apiKey: deepSeekApiKey,
					baseUrl: requestedBaseUrl ?? apiConfiguration.deepSeekBaseUrl,
				},
			})
			const groqApiKey = requestedApiKey ?? apiConfiguration.groqApiKey
			candidates.push({
				key: "groq",
				options: { provider: "groq", apiKey: groqApiKey, baseUrl: requestedBaseUrl },
			})
			const mistralApiKey = requestedApiKey ?? apiConfiguration.mistralApiKey
			candidates.push({
				key: "mistral",
				options: { provider: "mistral", apiKey: mistralApiKey, baseUrl: requestedBaseUrl },
			})
			const cerebrasApiKey = requestedApiKey ?? apiConfiguration.cerebrasApiKey
			candidates.push({
				key: "cerebras",
				options: { provider: "cerebras", apiKey: cerebrasApiKey, baseUrl: requestedBaseUrl },
			})
			const zaiApiKey = requestedApiKey ?? apiConfiguration.zaiApiKey
			{
				const zaiLine = apiConfiguration.zaiApiLine ?? "international_coding"
				candidates.push({
					key: "zai",
					options: {
						provider: "zai",
						apiKey: zaiApiKey,
						baseUrl: requestedBaseUrl ?? zaiApiLineConfigs[zaiLine].baseUrl,
					},
				})
			}
			// kilocode_change: xAI joined the discoverable-vendor pipeline —
			// models auto-detect (with or without an API key).
			const xaiApiKey = requestedApiKey ?? apiConfiguration.xaiApiKey
			candidates.push({
				key: "xai",
				options: { provider: "xai", apiKey: xaiApiKey, baseUrl: requestedBaseUrl },
			})
			// kilocode_change end

			// IO Intelligence is conditional on api key
			if (apiConfiguration.ioIntelligenceApiKey) {
				candidates.push({
					key: "io-intelligence",
					options: { provider: "io-intelligence", apiKey: apiConfiguration.ioIntelligenceApiKey },
				})
			}

			// LiteLLM is conditional on baseUrl+apiKey
			const litellmApiKey = apiConfiguration.litellmApiKey || message?.values?.litellmApiKey
			const litellmBaseUrl = apiConfiguration.litellmBaseUrl || message?.values?.litellmBaseUrl

			if (litellmApiKey && litellmBaseUrl) {
				// If explicit credentials are provided in message.values (from Refresh Models button),
				// flush the cache first to ensure we fetch fresh data with the new credentials
				if (message?.values?.litellmApiKey || message?.values?.litellmBaseUrl) {
					await flushModels({ provider: "litellm", apiKey: litellmApiKey, baseUrl: litellmBaseUrl }, true)
				}

				candidates.push({
					key: "litellm",
					options: { provider: "litellm", apiKey: litellmApiKey, baseUrl: litellmBaseUrl },
				})
			}

			// Apply single provider filter if specified
			const modelFetchPromises = providerFilter
				? candidates.filter(({ key }) => key === providerFilter)
				: candidates

			// If refresh flag is set and we have a specific provider, flush its cache first
			if (shouldRefresh && providerFilter && modelFetchPromises.length > 0) {
				const targetCandidate = modelFetchPromises[0]
				await flushModels(targetCandidate.options, true)
			}

			const results = await Promise.allSettled(
				modelFetchPromises.map(async ({ key, options }) => {
					const models = await safeGetModels(options)
					return { key, models } // The key is `ProviderName` here.
				}),
			)

			results.forEach((result, index) => {
				const routerName = modelFetchPromises[index].key

				if (result.status === "fulfilled") {
					routerModels[routerName] = result.value.models

					// Ollama and LM Studio settings pages still need these events. They are not fetched here.
				} else {
					// Handle rejection: Post a specific error message for this provider.
					const errorMessage = result.reason instanceof Error ? result.reason.message : String(result.reason)
					console.error(`Error fetching models for ${routerName}:`, result.reason)

					routerModels[routerName] = {} // Ensure it's an empty object in the main routerModels message.

					provider.postMessageToWebview({
						type: "singleRouterModelFetchResponse",
						success: false,
						error: errorMessage,
						values: { provider: routerName },
					})
				}
			})

			provider.postMessageToWebview({
				type: "routerModels",
				routerModels,
				values: providerFilter ? { provider: requestedProvider } : undefined,
			})
			break
		case "requestOllamaModels": {
			// Specific handler for Ollama models only.
			const { apiConfiguration: ollamaApiConfig } = await provider.getState()
			try {
				const ollamaOptions = {
					provider: "ollama" as const,
					baseUrl: ollamaApiConfig.ollamaBaseUrl,
					apiKey: ollamaApiConfig.ollamaApiKey,
					numCtx: ollamaApiConfig.ollamaNumCtx, // kilocode_change
				}
				// Flush cache and refresh to ensure fresh models.
				await flushModels(ollamaOptions, true)

				const ollamaModels = await getModels(ollamaOptions)

				if (Object.keys(ollamaModels).length > 0) {
					provider.postMessageToWebview({ type: "ollamaModels", ollamaModels: ollamaModels })
				}
			} catch (error) {
				// Silently fail - user hasn't configured Ollama yet
				console.debug("Ollama models fetch failed:", error)
			}
			break
		}
		case "requestLmStudioModels": {
			// Specific handler for LM Studio models only.
			const { apiConfiguration: lmStudioApiConfig } = await provider.getState()
			try {
				const lmStudioOptions = {
					provider: "lmstudio" as const,
					baseUrl: lmStudioApiConfig.lmStudioBaseUrl,
				}
				// Flush cache and refresh to ensure fresh models.
				await flushModels(lmStudioOptions, true)

				const lmStudioModels = await getModels(lmStudioOptions)

				if (Object.keys(lmStudioModels).length > 0) {
					provider.postMessageToWebview({
						type: "lmStudioModels",
						lmStudioModels: lmStudioModels,
					})
				}
			} catch (error) {
				// Silently fail - user hasn't configured LM Studio yet.
				console.debug("LM Studio models fetch failed:", error)
			}
			break
		}
		case "requestRooModels": {
			// Specific handler for Roo models only - flushes cache to ensure fresh auth token is used
			try {
				const rooOptions = {
					provider: "roo" as const,
					baseUrl: process.env.ROO_CODE_PROVIDER_URL ?? "https://api.roocode.com/proxy",
					apiKey: CloudService.hasInstance()
						? CloudService.instance.authService?.getSessionToken()
						: undefined,
				}
				// Flush cache and refresh to ensure fresh models with current auth state
				await flushModels(rooOptions, true)

				const rooModels = await getModels(rooOptions)

				// Always send a response, even if no models are returned
				provider.postMessageToWebview({
					type: "singleRouterModelFetchResponse",
					success: true,
					values: { provider: "roo", models: rooModels },
				})
			} catch (error) {
				// Send error response
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.postMessageToWebview({
					type: "singleRouterModelFetchResponse",
					success: false,
					error: errorMessage,
					values: { provider: "roo" },
				})
			}
			break
		}
		case "requestRooCreditBalance": {
			// Fetch Roo credit balance using CloudAPI
			const requestId = message.requestId
			try {
				if (!CloudService.hasInstance() || !CloudService.instance.cloudAPI) {
					throw new Error("Cloud service not available")
				}

				const balance = await CloudService.instance.cloudAPI.creditBalance()

				provider.postMessageToWebview({
					type: "rooCreditBalance",
					requestId,
					values: { balance },
				})
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.postMessageToWebview({
					type: "rooCreditBalance",
					requestId,
					values: { error: errorMessage },
				})
			}
			break
		}
		case "requestOpenAiModels":
			// kilocode_change start: fetch with baseUrl even without a key, and echo it back
			if (message?.values?.baseUrl) {
				const openAiModels = await getOpenAiModels(
					message?.values?.baseUrl,
					message?.values?.apiKey,
					message?.values?.openAiHeaders,
				)

				provider.postMessageToWebview({
					type: "openAiModels",
					openAiModels,
					openAiModelInfos: openAiModels.modelInfos,
					values: { baseUrl: message.values.baseUrl },
				})
			}
			// kilocode_change end

			break
		case "requestVsCodeLmModels":
			const vsCodeLmModels = await getVsCodeLmModels()
			// TODO: Cache like we do for OpenRouter, etc?
			provider.postMessageToWebview({ type: "vsCodeLmModels", vsCodeLmModels })
			break
		case "requestHuggingFaceModels":
			// TODO: Why isn't this handled by `requestRouterModels` above?
			try {
				const { getHuggingFaceModelsWithMetadata } = await import("../../api/providers/fetchers/huggingface")
				const huggingFaceModelsResponse = await getHuggingFaceModelsWithMetadata()

				provider.postMessageToWebview({
					type: "huggingFaceModels",
					huggingFaceModels: huggingFaceModelsResponse.models,
				})
			} catch (error) {
				console.error("Failed to fetch Hugging Face models:", error)
				provider.postMessageToWebview({ type: "huggingFaceModels", huggingFaceModels: [] })
			}
			break
		// kilocode_change start
		case "requestSapAiCoreModels": {
			// Specific handler for SAP AI Core models only.
			if (message?.values?.sapAiCoreServiceKey) {
				try {
					// Flush cache first to ensure fresh models.
					await flushModels(
						{
							provider: "sap-ai-core",
						},
						true,
					)

					const sapAiCoreModels = await getModels({
						provider: "sap-ai-core",
					})

					if (Object.keys(sapAiCoreModels).length > 0) {
						provider.postMessageToWebview({ type: "sapAiCoreModels", sapAiCoreModels: sapAiCoreModels })
					}
				} catch (error) {
					console.error("SAP AI Core models fetch failed:", error)
				}
			}
			break
		}
		case "requestSapAiCoreDeployments": {
			if (message?.values?.sapAiCoreServiceKey) {
				try {
					const sapAiCoreDeployments = await getSapAiCoreDeployments(
						message?.values?.sapAiCoreServiceKey,
						message?.values?.sapAiCoreResourceGroup,
					)

					if (Object.keys(sapAiCoreDeployments).length > 0) {
						provider.postMessageToWebview({
							type: "sapAiCoreDeployments",
							sapAiCoreDeployments:
								// Cast to canonical type from @roo-code/types to avoid drift.
								sapAiCoreDeployments as unknown as import("@roo-code/types").DeploymentRecord, // kilocode_change
						})
					}
				} catch (error) {
					console.error("SAP AI Core deployments fetch failed:", error)
				}
			}
			break
		}
		// kilocode_change end
		case "openImage":
			openImage(message.text!, { values: message.values })
			break
		case "saveImage":
			saveImage(message.dataUri!)
			break
		case "openHtmlApp": {
			const htmlPath = message.text ?? ""
			if (htmlPath) {
				await openHtmlAppInEditor(htmlPath)
			}
			break
		}
		case "openFile":
			let filePath: string = message.text!
			if (!path.isAbsolute(filePath)) {
				filePath = path.join(getCurrentCwd(), filePath)
			}
			openFile(filePath, message.values as { create?: boolean; content?: string; line?: number })
			break
		case "openMention":
			openMention(getCurrentCwd(), message.text)
			break
		case "openExternal":
			if (message.url) {
				vscode.env.openExternal(vscode.Uri.parse(message.url))
			}
			break
		case "checkpointDiff":
			const result = checkoutDiffPayloadSchema.safeParse(message.payload)

			if (result.success) {
				await provider.getCurrentTask()?.checkpointDiff(result.data)
			}

			break
		// kilocode_change start
		case "seeNewChanges":
			const task = provider.getCurrentTask()
			if (task && message.payload && message.payload) {
				await seeNewChanges(task, (message.payload as SeeNewChangesPayload).commitRange)
			}
			break
		case "tasksByIdRequest": {
			const request = message.payload as TasksByIdRequestPayload
			await provider.postMessageToWebview({
				type: "tasksByIdResponse",
				payload: {
					requestId: request.requestId,
					tasks: provider.getTaskHistory().filter((task) => request.taskIds.includes(task.id)),
				},
			})
			break
		}
		case "taskHistoryRequest": {
			await provider.postMessageToWebview({
				type: "taskHistoryResponse",
				payload: getTaskHistory(
					provider.getTaskHistory(),
					provider.cwd,
					message.payload as TaskHistoryRequestPayload,
				),
			})
			break
		}
		// kilocode_change end
		case "requestCheckpointRestoreApproval": {
			const result = requestCheckpointRestoreApprovalPayloadSchema.safeParse(message.payload)

			if (result.success) {
				const { commitHash, checkpointTs, messagesToRemove, confirmationText } = result.data
				const task = provider.getCurrentTask()

				if (task) {
					const askMessage = {
						ts: Date.now(),
						type: "ask" as const,
						ask: "checkpoint_restore" as const,
						text: JSON.stringify({
							commitHash,
							checkpointTs,
							messagesToRemove,
							confirmationText,
						}),
					}

					task.clineMessages.push(askMessage)
					await provider.postStateToWebview()
				}
			}

			break
		}
		case "checkpointRestore": {
			const result = checkoutRestorePayloadSchema.safeParse(message.payload)

			if (result.success) {
				await cancelTaskAndRestoreUi("checkpoint restore")

				try {
					await pWaitFor(() => provider.getCurrentTask()?.isInitialized === true, { timeout: 3_000 })
				} catch (error) {
					vscode.window.showErrorMessage(t("common:errors.checkpoint_timeout"))
				}

				try {
					await provider.getCurrentTask()?.checkpointRestore(result.data)
				} catch (error) {
					vscode.window.showErrorMessage(t("common:errors.checkpoint_failed"))
				}
			}

			break
		}
		case "cancelTask":
			{
				if (message.targetSessionId) {
					try {
						await provider.focusTask(message.targetSessionId)
					} catch (error) {
						provider.log(
							`[cancelTask] Failed to focus ${message.targetSessionId}: ${
								error instanceof Error ? error.message : String(error)
							}`,
						)
					}
				}
				const focused = provider.getFocusedChatTask?.() ?? provider.getCurrentTask?.()
				provider.clearPendingCancelledTaskContinuation?.(focused?.taskId)
				await cancelTaskAndRestoreUi("explicit cancel request")
			}
			break
		case "cancelAutoApproval":
			// Cancel any pending auto-approval timeout for the current task
			provider.getCurrentTask()?.cancelAutoApprovalTimeout()
			break
		case "killBrowserSession":
			{
				const task = provider.getCurrentTask()
				if (task?.browserSession) {
					await task.browserSession.closeBrowser()
					await provider.postStateToWebview()
				}
			}
			break
		case "openBrowserSessionPanel":
			{
				// Toggle the Browser Session panel (open if closed, close if open)
				const panelManager = BrowserSessionPanelManager.getInstance(provider)
				await panelManager.toggle()
			}
			break
		case "showBrowserSessionPanelAtStep":
			{
				const panelManager = BrowserSessionPanelManager.getInstance(provider)

				// If this is a launch action, reset the manual close flag
				if (message.isLaunchAction) {
					panelManager.resetManualCloseFlag()
				}

				// Show panel if:
				// 1. Manual click (forceShow) - always show
				// 2. Launch action - always show and reset flag
				// 3. Auto-open for non-launch action - only if user hasn't manually closed
				if (message.forceShow || message.isLaunchAction || panelManager.shouldAllowAutoOpen()) {
					// Ensure panel is shown and populated
					await panelManager.show()

					// Navigate to a specific step if provided
					// For launch actions: navigate to step 0
					// For manual clicks: navigate to the clicked step
					// For auto-opens of regular actions: don't navigate, let BrowserSessionRow's
					// internal auto-advance logic handle it (only advances if user is on most recent step)
					if (typeof message.stepIndex === "number" && message.stepIndex >= 0) {
						await panelManager.navigateToStep(message.stepIndex)
					}
				}
			}
			break
		case "refreshBrowserSessionPanel":
			{
				// Re-send the latest browser session snapshot to the panel
				const panelManager = BrowserSessionPanelManager.getInstance(provider)
				const task = provider.getCurrentTask()
				if (task) {
					const messages = task.clineMessages || []
					const browserSessionStartIndex = messages.findIndex(
						(m) =>
							m.ask === "browser_action_launch" ||
							(m.say === "browser_session_status" && m.text?.includes("opened")),
					)
					const browserSessionMessages =
						browserSessionStartIndex !== -1 ? messages.slice(browserSessionStartIndex) : []
					const isBrowserSessionActive = task.browserSession?.isSessionActive() ?? false
					await panelManager.updateBrowserSession(browserSessionMessages, isBrowserSessionActive)
				}
			}
			break
		case "allowedCommands": {
			// Validate and sanitize the commands array
			const commands = message.commands ?? []
			const validCommands = Array.isArray(commands)
				? commands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
				: []

			await updateGlobalState("allowedCommands", validCommands)

			// Also update workspace settings.
			await vscode.workspace
				.getConfiguration(Package.name)
				.update("allowedCommands", validCommands, vscode.ConfigurationTarget.Global)

			break
		}
		case "deniedCommands": {
			// Validate and sanitize the commands array
			const commands = message.commands ?? []
			const validCommands = Array.isArray(commands)
				? commands.filter((cmd) => typeof cmd === "string" && cmd.trim().length > 0)
				: []

			await updateGlobalState("deniedCommands", validCommands)

			// Also update workspace settings.
			await vscode.workspace
				.getConfiguration(Package.name)
				.update("deniedCommands", validCommands, vscode.ConfigurationTarget.Global)

			break
		}
		case "openCustomModesSettings": {
			const customModesFilePath = await provider.customModesManager.getCustomModesFilePath()

			if (customModesFilePath) {
				openFile(customModesFilePath)
			}

			break
		}
		case "openKeyboardShortcuts": {
			// Open VSCode keyboard shortcuts settings and optionally filter to show the Roo Code commands
			const searchQuery = message.text || ""
			if (searchQuery) {
				// Open with a search query pre-filled
				await vscode.commands.executeCommand("workbench.action.openGlobalKeybindings", searchQuery)
			} else {
				// Just open the keyboard shortcuts settings
				await vscode.commands.executeCommand("workbench.action.openGlobalKeybindings")
			}
			break
		}
		case "openMcpSettings": {
			const mcpSettingsFilePath = await provider.getMcpHub()?.getMcpSettingsFilePath()

			if (mcpSettingsFilePath) {
				openFile(mcpSettingsFilePath)
			}

			break
		}
		case "openProjectMcpSettings": {
			if (!vscode.workspace.workspaceFolders?.length) {
				vscode.window.showErrorMessage(t("common:errors.no_workspace"))
				return
			}

			const workspaceFolder = getCurrentCwd()
			// kilocode_change: unified .deeptask config dir (via project config resolver)
			const rooDir = getProjectRooDirectoryForCwd(workspaceFolder)
			const mcpPath = path.join(rooDir, "mcp.json")

			try {
				await fs.mkdir(rooDir, { recursive: true })
				const exists = await fileExistsAtPath(mcpPath)

				if (!exists) {
					await safeWriteJson(mcpPath, { mcpServers: {} })
				}

				openFile(mcpPath)
			} catch (error) {
				vscode.window.showErrorMessage(t("mcp:errors.create_json", { error: `${error}` }))
			}

			break
		}
		case "deleteMcpServer": {
			if (!message.serverName) {
				break
			}

			try {
				provider.log(`Attempting to delete MCP server: ${message.serverName}`)
				await provider.getMcpHub()?.deleteServer(message.serverName, message.source as "global" | "project")
				provider.log(`Successfully deleted MCP server: ${message.serverName}`)

				// Refresh the webview state
				await provider.postStateToWebview()
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Failed to delete MCP server: ${errorMessage}`)
				// Error messages are already handled by McpHub.deleteServer
			}
			break
		}
		case "restartMcpServer": {
			try {
				await provider.getMcpHub()?.restartConnection(message.text!, message.source as "global" | "project")
			} catch (error) {
				provider.log(
					`Failed to retry connection for ${message.text}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
			}
			break
		}
		// kilocode_change start: MCP OAuth sign-in handler
		case "mcpServerOAuthSignIn": {
			try {
				const mcpHub = provider.getMcpHub()
				if (!mcpHub) {
					provider.log("MCP Hub not available for OAuth sign-in")
					break
				}
				if (!message.serverName) {
					provider.log("Server name required for OAuth sign-in")
					break
				}
				// Trigger OAuth flow for the specified server
				await mcpHub.initiateOAuthSignIn(message.serverName, message.source as "global" | "project")
			} catch (error) {
				provider.log(
					`Failed to initiate OAuth sign-in for ${message.serverName}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
				vscode.window.showErrorMessage(t("mcp:errors.oauth_signin_failed"))
			}
			break
		}
		// kilocode_change end
		case "toggleToolAlwaysAllow": {
			try {
				await provider
					.getMcpHub()
					?.toggleToolAlwaysAllow(
						message.serverName!,
						message.source as "global" | "project",
						message.toolName!,
						Boolean(message.alwaysAllow),
					)
			} catch (error) {
				provider.log(
					`Failed to toggle auto-approve for tool ${message.toolName}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
			}
			break
		}
		case "toggleToolEnabledForPrompt": {
			try {
				await provider
					.getMcpHub()
					?.toggleToolEnabledForPrompt(
						message.serverName!,
						message.source as "global" | "project",
						message.toolName!,
						Boolean(message.isEnabled),
					)
			} catch (error) {
				provider.log(
					`Failed to toggle enabled for prompt for tool ${message.toolName}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
			}
			break
		}
		case "toggleMcpServer": {
			try {
				await provider
					.getMcpHub()
					?.toggleServerDisabled(
						message.serverName!,
						message.disabled!,
						message.source as "global" | "project",
					)
			} catch (error) {
				provider.log(
					`Failed to toggle MCP server ${message.serverName}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
			}
			break
		}
		case "enableMcpServerCreation":
			await updateGlobalState("enableMcpServerCreation", message.bool ?? true)
			await provider.postStateToWebview()
			break
		// kilocode_change begin
		case "playSound":
			if (process.platform === "linux" && message.audioType) {
				try {
					await playLinuxSound(provider.context.extensionPath, message.audioType, message.value)
				} catch (error) {
					provider.log(
						`Failed to play Linux sound: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}
			break
		case "openGlobalKeybindings":
			vscode.commands.executeCommand("workbench.action.openGlobalKeybindings", message.text ?? "kilo-code.")
			break
		case "showSystemNotification":
			const isSystemNotificationsEnabled = getGlobalState("systemNotificationsEnabled") ?? true
			if (!isSystemNotificationsEnabled && !message.alwaysAllow) {
				break
			}
			if (message.notificationOptions) {
				showSystemNotification(message.notificationOptions)
			}
			break
		case "systemNotificationsEnabled":
			const systemNotificationsEnabled = message.bool ?? true
			await updateGlobalState("systemNotificationsEnabled", systemNotificationsEnabled)
			await provider.postStateToWebview()
			break
		case "openInBrowser":
			if (message.url) {
				vscode.env.openExternal(vscode.Uri.parse(message.url))
			}
			break
		// kilocode_change end
		case "remoteControlEnabled":
			try {
				await CloudService.instance.updateUserSettings({ extensionBridgeEnabled: message.bool ?? false })
			} catch (error) {
				provider.log(
					`CloudService#updateUserSettings failed: ${error instanceof Error ? error.message : String(error)}`,
				)
			}
			break

		case "taskSyncEnabled":
			const enabled = message.bool ?? false
			const updatedSettings: Partial<UserSettingsConfig> = { taskSyncEnabled: enabled }

			// If disabling task sync, also disable remote control.
			if (!enabled) {
				updatedSettings.extensionBridgeEnabled = false
			}

			try {
				await CloudService.instance.updateUserSettings(updatedSettings)
			} catch (error) {
				provider.log(`Failed to update cloud settings for task sync: ${error}`)
			}

			break

		case "refreshAllMcpServers": {
			const mcpHub = provider.getMcpHub()

			if (mcpHub) {
				await mcpHub.refreshAllConnections()
			}

			break
		}

		case "ttsEnabled":
			const ttsEnabled = message.bool ?? true
			await updateGlobalState("ttsEnabled", ttsEnabled)
			setTtsEnabled(ttsEnabled)
			await provider.postStateToWebview()
			break
		case "ttsSpeed":
			const ttsSpeed = message.value ?? 1.0
			await updateGlobalState("ttsSpeed", ttsSpeed)
			setTtsSpeed(ttsSpeed)
			await provider.postStateToWebview()
			break
		case "playTts":
			if (message.text) {
				playTts(message.text, {
					onStart: () => provider.postMessageToWebview({ type: "ttsStart", text: message.text }),
					onStop: () => provider.postMessageToWebview({ type: "ttsStop", text: message.text }),
				})
			}

			break
		case "stopTts":
			stopTts()
			break

		case "testBrowserConnection":
			// If no text is provided, try auto-discovery
			if (!message.text) {
				// Use testBrowserConnection for auto-discovery
				const chromeHostUrl = await discoverChromeHostUrl()

				if (chromeHostUrl) {
					// Send the result back to the webview
					await provider.postMessageToWebview({
						type: "browserConnectionResult",
						success: !!chromeHostUrl,
						text: `Auto-discovered and tested connection to Chrome: ${chromeHostUrl}`,
						values: { endpoint: chromeHostUrl },
					})
				} else {
					await provider.postMessageToWebview({
						type: "browserConnectionResult",
						success: false,
						text: "No Chrome instances found on the network. Make sure Chrome is running with remote debugging enabled (--remote-debugging-port=9222).",
					})
				}
			} else {
				// Test the provided URL
				const customHostUrl = message.text
				const hostIsValid = await tryChromeHostUrl(message.text)

				// Send the result back to the webview
				await provider.postMessageToWebview({
					type: "browserConnectionResult",
					success: hostIsValid,
					text: hostIsValid
						? `Successfully connected to Chrome: ${customHostUrl}`
						: "Failed to connect to Chrome",
				})
			}
			break
		// kilocode_change start
		case "morphApiKey":
			await updateGlobalState("morphApiKey", message.text)
			await provider.postStateToWebview()
			break
		case "fastApplyModel": {
			const nextModel = fastApplyModelSchema.safeParse(message.text).data ?? "auto"
			await updateGlobalState("fastApplyModel", nextModel)
			await provider.postStateToWebview()
			break
		}
		case "fastApplyApiProvider": {
			const nextProvider = fastApplyApiProviderSchema.safeParse(message.text).data ?? "current"
			await updateGlobalState("fastApplyApiProvider", nextProvider)
			await provider.postStateToWebview()
			break
		}
		// kilocode_change end
		case "updateVSCodeSetting": {
			const { setting, value } = message

			if (setting !== undefined && value !== undefined) {
				if (ALLOWED_VSCODE_SETTINGS.has(setting)) {
					await vscode.workspace.getConfiguration().update(setting, value, true)
				} else {
					vscode.window.showErrorMessage(`Cannot update restricted VSCode setting: ${setting}`)
				}
			}

			break
		}
		case "getVSCodeSetting":
			const { setting } = message

			if (setting) {
				try {
					await provider.postMessageToWebview({
						type: "vsCodeSetting",
						setting,
						value: vscode.workspace.getConfiguration().get(setting),
					})
				} catch (error) {
					console.error(`Failed to get VSCode setting ${message.setting}:`, error)

					await provider.postMessageToWebview({
						type: "vsCodeSetting",
						setting,
						error: `Failed to get setting: ${error.message}`,
						value: undefined,
					})
				}
			}

			break

		case "mode":
			await provider.handleModeSwitch(message.text as Mode)
			break
		case "updatePrompt":
			if (message.promptMode && message.customPrompt !== undefined) {
				const existingPrompts = getGlobalState("customModePrompts") ?? {}
				const updatedPrompts = { ...existingPrompts, [message.promptMode]: message.customPrompt }
				await updateGlobalState("customModePrompts", updatedPrompts)
				await provider.postStateToWebview()

				if (TelemetryService.hasInstance()) {
					// Determine which setting was changed by comparing objects
					const oldPrompt = existingPrompts[message.promptMode] || {}
					const newPrompt = message.customPrompt
					const changedSettings = Object.keys(newPrompt).filter(
						(key) =>
							JSON.stringify((oldPrompt as Record<string, unknown>)[key]) !==
							JSON.stringify((newPrompt as Record<string, unknown>)[key]),
					)

					if (changedSettings.length > 0) {
						TelemetryService.instance.captureModeSettingChanged(changedSettings[0])
					}
				}
			}
			break
		case "deleteMessage": {
			if (!provider.getCurrentTask()) {
				await vscode.window.showErrorMessage(t("common:errors.message.no_active_task_to_delete"))
				break
			}

			if (typeof message.value !== "number" || !message.value) {
				await vscode.window.showErrorMessage(t("common:errors.message.invalid_timestamp_for_deletion"))
				break
			}

			await handleMessageModificationsOperation(message.value, "delete")
			break
		}
		case "submitEditedAssistantMessage": {
			if (typeof message.value === "number" && typeof message.editedMessageContent === "string") {
				await handleAssistantMessageEdit(message.value, message.editedMessageContent, message.images)
			}
			break
		}
		case "submitEditedMessage": {
			if (typeof message.value === "number" && message.value && message.editedMessageContent) {
				// A user-message edit replaces the original branch. Reuse the strict edit
				// path so the original message and every later response are removed before
				// the replacement request is started. Pass isInlineResend=true so an
				// explicit edit whose target row was already rewound away still delivers
				// the edited text as an edited_resend continuation instead of vanishing
				// silently (the delayed editMessageConfirm dialog callback stays excluded).
				await handleEditMessageConfirm(message.value, message.editedMessageContent, false, message.images, true)
			}
			break
		}

		case "hasOpenedModeSelector":
			await updateGlobalState("hasOpenedModeSelector", message.bool ?? true)
			await provider.postStateToWebview()
			break
		// kilocode_change start
		case "hasCompletedOnboarding":
			await updateGlobalState("hasCompletedOnboarding", message.bool ?? true)
			await provider.postStateToWebview()
			break
		case "kiloCodeImageApiKey":
			await provider.contextProxy.setValue("kiloCodeImageApiKey", message.text)
			await provider.postStateToWebview()
			break
		case "showAutoApproveMenu":
			await updateGlobalState("showAutoApproveMenu", message.bool ?? true)
			await provider.postStateToWebview()
			break
		case "showTaskTimeline":
			await updateGlobalState("showTaskTimeline", message.bool ?? false)
			await provider.postStateToWebview()
			break
		case "sendMessageOnEnter":
			await updateGlobalState("sendMessageOnEnter", message.bool ?? false)
			await provider.postStateToWebview()
			break
		// kilocode_change end
		case "showTimestamps":
			await updateGlobalState("showTimestamps", message.bool ?? false)
			await provider.postStateToWebview()
			break
		// kilocode_change start
		case "showDiffStats":
			await updateGlobalState("showDiffStats", message.bool ?? true)
			await provider.postStateToWebview()
			break
		// kilocode_change end
		case "hideCostBelowThreshold":
			await updateGlobalState("hideCostBelowThreshold", message.value)
			await provider.postStateToWebview()
			break
		case "allowVeryLargeReads":
			await updateGlobalState("allowVeryLargeReads", message.bool ?? false)
			await provider.postStateToWebview()
			break
		// kilocode_change end

		case "setReasoningBlockCollapsed":
			await updateGlobalState("reasoningBlockCollapsed", message.bool ?? false)
			// No need to call postStateToWebview here as the UI already updated optimistically
			break
		case "setHistoryPreviewCollapsed":
			await updateGlobalState("historyPreviewCollapsed", message.bool ?? false)
			// No need to call postStateToWebview here as the UI already updated optimistically
			break
		case "toggleApiConfigPin":
			if (message.text) {
				const currentPinned = getGlobalState("pinnedApiConfigs") ?? {}
				const updatedPinned: Record<string, boolean> = { ...currentPinned }

				if (currentPinned[message.text]) {
					delete updatedPinned[message.text]
				} else {
					updatedPinned[message.text] = true
				}

				await updateGlobalState("pinnedApiConfigs", updatedPinned)
				await provider.postStateToWebview()
			}
			break
		case "enhancementApiConfigId":
			await updateGlobalState("enhancementApiConfigId", message.text)
			await provider.postStateToWebview()
			break
		// kilocode_change start - commitMessageApiConfigId
		case "commitMessageApiConfigId":
			await updateGlobalState("commitMessageApiConfigId", message.text)
			await provider.postStateToWebview()
			break
		// kilocode_change end - commitMessageApiConfigId
		// kilocode_change start - terminalCommandApiConfigId
		case "terminalCommandApiConfigId":
			await updateGlobalState("terminalCommandApiConfigId", message.text)
			await provider.postStateToWebview()
			break
		// kilocode_change end - terminalCommandApiConfigId
		// kilocode_change start - ghostServiceSettings
		case "ghostServiceSettings":
			if (!message.values) {
				return
			}
			// Validate ghostServiceSettings structure
			const ghostServiceSettings = ghostServiceSettingsSchema.parse(message.values)
			await updateGlobalState("ghostServiceSettings", ghostServiceSettings)
			await provider.postStateToWebview()
			vscode.commands.executeCommand("deeptask.ghost.reload" /* kilocode_change: isolate the owning extension */)
			break
		case "snoozeAutocomplete":
			if (typeof message.value === "number" && message.value > 0) {
				await GhostServiceManager.getInstance()?.snooze(message.value)
			} else {
				await GhostServiceManager.getInstance()?.unsnooze()
			}
			break
		// kilocode_change end
		// kilocode_change start: AI gatekeeper for YOLO mode
		case "yoloGatekeeperApiConfigId":
			await updateGlobalState("yoloGatekeeperApiConfigId", message.text)
			await provider.postStateToWebview()
			break
		// kilocode_change end
		case "updateCondensingPrompt":
			// Store the condensing prompt in customSupportPrompts["CONDENSE"]
			// instead of customCondensingPrompt.
			const currentSupportPrompts = getGlobalState("customSupportPrompts") ?? {}
			const updatedSupportPrompts = { ...currentSupportPrompts, CONDENSE: message.text }
			await updateGlobalState("customSupportPrompts", updatedSupportPrompts)
			// Also update the old field for backward compatibility during migration.
			await updateGlobalState("customCondensingPrompt", message.text)
			await provider.postStateToWebview()
			break
		case "autoApprovalEnabled":
			await updateGlobalState("autoApprovalEnabled", message.bool ?? false)
			await provider.postStateToWebview()
			break
		// kilocode_change start: yolo mode
		case "yoloMode":
			await updateGlobalState("yoloMode", message.bool ?? false)
			await provider.postStateToWebview()
			break
		// kilocode_change end
		case "enhancePrompt":
			if (message.text) {
				try {
					const state = await provider.getState()

					const {
						apiConfiguration,
						customSupportPrompts,
						listApiConfigMeta = [],
						enhancementApiConfigId,
						includeTaskHistoryInEnhance,
					} = state

					const currentCline = provider.getCurrentTask()

					const result = await MessageEnhancer.enhanceMessage({
						text: message.text,
						apiConfiguration,
						customSupportPrompts,
						listApiConfigMeta,
						enhancementApiConfigId,
						includeTaskHistoryInEnhance,
						currentClineMessages: currentCline?.clineMessages,
						providerSettingsManager: provider.providerSettingsManager,
					})

					if (result.success && result.enhancedText) {
						MessageEnhancer.captureTelemetry(currentCline?.taskId, includeTaskHistoryInEnhance)
						await provider.postMessageToWebview({ type: "enhancedPrompt", text: result.enhancedText })
					} else {
						throw new Error(result.error || "Unknown error")
					}
				} catch (error) {
					provider.log(
						`Error enhancing prompt: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)

					TelemetryService.instance.captureException(error, { context: "enhance_prompt" }) // kilocode_change
					vscode.window.showErrorMessage(t("common:errors.enhance_prompt"))
					await provider.postMessageToWebview({ type: "enhancedPrompt" })
				}
			}
			break
		case "getSystemPrompt":
			try {
				const systemPrompt = await generateSystemPrompt(provider, message)

				await provider.postMessageToWebview({
					type: "systemPrompt",
					text: systemPrompt,
					mode: message.mode,
				})
			} catch (error) {
				provider.log(
					`Error getting system prompt:  ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
				vscode.window.showErrorMessage(t("common:errors.get_system_prompt"))
			}
			break
		case "copySystemPrompt":
			try {
				const systemPrompt = await generateSystemPrompt(provider, message)

				await vscode.env.clipboard.writeText(systemPrompt)
				await vscode.window.showInformationMessage(t("common:info.clipboard_copy"))
			} catch (error) {
				provider.log(
					`Error getting system prompt:  ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
				vscode.window.showErrorMessage(t("common:errors.get_system_prompt"))
			}
			break
		case "searchCommits": {
			const cwd = getCurrentCwd()
			if (cwd) {
				try {
					const commits = await searchCommits(message.query || "", cwd)
					await provider.postMessageToWebview({
						type: "commitSearchResults",
						commits,
					})
				} catch (error) {
					provider.log(
						`Error searching commits: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.search_commits"))
				}
			}
			break
		}
		// kilocode_change start
		case "showFeedbackOptions": {
			const githubIssuesText = t("common:feedback.githubIssues")
			const discordText = t("common:feedback.discord")
			const customerSupport = t("common:feedback.customerSupport")

			const answer = await vscode.window.showInformationMessage(
				t("common:feedback.description"),
				{ modal: true },
				githubIssuesText,
				discordText,
				customerSupport,
			)

			// kilocode_change start: keep support actions within the Deeptask repository.
			const repositoryUrl = "https://github.com/kurzcraft/DeepTask"
			if (answer === githubIssuesText) {
				await vscode.env.openExternal(vscode.Uri.parse(`${repositoryUrl}/issues`))
			} else if (answer === discordText) {
				await vscode.env.openExternal(vscode.Uri.parse(`${repositoryUrl}/discussions`))
			} else if (answer === customerSupport) {
				await vscode.env.openExternal(vscode.Uri.parse(`${repositoryUrl}/issues/new`))
			}
			// kilocode_change end
			break
		}
		// kilocode_change end
		case "searchFiles": {
			const workspacePath = getCurrentCwd()

			if (!workspacePath) {
				// Handle case where workspace path is not available
				await provider.postMessageToWebview({
					type: "fileSearchResults",
					results: [],
					requestId: message.requestId,
					error: "No workspace path available",
				})
				break
			}
			try {
				// Call file search service with query from message
				const results = await searchWorkspaceFiles(
					message.query || "",
					workspacePath,
					20, // Use default limit, as filtering is now done in the backend
				)

				// Get the RooIgnoreController from the current task, or create a new one
				const currentTask = provider.getCurrentTask()
				let rooIgnoreController = currentTask?.rooIgnoreController
				let tempController: RooIgnoreController | undefined

				// If no current task or no controller, create a temporary one
				if (!rooIgnoreController) {
					tempController = new RooIgnoreController(workspacePath)
					await tempController.initialize()
					rooIgnoreController = tempController
				}

				try {
					// Get showRooIgnoredFiles setting from state
					const { showRooIgnoredFiles = false } = (await provider.getState()) ?? {}

					// Filter results using RooIgnoreController if showRooIgnoredFiles is false
					let filteredResults = results
					if (!showRooIgnoredFiles && rooIgnoreController) {
						const allowedPaths = rooIgnoreController.filterPaths(results.map((r) => r.path))
						filteredResults = results.filter((r) => allowedPaths.includes(r.path))
					}

					// Send results back to webview
					await provider.postMessageToWebview({
						type: "fileSearchResults",
						results: filteredResults,
						requestId: message.requestId,
					})
				} finally {
					// Dispose temporary controller to prevent resource leak
					tempController?.dispose()
				}
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)

				// Send error response to webview
				await provider.postMessageToWebview({
					type: "fileSearchResults",
					results: [],
					error: errorMessage,
					requestId: message.requestId,
				})
			}
			break
		}
		case "updateTodoList": {
			const payload = message.payload as { todos?: any[] }
			const todos = payload?.todos
			if (Array.isArray(todos)) {
				await setPendingTodoList(todos)
			}
			break
		}
		case "refreshCustomTools": {
			try {
				const toolDirs = getRooDirectoriesForCwd(getCurrentCwd()).map((dir) => path.join(dir, "tools"))
				await customToolRegistry.loadFromDirectories(toolDirs)

				await provider.postMessageToWebview({
					type: "customToolsResult",
					tools: customToolRegistry.getAllSerialized(),
				})
			} catch (error) {
				await provider.postMessageToWebview({
					type: "customToolsResult",
					tools: [],
					error: error instanceof Error ? error.message : String(error),
				})
			}

			break
		}
		case "saveApiConfiguration":
			if (message.text && message.apiConfiguration) {
				try {
					await provider.providerSettingsManager.saveConfig(message.text, message.apiConfiguration)
					const listApiConfig = await provider.providerSettingsManager.listConfig()
					await updateGlobalState("listApiConfigMeta", listApiConfig)
					// kilocode_change start
					// Chat profile edits must not restart the independent autocomplete service.
					// Reload Ghost only when the edited profile explicitly belongs to it.
					if (message.apiConfiguration.profileType === "autocomplete") {
						void vscode.commands.executeCommand(
							"deeptask.ghost.reload" /* kilocode_change: isolate the owning extension */,
						)
					}
					// kilocode_change end
				} catch (error) {
					provider.log(
						`Error save api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.save_api_config"))
				}
			}
			break
		case "upsertApiConfiguration":
			// kilocode_change start: check for kilocodeToken change to remove organizationId and fetch organization modes
			if (message.text && message.apiConfiguration) {
				let configToSave = message.apiConfiguration
				let organizationChanged = false

				try {
					const { ...currentConfig } = await provider.providerSettingsManager.getProfile({
						name: message.text,
					})
					// Only clear organization ID if we actually had a kilocode token before and it's different now
					const hadPreviousToken = currentConfig.kilocodeToken !== undefined
					const hasNewToken = message.apiConfiguration.kilocodeToken !== undefined
					const tokensAreDifferent = currentConfig.kilocodeToken !== message.apiConfiguration.kilocodeToken

					if (hadPreviousToken && hasNewToken && tokensAreDifferent) {
						configToSave = { ...message.apiConfiguration, kilocodeOrganizationId: undefined }
						await updateGlobalState("hasPerformedOrganizationAutoSwitch", undefined)
					}

					organizationChanged =
						currentConfig.kilocodeOrganizationId !== message.apiConfiguration.kilocodeOrganizationId

					if (organizationChanged) {
						// Fetch organization-specific custom modes
						await refreshOrganizationModes(message, provider, updateGlobalState)

						// Flush and refetch models
						await flushModels(
							{
								provider: "kilocode",
								kilocodeOrganizationId: message.apiConfiguration.kilocodeOrganizationId,
								kilocodeToken: message.apiConfiguration.kilocodeToken,
							},
							true,
						)
						const models = await getModels({
							provider: "kilocode",
							kilocodeOrganizationId: message.apiConfiguration.kilocodeOrganizationId,
							kilocodeToken: message.apiConfiguration.kilocodeToken,
						})
						provider.postMessageToWebview({
							type: "routerModels",
							routerModels: { kilocode: models } as Record<RouterName, ModelRecord>,
						})
					}
				} catch (error) {
					// Config might not exist yet, that's fine
				}

				// kilocode_change start: If we're updating the active profile, activate its
				// persisted values without coupling ordinary chat settings to Ghost reloads.
				const currentApiConfigName = getGlobalState("currentApiConfigName") || "default"
				const isActiveProfile = message.text === currentApiConfigName
				await provider.upsertProviderProfile(message.text, configToSave, isActiveProfile)
				if (configToSave.profileType === "autocomplete") {
					void vscode.commands.executeCommand(
						"deeptask.ghost.reload" /* kilocode_change: isolate the owning extension */,
					)
				}
				// kilocode_change end

				// Ensure state is posted to webview after profile update to reflect organization mode changes
				if (organizationChanged) {
					await provider.postStateToWebview()
				}
			}
			// kilocode_change end: check for kilocodeToken change to remove organizationId and fetch organization modes
			break
		case "renameApiConfiguration":
			if (message.values && message.apiConfiguration) {
				try {
					const { oldName, newName } = message.values

					if (oldName === newName) {
						break
					}

					// Load the old configuration to get its ID.
					const { id } = await provider.providerSettingsManager.getProfile({ name: oldName })

					// Create a new configuration with the new name and old ID.
					await provider.providerSettingsManager.saveConfig(newName, { ...message.apiConfiguration, id })

					// Delete the old configuration.
					await provider.providerSettingsManager.deleteConfig(oldName)

					// Re-activate to update the global settings related to the
					// currently activated provider profile.
					await provider.activateProviderProfile({ name: newName })

					// kilocode_change start
					// Renaming an ordinary chat profile must not restart the independent
					// autocomplete service or disturb an active conversation.
					if (message.apiConfiguration.profileType === "autocomplete") {
						void vscode.commands.executeCommand(
							"deeptask.ghost.reload" /* kilocode_change: isolate the owning extension */,
						)
					}
					// kilocode_change end
				} catch (error) {
					provider.log(
						`Error rename api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)

					vscode.window.showErrorMessage(t("common:errors.rename_api_config"))
				}
			}
			break
		case "switchProviderProfile":
			if (message.text) {
				try {
					const task = provider.getCurrentTask()
					const modelId =
						typeof message.values?.modelId === "string" && message.values.modelId.length > 0
							? message.values.modelId
							: undefined
					if (task) {
						const result = await provider.switchProviderProfileWithPreflight(message.text, task, modelId)
						if (!result.ok) {
							vscode.window.showErrorMessage(result.reason)
						}
					} else {
						await provider.activateProviderProfile({ name: message.text })
					}
				} catch (error) {
					provider.log(
						`Error switch provider profile: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.load_api_config"))
				}
			}
			break
		case "loadApiConfiguration":
			if (message.text) {
				try {
					await provider.activateProviderProfile({ name: message.text })
				} catch (error) {
					provider.log(
						`Error load api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.load_api_config"))
				}
			}
			break
		case "loadApiConfigurationById":
			if (message.text) {
				try {
					await provider.activateProviderProfile({ id: message.text })
				} catch (error) {
					provider.log(
						`Error load api configuration by ID: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.load_api_config"))
				}
			}
			break
		// kilocode_change start: Load profile configuration for editing without activating
		case "getProfileConfigurationForEditing":
			if (message.text) {
				const { name: _, ...profileConfig } = await provider.providerSettingsManager.getProfile({
					name: message.text,
				})
				// Send the configuration back to the webview without activating it
				await provider.postMessageToWebview({
					type: "profileConfigurationForEditing",
					text: message.text,
					apiConfiguration: profileConfig,
				})
			}
			break
		// kilocode_change end
		case "deleteApiConfiguration":
			if (message.text) {
				const answer = await vscode.window.showInformationMessage(
					t("common:confirmation.delete_config_profile"),
					{ modal: true },
					t("common:answers.yes"),
				)

				if (answer !== t("common:answers.yes")) {
					break
				}

				const oldName = message.text
				const profiles = await provider.providerSettingsManager.listConfig()
				const deletedProfile = profiles.find((profile) => profile.name === oldName)
				const newName = profiles.find((profile) => profile.name !== oldName)?.name

				if (!newName) {
					vscode.window.showErrorMessage(t("common:errors.delete_api_config"))
					return
				}

				try {
					await provider.providerSettingsManager.deleteConfig(oldName)
					await provider.activateProviderProfile({ name: newName })

					// kilocode_change start
					// Ghost only owns autocomplete profiles. Deleting a chat profile must
					// not restart that service or interfere with the active task loop.
					if (deletedProfile?.profileType === "autocomplete") {
						void vscode.commands.executeCommand(
							"deeptask.ghost.reload" /* kilocode_change: isolate the owning extension */,
						)
					}
					// kilocode_change end
				} catch (error) {
					provider.log(
						`Error delete api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)

					vscode.window.showErrorMessage(t("common:errors.delete_api_config"))
				}
			}
			break
		case "deleteMessageConfirm":
			if (!message.messageTs) {
				await vscode.window.showErrorMessage(t("common:errors.message.cannot_delete_missing_timestamp"))
				break
			}

			if (typeof message.messageTs !== "number") {
				await vscode.window.showErrorMessage(t("common:errors.message.cannot_delete_invalid_timestamp"))
				break
			}

			await handleDeleteMessageConfirm(message.messageTs, message.restoreCheckpoint)
			break
		case "editMessageConfirm":
			if (message.messageTs && message.text) {
				const resolved = await resolveIncomingImages({ text: message.text, images: message.images })
				await handleEditMessageConfirm(
					message.messageTs,
					resolved.text,
					message.restoreCheckpoint,
					resolved.images,
				)
			}
			break
		case "getListApiConfiguration":
			try {
				const listApiConfig = await provider.providerSettingsManager.listConfig()
				await updateGlobalState("listApiConfigMeta", listApiConfig)
				provider.postMessageToWebview({ type: "listApiConfig", listApiConfig })
			} catch (error) {
				provider.log(
					`Error get list api configuration: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
				vscode.window.showErrorMessage(t("common:errors.list_api_config"))
			}
			break

		case "updateMcpTimeout":
			if (message.serverName && typeof message.timeout === "number") {
				try {
					await provider
						.getMcpHub()
						?.updateServerTimeout(
							message.serverName,
							message.timeout,
							message.source as "global" | "project",
						)
				} catch (error) {
					provider.log(
						`Failed to update timeout for ${message.serverName}: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
					)
					vscode.window.showErrorMessage(t("common:errors.update_server_timeout"))
				}
			}
			break
		case "updateCustomMode":
			if (message.modeConfig) {
				try {
					// Check if this is a new mode or an update to an existing mode
					const existingModes = await provider.customModesManager.getCustomModes()
					const isNewMode = !existingModes.some((mode) => mode.slug === message.modeConfig?.slug)

					await provider.customModesManager.updateCustomMode(message.modeConfig.slug, message.modeConfig)
					// Update state after saving the mode
					const customModes = await provider.customModesManager.getCustomModes()
					await updateGlobalState("customModes", customModes)
					await updateGlobalState("mode", message.modeConfig.slug)
					await provider.postStateToWebview()

					// Track telemetry for custom mode creation or update
					if (TelemetryService.hasInstance()) {
						if (isNewMode) {
							// This is a new custom mode
							TelemetryService.instance.captureCustomModeCreated(
								message.modeConfig.slug,
								message.modeConfig.name,
							)
						} else {
							// Determine which setting was changed by comparing objects
							const existingMode = existingModes.find((mode) => mode.slug === message.modeConfig?.slug)
							const changedSettings = existingMode
								? Object.keys(message.modeConfig).filter(
										(key) =>
											JSON.stringify((existingMode as Record<string, unknown>)[key]) !==
											JSON.stringify((message.modeConfig as Record<string, unknown>)[key]),
									)
								: []

							if (changedSettings.length > 0) {
								TelemetryService.instance.captureModeSettingChanged(changedSettings[0])
							}
						}
					}
				} catch (error) {
					// Error already shown to user by updateCustomMode
					// Just prevent unhandled rejection and skip state updates
				}
			}
			break
		case "deleteCustomMode":
			if (message.slug) {
				// Get the mode details to determine source and rules folder path
				const customModes = await provider.customModesManager.getCustomModes()
				const modeToDelete = customModes.find((mode) => mode.slug === message.slug)

				if (!modeToDelete) {
					break
				}

				// Determine the scope based on source (project or global)
				const scope = modeToDelete.source || "global"

				// Determine the rules folder path
				// kilocode_change: use unified config-dir resolvers (.deeptask > .kilocode > .roo)
				let rulesFolderPath: string
				if (scope === "project") {
					const workspacePath = getWorkspacePath()
					if (workspacePath) {
						rulesFolderPath = path.join(
							getProjectRooDirectoryForCwd(workspacePath),
							`rules-${message.slug}`,
						)
					} else {
						// kilocode_change: unified config dir name
						rulesFolderPath = path.join(".deeptask", `rules-${message.slug}`)
					}
				} else {
					// Global scope - use OS home directory
					rulesFolderPath = path.join(getGlobalRooDirectory(), `rules-${message.slug}`)
				}

				// Check if the rules folder exists
				const rulesFolderExists = await fileExistsAtPath(rulesFolderPath)

				// If this is a check request, send back the folder info
				if (message.checkOnly) {
					await provider.postMessageToWebview({
						type: "deleteCustomModeCheck",
						slug: message.slug,
						rulesFolderPath: rulesFolderExists ? rulesFolderPath : undefined,
					})
					break
				}

				// Delete the mode
				await provider.customModesManager.deleteCustomMode(message.slug)

				// Delete the rules folder if it exists
				if (rulesFolderExists) {
					try {
						await fs.rm(rulesFolderPath, { recursive: true, force: true })
						provider.log(`Deleted rules folder for mode ${message.slug}: ${rulesFolderPath}`)
					} catch (error) {
						provider.log(`Failed to delete rules folder for mode ${message.slug}: ${error}`)
						// Notify the user about the failure
						vscode.window.showErrorMessage(
							t("common:errors.delete_rules_folder_failed", {
								rulesFolderPath,
								error: error instanceof Error ? error.message : String(error),
							}),
						)
						// Continue with mode deletion even if folder deletion fails
					}
				}

				// Switch back to default mode after deletion
				await updateGlobalState("mode", defaultModeSlug)
				await provider.postStateToWebview()
			}
			break
		case "exportMode":
			if (message.slug) {
				try {
					// Get custom mode prompts to check if built-in mode has been customized
					const customModePrompts = getGlobalState("customModePrompts") || {}
					const customPrompt = customModePrompts[message.slug]

					// Export the mode with any customizations merged directly
					const result = await provider.customModesManager.exportModeWithRules(message.slug, customPrompt)

					if (result.success && result.yaml) {
						// Get last used directory for export
						const lastExportPath = getGlobalState("lastModeExportPath")
						let defaultUri: vscode.Uri

						if (lastExportPath) {
							// Use the directory from the last export
							const lastDir = path.dirname(lastExportPath)
							defaultUri = vscode.Uri.file(path.join(lastDir, `${message.slug}-export.yaml`))
						} else {
							// Default to workspace or home directory
							const workspaceFolders = vscode.workspace.workspaceFolders
							if (workspaceFolders && workspaceFolders.length > 0) {
								defaultUri = vscode.Uri.file(
									path.join(workspaceFolders[0].uri.fsPath, `${message.slug}-export.yaml`),
								)
							} else {
								defaultUri = vscode.Uri.file(`${message.slug}-export.yaml`)
							}
						}

						// Show save dialog
						const saveUri = await vscode.window.showSaveDialog({
							defaultUri,
							filters: {
								"YAML files": ["yaml", "yml"],
							},
							title: "Save mode export",
						})

						if (saveUri && result.yaml) {
							// Save the directory for next time
							await updateGlobalState("lastModeExportPath", saveUri.fsPath)

							// Write the file to the selected location
							await fs.writeFile(saveUri.fsPath, result.yaml, "utf-8")

							// Send success message to webview
							provider.postMessageToWebview({
								type: "exportModeResult",
								success: true,
								slug: message.slug,
							})

							// Show info message
							vscode.window.showInformationMessage(t("common:info.mode_exported", { mode: message.slug }))
						} else {
							// User cancelled the save dialog
							provider.postMessageToWebview({
								type: "exportModeResult",
								success: false,
								error: "Export cancelled",
								slug: message.slug,
							})
						}
					} else {
						// Send error message to webview
						provider.postMessageToWebview({
							type: "exportModeResult",
							success: false,
							error: result.error,
							slug: message.slug,
						})
					}
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : String(error)
					provider.log(`Failed to export mode ${message.slug}: ${errorMessage}`)

					// Send error message to webview
					provider.postMessageToWebview({
						type: "exportModeResult",
						success: false,
						error: errorMessage,
						slug: message.slug,
					})
				}
			}
			break
		case "importMode":
			try {
				// Get last used directory for import
				const lastImportPath = getGlobalState("lastModeImportPath")
				let defaultUri: vscode.Uri | undefined

				if (lastImportPath) {
					// Use the directory from the last import
					const lastDir = path.dirname(lastImportPath)
					defaultUri = vscode.Uri.file(lastDir)
				} else {
					// Default to workspace or home directory
					const workspaceFolders = vscode.workspace.workspaceFolders
					if (workspaceFolders && workspaceFolders.length > 0) {
						defaultUri = vscode.Uri.file(workspaceFolders[0].uri.fsPath)
					}
				}

				// Show file picker to select YAML file
				const fileUri = await vscode.window.showOpenDialog({
					canSelectFiles: true,
					canSelectFolders: false,
					canSelectMany: false,
					defaultUri,
					filters: {
						"YAML files": ["yaml", "yml"],
					},
					title: "Select mode export file to import",
				})

				if (fileUri && fileUri[0]) {
					// Save the directory for next time
					await updateGlobalState("lastModeImportPath", fileUri[0].fsPath)

					// Read the file content
					const yamlContent = await fs.readFile(fileUri[0].fsPath, "utf-8")

					// Import the mode with the specified source level
					const result = await provider.customModesManager.importModeWithRules(
						yamlContent,
						message.source || "project", // Default to project if not specified
					)

					if (result.success) {
						// Update state after importing
						const customModes = await provider.customModesManager.getCustomModes()
						await updateGlobalState("customModes", customModes)
						await provider.postStateToWebview()

						// Send success message to webview, include the imported slug so UI can switch
						provider.postMessageToWebview({
							type: "importModeResult",
							success: true,
							slug: result.slug,
						})

						// Show success message
						vscode.window.showInformationMessage(t("common:info.mode_imported"))
					} else {
						// Send error message to webview
						provider.postMessageToWebview({
							type: "importModeResult",
							success: false,
							error: result.error,
						})

						// Show error message
						vscode.window.showErrorMessage(t("common:errors.mode_import_failed", { error: result.error }))
					}
				} else {
					// User cancelled the file dialog - reset the importing state
					provider.postMessageToWebview({
						type: "importModeResult",
						success: false,
						error: "cancelled",
					})
				}
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Failed to import mode: ${errorMessage}`)

				// Send error message to webview
				provider.postMessageToWebview({
					type: "importModeResult",
					success: false,
					error: errorMessage,
				})

				// Show error message
				vscode.window.showErrorMessage(t("common:errors.mode_import_failed", { error: errorMessage }))
			}
			break
		case "checkRulesDirectory":
			if (message.slug) {
				const hasContent = await provider.customModesManager.checkRulesDirectoryHasContent(message.slug)

				provider.postMessageToWebview({
					type: "checkRulesDirectoryResult",
					slug: message.slug,
					hasContent: hasContent,
				})
			}
			break

		case "humanRelayResponse":
			if (message.requestId && message.text) {
				vscode.commands.executeCommand(getCommand("handleHumanRelayResponse"), {
					requestId: message.requestId,
					text: message.text,
					cancelled: false,
				})
			}
			break

		case "humanRelayCancel":
			if (message.requestId) {
				vscode.commands.executeCommand(getCommand("handleHumanRelayResponse"), {
					requestId: message.requestId,
					cancelled: true,
				})
			}
			break

		// kilocode_change_start
		case "fetchProfileDataRequest":
			try {
				const { apiConfiguration, currentApiConfigName } = await provider.getState()
				const kilocodeToken = apiConfiguration?.kilocodeToken

				if (!kilocodeToken) {
					provider.log("KiloCode token not found in extension state.")
					provider.postMessageToWebview({
						type: "profileDataResponse",
						payload: { success: false, error: "KiloCode API token not configured." },
					})
					break
				}

				// Changed to /api/profile
				const headers: Record<string, string> = {
					Authorization: `Bearer ${kilocodeToken}`,
					"Content-Type": "application/json",
				}

				// Add X-KILOCODE-TESTER: SUPPRESS header if the setting is enabled
				if (
					apiConfiguration.kilocodeTesterWarningsDisabledUntil &&
					apiConfiguration.kilocodeTesterWarningsDisabledUntil > Date.now()
				) {
					headers["X-KILOCODE-TESTER"] = "SUPPRESS"
				}

				const url = getKiloUrlFromToken("https://api.kilo.ai/api/profile", kilocodeToken)
				const response = await axios.get<Omit<ProfileData, "kilocodeToken">>(url, { headers })

				// Go back to Personal when no longer part of the current set organization
				const organizationExists = (response.data.organizations ?? []).some(
					({ id }: { id: string }) => id === apiConfiguration?.kilocodeOrganizationId,
				)
				if (apiConfiguration?.kilocodeOrganizationId && !organizationExists) {
					provider.upsertProviderProfile(currentApiConfigName ?? "default", {
						...apiConfiguration,
						kilocodeOrganizationId: undefined,
					})
				}

				try {
					// Skip auto-switch in YOLO mode (cloud agents, CI) to prevent usage billing issues
					const shouldAutoSwitch =
						!getGlobalState("yoloMode") &&
						response.data.organizations &&
						response.data.organizations.length > 0 &&
						!apiConfiguration.kilocodeOrganizationId &&
						!getGlobalState("hasPerformedOrganizationAutoSwitch")

					if (shouldAutoSwitch) {
						const firstOrg = response.data.organizations![0]
						provider.log(
							`[Auto-switch] Performing automatic organization switch to: ${firstOrg.name} (${firstOrg.id})`,
						)

						const upsertMessage: WebviewMessage = {
							type: "upsertApiConfiguration",
							text: currentApiConfigName ?? "default",
							apiConfiguration: {
								...apiConfiguration,
								kilocodeOrganizationId: firstOrg.id,
							},
						}

						await webviewMessageHandler(provider, upsertMessage)
						await updateGlobalState("hasPerformedOrganizationAutoSwitch", true)

						vscode.window.showInformationMessage(`Automatically switched to organization: ${firstOrg.name}`)

						provider.log(`[Auto-switch] Successfully switched to organization: ${firstOrg.name}`)
					}
				} catch (error) {
					provider.log(
						`[Auto-switch] Error during automatic organization switch: ${error instanceof Error ? error.message : String(error)}`,
					)
				}

				provider.postMessageToWebview({
					type: "profileDataResponse",
					payload: { success: true, data: { kilocodeToken, ...response.data } },
				})
			} catch (error: any) {
				const errorMessage =
					error.response?.data?.message ||
					error.message ||
					"Failed to fetch general profile data from backend."
				provider.log(`Error fetching general profile data: ${errorMessage}`)
				provider.postMessageToWebview({
					type: "profileDataResponse",
					payload: { success: false, error: errorMessage },
				})
			}
			break
		case "fetchBalanceDataRequest": // New handler
			try {
				const { apiConfiguration } = await provider.getState()
				const { kilocodeToken, kilocodeOrganizationId } = apiConfiguration ?? {}

				if (!kilocodeToken) {
					provider.log("KiloCode token not found in extension state for balance data.")
					provider.postMessageToWebview({
						type: "balanceDataResponse", // New response type
						payload: { success: false, error: "KiloCode API token not configured." },
					})
					break
				}

				const headers: Record<string, string> = {
					Authorization: `Bearer ${kilocodeToken}`,
					"Content-Type": "application/json",
				}

				if (kilocodeOrganizationId) {
					headers["X-KiloCode-OrganizationId"] = kilocodeOrganizationId
				}

				// Add X-KILOCODE-TESTER: SUPPRESS header if the setting is enabled
				if (
					apiConfiguration.kilocodeTesterWarningsDisabledUntil &&
					apiConfiguration.kilocodeTesterWarningsDisabledUntil > Date.now()
				) {
					headers["X-KILOCODE-TESTER"] = "SUPPRESS"
				}

				const url = getKiloUrlFromToken("https://api.kilo.ai/api/profile/balance", kilocodeToken)
				const response = await axios.get(url, { headers })
				provider.postMessageToWebview({
					type: "balanceDataResponse", // New response type
					payload: { success: true, data: response.data },
				})
			} catch (error: any) {
				const errorMessage =
					error.response?.data?.message || error.message || "Failed to fetch balance data from backend."
				provider.log(`Error fetching balance data: ${errorMessage}`)
				provider.postMessageToWebview({
					type: "balanceDataResponse", // New response type
					payload: { success: false, error: errorMessage },
				})
			}
			break
		case "shopBuyCredits": // New handler
			try {
				const { apiConfiguration } = await provider.getState()
				const kilocodeToken = apiConfiguration?.kilocodeToken
				if (!kilocodeToken) {
					provider.log("KiloCode token not found in extension state for buy credits.")
					break
				}
				const credits = message.values?.credits || 50
				const uriScheme = message.values?.uriScheme || "vscode"
				const uiKind = message.values?.uiKind || "Desktop"
				const source = uiKind === "Web" ? "web" : uriScheme

				const url = getKiloUrlFromToken(
					`https://api.kilo.ai/payments/topup?origin=extension&source=${source}&amount=${credits}`,
					kilocodeToken,
				)
				const response = await axios.post(
					url,
					{},
					{
						headers: {
							Authorization: `Bearer ${kilocodeToken}`,
							"Content-Type": "application/json",
						},
						maxRedirects: 0, // Prevent axios from following redirects automatically
						validateStatus: (status) => status < 400, // Accept 3xx status codes
					},
				)
				if (response.status !== 303 || !response.headers.location) {
					return
				}
				await vscode.env.openExternal(vscode.Uri.parse(response.headers.location))
			} catch (error: any) {
				const errorMessage = error?.message || "Unknown error"
				const errorStack = error?.stack ? ` Stack: ${error.stack}` : ""
				provider.log(`Error redirecting to payment page: ${errorMessage}.${errorStack}`)
				provider.postMessageToWebview({
					type: "updateProfileData",
				})
			}
			break

		case "fetchMcpMarketplace": {
			await provider.fetchMcpMarketplace(message.bool)
			break
		}

		case "downloadMcp": {
			if (message.mcpId) {
				await provider.downloadMcp(message.mcpId)
			}
			break
		}

		case "silentlyRefreshMcpMarketplace": {
			await provider.silentlyRefreshMcpMarketplace()
			break
		}

		case "toggleWorkflow": {
			if (message.workflowPath && typeof message.enabled === "boolean" && typeof message.isGlobal === "boolean") {
				await toggleWorkflow(
					message.workflowPath,
					message.enabled,
					message.isGlobal,
					provider.contextProxy,
					provider.context,
				)
				await provider.postRulesDataToWebview()
			}
			break
		}

		case "refreshRules": {
			await provider.postRulesDataToWebview()
			break
		}

		// kilocode_change start
		case "refreshSkills": {
			await provider.postSkillsDataToWebview()
			break
		}

		case "runtimeSensor": {
			provider.ingestRuntimeSensor(message.values)
			break
		}

		case "recycleWebview": {
			await provider.recycleWebviewDocument()
			break
		}
		// kilocode_change end

		case "toggleRule": {
			if (message.rulePath && typeof message.enabled === "boolean" && typeof message.isGlobal === "boolean") {
				await toggleRule(
					message.rulePath,
					message.enabled,
					message.isGlobal,
					provider.contextProxy,
					provider.context,
				)
				await provider.postRulesDataToWebview()
			}
			break
		}

		case "createRuleFile": {
			if (
				message.filename &&
				typeof message.isGlobal === "boolean" &&
				(message.ruleType === "rule" || message.ruleType === "workflow")
			) {
				try {
					await createRuleFile(message.filename, message.isGlobal, message.ruleType)
				} catch (error) {
					console.error("Error creating rule file:", error)
					vscode.window.showErrorMessage(t("kilocode:rules.errors.failedToCreateRuleFile"))
				}
				await provider.postRulesDataToWebview()
			}
			break
		}

		case "deleteRuleFile": {
			if (message.rulePath) {
				try {
					await deleteRuleFile(message.rulePath)
				} catch (error) {
					console.error("Error deleting rule file:", error)
					vscode.window.showErrorMessage(t("kilocode:rules.errors.failedToDeleteRuleFile"))
				}
				await provider.postRulesDataToWebview()
			}
			break
		}

		case "reportBug":
			provider.getCurrentTask()?.handleWebviewAskResponse("yesButtonClicked")
			break
		// end kilocode_change
		case "telemetrySetting": {
			const telemetrySetting = message.text as TelemetrySetting
			const previousSetting = getGlobalState("telemetrySetting") || "unset"
			const isOptedIn = getEffectiveTelemetrySetting(telemetrySetting) === "enabled" // kilocode_change
			const wasPreviouslyOptedIn = previousSetting !== "disabled"

			// If turning telemetry OFF, fire event BEFORE disabling
			if (wasPreviouslyOptedIn && !isOptedIn && TelemetryService.hasInstance()) {
				TelemetryService.instance.captureTelemetrySettingsChanged(previousSetting, telemetrySetting)
			}

			// Update the telemetry state
			await updateGlobalState("telemetrySetting", telemetrySetting)

			if (TelemetryService.hasInstance()) {
				TelemetryService.instance.updateTelemetryState(isOptedIn)
			}

			// If turning telemetry ON, fire event AFTER enabling
			if (!wasPreviouslyOptedIn && isOptedIn && TelemetryService.hasInstance()) {
				TelemetryService.instance.captureTelemetrySettingsChanged(previousSetting, telemetrySetting)
			}

			TelemetryService.instance.updateTelemetryState(isOptedIn)
			await provider.postStateToWebview()
			break
		}
		case "debugSetting": {
			await vscode.workspace
				.getConfiguration(Package.name)
				.update("debug", message.bool ?? false, vscode.ConfigurationTarget.Global)
			await provider.postStateToWebview()
			break
		}
		case "cloudButtonClicked": {
			// Navigate to the cloud tab.
			provider.postMessageToWebview({ type: "action", action: "cloudButtonClicked" })
			break
		}
		case "rooCloudSignIn": {
			try {
				TelemetryService.instance.captureEvent(TelemetryEventName.AUTHENTICATION_INITIATED)
				// Use provider signup flow if useProviderSignup is explicitly true
				await CloudService.instance.login(undefined, message.useProviderSignup ?? false)
			} catch (error) {
				provider.log(`AuthService#login failed: ${error}`)
				vscode.window.showErrorMessage("Sign in failed.")
			}

			break
		}
		case "cloudLandingPageSignIn": {
			try {
				const landingPageSlug = message.text || "supernova"
				TelemetryService.instance.captureEvent(TelemetryEventName.AUTHENTICATION_INITIATED)
				await CloudService.instance.login(landingPageSlug)
			} catch (error) {
				provider.log(`CloudService#login failed: ${error}`)
				vscode.window.showErrorMessage("Sign in failed.")
			}
			break
		}
		case "rooCloudSignOut": {
			try {
				await CloudService.instance.logout()
				await provider.postStateToWebview()
				provider.postMessageToWebview({ type: "authenticatedUser", userInfo: undefined })
			} catch (error) {
				provider.log(`AuthService#logout failed: ${error}`)
				vscode.window.showErrorMessage("Sign out failed.")
			}

			break
		}
		case "claudeCodeSignIn": {
			try {
				const { claudeCodeOAuthManager } = await import("../../integrations/claude-code/oauth")
				const authUrl = claudeCodeOAuthManager.startAuthorizationFlow()

				// Open the authorization URL in the browser
				await vscode.env.openExternal(vscode.Uri.parse(authUrl))

				// Wait for the callback in a separate promise (non-blocking)
				claudeCodeOAuthManager
					.waitForCallback()
					.then(async () => {
						vscode.window.showInformationMessage("Successfully signed in to Claude Code")
						await provider.postStateToWebview()
					})
					.catch((error) => {
						provider.log(`Claude Code OAuth callback failed: ${error}`)
						if (!String(error).includes("timed out")) {
							vscode.window.showErrorMessage(`Claude Code sign in failed: ${error.message || error}`)
						}
					})
			} catch (error) {
				provider.log(`Claude Code OAuth failed: ${error}`)
				vscode.window.showErrorMessage("Claude Code sign in failed.")
			}
			break
		}
		case "claudeCodeSignOut": {
			try {
				const { claudeCodeOAuthManager } = await import("../../integrations/claude-code/oauth")
				await claudeCodeOAuthManager.clearCredentials()
				vscode.window.showInformationMessage("Signed out from Claude Code")
				await provider.postStateToWebview()
			} catch (error) {
				provider.log(`Claude Code sign out failed: ${error}`)
				vscode.window.showErrorMessage("Claude Code sign out failed.")
			}
			break
		}
		case "openAiCodexSignIn": {
			try {
				const { openAiCodexOAuthManager } = await import("../../integrations/openai-codex/oauth")
				const authUrl = openAiCodexOAuthManager.startAuthorizationFlow()

				// Open the authorization URL in the browser
				await vscode.env.openExternal(vscode.Uri.parse(authUrl))

				// Wait for the callback in a separate promise (non-blocking)
				openAiCodexOAuthManager
					.waitForCallback()
					.then(async () => {
						vscode.window.showInformationMessage("Successfully signed in to OpenAI Codex")
						await provider.postStateToWebview()
					})
					.catch((error) => {
						provider.log(`OpenAI Codex OAuth callback failed: ${error}`)
						if (!String(error).includes("timed out")) {
							vscode.window.showErrorMessage(`OpenAI Codex sign in failed: ${error.message || error}`)
						}
					})
			} catch (error) {
				provider.log(`OpenAI Codex OAuth failed: ${error}`)
				vscode.window.showErrorMessage("OpenAI Codex sign in failed.")
			}
			break
		}
		case "openAiCodexSignOut": {
			try {
				const { openAiCodexOAuthManager } = await import("../../integrations/openai-codex/oauth")
				await openAiCodexOAuthManager.clearCredentials()
				vscode.window.showInformationMessage("Signed out from OpenAI Codex")
				await provider.postStateToWebview()
			} catch (error) {
				provider.log(`OpenAI Codex sign out failed: ${error}`)
				vscode.window.showErrorMessage("OpenAI Codex sign out failed.")
			}
			break
		}
		case "rooCloudManualUrl": {
			try {
				if (!message.text) {
					vscode.window.showErrorMessage(t("common:errors.manual_url_empty"))
					break
				}

				// Parse the callback URL to extract parameters
				const callbackUrl = message.text.trim()
				const uri = vscode.Uri.parse(callbackUrl)

				if (!uri.query) {
					throw new Error(t("common:errors.manual_url_no_query"))
				}

				const query = new URLSearchParams(uri.query)
				const code = query.get("code")
				const state = query.get("state")
				const organizationId = query.get("organizationId")

				if (!code || !state) {
					throw new Error(t("common:errors.manual_url_missing_params"))
				}

				// Reuse the existing authentication flow
				await CloudService.instance.handleAuthCallback(
					code,
					state,
					organizationId === "null" ? null : organizationId,
				)

				await provider.postStateToWebview()
			} catch (error) {
				provider.log(`ManualUrl#handleAuthCallback failed: ${error}`)
				const errorMessage = error instanceof Error ? error.message : t("common:errors.manual_url_auth_failed")

				// Show error message through VS Code UI
				vscode.window.showErrorMessage(`${t("common:errors.manual_url_auth_error")}: ${errorMessage}`)
			}

			break
		}
		case "clearCloudAuthSkipModel": {
			// Clear the flag that indicates auth completed without model selection
			await provider.context.globalState.update("roo-auth-skip-model", undefined)
			await provider.postStateToWebview()
			break
		}
		case "switchOrganization": {
			try {
				const organizationId = message.organizationId ?? null

				// Switch to the new organization context
				await CloudService.instance.switchOrganization(organizationId)

				// Refresh the state to update UI
				await provider.postStateToWebview()

				// Send success response back to webview
				await provider.postMessageToWebview({
					type: "organizationSwitchResult",
					success: true,
					organizationId: organizationId,
				})
			} catch (error) {
				provider.log(`Organization switch failed: ${error}`)
				const errorMessage = error instanceof Error ? error.message : String(error)

				// Send error response back to webview
				await provider.postMessageToWebview({
					type: "organizationSwitchResult",
					success: false,
					error: errorMessage,
					organizationId: message.organizationId ?? null,
				})

				vscode.window.showErrorMessage(`Failed to switch organization: ${errorMessage}`)
			}
			break
		}

		case "saveCodeIndexSettingsAtomic": {
			if (!message.codeIndexSettings) {
				break
			}

			const settings = message.codeIndexSettings

			try {
				// Check if embedder provider has changed
				const currentConfig = getGlobalState("codebaseIndexConfig") || {}
				const embedderProviderChanged =
					currentConfig.codebaseIndexEmbedderProvider !== settings.codebaseIndexEmbedderProvider

				// Save global state settings atomically
				const globalStateConfig = {
					...currentConfig,
					codebaseIndexEnabled: settings.codebaseIndexEnabled,
					codebaseIndexQdrantUrl: settings.codebaseIndexQdrantUrl,
					codebaseIndexEmbedderProvider: settings.codebaseIndexEmbedderProvider,
					// kilocode_change start
					codebaseIndexVectorStoreProvider: settings.codebaseIndexVectorStoreProvider,
					codebaseIndexLancedbVectorStoreDirectory: settings.codebaseIndexLancedbVectorStoreDirectory,
					// kilocode_change end
					codebaseIndexEmbedderBaseUrl: settings.codebaseIndexEmbedderBaseUrl,
					codebaseIndexEmbedderModelId: settings.codebaseIndexEmbedderModelId,
					codebaseIndexEmbedderModelDimension: settings.codebaseIndexEmbedderModelDimension, // Generic dimension
					codebaseIndexOpenAiCompatibleBaseUrl: settings.codebaseIndexOpenAiCompatibleBaseUrl,
					codebaseIndexBedrockRegion: settings.codebaseIndexBedrockRegion,
					codebaseIndexBedrockProfile: settings.codebaseIndexBedrockProfile,
					codebaseIndexSearchMaxResults: settings.codebaseIndexSearchMaxResults,
					codebaseIndexSearchMinScore: settings.codebaseIndexSearchMinScore,
					// kilocode_change start
					codebaseIndexEmbeddingBatchSize: settings.codebaseIndexEmbeddingBatchSize,
					codebaseIndexScannerMaxBatchRetries: settings.codebaseIndexScannerMaxBatchRetries,
					// kilocode_change end
					codebaseIndexOpenRouterSpecificProvider: settings.codebaseIndexOpenRouterSpecificProvider,
				}

				// Save global state first
				await updateGlobalState("codebaseIndexConfig", globalStateConfig)

				// kilocode_change start: Update the batch size in the running scanner and file watcher
				if (settings.codebaseIndexEmbeddingBatchSize !== undefined) {
					const currentCodeIndexManager = provider.getCurrentWorkspaceCodeIndexManager()
					if (currentCodeIndexManager) {
						currentCodeIndexManager.updateBatchSegmentThreshold(settings.codebaseIndexEmbeddingBatchSize)
					}
				}
				// kilocode_change end

				// Save secrets directly using context proxy
				if (settings.codeIndexOpenAiKey !== undefined) {
					await provider.contextProxy.storeSecret("codeIndexOpenAiKey", settings.codeIndexOpenAiKey)
				}
				if (settings.codeIndexQdrantApiKey !== undefined) {
					await provider.contextProxy.storeSecret("codeIndexQdrantApiKey", settings.codeIndexQdrantApiKey)
				}
				if (settings.codebaseIndexOpenAiCompatibleApiKey !== undefined) {
					await provider.contextProxy.storeSecret(
						"codebaseIndexOpenAiCompatibleApiKey",
						settings.codebaseIndexOpenAiCompatibleApiKey,
					)
				}
				if (settings.codebaseIndexGeminiApiKey !== undefined) {
					await provider.contextProxy.storeSecret(
						"codebaseIndexGeminiApiKey",
						settings.codebaseIndexGeminiApiKey,
					)
				}
				if (settings.codebaseIndexMistralApiKey !== undefined) {
					await provider.contextProxy.storeSecret(
						"codebaseIndexMistralApiKey",
						settings.codebaseIndexMistralApiKey,
					)
				}
				if (settings.codebaseIndexVercelAiGatewayApiKey !== undefined) {
					await provider.contextProxy.storeSecret(
						"codebaseIndexVercelAiGatewayApiKey",
						settings.codebaseIndexVercelAiGatewayApiKey,
					)
				}
				if (settings.codebaseIndexOpenRouterApiKey !== undefined) {
					await provider.contextProxy.storeSecret(
						"codebaseIndexOpenRouterApiKey",
						settings.codebaseIndexOpenRouterApiKey,
					)
				}

				// Send success response first - settings are saved regardless of validation
				await provider.postMessageToWebview({
					type: "codeIndexSettingsSaved",
					success: true,
					settings: globalStateConfig,
				})

				// Update webview state
				await provider.postStateToWebview()

				// Then handle validation and initialization for the current workspace
				const currentCodeIndexManager = provider.getCurrentWorkspaceCodeIndexManager()
				if (currentCodeIndexManager) {
					// If embedder provider changed, perform proactive validation
					if (embedderProviderChanged) {
						try {
							// Force handleSettingsChange which will trigger validation
							await currentCodeIndexManager.handleSettingsChange()
						} catch (error) {
							// Validation failed - the error state is already set by handleSettingsChange
							provider.log(
								`Embedder validation failed after provider change: ${error instanceof Error ? error.message : String(error)}`,
							)
							// Send validation error to webview
							await provider.postMessageToWebview({
								type: "indexingStatusUpdate",
								values: currentCodeIndexManager.getCurrentStatus(),
							})
							// Exit early - don't try to start indexing with invalid configuration
							break
						}
					} else {
						// No provider change, just handle settings normally
						try {
							await currentCodeIndexManager.handleSettingsChange()
						} catch (error) {
							// Log but don't fail - settings are saved
							provider.log(
								`Settings change handling error: ${error instanceof Error ? error.message : String(error)}`,
							)
						}
					}

					// Wait a bit more to ensure everything is ready
					await new Promise((resolve) => setTimeout(resolve, 200))

					// Auto-start indexing if now enabled and configured
					if (currentCodeIndexManager.isFeatureEnabled && currentCodeIndexManager.isFeatureConfigured) {
						if (!currentCodeIndexManager.isInitialized) {
							try {
								await currentCodeIndexManager.initialize(provider.contextProxy)
								provider.log(`Code index manager initialized after settings save`)
							} catch (error) {
								provider.log(
									`Code index initialization failed: ${error instanceof Error ? error.message : String(error)}`,
								)
								// Send error status to webview
								await provider.postMessageToWebview({
									type: "indexingStatusUpdate",
									values: currentCodeIndexManager.getCurrentStatus(),
								})
							}
						}
					}
				} else {
					// No workspace open - send error status
					provider.log("Cannot save code index settings: No workspace folder open")
					await provider.postMessageToWebview({
						type: "indexingStatusUpdate",
						values: {
							systemStatus: "Error",
							message: t("embeddings:orchestrator.indexingRequiresWorkspace"),
							processedItems: 0,
							totalItems: 0,
							currentItemUnit: "items",
						},
					})
				}
			} catch (error) {
				provider.log(`Error saving code index settings: ${error.message || error}`)
				await provider.postMessageToWebview({
					type: "codeIndexSettingsSaved",
					success: false,
					error: error.message || "Failed to save settings",
				})
			}
			break
		}

		case "requestIndexingStatus": {
			const manager = provider.getCurrentWorkspaceCodeIndexManager()
			if (!manager) {
				// No workspace open - send error status
				provider.postMessageToWebview({
					type: "indexingStatusUpdate",
					values: {
						systemStatus: "Error",
						message: t("embeddings:orchestrator.indexingRequiresWorkspace"),
						processedItems: 0,
						totalItems: 0,
						currentItemUnit: "items",
						workerspacePath: undefined,
					},
				})
				return
			}

			const status = manager
				? manager.getCurrentStatus()
				: {
						systemStatus: "Standby",
						message: "No workspace folder open",
						processedItems: 0,
						totalItems: 0,
						currentItemUnit: "items",
						workspacePath: undefined,
					}

			provider.postMessageToWebview({
				type: "indexingStatusUpdate",
				values: status,
			})
			break
		}
		case "requestCodeIndexSecretStatus": {
			// Check if secrets are set using the VSCode context directly for async access
			const hasOpenAiKey = !!(await provider.context.secrets.get("codeIndexOpenAiKey"))
			const hasQdrantApiKey = !!(await provider.context.secrets.get("codeIndexQdrantApiKey"))
			const hasOpenAiCompatibleApiKey = !!(await provider.context.secrets.get(
				"codebaseIndexOpenAiCompatibleApiKey",
			))
			const hasGeminiApiKey = !!(await provider.context.secrets.get("codebaseIndexGeminiApiKey"))
			const hasMistralApiKey = !!(await provider.context.secrets.get("codebaseIndexMistralApiKey"))
			const hasVercelAiGatewayApiKey = !!(await provider.context.secrets.get(
				"codebaseIndexVercelAiGatewayApiKey",
			))
			const hasOpenRouterApiKey = !!(await provider.context.secrets.get("codebaseIndexOpenRouterApiKey"))

			provider.postMessageToWebview({
				type: "codeIndexSecretStatus",
				values: {
					hasOpenAiKey,
					hasQdrantApiKey,
					hasOpenAiCompatibleApiKey,
					hasGeminiApiKey,
					hasMistralApiKey,
					hasVercelAiGatewayApiKey,
					hasOpenRouterApiKey,
				},
			})
			break
		}
		case "startIndexing": {
			try {
				const manager = provider.getCurrentWorkspaceCodeIndexManager()
				if (!manager) {
					// No workspace open - send error status
					provider.postMessageToWebview({
						type: "indexingStatusUpdate",
						values: {
							systemStatus: "Error",
							message: t("embeddings:orchestrator.indexingRequiresWorkspace"),
							processedItems: 0,
							totalItems: 0,
							currentItemUnit: "items",
						},
					})
					provider.log("Cannot start indexing: No workspace folder open")
					return
				}
				if (manager.isFeatureEnabled && manager.isFeatureConfigured) {
					// Mimic extension startup behavior: initialize first, which will
					// check if Qdrant container is active and reuse existing collection
					await manager.initialize(provider.contextProxy)

					// Only call startIndexing if we're in a state that requires it
					// (e.g., Standby or Error). If already Indexed or Indexing, the
					// initialize() call above will have already started the watcher.
					const currentState = manager.state
					if (currentState === "Standby" || currentState === "Error") {
						// startIndexing now handles error recovery internally
						manager.startIndexing()

						// If startIndexing recovered from error, we need to reinitialize
						if (!manager.isInitialized) {
							await manager.initialize(provider.contextProxy)
							// Try starting again after initialization
							if (manager.state === "Standby" || manager.state === "Error") {
								manager.startIndexing()
							}
						}
					}
				}
			} catch (error) {
				provider.log(`Error starting indexing: ${error instanceof Error ? error.message : String(error)}`)
			}
			break
		}
		// kilocode_change start
		case "cancelIndexing": {
			try {
				const manager = provider.getCurrentWorkspaceCodeIndexManager()
				if (!manager) {
					provider.postMessageToWebview({
						type: "indexingStatusUpdate",
						values: {
							systemStatus: "Error",
							message: t("embeddings:orchestrator.indexingRequiresWorkspace"),
							processedItems: 0,
							totalItems: 0,
							currentItemUnit: "items",
						},
					})
					provider.log("Cannot cancel indexing: No workspace folder open")
					return
				}
				if (manager.isFeatureEnabled && manager.isFeatureConfigured) {
					manager.cancelIndexing()
					// Immediately reflect updated status to UI
					provider.postMessageToWebview({
						type: "indexingStatusUpdate",
						values: manager.getCurrentStatus(),
					})
				}
			} catch (error) {
				provider.log(`Error canceling indexing: ${error instanceof Error ? error.message : String(error)}`)
			}
			break
		}
		// kilocode_change end
		case "clearIndexData": {
			try {
				const manager = provider.getCurrentWorkspaceCodeIndexManager()
				if (!manager) {
					provider.log("Cannot clear index data: No workspace folder open")
					provider.postMessageToWebview({
						type: "indexCleared",
						values: {
							success: false,
							error: t("embeddings:orchestrator.indexingRequiresWorkspace"),
						},
					})
					return
				}

				// kilocode_change start
				// Clear any prior error banner in UI even if config is still invalid.
				manager.clearErrorState()
				provider.postMessageToWebview({
					type: "indexingStatusUpdate",
					values: manager.getCurrentStatus(),
				})
				// kilocode_change end

				await manager.clearIndexData()
				provider.postMessageToWebview({ type: "indexCleared", values: { success: true } })
			} catch (error) {
				provider.log(`Error clearing index data: ${error instanceof Error ? error.message : String(error)}`)
				provider.postMessageToWebview({
					type: "indexCleared",
					values: {
						success: false,
						error: error instanceof Error ? error.message : String(error),
					},
				})
			}
			break
		}
		// kilocode_change start - add clearUsageData
		case "clearUsageData": {
			try {
				const usageTracker = UsageTracker.getInstance()
				await usageTracker.clearAllUsageData()
				vscode.window.showInformationMessage("Usage data has been successfully cleared.")
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Error clearing usage data: ${errorMessage}`)
				vscode.window.showErrorMessage(`Failed to clear usage data: ${errorMessage}`)
			}
			break
		}
		// kilocode_change start - add getUsageData
		case "getUsageData": {
			if (message.text) {
				try {
					const usageTracker = UsageTracker.getInstance()
					const usageData = usageTracker.getAllUsage(message.text)
					await provider.postMessageToWebview({
						type: "usageDataResponse",
						text: message.text,
						values: usageData,
					})
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : String(error)
					provider.log(`Error getting usage data: ${errorMessage}`)
				}
			}
			break
		}
		// kilocode_change end - add getUsageData
		// kilocode_change start - add toggleTaskFavorite
		case "toggleTaskFavorite":
			if (message.text) {
				await provider.toggleTaskFavorite(message.text)
			}
			break
		// kilocode_change start - add fixMermaidSyntax
		case "fixMermaidSyntax":
			if (message.text && message.requestId) {
				try {
					const { apiConfiguration } = await provider.getState()

					const prompt = mermaidFixPrompt(message.values?.error || "Unknown syntax error", message.text)

					const fixedCode = await singleCompletionHandler(apiConfiguration, prompt)

					provider.postMessageToWebview({
						type: "mermaidFixResponse",
						requestId: message.requestId,
						success: true,
						fixedCode: fixedCode?.trim() || null,
					})
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : "Failed to fix Mermaid syntax"
					provider.log(`Error fixing Mermaid syntax: ${errorMessage}`)

					provider.postMessageToWebview({
						type: "mermaidFixResponse",
						requestId: message.requestId,
						success: false,
						error: errorMessage,
					})
				}
			}
			break
		// kilocode_change end
		case "focusPanelRequest": {
			// Execute the focusPanel command to focus the WebView
			await vscode.commands.executeCommand(getCommand("focusPanel"))
			break
		}
		case "filterMarketplaceItems": {
			if (marketplaceManager && message.filters) {
				try {
					await marketplaceManager.updateWithFilteredItems({
						type: message.filters.type as MarketplaceItemType | undefined,
						search: message.filters.search,
						tags: message.filters.tags,
					})
					await provider.postStateToWebview()
				} catch (error) {
					console.error("Marketplace: Error filtering items:", error)
					vscode.window.showErrorMessage("Failed to filter marketplace items")
				}
			}
			break
		}

		case "fetchMarketplaceData": {
			// Fetch marketplace data on demand
			await provider.fetchMarketplaceData()
			break
		}

		case "installMarketplaceItem": {
			if (marketplaceManager && message.mpItem && message.mpInstallOptions) {
				try {
					const configFilePath = await marketplaceManager.installMarketplaceItem(
						message.mpItem,
						message.mpInstallOptions,
					)
					await provider.postStateToWebview()
					console.log(`Marketplace item installed and config file opened: ${configFilePath}`)

					// Send success message to webview
					provider.postMessageToWebview({
						type: "marketplaceInstallResult",
						success: true,
						slug: message.mpItem.id,
					})
				} catch (error) {
					console.error(`Error installing marketplace item: ${error}`)
					// Send error message to webview
					provider.postMessageToWebview({
						type: "marketplaceInstallResult",
						success: false,
						error: error instanceof Error ? error.message : String(error),
						slug: message.mpItem.id,
					})
				}
			}
			break
		}

		case "removeInstalledMarketplaceItem": {
			if (marketplaceManager && message.mpItem && message.mpInstallOptions) {
				try {
					await marketplaceManager.removeInstalledMarketplaceItem(message.mpItem, message.mpInstallOptions)

					// kilocode_change start: Force skills refresh after skill deletion
					// If the removed item is a skill, force a refresh of the SkillsManager
					// to ensure the cache is updated before sending data to the webview
					if (message.mpItem.type === "skill") {
						const skillsManager = provider.getSkillsManager()
						if (skillsManager) {
							await skillsManager.discoverSkills()
						}
						await provider.postSkillsDataToWebview()
					}
					// kilocode_change end

					await provider.postStateToWebview()

					// Send success message to webview
					provider.postMessageToWebview({
						type: "marketplaceRemoveResult",
						success: true,
						slug: message.mpItem.id,
					})
				} catch (error) {
					console.error(`Error removing marketplace item: ${error}`)

					// Show error message to user
					vscode.window.showErrorMessage(
						`Failed to remove marketplace item: ${error instanceof Error ? error.message : String(error)}`,
					)

					// Send error message to webview
					provider.postMessageToWebview({
						type: "marketplaceRemoveResult",
						success: false,
						error: error instanceof Error ? error.message : String(error),
						slug: message.mpItem.id,
					})
				}
			} else {
				// MarketplaceManager not available or missing required parameters
				const errorMessage = !marketplaceManager
					? "Marketplace manager is not available"
					: "Missing required parameters for marketplace item removal"
				console.error(errorMessage)

				vscode.window.showErrorMessage(errorMessage)

				if (message.mpItem?.id) {
					provider.postMessageToWebview({
						type: "marketplaceRemoveResult",
						success: false,
						error: errorMessage,
						slug: message.mpItem.id,
					})
				}
			}
			break
		}

		case "installMarketplaceItemWithParameters": {
			if (marketplaceManager && message.payload && "item" in message.payload && "parameters" in message.payload) {
				try {
					const configFilePath = await marketplaceManager.installMarketplaceItem(message.payload.item, {
						parameters: message.payload.parameters,
					})
					await provider.postStateToWebview()
					console.log(`Marketplace item with parameters installed and config file opened: ${configFilePath}`)
				} catch (error) {
					console.error(`Error installing marketplace item with parameters: ${error}`)
					vscode.window.showErrorMessage(
						`Failed to install marketplace item: ${error instanceof Error ? error.message : String(error)}`,
					)
				}
			}
			break
		}

		case "switchTab": {
			if (message.tab) {
				// Capture tab shown event for all switchTab messages (which are user-initiated).
				if (TelemetryService.hasInstance()) {
					TelemetryService.instance.captureTabShown(message.tab)
				}

				await provider.postMessageToWebview({
					type: "action",
					action: "switchTab",
					tab: message.tab,
					values: message.values,
				})
			}
			break
		}
		// kilocode_change start
		case "editMessage": {
			// Keep the legacy event compatible, but route it through the same strict
			// branch-replacement path as current edit confirmations. The former legacy
			// handler used an imprecise timestamp offset and a second direct resend,
			// which could restore the discarded branch into the replacement request.
			const messageTs = message.values?.ts
			const editedContent = message.values?.text
			if (typeof messageTs === "number" && typeof editedContent === "string" && editedContent.trim()) {
				await handleEditMessageConfirm(
					messageTs,
					editedContent,
					message.values?.revert === true,
					message.values?.images,
				)
			}
			break
		}
		case "fetchKilocodeNotifications": {
			await fetchKilocodeNotificationsHandler(provider)
			break
		}
		case "dismissNotificationId": {
			if (!message.notificationId) {
				break
			}

			const dismissedNotificationIds = getGlobalState("dismissedNotificationIds") || []

			await updateGlobalState("dismissedNotificationIds", [...dismissedNotificationIds, message.notificationId])
			await provider.postStateToWebview()
			break
		}
		// kilocode_change end
		// kilocode_change start: Type-safe global state handler
		case "updateGlobalState": {
			const { stateKey, stateValue } = message as UpdateGlobalStateMessage
			if (stateKey !== undefined && stateValue !== undefined && isGlobalStateKey(stateKey)) {
				await updateGlobalState(stateKey, stateValue)
				await provider.postStateToWebview()
			}
			break
		}
		// kilocode_change end: Type-safe global state handler
		// kilocode_change start: STT (Speech-to-Text) handlers
		case "stt:start":
		case "stt:stop":
		case "stt:cancel":
		case "stt:listDevices":
		case "stt:selectDevice":
		case "stt:checkAvailability": {
			const { handleSTTCommand } = await import("./sttHandlers")
			await handleSTTCommand(provider, message as any)
			break
		}
		// kilocode_change end: STT (Speech-to-Text) handlers
		case "insertTextToChatArea":
			provider.postMessageToWebview({ type: "insertTextToChatArea", text: message.text })
			break
		case "requestCommands": {
			try {
				const { getCommands } = await import("../../services/command/commands")
				const commands = await getCommands(getCurrentCwd())

				const commandList = commands.map((command) => ({
					name: command.name,
					source: command.source,
					filePath: command.filePath,
					description: command.description,
					argumentHint: command.argumentHint,
				}))

				await provider.postMessageToWebview({ type: "commands", commands: commandList })
			} catch (error) {
				provider.log(`Error fetching commands: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`)
				await provider.postMessageToWebview({ type: "commands", commands: [] })
			}
			break
		}
		case "requestModes": {
			try {
				const modes = await provider.getModes()
				await provider.postMessageToWebview({ type: "modes", modes })
			} catch (error) {
				provider.log(`Error fetching modes: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`)
				await provider.postMessageToWebview({ type: "modes", modes: [] })
			}
			break
		}
		case "getKeybindings": {
			try {
				const { getKeybindingsForCommands } = await import("../../utils/keybindings")
				const keybindings = await getKeybindingsForCommands(message.commandIds ?? [])

				await provider.postMessageToWebview({ type: "keybindingsResponse", keybindings })
			} catch (error) {
				await provider.postMessageToWebview({ type: "keybindingsResponse", keybindings: {} })
			}
			break
		} // kilocode_change start: Chat text area FIM autocomplete
		case "requestChatCompletion": {
			await handleChatCompletionRequest(
				message as WebviewMessage & { type: "requestChatCompletion" },
				provider,
				getCurrentCwd,
			)
			break
		}
		case "chatCompletionAccepted": {
			handleChatCompletionAccepted(message as WebviewMessage & { type: "chatCompletionAccepted" })
			break
		}
		// kilocode_change end: Chat text area FIM autocomplete
		case "openCommandFile": {
			try {
				if (message.text) {
					const { getCommand } = await import("../../services/command/commands")
					const command = await getCommand(getCurrentCwd(), message.text)

					if (command && command.filePath) {
						openFile(command.filePath)
					} else {
						vscode.window.showErrorMessage(t("common:errors.command_not_found", { name: message.text }))
					}
				}
			} catch (error) {
				provider.log(
					`Error opening command file: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`,
				)
				vscode.window.showErrorMessage(t("common:errors.open_command_file"))
			}
			break
		}
		case "deleteCommand": {
			try {
				if (message.text && message.values?.source) {
					const { getCommand } = await import("../../services/command/commands")
					const command = await getCommand(getCurrentCwd(), message.text)

					if (command && command.filePath) {
						// Delete the command file
						await fs.unlink(command.filePath)
						provider.log(`Deleted command file: ${command.filePath}`)
					} else {
						vscode.window.showErrorMessage(t("common:errors.command_not_found", { name: message.text }))
					}
				}
			} catch (error) {
				provider.log(`Error deleting command: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`)
				vscode.window.showErrorMessage(t("common:errors.delete_command"))
			}
			break
		}
		case "createCommand": {
			try {
				const source = message.values?.source as "global" | "project"
				const fileName = message.text // Custom filename from user input

				if (!source) {
					provider.log("Missing source for createCommand")
					break
				}

				// Determine the commands directory based on source
				// kilocode_change: use unified config-dir resolvers (.deeptask > .kilocode > .roo)
				let commandsDir: string
				if (source === "global") {
					commandsDir = path.join(getGlobalRooDirectory(), "commands")
				} else {
					if (!vscode.workspace.workspaceFolders?.length) {
						vscode.window.showErrorMessage(t("common:errors.no_workspace"))
						return
					}
					// Project commands
					const workspaceRoot = getCurrentCwd()
					if (!workspaceRoot) {
						vscode.window.showErrorMessage(t("common:errors.no_workspace_for_project_command"))
						break
					}
					commandsDir = path.join(getProjectRooDirectoryForCwd(workspaceRoot), "commands")
				}

				// Ensure the commands directory exists
				await fs.mkdir(commandsDir, { recursive: true })

				// Use provided filename or generate a unique one
				let commandName: string
				if (fileName && fileName.trim()) {
					let cleanFileName = fileName.trim()

					// Strip leading slash if present
					if (cleanFileName.startsWith("/")) {
						cleanFileName = cleanFileName.substring(1)
					}

					// Remove .md extension if present BEFORE slugification
					if (cleanFileName.toLowerCase().endsWith(".md")) {
						cleanFileName = cleanFileName.slice(0, -3)
					}

					// Slugify the command name: lowercase, replace spaces with dashes, remove special characters
					commandName = cleanFileName
						.toLowerCase()
						.replace(/\s+/g, "-") // Replace spaces with dashes
						.replace(/[^a-z0-9-]/g, "") // Remove special characters except dashes
						.replace(/-+/g, "-") // Replace multiple dashes with single dash
						.replace(/^-|-$/g, "") // Remove leading/trailing dashes

					// Ensure we have a valid command name
					if (!commandName || commandName.length === 0) {
						commandName = "new-command"
					}
				} else {
					// Generate a unique command name
					commandName = "new-command"
					let counter = 1
					let filePath = path.join(commandsDir, `${commandName}.md`)

					while (
						await fs
							.access(filePath)
							.then(() => true)
							.catch(() => false)
					) {
						commandName = `new-command-${counter}`
						filePath = path.join(commandsDir, `${commandName}.md`)
						counter++
					}
				}

				const filePath = path.join(commandsDir, `${commandName}.md`)

				// Check if file already exists
				if (
					await fs
						.access(filePath)
						.then(() => true)
						.catch(() => false)
				) {
					vscode.window.showErrorMessage(t("common:errors.command_already_exists", { commandName }))
					break
				}

				// Create the command file with template content
				const templateContent = t("common:errors.command_template_content")

				await fs.writeFile(filePath, templateContent, "utf8")
				provider.log(`Created new command file: ${filePath}`)

				// Open the new file in the editor
				openFile(filePath)

				// Refresh commands list
				const { getCommands } = await import("../../services/command/commands")
				const commands = await getCommands(getCurrentCwd() || "")
				const commandList = commands.map((command) => ({
					name: command.name,
					source: command.source,
					filePath: command.filePath,
					description: command.description,
					argumentHint: command.argumentHint,
				}))
				await provider.postMessageToWebview({
					type: "commands",
					commands: commandList,
				})
			} catch (error) {
				provider.log(`Error creating command: ${JSON.stringify(error, Object.getOwnPropertyNames(error), 2)}`)
				vscode.window.showErrorMessage(t("common:errors.create_command_failed"))
			}
			break
		}

		case "insertTextIntoTextarea": {
			const text = message.text
			if (text) {
				// Send message to insert text into the chat textarea
				await provider.postMessageToWebview({
					type: "insertTextIntoTextarea",
					text: text,
				})
			}
			break
		}
		case "showMdmAuthRequiredNotification": {
			// Show notification that organization requires authentication
			vscode.window.showWarningMessage(t("common:mdm.info.organization_requires_auth"))
			break
		}

		// kilocode_change start - Auto-purge settings handlers
		case "autoPurgeEnabled":
			await updateGlobalState("autoPurgeEnabled", message.bool ?? false)
			await provider.postStateToWebview()
			break
		case "autoPurgeDefaultRetentionDays":
			await updateGlobalState("autoPurgeDefaultRetentionDays", message.value ?? 30)
			await provider.postStateToWebview()
			break
		case "autoPurgeFavoritedTaskRetentionDays":
			await updateGlobalState("autoPurgeFavoritedTaskRetentionDays", message.value ?? null)
			await provider.postStateToWebview()
			break
		case "autoPurgeCompletedTaskRetentionDays":
			await updateGlobalState("autoPurgeCompletedTaskRetentionDays", message.value ?? 30)
			await provider.postStateToWebview()
			break
		case "autoPurgeIncompleteTaskRetentionDays":
			await updateGlobalState("autoPurgeIncompleteTaskRetentionDays", message.value ?? 7)
			await provider.postStateToWebview()
			break
		case "manualPurge":
			try {
				const state = await provider.getState()
				const autoPurgeSettings = {
					enabled: state.autoPurgeEnabled ?? false,
					defaultRetentionDays: state.autoPurgeDefaultRetentionDays ?? 30,
					favoritedTaskRetentionDays: state.autoPurgeFavoritedTaskRetentionDays ?? null,
					completedTaskRetentionDays: state.autoPurgeCompletedTaskRetentionDays ?? 30,
					incompleteTaskRetentionDays: state.autoPurgeIncompleteTaskRetentionDays ?? 7,
					lastRunTimestamp: state.autoPurgeLastRunTimestamp,
				}

				if (!autoPurgeSettings.enabled) {
					vscode.window.showWarningMessage("Auto-purge is disabled. Please enable it in settings first.")
					break
				}

				const scheduler = new AutoPurgeScheduler(provider.contextProxy.globalStorageUri.fsPath)
				const currentTaskId = provider.getCurrentTask()?.taskId

				await scheduler.triggerManualPurge(
					autoPurgeSettings,
					provider.getTaskHistory(),
					currentTaskId,
					async (taskId: string) => {
						// Remove task from state when purged
						await provider.deleteTaskFromState(taskId)
					},
				)

				// Update last run timestamp
				await updateGlobalState("autoPurgeLastRunTimestamp", Date.now())
				await provider.postStateToWebview()
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Error in manual purge: ${errorMessage}`)
				vscode.window.showErrorMessage(`Manual purge failed: ${errorMessage}`)
			}
			break

		// kilocode_change end

		/**
		 * Chat Message Queue
		 */

		case "queueMessage": {
			// kilocode_change start
			// The visible queue transport is disabled. Treat any legacy queueMessage as
			// immediate user feedback and never retain it in MessageQueueService. Preserve
			// the same anti-stall priority as askResponse: live streams must be cancelled
			// before rehydrating a parked continuation, and terminal wakes must not be
			// swallowed by a stale pending ask.
			const resolved = await resolveIncomingImages({ text: message.text, images: message.images })
			const task = provider.getCurrentTask()
			const hasMessagePayload = !!(resolved.text?.trim() || resolved.images?.length)

			if (!task) {
				// Older webviews can emit queueMessage after completion cleanup. Never
				// discard a real human payload at that boundary.
				if (hasMessagePayload) {
					try {
						await provider.createTask(resolved.text ?? "", resolved.images)
					} catch (error) {
						await provider.postMessageToWebview({ type: "invoke", invoke: "newChat" })
						vscode.window.showErrorMessage(
							`Failed to create task: ${error instanceof Error ? error.message : String(error)}`,
						)
					}
				}
				break
			}

			if (task) {
				const hasMessagePayload = !!(resolved.text?.trim() || resolved.images?.length)
				const isCancellingOrAbandoned = task.abortReason === "user_cancelled" || task.abandoned === true
				// Match askResponse: only cancel on live HTTP streaming, not tool/command waits.
				const isActivelyStreaming = task.isStreaming === true && !isCancellingOrAbandoned
				const isLiveStreamingUserInterrupt = hasMessagePayload && isActivelyStreaming
				const isCancelledContinuation = hasMessagePayload && isCancellingOrAbandoned

				task.messageQueueService.clear()

				if ((isLiveStreamingUserInterrupt || isCancelledContinuation) && hasMessagePayload) {
					const boundaryTs = Date.now() + 1
					await handleEditMessageConfirm(
						boundaryTs,
						resolved.text ?? "",
						false,
						resolved.images,
						true,
						"continuation",
					)
				} else if (isLiveTerminalSession(task) && hasMessagePayload) {
					task.clearStaleWebviewAskResponse()
					void task.handleTerminalOperation("continue", resolved.text, resolved.images)
					await provider.postStateToWebview()
				} else if (task.hasPendingWebviewAskResponse()) {
					task.handleWebviewAskResponse("messageResponse", resolved.text, resolved.images)
				} else if (hasMessagePayload) {
					// Legacy queue transports can still be emitted by older UI or automation.
					// Treat non-empty input as a real continuation instead of a display-only
					// feedback row, otherwise the UI appears to send while no task resumes.
					task.clearStaleWebviewAskResponse()
					await task.continueTaskFromUserMessage(resolved.text ?? "", resolved.images)
					await provider.postStateToWebview()
				} else {
					task.clearStaleWebviewAskResponse()
					await provider.postStateToWebview()
				}
			}
			// kilocode_change end
			break
		}
		case "removeQueuedMessage": {
			// kilocode_change start
			provider.getCurrentTask()?.messageQueueService.clear()
			// kilocode_change end
			break
		}
		case "editQueuedMessage": {
			// kilocode_change start
			provider.getCurrentTask()?.messageQueueService.clear()
			// kilocode_change end
			break
		}

		case "dismissUpsell": {
			if (message.upsellId) {
				try {
					// Get current list of dismissed upsells
					const dismissedUpsells = getGlobalState("dismissedUpsells") || []

					// Add the new upsell ID if not already present
					let updatedList = dismissedUpsells
					if (!dismissedUpsells.includes(message.upsellId)) {
						updatedList = [...dismissedUpsells, message.upsellId]
						await updateGlobalState("dismissedUpsells", updatedList)
					}

					// Send updated list back to webview (use the already computed updatedList)
					await provider.postMessageToWebview({
						type: "dismissedUpsells",
						list: updatedList,
					})
				} catch (error) {
					// Fail silently as per Bruno's comment - it's OK to fail silently in this case
					provider.log(`Failed to dismiss upsell: ${error instanceof Error ? error.message : String(error)}`)
				}
			}
			break
		}
		case "getDismissedUpsells": {
			// Send the current list of dismissed upsells to the webview
			const dismissedUpsells = getGlobalState("dismissedUpsells") || []
			await provider.postMessageToWebview({
				type: "dismissedUpsells",
				list: dismissedUpsells,
			})
			break
		}
		// kilocode_change start
		case "addTaskToHistory": {
			if (message.historyItem) {
				await provider.updateTaskHistory(message.historyItem)
				await provider.postStateToWebview()
			}
			break
		}
		case "sessionShow": {
			try {
				const sessionService = SessionManager.init()

				if (!sessionService?.sessionId) {
					vscode.window.showErrorMessage("No active session. Start a new task to create a session.")
					break
				}

				vscode.window.showInformationMessage(`Session ID: ${sessionService.sessionId}`)
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to copy session ID: ${errorMessage}`)
			}
			break
		}
		case "sessionShare": {
			try {
				const sessionService = SessionManager.init()

				const sessionId = message.sessionId || sessionService?.sessionId

				if (!sessionId) {
					vscode.window.showErrorMessage("No active session. Start a new task to create a session.")
					break
				}

				const result = await sessionService?.shareSession(sessionId)

				if (!result) {
					throw new Error("SessionManager not initialized")
				}

				const shareUrl = `https://app.kilo.ai/share/${result.share_id}`

				// Copy URL to clipboard and show success notification
				await vscode.env.clipboard.writeText(shareUrl)
				vscode.window.showInformationMessage(
					t("common:info.session_share_link_copied_with_url", { url: shareUrl }),
				)
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to share session: ${errorMessage}`)
			}
			break
		}
		case "shareTaskSession": {
			try {
				if (!message.text) {
					vscode.window.showErrorMessage("Task ID is required for sharing a task session")
					break
				}

				const taskId = message.text
				const sessionService = SessionManager.init()

				const sessionId = await sessionService?.getSessionFromTask(taskId, provider)

				const result = await sessionService?.shareSession(sessionId)

				if (!result) {
					throw new Error("SessionManager not initialized")
				}

				const shareUrl = `https://app.kilo.ai/share/${result.share_id}`

				await vscode.env.clipboard.writeText(shareUrl)
				vscode.window.showInformationMessage(
					t("common:info.session_share_link_copied_with_url", { url: shareUrl }),
				)
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to share task session: ${errorMessage}`)
			}
			break
		}
		case "sessionFork": {
			try {
				if (!message.shareId) {
					vscode.window.showErrorMessage("ID is required for forking a session")
					break
				}

				const sessionService = SessionManager.init()

				await provider.clearTask()

				await sessionService?.forkSession(message.shareId, true)

				await provider.postStateToWebview()

				vscode.window.showInformationMessage(`Session forked successfully from ${message.shareId}`)
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to fork session: ${errorMessage}`)
			}
			break
		}
		case "sessionSelect": {
			try {
				if (!message.sessionId) {
					vscode.window.showErrorMessage("Session ID is required for selecting a session")
					break
				}

				const sessionService = SessionManager.init()

				await provider.clearTask()

				await sessionService?.restoreSession(message.sessionId, true)

				await provider.postStateToWebview()
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				vscode.window.showErrorMessage(`Failed to restore session: ${errorMessage}`)
			}
			break
		}
		case "singleCompletion": {
			try {
				const { text, completionRequestId } = message

				if (!completionRequestId) {
					throw new Error("Missing completionRequestId")
				}

				if (!text) {
					throw new Error("Missing prompt text")
				}

				// Always use current configuration
				const config = (await provider.getState()).apiConfiguration

				// Call the single completion handler
				const result = await singleCompletionHandler(config, text)

				// Send success response
				await provider.postMessageToWebview({
					type: "singleCompletionResult",
					completionRequestId,
					completionText: result,
					success: true,
				})
			} catch (error) {
				// Send error response
				await provider.postMessageToWebview({
					type: "singleCompletionResult",
					completionRequestId: message.completionRequestId,
					completionError: error instanceof Error ? error.message : String(error),
					success: false,
				})
			}
			break
		}
		// kilocode_change end
		// kilocode_change start - ManagedIndexer state
		case "requestManagedIndexerState": {
			ManagedIndexer.getInstance()?.sendStateToWebview()
			break
		}
		// kilocode_change end

		case "openMarkdownPreview": {
			if (message.text) {
				try {
					const tmpDir = os.tmpdir()
					const timestamp = Date.now()
					const tempFileName = `roo-preview-${timestamp}.md`
					const tempFilePath = path.join(tmpDir, tempFileName)

					await fs.writeFile(tempFilePath, message.text, "utf8")

					const doc = await vscode.workspace.openTextDocument(tempFilePath)
					await vscode.commands.executeCommand("markdown.showPreview", doc.uri)
				} catch (error) {
					const errorMessage = error instanceof Error ? error.message : String(error)
					provider.log(`Error openingkdown preview: ${errorMessage}`)
					vscode.window.showErrorMessage(`Failed to openkdown preview: ${errorMessage}`)
				}
			}
			break
		}

		case "requestClaudeCodeRateLimits": {
			try {
				const { claudeCodeOAuthManager } = await import("../../integrations/claude-code/oauth")
				const accessToken = await claudeCodeOAuthManager.getAccessToken()

				if (!accessToken) {
					provider.postMessageToWebview({
						type: "claudeCodeRateLimits",
						error: "Not authenticated with Claude Code",
					})
					break
				}

				const { fetchRateLimitInfo } = await import("../../integrations/claude-code/streaming-client")
				const rateLimits = await fetchRateLimitInfo(accessToken)

				provider.postMessageToWebview({
					type: "claudeCodeRateLimits",
					values: rateLimits,
				})
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Error fetching Claude Code rate limits: ${errorMessage}`)
				provider.postMessageToWebview({
					type: "claudeCodeRateLimits",
					error: errorMessage,
				})
			}
			break
		}

		case "requestOpenAiCodexRateLimits": {
			try {
				const { openAiCodexOAuthManager } = await import("../../integrations/openai-codex/oauth")
				const accessToken = await openAiCodexOAuthManager.getAccessToken()

				if (!accessToken) {
					provider.postMessageToWebview({
						type: "openAiCodexRateLimits",
						error: "Not authenticated with OpenAI Codex",
					})
					break
				}

				const accountId = await openAiCodexOAuthManager.getAccountId()
				const { fetchOpenAiCodexRateLimitInfo } = await import("../../integrations/openai-codex/rate-limits")
				const rateLimits = await fetchOpenAiCodexRateLimitInfo(accessToken, { accountId })

				provider.postMessageToWebview({
					type: "openAiCodexRateLimits",
					values: rateLimits,
				})
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Error fetching OpenAI Codex rate limits: ${errorMessage}`)
				provider.postMessageToWebview({
					type: "openAiCodexRateLimits",
					error: errorMessage,
				})
			}
			break
		}

		case "openDebugApiHistory":
		case "openDebugUiHistory": {
			const currentTask = provider.getCurrentTask()
			if (!currentTask) {
				vscode.window.showErrorMessage("No active task to view history for")
				break
			}

			try {
				const { getTaskDirectoryPath } = await import("../../utils/storage")
				const globalStoragePath = provider.contextProxy.globalStorageUri.fsPath
				const taskDirPath = await getTaskDirectoryPath(globalStoragePath, currentTask.taskId)

				const fileName =
					message.type === "openDebugApiHistory" ? "api_conversation_history.json" : "ui_messages.json"
				const sourceFilePath = path.join(taskDirPath, fileName)

				// Check if file exists
				if (!(await fileExistsAtPath(sourceFilePath))) {
					vscode.window.showErrorMessage(`File not found: ${fileName}`)
					break
				}

				// Read the source file
				const content = await fs.readFile(sourceFilePath, "utf8")
				let jsonContent: unknown

				try {
					jsonContent = JSON.parse(content)
				} catch {
					vscode.window.showErrorMessage(`Failed to parse ${fileName}`)
					break
				}

				// Prettify the JSON
				const prettifiedContent = JSON.stringify(jsonContent, null, 2)

				// Create a temporary file
				const tmpDir = os.tmpdir()
				const timestamp = Date.now()
				const tempFileName = `roo-debug-${message.type === "openDebugApiHistory" ? "api" : "ui"}-${currentTask.taskId.slice(0, 8)}-${timestamp}.json`
				const tempFilePath = path.join(tmpDir, tempFileName)

				await fs.writeFile(tempFilePath, prettifiedContent, "utf8")

				// Open the temp file in VS Code
				const doc = await vscode.workspace.openTextDocument(tempFilePath)
				await vscode.window.showTextDocument(doc, { preview: true })
			} catch (error) {
				const errorMessage = error instanceof Error ? error.message : String(error)
				provider.log(`Error opening debug history: ${errorMessage}`)
				vscode.window.showErrorMessage(`Failed to open debug history: ${errorMessage}`)
			}
			break
		}

		// kilocode_change start - Device Auth handlers
		case "startDeviceAuth":
		case "cancelDeviceAuth":
		case "deviceAuthCompleteWithProfile": {
			await deviceAuthMessageHandler(provider, message)
			break
		}
		// kilocode_change end
		case "downloadErrorDiagnostics": {
			const currentTask = provider.getCurrentTask()
			if (!currentTask) {
				vscode.window.showErrorMessage("No active task to generate diagnostics for")
				break
			}

			await generateErrorDiagnostics({
				taskId: currentTask.taskId,
				globalStoragePath: provider.contextProxy.globalStorageUri.fsPath,
				values: message.values,
				log: (msg) => provider.log(msg),
			})
			break
		}

		// kilocode_change start: Review mode scope selection
		case "reviewScopeSelected": {
			const scope = message.reviewScope
			if (scope === "uncommitted" || scope === "branch") {
				await provider.handleReviewScopeSelected(scope)
			}
			break
		}
		// kilocode_change end

		default: {
			// console.log(`Unhandled message type: ${message.type}`)
			//
			// Currently unhandled:
			//
			// "currentApiConfigName" |
			// "codebaseIndexEnabled" |
			// "enhancedPrompt" |
			// "systemPrompt" |
			// "exportModeResult" |
			// "importModeResult" |
			// "checkRulesDirectoryResult" |
			// "browserConnectionResult" |
			// "vsCodeSetting" |
			// "indexingStatusUpdate" |
			// "indexCleared" |
			// "marketplaceInstallResult" |
			// "shareTaskSuccess" |
			// "draggedImages" |
			// "setApiConfigPassword" |
			// "setopenAiCustomModelInfo" |
			// "marketplaceButtonClicked" |
			// "cancelMarketplaceInstall" |
			// "imageGenerationSettings"
			break
		}
	}
}
