# Deeptask 9.4.5

## Visible 90% recycles immediately

9.4.3 parked every ≥80% rewrite until the panel hid. Compact-in-place cannot shrink `totalJSHeapSize`, so a live chat climbed past the MemoryWarningBanner and grayed.

9.4.5:

- Recycle a visible panel at 90% immediately (`allowVisible`).
- 80–89% still parks until hidden so a live chat does not flash.
- Recycle invalidates the host cursor and drops `webview.html` without force-posting into the dying/gray document.
- The next `webviewDidLaunch` rehydrates a compact tail, not the full resident transcript.
- Dead-document gray kinds (`blank`, `missing-root`) still rewrite immediately.
- Used-heap ≥512MB with percent below 80 still compact in place.
- Storage and model I/O stay full.

Falsification: a visible 90% panel still only parks; 80% still rewrites while visible; recycle posts into the dying document; launch rehydrates the full resident transcript.
