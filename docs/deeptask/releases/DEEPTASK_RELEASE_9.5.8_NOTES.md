# Deeptask 9.5.8

## Provider switch no longer pollutes the target profile

Switching a named provider (chat, `switchProviderProfile` tool, or API retry) used to keep the previous conversation's config object while only the name changed. A later `saveConfig`/`upsertApiConfiguration` then wrote those credentials onto the newly selected profile.

- Preflight no longer persists a conversation-scoped model overlay onto the shared named profile.
- `saveConfig` refuses a config object whose `id` belongs to another profile.
- Chat model picker posts `switchProviderProfile` instead of `upsertApiConfiguration`.
- Mid-stream/retry UI posts `getEffectiveApiConfiguration()` so the new name is not paired with the in-flight snapshot.

## New Chat and Pause

A second New Chat click on an already-pending empty conversation re-posts the empty snapshot (`taskMessage` / `currentTaskItem` / `transcriptPageTaskId` as `null`) so the webview does not merge back the previous chat.

Pause/Cancel no longer treats leftover composer text as a new user turn.

## Verify

- `src/core/webview/__tests__/ClineProvider.apiHandlerRebuild.spec.ts`
- `src/core/config/__tests__/ProviderSettingsManager.spec.ts`
- `src/core/task/__tests__/Task.spec.ts`
- `src/core/webview/__tests__/ClineProvider.sticky-pollution.spec.ts`
