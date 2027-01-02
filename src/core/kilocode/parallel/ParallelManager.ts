/**
 * ParallelManager - orchestrates parallel subagent sessions (kilocode_change - new file)
 *
 * Subagents are real in-process Task instances so they keep the full chat UI
 * semantics of the main task: integrated terminals, checkpoints, and the same
 * message rendering. Their webview messages are routed here instead of the
 * main chat stream, and are re-broadcast to the webview as parallel session
 * messages that the left rail and right slide-over panel render.
 */

import { randomUUID } from "crypto"
import * as path from "path"
import * as vscode from "vscode"
import type {
	ClineMessage,
	ParallelConversation,
	ParallelFolder,
	ParallelSession,
	ParallelWorkspace,
} from "@roo-code/types"

import type { ClineProvider } from "../../webview/ClineProvider"
import { Task } from "../../task/Task"
import { WorkspaceRegistry } from "./WorkspaceRegistry"
import { MementoParallelStateStore, type ParallelStateStorage } from "./ParallelStateStore"
import { collectWorkspaceOccupants, type WorkspaceOccupant } from "./workspaceOccupancy"
import {
	fallbackSubagentResult,
	persistSubagentResult,
	SubagentResultInboxError,
	type SubagentInboxStatus,
} from "./subagentResultInbox"

export interface SubagentSpec {
	label: string
	task: string
	workspaceName?: string
	workspacePath?: string
	branch?: string
	/** Native/XML parent tool_use id so resume can pair the inbox with the original call. */
	toolCallId?: string
	/** kilocode_change: true when dispatched with needs_workspace:false — the
	 * subagent shares the parent workspace read-only and never occupies it. */
	sharedWorkspace?: boolean
	/** Mode slug for the subagent; undefined inherits the parent's mode. */
	mode?: string
	/** Resolved provider configuration for the subagent; undefined inherits the parent's. */
	apiConfiguration?: unknown
	/** Provider profile name the apiConfiguration was resolved from; used to seed
	 * the child's sticky profile identity so async global-state backfill cannot
	 * silently overwrite a dispatch-time provider override. */
	providerProfileName?: string
	/** Human-readable parent identity injected into the subagent's system context. */
	parentIdentity?: string
}

export interface SubagentContext {
	sessionId: string
	depth: number
	manager: ParallelManager
	/** Mode override for this subagent; undefined inherits the parent's mode. */
	mode?: string
}

interface SessionState {
	info: ParallelSession
	messages: ClineMessage[]
	task?: Task
	// kilocode_change start: subagent lifecycle continuity across rehydration.
	// The exact subagent descriptor handed to Task.create at spawn time
	// (sessionId already re-keyed to the child's taskId). createTaskWithHistoryItem
	// reads it back so a resumed/continued subagent conversation rebuilds its Task
	// WITH the subagent flag (isChildAgent) — without it the parent-owned
	// EXTRA/task completion gate locked the child's attempt_completion and the
	// child lost subagent semantics entirely.
	subagentMeta?: Task["subagent"]
	// Resolves the raced `done` promise when cancel()'s watchdog force-settles a
	// subagent whose runPromise never settles after abortTask() (defect: parent
	// stuck without Continue/Cancel buttons waiting on allSettled forever).
	forceSettle?: () => void
	// kilocode_change: set when the watchdog has already force-settled this
	// session; the late-arriving runPromise settlement chain reads it to skip
	// overwriting the force-settled cancelled status or evicting a Task that
	// markSessionRunning re-bound for an explicit user Continue (DEFECT S r2).
	forceSettled?: boolean
	/** Native/XML parent tool_use id captured at spawn for resume pairing. */
	toolCallId?: string
	/** Full settlement chain exposed so a resumed parent can wait without cancelling. */
	done?: Promise<void>
	parentStoragePath?: string
	liveParentResultPushed?: boolean
	parentInstanceId?: string
	/** Recoverable inbox write failure; never silent, never mutates child status. */
	inboxPersistError?: string
	// kilocode_change end
	// kilocode_change end
}

export type { SessionState as ParallelSessionState }

export const MAX_PARALLEL_SUBAGENTS = 5
// kilocode_change: subagent nesting is intentionally UNBOUNDED — any depth
// may dispatch further subagents, so no MAX_SUBAGENT_DEPTH is enforced here.

const FOLDERS_STORAGE_KEY = "parallelFolders"
const CONVERSATIONS_STORAGE_KEY = "parallelConversations"
const ACTIVE_CONVERSATION_STORAGE_KEY = "parallelActiveConversationId"
const ARCHIVED_FOLDERS_STORAGE_KEY = "parallelArchivedFolders"
const LAST_VIEWED_AT_MIGRATED_KEY = "parallelLastViewedAtMigrated"

/** Direct-child glob under `.kilocode/worktrees`; never a slash-containing recursive glob. */
export const WORKTREE_WATCH_GLOB = "*"

/**
 * Watch bases for parallel worktree discovery. Archived roots are omitted so
 * stale folders such as `vscode/` do not keep a recursive inotify tree alive.
 */
export function worktreeWatchTargets(
	folders: ParallelFolder[],
	archivedFolders?: Set<string>,
): Array<{ folderPath: string; watchBase: string; pattern: string }> {
	return folders
		.filter((folder) => !folder.archivedAt && !archivedFolders?.has(folder.path))
		.map((folder) => ({
			folderPath: folder.path,
			watchBase: path.join(folder.path, ".kilocode", "worktrees"),
			pattern: WORKTREE_WATCH_GLOB,
		}))
}

export class ParallelManager {
	private sessions: Map<string, SessionState> = new Map()
	/** Internal `sa-` spawn keys → public child.taskId after re-key. */
	private sessionAliases = new Map<string, string>()
	private waitingParentTaskIds = new Set<string>()
	private mainFolders: ParallelFolder[] | undefined
	private conversations: ParallelConversation[] | undefined
	private activeConversationId: string | undefined
	/** Shared cross-window store; wraps globalState when no file store is provided (tests). */
	private readonly stateStore: ParallelStateStorage

	get focusedConversationId(): string | undefined {
		return this.activeConversationId
	}
	private archivedFolders: Set<string> | undefined
	private workspacesHydrated = false
	private worktreeWatchers = new Map<string, vscode.Disposable>()
	private worktreeRefreshTimer: ReturnType<typeof setTimeout> | undefined
	// kilocode_change start: broadcast coalescing state (memory/CPU).
	private broadcastInFlight: Promise<void> | undefined
	private broadcastTrailingRequested = false
	private broadcastTrailingRun: Promise<void> | undefined
	// kilocode_change end

	constructor(
		private readonly provider: ClineProvider,
		private readonly registry: WorkspaceRegistry,
		stateStore?: ParallelStateStorage,
	) {
		this.stateStore = stateStore ?? new MementoParallelStateStore(this.provider.context.globalState)
	}

	getSession(sessionId: string): SessionState | undefined {
		// kilocode_change: accept either the public session key (child.taskId,
		// used by conversations / focusTask / jumpToSession) or the internal
		// `sa-` key so older callers keep working.
		const aliased = this.sessionAliases.get(sessionId)
		if (aliased) {
			return this.sessions.get(aliased) ?? this.findByTaskId(aliased)
		}
		return this.sessions.get(sessionId) ?? this.findByTaskId(sessionId)
	}

	/**
	 * Deliver text through the selected child Task's continuation transaction.
	 * Writing only a user_feedback row makes the prompt visible but never starts
	 * the child's inference loop.
	 */
	async sendUserMessage(sessionId: string, text: string): Promise<boolean> {
		const state = this.getSession(sessionId)
		const trimmed = text.trim()
		if (!state?.task || state.info.status !== "running" || !trimmed) {
			return false
		}
		const task = state.task
		await task.continueTaskFromUserMessage(trimmed, [], { kind: "continuation" })
		this.markSessionRunning(state.info.sessionId, task)
		return true
	}

	/**
	 * After a host restart the in-memory session map is empty. Rebuild a
	 * lightweight session from persisted history so a continued child still
	 * has isChildAgent / inbox routing without respawning work.
	 *
	 * Identity restore is not inference. Marking the rebuilt session "running"
	 * made occupantsOf treat an idle reopen as a live writer, which blocked
	 * the second click into that conversation. Stay completed until the user
	 * actually continues (markSessionRunning).
	 */
	restoreSessionFromHistory(input: {
		taskId: string
		parentTaskId: string
		label?: string
		workspacePath?: string
		/** Sticky profile to seed so a nameless history child does not adopt
		 * the globally active (previous-conversation) provider on resume. */
		providerProfileName?: string
	}): Task["subagent"] | undefined {
		const existing = this.getSession(input.taskId)
		if (existing?.subagentMeta) {
			existing.subagentMeta.manager ??= this
			if (input.providerProfileName && !existing.subagentMeta.providerProfileName) {
				existing.subagentMeta.providerProfileName = input.providerProfileName
			}
			return existing.subagentMeta
		}
		const conversation = this.conversationForSession(input.taskId)
		const now = Date.now()
		const info: ParallelSession = {
			sessionId: input.taskId,
			taskId: input.taskId,
			parentTaskId: input.parentTaskId,
			label: input.label ?? conversation?.title ?? input.taskId,
			task: input.label ?? conversation?.title ?? input.taskId,
			status: "completed",
			workspacePath: input.workspacePath ?? conversation?.workspacePath,
			startedAt: conversation?.createdAt ?? now,
			endedAt: conversation?.lastActiveAt ?? now,
		}
		const subagentMeta: Task["subagent"] = {
			sessionId: input.taskId,
			depth: 1,
			manager: this,
			providerProfileName: input.providerProfileName,
		}
		this.sessions.set(input.taskId, {
			info,
			messages: [],
			subagentMeta,
			parentStoragePath: this.provider.context?.globalStorageUri?.fsPath,
		})
		return subagentMeta
	}

	private findByTaskId(taskId: string): SessionState | undefined {
		for (const state of this.sessions.values()) {
			if (state.task?.taskId === taskId || state.info.taskId === taskId || state.info.sessionId === taskId) {
				return state
			}
		}
		return undefined
	}

	sessionsForParent(parentTaskId: string): SessionState[] {
		return [...this.sessions.values()].filter((s) => s.info.parentTaskId === parentTaskId)
	}

	listRunning(): SessionState[] {
		return [...this.sessions.values()].filter((s) => s.info.status === "running")
	}

	private sessionHasOpenAsk(state: SessionState): boolean {
		const messages = state.task?.clineMessages ?? state.messages ?? []
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i]
			if (msg?.type !== "ask") {
				continue
			}
			return msg.isAnswered !== true
		}
		return false
	}

	private parentIdForNode(nodeId: string): string | undefined {
		const state = this.getSession(nodeId)
		if (state?.info.parentTaskId) {
			return state.info.parentTaskId
		}
		return this.conversationForSession(nodeId)?.parentTaskId
	}

	/** True when `nodeId` is `rootTaskId` or a descendant via parentTaskId. */
	sessionIsUnderTask(nodeId: string | undefined, rootTaskId: string): boolean {
		if (!nodeId || !rootTaskId) {
			return false
		}
		const seen = new Set<string>()
		let current: string | undefined = nodeId
		while (current && !seen.has(current)) {
			if (current === rootTaskId) {
				return true
			}
			seen.add(current)
			current = this.parentIdForNode(current)
		}
		return false
	}

	/**
	 * Direct and nested live children of a parent task (running or open ask).
	 * Ancestry walks sessions AND conversation.parentTaskId so a completed
	 * middle node cannot hide a live grandchild. A conversation row without a
	 * live session is NOT live — treating those as live left the parent
	 * stuck after every child finished, and kept the rail spinner spinning.
	 */
	runningDescendantSessionIds(rootTaskId: string): string[] {
		if (!rootTaskId) {
			return []
		}
		const ids: string[] = []
		const seen = new Set<string>()
		for (const state of this.sessions.values()) {
			const childId = state.info.sessionId || state.info.taskId
			if (!childId || seen.has(childId) || childId === rootTaskId) {
				continue
			}
			if (!this.sessionIsUnderTask(state.info.parentTaskId, rootTaskId)) {
				continue
			}
			const live = state.info.status === "running" || this.sessionHasOpenAsk(state)
			if (!live) {
				continue
			}
			seen.add(childId)
			ids.push(childId)
		}
		return ids
	}

	firstRunningDescendantSessionId(rootTaskId: string): string | undefined {
		return this.runningDescendantSessionIds(rootTaskId)[0]
	}

	/** True when the rail is already on a *live* descendant of `rootTaskId`. */
	isFocusOnDescendantOf(rootTaskId: string): boolean {
		if (!rootTaskId) {
			return false
		}
		const focusedId = this.activeConversationId
		if (!focusedId) {
			return false
		}
		const conversation = this.getConversationById(focusedId) ?? this.conversationForSession(focusedId)
		const sessionId = conversation?.sessionId ?? focusedId
		if (!sessionId || sessionId === rootTaskId) {
			return false
		}
		const state = this.getSession(sessionId)
		const parentId = state?.info.parentTaskId
		const under = this.sessionIsUnderTask(sessionId, rootTaskId) || this.sessionIsUnderTask(parentId, rootTaskId)
		if (!under || !state) {
			return false
		}
		return state.info.status === "running" || this.sessionHasOpenAsk(state)
	}

	/** Spawns a subagent Task; resolves when the subagent fully settles. */
	spawn(
		parentTask: Task,
		spec: SubagentSpec,
	): {
		sessionId: string
		done: Promise<void>
		/** Resolves after the child is on clineStack and the rail conversation exists. */
		ready: Promise<void>
	} {
		const sessionId = `sa-${Date.now().toString(36)}-${randomUUID().slice(0, 6)}`
		const workspacePath = spec.workspacePath ?? parentTask.cwd
		const info: ParallelSession = {
			sessionId,
			taskId: sessionId,
			parentTaskId: parentTask.taskId,
			label: spec.label,
			task: spec.task,
			status: "running",
			workspaceName: spec.workspaceName,
			workspacePath,
			branch: spec.branch,
			sharedWorkspace: spec.sharedWorkspace === true,
			startedAt: Date.now(),
		}
		const state: SessionState = {
			info,
			messages: [],
			toolCallId: spec.toolCallId,
			parentStoragePath: parentTask.taskGlobalStoragePath,
			parentInstanceId: parentTask.instanceId,
		}
		// kilocode_change: temporarily registered under the internal `sa-` key —
		// Task.create() needs a sessionId before the child's taskId exists.
		// The synchronous block after create() re-keys everything to
		// child.taskId (the single public key used by conversations, the rail,
		// focusTask, and the message sink) before any message can flow.
		this.sessions.set(sessionId, state)

		const provider = this.provider

		// kilocode_change start: subagents may override mode / provider config.
		// Unspecified fields inherit the parent's values. The mode is applied via
		// the subagent override before the child's initializeTaskMode reads state.
		const childApiConfig =
			(spec.apiConfiguration as typeof parentTask.apiConfiguration | undefined) ?? parentTask.apiConfiguration
		const depth = (parentTask.subagent?.depth ?? 0) + 1
		// kilocode_change start: mode inheritance — a subagent with NO explicit
		// mode override used to fall back to the GLOBAL state.mode in
		// initializeTaskMode, so conversations leaked whichever mode another
		// conversation last selected (breaks per-conversation mode
		// independence). Seed the subagent override with the PARENT TASK's
		// locked mode so children inherit the dispatcher's mode, not the
		// global one. The parent's mode getter throws before initialization;
		// resolve defensively.
		let inheritedMode = spec.mode
		if (!inheritedMode) {
			try {
				inheritedMode = parentTask.taskMode
			} catch {
				inheritedMode = undefined
			}
		}
		// kilocode_change end
		// Human-readable parent identity for the child's system prompt banner:
		// the parent's mode, provider profile, and model. The child prompt shows
		// its own identity plus this lineage so nested agents know their chain.
		const parentIdentity = [
			`mode=${parentTask.taskMode}`,
			`provider=${parentTask.taskApiConfigName ?? "default"}`,
			`model=${parentTask.api?.getModel?.().id ?? "unknown"}`,
		].join(" ")
		const [child, runPromise] = Task.create({
			context: this.provider.context, // kilocode_change: Task.context is private
			provider,
			apiConfiguration: childApiConfig,
			task: spec.task,
			workspacePath,
			// kilocode_change start: DEFECT W — persist lineage ids into taskHistory
			// so subagent conversations nest under their parent in History. Plain
			// string overrides (NOT the parentTask Task reference) keep new_task
			// delegation semantics off; dispatch results still return through the
			// polling loop / settlement chain.
			parentTaskIdOverride: parentTask.taskId,
			rootTaskIdOverride: parentTask.rootTaskId ?? parentTask.taskId,
			// kilocode_change end
			enableDiff: parentTask.diffEnabled,
			enableCheckpoints: parentTask.enableCheckpoints,
			checkpointTimeout: parentTask.checkpointTimeout,
			subagent: {
				sessionId,
				depth,
				manager: this,
				mode: inheritedMode,
				parentIdentity,
				// kilocode_change: seed the child's sticky identity with the
				// dispatch-time override so async global-state backfill
				// (initializeTaskApiConfigName) cannot clobber it with the
				// parent conversation's profile name/model. When the spec has
				// NO explicit provider_profile, seed with the PARENT TASK's
				// sticky profile name instead of leaving it undefined — the
				// global currentApiConfigName may point at a *sibling*
				// subagent's provider override (e.g. after auto-jump focus
				// switches to a sibling running AIHUBMIX-VL), which previously
				// produced a mixed banner (sibling profile + parent model).
				providerProfileName: spec.providerProfileName ?? parentTask.taskApiConfigName,
			},
			startTask: true,
		})
		// kilocode_change end
		state.task = child
		state.info.taskId = child.taskId
		let stacked = Promise.resolve()
		if (typeof this.provider.addBackgroundClineToStack === "function") {
			// kilocode_change: auto-jump used to fire while this insert was still
			// in flight. focusTask then missed the child, history was not
			// persisted yet, and the chat painted an empty conversation.
			stacked = this.provider.addBackgroundClineToStack(child).catch((error) => {
				const detail = error instanceof Error ? error.message : String(error)
				console.error(`[ParallelManager] failed to stack subagent ${child.taskId}:`, detail)
			})
		}
		this.attachSubagentConversation(parentTask, spec, child.taskId, workspacePath)
		const registered = this.registerSubagentConversation(parentTask, spec, child.taskId, workspacePath)
		// kilocode_change start: normalize EVERYTHING under the child's real
		// taskId — the single public key. Previously info.sessionId kept the
		// internal `sa-` key while conversations/focusTask were keyed by
		// child.taskId, so every taskId-keyed lookup silently failed (no
		// auto-jump, rail click missed, message store mismatch) and the rail's
		// parallelSessionMessages[sa-…] store never matched the focused view.
		state.info.sessionId = child.taskId
		this.sessions.delete(sessionId)
		this.sessions.set(child.taskId, state)
		this.sessionAliases.set(sessionId, child.taskId)
		// The child Task routes sink messages through subagent.sessionId —
		// rewrite it in place (same object reference) so recordMessage*
		// resolves under the public key without a map alias.
		if (child.subagent) {
			child.subagent.sessionId = child.taskId
		}
		// kilocode_change end

		// kilocode_change start: keep the exact subagent descriptor so a
		// rehydrated (continued) subagent conversation can rebuild its Task with
		// the subagent flag intact (isChildAgent keeps the EXTRA/task gate off
		// the child and keeps subagent semantics after resume).
		state.subagentMeta = child.subagent
		// kilocode_change end

		// kilocode_change start: parent interrupt must NOT cancel children.
		// Host-side abort used to bind TaskAborted → cancel(child), so resume
		// only saw interrupted placeholders and an empty inbox. Children now
		// keep running, persist their final inbox entry, and the parent
		// resume path waits on `state.done` before injecting that result.
		// kilocode_change end

		// kilocode_change start: raced done promise — cancel()'s watchdog can
		// force-settle a subagent whose runPromise never settles after abort.
		// Once the real settlement chain settles first, the resolver becomes a
		// no-op. `done` awaits the FULL settlement chain (status writeback +
		// stack eviction + workspace release), so awaiting done guarantees the
		// child is fully cleaned up — not merely that runPromise resolved.
		let settleDone: () => void
		// kilocode_change start: settled guard (DEFECT S round 2, 9.2.7).
		// cancel()'s force-settle watchdog flips status to cancelled and
		// resolves `done` so the parent's allSettled cannot hang. When the real
		// runPromise settles LATER, its handlers used to overwrite the
		// force-settled cancelled status back to completed, and evicted a Task
		// instance that markSessionRunning had re-bound for an explicit user
		// Continue (killing the live conversation = ghost reborn). Guard both.
		const clearParentAwaitingChild = async () => {
			const provider = this.provider as ClineProvider & {
				clearAwaitingChild?: (parentTaskId: string, childTaskId: string) => Promise<boolean>
			}
			await provider.clearAwaitingChild?.(parentTask.taskId, child.taskId)
		}
		const settlementChain = runPromise
			.then(async () => {
				if (state.task !== child) return
				if (!state.forceSettled) {
					state.info.status = "completed"
					state.info.result = this.extractResult(state)
					void this.markConversationCompleted(child.taskId)
				}
				await this.persistSessionInbox(state, parentTask)
			})
			.catch(async (error) => {
				if (state.task !== child) return
				if (!state.forceSettled) {
					state.info.status = child.abort ? "cancelled" : "error"
					state.info.error = error instanceof Error ? error.message : String(error)
					state.info.result = this.extractResult(state)
				}
				await this.persistSessionInbox(state, parentTask)
			})
			.finally(async () => {
				if (state.task === child && !state.forceSettled) {
					state.info.endedAt = Date.now()
				}
				// kilocode_change start: ghost resurrection fix — a settled
				// subagent must leave clineStack immediately. Previously nothing
				// ever removed background subagent instances, so after the
				// parent finished, leftover subagent instances became the
				// "current task" (ghost conversations that reappeared after
				// manual close and confused message routing).
				// Evict the ORIGINAL child instance only: a session re-bound to
				// a rehydrated Task (explicit user Continue via
				// markSessionRunning) must not lose its live instance to this
				// stale settlement chain.
				if (state.task === child) {
					const provider = this.provider as ClineProvider & {
						removeBackgroundClineFromStack?: (taskId: string) => boolean
					}
					try {
						provider.removeBackgroundClineFromStack?.(child.taskId)
					} catch {
						// stack hygiene is best-effort; never fail settlement
					}
					// kilocode_change start: memory optimization — the settled
					// child's message sink is complete (extractResult already ran
					// above and the child Task persisted its own history to disk).
					// Drop the accumulated per-session message array so a long
					// dispatch batch doesn't pin every subagent transcript in the
					// extension host. recordMessage* guards keep late messages
					// from re-accumulating after settlement. state.task is
					// intentionally KEPT: cancel()'s settled-zombie eviction and
					// findByTaskId routing depend on it, and the Task instance
					// itself released its histories in abortTask/dispose.
					state.messages.length = 0
					// kilocode_change end
				}
				await clearParentAwaitingChild()
				// kilocode_change end
				// A watchdog result is not proof that writes stopped. Only the real
				// run settlement releases claims, and never for a resumed Task instance.
				if (state.task === child) {
					try {
						if (spec.workspaceName) {
							await this.registry.release(
								spec.workspaceName,
								"available",
								`dispatch:${parentTask.taskId}`,
								() => state.task === child,
							)
						}
						if (state.task === child) {
							// workspace_create / relocation may have claimed additional trees.
							await this.registry.releaseOwnedBy(`task:${child.taskId}`, () => state.task === child)
						}
					} catch (error) {
						const detail = error instanceof Error ? error.message : String(error)
						console.error(`[ParallelManager] workspace release failed for ${child.taskId}:`, error)
						state.info.error = [state.info.error, `Workspace release failed: ${detail}`]
							.filter(Boolean)
							.join("; ")
					}
				}
				void this.broadcast()
			})

		const done = new Promise<void>((resolve) => {
			settleDone = resolve
			void settlementChain.then(() => resolve()).catch(() => resolve())
		})
		state.forceSettle = () => settleDone()
		state.done = done

		void registered.finally(() => {
			void this.broadcast()
		})
		// kilocode_change: expose the child's real taskId as the public session
		// id — conversations, focusTask, and jumpToSession are all keyed by
		// child.taskId, while the internal `sa-` key stays for message routing.
		// getSession() resolves both, so no duplicate map entries are needed.
		// First auto-jump must wait until the child is on clineStack AND the
		// rail conversation exists; otherwise jumpToSession no-ops and the
		// parent never leaves its own row.
		const ready = Promise.all([stacked, registered]).then(() => undefined)
		return { sessionId: child.taskId, done, ready }
	}

	private async persistSessionInbox(state: SessionState, parentTask?: Task): Promise<void> {
		const globalStoragePath = parentTask?.taskGlobalStoragePath || state.parentStoragePath
		const parentTaskId = parentTask?.taskId || state.info.parentTaskId
		if (!globalStoragePath || !parentTaskId) {
			const message = `Cannot persist subagent result inbox: parent storage path missing for ${state.info.sessionId}`
			console.error("[ParallelManager]", message)
			state.inboxPersistError = message
			return
		}
		const status = (state.info.status ?? "error") as SubagentInboxStatus
		const inboxStatus: SubagentInboxStatus =
			status === "completed" || status === "cancelled" || status === "error" ? status : "error"
		try {
			await persistSubagentResult({
				globalStoragePath,
				parentTaskId,
				parentInstanceId: parentTask?.instanceId ?? state.parentInstanceId,
				childSessionId: state.info.sessionId,
				childTaskId: state.task?.taskId ?? state.info.taskId,
				label: state.info.label,
				status: inboxStatus,
				result: state.info.result,
				error: state.info.error,
				workspaceName: state.info.workspaceName,
				branch: state.info.branch,
				toolCallId: state.toolCallId,
			})
			await this.pushCompletedResultToLiveParent(state, parentTask, parentTaskId)
		} catch (error) {
			const message =
				error instanceof SubagentResultInboxError
					? error.message
					: error instanceof Error
						? error.message
						: String(error)
			console.error(
				`[ParallelManager] failed to persist subagent result inbox for ${state.info.sessionId}:`,
				error,
			)
			state.inboxPersistError = message
		}
	}

	public async notifyLiveParentOfChildSettlement(
		childTaskId: string,
		parentTaskId: string,
		result: string,
	): Promise<void> {
		const state = this.getSession(childTaskId)
		if (!state) {
			return
		}
		state.info.status = "completed"
		state.info.result = result
		await this.pushCompletedResultToLiveParent(state, undefined, parentTaskId)
	}

	private async pushCompletedResultToLiveParent(
		state: SessionState,
		parentTask: Task | undefined,
		parentTaskId: string,
	): Promise<void> {
		const provider = this.provider as ClineProvider | undefined
		if (!provider || state.liveParentResultPushed) {
			return
		}
		// A still-running descendant (grandchild) must keep the rail. Focusing
		// the parent here races auto-jump and paints the outer chat too early.
		// Also skip while this parent is blocked on dispatch_subagents: the
		// grandchild is not yet marked running, and focusing the outer parent
		// flashes the rail off the nested dispatcher.
		const runningDescendants = this.runningDescendantSessionIds(parentTaskId)
		if (
			runningDescendants.length === 0 &&
			!this.isFocusOnDescendantOf(parentTaskId) &&
			!this.isWaitingForChildren(parentTaskId)
		) {
			try {
				await provider.focusTask(parentTaskId)
			} catch (error) {
				console.error(
					`[ParallelManager] failed to focus parent ${parentTaskId} after child ${state.info.sessionId} settled:`,
					error,
				)
			}
		}
		const current = provider.getCurrentTask?.()
		const liveParent = parentTask ?? (current?.taskId === parentTaskId ? current : undefined)
		const summary = (state.info.result ?? "").trim()
		if (!liveParent || typeof liveParent.say !== "function" || !summary) {
			return
		}
		const alreadyShown = (liveParent.clineMessages ?? []).some(
			(msg) =>
				msg.type === "say" &&
				msg.say === "subtask_result" &&
				typeof msg.text === "string" &&
				msg.text.includes(summary.slice(0, 80)),
		)
		if (!alreadyShown) {
			await liveParent.say("subtask_result", summary)
		}
		state.liveParentResultPushed = true
	}

	private extractResult(state: SessionState): string {
		const fromSink = this.extractTextFromMessages(state.messages)
		if (fromSink) {
			return fromSink
		}
		const fromChild = this.extractTextFromMessages(state.task?.clineMessages ?? [])
		if (fromChild) {
			return fromChild
		}
		return fallbackSubagentResult({
			label: state.info.label ?? state.info.sessionId,
			status: state.info.status ?? "completed",
			workspaceName: state.info.workspaceName,
			error: state.info.error,
		})
	}

	private extractTextFromMessages(messages: ClineMessage[]): string | undefined {
		const completion = [...messages]
			.reverse()
			.find((m) => m.type === "say" && m.say === "completion_result" && m.partial !== true && m.text?.trim())
		if (completion?.text?.trim()) {
			return completion.text
		}
		const lastText = [...messages]
			.reverse()
			.find(
				(m) =>
					m.type === "say" &&
					(m.say === "text" || m.say === "subtask_result") &&
					m.partial !== true &&
					!!m.text?.trim(),
			)
		return lastText?.text ? lastText.text.slice(-8000) : undefined
	}

	recordMessageCreated(sessionId: string, message: ClineMessage): void {
		// kilocode_change: resolve via getSession (accepts both the public
		// child.taskId key and the internal `sa-` key) and ALWAYS broadcast
		// under the public key so the webview's parallelSessionMessages store
		// matches the rail rows (session.sessionId === child.taskId).
		const state = this.getSession(sessionId)
		if (!state) {
			return
		}
		// kilocode_change start: memory optimization — a settled session's
		// message sink was released at settlement (result extracted, history
		// persisted by the child Task). Late callbacks from the disposed child
		// must not re-accumulate its transcript in the extension host. An
		// explicit user Continue rebinds the session via markSessionRunning
		// (status back to "running"), which reopens accumulation for the new
		// Task instance.
		if (state.info.status !== "running") {
			return
		}
		// kilocode_change end
		state.messages.push(message)
		void this.provider
			.postMessageToWebview({
				type: "parallelSessionMessage",
				parallelSessionId: state.info.sessionId,
				clineMessage: message,
			})
			.catch(() => undefined)
	}

	recordMessageUpdated(sessionId: string, message: ClineMessage): void {
		const state = this.getSession(sessionId)
		if (!state) {
			return
		}
		// kilocode_change start: memory optimization — same settled-session
		// guard as recordMessageCreated (see above).
		if (state.info.status !== "running") {
			return
		}
		// kilocode_change end
		const index = state.messages.findIndex((m) => m.ts === message.ts)
		if (index === -1) {
			state.messages.push(message)
		} else {
			state.messages[index] = message
		}
		void this.provider
			.postMessageToWebview({
				type: "parallelSessionMessageUpdated",
				parallelSessionId: state.info.sessionId,
				clineMessage: message,
			})
			.catch(() => undefined)
	}

	// kilocode_change start: stop a subagent from its detail panel (ghost fix).
	// Old behavior: only `status === "running"` sessions could be stopped, and
	// even then the aborted child Task stayed in clineStack forever (nothing
	// removed background subagents), so a manually-closed subagent conversation
	// resurrected as the "current task" the moment the parent finished — the
	// panel stop button appeared to do nothing and the ghost never died.
	// New behavior:
	//  1. running -> abort the task (abortTask) and let spawn()'s settled
	//     handler remove it from the stack (removeBackgroundClineFromStack).
	//  2. already settled (completed/cancelled/error) but still holding a Task
	//     instance (legacy zombies) -> remove it from the stack right here and
	//     drop the session entry so the rail stops listing it as a live agent.
	cancel(sessionId: string): boolean {
		const state = this.getSession(sessionId)
		if (!state) {
			return false
		}
		if (state.info.status === "running" && state.task) {
			void state.task.abortTask(true)
			// kilocode_change start: settle watchdog. abortTask() does not
			// guarantee the child's runPromise settles (e.g. a provider call
			// stuck mid-stream leaves the recursively-running task pending
			// forever). The parent's dispatch_subagents waits on allSettled, so
			// one hung child left the parent without Continue/Cancel buttons
			// indefinitely. Force-settle after a grace period; the raced done
			// promise makes the real settlement a no-op when it arrives first.
			const forceSettle = state.forceSettle
			if (forceSettle) {
				setTimeout(() => {
					if (this.getSession(state.info.sessionId)?.info.status === "running") {
						state.info.status = state.task?.abort ? "cancelled" : "error"
						state.info.endedAt = Date.now()
						state.info.result = this.extractResult(state)
						// kilocode_change: latch the force-settled flag so the late
						// runPromise settlement chain cannot overwrite this status
						// or evict a Task re-bound via markSessionRunning (user
						// Continue). Intentionally NEVER cleared: after a user
						// Continue flips the session back to running, the stale
						// original-child settlement must stay inert forever
						// (DEFECT S r2, 9.2.7).
						state.forceSettled = true
						void this.persistSessionInbox(state)
						void (this.provider as ClineProvider).clearAwaitingChild?.(
							state.info.parentTaskId ?? "",
							state.task?.taskId ?? "",
						)
						forceSettle()
						void this.broadcast()
					}
				}, 3_000).unref?.()
			} // kilocode_change end
			return true
		}
		// Settled zombie: evict it from the provider stack but KEEP the session
		// entry (marked cancelled) so the rail keeps tracking this conversation;
		// a later Continue on that conversation flips it back to running via
		// markSessionRunning.
		if (state.task) {
			const provider = this.provider as ClineProvider & {
				removeBackgroundClineFromStack?: (taskId: string) => boolean
			}
			try {
				provider.removeBackgroundClineFromStack?.(state.task.taskId)
			} catch {
				// best-effort
			}
			state.info.status = "cancelled"
			state.info.endedAt = state.info.endedAt ?? Date.now()
			void (this.provider as ClineProvider).clearAwaitingChild?.(
				state.info.parentTaskId ?? "",
				state.task?.taskId ?? "",
			)
			void this.broadcast()
			return true
		}
		return false
	}

	// kilocode_change start: a continued/rehydrated subagent conversation is
	// running again — flip the tracked session back to running so the folder
	// rail shows the live icon and stop buttons work, and rebind the live Task
	// instance (the rehydrated Task object) for message routing.
	markSessionRunning(sessionId: string, task?: Task): void {
		const state = this.getSession(sessionId)
		if (!state) {
			return
		}
		state.info.status = "running"
		state.info.endedAt = undefined
		if (task) {
			state.task = task
		}
		void this.broadcast()
	}
	// kilocode_change end

	cancelChildrenOf(parentTaskId: string): void {
		for (const state of this.sessions.values()) {
			if (state.info.parentTaskId === parentTaskId && state.info.status === "running" && state.task) {
				// kilocode_change: route through cancel() so each child gets the
				// force-settle watchdog + status writeback + broadcast instead of a
				// bare abortTask (a hung runPromise used to leave the session
				// "running" forever and the parent's allSettled stuck).
				this.cancel(state.info.sessionId)
			}
		}
	}

	// kilocode_change start: parent interrupt leaves children running. Resume
	// waits here so injectUndeliveredSubagentInbox sees durable final results
	// instead of the interrupted placeholder. Already-settled `done` promises
	// resolve immediately; also wait through inbox persist, not just status.
	markWaitingForChildren(parentTaskId: string): void {
		if (!parentTaskId || this.waitingParentTaskIds.has(parentTaskId)) {
			return
		}
		this.waitingParentTaskIds.add(parentTaskId)
		void this.broadcast()
	}

	clearWaitingForChildren(parentTaskId: string): void {
		if (!parentTaskId || !this.waitingParentTaskIds.delete(parentTaskId)) {
			return
		}
		void this.broadcast()
	}

	isWaitingForChildren(parentTaskId: string | undefined): boolean {
		if (!parentTaskId) {
			return false
		}
		if (this.waitingParentTaskIds.has(parentTaskId)) {
			return true
		}
		const conversation = this.conversationForLiveTask(parentTaskId)
		return Boolean(
			conversation &&
				(this.waitingParentTaskIds.has(conversation.id) ||
					(conversation.sessionId ? this.waitingParentTaskIds.has(conversation.sessionId) : false)),
		)
	}

	async waitForChildrenOf(parentTaskId: string): Promise<void> {
		const pending = this.sessionsForParent(parentTaskId)
			.map((state) => state.done)
			.filter((done): done is Promise<void> => !!done)
		if (pending.length === 0) {
			return
		}
		this.waitingParentTaskIds.add(parentTaskId)
		await this.broadcast()
		try {
			await Promise.allSettled(pending)
		} finally {
			this.waitingParentTaskIds.delete(parentTaskId)
			await this.broadcast()
		}
	}
	// kilocode_change end

	/**
	 * Sidebar folders are the user-opened project roots only. Git worktrees
	 * nest under their parent folder as workspaces, not as sibling folders.
	 */
	getCachedFolders(): ParallelFolder[] {
		return this.mainFolders ?? []
	}

	async getFolders(): Promise<ParallelFolder[]> {
		if (this.mainFolders === undefined) {
			try {
				this.mainFolders = (await this.stateStore.read<ParallelFolder[]>(FOLDERS_STORAGE_KEY)) ?? []
			} catch (error) {
				console.error("[ParallelManager] failed to load folders:", error)
				this.mainFolders = []
			}
		}
		await this.loadArchivedFolders()
		const archivedAt = (folderPath: string): number | undefined =>
			this.archivedFolders?.has(folderPath) ? 1 : undefined
		const seen = new Set<string>()
		return (this.mainFolders ?? [])
			.map((folder) => ({
				...folder,
				kind: "main" as const,
				archivedAt: folder.archivedAt ?? archivedAt(folder.path),
			}))
			.filter((folder) => {
				if (seen.has(folder.path)) {
					return false
				}
				seen.add(folder.path)
				return true
			})
	}

	/** Parent folder for a worktree path (`.../.kilocode/worktrees/<name>` -> `...`). */
	inferParentFolder(workspacePath: string): string | undefined {
		const normalized = workspacePath.replace(/[\\/]+$/, "")
		const posix = `${normalized}`.replace(/\\/g, "/")
		const marker = "/.kilocode/worktrees"
		const idx = posix.indexOf(marker)
		if (idx > 0) {
			const parentPosix = posix.slice(0, idx)
			if (normalized.includes("\\")) {
				return parentPosix.replace(/\//g, "\\")
			}
			return parentPosix
		}
		return (this.mainFolders ?? []).find((folder) => folder.path === normalized)?.path
	}

	folderPathForWorkspace(workspace: ParallelWorkspace): string | undefined {
		return workspace.folderPath || this.inferParentFolder(workspace.path)
	}

	folderPathForPath(targetPath: string): string {
		const inferred = this.inferParentFolder(targetPath)
		if (inferred) {
			return inferred
		}
		const match = (this.mainFolders ?? []).find((folder) => folder.path === targetPath)
		return match?.path ?? targetPath
	}

	annotatedWorkspaces(): ParallelWorkspace[] {
		return this.registry.list().map((workspace) => ({
			...workspace,
			folderPath: this.folderPathForWorkspace(workspace) ?? workspace.folderPath,
		}))
	}

	/** Load persisted workspaces and discover on-disk Deeptask worktrees for every folder. */
	async hydrateRegisteredWorkspaces(): Promise<void> {
		if (this.workspacesHydrated) {
			this.watchWorktreeFolders()
			return
		}
		await this.refreshWorkspacesFromDisk()
	}

	/** Re-scan disk so deleted/created worktrees show up in the left rail immediately. */
	async refreshWorkspacesFromDisk(): Promise<void> {
		await this.registry.load()
		const folders = await this.getFolders()
		for (const folder of folders) {
			if (typeof this.provider.getWorkspaceService !== "function") {
				continue
			}
			try {
				await this.provider.getWorkspaceService(folder.path).hydrateFromDisk()
			} catch (error) {
				console.error(`[ParallelManager] failed to hydrate workspaces for ${folder.path}:`, error)
			}
		}
		this.workspacesHydrated = true
		this.watchWorktreeFolders()
	}

	/**
	 * Watch only `.kilocode/worktrees/*` as direct children of that directory.
	 *
	 * A RelativePattern whose glob contains `/` (e.g. `.kilocode/worktrees/*`)
	 * is compiled as a recursive tree watch of `base`. When `base` is a string
	 * repo root, VS Code also skips `files.watcherExclude`, so archived parallel
	 * roots such as `vscode/` and `AgentMCPS` used to pin hundreds of thousands
	 * of inotify watches (node_modules included) and grow the fileWatcher RSS
	 * until the webview went grey.
	 *
	 * Keep the vscode 1.84 three-boolean overload. An options object is treated
	 * as a truthy `ignoreCreateEvents` on that API and would drop worktree
	 * create notifications.
	 */
	private watchWorktreeFolders(): void {
		if (process.env.NODE_ENV === "test" || typeof vscode.workspace?.createFileSystemWatcher !== "function") {
			return
		}
		const targets = worktreeWatchTargets(this.mainFolders ?? [], this.archivedFolders)
		const keep = new Set(targets.map((target) => target.folderPath))
		for (const [folderPath, disposable] of this.worktreeWatchers) {
			if (!keep.has(folderPath)) {
				disposable.dispose()
				this.worktreeWatchers.delete(folderPath)
			}
		}
		for (const target of targets) {
			if (this.worktreeWatchers.has(target.folderPath)) {
				continue
			}
			try {
				const pattern = new vscode.RelativePattern(vscode.Uri.file(target.watchBase), target.pattern)
				const watcher = vscode.workspace.createFileSystemWatcher(pattern, false, true, false)
				const refresh = () => this.queueWorktreeRefresh()
				watcher.onDidCreate(refresh)
				watcher.onDidDelete(refresh)
				this.worktreeWatchers.set(target.folderPath, watcher)
			} catch (error) {
				console.error(`[ParallelManager] failed to watch worktrees for ${target.folderPath}:`, error)
			}
		}
	}

	private queueWorktreeRefresh(): void {
		if (this.worktreeRefreshTimer) {
			clearTimeout(this.worktreeRefreshTimer)
		}
		this.worktreeRefreshTimer = setTimeout(() => {
			this.worktreeRefreshTimer = undefined
			void this.refreshWorkspacesFromDisk()
				.then(() => this.broadcast())
				.catch((error) => console.error("[ParallelManager] worktree refresh failed:", error))
		}, 50)
	}

	private async loadArchivedFolders(): Promise<void> {
		if (this.archivedFolders === undefined) {
			try {
				const list = (await this.stateStore.read<string[]>(ARCHIVED_FOLDERS_STORAGE_KEY)) ?? []
				this.archivedFolders = new Set(list)
			} catch (error) {
				console.error("[ParallelManager] failed to load archived folders:", error)
				this.archivedFolders = new Set()
			}
		}
	}

	/** Archives a folder (hidden in the sidebar until unarchived). */
	async setFolderArchived(path: string, archived: boolean): Promise<void> {
		await this.loadArchivedFolders()
		if (archived) {
			this.archivedFolders?.add(path)
		} else {
			this.archivedFolders?.delete(path)
		}
		await this.getFolders()
		this.mainFolders = (this.mainFolders ?? []).map((folder) =>
			folder.path === path ? { ...folder, archivedAt: archived ? Date.now() : undefined } : folder,
		)
		this.watchWorktreeFolders()
		try {
			await this.stateStore.write(FOLDERS_STORAGE_KEY, this.mainFolders)
		} catch (error) {
			console.error("[ParallelManager] failed to persist folders:", error)
		}
		try {
			await this.stateStore.write(ARCHIVED_FOLDERS_STORAGE_KEY, [...(this.archivedFolders ?? [])])
		} catch (error) {
			console.error("[ParallelManager] failed to persist archived folders:", error)
		}
	}

	/** Registers a main workspace folder (idempotent by path). Returns true when newly added. */
	async registerMainFolder(folderPath: string): Promise<boolean> {
		// kilocode_change: defect K - never register literal "null"/"undefined"
		// or non-absolute junk as a main folder; those came from stringified
		// JSON null leaking through tool params and polluted parallelFolders.
		if (!folderPath || !path.isAbsolute(folderPath) || ["null", "undefined"].includes(folderPath)) {
			return false
		}
		await this.getFolders()
		const folders = this.mainFolders ?? []
		const existing = folders.find((folder) => folder.path === folderPath)
		if (existing) {
			if (existing.archivedAt || this.archivedFolders?.has(folderPath)) {
				await this.setFolderArchived(folderPath, false)
				void this.broadcast()
			}
			return false
		}
		const name = folderPath.split(/[\\/]/).filter(Boolean).pop() ?? folderPath
		this.mainFolders = [...folders, { name, path: folderPath, kind: "main", createdAt: Date.now() }]
		try {
			await this.stateStore.write(FOLDERS_STORAGE_KEY, this.mainFolders)
		} catch (error) {
			console.error("[ParallelManager] failed to persist folders:", error)
		}
		if (typeof this.provider.getWorkspaceService === "function") {
			try {
				await this.provider.getWorkspaceService(folderPath).hydrateFromDisk()
			} catch (error) {
				console.error(`[ParallelManager] failed to hydrate workspaces for ${folderPath}:`, error)
			}
		}
		void this.broadcast()
		return true
	}

	private conversationWrite: Promise<void> = Promise.resolve()
	private conversationsDirty = false

	// kilocode_change start: monotonic conversation clock.
	// Two conversations created in the same millisecond get identical
	// lastActiveAt values, making the newest-first sort unstable (test flake,
	// rail rows swapping on reload). This clock guarantees strictly
	// increasing timestamps within this process; the sort tie-breaker below
	// covers cross-process data restored from the shared state file.
	// kilocode_change end
	private lastConversationTick = 0
	private conversationWriteDepth = 0
	private conversationNow(): number {
		this.lastConversationTick = Math.max(Date.now(), this.lastConversationTick + 1)
		return this.lastConversationTick
	}

	private enqueueConversationWrite<T>(fn: () => Promise<T>): Promise<T> {
		const run = this.conversationWrite.then(
			() => this.runConversationWrite(fn),
			() => this.runConversationWrite(fn),
		)
		this.conversationWrite = run.then(
			() => undefined,
			() => undefined,
		)
		return run
	}

	private async runConversationWrite<T>(fn: () => Promise<T>): Promise<T> {
		this.conversationWriteDepth += 1
		try {
			return await fn()
		} finally {
			this.conversationWriteDepth -= 1
		}
	}

	private migrateConversation(conversation: ParallelConversation): ParallelConversation {
		if (conversation.workspacePath) {
			const folderPath = this.folderPathForPath(conversation.folderPath)
			return folderPath === conversation.folderPath ? conversation : { ...conversation, folderPath }
		}
		const inferred = this.inferParentFolder(conversation.folderPath)
		if (inferred && inferred !== conversation.folderPath) {
			return { ...conversation, folderPath: inferred, workspacePath: conversation.folderPath }
		}
		return { ...conversation, workspacePath: conversation.folderPath }
	}

	private async backfillHistoricalLastViewedAt(): Promise<void> {
		try {
			if (await this.stateStore.read<boolean>(LAST_VIEWED_AT_MIGRATED_KEY)) {
				return
			}
		} catch (error) {
			console.error("[ParallelManager] failed to read lastViewedAt migration flag:", error)
		}
		let changed = false
		this.conversations = (this.conversations ?? []).map((conversation) => {
			if (conversation.completedAt != null && conversation.lastViewedAt == null) {
				changed = true
				return { ...conversation, lastViewedAt: conversation.completedAt }
			}
			return conversation
		})
		try {
			await this.stateStore.write(LAST_VIEWED_AT_MIGRATED_KEY, true)
		} catch (error) {
			console.error("[ParallelManager] failed to persist lastViewedAt migration flag:", error)
		}
		if (changed) {
			this.conversationsDirty = true
			await this.persistConversations()
		}
	}

	private conversationScore(conversation: ParallelConversation): number {
		return (conversation.sessionId ? 4 : 0) + (conversation.title ? 2 : 0) + (conversation.completedAt ? 1 : 0)
	}

	private mergeConversationPair(kept: ParallelConversation, incoming: ParallelConversation): ParallelConversation {
		const incomingScore = this.conversationScore(incoming)
		const keptScore = this.conversationScore(kept)
		const preferIncoming =
			incomingScore > keptScore || (incomingScore === keptScore && incoming.createdAt < kept.createdAt)
		const primary = preferIncoming ? incoming : kept
		const secondary = preferIncoming ? kept : incoming
		return {
			...secondary,
			...primary,
			id: primary.id,
			title: primary.title || secondary.title,
			sessionId: primary.sessionId || secondary.sessionId,
			completedAt: primary.completedAt ?? secondary.completedAt,
			createdAt: Math.min(primary.createdAt, secondary.createdAt),
			lastActiveAt: Math.max(primary.lastActiveAt, secondary.lastActiveAt),
			lastViewedAt: Math.max(primary.lastViewedAt ?? 0, secondary.lastViewedAt ?? 0) || undefined,
		}
	}

	private dedupeConversations(conversations: ParallelConversation[]): ParallelConversation[] {
		const byId = new Map<string, ParallelConversation>()
		const bySession = new Map<string, string>()
		for (const conversation of conversations) {
			const existingById = byId.get(conversation.id)
			const mergedById = existingById ? this.mergeConversationPair(existingById, conversation) : conversation
			if (existingById && existingById.id !== mergedById.id) {
				byId.delete(existingById.id)
			}
			byId.set(mergedById.id, mergedById)
			if (!mergedById.sessionId) {
				continue
			}
			const existingSessionId = bySession.get(mergedById.sessionId)
			if (!existingSessionId || existingSessionId === mergedById.id) {
				bySession.set(mergedById.sessionId, mergedById.id)
				continue
			}
			const existing = byId.get(existingSessionId)
			if (!existing) {
				bySession.set(mergedById.sessionId, mergedById.id)
				continue
			}
			const merged = this.mergeConversationPair(existing, mergedById)
			byId.delete(existing.id)
			byId.delete(mergedById.id)
			byId.set(merged.id, merged)
			bySession.set(merged.sessionId!, merged.id)
		}
		// kilocode_change: deterministic order for equal lastActiveAt (legacy
		// same-millisecond rows) — newer createdAt first, then id as the final
		// stable tie-breaker so the list never swaps between renders.
		return Array.from(byId.values()).sort(
			(left, right) =>
				right.lastActiveAt - left.lastActiveAt ||
				right.createdAt - left.createdAt ||
				(left.id < right.id ? 1 : -1),
		)
	}

	private async loadConversations(force = false): Promise<ParallelConversation[]> {
		if (this.conversations === undefined || (force && !this.conversationsDirty)) {
			// kilocode_change start: guard against the load/attach race. A
			// concurrent synchronous mutation (attachSubagentConversation)
			// can mark the in-memory list dirty while this load is suspended
			// on the storage read. Assigning the stale snapshot back then
			// would silently drop those unpersisted conversations and a
			// later persist would write the polluted snapshot to storage.
			// So: read into a local first, and only adopt it when nothing
			// dirtied the in-memory list while we were suspended.
			let stored: ParallelConversation[] | undefined
			try {
				stored = await this.stateStore.read<ParallelConversation[]>(CONVERSATIONS_STORAGE_KEY)
			} catch (error) {
				console.error("[ParallelManager] failed to load conversations:", error)
				stored = []
			}
			if (this.conversationsDirty) {
				// The in-memory list has newer, unpersisted data: keep it and
				// flush it instead of clobbering it with the stale snapshot.
				await this.persistConversations()
				return this.conversations!
			}
			this.conversations = stored ?? []
			// kilocode_change end
			const beforeCount = (this.conversations ?? []).length
			this.conversations = this.dedupeConversations(
				(this.conversations ?? []).map((conversation) => this.migrateConversation(conversation)),
			)
			await this.backfillHistoricalLastViewedAt()
			if ((this.conversations ?? []).length !== beforeCount) {
				this.conversationsDirty = true
				await this.persistConversations()
			} else if (!this.conversationsDirty) {
				this.conversationsDirty = false
			}
		}
		return this.conversations
	}

	/** Re-read persisted conversations so extra windows pick up new tasks. */
	async reloadConversationsFromStorage(): Promise<ParallelConversation[]> {
		await this.conversationWrite
		return this.loadConversations(true)
	}

	/**
	 * Persist the in-memory conversation list.
	 *
	 * kilocode_change: by default each stored entry is merged per-id with the
	 * freshest on-disk snapshot (newest lastActiveAt wins), so a window with a
	 * stale in-memory list can no longer roll back updates another window
	 * persisted moments ago (the round-16 cross-window clobber). Deletions use
	 * mode "replace" so removed entries cannot resurrect from disk.
	 */
	private stampLastViewedAt(id: string, at = this.conversationNow()): void {
		if (!this.conversations) {
			return
		}
		this.conversations = this.conversations.map((conversation) =>
			conversation.id === id
				? { ...conversation, lastViewedAt: Math.max(conversation.lastViewedAt ?? 0, at) }
				: conversation,
		)
		this.conversationsDirty = true
	}

	private async persistConversations(mode: "merge" | "replace" = "merge"): Promise<void> {
		this.conversationsDirty = true
		try {
			await this.stateStore.mutate<ParallelConversation[]>(CONVERSATIONS_STORAGE_KEY, (current) => {
				const memory = this.conversations ?? []
				if (mode === "replace") {
					return memory
				}
				const byId = new Map<string, ParallelConversation>()
				for (const conversation of [...(current ?? []), ...memory]) {
					const existing = byId.get(conversation.id)
					if (!existing || (conversation.lastActiveAt ?? 0) >= (existing.lastActiveAt ?? 0)) {
						byId.set(
							conversation.id,
							existing
								? {
										...conversation,
										lastViewedAt:
											Math.max(existing.lastViewedAt ?? 0, conversation.lastViewedAt ?? 0) ||
											undefined,
									}
								: conversation,
						)
					} else {
						byId.set(conversation.id, {
							...existing,
							lastViewedAt:
								Math.max(existing.lastViewedAt ?? 0, conversation.lastViewedAt ?? 0) || undefined,
						})
					}
				}
				return [...byId.values()]
			})
			this.conversationsDirty = false
		} catch (error) {
			console.error("[ParallelManager] failed to persist conversations:", error)
		}
	}

	/** Registers a new conversation under a folder workspace and makes it the active one. */
	async createConversation(
		folderPath: string,
		init?: { sessionId?: string; title?: string; workspacePath?: string; activate?: boolean },
	): Promise<ParallelConversation> {
		return this.enqueueConversationWrite(async () => {
			await this.getFolders()
			await this.loadConversations()
			if (init?.sessionId) {
				const existing = (this.conversations ?? []).find(
					(conversation) => conversation.sessionId === init.sessionId,
				)
				if (existing) {
					if (init.activate !== false) {
						await this.setActiveConversation(existing.id)
					}
					void this.broadcast()
					return existing
				}
			}
			const now = this.conversationNow() // kilocode_change: monotonic, same-ms safe
			const resolvedFolder = this.folderPathForPath(folderPath)
			const workspacePath = init?.workspacePath ?? resolvedFolder
			const conversation: ParallelConversation = {
				id: `cv-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
				folderPath: resolvedFolder,
				workspacePath,
				title: init?.title,
				sessionId: init?.sessionId,
				createdAt: now,
				lastActiveAt: now,
				...(init?.activate !== false ? { lastViewedAt: now } : {}),
			}
			this.conversations = [conversation, ...(this.conversations ?? [])]
			this.conversationsDirty = true
			if (init?.activate !== false) {
				await this.setActiveConversation(conversation.id)
			}
			await this.persistConversations()
			void this.broadcast()
			return conversation
		})
	}

	/** Immediately attach a subagent conversation so the rail does not wait on persistence. */
	private attachSubagentConversation(
		parentTask: Task,
		spec: SubagentSpec,
		sessionId: string,
		workspacePath: string,
	): ParallelConversation {
		const existing = this.conversationForSession(sessionId)
		if (existing) {
			return existing
		}
		const parentConversation = this.conversationForSession(parentTask.taskId)
		const folderPath = parentConversation?.folderPath ?? this.folderPathForPath(workspacePath)
		const now = Date.now()
		const conversation: ParallelConversation = {
			id: `cv-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
			folderPath,
			workspacePath,
			title: spec.label ?? spec.task.slice(0, 48),
			sessionId,
			parentTaskId: parentTask.taskId,
			createdAt: now,
			lastActiveAt: now,
		}
		this.conversations = [conversation, ...(this.conversations ?? [])]
		this.conversationsDirty = true
		return conversation
	}

	/** Registers a subagent as a normal archivable conversation under the current folder workspace. */
	private async registerSubagentConversation(
		parentTask: Task,
		spec: SubagentSpec,
		sessionId: string,
		workspacePath: string,
		attempt = 0,
	): Promise<void> {
		try {
			const attached = this.attachSubagentConversation(parentTask, spec, sessionId, workspacePath)
			void attached
			// kilocode_change start: run the registration through the write
			// queue and verify afterwards. A concurrent forced reload could
			// still drop the in-memory attach before it was persisted, which
			// left dispatched subagents with no conversation in the rail.
			await this.enqueueConversationWrite(async () => {
				await this.loadConversations()
				if (!this.conversationForSession(sessionId)) {
					const parentConversation = this.conversationForSession(parentTask.taskId)
					const folderPath = parentConversation?.folderPath ?? this.folderPathForPath(workspacePath)
					const now = Date.now()
					this.conversations = [
						{
							id: `cv-${now.toString(36)}-${randomUUID().slice(0, 6)}`,
							folderPath,
							workspacePath,
							title: spec.label ?? spec.task.slice(0, 48),
							sessionId,
							parentTaskId: parentTask.taskId,
							createdAt: now,
							lastActiveAt: now,
						},
						...(this.conversations ?? []),
					]
					this.conversationsDirty = true
				}
				await this.persistConversations()
			})
			// Self-heal: retry a bounded number of times when a concurrent
			// write still dropped the conversation, so the subagent always
			// ends up visible in the left rail without unbounded recursion.
			if (!this.conversationForSession(sessionId) && attempt < 2) {
				await this.registerSubagentConversation(parentTask, spec, sessionId, workspacePath, attempt + 1)
				return
			}
			// kilocode_change end
			void this.broadcast()
			// Do not postStateToWebview here: it paints getCurrentTask() (the
			// outer parent) before jumpToSession can focus the new child.
		} catch (error) {
			console.error("[ParallelManager] failed to register subagent conversation:", error)
		}
	}

	getActiveConversationId(): string | undefined {
		return this.activeConversationId
	}

	/** Restores the persisted active conversation (used on window startup). */
	async restoreActiveConversation(): Promise<string | undefined> {
		if (this.activeConversationId !== undefined) {
			return this.activeConversationId
		}
		try {
			this.activeConversationId = await this.stateStore.read<string | undefined>(ACTIVE_CONVERSATION_STORAGE_KEY)
		} catch (error) {
			console.error("[ParallelManager] failed to load active conversation:", error)
		}
		return this.activeConversationId
	}

	async setActiveConversation(id: string | undefined): Promise<void> {
		const previousId = this.activeConversationId
		this.activeConversationId = id
		if (previousId && previousId !== id) {
			this.stampLastViewedAt(previousId)
		}
		if (id) {
			this.stampLastViewedAt(id)
		}
		try {
			await this.stateStore.write(ACTIVE_CONVERSATION_STORAGE_KEY, id)
		} catch (error) {
			console.error("[ParallelManager] failed to persist active conversation:", error)
		}
		// Persist lastViewedAt only when this is the outermost write. Nested
		// callers such as createConversation already persist after activate.
		if (this.conversationsDirty && this.conversationWriteDepth === 0) {
			await this.enqueueConversationWrite(async () => {
				await this.persistConversations()
			})
		}
	}

	async getConversation(id: string): Promise<ParallelConversation | undefined> {
		await this.conversationWrite
		const list = await this.loadConversations()
		return list.find((c) => c.id === id)
	}

	getConversationById(id: string | undefined): ParallelConversation | undefined {
		if (!id) {
			return undefined
		}
		return (this.conversations ?? []).find((c) => c.id === id)
	}

	conversationForSession(sessionId: string): ParallelConversation | undefined {
		return (this.conversations ?? []).find((c) => c.sessionId === sessionId || c.id === sessionId)
	}

	private sessionMatchesConversation(
		session: { sessionId?: string; taskId?: string },
		conversation: ParallelConversation,
	): boolean {
		return (
			session.sessionId === conversation.sessionId ||
			session.taskId === conversation.sessionId ||
			session.sessionId === conversation.id ||
			session.taskId === conversation.id
		)
	}

	/** Resolve the rail row for a live task, including stale self-parent synthesis. */
	private conversationForLiveTask(
		taskId: string,
		existing?: { sessionId?: string; taskId?: string; parentTaskId?: string },
	): ParallelConversation | undefined {
		const list = this.conversations ?? []
		return (
			list.find((c) => c.sessionId === taskId || c.id === taskId) ??
			(existing
				? list.find(
						(c) =>
							this.sessionMatchesConversation(existing, c) ||
							(existing.parentTaskId === c.id &&
								existing.sessionId === existing.taskId &&
								existing.taskId === taskId),
					)
				: undefined)
		)
	}

	/**
	 * Make a history/task session visible in the left rail: register its folder,
	 * create or reuse a conversation, and mark it active.
	 */
	async ensureTaskConversation(params: {
		sessionId: string
		title?: string
		workspacePath?: string
		folderPath?: string
	}): Promise<ParallelConversation> {
		await this.getFolders()
		await this.loadConversations()
		const workspacePath = params.workspacePath || params.folderPath || this.provider.cwd
		const folderPath = params.folderPath || this.folderPathForPath(workspacePath)
		if (folderPath) {
			await this.registerMainFolder(folderPath)
		}
		const existing = this.conversationForSession(params.sessionId)
		if (existing) {
			// kilocode_change start: reopening a task from history must also
			// unarchive its rail conversation. The rail filters on archivedAt,
			// so leaving the flag set kept the conversation invisible even
			// though it was correctly registered and active.
			if (existing.archivedAt) {
				await this.setConversationArchived(existing.id, false)
			}
			// kilocode_change end
			// kilocode_change start: a task that is being reopened/restarted is
			// running again. A stale completedAt from a previous green completion
			// made both the rail's running indicator and the broadcast live-task
			// backfill skip this conversation, so a running conversation showed
			// no spinner. Clear it whenever the task is ensured (reopened).
			if (existing.completedAt) {
				await this.clearConversationCompleted(existing.id)
			}
			// kilocode_change end
			await this.setActiveConversation(existing.id)
			if (params.title && !existing.title) {
				await this.bindConversation(existing.id, params.sessionId, params.title)
			}
			const refreshed = await this.getConversation(existing.id)
			return refreshed ?? existing
		}
		return this.createConversation(folderPath, {
			sessionId: params.sessionId,
			title: params.title,
			workspacePath,
		})
	}

	/** Binds a conversation to its Task and records the display title. */
	async bindConversation(id: string, sessionId: string, title?: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			this.conversations = (this.conversations ?? []).map((c) =>
				c.id === id
					? { ...c, sessionId, title: title ?? c.title, lastActiveAt: Date.now(), completedAt: undefined }
					: c,
			)
			this.conversations = this.dedupeConversations(this.conversations)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	/** Mark a conversation as having a green completion summary. */
	async markConversationCompleted(sessionId: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const now = this.conversationNow()
			this.conversations = (this.conversations ?? []).map((c) => {
				if (c.sessionId !== sessionId) {
					return c
				}
				const next = { ...c, completedAt: now, lastActiveAt: now }
				if (c.id === this.activeConversationId) {
					next.lastViewedAt = Math.max(c.lastViewedAt ?? 0, now)
				}
				return next
			})
			for (const state of this.sessions.values()) {
				if (state.info.sessionId === sessionId || state.info.taskId === sessionId) {
					if (state.info.status === "running") {
						state.info.status = "completed"
						state.info.endedAt = now
					}
				}
			}
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	/**
	 * Clear a stale completion marker when its task is reopened and runs again.
	 * Without this, the rail's running spinner and the broadcast live-task
	 * backfill both skip a running conversation because completedAt is set
	 * (kilocode_change).
	 */
	async clearConversationCompleted(id: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const target = (this.conversations ?? []).find((c) => c.id === id)
			if (!target?.completedAt) {
				return
			}
			this.conversations = (this.conversations ?? []).map((c) =>
				c.id === id ? { ...c, completedAt: undefined, lastActiveAt: Date.now() } : c,
			)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	/** Re-parents a not-yet-started conversation after a manual workspace switch. */
	async updateConversationFolder(id: string, folderPath: string): Promise<void> {
		await this.updateConversationWorkspace(id, this.folderPathForPath(folderPath), folderPath)
	}

	async updateConversationWorkspace(id: string, folderPath: string, workspacePath: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			this.conversations = (this.conversations ?? []).map((c) =>
				c.id === id ? { ...c, folderPath, workspacePath, lastActiveAt: Date.now() } : c,
			)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	/**
	 * Bind a session to the workspace its task now runs in: reuse the existing
	 * conversation or create one, then re-parent it. Without this, switching a
	 * workspace for a session that has no conversation yet silently drops it
	 * from the left rail (kilocode_change).
	 */
	async syncSessionWorkspace(sessionId: string, workspacePath: string): Promise<void> {
		if (!sessionId || !workspacePath) {
			return
		}
		const folderPath = this.folderPathForPath(workspacePath)
		const existing = this.conversationForSession(sessionId)
		const conversation =
			existing ??
			(await this.ensureTaskConversation({
				sessionId,
				workspacePath,
				folderPath,
			}))
		await this.updateConversationWorkspace(conversation.id, folderPath, workspacePath)
	}

	/** Live occupants already writing in this workspace, excluding the caller. */
	async occupantsOf(
		workspacePath: string,
		except?: { taskId?: string; conversationId?: string },
	): Promise<WorkspaceOccupant[]> {
		await this.conversationWrite
		await this.loadConversations()
		await this.registry.load()
		const liveTasks = typeof this.provider.getLiveTasks === "function" ? this.provider.getLiveTasks() : []
		return collectWorkspaceOccupants({
			workspacePath,
			conversations: this.conversations ?? [],
			runningTasks: liveTasks,
			runningSubagents: this.listRunning().map((session) => ({
				sessionId: session.info.sessionId,
				workspacePath: session.info.workspacePath,
				workspaceName: session.info.workspaceName,
				label: session.info.label,
				sharedWorkspace: session.info.sharedWorkspace,
			})),
			workspaces: this.annotatedWorkspaces(),
			except,
		})
	}

	async isWorkspaceOccupied(
		workspacePath: string,
		except?: { taskId?: string; conversationId?: string },
	): Promise<boolean> {
		return (await this.occupantsOf(workspacePath, except)).length > 0
	}

	/** After a workspace is deleted, keep its conversations under the folder's main workspace. */
	async moveConversationsToWorkspace(fromWorkspacePath: string, toWorkspacePath: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			this.conversations = (this.conversations ?? []).map((c) =>
				(c.workspacePath ?? c.folderPath) === fromWorkspacePath
					? {
							...c,
							workspacePath: toWorkspacePath,
							// Archived rows keep lastActiveAt so a later merge cannot
							// prefer this path rewrite over the archived snapshot.
							lastActiveAt: c.archivedAt ? c.lastActiveAt : Date.now(),
						}
					: c,
			)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	/**
	 * Archive every conversation bound to a workspace and rebind it to another
	 * workspace in one write. A follow-up move() would bump lastActiveAt and can
	 * let persistConversations' lastActiveAt merge resurrect the row without
	 * archivedAt under the destination (usually the folder's main workspace).
	 */
	async archiveAndMoveConversationsToWorkspace(
		fromWorkspacePath: string,
		toWorkspacePath: string,
	): Promise<ParallelConversation[]> {
		return this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const now = Date.now()
			const archived: ParallelConversation[] = []
			this.conversations = (this.conversations ?? []).map((conversation) => {
				if ((conversation.workspacePath ?? conversation.folderPath) !== fromWorkspacePath) {
					return conversation
				}
				const next: ParallelConversation = {
					...conversation,
					workspacePath: toWorkspacePath,
					archivedAt: conversation.archivedAt ?? now,
					lastActiveAt: now,
				}
				archived.push(next)
				return next
			})
			if (archived.length === 0) {
				return archived
			}
			this.conversationsDirty = true
			const archivedIds = new Set(archived.map((conversation) => conversation.id))
			if (this.activeConversationId && archivedIds.has(this.activeConversationId)) {
				const visible = this.conversations.filter((conversation) => !conversation.archivedAt)
				await this.setActiveConversation(visible[0]?.id)
			}
			await this.persistConversations("replace")
			void this.broadcast()
			return archived
		})
	}

	/** Permanently drop conversations bound to a deleted history task. */
	async deleteConversationsForSession(sessionId: string): Promise<ParallelConversation[]> {
		return this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const removed = (this.conversations ?? []).filter((conversation) => conversation.sessionId === sessionId)
			if (removed.length === 0) {
				return removed
			}
			const removedIds = new Set(removed.map((conversation) => conversation.id))
			this.conversations = (this.conversations ?? []).filter((conversation) => !removedIds.has(conversation.id))
			this.conversationsDirty = true
			if (this.activeConversationId && removedIds.has(this.activeConversationId)) {
				await this.setActiveConversation(this.conversations[0]?.id)
			}
			// replace: deletions must not resurrect from another window's snapshot
			await this.persistConversations("replace")
			void this.broadcast()
			return removed
		})
	}

	/** Permanently drop conversations that live in a workspace (used by "delete all"). */
	async deleteConversationsInWorkspace(workspacePath: string): Promise<ParallelConversation[]> {
		return this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const removed = (this.conversations ?? []).filter(
				(conversation) => (conversation.workspacePath ?? conversation.folderPath) === workspacePath,
			)
			const removedIds = new Set(removed.map((conversation) => conversation.id))
			this.conversations = (this.conversations ?? []).filter((conversation) => !removedIds.has(conversation.id))
			this.conversationsDirty = true
			if (this.activeConversationId && removedIds.has(this.activeConversationId)) {
				await this.setActiveConversation(this.conversations[0]?.id)
			}
			// replace: deletions must not resurrect from another window's snapshot
			await this.persistConversations("replace")
			void this.broadcast()
			return removed
		})
	}

	/** Hide every conversation bound to a workspace without deleting history. */
	async archiveConversationsInWorkspace(workspacePath: string): Promise<ParallelConversation[]> {
		return this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const now = Date.now()
			const archived: ParallelConversation[] = []
			this.conversations = (this.conversations ?? []).map((conversation) => {
				if ((conversation.workspacePath ?? conversation.folderPath) !== workspacePath) {
					return conversation
				}
				if (conversation.archivedAt) {
					return conversation
				}
				const next = { ...conversation, archivedAt: now, lastActiveAt: now }
				archived.push(next)
				return next
			})
			if (archived.length === 0) {
				return archived
			}
			this.conversationsDirty = true
			const archivedIds = new Set(archived.map((conversation) => conversation.id))
			if (this.activeConversationId && archivedIds.has(this.activeConversationId)) {
				const visible = this.conversations.filter((conversation) => !conversation.archivedAt)
				await this.setActiveConversation(visible[0]?.id)
			}
			await this.persistConversations()
			void this.broadcast()
			return archived
		})
	}

	/** Archives a conversation (hidden in the sidebar until unarchived). */
	async setConversationArchived(id: string, archived: boolean): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			// bump lastActiveAt so the merged persist treats this entry as the
			// newest version of the conversation (archivedAt survives merges)
			this.conversations = (this.conversations ?? []).map((c) =>
				c.id === id ? { ...c, archivedAt: archived ? Date.now() : undefined, lastActiveAt: Date.now() } : c,
			)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	async renameConversation(id: string, title: string): Promise<void> {
		await this.enqueueConversationWrite(async () => {
			await this.loadConversations()
			const trimmed = title.trim()
			this.conversations = (this.conversations ?? []).map((c) =>
				c.id === id ? { ...c, title: trimmed || undefined, lastActiveAt: Date.now() } : c,
			)
			this.conversationsDirty = true
			await this.persistConversations()
			void this.broadcast()
		})
	}

	async listConversations(includeArchived = false): Promise<ParallelConversation[]> {
		await this.conversationWrite
		const list = await this.loadConversations()
		// kilocode_change: deterministic order for equal lastActiveAt (legacy
		// same-millisecond rows) — matches dedupeConversations ordering.
		return [...list]
			.filter((c) => includeArchived || !c.archivedAt)
			.sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
	}

	async broadcast(): Promise<void> {
		// kilocode_change start: memory/CPU optimization — coalesce broadcast bursts.
		// Every streamed message fired broadcast() fire-and-forget (registry
		// prune + worktree watch + full conversations reload from disk), so a
		// long subagent turn re-read and re-serialized the whole parallel state
		// on EVERY message. Coalesce bursts while preserving await semantics:
		// callers that await broadcast() either drive a real run or wait for
		// "current run + exactly one trailing run", so their awaited state IS
		// broadcast when the promise resolves. Fire-and-forget callers during
		// a long turn merge into one trailing run per in-flight run.
		if (this.broadcastInFlight) {
			this.broadcastTrailingRequested = true
			if (!this.broadcastTrailingRun) {
				this.broadcastTrailingRun = (async () => {
					// Wait for the in-flight run, then run ONE trailing
					// broadcast that reflects every coalesced request.
					await this.broadcastInFlight
					if (this.broadcastTrailingRequested) {
						this.broadcastTrailingRequested = false
						await this.broadcast()
					}
				})().finally(() => {
					this.broadcastTrailingRun = undefined
				})
			}
			return this.broadcastTrailingRun
		}
		const run = this.runBroadcast().finally(() => {
			if (this.broadcastInFlight === run) {
				this.broadcastInFlight = undefined
			}
		})
		this.broadcastInFlight = run
		return run
	}

	private async runBroadcast(): Promise<void> {
		// kilocode_change end
		if (this.workspacesHydrated) {
			await this.registry.prune()
			this.watchWorktreeFolders()
		} else {
			await this.hydrateRegisteredWorkspaces()
		}
		await this.reloadConversationsFromStorage()
		const sessions = [...this.sessions.values()].map((s) => ({
			...s.info,
			waitingForChildren: this.isWaitingForChildren(s.info.taskId) || this.isWaitingForChildren(s.info.sessionId),
		}))
		const liveTasks = typeof this.provider.getLiveTasks === "function" ? this.provider.getLiveTasks() : []
		for (const task of liveTasks) {
			const isWaiting = this.isWaitingForChildren(task.taskId)
			const isActivelyRunning = task.isActivelyRunning ?? task.isStreaming
			if (!isActivelyRunning && !isWaiting) {
				continue
			}
			const existing = sessions.find(
				(session) => session.sessionId === task.taskId || session.taskId === task.taskId,
			)
			const conversation = this.conversationForLiveTask(task.taskId, existing)
			if (existing) {
				existing.waitingForChildren = isWaiting
				// kilocode_change: occupancy used to resurrect a settled
				// subagent as "running" while its Task was still on clineStack.
				// That pinned the rail spinner and made auto-jump think a
				// descendant was still live, so the parent never regained focus.
				// Leftover occupancy still cannot upgrade a green row. A live
				// task loop after continuation/retry must, even if completedAt
				// was not cleared yet.
				const settledConversation = this.conversationForSession(task.taskId)
				const hasGreenCompletion = Boolean(settledConversation?.completedAt)
				if (existing.status !== "running" && isActivelyRunning) {
					existing.status = "running"
					existing.endedAt = undefined
					if (hasGreenCompletion && settledConversation) {
						void this.clearConversationCompleted(settledConversation.id)
					}
				}
				const state =
					this.getSession(task.taskId) ??
					(existing.sessionId ? this.getSession(existing.sessionId) : undefined)
				if (state && state.info.status !== "running" && isActivelyRunning) {
					state.info.status = "running"
					state.info.endedAt = undefined
				}
				if (conversation) {
					// Stale live-root synthesis used parentTaskId === conversation.id.
					// Waiting then treated this row as blocked-on-child and stole
					// the blue running spinner. Rewrite only that self-parent, and
					// persist onto SessionState so the next broadcast still matches.
					if (existing.parentTaskId === conversation.id) {
						existing.parentTaskId = task.taskId
						if (state && state.info.parentTaskId === conversation.id) {
							state.info.parentTaskId = task.taskId
						}
					}
					if (!this.sessionMatchesConversation(existing, conversation)) {
						const rowKey = conversation.sessionId ?? conversation.id
						existing.sessionId = rowKey
						if (state && !this.sessionMatchesConversation(state.info, conversation)) {
							state.info.sessionId = rowKey
						}
					}
				}
				continue
			}
			if (!conversation) {
				continue
			}
			// kilocode_change: occupancy leftover on clineStack after a green
			// completion must not synthesize a running session. A live task
			// loop after continuation/retry may, then clear completedAt.
			if (conversation.completedAt && !isActivelyRunning) {
				continue
			}
			if (conversation.completedAt && isActivelyRunning) {
				void this.clearConversationCompleted(conversation.id)
			}
			sessions.push({
				sessionId: conversation.sessionId ?? conversation.id,
				taskId: task.taskId,
				// A root live task is not a subagent. Using conversation.id here
				// made waitingConversationIds treat the row as blocked-on-child
				// and stole the blue running spinner.
				parentTaskId: task.taskId,
				label: conversation.title ?? conversation.id,
				task: conversation.title ?? conversation.id,
				status: "running",
				waitingForChildren: isWaiting,
				workspacePath: conversation.workspacePath ?? task.cwd,
				startedAt: conversation.lastActiveAt ?? Date.now(),
			})
		}
		// kilocode_change: broadcast used to be upgrade-only. After a green
		// soft/hard completion the in-memory session stayed "running" because
		// leftover live-command occupancy (or a stale snapshot) never flipped
		// it back, pinning the folder-rail spinner.
		const liveRunningIds = new Set(
			liveTasks
				.filter((task) => (task.isActivelyRunning ?? task.isStreaming) === true)
				.map((task) => task.taskId),
		)
		const now = Date.now()
		for (const session of sessions) {
			if (session.status !== "running") {
				continue
			}
			const liveMatch = liveTasks.find(
				(task) => session.sessionId === task.taskId || session.taskId === task.taskId,
			)
			if (!liveMatch) {
				continue
			}
			if (
				!liveRunningIds.has(liveMatch.taskId) &&
				!this.isWaitingForChildren(liveMatch.taskId) &&
				!session.waitingForChildren
			) {
				session.status = "completed"
				session.endedAt = now
				for (const state of this.sessions.values()) {
					if (
						state.info.sessionId === session.sessionId ||
						state.info.taskId === session.taskId ||
						state.info.sessionId === liveMatch.taskId ||
						state.info.taskId === liveMatch.taskId
					) {
						if (state.info.status === "running") {
							state.info.status = "completed"
							state.info.endedAt = now
						}
					}
				}
			}
		}
		const folders = await this.getFolders()
		const workspaces: ParallelWorkspace[] = this.annotatedWorkspaces()
		const conversations = await this.listConversations(true)
		if (sessions.length === 0 && workspaces.length === 0 && folders.length === 0 && conversations.length === 0) {
			return
		}
		await this.provider
			.postMessageToWebview({
				type: "parallelSessionsUpdated",
				parallelSessions: sessions,
				parallelWorkspaces: workspaces,
				parallelFolders: folders,
				parallelConversations: conversations,
				parallelActiveConversationId: this.activeConversationId,
			})
			.catch(() => undefined)
	}
}
