# Deeptask 9.4.7

## Recycle/abort no longer paints the start page

9.4.6 posted `clineMessages: []` whenever the focused Task had an empty in-memory transcript. Abort, recycle, or stack replacement of a bound long-running chat therefore opened the empty start page even though `ui_messages.json` still had the saved tail.

9.4.7:

- An empty in-memory Task loads the persisted `ui_messages.json` tail (newest 256-row page).
- Intentional pending new chats still post an empty transcript and do not read disk.
- Recycle still rewrites `webview.html`; `webviewDidLaunch` rehydrates from that persisted page, not from a false empty snapshot.
- Storage and model I/O stay full.

Falsification: abort/recycle of a saved chat still opens the start page; a new sibling inherits the previous chat.
