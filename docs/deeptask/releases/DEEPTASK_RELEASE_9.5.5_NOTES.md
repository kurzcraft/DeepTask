# Deeptask 9.5.5

## Cancel rehydrate, first-click transcript, left-rail ticks, and post-command send

Cancel could re-say the previous `user_feedback` as a new bubble. Switching conversations could blank the chat on the first rail click. The left jump rail dropped earlier user rows once the transcript was paged. A leftover `terminalProcess` after the shell exited could swallow the next typed send as stdin.

9.5.5:

- Explicit Cancel drops a leftover parked continuation so rehydrate does not re-say the previous `user_feedback`. Composer send/resend still parks after this and must not call the drop helper.
- Switching conversations no longer blanks the chat on the first rail click: `focusTask` force-posts the transcript, and an incremental state post cannot wipe a just-focused window.
- The left user-message jump rail includes the in-flight send immediately (`partial` `user_feedback`). Host ticks merge with local transcript ticks so the newest user row is not delayed until persistence.
- A paged transcript no longer indexes the visible window with page-relative offsets against `transcriptLength`. Persisted history is scanned for every `user_feedback` tick, host ticks keep absolute source indices, and dense ticks pack from the newest row so earlier jumps do not vanish under min-gap stacking.
- A leftover `terminalProcess` after the shell has completed (`hasCompleted`) no longer intercepts the next typed send as terminal stdin. Live commands still consume input; a completed leftover parks a model continuation instead.

## Verify

- `packages/core/src/message-utils/__tests__/projectCommandOutput.spec.ts` — paged snapshots use absolute source indices; later page ticks merge without dropping earlier ones
- `webview-ui/src/components/kilocode/parallel/__tests__/UserMessageRail.spec.tsx` — paged body rows do not overwrite host absolute indices; dense ticks stay distinct
- `src/core/webview/__tests__/webviewMessageHandler.spec.ts` — leftover completed `terminalProcess` is not live stdin; stuck live process still routes typed text to the terminal
