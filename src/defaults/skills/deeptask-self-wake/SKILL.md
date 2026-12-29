---
name: deeptask-self-wake
description: |-
  DeepTask GUI 自唤醒：关全部 VSCodium 后拉起工作区、开 DeepTask 侧栏、切到
  --task-id 对话、向 #deeptask-chat-input 发激活词。其他对话复制本 skill，
  只改 --task-id / --workspace。Use this when 用户说「自唤醒」「关窗后打开
  对话」「给指定对话发激活词」「做成 agent 自启动入口」。
---

# DeepTask 自唤醒

没有给已有对话塞字的 CLI。`deeptask.newTask` 会开新任务。

## 其他对话怎么进插件

复制本目录为 `~/.deeptask/skills/<new-name>/`，frontmatter `name` 与目录同名。
只改 `--task-id`、`--workspace`、`--workspace-hint`、`--message`。开栏/选对话/发激活词
必须走下面同一条路径，禁止另写 URI 或 ActivityBar toggle。

```bash
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start \
  --on all-windows-closed --task-id <那条对话的 id> \
  --workspace /path/to/workspace --workspace-hint RSI
```

pid 是 `~/.cache/deeptask-self-wake/daemon-<task-id>.pid`。
`all-windows-closed` **全机只能有一个所有者**：已有 sibling 关窗守护时，
`start --on all-windows-closed` 必须 `refuse_steal_close_owner`，禁止再挂
第二个关窗守护把别人的对话切过来。`once` / `timer` 不受此限。
`status` / `stop` 也要带同一个 `--task-id`。

## 唯一开栏路径（已实测）

1. 无窗口：`codium <workspace>` 恢复上次会话。禁止 `--new-window`。已有窗口则跳过启动。
2. 等 CLI IPC socket。socket 不等于命令已注册。
3. 开栏只发 `codium --reuse-window --command deeptask.focusPanel`。
   插件里是 `WebviewView.show(false)`，**不会**把已开侧栏关掉。
4. 切对话：`deeptask.selectConversation`（侧栏 webview 挂上之后）。
5. 聚焦：`deeptask.focusChatInput`（独占键 `ctrl+alt+shift+d`）。
6. 剪贴板粘贴激活词 + Return。默认词：`你已被自动程序激活`。

`#deeptask-chat-input` 在侧栏 webview 挂载前不存在。冷启动立刻发
`vscode://` URI 会进标题栏搜索。`verify_sent_unconfirmed` /
`sidebar_not_open` **不是成功**。

## 禁止

- `workbench.view.extension.deeptask-ActivityBar`（已开则关掉侧栏）
- 侧栏已开再点 Activity Bar 图标
- `vscode://deeptask.deeptask/...` 作为开栏或发激活词的主路径
- `deeptask.sendConversationMessage` URI
- `deeptask.open`（新标签）
- `Ctrl+Shift+A`（kilo-code 抢走）
- 侧栏未开时剪贴板粘贴 / `xdotool type`
- 改输入法引擎（`fcitx-remote -s` / `ibus engine`）
- CDP / Playwright 操作 webview
- OCR 空结果就判定失败并 abort（OCR 经常漏检已开侧栏；继续 select + send）
- 第二个 `all-windows-closed` 守护（关窗后会把别人的对话切到自己的 `--task-id`）

## 关窗冷启动硬门

`status` 的 `last_state` 可能是旧值。关窗前硬检查活守护
`/proc/<pid>/cmdline`：必须含 `--task-id <本对话 id>`。不含则带该 id
`stop` 再 `start`，禁止关窗。Reload Window 不算活验证。

`wmctrl -c VSCodium` 关不干净。正确关窗：

```bash
wmctrl -lx | awk 'tolower($3) ~ /codium/ {print $1}' | while read -r wid; do
  wmctrl -ic "$wid" || true
done
for pid in $(pgrep -f '/usr/share/codium/codium' || true); do
  cmd=$(tr '\0' ' ' < /proc/$pid/cmdline 2>/dev/null || true)
  echo "$cmd" | grep -q self_wake && continue
  kill "$pid" 2>/dev/null || true
done
```

## 启停

- `start --on all-windows-closed --task-id <id>`：关窗触发
- `start --on timer --in 60 --task-id <id>`：sleep 后发一次
- `stop --task-id <id>` / `status --task-id <id>`
- `once --task-id <id>`：立即一轮，不挂后台（调试）

脚本：[`scripts/self_wake.py`](scripts/self_wake.py)
包装：[`scripts/self_wake.sh`](scripts/self_wake.sh)

改唤醒逻辑时同时改本目录与
`src/defaults/skills/deeptask-self-wake/`。插件播种不覆盖已有用户文件。
