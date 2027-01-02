---
name: deeptask-spawn-agent
description: |-
    在左轨文件夹开平行独立代理：sibling 新对话并注入提示词，不是子代理。
    Use this when 用户说「平行独立代理」「派一个独立代理」「新开对话并注入」
    「在某文件夹开平行代理」「spawn parallel agent」「open folder and start an
    independent agent」。不要用 dispatch_subagents（那是子代理）。左栏没有该
    文件夹时先注册主文件夹，再开新对话注入。
---

# DeepTask 平行独立代理

平行独立代理 = 左轨**同一类 sibling 对话**（自己的历史、自己的清单），**不是**
[`dispatch_subagents`](src/core/tools/DispatchSubagentsTool.ts) 子代理。

插件首次启动会把本目录播种到 `~/.deeptask/skills/deeptask-spawn-agent/`
（已有用户文件不覆盖）。

## 稳定入口（不要 OCR）

| 步骤             | 句柄                                                                                                                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 开 sibling       | `deeptask.newConversation`（文件夹名或绝对路径；未上栏的现存目录会先 [`registerMainFolder()`](src/core/kilocode/parallel/ParallelManager.ts:1188)）                                                                                                                        |
| 开工作区 sibling | `deeptask.createWorkspace`（`name` + 文件夹名或绝对路径；先建平行工作区再开独立对话）                                                                                                                                                                                      |
| 注入提示词       | payload+ack：[`write_send_payload`](/home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py:865) + [`send_wake_phrase`](/home/kurz/.deeptask/skills/deeptask-self-wake/scripts/self_wake.py:912)（最多等 8s ack）。禁止 `self_wake once`（已开窗会等关窗卡死） |
| URI              | 只开 sibling：`vscode://deeptask.deeptask/newConversation?folderPath=<abs>` 或 `.../createWorkspace?name=<ws>&folder=<name>`                                                                                                                                               |

禁止 `--new-window`，禁止带路径的 `--reuse-window`。禁止 `gio open` / `xdg-open`
（会把 `vscode://` 打进另一套 Code 幽灵窗）。只用
`codium --reuse-window --open-url` 附着当前单实例。注入走 payload+ack，
禁止 `self_wake once`（已开窗会等关窗卡死），不得把提示词打进当前可见对话。

## 脚本

在 [`EXTRA/bash/`](EXTRA/bash/) 里调，日志落到 [`EXTRA/output/`](EXTRA/output/)：

```bash
python3 ~/.deeptask/skills/deeptask-spawn-agent/scripts/spawn_agent.py \
  --folder /abs/or/RailName \
  --message "独立任务正文"

python3 ~/.deeptask/skills/deeptask-spawn-agent/scripts/spawn_agent.py \
  --folder Scientist \
  --workspace ws-live \
  --message "在新工作区里跑的独立任务"
```

`--folder` 可以是：

1. 左轨已有文件夹名（如 `Scientist`）
2. 左轨已有绝对路径
3. 尚未上栏但磁盘上存在的绝对目录（先注册再开对话）

`--workspace` 可选：有值时走 `/createWorkspace`，先建平行工作区再开独立 sibling。

脚本会：

1. 记下 [`~/.deeptask/last-new-conversation.json`](src/core/kilocode/parallel/lastNewConversation.ts) 的旧 `createdAt`
2. 打开 `/newConversation` 或 `/createWorkspace` URI
3. 等到新记录的 `id` / `folderPath`（工作区路径还会带 `workspacePath`）
4. 用 payload+ack 把提示词打进该 sibling（[`inject_prompt`](src/defaults/skills/deeptask-spawn-agent/scripts/spawn_agent.py:75)）

同目录新开、已有文件夹新开、左栏没有该文件夹时打开文件夹、任意文件夹新建工作区，都走这一条路径。
**不要**用 [`dispatch_subagents`](src/core/tools/DispatchSubagentsTool.ts)。
