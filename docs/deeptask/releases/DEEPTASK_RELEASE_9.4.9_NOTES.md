# Deeptask 9.4.9

## Native todos stay visible while the header is collapsed

9.4.8 hid `TodoListDisplay` behind `isTaskExpanded` so a long first prompt could not steal the chat viewport. That also hid a bound EXTRA/task checklist until the header was expanded.

9.4.9:

- Native todos stay visible in the collapsed header (`hasTodos && <TodoListDisplay ... />`).
- Collapse still keeps only the first prompt line plus the 9.4.0 colorful timeline and compact context bar.
- Expand still wraps the full prompt with `max-h-48 overflow-y-auto`.

Falsification: a bound native list is still missing until the header is expanded; collapse still paints a multi-line prompt.

## Subagent completion does not auto-merge

9.4.8 auto-merged every completed subagent worktree into the parent repo. That wrote unreviewed files into the user's checkout (Scientist). Isolation is not the same as an unreviewed merge.

9.4.9:

- Dispatch still clones a fresh isolated git worktree for every subagent. `needs_workspace` and `workspace` stay ignored.
- Completion does **not** merge. The worktree remains until the parent reviews results and calls `workspace_merge`.
- Optional `paths` is a repo-relative file or directory whitelist. Unlisted files stay in the worktree.
- Empty `paths` is rejected (fail-closed). It does not silently become a full merge.
- `paths:null` or omitting `paths` is a FULL merge of every file — not a filter and not a way to skip leftovers. To merge only some files, `paths` MUST be a non-empty array such as `["src/keep.ts"]`. Saying "only merge keep-y" while passing `paths:null` still merges leftover files.
- `paths` and `delete_after` are mutually exclusive so remaining files cannot be deleted.
- Undo still uses `workspace_merge undo:true`.
- After `delete_after`, `lastMergeFromSha` / `lastMergeToSha` are written **before** the worktree is removed. `prune` does not drop a tombstone that still has those SHAs. If the folder watcher races `prune` after the directory is gone, `mark` resurrects the tombstone instead of no-opping on a missing entry.
- An empty `attempt_completion` still returns a non-empty fallback so the parent is not left waiting.

Falsification: completion auto-merges; `paths:["src/keep.ts"]` still applies unlisted files; empty `paths` silently full-merges; saying "only merge keep-y" with `paths:null` still merges leftovers; `paths` plus `delete_after` succeeds; undo cannot reverse the last merge; undo after `delete_after` reports Unknown workspace or no recorded merge.
