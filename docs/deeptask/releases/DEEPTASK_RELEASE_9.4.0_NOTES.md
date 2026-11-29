# Deeptask 9.4.0

## Idle occupancy false positives

`getLiveTasks()` keeps cancelled or waiting stacked chats so occupancy consumers can still see them. Environment details used that same list as Parallel Live Tasks, so a parked conversation in another window looked live and later work was ejected from the cwd.

9.4.0:

- Environment details filter siblings with `taskOccupiesWorkspace()`.
- Idle stacked siblings stay in `getLiveTasks()` but no longer appear under Parallel Live Tasks.
- Wait-command loops that are still active remain listed.

## Select conversation by ID

Self-wake must not OCR-click the folder name. That starts a new chat instead of focusing the existing one.

9.4.0:

- Command: `deeptask.selectConversation` with a conversation or task id (`cv:` prefix optional).
- URI: `vscode://deeptask.deeptask/selectConversation?id=`.
- After switching, the composer `#deeptask-chat-input` is focused.
- Left-rail conversation rows expose `data-conversation-id` for automation.

## Bundled self-wake template

`deeptask-self-wake` ships in `src/defaults/skills/` and is seeded into `~/.deeptask/skills/` on first launch (existing user files win).

Default trigger: `--on all-windows-closed`. The daemon waits until every VSCodium window/process is gone, then launches the workspace, switches by conversation id, and pastes the wake phrase. Copy the folder, change `--on` / `--task-id` / `--workspace` / `--message`, and hang another daemon as a second self-start entry.

Falsification: a wake fires while any VSCodium window is open; closing every window does not relaunch the target chat; the packaged VSIX has no `defaults/skills/deeptask-self-wake`.
