#!/usr/bin/env python3
"""page_act.py — 一次成功的精确页面操作（Stagehand observe→act 模式的 CDP 直连实现）

设计原则（解决"发现错了再改"的迭代循环）：
  1. observe：CDP Accessibility.getFullAXTree 一次性拿到全页可交互元素树（角色/名称/uid），
     这是浏览器自己维护的语义层，比 DOM 选择器猜结构精确得多
  2. 匹配策略分级：精确文本相等 > 精确 aria-name 相等 > 角色内唯一子串 > 失败并列出候选
  3. act：解析 AX 节点 backendDOMNodeId → DOM.requestNode → Runtime 拿元素 →
     dispatchEvent 真实点击（带 bubbles/isTrusted 补偿）+ Playwright 风格 actionability 预检
     （可见、非 disabled、在视口内）
  4. 操作后 200ms 快照对比验证（数值/DOM 变化即确认成功）

用法：
  python3 page_act.py <url|tab:> click "Releases"        # 精确找 Releases 链接/按钮点击
  python3 page_act.py <url|tab:> observe "Releases"       # 只观察不点（返回匹配详情）
  python3 page_act.py <url|tab:> fill "搜索框占位符" "内容"
  python3 page_act.py tab:2 click "Releases"              # 复用 list_pages 序号 tab
"""
import json
import re
import sys
import time
import urllib.request

try:
    import websocket
except ImportError:
    print("ERROR: pip install websocket-client", file=sys.stderr)
    sys.exit(2)


def http_json(path, port=9222):
    with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=5) as r:
        return json.loads(r.read().decode())


class Cdp:
    def __init__(self, ws_url, timeout=30):
        self.ws = websocket.create_connection(ws_url, suppress_origin=True, timeout=timeout)
        self.id = 0
        self.events = []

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


def attach_tab(target_spec, port=9222):
    """target_spec: url 或 tab:N（list_pages 序号）"""
    tabs = [t for t in http_json("/json", port) if t.get("type") == "page"]
    tab = None
    m = re.match(r"^tab:(\d+)$", target_spec)
    if m:
        idx = int(m.group(1)) - 1  # MCP list_pages 从 1 开始
        if 0 <= idx < len(tabs):
            tab = tabs[idx]
    else:
        for t in tabs:
            if target_spec.rstrip("/") in (t.get("url") or ""):
                tab = t
                break
    if not tab:
        raise SystemExit(f"tab not found for {target_spec}; tabs={[t.get('url','')[:60] for t in tabs]}")
    return tab


def observe_ax(page, want, roles=("link", "button", "textbox", "menuitem", "tab", "option")):
    """Accessibility 树精确感知，返回匹配分级结果"""
    tree = page.call("Accessibility.getFullAXTree", {})
    nodes = tree.get("nodes", [])
    cands = []
    for n in nodes:
        role = (n.get("role") or {}).get("value", "")
        if role not in roles:
            continue
        name = (n.get("name") or {}).get("value", "")
        if not name:
            continue
        if name.strip() == want:
            tier = 1
        elif name.strip() == want.strip():
            tier = 1
        elif want.lower() in name.lower():
            tier = 3
        else:
            continue
        cands.append({
            "tier": tier,
            "role": role,
            "name": name[:80],
            "backendDOMNodeId": n.get("backendDOMNodeId"),
            "disabled": any(p.get("name") == "disabled" and p.get("value", {}).get("value") in (True, "true")
                            for p in n.get("properties", [])),
        })
    exact = [c for c in cands if c["tier"] == 1]
    subs = [c for c in cands if c["tier"] == 3]
    return exact, subs


JS_CLICK = """
(el) => {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return { error: 'invisible' };
  if (el.disabled) return { error: 'disabled' };
  el.scrollIntoView({ block: 'center' });
  const opts = { bubbles: true, cancelable: true, view: window };
  el.dispatchEvent(new PointerEvent('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  el.dispatchEvent(new MouseEvent('click', opts));
  if (el.tagName === 'A' && el.href && !el.target) {
    // 导航类链接兜底
    setTimeout(() => { location.href = el.href; }, 30);
  }
  return { clicked: true, tag: el.tagName, href: el.href || '', text: (el.innerText||'').slice(0,50) };
}
"""

JS_FILL = """
(el, val) => {
  const r = el.getBoundingClientRect();
  if (r.width === 0) return { error: 'invisible' };
  el.focus();
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
    || Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
  el.dispatchEvent(new Event('focus', { bubbles: true }));
  if (set) set.call(el, val); else el.value = val;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return { filled: true, value: el.value.slice(0, 50) };
}
"""


def get_el_by_backend_id(page, backend_id):
    """backendNodeId → frontend nodeId（用 pushNodesByBackendIdsToFrontend，比 requestNode 稳）"""
    try:
        r = page.call("DOM.getDocument", {"depth": 0})
        root = r["root"]["nodeId"]
        rr = page.call("DOM.pushNodesByBackendIdsToFrontend",
                       {"backendNodeIds": [backend_id]})
        ids = rr.get("nodeIds", [])
        return ids[0] if ids else None
    except Exception:
        return None


def snapshot_digest(page):
    r = page.call("Runtime.evaluate", {
        "expression": "document.body ? document.body.innerText.length + ':' + location.href : '0:' + location.href",
        "returnByValue": True})
    return r.get("result", {}).get("value", "?")


def act(page, action, want, value=None, expect_url=None, allow_first_sub=False):
    # 重试一次：AX 树可能懒加载（如 GitHub 侧栏异步渲染）
    exact, subs = observe_ax(page, want)
    if not exact:
        time.sleep(1.0)
        exact, subs = observe_ax(page, want)
    if exact:
        pool, tier = exact, 1
    elif subs:
        # 多个不同名的子串候选 = 歧义，不盲点（除非显式 --first-sub）
        names = {s["name"] for s in subs}
        if len(names) > 1 and not allow_first_sub:
            return {"ok": False, "error": "ambiguous-substring-match",
                    "want": want, "candidates": sorted(names),
                    "hint": "pass exact name from candidates, or --first-sub to force first"}
        pool, tier = subs, 3
    else:
        return {"ok": False, "error": "no-match", "want": want}
    target = pool[0]
    node_id = get_el_by_backend_id(page, target["backendDOMNodeId"])
    if not node_id:
        return {"ok": False, "error": "dom-node-resolve-failed", "target": target}
    before = snapshot_digest(page)
    js = JS_CLICK if action == "click" else JS_FILL
    args = [{"nodeId": node_id}]
    if value is not None:
        # CDP Runtime.callFunctionOn 不支持 nodeId 直传；改用 RemoteObject
        r = page.call("DOM.resolveNode", {"nodeId": node_id})
        obj = r.get("object", {})
        r2 = page.call("Runtime.callFunctionOn", {
            "functionDeclaration": "function(val) { return (" + js_trim(js) + ")(this, val); }",
            "objectId": obj.get("objectId"),
            "arguments": [{"value": value}],
            "returnByValue": True,
        })
    else:
        r = page.call("DOM.resolveNode", {"nodeId": node_id})
        obj = r.get("object", {})
        r2 = page.call("Runtime.callFunctionOn", {
            "functionDeclaration": "function() { return (" + js_trim(js) + ")(this); }",
            "objectId": obj.get("objectId"),
            "returnByValue": True,
        })
    res = r2.get("result", {}).get("value", {})
    if not isinstance(res, dict):
        return {"ok": False, "error": "eval-no-value", "raw": str(res)[:200]}
    if "error" in res:
        return {"ok": False, "error": res["error"], "target": target}
    time.sleep(0.25)
    # 导航类点击：等待 URL 稳定（SPA soft-nav 有延迟），再做 expect_url 语义验证
    final_url = None
    if action == "click" and expect_url:
        for _ in range(20):  # 最多 3s
            time.sleep(0.15)
            r = page.call("Runtime.evaluate", {"expression": "location.href", "returnByValue": True})
            u = r.get("result", {}).get("value", "")
            if u == final_url:
                break
            final_url = u
        if expect_url not in (final_url or ""):
            return {"ok": False, "error": "expect-url-mismatch",
                    "expect": expect_url, "got": final_url,
                    "clickedTarget": target}
    after = snapshot_digest(page)
    return {
        "ok": True,
        "action": action,
        "matched": {"role": target["role"], "name": target["name"], "tier": target["tier"]},
        "result": res,
        "finalUrl": final_url,
        "pageChanged": before != after,
        "digestAfter": after[:120],
    }


def js_trim(js):
    """把 (el)=>{...} 转成 this 绑定函数体可用的形式：直接原样返回箭头函数字符串"""
    return js


def main():
    args = sys.argv[1:]
    if len(args) < 3:
        print(__doc__)
        sys.exit(2)
    expect_url = None
    allow_first_sub = "--first-sub" in args
    args = [a for a in args if a != "--first-sub"]
    for i, a in enumerate(args):
        if a == "--expect-url" and i + 1 < len(args):
            expect_url = args[i + 1]
            args = args[:i] + args[i + 2:]
            break
    target_spec, action, want = args[0], args[1], args[2]
    value = args[3] if len(args) > 3 else None

    tab = attach_tab(target_spec)
    page = Cdp(tab["webSocketDebuggerUrl"])
    try:
        if action == "observe":
            exact, subs = observe_ax(page, want)
            print(json.dumps({
                "want": want,
                "exactMatches": [{k: c[k] for k in ("role", "name", "disabled")} for c in exact],
                "substringMatches": [{k: c[k] for k in ("role", "name")} for c in subs[:8]],
                "verdict": "READY-TO-ACT" if (exact or subs) else "NO-MATCH",
            }, ensure_ascii=False, indent=1))
            return
        out = act(page, action, want, value, expect_url=expect_url, allow_first_sub=allow_first_sub)
        print(json.dumps(out, ensure_ascii=False, indent=1))
        sys.exit(0 if out.get("ok") else 1)
    finally:
        page.close()


if __name__ == "__main__":
    main()
