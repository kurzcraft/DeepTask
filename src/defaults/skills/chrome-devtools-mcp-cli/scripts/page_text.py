#!/usr/bin/env python3
"""Fast page text extraction via direct Chrome CDP (no MCP chain).

Why this exists: `browser-agent.mjs` goes through the full MCP server chain,
prints noisy "PerformanceIssue" warnings, and its node process sometimes
never exits, hanging caller scripts. For the most common need — "open URL,
give me the page text" — direct CDP is seconds faster and silent.

Usage:
  python3 page_text.py <url> [--out FILE] [--wait SECONDS] [--keep]
  python3 page_text.py https://example.com                 # print text to stdout
  python3 page_text.py https://example.com --out page.txt  # save to file
  python3 page_text.py <url> --wait 8                      # extra wait for JS render
  python3 page_text.py <url> --keep                        # keep tab open after extract

Requires: Chrome already listening on 127.0.0.1:9222 (start it with
browser-agent.mjs state once, or any Chrome with --remote-debugging-port=9222),
python3 with websocket-client (conda base env has it).

Notes:
- WebSocket handshake needs suppress_origin=True; plain websocket-client
  gets "Handshake status 403 Forbidden" from Chrome.
- Uses system python3 (anaconda base has websocket-client).
"""
import argparse
import json
import sys
import time
import urllib.request

CDP_HTTP = "http://127.0.0.1:9222"
PORT_ENV = "CHROME_MCP_DEBUG_PORT"


def http_get(path):
    with urllib.request.urlopen(f"{CDP_HTTP}{path}", timeout=5) as r:
        return json.loads(r.read().decode())


def new_tab(url):
    # Newer Chrome requires PUT for /json/new
    try:
        req = urllib.request.Request(f"{CDP_HTTP}/json/new?url={url}", method="PUT")
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode())
    except Exception:
        req = urllib.request.Request(f"{CDP_HTTP}/json/new?url={url}")
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.loads(r.read().decode())


def close_tab(tab_id):
    try:
        req = urllib.request.Request(f"{CDP_HTTP}/json/close/{tab_id}", method="PUT")
        urllib.request.urlopen(req, timeout=5).read()
    except Exception:
        pass


def ws_connect(url):
    import websocket
    return websocket.create_connection(url, timeout=30, suppress_origin=True)


def cdp_eval(ws, expr, mid):
    ws.send(json.dumps({"id": mid, "method": "Runtime.evaluate",
                        "params": {"expression": expr, "returnByValue": True}}))
    while True:
        msg = json.loads(ws.recv())
        if msg.get("id") == mid:
            return msg


def wait_ready(ws, timeout=30):
    """Wait until document.readyState is complete or timeout."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            r = cdp_eval(ws, "document.readyState", 1000)
            if r.get("result", {}).get("result", {}).get("value") == "complete":
                return True
        except Exception:
            pass
        time.sleep(0.5)
    return False


def find_existing(url_substr):
    for t in http_get("/json"):
        if t.get("type") == "page" and url_substr in (t.get("url") or ""):
            return t
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("url")
    ap.add_argument("--out", default=None, help="save text to file instead of stdout")
    ap.add_argument("--wait", type=float, default=2.0, help="extra seconds after load")
    ap.add_argument("--keep", action="store_true", help="keep tab open afterwards")
    ap.add_argument("--reuse", action="store_true",
                    help="reuse an existing tab with same URL prefix instead of new tab")
    args = ap.parse_args()

    tab = None
    created = False
    if args.reuse:
        tab = find_existing(args.url.split("?")[0][:60])
    if tab is None:
        tab = new_tab(args.url)
        created = True

    ws = ws_connect(tab["webSocketDebuggerUrl"])
    try:
        wait_ready(ws, timeout=30)
        time.sleep(args.wait)
        info = cdp_eval(ws, "JSON.stringify({t:document.title,u:location.href})", 1)
        meta = json.loads(info.get("result", {}).get("result", {}).get("value") or "{}")
        body = cdp_eval(ws, "document.body ? document.body.innerText : ''", 2)
        text = body.get("result", {}).get("result", {}).get("value", "")
        header = f"# {meta.get('t','')}\n# URL: {meta.get('u','')}\n"
        if args.out:
            with open(args.out, "w", encoding="utf-8") as f:
                f.write(header + text)
            print(f"SAVED {args.out} {len(text)} chars | title: {meta.get('t','')[:80]}",
                  file=sys.stderr)
        else:
            print(header + text)
    finally:
        ws.close()
        if created and not args.keep:
            close_tab(tab["id"])
    return 0


if __name__ == "__main__":
    sys.exit(main())
