#!/usr/bin/env python3
"""Open a sibling DeepTask conversation and inject a prompt (parallel agent, not subagent)."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
from pathlib import Path
from typing import Any, Callable

DEEPTASK_DIR = Path(os.environ.get("DEEPTASK_DIR") or Path.home() / ".deeptask")
LAST_NEW = DEEPTASK_DIR / "last-new-conversation.json"
URI_SCHEME = "vscode://deeptask.deeptask"
SELF_WAKE = DEEPTASK_DIR / "skills" / "deeptask-self-wake" / "scripts" / "self_wake.py"
SEND_CACHE = Path(os.environ.get("DEEPTASK_SEND_CACHE") or Path.home() / ".cache" / "deeptask-self-wake")


def last_record() -> dict[str, Any] | None:
    if not LAST_NEW.is_file():
        return None
    try:
        data = json.loads(LAST_NEW.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    if not isinstance(data, dict) or not str(data.get("id", "")).strip():
        return None
    return data


def display_env() -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("DISPLAY", ":1")
    xauth = Path.home() / ".Xauthority"
    if xauth.exists():
        env.setdefault("XAUTHORITY", str(xauth))
    return env


def open_deeptask_uri(uri: str) -> None:
    if "--new-window" in uri:
        raise ValueError("refusing --new-window")
    if "--reuse-window" in uri and ("/" in uri.split("--reuse-window", 1)[-1]):
        raise ValueError("refusing --reuse-window with a path")
    # gio/xdg-open vscode:// lands in a different Code ghost window.
    # Same path as new_conversation.py: attach the live codium instance.
    codium = shutil.which("codium") or "/usr/bin/codium"
    try:
        subprocess.run(
            [codium, "--reuse-window", "--open-url", uri],
            check=True,
            timeout=20,
            env=display_env(),
        )
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError) as exc:
        raise RuntimeError(f"could not open DeepTask URI via codium --reuse-window --open-url: {exc}") from exc


def wait_new_conversation(since: int, timeout_s: float) -> dict[str, Any]:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        rec = last_record()
        if rec is not None:
            created = int(rec.get("createdAt") or 0)
            if created > since:
                return rec
        time.sleep(0.1)
    raise TimeoutError(f"timed out waiting for {LAST_NEW} newer than {since}")


def inject_prompt(conv_id: str, message: str, opener: Callable[[str], None] = open_deeptask_uri) -> str:
    """Write send-payload.json and open sendConversationMessage. Never import self_wake.py.

    `self_wake once` waits for all windows to close when a GUI is already up.
    Loading the whole self_wake module also hangs (side-effecting argparse/main).
    """
    cache = SEND_CACHE
    cache.mkdir(parents=True, exist_ok=True)
    payload_path = cache / "send-payload.json"
    token = f"{os.getpid()}-{time.time_ns()}"
    body = {
        "id": conv_id,
        "text": message,
        "token": token,
        "createdAt": int(time.time() * 1000),
        "trigger": "spawn-agent",
    }
    payload_path.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    send_uri = (
        f"{URI_SCHEME}/sendConversationMessage?id={urllib.parse.quote(conv_id, safe='')}"
        f"&file={urllib.parse.quote(str(payload_path), safe='')}"
    )
    opener(send_uri)
    ack_path = cache / f"send-ack-{token}.json"
    deadline = time.time() + 8.0
    while time.time() < deadline:
        try:
            ack = json.loads(ack_path.read_text(encoding="utf-8"))
            if ack.get("token") == token:
                return "acknowledged"
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(0.25)
    return "payload_unconfirmed"


def spawn_agent(
    folder: str,
    message: str,
    timeout_s: float = 20.0,
    opener: Callable[[str], None] = open_deeptask_uri,
    workspace: str | None = None,
) -> dict[str, Any]:
    folder = folder.strip()
    message = message.strip()
    workspace_name = (workspace or "").strip()
    if not folder:
        raise ValueError("folder is required")
    if not message:
        raise ValueError("message is required")

    prev = last_record()
    since = int(prev.get("createdAt") or 0) if prev else 0

    hint_key = "folderPath" if folder.startswith("/") else "folder"
    if workspace_name:
        new_uri = (
            f"{URI_SCHEME}/createWorkspace?name={urllib.parse.quote(workspace_name, safe='')}"
            f"&{hint_key}={urllib.parse.quote(folder, safe='')}"
        )
    else:
        new_uri = f"{URI_SCHEME}/newConversation?{hint_key}={urllib.parse.quote(folder, safe='')}"
    opener(new_uri)
    rec = wait_new_conversation(since, timeout_s)
    conv_id = str(rec["id"]).strip()

    payload_dir = Path(tempfile.mkdtemp(prefix="deeptask-spawn-"))
    payload_path = payload_dir / "prompt.txt"
    payload_path.write_text(message, encoding="utf-8")
    send_status = inject_prompt(conv_id, message, opener)
    result: dict[str, Any] = {
        "id": conv_id,
        "folderPath": rec.get("folderPath"),
        "payload": str(payload_path),
        "newUri": new_uri,
        "sendVia": "self_wake.payload_ack",
        "sendStatus": send_status,
    }
    if rec.get("workspacePath"):
        result["workspacePath"] = rec.get("workspacePath")
    if workspace_name:
        result["workspace"] = workspace_name
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--folder", required=True, help="left-rail name or absolute directory")
    parser.add_argument("--message", required=True, help="prompt to inject into the new sibling")
    parser.add_argument(
        "--workspace",
        default="",
        help="create a parallel workspace then spawn an independent sibling in it",
    )
    parser.add_argument("--timeout", type=float, default=20.0)
    args = parser.parse_args(argv)
    result = spawn_agent(
        args.folder,
        args.message,
        timeout_s=args.timeout,
        workspace=args.workspace or None,
    )
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:  # noqa: BLE001 — CLI boundary
        print(f"spawn_agent: {exc}", file=sys.stderr)
        raise SystemExit(1)
