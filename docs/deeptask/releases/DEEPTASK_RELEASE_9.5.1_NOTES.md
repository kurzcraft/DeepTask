# Deeptask 9.5.1

## Left-rail jump stays on the user message

Clicking a left-rail user-message tick used to land on that row and then snap back to the live tail. Virtuoso could still report `atBottom=true` (stale callback, short list, center-align near the end, or a focused page that fits), which cleared the pin and re-enabled sticky follow.

9.5.1:

- A rail jump pins the target timestamp and cancels any pending follow-output frame.
- `atBottom=true` while a pin is active does not clear the pin or resume sticky follow.
- Height growth while pinned re-scrolls to the pinned row, not the newest row.
- Sticky follow resumes only after an explicit unpin (wheel / scroll-to-bottom button).
- The down-arrow after a rail jump restores the live tail page (`requestTranscriptPage("backward")` with no focus ts), then scrolls to the true conversation end. Scrolling the current focus window is not enough.

Falsification: a rail jump still snaps to the newest row; the down-arrow after a jump stays on the historical page; a wheel-unpin no longer resumes follow at the bottom.

## Switching chats does not keep Force Continue

An incremental `state` post can omit `clineMessages` when the host snapshot cursor looks unchanged. If `currentTaskItem` already moved, the previous dispatch-wait rows used to keep Force Continue on the next chat.

9.5.1:

- The webview drops the previous transcript when an incremental post omits `clineMessages` but `currentTaskItem.id` changed.
- `flushStateToWebview` re-includes `clineMessages` if the focused task changes during `getStateToPostToWebview`.

Falsification: the first switch into a live write still shows Force Continue from the dispatch parent.

## Second click into a conversation is not a false occupancy error

A leftover same-PID live snapshot (hot reload) or `restoreSessionFromHistory` marking the rebuilt session as `running` treated an idle reopen as a live writer and blocked the second click.

9.5.1:

- Same-PID leftover snapshots and dead-PID windows are not "live elsewhere".
- History restore stays `completed` until the user actually continues.
- Resume still hydrates when another live window actually owns the task.
- A corrupt last `api_req_started` payload no longer throws on resume.

Falsification: a second click still errors as occupied; a dead-PID leftover still blocks resume; a real other-window owner still resumes instead of hydrating.

## First click into a history conversation is not blank

The first rail click into a persisted conversation used to paint an empty chat. `focusTask` awaits `createTaskWithHistoryItem` → `resumeTaskFromHistory` → `ask(resume_task)`. That ask blocks until Resume/Terminate, so the `postStateToWebview` after create never ran on the first click. The webview had already switched `currentTaskItem` (and often cleared the previous transcript). A second click took the already-stacked path and finally posted state.

9.5.1:

- After hydrating `clineMessages`, `resumeTaskFromHistory` force-posts the transcript before the blocking resume ask.
- The post does not wait for `shouldBroadcastTaskToChat`: the first click can still have `getFocusedChatTask() === undefined` after `setActiveConversation`.

Falsification: the first rail click still shows an empty chat until the user clicks the same conversation again.
