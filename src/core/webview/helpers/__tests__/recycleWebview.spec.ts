// kilocode_change - new file
import {
	shouldCompactRendererFromSensor,
	shouldRecycleWebviewFromSensor,
	WEBVIEW_RECYCLE_HEAP_MB,
} from "../recycleWebview"

describe("shouldRecycleWebviewFromSensor", () => {
	it("recycles only dead-document gray kinds so the next launch rehydrates from the compact snapshot", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "blank" })).toBe(true)
		expect(shouldRecycleWebviewFromSensor({ kind: "missing-root" })).toBe(true)
	})

	it("does not recycle freeze, boot, or teardown kinds that flash a live panel", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "freeze" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "unhydrated" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "pagehide" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "unload" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "error" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "tick" })).toBe(false)
	})

	it("does not recycle when the renderer JS heap crosses the long-run threshold", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB },
			}),
		).toBe(false)
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB - 1 },
			}),
		).toBe(false)
	})

	it("ignores missing or non-numeric heap samples", () => {
		expect(shouldRecycleWebviewFromSensor(undefined)).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "tick", webview: {} })).toBe(false)
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapUsedMb: "512" },
			}),
		).toBe(false)
	})
})

describe("shouldCompactRendererFromSensor", () => {
	it("compacts in place when the renderer JS heap crosses the long-run threshold", () => {
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB },
			}),
		).toBe(true)
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB - 1 },
			}),
		).toBe(false)
	})

	it("does not compact a dead document that still needs a hard recycle", () => {
		expect(shouldCompactRendererFromSensor({ kind: "blank" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "missing-root" })).toBe(false)
	})

	it("does not compact freeze or teardown kinds", () => {
		expect(shouldCompactRendererFromSensor({ kind: "freeze" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "pagehide" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "unload" })).toBe(false)
	})
})
