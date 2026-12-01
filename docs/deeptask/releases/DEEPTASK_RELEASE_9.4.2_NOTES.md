# Deeptask 9.4.2

## Seamless in-place compact

9.4.1 recycled the renderer document on blank, missing `#root`, freeze, or JS heap ≥512MB. Heap stays high during long chats, so the 30s cooldown became a visible blink loop. Page Lifecycle `freeze` also fires when the panel is backgrounded, not when the UI is gray.

9.4.2:

- Hard recycle (rewrite `webview.html`) only when the document is actually dead: a hydrated empty `#root`, or a missing `#root`.
- Heap ≥512MB compact in place: `compactRendererInPlace()` forces a compact snapshot, then posts `compactRenderer`. The webview re-projects the resident transcript without unmounting React.
- Page Lifecycle `freeze` does not recycle and does not compact.
- Storage and model I/O stay full.

Falsification: heap ticks still blink the panel; freeze recycles a backgrounded view; compact clears the resident transcript.
