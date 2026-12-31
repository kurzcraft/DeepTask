// kilocode_change - new file
/**
 * Decide whether a runtime-sensor payload should drop the renderer document.
 *
 * Rewriting `webview.html` is the only in-process way to drop the V8 arena
 * that `retainContextWhenHidden` otherwise keeps. A visible rewrite blanks
 * React (gray flash) while it remounts — acceptable at the 90% banner to
 * prevent an OOM-dead document. Compact-in-place cannot shrink
 * `totalJSHeapSize` and must not omit the live middle; it only re-projects
 * image/command tails. History older than the resident window loads by
 * scrolling up, not a collapse banner.
 *
 * Recycle when:
 *   - the document is dead (hydrated empty `#root`, or missing `#root`)
 *     even if visible — the UI is already gray
 *   - renderer heap percent ≥ 90, even if visible (flash OK)
 *   - renderer heap percent ≥ 80, once hidden
 *
 * Do not recycle a visible live panel at 80–89% (banner headroom): compact
 * in place instead and park the hard recycle until hidden. Do not recycle
 * on boot/teardown kinds (`unhydrated`, `pagehide`, `unload`) or they loop
 * with the rewrite itself. Do not recycle `freeze`: it fires when the
 * panel is backgrounded, not when the UI is gray.
 *
 * Moderate used-heap (≥512MB, percent still below 80) still compact in
 * place. Storage and model I/O stay full.
 */
export const WEBVIEW_RECYCLE_GRAY_KINDS = ["blank", "missing-root"] as const

export const WEBVIEW_RECYCLE_BOOT_KINDS = ["unhydrated", "pagehide", "unload", "freeze"] as const

export const WEBVIEW_RECYCLE_HEAP_MB = 512

/** Match MemoryWarningBanner (90%) minus headroom so 80–89% parks until hidden. */
export const WEBVIEW_RECYCLE_HEAP_PERCENT = 80

/** Same floor as MemoryWarningBanner. Visible panels recycle here (gray flash OK). */
export const WEBVIEW_RECYCLE_BANNER_PERCENT = 90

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

export function isSensorWebviewHidden(values?: Record<string, unknown>): boolean {
	const webview = sensorWebview(values)
	if (!webview) {
		return false
	}
	if (webview.hidden === true) {
		return true
	}
	return webview.visibility === "hidden"
}

export function shouldRecycleDeadDocumentFromSensor(values?: Record<string, unknown>): boolean {
	const kind = sensorKind(values)
	if ((WEBVIEW_RECYCLE_BOOT_KINDS as readonly string[]).includes(kind)) {
		return false
	}
	return (WEBVIEW_RECYCLE_GRAY_KINDS as readonly string[]).includes(kind)
}

export function shouldRecycleHeapFromSensor(values?: Record<string, unknown>): boolean {
	const kind = sensorKind(values)
	if ((WEBVIEW_RECYCLE_BOOT_KINDS as readonly string[]).includes(kind)) {
		return false
	}
	if (shouldRecycleDeadDocumentFromSensor(values)) {
		return false
	}
	const percent = sensorHeapPercent(values)
	return percent !== undefined && percent >= WEBVIEW_RECYCLE_HEAP_PERCENT
}

export function shouldRecycleBannerHeapFromSensor(values?: Record<string, unknown>): boolean {
	if (!shouldRecycleHeapFromSensor(values)) {
		return false
	}
	const percent = sensorHeapPercent(values)
	return percent !== undefined && percent >= WEBVIEW_RECYCLE_BANNER_PERCENT
}

export function shouldRecycleWebviewFromSensor(
	values?: Record<string, unknown>,
	panelVisible?: boolean,
): boolean {
	if (shouldRecycleDeadDocumentFromSensor(values)) {
		return true
	}
	if (!shouldRecycleHeapFromSensor(values)) {
		return false
	}
	// 90% banner: drop the V8 arena even while visible. Gray flash is
	// acceptable; an OOM-dead document is not. 80–89% still parks until
	// hidden so a live panel is not rewritten at banner headroom.
	if (shouldRecycleBannerHeapFromSensor(values)) {
		return true
	}
	if (isSensorWebviewHidden(values) || panelVisible === false) {
		return true
	}
	return false
}

export function shouldRecycleBeforeWebviewLaunch(isViewLaunched: boolean): boolean {
	return !isViewLaunched
}

export function shouldCompactRendererFromSensor(
	values?: Record<string, unknown>,
	panelVisible?: boolean,
): boolean {
	if (shouldRecycleWebviewFromSensor(values, panelVisible)) {
		return false
	}
	if (shouldRecycleHeapFromSensor(values)) {
		return true
	}

	const heapUsedMb = sensorHeapUsedMb(values)
	return heapUsedMb !== undefined && heapUsedMb >= WEBVIEW_RECYCLE_HEAP_MB
}
