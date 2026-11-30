// kilocode_change - new file
import { shouldRecycleWebviewFromSensor, WEBVIEW_RECYCLE_HEAP_MB } from "../recycleWebview"

describe("shouldRecycleWebviewFromSensor", () => {
	it("recycles dead-document gray kinds so the next launch rehydrates from the compact snapshot", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "blank" })).toBe(true)
		expect(shouldRecycleWebviewFromSensor({ kind: "missing-root" })).toBe(true)
		expect(shouldRecycleWebviewFromSensor({ kind: "freeze" })).toBe(true)
	})

	it("does not recycle boot or teardown kinds that the rewrite itself emits", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "unhydrated" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "pagehide" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "unload" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "error" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "tick" })).toBe(false)
	})

	it("recycles when the renderer JS heap crosses the long-run threshold", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB },
			}),
		).toBe(true)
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
