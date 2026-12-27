// kilocode_change - new file
import type { ClineMessage } from "@roo-code/types"

import { COMMAND_OUTPUT_STRING, consolidateCommandsIncremental } from "./consolidateCommands.js"
import { safeJsonParse } from "./safeJsonParse.js"

/** Display-only budget for command output. Storage and model I/O stay full. */
export const COMMAND_OUTPUT_DISPLAY_CHAR_LIMIT = 8_000
const COMMAND_OUTPUT_DISPLAY_HEAD_CHARS = 3_000
const COMMAND_OUTPUT_DISPLAY_TAIL_CHARS = 3_000
const COMMAND_OUTPUT_DISPLAY_MARKER = (omitted: number) =>
	`\n… [truncated ${omitted} chars, expand to load full output] …\n`

/**
 * Host-side IPC bound. Live display keeps a continuous list (cheap-preview
 * historical rows, image budget, 8k command tail) so ChatView does not fold
 * the middle behind a collapse banner. Recycle rehydrates the newest 256-row
 * page; omitMiddle=true is only for an explicit compact projector (row 0,
 * newest WEBVIEW_TRANSCRIPT_DISPLAY_TAIL, hidden metric stubs). A 48k-row /
 * 13MB Scientist snapshot must not JSON.parse on recycle. Jumping a rail
 * tick outside the resident page requests a focus window; do not auto-page
 * on scroll. Images cap at WEBVIEW_TRANSCRIPT_IMAGE_ROWS. Storage and model
 * I/O stay full.
 */
export const WEBVIEW_TRANSCRIPT_DISPLAY_TAIL = 64
export const WEBVIEW_TRANSCRIPT_IMAGE_ROWS = 4
/** Cheap preview for omitted metric stubs (api_req / condense). */
export const WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT = 120
/** Rows kept on each side of a jumped timestamp outside the live tail. */
export const WEBVIEW_TRANSCRIPT_FOCUS_RADIUS = 32
/** Display-only cap for tool / leftover text inside the tail. */
export const WEBVIEW_TRANSCRIPT_TEXT_CHAR_LIMIT = COMMAND_OUTPUT_DISPLAY_CHAR_LIMIT
/** Preview budget for the left-rail user-message index (not ChatRow text). */
export const USER_MESSAGE_RAIL_PREVIEW_CHARS = 120

export interface UserMessageRailTick {
	ts: number
	index: number
	preview: string
}

/** Per-field cap when shrinking JSON tool/api payloads (re-stringified, so newlines stay escaped). */
const JSON_DISPLAY_FIELD_CHAR_LIMIT = 2_000
const JSON_SAFE_TRUNCATION_MARKER = (omitted: number) => `…[truncated ${omitted} chars]…`

function stripImagesForDisplay(message: ClineMessage): ClineMessage {
	const clone: Record<string, unknown> = { ...message }
	delete clone.images
	clone.webviewImagesStripped = true
	return clone as ClineMessage
}

function isUserPromptDisplayMessage(message: Pick<ClineMessage, "type" | "say">, isLeading = false): boolean {
	if (message.type !== "say") {
		return false
	}
	if (message.say === "task" || message.say === "user_feedback") {
		return true
	}
	// Historical conversations stored the first prompt as say:"text".
	// ChatView renders messages[0] in the task header, so that row must
	// stay verbatim even after it leaves the 64-row tail.
	return isLeading && message.say === "text"
}

function isReasoningDisplayMessage(message: Pick<ClineMessage, "type" | "say">): boolean {
	return message.type === "say" && message.say === "reasoning"
}

function isVerbatimDisplayMessage(message: Pick<ClineMessage, "type" | "say">, isLeading = false): boolean {
	return isUserPromptDisplayMessage(message, isLeading) || isReasoningDisplayMessage(message)
}

function cheapPreviewText(text: string, limit = WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT): string {
	if (text.length <= limit) {
		return text
	}
	// Already compacted (content + ellipsis). Re-slicing would clone again and
	// break fold-cache identity on every streaming tick.
	if (text.length === limit + 1 && (text.endsWith("…") || text.startsWith("…"))) {
		return text
	}
	return `${text.slice(0, limit)}…`
}

function cheapPreviewCommandText(text: string, limit = WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT): string {
	if (text.length <= limit) {
		return text
	}
	if (text.length === limit + 1 && text.startsWith("…")) {
		return text
	}
	const marker = `\n${COMMAND_OUTPUT_STRING}`
	const idx = text.indexOf(marker)
	if (idx === -1) {
		return `…${text.slice(-limit)}`
	}
	const command = text.slice(0, idx)
	const output = text.slice(idx + marker.length)
	const commandBudget = Math.min(command.length, Math.max(8, Math.floor(limit / 4)))
	const commandPart = command.length > commandBudget ? `${command.slice(0, commandBudget)}…` : command
	const remaining = Math.max(0, limit - commandPart.length - marker.length)
	const outputPart = output.length > remaining ? output.slice(-remaining) : output
	const preview = `${commandPart}${marker}${outputPart}`
	if (preview.length <= limit) {
		return preview
	}
	return preview.slice(0, limit)
}

/**
 * Keep the row in the continuous list, but drop the payload that Markdown would
 * amplify. api_req_started keeps cost JSON so TaskHeader metrics survive without
 * prefix stubs. Storage stays full; expand still fetches command output by ts.
 */
function projectHistoricalRowForDisplay(message: ClineMessage, isLeading = false): ClineMessage {
	if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
		return message
	}

	// User prompts and reasoning stay verbatim. The 120-char cheap preview is
	// for command / tool / leftover payloads that Markdown would amplify.
	if (isVerbatimDisplayMessage(message, isLeading)) {
		return message
	}

	if (message.type === "say" && message.say === "api_req_started" && message.text) {
		const projectedText = projectJsonTextForDisplay(stripApiReqRequestForDisplay(message.text))
		if (projectedText !== message.text) {
			return { ...message, text: projectedText }
		}
		return message
	}

	let next: ClineMessage = message
	if (next.contextCondense !== undefined && next.contextCondense.summary) {
		next = {
			...next,
			contextCondense: { ...next.contextCondense, summary: "" },
		}
	}
	if (next.text && next.text.length > WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT) {
		const isCommandRow =
			(next.type === "ask" && next.ask === "command") || (next.type === "say" && next.say === "command_output")
		const projectedText = isCommandRow ? cheapPreviewCommandText(next.text) : cheapPreviewText(next.text)
		if (projectedText !== next.text) {
			next = { ...next, text: projectedText }
		}
	}
	if (next.reasoning && next.reasoning.length > WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT) {
		const projectedReasoning = cheapPreviewText(next.reasoning)
		if (projectedReasoning !== next.reasoning) {
			next = { ...next, reasoning: projectedReasoning }
		}
	}
	return next
}

function isMetricStubSource(message: ClineMessage): boolean {
	if (message.type === "say") {
		return message.say === "api_req_started" || message.say === "condense_context"
	}
	return false
}

function metricStubForDisplay(message: ClineMessage): ClineMessage {
	const projected = projectHistoricalRowForDisplay(message, false)
	const clone: Record<string, unknown> = { ...projected, webviewTombstone: true }
	delete clone.images
	return clone as ClineMessage
}

function focusRangeForDisplay(
	messages: ClineMessage[],
	focusTs: number | undefined,
	tailStart: number,
	radius: number,
): { from: number; to: number } | undefined {
	if (typeof focusTs !== "number") {
		return undefined
	}
	const idx = messages.findIndex((message) => message.ts === focusTs)
	if (idx <= 0 || idx >= tailStart) {
		return undefined
	}
	return {
		from: Math.max(1, idx - radius),
		to: Math.min(tailStart, idx + radius + 1),
	}
}

function compactTranscriptForDisplay(
	messages: ClineMessage[],
	tail: number,
	focusTs?: number,
	omitMiddle = false,
): { messages: ClineMessage[]; tombstonedCount: number; changed: boolean } {
	if (messages.length <= tail) {
		return { messages, tombstonedCount: 0, changed: false }
	}

	const tailStart = messages.length - tail
	if (!omitMiddle) {
		let changed = false
		const next = new Array<ClineMessage>(messages.length)
		for (let i = 0; i < messages.length; i++) {
			const message = messages[i]!
			if (i < tailStart) {
				const projected = projectHistoricalRowForDisplay(message, i === 0)
				next[i] = projected
				if (projected !== message) {
					changed = true
				}
			} else {
				next[i] = message
			}
		}
		return {
			messages: changed ? next : messages,
			tombstonedCount: 0,
			changed,
		}
	}

	// Head (task identity) + live tail. Shorter lists still keep row 0 so
	// ChatView does not treat a missing head as the empty start page.
	const focus = focusRangeForDisplay(messages, focusTs, tailStart, WEBVIEW_TRANSCRIPT_FOCUS_RADIUS)
	const next: ClineMessage[] = [messages[0]!]
	let omitted = 0
	let stubs = 0

	for (let i = 1; i < tailStart; i++) {
		const message = messages[i]!
		if (focus && i >= focus.from && i < focus.to) {
			next.push(projectHistoricalRowForDisplay(message, false))
			continue
		}
		if (isMetricStubSource(message)) {
			next.push(metricStubForDisplay(message))
			stubs++
			continue
		}
		omitted++
	}

	for (let i = tailStart; i < messages.length; i++) {
		next.push(messages[i]!)
	}

	return {
		messages: next,
		tombstonedCount: omitted + stubs,
		changed: true,
	}
}

function applyImageBudget(messages: ClineMessage[], imageRows: number): { messages: ClineMessage[]; changed: boolean } {
	if (imageRows <= 0 || messages.length === 0) {
		return { messages, changed: false }
	}

	const imageTsList: number[] = []
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!
		if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
			continue
		}
		if (message.images !== undefined) {
			imageTsList.push(message.ts)
			if (imageTsList.length >= imageRows) {
				break
			}
		}
	}
	if (imageTsList.length < imageRows) {
		return { messages, changed: false }
	}

	const imageBudgetTs = imageTsList[imageTsList.length - 1]!
	let changed = false
	const next = new Array<ClineMessage>(messages.length)
	for (let i = 0; i < messages.length; i++) {
		const message = messages[i]!
		if (message.ts < imageBudgetTs && message.images !== undefined) {
			next[i] = stripImagesForDisplay(message)
			changed = true
		} else {
			next[i] = message
		}
	}
	return { messages: changed ? next : messages, changed }
}

function isUserFeedbackTick(message: ClineMessage): boolean {
	// Include the in-flight send (`partial: true`) so the left jump rail
	// shows the newest user row immediately, not only after persistence.
	return message.type === "say" && message.say === "user_feedback"
}

function railPreviewFor(message: ClineMessage): string {
	const text = typeof message.text === "string" ? message.text.replace(/\s+/g, " ").trim() : ""
	if (!text) {
		return "(empty message)"
	}
	return text.length <= USER_MESSAGE_RAIL_PREVIEW_CHARS ? text : `${text.slice(0, USER_MESSAGE_RAIL_PREVIEW_CHARS)}…`
}

/**
 * Full-history left-rail index. One tick per user_feedback row, including the
 * in-flight send. `startIndex` is the absolute source-array offset of
 * `messages[0]` so a paged snapshot cannot report page-relative indices
 * against `transcriptLength` (those ticks collapse to the top of the rail
 * and the newest user rows disappear).
 * Preview is capped; images/reasoning never ship. Storage stays full.
 */
export function projectUserMessageRailIndex(messages: readonly ClineMessage[], startIndex = 0): UserMessageRailTick[] {
	const ticks: UserMessageRailTick[] = []
	for (let index = 0; index < messages.length; index++) {
		const message = messages[index]!
		if (!isUserFeedbackTick(message)) {
			continue
		}
		ticks.push({ ts: message.ts, index: startIndex + index, preview: railPreviewFor(message) })
	}
	return ticks
}

/**
 * Union two rail snapshots by `ts`. Incoming ticks win when they carry a
 * larger (absolute) index so a later full-history post can correct a
 * page-relative snapshot without dropping older ticks the page omitted.
 */
export function mergeUserMessageRailTicks(
	existing: readonly UserMessageRailTick[] | undefined,
	incoming: readonly UserMessageRailTick[] | undefined,
): UserMessageRailTick[] {
	if (!incoming?.length) {
		return existing?.length ? [...existing] : []
	}
	if (!existing?.length) {
		return [...incoming]
	}
	const byTs = new Map<number, UserMessageRailTick>()
	for (const tick of existing) {
		byTs.set(tick.ts, tick)
	}
	for (const tick of incoming) {
		const prev = byTs.get(tick.ts)
		if (!prev || tick.index >= prev.index) {
			byTs.set(tick.ts, tick)
		}
	}
	return [...byTs.values()].sort((a, b) => a.index - b.index || a.ts - b.ts)
}

/**
 * Bound display projection. Default keeps every row (cheap-preview historical
 * payloads, image budget) so the UI can scroll the full transcript. Pass
 * omitMiddle=true for recycle / in-place compact: row 0 stays so ChatView
 * does not fall through to the empty start page; newest
 * WEBVIEW_TRANSCRIPT_DISPLAY_TAIL rows stay 8k-truncated; omitted
 * api_req/condense rows become hidden metric stubs. A jumped timestamp may
 * keep a cheap-previewed focus window. Storage and model I/O stay full.
 */
export function projectTranscriptBoundForDisplay(
	messages: ClineMessage[],
	tail = WEBVIEW_TRANSCRIPT_DISPLAY_TAIL,
	imageRows = WEBVIEW_TRANSCRIPT_IMAGE_ROWS,
	focusTs?: number,
	omitMiddle = false,
): ClineMessage[] {
	return projectTranscriptBoundForDisplayWithMeta(messages, tail, imageRows, focusTs, omitMiddle).messages
}

export function projectTranscriptBoundForDisplayWithMeta(
	messages: ClineMessage[],
	tail = WEBVIEW_TRANSCRIPT_DISPLAY_TAIL,
	imageRows = WEBVIEW_TRANSCRIPT_IMAGE_ROWS,
	focusTs?: number,
	omitMiddle = false,
): { messages: ClineMessage[]; tombstonedCount: number } {
	if (messages.length === 0) {
		return { messages, tombstonedCount: 0 }
	}

	const compacted = compactTranscriptForDisplay(messages, tail, focusTs, omitMiddle)
	const imaged = applyImageBudget(compacted.messages, imageRows)
	return {
		messages: imaged.changed || compacted.changed ? imaged.messages : messages,
		tombstonedCount: compacted.tombstonedCount,
	}
}

export function isCommandDisplayMessage(message: Pick<ClineMessage, "ask" | "say">): boolean {
	return message.ask === "command" || message.ask === "command_output" || message.say === "command_output"
}

export function truncateDisplayOutput(output: string): string {
	if (output.length <= COMMAND_OUTPUT_DISPLAY_CHAR_LIMIT) {
		return output
	}

	const omitted = output.length - COMMAND_OUTPUT_DISPLAY_HEAD_CHARS - COMMAND_OUTPUT_DISPLAY_TAIL_CHARS
	if (omitted <= 0) {
		return output
	}

	const projected =
		output.slice(0, COMMAND_OUTPUT_DISPLAY_HEAD_CHARS) +
		COMMAND_OUTPUT_DISPLAY_MARKER(omitted) +
		output.slice(-COMMAND_OUTPUT_DISPLAY_TAIL_CHARS)

	return projected.length < output.length ? projected : output
}

export function truncateCommandOutputText(text: string): string {
	const index = text.indexOf(COMMAND_OUTPUT_STRING)

	if (index === -1) {
		return truncateDisplayOutput(text)
	}

	const prefix = text.slice(0, index + COMMAND_OUTPUT_STRING.length)
	const projectedOutput = truncateDisplayOutput(text.slice(index + COMMAND_OUTPUT_STRING.length))
	const projected = prefix + projectedOutput

	return projected.length < text.length ? projected : text
}

function stripApiReqRequestForDisplay(text: string): string {
	const parsed = safeJsonParse<Record<string, unknown>>(text)
	if (!parsed || typeof parsed !== "object" || parsed.request === undefined) {
		return text
	}

	const { request: _request, ...rest } = parsed
	try {
		const projected = JSON.stringify(rest)
		return projected.length < text.length ? projected : text
	} catch {
		return text
	}
}

function looksLikeJsonPayload(text: string): boolean {
	const trimmed = text.trimStart()
	return trimmed.startsWith("{") || trimmed.startsWith("[")
}

function shrinkJsonStringField(value: string): string {
	if (value.length <= JSON_DISPLAY_FIELD_CHAR_LIMIT) {
		return value
	}
	const omitted = value.length - JSON_DISPLAY_FIELD_CHAR_LIMIT
	return value.slice(0, JSON_DISPLAY_FIELD_CHAR_LIMIT) + JSON_SAFE_TRUNCATION_MARKER(omitted)
}

function shrinkJsonValue(value: unknown, depth = 0): unknown {
	if (depth > 8) {
		return value
	}
	if (typeof value === "string") {
		return shrinkJsonStringField(value)
	}
	if (Array.isArray(value)) {
		return value.map((item) => shrinkJsonValue(item, depth + 1))
	}
	if (value && typeof value === "object") {
		const next: Record<string, unknown> = {}
		for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
			next[key] = shrinkJsonValue(nested, depth + 1)
		}
		return next
	}
	return value
}

/**
 * Shrink JSON tool/api payloads by truncating string fields then re-stringify.
 * Never slice the raw JSON text: a 3000-char cut injects a raw newline into a
 * string literal and ChatView JSON.parse throws (9.3.5 field crash).
 */
export function projectJsonTextForDisplay(text: string): string {
	if (!looksLikeJsonPayload(text)) {
		return text.length > WEBVIEW_TRANSCRIPT_TEXT_CHAR_LIMIT ? truncateDisplayOutput(text) : text
	}

	const parsed = safeJsonParse<unknown>(text)
	if (parsed === undefined || typeof parsed !== "object" || parsed === null) {
		return text
	}

	try {
		const projected = JSON.stringify(shrinkJsonValue(parsed))
		return projected.length < text.length ? projected : text
	} catch {
		return text
	}
}

export function projectCommandMessageForDisplay(message: ClineMessage, isLeading = false): ClineMessage {
	if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
		return message
	}

	// Live tail still runs this projector on every messageUpdated tick.
	// User prompts and reasoning must not take the 8k / JSON / leftover cuts.
	if (isVerbatimDisplayMessage(message, isLeading)) {
		return message
	}

	let next: ClineMessage = message

	if (isCommandDisplayMessage(next) && next.text) {
		const projectedText = truncateCommandOutputText(next.text)
		if (projectedText !== next.text) {
			next = {
				...next,
				text: projectedText,
				commandOutputTruncated: true,
				commandOutputOriginalLength: message.text!.length,
			}
		}
	} else if (next.type === "say" && next.say === "api_req_started" && next.text) {
		const projectedText = projectJsonTextForDisplay(stripApiReqRequestForDisplay(next.text))
		if (projectedText !== next.text) {
			next = { ...next, text: projectedText }
		}
	} else if (
		next.text &&
		(next.ask === "tool" || looksLikeJsonPayload(next.text)) &&
		!isVerbatimDisplayMessage(next, isLeading)
	) {
		const projectedText = projectJsonTextForDisplay(next.text)
		if (projectedText !== next.text) {
			next = { ...next, text: projectedText }
		}
	} else if (
		next.text &&
		next.text.length > WEBVIEW_TRANSCRIPT_TEXT_CHAR_LIMIT &&
		!isVerbatimDisplayMessage(next, isLeading)
	) {
		const projectedText = truncateDisplayOutput(next.text)
		if (projectedText !== next.text) {
			next = { ...next, text: projectedText }
		}
	}

	return next
}

/**
 * Project a live commandExecutionStatus JSON payload for the webview. Only the
 * `output` variant is rewritten; started/exited/fallback/timeout stay intact so
 * Run/Kill/Continue controls keep working. Storage and model I/O stay full.
 */
export function projectCommandExecutionStatusTextForDisplay(text: string): string {
	const parsed = safeJsonParse<{ status?: string; output?: string }>(text)
	if (!parsed || parsed.status !== "output" || typeof parsed.output !== "string") {
		return text
	}

	const projectedOutput = truncateDisplayOutput(parsed.output)
	if (projectedOutput === parsed.output) {
		return text
	}

	return JSON.stringify({ ...parsed, output: projectedOutput })
}

/**
 * Project UI transcripts for the webview as head + optional focus window +
 * live tail. Command/tool/api_req rows in the newest projected tail send an
 * 8k preview, including the in-flight partial command. Callers must not
 * persist the returned array. Expand still loads storage via
 * requestCommandOutput. Live posts keep the continuous list; recycle
 * rehydrates the newest 256-row page. omitMiddle=true is only for an
 * explicit compact projector. Jumping a rail tick outside the resident
 * page passes focusTs.
 */
export function projectClineMessagesForDisplay(
	messages: ClineMessage[],
	focusTs?: number,
	omitMiddle = false,
): ClineMessage[] {
	return projectClineMessagesForDisplayWithMeta(messages, focusTs, omitMiddle).messages
}

export function projectClineMessagesForDisplayWithMeta(
	messages: ClineMessage[],
	focusTs?: number,
	omitMiddle = false,
): {
	messages: ClineMessage[]
	tombstonedCount: number
} {
	if (messages.length === 0) {
		return { messages, tombstonedCount: 0 }
	}

	const bounded = projectTranscriptBoundForDisplayWithMeta(
		messages,
		WEBVIEW_TRANSCRIPT_DISPLAY_TAIL,
		WEBVIEW_TRANSCRIPT_IMAGE_ROWS,
		focusTs,
		omitMiddle,
	)
	let changed = bounded.messages !== messages
	const verbatimStart =
		bounded.messages.length > WEBVIEW_TRANSCRIPT_DISPLAY_TAIL
			? bounded.messages.length - WEBVIEW_TRANSCRIPT_DISPLAY_TAIL
			: 0
	const projected = bounded.messages.map((message, index) => {
		if (index < verbatimStart || (message as { webviewTombstone?: boolean }).webviewTombstone === true) {
			return message
		}

		const next = projectCommandMessageForDisplay(message, index === 0)
		if (next !== message) {
			changed = true
		}
		return next
	})

	return {
		messages: changed ? projected : messages,
		tombstonedCount: bounded.tombstonedCount,
	}
}

/**
 * Fold command/MCP sequences, then re-apply the display bound.
 *
 * ChatView used to cache the concatenated fold. Host/webview projectors
 * already 8k-truncate each `command_output` chunk, but the fold joins those
 * chunks with no cap, so a long wait-command session grew without bound
 * after projection. Re-projecting here caps the joined command (tail 8k,
 * historical 120) and keeps fold-cache identity on already-compacted rows.
 * Storage and model I/O stay full.
 */
export function foldCommandsForDisplay(
	messages: ClineMessage[],
	previousInput?: readonly ClineMessage[],
	previousOutput?: readonly ClineMessage[],
): ClineMessage[] {
	const folded = consolidateCommandsIncremental(messages, previousInput, previousOutput)
	// ChatView folds an already-projected list. Do not omit again or a
	// jumped focus window / metric stubs / live history would disappear.
	return projectClineMessagesForDisplayWithMeta(folded, undefined, false).messages
}
