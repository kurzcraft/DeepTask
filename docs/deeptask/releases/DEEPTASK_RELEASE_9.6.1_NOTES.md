# Deeptask 9.6.1

- Spawn `--folder` with an existing absolute path registers that directory on the left rail first instead of falling back to the currently visible chat folder.
- Parallel `--workspace` worktrees are created under that folder (for example `/media/kurz/aleber/D/paper`), not under the host cwd.
- Cancel/pause resume parks the last user turn in API history only; the cancelled `user_feedback` bubble stays in the chat UI.
- Cancel no longer deletes the last user turn or opens a plus-button ghost chat. Failed rehydration stays on the same `taskId` (live HistoryItem fallback) instead of `chatButtonClicked`. Missing `api_conversation_history.json` is treated as empty API history when the history item still exists. Abort persists the UI snapshot before dispose.
- Bundled `deeptask-spawn-agent` injects into a left-rail sibling conversation, not a subagent.
