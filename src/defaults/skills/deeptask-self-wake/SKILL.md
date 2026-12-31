---
name: deeptask-self-wake
description: |-
    钩子范本：按事件把激活句追加进指定 DeepTask 对话（关窗冷启动、外部文本编辑器上升沿、once 已开窗直发）。
    用户自建复发激活 skill 应复制本目录的 TRIGGER_HOOKS / start 入轨 / payload+ack 模式，不要另写关窗 daemon。
    开窗进插件发提示词用独立后台 start/daemon（setsid/fork，左栏 execute_command 入轨，stdout 首行 pid=）。
    关窗只能一次性前台。已有单实例时禁止 --new-window，用一次无路径 --reuse-window 附着。
---

# DeepTask 指定对话自唤醒（钩子范本）

本 skill 通过本目录的 `scripts/self_wake.py` 操作 VSCodium。脚本的成功状态是
`~/.cache/deeptask-self-wake/state.json` 中 `ok: true`，且日志含本轮 token 对应的
`payload ack`。CLI 进程启动、窗口出现、侧栏可见、payload 文件消失都不能单独证明消息已发送。

## 先确认目标

- 目标必须是已存在的 DeepTask 对话 ID；使用当前对话时取当前 task-id，不得猜测或复用旧 ID。
- `--workspace` 必须是目标对话的工作区路径；`--workspace-hint` 和 `--title-substr`
  用于识别正确窗口/对话。无法确认目标身份时停止，不向可能错误的对话发送内容。
- 每次只保留当前目标的一份 daemon。启动前用 `status --task-id <id>` 检查；结束或切换目标时，
  用同一 ID 执行 `stop`。不要用不带 ID 的状态或停止命令。
- 激活消息必须追加进**本对话**。关窗重启后 rail 行可能暂时没有 `sessionId`，但只要还有标题就不是空 sibling。扩展不得把该 ID 当成 `newTask`：那会把激活句写成首提示并改掉任务标题。`file=` 是 payload 路径，不是聊天正文。

## 钩子范本（给用户自建复发 skill）

本 skill 不是「关窗专用脚本」，而是可扩展触发表：`--on` 对应 `TRIGGER_HOOKS`，每个钩子独立 pid
（`~/.cache/deeptask-self-wake/daemon-<task-id>-<on>.pid`），互不顶替。自建复发激活 skill
应复用同一套：事件 → 写 payload → 扩展 ack → 左栏常驻。不要复制关窗循环。

内置钩子：

| `--on` | 事件 | 发送 |
|--------|------|------|
| `all-windows-closed` | 全部真窗关闭（命令或手动） | 冷启动：写 payload + 无路径 `--reuse-window`，等 8s ack |
| `text-editor` | 外部编辑器（Gedit/Kate/Mousepad 等）**上升沿**；不含 VSCodium `Code`/`code-oss` | 有窗 URI 直发；无窗则冷启动 |
| `timer` / `once` | 已开窗立刻发 | 不关窗、不等关窗 |

新增钩子：在 `TRIGGER_HOOKS` 加一项（`persist` + `help`），`ensure_and_send` 里按 `args.on` 分支等待事件；`start` stdout **必须**首行 `pid=<n>`，`purpose` 用用户界面语言。

### 自启动提示词注入（复制到自建 skill）

前后台不按命令名分。前台：进程占着这次 `execute_command` 直到退出，推理在等——`purpose` 空。后台：工具已经返回，进程还活着，推理继续——必须入左栏。后台第一次调用就要写对：非空 `purpose`（简体中文 UI 一两句，不是命令名），缺则开终端前被拒；stdout 有 `pid=<n>`；成功只认左栏对应行。stdout 有 `pid=` 但左栏没有行视为失败。诊断脚本只是打印别人的 `pid=`、自己随工具退出，仍是前台。

```bash
python3 ~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py start \
  --task-id <当前对话 id> \
  --workspace /absolute/path/to/workspace \
  --on all-windows-closed \
  --in 0 --every 0 \
  --message '你已被自动程序激活'
# stdout 必须是：pid=<n>
```

`purpose` 示例：`关窗后冷启动并把激活句追加进本对话。` / `等外部文本编辑器窗口出现后再向本对话发送激活句。`

扩展侧注入（已实现，自建 skill 不要改宿主）：payload JSON `{id,text,token}` → 侧栏可见后 `continueTaskFromUserMessage`（有会话）或 `newTask`（空 sibling）→ 写同 token ack。自建 skill 只负责写 payload / 调 `once`，不要自己 OCR 或 URI 抢发。

用户 skill 骨架（`~/.deeptask/skills/my-recurring-wake/SKILL.md`）：

```markdown
# 我的复发激活
1. 左栏 start 本仓库 self_wake.py，--on 选事件，--message 写激活句。
2. 不要关窗 daemon；关窗用 close_all_codium.sh 一次性前台。
3. 成功只认 state.json ok:true 且本轮 token ack。
```

## 开窗进插件发提示词（独立后台服务）

`start` / `daemon` 必须 `setsid`/`fork` 脱离 PTY，由左栏 `execute_command` 入轨。
`start` 必须打印行首 `pid=<n>`，否则左栏不会保留立刻退出的包装进程。
`--every` cooldown 循环会被拒绝。`--on` 是可扩展钩子表（`TRIGGER_HOOKS`）：每个钩子独立 pid
（`daemon-<task-id>-<on>.pid`），互不顶替。`status`/`stop` 不带 `--on` 时列出/停掉该 task 的全部钩子。

- `--on all-windows-closed`：全部真窗关闭后冷启动并发送，发完等到新窗出现再等下一轮。
- `--on text-editor`：等到 Gedit/Kate/Mousepad 等外部文本编辑器窗口出现后再发送；不关 VSCodium。

下次直接跑内置脚本（工作区可用 `DEEPTASK_WORKSPACE` / `DEEPTASK_TASK_ID` 覆盖）：

```bash
bash /path/to/deeptask-self-wake/scripts/start_all_windows_closed.sh
```

或显式 start：

```bash
python3 /path/to/deeptask-self-wake/scripts/self_wake.py start \
  --task-id <id> \
  --workspace /absolute/path/to/workspace \
  --workspace-hint <workspace-name> \
  --on all-windows-closed \
  --message '简短激活提示'
```

无窗或仅有隐藏单实例时，脚本用一次无路径 `codium --reuse-window` 附着，让
`restoreWindows=all` 恢复原工作区。`codium --reuse-window <workspace>` 会盖住该恢复，
打出空欢迎窗（另一种幽灵窗口）。已有单实例时 `--new-window` 会打出无工作区幽灵窗口，禁止使用。
不得让后台 daemon 以 cooldown 循环持续调用 `codium --reuse-window`。

恢复后核验窗口 owner、实际工作区和单窗口状态，再检查目标 task-id 的新 token ack。

冷启动只写 `send-payload.json`，一次无路径 `--reuse-window`，然后等扩展
`activate` 消费 payload 并写 token ack（上限 8s）。禁止 OCR `inspect()` 等侧栏，也禁止 URI
抢发——热窗 URI 会把激活打进仍开着的对话，daemon 记成功后退出，关窗就不会再自动开窗。
`start`/`daemon` 的触发是全部真窗关闭（命令关或手动关均可）。等到全部真窗关完后，先 TERM 仍占单实例锁的残留 GUI 主进程，再写 payload 并冷启动；等待期间不写 payload、不发 URI。扩展成功完成目标对话发送后写入同 token ack。
若日志或状态为 `send_unconfirmed`、`payload_unconfirmed`、无 ack、目标 ID 不匹配，结果就是失败；
不得报告成功，也不得无条件重复发送。先检查日志、状态和目标对话，再决定是否重试。

## 关窗只能一次性前台

彻底关闭全部 VSCodium 真窗（当前焦点窗最后关，不按打开目录名过滤），再 TERM 仍占单实例锁的残留 GUI 主进程：

```bash
bash /path/to/deeptask-self-wake/scripts/close_all_codium.sh
```

等价于 `python3 .../self_wake.py close`。不要传 `--workspace`：用目录名去对标题会先关掉焦点窗，脚本随窗死、其它工作区窗留下。一次性前台，禁止做成 daemon。`close` 只发 `xdotool windowclose` 后立刻返回，禁止在被关窗的 PTY 里等窗口消失；等窗和残留 TERM 交给已入轨的 `all-windows-closed` 钩子。

关窗前必须按目标工作区审计窗口 owner PID、完整 argv、cwd、PPID/进程树、PGID/SID 与启动参数；
窗口消失不代表主进程退出。对已证明确属目标工作区且窗口关闭后仍占单实例锁的残留主进程，才可精确 TERM，
并复核完整进程树退出；绝不单独杀 renderer/zygote/utility，也不用宽泛 pkill/killall。
用户明确要求关窗时执行一次性前台关窗，不得以共享会话或会触及其他工作区为由停手。

关窗本身仍是一次性前台，不是 daemon 去关窗。常驻钩子只等待窗关事件。一次运行必须写在同一 EXTRA/bash 脚本里：

1. `setsid` 启动独立后台 `start --on all-windows-closed`（先于关窗；发完继续等下一轮）。
2. 用 `xdotool windowclose` 一次性前台关闭已审计的目标窗（不要依赖 `wmctrl`，它可能不在 PATH）。
3. 关窗失败必须立刻 `stop`，禁止让 daemon 在原窗仍开时走 warm 路径发激活。
4. 关窗成功后，daemon 先 TERM 残留 GUI 主进程，再写 payload，用无路径 `codium --reuse-window` 附着。禁止 `--new-window`，禁止带路径的 `--reuse-window`。
5. 有标题的恢复对话不得走 `newTask`（会改首提示和标题）；激活句必须追加进本对话。`file=` 是 payload 路径，不是聊天正文。扩展用 `invoke: sendMessage` 立刻打断投递，不绑暂停。

不要先关窗再 start：关失败时 daemon 若已在跑，会把激活打进仍开着的原窗。`once` 只测已开窗投递，不算关窗重启。

## 单次发送与核验

窗口已开且身份明确时，可执行 `once`（前台一次，不 fork）：

```bash
python3 /path/to/deeptask-self-wake/scripts/self_wake.py once \
  --task-id <id> --workspace /absolute/path/to/workspace \
  --workspace-hint <workspace-name> --message '简短激活提示'
```

`once` 和 `start` 最终都必须满足本轮 token ack。检查 `~/.cache/deeptask-self-wake/`
下的运行日志和 `state.json`；只有状态 `ok: true` 且本轮日志有匹配 token ack 才算投递已确认。
如果 CLI 尚未就绪、目标窗口无法识别或超时，保留失败证据并修复原因，不以 OCR、剪贴板回车、
payload 文件消失或窗口出现代替 ack。

## 运行管理

```bash
python3 /path/to/deeptask-self-wake/scripts/self_wake.py status --task-id <id>
python3 /path/to/deeptask-self-wake/scripts/self_wake.py stop --task-id <id> --workspace /absolute/path/to/workspace
python3 /path/to/deeptask-self-wake/scripts/self_wake.py close --workspace /absolute/path/to/workspace
```

`close` 是一次性前台关窗：先审计每个真实编辑器窗口的 owner PID、argv、cwd、PPID/PGID/SID，再 `xdotool windowclose`。其它工作区先关，`--workspace` 对应的当前窗最后关。窗口消失后若仍有无窗 GUI main 占单实例锁，才精确 TERM；不杀 renderer/zygote/utility，也不用 `pkill`/`killall`。禁止做成关窗 daemon / watcher / cooldown 循环。

daemon PID 文件位于 `~/.cache/deeptask-self-wake/daemon-<task-id>.pid`。PID 文件只提供候选 PID，不能单独作为杀进程依据。`stop` 只有在 `/proc/<pid>/cmdline` 同时匹配本 skill 的绝对脚本路径、`daemon`、准确 task-id、工作区参数，且 `/proc/<pid>/stat` 证明该 PID 是独立 daemon 的 PPID/PGID/SID 后才发送 TERM；任一字段不匹配就拒绝操作并保留诊断日志。`start` 和 `daemon` 只记录 foreign daemon，不向其它后台服务发送 TERM/KILL，也不使用宽泛的 `pkill`/`killall`。

安装版 skill 的脚本路径通常是 `~/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py`；仓库内置版改动后需重新构建并安装扩展，用户目录已存在的 skill 不会被自动覆盖，应同步更新。
