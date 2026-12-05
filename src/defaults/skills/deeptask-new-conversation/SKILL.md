---
name: deeptask-new-conversation
description: |-
  在左轨同一文件夹下开 sibling 新对话（接续，不是自唤醒）。等价于点击
  data-testid="parallel-rail-folder-name"。空 sibling 用
  deeptask.sendConversationMessage / selectConversation 切开始页再发，
  不要 OCR、不要全局热键盲贴。Use this when 用户说「开新对话」
  「点左轨文件夹」「sibling 接续」「另开一条聊天继续」「new conversation in
  this folder」「click the folder name on the rail」。不要用 deeptask-self-wake
  （那是按对话 ID 切回已有聊天并发激活词）。
---

# DeepTask 左轨文件夹开 sibling

点左轨**文件夹名**会在该文件夹的**主工作区**开一条新对话，当前对话不停。
新对话的 cwd 就是这个文件夹路径，不会因为旧对话还在写而被 occupancy 自动搬到
worktree。隔离只发生在用户提示词要求，或你显式调用 `workspace_create`。

这不是自唤醒：自唤醒按已有对话 ID 切回去；本 skill 开的是**新**聊天。

插件首次启动会把本目录播种到 `~/.deeptask/skills/deeptask-new-conversation/`
（已有用户文件不覆盖）。改内置 skill 后必须打包安装；已有用户副本不会自动覆盖，
要把同一份改动同步到 `~/.deeptask/skills/deeptask-new-conversation/`。

## 操作（不看源码）

| 要做什么 | 怎么做 |
|----------|--------|
| 开 sibling | `python3 ~/.deeptask/skills/deeptask-new-conversation/scripts/new_conversation.py --folder RSI` |
| 只看 URI | 同上加 `--print-uri` |
| 切空 sibling 开始页 | `deeptask.selectConversation`，参数是左轨对话行的 `data-conversation-id`（`cv-...`） |
| 注入首条 | `python3 .../new_conversation.py --send --id cv-... --file /绝对路径/continue.txt` |
| 包装脚本 | [`scripts/new_conversation.sh`](scripts/new_conversation.sh) |

`--folder` 填左轨显示名（如 `RSI`）或文件夹绝对路径。省略时用当前对话所在文件夹。
`--workspace` 只保证有窗口；真正开 sibling 的是 `--folder`。
`--send` 必须带 `--id` 和 `--file`。空 sibling 没有 `sessionId`，只能走这条发送路径。

等价 URI（给 `codium --open-url`，不要当剪贴板正文）：

```
vscode://deeptask.deeptask/newConversation?folder=RSI
vscode://deeptask.deeptask/sendConversationMessage?id=cv-...&file=/绝对路径/continue.txt
```

左轨可点、可核验的稳定句柄：

- 文件夹名：`data-testid="parallel-rail-folder-name"` + `data-folder-path`
- 对话行：`data-testid="parallel-rail-conversation"` + `data-conversation-id`
- 折叠箭头：`data-testid="parallel-rail-folder"` **只折叠，不会开新对话**

匹配顺序（宿主按左轨活文件夹实时解析，归档忽略）：精确路径 → 唯一文件夹名 →
唯一 basename → 当前对话 folder → cwd 所属文件夹 → 左轨只有一个活文件夹时用它。

## 接续流程

1. 用 `--folder` 开 sibling。结果：该文件夹下多一条空聊天，开始页，无 `sessionId`。
   空 sibling **不会**自己推理。cwd 就是该文件夹主路径，不是 `.kilocode/worktrees/...`。
2. 立刻 `--send --id <cv-id> --file <prompt>`。内部会先切到这条空聊天的开始页再
   `newTask`。不要 OCR 点「新对话」，不要只切对话再往当前焦点 webview 粘贴。
3. 首条提示词写明：前置任务 ID、工作区路径、用 `deeptask-history-view` 有界读前置任务、
   进度以 `EXTRA/task/` 为准。
4. 首条提示词写明：**留在该文件夹主工作区**。不要 `workspace_merge` / `workspace_create`
   来“躲开占用”。occupancy 只报告谁也在用这个 cwd，不会搬对话。只有用户要求隔离时才建 worktree。
5. 首条提示词**末尾**加接续序号：同一文件夹下第 N 次 sibling 接续写 `续N`（首次为 `续1`）。
6. 旧对话用 `ask_followup_question` 停车；不要 `attempt_completion`。停车是为了让人接手，
   不是为了腾出 cwd——sibling 已经和旧对话共用主工作区。

发送门控（缺一不可，否则会打进其他文件夹的活对话）：

- 禁止 `codium --reuse-window` 打开工作区、禁止全局热键、禁止剪贴板往「当前焦点 webview」盲贴。
- 用 `--id <cv-id> --file <prompt>` 或 URI `sendConversationMessage?id=&file=`。
- 发送前：目标 cv 仍无 `sessionId`。发送后：该 cv 出现 `sessionId`；左轨同一文件夹下能看到它；
  `history_view.py search` 能搜到 `续N`。搜不到就停，不要再盲贴。

## 禁止

- OCR 点文件夹名或「新对话」——webview OCR 不准，且会与 chevron 抢点。
- 点折叠箭头——只折叠，不开对话。
- 复制 `deeptask-self-wake` 改 `--task-id`——那是切回旧对话。
- `deeptask.open` / `+` 按钮——不一定落在目标文件夹。
- `self_wake once` / `ctrl+alt+shift+d` 在同窗多文件夹时盲贴——会进其他活对话。
- 因为 occupancy / Parallel Live Tasks 就 `workspace_create` 或 `workspace_merge switch_to`——
  那会把 sibling 搬出左轨这个文件夹的主工作区。
