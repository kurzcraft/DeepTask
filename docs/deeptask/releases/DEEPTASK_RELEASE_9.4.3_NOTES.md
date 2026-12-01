# Deeptask 9.4.3

## Hard recycle when heap percent ≥80

9.4.2 compact-in-place keeps the live DOM, so `totalJSHeapSize / jsHeapSizeLimit` stays near 90% and the memory banner never clears. The V8 arena that `retainContextWhenHidden` holds is not dropped by re-projecting the transcript.

9.4.3:

- Hard recycle (rewrite `webview.html`) when renderer heap percent ≥80, using the same `Math.floor(100 * totalJSHeapSize / jsHeapSizeLimit)` as `MemoryWarningBanner` (90%). Recycle fires first so the banner can clear.
- Used-heap ≥512MB still compact in place when percent is below 80.
- Dead-document gray kinds (`blank`, `missing-root`) still rewrite `webview.html`.
- `freeze` / boot / teardown kinds (`unhydrated`, `pagehide`, `unload`) do not recycle.
- Storage and model I/O stay full.

Falsification: ≥80% still only compact in place; 512MB with low percent still blinks the panel; freeze recycles a backgrounded view.
