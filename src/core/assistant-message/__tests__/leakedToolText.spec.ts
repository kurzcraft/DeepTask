// npx vitest src/core/assistant-message/__tests__/leakedToolText.spec.ts

import { describe, expect, it } from "vitest"
import { looksLikeLeakedToolText } from "../leakedToolText"

describe("looksLikeLeakedToolText", () => {
	it("matches Gemini 4 echoing a host tool result into chat text", () => {
		const dump =
			'[Tool result for edit_file]: {"expected_replacements":1,"file_path":"EXTRA/task/G1_SEC23_AND_ARCH_FIG_FIX.md","operation":"modified","notice":"You do not need to re-read the file, as you have seen all changes Proceed with the task using these changes as the new baseline."}'
		expect(looksLikeLeakedToolText(dump)).toBe(true)
	})

	it("matches write_to_file dumps that the 15s condense fallback promoted to the continuity anchor", () => {
		const dump =
			'[Tool result for write_to_file]: {"path":"EXTRA/output/g1_sync/change_plan.md","operation":"created","notice":"You do not need to re-read the file"}'
		expect(looksLikeLeakedToolText(dump)).toBe(true)
	})

	it("matches fenced ```tool_call pseudo-invocations that native protocol rejects", () => {
		expect(looksLikeLeakedToolText("```tool_call\n{\"arguments\":{\"diff\":\"x\"}}\n```")).toBe(true)
	})

	it("matches the older `[Tool result:` / `[Tool Use:` compactors", () => {
		expect(looksLikeLeakedToolText("[Tool result: File: a.py ok]")).toBe(true)
		expect(looksLikeLeakedToolText("[Tool Use: read_file]\nfiles: a.py")).toBe(true)
		expect(looksLikeLeakedToolText('[Tool read_file: {"files":[{"path":"a.py"}]}]')).toBe(true)
	})

	it("does not treat ordinary assistant prose as a tool dump", () => {
		expect(looksLikeLeakedToolText("先核对模型真实通道，再重绘结构图。")).toBe(false)
		expect(looksLikeLeakedToolText("Tool result formatting is documented in the skill.")).toBe(false)
	})
})
