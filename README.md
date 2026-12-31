<p align="center">
  <img src="https://cdn.jsdelivr.net/gh/kurzcraft/DeepTask@main/assets/deeptask-logo-v2.png" alt="Deeptask compass logo" width="512" />
</p>

<h1 align="center">Deeptask</h1>

<p align="center">
  <strong>简体中文</strong> · <a href="./README_EN.md">English</a>
</p>

<p align="center">
  <strong>把跨月、跨会话、持续变化的软件任务真正做完。</strong><br />
  RSI 递归自我进化：无人干预时在本机硬件容量内不间断运行；随时补充意见不中断。
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask"><img src="https://img.shields.io/badge/GitHub-访问%20DeepTask%20源码仓库-181717?style=for-the-badge&logo=github&logoColor=white" alt="访问 Deeptask GitHub 源码仓库" /></a>
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask/stargazers"><img src="https://img.shields.io/github/stars/kurzcraft/DeepTask?style=flat-square&logo=github&label=Star" alt="GitHub Stars" /></a>
  <a href="https://github.com/kurzcraft/DeepTask/releases/latest"><img src="https://img.shields.io/github/v/release/kurzcraft/DeepTask?style=flat-square&label=Latest%20Release" alt="Latest GitHub Release" /></a>
  <a href="https://github.com/kurzcraft/DeepTask/issues"><img src="https://img.shields.io/github/issues/kurzcraft/DeepTask?style=flat-square&logo=github&label=Issues" alt="GitHub Issues" /></a>
</p>

<p align="center">
  <a href="https://github.com/kurzcraft/DeepTask/releases/latest"><strong>下载 Deeptask 9.6.1</strong></a>
  ·
  <a href="#三分钟开始">快速开始</a>
  ·
  <a href="./docs/deeptask/guides/USER_GUIDE.md"><strong>文档</strong></a>
  ·
  <a href="#为什么适合长程任务">核心能力</a>
  ·
  <a href="#架构与可信度">架构</a>
</p>

> **Deeptask 9.6.1** 回形针 `@` 菜单新增「截屏并添加到对话」：框选屏幕区域、可选填写评论，截图与评论一并进入当前输入框。证伪：回形针列表没有截屏项；截屏后图片未进入附件；填写的评论覆盖了已有输入。
>
> **Deeptask 9.6.0** 左栏文件夹列表之上常驻「后台命令」标题，即使当前没有行。列表只显示不再卡住推理的 `execute_command`（`backgrounded`）；仍在等待、卡住模型的命令不进左栏，切回该对话仍恢复 Run/Kill/Continue。每条带结束进程按钮，按该对话 `taskId` 杀壳，不误杀焦点聊天。`self_wake.py start` 这类立刻 fork 退出的守护：父进程 `exited` 后若解析到仍活的 `pid=`，左栏仍可杀该 pid。硬 `timeout` 中止才移除。`activeCommands` 写入 webview 状态，安装后标题不再缺失。强制继续只在本对话命令等待时出现；命令退出或下一轮 API 开始后，残留的「强制继续」文案不再把按钮留住。暂停/取消续跑不再把上一条用户提示词当新回合发出，只有编辑重发才保留该前缀。证伪：无后台进程时标题消失；卡住推理的等待命令出现在左栏；fork 退出后左栏丢掉仍在跑的守护；杀进程打到当前对话；命令结束后强制继续仍一直显示；点暂停后续跑又插入上一条用户消息。
>
> **Deeptask 9.5.9** 续聊或重试后仍在跑的对话，左轨不再因过期 `completedAt` 显示空闲图标。任务结束后仍停在刚结束的对话，不跳到空起始页。命令结束后集成终端滚回底部提示符，并把 `LOG=` / `EXIT=` 尾部回给模型，不必再读日志文件。最新已完成命令保留绿/红状态圆点，不再因它是最后一行而停在转圈。超长命令结果压缩后仍保留 `LOG=` / `EXIT=` 尾，不再只剩 webpack 开头。证伪：运行中对话左轨仍是空闲图标；已完成子代理因残留 occupancy 又转圈；任务结束后界面变成空起始页；命令结束后终端停在开头；模型看不到 `EXIT=`；最新命令结束后没有颜色圆点；超长命令结果仍只见开头。
>
> **Deeptask 9.5.8** 对话中或 API 重试中切换提供商只换当前会话，不再把上一档的密钥/模型写进目标配置名。同提供商的两路对话可各持不同模型。新会话二次点击会重推空快照，界面不再停在上一对话。暂停/取消不再把输入框里的上一条用户消息当新回合发出。证伪：切到 B 档后 B 的密钥变成 A；同档两路对话模型被最后一次切换同步；新会话仍显示上一对话正文；点暂停后聊天里多出一条旧用户消息。
>
> **Deeptask 9.5.6** 左栏 ParallelRail 新增可展开 `html` 夹，列出工作区每个 `*.html` 文件名；点击用 Simple Browser 或编辑区 webview 打开。独立 Explorer TreeView 贡献点已去掉。取消不再把上一轮 `user_feedback` 重说成新气泡。切对话第一次点左轨立刻画出转录。左栏跳转条用全量绝对下标，分页窗口不再把最近若干条挤没。命令结束后残留 `terminalProcess` 不再把下一句打字当终端输入。绑定 EXTRA/task 全部完成后发真结案，不再因用过工作工具而软完成。取消的并行子代理在左轨和会话面板显示 Resume；Resume 切到该对话并把会话标回 running。聊天按钮跟宿主循环：请求进行中显示取消；执行时继续只出现在本对话未继续的活命令上，后续 `api_req_started` 会藏掉，其它主按钮不叠到别的对话。停稳后才显示 Resume/Terminate。成功请求进行中锁定提供商框；`api_req_failed`、重试延迟、限流等待或连接错误时解锁，不必等无限重试。左轨按对话 ID 显示运行中转圈，即使还没有 `sessionId`。父代理阻塞在 `dispatch_subagents` 时用黄色等待脉冲（`data-waiting`），不与子代理蓝色执行转圈（`data-running`）共用；等待会从执行集合剔除，即使父会话仍标 running。主工作区行保留 fork，并常驻清空清单（清非主），无垃圾桶；非主行仍 hover 垃圾桶。暂停/取消后第一句打字会重建成真正续聊。内置 `universe-memory`：发现路径直接读 VSIX `defaults/skills`，用户目录没有副本仍可见；用户/项目副本可覆盖。系统提示词注入 `UNIVERSE MEMORY`。设置页内置技能不可删。证伪：等待中的父代理仍 `data-running=true` 或与子代理共用 `parallel-conversation-running`；主工作区仍显示垃圾桶，或清空清单仍 `opacity-0`/`group-hover`；删掉用户副本后面板/提示词里没有该 skill；用户副本盖不住 bundled；设置页仍给内置 skill 删除按钮。
>
> **9.5.3** Gemini 4 等非官方 harness 模型有时把上一轮工具结果抄进聊天 `text`，而不是发下一次 native 工具调用。宿主从不格式化 `Tool result for <name>`，那是模型自己写的。聊天窗口和 15s 压缩兜底现在丢掉泄漏 dump（`[Tool result for write_to_file]: {...}`、`[Tool result:]`、`[Tool Use:]`、` ```tool_call `），不再把 JSON 画给用户，也不把它们提升成 continuity anchor。旧正则 `/^\[Tool [^\]]+:/` 在第一个 `]` 就停，所以 `[Tool result for write_to_file]: {...}` 曾变成下一轮指令。压缩增长判定对照真实上一轮请求量：`prevContextTokens` 是上次 provider usage，重建后的 tiktoken 计数可能远小于它，所以 `nextEstimate >= previousEstimate` 会把真实缩小误判为增长并跳过（现场 2026-12-16：255150 → 160601）。现在用 `max(previousEstimate, prevContextTokens)` 作增长基线，仅当下一轮请求不小于该基线时才跳过，再把 `newContextTokens` 缩放到同一分母。证伪：160601 仍对 255150 的 provider 基线跳过压缩；泄漏的 `[Tool result for write_to_file]: {...}` 仍出现在聊天；15s 压缩仍把该 dump 写进 Continuity anchor；keep-tail 的 tiktoken 估计超过 provider 基线时仍跳过压缩。
>
> **9.5.2** 设置页与聊天页自动批准开关立即持久化、两边同步，点击不再卡住。新增自动批准项「强制持续」（默认开）：开启时任意 EXTRA/task 未完成就拒绝结案；关闭时只拦本对话自己的根清单和 light 文件，sibling 文件不拦。子完成不等于父完成。同对话归档后新需求仍用当前 host task-id 当新文件标记。提示词禁止降标、阶段性放宽、偷懒结案。思考过程默认展开。取消当前对话不会把上一轮用户消息注入 sibling 窗口 cwd。恢复始终清掉本实例继承的 abort；取消期间 restore 失败只把 continuation 重新停在被取消的 taskId，不再 `createTask` 绑到本窗口。灰屏/死文档回收跳过 30s heap cooldown，立刻丢掉 V8 arena，不再反复闪烁后仍空白。证伪：设置页点 Write 聊天页仍旧；强制持续默认关或两边没有该项；开启时 sibling 未完成仍能结案；关闭时仍扫描全部 EXTRA/task；子项 `[x]` 后父清单仍能完成；归档后新需求另造 instance ID；思考过程默认折叠；Scientist 取消后 RSI 仍收到同一句用户消息；灰屏后 30s 内面板仍空白不释放。
>
> **9.5.1** 点左轨用户消息刻度会停在该条，不再被 Virtuoso 过期/短列表的 `atBottom=true` 清 pin 拉回最新行。跳转后点下箭头会恢复 live tail 页并滚到对话真正末尾，不只滚当前聚焦窗。滚轮或点到底按钮才解除跟随。切对话不再把上一段 dispatch 等待的强制继续带到目标对话。二次切入不会被同 PID 残留 live 快照或 history restore 误标 running 挡住。首次切入历史对话立刻画出转录，不再空白等到第二次点击。暂停/取消不再把仍绑定的对话刷空，下一句仍是 `askResponse` 不是 `newTask`。证伪：点刻度仍立刻弹到最新行；跳转后下箭头仍停在历史页；解除 pin 后到底仍不恢复跟随；第一次切到写入对话仍显示强制继续；第二次点击仍报占用；第一次点历史对话仍空白；暂停后正文空且下一句变成新任务。
>
> **9.5.0** API 传输中断、首包失败、流中切断、空助手输出一律自动无限重试。只有明确取消/替换才停。不再用 `api_req_failed` 当主恢复路径，灰叉不是死停。循环已经停在取消或延迟 API 行时，Resume/Continue 才作兜底。证伪：传输 abort 仍只出灰叉不重试；倒计时仍抢走 Resume；已停的取消 `api_req_started` 仍只能打字没有 Continue。
>
> **9.4.9** 折叠任务头仍显示 native 待办。9.4.8 把 `TodoListDisplay` 绑在展开态，绑定 EXTRA/task 后清单会消失，直到点开首提示词。折叠仍只留一行首提示词加 9.4.0 彩色时间线条和紧凑上下文条；展开仍用 `max-h-48 overflow-y-auto` 包住全文。子代理完成后不自动 merge。父代理审查结果后再 `workspace_merge`；可选 `paths` 只合选定文件/目录，其余留在 worktree。空 `paths` 拒绝。`paths:null` 或省略 `paths` 是全量 merge，不是过滤器，也不是跳过残留文件的办法；只合部分文件时 `paths` 必须是非空数组，例如 `["src/keep.ts"]`。口头说「只合 keep-y」却传 `paths:null` 仍会把 leftover 合进父仓。`paths` 与 `delete_after` 互斥。撤销仍用 `workspace_merge undo:true`。`delete_after` 先写 `lastMerge*` 再删 worktree；若 folder watcher 抢跑 `prune`，`mark` 会把 tombstone 写回。空 `attempt_completion` 仍回传非空兜底。证伪：绑定清单仍要展开头栏才出现；折叠后仍铺开大段文字；完成仍自动 merge；`paths:["src/keep.ts"]` 仍把未列出文件写进父仓；空 `paths` 静默全量 merge；「只合 keep-y」配 `paths:null` 仍合 leftover；`paths` 加 `delete_after` 成功；undo 撤不掉上次 merge；`delete_after` 后再 undo 报 Unknown workspace 或无记录。
>
> **9.4.8** 任务头折叠后只留一行首提示词加 9.4.0 彩色时间线条和紧凑上下文条，todos 收进展开态，不再挡住聊天。切到普通运行中对话不再误出强制继续（仅 `dispatch_subagents` 等待才显示）。每个子代理一律新建隔离 git 工作树（`needs_workspace`/`workspace` 忽略）；完成后自动 merge 回父仓库，父可用 `workspace_merge undo:true` 撤销；空 `attempt_completion` 仍回传非空兜底。证伪：折叠后仍铺开大段文字；折叠后没有时间线条或上下文条；切到已回答的 writeToFile/command 仍出强制继续；只读子代理仍写进父 cwd；完成不 merge；空 completion 父收不到结果。
>
> **9.4.7** 久跑 abort/recycle 不再把已绑定对话刷成空开始页。内存转录为空时宿主从 `ui_messages.json` 尾页回填；故意空开的 sibling 仍发空转录。尾页没有 `say:"task"` 时仍用独立 `taskMessage` 保住原提示词，下一句继续该对话而不是 `newTask`。同对话回收只换 `instanceId` 时保留 resident 尾页，不把正文清空；别的对话 leftover `taskMessage` 不得当头行，当前对话标题可以保留。未保存的 `EXTRA/task` 缓冲改动会立刻投影到 native 待办。证伪：已保存对话 abort/recycle 后仍落到开始页；256+ 行 uni-research 尾页仍当空开；回收后正文空且头行串成别的对话；手改清单要等落盘才同步。
>
> **9.4.6** 聊天主体是 head+tail，不是 4.8 万行连续列表。第 0 行保住任务身份，ChatView 不会落到空开始页。最新 64 行 8k 截断；省略的 api_req/condense 变成隐藏 metric stub。左轨点到投影外的刻度会请求 focus 窗口；流式 `messageUpdated` 不再把 resident 数组撑回去。存储与模型 I/O 仍是全文。证伪：长 wait-command 仍水合 4.8 万行；空 `messages` 不是开始页；点缺失刻度不请求窗口。
>
> **9.4.5** 可见面板到 90% MemoryWarningBanner 立刻硬回收文档。9.4.3 把 ≥80% 都停到隐藏才 rewrite，就地压缩让活聊天爬过横幅再灰屏。80–89% 仍停到隐藏，活聊天不闪。回收只作废宿主 cursor 并立刻丢掉 `webview.html`，不往濒死/灰文档 force-post；下次 `webviewDidLaunch` 从 compact 尾重水合。死文档仍立刻 rewrite。used-heap ≥512MB 且百分比低于 80 仍就地压缩。存储与模型 I/O 仍是全文。证伪：可见 90% 仍只停隐藏；80% 仍在可见时 rewrite；回收往濒死文档发快照；launch 重水合全量 transcript。
>
> **9.4.4** 压缩不再把历史用户提示词回注成 `Newest user instruction`。EXTRA/task 清单才是剩余需求：已完成 `[x]` 行是事实，不是活目标。Host 快照只继承 continuity anchor 与未完成清单行。用户提示词与 reasoning 在显示层保持全文。同配置切对话不再把 abort 报成 5xx。显式刷新保留输入草稿与 boot 语言。系统提示词与活工具一致。
>
> **9.4.3** 渲染器堆占用 ≥80%（`totalJSHeapSize / jsHeapSizeLimit`，与 90% 横幅同一 floor）时硬回收文档，丢掉 `retainContextWhenHidden` 一直留着的 V8 堆。9.4.2 就地压缩缩不了 arena，横幅清不掉。used-heap ≥512MB 且百分比仍低于 80 才就地压缩。死文档（空 `#root`、丢 `#root`）仍重写 `webview.html`。`freeze` / 启动卸载种类不回收。子进程回退的 echo pty 在 `open()` 前缓冲再 flush，并 `show(true)`，降堆不必黑屏。存储与模型 I/O 仍是全文。证伪：≥80% 仍只就地压缩；低百分比 512MB 仍闪面板；后台 freeze 仍硬回收；回退终端仍空白。
>
> **9.4.2** 长跑堆压不再闪白：只有真正死掉的文档才重写 `webview.html`。JS 堆 ≥512MB 改为就地压缩（`compactRenderer`）。Page Lifecycle `freeze` 既不硬回收也不压缩。
>
> **9.4.1** 灰屏时就地回收渲染文档：空白、丢 `#root`、freeze、或 JS 堆 ≥512MB 时重写 `webview.html`，丢掉 `retainContextWhenHidden` 一直留着的 V8 堆；下次 `webviewDidLaunch` 从 compact 快照重水合。从其他对话切到无名子代理时，不再带上刚离开那份全局提供商或模式默认。任务结束后仍保留终端归属。
>
> **9.4.0** 环境详情不再把空闲 stacked sibling 标成 Parallel Live Tasks；自唤醒用 `deeptask.selectConversation` / `vscode://deeptask.deeptask/selectConversation?id=` 按对话 ID 切左轨。聊天/历史/任务头展示完整用户提示词并带复制按钮；强制继续只作用于当前等待的对话；派并行子代理不再开空对话。内置 `deeptask-self-wake` 与 `deeptask-history-view`。系统提示词注入 `HISTORY CONVERSATION LOOKUP` 与 `CONTEXT POISONING PREVENTION`。
>
> **9.3.9** native 待办绑定 `EXTRA/task` Markdown（`bind_task_progress`），聊天显示「已绑定」而非「已更新」；light 文件改写后 native 回退已绑定路径刷新。折叠 command/MCP 后再投影：折叠后的 command 停在 8k 尾 / 历史 120 字。
>
> **9.3.6** 历史命令默认折叠：只有当前最后一条命令自动展开，历史行用 `txt` 跳过 Shiki；diff 高亮走同一 skip 门。聊天主体是一条连续完整历史的 Virtuoso 列表，不再用 64 行滑窗换页。**9.3.5** 把 host→webview 转录压成 compact 形状，禁止把超大 JSON 在第 3000 字符处切开。**9.3.4** 在 postState 前墓碑化历史行。

> 此前版本摘要：9.3.2 子代理转录有界化；9.3.0 强制 evolve slug 与显示名同号并规定任务清单拆分；长会话灰屏按实测持有链修。详细条目见 [CHANGELOG](./CHANGELOG.md)。

## 你可以怎样使用 Deeptask

| 使用场景                             | Deeptask 提供的体验                                                            |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| 放手完成一个有测试的工程任务         | 开启 YOLO 全托管模式，Agent 连续读写、执行、验证，减少重复确认                 |
| 审慎修改陌生或生产代码               | 关闭 YOLO，在工具、命令和最终完成节点逐步批准或拒绝                            |
| 同时运行多个服务器、监听器或训练任务 | 每个长任务留在集成终端列表，实时查看输出，随时单独手动终止                     |
| Agent 执行中又发现新要求             | 直接继续发送修改意见，最新反馈会成为新的工作焦点，而非等待旧任务结束           |
| 需要中途换模型、换提供商或换配置     | Agent 可自动切换模式、提供商配置与模型，并在连通与上下文容量通过后原子落盘     |
| 对话过长或需要隔天继续               | 自动压缩上下文，并用 `EXTRA/task/`、脚本和耐久日志恢复真实进度                 |
| 关窗、崩溃或任意事件后无人值守接续   | 对话里让 Agent 复制 `deeptask-self-wake` 做成 skill，挂守护或关掉服务          |
| 对话过长要自动新开 sibling 接续      | Agent 用内置 `deeptask-new-conversation` 点左轨文件夹开 sibling，当前对话不停  |
| 新对话要接上一次任务的真实状态       | Agent 用内置 `deeptask-history-view` 有界下载并读取前置任务历史，不灌整份 JSON |
| 使用自建、代理或本地模型服务         | 通过 OpenAI Compatible 填写 endpoint、模型与 API Key，并检测或覆盖上下文窗口   |

## 为什么适合长程任务

### 后台任务可见，也始终可控

命令真实运行在 VS Code / VSCodium 集成终端中。开发服务器、测试监听、构建、训练等多个长时服务可以并行保留在终端列表：你能看到实时输出和原始命令，也能对某一个终端使用停止、垃圾桶或 `Ctrl+C`，无需把控制权完全交给 Agent。

Deeptask 默认只保留最近 3 个**已完成**终端；正在运行的任务不计入限制，也不会被清理。命令完成、Shell 退出和兜底终态都会触发收敛检查，避免终端数量因事件竞态持续超出设置。

[查看后台终端与长命令教程](./docs/deeptask/guides/USER_GUIDE.md#5-驾驭长时间任务)

### 左栏 html 夹：在插件内打开自建可视化软件资产

每个工作区文件夹展开后，与工作区同级有一个可展开的 `html` 夹。该文件夹里的 `*.html` 按文件名列出；点击后在编辑区用 Simple Browser（或回退 webview）打开。把状态控制面板、仪表盘、自唤醒开关等自建可视化软件资产放进工作区即可，不必离开 Deeptask 去外部浏览器。

### 零人工托管与逐步审查可以随任务切换

- **完全托管：** 开启 YOLO Mode，在明确权限和验收条件后让 Agent 连续推进。
- **人机协作：** 关闭 YOLO，按工具或命令配置自动批准范围，在关键步骤亲自批准、拒绝或修正。
- **可渐进放权：** 从只读开始，逐步开放编辑、命令白名单和最终交付，不必在全自动与全手动之间二选一。

[查看权限与工作模式教程](./docs/deeptask/guides/USER_GUIDE.md#4-选择控制方式)

### Agent 可自动切换模式、提供商与模型

Deeptask 支持 Agent 在任务中直接切换 Agent 模式、提供商配置和模型，而不是只停留在左下角手动选择：

- **动态配置枚举：** 每次工具调用前读取最新已保存配置列表，新建或重命名配置无需重启即可被 Agent 选中。
- **同配置换模型 / 跨配置换提供商：** 可只换模型，也可整配置切换到 DeepSeek、OpenAI Compatible、Nvidia 等已保存档案。
- **原子预检：** 仅当目标 API 连通，且当前上下文未超过目标模型容量时才落盘并激活；失败时保持原配置不变。
- **独立自动批准：** 提供“模型/配置切换”专用自动批准开关，默认开启，也可随时关闭后手动确认。

### Agent 版 Minecraft：自己搭积木的可构建性

Deeptask 9.2.0 之后，**Agent 能自己创建新模式、自己改写提示词、自己调配子代理，并用文件化命令衔接一切**——能力范围与自由度远超“预设好用的工具”：

- **模型自改模式：** 通过 `manage_mode` 工具，Agent 在任务中按需 create 全新模式（角色定义、何时使用、工具组、图标一应俱全），或 copy 现有模式为 `xxx-1`/`xxx-2` 副本后修改，改完立即切换、当前会话实时生效。提示词不再是一成不变的出厂设置，而是随实践进化的活配置。
- **模型自管提供商与模型：** Agent 可直接切换 provider profile 与模型（连通与上下文容量原子预检），多模型分工——推理重的子任务交给强模型，常规执行交给便宜模型——由 Agent 在运行时自行编排。
- **与子代理功能组合调配：** 主 Agent 通过 parallel 子代理并行派发独立子任务，每个子代理可指定不同模式、不同提供商、不同模型；父代理汇总结果后继续。等于在提示词层面定义“模型主动推理时机”与“不同子代理协作的模型优势分工”。
- **进化留痕：** evolve 模式的自我修改写入 `~/.deeptask/PROMPT_EVOLUTION_LOG.md`（原理与依据），fork 谱系写入 `~/.deeptask/MACHINE_LINEAGE.md`（时间/来源/用途），进化历史可审计、可回滚。

理论上，除了“模型通过命令做不了的自身对话处理”（如工作区迁移与上下文压缩），其余一切都交给模型的命令执行、文件读写与 Git 工作区——模型甚至能改写 `~/.deeptask/` 配置目录本身。**这就是 Agent 界的 Minecraft：不是给你固定玩法，而是给你方块，让你自己搭。**

### RSI：无人干预时在硬件容量内不间断递归自我进化

Deeptask 的产品目标不是“多聊几轮”，而是 **RSI（Recursive Self-Improvement）基础设施**：Agent 在本机硬件容量内持续改代码、改提示词、改模式、跑验证，关窗或崩溃后仍能接上同一条工作流。压缩把开场请求收成 `Background context only`，活目标只留 host 任务状态与未完成 `EXTRA/task` 清单；取消当前对话不把上一轮注入 sibling cwd；可见面板到 90% 立刻硬回收文档，灰屏/死文档跳过 30s cooldown 真正释放 V8 arena，重水合只带 head+tail，不把 4.8 万行连续列表灌回渲染器。存储与模型 I/O 仍是全文。证伪：关窗后必须人手工开对话；Scientist 取消后 RSI 仍收到同一句；90% 灰屏后任务身份丢失或 30s 内仍空白；压缩把历史提示词回注成新目标。

### 任意触发都可以对话里做成 skill，并启停服务

关窗自唤醒只是默认范本，不是唯一入口。直接对 Agent 说“全部窗口关掉后再激活这条对话”“训练收敛后拉起”“每 N 分钟巡检一次”，它会复制内置 [`deeptask-self-wake`](src/defaults/skills/deeptask-self-wake/SKILL.md)，改 `--on` / `--task-id` / `--workspace` / `--message`，用 `start` 挂守护、`stop` 关掉服务。稳定路径是 `deeptask.selectConversation` 按对话 ID 切左轨，再向 `#deeptask-chat-input` 发激活词。其他事件同理：文件锁、状态文件、进程退出，都可以做成另一条 skill。

### 自动新开对话接续：点左轨文件夹开 sibling，不是切回旧聊天

对话过长或需要另开一条干净上下文时，对 Agent 说“开新对话”“点左轨文件夹”“sibling 接续”。它用内置 [`deeptask-new-conversation`](src/defaults/skills/deeptask-new-conversation/SKILL.md) 调用 `deeptask.newConversation`，载荷与点击 [`parallel-rail-folder-name`](webview-ui/src/components/chat/ParallelConversations.tsx) 相同：在该文件夹主工作区开 sibling，当前对话不停。宿主实时读左轨活文件夹（精确路径 → 唯一文件夹名 → 当前对话 folder → cwd）。这不是自唤醒：自唤醒按对话 ID 切回已有聊天；OCR 点文件夹名、点折叠箭头、复制 `deeptask-self-wake` 改 `--task-id` 都不是这条路径。新对话再用 `deeptask-history-view` 有界读前置任务。

### 跨对话接续：Agent 自己下载并读取前置任务历史

新对话不会假装记得上一场。系统提示词注入 `HISTORY CONVERSATION LOOKUP`：Agent 必须用内置 [`deeptask-history-view`](src/defaults/skills/deeptask-history-view/SKILL.md) 搜索 `taskHistory.json`、有界抽出 `ui_messages.json` 转录，读前置任务的详细状态再动手。禁止把整份会话 JSON 读进主会话。清单、脚本、耐久日志在 `EXTRA/`；历史对话在磁盘。跨会话记忆是文件协议，不是聊天窗口里的无限 token。

### 长期记忆：可追溯的宇宙知识库，不是聊天窗口里的无限 token

跨对话接续读的是上一场转录；长期记忆读的是已经验证过的原理。内置 [`universe-memory`](src/defaults/skills/universe-memory/SKILL.md) 把可复用经验写进 Obsidian vault 的 `宇宙` 笔记：Markdown 是事实源，SQLite 只是可重建的派生缓存。非平凡任务开始时检索相关记忆，结束前只保存本轮经验证的原理，跳过一次性事故日志。发现路径直接读 VSIX `defaults/skills`，不依赖 `~/.deeptask/skills` 是否已有副本；用户或项目副本可以覆盖 bundled。禁止把整份 vault 读进主会话。证伪：删掉用户副本后面板/提示词里没有该 skill；用户副本盖不住 bundled。

### 执行中持续纠偏，让任务跟随真实需求变化

任务运行时仍可发送新要求。Deeptask 会把反馈识别为扩展、修订或替换目标，保留已经真实完成的部分，并把最新指令锚定为后续工作和上下文压缩的焦点。完成后继续提出需求，也会建立新的工作轮次，而不是重复旧结论。

工具调用出现意外异常时，Deeptask 会把失败明确回传给模型、释放呈现锁并继续后续轮次；错误展示本身异常时也不会让任务悄然卡死。

这形成了工程意义上的“近无限上下文”工作流：任务可以经过多轮压缩、恢复和跨会话接续持续演进。它依赖持久状态和可验证证据，而不是宣称单次模型请求拥有无限 token。

[查看执行中修正与任务扩展教程](./docs/deeptask/guides/USER_GUIDE.md#在执行中持续修正)

### 长对话 head+tail，不靠分页换页

聊天主体是 head（第 0 行任务身份）+ 最新 64 行 tail 的 Virtuoso 列表，中间省略；空 `messages` 才是开始页。64 行滑窗换页会把人钉到错误一端，因此已拆除。内存靠有界虚拟化、历史行 120 字预览、最新 64 行 8k 截断和最多 4 张图；磁盘与模型 I/O 仍是全文。左侧用户消息轨道是轻量全历史索引（`ts` + 位置 + 截断预览）；点到投影外的刻度会请求 focus 窗口，而不是自动滑窗换页。

### EXTRA 把对话变成可恢复的工程现场

```text
EXTRA/
├── task/    任务清单、发现、决策、阻塞和验收状态
├── bash/    长命令、发布、迁移和诊断脚本
└── output/  完整日志、截图、报告、校验和与状态文件
```

长命令不会只剩一段易丢失的终端输出：脚本写入 `EXTRA/bash/`，完整 stdout/stderr 写入 `EXTRA/output/`，跨会话清单写入 `EXTRA/task/`。新会话可结合 Git 状态恢复任务，历史命令则能从终端、对话、脚本和日志多路回溯。

[查看 EXTRA 跨会话接续教程](./docs/deeptask/guides/USER_GUIDE.md#6-使用-extra-持续接续)

### 多级任务拆分文件夹系统：清单永远是轻的，进度永远是可恢复的

长任务的死敌不是难度而是**清单腐化**：一个几百行的任务文件既撑爆每次注入的上下文，又让新会话无法快速定位"现在做到哪了"。Deeptask 用一套硬约束的文件夹协议对抗它：

```text
EXTRA/task/
├── RELEASE_PIPELINE.md              ← 权威清单：唯一含 deeptask-task-id 的文件
│                                      只保留当前焦点/证伪线/子文件指针，永远 ≤30 行
├── RELEASE_PIPELINE/                ← <short-title>/ 任务目录：轻文件之家
│   ├── DAY1_BUILD.md                ←   日常进度只写在轻文件里
│   ├── DAY2_RELEASE.md              ←   轻文件禁止携带 deeptask-task-id
│   └── ...
└── finished/                        ← 归档：轻文件完成即移入，结论一句话回写权威清单
```

四条硬规则构成协议：**① 单一权威**——一个任务只有一个权威清单文件，它是唯一允许携带任务身份标记（`deeptask-task-id`）的文件；**② 硬上限拆分**——权威清单超过 30 行或 4 层嵌套即强制建 `<short-title>/` 目录，把日常进度切到轻文件（硬门禁，不是软建议）；**③ 指针回写**——轻文件完成时只把一句话结论写回权威清单指针，然后归档进 `finished/`；**④ 归档不灭失**——归档只表示"这部分做完了"，上下文压缩与恢复永不切片权威快照。

这套协议同时解决了两个工程问题：恢复会话时模型只需读一个轻量指针文件就能接续（而不是重放整个转录），上下文压缩时任务状态因为文件化而不会被摘要噪声覆盖。**清单是索引，进度是文件，恢复是读指针**——这就是跨会话长任务的文件系统化记忆。

### 广泛接入 OpenAI-compatible API

OpenAI Compatible 是开箱即用的默认入口，可连接实现 OpenAI 风格 Chat Completions 或 Responses API 的云服务、代理网关和本地推理服务。用户可填写 Base URL、API Key、模型 ID，检测服务端模型元数据，也可手动覆盖上下文和输出 token。

DeepSeek、Groq、Mistral 和 Cerebras 还提供使用当前账户凭据的模型目录刷新、账户作用域缓存隔离、手填模型与上下文覆盖。发布包不内置任何用户密钥。

[查看模型与 API 配置教程](./docs/deeptask/guides/USER_GUIDE.md#2-配置模型)

### 完成必须有证据，扩展必须重新聚焦

Deeptask 将任务视为可恢复状态机，而不是一次性回答。未完成清单、尚未执行的实际工作和缺失的验收会约束最终交付；测试、构建、安装、日志或远端资产等证据会随结果一并说明。上下文压缩采用事务式摘要，并在失败时回退到可继续执行的策略，避免失败摘要污染原历史。

## 设计理念

### 无限等待 + 条件睡眠钩子：其他主流 Agent 都没有的确定性暂停

Deeptask 保留了 Kilo Code 最精华的设计：**命令执行没有强制超时，可以无限等待**。这看似危险，实则是构建确定性工作流的基石——你可以在模式提示词里自行设置，结合计算机的条件睡眠指令（如 `sleep`、文件锁轮询、状态文件监听）构建任意钩子：等待编译完成、等待训练收敛、等待用户回来确认。其他主流 Agent 一定会超时强行继续，Kilo Code 也因误卡住自动继续而在新版放弃了无限等待；Deeptask 则通过**文件化命令**（长命令先写成脚本文件再执行，输出持久化到日志）解决了误卡住问题，同时保留无限等待。想等就等，想停就停。

### 在现有 GUI 软件成果上智能化，而不是“大模型包一切”

Deeptask 选择寄生在 VSCodium 里而不是做成独立软件，是刻意为之：VS Code 生态已有的 Git 集成、diff 手动审查、集成终端、多服务器长时命令管理、按需询问写权限——这些成熟的人机控制设施全部直接继承。大模型负责推理与编排，GUI 负责呈现与控制，两者各司其职，而不是把一切都塞进模型对话框。

### 你不能丢失你的全面控制权

全自动与全手动不是二选一：

- **小白友好：** GUI 直接对话，门槛极低，打开就能用。
- **审核员友好：** 关闭写权限后，Agent 的每一处改动都以 diff 呈现，看 diff 决定最终是否修改再保存——最终代码审核员可以直接把关，人机协同改进。
- **随时介入：** 任务运行中可继续对话纠偏、可手动管理集成终端里的后台服务器、可 git 回滚任何一步。

### 可构建性：理论上可以自己构建任何功能

除了“模型通过命令做不了的自身对话处理”（工作区迁移与上下文压缩），剩下的全部交给模型的命令执行、文件读写与 Git 工作区。模型还能改写 `~/.deeptask/` 配置目录本身——skills、workflows、rules、模式定义都是纯文件，文件化带来灵活性与记忆性。在提示词里可以定义模型主动推理的时机、不同子代理的协作方式与模型优势分工——**可玩度很高，上限由你的想象力决定。**

## 三分钟开始

1. 从 [GitHub Releases](https://github.com/kurzcraft/DeepTask/releases/latest) 下载 `deeptask-9.5.3.vsix`。
2. 安装到 VSCodium：

    ```bash
    codium --install-extension ./deeptask-9.5.3.vsix --force
    ```

    或安装到 VS Code：

    ```bash
    code --install-extension ./deeptask-9.5.3.vsix --force
    ```

3. 打开 Deeptask 设置，选择 **OpenAI Compatible**，填写 API Base URL、API Key 和模型 ID。
4. 描述目标、限制和验收条件，并选择 YOLO 全托管或逐步审批。
5. 任务运行中直接继续发送修正意见；在集成终端和 `EXTRA/` 中观察真实进度。

完整步骤见 [Deeptask 使用指南](./docs/deeptask/guides/USER_GUIDE.md)。

## 统一配置目录 `~/.deeptask/`

所有全局配置集中于一个目录，与 skills/rules/workflows 平级，一目了然：

```text
~/.deeptask/
├── skills/                # 全局技能（SKILL.md 结构）
├── rules/                 # 全局规则（AGENTS.md 等）
├── workflows/             # 全局 workflows（含 17 个内置 git 操作流程）
├── modes/                 # 模式自定义配置文件（evolve-1.md 等 fork 副本）
├── mcp_settings.json      # MCP 服务器配置
├── custom_modes.yaml      # 自定义模式定义
├── PROMPT_EVOLUTION_LOG.md # evolve 改进日志（原理、置信度、修正依据）
└── MACHINE_LINEAGE.md     # 本机模式 fork 谱系（时间/来源/用途）
```

项目级配置则位于工作区 `.deeptask/` 目录（rules-<mode>/、skills/、mcp.json）。旧版 `~/.kilocode/`、`~/.deeptask/settings/` 位置会在启动时自动逐文件迁移（不覆盖已有文件）。

## 文档

| 文档                                                          | 内容                                                     |
| ------------------------------------------------------------- | -------------------------------------------------------- |
| [完整使用指南](./docs/deeptask/guides/USER_GUIDE.md)          | 安装、API、权限、长任务、终端、EXTRA、压缩恢复与故障处理 |
| [English User Guide](./docs/deeptask/guides/USER_GUIDE_EN.md) | Complete English user documentation                      |
| [开发环境](./DEVELOPMENT.md)                                  | Monorepo 环境、构建与开发流程                            |
| [打包与发布](./docs/deeptask/guides/DEEPTASK_PACKAGING.md)    | 稳定 VSIX 构建、安装和发布流程                           |
| [版本说明](./docs/deeptask/releases/)                         | Deeptask 各版本的改进与验收摘要                          |
| [工程记录索引](./docs/deeptask/README.md)                     | 架构分析、历史进度和内部证据的目录边界                   |
| [贡献指南](./CONTRIBUTING.md)                                 | 代码贡献、测试与提交约定                                 |

## 架构与可信度

```text
VS Code / VSCodium
├── React Webview                         对话、设置、任务与 Agent Manager
├── Extension Host
│   ├── ClineProvider / Webview Handler   状态同步与消息路由
│   ├── Task Runtime                      单任务循环、反馈接续、压缩与完成门控
│   ├── Tool System                       文件、命令、MCP、浏览器等工具
│   ├── Terminal Integration              命令执行、实时输出与终端生命周期
│   └── Provider Layer                    OpenAI Compatible 与专用模型适配
└── Agent Runtime / CLI                   隔离 Agent 进程与命令行入口
```

Deeptask 尊重并继承 Kilo Code 的扩展宿主、工具系统、provider 生态和 React Webview 基础。本分支的重点不是换标，而是通过回归测试和真实发布流程强化消息直达、终端硬限制、反馈工作轮次、压缩焦点、任务验收与透明默认配置。

主要目录：

- `src/`：扩展宿主、任务运行时、provider、工具和服务。
- `webview-ui/`：React 对话、设置和 Agent Manager。
- `packages/`：共享类型、IPC、云服务和 Agent Runtime。
- `cli/`：独立命令行包。
- `docs/deeptask/`：用户指南、版本说明、架构分析与验收记录。
- `scripts/deeptask/`：Deeptask 专用打包、发布与诊断自动化。

## 开发与贡献

环境要求：Node.js 20.20.0、pnpm 10.8.1。完整说明见 [开发文档](./DEVELOPMENT.md)。

```bash
pnpm install
pnpm check-types
pnpm lint
```

聚焦测试必须在声明 Vitest 的 workspace 中运行。产品代码变更需要回归测试和 changeset；禁止提交 API Key、密码和其他敏感配置。

## 开源协议

Deeptask 使用 [Apache License 2.0](./LICENSE) 发布，并遵循 [行为准则](./CODE_OF_CONDUCT.md)。
