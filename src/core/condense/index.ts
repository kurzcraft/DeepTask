import Anthropic from "@anthropic-ai/sdk"
import crypto from "crypto"

import { TelemetryService } from "@roo-code/telemetry"

import { t } from "../../i18n"
import { ApiHandler, SingleCompletionHandler } from "../../api"
import { ApiMessage } from "../task-persistence/apiMessages"
import { maybeRemoveImageBlocks } from "../../api/transform/image-cleaning"
import { findLast } from "../../shared/array"
import { looksLikeLeakedToolText } from "../assistant-message/leakedToolText"

/**
 * Checks if a message contains tool_result blocks.
 * For native tools protocol, user messages with tool_result blocks require
 * corresponding tool_use blocks from the previous assistant turn.
 */
function isContentBlockArray(
	content: ApiMessage["content"],
): content is Anthropic.Messages.ContentBlockParam[] {
	return Array.isArray(content)
}

function hasToolResultBlocks(message: ApiMessage): boolean {
	if (message.role !== "user" || !isContentBlockArray(message.content)) {
		return false
	}
	return message.content.some((block) => block.type === "tool_result")
}

/**
 * Gets the tool_use blocks from a message.
 */
function getToolUseBlocks(message: ApiMessage): Anthropic.Messages.ToolUseBlock[] {
	if (message.role !== "assistant" || !isContentBlockArray(message.content)) {
		return []
	}
	return message.content.filter((block) => block.type === "tool_use") as Anthropic.Messages.ToolUseBlock[]
}

/**
 * Gets the tool_result blocks from a message.
 */
function getToolResultBlocks(message: ApiMessage): Anthropic.ToolResultBlockParam[] {
	if (message.role !== "user" || !isContentBlockArray(message.content)) {
		return []
	}
	return message.content.filter((block): block is Anthropic.ToolResultBlockParam => block.type === "tool_result")
}

/**
 * Finds a tool_use block by ID in a message.
 */
function findToolUseBlockById(message: ApiMessage, toolUseId: string): Anthropic.Messages.ToolUseBlock | undefined {
	if (message.role !== "assistant" || !isContentBlockArray(message.content)) {
		return undefined
	}
	return message.content.find(
		(block): block is Anthropic.Messages.ToolUseBlock => block.type === "tool_use" && block.id === toolUseId,
	)
}

function hasToolUseBlocks(message: ApiMessage): boolean {
	return getToolUseBlocks(message).length > 0
}

// Enumerable so object-spread sanitizers keep the index. Never persisted:
// summarizeConversation writes tags onto the original `messages` array, not
// these local copies. A Symbol was dropped by `{...message}` after flatten.
const CONDENSE_STORAGE_INDEX = "_dtCondenseStorageIndex"

function getCondenseStorageIndex(message: ApiMessage): number {
	const value = (message as ApiMessage & { [CONDENSE_STORAGE_INDEX]?: unknown })[CONDENSE_STORAGE_INDEX]
	return typeof value === "number" && value >= 0 ? value : -1
}

function attachCondenseStorageIndex(message: ApiMessage, index: number): ApiMessage {
	return Object.assign({}, message, { [CONDENSE_STORAGE_INDEX]: index })
}

function getToolResultContentText(block: Anthropic.ToolResultBlockParam): string {
	if (typeof block.content === "string") {
		return block.content
	}
	if (!Array.isArray(block.content)) {
		return block.content == null ? "" : JSON.stringify(block.content)
	}
	return block.content.map((item) => (item.type === "text" ? item.text || "" : "")).join("\n")
}

function withToolResultContentText(
	block: Anthropic.ToolResultBlockParam,
	text: string,
): Anthropic.ToolResultBlockParam {
	if (typeof block.content === "string" || !Array.isArray(block.content)) {
		return { ...block, content: text }
	}
	const otherBlocks = block.content.filter((item) => item.type !== "text")
	return {
		...block,
		content: [{ type: "text" as const, text }, ...otherBlocks],
	}
}

function truncateToolResultText(text: string, maxChars: number): string {
	if (text.length <= maxChars) {
		return text
	}
	const marker = "\n[Truncated stale tool result]\n"
	const budget = Math.max(0, maxChars - marker.length)
	// Keep a short head so the command is identifiable, then the tail so
	// LOG=/EXIT= and other verdicts still reach the model.
	const headChars = Math.min(Math.floor(budget * 0.2), 800)
	const tailChars = Math.max(0, budget - headChars)
	return `${text.slice(0, headChars)}${marker}${text.slice(-tailChars)}`
}

/** Keep the newest tool_result nearly intact; older dumps caused 32k→200k rebound. */
export const KEEP_RECENT_TOOL_RESULTS = 2
export const MOST_RECENT_TOOL_RESULT_MAX_CHARS = 24_000
export const RECENT_TOOL_RESULT_MAX_CHARS = 8_000
export const STALE_TOOL_RESULT_MAX_CHARS = 500

/**
 * Request-time compaction of tool_result bodies. Storage is unchanged.
 * After a successful condense the next call is ~32k, then raw tool dumps
 * restack to the 200k limit in ~30 turns (field 2026-12-16: 56 results /
 * 416k chars since the last summary). Cap everything except the newest
 * one or two results so later requests stay well under the window.
 */
export function compactStaleToolResults(messages: ApiMessage[]): ApiMessage[] {
	const toolResultIndexes: number[] = []
	for (let index = 0; index < messages.length; index++) {
		if (hasToolResultBlocks(messages[index])) {
			toolResultIndexes.push(index)
		}
	}
	if (toolResultIndexes.length === 0) {
		return messages
	}

	const mostRecentIndex = toolResultIndexes[toolResultIndexes.length - 1]
	const recentIndex = toolResultIndexes.length >= KEEP_RECENT_TOOL_RESULTS
		? toolResultIndexes[toolResultIndexes.length - 2]
		: -1

	return messages.map((message, index) => {
		if (!hasToolResultBlocks(message) || !isContentBlockArray(message.content)) {
			return message
		}
		const maxChars =
			index === mostRecentIndex
				? MOST_RECENT_TOOL_RESULT_MAX_CHARS
				: index === recentIndex
					? RECENT_TOOL_RESULT_MAX_CHARS
					: STALE_TOOL_RESULT_MAX_CHARS
		let changed = false
		const content = message.content.map((block) => {
			if (block.type !== "tool_result") {
				return block
			}
			const text = getToolResultContentText(block)
			if (text.length <= maxChars) {
				return block
			}
			changed = true
			return withToolResultContentText(block, truncateToolResultText(text, maxChars))
		})
		return changed ? { ...message, content } : message
	})
}

export function sanitizeNativeToolHistory(messages: ApiMessage[]): ApiMessage[] {
	const sanitized: ApiMessage[] = []

	for (let index = 0; index < messages.length; index++) {
		const message = messages[index]

		if (hasToolResultBlocks(message) && isContentBlockArray(message.content)) {
			const previousToolUseIds = new Set(
				getToolUseBlocks(sanitized.at(-1) ?? ({} as ApiMessage)).map((block) => block.id),
			)
			// A user turn may mix matching results, orphaned results, and prose.
			// Drop only unmatched tool_result blocks so later user instructions survive.
			const filteredContent = message.content.filter(
				(block) => block.type !== "tool_result" || previousToolUseIds.has(block.tool_use_id),
			)
			if (filteredContent.length === 0) {
				continue
			}
			sanitized.push({ ...message, content: filteredContent })
			continue
		}

		if (hasToolUseBlocks(message) && isContentBlockArray(message.content)) {
			const nextToolResultIds = new Set(
				getToolResultBlocks(messages[index + 1] ?? ({} as ApiMessage)).map((block) => block.tool_use_id),
			)
			// Unmatched tool_use must not leak to strict providers, but dropping the
			// whole assistant turn also deletes interleaved text and corrupts the next
			// request into reciting the opening sentence.
			const filteredContent = message.content.filter(
				(block) => block.type !== "tool_use" || nextToolResultIds.has(block.id),
			)
			if (filteredContent.length === 0) {
				continue
			}
			sanitized.push({ ...message, content: filteredContent })
			continue
		}

		sanitized.push(message)
	}

	return sanitized
}

/**
 * Gets reasoning blocks from a message's content array.
 * Task stores reasoning as {type: "reasoning", text: "..."} blocks,
 * which convertToR1Format and convertToZAiFormat already know how to extract.
 */
function getReasoningBlocks(message: ApiMessage): Anthropic.Messages.ContentBlockParam[] {
	if (message.role !== "assistant" || !isContentBlockArray(message.content)) {
		return []
	}
	// Filter for reasoning blocks and cast to ContentBlockParam (the type field is compatible)
	return message.content.filter((block) => (block as any).type === "reasoning") as any[]
}

/**
 * Removes hidden/provider-specific reasoning from the request sent to the
 * summarization model. Condensation is a separate summarization task and must
 * never replay chain-of-thought or encrypted reasoning metadata.
 */
function sanitizeMessagesForCondensing(messages: ApiMessage[]): ApiMessage[] {
	return messages.flatMap((message) => {
		if (message.type === "reasoning") {
			return []
		}

		if (message.role !== "assistant") {
			return [message]
		}

		const content = message.content
		const visibleContent =
			typeof content === "string" ? content : content?.filter((block) => (block as any).type !== "reasoning")

		const sanitizedMessage = { ...message } as ApiMessage & {
			reasoning_details?: unknown
			reasoning_content?: unknown
			encrypted_content?: unknown
			thoughtSignature?: unknown
			reasoning?: unknown
		}
		delete sanitizedMessage.reasoning_details
		delete sanitizedMessage.reasoning_content
		delete sanitizedMessage.encrypted_content
		delete sanitizedMessage.thoughtSignature
		delete sanitizedMessage.reasoning

		if (Array.isArray(visibleContent)) {
			if (visibleContent.length === 0) {
				return []
			}
			sanitizedMessage.content = visibleContent as ApiMessage["content"]
		} else if (typeof visibleContent === "string") {
			sanitizedMessage.content = visibleContent
		}

		return [sanitizedMessage]
	})
}

/**
 * Result of getKeepMessagesWithToolBlocks
 */
export type KeepMessagesResult = {
	keepMessages: ApiMessage[]
	toolUseBlocksToPreserve: Anthropic.Messages.ToolUseBlock[]
	// Reasoning blocks from the preceding assistant message, needed for DeepSeek/Z.ai
	// when tool_use blocks are preserved. Task stores reasoning as {type: "reasoning", text: "..."}
	// blocks, and convertToR1Format/convertToZAiFormat already extract these.
	reasoningBlocksToPreserve: Anthropic.Messages.ContentBlockParam[]
}

/**
 * Extracts tool_use blocks that need to be preserved to match tool_result blocks in keepMessages.
 * Checks ALL kept messages for tool_result blocks and searches backwards through the condensed
 * region (bounded by N_MESSAGES_TO_KEEP) to find the matching tool_use blocks by ID.
 * These tool_use blocks will be appended to the summary message to maintain proper pairing.
 *
 * Also extracts reasoning blocks from messages containing preserved tool_uses, which are required
 * by DeepSeek and Z.ai for interleaved thinking mode. Without these, the API returns a 400 error
 * "Missing reasoning_content field in the assistant message".
 * See: https://api-docs.deepseek.com/guides/thinking_mode#tool-calls
 *
 * @param messages - The full conversation messages
 * @param keepCount - The number of messages to keep from the end
 * @returns Object containing keepMessages, tool_use blocks, and reasoning blocks to preserve
 */
export function getKeepMessagesWithToolBlocks(messages: ApiMessage[], keepCount: number): KeepMessagesResult {
	if (messages.length <= keepCount) {
		return { keepMessages: messages, toolUseBlocksToPreserve: [], reasoningBlocksToPreserve: [] }
	}

	const startIndex = messages.length - keepCount
	const keepMessages = messages.slice(startIndex)

	const toolUseBlocksToPreserve: Anthropic.Messages.ToolUseBlock[] = []
	const reasoningBlocksToPreserve: Anthropic.Messages.ContentBlockParam[] = []
	const preservedToolUseIds = new Set<string>()

	// Check ALL kept messages for tool_result blocks
	for (const keepMsg of keepMessages) {
		if (!hasToolResultBlocks(keepMsg)) {
			continue
		}

		const toolResults = getToolResultBlocks(keepMsg)

		for (const toolResult of toolResults) {
			const toolUseId = toolResult.tool_use_id

			// Skip if we've already found this tool_use
			if (preservedToolUseIds.has(toolUseId)) {
				continue
			}

			// Search backwards through the condensed region (bounded)
			const searchStart = startIndex - 1
			const searchEnd = Math.max(0, startIndex - N_MESSAGES_TO_KEEP)
			const messagesToSearch = messages.slice(searchEnd, searchStart + 1)

			// Find the message containing this tool_use
			const messageWithToolUse = findLast(messagesToSearch, (msg) => {
				return findToolUseBlockById(msg, toolUseId) !== undefined
			})

			if (messageWithToolUse) {
				const toolUse = findToolUseBlockById(messageWithToolUse, toolUseId)!
				toolUseBlocksToPreserve.push(toolUse)
				preservedToolUseIds.add(toolUseId)

				// Also preserve reasoning blocks from that message
				const reasoning = getReasoningBlocks(messageWithToolUse)
				reasoningBlocksToPreserve.push(...reasoning)
			}
		}
	}

	return {
		keepMessages,
		toolUseBlocksToPreserve,
		reasoningBlocksToPreserve,
	}
}

export const N_MESSAGES_TO_KEEP = 3
export const MIN_CONDENSE_THRESHOLD = 5 // Minimum percentage of context window to trigger condensing
export const MAX_CONDENSE_THRESHOLD = 100 // Maximum percentage of context window to trigger condensing

// kilocode_change start
/** Upper bound on how far the keep window may extend backwards past the count-based default. */
export const MAX_KEEP_WINDOW_EXTENSION = 24

/**
 * A "real" user instruction is a user turn carrying non-empty text. Pure
 * tool_result turns are machine output, not instructions, and must not anchor
 * the keep boundary.
 */
function isRealUserInstruction(message: ApiMessage): boolean {
	if (message.role !== "user") {
		return false
	}
	if (typeof message.content !== "string") {
		return message.content.some((block) => block.type === "text" && block.text.trim().length > 0)
	}
	return message.content.trim().length > 0
}

/**
 * Align the condense keep-window boundary with the newest real user instruction.
 *
 * A count-only window (last N messages) almost always ends with tool_use /
 * tool_result tails in agent sessions, so the latest user instruction lands
 * inside the summarization range. If the generated summary drops the verbatim
 * instruction (fast-path timeouts, local fallback, or plain provider quality),
 * the next API payload contains only old task background and the model resumes
 * the PREVIOUS task. Extending the window backwards so the newest instruction
 * and everything after it stay verbatim makes recent-context survival
 * independent of summary quality.
 *
 * Bounds: never extend more than MAX_KEEP_WINDOW_EXTENSION messages, never
 * cross an existing summary (it already owns everything before it), and never
 * extend past index 1 so the first message always stays in the summarize range.
 */
export function extendKeepStartToLatestUserMessage(
	messages: ApiMessage[],
	keepStartIndex: number,
	maxExtension = MAX_KEEP_WINDOW_EXTENSION,
): number {
	if (messages.length === 0) {
		return keepStartIndex
	}

	// Default window already contains a real user instruction: nothing to do.
	for (let i = messages.length - 1; i >= keepStartIndex; i--) {
		if (isRealUserInstruction(messages[i])) {
			return keepStartIndex
		}
	}

	const floor = Math.max(1, keepStartIndex - maxExtension)
	for (let i = keepStartIndex - 1; i >= floor; i--) {
		// An existing summary owns everything before it; do not un-condense it.
		if (messages[i].isSummary) {
			break
		}
		if (isRealUserInstruction(messages[i])) {
			return i
		}
	}
	return keepStartIndex
}
// kilocode_change end

// kilocode_change start
// Keep this prompt compact: it is paid on every provider-backed condensation.
// The host appends authoritative live task state after the summary is committed.
const SUMMARY_PROMPT = `\
Compress the conversation into continuation context for an unbounded chat. Preserve facts and exact evidence; do not invent completion. The next model turn must stay as capable as the original long history.

Authority rules:
- Continue from the continuity anchor (the model's last declared next step) and incomplete EXTRA/task checklist items. That checklist records multiple requirements; completed items are not live targets.
- A user instruction is the live target only if it arrived after the continuity anchor. Do not recopy historical user prompts as the live instruction.
- A checklist records progress facts; it does not define task scope. Never let an old completed checklist override newer user feedback that arrived after the anchor.
- Distinguish completed work, open work, verification evidence, modified files, decisions, and blockers.
- If messages conflict, state the conflict and follow a user instruction only when it arrived after the anchor; otherwise follow the anchor and incomplete checklist items.
- Never copy a prior assistant opening sentence, status mantra, or an older summary section verbatim. Nested "Previous Conversation" dumps cause the next turn to repeat itself.
- Previous Conversation is compressed background facts, not the first message and not a nested copy of an older summary.
- Continuation State lists unfinished work. It must not tell the next turn to recite this summary as chat.

Use exactly these sections:
1. Previous Conversation: brief background facts only.
2. Current Work and Decisions: recent actions, files, concrete results, failures, and rejected approaches. Incremental since the last summary.
3. Continuation State: quote verbatim the model's last declared next step (continuity anchor); quote a user instruction only if it arrived after that anchor; list unfinished checklist items, verification status, and the immediate next action.

Be dense. Omit repeated narration, obsolete plans, environment dumps, hidden reasoning, historical user prompts for completed work, and examples. Output only the summary.`
// kilocode_change end

export type SummarizeResponse = {
	messages: ApiMessage[] // The messages after summarization
	summary: string // The summary text; empty string for no summary
	cost: number // The cost of the summarization operation
	newContextTokens?: number // The number of tokens in the context for the next API request
	error?: string // Populated iff the operation fails: error message shown to the user on failure (see Task.ts)
	condenseId?: string // The unique ID of the created Summary message, for linking to condense_context clineMessage
}

function hasCompletePrompt(handler: ApiHandler): handler is ApiHandler & SingleCompletionHandler {
	return typeof (handler as Partial<SingleCompletionHandler>).completePrompt === "function"
}

function stringifyCondenseContent(content: Anthropic.Messages.MessageParam["content"]): string {
	if (typeof content === "string") {
		return content
	}

	return content
		.map((block) => {
			if (block.type === "text") {
				return block.text
			}

			return JSON.stringify(block)
		})
		.join("\n")
}

const LOCAL_FALLBACK_SUMMARY_MAX_CHARS = 12_000 // kilocode_change
const LOCAL_FALLBACK_MESSAGE_MAX_CHARS = 900 // kilocode_change
const AUTO_CONDENSE_PROVIDER_BUDGET_MS = 15_000 // kilocode_change
const LOCAL_FALLBACK_ANCHOR_MAX_CHARS = 1_000 // kilocode_change
// Shared by the fallback generator and the re-embedding strippers so the label
// text can never drift between write and strip (field 2026-11-06).
const CONTINUITY_ANCHOR_LABEL =
	"Continuity anchor (model's last statement before condensing; continue exactly from here):" // kilocode_change
const NEWEST_USER_LABEL =
	"Newest user instruction (verbatim; overrides the anchor only if it arrived after the anchor):" // kilocode_change

export const CONDENSED_BACKGROUND_STUB =
	"Background context only. Continue from the current work and host task state, not from this opening request."

function stripLiveOpeningTask(text: string): string {
	return text
		.replace(/<task\b[^>]*>[\s\S]*?(?:<\/task>|$)/gi, "")
		.replace(/\[Environment details omitted\]/gi, "")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Local-fallback boilerplate must not survive re-embedding. Field 2026-11-06:
 * every condensation re-copied the prior banner + "listed above" placeholder,
 * so banner count grew ×N per condensation while carrying zero content.
 *
 * The mantra patterns must stay line-bounded ([^\n.]): with a bare [^.]* a
 * mantra immediately followed by an adjacent <current_task_state> block (no
 * separating period) swallowed the OPEN tag and everything up to the first
 * "." inside the snapshot, silently deleting the host EXTRA/task state from
 * the fallback summary (field 2026-11-06 differential: mantra+hostState with
 * no period lost the block; period-delimited mantras and no-mantra shapes
 * kept it).
 */
export function stripFallbackBoilerplate(text: string): string {
	return text
		.replace(/\[Fast local summary used because the configured condense provider failed:[^\]]*\]/gi, "")
		.replace(
			/Newest user request, unfinished work, modified files, test results, and acceptance criteria are listed above\.\s*Continue that work\.?/gi,
			"",
		)
		.replace(/Continue from the newest user request[^\n.]*\.?/gi, "")
		.replace(/Do not repeat this summary[^\n.]*\.?/gi, "")
}

/**
 * Quote text for the continuity footer: drop environment dumps, fallback
 * boilerplate, and any host state block so the quote carries only the
 * statement itself (host state is pinned separately and must never be eaten
 * by an unbounded mantra strip).
 */
function quoteForContinuation(text: string): string {
	const { body } = extractHostTaskStateBlock(
		text.replace(/<environment_details>[\s\S]*?<\/environment_details>/g, "\n"),
	)
	return stripFallbackBoilerplate(body)
		.replace(/\n{3,}/g, "\n\n")
		.trim()
}

function looksLikeToolDump(text: string): boolean {
	return looksLikeLeakedToolText(text)
}

function assistantProse(message: ApiMessage): string {
	const text = quoteForContinuation(getApiMessageText(message))
	if (!text || text === CONDENSED_BACKGROUND_STUB || looksLikeToolDump(text)) {
		return ""
	}
	return text
}

function quoteNewestUserInstruction(message: ApiMessage): string {
	const text = quoteForContinuation(extractHostTaskStateBlock(getApiMessageText(message)).body)
		.slice(0, LOCAL_FALLBACK_ANCHOR_MAX_CHARS)
		.trim()
	if (!text || text === CONDENSED_BACKGROUND_STUB || looksLikeToolDump(text)) {
		return ""
	}
	const { inner, wrapped } = extractLatestHumanMessage(text)
	const quote = (wrapped ? inner : text).trim()
	if (!quote || quote === CONDENSED_BACKGROUND_STUB || looksLikeToolDump(quote)) {
		return ""
	}
	return quote
}

function normalizeInstructionText(text: string): string {
	return text.replace(/\s+/g, " ").trim()
}

const LATEST_HUMAN_OPEN = "<latest_human_message>"
const LATEST_HUMAN_CLOSE = "</latest_human_message>"

function extractLatestHumanMessage(text: string): { inner: string; wrapped: boolean } {
	const start = text.indexOf(LATEST_HUMAN_OPEN)
	const end = text.indexOf(LATEST_HUMAN_CLOSE)
	if (start === -1 || end === -1 || end <= start) {
		return { inner: text, wrapped: false }
	}
	return {
		inner: text.slice(start + LATEST_HUMAN_OPEN.length, end).trim(),
		wrapped: true,
	}
}

export function listChecklistItems(hostState: string): string[] {
	const items: string[] = []
	for (const line of hostState.split(/\r?\n/)) {
		const match = line.match(/^\s*-\s*\[[xX \-]\]\s*(.+)$/)
		if (!match) {
			continue
		}
		const item = match[1].trim()
		if (item.length >= 8) {
			items.push(item)
		}
	}
	return items
}

/**
 * Stacked parallel prompts arrive as one user turn (newlines, lists, or
 * sentence-final punctuation). Split so completed clauses can drop without
 * deleting a brand-new remainder in the same message.
 */
export function splitInstructionClauses(text: string): string[] {
	const normalized = text.replace(/\r\n/g, "\n").trim()
	if (!normalized) {
		return []
	}

	const clauses: string[] = []
	for (const block of normalized.split(/\n{2,}/)) {
		for (const rawLine of block.split("\n")) {
			const line = rawLine.replace(/^(?:\d+[\.\)、]|[-*•])\s+/, "").trim()
			if (!line) {
				continue
			}
			const parts = line
				.split(/(?<=[。！？；;])\s*|(?<=[.!?])\s+(?=[A-Z\u4e00-\u9fff])/)
				.map((part) => part.trim())
				.filter(Boolean)
			clauses.push(...(parts.length > 0 ? parts : [line]))
		}
	}
	return clauses.length > 0 ? clauses : [normalized]
}

function clauseMatchesItem(clause: string, item: string): boolean {
	const needle = normalizeInstructionText(clause)
	const target = normalizeInstructionText(item)
	if (needle.length < 8 || target.length < 8) {
		return false
	}
	if (needle.includes(target) || target.includes(needle)) {
		return true
	}
	const prefix = needle.slice(0, Math.min(40, needle.length))
	return prefix.length >= 16 && target.includes(prefix)
}

/**
 * EXTRA/task already records remaining requirements. Recopying a user prompt
 * that matches a checklist row (completed or still open) reopens historical
 * wording as a live target. Brand-new instructions that are not yet in the
 * file must still survive.
 */
export function instructionAbsorbedByChecklist(hostState: string, quote: string): boolean {
	const needle = normalizeInstructionText(quote)
	if (!hostState || needle.length < 8) {
		return false
	}
	return stripAbsorbedInstructionClauses(hostState, quote) === ""
}

/**
 * Drop stacked-prompt clauses that EXTRA/task already records. Keep only the
 * remainder that is not yet a checklist row so condensation inherits focus
 * work instead of historical wording. A clause that matches a row is dropped
 * whole — parenthetical leftovers are the same requirement, not a new prompt.
 */
export function stripAbsorbedInstructionClauses(hostState: string, quote: string): string {
	const trimmed = quote.trim()
	if (!trimmed) {
		return ""
	}
	const items = listChecklistItems(hostState)
	if (items.length === 0) {
		return trimmed
	}

	return splitInstructionClauses(trimmed)
		.filter((clause) => !items.some((item) => clauseMatchesItem(clause, item)))
		.join("\n")
		.trim()
}

export function stripAbsorbedUserMessageText(text: string, hostState: string): string {
	const { inner, wrapped } = extractLatestHumanMessage(text)
	const remaining = stripAbsorbedInstructionClauses(hostState, inner)
	if (!wrapped) {
		return remaining
	}
	if (!remaining) {
		return ""
	}
	const start = text.indexOf(LATEST_HUMAN_OPEN)
	const end = text.indexOf(LATEST_HUMAN_CLOSE)
	return `${text.slice(0, start)}${LATEST_HUMAN_OPEN}\n${remaining}\n${LATEST_HUMAN_CLOSE}${text.slice(end + LATEST_HUMAN_CLOSE.length)}`
}

/**
 * A user instruction is live only if it arrived after the continuity anchor.
 * Historical prompts that the EXTRA/task checklist already absorbed are not
 * recopy targets. When no assistant statement survived, the newest real user
 * instruction remains the fallback. Stacked parallel prompts keep only the
 * clauses that are not yet in EXTRA/task.
 */
export function extractLiveUserInstruction(
	messages: ApiMessage[],
	anchorIndex: number,
	hostState: string = "",
): { quote: string; index: number; afterAnchor: boolean } {
	const floor = anchorIndex >= 0 ? anchorIndex + 1 : 1
	for (let index = messages.length - 1; index >= floor; index--) {
		if (!isRealUserInstruction(messages[index])) {
			continue
		}
		const quoted = quoteNewestUserInstruction(messages[index])
		if (!quoted) {
			continue
		}
		const remaining = stripAbsorbedInstructionClauses(hostState, quoted)
		if (!remaining) {
			continue
		}
		return { quote: remaining, index, afterAnchor: anchorIndex >= 0 && index > anchorIndex }
	}
	return { quote: "", index: -1, afterAnchor: false }
}

function assistantToolStep(message: ApiMessage): string {
	const tools = getToolUseBlocks(message)
	if (tools.length === 0) {
		return ""
	}
	return tools
		.map((block) => {
			const input = JSON.stringify(block.input ?? {})
			return `[Tool ${block.name}: ${input.slice(0, 400)}]`
		})
		.join("\n")
}

/**
 * The continuity anchor is the model's own last declared step before
 * condensation. Agent sessions run long stretches with no user instruction —
 * the D1→A4 pivot was model-driven (field 2026-11-06) — so the last assistant
 * text statement, not a user instruction, is the live continuation target.
 *
 * Field 2026-11-06 15:59 export: the live A4 statement lived in the keep
 * window, while messagesToSummarize ended on a tool_use-only assistant turn.
 * getApiMessageText drops tool_use, so searching only the discarded half made
 * the anchor empty every time. Callers must pass the full effective history
 * (discarded + keep). Prose wins over tool_use; tool_use is the fallback when
 * the model declared the next step only by calling a tool.
 */
export function extractContinuityAnchor(messages: ApiMessage[]): { text: string; index: number } {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]
		if (message.role !== "assistant" || message.isSummary) {
			continue
		}
		const text = assistantProse(message)
		if (text) {
			return { text, index }
		}
	}
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index]
		if (message.role !== "assistant" || message.isSummary) {
			continue
		}
		const text = assistantToolStep(message)
		if (text) {
			return { text, index }
		}
	}
	return { text: "", index: -1 }
}

/**
 * Persisted local-fallback summaries still dump the original opening <task>
 * into Previous Conversation. Strip that live instruction from already-stored
 * summaries so request-time reshape can recover old transcripts.
 */
function stripOriginalOpeningFromSummary(summaryText: string, originalFirst: string): string {
	let next = stripLiveOpeningTask(summaryText)
	const originalCore = stripLiveOpeningTask(originalFirst).replace(/\s+/g, " ").trim()
	if (originalCore.length >= 40) {
		const words = originalCore.slice(0, 160).split(/\s+/).filter(Boolean)
		const pattern =
			words.length >= 4
				? words.slice(0, 24).map(escapeRegExp).join("\\s+")
				: escapeRegExp(originalCore.slice(0, Math.min(80, originalCore.length)))
		next = next.replace(new RegExp(pattern, "i"), "")
	}
	return next.replace(/\n{3,}/g, "\n\n").trim()
}

// kilocode_change start
function compactMessageForLocalSummary(
	message: ApiMessage,
	maxChars: number = LOCAL_FALLBACK_MESSAGE_MAX_CHARS,
): string {
	const parts =
		typeof message.content === "string"
			? [message.content]
			: message.content
					.map((block) => {
						if (block.type === "text") return block.text
						if (block.type === "tool_use") {
							const input = JSON.stringify(block.input ?? {})
							return `[Tool ${block.name}: ${input.slice(0, 400)}]`
						}
						if (block.type === "tool_result") {
							const content =
								typeof block.content === "string" ? block.content : JSON.stringify(block.content)
							return `[Tool result: ${content.slice(0, 400)}]`
						}
						return ""
					})
					.filter(Boolean)

	// Extract the host block BEFORE boilerplate stripping: an unbounded mantra
	// pattern used to run past a mantra straight into an adjacent
	// <current_task_state> block when no period separated them (field
	// 2026-11-06), eating the OPEN tag and dropping the whole EXTRA/task
	// snapshot from the fallback summary.
	const { body: rawBody, hostState: rawHostState } = extractHostTaskStateBlock(
		parts
			.join("\n")
			.replace(/<environment_details>[\s\S]*?<\/environment_details>/g, "[Environment details omitted]")
			.replace(/\n{3,}/g, "\n\n"),
	)
	const compacted = stripFallbackBoilerplate(rawBody)
		.replace(/\n{3,}/g, "\n\n")
		.trim()

	const processed = /1\.\s*Previous Conversation:|Continue from the newest user request/i.test(compacted)
		? flattenPriorSummary(compacted)
		: compacted
	const { body, hostState } = extractHostTaskStateBlock(processed)
	// The 900-char cap is for recap prose only. Slicing the flattened string would
	// cut the host EXTRA/task block that flattenPriorSummary appends at the end.
	return upsertHostTaskState(body.slice(0, maxChars), hostState || rawHostState)
}

/**
 * Builds a deterministic, millisecond-scale summary when the summarization
 * provider is unavailable. Current work and the newest user request survive.
 * The original opening <task> is background only and must not be recopied as
 * live Previous Conversation — that shape made every 15s timeout look identical
 * (2026-11-06 field export).
 *
 * `messages` is the discarded half (Previous Conversation). `liveMessages` is
 * the full effective history including the keep window. Field 2026-11-06
 * 15:59: the live A4 statement lived in keep, while the discarded half ended
 * on a D1 tool_use; searching only `messages` made the anchor empty and
 * Current Work recopy the old D1 tool.
 */
export function buildLocalFallbackSummary(
	messages: ApiMessage[],
	providerError: string,
	liveMessages: ApiMessage[] = messages,
): string {
	const history = liveMessages.length > 0 ? liveMessages : messages

	let collectedHostState = ""
	for (const message of history) {
		const compacted = compactMessageForLocalSummary(message)
		const { hostState } = extractHostTaskStateBlock(compacted)
		if (hostState) {
			collectedHostState = hostState
		}
	}

	const firstRaw = messages[0]
		? getApiMessageText(messages[0])
		: history[0]
			? getApiMessageText(history[0])
			: ""

	// Continuity anchor and newest user must come from the full effective
	// history. The discarded half in agent sessions is almost always a
	// tool_use tail; keep holds the last declared next step.
	const anchor = extractContinuityAnchor(history)
	const anchorQuote = anchor.text.slice(0, LOCAL_FALLBACK_ANCHOR_MAX_CHARS).trim()
	const liveUser = extractLiveUserInstruction(history, anchor.index, collectedHostState)

	// Current Work is the live next step, never a dump of discarded-half
	// tool_use from an earlier task (field: D1 read_file recopy), and never a
	// historical user prompt that the checklist already absorbed.
	const currentWork = (anchorQuote || liveUser.quote).trim()

	const anchorBlock = anchorQuote
		? `${CONTINUITY_ANCHOR_LABEL}\n${anchorQuote}`
		: "No assistant statement survived before condensing; continue from the newest user instruction below."
	const userBlock = liveUser.quote ? `\n\n${NEWEST_USER_LABEL}\n${liveUser.quote}` : ""
	const arbitration = liveUser.afterAnchor
		? "Arbitration: the quoted user instruction arrived after the anchor, so it is the live target and the anchor is its context."
		: "Arbitration: continue exactly from the anchor's declared next step. Incomplete EXTRA/task checklist items record remaining requirements. Historical user prompts that arrived before the anchor are not live targets."

	const footer = `\n\n3. Continuation State:\n${anchorBlock}${userBlock}\n\n${arbitration}\n\n[Fast local summary used because the configured condense provider failed: ${providerError.slice(0, 300)}]`
	const header = `1. Previous Conversation:\n${compactBackgroundFacts(firstRaw)}\n\n2. Current Work and Recent Decisions:\n`
	const summary = header + currentWork + footer
	return upsertHostTaskState(summary, collectedHostState)
}

// kilocode_change start
const PROVIDER_CONDENSE_INPUT_MAX_CHARS = 48_000
const PROVIDER_CONDENSE_MESSAGE_MAX_CHARS = 1_200

/**
	* Bounds the provider condensing request for the automatic fast path.
	*
	* The automatic condense fast path has a 15-second budget. Sending the raw
	* transcript (often 200k+ tokens) guarantees the summarization request cannot
	* finish in time, so every automatic condensation degraded to the local
	* fallback dump and pre-condense progress was lost. This builder bounds the
	* request locally first: the first message (original task) and the newest real
	* user instruction are always included, the remaining budget is filled
	* newest-first so pre-condense progress survives, and each message is
	* compacted with the same rules as the local fallback (environment dumps
	* stripped, tool blocks flattened).
	*/
export function buildProviderCondenseInput(messages: ApiMessage[]): ApiMessage[] {
	const entries = messages
		.map((message, index) => ({
			index,
			role: message.role,
			isRealUser: isRealUserInstruction(message),
			text: compactMessageForLocalSummary(message, PROVIDER_CONDENSE_MESSAGE_MAX_CHARS),
		}))
		.filter((entry) => entry.text.length > 0)

	if (entries.length === 0) {
		return []
	}

	const first = entries[0]
	const newestRealUser = [...entries].reverse().find((entry) => entry.isRealUser)
	const selected = new Map<number, (typeof entries)[number]>([[first.index, first]])
	if (newestRealUser) {
		selected.set(newestRealUser.index, newestRealUser)
	}
	let usedChars = [...selected.values()].reduce((total, entry) => total + entry.text.length, 0)

	for (const entry of [...entries].reverse()) {
		if (selected.has(entry.index)) continue
		if (usedChars + entry.text.length > PROVIDER_CONDENSE_INPUT_MAX_CHARS) continue
		selected.set(entry.index, entry)
		usedChars += entry.text.length
	}

	return [...selected.values()]
		.sort((left, right) => left.index - right.index)
		.map((entry) => ({ role: entry.role, content: entry.text }))
}
// kilocode_change end

export const HOST_TASK_STATE_OPEN = '<current_task_state authority="host">'
export const HOST_TASK_STATE_CLOSE = "</current_task_state>"

/**
 * Host-owned compressed task state must survive flattening. The 1,200-character
 * fact squash is for LLM recap prose, not the authoritative EXTRA/task snapshot.
 */
export function extractHostTaskStateBlock(text: string): { body: string; hostState: string } {
	const start = text.indexOf(HOST_TASK_STATE_OPEN)
	if (start === -1) {
		return { body: text, hostState: "" }
	}

	const end = text.indexOf(HOST_TASK_STATE_CLOSE, start)
	if (end === -1) {
		return { body: text, hostState: "" }
	}

	const hostState = sanitizeHostTaskState(text.slice(start, end + HOST_TASK_STATE_CLOSE.length).trim())
	const body = `${text.slice(0, start)}\n${text.slice(end + HOST_TASK_STATE_CLOSE.length)}`
		.replace(/\n{3,}/g, "\n\n")
		.trim()
	return { body, hostState }
}

/**
	* EXTRA/task records remaining requirements. Recopied "Newest user instruction"
	* lines from older snapshots are historical prompts, not live targets.
	* Checklist rows stay intact, including completed `[x]` items; only the
	* recopied prompt label is removed.
	*/
export function sanitizeHostTaskState(hostState: string): string {
	if (!hostState) {
		return ""
	}
	const withoutSameLine = hostState.replace(
		new RegExp(`(${escapeRegExp(HOST_TASK_STATE_OPEN)})[ \\t]*Newest user instruction:[^\\n]*`, "i"),
		"$1",
	)
	const stripped = withoutSameLine
		.split(/\r?\n/)
		.filter((line) => !/^\s*Newest user instruction\b/i.test(line))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim()
	if (!stripped.includes(HOST_TASK_STATE_OPEN)) {
		return hostState
	}
	return stripped
}

export function upsertHostTaskState(text: string, hostState: string): string {
	const { body } = extractHostTaskStateBlock(text)
	const nextState = sanitizeHostTaskState(hostState.trim())
	if (!nextState) {
		return body
	}

	return body ? `${body}\n\n${nextState}` : nextState
}

export function applyHostTaskStateToMessage(message: ApiMessage, hostState: string): ApiMessage {
	if (typeof message.content === "string") {
		return { ...message, content: upsertHostTaskState(message.content, hostState) }
	}

	const text = message.content
		.filter((block): block is Anthropic.Messages.TextBlockParam => block.type === "text")
		.map((block) => block.text)
		.join("\n")
	const otherBlocks = message.content.filter((block) => block.type !== "text")
	return {
		...message,
		content: [{ type: "text", text: upsertHostTaskState(text, hostState) }, ...otherBlocks],
	}
}

/** Brief background only — never dump a nested summary, opening <task>, or mantra. */
export function compactBackgroundFacts(text: string): string {
	const trimmed = text.trim()
	if (!trimmed) {
		return ""
	}

	const previousSection = trimmed.match(
		/1\.\s*Previous Conversation:\s*([\s\S]*?)(?=\n\s*2\.\s*Current Work|\n\s*3\.\s*Continuation State|$)/i,
	)
	if (previousSection?.[1]) {
		const cleaned = stripLiveOpeningTask(previousSection[1]).replace(/\s+/g, " ").trim()
		if (cleaned) {
			return cleaned.slice(0, 800)
		}
		return CONDENSED_BACKGROUND_STUB
	}

	// Raw opening requests, including <task> dumps, are live instructions.
	return CONDENSED_BACKGROUND_STUB
}

/**
 * Flatten a prior summary into facts. Nested "1. Previous Conversation" dumps
 * make the next turn recite the opening sentence instead of continuing work.
 */
export function flattenPriorSummary(text: string): string {
	const trimmed = text.trim()
	if (!trimmed) {
		return ""
	}

	const { body, hostState } = extractHostTaskStateBlock(trimmed)
	const source = body.trim()
	if (!source) {
		return hostState
	}

	if (!/1\.\s*Previous Conversation:|2\.\s*Current Work|3\.\s*Continuation State/i.test(source)) {
		return upsertHostTaskState(stripLiveOpeningTask(source) || CONDENSED_BACKGROUND_STUB, hostState)
	}

	const section = (label: string, next: string): string => {
		const match = source.match(new RegExp(`${label}:\\s*([\\s\\S]*?)(?=\\n\\s*${next}|$)`, "i"))
		return match?.[1]?.replace(/\s+/g, " ").trim() ?? ""
	}

	const previous = stripLiveOpeningTask(section("1\\.\\s*Previous Conversation", "2\\.\\s*Current Work"))
	const current = stripFallbackBoilerplate(
		section("2\\.\\s*Current Work(?: and (?:Recent )?Decisions)?", "3\\.\\s*Continuation State"),
	)
		.replace(/\s+/g, " ")
		.trim()
	const continuation = stripFallbackBoilerplate(section("3\\.\\s*Continuation State", "$"))
		// The anchor/user labels and quotes are content and must survive
		// re-embedding (a third condensation has no other trace of the anchor);
		// only the fixed arbitration tail and the no-anchor fallback line drop.
		.replace(/Arbitration:[\s\S]*$/gi, "")
		.replace(/No assistant statement survived before condensing[^.]*\.?/gi, "")
		.replace(/\s+/g, " ")
		.trim()

	const flattened =
		previous || current || continuation
			? [previous, current, continuation].filter(Boolean).join(" ").slice(0, 1_200)
			: compactBackgroundFacts(source)

	return upsertHostTaskState(flattened, hostState)
}

function flattenSummaryMessage(message: ApiMessage): ApiMessage {
	if (!message.isSummary) {
		return message
	}

	if (typeof message.content === "string") {
		const flattened = flattenPriorSummary(message.content)
		return flattened ? { ...message, content: flattened } : message
	}

	const text = message.content
		.filter((block): block is Anthropic.Messages.TextBlockParam => block.type === "text")
		.map((block) => block.text)
		.join("\n")
	const flattened = flattenPriorSummary(text)
	if (!flattened) {
		return message
	}

	const content: Anthropic.Messages.ContentBlockParam[] = [{ type: "text", text: flattened }]
	for (const block of message.content) {
		if (block.type !== "text") {
			content.push(block)
		}
	}

	return { ...message, content }
}
// kilocode_change end

function flattenApiMessagesForTokenCount(messages: ApiMessage[]): Anthropic.Messages.ContentBlockParam[] {
	return messages.flatMap((message) =>
		typeof message.content === "string"
			? [{ text: message.content, type: "text" as const }]
			: Array.isArray(message.content)
				? message.content
				: [],
	)
}

async function countApiMessagesTokens(
	apiHandler: ApiHandler,
	systemPrompt: string,
	messages: ApiMessage[],
): Promise<number> {
	const blocks = flattenApiMessagesForTokenCount([{ role: "user", content: systemPrompt }, ...messages])
	if (blocks.length === 0) {
		return 0
	}
	return apiHandler.countTokens(blocks)
}

function buildCondenseCompletionPrompt(systemPrompt: string, messages: Anthropic.Messages.MessageParam[]): string {
	const conversation = messages
		.map((message) => `${message.role.toUpperCase()}:\n${stringifyCondenseContent(message.content)}`)
		.join("\n\n")

	return `${systemPrompt}\n\nConversation to summarize:\n\n${conversation}`
}

/**
 * Summarizes the conversation messages using an LLM call
 *
 * @param {ApiMessage[]} messages - The conversation messages
 * @param {ApiHandler} apiHandler - The API handler to use for token counting (fallback if condensingApiHandler not provided)
 * @param {string} systemPrompt - The system prompt for API requests (fallback if customCondensingPrompt not provided)
 * @param {string} taskId - The task ID for the conversation, used for telemetry
 * @param {number} prevContextTokens - The number of tokens currently in the context, used to ensure we don't grow the context
 * @param {boolean} isAutomaticTrigger - Whether the summarization is triggered automatically
 * @param {string} customCondensingPrompt - Optional custom prompt to use for condensing
 * @param {ApiHandler} condensingApiHandler - Optional specific API handler to use for condensing
 * @param {boolean} useNativeTools - Whether native tools protocol is being used (requires tool_use/tool_result pairing)
 * @returns {SummarizeResponse} - The result of the summarization operation (see above)
 */
export async function summarizeConversation(
	messages: ApiMessage[],
	apiHandler: ApiHandler,
	systemPrompt: string,
	taskId: string,
	prevContextTokens: number,
	isAutomaticTrigger?: boolean,
	customCondensingPrompt?: string,
	condensingApiHandler?: ApiHandler,
	useNativeTools?: boolean,
): Promise<SummarizeResponse> {
	TelemetryService.instance.captureContextCondensed(
		taskId,
		isAutomaticTrigger ?? false,
		!!customCondensingPrompt?.trim(),
		!!condensingApiHandler,
	)

	// Condensing must summarize the same effective history that the next model
	// request will see. Stamp each stored turn's index onto a local enumerable
	// copy BEFORE flatten/sanitize clone messages. A Symbol + post-flatten Map
	// lookup missed flattened summaries (object identity changed) and then
	// `{...message}` dropped the non-enumerable Symbol, so old summaries were
	// never tagged (field 2026-12-16: 13 live summaries, 0 parents on them).
	// kilocode_change start
	const indexedMessages = messages.map((message, index) => attachCondenseStorageIndex(message, index))
	const effectiveSourceMessages = getEffectiveApiHistory(indexedMessages)
	const sourceMessages = sanitizeMessagesForCondensing(
		useNativeTools ? sanitizeNativeToolHistory(effectiveSourceMessages) : effectiveSourceMessages,
	)
	// kilocode_change end
	const response: SummarizeResponse = { messages, cost: 0, summary: "" }

	// Get keepMessages and any tool_use/reasoning blocks that need to be preserved for tool_result pairing
	// Only preserve these blocks when using native tools protocol (XML protocol doesn't need them)
	const { keepMessages, toolUseBlocksToPreserve } = useNativeTools
		? getKeepMessagesWithToolBlocks(sourceMessages, N_MESSAGES_TO_KEEP)
		: {
				keepMessages: sourceMessages.slice(-N_MESSAGES_TO_KEEP),
				toolUseBlocksToPreserve: [],
			}

	// kilocode_change start
	// Align the keep boundary with the newest real user instruction. The
	// count-based window ends with tool tails in agent sessions; without this
	// alignment the newest instruction is summarized away and the next turn
	// resumes the previous task.
	const keepStartIndex = extendKeepStartToLatestUserMessage(
		sourceMessages,
		Math.max(sourceMessages.length - N_MESSAGES_TO_KEEP, 0),
	)
	const keepMessagesAligned = sourceMessages.slice(keepStartIndex)
	keepMessages.length = 0
	keepMessages.push(...keepMessagesAligned)
	// kilocode_change end
	const includeFirstKeptMessageInSummary = toolUseBlocksToPreserve.length > 0
	const summarySliceEnd = includeFirstKeptMessageInSummary ? keepStartIndex + 1 : keepStartIndex
	const messagesBeforeKeep = summarySliceEnd > 0 ? sourceMessages.slice(0, summarySliceEnd) : []

	// Get messages to summarize, including the first message and excluding the last N messages
	let messagesToSummarize = getMessagesSinceLastSummary(messagesBeforeKeep) // kilocode_change: const=>let

	// kilocode_change start
	// discard tool_use, because it won't have a result
	const lastMessageToSummarizeContent = messagesToSummarize.at(-1)?.content
	if (
		Array.isArray(lastMessageToSummarizeContent) &&
		lastMessageToSummarizeContent.some((item) => item.type === "tool_use")
	) {
		console.debug("[summarizeConversation] discarding tool_use", lastMessageToSummarizeContent)
		messagesToSummarize = messagesToSummarize.slice(0, -1)
	}

	// Flatten nested prior summaries so the next condensation does not recopy
	// "Previous Conversation" / opening mantras as if they were live chat.
	messagesToSummarize = messagesToSummarize.map(flattenSummaryMessage)
	// kilocode_change end

	if (messagesToSummarize.length <= 1) {
		// kilocode_change start
		const error =
			sourceMessages.length <= N_MESSAGES_TO_KEEP + 1
				? t("common:errors.condense_not_enough_messages", {
						prevContextTokens,
						messageCount: sourceMessages.length,
						minimumMessageCount: N_MESSAGES_TO_KEEP + 2,
					})
				: t("common:errors.condensed_recently")
		// kilocode_change end
		return { ...response, error }
	}

	// Check if there's a recent summary in the messages we're keeping
	const recentSummaryExists = keepMessages.some((message: ApiMessage) => message.isSummary)

	if (recentSummaryExists) {
		const error = t("common:errors.condensed_recently")
		return { ...response, error }
	}

	const finalRequestMessage: Anthropic.MessageParam = {
		role: "user",
		content: "Summarize the conversation so far, as described in the prompt instructions.",
	}

	// kilocode_change start
	// Automatic condense runs under a 15-second fast-path budget; pre-compress
	// the request locally so the provider can actually finish in time instead
	// of always falling back to the local dump.
	const providerInput = isAutomaticTrigger ? buildProviderCondenseInput(messagesToSummarize) : messagesToSummarize
	// kilocode_change end
	const requestMessages = maybeRemoveImageBlocks([...providerInput, finalRequestMessage], apiHandler).map(
		({ role, content }) => ({ role, content }),
	)

	// Use custom prompt if provided and non-empty, otherwise use the default SUMMARY_PROMPT
	const promptToUse = customCondensingPrompt?.trim() ? customCondensingPrompt.trim() : SUMMARY_PROMPT

	// Use condensing API handler if provided, otherwise use main API handler
	let handlerToUse = condensingApiHandler || apiHandler

	// Check if the chosen handler supports the required functionality
	if (!handlerToUse || typeof handlerToUse.createMessage !== "function") {
		console.warn(
			"Chosen API handler for condensing does not support message creation or is invalid, falling back to main apiHandler.",
		)

		handlerToUse = apiHandler // Fallback to the main, presumably valid, apiHandler

		// Ensure the main apiHandler itself is valid before this point or add another check.
		if (!handlerToUse || typeof handlerToUse.createMessage !== "function") {
			// This case should ideally not happen if main apiHandler is always valid.
			// Consider throwing an error or returning a specific error response.
			console.error("Main API handler is also invalid for condensing. Cannot proceed.")
			// Return an appropriate error structure for SummarizeResponse
			const error = t("common:errors.condense_handler_invalid")
			return { ...response, error }
		}
	}

	let summary = ""
	let cost = 0

	try {
		const collectProviderSummary = async () => {
			if (hasCompletePrompt(handlerToUse)) {
				// Context condensation is a single-shot summarization request. Prefer the
				// provider's non-streaming completion API so condense does not inherit the
				// main chat stream idle timeout and surface as a generic API request failure.
				return handlerToUse.completePrompt(buildCondenseCompletionPrompt(promptToUse, requestMessages))
			}

			let streamedSummary = ""
			const stream = handlerToUse.createMessage(promptToUse, requestMessages)
			for await (const chunk of stream) {
				if (chunk.type === "text") {
					streamedSummary += chunk.text
				} else if (chunk.type === "usage") {
					cost = chunk.totalCost ?? 0
				}
			}
			return streamedSummary
		}

		if (isAutomaticTrigger) {
			let timeout: NodeJS.Timeout | undefined
			try {
				summary = await Promise.race([
					collectProviderSummary(),
					new Promise<never>((_, reject) => {
						timeout = setTimeout(
							() =>
								reject(new Error("Automatic context condense exceeded its 15 second fast-path budget")),
							AUTO_CONDENSE_PROVIDER_BUDGET_MS,
						)
					}),
				])
			} finally {
				if (timeout) clearTimeout(timeout)
			}
		} else {
			summary = await collectProviderSummary()
		}
	} catch (error) {
		const errorMessage = error instanceof Error ? error.message : String(error)
		console.error(`[summarizeConversation] Failed to condense context: ${errorMessage}`)
		if (!isAutomaticTrigger) {
			return { ...response, cost, error: errorMessage }
		}
		summary = buildLocalFallbackSummary(messagesToSummarize, errorMessage, sourceMessages)
	}

	summary = summary.trim()

	if (summary.length === 0) {
		const error = t("common:errors.condense_failed")
		if (!isAutomaticTrigger) {
			return { ...response, cost, error }
		}
		summary = buildLocalFallbackSummary(messagesToSummarize, error, sourceMessages)
		if (!summary) {
			return { ...response, cost, error }
		}
	}

	// Build the summary message content. Do not synthesize reasoning blocks here:
	// many providers reject reasoning content blocks, and a generic summary should not
	// leak internal reasoning into future requests. When native tools require us to
	// preserve a cross-boundary tool_use/tool_result pair, carry forward only the
	// original reasoning blocks that belonged to the preserved tool_use message.
	const textBlock: Anthropic.Messages.TextBlockParam = { type: "text", text: summary }

	// A condensed summary is a new assistant message, not a replay of the original
	// provider response. Never carry internal reasoning text/signatures across the
	// compression boundary: providers may reject the block, and the UI must not
	// expose or replay hidden chain-of-thought. Native tool results are retained only
	// when their matching tool_use must remain structurally paired.
	const summaryContent: Anthropic.Messages.ContentBlockParam[] =
		toolUseBlocksToPreserve.length > 0 ? [textBlock, ...toolUseBlocksToPreserve] : [textBlock]

	// Generate a unique condenseId for this summary
	const condenseId = crypto.randomUUID()

	// Use first kept message's timestamp minus 1 to ensure unique timestamp for summary.
	// Fallback to Date.now() if keepMessages is empty (shouldn't happen due to earlier checks).
	const firstKeptTs = keepMessages[0]?.ts ?? Date.now()

	const summaryMessage: ApiMessage = {
		role: "assistant",
		content: summaryContent,
		ts: firstKeptTs - 1, // Unique timestamp before first kept message to avoid collision
		isSummary: true,
		condenseId, // Unique ID for this summary, used to track which messages it replaces
	}

	// NON-DESTRUCTIVE CONDENSE:
	// `sourceMessages` is a provider request view: it excludes messages hidden by an
	// earlier summary and strips private reasoning. It must never become the storage
	// result, otherwise a second condense permanently deletes the hidden messages that
	// rewind relies on. Use its canonical indices only to merge the new parent markers
	// and summary into the complete original history.
	// kilocode_change start
	const newlyCondensedStorageIndices = new Set(
		sourceMessages
			.slice(1, keepStartIndex)
			.map((message) => getCondenseStorageIndex(message))
			.filter((index) => index >= 0),
	)
	const newMessages = messages.map((message, index) =>
		newlyCondensedStorageIndices.has(index) && !message.condenseParent
			? { ...message, condenseParent: condenseId }
			: message,
	)

	const firstKeptStorageIndex = getCondenseStorageIndex(sourceMessages[keepStartIndex] ?? ({} as ApiMessage))
	const storageInsertIndex =
		firstKeptStorageIndex !== undefined && firstKeptStorageIndex >= 0 ? firstKeptStorageIndex : newMessages.length
	newMessages.splice(storageInsertIndex, 0, summaryMessage)
	// kilocode_change end

	// Growth must be judged against the real last request, not an undersized
	// reconstruction. prevContextTokens is provider usage (tokensIn+tokensOut);
	// tiktoken of sanitized/reshaped history can be much smaller, so
	// nextEstimate >= previousEstimate false-skipped a shrink (field 2026-12-16:
	// 255150 → 160601). Use the larger of the two as the baseline, then scale
	// stored newContextTokens onto that same denominator.
	const previousRequestMessages = reshapeCondensedApiHistory(getMessagesSinceLastSummary(sourceMessages))
	const nextRequestMessages = reshapeCondensedApiHistory(
		getMessagesSinceLastSummary(getEffectiveApiHistory(newMessages, useNativeTools)),
	)
	const [previousEstimate, nextEstimate] = await Promise.all([
		countApiMessagesTokens(apiHandler, systemPrompt, previousRequestMessages),
		countApiMessagesTokens(apiHandler, systemPrompt, nextRequestMessages),
	])
	const previousBaseline = Math.max(previousEstimate, prevContextTokens)
	if (previousBaseline > 0 && nextEstimate >= previousBaseline) {
		const error = t("common:errors.condense_context_grew", {
			prevContextTokens: previousBaseline,
			newContextTokens: nextEstimate,
		})
		return { ...response, cost, error }
	}
	const newContextTokens =
		previousBaseline > 0
			? Math.max(1, Math.round((prevContextTokens * nextEstimate) / previousBaseline))
			: Math.max(1, nextEstimate)
	return { messages: newMessages, summary, cost, newContextTokens, condenseId }
}

/* Returns the list of all messages since the last summary message, including the summary. Returns all messages if there is no summary. */
export function getMessagesSinceLastSummary(messages: ApiMessage[]): ApiMessage[] {
	let lastSummaryIndexReverse = [...messages].reverse().findIndex((message) => message.isSummary)

	if (lastSummaryIndexReverse === -1) {
		return messages
	}

	const lastSummaryIndex = messages.length - lastSummaryIndexReverse - 1
	const messagesSinceSummary = messages.slice(lastSummaryIndex)

	// Bedrock requires the first message to be a user message.
	// We preserve the original first message to maintain context.
	// See https://github.com/RooCodeInc/Roo-Code/issues/4147
	if (messagesSinceSummary.length > 0 && messagesSinceSummary[0].role !== "user") {
		// Get the original first message (should always be a user message with the task)
		const originalFirstMessage = messages[0]
		if (originalFirstMessage && originalFirstMessage.role === "user") {
			// Use the original first message unchanged to maintain full context
			return [originalFirstMessage, ...messagesSinceSummary]
		} else {
			// Fallback to generic message if no original first message exists (shouldn't happen)
			const userMessage: ApiMessage = {
				role: "user",
				content: "Please continue from the following summary:",
				ts: messages[0]?.ts ? messages[0].ts - 1 : Date.now(),
			}
			return [userMessage, ...messagesSinceSummary]
		}
	}

	return messagesSinceSummary
}

function getApiMessageText(message: ApiMessage): string {
	if (typeof message.content === "string") {
		return message.content
	}

	if (!Array.isArray(message.content)) {
		return ""
	}

	return message.content
		.filter((block): block is Anthropic.Messages.TextBlockParam => block.type === "text")
		.map((block) => block.text)
		.join("\n")
}

function setApiMessageText(message: ApiMessage, text: string): ApiMessage {
	if (typeof message.content === "string" || !Array.isArray(message.content)) {
		return { ...message, content: text }
	}

	const otherBlocks = message.content.filter((block) => block.type !== "text")
	return {
		...message,
		content: [{ type: "text" as const, text }, ...otherBlocks],
	}
}

/**
	* Request-time reshape for condensed history.
	*
	* After condensation the stored view is still [original first task, summary, ...keep].
	* Providers treat that first user turn as the live instruction, so the model
	* restarts the original task and ignores hostState buried in the assistant
	* summary. This rewrite is a no-op when no summary exists, so uncompressed
	* turns do not inject a stub or repeat an opening recap.
	*/
const ABSORBED_USER_STUB =
	"Historical user prompt already recorded in EXTRA/task. Continue from incomplete checklist items and the continuity anchor."

function stripAbsorbedKeepWindowUserMessage(message: ApiMessage, hostState: string): ApiMessage {
	if (message.role !== "user" || hasToolResultBlocks(message)) {
		return message
	}
	const { body } = extractHostTaskStateBlock(getApiMessageText(message))
	if (!body || body === CONDENSED_BACKGROUND_STUB || looksLikeToolDump(body)) {
		return message
	}
	const stripped = stripAbsorbedUserMessageText(body, hostState)
	if (stripped === body) {
		return message
	}
	return setApiMessageText(message, stripped || ABSORBED_USER_STUB)
}

export function reshapeCondensedApiHistory(messages: ApiMessage[]): ApiMessage[] {
	const compacted = compactStaleToolResults(messages)
	const summaryIndex = compacted.findIndex((message) => message.isSummary)
	if (summaryIndex === -1) {
		return compacted
	}

	let hostState = ""
	for (const message of compacted) {
		if (!message.isSummary) {
			continue
		}
		const extracted = extractHostTaskStateBlock(getApiMessageText(message)).hostState
		if (extracted) {
			hostState = extracted
		}
	}

	const originalFirstText =
		compacted[0]?.role === "user" && !compacted[0].isSummary ? getApiMessageText(compacted[0]) : ""

	const next = compacted.map((message, index) => {
		if (index === 0 && message.role === "user" && !message.isSummary) {
			return { ...message, content: CONDENSED_BACKGROUND_STUB }
		}
		if (message.isSummary) {
			const { body } = extractHostTaskStateBlock(getApiMessageText(message))
			return setApiMessageText(
				message,
				stripOriginalOpeningFromSummary(stripFallbackBoilerplate(body), originalFirstText),
			)
		}
		if (index > summaryIndex && hostState) {
			return stripAbsorbedKeepWindowUserMessage(message, hostState)
		}
		return message
	})

	if (!hostState) {
		return next
	}

	let lastUserAfterSummary = -1
	for (let index = next.length - 1; index > summaryIndex; index--) {
		if (next[index].role === "user") {
			lastUserAfterSummary = index
			break
		}
	}

	if (lastUserAfterSummary !== -1) {
		const target = next[lastUserAfterSummary]
		const { body } = extractHostTaskStateBlock(getApiMessageText(target))
		const liveBody = body === ABSORBED_USER_STUB ? "" : body
		next[lastUserAfterSummary] = setApiMessageText(target, upsertHostTaskState(liveBody, hostState))
		return next
	}

	next.splice(summaryIndex + 1, 0, {
		role: "user",
		content: hostState,
		ts: (next[summaryIndex]?.ts ?? Date.now()) + 1,
	})
	return next
}

/**
	* Filters the API conversation history to get the "effective" messages to send to the API.
 * Messages with a condenseParent that points to an existing summary are filtered out,
 * as they have been replaced by that summary.
 * Messages with a truncationParent that points to an existing truncation marker are also filtered out,
 * as they have been hidden by sliding window truncation.
 *
 * This allows non-destructive condensing and truncation where messages are tagged but not deleted,
 * enabling accurate rewind operations while still sending condensed/truncated history to the API.
 *
 * @param messages - The full API conversation history including tagged messages
 * @returns The filtered history that should be sent to the API
 */
export function getEffectiveApiHistory(messages: ApiMessage[], useNativeTools?: boolean): ApiMessage[] {
	// Collect all condenseIds of summaries that exist in the current history
	const existingSummaryIds = new Set<string>()
	// Collect all truncationIds of truncation markers that exist in the current history
	const existingTruncationIds = new Set<string>()

	for (const msg of messages) {
		if (msg.isSummary && msg.condenseId) {
			existingSummaryIds.add(msg.condenseId)
		}
		if (msg.isTruncationMarker && msg.truncationId) {
			existingTruncationIds.add(msg.truncationId)
		}
	}

	// Filter out messages whose condenseParent points to an existing summary
	// or whose truncationParent points to an existing truncation marker.
	// Messages with orphaned parents (summary/marker was deleted) are included
	const effectiveMessages = messages.filter((msg) => {
		// Filter out condensed messages if their summary exists
		if (msg.condenseParent && existingSummaryIds.has(msg.condenseParent)) {
			return false
		}
		// Filter out truncated messages if their truncation marker exists
		if (msg.truncationParent && existingTruncationIds.has(msg.truncationParent)) {
			return false
		}
		return true
	})

	const flattenedMessages = effectiveMessages.map(flattenSummaryMessage)
	return useNativeTools ? sanitizeNativeToolHistory(flattenedMessages) : flattenedMessages
}

/**
 * Cleans up orphaned condenseParent and truncationParent references after a truncation operation (rewind/delete).
 * When a summary message or truncation marker is deleted, messages that were tagged with its ID
 * should have their parent reference cleared so they become active again.
 *
 * This function should be called after any operation that truncates the API history
 * to ensure messages are properly restored when their summary or truncation marker is deleted.
 *
 * @param messages - The API conversation history after truncation
 * @returns The cleaned history with orphaned condenseParent and truncationParent fields cleared
 */
export function cleanupAfterTruncation(messages: ApiMessage[]): ApiMessage[] {
	// Collect all condenseIds of summaries that still exist
	const existingSummaryIds = new Set<string>()
	// Collect all truncationIds of truncation markers that still exist
	const existingTruncationIds = new Set<string>()

	for (const msg of messages) {
		if (msg.isSummary && msg.condenseId) {
			existingSummaryIds.add(msg.condenseId)
		}
		if (msg.isTruncationMarker && msg.truncationId) {
			existingTruncationIds.add(msg.truncationId)
		}
	}

	// Clear orphaned parent references for messages whose summary or truncation marker was deleted
	return messages.map((msg) => {
		let needsUpdate = false

		// Check for orphaned condenseParent
		if (msg.condenseParent && !existingSummaryIds.has(msg.condenseParent)) {
			needsUpdate = true
		}

		// Check for orphaned truncationParent
		if (msg.truncationParent && !existingTruncationIds.has(msg.truncationParent)) {
			needsUpdate = true
		}

		if (needsUpdate) {
			// Create a new object without orphaned parent references
			const { condenseParent, truncationParent, ...rest } = msg
			const result: ApiMessage = rest as ApiMessage

			// Keep condenseParent if its summary still exists
			if (condenseParent && existingSummaryIds.has(condenseParent)) {
				result.condenseParent = condenseParent
			}

			// Keep truncationParent if its truncation marker still exists
			if (truncationParent && existingTruncationIds.has(truncationParent)) {
				result.truncationParent = truncationParent
			}

			return result
		}
		return msg
	})
}
