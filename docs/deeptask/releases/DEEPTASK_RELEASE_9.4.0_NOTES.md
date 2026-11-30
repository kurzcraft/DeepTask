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

## Full user prompts and copy

Chat, history, and task headers used to truncate the user prompt with an ellipsis. 9.4.0 shows the full text and puts a copy button on every user prompt.

Falsification: a user prompt still ends in `...`; any of ChatRow / TaskHeader / KiloTaskHeader / TaskItem lacks a copy control.

## Force Continue stays on the owner

A stacked sibling used to steal the Force Continue click. 9.4.0 keeps the button on the conversation that owns the wait.

## Empty-conversation subagents

Dispatching parallel children no longer opens an empty-conversation subagent.

## Bundled self-wake template

`deeptask-self-wake` ships in `src/defaults/skills/` and is seeded into `~/.deeptask/skills/` on first launch (existing user files win).

Default trigger: `--on all-windows-closed`. The daemon waits until every VSCodium window/process is gone, then launches the workspace, switches by conversation id, and pastes the wake phrase. Copy the folder, change `--on` / `--task-id` / `--workspace` / `--message`, and hang another daemon as a second self-start entry.

Falsification: a wake fires while any VSCodium window is open; closing every window does not relaunch the target chat; the packaged VSIX has no `defaults/skills/deeptask-self-wake`.

## Bounded history lookup

Past chats live in `taskHistory.json` / `tasks/<id>/ui_messages.json`. A single task can be tens to hundreds of MB. Agents must not `read_file` those files or `api_conversation_history.json` into the main session.

9.4.0 ships `deeptask-history-view` (`history_view.py search|show`) and injects `HISTORY CONVERSATION LOOKUP` into every system prompt. First launch seeds `~/.deeptask/skills/deeptask-history-view/` and never overwrites a user copy.

Falsification: the packaged VSIX has no `defaults/skills/deeptask-history-view`; the assembled system prompt omits `HISTORY CONVERSATION LOOKUP`.

## Context poisoning prevention

`read_file` of large images or logs inflates the active conversation until the next request times out. 9.4.0 injects `CONTEXT POISONING PREVENTION` into every system prompt: downsample images before `read_file` (>250KB or long edge >1400px), bound log tails (last 80-200 lines), and isolate batch image review (>=4) in subagents.

Falsification: the assembled system prompt omits `CONTEXT POISONING PREVENTION`.
