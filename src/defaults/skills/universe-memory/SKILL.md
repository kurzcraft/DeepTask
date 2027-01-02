---
name: universe-memory
description: 在 Obsidian vault 的宇宙知识库中管理可追溯的长期记忆。非平凡任务开始时使用本 skill 检索相关经验；任务结束前再次使用本 skill，评估并保存本轮经验证的可复用原理。开始/结束双时机是本 skill 的内置使用契约，不依赖系统提示词重复提醒。
---

# 宇宙记忆库 - 长期记忆 Skill

插件首次启动会把本目录播种到 `~/.deeptask/skills/universe-memory/`
（已有用户文件不覆盖）。bundled 源在 extension `defaults/skills/universe-memory/`。

在 Obsidian vault 的 `宇宙` 目录中读写高置信度记忆，实现 Agent 的持续学习和知识积累。

## 记忆数据与检索架构

Markdown 笔记始终是事实源；SQLite 数据库仅为可删除、可重建的派生缓存，不在数据库中直接编辑记忆正文。工具位于 `universe_memory.py`，仅依赖 Python 标准库与 SQLite FTS5，数据库默认写入 `宇宙/记忆/.memory/index.sqlite3`。

### 检索工具

Agent 应从已加载的 skill 文件位置解析工具目录，并始终将实际 vault 的 `宇宙/记忆` 路径传给 `--memory-dir`。初始化后执行全量索引、关键词检索和校验：

```bash
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" init
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" rebuild
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" search --query "相关任务关键词"
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" search "相关任务关键词" --json
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" show --id "<memory_id>"
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" verify
```

- FTS5/BM25 按标题、别名、标签、正文召回；中文使用字符二元组辅助检索。BM25 分数越低越相关。
- 默认排除 `retracted` 和 `archived`；排查历史、冲突或错误演变时使用 `--include-inactive`。
- 查询结果必须保留 ID、状态、置信度和原文路径；摘要或决策需能追溯到原始 Markdown。
- `search --query` 与位置参数等价。文本输出第一列是 `memory_id`；`show --id` 按该 ID（或精确 path）读取单条笔记，默认截断 stdout。
- `verify` 检查数据库、来源文件哈希与索引状态；内容修改后执行 `rebuild`。若 FTS5 不可用或索引损坏，删除 `.memory/index.sqlite3` 后继续用 Obsidian/文件搜索，不能影响笔记。

### 记忆生命周期与治理

新记忆应尽量包含稳定 `id`、`type`、`status`、`created`、`updated`、`confidence`、`evidence`、`falsifiable` 与 `aliases`/`tags`。旧笔记兼容：缺失 ID 时由相对路径产生稳定派生 ID；缺失状态按 `active` 处理；frontmatter 解析错误必须在重建报告中显式呈现，不能静默覆盖。

将被新证据推翻的记忆标为 `superseded` 或 `retracted`，保留旧笔记并在新旧记录中显式写出 `supersedes`/`contradicts` 和证据链。只有独立验证后才提高置信度；时间新鲜度只影响排序，不自动改变事实或置信度。检索索引不得自动改写、合并或删除事实源。

### 资产持续学习闭环与 Skill 触发时机

本 skill 必须在一个任务的两个时机使用，而非只在用户显式要求“记忆”时使用：

1. **任务开始**：收到非平凡任务后，先用本 skill 检索相关领域记忆、历史错误和可能的反证，再制定或执行方案；任务与记忆库无关且明显无可迁移知识时，可略过检索。
2. **任务结束前**：完成验证、准备交付结论前，再用本 skill 判断本轮是否产生了可复用原理、纠错经验或重要反证；有则按证据写入并更新索引，无则不为完成流程而制造低价值记忆。

这两个时机是 skill 自身的使用与选择规则，不需要系统提示词另行重复提醒。沉淀内容记录证据、适用边界、证伪条件和关联链接；遇到错误先保存失败条件与修复证据，再标注旧记忆状态。定期运行 `verify` 并重建索引。向量检索可作为后续可选召回旁路，但不得替代关键词检索、来源可追溯性或 Markdown 事实源。

## 跨平台初始化

此工具随 skill 一起发布，无需安装依赖或启动 Obsidian。Agent 从已加载的 `SKILL.md` 文件路径取得同目录下的 `universe_memory.py`，并将用户 vault 的 `宇宙/记忆` 路径传给 `--memory-dir`：

```bash
python3 "$SKILL_DIR/universe_memory.py" --memory-dir "/path/to/Obsidian/宇宙/记忆" init
```

`SKILL_DIR` 是 Agent 根据已加载 skill 文件路径解析出的目录，不要求用户自行配置；执行检索、重建或校验时沿用已初始化的 `--memory-dir`。Windows 使用 `py -3` 替代 `python3`，路径可用引号包裹；macOS/Linux 使用 `python3`。`init` 探测 FTS5、创建 `.memory` 缓存目录并记录 vault 路径到 `config.json`，不改写笔记。原有目录、文件名和 frontmatter 均可保留。默认记忆路径取 `UNIVERSE_MEMORY_DIR`，否则为用户目录下 `Obsidian/宇宙/记忆`。

## 环境要求

- **Obsidian 版本**: 1.12.4+ (已验证：CLI 支持自动创建文件夹)
- **前置条件**: Obsidian 应用必须正在运行
- **CLI 路径**: Linux 下通常为 `home\kurz\.local\bin`
- **目标 Vault**: `Obsidian` (位于 `/home/kurz/Obsidian`)
- **记忆目录**: `宇宙/记忆/`

## 核心原则：系统思维目录维护

**重要**：在保存任何记忆之前，必须先读取已有的目录结构，理解系统的整体架构，然后按照系统思维选择最合适的位置保存记忆。

### 写入前必读目录结构

每次保存记忆前，执行以下步骤：

1. **快速预览全局结构**：使用 `folders` 命令快速查看所有目录
2. **读取相关子目录**：深入理解特定领域的结构
3. **读取记忆目录**：了解已有记忆的分类和分布
4. **选择最佳位置**：根据系统一致性原则选择保存位置

```bash
# 步骤1：快速预览全局目录结构（推荐）
obsidian vault=Obsidian folders

# 步骤2：读取相关子目录（如技术相关）
list_files path="/home/kurz/Obsidian/宇宙/06-文明" recursive=true

# 步骤3：读取记忆目录
list_files path="/home/kurz/Obsidian/宇宙/记忆" recursive=true

# 步骤4：根据理解选择最佳位置保存
```

**快速预览技巧**：`folders` 命令可以一次性列出 vault 中所有文件夹，比逐个读取目录更高效。

### 系统一致性原则

- **遵循已有结构**：不随意创建新目录，优先使用已有分类
- **保持语义一致**：记忆内容应与目录主题匹配
- **建立有效链接**：关联到宇宙知识库的相关概念节点
- **避免冗余**：检查是否已有类似记忆，有则更新而非新建

## 目录结构

```
宇宙/
├── 01-元基础/          # 方法论、认识论、逻辑学
├── 02-物理实在/        # 物理学、天文学
├── 03-化学/            # 化学知识
├── 04-生命/            # 生物学、医学
├── 05-意识与认知/      # 认知科学、心理学
├── 06-文明/            # 技术、社会、文化、历史
├── 07-复杂性与涌现/    # 复杂系统、网络科学
├── 08-闭环与未来/      # 未来学、预测
└── 记忆/               # Agent 记忆存储
    ├── 记忆索引.md
    ├── 方法论记忆/     # 方法论经验
    ├── 技术记忆/       # 技术经验
    ├── 项目记忆/       # 项目经验
    └── 错误记忆/       # 否证库
```

## Linux 调用方式

在 Linux 系统上，直接使用 `obsidian` 命令：

```bash
# 正确的调用方式
obsidian vault=Obsidian <command> [options]
```

**⚠️ CLI 挂起缺陷（2026-09-28 实测）**：obsidian CLI 读类命令（`folders` 等）在
**打印完结果后进程不退出**，无保护时永久挂起。铁律：

1. **必须 `timeout` 包装**：`timeout 10 obsidian vault=Obsidian folders`。
   exit 124 只代表 CLI 不退出，**stdout 输出仍然有效**。
2. **读目录/文件一律走文件系统**（vault 是纯文件夹）：
   `ls /home/kurz/Obsidian/宇宙/记忆/`、`list_files`、`read_file`，不用 CLI。
3. **写记忆一律 `write_to_file` 直写 .md**（见下文"写入方式优先级"），
   CLI 仅在需要应用侧动作（插件重载/URI 跳转）时用且必须 timeout。

# 使用Obsidian markdown skill写记忆

## 触发条件

### 写记忆触发（自动）

- 完成非平凡任务后（解决问题、发现新知识、修正错误）
- 用户明确要求"记住这个"、"保存经验"
- 发现推理错误并修正后
- 成功的架构决策或设计模式
- 遇到并解决了新的问题类型
- 验证了某个假设或原理

### 读记忆触发（自动）

- 任务开始时，检索相关领域知识
- 遇到错误时，检索历史解决方案 and 否证库
- 设计决策前，检索过往模式和反思
- 恢复中断任务时，检索进度和待办
- 发表高置信度声明前，验证是否有矛盾证据

## 写记忆操作

### 写入流程（强制执行）

1. **读取目录结构** - 使用 list_files 了解系统架构
2. **确定记忆类型** - 方法论/技术/项目/错误
3. **选择目标目录** - 根据类型和系统一致性选择位置
4. **检查已有记忆** - 搜索是否已有类似内容
5. **提取原理** - 从具体经验中抽象出可迁移的规律
6. **评估置信度** - 基于证据强度和历史验证
7. **记录证伪条件** - 明确什么情况会推翻这条记忆
8. **建立双链** - 连接到相关概念节点
9. **写入笔记** - **首选方式：使用 `write_to_file` 直接在 Obsidian 库路径下创建/编辑 Markdown 文件**。如果无法直接访问路径，再使用 Obsidian CLI。

### 写入方式优先级

1. **直接文件操作 (推荐)**: 使用 `write_to_file` 写入 `/home/kurz/Obsidian/宇宙/记忆/...`
2. **CLI 操作 (备选)**: 使用 `obsidian vault=Obsidian create ...`

### 目录选择规则

| 记忆类型   | 目标目录                | 示例                   |
| ---------- | ----------------------- | ---------------------- |
| 方法论经验 | `宇宙/记忆/方法论记忆/` | 问题解决策略、决策方法 |
| 技术经验   | `宇宙/记忆/技术记忆/`   | 编程技巧、工具使用     |
| 项目经验   | `宇宙/记忆/项目记忆/`   | 项目配置、架构决策     |
| 错误/否证  | `宇宙/记忆/错误记忆/`   | 已证伪的假设、错误方案 |

**高级选择**：如果记忆与宇宙知识库的某个特定领域强相关，可以考虑直接保存在该领域目录下（如 `宇宙/06-文明/技术/`），但需确保与该目录的现有内容保持一致。

### 命令格式（已验证可用）

````bash
# 创建笔记（自动创建不存在的文件夹）
obsidian vault=Obsidian create path="宇宙/记忆/技术记忆/YYYY-MM-DD-主题.md" content="---
title: 主题
created: YYYY-MM-DD
confidence: 0.XX
falsifiable: 证伪条件
---

# 内容"

# 追加到现有笔记
obsidian vault=Obsidian append path="宇宙/记忆/技术记忆/特定主题.md" content="

## 新增内容"


### 记忆模板

```markdown
---
aliases: [记忆别名]
tags: [记忆, 领域标签, 置信度-高/中/低]
created: YYYY-MM-DD
confidence: 0.XX
falsifiable: 什么观测能推翻这条记忆
---

# 主题

## 原理陈述
[一句可检验的陈述]

## 证据
- 支持证据：...
- 反对证据：...

## 推导来源
- 从哪些公理/观测推导

## 关联节点
- [[宇宙/相关概念节点]]
- [[宇宙/另一节点]]

## 应用场景
- 何时使用这条记忆

## 修订历史
- YYYY-MM-DD: 初始版本 (置信度: 0.XX)
````

## 读记忆操作

### 原则

1. **先搜索，再行动** - 任何任务开始前先检索相关记忆
2. **多关键词检索** - 使用同义词和相关概念扩大搜索范围
3. **检查置信度** - 优先使用高置信度记忆
4. **注意否证库** - 避免重复已证伪的错误

### 命令格式

```bash
# 搜索记忆（使用 query 参数）
obsidian vault=Obsidian search query="关键词" limit=10

# 带上下文的搜索
obsidian vault=Obsidian search:context query="关键词"

# 读取特定记忆（使用 file 参数，类似 wikilink 解析）
obsidian vault=Obsidian read file="宇宙/记忆/技术记忆/特定主题"

# 使用精确路径读取
obsidian vault=Obsidian read path="宇宙/记忆/技术记忆/特定主题.md"

# 获取反向链接（哪些节点引用了这条记忆）
obsidian vault=Obsidian backlinks file="宇宙/记忆/技术记忆/特定主题"
```

### 读取流程

1. **构建查询** - 使用多个相关关键词
2. **执行搜索** - 在记忆目录中搜索
3. **评估结果** - 检查置信度和时效性
4. **检查否证库** - 确保没有被证伪
5. **应用记忆** - 将相关记忆纳入当前任务上下文

## 记忆分类

### 按置信度

- 🔴 **公理性记忆** (p ≈ 1.0) - 不证自明的真理
- 🟠 **高置信度记忆** (p > 0.9) - 多次验证的原理
- 🟡 **工作记忆** (0.7-0.9) - 有用但可能有边界情况
- 🟢 **假说性记忆** (0.4-0.7) - 合理但待验证
- 🔵 **探索性记忆** (< 0.4) - 记录待探索的想法
- ⚫ **否证库** (已证伪) - 记录错误及其原因

### 按领域（对应宇宙目录）

- 方法论记忆 → `宇宙/记忆/方法论记忆/`
- 技术记忆 → `宇宙/记忆/技术记忆/`
- 项目记忆 → `宇宙/记忆/项目记忆/`
- 错误记忆 → `宇宙/记忆/错误记忆/`

## 记忆维护

### 定期审核

```bash
# 搜索所有记忆文件
obsidian vault=Obsidian search query="记忆" limit=100

# 查看特定记忆的反向链接
obsidian vault=Obsidian backlinks file="宇宙/记忆/技术记忆/主题"

# 查看标签统计
obsidian vault=Obsidian tags counts
```

### 更新流程

1. 新证据出现时更新置信度
2. 发现边界条件时补充证伪条件
3. 发现新关联时添加双链
4. 被证伪时移动到错误记忆目录

## 与 kilo 记忆的协同

- **kilo 记忆**：跨会话的任务反思和经验存储
- **宇宙记忆**：结构化的知识库记忆，支持双链和检索

两者互补：

- kilo 记忆用于快速检索任务级经验
- 宇宙记忆用于深度知识积累和概念关联

## 示例

### 完整写入流程示例

````
// 步骤1：读取宇宙顶层目录
list_files path="/home/kurz/Obsidian/宇宙" recursive=false
// 结果：01-元基础/, 02-物理实在/, ..., 记忆/

// 步骤2：读取记忆目录
list_files path="/home/kurz/Obsidian/宇宙/记忆" recursive=true
// 结果：方法论记忆/, 技术记忆/, 项目记忆/, 错误记忆/

// 步骤3：搜索是否已有类似记忆
obsidian vault=Obsidian search query="Python 异步" limit=10

// 步骤4：确定位置并写入

### 读取示例
```bash
# 搜索Python相关记忆
obsidian vault=Obsidian search query="Python 异步" limit=10

# 带上下文搜索
obsidian vault=Obsidian search:context query="Python 异步"

# 读取特定记忆
obsidian vault=Obsidian read file="宇宙/记忆/技术记忆/2026-03-25-Python异步最佳实践"
````

## 文件定位

许多命令接受 `file` 或 `path` 参数：

- `file=<name>` — 类似 wikilink 的名称解析（无需路径或扩展名）
- `path=<path>` — 从 vault 根目录的精确路径，如 `folder/note.md`

## 注意事项

1. **写入前必读目录** - 每次保存记忆前必须先读取目录结构
2. **严格审核保真** - 写入前验证记忆的准确性和来源
3. **避免冗余** - 检查是否已有类似记忆，有则更新而非新建
4. **保持结构** - 遵循宇宙知识库的层级结构
5. **及时更新** - 发现新证据时及时更新置信度
6. **记录失败** - 错误和失败也是高价值记忆
7. **选择正确目录** - 根据记忆类型和系统一致性选择合适的子目录
