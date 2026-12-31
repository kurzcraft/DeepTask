---
name: deeptask-local-build-install
description: |-
    Local-only DeepTask VSIX pipeline: version follows src/package.json (now
    9.6.0). Update CHANGELOG under the current version heading. Run
    scripts_package_install_deeptask_vsix.sh, then close ALL VSCodium windows
    so self-wake restores this chat. Reload Window is not live verify.
    First close only after /proc/<pid>/cmdline contains --task-id <this host id>.
    Canonical self-wake is the builtin skill under vscode/deeptask, not a user copy.
    No Marketplace, no GitHub release. Bump only when the user names the new version.
    Use this skill when the user asks to "build the extension", "package a VSIX",
    "install the build into VSCodium/VS Code", "rebuild 9.6.0", or any variation
    of local extension build + install verification.
---

# Local Build & Install (VS Code Extension)

## Overview

Take verified source changes all the way to a running, installed extension in the
user's editor — locally only. Pipeline:

```
source changes → typecheck + unit tests → stay on locked version + CHANGELOG
              → scripts_package_install_deeptask_vsix.sh → restart → verify
```

Out of scope: publishing to Marketplace, GitHub releases, pushing to remotes.

## Prerequisites

- **Skill location (2026-11-25):** edit
  `~/.deeptask/skills/deeptask-local-build-install/SKILL.md`. That is the
  live copy. `~/.kilocode/skills/` is a stale fallback and may lack this
  skill entirely. After editing the auth copy, overwrite any kilocode
  copy. Do not edit kilocode first.
- A pnpm-based VS Code extension monorepo. In this repo the **extension
  version lives in `src/package.json`**, not the workspace-root
  `package.json` (root has no `version` field).
- `pnpm` on PATH; Node version per `.nvmrc` if present.
- Target editor CLI resolvable (`code` or `codium`).

## Instructions

### Step 0: Locate the repo facts

Before running anything, determine:

1. Workspace root (the dir with the root `package.json` + `pnpm-lock.yaml`).
2. Extension sub-package dirs: typically `src/` (extension host) and
   `webview-ui/` (frontend) — adjust to the repo at hand.
3. The editor CLI: prefer `codium` for VSCodium, `code` for VS Code; ask only
   if genuinely ambiguous.
4. Current version: `node -p "require('./src/package.json').version"`
   from workspace root. Do **not** read the root `package.json` — it has
   no `version` field.

### Step 1: Verify the source (gate — do not skip)

Write a verification script under the repo's `EXTRA/bash/` (create if needed)
that logs to `EXTRA/output/` and runs, in order:

```bash
set -o pipefail
ROOT="<repo root>"
cd "$ROOT/src"          && pnpm check-types
cd "$ROOT/webview-ui"   && pnpm check-types
# run tests from the package that owns vitest, not always src/
cd "$ROOT/packages/core" && pnpm test src/message-utils/__tests__/projectCommandOutput.spec.ts
# extension-host tests: cd "$ROOT/src" && pnpm test <path-relative-to-src>
# webview tests:        cd "$ROOT/webview-ui" && pnpm test <path-relative-to-webview-ui>
```

Rules:

- Long/multi-step commands must live in a script file; never inline them in the
  terminal.
- Unit tests must run from the sub-package that declares `vitest` in
  `devDependencies`. 9.3.8/9.3.9 fold/project tests live in `packages/core`
  (`cd packages/core && pnpm test src/message-utils/__tests__/...`).
  `cd src && pnpm test packages/core/...` fails (`vitest: command not found`
  or file-not-found).
- If any step fails: fix the source, rerun. Do not proceed to packaging with
  red tests.

### Step 2: Version + CHANGELOG (follows `src/package.json`)

**Current product (2026-12-31):** local DeepTask is whatever
`src/package.json` `version` says (now `9.6.0`). Same-version
re-package/re-install is the default. Do **not** bump unless the user
explicitly names the new version in this conversation.

1. Read `src/package.json` `version`. That string is the lock. Do not
   restore an older version (9.3.8 / 9.3.9) just because this skill once
   named it. Do not invent a bump.
2. Append the user-facing change under the existing `## <current version>`
   heading in **root** `CHANGELOG.md` only. `src/CHANGELOG.md` is gitignored
   (`src/.gitignore`). The packer does `cp -f CHANGELOG.md src/CHANGELOG.md`
   immediately before vsce, so editing `src/CHANGELOG.md` is overwritten.
   Do not create a new version heading until the user names the bump.
3. Packaging scripts follow `src/package.json`. They must **not** refuse
   9.4.x. A checker that fails because nls no longer says
   `continuous full-history chat` is a **bad checker**, not missing copy.

### Step 3: Package the VSIX

**Verified entry (2026-12-31, current 9.6.0):** do **not** run `pnpm vsix` as the
install/release packager. Turbo `vsix` skips the force webview rebuild, legacy
branding patch, `vscode:prepublish` strip, copy-to-repo-root, and
installed-bundle sha256 check.

Use the repo-maintained scripts:

```bash
# package + codium --force install + source/installed sha256 check
bash scripts/deeptask/scripts_package_install_deeptask_vsix.sh

# package only (inner packer; still force-rebuilds webview)
bash scripts/deeptask/scripts_package_deeptask_vsix.sh
```

Task wrappers under `EXTRA/bash/` must call the **install** script, then
**one** VSIX checker (`EXTRA/bash/verify_936_sliding_vsix.sh`; the 936
name is historical). The packer/install scripts do **not** invoke that
checker. Do not put a second python marker loop in the wrapper.

**Hard gate (2026-12-17, 9.5.4):** do **not** probe `vscode:prepublish`
with `test -n "$(node -e '…')"` or any other empty-stdout success check.
`node -e` that only `process.exit(1)` on missing keys prints nothing on
success, so `test -n` exits 1 **before** the packer starts. The 9.5.4
first wrapper failed this way (`package_install_954.log` was 62 bytes:
version line only). Print an explicit `prepublish=<value>` (or skip the
probe — the packer already strips/restores that script) and read the
durable log before retrying.

What the packer actually does (do not reimplement ad hoc):

1. Read `src/package.json` version and package that string. Do not refuse
   9.4.x or restore 9.3.8.
2. Force-rebuild `webview-ui` (`turbo run build --force`).
3. `pnpm bundle --production` in `src/`.
4. Strip `vscode:prepublish` for vsce (`trap restore EXIT`), package,
   restore it. If the packer is killed, check `src/package.json` still
   has `scripts.vscode:prepublish` before the next run.
5. `cp -f CHANGELOG.md src/CHANGELOG.md`, then vsce `--out ../bin/`.
6. Copy `bin/deeptask-<ver>.vsix` to repo-root `deeptask-<ver>.vsix`.
   Install uses the **root** copy, not `bin/`.
7. `codium --install-extension <root-vsix> --force`, then sha256-match
   `src/dist/extension.js` against
   `~/.vscode-oss/extensions/deeptask.deeptask-<ver>/dist/extension.js`.
   Do **not** treat `~/.vscode/extensions/` as the verified install.

- **`pnpm package` DOES NOT EXIST** (exit 254). **`pnpm vsix` is not the
  verified packer** — after a failed/partial turbo vsix, `ls -t bin/*.vsix`
  can still show a stale artifact.
- Confirm the VSIX filename embeds the locked version and its mtime is from
  THIS run (`ls -l deeptask-<ver>.vsix bin/deeptask-<ver>.vsix`).
- On packaging failure, read the durable log from the beginning — the first
  error is the real one; later ones are cascades.

### Step 3b: Verify the VSIX against surviving IPC literals (not helper names)

esbuild/vite minify **local identifiers**. A name that exists in `packages/core`
or `src/` source is **not** evidence it remains in `extension.js` /
`webview-ui/build/assets/index.js`. Three 9.3.6 false fails
(2026-11-09 / 11-12 / 11-14) all asserted helper or constant names that the
bundler ate.

**Survives minify (assert these):** IPC / state **string literals** that the
host and webview exchange, e.g. `userMessageRail`, `transcriptLength`,
`requestCommandOutput`, `commandOutputFull`, `clineMessagesTombstoned`.
9.6.0 reuses `requestTranscriptPage` as the **focus-window** IPC (rail tick
outside the projected head+tail). Assert it. Do **not** assert removed
sliding-page fields (`transcriptPageIsLiveTail`, `transcriptPageMode`).
Prompt or path literals shipped as strings (`.inc-idx.json`,
`selecting an answer never switches mode or provider`).
Packaged README / nls must match **current** product copy (`head+tail chat` /
`head+tail 对话`), not 9.3.6 `continuous full-history chat`. A checker that
still requires the 9.3.6 nls string is a **bad checker** (2026-12-05): keep
the VSIX, rewrite the checker, do **not** rewrite nls or rebuild.

**Does not survive (never assert these against the bundle):** helper function
or constant identifiers — `projectUserMessageRailIndex`,
`projectTranscriptPageForDisplay`, `pageOlderFromTop`, `pageNewerFromBottom`,
`resolveTranscriptPageStart`, `resolveTranscriptPagePin`,
`transcriptViewportRowEstimate`, `WEBVIEW_TRANSCRIPT_DISPLAY_TAIL`,
`BOUND_TRANSCRIPT_TAIL`, `filterModesForSystemPrompt`,
`selectModesForSystemPrompt`. `packages/core` exports are inlined and renamed.

Rules:

1. **One checker.** The task wrapper calls it after the install script.
   The packer/install scripts do not. Never duplicate an inline python
   marker loop in the wrapper.
2. Grep **source first** for the IPC field names you will assert; then assert
   those same strings in both `extension/dist/extension.js` and
   `extension/webview-ui/build/assets/index.js` inside the VSIX zip.
3. A missing guessed helper name is a **bad checker**, not a missing fix:
   keep the VSIX, rewrite the checker, install. Do **not** rebuild.
4. Canonical checker in this repo:
   `EXTRA/bash/verify_936_sliding_vsix.sh` (936 name is historical).
   It must assert current head+tail nls (`head+tail chat` /
   `head+tail 对话`), not 9.3.6 `continuous full-history chat`.

### Step 4: Install into the editor

If Step 3 used `scripts_package_install_deeptask_vsix.sh`, install already
happened — do **not** run a second `--install-extension` on a `bin/` path.
Only install manually after a package-only run:

```bash
codium --install-extension "<repo-root>/deeptask-<ver>.vsix" --force
```

- Always pass `--force` to replace an existing installation of the same ID.
- Install the **repo-root** copy (`deeptask-<ver>.vsix`), not an older file
  left in `bin/`.
- Verified install dir is VSCodium
  `~/.vscode-oss/extensions/deeptask.deeptask-<ver>/`. Do not sha256
  against `~/.vscode/extensions/` unless the user asked to install into
  VS Code.
- If a previous version of the same extension is running, installation can
  succeed while the old build stays active until restart.

### Step 5: one-shot foreground close; independent background open+send

A rebuild or reinstall does not hot-swap the running extension. Close is one-shot foreground only: never start a background close daemon, close watcher, or close cooldown loop. `--on all-windows-closed` is refused. Do not turn open+send into a close service.

Open-window send after install **is** an independent background service: `self_wake.py start` / `daemon` must `setsid`/`fork` off the PTY and register on the left-rail `execute_command` list. Start that daemon **before** the foreground close (timer `--in`, not a close trigger). After close it attaches with one **pathless** `codium --reuse-window` so `restoreWindows=all` restores the original workspace. `codium --reuse-window <workspace>` overlays a Welcome/empty folder (another ghost window). A hidden singleton plus `--new-window` creates a workspace-less ghost window; never use `--new-window`. Never let a daemon cooldown-loop `codium --reuse-window`.

Put start and close in the **same** EXTRA/bash script: `setsid` `start --on timer --in <seconds>` first, then one-shot foreground close with `xdotool windowclose` (do not depend on `wmctrl`; it may be missing from PATH). If close fails, `stop` immediately — never let the timer daemon take the warm path into a still-open window. After a successful close, the daemon attaches with one pathless `codium --reuse-window` so `restoreWindows=all` restores the original workspace.

The wake message must append to **this** conversation. After restart a rail row may lack `sessionId` but still have a title — that is not an empty sibling. Do not send via `newTask` (that rewrites the first prompt and task title). `file=` is a payload path, never chat text.

Cold start writes `send-payload.json` then waits for extension `activate` to consume it (8s ack only; no 16s/25s idle wait). Do not OCR-inspect or URI-nudge before the sidebar exists — that races `consumeWakePayloadAfterSidebarReady` and times out, and tesseract also slows the reopen. Warm windows wait until closed, then write payload and cold-start; no payload or URI while a workspace window is still open.

Before any close, inventory all top-level windows and audit each owner PID, complete argv, cwd, PPID/process tree, PGID/SID, launch arguments, and workspace ownership. A shared GUI or ambiguous owner means stop: do not close windows or send signals. For a safely isolated and explicitly authorized target only, close the enumerated top-level windows once in the foreground. A vanished window does not prove the main process exited. TERM only a residual main process whose target-workspace identity and lock ownership are fully proven; never kill renderer/zygote/GPU/utility/extension-host/language-server children independently and never use broad `pkill`/`killall` patterns. After close, the already-started `start` daemon reopens and sends. Verify the window owner, workspace, single-window state (no ghost window), and fresh task-specific acknowledgement. Do not retry on ambiguous evidence or report an unexecuted check as successful.

A single foreground `self_wake.py once` delivery can test message routing without closing windows, but it is not a close/restart test.

## Troubleshooting

- **`ERR_PNPM_RECURSIVE_EXEC_FIRST_FAIL Command "package" not found` (exit 254)** —
  `pnpm package` is not a script in this repo. Do **not** fall back to
  `pnpm vsix` either: the verified packer is
  `scripts/deeptask/scripts_package_install_deeptask_vsix.sh`. Danger: after
  a failed/partial turbo vsix, `ls -t bin/*.vsix` still shows the OLD
  artifact. Always gate install on the packaging exit code AND a fresh
  repo-root `deeptask-<ver>.vsix` mtime.
- **`vitest: command not found`** — tests were run from the wrong dir.
  Fold/project tests: `cd packages/core && pnpm test ...`. Host tests:
  `cd src && pnpm test ...`. Webview tests: `cd webview-ui && pnpm test ...`.
- **Install OK but old behavior** — windows were not fully closed (Reload
  Window is not enough; `wmctrl` also leaves Electron alive — use
  `xdotool windowclose`),
  self-wake was not retargeted to **this** host task id, or
  `/proc/<pid>/cmdline` still lacked `--task-id <this-id>`
  before the first close; or the VSIX was sha256-checked against
  `~/.vscode/extensions/` instead of
  `~/.vscode-oss/extensions/deeptask.deeptask-<ver>/`. Check
  `codium --list-extensions --show-versions`.
- **Packer killed mid-vsce** — `src/package.json` may still lack
  `scripts.vscode:prepublish` (the trap did not run). Restore it from
  `/tmp/deeptask_vscode_prepublish_value.txt` or git before the next
  pack. Do not commit the stripped `package.json`.
- **Packaged VSIX has stale version** — version was read from the root
  `package.json` (it has none) instead of `src/package.json`, or a cached
  turbo webview was picked. Re-read `src/package.json` and rerun
  `scripts_package_install_deeptask_vsix.sh`, not `pnpm vsix`. Do not
  restore 9.3.8.
- **VSIX nls check fails on `continuous full-history chat` (2026-12-05)** —
  that 9.3.6 string was replaced by `head+tail chat`. Keep the VSIX,
  rewrite `EXTRA/bash/verify_936_sliding_vsix.sh`. Do **not** rewrite nls
  or rebuild.
- **Terminal output empty/truncated** — read the durable log file under
  `EXTRA/output/` instead of rerunning blindly.
- **VSIX marker check fails on a helper / export name (2026-11-09, 11-12,
  11-14)** — do **not** invent identifiers, and do **not** treat source
  exports as bundle survivors. esbuild/vite minify local names:
  `projectUserMessageRailIndex`, `WEBVIEW_TRANSCRIPT_DISPLAY_TAIL`,
  `filterModesForSystemPrompt`, `selectModesForSystemPrompt`,
  `resolveTranscriptPagePin`, `transcriptViewportRowEstimate` all vanished
  from production `extension.js`. Assert IPC / state **string literals**
  only (`userMessageRail`, `transcriptLength`, `requestCommandOutput`,
  `commandOutputFull`) plus shipped path/prompt strings. One checker;
  never a second python loop in the packaging wrapper. A missing guessed
  name is a bad check, not a missing fix: keep the VSIX, rewrite the
  checker, install. Do not rebuild. Canonical checker:
  `EXTRA/bash/verify_936_sliding_vsix.sh`.
- **VSIX nls/testid check fails on `index.js` only (2026-12-30)** —
  webview i18n copy (`Background commands`, `No running commands`,
  `Kill process`) and some testids live in a Vite **chunk**
  (`webview-ui/build/assets/chunk-*.js`), not in `index.js` or a
  packaged `locales/en/chat.json`. Keep the VSIX, rewrite the checker
  to scan **all** `webview-ui/build/assets/*.js` (zip + installed
  copy). Do **not** rewrite nls or rebuild. Example checker:
  `EXTRA/bash/verify_bg_cmd_rail_vsix.py`. Host tests still run from
  `src/` and `webview-ui/`, never from the repo root with
  `--filter`.
- **VSIX webview check fails on guessed hover copy (2026-12-31)** —
  `DeepTask executor command` is not a shipped string. Hover identity
  uses i18n `commandIdentity` (`{{purpose}}\n\npid {{pid}}`) and
  `noCommandPurpose` (`No model explanation was provided for this command.`).
  Keep the VSIX, rewrite `EXTRA/bash/verify_bg_cmd_rail_vsix.py` to
  assert those source literals. Do **not** rewrite nls or rebuild.

- **DeepTask 改进结束必须写 RSI（2026-12-31）** — 本轮已验证、可复发的
  harness 锁点写到 Obsidian vault 根 `RSI/harness/`，不是
  `宇宙/记忆/项目记忆/RSI/`。宇宙库只收可复用原理；RSI 收症状/根因/锁点/禁改/证伪。
  新复发面用下一个 `R<n>-<slug>.md`，并挂到 `RSI/harness/README.md`。
  打包安装完成后、`attempt_completion` 前执行，缺这条不算改进结束。

## Guidelines

- Verify before packaging: never ship a VSIX from a tree with failing tests or
  type errors.
- Script-first: every multi-command operation goes through a script file with a
  persisted log; keep inline terminal commands to one short line.
- Task wrappers under `EXTRA/bash/` should use the workspace root at runtime.
  Do **not** rewrite the verified packer's local Node 20 / Codium install
  paths (`scripts/deeptask/scripts_package_*.sh` already pin them).
- Canonical wrapper shape (2026-11-25): call the **install** script, then
  **one** checker. See `EXTRA/bash/package_install_938_fold_display.sh`.
- Version discipline: current product is `src/package.json` (now 9.6.0).
  Same-version re-package after code changes is the default. Never invent
  a bump; never restore 9.3.8.
- Edit this skill at `~/.deeptask/skills/deeptask-local-build-install/SKILL.md`,
  then overwrite the kilocode fallback. Never edit kilocode first.
- After a verified DeepTask harness fix is installed, write the lock to
  `/home/kurz/Obsidian/RSI/harness/` (see Instructions above). Do not skip
  RSI because `universe-memory` already ran.

## Examples

### Example 1: Rebuild current version after a webview fix

**User says:** "打包安装"

**Action:** Stay on `src/package.json` (now `9.6.0`). Run fold/project tests
with `cd packages/core && pnpm test src/message-utils/__tests__/projectCommandOutput.spec.ts`.
Write an `EXTRA/bash/` wrapper that calls
`scripts/deeptask/scripts_package_install_deeptask_vsix.sh`, then
`EXTRA/bash/verify_936_sliding_vsix.sh`. Close **all** VSCodium windows
(not Reload Window) only after `/proc/<pid>/cmdline` contains this host
`--task-id`. Do **not** run `pnpm vsix`. If the checker fails on
`continuous full-history chat`, rewrite the checker; do not rewrite nls.

### Example 2: Version drifted off the lock

**User says:** "rebuild"

**Action:** Read `src/package.json`. Do not restore 9.3.8. Do not invent a
bump. Append notes under the existing `## <current version>` heading in
root `CHANGELOG.md` only.
