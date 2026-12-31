<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/kurzcraft/DeepTask@main/assets/deeptask-logo-v2.png" alt="Deeptask compass logo" width="512" />
</p>

<h1 align="center">Deeptask</h1>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <strong>Finish software work that runs for months, spans sessions, and keeps changing.</strong><br />
  RSI: unattended recursive self-improvement inside this machine's hardware budget; feedback never requires stopping the run.
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask"><img src="https://img.shields.io/badge/GitHub-Explore%20DeepTask%20Source-181717?style=for-the-badge&logo=github&logoColor=white" alt="Explore the Deeptask GitHub repository" /></a>
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask/stargazers"><img src="https://img.shields.io/github/stars/kurzcraft/DeepTask?style=flat-square&logo=github&label=Star" alt="GitHub Stars" /></a>
  <a href="https://github.com/kurzcraft/DeepTask/releases/latest"><img src="https://img.shields.io/github/v/release/kurzcraft/DeepTask?style=flat-square&label=Latest%20Release" alt="Latest GitHub Release" /></a>
  <a href="https://github.com/kurzcraft/DeepTask/issues"><img src="https://img.shields.io/github/issues/kurzcraft/DeepTask?style=flat-square&logo=github&label=Issues" alt="GitHub Issues" /></a>
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask/releases/latest"><strong>Download Deeptask 9.6.1</strong></a>
  ·
  <a href="#start-in-three-minutes">Quick Start</a>
  ·
  <a href="./docs/deeptask/guides/USER_GUIDE_EN.md"><strong>Docs</strong></a>
  ·
  <a href="#built-for-long-running-work">Core Capabilities</a>
  ·
  <a href="#architecture-and-trust">Architecture</a>
</p>

> **Deeptask 9.6.1** The paperclip `@` menu now includes **Screenshot and comment**: capture a screen region, optionally annotate it, and attach both the image and comment to the composer. Falsification: the paperclip list has no screenshot item; the captured image never becomes an attachment; a typed comment overwrites existing composer text.
>
> **Deeptask 9.6.0** The left folder rail keeps a persistent Background Commands heading above the folder list even when no rows are running. The list shows only `execute_command` processes that no longer block inference (`backgrounded`); a wait that still holds the model stays off the rail, and switching back to that chat still restores Run/Kill/Continue. Each listed row has a kill button that aborts that task's shell instead of the focused chat. A start script that forks and exits immediately (`self_wake.py start`) keeps the daemon on the rail when a parsed `pid=` is still alive, and Kill sends SIGTERM to that pid. A hard `timeout` abort still removes the row. `activeCommands` is posted into webview state so the heading is not missing after install. Force Continue stays on a live command wait only; leftover `proceedWhileRunning` text after the shell exits or the next API turn starts no longer keeps the button. Pause/cancel resume no longer resends the previous user prompt as a new turn; only an edited resend keeps that prefix. Falsification: the heading disappears when no background process is running; a blocking wait appears on the rail; a forked daemon vanishes from the rail after the parent exits; kill targets the current conversation; Force Continue remains after the command ends; Pause resume inserts the last user prompt again.
>
> **Deeptask 9.5.9** A live conversation after continuation or retry no longer stays idle on the left rail because a stale `completedAt` marker blocked the spinner. Completing a task stays on that chat instead of jumping to an empty New Chat snapshot. After a command finishes, the integrated terminal scrolls back to the bottom prompt and returns the captured `LOG=` / `EXIT=` tail so the model does not need the log file. The latest finished command keeps its green/red status dot instead of remaining on a spinner because it is last. Compacting a huge newest command dump still keeps the `LOG=` / `EXIT=` tail instead of only the webpack head. Falsification: a running chat still shows the idle rail icon; a completed subagent spins again from leftover occupancy; task completion jumps to the empty home; the terminal stays at the top after a command; the model cannot see `EXIT=`; the latest command has no color status dot after it finishes; a huge command dump still shows only the head.
>
> **Deeptask 9.5.8** Switching a provider during chat or API retry no longer writes the previous profile's credentials or model onto the newly selected named config. Two conversations on the same provider can keep different models. A second New Chat click re-posts the empty snapshot so the UI leaves the previous conversation. Pause/Cancel no longer treats leftover composer text as a new user turn. Falsification: switching to profile B copies A's keys into B; two chats on one profile share the last selected model; New Chat still shows the previous transcript; Pause inserts the last user prompt as a new bubble.
>
> **Deeptask 9.5.6** The left ParallelRail now has an expandable `html` folder that lists every workspace `*.html` filename; click opens Simple Browser or an editor webview. The standalone Explorer TreeView contribution is gone. Cancel no longer re-says the previous `user_feedback` as a new bubble. The first rail click paints the transcript. The left jump rail uses absolute source indices so a paged window cannot collapse recent ticks. A leftover `terminalProcess` after the shell completes no longer intercepts the next typed send as stdin. A bound EXTRA/task that is fully done now emits a real completion instead of soft-completing after work tools ran. Cancelled parallel subagents show Resume on the rail and in the session panel; Resume focuses that conversation and marks the session running. Chat buttons follow the host loop: Cancel while a request is in flight; proceed-while-running shows only for this conversation's live command wait and hides after a later `api_req_started`; other primary actions do not leak across conversations. Resume/Terminate only after it settles. The API config selector stays locked during a live successful request, but unlocks on `api_req_failed`, delayed retry, rate-limit wait, or a connection error so you can switch providers without waiting out infinite retries. The left rail shows a running spinner by conversation ID even before `sessionId`. A parent blocked on `dispatch_subagents` uses a yellow waiting pulse (`data-waiting`) instead of the child's blue executing spinner (`data-running`); waiting is removed from the executing set even if the parent session is still marked running. The main workspace row keeps fork plus an always-visible purge-non-main (clear-list) action and has no trash icon; non-main rows still use a hover trash. The first typed line after pause/cancel rebuilds a real continuation. Bundled `universe-memory`: discovery reads VSIX `defaults/skills` even when `~/.deeptask/skills` has no copy; a user or project copy still overrides. The system prompt injects `UNIVERSE MEMORY`. Settings lists built-in skills without a delete button. Falsification: a waiting parent still has `data-running=true` or shares `parallel-conversation-running` with its child; the main workspace still shows trash, or purge-non-main is still `opacity-0`/`group-hover`; deleting the user copy hides the skill from the prompt/panel; a user copy cannot override; Settings still offers delete on a bundled skill.
>
> **9.5.3** Gemini 4 and similar non-official-harness models sometimes copy the previous tool result into a chat `text` part instead of issuing the next native tool call. The host never formats `Tool result for <name>`; that string is model-authored. Chat and the 15s condense fallback now drop leaked dumps (`[Tool result for write_to_file]: {...}`, `[Tool result:]`, `[Tool Use:]`, ` ```tool_call `) instead of showing JSON or promoting them to the continuity anchor. The old `/^\[Tool [^\]]+:/` matcher stopped at the first `]`, so `[Tool result for write_to_file]: {...}` used to become the next-turn instruction. Condensation now judges growth against the real last request: `prevContextTokens` is provider usage, and a reconstructed tiktoken count can be much smaller, so `nextEstimate >= previousEstimate` false-skipped a shrink (field 2026-12-16: 255150 → 160601). The host uses `max(previousEstimate, prevContextTokens)` as the growth baseline, skips only when the next request is not smaller than that baseline, then scales stored `newContextTokens` onto the same denominator. Falsification: 160601 still skips against a 255150 provider baseline; a leaked `[Tool result for write_to_file]: {...}` still paints in chat; a 15s condense still copies that dump into Continuity anchor; a keep-tail whose tiktoken estimate exceeds the provider baseline still skips condensation.
>
> **9.5.2** auto-approve chips persist immediately from Settings and Chat so the two pages stay in sync and a click cannot freeze. New auto-approve item Force Continue (default on): enabled refuses `attempt_completion` while any active EXTRA/task checklist is still open; disabled only blocks this conversation's own root plus light files, not sibling files. Completing a child or light file does not complete the root. After the prior checklist is archived, a later request in the same conversation still uses the current host task ID as the new file's marker. Prompts forbid lowering the bar, relaxing remaining items, or closing because a stage looks done. Reasoning blocks default expanded. Cancelling the focused chat does not inject its last user turn into a sibling window cwd. Restoration always clears inherited abort on this instance. An abort during restore re-parks the continuation on the cancelled taskId instead of `createTask()` binding a new chat to this window. A gray/dead document recycle skips the 30s heap cooldown so the V8 arena actually drops. Falsification: toggling Write in Settings still leaves Chat stale; Force Continue is missing or default off; enabled still lets a sibling unfinished file finish; disabled still scans every EXTRA/task file; a child `[x]` still lets the parent complete; an archived conversation invents a new instance ID; reasoning starts collapsed; cancelling Scientist still posts the same user turn into RSI; a gray panel stays blank through the cooldown.
>
> **9.5.1** clicking a left-rail user-message tick stays on that row. A stale or short-list Virtuoso `atBottom=true` no longer clears the pin and yanks the viewport to the live tail. After a jump, the down-arrow restores the live tail page and scrolls to the true conversation end, not just the current focus window. Sticky follow resumes only after an explicit unpin (wheel / scroll-to-bottom). Switching chats no longer paints Force Continue from the previous dispatch wait. A second click is not blocked by a leftover same-PID live snapshot or by history restore marking the rebuilt session as running. The first click into a history conversation paints the restored transcript immediately instead of staying blank until a second click. Cancel/abort no longer blanks a still-bound chat or turns the next send into `newTask`. Falsification: a rail jump still snaps to the newest row; the down-arrow after a jump stays on the historical page; a wheel-unpin no longer resumes follow at the bottom; the first switch into a live write still shows Force Continue; a second click still errors as occupied; the first rail click still shows an empty chat; pause still paints a blank body and the next send posts `newTask`.
>
> **9.5.0** transport AbortError, first-chunk failures, mid-stream cuts, and empty assistant output auto-retry forever. Only a deliberate cancel/replace stops retry. The host no longer asks `api_req_failed` as the recovery path, so a grey X is not a dead stop. Resume/Continue is a fallback after the loop has already stopped on a cancelled or delayed API row. Falsification: a transport abort still paints a grey X with no retry; a live countdown still steals Resume; a settled cancelled `api_req_started` still leaves only typing and no Continue.
>
> **9.4.9** native todos stay visible while the task header is collapsed. 9.4.8 hid `TodoListDisplay` behind `isTaskExpanded`, so a bound EXTRA/task checklist vanished until the first prompt was expanded. Collapse still keeps only the first prompt line plus the 9.4.0 colorful timeline and compact context bar; expand still wraps the full prompt with `max-h-48 overflow-y-auto`. Completed subagent workspaces are not auto-merged. After reviewing results, the parent merges with `workspace_merge`. Optional `paths` apply only those repo-relative files or directories; unlisted files stay in the worktree. Empty `paths` is rejected. `paths:null` or omitting `paths` is a FULL merge of every file — not a filter and not a way to skip leftovers; to merge only some files, `paths` MUST be a non-empty array such as `["src/keep.ts"]`. Saying "only merge keep-y" while passing `paths:null` still merges leftover files. `paths` and `delete_after` are mutually exclusive. Undo still uses `workspace_merge undo:true`. After `delete_after`, `lastMerge*` is written before the worktree is removed; if the folder watcher races `prune`, `mark` resurrects the tombstone. An empty `attempt_completion` still returns a non-empty fallback. Falsification: a bound native list is still missing until the header is expanded; collapse still paints a multi-line prompt; completion auto-merges; `paths:["src/keep.ts"]` still applies unlisted files; empty `paths` silently full-merges; saying "only merge keep-y" with `paths:null` still merges leftovers; `paths` plus `delete_after` succeeds; undo cannot reverse the last merge; undo after `delete_after` reports Unknown workspace or no recorded merge.
>
> **9.4.8** a collapsed task header keeps only the first prompt line plus the 9.4.0 colorful timeline and compact context bar; todos stay in the expanded details so they cannot steal the chat viewport. Switching into a live non-dispatch chat no longer paints Force Continue (the fallback stays on `dispatch_subagents` waits). Every subagent gets a fresh isolated git worktree (`needs_workspace` / `workspace` are ignored). Completed workspaces auto-merge into the parent repo; undo any one merge with `workspace_merge undo:true`. An empty `attempt_completion` still returns a non-empty fallback. Falsification: collapse still paints a multi-line prompt; collapse hides the timeline or context bar; switching into an answered writeToFile/command still shows Force Continue; a read-only subagent still writes in the parent cwd; completion does not merge; an empty completion never reaches the parent.
>
> **9.4.7** abort/recycle of a bound long-running chat no longer paints the empty start page. An empty in-memory transcript rehydrates from the persisted `ui_messages.json` tail; an intentional pending new sibling still posts an empty transcript. A tail page without `say:"task"` still keeps the original prompt in `taskMessage`, so the next send continues that chat instead of `newTask`. Recycle of the same chat keeps the resident tail instead of clearing it on a new `instanceId`. A leftover `taskMessage` from another conversation is dropped; the focused chat title stays. Unsaved `EXTRA/task` buffer edits project to native todos immediately. Falsification: abort/recycle of a saved chat still opens the start page; a 256+ row uni-research tail still looks empty; a recycled long chat still shows a blank body with another chat's title; a checklist edit waits for disk save.
>
> **9.4.6** posts a true head+tail chat, not a 48k continuous list. Row 0 keeps task identity so ChatView does not fall through to the empty start page. Newest 64 rows stay 8k-truncated; omitted api_req/condense rows become hidden metric stubs. A rail tick outside the projected list requests a focus window; streaming `messageUpdated` no longer grows the resident array back. Storage and model I/O stay full. Falsification: a long wait-command chat still hydrates 48k rows; empty `messages` is not the start page; jumping a missing rail tick does not request a window.
>
> **9.4.5** recycles a visible panel at the 90% MemoryWarningBanner immediately. 9.4.3 parked every ≥80% rewrite until hidden, so compact-in-place let a live chat climb past the banner and gray. 80–89% still parks until hidden so a live chat does not flash. Recycle invalidates the host cursor and drops `webview.html` without force-posting into the dying/gray document; the next `webviewDidLaunch` rehydrates a compact tail. Dead documents still rewrite immediately. Used-heap ≥512MB with percent below 80 still compact in place. Storage and model I/O stay full. Falsification: a visible 90% panel still only parks; 80% still rewrites while visible; recycle posts into the dying document; launch rehydrates the full resident transcript.
>
> **9.4.4** condensation no longer recopies historical user prompts as `Newest user instruction`. The EXTRA/task checklist is the remaining-requirements record: completed `[x]` rows stay facts, not live targets. Host snapshots inherit the continuity anchor plus unfinished checklist rows. User prompts and reasoning stay verbatim. Switching chats on the same provider no longer reports abort as 5xx. Explicit refresh keeps the composer draft and boot language. System prompts match the live tools.
>
> **9.4.3** recycles the renderer document when heap percent ≥80 (`totalJSHeapSize / jsHeapSizeLimit`, same floor as the 90% banner) so the V8 arena that `retainContextWhenHidden` keeps can drop. In-place compact (9.4.2) cannot shrink that arena, so the banner never cleared. Used-heap ≥512MB still compact in place when percent is below 80. Dead documents (empty `#root`, missing `#root`) still rewrite `webview.html`. `freeze` / boot / teardown kinds do not recycle. Child-process fallback echo-pty writes are buffered until `open()` then flushed, and the swapped panel is `show(true)`, so heap pressure never requires a black terminal. Storage and model I/O stay full. Falsification: ≥80% still only compact in place; 512MB with low percent still blinks the panel; freeze recycles a backgrounded view; fallback terminal stays blank.
>
> **9.4.2** keeps the live webview document during long-run heap pressure. Only a dead document rewrites `webview.html`. JS heap ≥512MB compact in place (`compactRenderer`). Page Lifecycle `freeze` does not recycle and does not compact.
>
> **9.4.1** recycles the renderer document in-process on blank or missing `#root`. Switching from an unrelated conversation onto a nameless subagent no longer keeps that other chat's leftover provider. Terminal ownership survives task end.
>
> **9.4.0** omits idle stacked siblings from Parallel Live Tasks. Self-wake switches the left-rail chat with `deeptask.selectConversation` / `vscode://deeptask.deeptask/selectConversation?id=`. Chat, history, and task headers show the full user prompt with a copy button; Force Continue stays on the conversation that owns the wait; dispatching parallel children no longer opens an empty-conversation subagent. Bundled `deeptask-self-wake` and `deeptask-history-view`. System prompts inject `HISTORY CONVERSATION LOOKUP` and `CONTEXT POISONING PREVENTION`.
>
> **9.3.9** binds native todos to `EXTRA/task` Markdown via `bind_task_progress`. Chat copy says the list was bound, not updated. After a light-file edit, native refresh falls back to the already-bound path. Folded command/MCP rows stay at the 8k tail / 120-char historical bound.
>
> **9.3.6** keeps historical command output collapsed: only the live last command auto-expands, historical rows render as `txt` so Shiki is skipped, and the chat body is one continuous Virtuoso list (not 64-row sliding pages). **9.3.5** compact the host→webview transcript and stop slicing oversized JSON at char 3000. **9.3.4** tombstones historical rows before postState.

> Prior-release digest: 9.3.2 bounded subagent transcripts; 9.3.0 forced evolve slug/display same numbering and task-checklist splitting. Full entries in the [CHANGELOG](./CHANGELOG.md).

> Same-day follow-up: isolate command ownership when Kilo Code is co-installed, bound post-completion terminal cleanup, and restore cancellation controls. 425 targeted tests pass; long-duration gray-panel and manual parent-interruption validation remain outstanding.

## What you can do with Deeptask

| Scenario                                                 | Deeptask experience                                                                                                                 |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Delegate a well-tested engineering task                  | Enable fully managed YOLO mode so the Agent can read, edit, execute, and verify continuously                                        |
| Change unfamiliar or production code carefully           | Disable YOLO and approve or reject tools, commands, and final completion step by step                                               |
| Run several servers, watchers, or training jobs          | Keep every long-running job visible in the integrated terminal list and stop any one manually                                       |
| Discover a new requirement while the Agent is working    | Send the correction immediately; the latest feedback becomes the active focus                                                       |
| Switch mode, provider, or model mid-task                 | Let the Agent auto-switch agent mode, provider profiles, and models after connectivity checks                                       |
| Continue tomorrow or after the conversation becomes long | Condense context and restore real state from `EXTRA/task/`, scripts, logs, and Git                                                  |
| Resume unattended after close, crash, or any other event | Ask the Agent in chat to copy `deeptask-self-wake` into a skill, then start or stop the daemon                                      |
| A long chat must auto-open a sibling continuation        | The Agent uses bundled `deeptask-new-conversation` to click the left-rail folder and open a sibling; the current chat keeps running |
| A new chat must inherit the previous task's real state   | The Agent uses bundled `deeptask-history-view` to download and read a bounded prior transcript, never the whole JSON                |
| Use a hosted proxy, gateway, or local model              | Configure an OpenAI-compatible endpoint and detect or override its context window                                                   |

## Built for long-running work

### Background work stays visible and controllable

Commands run in real VS Code or VSCodium integrated terminals. Development servers, test watchers, builds, and training jobs can remain in the terminal list at the same time. You can inspect live output and the original command, then stop one specific job with the terminal action, trash button, or `Ctrl+C` without surrendering control to the Agent.

Deeptask retains only the three newest **completed** terminals by default. Running jobs do not count toward that limit and are never pruned. Command completion, shell exit, and fallback finalization all trigger convergence checks so event races cannot keep the completed-terminal count above its setting.

[Learn how to control background terminals and durable commands](./docs/deeptask/guides/USER_GUIDE_EN.md#5-control-long-running-work)

### Left-rail `html` folder: open homemade visual software assets inside the plugin

Each expanded workspace folder has an `html` folder at the same level as workspaces. Every `*.html` file in that folder is listed by filename; click opens Simple Browser in the editor (or a script-enabled webview fallback). Drop status-control panels, dashboards, self-wake switches, and other homemade visual software assets into the workspace and open them without leaving Deeptask.

### Move between zero-touch automation and deliberate review

- **Fully managed:** enable YOLO Mode after defining permissions and acceptance criteria, then let the Agent continue.
- **Human reviewed:** disable YOLO and approve, reject, or revise critical tool calls, commands, and completion claims.
- **Progressive trust:** begin read-only, then open editing, command allowlists, and final delivery as confidence grows.

[Learn how to configure control modes and permissions](./docs/deeptask/guides/USER_GUIDE_EN.md#4-choose-your-level-of-control)

### Agent can auto-switch mode, provider, and model

Deeptask lets the Agent switch agent mode, provider profiles, and models mid-task instead of relying only on the bottom-left selector:

- **Live profile enumeration:** each tool call reads the latest saved profiles, so newly created or renamed configs are selectable without restart.
- **Same-profile model changes and cross-provider switches:** switch only the model, or move to another saved profile such as DeepSeek, OpenAI Compatible, or Nvidia.
- **Atomic preflight:** activation is saved only after the target API responds and the current context fits the destination model window; failures leave the active profile unchanged.
- **Dedicated auto-approval:** a separate model/provider-switch approval toggle defaults to on and can be turned off for manual confirmation.

### Minecraft for Agents: build-your-own constructibility

Since 9.2.0, **the agent can create its own modes, rewrite its own prompts, orchestrate subagents, and wire everything together with file-based commands** — the capability range and freedom go far beyond "well-configured tools":

- **Agent edits its own modes:** with the `manage_mode` tool the agent creates brand-new modes mid-task (role definition, when-to-use, tool groups, icon — every parameter), or copies any existing mode into a `xxx-1`/`xxx-2` suffix copy and edits it, switching immediately so the change goes live in the current session. Prompts stop being factory settings and become living configuration that evolves with practice.
- **Agent manages providers and models itself:** the agent switches provider profiles and models directly (atomic connectivity and context-window preflight), orchestrating multi-model division of labor at runtime — heavy reasoning subtasks go to strong models, routine execution to cheap ones.
- **Combined with subagents:** the main agent dispatches independent subtasks through parallel subagents, each with its own mode, provider, and model; the parent agent merges results and continues. This is prompt-level control over "when the model reasons proactively" and "how subagents divide model strengths."
- **Auditable evolution:** evolve-mode self-modifications land in `~/.deeptask/PROMPT_EVOLUTION_LOG.md` (principles and rationale) and fork lineage in `~/.deeptask/MACHINE_LINEAGE.md` (when/from/why) — evolution history is auditable and reversible.

In theory, apart from "the model's own conversation handling that commands cannot do" (workspace migration and context condensation), everything else is delegated to the model's command execution, file I/O, and the Git workspace — the model can even rewrite the `~/.deeptask/` config directory itself. **This is Minecraft for the agent world: not a fixed gameplay, but blocks you assemble yourself.**

### RSI: unattended recursive self-improvement inside this machine's hardware budget

Deeptask is RSI infrastructure, not a longer chat. The agent keeps rewriting code, prompts, and modes, then verifying, without a human in the loop, as long as this machine still has heap, disk, and tokens. Condensation stubs the opening request as `Background context only`; live targets stay in host task state and unfinished `EXTRA/task` rows. Cancelling the focused chat does not inject its last turn into a sibling cwd. A visible panel at 90% recycles immediately; a gray/dead document skips the 30s cooldown so the V8 arena drops, then rehydrates head+tail, not a 48k continuous list. Storage and model I/O stay full. Falsification: a closed window requires a human to reopen the chat; cancelling Scientist still posts into RSI; a 90% gray panel loses task identity or stays blank through the cooldown; condensation recopies historical prompts as the new objective.

### Any trigger can become a skill in chat, then start or stop the service

Window-close wake is only the default template. Tell the agent "relaunch this chat after every window is gone", "wake when training converges", or "patrol every N minutes": it copies bundled [`deeptask-self-wake`](src/defaults/skills/deeptask-self-wake/SKILL.md), changes `--on` / `--task-id` / `--workspace` / `--message`, then `start`s a daemon or `stop`s it. The stable path is `deeptask.selectConversation` by conversation ID, then an activation phrase into `#deeptask-chat-input`. File locks, status files, and process exits become other skills the same way.

### Auto-open a sibling continuation: click the left-rail folder, do not switch back to the old chat

When a conversation is too long or needs a clean context, tell the agent "open a new conversation", "click the folder name on the rail", or "sibling continuation". It uses bundled [`deeptask-new-conversation`](src/defaults/skills/deeptask-new-conversation/SKILL.md) to call `deeptask.newConversation`, the same payload as clicking [`parallel-rail-folder-name`](webview-ui/src/components/chat/ParallelConversations.tsx): a sibling opens in that folder's main workspace and the current chat keeps running. The host reads live left-rail folders in order (exact path → unique folder name → current conversation folder → cwd). This is not self-wake: self-wake switches back to an existing chat by ID. OCR-clicking the folder name, clicking the chevron, or copying `deeptask-self-wake` and changing `--task-id` are not this path. The new chat then uses `deeptask-history-view` for a bounded prior-task read.

### Cross-chat continuation: the agent downloads and reads prior task history itself

A new conversation does not pretend to remember the last one. System prompts inject `HISTORY CONVERSATION LOOKUP`: the agent must use bundled [`deeptask-history-view`](src/defaults/skills/deeptask-history-view/SKILL.md) to search `taskHistory.json` and extract a bounded `ui_messages.json` transcript before it acts. Dumping whole conversation JSON into the main session is forbidden. Checklists, scripts, and durable logs live in `EXTRA/`; past chats live on disk. Cross-session memory is a file protocol, not unlimited tokens in the chat window.

### Long-term memory: a traceable universe knowledge base, not unlimited tokens in the chat window

Cross-chat continuation reads the previous transcript; long-term memory reads verified principles. Bundled [`universe-memory`](src/defaults/skills/universe-memory/SKILL.md) writes reusable lessons into `宇宙` notes in an Obsidian vault: Markdown is the source of truth, SQLite is a disposable derived cache. Non-trivial tasks search related memories at the start and, before completion, keep only a verified reusable principle — skip one-off incident logs. Discovery reads VSIX `defaults/skills` even when `~/.deeptask/skills` has no copy; a user or project copy can override bundled. Dumping the whole vault into the main session is forbidden. Falsification: after deleting the user copy, the panel/prompt has no skill; a user copy cannot override bundled.

### Correct a running task as the real requirement changes

You can send new instructions while the task is active. Deeptask registers the feedback as an extension, revision, or replacement objective, preserves genuinely completed work, and anchors subsequent execution and context condensation on the newest requirement. Feedback sent after completion creates a new work turn instead of repeating the previous conclusion.

When a tool throws unexpectedly, Deeptask returns an explicit failure to the model, releases the presenter lock, and keeps the next turn reachable. Even a failure while rendering the error cannot silently strand the task.

This produces an engineering form of near-infinite continuity: a task can evolve through repeated condensation, restoration, and cross-session continuation. The claim is based on durable state and verifiable evidence, not on pretending that a single model request has unlimited tokens.

[Learn how to correct and extend active work](./docs/deeptask/guides/USER_GUIDE_EN.md#correct-the-task-while-it-runs)

### Head+tail chat, not sliding pages

The chat body is a Virtuoso list of the head (row 0, task identity) plus the newest 64-row tail; the middle is omitted. Empty `messages` is the start page. 64-row sliding pages pinned people to the wrong end of the window and are gone. Memory stays bounded by virtualization, 120-char historical previews, 8k truncation on the newest 64 rows, and a 4-image cap; storage and model I/O stay full. The left user-message rail is a light full-history index (`ts` + placement + capped preview); a tick outside the projected list requests a focus window instead of auto-paging.

### EXTRA turns a conversation into a recoverable workspace

```text
EXTRA/
├── task/    Checklists, findings, decisions, blockers, and acceptance status
├── bash/    Long-command, release, migration, and diagnostic scripts
└── output/  Complete logs, screenshots, reports, checksums, and status files
```

Long commands do not disappear into transient terminal output. Scripts live in `EXTRA/bash/`, complete stdout and stderr live in `EXTRA/output/`, and cross-session checklists live in `EXTRA/task/`. A new session can reconcile these artifacts with Git state, while historical commands remain traceable through the terminal, conversation, scripts, and logs.

[Learn how to continue work through EXTRA](./docs/deeptask/guides/USER_GUIDE_EN.md#6-continue-work-through-extra)

### Multi-level task-splitting folder system: checklists stay light, progress stays recoverable

The real enemy of long tasks is not difficulty but **checklist rot**: a several-hundred-line task file both bloats every context injection and makes it impossible for a fresh session to locate "where are we now". Deeptask fights it with a hard-constrained folder protocol:

```text
EXTRA/task/
├── RELEASE_PIPELINE.md              ← authoritative checklist: the ONLY file allowed
│                                      to carry deeptask-task-id; keeps just the
│                                      current focus / falsification line / child
│                                      pointers, always ≤30 lines
├── RELEASE_PIPELINE/                ← <short-title>/ task directory: home of light files
│   ├── DAY1_BUILD.md                ←   daily progress lives only in light files
│   ├── DAY2_RELEASE.md              ←   light files never carry deeptask-task-id
│   └── ...
└── finished/                        ← archive: completed light files move here,
                                       one-sentence conclusion written back to the pointer
```

Four hard rules form the protocol: **① Single authority** — one task has exactly one authoritative checklist file, the only file allowed to carry the task identity marker (`deeptask-task-id`). **② Hard-limit splitting** — once the authoritative file exceeds 30 lines or 4 nesting levels, a `<short-title>/` directory is created and daily progress moves into light files (hard ban, not a soft suggestion). **③ Pointer write-back** — when a light file completes, only a one-sentence conclusion returns to the authoritative pointer, then the file archives into `finished/`. **④ Archive without loss** — archiving only marks that part done; condensation and restoration never slice the authoritative snapshot.

This solves two engineering problems at once: session resumption only needs to read one lightweight pointer file (not replay the whole transcript), and task state survives context condensation because it lives in files rather than summary prose. **The checklist is an index, progress is files, recovery is reading pointers** — a filesystem-backed memory for cross-session long-running work.

### Connect broadly through OpenAI-compatible APIs

OpenAI Compatible is the productive default for cloud services, proxy gateways, and local inference servers implementing OpenAI-style Chat Completions or Responses APIs. Enter the base URL, API key, and model ID; detect server metadata when available; or override context and output-token limits manually.

DeepSeek, Groq, Mistral, and Cerebras also support account-aware model catalog refresh, account-scoped caches, manual model IDs, and context overrides. Release packages never embed user credentials.

[Learn how to configure models and APIs](./docs/deeptask/guides/USER_GUIDE_EN.md#2-configure-a-model)

### Completion requires evidence; extensions regain focus

Deeptask treats work as a recoverable state machine rather than a one-shot answer. Open checklist items, missing tool-backed work, and absent acceptance evidence constrain final delivery. Tests, builds, installations, logs, and remote release assets can be reported alongside the result. Context summaries commit transactionally and use continuation-safe fallback behavior when condensation fails.

## Design philosophy

### Unlimited wait + conditional-sleep hooks: deterministic pause that other agents dropped

Deeptask keeps the finest part of Kilo Code's design: **command execution has no forced timeout — it can wait indefinitely**. This sounds dangerous but is the cornerstone of deterministic workflows. You can configure hooks inside mode prompts, combining the computer's conditional-sleep primitives (`sleep`, file-lock polling, status-file watching) to wait for a build to finish, a training run to converge, or a user to return and confirm. Other mainstream agents always time out and force-continue; Kilo Code itself abandoned unlimited wait in newer versions because of accidental hangs. Deeptask solves the hang problem with **file-based commands** (long commands are written to script files first, output persisted to logs) while keeping unlimited wait. Wait when you want to wait; stop when you want to stop.

### Intelligence layered on existing GUI software, not "LLM eats everything"

Deeptask deliberately lives inside VSCodium instead of being a standalone app: the mature VS Code ecosystem — Git integration, manual diff review, integrated terminal, multi-server long-command management, on-demand write permission asks — is inherited wholesale. The model reasons and orchestrates; the GUI presents and controls. Each does its own job instead of stuffing everything into a model chat box.

### Never lose full control

Full automation and full manual control are not mutually exclusive:

- **Beginner friendly:** a GUI you converse with — extremely low barrier, usable on day one.
- **Reviewer friendly:** with write access off, every agent change appears as a diff; a final code reviewer decides what to keep before saving — human-machine collaborative improvement.
- **Intervene anytime:** correct a running task by chatting, manage background servers in the integrated terminal manually, and git-revert any step.

### Constructibility: in theory you can build anything

Apart from "the model's own conversation handling that commands cannot do" (workspace migration and context condensation), everything else is delegated to the model's command execution, file I/O, and the Git workspace. The model can even rewrite the `~/.deeptask/` config directory itself — skills, workflows, rules, and mode definitions are plain files, and being file-based brings flexibility and memory. Mode prompts define when the model reasons proactively and how subagents divide strengths across models. **The ceiling is your imagination.**

## Start in three minutes

1. Download `deeptask-9.5.3.vsix` from [GitHub Releases](https://github.com/kurzcraft/DeepTask/releases/latest).
2. Install in VSCodium:

    ```bash
    codium --install-extension ./deeptask-9.5.3.vsix --force
    ```

    Or install in VS Code:

    ```bash
    code --install-extension ./deeptask-9.5.3.vsix --force
    ```

3. Open Deeptask settings, select **OpenAI Compatible**, and enter the API base URL, API key, and model ID.
4. Describe the objective, constraints, and acceptance criteria, then choose YOLO automation or incremental approval.
5. Send corrections while work is running and inspect concrete progress in integrated terminals and `EXTRA/`.

See the [complete Deeptask User Guide](./docs/deeptask/guides/USER_GUIDE_EN.md) for detailed steps.

## Unified config directory `~/.deeptask/`

All global configuration lives in one directory, side by side with skills/rules/workflows:

```text
~/.deeptask/
├── skills/                 # global skills (SKILL.md structure)
├── rules/                  # global rules (AGENTS.md etc.)
├── workflows/              # global workflows (incl. 17 built-in git-operation flows)
├── modes/                  # per-mode config files (evolve-1.md fork copies, etc.)
├── mcp_settings.json       # MCP server configuration
├── custom_modes.yaml       # custom mode definitions
├── PROMPT_EVOLUTION_LOG.md # evolve improvement log (principles, confidence, rationale)
└── MACHINE_LINEAGE.md      # per-machine mode fork lineage (when/from/why)
```

Project-level configuration lives in the workspace `.deeptask/` directory (rules-<mode>/, skills/, mcp.json). Legacy `~/.kilocode/` and `~/.deeptask/settings/` locations migrate automatically file-by-file at startup (existing files are never overwritten).

## Documentation

| Document                                                              | Contents                                                                                             |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| [Complete User Guide](./docs/deeptask/guides/USER_GUIDE_EN.md)        | Installation, APIs, permissions, long tasks, terminals, EXTRA, context recovery, and troubleshooting |
| [中文使用指南](./docs/deeptask/guides/USER_GUIDE.md)                  | 完整中文使用文档                                                                                     |
| [Development](./DEVELOPMENT.md)                                       | Monorepo environment, build, and development workflows                                               |
| [Packaging and Release](./docs/deeptask/guides/DEEPTASK_PACKAGING.md) | Stable VSIX build, installation, and release workflow                                                |
| [Release Notes](./docs/deeptask/releases/)                            | Versioned improvements and acceptance summaries                                                      |
| [Engineering Records](./docs/deeptask/README.md)                      | Boundaries for architecture analysis, progress history, and internal evidence                        |
| [Contributing](./CONTRIBUTING.md)                                     | Code contribution, testing, and commit conventions                                                   |

## Architecture and trust

```text
VS Code / VSCodium
├── React Webview                         Chat, settings, tasks, and Agent Manager
├── Extension Host
│   ├── ClineProvider / Webview Handler   State synchronization and message routing
│   ├── Task Runtime                      Single loop, feedback continuation, condensation, completion gates
│   ├── Tool System                       File, command, MCP, browser, and other tools
│   ├── Terminal Integration              Command execution, live output, and terminal lifecycle
│   └── Provider Layer                    OpenAI Compatible and dedicated model adapters
└── Agent Runtime / CLI                   Isolated Agent processes and command-line entry points
```

Deeptask respects and inherits Kilo Code's extension host, tool system, provider ecosystem, and React Webview foundation. This branch is not a cosmetic rebrand. Its regression-tested focus is direct message delivery, hard completed-terminal bounds, feedback work turns, post-condensation focus, completion verification, and transparent default configuration.

Main directories:

- `src/`: extension host, task runtime, providers, tools, and services.
- `webview-ui/`: React chat, settings, and Agent Manager.
- `packages/`: shared types, IPC, cloud services, and Agent Runtime.
- `cli/`: standalone command-line package.
- `docs/deeptask/`: user guides, release notes, architecture analysis, and acceptance records.
- `scripts/deeptask/`: Deeptask-specific packaging, release, and diagnostic automation.

## Development and contribution

Requirements: Node.js 20.20.0 and pnpm 10.8.1. See [Development](./DEVELOPMENT.md) for the complete setup.

```bash
pnpm install
pnpm check-types
pnpm lint
```

Focused tests must run from the workspace that declares Vitest. Product changes require regression coverage and a changeset. Never commit API keys, passwords, or other sensitive configuration.

## License

Deeptask is released under the [Apache License 2.0](./LICENSE) and follows the [Code of Conduct](./CODE_OF_CONDUCT.md).
