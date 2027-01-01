---
name: chrome-devtools-mcp-cli
description: |-
    Control Chrome with the local Chrome DevTools MCP toolkit without registering the MCP server in Kilo/OpenCode settings.
    Use this skill for browser automation, file uploads, page navigation, screenshots/snapshots, DOM inspection, console/network inspection, JavaScript evaluation, clicking, typing, login-state checks, or when the user says "chrome mcp", "DevTools MCP", "浏览器 MCP", "上传文件", "选择文件", "打开网页", "检查页面", "自动操作浏览器".
    Use proactively when a task needs a real browser. Prefer the provided browser-agent scripts; do not edit active MCP settings.
---

# Chrome DevTools MCP CLI

用本地脚本控制已开启远程调试的 Chrome，不要把 Chrome MCP 注册进当前会话的 MCP 设置。

插件首次启动会把本目录播种到 `~/.deeptask/skills/chrome-devtools-mcp-cli/`（已有用户文件不覆盖）。

## 决策表

| 你要做什么                   | 用哪条命令                                       |
| ---------------------------- | ------------------------------------------------ |
| 打开网址并在加载完成瞬间返回 | `scripts/smart_open.py`                          |
| 精确点击链接/按钮            | `scripts/page_act.py click` + `--expect-url`     |
| 填输入框                     | `scripts/page_act.py fill`                       |
| 先看页面上有什么可点         | `scripts/page_act.py observe`                    |
| 读某个已开标签页的文字       | `scripts/page_text.py --reuse`                   |
| 找某个标签页                 | CDP `/json` 或 URL 片段定位                      |
| 开真正独立 OS 窗口           | `scripts/smart_open.py --new-window`             |
| 冷启动 Chrome                | `CHROME_BIN` + `--remote-debugging-port`         |
| 上传文件到表单               | `scripts/browser-agent.mjs upload`               |
| 复杂多步 / 快照 / 截图       | `scripts/browser-agent.mjs`（必须 timeout 包装） |

弱模型铁律：

1. `browser-agent.mjs` 一律用 `timeout 60` 包装，它会挂起不退出。
2. 点击前先 `observe` 拿准确名字；`click` 报 `ambiguous-substring-match` 时读 candidates 换精确名。
3. 导航类点击必带 `--expect-url`。
4. MCP 工具参数是 `pageId`（不是 pageIndex）；`click` 用 snapshot 的 `uid`。
5. 标签页用 URL 片段定位，不用会漂移的 `tab:N`。

## 环境变量

| 变量                                      | 作用                              | 默认                                        |
| ----------------------------------------- | --------------------------------- | ------------------------------------------- |
| `CHROME_MCP_DEBUG_PORT`                   | 远程调试端口                      | `9222`                                      |
| `CHROME_MCP_PROFILE`                      | Chrome user-data-dir              | `$TMPDIR/chrome-devtools-mcp-profile`       |
| `CHROME_BIN`                              | Chrome 可执行文件                 | `google-chrome`                             |
| `CHROME_DEVTOOLS_MCP_ROOT`                | 本地 `chrome-devtools-mcp` 仓库根 | 未设置时走 `npx chrome-devtools-mcp@latest` |
| `DISPLAY` / `XAUTHORITY` / `PULSE_SERVER` | 继承当前桌面会话                  | 不硬编码本机路径                            |

需要 `websocket-client`。CDP 直连脚本已内置 `suppress_origin=True`，避免 Chrome 403。

```bash
SKILL="${HOME}/.deeptask/skills/chrome-devtools-mcp-cli"
```

## 只读文字

```bash
python3 "$SKILL/scripts/page_text.py" https://example.com --reuse --wait 8 --out /tmp/page.txt
python3 "$SKILL/scripts/page_text.py" https://example.com --out /tmp/page.txt
```

## 智能打开

现代 SPA 的 `load` 事件可能永远不触发。`browser-agent.mjs open` 会误报 Navigation timeout，改用 `smart_open.py`：

```bash
python3 "$SKILL/scripts/smart_open.py" https://example.com --timeout 20
python3 "$SKILL/scripts/smart_open.py" https://example.com --reuse
python3 "$SKILL/scripts/smart_open.py" https://example.com --new-window
```

返回 JSON：`verdict`（GOLD/SILVER/TIMEOUT）、`elapsedMs`、`state`。SILVER 表示标题栏可能还在转，但内容已可读可点。

## 一次成功的精确操作

```bash
python3 "$SKILL/scripts/page_act.py" example.com observe "More information"
python3 "$SKILL/scripts/page_act.py" example.com click "More information" --expect-url "iana.org"
python3 "$SKILL/scripts/page_act.py" example.com fill "Search" "query"
```

错误即指导：`no-match` 先 observe；`ambiguous-substring-match` 看 candidates；`expect-url-mismatch` 读 `got`。

## 标签页

```bash
curl -s "http://127.0.0.1:${CHROME_MCP_DEBUG_PORT:-9222}/json" \
  | python3 -c "import json,sys;[print(t['id'][:8],t['url'][:90]) for t in json.load(sys.stdin) if t.get('type')=='page']"
```

关闭某 tab：MCP `close_page {pageId}`。

## 冷启动

```bash
nohup "${CHROME_BIN:-google-chrome}" \
  --remote-debugging-port="${CHROME_MCP_DEBUG_PORT:-9222}" \
  --user-data-dir="${CHROME_MCP_PROFILE:-$TMPDIR/chrome-devtools-mcp-profile}" \
  --restore-last-session --no-first-run --no-default-browser-check \
  >/dev/null 2>&1 &
curl -s "http://127.0.0.1:${CHROME_MCP_DEBUG_PORT:-9222}/json/version"
```

## 上传文件

```bash
BA="$SKILL/scripts/browser-agent.mjs"
timeout 60 node "$BA" snapshot
timeout 60 node "$BA" upload ./release.vsix 'Click here to upload a package'
```

`upload` 只选文件不提交。Submit/Publish 必须单独执行且需用户确认。

隐藏 file input 时用 CDP `DOM.setFileInputFiles`：先 `files: []` 再 set，仍静默则补 dispatch `input`+`change`。

## browser-agent.mjs

```bash
BA="$SKILL/scripts/browser-agent.mjs"
timeout 60 node "$BA" state
timeout 60 node "$BA" snapshot
timeout 60 node "$BA" eval '() => document.title'
timeout 60 node "$BA" fill '文本'
timeout 60 node "$BA" click-text 登录
timeout 60 node "$BA" click-css 'button[type=submit]'
timeout 60 node "$BA" press Enter
timeout 60 node "$BA" run-json steps.json
```

stderr 刷 `No handler registered for issue code PerformanceIssue` 是无害噪声。

## MCP schema 速查

- `select_page {pageId: number, bringToFront?: boolean}`
- `close_page {pageId}` / `new_page {url, timeout?}` / `navigate_page {type:"url"|"back"|"forward"|"reload", url}`
- `click {uid, dblClick?, includeSnapshot?}` — uid 来自 take_snapshot
- `evaluate_script {function: "() => ...", args?: [{uid}]}`
- server 启动必带 `--no-category-emulation`

## 故障排查

| 症状                                      | 解法                                                               |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `open` 报 Navigation timeout 但页面已加载 | 用 `smart_open.py`                                                 |
| `select_page` 报 Invalid arguments pageId | 参数名用 `pageId`                                                  |
| 点击成功但点错元素                        | 先 observe，歧义时看 candidates                                    |
| `page_act` 报 no-match                    | 脚本会重试 1s；仍失败换 observe 关键词                             |
| tab:N 定位失败                            | 用 URL 片段                                                        |
| 找不到 MCP SDK                            | 设置 `CHROME_DEVTOOLS_MCP_ROOT` 或安装 `@modelcontextprotocol/sdk` |

## 安全红线

1. 不在活动会话中把 Chrome MCP 注册进 Kilo/OpenCode 设置。
2. 不绕过登录/CAPTCHA/付费墙/反爬。
3. `upload` 只选文件不提交。
4. 只杀自己启动的可识别进程，绝不广谱 kill。
5. 不自动操作排名/考试/对战类页面。
