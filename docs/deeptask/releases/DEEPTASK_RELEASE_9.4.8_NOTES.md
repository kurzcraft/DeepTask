# Deeptask 9.4.8

## Collapsed task header stays one line

9.4.0 showed the full user prompt in the task header. A long first prompt then stole the chat viewport even after collapse.

9.4.8:

- Collapsed header keeps only the first prompt line (`text-ellipsis whitespace-nowrap`) plus the 9.4.0 colorful timeline and compact context bar.
- Expand wraps the full text with `max-h-48 overflow-y-auto`.
- Todos stay hidden while collapsed.

Falsification: collapse still paints a multi-line prompt; collapse hides the timeline or context bar; expanded text has no height cap; collapsed todos still cover the chat.

## Force Continue stays on dispatch waits

Switching into a live non-dispatch chat (answered writeToFile / command / MCP ask) used to match the dispatch-wait shape and paint Force Continue.

9.4.8:

- The proceed fallback stays on `dispatch_subagents` only.
- Live shells still restore Continue/Terminate from `commandExecutionStatus`.

Falsification: switching into an answered writeToFile/command/MCP ask still shows Force Continue.

## Every subagent gets a fresh isolated worktree

`needs_workspace:false` used to run a read-only subagent in the parent cwd, so a later write still dirtied the user's checkout. Passing `workspace` reused an occupied worktree.

9.4.8:

- Every subagent — read or write — gets a fresh isolated git worktree cloned from the parent folder at dispatch time.
- `needs_workspace` and `workspace` are ignored; always pass null.
- File writes stay in that subagent's own cwd.

Falsification: a read-only subagent still writes in the parent cwd; passing a workspace name still reuses an occupied worktree.

## Auto-merge on completion, undo, and non-empty fallback

Completed subagent workspaces used to wait for an explicit `workspace_merge`. An empty `attempt_completion` left the parent blocked with no result.

9.4.8:

- Completed workspaces auto-merge into the parent repo.
- Undo any one merge with `workspace_merge undo:true`.
- An empty `attempt_completion` still returns a non-empty fallback so the parent is not left waiting.

Falsification: completion does not merge; undo cannot reverse the last merge; an empty completion never reaches the parent.
