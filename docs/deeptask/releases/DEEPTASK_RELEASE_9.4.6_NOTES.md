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
- The original user prompt is published as `taskMessage`, independent of the bounded page window. ChatView no longer treats `clineMessages[0]` as the title when the first screen starts mid-history.

## Sibling continuation (not self-wake)

A long chat can open a sibling without OCR-clicking the left rail. Bundled `deeptask-new-conversation` calls `deeptask.newConversation` / `vscode://deeptask.deeptask/newConversation?folder=`, the same payload as clicking `data-testid="parallel-rail-folder-name"`. The host resolves the live folder at click time: exact `data-folder-path` → unique name → current conversation folder → cwd. Archived folders are ignored. Self-wake still uses `deeptask.selectConversation` by id. First launch seeds `~/.deeptask/skills/deeptask-new-conversation/` and never overwrites a user copy.

Falsification: OCR-clicking the folder name; clicking the chevron; copying `deeptask-self-wake` and changing `--task-id`.

## First switch into a live command

Switching away from a live long command no longer paints Continue/Terminate or a frozen Cancel on the next conversation. ChatView clears live-command IDs before restoring the new chat's buttons; `focusTask` posts the focused transcript before sticky profile/mode I/O; an identity-changing incremental state post that omits `clineMessages` drops the previous rows instead of keeping them. Same-frame `focusTask` replay that arrives before React commits the new `currentTaskItem` is stashed and drained after the task-switch reset, so the first switch into a live command restores Continue/Terminate like the second.

Five first-switch cases pass: live command → idle, idle → live command, live → live, idle → idle, and a same-frame replay that would otherwise be dropped.

Falsification: the first switch still looks frozen and only the second switch is usable; a long wait-command chat still hydrates 48k rows; empty `messages` is not the start page; jumping a missing rail tick does not request a window.

## Marketplace description ≤2048

Marketplace rejects `extension.description` over 2048 characters (`The field 'description' exceeds the current limit of 2048 characters.`). Compress only `src/package.nls.json` / `src/package.nls.zh-CN.json` `extension.description`. Do not shrink README to make the card fit.
