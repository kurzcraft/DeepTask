# Deeptask 9.5.9

## Live rail spinner after continuation

A green `completedAt` marker used to skip the left-rail running spinner even after the conversation continued or retried. Broadcast now upgrades a live task loop back to `running` and clears that marker. Leftover occupancy after a green completion still cannot resurrect a settled row.

## Verify

- `src/core/kilocode/parallel/__tests__/ParallelManager.spec.ts`
- `webview-ui/src/components/kilocode/parallel/__tests__/ParallelRail.spec.tsx`
