# Deeptask 9.5.7

## Nested auto-jump

First jump after `dispatch_subagents` waits for `spawn.ready` (child on `clineStack` and rail conversation registered). After ready, the jump still fires if the child already completed.

Stay on live descendants until every spawned `done` promise settles. A sibling whose session left `running` can still be working; focusing the parent aborted it.

Ancestry may walk conversation `parentTaskId` after a middle session is gone. Live status is only `running` or an open ask. A conversation row without a live session is not live.

Nested dispatch must not flash the outer parent: skip `postStateToWebview` while registering a child, and skip parent-focus while the nested dispatcher is still `waitingForChildren`.

## Rail spinner

Occupancy leftover on `clineStack` after a green `completedAt` must not resurrect the running spinner.

## Verify

- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts`
- `src/core/tools/__tests__/ParallelTools.spec.ts`
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx`
