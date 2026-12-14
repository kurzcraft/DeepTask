# Deeptask 9.5.2

## Cancel does not inject into a sibling cwd

Cancelling Scientist while RSI was stack-top used to skip clearing inherited `abort` on the restored instance (`getCurrentTask()` was the sibling, or `getFocusedChatTask()` still pointed at the aborted predecessor). `ask()` then threw "aborted", and the host rebound the window cwd / resent the last user turn into RSI.

9.5.2:

- `resumeTaskFromHistory` always clears inherited cancellation on THIS instance before `ask()`/`say()`.
- Restore abort during cancel re-parks the continuation on the cancelled taskId. It does not `createTask()`.
- Persistence-failure cancel also re-parks and evicts only that instance.

Falsification: cancelling Scientist still posts the same user turn into RSI; resume still throws "aborted" because inherited cancel was skipped.

## Gray/dead recycle actually drops the V8 arena

A gray/dead document used to stay blank inside the 30s heap-recycle cooldown. Sensor ticks then flickered without rewriting `webview.html`.

9.5.2:

- Dead-document recycle sets `skipCooldown: true` so the arena drops immediately.
- Heap-percent recycle still respects cooldown so a live 90% panel does not rewrite every tick.

Falsification: a gray panel stays blank through the cooldown; a live 90% panel still rewrites every sensor tick.
