// kilocode_change - new file
/**
 * Decide whether a runtime-sensor payload should drop the renderer document.
 *
 * Hard recycle (rewrite `webview.html`) flashes the panel. Only do it when the
 * document is actually dead: a hydrated empty `#root`, or a missing `#root`.
 *
 * Heap pressure and Page Lifecycle `freeze` used to recycle too. Heap stays
 * high during long chats, so the 30s cooldown became a visible blink loop;
 * `freeze` fires when the panel is backgrounded, not when the UI is gray.
 * Those paths compact in place (force a compact snapshot, keep the DOM).
 *
 * Do not recycle on boot/teardown kinds (`unhydrated`, `pagehide`, `unload`)
 * or they loop with the rewrite itself.
 */
export const WEBVIEW_RECYCLE_GRAY_KINDS = ["blank", "missing-root"] as const

export const WEBVIEW_RECYCLE_HEAP_MB = 512

function sensorKind(values?: Record<string, unknown>): string {
	return typeof values?.kind === "string" ? values.kind : ""
}

function sensorHeapUsedMb(values?: Record<string, unknown>): number | undefined {
	const webview = values?.webview
	if (!webview || typeof webview !== "object") {
		return undefined
	}

	const heapUsedMb = (webview as { heapUsedMb?: unknown }).heapUsedMb
	return typeof heapUsedMb === "number" && Number.isFinite(heapUsedMb) ? heapUsedMb : undefined
}

export function shouldRecycleWebviewFromSensor(values?: Record<string, unknown>): boolean {
	const kind = sensorKind(values)
	return (WEBVIEW_RECYCLE_GRAY_KINDS as readonly string[]).includes(kind)
}

export function shouldCompactRendererFromSensor(values?: Record<string, unknown>): boolean {
	if (shouldRecycleWebviewFromSensor(values)) {
		return false
	}

	const heapUsedMb = sensorHeapUsedMb(values)
	return heapUsedMb !== undefined && heapUsedMb >= WEBVIEW_RECYCLE_HEAP_MB
}
