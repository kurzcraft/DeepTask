---
name: deeptask-new-conversation
description: |-
    在左轨同一文件夹下开 sibling 新对话（接续，不是自唤醒）。等价于点击
    data-testid="parallel-rail-folder-name"。Use this when 用户说「开新对话」
    「点左轨文件夹」「sibling 接续」「另开一条聊天继续」「new conversation in
    this folder」「click the folder name on the rail」。不要用 deeptask-self-wake
    （那是按对话 ID 切回已有聊天并发激活词）。
---

# DeepTask 左轨文件夹开 sibling

点左轨**文件夹名**会在该文件夹的主工作区开一条**新对话**，当前对话不停。
这不是自唤醒：自唤醒用 `deeptask.selectConversation` 切回已有 ID；本 skill
用 `deeptask.newConversation`，载荷与点击
`data-testid="parallel-rail-folder-name"` / `data-folder-path` 相同。

插件首次启动会把本目录播种到 `~/.deeptask/skills/deeptask-new-conversation/`
（已有用户文件不覆盖）。

## 稳定入口（不要 OCR、不要点 chevron）

| 方式     | 句柄                                                               |
| -------- | ------------------------------------------------------------------ |
| 命令     | `deeptask.newConversation`（参数：文件夹名或绝对路径）             |
| URI      | `vscode://deeptask.deeptask/newConversation?folder=<name-or-path>` |
| DOM      | `data-testid="parallel-rail-folder-name"` + `data-folder-path`     |
| 折叠箭头 | `data-testid="parallel-rail-folder"` 只折叠，**不会**开新对话      |

宿主实时读 `ParallelManager.getFolders()`（左轨活文件夹列表），按顺序匹配：
精确 `data-folder-path` → 唯一文件夹名 → 唯一 basename → 当前对话 folder →
cwd 所属文件夹 → 仅当左轨只有一个活文件夹时用它。归档文件夹忽略。

禁止：OCR 点文件夹名；点对话行（那是切已有聊天）；`deeptask.selectConversation`；
复制 `deeptask-self-wake` 改 `--task-id`。

## 入口

```bash
python3 ~/.deeptask/skills/deeptask-new-conversation/scripts/new_conversation.py \
  --folder Scientist

python3 ~/.deeptask/skills/deeptask-new-conversation/scripts/new_conversation.py \
  --folder /media/kurz/aleber/vscode/Scientist
```

包装：[`scripts/new_conversation.sh`](scripts/new_conversation.sh)

`--folder` 对应左轨显示名或 `data-folder-path`。省略时宿主用当前对话所在文件夹。
`--workspace` 只用来 `codium --reuse-window` 保证窗口在；真正开 sibling 的是
`--folder`。

## 接续流程

1. 本 skill 开 sibling（空聊天，开始页）。
2. 新对话用内置 `deeptask-history-view` 有界读前置任务，禁止灌整份 JSON。
3. 进度以 `EXTRA/task/` 为准，不要假装记得上一场。

## 反例

- 「先 OCR 点 Scientist」——webview 里的文件夹名 OCR 不准，且会与 chevron 抢点。
- 用自唤醒 `--task-id` 切回旧对话——那不是 sibling。
- `deeptask.open` / `+` 按钮——不一定落在目标文件夹。
