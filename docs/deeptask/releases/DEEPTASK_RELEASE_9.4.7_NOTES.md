# Deeptask 9.4.7

## Recycle/abort no longer paints the start page

9.4.6 posted `clineMessages: []` whenever the focused Task had an empty in-memory transcript. Abort, recycle, or stack replacement of a bound long-running chat therefore opened the empty start page even though `ui_messages.json` still had the saved tail.

9.4.7:

- An empty in-memory Task loads the persisted `ui_messages.json` tail (newest 256-row page).
- Intentional pending new chats still post an empty transcript and do not read disk.
- Recycle still rewrites `webview.html`; `webviewDidLaunch` rehydrates from that persisted page, not from a false empty snapshot.
- Storage and model I/O stay full.

Falsification: abort/recycle of a saved chat still opens the start page; a new sibling inherits the previous chat.

## Tail pages keep the original prompt

A recycled 256-row tail often starts with `say:"text"`, not `say:"task"`. Treating that first row as the title (or as “no task”) sent ChatView to the empty start page, so the next send became `newTask`.

9.4.7:

- `extractTaskMessage` only promotes a leading `say:"text"` when `startIndex === 0`.
- The host loads the persisted head for `taskMessage` when the page is a mid-history/tail window.
- ChatView treats `currentTaskItem` / host `taskMessage` as a bound conversation even if the visible page has no task row.

Falsification: a 256+ row uni-research tail still opens the start page; the header shows the newest assistant/tool row.

## Recycle keeps the current title, not another chat's leftover

Same-chat recycle mints a new `instanceId`. Clearing the resident rows on that change painted a blank body while a leftover `taskMessage` from another conversation stayed in merge.

9.4.7:

- Same-chat recycle keeps the resident tail; only a conversation identity change clears it.
- Incremental posts that omit `taskMessage` drop a leftover prompt when `currentTaskItem.id` changes.
- ChatView keeps the focused `currentTaskItem.task` as the header and refuses another conversation's leftover `taskMessage`.

Falsification: a recycled long chat still shows a blank body with another chat's title; switching chats still paints the previous prompt over an empty body.

## Unsaved EXTRA/task edits project immediately

Native todos used to wait for a disk save of `EXTRA/task`. Typing a checklist change in an unsaved buffer, or aborting a host that had already disposed the watcher, left the native list stale.

9.4.7:

- `onDidChangeTextDocument` projects the open document text before the next save.
- Abort/dispose re-attaches the watcher so extra windows and rehydrated hosts still sync.

Falsification: typing a checklist change still waits for disk save; a recycled host no longer projects light-file edits.
