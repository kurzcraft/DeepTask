#!/usr/bin/env python3
"""Open a sibling DeepTask conversation in a live left-rail folder.

Same effect as clicking data-testid="parallel-rail-folder-name".
Not self-wake: does not switch an existing conversation by id.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import quote

DISPLAY_DEFAULT = ":1"
CODIUM_BIN = shutil.which("codium") or "/usr/bin/codium"
NEW_URI = "vscode://deeptask.deeptask/newConversation"


def display_env() -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("DISPLAY", DISPLAY_DEFAULT)
    xauth = Path.home() / ".Xauthority"
    if xauth.exists():
        env.setdefault("XAUTHORITY", str(xauth))
    return env


def open_url(uri: str) -> None:
    subprocess.Popen(
        [CODIUM_BIN, "--reuse-window", "--open-url", uri],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=display_env(),
        start_new_session=True,
    )
    time.sleep(0.6)


def launch_workspace(workspace: str) -> None:
    subprocess.Popen(
        [CODIUM_BIN, "--reuse-window", workspace],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=display_env(),
        start_new_session=True,
    )
    time.sleep(1.2)


def build_uri(folder: str) -> str:
    key = "folderPath" if ("/" in folder or "\\" in folder) else "folder"
    return f"{NEW_URI}?{key}={quote(folder, safe='')}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Click the live left-rail folder name: open a sibling chat.",
    )
    parser.add_argument(
        "--folder",
        default=os.environ.get("DEEPTASK_NEW_CONVERSATION_FOLDER", ""),
        help="Live rail folder name or data-folder-path. Empty = current conversation folder.",
    )
    parser.add_argument(
        "--workspace",
        default=os.environ.get("DEEPTASK_NEW_CONVERSATION_WORKSPACE", ""),
        help="Optional codium --reuse-window path so a window exists first.",
    )
    parser.add_argument(
        "--print-uri",
        action="store_true",
        help="Print the vscode:// URI and exit (no GUI).",
    )
    args = parser.parse_args(argv)

    folder = (args.folder or "").strip()
    uri = build_uri(folder) if folder else f"{NEW_URI}"
    if args.print_uri:
        print(uri)
        return 0

    workspace = (args.workspace or "").strip()
    if workspace:
        launch_workspace(workspace)
    open_url(uri)
    print(f"opened sibling via {uri}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
