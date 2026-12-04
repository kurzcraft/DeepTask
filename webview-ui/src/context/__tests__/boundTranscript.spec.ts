// kilocode_change - new file
import type { ClineMessage } from "@roo-code/types"
import { describe, expect, it } from "vitest"

import {
	BOUND_TRANSCRIPT_FOCUS_RADIUS,
	BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT,
	BOUND_TRANSCRIPT_IMAGE_ROWS,
	BOUND_TRANSCRIPT_TAIL,
	createBoundTranscriptProjector,
	getParallelProjector,
	pruneParallelProjectors,
} from "../boundTranscript"

function msg(ts: number, extra: Partial<ClineMessage> = {}): ClineMessage {
	return { ts, type: "say", say: "text", text: `payload-${ts}-`.padEnd(2000, "x"), ...extra } as ClineMessage
}

function bulk(count: number, startTs = 1): ClineMessage[] {
	return Array.from({ length: count }, (_, i) => msg(startTs + i))
}

function imgMsg(ts: number): ClineMessage {
	return msg(ts, { images: ["data:image/png;base64," + "A".repeat(64)] } as Partial<ClineMessage>)
}

describe("createBoundTranscriptProjector", () => {
	it("keeps the default webview bound aligned with the host tail/image budget", () => {
		expect(BOUND_TRANSCRIPT_TAIL).toBe(64)
		expect(BOUND_TRANSCRIPT_IMAGE_ROWS).toBe(4)
		expect(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT).toBe(120)
		expect(BOUND_TRANSCRIPT_FOCUS_RADIUS).toBe(32)
	})

	it("returns the input untouched when no images need stripping", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const messages = bulk(9)
		const out = projector.project(messages)
		expect(out).toBe(messages)
		expect(projector.tombstonedCount).toBe(0)
	})

	it("keeps a continuous cheap-previewed list by default so the UI does not fold history", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const messages = bulk(30)
		const out = projector.project(messages)

		expect(out).toHaveLength(30)
		expect(out[0]).toBe(messages[0])
		expect(out[0]!.text).toHaveLength(2000)
		expect(out[1]!.text!.length).toBeLessThanOrEqual(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT + 1)
		expect(out.some((row) => row.ts === 2)).toBe(true)
		expect(projector.tombstonedCount).toBe(0)
	})

	it("omits the middle of a long list when compact is requested", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const messages = bulk(30)
		const out = projector.project(messages, undefined, true)

		expect(out).toHaveLength(11)
		expect(out[0]).toBe(messages[0])
		expect(out[0]!.ts).toBe(1)
		expect(out[0]!.text).toHaveLength(2000)
		expect(out.slice(1).map((row) => row.ts)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 30])
		expect(out.some((row) => row.ts === 2)).toBe(false)
		expect((out[0] as { webviewTombstone?: boolean }).webviewTombstone).toBeUndefined()
		expect(projector.tombstonedCount).toBe(19)
	})

	it("keeps omitted api_req rows as hidden metric stubs", () => {
		const projector = createBoundTranscriptProjector(4, 2)
		const taskRow = { ts: 1, type: "say", say: "text", text: "do the thing" } as ClineMessage
		const apiReq = {
			ts: 2,
			type: "say",
			say: "api_req_started",
			text: JSON.stringify({ tokensIn: 100, tokensOut: 50, cost: 0.5 }),
		} as ClineMessage
		const messages = [taskRow, apiReq, ...bulk(10, 3)]
		const out = projector.project(messages, undefined, true)
		expect(out).toHaveLength(6)
		expect(out[1]!.say).toBe("api_req_started")
		expect((out[1] as { webviewTombstone?: boolean }).webviewTombstone).toBe(true)
		expect(JSON.parse(out[1]!.text!)).toMatchObject({ tokensIn: 100, tokensOut: 50, cost: 0.5 })
		expect(projector.tombstonedCount).toBe(7)
	})

	it("keeps omitted condense rows as hidden metric stubs", () => {
		const projector = createBoundTranscriptProjector(4, 2)
		const taskRow = { ts: 1, type: "say", say: "text", text: "do the thing" } as ClineMessage
		const condense = {
			ts: 2,
			type: "say",
			say: "condense_context",
			text: "long summary".padEnd(5000, "y"),
			contextCondense: { cost: 0.25, newContextTokens: 1200, summary: "keep cost, drop summary" },
		} as unknown as ClineMessage
		const messages = [taskRow, condense, ...bulk(10, 3)]
		const out = projector.project(messages, undefined, true)
		expect(out).toHaveLength(6)
		expect((out[1] as { webviewTombstone?: boolean }).webviewTombstone).toBe(true)
		expect(out[1]!.say).toBe("condense_context")
		expect(out[1]!.text!.length).toBeLessThanOrEqual(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT + 1)
		expect(out[1]!.contextCondense?.summary).toBe("")
		expect(condense.text).toContain("long summary")
	})

	it("keeps a host focus window that already fits the radius", () => {
		const projector = createBoundTranscriptProjector(4, 2, 5, 2)
		const compact = [msg(1), msg(8), msg(9), msg(10), ...bulk(4, 20)]
		const out = projector.project(compact, 12)
		expect(out.map((row) => row.ts)).toEqual([1, 8, 9, 10, 20, 21, 22, 23])
		expect(out[1]!.text!.length).toBeLessThanOrEqual(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT + 1)
		expect(projector.tombstonedCount).toBe(12)
	})

	it("does not treat a 48k unprojected snapshot as a focus window", () => {
		const projector = createBoundTranscriptProjector(10, 4, 4, 2)
		const messages = bulk(80)
		const out = projector.project(messages, 0, true)
		expect(out).toHaveLength(11)
		expect(out[0]!.ts).toBe(1)
		expect(out[1]!.ts).toBe(71)
		expect(projector.tombstonedCount).toBe(69)
	})

	it("keeps historical and live-tail reasoning verbatim", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const thinking = "live-reasoning-".padEnd(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT + 80, "z")
		const historical = {
			ts: 1,
			type: "say",
			say: "reasoning",
			text: thinking,
		} as ClineMessage
		const live = {
			ts: 31,
			type: "say",
			say: "reasoning",
			text: thinking,
			partial: true,
		} as ClineMessage
		const messages = [historical, ...bulk(29, 2), live]
		const out = projector.project(messages, undefined, true)

		expect(out[0]).toBe(historical)
		expect(out[0]!.text).toBe(thinking)
		expect(out[0]!.text!.endsWith("…")).toBe(false)
		expect(out[out.length - 1]).toBe(live)
		expect(out[out.length - 1]!.text).toBe(thinking)
	})

	it("keeps a leading say:text prompt verbatim after it leaves the tail", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const prompt = "leading-user-prompt-".padEnd(BOUND_TRANSCRIPT_HISTORICAL_CHAR_LIMIT + 80, "x")
		const historical = { ts: 1, type: "say", say: "text", text: prompt } as ClineMessage
		const messages = [historical, ...bulk(29, 2)]
		const out = projector.project(messages, undefined, true)

		expect(out[0]).toBe(historical)
		expect(out[0]!.text).toBe(prompt)
		expect(out[0]!.text!.endsWith("…")).toBe(false)
		expect(out).toHaveLength(11)
		expect(out[1]!.ts).toBe(21)
	})

	it("omits the row that just left the tail across compact messageUpdated appends", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const first = projector.project(bulk(30), undefined, true)
		expect(first.map((row) => row.ts)).toEqual([1, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30])
		const second = projector.project([...first, msg(31)])
		expect(second.map((row) => row.ts)).toEqual([1, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31])
		expect(second[0]).toBe(first[0])
		for (let i = 2; i < first.length; i++) {
			expect(second[i - 1]).toBe(first[i])
		}
		expect(second[second.length - 1]!.ts).toBe(31)
		expect(projector.tombstonedCount).toBe(20)
	})

	it("adds host omittedHint to streaming omits for the collapse banner", () => {
		// Radius 2 → focusMax 5. 19 middle rows are not a host focus window.
		const projector = createBoundTranscriptProjector(10, 4, 4, 2)
		const compact = projector.project(bulk(30), 0, true)
		expect(compact).toHaveLength(11)
		expect(projector.tombstonedCount).toBe(19)
		projector.project([...compact, msg(31)])
		expect(projector.tombstonedCount).toBe(20)
	})

	it("keeps a compact host snapshot's omittedHint when nothing else drops", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const compact = [msg(1), ...bulk(10, 21)]
		const out = projector.project(compact, 19)
		expect(out).toHaveLength(11)
		expect(projector.tombstonedCount).toBe(19)
	})

	it("resets on task switch (new head)", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		projector.project(bulk(30, 1), undefined, true)
		const nextTask = bulk(5, 1000)
		const out = projector.project(nextTask)
		expect(out).toBe(nextTask)
		expect(projector.tombstonedCount).toBe(0)
	})

	it("resets on rewind to a shorter prefix", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		projector.project(bulk(30, 1), undefined, true)
		const rewound = bulk(5, 1)
		const out = projector.project(rewound)
		expect(out).toBe(rewound)
	})

	it("never drops row 0 from a long list", () => {
		const projector = createBoundTranscriptProjector(10, 4)
		const messages = bulk(500, 1)
		const out = projector.project(messages, undefined, true)
		expect(out).toHaveLength(11)
		expect(out[0]!.ts).toBe(messages[0]!.ts)
		expect(out[0]).toBe(messages[0])
		expect(out[0]!.text).toHaveLength(2000)
		expect((out[0] as { webviewTombstone?: boolean }).webviewTombstone).toBeUndefined()
		expect(projector.tombstonedCount).toBe(489)
	})

	// kilocode_change start: image budget within the verbatim window
	it("keeps images only on the newest IMAGE_ROWS image-bearing rows", () => {
		const projector = createBoundTranscriptProjector(10, 4, 5)
		const messages = [...bulk(2), ...Array.from({ length: 60 }, (_, i) => imgMsg(3 + i))]
		const out = projector.project(messages, undefined, true)
		expect(out).toHaveLength(11)
		const withImages = out.filter((m) => (m as { images?: unknown }).images !== undefined)
		expect(withImages.length).toBeLessThanOrEqual(5)
		const tombstonedWithImages = out.filter(
			(m) =>
				(m as { webviewTombstone?: boolean }).webviewTombstone === true &&
				(m as { images?: unknown }).images !== undefined,
		)
		expect(tombstonedWithImages).toHaveLength(0)
	})

	it("drops historical image rows instead of keeping cheap-preview clones", () => {
		const projector = createBoundTranscriptProjector(10, 4, 5)
		const messages = [...bulk(2), ...Array.from({ length: 40 }, (_, i) => imgMsg(3 + i))]
		const out = projector.project(messages, undefined, true)
		expect(out).toHaveLength(11)
		expect(out[0]).toBe(messages[0])
		expect(out[0]!.text).toHaveLength(2000)
		expect(out[1]!.ts).toBe(33)
		expect(out.filter((m) => (m as { images?: unknown }).images !== undefined)).toHaveLength(5)
		const again = projector.project(out)
		expect(again).toHaveLength(11)
		for (let i = 0; i < out.length; i++) {
			expect(again[i]).toBe(out[i])
		}
	})

	it("image-strip clones keep stable identity across messageUpdated appends", () => {
		const projector = createBoundTranscriptProjector(10, 4, 5)
		const base = [...bulk(2), ...Array.from({ length: 40 }, (_, i) => imgMsg(3 + i))]
		const first = projector.project(base, undefined, true)
		const second = projector.project([...first, imgMsg(43)])
		expect(second).toHaveLength(11)
		expect(second[0]).toBe(first[0])
		let changed = 0
		for (let i = 2; i < first.length; i++) {
			if (second[i - 1] !== first[i]) {
				changed++
				expect((second[i - 1] as { images?: unknown }).images).toBeUndefined()
				expect((first[i] as { images?: unknown }).images).toBeDefined()
			}
		}
		// The row leaving the image budget is cloned once; the rest keep identity.
		expect(changed).toBeLessThanOrEqual(1)
		expect(second.filter((m) => (m as { images?: unknown }).images !== undefined).length).toBeLessThanOrEqual(5)
	})

	it("re-strips images when messageUpdated replaces an older row in place", () => {
		const projector = createBoundTranscriptProjector(10, 4, 5)
		const messages = Array.from({ length: 12 }, (_, i) => imgMsg(1 + i))
		const first = projector.project(messages, undefined, true)
		const stripped = first.find((m) => (m as { webviewImagesStripped?: boolean }).webviewImagesStripped === true)
		expect(stripped).toBeDefined()

		const replaced = [...first]
		const index = replaced.findIndex((m) => m.ts === stripped!.ts)
		replaced[index] = imgMsg(stripped!.ts)
		const second = projector.project(replaced)
		const row = second.find((m) => m.ts === stripped!.ts)!

		expect((row as { images?: unknown }).images).toBeUndefined()
		expect((row as { webviewImagesStripped?: boolean }).webviewImagesStripped).toBe(true)
		expect(second.filter((m) => (m as { images?: unknown }).images !== undefined).length).toBeLessThanOrEqual(5)
	})

	it("applies the image budget on a short list", () => {
		const projector = createBoundTranscriptProjector(20, 4, 5)
		const messages = Array.from({ length: 12 }, (_, i) => imgMsg(1 + i))
		const out = projector.project(messages)
		const withImages = out.filter((m) => (m as { images?: unknown }).images !== undefined)
		expect(withImages.length).toBeLessThanOrEqual(5)
	})

	it("prunes parallel projectors when sessions disappear", () => {
		const p1 = getParallelProjector("sa-1")
		const p2 = getParallelProjector("sa-2")
		expect(getParallelProjector("sa-1")).toBe(p1)
		pruneParallelProjectors(["sa-2"])
		// sa-1's projector was dropped; asking again builds a fresh one.
		expect(getParallelProjector("sa-1")).not.toBe(p1)
		expect(getParallelProjector("sa-2")).toBe(p2)
	})
	// kilocode_change end
})
