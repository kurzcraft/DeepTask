# Deeptask 9.6.0

## Left-rail background command list

The folder rail keeps a persistent Background Commands heading above the folder list, even when no rows are running. Each listed row shows the command text and a kill button that posts `terminalOperation: abort` with that conversation's `taskId` / `executionId`. Missing live tasks fail closed instead of aborting the focused chat.

The list shows only `execute_command` processes that no longer block inference (`backgrounded`). A wait that still holds the model (`started` / fallback) stays off the rail; switching back to that chat still restores Run/Kill/Continue. Hard `timeout` abort still removes the row. `trackCommandExecutionStatus` posts `activeCommands` into webview state so the heading is not missing after install.

A start script that forks and exits immediately (`self_wake.py start`) no longer drops the daemon from the rail: the parent `exited` event keeps the row when a parsed `pid=` is still alive, and Kill sends SIGTERM to that pid. A later `exited` event that carries a dead pid (the parent shell, or pid `1`) no longer overwrites a live `backgrounded` daemon already recorded from `pid=` output. After the command returns, a still-alive `pid=` is re-registered as `backgrounded`. System prompts now require daemon start scripts to fork and exit 0 immediately so the next model turn is not blocked.

## Force Continue is command-wait only

Force Continue stays on a live command wait only. Leftover `proceedWhileRunning` text after the shell exits or the next API turn starts no longer keeps the button.

## Pause resume does not resend the last user prompt

Pause/cancel resume is a new user turn. The previous user text/images are stripped unless the resume is an edited resend of that same turn.

## Verify

- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx`
- `webview-ui/src/components/chat/__tests__/ChatView.spec.tsx`
- `src/core/webview/__tests__/ClineProvider.liveCommandReplay.spec.ts`
- `src/core/prompts/__tests__/system-prompt.spec.ts`
- `src/core/task/__tests__/Task.spec.ts`
