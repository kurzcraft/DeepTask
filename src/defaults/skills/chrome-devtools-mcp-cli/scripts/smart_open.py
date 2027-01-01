#!/usr/bin/env python3
"""smart_open.py — 智能导航：页面真正可用瞬间返回（不早退、不卡死）

策略（吸收 Playwright 教训：networkidle 已被官方 DISCOURAGED，现代 SPA 永不空闲）：
  1. CDP 直连（绕过 MCP server，无 PerformanceIssue 噪声，无挂起风险）
  2. Page.navigate 后轮询注入探测函数：
     - readyState === 'complete'  → GOLD
     - readyState === 'interactive' 且最近 quiet_ms 无新资源加载 且 body 有内容 → SILVER（SPA 常态）
  3. 硬超时（默认 20s）不报错：返回实际状态（降级成功，交由调用方判断内容是否足够）
  4. 返回 JSON：url/title/readyState/quietMs/feed 基本计数/正文头部

用法：
  python3 smart_open.py <url> [--timeout 20] [--quiet 400] [--reuse] [--new-window] [--port 9222]
    --reuse       复用同 URL 前缀的已有 tab（最快，零新标签）
    --new-window  开真正独立 OS 窗口（Target.createTarget newWindow:true）
"""
import argparse
import json
import sys
import time
import urllib.parse
import urllib.request

try:
    import websocket  # websocket-client，anaconda base 自带
except ImportError:
    print("ERROR: pip install websocket-client", file=sys.stderr)
    sys.exit(2)

PROBE_JS = """
(() => {
  if (!window.__soQuiet) {
    window.__soQuiet = { last: performance.now(), ready: false };
    try {
      const po = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          if (e.responseEnd > 0) window.__soQuiet.last = Math.max(window.__soQuiet.last, e.responseEnd);
          else window.__soQuiet.last = performance.now();
        }
      });
      po.observe({ entryTypes: ['resource'] });
      window.__soQuiet.observer = po;
    } catch (e) { window.__soQuiet.err = String(e); }
  }
  const now = performance.now();
  const quietMs = now - window.__soQuiet.last;
  const nav = performance.getEntriesByType('navigation')[0] || {};
  // 兼容部分页面无 resource timing buffer 的情况：用 document.readyState 交叉验证
  return {
    readyState: document.readyState,
    quietMs: Math.round(quietMs),
    resCount: performance.getEntriesByType('resource').length,
    domNodes: document.getElementsByTagName('*').length,
    bodyLen: (document.body && document.body.innerText) ? document.body.innerText.length : 0,
    title: document.title,
    url: location.href
  };
})()
"""


def http_json(path, port):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as r:
        return json.loads(r.read().decode())


def find_existing(url_prefix, port):
    """按前缀包含匹配已有 tab：给定 https://a.com 可匹配 https://a.com/any/path"""
    want = url_prefix.split("?")[0].rstrip("/")
    tabs = [t for t in http_json("/json", port) if t.get("type") == "page"]
    for t in tabs:
        u = (t.get("url") or "").split("?")[0]
        if u.rstrip("/").startswith(want) and u not in ("about:blank", "chrome://newtab/"):
            return t
    return None


class Cdp:
    def __init__(self, ws_url):
        self.ws = websocket.create_connection(ws_url, suppress_origin=True, timeout=30)
        self.id = 0

    def call(self, method, params=None):
        self.id += 1
        mid = self.id
        self.ws.send(json.dumps({"id": mid, "method": method, "params": params or {}}))
        deadline = time.time() + 30
        while time.time() < deadline:
            msg = json.loads(self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
        raise TimeoutError(f"{method} no response")

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass


def browser_ws(port):
    return http_json("/json/version", port)["webSocketDebuggerUrl"]


def create_target(port, url, new_window):
    """浏览器级连接开新 tab/窗口，返回新 target 的 page ws url"""
    c = Cdp(browser_ws(port))
    try:
        params = {"url": url}
        if new_window:
            params["newWindow"] = True
        r = c.call("Target.createTarget", params)
        tid = r["targetId"]
    finally:
        c.close()
    # 找到该 target 的 ws
    for _ in range(10):
        for t in http_json("/json", port):
            if t.get("id") == tid and t.get("webSocketDebuggerUrl"):
                return t
        time.sleep(0.3)
    raise RuntimeError("new target ws not found")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--timeout", type=float, default=20, help="硬超时秒（到点降级成功返回）")
    ap.add_argument("--quiet", type=int, default=400, help="资源静默判定毫秒")
    ap.add_argument("--reuse", action="store_true")
    ap.add_argument("--new-window", action="store_true")
    ap.add_argument("--port", type=int, default=9222)
    args = ap.parse_args()

    tab = None
    if args.reuse:
        tab = find_existing(args.url, args.port)
    if tab is None and args.new_window:
        tab = create_target(args.port, args.url, True)
    if tab is None:
        tab = create_target(args.port, args.url, False)

    ws_url = tab["webSocketDebuggerUrl"]
    page = Cdp(ws_url)
    t0 = time.time()
    try:
        if not (args.reuse or args.new_window) or \
                args.url.split("?")[0].rstrip("/") != (tab.get("url") or "").split("?")[0].rstrip("/"):
            page.call("Page.enable")
            nav = page.call("Page.navigate", {"url": args.url})
            if "errorText" in nav:
                print(json.dumps({"ok": False, "error": nav["errorText"]}, ensure_ascii=False))
                sys.exit(1)
        page.call("Runtime.enable")

        verdict = None
        last_state = None
        nav_url_submitted = False  # 防 about:blank 假 GOLD：导航命令发出后 URL 须先变更为目标域
        target_host = urllib.parse.urlsplit(args.url).netloc
        while time.time() - t0 < args.timeout:
            time.sleep(0.15)
            try:
                r = page.call("Runtime.evaluate", {"expression": PROBE_JS, "returnByValue": True})
                state = r.get("result", {}).get("value")
            except Exception:
                continue
            if not state:
                continue
            last_state = state
            if not nav_url_submitted:
                if target_host and target_host in (state.get("url") or ""):
                    nav_url_submitted = True
                else:
                    continue  # 仍是旧文档（about:blank），continue 等待导航真正提交
            if (state["readyState"] == "complete" and state["bodyLen"] > 0
                    and state["domNodes"] >= 5):
                verdict = "GOLD(complete)"
                break
            if (state["readyState"] == "interactive" and state["quietMs"] >= args.quiet
                    and state["bodyLen"] > 200 and state["domNodes"] > 50):
                verdict = "SILVER(interactive+quiet+content)"
                break
        if verdict is None:
            verdict = "TIMEOUT(downgraded, state returned)"

        out = {
            "ok": True,
            "verdict": verdict,
            "elapsedMs": round((time.time() - t0) * 1000),
            "state": last_state,
        }
        print(json.dumps(out, ensure_ascii=False, indent=1))
    finally:
        page.close()


if __name__ == "__main__":
    main()
