// kilocode_change - new file
import { vscode } from "@src/utils/vscode"

const CHAT_DRAFT_KEY = "chatDraft"
const CHAT_DRAFTS_KEY = "chatDrafts"
const CHAT_DRAFT_ID_KEY = "chatDraftConversationId"

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {}
}

function asDraftMap(value: unknown): Record<string, string> {
	if (!value || typeof value !== "object") {
		return {}
	}
	const next: Record<string, string> = {}
	for (const [id, draft] of Object.entries(value as Record<string, unknown>)) {
		if (typeof draft === "string") {
			next[id] = draft
		}
	}
	return next
}

function globalDraft(state: Record<string, unknown>): string {
	return typeof state[CHAT_DRAFT_KEY] === "string" ? state[CHAT_DRAFT_KEY] : ""
}

/**
 * Recycle remount (no id yet) restores the last focused composer.
 * A known conversation id restores that conversation's own draft so an empty
 * sibling cannot inherit the previous chat's unsent text.
 */
export function readChatDraft(conversationId?: string): string {
	if (typeof vscode.getState !== "function") {
		return ""
	}
	const state = asRecord(vscode.getState())
	const fallback = globalDraft(state)
	if (!conversationId) {
		return fallback
	}
	const drafts = asDraftMap(state[CHAT_DRAFTS_KEY])
	if (typeof drafts[conversationId] === "string") {
		return drafts[conversationId]
	}
	const lastId = state[CHAT_DRAFT_ID_KEY]
	if (lastId === conversationId || lastId === undefined) {
		return fallback
	}
	return ""
}

export function writeChatDraft(value: string, conversationId?: string): void {
	if (typeof vscode.getState !== "function" || typeof vscode.setState !== "function") {
		return
	}
	const next = asRecord(vscode.getState())
	if (value) {
		next[CHAT_DRAFT_KEY] = value
	} else {
		delete next[CHAT_DRAFT_KEY]
	}
	if (conversationId) {
		next[CHAT_DRAFT_ID_KEY] = conversationId
		const drafts = asDraftMap(next[CHAT_DRAFTS_KEY])
		if (value) {
			drafts[conversationId] = value
		} else {
			delete drafts[conversationId]
		}
		next[CHAT_DRAFTS_KEY] = drafts
	}
	vscode.setState(next)
}
