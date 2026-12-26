# Deeptask 9.5.9

## Live rail spinner after continuation

A green `completedAt` marker used to skip the left-rail running spinner even after the conversation continued or retried. Broadcast now upgrades a live task loop back to `running` and clears that marker. Leftover occupancy after a green completion still cannot resurrect a settled row.

## Stay on the settled chat

Completing a task no longer jumps the webview to an empty New Chat snapshot. A settled conversation keeps its rail id after the live Task leaves `clineStack`, so `focusedSessionId` / `getFocusedChatTask` still bind that chat instead of posting a blank home.

## Terminal scrolls to the bottom after a command

After a command finishes, the integrated terminal scrolls back to the bottom prompt instead of remaining at the top of a `selectAll` capture. `getTerminalContents` keeps the captured `LOG=` / `EXIT=` tail so the model can read the verdict without opening the log file.

## Latest command keeps its color status dot

The latest finished command keeps its green/red status dot. The chat infers `EXIT=` / `Exit code` from the captured output when the live `exited` event is gone; the last row no longer stays on a spinner just because it is `isLast`.

## Huge command dumps keep the LOG=/EXIT= tail

Compacting a huge newest command dump no longer keeps only the webpack head. The model still sees the captured `LOG=` / `EXIT=` tail instead of a 24k prefix that hides the verdict.

## Verify

- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts`
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx`
- `src/core/webview/__tests__/ClineProvider.workspaceRouting.spec.ts`
- `src/integrations/terminal/__tests__/Terminal.getTerminalContents.spec.ts`
- `webview-ui/src/components/chat/__tests__/CommandExecution.spec.tsx`
- `webview-ui/src/kilocode/agent-manager/components/__tests__/CommandExecutionBlock.spec.tsx`
