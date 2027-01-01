import { useEffect, useCallback, useMemo, useRef, useState } from "react"
import type {
	ActiveCommandExecution,
	ParallelConversation,
	ParallelFolder,
	ParallelSession,
	ParallelWorkspace,
} from "@roo-code/types"
import { PARALLEL_MAIN_WORKSPACE } from "@roo-code/types"

import { useAppTranslation } from "@/i18n/TranslationContext"
import { StandardTooltip } from "@/components/ui"
import { vscode } from "@/utils/vscode"
import { cn } from "@/lib/utils"
import { resumeParallelSession } from "./parallelSessionActions"

const RAIL_WIDTH_KEY = "deeptask.parallelRailWidth"
const RAIL_MIN_WIDTH = 160
const RAIL_MAX_WIDTH = 420
const RAIL_DEFAULT_WIDTH = 208

interface ParallelRailProps {
	sessions: ParallelSession[]
	workspaces: ParallelWorkspace[]
	folders: ParallelFolder[]
	conversations: ParallelConversation[]
	htmlApps?: Array<{ path: string; name: string; folderPath?: string }>
	activeCommands?: ActiveCommandExecution[]
	activeConversationId?: string | null
	currentFolderPath?: string | null
	selectedId?: string | null
	onSelect: (id: string) => void
}

const sessionStatusColor: Record<string, string> = {
	running: "bg-vscode-charts-blue animate-pulse",
	completed: "bg-vscode-charts-green",
	error: "bg-vscode-charts-red",
	cancelled: "bg-vscode-descriptionForeground/50",
}

const workspaceStatusColor: Record<string, string> = {
	available: "bg-vscode-charts-green",
	busy: "bg-vscode-charts-blue animate-pulse",
	merged: "bg-vscode-charts-purple",
	conflicted: "bg-vscode-charts-red",
	error: "bg-vscode-charts-red",
}

const itemClass = (active: boolean) =>
	cn(
		"flex flex-1 flex-nowrap items-center gap-2 px-2 py-1.5 rounded text-xs cursor-pointer text-left min-w-0 overflow-hidden",
		active
			? "bg-vscode-list-activeSelectionBackground text-vscode-list-activeSelectionForeground"
			: "hover:bg-vscode-list-hoverBackground text-vscode-foreground",
	)

/** Keep a workspace-relative script path; never collapse to basename. */
export function relativeScriptPath(path: string): string {
	const normalized = path.replace(/\\/g, "/").replace(/^['"]|['"]$/g, "")
	if (!normalized) {
		return normalized
	}
	if (!normalized.startsWith("/")) {
		return normalized
	}
	const markers = ["/EXTRA/", "/webview-ui/"]
	for (const marker of markers) {
		const idx = normalized.indexOf(marker)
		if (idx >= 0) {
			return normalized.slice(idx + 1)
		}
	}
	const srcIdx = normalized.indexOf("/src/")
	if (srcIdx >= 0 && !normalized.includes("/node_modules/")) {
		return normalized.slice(srcIdx + 1)
	}
	const homeMatch = normalized.match(/^\/home\/[^/]+\/(.*)$/)
	if (homeMatch?.[1]) {
		return `~/${homeMatch[1]}`
	}
	return normalized.split("/").filter(Boolean).slice(-3).join("/") || normalized
}

const SCRIPT_PATH_EXT = /\.(sh|py|js|mjs|cjs|ts|bash)$/i

function firstScriptPath(source: string): string | undefined {
	if (!source.trim()) {
		return undefined
	}
	const tokens = source.split(/\s+/)
	for (let i = tokens.length - 1; i >= 0; i--) {
		const tok = tokens[i].replace(/^['"]|['"]$/g, "")
		if (tok && !tok.startsWith("-") && SCRIPT_PATH_EXT.test(tok)) {
			return relativeScriptPath(tok)
		}
	}
	return undefined
}

/** List label: original command script path. Live cmdline of a daemon child (codium --reuse-window) is not the label. */
export function commandScriptName(command: string, cmdline?: string): string {
	const fromCommand = firstScriptPath(command)
	if (fromCommand) {
		return fromCommand
	}
	const fromCmdline = firstScriptPath(cmdline || "")
	if (fromCmdline) {
		return fromCmdline
	}
	const fallback = (command || cmdline || "").trim()
	if (!fallback) {
		return "command"
	}
	const tokens = fallback
		.split(/\s+/)
		.map((tok) => tok.replace(/^['"]|['"]$/g, ""))
		.filter((tok) => tok && !tok.startsWith("-"))
	const last = tokens[tokens.length - 1] ?? ""
	return relativeScriptPath(last) || fallback.slice(0, 80)
}

const normalizePath = (value: string | undefined) => (value ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()

const samePath = (left: string | null | undefined, right: string | null | undefined) =>
	normalizePath(left ?? undefined) === normalizePath(right ?? undefined) && Boolean(normalizePath(left ?? undefined))

const pathIsUnder = (filePath: string | undefined, folderPath: string | undefined) => {
	const file = normalizePath(filePath)
	const folder = normalizePath(folderPath)
	return Boolean(file && folder && (file === folder || file.startsWith(`${folder}/`)))
}

/** Bind an html file to the longest parallel-folder path it lives under. */
const htmlAppHomeFolder = (
	app: { path: string; folderPath?: string },
	folders: readonly { path: string }[],
): string => {
	let best = ""
	for (const folder of folders) {
		if (pathIsUnder(app.path, folder.path) && folder.path.length >= best.length) {
			best = folder.path
		}
	}
	return best
}

const conversationWorkspacePath = (conversation: ParallelConversation) =>
	conversation.workspacePath ?? conversation.folderPath

const RunningRadialSpinner = ({ testId = "parallel-conversation-running" }: { testId?: string }) => (
	<span data-testid={testId} aria-hidden="true" className="relative w-3 h-3 shrink-0">
		<span className="absolute inset-0 rounded-full border border-vscode-descriptionForeground/30" />
		<span className="absolute inset-0 rounded-full border-2 border-transparent border-t-vscode-charts-blue animate-spin" />
	</span>
)

/** Parent blocked on dispatch_subagents: pulse, not the child-task spin. */
const WaitingRadialSpinner = ({ testId = "parallel-conversation-waiting" }: { testId?: string }) => (
	<span data-testid={testId} aria-hidden="true" className="relative w-3 h-3 shrink-0">
		<span className="absolute inset-0 rounded-full border border-vscode-charts-yellow/40" />
		<span className="absolute inset-[2px] rounded-full bg-vscode-charts-yellow/85 animate-pulse" />
	</span>
)

const sessionWorkspacePath = (
	session: ParallelSession,
	folders: ParallelFolder[],
	workspaces: ParallelWorkspace[] = [],
) => {
	if (session.workspacePath) {
		return session.workspacePath
	}
	if (session.workspaceName) {
		const nested = workspaces.find(
			(workspace) =>
				workspace.name === session.workspaceName ||
				workspace.path.replace(/\\/g, "/").endsWith(`/${session.workspaceName}`),
		)
		if (nested) {
			return nested.path
		}
		return folders.find((folder) => folder.path.replace(/\\/g, "/").endsWith(`/${session.workspaceName}`))?.path
	}
	return undefined
}

const _parentFolderForSession = (
	session: ParallelSession,
	folders: ParallelFolder[],
	workspaces: ParallelWorkspace[] = [],
) => {
	const workspacePath = sessionWorkspacePath(session, folders, workspaces)
	if (!workspacePath) {
		return undefined
	}
	const posix = workspacePath.replace(/\\/g, "/")
	const marker = "/.kilocode/worktrees"
	const idx = posix.indexOf(marker)
	if (idx > 0) {
		const parent = posix.slice(0, idx)
		return workspacePath.includes("\\") ? parent.replace(/\//g, "\\") : parent
	}
	return folders.find((folder) => folder.path === workspacePath)?.path
}

const parentFolderForWorkspace = (workspace: ParallelWorkspace, folders: ParallelFolder[]) => {
	if (workspace.folderPath) {
		return workspace.folderPath
	}
	const posix = workspace.path.replace(/\\/g, "/")
	const marker = "/.kilocode/worktrees"
	const idx = posix.indexOf(marker)
	if (idx > 0) {
		const parent = posix.slice(0, idx)
		return workspace.path.includes("\\") ? parent.replace(/\//g, "\\") : parent
	}
	return folders.find((folder) => folder.path === workspace.path)?.path
}

/** Row action. Hover-revealed by default; `alwaysVisible` stays on the row. */
const RowAction = ({
	icon,
	label,
	testId,
	onClick,
	alwaysVisible = false,
}: {
	icon: string
	label: string
	testId: string
	onClick: () => void
	alwaysVisible?: boolean
}) => (
	<StandardTooltip content={label}>
		<button
			aria-label={label}
			data-testid={testId}
			data-always-visible={alwaysVisible ? "true" : "false"}
			className={cn(
				"codicon p-0.5 rounded text-vscode-descriptionForeground hover:text-vscode-foreground",
				"hover:bg-vscode-list-hoverBackground",
				!alwaysVisible && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
				icon,
			)}
			onClick={(e) => {
				e.preventDefault()
				e.stopPropagation()
				onClick()
			}}
		/>
	</StandardTooltip>
)

/**
 * Fixed left sidebar: folders, then workspaces, then conversations
 * (kilocode_change). Folder/workspace titles start a new conversation; only the
 * chevron expands or collapses the nested list.
 */
export const ParallelRail = ({
	sessions,
	workspaces,
	folders,
	conversations,
	htmlApps = [],
	activeCommands = [],
	activeConversationId,
	currentFolderPath,
	selectedId,
	onSelect,
}: ParallelRailProps) => {
	const { t } = useAppTranslation()
	const [showArchived, setShowArchived] = useState(false)
	const [renamingId, setRenamingId] = useState<string | null>(null)
	const [renameDraft, setRenameDraft] = useState("")
	const [creatingForFolder, setCreatingForFolder] = useState<string | null>(null)
	const [workspaceName, setWorkspaceName] = useState("")
	const renameInputRef = useRef<HTMLInputElement>(null)
	const createInputRef = useRef<HTMLInputElement>(null)
	const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set())
	const [collapsedWorkspaces, setCollapsedWorkspaces] = useState<Set<string>>(new Set())
	const [collapsedHtmlApps, setCollapsedHtmlApps] = useState<Set<string>>(new Set())
	const [unreadConversationIds, setUnreadConversationIds] = useState<Set<string>>(new Set())
	const didStartupCollapse = useRef(false)
	// kilocode_change: conversations stay "seen as running" until their completedAt
	// marker actually arrives (possibly in a later broadcast frame), so the
	// running→completed transition can never be lost between two prop updates.
	const seenRunningRef = useRef<Set<string>>(new Set())
	const notifiedCompletedRef = useRef<Set<string>>(new Set())
	const [railWidth, setRailWidth] = useState(() => {
		try {
			const stored = Number(window.localStorage.getItem(RAIL_WIDTH_KEY))
			if (Number.isFinite(stored) && stored >= RAIL_MIN_WIDTH && stored <= RAIL_MAX_WIDTH) {
				return stored
			}
		} catch {
			// localStorage unavailable in some test environments
		}
		return RAIL_DEFAULT_WIDTH
	})
	const dragState = useRef<{ startX: number; startWidth: number } | null>(null)
	const railWidthRef = useRef(railWidth)
	railWidthRef.current = railWidth

	const sessionMatchesConversation = useCallback(
		(session: { sessionId?: string; taskId?: string }, conversation: ParallelConversation) =>
			session.sessionId === conversation.sessionId ||
			session.taskId === conversation.sessionId ||
			session.sessionId === conversation.id ||
			session.taskId === conversation.id,
		[],
	)

	const isLegacyRootSession = useCallback(
		(session: { sessionId?: string; taskId?: string; parentTaskId?: string }, conversation: ParallelConversation) =>
			session.parentTaskId === conversation.id &&
			session.taskId === session.sessionId &&
			!sessionMatchesConversation(session, conversation),
		[sessionMatchesConversation],
	)

	const runningConversationIds = useMemo(() => {
		const ids = new Set<string>()
		for (const conversation of conversations) {
			// kilocode_change: occupancy used to resurrect a settled
			// subagent as "running" while the Task was still on clineStack.
			// A green completedAt wins unless the session is running AND
			// completedAt was cleared by reopen/continuation.
			if (conversation.completedAt) {
				continue
			}
			if (
				sessions.some(
					(session) =>
						session.status === "running" &&
						(sessionMatchesConversation(session, conversation) ||
							isLegacyRootSession(session, conversation)),
				)
			) {
				ids.add(conversation.id)
			}
		}
		return ids
	}, [conversations, sessions, isLegacyRootSession, sessionMatchesConversation])
	const cancelledConversationIds = useMemo(() => {
		const ids = new Set<string>()
		for (const conversation of conversations) {
			if (
				sessions.some(
					(session) => session.status === "cancelled" && sessionMatchesConversation(session, conversation),
				)
			) {
				ids.add(conversation.id)
			}
		}
		return ids
	}, [conversations, sessions, sessionMatchesConversation])
	const waitingConversationIds = useMemo(() => {
		const ids = new Set<string>()
		for (const conversation of conversations) {
			if (
				sessions.some(
					(session) =>
						session.waitingForChildren &&
						(sessionMatchesConversation(session, conversation) ||
							isLegacyRootSession(session, conversation)),
				)
			) {
				ids.add(conversation.id)
			}
		}
		return ids
	}, [conversations, sessions, isLegacyRootSession, sessionMatchesConversation])
	const executingConversationIds = useMemo(() => {
		const ids = new Set(runningConversationIds)
		for (const id of waitingConversationIds) {
			ids.delete(id)
		}
		return ids
	}, [runningConversationIds, waitingConversationIds])
	const runningConversationKey = [...executingConversationIds, ...waitingConversationIds].sort().join("|")

	useEffect(() => {
		if (didStartupCollapse.current) {
			return
		}
		if (folders.length === 0) {
			return
		}
		didStartupCollapse.current = true
		const active = conversations.find((conversation) => conversation.id === activeConversationId)
		const activeFolder = active?.folderPath
		const activeWorkspace = active ? conversationWorkspacePath(active) : undefined
		const currentFolder = folders.find(
			(folder) => !folder.archivedAt && folder.kind !== "worktree" && folder.path === currentFolderPath,
		)
		const newestFolder = [...folders]
			.filter((folder) => !folder.archivedAt && folder.kind !== "worktree")
			.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0]
		const keepOpen = currentFolder?.path ?? activeFolder ?? newestFolder?.path
		setCollapsedFolders(
			new Set(
				folders
					.filter((folder) => !folder.archivedAt && folder.kind !== "worktree" && folder.path !== keepOpen)
					.map((folder) => folder.path),
			),
		)
		if (keepOpen) {
			setCollapsedWorkspaces((prev) => {
				const next = new Set(prev)
				for (const workspace of workspaces) {
					const parent = parentFolderForWorkspace(workspace, folders)
					if (parent !== keepOpen) {
						next.add(`${parent}::${workspace.path}`)
					} else if (activeWorkspace && workspace.path !== activeWorkspace) {
						next.add(`${parent}::${workspace.path}`)
					} else {
						next.delete(`${parent}::${workspace.path}`)
					}
				}
				if (activeWorkspace) {
					next.delete(`${keepOpen}::${activeWorkspace}`)
				}
				next.delete(`${keepOpen}::${keepOpen}`)
				return next
			})
		}
	}, [activeConversationId, conversations, currentFolderPath, folders, workspaces])

	useEffect(() => {
		const liveFolders = new Set(
			conversations
				.filter(
					(conversation) =>
						executingConversationIds.has(conversation.id) || waitingConversationIds.has(conversation.id),
				)
				.map((c) => c.folderPath),
		)
		if (liveFolders.size === 0) {
			return
		}
		setCollapsedFolders((prev) => {
			const next = new Set(prev)
			for (const folderPath of liveFolders) {
				next.delete(folderPath)
			}
			return next
		})
		setCollapsedWorkspaces((prev) => {
			const next = new Set(prev)
			for (const conversation of conversations) {
				if (!executingConversationIds.has(conversation.id) && !waitingConversationIds.has(conversation.id)) {
					continue
				}
				next.delete(`${conversation.folderPath}::${conversationWorkspacePath(conversation)}`)
			}
			return next
		})
	}, [conversations, runningConversationKey, executingConversationIds, waitingConversationIds])

	// kilocode_change start: auto-reveal the focused conversation
	// Opening a task from history focuses its conversation, but the startup
	// collapse keeps only one folder expanded and the running-conversation
	// effect only reveals running sessions. Without this reveal, a focused
	// non-running conversation stays hidden inside a collapsed folder and the
	// rail shows no focus at all. The ref records the last revealed id so a
	// user-initiated collapse after focusing is respected; re-focusing the
	// same conversation does not force it open again.
	const lastRevealedActiveRef = useRef<string | null>(null)
	useEffect(() => {
		if (!activeConversationId) {
			lastRevealedActiveRef.current = null
			return
		}
		// Wait until the startup collapse has settled so it cannot re-collapse
		// the folder this effect just expanded.
		if (!didStartupCollapse.current) {
			return
		}
		if (lastRevealedActiveRef.current === activeConversationId) {
			return
		}
		const active = conversations.find((conversation) => conversation.id === activeConversationId)
		if (!active) {
			// Conversations may arrive after the active id; retry when they load.
			return
		}
		lastRevealedActiveRef.current = activeConversationId
		const workspacePath = conversationWorkspacePath(active)
		setCollapsedFolders((prev) => {
			if (!prev.has(active.folderPath)) {
				return prev
			}
			const next = new Set(prev)
			next.delete(active.folderPath)
			return next
		})
		setCollapsedWorkspaces((prev) => {
			const key = `${active.folderPath}::${workspacePath}`
			if (!prev.has(key)) {
				return prev
			}
			const next = new Set(prev)
			next.delete(key)
			return next
		})
	}, [activeConversationId, conversations, folders])
	// kilocode_change end

	useEffect(() => {
		setUnreadConversationIds((prev) => {
			const next = new Set(prev)
			for (const conversation of conversations) {
				const wasRunning = seenRunningRef.current.has(conversation.id)
				const isRunning = runningConversationIds.has(conversation.id)
				if (isRunning) {
					// Remember the conversation as having run; do not drop this
					// marker when the running session disappears — completedAt may
					// arrive in a later broadcast frame.
					seenRunningRef.current.add(conversation.id)
					notifiedCompletedRef.current.delete(conversation.id)
				}
				if (
					wasRunning &&
					!isRunning &&
					conversation.completedAt &&
					conversation.id !== activeConversationId &&
					// Consume the transition exactly once per completion run.
					!notifiedCompletedRef.current.has(conversation.id)
				) {
					notifiedCompletedRef.current.add(conversation.id)
					next.add(conversation.id)
					seenRunningRef.current.delete(conversation.id)
				}
			}
			if (activeConversationId) {
				next.delete(activeConversationId)
			}
			return next
		})
	}, [activeConversationId, conversations, runningConversationKey, runningConversationIds])

	useEffect(() => {
		const onMove = (event: MouseEvent) => {
			if (!dragState.current) {
				return
			}
			const next = Math.min(
				RAIL_MAX_WIDTH,
				Math.max(RAIL_MIN_WIDTH, dragState.current.startWidth + (event.clientX - dragState.current.startX)),
			)
			setRailWidth(next)
		}
		const onUp = () => {
			if (!dragState.current) {
				return
			}
			dragState.current = null
			document.body.style.cursor = ""
			document.body.style.userSelect = ""
			try {
				window.localStorage.setItem(RAIL_WIDTH_KEY, String(railWidthRef.current))
			} catch {
				// ignore persistence failures
			}
		}
		window.addEventListener("mousemove", onMove)
		window.addEventListener("mouseup", onUp)
		return () => {
			window.removeEventListener("mousemove", onMove)
			window.removeEventListener("mouseup", onUp)
		}
	}, [])

	const toggleSet = (prev: Set<string>, key: string) => {
		const next = new Set(prev)
		if (next.has(key)) {
			next.delete(key)
		} else {
			next.add(key)
		}
		return next
	}

	const activeFolders = folders.filter((folder) => !folder.archivedAt && folder.kind !== "worktree")
	const archivedFolders = folders.filter((folder) => folder.archivedAt)
	const activeConversations = conversations.filter((c) => !c.archivedAt)
	const archivedConversations = conversations.filter((c) => c.archivedAt)

	const startRename = (conversation: ParallelConversation) => {
		setRenamingId(conversation.id)
		setRenameDraft(conversation.title ?? "")
		requestAnimationFrame(() => renameInputRef.current?.focus())
	}

	const commitRename = () => {
		if (renamingId) {
			vscode.postMessage({
				type: "parallel.renameConversation",
				text: renamingId,
				editedMessageContent: renameDraft,
			})
		}
		setRenamingId(null)
	}

	const submitCreateWorkspace = (folderPath: string) => {
		const name = workspaceName.trim()
		if (!name) {
			return
		}
		vscode.postMessage({
			type: "parallel.createWorkspace",
			text: name,
			values: { folderPath },
		})
		setCreatingForFolder(null)
		setWorkspaceName("")
	}

	const openNewConversation = (folderPath: string, workspacePath: string) => {
		vscode.postMessage({
			type: "parallel.newConversation",
			values: { folderPath, workspacePath },
		})
	}

	const openWorkspaceOrExisting = (folderPath: string, workspacePath: string, nested: ParallelConversation[]) => {
		const existing = nested.find((conversation) => conversation.sessionId) ?? nested[0]
		if (existing) {
			onSelect(`cv:${existing.id}`)
			return
		}
		openNewConversation(folderPath, workspacePath)
	}

	const resumeCancelledSession = resumeParallelSession

	const stopRunningSession = (sessionId: string) => {
		vscode.postMessage({ type: "parallelSession.stop", text: sessionId })
	}

	const renderSessionRow = (session: ParallelSession, nestedClass: string) => {
		const label = session.label || session.task
		const running = session.status === "running"
		const cancelled = session.status === "cancelled"
		return (
			<div
				key={session.sessionId}
				className="group relative flex w-full items-center min-w-0"
				data-testid="parallel-session-row">
				<button
					aria-label={label}
					onClick={() => onSelect(session.sessionId)}
					data-testid="parallel-rail-session"
					data-session-id={session.sessionId}
					data-running={session.status === "running" ? "true" : "false"}
					data-cancelled={cancelled ? "true" : "false"}
					className={cn(
						itemClass(selectedId === session.sessionId),
						nestedClass,
						running || cancelled ? "pr-14" : "group-hover:pr-14",
					)}>
					{running ? (
						<RunningRadialSpinner testId="parallel-session-running" />
					) : (
						<span className="codicon codicon-comment-discussion shrink-0" />
					)}
					<span className="truncate min-w-0 flex-1 whitespace-nowrap">{label}</span>
					{session.status && session.status !== "running" && (
						<span className={cn("w-1.5 h-1.5 rounded-full shrink-0", sessionStatusColor[session.status])} />
					)}
				</button>
				{(running || cancelled) && (
					<div className="absolute right-1 flex items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5">
						{running ? (
							<RowAction
								icon="codicon-debug-stop"
								label={t("chat:parallel.stop")}
								testId="parallel-session-stop"
								onClick={() => stopRunningSession(session.sessionId)}
							/>
						) : (
							<RowAction
								icon="codicon-debug-continue"
								label={t("chat:parallel.resume")}
								testId="parallel-session-resume"
								onClick={() => resumeCancelledSession(session.sessionId)}
							/>
						)}
					</div>
				)}
			</div>
		)
	}

	const renderConversationRow = (conversation: ParallelConversation, nestedClass: string) => {
		const conversationId = `cv:${conversation.id}`
		const conversationActive = activeConversationId === conversation.id
		const cancelled = cancelledConversationIds.has(conversation.id)
		const resumeSessionId = conversation.sessionId
		const label = conversation.title || t("chat:parallel.newChat")
		return (
			<div
				key={conversation.id}
				className="group relative flex w-full items-center min-w-0"
				data-testid="parallel-conversation-row">
				{renamingId === conversation.id ? (
					<input
						ref={renameInputRef}
						value={renameDraft}
						onChange={(e) => setRenameDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") {
								commitRename()
							} else if (e.key === "Escape") {
								setRenamingId(null)
							}
							e.stopPropagation()
						}}
						onBlur={commitRename}
						data-testid="parallel-conversation-rename-input"
						className={cn("w-full px-1.5 py-0.5 rounded text-xs", nestedClass)}
					/>
				) : (
					<>
						<div className="min-w-0 flex-1 overflow-hidden">
							<StandardTooltip
								content={
									<div className="max-w-[300px] text-xs">
										<div className="font-medium">{label}</div>
										<div className="opacity-70 font-mono break-all">
											{conversationWorkspacePath(conversation)}
										</div>
									</div>
								}>
								<button
									aria-label={label}
									onClick={() => {
										setUnreadConversationIds((prev) => {
											if (!prev.has(conversation.id)) {
												return prev
											}
											const next = new Set(prev)
											next.delete(conversation.id)
											return next
										})
										onSelect(conversationId)
									}}
									data-testid="parallel-rail-conversation"
									data-conversation-id={conversation.id}
									data-session-id={conversation.sessionId ?? ""}
									data-active={conversationActive}
									data-running={executingConversationIds.has(conversation.id) ? "true" : "false"}
									data-waiting={waitingConversationIds.has(conversation.id) ? "true" : "false"}
									data-cancelled={cancelled ? "true" : "false"}
									data-unread={unreadConversationIds.has(conversation.id) ? "true" : "false"}
									className={cn(
										itemClass(conversationActive),
										"w-full",
										nestedClass,
										cancelled ? "pr-14" : "group-hover:pr-14",
									)}>
									{waitingConversationIds.has(conversation.id) ? (
										<WaitingRadialSpinner />
									) : executingConversationIds.has(conversation.id) ? (
										<RunningRadialSpinner />
									) : (
										<span className="codicon codicon-comment-discussion shrink-0" />
									)}
									<span className="truncate min-w-0 flex-1 whitespace-nowrap">{label}</span>
									{cancelled && (
										<span
											className={cn(
												"w-1.5 h-1.5 rounded-full shrink-0",
												sessionStatusColor.cancelled,
											)}
										/>
									)}
									{unreadConversationIds.has(conversation.id) && (
										<span
											data-testid="parallel-conversation-unread"
											className="w-1.5 h-1.5 rounded-full shrink-0 bg-vscode-charts-green"
										/>
									)}
								</button>
							</StandardTooltip>
						</div>
						<div
							className={cn(
								"absolute right-1 items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5",
								cancelled ? "flex" : "hidden group-hover:flex",
							)}>
							{cancelled && resumeSessionId && (
								<RowAction
									icon="codicon-debug-continue"
									label={t("chat:parallel.resume")}
									testId="parallel-conversation-resume"
									onClick={() => resumeCancelledSession(resumeSessionId)}
								/>
							)}
							<RowAction
								icon="codicon-copy"
								label={t("chat:parallel.fork")}
								testId="parallel-conversation-fork"
								onClick={() =>
									vscode.postMessage({ type: "parallel.forkConversation", text: conversation.id })
								}
							/>
							<RowAction
								icon="codicon-edit"
								label={t("chat:parallel.rename")}
								testId="parallel-conversation-rename"
								onClick={() => startRename(conversation)}
							/>
							<RowAction
								icon="codicon-archive"
								label={t("chat:parallel.archive")}
								testId="parallel-conversation-archive"
								onClick={() =>
									vscode.postMessage({
										type: "parallel.archiveConversation",
										text: conversation.id,
										archived: true,
									})
								}
							/>
						</div>
					</>
				)}
			</div>
		)
	}

	const renderWorkspace = (folder: ParallelFolder, workspace: ParallelWorkspace | "main") => {
		const isMain = workspace === "main"
		const workspacePath = isMain ? folder.path : workspace.path
		const workspaceName = isMain ? PARALLEL_MAIN_WORKSPACE : workspace.name
		const collapseKey = `${folder.path}::${workspacePath}`
		const collapsed = collapsedWorkspaces.has(collapseKey)
		const status = isMain ? undefined : workspace.status
		const nestedConversations = activeConversations.filter(
			(conversation) =>
				samePath(conversation.folderPath, folder.path) &&
				samePath(conversationWorkspacePath(conversation), workspacePath),
		)
		const nestedSessions = sessions.filter((session) => {
			if (
				!session.parentTaskId ||
				session.taskId === session.sessionId ||
				session.parentTaskId === session.taskId ||
				session.parentTaskId === session.sessionId ||
				activeConversations.some((conversation) => sessionMatchesConversation(session, conversation))
			) {
				return false
			}
			return nestedConversations.some(
				(conversation) =>
					session.parentTaskId === conversation.id || session.parentTaskId === conversation.sessionId,
			)
		})
		const workspaceActive = nestedConversations.some((conversation) => conversation.id === activeConversationId)
		return (
			<div
				key={collapseKey}
				className="flex flex-col gap-0.5"
				data-testid="parallel-workspace-row"
				data-workspace-path={workspacePath}>
				<div className="group relative flex w-full items-center min-w-0 pl-3">
					<button
						aria-label={t("chat:parallel.toggleWorkspace")}
						aria-expanded={!collapsed}
						data-testid="parallel-workspace-toggle"
						className="codicon p-1 rounded text-vscode-descriptionForeground hover:bg-vscode-list-hoverBackground shrink-0"
						onClick={(event) => {
							event.stopPropagation()
							setCollapsedWorkspaces((prev) => toggleSet(prev, collapseKey))
						}}>
						<span className={cn("codicon", collapsed ? "codicon-chevron-right" : "codicon-chevron-down")} />
					</button>
					<div className="min-w-0 flex-1 overflow-hidden">
						<StandardTooltip
							content={
								<div className="max-w-[320px] text-xs">
									<div className="font-medium">
										{isMain ? t("chat:parallel.mainWorkspace") : workspaceName}
									</div>
									<div className="font-mono opacity-70 break-all">{workspacePath}</div>
									{status && (
										<div className="opacity-70">{t(`chat:parallel.workspaceStatus.${status}`)}</div>
									)}
								</div>
							}>
							<button
								aria-label={isMain ? t("chat:parallel.mainWorkspace") : workspaceName}
								onClick={() => openWorkspaceOrExisting(folder.path, workspacePath, nestedConversations)}
								data-testid="parallel-rail-workspace"
								data-workspace={workspaceName}
								className={cn(itemClass(workspaceActive), "w-full pl-1 group-hover:pr-14")}>
								<span className="codicon codicon-repo shrink-0" />
								<span className="truncate min-w-0 flex-1 whitespace-nowrap">
									{isMain ? t("chat:parallel.mainWorkspace") : workspaceName}
								</span>
								{status && (
									<span
										className={cn(
											"w-1.5 h-1.5 rounded-full shrink-0",
											workspaceStatusColor[status] ?? "bg-vscode-descriptionForeground/50",
										)}
									/>
								)}
							</button>
						</StandardTooltip>
					</div>
					<div className="absolute right-1 z-20 flex items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5 pointer-events-auto">
						<RowAction
							icon="codicon-gist-fork"
							label={t("chat:parallel.forkWorkspace")}
							testId="parallel-workspace-fork"
							onClick={() =>
								vscode.postMessage({
									type: "parallel.forkWorkspace",
									text: workspaceName,
									values: { folderPath: folder.path },
								})
							}
						/>
						{isMain ? (
							<RowAction
								icon="codicon-clear-all"
								label={t("chat:parallel.purgeNonMainWorkspaces")}
								testId="parallel-workspace-purge-non-main"
								alwaysVisible
								onClick={() =>
									vscode.postMessage({
										type: "parallel.purgeNonMainWorkspaces",
										values: { folderPath: folder.path },
									})
								}
							/>
						) : (
							<RowAction
								icon="codicon-trash"
								label={t("chat:parallel.deleteWorkspace")}
								testId="parallel-workspace-delete"
								onClick={() =>
									vscode.postMessage({
										type: "parallel.deleteWorkspace",
										text: workspaceName,
										values: { folderPath: folder.path },
									})
								}
							/>
						)}
					</div>
				</div>
				{!collapsed && (
					<>
						{nestedConversations.map((conversation) => renderConversationRow(conversation, "pl-16"))}
						{nestedSessions.map((session) => renderSessionRow(session, "pl-16"))}
					</>
				)}
			</div>
		)
	}

	return (
		<div
			data-testid="parallel-rail"
			style={{ width: railWidth }}
			className="relative shrink-0 flex flex-col border-r border-vscode-panel-border bg-vscode-sideBar-background overflow-y-auto">
			<div
				className="px-1 pt-2 pb-1 flex flex-col gap-0.5 border-b border-vscode-panel-border"
				data-testid="parallel-background-commands">
				<span className="px-2 text-[11px] font-semibold uppercase tracking-wide text-vscode-descriptionForeground">
					{t("chat:parallel.activeCommands")}
				</span>
				{activeCommands.length === 0 ? (
					<span
						className="px-2 text-[11px] text-vscode-descriptionForeground"
						data-testid="parallel-no-active-commands">
						{t("chat:parallel.noActiveCommands")}
					</span>
				) : (
					activeCommands.map((cmd) => (
						<div
							key={`${cmd.taskId}:${cmd.executionId}`}
							className="flex items-start gap-1 px-1 min-w-0"
							data-testid="parallel-active-command">
							<div className="flex-1 min-w-0 flex flex-col">
								<span
									className="truncate font-mono text-[11px] leading-4 text-vscode-foreground"
									data-testid="parallel-command-script">
									{commandScriptName(cmd.command, cmd.cmdline)}
									{typeof cmd.pid === "number" ? ` pid=${cmd.pid}` : ""}
								</span>
								{cmd.purpose ? (
									<span
										className="truncate text-[10px] leading-4 text-vscode-descriptionForeground"
										data-testid="parallel-command-purpose">
										{cmd.purpose}
									</span>
								) : null}
							</div>
							<StandardTooltip content={t("chat:parallel.killCommand")}>
								<button
									aria-label={t("chat:parallel.killCommand")}
									className="codicon codicon-trash p-1 rounded hover:bg-vscode-list-hoverBackground shrink-0"
									data-testid="parallel-kill-command"
									onClick={(e) => {
										e.preventDefault()
										e.stopPropagation()
										vscode.postMessage({
											type: "terminalOperation",
											terminalOperation: "abort",
											taskId: cmd.taskId,
											executionId: cmd.executionId,
										})
									}}
								/>
							</StandardTooltip>
						</div>
					))
				)}
			</div>

			<div className="flex items-center gap-1 px-2 pt-1 pb-1" data-testid="parallel-rail-folder-actions">
				<span className="flex-1 text-[11px] font-semibold uppercase tracking-wide text-vscode-descriptionForeground">
					{t("chat:parallel.appTitle")}
				</span>
				<StandardTooltip content={t("chat:parallel.newConversation")}>
					<button
						aria-label={t("chat:parallel.newConversation")}
						className="codicon codicon-add p-1 rounded hover:bg-vscode-list-hoverBackground"
						data-testid="parallel-new-conversation"
						onClick={() => vscode.postMessage({ type: "parallel.newConversation" })}
					/>
				</StandardTooltip>
				<StandardTooltip content={t("chat:parallel.openFolder")}>
					<button
						aria-label={t("chat:parallel.openFolder")}
						className="codicon codicon-new-folder p-1 rounded hover:bg-vscode-list-hoverBackground"
						data-testid="parallel-open-folder"
						onClick={() => vscode.postMessage({ type: "parallel.openFolder" })}
					/>
				</StandardTooltip>
			</div>

			<div className="px-1 pt-1 flex flex-col gap-0.5 pb-2">
				{activeFolders.map((folder) => {
					const folderWorkspaces = workspaces.filter((workspace) =>
						samePath(parentFolderForWorkspace(workspace, folders), folder.path),
					)
					const folderHtmlApps = htmlApps.filter((app) => {
						const home = htmlAppHomeFolder(app, activeFolders)
						if (samePath(home, folder.path)) {
							return true
						}
						return !home && samePath(folder.path, currentFolderPath ?? undefined)
					})
					const folderCollapsed = collapsedFolders.has(folder.path)
					const htmlAppsCollapsed = collapsedHtmlApps.has(folder.path)
					return (
						<div key={folder.path} className="flex flex-col gap-0.5">
							<div className="group relative flex w-full items-center min-w-0">
								<button
									aria-label={t("chat:parallel.toggleFolder")}
									aria-expanded={!folderCollapsed}
									data-testid="parallel-rail-folder"
									data-kind={folder.kind}
									data-folder-path={folder.path}
									className="codicon p-1 rounded text-vscode-descriptionForeground hover:bg-vscode-list-hoverBackground shrink-0"
									onClick={(event) => {
										event.stopPropagation()
										setCollapsedFolders((prev) => toggleSet(prev, folder.path))
									}}>
									<span
										className={cn(
											"codicon",
											folderCollapsed ? "codicon-chevron-right" : "codicon-chevron-down",
										)}
									/>
								</button>
								<div className="min-w-0 flex-1 overflow-hidden">
									<StandardTooltip
										content={
											<div className="max-w-[320px] text-xs">
												<div className="font-medium">{folder.name}</div>
												<div className="font-mono opacity-70 break-all">{folder.path}</div>
											</div>
										}>
										<button
											aria-label={folder.name}
											onClick={() => openNewConversation(folder.path, folder.path)}
											data-testid="parallel-rail-folder-name"
											data-folder-path={folder.path}
											className={cn(itemClass(false), "w-full pl-1 group-hover:pr-14")}>
											<span className="codicon codicon-folder shrink-0" />
											<span className="truncate min-w-0 flex-1 whitespace-nowrap">
												{folder.name}
											</span>
										</button>
									</StandardTooltip>
								</div>
								<div className="absolute right-1 hidden group-hover:flex items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5">
									<RowAction
										icon="codicon-gist-new"
										label={t("chat:parallel.createWorkspace")}
										testId="parallel-folder-create-workspace"
										onClick={() => {
											setWorkspaceName("")
											setCreatingForFolder(folder.path)
											requestAnimationFrame(() => createInputRef.current?.focus())
										}}
									/>
									<RowAction
										icon="codicon-archive"
										label={t("chat:parallel.archive")}
										testId="parallel-folder-archive"
										onClick={() =>
											vscode.postMessage({
												type: "parallel.archiveFolder",
												text: folder.path,
												archived: true,
											})
										}
									/>
								</div>
							</div>
							{creatingForFolder === folder.path && (
								<div
									data-testid="parallel-folder-create-workspace-form"
									className="flex items-center gap-1 ml-6 mr-1 mb-1">
									<input
										ref={createInputRef}
										value={workspaceName}
										onChange={(e) => setWorkspaceName(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												submitCreateWorkspace(folder.path)
											} else if (e.key === "Escape") {
												setCreatingForFolder(null)
											}
											e.stopPropagation()
										}}
										placeholder={t("chat:parallel.workspaceNamePlaceholder")}
										aria-label={t("chat:parallel.workspaceNamePlaceholder")}
										data-testid="parallel-folder-create-workspace-input"
										className="flex-1 px-1.5 py-0.5 rounded text-xs bg-vscode-input-background text-vscode-inputForeground border border-vscode-inputBorder outline-none focus:border-vscode-focusBorder"
									/>
									<button
										aria-label={t("chat:parallel.createWorkspaceConfirm")}
										data-testid="parallel-folder-create-workspace-confirm"
										disabled={!workspaceName.trim()}
										className="px-1.5 py-0.5 rounded text-xs bg-vscode-buttonBackground text-vscode-buttonForeground disabled:opacity-50"
										onClick={() => submitCreateWorkspace(folder.path)}>
										{t("chat:parallel.createWorkspaceConfirm")}
									</button>
								</div>
							)}
							{!folderCollapsed && (
								<>
									<div
										className="flex flex-col gap-0.5"
										data-testid="parallel-rail-html-apps"
										data-folder-path={folder.path}>
										<div className="group relative flex w-full items-center min-w-0 pl-3">
											<button
												aria-label={t("chat:parallel.toggleHtmlApps")}
												aria-expanded={!htmlAppsCollapsed}
												data-testid="parallel-rail-html-apps-toggle"
												className="codicon p-1 rounded text-vscode-descriptionForeground hover:bg-vscode-list-hoverBackground shrink-0"
												onClick={(event) => {
													event.stopPropagation()
													setCollapsedHtmlApps((prev) => toggleSet(prev, folder.path))
												}}>
												<span
													className={cn(
														"codicon",
														htmlAppsCollapsed
															? "codicon-chevron-right"
															: "codicon-chevron-down",
													)}
												/>
											</button>
											<span
												data-testid="parallel-rail-html-apps-name"
												className="min-w-0 flex-1 truncate whitespace-nowrap px-1 py-1.5 text-xs text-vscode-foreground">
												{t("chat:parallel.htmlApps")}
											</span>
										</div>
										{!htmlAppsCollapsed &&
											folderHtmlApps.map((app) => (
												<button
													key={app.path}
													type="button"
													data-testid="parallel-rail-html-app"
													data-html-path={app.path}
													className={cn(itemClass(false), "pl-16")}
													onClick={() =>
														vscode.postMessage({ type: "openHtmlApp", text: app.path })
													}>
													<span className="codicon codicon-globe shrink-0" />
													<span className="truncate min-w-0 flex-1 whitespace-nowrap">
														{app.name}
													</span>
												</button>
											))}
									</div>
									{renderWorkspace(folder, "main")}
									{folderWorkspaces.map((workspace) => renderWorkspace(folder, workspace))}
								</>
							)}
						</div>
					)
				})}
			</div>

			{(archivedFolders.length > 0 || archivedConversations.length > 0) && (
				<div className="px-1 pb-3 flex flex-col gap-0.5 mt-auto">
					<button
						data-testid="parallel-archived-toggle"
						onClick={() => setShowArchived((prev) => !prev)}
						className="flex items-center gap-1 px-2 py-1 rounded text-[11px] uppercase tracking-wide text-vscode-descriptionForeground hover:bg-vscode-list-hoverBackground">
						<span
							className={cn(
								"codicon shrink-0 transition-transform",
								showArchived ? "codicon-chevron-down" : "codicon-chevron-right",
							)}
						/>
						{t("chat:parallel.archived")}
					</button>
					{showArchived && (
						<>
							{archivedFolders.map((folder) => (
								<div key={folder.path} className="group relative flex w-full items-center min-w-0">
									<button
										data-testid="parallel-archived-folder"
										className={cn(itemClass(false), "pr-8 opacity-70")}>
										<span className="codicon codicon-folder shrink-0" />
										<span className="truncate min-w-0 flex-1 whitespace-nowrap">{folder.name}</span>
									</button>
									<div className="absolute right-1 hidden group-hover:flex items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5">
										<RowAction
											icon="codicon-discard"
											label={t("chat:parallel.unarchive")}
											testId="parallel-archived-folder-unarchive"
											onClick={() =>
												vscode.postMessage({
													type: "parallel.archiveFolder",
													text: folder.path,
													archived: false,
												})
											}
										/>
									</div>
								</div>
							))}
							{archivedConversations.map((conversation) => (
								<div key={conversation.id} className="group relative flex w-full items-center min-w-0">
									<button
										data-testid="parallel-archived-conversation"
										className={cn(itemClass(false), "pr-8 opacity-70")}>
										<span className="codicon codicon-comment-discussion shrink-0" />
										<span className="truncate min-w-0 flex-1 whitespace-nowrap">
											{conversation.title || t("chat:parallel.newChat")}
										</span>
									</button>
									<div className="absolute right-1 hidden group-hover:flex items-center gap-0.5 rounded bg-vscode-sideBar-background px-0.5">
										<RowAction
											icon="codicon-discard"
											label={t("chat:parallel.unarchive")}
											testId="parallel-archived-conversation-unarchive"
											onClick={() =>
												vscode.postMessage({
													type: "parallel.archiveConversation",
													text: conversation.id,
													archived: false,
												})
											}
										/>
									</div>
								</div>
							))}
						</>
					)}
				</div>
			)}
			<div
				data-testid="parallel-rail-resize"
				role="separator"
				aria-orientation="vertical"
				aria-label={t("chat:parallel.resizeRail")}
				className="absolute top-0 right-0 h-full w-1.5 cursor-col-resize hover:bg-vscode-focusBorder/50"
				onMouseDown={(event) => {
					event.preventDefault()
					dragState.current = { startX: event.clientX, startWidth: railWidth }
					document.body.style.cursor = "col-resize"
					document.body.style.userSelect = "none"
				}}
			/>
		</div>
	)
}
