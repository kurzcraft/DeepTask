# Deeptask 9.5.9

## Live rail spinner after continuation

A green `completedAt` marker used to skip the left-rail running spinner even after the conversation continued or retried. Broadcast now upgrades a live task loop back to `running` and clears that marker. Leftover occupancy after a green completion still cannot resurrect a settled row.

## Stay on the settled chat

Completing a task no longer jumps the webview to an empty New Chat snapshot. A settled conversation keeps its rail id after the live Task leaves `clineStack`, so `focusedSessionId` / `getFocusedChatTask` still bind that chat instead of posting a blank home.

## Terminal scrolls to the bottom after a command

After a command finishes, the integrated terminal scrolls back to the bottom prompt instead of remaining at the top of a `selectAll` capture. `getTerminalContents` also returns the captured tail so the model still sees `LOG=` / `EXIT=`.

## Verify

- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts`
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx`
- `src/core/webview/__tests__/ClineProvider.workspaceRouting.spec.ts`
- `src/integrations/terminal/__tests__/Terminal.getTerminalContents.spec.ts`
