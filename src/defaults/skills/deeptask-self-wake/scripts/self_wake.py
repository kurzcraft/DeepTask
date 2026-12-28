#!/usr/bin/env python3
"""DeepTask GUI self-wake: detect UI state, skip completed steps, send a wake phrase."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import signal
import subprocess
import sys
import time
from urllib.parse import quote
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

CACHE = Path.home() / ".cache" / "deeptask-self-wake"
PID_FILE = CACHE / "daemon.pid"
LOG_FILE = CACHE / "daemon.log"
STATE_FILE = CACHE / "last_state.json"
SHOT_DIR = CACHE / "shots"
DEFAULT_MESSAGE = "你已被自动程序激活"
DEFAULT_TASK_ID = os.environ.get("DEEPTASK_WAKE_TASK_ID", "")
DEFAULT_TITLE = os.environ.get("DEEPTASK_WAKE_TITLE", "")
DEFAULT_WORKSPACE = os.environ.get("DEEPTASK_WAKE_WORKSPACE", os.getcwd())
DEFAULT_WORKSPACE_HINT = os.environ.get("DEEPTASK_WAKE_WORKSPACE_HINT", "")
TRIGGER_ALL_CLOSED = "all-windows-closed"
TRIGGER_TIMER = "timer"
DISPLAY_DEFAULT = ":1"
CODIUM_BIN = shutil.which("codium") or "/usr/bin/codium"
TESSDATA_HINTS = ("chi_sim+eng", "eng+chi_sim", "chi_sim", "eng")
# kilo-code.focusChatInput also claims ctrl+shift+a; never send that chord.
FOCUS_COMMAND = "deeptask.focusChatInput"
FOCUS_KEY = "ctrl+alt+shift+d"
SELECT_COMMAND = "deeptask.selectConversation"
SELECT_URI = "vscode://deeptask.deeptask/selectConversation"
SEND_URI = "vscode://deeptask.deeptask/sendConversationMessage"
# deeptask.open is plusButtonClicked (new editor tab), not the sidebar.
OPEN_SIDEBAR_COMMAND = "workbench.view.extension.deeptask-ActivityBar"
OPEN_SIDEBAR_COMMANDS = (
    "workbench.view.extension.deeptask-ActivityBar",
    "deeptask.SidebarProvider.focus",
)
DEEPTASK_MARKERS = ("DEEPTASK", "DeepTask", "Deeptask", "新任务")
KILO_MARKERS = ("KILO CODE", "Kilo Code", "KiloCode", "KILOCODE")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_dirs() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    SHOT_DIR.mkdir(parents=True, exist_ok=True)


def log(msg: str) -> None:
    ensure_dirs()
    line = f"{datetime.now().astimezone().isoformat()} {msg}"
    print(line, flush=True)
    with LOG_FILE.open("a", encoding="utf-8") as fh:
        fh.write(line + "\n")


def run(cmd: list[str], timeout: int = 20, check: bool = False, env: dict | None = None) -> subprocess.CompletedProcess:
    merged = os.environ.copy()
    merged.setdefault("DISPLAY", DISPLAY_DEFAULT)
    if env:
        merged.update(env)
    return subprocess.run(
        cmd,
        timeout=timeout,
        check=check,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=merged,
    )


def display_env() -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("DISPLAY", DISPLAY_DEFAULT)
    xauth = Path.home() / ".Xauthority"
    if xauth.exists():
        env.setdefault("XAUTHORITY", str(xauth))
    return env


@dataclass
class WordBox:
    text: str
    left: int
    top: int
    width: int
    height: int
    conf: float

    @property
    def cx(self) -> int:
        return self.left + self.width // 2

    @property
    def cy(self) -> int:
        return self.top + self.height // 2

    @property
    def right(self) -> int:
        return self.left + self.width


@dataclass
class WindowInfo:
    wid: str
    title: str
    x: int = 0
    y: int = 0
    w: int = 0
    h: int = 0


@dataclass
class UiState:
    codium_running: bool = False
    windows: list[WindowInfo] = field(default_factory=list)
    target: WindowInfo | None = None
    sidebar_open: bool = False
    composer_visible: bool = False
    conversation_focused: bool = False
    rsi_visible: bool = False
    welcome_only: bool = False
    kilo_open: bool = False
    ocr_text: str = ""
    words: list[WordBox] = field(default_factory=list)
    shot: str = ""
    skipped: list[str] = field(default_factory=list)
    actions: list[str] = field(default_factory=list)


def read_pid() -> int | None:
    if not PID_FILE.exists():
        return None
    try:
        pid = int(PID_FILE.read_text().strip())
    except ValueError:
        return None
    if pid <= 1:
        return None
    try:
        os.kill(pid, 0)
    except OSError:
        return None
    cmdline = Path(f"/proc/{pid}/cmdline")
    if cmdline.exists():
        raw = cmdline.read_bytes().replace(b"\x00", b" ").decode("utf-8", "replace")
        if "self_wake.py" not in raw:
            return None
    return pid


def write_pid(pid: int) -> None:
    ensure_dirs()
    PID_FILE.write_text(str(pid) + "\n")


def list_codium_windows() -> list[WindowInfo]:
    proc = run(["xdotool", "search", "--class", "VSCodium"])
    wids = [w.strip() for w in proc.stdout.splitlines() if w.strip()]
    out: list[WindowInfo] = []
    for wid in wids:
        title = run(["xdotool", "getwindowname", wid]).stdout.strip()
        geom = run(["xdotool", "getwindowgeometry", "--shell", wid]).stdout
        info = WindowInfo(wid=wid, title=title)
        for line in geom.splitlines():
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k == "X":
                info.x = int(v)
            elif k == "Y":
                info.y = int(v)
            elif k == "WIDTH":
                info.w = int(v)
            elif k == "HEIGHT":
                info.h = int(v)
        out.append(info)
    return out


def codium_running() -> bool:
    proc = run(["pgrep", "-u", str(os.getuid()), "-f", "/usr/share/codium/codium"])
    return proc.returncode == 0 and bool(proc.stdout.strip())


def vscodium_is_open() -> bool:
    return codium_running() or bool(list_codium_windows())


def wait_until_all_vscodium_closed(poll_s: float = 1.0, stable_s: float = 2.0) -> None:
    """Block until every VSCodium window/process is gone, then debounce."""
    last_log = 0.0
    log("wait until all VSCodium windows are closed")
    while True:
        if vscodium_is_open():
            now = time.time()
            if now - last_log >= 10:
                log("vscodium still open; close-trigger waiting")
                last_log = now
            time.sleep(poll_s)
            continue
        time.sleep(max(stable_s, 0.5))
        if not vscodium_is_open():
            log("all VSCodium windows closed (stable)")
            return


def pick_target(windows: list[WindowInfo], workspace_hint: str) -> WindowInfo | None:
    if not windows:
        return None
    scored: list[tuple[int, WindowInfo]] = []
    for win in windows:
        title = win.title or ""
        score = 0
        if "欢迎" in title:
            score -= 50
        if workspace_hint and workspace_hint in title:
            score += 40
        if "Scientist" in title:
            score += 20
        if "RSI" in title:
            score += 30
        if "VSCodium" in title:
            score += 5
        if win.w * win.h > 2_000_000:
            score += 10
        scored.append((score, win))
    scored.sort(key=lambda item: item[0], reverse=True)
    return scored[0][1]


def activate_window(win: WindowInfo) -> None:
    run(["xdotool", "windowactivate", "--sync", win.wid], timeout=8)
    time.sleep(0.25)


def screenshot_window(win: WindowInfo) -> Path:
    ensure_dirs()
    path = SHOT_DIR / f"wake_{int(time.time())}.png"
    proc = run(["import", "-window", win.wid, str(path)], timeout=15)
    if proc.returncode != 0 or not path.exists():
        run(["gnome-screenshot", "-w", "-f", str(path)], timeout=15)
    return path


def ocr_words(image: Path) -> tuple[str, list[WordBox]]:
    words: list[WordBox] = []
    text_parts: list[str] = []
    for lang in TESSDATA_HINTS:
        proc = run(["tesseract", str(image), "stdout", "-l", lang, "--psm", "6", "tsv"], timeout=60)
        if proc.returncode != 0 or not proc.stdout.strip():
            continue
        lines = proc.stdout.splitlines()
        if len(lines) < 2:
            continue
        for line in lines[1:]:
            cols = line.split("\t")
            if len(cols) < 12:
                continue
            try:
                conf = float(cols[10])
            except ValueError:
                continue
            raw = cols[11].strip()
            if not raw or conf < 0:
                continue
            try:
                box = WordBox(
                    text=raw,
                    left=int(cols[6]),
                    top=int(cols[7]),
                    width=int(cols[8]),
                    height=int(cols[9]),
                    conf=conf,
                )
            except ValueError:
                continue
            words.append(box)
            text_parts.append(raw)
        if words:
            break
    return " ".join(text_parts), words


def find_boxes(words: list[WordBox], needle: str, region: tuple[float, float, float, float] | None, win: WindowInfo) -> list[WordBox]:
    hits: list[WordBox] = []
    needle_l = needle.lower()
    for word in words:
        if needle_l not in word.text.lower() and needle not in word.text:
            continue
        if region and win.w and win.h:
            x0, y0, x1, y1 = region
            cx = word.cx / max(win.w, 1)
            cy = word.cy / max(win.h, 1)
            if not (x0 <= cx <= x1 and y0 <= cy <= y1):
                continue
        hits.append(word)
    return hits


def click_window(win: WindowInfo, x: int, y: int) -> None:
    run(["xdotool", "mousemove", "--window", win.wid, str(x), str(y)])
    time.sleep(0.05)
    run(["xdotool", "click", "--window", win.wid, "1"])
    time.sleep(0.15)


def open_deeptask_sidebar(attempt: int = 0) -> str:
    """Open DeepTask sidebar via VSCodium IPC after the window exists.

    #deeptask-chat-input is a webview DOM id and does not exist until the
    sidebar mounts. vscode:// URIs land in title-bar search before the
    command is registered. If the command is not yet live, callers click
    the activity-bar icon as a fallback.
    """
    command = OPEN_SIDEBAR_COMMANDS[attempt % len(OPEN_SIDEBAR_COMMANDS)]
    run(
        [CODIUM_BIN, "--reuse-window", "--command", command],
        timeout=15,
    )
    return command


def click_deeptask_activity_icon(state: UiState, attempt: int) -> str:
    """Click the left activity-bar DeepTask icon. Command IPC can miss on cold start."""
    if not state.target:
        return "no_window"
    win = state.target
    region = (0.0, 0.0, 0.12, 0.55)
    for marker in DEEPTASK_MARKERS:
        hits = find_boxes(state.words, marker, region, win)
        if hits:
            click_window(win, int(hits[0].cx), int(hits[0].cy))
            return "ocr"
    x = 24
    # DeepTask sits near the TOP of the activity bar (Explorer/Search then DeepTask),
    # not above Accounts at the bottom. Bottom slots click Manage and never open the plugin.
    tops = (52, 100, 148, 196, 244, 292)
    y = tops[attempt % len(tops)]
    click_window(win, x, y)
    return f"slot:{y}"


def hotkey(combo: str) -> None:
    run(["xdotool", "key", "--clearmodifiers", combo])
    time.sleep(0.4)


def clipboard_get() -> str:
    proc = run(["xclip", "-selection", "clipboard", "-o"])
    return proc.stdout if proc.returncode == 0 else ""


def clipboard_set(text: str) -> None:
    merged = display_env()
    subprocess.run(
        ["xclip", "-selection", "clipboard"],
        input=text.encode("utf-8"),
        check=False,
        env=merged,
        timeout=8,
    )


def paste_text(text: str) -> None:
    old = clipboard_get()
    try:
        clipboard_set(text)
        time.sleep(0.1)
        run(["xdotool", "key", "--clearmodifiers", "ctrl+v"])
        time.sleep(0.15)
    finally:
        if old:
            clipboard_set(old)


def cancel_composition() -> None:
    """Drop in-progress pinyin preedit. Never switch IM engines.

    fcitx-remote -s / -c and ibus engine rewrite the user's IM and break
    their normal Chinese/English toggle. Command IDs and wake phrases go
    through the clipboard, so engine switching is unnecessary.
    """
    run(["xdotool", "key", "--clearmodifiers", "Escape"])
    time.sleep(0.05)


def dismiss_command_ui() -> None:
    """Close leftover command palette / title-bar search before pasting."""
    run(["xdotool", "key", "--clearmodifiers", "Escape"])
    time.sleep(0.08)


def focus_deeptask() -> None:
    """Focus DeepTask composer by command ID via its exclusive keybinding.

    Control ID: deeptask.focusChatInput -> webview #deeptask-chat-input.
    Never Ctrl+Shift+P: leftover palette is the title-bar search and ate
    the wake phrase. Never Ctrl+Shift+A: kilo-code steals it.
    """
    dismiss_command_ui()
    hotkey(FOCUS_KEY)
    time.sleep(0.45)


def select_conversation(task_id: str) -> None:
    """Switch the left-rail chat by stable id. Never OCR-click the folder.

    Folder-name clicks start a new conversation. The handle is
    deeptask.selectConversation plus data-conversation-id / data-session-id
    on parallel-rail-conversation.
    """
    if not task_id:
        return
    uri = f"{SELECT_URI}?id={task_id}"
    log(f"select conversation id={task_id}")
    subprocess.Popen(
        [CODIUM_BIN, "--reuse-window", "--open-url", uri],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=display_env(),
        start_new_session=True,
    )
    time.sleep(0.6)


def send_conversation_message(task_id: str, message: str) -> None:
    """Send the wake phrase via sendConversationMessage URI, never clipboard."""
    from urllib.parse import quote

    if not task_id or not message:
        return
    uri = f"{SEND_URI}?id={quote(task_id, safe='')}&text={quote(message, safe='')}"
    log(f"sendConversationMessage id={task_id}")
    subprocess.Popen(
        [CODIUM_BIN, "--reuse-window", "--open-url", uri],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=display_env(),
        start_new_session=True,
    )
    time.sleep(0.8)


def launch_codium(workspace: str) -> None:
    """Open the workspace only when no VSCodium window exists.

    Never spawn a second/small window on top of an already-open workspace.
    """
    existing = list_codium_windows()
    if existing:
        log(
            "skip launch; windows already open: "
            + " | ".join(w.title for w in existing)
        )
        return
    log(f"launch codium restore workspace={workspace}")
    merged = display_env()
    subprocess.Popen(
        [CODIUM_BIN, workspace],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=merged,
        start_new_session=True,
    )
    for _ in range(20):
        time.sleep(0.5)
        if list_codium_windows():
            return
    log("WARN codium window not seen after launch")


def inspect(workspace_hint: str, title_substr: str) -> UiState:
    state = UiState(codium_running=codium_running(), windows=list_codium_windows())
    state.target = pick_target(state.windows, workspace_hint)
    if not state.windows:
        return state
    titles = " | ".join(w.title for w in state.windows)
    state.welcome_only = all("欢迎" in w.title for w in state.windows)
    if state.target is None:
        return state
    shot = screenshot_window(state.target)
    state.shot = str(shot)
    text, words = ocr_words(shot)
    state.ocr_text = text
    state.words = words
    blob = text + " " + (state.target.title or "")
    deeptask_ui = any(s in blob for s in DEEPTASK_MARKERS) or any(
        s in blob for s in ("输入消息", "添加上下文", "DeepTask 说", "Deeptask 说", "新对话")
    )
    # Co-installed Kilo shares glyphs. DeepTask UI wins; do not veto the sidebar.
    state.kilo_open = (not deeptask_ui) and any(s in blob for s in KILO_MARKERS)
    state.sidebar_open = deeptask_ui
    state.composer_visible = (
        "输入消息" in blob or "添加上下文" in blob or "新对话" in blob
    )
    state.conversation_focused = title_substr in blob
    state.rsi_visible = workspace_hint in blob or workspace_hint in titles
    log(
        "inspect "
        + json.dumps(
            {
                "title": state.target.title,
                "sidebar": state.sidebar_open,
                "kilo": state.kilo_open,
                "composer": state.composer_visible,
                "focused": state.conversation_focused,
                "rsi": state.rsi_visible,
                "welcome_only": state.welcome_only,
                "ocr_len": len(text),
            },
            ensure_ascii=False,
        )
    )
    return state


def click_first(state: UiState, needle: str, region: tuple[float, float, float, float] | None) -> bool:
    if not state.target:
        return False
    hits = find_boxes(state.words, needle, region, state.target)
    if not hits:
        return False
    box = hits[0]
    click_window(state.target, box.cx, box.cy)
    return True


def send_in_composer(state: UiState, message: str, task_id: str) -> bool:
    """Write into #deeptask-chat-input after the sidebar webview exists.

    AT-SPI cannot see Electron webview textareas. OCR of 「输入消息」hits the
    title-bar search. vscode:// URIs land in search before commands register.
    After open_deeptask_sidebar, paste the wake phrase; do not send URI.
    """
    if not state.target or not message or not state.sidebar_open:
        return False
    dismiss_command_ui()
    focus_deeptask()
    state.actions.append("focus_deeptask_chat_input")
    time.sleep(0.2)
    paste_text(message)
    state.actions.append("paste_composer")
    time.sleep(0.15)
    run(["xdotool", "key", "--clearmodifiers", "Return"])
    state.actions.append("submit_composer")
    dismiss_command_ui()
    return True


def ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    ensure_dirs()
    cancel_composition()
    return _ensure_and_send(args)


def _ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    result: dict[str, Any] = {"ts": utc_now(), "ok": False, "skipped": [], "actions": []}
    if not codium_running() and not list_codium_windows():
        launch_codium(args.workspace)
        result["actions"].append("launch_codium")
        time.sleep(8)
    else:
        result["skipped"].append("codium_already_running")

    state = inspect(args.workspace_hint, args.title_substr)
    if state.target is None:
        if list_codium_windows():
            result["error"] = "workspace_window_already_open"
            result["actions"].append("abort_no_second_window")
            STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
            log("result " + json.dumps(result, ensure_ascii=False))
            return result
        launch_codium(args.workspace)
        result["actions"].append("launch_codium_no_window")
        time.sleep(2)
        state = inspect(args.workspace_hint, args.title_substr)
    if state.target is None:
        result["error"] = "no_vscodium_window"
        STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        return result

    activate_window(state.target)
    result["actions"].append(f"activate:{state.target.title}")
    # Cold start: open the activity-bar view immediately. Never deeptask.open.
    command = open_deeptask_sidebar(0)
    result["actions"].append(f"open_sidebar_immediate:{command}")
    for wait_i in range(10):
        state = inspect(args.workspace_hint, args.title_substr)
        if state.sidebar_open:
            break
        command = open_deeptask_sidebar(wait_i)
        result["actions"].append(f"wait_extension:{command}:{wait_i}")
        time.sleep(0.4)

    if state.welcome_only:
        if click_first(state, args.workspace_hint, (0.05, 0.45, 0.45, 0.85)):
            result["actions"].append("click_welcome_recent_workspace")
            time.sleep(2)
            state = inspect(args.workspace_hint, args.title_substr)
        else:
            result["error"] = "workspace_window_already_open"
            result["actions"].append("abort_welcome_no_second_window")
            STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
            log("result " + json.dumps(result, ensure_ascii=False))
            return result

    # Cold start: codium --command first. If the command is not registered yet,
    # click the activity-bar DeepTask icon. Never vscode:// URI (title-bar search).
    # #deeptask-chat-input does not exist until the sidebar webview mounts.
    search_markers = ("要运行的操作", "Go to File", "搜索文件", "Quick Open", "命令面板")
    for attempt in range(10):
        blob = (state.ocr_text or "") + " " + ((state.target.title if state.target else "") or "")
        search_ui = any(s in blob for s in search_markers) and not state.sidebar_open
        if search_ui:
            dismiss_command_ui()
            result["actions"].append(f"search_ui_no_uri:{attempt}")
            time.sleep(0.3)
            state = inspect(args.workspace_hint, args.title_substr)
            continue
        if state.kilo_open and not state.sidebar_open:
            result["actions"].append(f"leave_kilo:{attempt}")
        if state.sidebar_open:
            result["actions"].append("sidebar_open")
            break
        command = open_deeptask_sidebar(attempt)
        result["actions"].append(f"codium_command:{command}:{attempt}")
        time.sleep(1.6)
        state = inspect(args.workspace_hint, args.title_substr)
        if state.sidebar_open:
            result["actions"].append("sidebar_open")
            break
        launched = any("launch_codium" in a for a in result["actions"])
        if launched:
            clicked = click_deeptask_activity_icon(state, attempt)
            result["actions"].append(f"click_activity:{clicked}:{attempt}")
            time.sleep(1.2)
            state = inspect(args.workspace_hint, args.title_substr)
        else:
            result["actions"].append(f"skip_activity_existing_window:{attempt}")
            break
    if not state.sidebar_open:
        result["error"] = "sidebar_not_open"
        STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        log("result " + json.dumps(result, ensure_ascii=False))
        return result

    select_conversation(args.task_id)
    result["actions"].append(f"selectConversation:{args.task_id}")
    time.sleep(0.6)
    # OCR after select is noisy (kilo/DeepTask share glyphs). Re-open the
    # activity-bar view instead of aborting before sendConversationMessage.
    state = inspect(args.workspace_hint, args.title_substr)
    if not state.sidebar_open:
        result["actions"].append("reopen_after_select")
        open_deeptask_sidebar(0)
        time.sleep(1.2)
        state = inspect(args.workspace_hint, args.title_substr)

    sent_ok = False
    launched = any("launch_codium" in a for a in result["actions"])
    for send_i in range(4):
        if not launched:
            send_conversation_message(args.task_id, args.message)
            result["actions"].append(f"uri_only_existing_window:{send_i}")
            time.sleep(1.0)
            sent_ok = True
            break
        if not state.sidebar_open:
            result["actions"].append(f"wait_sidebar_before_send:{send_i}")
            open_deeptask_sidebar(send_i)
            time.sleep(1.2)
            state = inspect(args.workspace_hint, args.title_substr)
        # OCR of DeepTask vs kilo is noisy; never skip send because inspect
        # reported sidebar_not_open after we already opened the view.
        pasted = send_in_composer(state, args.message, args.task_id)
        result["actions"].append(f"send_in_composer:{send_i}:{pasted}")
        if pasted:
            sent_ok = True
            result["actions"].append("skip_uri_after_composer")
            time.sleep(1.0)
            verify = inspect(args.workspace_hint, args.title_substr)
            result["verify_sidebar"] = verify.sidebar_open
            result["verify_focused"] = verify.conversation_focused
            result["shot"] = verify.shot
            state = verify
            break
        send_conversation_message(args.task_id, args.message)
        result["actions"].append(f"sendConversationMessage:{send_i}")
        time.sleep(1.0)
        verify = inspect(args.workspace_hint, args.title_substr)
        result["verify_sidebar"] = verify.sidebar_open
        result["verify_focused"] = verify.conversation_focused
        result["shot"] = verify.shot
        if verify.conversation_focused and verify.sidebar_open:
            sent_ok = True
            state = verify
            break
        result["actions"].append(f"send_unconfirmed:{send_i}")
        state = verify
    result["ok"] = bool(sent_ok)
    if not sent_ok:
        result["error"] = "send_unconfirmed" if state.sidebar_open else "sidebar_not_open"
    STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    log("result " + json.dumps(result, ensure_ascii=False))
    return result


def cmd_status() -> int:
    pid = read_pid()
    print(f"pid={pid or 'none'}")
    print(f"log={LOG_FILE}")
    print(f"state={STATE_FILE}")
    if STATE_FILE.exists():
        print(STATE_FILE.read_text(encoding="utf-8"))
    return 0 if pid else 1


def cmd_stop() -> int:
    pid = read_pid()
    if not pid:
        print("not running")
        if PID_FILE.exists():
            PID_FILE.unlink()
        return 0
    os.kill(pid, signal.SIGTERM)
    for _ in range(20):
        time.sleep(0.1)
        try:
            os.kill(pid, 0)
        except OSError:
            break
    else:
        os.kill(pid, signal.SIGKILL)
    if PID_FILE.exists():
        PID_FILE.unlink()
    log(f"stopped pid={pid}")
    print(f"stopped {pid}")
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    existing = read_pid()
    if existing:
        print(f"already running pid={existing}")
        return 0
    ensure_dirs()
    cmd = [
        sys.executable,
        str(Path(__file__).resolve()),
        "daemon",
        "--on",
        args.on,
        "--in",
        str(args.delay),
        "--message",
        args.message,
        "--task-id",
        args.task_id,
        "--title-substr",
        args.title_substr,
        "--workspace",
        args.workspace,
        "--workspace-hint",
        args.workspace_hint,
    ]
    if args.every:
        cmd.extend(["--every", str(args.every)])
    log_fh = LOG_FILE.open("a", encoding="utf-8")
    proc = subprocess.Popen(
        cmd,
        stdout=log_fh,
        stderr=log_fh,
        start_new_session=True,
        env=display_env(),
        cwd=str(Path(__file__).resolve().parent),
    )
    write_pid(proc.pid)
    log(f"started pid={proc.pid} in={args.delay}s every={args.every or 0}")
    print(f"started pid={proc.pid} delay={args.delay}s log={LOG_FILE}")
    return 0


def cmd_daemon(args: argparse.Namespace) -> int:
    write_pid(os.getpid())
    trigger = getattr(args, "on", TRIGGER_ALL_CLOSED) or TRIGGER_ALL_CLOSED
    log(
        f"daemon begin trigger={trigger} delay={args.delay} every={args.every or 0} "
        f"message={args.message!r} task_id={args.task_id!r}"
    )
    try:
        while True:
            if trigger == TRIGGER_ALL_CLOSED:
                wait_until_all_vscodium_closed(stable_s=float(args.delay or 2))
            elif args.delay > 0:
                log(f"sleep {args.delay}")
                time.sleep(args.delay)
            try:
                ensure_and_send(args)
            except Exception as exc:  # noqa: BLE001
                log(f"ERROR {type(exc).__name__}: {exc}")
            if trigger == TRIGGER_ALL_CLOSED:
                cooldown = args.every or 5
                log(f"close-trigger cooldown {cooldown}s then wait for next all-closed")
                time.sleep(cooldown)
                continue
            if not args.every:
                break
            log(f"sleep every {args.every}")
            time.sleep(args.every)
    finally:
        if read_pid() == os.getpid() and PID_FILE.exists():
            PID_FILE.unlink()
        log("daemon exit")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="DeepTask GUI self-wake daemon")
    sub = p.add_subparsers(dest="cmd", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument(
        "--on",
        choices=(TRIGGER_ALL_CLOSED, TRIGGER_TIMER),
        default=TRIGGER_ALL_CLOSED,
        help="all-windows-closed: fire after every VSCodium window is gone. timer: fire after --in seconds.",
    )
    common.add_argument("--in", dest="delay", type=int, default=2)
    common.add_argument("--every", type=int, default=0)
    common.add_argument("--message", default=DEFAULT_MESSAGE)
    common.add_argument("--task-id", default=DEFAULT_TASK_ID)
    common.add_argument("--title-substr", default=DEFAULT_TITLE)
    common.add_argument("--workspace", default=DEFAULT_WORKSPACE)
    common.add_argument("--workspace-hint", default=DEFAULT_WORKSPACE_HINT)
    sub.add_parser("start", parents=[common])
    sub.add_parser("stop")
    sub.add_parser("status")
    sub.add_parser("once", parents=[common])
    sub.add_parser("daemon", parents=[common])
    return p


def main() -> int:
    args = build_parser().parse_args()
    if args.cmd == "start":
        return cmd_start(args)
    if args.cmd == "stop":
        return cmd_stop()
    if args.cmd == "status":
        return cmd_status()
    if args.cmd == "once":
        args.delay = 0
        args.every = 0
        ensure_and_send(args)
        return 0
    if args.cmd == "daemon":
        return cmd_daemon(args)
    return 2


if __name__ == "__main__":
    sys.exit(main())
