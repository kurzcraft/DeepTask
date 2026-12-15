# Deeptask 9.5.2

## Auto-approve chips stay in sync; Force Continue is default on

Settings and Chat auto-approve chips persist immediately via `updateSettings`. Settings no longer marks the form dirty on a chip click, so the two pages stay in sync and a click cannot freeze.

New auto-approve item Force Continue (强制持续), default on:

- Enabled: refuse `attempt_completion` while any active EXTRA/task checklist is still open.
- Disabled: only this host's owned root plus its light files can block; sibling conversations' files do not.
- Completing a child or light file does not complete the root.
- After the prior checklist is archived, a later request in the same conversation still uses the current host task ID as the new file's marker.
- Prompts forbid lowering the bar, relaxing remaining items, or closing because a stage looks done.
- Reasoning blocks default expanded (`reasoningBlockCollapsed=false`).

Falsification: toggling Write in Settings still leaves Chat stale; Force Continue is missing or default off; enabled still lets a sibling unfinished file finish; disabled still scans every EXTRA/task file; a child `[x]` still lets the parent complete; an archived conversation invents a new instance ID; reasoning starts collapsed.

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
