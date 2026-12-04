// kilocode_change - new file
import * as fs from "fs/promises"
import type { FileHandle } from "fs/promises"
import type { Stats } from "fs"
import { randomUUID } from "crypto"
import { Writable } from "stream"
import { pipeline } from "stream/promises"
import { TextDecoder } from "util"
import Parser from "stream-json/Parser"

/** Hard ceilings apply even when a caller supplies larger limits. Bytes mean source UTF-8 bytes. */
export const UI_MESSAGE_PAGE_LIMITS = Object.freeze({
	maxRows: 200,
	maxPageBytes: 1024 * 1024,
	maxRecordBytes: 256 * 1024,
	chunkBytes: 64 * 1024,
})

export interface UiMessagePageOptions {
	/** Inclusive source-array index; defaults to the first/last record for forward/backward. */
	anchorIndex?: number
	direction?: "forward" | "backward"
	maxRows?: number
	maxPageBytes?: number
	maxRecordBytes?: number
	/** Lower values are useful for constrained IO and chunk-boundary tests. */
	chunkBytes?: number
}

export interface UiMessagePage<T> {
	/** Always in ascending source-array order, including backward pages. */
	records: T[]
	startIndex: number
	endIndexExclusive: number
	totalRecords: number
	/** Sum of the exact JSON record byte lengths, excluding array separators/whitespace. */
	bytesRead: number
	previousAnchorIndex: number | null
	nextAnchorIndex: number | null
}

export class UiMessagePageError extends Error {
	constructor(
		public readonly code: "RECORD_TOO_LARGE" | "PAGE_TOO_SMALL" | "SOURCE_CHANGED" | "INVALID_INDEX",
		message: string,
	) {
		super(message)
		this.name = "UiMessagePageError"
	}
}

const HEADER_BYTES = 512
const ENTRY_BYTES = 16
const INDEX_VERSION = 1
const builds = new Map<string, Promise<void>>()

type SourceStamp = Pick<Stats, "size" | "mtimeMs" | "ctimeMs" | "ino" | "dev">
interface IndexHeader {
	version: number
	source: SourceStamp
	count: number
}

/** Separate from the incremental writer's fingerprint sidecar; safe to delete at any time. */
export function uiMessagePageIndexPath(filePath: string): string {
	return `${filePath}.page-idx`
}

function stamp(stat: Stats): SourceStamp {
	return { size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: stat.ino, dev: stat.dev }
}

function sameSource(left: SourceStamp, right: SourceStamp): boolean {
	return (Object.keys(left) as (keyof SourceStamp)[]).every((key) => left[key] === right[key])
}

async function checkSource(filePath: string, source: FileHandle, expected: SourceStamp): Promise<void> {
	if (!sameSource(expected, stamp(await source.stat())) || !sameSource(expected, stamp(await fs.stat(filePath)))) {
		throw new UiMessagePageError("SOURCE_CHANGED", "UI messages changed during indexed reading; retry the page")
	}
}

async function readExactly(file: FileHandle, length: number, position: number): Promise<Buffer> {
	const buffer = Buffer.alloc(length)
	let offset = 0
	while (offset < length) {
		const { bytesRead } = await file.read(buffer, offset, length - offset, position + offset)
		if (bytesRead === 0) {
			throw new UiMessagePageError("INVALID_INDEX", "Unexpected end of indexed UI messages")
		}
		offset += bytesRead
	}
	return buffer
}

async function writeExactly(file: FileHandle, buffer: Buffer, position: number): Promise<void> {
	let offset = 0
	while (offset < buffer.length) {
		const { bytesWritten } = await file.write(buffer, offset, buffer.length - offset, position + offset)
		if (bytesWritten === 0) {
			throw new Error("Unable to write UI message page index")
		}
		offset += bytesWritten
	}
}

async function loadHeader(index: FileHandle, source: SourceStamp): Promise<IndexHeader | undefined> {
	try {
		const raw = await readExactly(index, HEADER_BYTES, 0)
		const header = JSON.parse(raw.toString("utf8").trim()) as IndexHeader
		if (
			header.version !== INDEX_VERSION ||
			!header.source ||
			!sameSource(source, header.source) ||
			!Number.isSafeInteger(header.count) ||
			header.count < 0 ||
			header.count > source.size ||
			(await index.stat()).size !== HEADER_BYTES + header.count * ENTRY_BYTES
		) {
			return undefined
		}
		return header
	} catch (error) {
		if (error instanceof SyntaxError || error instanceof UiMessagePageError) {
			return undefined // A missing/torn/stale cache is rebuilt, never treated as source data.
		}
		throw error
	}
}

function isWhitespace(byte: number): boolean {
	return byte === 32 || byte === 9 || byte === 10 || byte === 13
}

/**
 * Scan raw bytes for offsets while stream-json independently validates JSON grammar.
 * No packed string/key/number values: even validation never assembles the transcript.
 * The byte scanner's quote/escape/depth state survives chunks, including split UTF-8.
 */
async function buildIndex(
	filePath: string,
	source: FileHandle,
	sourceStamp: SourceStamp,
	chunkBytes: number,
): Promise<void> {
	const destination = uiMessagePageIndexPath(filePath)
	const temporary = `${destination}.${randomUUID()}.tmp`
	const index = await fs.open(temporary, "wx")
	try {
		await writeExactly(index, Buffer.alloc(HEADER_BYTES, 32), 0)
		let position = 0
		let count = 0
		let started = false
		let finished = false
		let recordStart = -1
		let depth = 0
		let inString = false
		let escaped = false
		const scan = async function* (chunks: AsyncIterable<Buffer>) {
			for await (const chunk of chunks) {
				const entries: number[] = []
				const finishRecord = (end: number) => {
					entries.push(recordStart, end - recordStart)
					recordStart = -1
				}
				for (const byte of chunk) {
					const offset = position++
					if (!started) {
						if (isWhitespace(byte)) continue
						if (byte !== 91) throw new SyntaxError("UI messages must be a top-level JSON array")
						started = true
						continue
					}
					if (finished) continue // stream-json rejects any non-whitespace trailing data.
					if (recordStart >= 0 && !inString && depth === 0) {
						if (byte === 44 || byte === 93 || isWhitespace(byte)) finishRecord(offset)
					}
					if (recordStart < 0) {
						if (isWhitespace(byte) || byte === 44) continue
						if (byte === 93) {
							finished = true
							continue
						}
						recordStart = offset
					}
					if (offset - recordStart + 1 > UI_MESSAGE_PAGE_LIMITS.maxRecordBytes) {
						throw new UiMessagePageError(
							"RECORD_TOO_LARGE",
							`UI message ${count + entries.length / 2} exceeds the record byte limit`,
						)
					}
					if (inString) {
						if (escaped) escaped = false
						else if (byte === 92) escaped = true
						else if (byte === 34) {
							inString = false
							if (depth === 0) finishRecord(offset + 1)
						}
					} else if (byte === 34) inString = true
					else if (byte === 123 || byte === 91) depth++
					else if (byte === 125 || byte === 93) {
						depth--
						if (depth === 0) finishRecord(offset + 1)
					}
				}
				const buffer = Buffer.alloc(entries.length * 8)
				entries.forEach((value, i) => buffer.writeDoubleLE(value, i * 8))
				await writeExactly(index, buffer, HEADER_BYTES + count * ENTRY_BYTES)
				count += entries.length / 2
				yield chunk
			}
		}
		await pipeline(
			source.createReadStream({ start: 0, autoClose: false, highWaterMark: chunkBytes }),
			scan,
			new Parser({ packValues: false, packKeys: false, packStrings: false, packNumbers: false }),
			new Writable({
				objectMode: true,
				write(_token, _encoding, callback) {
					callback()
				},
			}),
		)
		if (!started || !finished || recordStart >= 0) throw new SyntaxError("Incomplete UI messages array")
		await checkSource(filePath, source, sourceStamp)
		const header = Buffer.alloc(HEADER_BYTES, 32)
		const text = JSON.stringify({ version: INDEX_VERSION, source: sourceStamp, count } satisfies IndexHeader)
		if (Buffer.byteLength(text) > HEADER_BYTES) throw new Error("UI message index header overflow")
		header.write(text, "utf8")
		await writeExactly(index, header, 0)
		await index.close()
		await fs.rename(temporary, destination)
	} finally {
		await index.close()
		await fs.rm(temporary, { force: true })
	}
}

async function openIndex(filePath: string, source: FileHandle, sourceStamp: SourceStamp, chunkBytes: number) {
	const pending = builds.get(filePath)
	if (pending) await pending
	let index: FileHandle | undefined
	try {
		index = await fs.open(uiMessagePageIndexPath(filePath), "r")
	} catch (error) {
		if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error
	}
	if (index) {
		try {
			const header = await loadHeader(index, sourceStamp)
			if (header) return { index, header }
		} catch (error) {
			await index.close()
			throw error
		}
		await index.close()
	}
	// Another reader may have started building while this reader inspected the header.
	const concurrent = builds.get(filePath)
	if (concurrent) {
		await concurrent
		return openIndex(filePath, source, sourceStamp, chunkBytes)
	}
	const building = buildIndex(filePath, source, sourceStamp, chunkBytes)
	builds.set(filePath, building)
	try {
		await building
	} finally {
		if (builds.get(filePath) === building) builds.delete(filePath)
	}
	index = await fs.open(uiMessagePageIndexPath(filePath), "r")
	const header = await loadHeader(index, sourceStamp)
	if (!header) {
		await index.close()
		throw new UiMessagePageError("INVALID_INDEX", "Unable to build a current UI message page index")
	}
	return { index, header }
}

function limit(value: number | undefined, ceiling: number, name: string): number {
	if (value === undefined) return ceiling
	if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError(`${name} must be a positive safe integer`)
	return Math.min(value, ceiling)
}

/**
 * Direct import entry point; does not call or alter readTaskMessages or seed its writer cache.
 * Lazily builds an atomic, disposable binary sidecar. Indexing uses bounded chunks and
 * page reads use positional IO, never readFile or parsing the complete source array.
 * Source replacement/mutation rejects the operation; callers may retry. A missing source
 * propagates ENOENT. Malformed JSON and oversized records reject without publishing an index.
 * maxPageBytes bounds the sum of record JSON bytes, not JS heap size or transport envelopes.
 */
export async function readUiMessagesPage<T = unknown>(
	filePath: string,
	options: UiMessagePageOptions = {},
): Promise<UiMessagePage<T>> {
	const maxRows = limit(options.maxRows, UI_MESSAGE_PAGE_LIMITS.maxRows, "maxRows")
	const maxBytes = limit(options.maxPageBytes, UI_MESSAGE_PAGE_LIMITS.maxPageBytes, "maxPageBytes")
	const maxRecord = limit(options.maxRecordBytes, UI_MESSAGE_PAGE_LIMITS.maxRecordBytes, "maxRecordBytes")
	const chunkBytes = limit(options.chunkBytes, UI_MESSAGE_PAGE_LIMITS.chunkBytes, "chunkBytes")
	const direction = options.direction ?? "forward"
	if (direction !== "forward" && direction !== "backward") throw new RangeError("Invalid page direction")
	if (options.anchorIndex !== undefined && (!Number.isSafeInteger(options.anchorIndex) || options.anchorIndex < 0)) {
		throw new RangeError("anchorIndex must be a non-negative safe integer")
	}
	const source = await fs.open(filePath, "r")
	try {
		const sourceStamp = stamp(await source.stat())
		const { index, header } = await openIndex(filePath, source, sourceStamp, chunkBytes)
		try {
			const anchor = options.anchorIndex ?? (direction === "forward" ? 0 : header.count - 1)
			if (anchor > header.count || (direction === "backward" && anchor === header.count && header.count > 0)) {
				throw new RangeError("anchorIndex is outside the source array")
			}
			const records: T[] = []
			let bytesRead = 0
			let cursor = anchor
			const step = direction === "forward" ? 1 : -1
			while (cursor >= 0 && cursor < header.count && records.length < maxRows) {
				const entry = await readExactly(index, ENTRY_BYTES, HEADER_BYTES + cursor * ENTRY_BYTES)
				const start = entry.readDoubleLE(0)
				const length = entry.readDoubleLE(8)
				if (
					!Number.isSafeInteger(start) ||
					!Number.isSafeInteger(length) ||
					start < 1 ||
					length < 1 ||
					start + length >= sourceStamp.size
				) {
					throw new UiMessagePageError(
						"INVALID_INDEX",
						"Invalid UI message byte range; delete the sidecar and retry",
					)
				}
				if (length > UI_MESSAGE_PAGE_LIMITS.maxRecordBytes) {
					throw new UiMessagePageError(
						"RECORD_TOO_LARGE",
						`UI message ${cursor} exceeds the hard record byte limit`,
					)
				}
				if (length > maxRecord)
					throw new UiMessagePageError(
						"RECORD_TOO_LARGE",
						`UI message ${cursor} exceeds the record byte limit`,
					)
				if (bytesRead + length > maxBytes) {
					if (!records.length)
						throw new UiMessagePageError(
							"PAGE_TOO_SMALL",
							`UI message ${cursor} exceeds the page byte limit`,
						)
					break
				}
				const raw = await readExactly(source, length, start)
				records.push(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)) as T)
				bytesRead += length
				cursor += step
			}
			await checkSource(filePath, source, sourceStamp)
			if (direction === "backward") records.reverse()
			const startIndex = records.length ? (direction === "forward" ? anchor : cursor + 1) : Math.max(0, anchor)
			const endIndexExclusive = startIndex + records.length
			return {
				records,
				startIndex,
				endIndexExclusive,
				totalRecords: header.count,
				bytesRead,
				previousAnchorIndex: startIndex > 0 ? startIndex - 1 : null,
				nextAnchorIndex: endIndexExclusive < header.count ? endIndexExclusive : null,
			}
		} finally {
			await index.close()
		}
	} finally {
		await source.close()
	}
}
