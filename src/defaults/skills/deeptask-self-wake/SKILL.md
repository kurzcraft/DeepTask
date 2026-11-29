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
可编程路径：等触发 → 探测窗口 → 缺啥补啥 → 按对话 ID 切换 → 粘贴发送。

本 skill 是 **agent 自启动入口范本**。复制目录、改 `--on` / `--task-id` /
`--workspace` / `--message`，即可做成另一条「某事件 → 某对话」入口。
插件首次启动会把本范本播种到 `~/.deeptask/skills/deeptask-self-wake/`
（已有用户文件不覆盖）。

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

## 开侧栏 / 输入框：命令 ID，不要点图标、不要 OCR

稳定控件：

- 命令 ID：`deeptask.focusChatInput`（独占键 `ctrl+alt+shift+d`）
- 切对话：`deeptask.selectConversation` / `vscode://deeptask.deeptask/selectConversation?id=<taskId>`
- DOM：`#deeptask-chat-input` / `data-testid="deeptask-chat-input"`（主 composer，不含编辑气泡）
- 左轨：`data-testid="parallel-rail-conversation"` + `data-conversation-id` / `data-session-id`
- 源码：`focusChatInput` → `SidebarProvider.focus` → webview `ChatView.focusInput()`

AT-SPI 只能看到 VSCodium 外框，进不了 Electron webview。OCR「输入消息」会点到标题栏搜索。
因此发送路径是：关残留面板 → 独占热键聚焦 `#deeptask-chat-input` → 剪贴板粘贴 → Enter。

禁止：`Ctrl+Shift+A`（kilo-code 抢走）；`Ctrl+Shift+P`（命令面板就是顶部搜索，激活词会贴进去）；
`deeptask.open`（新标签）；点 Activity Bar；`xdotool type`；`fcitx-remote -s` / `ibus engine`
（会改掉用户中英切换，只允许 Escape 取消组字）。

## UI 状态机（已开则跳过）

按顺序探测，**只补缺失步骤**：

| 状态 | 已满足 | 缺失时 |
|------|--------|--------|
| VSCodium 进程/窗口 | 跳过启动 | `codium --reuse-window <workspace>` |
| 欢迎页 | 否 | 点「最近」里的工作区，或 reuse-window 打开 |
| DeepTask 侧栏 + 输入框 | 跳过；Kilo 侧栏不算 | `ctrl+alt+shift+d` + 命令面板 `deeptask.focusChatInput` |
| 目标对话已聚焦 | 跳过点轨 | `deeptask.selectConversation` / `vscode://deeptask.deeptask/selectConversation?id=` |
| 发送 | 始终 | 热键聚焦 `#deeptask-chat-input` → 剪贴板粘贴 → Enter |

禁止：侧栏已开再点 Activity Bar；已在本对话再点另一条；欢迎页当主窗。

窗口选择：标题含工作区提示（`--workspace-hint`），排除「欢迎」。

## 触发条件

默认 `--on all-windows-closed`：守护进程一直等，**全部 VSCodium 窗口/进程都关掉**后才拉起工作区并发激活词。有窗开着绝不发送。`--in` 在此模式下是关窗后的稳定等待秒数（默认 2）。

`--on timer` 才是旧的定时器：`--in N` 秒后发一次；加 `--every M` 则循环。

## 启停

- `start --on all-windows-closed --task-id <id>`：关窗触发，写 pid
- `start --on timer --in 60`：后台 sleep 60s 后发一次
- `stop`：SIGTERM pid，清 pid 文件
- `once`：立即跑一轮，不挂后台（不关窗也发，仅调试）
- 已有活 pid 时 `start` 幂等，不重复拉起

## 复制成其他自启动入口

1. 复制本目录为 `~/.deeptask/skills/<new-name>/`，frontmatter `name` 与目录同名。
2. 改 `--on`（或自己加触发）、`--task-id`、`--workspace`、`--message`。
3. `start` 挂守护。不要 OCR 点文件夹名；切对话只用 `deeptask.selectConversation`。

## 例子

```bash
# 全部 VSCodium 关掉后再拉起本对话
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start \
  --on all-windows-closed --task-id 01a222ad-797b-712a-81da-ee23a7c097e1 \
  --workspace /media/kurz/aleber/RSI --workspace-hint RSI

# 立刻测一轮（不挂后台）
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py once --message "你已被自动程序激活"
```
