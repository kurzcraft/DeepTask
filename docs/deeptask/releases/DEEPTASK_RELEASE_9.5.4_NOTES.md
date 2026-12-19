# Deeptask 9.5.4

## Empty EXTRA/task completion, cancelled-subagent resume, and live-state controls

Closing force-continue still left two loops: a bound EXTRA/task tree that was already empty (or archived) soft-completed after work tools ran, so `attempt_completion` never reached a real completed boundary; and a cancelled parallel subagent stayed grey on the rail with no way back into that conversation. Live turns also painted Resume/Terminate/force-continue over Cancel, and the first typed message after pause parked forever.

9.5.4:

- Bound EXTRA/task that is fully done (or archived) now emits a real completion. Unbound continuations with no EXTRA/task still stay in the same conversation.
- Cancelled parallel subagents show a visible Resume action on the rail and in the session panel. Resume focuses that conversation and flips the session back to running so the row is clickable again.
- Chat action buttons follow host loop liveness: Cancel while the request loop is live, Resume/Terminate only after it has actually stopped. After Cancel, leftover `partial` text / `api_req_started` (not `resume_task`) still restores Resume/Terminate; `didClickCancel` drops on idle and a conversation-scoped cancel mark keeps those actions from being wiped. Leftover tracked shell IDs without `exited` must not keep Cancel or the cancel latch once the host is idle — `isStreaming` settle runs before the tracked-shell early return, and idle tombstones those IDs so a late `started` replay cannot resurrect Cancel-only. Only the user-cancel latch owns that settle; a historical cancelled API row must not idle a live command wait. Switching conversations disarms the previous cancel latch immediately so watchdog cannot stack on the new chat's Cancel. A focused live command wait shows Cancel plus proceed-while-running (强制继续); a later `api_req_started` hides proceed-while-running, and other primary actions stay hidden so they cannot leak across conversation switches.
- The API config selector stays locked during a live successful request, but unlocks on `api_req_failed`, delayed retry, rate-limit wait, or a connection error so you can switch providers without waiting out infinite retries.
- The folder rail shows a running spinner for a live conversation even when it has no `sessionId`, matching by conversation id. A session whose `parentTaskId` equals its own `taskId` is not treated as waiting on a child, so a live root keeps the blue running spinner instead of the yellow waiting pulse. Broadcast also rewrites a stale live-root `parentTaskId === conversation.id` onto `task.taskId` and persists it on `SessionState`, so the next broadcast still matches the rail row.
- The main workspace row keeps fork plus an always-visible purge-non-main (clear-list) action and has no trash icon. Non-main rows still use a hover trash.
- The first typed message after pause/cancel is rebuilt into a real continuation instead of parking forever so the model never sees it.

## Verify

- `src/core/task/__tests__/Task.spec.ts` — empty bound tree does not soft-complete; unbound continuation still does
- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts` — `markSessionRunning` flips cancelled back to running
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx` — cancelled row shows Resume; running icon matches conversation.id without sessionId; a live root with `parentTaskId === taskId` stays `data-running` and is not waiting; a stale `parentTaskId === conversation.id` live root stays running
- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts` — broadcast rewrites a stale live-root `parentTaskId === conversation.id` onto `task.taskId` and keeps the match on the next broadcast
- `webview-ui/src/components/chat/__tests__/ChatView.watchdog-controls.spec.tsx` — after Cancel, switching conversations does not grey Cancel or stack watchdog; settle restores Resume without a stacked fallback row; leftover partial after cancel still restores Resume/Terminate; leftover shell with no `exited` still restores Resume/Terminate once the host is idle
- `webview-ui/src/components/chat/__tests__/ChatView.spec.tsx` — a focused live command wait shows Cancel plus 强制继续; a later API turn or another conversation's shell does not keep it
- `src/core/webview/__tests__/webviewMessageHandler.spec.ts` — cancelled streaming continuation rebuilds via cancelTask
- `src/core/tools/__tests__/attemptCompletionTool.spec.ts`
