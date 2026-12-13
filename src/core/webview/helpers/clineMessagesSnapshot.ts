// kilocode_change - new file
import type { ClineMessage } from "@roo-code/types"

/**
 * Host-side cursor for whether a coalesced state snapshot must carry the full
 * clineMessages array. Incremental rows travel through messageUpdated; repeating
 * the 7k-row JSON blob on every settings post is the renderer heap amplifier.
 * Do not fingerprint message contents.
 */
export function extractTaskMessage(
	messages: readonly ClineMessage[] | undefined,
	options?: { startIndex?: number },
): ClineMessage | undefined {
	const first = messages?.[0]
	if (!first || first.type !== "say") {
		return undefined
	}
	if (first.say === "task") {
		return first
	}
	// Legacy cold-start seeds used say:"text" for the user prompt. A recycled
	// tail page also starts with say:"text"; that row is never the title.
	if (first.say === "text" && (options?.startIndex ?? 0) === 0) {
		return { ...first, say: "task" }
	}
	return undefined
}

export function clineMessagesSnapshotCursor(input: {
	pendingNewConversation?: boolean
	taskId?: string
	instanceId?: string
	epoch?: number
}): string {
	if (input.pendingNewConversation || !input.taskId || !input.instanceId) {
		return "empty"
	}

	return `${input.taskId}:${input.instanceId}:${input.epoch ?? 0}`
}

export function shouldPostClineMessages(
	force: boolean,
	cursor: string,
	lastCursor: string | undefined,
): boolean {
	return force || cursor !== lastCursor
}

export function shouldPreserveTranscriptForMissingFocusedTask(input: {
	pendingNewConversation?: boolean
	focusedConversationId?: string
	hasFocusedTask: boolean
}): boolean {
	return !input.pendingNewConversation && Boolean(input.focusedConversationId) && !input.hasFocusedTask
}

/**
 * A bound conversation whose in-memory Task was aborted, evicted, or recycled
 * still has ui_messages.json. Posting `clineMessages: []` paints the start page
 * on every long-running chat. Load the persisted tail instead.
 */
export function shouldLoadPersistedTranscript(input: {
	pendingNewConversation?: boolean
	focusedSessionId?: string
	memoryCount: number
}): boolean {
	return !input.pendingNewConversation && Boolean(input.focusedSessionId) && input.memoryCount <= 0
}

/**
 * Cancel/abort clears in-memory rows and bumps epoch before the replacement
 * Task finishes resume. Posting `clineMessages: []` in that window wipes the
 * chat body, leaves the leftover rail, and makes the next send look like a
 * new conversation. Omit the array so the webview keeps the resident page.
 */
export function shouldOmitEmptyBoundTranscript(input: {
	pendingNewConversation?: boolean
	focusedSessionId?: string
	memoryCount: number
	persistedAvailable: boolean
}): boolean {
	return (
		!input.pendingNewConversation &&
		Boolean(input.focusedSessionId) &&
		input.memoryCount <= 0 &&
		!input.persistedAvailable
	)
}
