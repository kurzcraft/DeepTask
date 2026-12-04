# Deeptask 9.4.6

## Head+tail chat, not a 48k continuous list

9.4.5 still posted every saved row into the webview. A long wait-command chat (Scientist field sample: 48k rows / 13MB) kept the left rail but ChatView treated a missing head as the empty start page, so the conversation could not be opened.

9.4.6:

- Host posts row 0 (task identity) plus the newest 64-row tail.
- Omitted `api_req` / `condense` rows become hidden metric stubs so TaskHeader totals survive.
- A rail tick outside the projected list requests a focus window; scroll does not auto-page.
- Streaming `messageUpdated` cannot grow the resident array back to 48k.
- Empty `messages` is the start page; a non-empty head is an active task.
- Storage and model I/O stay full.

## Sibling continuation (not self-wake)

A long chat can open a sibling without OCR-clicking the left rail. Bundled `deeptask-new-conversation` calls `deeptask.newConversation` / `vscode://deeptask.deeptask/newConversation?folder=`, the same payload as clicking `data-testid="parallel-rail-folder-name"`. The host resolves the live folder at click time: exact `data-folder-path` → unique name → current conversation folder → cwd. Archived folders are ignored. Self-wake still uses `deeptask.selectConversation` by id. First launch seeds `~/.deeptask/skills/deeptask-new-conversation/` and never overwrites a user copy.

Falsification: OCR-clicking the folder name; clicking the chevron; copying `deeptask-self-wake` and changing `--task-id`.

Falsification: a long wait-command chat still hydrates 48k rows; empty `messages` is not the start page; jumping a missing rail tick does not request a window.
