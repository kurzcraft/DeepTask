/**
 * Gemini 4 (and similar non-official-harness models) sometimes copy the
 * previous tool result into a chat `text` part instead of issuing the next
 * native tool call. The host never formats `Tool result for <name>`; that
 * string is model-authored. Detect it so the chat window and continuity
 * anchor can drop the dump instead of showing JSON to the user.
 *
 * Field 2026-12-15 Scientist export: assistant turns were exactly
 * `[Tool result for write_to_file]: {"path":"...","operation":"created",...}`
 * and the 15s condense fallback then promoted that dump to the continuity
 * anchor because `/^\[Tool [^\]]+:/` stops at the first `]`.
 */
export function looksLikeLeakedToolText(text: string): boolean {
	const trimmed = text.trim()
	if (!trimmed) {
		return false
	}
	if (trimmed.startsWith("[Tool result:")) {
		return true
	}
	if (trimmed.startsWith("[Tool result for ")) {
		return true
	}
	if (trimmed.startsWith("[Tool Use:")) {
		return true
	}
	if (trimmed.startsWith("```tool_call")) {
		return true
	}
	// `[Tool result for write_to_file]: {...}` — `]` comes before `:`.
	if (/^\[Tool [^\n\]]+\]:/.test(trimmed)) {
		return true
	}
	if (/^\[Tool [^\]]+:/.test(trimmed)) {
		return true
	}
	return false
}
