// npx vitest src/core/condense/__tests__/stale-tool-results.spec.ts
import { describe, expect, it, vi } from "vitest"

import type { ApiHandler } from "../../../api"
import type { ApiMessage } from "../../task-persistence/apiMessages"
import {
	compactStaleToolResults,
	getEffectiveApiHistory,
	getMessagesSinceLastSummary,
	MOST_RECENT_TOOL_RESULT_MAX_CHARS,
	RECENT_TOOL_RESULT_MAX_CHARS,
	reshapeCondensedApiHistory,
	STALE_TOOL_RESULT_MAX_CHARS,
	summarizeConversation,
} from "../index"

vi.mock("../../../api/transform/image-cleaning", () => ({
	maybeRemoveImageBlocks: vi.fn((messages: ApiMessage[]) => [...messages]),
}))

vi.mock("@roo-code/telemetry", () => ({
	TelemetryService: {
		instance: {
			captureContextCondensed: vi.fn(),
		},
	},
}))

const toolResult = (id: string, text: string, ts: number): ApiMessage => ({
	role: "user",
	content: [{ type: "tool_result", tool_use_id: id, content: text }],
	ts,
})

const toolUse = (id: string, ts: number): ApiMessage => ({
	role: "assistant",
	content: [{ type: "tool_use", id, name: "read_file", input: { path: id } }],
	ts,
})

function toolResultText(message: ApiMessage): string {
	const content = message.content
	if (!Array.isArray(content)) {
		return ""
	}
	const block = content.find((item) => item.type === "tool_result")
	if (!block || block.type !== "tool_result") {
		return ""
	}
	return typeof block.content === "string" ? block.content : JSON.stringify(block.content)
}

function mockHandler(): ApiHandler {
	return {
		createMessage: vi.fn().mockReturnValue(
			(async function* () {
				yield { type: "text", text: "This is a summary" }
				yield { type: "usage", totalCost: 0.01 }
			})(),
		),
		countTokens: vi.fn().mockImplementation(async (content) => {
			const text = JSON.stringify(content)
			return Math.max(1, Math.ceil(text.length / 4))
		}),
		getModel: vi.fn().mockReturnValue({ id: "test", info: { contextWindow: 200_000 } }),
	} as unknown as ApiHandler
}

describe("compactStaleToolResults", () => {
	it("leaves history unchanged when there are no tool_result turns", () => {
		const messages: ApiMessage[] = [
			{ role: "user", content: "task", ts: 1 },
			{ role: "assistant", content: "ok", ts: 2 },
		]
		expect(compactStaleToolResults(messages)).toBe(messages)
	})

	it("caps stale dumps and keeps the newest two results larger", () => {
		const stale = "S".repeat(20_000)
		const recent = "R".repeat(20_000)
		const newest = "N".repeat(30_000)
		const messages: ApiMessage[] = [
			{ role: "user", content: "task", ts: 1 },
			toolUse("a", 2),
			toolResult("a", stale, 3),
			toolUse("b", 4),
			toolResult("b", recent, 5),
			toolUse("c", 6),
			toolResult("c", newest, 7),
		]

		const compacted = compactStaleToolResults(messages)
		expect(toolResultText(compacted[2]).length).toBeLessThanOrEqual(STALE_TOOL_RESULT_MAX_CHARS + 40)
		expect(toolResultText(compacted[2])).toContain("[Truncated stale tool result]")
		expect(toolResultText(compacted[4]).length).toBeLessThanOrEqual(RECENT_TOOL_RESULT_MAX_CHARS + 40)
		expect(toolResultText(compacted[6]).length).toBeLessThanOrEqual(MOST_RECENT_TOOL_RESULT_MAX_CHARS + 40)
		expect(toolResultText(compacted[6]).startsWith("N")).toBe(true)
		expect(toolResultText(compacted[6]).endsWith("N")).toBe(true)
		expect(toolResultText(messages[2])).toHaveLength(20_000)
	})

	it("keeps LOG=/EXIT= from a huge newest command dump instead of only the webpack head", () => {
		const head = Array.from({ length: 2000 }, (_, i) => `chunk-${i}.js  ${String(i).padStart(5, "0")}.00 kB`).join("\n")
		const newest = `${head}\nLOG=EXTRA/output/package_install_959.log\nEXIT=0`
		expect(newest.length).toBeGreaterThan(MOST_RECENT_TOOL_RESULT_MAX_CHARS)
		const messages: ApiMessage[] = [
			{ role: "user", content: "task", ts: 1 },
			toolUse("pack", 2),
			toolResult("pack", newest, 3),
		]

		const compacted = compactStaleToolResults(messages)
		const text = toolResultText(compacted[2])
		expect(text.length).toBeLessThanOrEqual(MOST_RECENT_TOOL_RESULT_MAX_CHARS + 40)
		expect(text).toContain("[Truncated stale tool result]")
		expect(text).toContain("LOG=EXTRA/output/package_install_959.log")
		expect(text).toContain("EXIT=0")
		expect(text.trim().endsWith("EXIT=0")).toBe(true)
		expect(text.indexOf("[Truncated stale tool result]")).toBeLessThan(text.indexOf("EXIT=0"))
	})
})

describe("reshapeCondensedApiHistory oscillation floor", () => {
	it("does not let stacked keep-window tool dumps rebound past a condensed request", () => {
		const dump = "D".repeat(12_000)
		const messages: ApiMessage[] = [
			{ role: "user", content: "original task", ts: 1 },
			{ role: "assistant", content: "Summary recap", isSummary: true, condenseId: "s1", ts: 2 },
		]
		for (let i = 0; i < 40; i++) {
			messages.push(toolUse(`t${i}`, 10 + i * 2))
			messages.push(toolResult(`t${i}`, dump, 11 + i * 2))
		}

		const rawChars = messages.reduce((sum, message) => sum + toolResultText(message).length, 0)
		expect(rawChars).toBe(40 * 12_000)

		const reshaped = reshapeCondensedApiHistory(messages)
		const reshapedChars = reshaped.reduce((sum, message) => sum + toolResultText(message).length, 0)
		expect(reshapedChars).toBeLessThan(MOST_RECENT_TOOL_RESULT_MAX_CHARS + RECENT_TOOL_RESULT_MAX_CHARS + 40 * 600)
		expect(reshapedChars).toBeLessThan(rawChars / 4)
		expect(reshapedChars).toBeLessThan(200_000)
		expect(reshaped[0].content).toContain("Background context only")
	})

	it("keeps a 416k-char 56-result restack under the 200k window", () => {
		const dump = "D".repeat(7_429)
		const messages: ApiMessage[] = [
			{ role: "user", content: "original task", ts: 1 },
			{ role: "assistant", content: "Summary recap", isSummary: true, condenseId: "s1", ts: 2 },
		]
		for (let i = 0; i < 56; i++) {
			messages.push(toolUse(`t${i}`, 10 + i * 2))
			messages.push(toolResult(`t${i}`, dump, 11 + i * 2))
		}

		const rawChars = messages.reduce((sum, message) => sum + toolResultText(message).length, 0)
		expect(rawChars).toBeGreaterThan(400_000)

		const reshaped = reshapeCondensedApiHistory(messages)
		const reshapedChars = reshaped.reduce((sum, message) => sum + toolResultText(message).length, 0)
		expect(reshapedChars).toBeLessThan(200_000)
		expect(reshapedChars).toBeLessThan(MOST_RECENT_TOOL_RESULT_MAX_CHARS + RECENT_TOOL_RESULT_MAX_CHARS + 56 * 600)
	})
})

describe("summarizeConversation next-request window", () => {
	it("condenses a 300k history so the next request stays under 200k", async () => {
		const discarded = "A".repeat(10_000)
		const messages: ApiMessage[] = [{ role: "user", content: "Original 300k task", ts: 1 }]
		for (let i = 0; i < 32; i++) {
			messages.push({ role: "assistant", content: discarded, ts: 2 + i * 2 })
			messages.push({ role: "user", content: `continue ${i}`, ts: 3 + i * 2 })
		}

		const rawChars = messages.reduce((sum, message) => {
			return sum + (typeof message.content === "string" ? message.content.length : 0)
		}, 0)
		expect(rawChars).toBeGreaterThan(300_000)

		const handler = mockHandler()
		const prevContextTokens = 300_000
		const result = await summarizeConversation(messages, handler, "system", "task", prevContextTokens)
		expect(result.error).toBeUndefined()
		expect(result.newContextTokens).toBeDefined()
		expect(result.newContextTokens!).toBeLessThan(200_000)
		expect(result.newContextTokens!).toBeLessThan(prevContextTokens)

		const nextRequest = reshapeCondensedApiHistory(
			getMessagesSinceLastSummary(getEffectiveApiHistory(result.messages)),
		)
		const nextChars = nextRequest.reduce((sum, message) => {
			if (typeof message.content === "string") {
				return sum + message.content.length
			}
			return sum + toolResultText(message).length
		}, 0)
		expect(nextChars).toBeLessThan(200_000)
	})
})

describe("summarizeConversation storage-index tagging", () => {
	const discardedBlob = "x".repeat(8_000)

	it("tags a flattened prior summary so the next request does not keep every old summary", async () => {
		const messages: ApiMessage[] = [
			{ role: "user", content: "Original task", ts: 1 },
			{
				role: "assistant",
				content:
					"1. Previous Conversation: old facts\n2. Current Work: did stuff\n3. Continuation State: continue",
				isSummary: true,
				condenseId: "old-summary",
				ts: 2,
			},
			{ role: "user", content: "work 1", ts: 3 },
			{ role: "assistant", content: discardedBlob, ts: 4 },
			{ role: "user", content: "work 2", ts: 5 },
			{ role: "assistant", content: "keep a", ts: 6 },
			{ role: "user", content: "latest instruction", ts: 7 },
		]

		const result = await summarizeConversation(messages, mockHandler(), "system", "task", 50_000)
		expect(result.error).toBeUndefined()
		const oldSummary = result.messages.find((message) => message.condenseId === "old-summary")
		expect(oldSummary?.condenseParent).toBe(result.condenseId)

		const effective = getEffectiveApiHistory(result.messages)
		expect(effective.filter((message) => message.condenseId === "old-summary")).toHaveLength(0)
		expect(effective.filter((message) => message.isSummary)).toHaveLength(1)

		const nextRequest = reshapeCondensedApiHistory(getMessagesSinceLastSummary(effective))
		expect(nextRequest.filter((message) => message.isSummary)).toHaveLength(1)
	})
})
