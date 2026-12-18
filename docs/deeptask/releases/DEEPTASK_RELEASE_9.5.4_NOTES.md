# Deeptask 9.5.4

## Empty EXTRA/task completion, cancelled-subagent resume, and live-state controls

Closing force-continue still left two loops: a bound EXTRA/task tree that was already empty (or archived) soft-completed after work tools ran, so `attempt_completion` never reached a real completed boundary; and a cancelled parallel subagent stayed grey on the rail with no way back into that conversation. Live turns also painted Resume/Terminate/force-continue over Cancel, and the first typed message after pause parked forever.

9.5.4:

- Bound EXTRA/task that is fully done (or archived) now emits a real completion. Unbound continuations with no EXTRA/task still stay in the same conversation.
- Cancelled parallel subagents show a visible Resume action on the rail and in the session panel. Resume focuses that conversation and flips the session back to running so the row is clickable again.
- Chat action buttons follow host loop liveness: Cancel while the request loop is live, Resume/Terminate only after it has actually stopped. Proceed-while-running (执行时继续) shows only for this conversation's live command wait; a later `api_req_started` hides it, and other primary actions stay hidden so they cannot leak across conversation switches.
- The API config selector stays locked during a live successful request, but unlocks on `api_req_failed`, delayed retry, rate-limit wait, or a connection error so you can switch providers without waiting out infinite retries.
- The folder rail shows a running spinner for a live conversation even when it has no `sessionId`, matching by conversation id.
- The main workspace row keeps fork plus an always-visible purge-non-main (clear-list) action and has no trash icon. Non-main rows still use a hover trash.
- The first typed message after pause/cancel is rebuilt into a real continuation instead of parking forever so the model never sees it.

## Verify

- `src/core/task/__tests__/Task.spec.ts` — empty bound tree does not soft-complete; unbound continuation still does
- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts` — `markSessionRunning` flips cancelled back to running
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx` — cancelled row shows Resume; running icon matches conversation.id without sessionId
- `src/core/webview/__tests__/webviewMessageHandler.spec.ts` — cancelled streaming continuation rebuilds via cancelTask
- `src/core/tools/__tests__/attemptCompletionTool.spec.ts`
