// kilocode_change - new file
import { vscode } from "@src/utils/vscode"

const CHAT_DRAFT_KEY = "chatDraft"

function asRecord(value: unknown): Record<string, unknown> {
	return value && typeof value === "object" ? { ...(value as Record<string, unknown>) } : {}
}

export function readChatDraft(): string {
	if (typeof vscode.getState !== "function") {
		return ""
	}
	const value = asRecord(vscode.getState())[CHAT_DRAFT_KEY]
	return typeof value === "string" ? value : ""
}

export function writeChatDraft(value: string): void {
	if (typeof vscode.getState !== "function" || typeof vscode.setState !== "function") {
		return
	}
	const next = asRecord(vscode.getState())
	if (value) {
		next[CHAT_DRAFT_KEY] = value
	} else {
		delete next[CHAT_DRAFT_KEY]
	}
	vscode.setState(next)
}
