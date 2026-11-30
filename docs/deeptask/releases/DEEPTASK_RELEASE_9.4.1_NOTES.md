# Deeptask 9.4.1

## In-process webview recycle

Restart lasts because it destroys the renderer V8 arena. Long-run never does: the sidebar is registered with `retainContextWhenHidden`, so a gray panel stays gray until the host process dies.

9.4.1:

- `recycleWebviewDocument()` rewrites `webview.html` after HTML is ready, then clears `isViewLaunched` and the posted-transcript cursor.
- The next `webviewDidLaunch` rehydrates from the compact host snapshot (`projectClineMessagesForDisplay`). Storage and model I/O stay full.
- Runtime-sensor kinds `blank`, `missing-root`, and `freeze` recycle. JS heap ≥512MB also recycles.
- Boot/teardown kinds (`unhydrated`, `pagehide`, `unload`) do not recycle, so the rewrite cannot loop with itself.
- Cooldown is 30s. A second rewrite in that window is a no-op.

Falsification: a long-run gray panel never rewrites html; recycle then posts the full unprojected transcript; `unhydrated`/`pagehide`/`unload` retrigger recycle.

## Sticky provider isolation for nameless subagents

The leftover globally-active provider from an *unrelated* conversation (the chat just left) is the pollution source — not the parent. Parent is only the spawn default.

9.4.1:

- Own spawn-time identity first (`subagent.providerProfileName`). Parent sticky profile is the fallback for a child that never persisted a name.
- A nameless history child is seeded before mode-default activation, so switching from another conversation cannot leak that conversation's provider or the restored mode's default.
- Chrome overlay uses own/parent name and does not fall back to leftover global.
- `initializeTaskApiConfigName` does not copy leftover global provider/model onto a subagent.

Falsification: focusing a nameless child after leaving conversation B still shows B's provider; chrome falls back to `currentApiConfigName` when the child has no saved name.

## Terminal ownership across conversations

Clearing `taskId` on `releaseTerminalsForTask` used to reclassify those shells as background. A later conversation's environment details then consumed and cleared the unretrieved output.

9.4.1:

- `releaseTerminalsForTask` keeps task ownership. DeepTask allocates a fresh terminal per command, so unowning is not required for reuse.
- `getEnvironmentDetails` reads only the current task's terminals (`getTerminals(busy, taskId)`). It does not call `getBackgroundTerminals`.
- Completed-terminal pruning still applies to owned idle terminals.

Falsification: a later conversation's environment details contain another chat's unretrieved output; `releaseTerminalsForTask` clears `taskId` so those shells appear in `getBackgroundTerminals`.
