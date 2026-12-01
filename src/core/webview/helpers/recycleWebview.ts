// kilocode_change - new file
/**
 * Decide whether a runtime-sensor payload should drop the renderer document.
 *
 * Rewriting `webview.html` is the only in-process way to drop the V8 arena
 * that `retainContextWhenHidden` otherwise keeps. In-place compact (9.4.2)
 * keeps the live DOM, so `totalJSHeapSize / jsHeapSizeLimit` stays at 90%
 * and the memory banner never clears.
 *
 * Recycle when:
 *   - the document is dead (hydrated empty `#root`, or missing `#root`)
 *   - renderer heap percent ≥ 80 (ahead of the 90% banner)
 *
 * Do not recycle on boot/teardown kinds (`unhydrated`, `pagehide`, `unload`)
 * or they loop with the rewrite itself. Do not recycle `freeze`: it fires
 * when the panel is backgrounded, not when the UI is gray.
 *
 * Moderate used-heap (≥512MB) still compact in place. That cannot shrink
 * `totalJSHeapSize`; percent ≥80 takes the hard path instead.
 */
export const WEBVIEW_RECYCLE_GRAY_KINDS = ["blank", "missing-root"] as const

export const WEBVIEW_RECYCLE_BOOT_KINDS = ["unhydrated", "pagehide", "unload", "freeze"] as const

export const WEBVIEW_RECYCLE_HEAP_MB = 512

/** Match MemoryWarningBanner (90%) minus headroom so recycle fires first. */
export const WEBVIEW_RECYCLE_HEAP_PERCENT = 80

function sensorKind(values?: Record<string, unknown>): string {
	return typeof values?.kind === "string" ? values.kind : ""
}

function sensorWebview(values?: Record<string, unknown>): Record<string, unknown> | undefined {
	const webview = values?.webview
	if (!webview || typeof webview !== "object") {
		return undefined
	}
	return webview as Record<string, unknown>
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function sensorHeapUsedMb(values?: Record<string, unknown>): number | undefined {
	return finiteNumber(sensorWebview(values)?.heapUsedMb)
}

export function sensorHeapPercent(values?: Record<string, unknown>): number | undefined {
	const webview = sensorWebview(values)
	if (!webview) {
		return undefined
	}

	const direct = finiteNumber(webview.heapPercent)
	if (direct !== undefined) {
		return direct
	}

	const total = finiteNumber(webview.heapTotalMb)
	const limit = finiteNumber(webview.heapLimitMb)
	if (total === undefined || limit === undefined || limit <= 0) {
		return undefined
	}

	return Math.floor((100 * total) / limit)
}

export function shouldRecycleWebviewFromSensor(values?: Record<string, unknown>): boolean {
	const kind = sensorKind(values)
	if ((WEBVIEW_RECYCLE_BOOT_KINDS as readonly string[]).includes(kind)) {
		return false
	}
	if ((WEBVIEW_RECYCLE_GRAY_KINDS as readonly string[]).includes(kind)) {
		return true
	}

	const percent = sensorHeapPercent(values)
	return percent !== undefined && percent >= WEBVIEW_RECYCLE_HEAP_PERCENT
}

export function shouldCompactRendererFromSensor(values?: Record<string, unknown>): boolean {
	if (shouldRecycleWebviewFromSensor(values)) {
		return false
	}

	const heapUsedMb = sensorHeapUsedMb(values)
	return heapUsedMb !== undefined && heapUsedMb >= WEBVIEW_RECYCLE_HEAP_MB
}
