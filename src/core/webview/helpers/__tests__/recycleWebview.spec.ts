// kilocode_change - new file
import {
	shouldCompactRendererFromSensor,
	shouldRecycleBannerHeapFromSensor,
	shouldRecycleBeforeWebviewLaunch,
	shouldRecycleDeadDocumentFromSensor,
	shouldRecycleHeapFromSensor,
	shouldRecycleWebviewFromSensor,
	WEBVIEW_RECYCLE_BANNER_PERCENT,
	WEBVIEW_RECYCLE_HEAP_MB,
	WEBVIEW_RECYCLE_HEAP_PERCENT,
} from "../recycleWebview"

describe("shouldRecycleWebviewFromSensor", () => {
	it("recycles dead-document gray kinds so the next launch rehydrates from the compact snapshot", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "blank" })).toBe(true)
		expect(shouldRecycleWebviewFromSensor({ kind: "missing-root" })).toBe(true)
		expect(shouldRecycleDeadDocumentFromSensor({ kind: "blank" })).toBe(true)
		expect(shouldRecycleDeadDocumentFromSensor({ kind: "missing-root" })).toBe(true)
	})

	it("does not recycle freeze, boot, or teardown kinds that flash a live panel", () => {
		expect(shouldRecycleWebviewFromSensor({ kind: "freeze" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "unhydrated" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "pagehide" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "unload" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "error" })).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "tick" })).toBe(false)
	})

	it("does not rewrite a visible live panel at 80–89% (banner headroom still parks)", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
			}),
		).toBe(false)
		expect(
			shouldRecycleWebviewFromSensor(
				{
					kind: "tick",
					webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
				},
				true,
			),
		).toBe(false)
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT - 1 },
			}),
		).toBe(false)
		expect(shouldRecycleHeapFromSensor({
			kind: "tick",
			webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
		})).toBe(true)
		expect(shouldRecycleBannerHeapFromSensor({
			kind: "tick",
			webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
		})).toBe(false)
	})

	it("rewrites a visible live panel at the 90% banner so the V8 arena cannot OOM-die", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT },
			}),
		).toBe(true)
		expect(
			shouldRecycleWebviewFromSensor(
				{
					kind: "tick",
					webview: { heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT },
				},
				true,
			),
		).toBe(true)
		expect(shouldRecycleBannerHeapFromSensor({
			kind: "tick",
			webview: { heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT },
		})).toBe(true)
		expect(shouldCompactRendererFromSensor({
			kind: "tick",
			webview: { heapUsedMb: 800, heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT },
		})).toBe(false)
		expect(
			shouldCompactRendererFromSensor(
				{
					kind: "tick",
					webview: { heapUsedMb: 800, heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT },
				},
				true,
			),
		).toBe(false)
	})

	it("recycles high-percent heap only after the panel is hidden", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT, hidden: true },
			}),
		).toBe(true)
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT, visibility: "hidden" },
			}),
		).toBe(true)
		expect(
			shouldRecycleWebviewFromSensor(
				{
					kind: "tick",
					webview: { heapTotalMb: 3686, heapLimitMb: 4096 },
				},
				false,
			),
		).toBe(true)
	})

	it("does not recycle freeze even when heap percent is high", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "freeze",
				webview: { heapPercent: 95 },
			}),
		).toBe(false)
		expect(
			shouldRecycleHeapFromSensor({
				kind: "freeze",
				webview: { heapPercent: 95 },
			}),
		).toBe(false)
	})

	it("does not recycle on used-heap MB alone; that path still compact-in-place", () => {
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB },
			}),
		).toBe(false)
	})

	it("ignores missing or non-numeric heap samples", () => {
		expect(shouldRecycleWebviewFromSensor(undefined)).toBe(false)
		expect(shouldRecycleWebviewFromSensor({ kind: "tick", webview: {} })).toBe(false)
		expect(
			shouldRecycleWebviewFromSensor({
				kind: "tick",
				webview: { heapPercent: "90" },
			}),
		).toBe(false)
	})
})

describe("shouldRecycleBeforeWebviewLaunch", () => {
	it("does not recycle before the webview has launched", () => {
		expect(shouldRecycleBeforeWebviewLaunch(false)).toBe(true)
		expect(shouldRecycleBeforeWebviewLaunch(true)).toBe(false)
	})
})

describe("shouldCompactRendererFromSensor", () => {
	it("compacts in place when used heap crosses 512MB but percent is still below recycle", () => {
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB, heapPercent: 40 },
			}),
		).toBe(true)
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: WEBVIEW_RECYCLE_HEAP_MB - 1, heapPercent: 40 },
			}),
		).toBe(false)
	})

	it("compacts a visible 80–89% heap instead of rewriting html", () => {
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: 800, heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
			}),
		).toBe(true)
		expect(
			shouldCompactRendererFromSensor(
				{
					kind: "tick",
					webview: { heapUsedMb: 800, heapPercent: WEBVIEW_RECYCLE_HEAP_PERCENT },
				},
				true,
			),
		).toBe(true)
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: 800, heapPercent: WEBVIEW_RECYCLE_BANNER_PERCENT - 1 },
			}),
		).toBe(true)
	})

	it("does not compact a dead document or a hidden high-percent heap that still needs a hard recycle", () => {
		expect(shouldCompactRendererFromSensor({ kind: "blank" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "missing-root" })).toBe(false)
		expect(
			shouldCompactRendererFromSensor({
				kind: "tick",
				webview: { heapUsedMb: 800, heapPercent: 90, hidden: true },
			}),
		).toBe(false)
		expect(
			shouldCompactRendererFromSensor(
				{
					kind: "tick",
					webview: { heapUsedMb: 800, heapPercent: 90 },
				},
				false,
			),
		).toBe(false)
	})

	it("does not compact freeze or teardown kinds", () => {
		expect(shouldCompactRendererFromSensor({ kind: "freeze" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "pagehide" })).toBe(false)
		expect(shouldCompactRendererFromSensor({ kind: "unload" })).toBe(false)
	})
})
