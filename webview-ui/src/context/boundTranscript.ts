// kilocode_change - new file
import type { ClineMessage } from "@roo-code/types"

/**
 * Bounded transcript projection for the webview (kilocode_change).
 *
 * Live display keeps a continuous list: cheap-preview historical rows, 8k
 * tail, image budget. Recycle rehydrates the newest 256-row page; in-place
 * compact (compactRenderer) only re-projects image/command tails and must
 * not omit the live middle. A 48k-row snapshot must not re-inflate after
 * recycle. This projector:
 *   - keeps row 0 (task identity; ChatView empty-list is the start page)
 *   - live: keeps every middle row (cheap-previewed)
 *   - compact: keeps newest `tail` rows and hidden metric stubs
 *   - compact: keeps a host focus window (middle non-stubs, capped)
 *   - caps images so streaming cannot re-inflate stripped blobs
 *   - caches ONLY the final clone (never the full source)
 *   - host omittedHint is a count only; it must not fold the middle
 *
 * Storage and model I/O stay full. Jumping a rail tick outside the resident
 * window requests a host focus page; scrolling to the top loads older rows.
 *
 * Identity stability contract (critical for the incremental caches in
 * consolidateCommandsIncremental / consolidateTokenUsageIncremental /
 * filterVisibleMessagesIncremental):
 *   - Ordinary streaming appends keep already-projected identities.
 *   - Compact: the row that just left the tail is omitted (or stubbed).
 *   - Live: historical rows stay in the list with cheap-preview clones.
 *   - Focus-window rows keep identity until the next host snapshot.
 *   - Rebuild only when the input object is not our clone, or compact/image
 *     flags change. Task switch / rewind resets the cache.
 */

export interface TranscriptWindow {
	startIndex: number
	messages: ClineMessage[]
	hasPrevious: boolean
	hasNext: boolean
}

export function appendLiveTranscriptMessage(
	window: TranscriptWindow,
	message: ClineMessage,
	maxRows: number,
): TranscriptWindow | undefined {
	if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw new RangeError("maxRows must be positive")
	if (window.hasNext) return undefined

	const messages = [...window.messages, message]
	const excess = Math.max(0, messages.length - maxRows)
	return {
		startIndex: window.startIndex + excess,
		messages: excess ? messages.slice(excess) : messages,
		hasPrevious: window.hasPrevious || excess > 0,
		hasNext: false,
	}
}

function capTranscriptWindow(window: TranscriptWindow, maxRows: number): TranscriptWindow {
	if (window.messages.length <= maxRows) return window
	const startIndex = window.startIndex + window.messages.length - maxRows
	return {
		startIndex,
		messages: window.messages.slice(-maxRows),
		hasPrevious: startIndex > 0 || window.hasPrevious,
		hasNext: window.hasNext,
	}
}

export function mergeTranscriptPage(
	current: TranscriptWindow,
	incoming: TranscriptWindow,
	maxRows: number,
): TranscriptWindow {
	if (!Number.isSafeInteger(maxRows) || maxRows < 1) throw new RangeError("maxRows must be positive")
	if (current.messages.length === 0) return capTranscriptWindow(incoming, maxRows)
	const currentEnd = current.startIndex + current.messages.length
	const incomingEnd = incoming.startIndex + incoming.messages.length
	const isContinuous = incoming.startIndex <= currentEnd && incomingEnd >= current.startIndex
	if (!isContinuous) return capTranscriptWindow(incoming, maxRows)
	const unionStart = Math.min(current.startIndex, incoming.startIndex)
	const unionEnd = Math.max(currentEnd, incomingEnd)
	const rows = new Map<number, ClineMessage>()
	incoming.messages.forEach((message, offset) => rows.set(incoming.startIndex + offset, message))
	// Preserve resident rows that may have received live updates after the page request.
	current.messages.forEach((message, offset) => rows.set(current.startIndex + offset, message))
	let mergedStart = unionStart
	let mergedEnd = unionEnd
	if (mergedEnd - mergedStart > maxRows) {
		const addedBefore = incoming.startIndex < current.startIndex
		if (addedBefore) mergedEnd = mergedStart + maxRows
		else mergedStart = mergedEnd - maxRows
	}
	const messages: ClineMessage[] = []
	for (let index = mergedStart; index < mergedEnd; index++) {
		const message = rows.get(index)
		if (!message) {
			if (messages.length === 0) {
				mergedStart = index + 1
				continue
			}
			mergedEnd = index
			break
		}
		messages.push(message)
	}
	return {
		startIndex: mergedStart,
		messages,
		hasPrevious:
			mergedStart > unionStart ||
			(mergedStart > 0 &&
				(incoming.startIndex <= current.startIndex ? incoming.hasPrevious : current.hasPrevious)),
		hasNext: mergedEnd < unionEnd || (incomingEnd >= currentEnd ? incoming.hasNext : current.hasNext),
	}
}

/** Resident page window kept in the webview; older/newer rows load by paging. */
export const BOUND_TRANSCRIPT_WINDOW_ROWS = 256
/** Newest rows stay 8k-truncated (host). Live keeps the paged window continuous. */
export const BOUND_TRANSCRIPT_TAIL = 64
/** Extra verbatim rows tolerated before compacting (paging still owns history). */
export const BOUND_TRANSCRIPT_HYSTERESIS = 16
/** Align with host WEBVIEW_TRANSCRIPT_HISTORICAL_CHAR_LIMIT. */
export const BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT = 120
/** Align with host WEBVIEW_TRANSCRIPT_FOCUS_RADIUS. */
export const BOUND_TRANSCRIPT_FOCUS_RADIUS = 32
// kilocode_change start: image budget — loop image-reading tasks stack hundreds of
// MB-scale base64 strings (UTF-16 doubles ASCII base64). Keep images on the
// most recent image-bearing rows only; older rows keep their text but drop blobs.
export const BOUND_TRANSCRIPT_IMAGE_ROWS = 4
// kilocode_change end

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

function cheapPreviewText(text: string, limit = BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT): string {
	if (text.length <= limit) {
		return text
	}
	// Already compacted (content + ellipsis). Re-slicing would shrink again.
	if (text.length === limit + 1 && (text.endsWith("…") || text.startsWith("…"))) {
		return text
	}
	return `${text.slice(0, limit)}…`
}

function cheapPreviewCommandText(text: string, limit = BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT): string {
	if (text.length <= limit) {
		return text
	}
	if (text.length === limit + 1 && text.startsWith("…")) {
		return text
	}
	const marker = "\nOutput:"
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

function compactApiReqText(text: string): string {
	try {
		const parsed = JSON.parse(text) as Record<string, unknown>
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.request !== undefined) {
			const { request: _request, ...rest } = parsed
			const projected = JSON.stringify(rest)
			if (projected.length < text.length) {
				return cheapPreviewText(projected)
			}
		}
	} catch {
		// Not JSON — fall through to a cheap preview.
	}
	return cheapPreviewText(text)
}

/**
 * One clone, one payload. Compact text and/or drop images in a single object
 * so we never materialize an intermediate historical row that still holds
 * base64 blobs (the previous two-pass projector did exactly that).
 */
function projectRow(message: ClineMessage, compact: boolean, stripImages: boolean, isLeading = false): ClineMessage {
	if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
		return message
	}

	// User prompts and reasoning stay verbatim. Cheap-previewing those rows
	// made the header, "You said" rows, and thinking blocks unreadable after
	// they left the 64-row tail.
	if (isVerbatimDisplayMessage(message, isLeading) && !stripImages) {
		return message
	}

	const doStrip = stripImages && (message as { images?: unknown }).images !== undefined
	let mutated = doStrip
	let text = message.text
	let reasoning = message.reasoning
	let contextCondense = message.contextCondense

	if (compact && !isVerbatimDisplayMessage(message, isLeading)) {
		if (message.type === "say" && message.say === "api_req_started" && text) {
			const projectedText = compactApiReqText(text)
			if (projectedText !== text) {
				text = projectedText
				mutated = true
			}
			if (!mutated) {
				return message
			}
			const clone: Record<string, unknown> = { ...message, text }
			if (doStrip) {
				delete clone.images
				clone.webviewImagesStripped = true
			}
			return clone as ClineMessage
		}

		if (contextCondense !== undefined && contextCondense.summary) {
			contextCondense = { ...contextCondense, summary: "" }
			mutated = true
		}
		if (text && text.length > BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT) {
			const isCommandRow =
				(message.type === "ask" && message.ask === "command") ||
				(message.type === "say" && message.say === "command_output")
			const projectedText = isCommandRow ? cheapPreviewCommandText(text) : cheapPreviewText(text)
			if (projectedText !== text) {
				text = projectedText
				mutated = true
			}
		}
		if (reasoning && reasoning.length > BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT) {
			const projectedReasoning = cheapPreviewText(reasoning)
			if (projectedReasoning !== reasoning) {
				reasoning = projectedReasoning
				mutated = true
			}
		}
	}

	if (!mutated) {
		return message
	}

	const clone: Record<string, unknown> = { ...message, text, reasoning }
	if (contextCondense !== message.contextCondense) {
		clone.contextCondense = contextCondense
	}
	if (doStrip) {
		delete clone.images
		clone.webviewImagesStripped = true
	}
	return clone as ClineMessage
}

function isMetricStubSource(message: ClineMessage): boolean {
	return message.type === "say" && (message.say === "api_req_started" || message.say === "condense_context")
}

function metricStubForDisplay(message: ClineMessage): ClineMessage {
	if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
		if ((message as { images?: unknown }).images === undefined) {
			return message
		}
		const clone: Record<string, unknown> = { ...message }
		delete clone.images
		return clone as ClineMessage
	}
	const projected = projectRow(message, true, true, false)
	const clone: Record<string, unknown> = { ...projected, webviewTombstone: true }
	delete clone.images
	return clone as ClineMessage
}

export interface BoundTranscriptProjector {
	project(messages: readonly ClineMessage[], omittedHint?: number, omitMiddle?: boolean): ClineMessage[]
	/** Rows omitted from the resident list (host hint + streaming omits). */
	readonly tombstonedCount: number
}

export function createBoundTranscriptProjector(
	tail = BOUND_TRANSCRIPT_TAIL,
	_hysteresis = BOUND_TRANSCRIPT_HYSTERESIS,
	// kilocode_change: image budget is injectable for tests (default keeps the
	// newest BOUND_TRANSCRIPT_IMAGE_ROWS image-bearing rows with images).
	imageRows = BOUND_TRANSCRIPT_IMAGE_ROWS,
	focusRadius = BOUND_TRANSCRIPT_FOCUS_RADIUS,
	omitMiddleDefault = false,
): BoundTranscriptProjector {
	const focusMax = focusRadius <= 0 ? 0 : 2 * focusRadius + 1
	let anchorHeadTs: number | undefined // conversation identity guard
	let lastTailTs = 0
	let tombstoned = 0
	let extrasSeeded = false
	let extraKeepSet = new Set<number>()
	let omitMiddleSticky = omitMiddleDefault
	// Final projected row only. Storing the pre-projection `source` pinned every
	// historical 8k/base64 payload after React had already swapped to the clone.
	let rowCache = new Map<number, { clone: ClineMessage; compact: boolean }>()

	const reset = (headTs: number | undefined) => {
		anchorHeadTs = headTs
		lastTailTs = 0
		tombstoned = 0
		extrasSeeded = false
		extraKeepSet = new Set()
		omitMiddleSticky = omitMiddleDefault
		rowCache = new Map()
	}

	const takeCached = (
		message: ClineMessage,
		compact: boolean,
		stripImages: boolean,
		isLeading: boolean,
		asStub: boolean,
	): ClineMessage => {
		const cached = rowCache.get(message.ts)
		if (cached && cached.clone === message && cached.compact === compact) {
			const cloneHasImages = (message as { images?: unknown }).images !== undefined
			const wantImages = !stripImages && !asStub && cloneHasImages
			if (cloneHasImages === wantImages) {
				if (asStub === ((message as { webviewTombstone?: boolean }).webviewTombstone === true)) {
					return cached.clone
				}
			}
		}
		const clone = asStub ? metricStubForDisplay(message) : projectRow(message, compact, stripImages, isLeading)
		rowCache.set(message.ts, { clone, compact })
		return clone
	}

	const projectAll = (
		messages: readonly ClineMessage[],
		seedFromHost: boolean,
		omitMiddle: boolean,
	): { out: ClineMessage[]; omittedNow: number; stubsNow: number } => {
		if (messages.length <= tail || !omitMiddle) {
			const keepImages = new Set<number>()
			if (imageRows > 0) {
				for (let i = messages.length - 1; i >= 0; i--) {
					const candidate = messages[i]!
					if ((candidate as { webviewTombstone?: boolean }).webviewTombstone === true) {
						continue
					}
					if ((candidate as { images?: unknown }).images !== undefined) {
						keepImages.add(candidate.ts)
						if (keepImages.size >= imageRows) {
							break
						}
					}
				}
			}

			const tailStart = messages.length > tail ? messages.length - tail : 0
			let changed = false
			const out: ClineMessage[] = new Array(messages.length)
			const liveTs = new Set<number>()
			for (let i = 0; i < messages.length; i++) {
				const message = messages[i]!
				liveTs.add(message.ts)
				const stripImages =
					(message as { images?: unknown }).images !== undefined && !keepImages.has(message.ts)
				const compact = i < tailStart
				const clone = takeCached(message, compact, stripImages, i === 0, false)
				out[i] = clone
				if (clone !== message) {
					changed = true
				}
			}
			if (rowCache.size > liveTs.size) {
				for (const ts of [...rowCache.keys()]) {
					if (!liveTs.has(ts)) {
						rowCache.delete(ts)
					}
				}
			}
			return { out: changed ? out : (messages as ClineMessage[]), omittedNow: 0, stubsNow: 0 }
		}

		const tailStart = messages.length - tail
		if (seedFromHost) {
			const candidates: number[] = []
			for (let i = 1; i < tailStart; i++) {
				const message = messages[i]!
				if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
					continue
				}
				if (isMetricStubSource(message)) {
					continue
				}
				candidates.push(message.ts)
			}
			// Host focus windows are already bounded (2*radius+1). A full
			// unprojected list is larger than that — omit it so a 48k
			// snapshot cannot re-enter as "extras".
			extraKeepSet = candidates.length <= focusMax ? new Set(candidates) : new Set()
			extrasSeeded = true
		} else if (!extrasSeeded) {
			extraKeepSet = new Set()
			extrasSeeded = true
		}

		const keepTs = new Set<number>()
		keepTs.add(messages[0]!.ts)
		for (let i = tailStart; i < messages.length; i++) {
			keepTs.add(messages[i]!.ts)
		}
		for (let i = 1; i < tailStart; i++) {
			const message = messages[i]!
			if (
				(message as { webviewTombstone?: boolean }).webviewTombstone === true ||
				isMetricStubSource(message) ||
				extraKeepSet.has(message.ts)
			) {
				keepTs.add(message.ts)
			}
		}

		const keepImages = new Set<number>()
		if (imageRows > 0) {
			for (let i = messages.length - 1; i >= 0; i--) {
				const candidate = messages[i]!
				if (!keepTs.has(candidate.ts)) {
					continue
				}
				if ((candidate as { webviewTombstone?: boolean }).webviewTombstone === true) {
					continue
				}
				if (isMetricStubSource(candidate) && i < tailStart) {
					continue
				}
				if ((candidate as { images?: unknown }).images !== undefined) {
					keepImages.add(candidate.ts)
					if (keepImages.size >= imageRows) {
						break
					}
				}
			}
		}

		const out: ClineMessage[] = []
		let omittedNow = 0
		let stubsNow = 0
		const liveTs = new Set<number>()

		const pushKept = (message: ClineMessage, compact: boolean, isLeading: boolean, asStub: boolean) => {
			const stripImages =
				!asStub && (message as { images?: unknown }).images !== undefined && !keepImages.has(message.ts)
			const clone = takeCached(message, compact, stripImages, isLeading, asStub)
			out.push(clone)
			liveTs.add(clone.ts)
		}

		pushKept(messages[0]!, false, true, false)

		for (let i = 1; i < tailStart; i++) {
			const message = messages[i]!
			if ((message as { webviewTombstone?: boolean }).webviewTombstone === true) {
				pushKept(message, true, false, true)
				continue
			}
			if (isMetricStubSource(message)) {
				pushKept(message, true, false, true)
				stubsNow++
				continue
			}
			if (extraKeepSet.has(message.ts)) {
				pushKept(message, true, false, false)
				continue
			}
			omittedNow++
		}

		for (let i = tailStart; i < messages.length; i++) {
			pushKept(messages[i]!, false, false, false)
		}

		if (rowCache.size > liveTs.size) {
			for (const ts of [...rowCache.keys()]) {
				if (!liveTs.has(ts)) {
					rowCache.delete(ts)
				}
			}
		}

		return { out, omittedNow, stubsNow }
	}

	return {
		get tombstonedCount() {
			return tombstoned
		},
		project(messages: readonly ClineMessage[], omittedHint?: number, omitMiddle?: boolean): ClineMessage[] {
			if (messages.length === 0) {
				tombstoned = typeof omittedHint === "number" ? omittedHint : 0
				reset(undefined)
				return messages as ClineMessage[]
			}

			const headTs = messages[0]!.ts
			const tailTs = messages[messages.length - 1]!.ts
			if (anchorHeadTs === undefined) {
				anchorHeadTs = headTs
			} else if (headTs !== anchorHeadTs || tailTs < lastTailTs) {
				reset(headTs)
			}

			const seedFromHost = typeof omittedHint === "number"
			if (typeof omitMiddle === "boolean") {
				omitMiddleSticky = omitMiddle
			}
			// Host omittedHint is a count of rows already outside this page.
			// Do not sticky-omit the middle from a positive hint: live/fallback
			// snapshots stay continuous; only an explicit omitMiddle=true
			// (recycle compact) folds head+tail.
			if (seedFromHost) {
				extrasSeeded = false
				extraKeepSet = new Set()
			}

			const { out, omittedNow, stubsNow } = projectAll(messages, seedFromHost, omitMiddleSticky)
			if (seedFromHost) {
				// Host already counted omitted rows + metric stubs. Only add
				// extra omits this projector still had to drop (48k snapshot).
				tombstoned = omittedHint + omittedNow
			} else {
				tombstoned += omittedNow + stubsNow
			}
			lastTailTs = tailTs
			return out
		},
	}
}

// kilocode_change start: per-session projector registry for parallel subagent
// conversations. Each subagent session gets its own projector (its own head
// identity / boundary); removing the session releases the projector and its
// identity caches. The webview used to push subagent messages verbatim into
// parallelSessionMessages[sessionId] forever — a 3-day image-reading run
// pushed the renderer to 5.4GB (2026-11-04 field sample) because 9.3.1 only
// bounded the MAIN conversation transcript.
const boundTranscriptProjectors = new Map<string, BoundTranscriptProjector>()

export function getParallelProjector(sessionId: string): BoundTranscriptProjector {
	let projector = boundTranscriptProjectors.get(sessionId)
	if (!projector) {
		projector = createBoundTranscriptProjector()
		boundTranscriptProjectors.set(sessionId, projector)
	}
	return projector
}

/** Drop projectors (and their caches) for sessions that no longer exist. */
export function pruneParallelProjectors(liveSessionIds: Iterable<string>): void {
	for (const sessionId of [...boundTranscriptProjectors.keys()]) {
		let live = false
		for (const id of liveSessionIds) {
			if (id === sessionId) {
				live = true
				break
			}
		}
		if (!live) {
			boundTranscriptProjectors.delete(sessionId)
		}
	}
}
// kilocode_change end
