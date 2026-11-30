---
name: deeptask-history-view
description: |-
  有界查看 DeepTask 历史对话：搜索 taskHistory.json，从 ui_messages.json
  抽出截断转录，禁止把整份 JSON 读进主会话。Use this when 用户说
  「查看历史对话」「翻之前的对话」「找某次任务记录」「look at past chats」
  「search conversation history」「打开旧对话内容」。
---

# DeepTask 历史对话查看

历史对话不在当前 webview 内存里，而在磁盘上。`read_file` 一整份
`ui_messages.json` / `api_conversation_history.json` 会把主会话毒死
（单任务可达几十到几百 MB）。本 skill 只允许通过有界脚本抽取文本。

插件首次启动会把本目录播种到 `~/.deeptask/skills/deeptask-history-view/`
（已有用户文件不覆盖）。

## 存储布局

默认根（本机实测）：

`~/.config/VSCodium/User/globalStorage/deeptask.deeptask/`

若设置了 `deeptask.customStoragePath`，根就是该路径。

| 文件 | 用途 | 能否 read_file 进主会话 |
|------|------|-------------------------|
| `taskHistory.json` | 对话索引（id / ts / task / workspace / mode / parentTaskId） | 否（用脚本 search） |
| `tasks/<id>/ui_messages.json` | UI 转录 | 否（用脚本 show） |
| `tasks/<id>/api_conversation_history.json` | 模型 I/O，常比 UI 更大 | **永远不要读** |

[`HistoryItem`](packages/types/src/history.ts) 关键字段：`id`, `ts`, `task`,
`workspace`, `mode`, `parentTaskId`, `rootTaskId`, `status`, `size`。

[`ClineMessage`](packages/types/src/message.ts) 用户可见行：

- 用户：`say: task`（首条）/ `say: user_feedback`
- 助手：`say: text` / `completion_result` / `error`
- 工具：`ask: command|tool` / `say: command_output`（默认不展示）

## 入口

优先用播种后的副本；开发树里的源在扩展 `defaults/skills/`。

```bash
python3 ~/.deeptask/skills/deeptask-history-view/scripts/history_view.py roots
python3 ~/.deeptask/skills/deeptask-history-view/scripts/history_view.py search \
  --query "关键词" --workspace /path/to/workspace --limit 10
python3 ~/.deeptask/skills/deeptask-history-view/scripts/history_view.py show \
  --id <conversation-id> --last 20 --max-msg-chars 600
```

包装：[`scripts/history_view.sh`](scripts/history_view.sh)

`--last` / `--offset` 从对话**尾部**计数。stdout 默认 ≤12KB，硬顶 16KB。
图片 / base64 会被剥掉。翻更早的页：`--offset 20`、`--offset 40`。

## 流程

1. `search --query ... --workspace <cwd>` 拿 id，不要猜路径。
2. `show --id ... --last 20` 只看用户/助手文本。
3. 需要工具轨迹时再加 `--kinds user,assistant,tool`。
4. 需要父子对话时 `search --family`。
5. 仍不够就再跑一页 `--offset`，不要加大 `--max-chars` 去撞顶。

## 硬规则

- 禁止 `read_file` `ui_messages.json` / `api_conversation_history.json` /
  `taskHistory.json` 进主会话，即使文件看起来不大。
- 禁止 `cat` / `jq` 无界打印这些文件。
- 脚本必须经 `EXTRA/bash/` 再 `execute_command` 一行调用。
- 只把脚本的有界 stdout 带回主会话。
- `api_conversation_history.json` 只给导出/诊断用，本 skill 不读它。

## 反例

- 「先 `read_file` 看看结构」——结构已经写在本文件。
- 把 `--last` 调到几千——会截断且浪费；分页。
- 按对话标题去 globalStorage 下 `find`——用 `search`。
