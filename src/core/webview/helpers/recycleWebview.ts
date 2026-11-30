// kilocode_change - new file
/**
 * Decide whether a runtime-sensor payload should drop the renderer document.
 * Restart lasts because it destroys the V8 arena; long-run never does
 * (`retainContextWhenHidden`). Recycle on dead-document gray kinds and on a
 * high JS heap so the next `webviewDidLaunch` rehydrates from the compact
 * host snapshot. Storage and model I/O stay full.
 *
 * Do not recycle on boot/teardown kinds (`unhydrated`, `pagehide`, `unload`)
 * or they loop with the rewrite itself.
 */
export const WEBVIEW_RECYCLE_GRAY_KINDS = ["blank", "missing-root", "freeze"] as const

export const WEBVIEW_RECYCLE_HEAP_MB = 512

export function shouldRecycleWebviewFromSensor(values?: Record<string, unknown>): boolean {
	const kind = typeof values?.kind === "string" ? values.kind : ""
	if ((WEBVIEW_RECYCLE_GRAY_KINDS as readonly string[]).includes(kind)) {
		return true
	}

	const webview = values?.webview
	if (!webview || typeof webview !== "object") {
		return false
	}

	const heapUsedMb = (webview as { heapUsedMb?: unknown }).heapUsedMb
	return typeof heapUsedMb === "number" && Number.isFinite(heapUsedMb) && heapUsedMb >= WEBVIEW_RECYCLE_HEAP_MB
}
