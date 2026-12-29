---
name: deeptask-self-wake
description: |-
  DeepTask GUI 自唤醒范本：默认在全部 VSCodium 窗口关闭后拉起工作区、按对话 ID
  切左轨、向 #deeptask-chat-input 发激活词。Agent 可复制本 skill，改触发条件
  与 --task-id 做成其他自启动入口。Use this when 用户说「自唤醒」、
  「关窗后自动打开对话」、「全部 VSCodium 关掉再激活」、「start/stop 后台激活」、
  「给指定对话 ID 发激活词」、「做成 agent 自启动入口」。
---

# DeepTask 自唤醒（关窗触发范本）

没有给**已有对话**塞字的 CLI。`deeptask.newTask` 会开新任务；
`vscode://deeptask.deeptask/kilocode/chat` 也是新聊天。

权威冷启动路径（已实测）：

1. 无窗口时 `codium <workspace>` 拉起并恢复该文件夹上次会话（禁止 `--new-window`，已有窗口则跳过启动）
2. `codium --reuse-window --command workbench.view.extension.deeptask-ActivityBar` 开 DeepTask 侧栏
3. 命令尚未注册时，点活动栏 DeepTask 图标回退（禁止 `vscode://` URI）
4. 侧栏 webview 挂上后：`deeptask.selectConversation` 切本对话
5. `codium --command deeptask.focusChatInput` 聚焦 `#deeptask-chat-input`
6. 剪贴板粘贴激活词 + Return。禁止 `sendConversationMessage` URI

`#deeptask-chat-input` 在侧栏 webview 挂载前不存在。冷启动立刻发
`vscode://` URI 会进标题栏搜索，出现 `verify_sent_unconfirmed` /
`sidebar_not_open`。这两项**不是成功**。

本 skill 是 **agent 自启动入口范本**。复制目录、改 `--on` / `--task-id` /
`--workspace` / `--message`，即可做成另一条「某事件 → 某对话」入口。
插件首次启动会把本范本播种到 `~/.deeptask/skills/deeptask-self-wake/`
（已有用户文件不覆盖）。改唤醒逻辑时必须同时改本目录与
`src/defaults/skills/deeptask-self-wake/`，再同步其它副本。

## 入口

```bash
# 默认：全部 VSCodium 窗口关闭后才拉起并发送
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start \
  --on all-windows-closed --task-id <conversation-or-task-id> \
  --workspace /path/to/workspace --workspace-hint RSI

python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py stop
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py status
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py once
```

包装：[`scripts/self_wake.sh`](scripts/self_wake.sh)

默认激活词：`你已被自动程序激活`  
对话 ID / 工作区：用 `--task-id` / `--workspace` 传入，或环境变量
`DEEPTASK_WAKE_TASK_ID` / `DEEPTASK_WAKE_WORKSPACE`。不要把某一台机器的
对话 ID 写死进范本。

状态/日志：`~/.cache/deeptask-self-wake/{daemon.pid,daemon.log,last_state.json}`

## 开侧栏 / 输入框：先 IPC 命令，失败再点活动栏

稳定控件：

- 开侧栏：`codium --reuse-window --command workbench.view.extension.deeptask-ActivityBar`
- 命令未就绪：点活动栏 DeepTask 图标（OCR 命中或按槽位点击）
- 切对话：侧栏已开后再 `deeptask.selectConversation`
- 聚焦输入框：`codium --command deeptask.focusChatInput`（独占键 `ctrl+alt+shift+d`）
- 发激活词：侧栏 webview 存在后剪贴板粘贴进 `#deeptask-chat-input` + Return
- DOM：`#deeptask-chat-input` / `data-testid="deeptask-chat-input"`（主 composer，不含编辑气泡）
- 左轨：`data-testid="parallel-rail-conversation"` + `data-conversation-id` / `data-session-id`

AT-SPI 只能看到 VSCodium 外框，进不了 Electron webview。OCR「输入消息」会点到标题栏搜索。

禁止：

- 任何 `vscode://deeptask.deeptask/...` URI 作为开侧栏或发激活词的主路径（冷启动进标题栏搜索）
- `deeptask.sendConversationMessage` URI
- 冷启动反复 `focusChatInput` URI / 命令面板搜命令
- `Ctrl+Shift+A`（kilo-code 抢走）；`Ctrl+Shift+P`
- `deeptask.open`（新标签）
- `xdotool type`；侧栏未开时剪贴板粘贴
- `fcitx-remote -s` / `ibus engine`（会改掉用户中英切换，只允许 Escape 取消组字）
- CDP / Playwright 操作 webview

## UI 状态机（已开则跳过）

按顺序探测，**只补缺失步骤**：

| 状态 | 已满足 | 缺失时 |
|------|--------|--------|
| VSCodium 进程/窗口 | 跳过启动 | `codium --reuse-window <workspace>` |
| 欢迎页 | 否 | 点「最近」里的工作区，或 reuse-window 打开 |
| DeepTask 侧栏 | 跳过；Kilo 侧栏不算 | `codium --command deeptask.focusPanel`（`WebviewView.show`，不 toggle）；失败再点活动栏图标 |
| 目标对话已聚焦 | 跳过点轨 | 侧栏开后再 `deeptask.selectConversation` |
| 发送 | 侧栏 webview 已挂 | 聚焦 `#deeptask-chat-input` 后粘贴 + Return |

禁止：`workbench.view.extension.deeptask-ActivityBar`（已开则关掉侧栏）；侧栏已开再点 Activity Bar；已在本对话再点另一条；欢迎页当主窗。

窗口选择：标题含工作区提示（`--workspace-hint`），排除「欢迎」。

OCR 判定侧栏：DeepTask 标记，或「输入消息 / 添加上下文 / DeepTask 说 / 新对话」。Kilo 侧栏不算。

## 触发条件

默认 `--on all-windows-closed`：守护进程一直等，**全部 VSCodium 窗口/进程都关掉**后才拉起工作区并发激活词。有窗开着绝不发送。`--in` 在此模式下是关窗后的稳定等待秒数（默认 2）。

`--on timer` 才是旧的定时器：`--in N` 秒后发一次；加 `--every M` 则循环。

## 关窗冷启动硬门（激活词必须进对话）

`status` 的 `last_state` 可能是旧值。关窗前硬检查是活守护的 `/proc/<pid>/cmdline`：必须含 `--task-id <本对话 id>`。不含则 `stop` 再 `start`，**禁止关窗**。

`verify_sent_unconfirmed` / `sidebar_not_open` **不是成功**：须等侧栏就绪后再写输入框，未确认则重试，不得 `ok=... or True`。Reload Window 不算活验证。

打包安装后必须关全部 VSCodium 窗口，再由本守护拉回本对话。

## 启停

- `start --on all-windows-closed --task-id <id>`：关窗触发，写 `daemon-<task-id>.pid`（不抢 sibling 的全局 pid）
- `start --on timer --in 60`：后台 sleep 60s 后发一次
- `stop`：SIGTERM pid，清 pid 文件
- `once`：立即跑一轮，不挂后台（不关窗也发，仅调试）
- 已有活 pid 时 `start` 幂等，不重复拉起

## 复制成其他自启动入口

1. 复制本目录为 `~/.deeptask/skills/<new-name>/`，frontmatter `name` 与目录同名。
2. 改 `--on`（或自己加触发）、`--task-id`、`--workspace`、`--message`。
3. `start` 挂守护。不要 OCR 点文件夹名；切对话只用侧栏就绪后的 `deeptask.selectConversation`。
4. 其它唤醒 skill（如 `deeptask-new-conversation`）必须沿用同一开栏/发送路径，禁止再写 URI 主路径。

## 例子

```bash
# 全部 VSCodium 关掉后再拉起本对话
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start \
  --on all-windows-closed --task-id 01a222ad-797b-712a-81da-ee23a7c097e1 \
  --workspace /media/kurz/aleber/RSI --workspace-hint RSI

# 立刻测一轮（不挂后台）
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py once --message "你已被自动程序激活"
```
