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
import tempfile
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


def pid_path(task_id: str = "") -> Path:
    tid = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in (task_id or "").strip())
    if tid:
        return CACHE / f"daemon-{tid}.pid"
    return PID_FILE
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
OPEN_SIDEBAR_COMMAND = "deeptask.focusPanel"
OPEN_SIDEBAR_COMMANDS = (
    "deeptask.focusPanel",
)
DEEPTASK_MARKERS = ("DEEPTASK", "DeepTask", "Deeptask", "新任务")
KILO_MARKERS = ("KILO CODE", "Kilo Code", "KiloCode", "KILOCODE")
SEARCH_UI_MARKERS = ("要运行的操作", "Go to File", "搜索文件", "Quick Open", "命令面板")
PALETTE_MARKERS = ("要运行的操作", "命令面板")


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


def tessdata_prefix() -> str | None:
    """Return a tessdata dir that actually has traineddata, else None.

    A stale TESSDATA_PREFIX (missing/empty dir) makes tesseract print
    nothing. inspect() then reports ocr_len=0 and treats the sidebar as closed.
    """
    candidates: list[Path] = []
    env_val = os.environ.get("TESSDATA_PREFIX")
    if env_val:
        candidates.append(Path(env_val))
        candidates.append(Path(env_val) / "tessdata")
    candidates.extend(
        [
            Path.home() / ".local/share/tessdata",
            Path.home() / ".local/share/tessdata/tessdata",
            Path("/usr/share/tesseract-ocr/5/tessdata"),
            Path("/usr/share/tesseract-ocr/4.00/tessdata"),
            Path("/usr/share/tessdata"),
        ]
    )
    seen: set[str] = set()
    for path in candidates:
        key = str(path)
        if key in seen:
            continue
        seen.add(key)
        if path.is_dir() and any(path.glob("*.traineddata")):
            return str(path)
    return None


def display_env() -> dict[str, str]:
    env = os.environ.copy()
    env.setdefault("DISPLAY", DISPLAY_DEFAULT)
    xauth = Path.home() / ".Xauthority"
    if xauth.exists():
        env.setdefault("XAUTHORITY", str(xauth))
    prefix = tessdata_prefix()
    if prefix:
        env["TESSDATA_PREFIX"] = prefix
    else:
        env.pop("TESSDATA_PREFIX", None)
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
    ocr_empty: bool = False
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


def read_cmdline(pid: int) -> str:
    cmdline = Path(f"/proc/{pid}/cmdline")
    if not cmdline.exists():
        return ""
    return cmdline.read_bytes().replace(b"\x00", b" ").decode("utf-8", "replace")


def cmdline_task_id(raw: str) -> str:
    parts = raw.split()
    for i, part in enumerate(parts):
        if part == "--task-id" and i + 1 < len(parts):
            return parts[i + 1]
        if part.startswith("--task-id="):
            return part.split("=", 1)[1]
    return ""


def require_task_id(args: argparse.Namespace) -> str:
    """Current conversation id only. Never a hardcoded sibling id."""
    tid = (getattr(args, "task_id", None) or "").strip()
    if not tid:
        print(
            "error: --task-id required (this conversation id; never hardcode)",
            file=sys.stderr,
        )
        return ""
    return tid


def read_pid(task_id: str = "") -> int | None:
    path = pid_path(task_id)
    if not path.exists():
        return None
    try:
        pid = int(path.read_text().strip())
    except ValueError:
        return None
    if pid <= 1:
        return None
    try:
        os.kill(pid, 0)
    except OSError:
        return None
    raw = read_cmdline(pid)
    if raw and "self_wake.py" not in raw:
        return None
    bound = cmdline_task_id(raw)
    if task_id and bound and bound != task_id:
        return None
    return pid


def write_pid(pid: int, task_id: str = "") -> None:
    ensure_dirs()
    pid_path(task_id).write_text(str(pid) + "\n")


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


def iter_self_wake_pids() -> list[int]:
    proc = run(["pgrep", "-u", str(os.getuid()), "-f", "self_wake.py"])
    out: list[int] = []
    for line in proc.stdout.splitlines():
        line = line.strip()
        if not line.isdigit():
            continue
        pid = int(line)
        if pid <= 1 or pid == os.getpid():
            continue
        raw = read_cmdline(pid)
        if "self_wake.py" not in raw:
            continue
        out.append(pid)
    return out


def other_close_owner(my_tid: str, my_pid: int | None = None) -> tuple[int, str] | None:
    """Another all-windows-closed daemon bound to a different conversation."""
    for pid in iter_self_wake_pids():
        if my_pid and pid == my_pid:
            continue
        raw = read_cmdline(pid)
        if "all-windows-closed" not in raw:
            continue
        if " daemon " not in f" {raw} " and not raw.endswith(" daemon") and " daemon --" not in raw:
            if "self_wake.py daemon" not in raw:
                continue
        bound = cmdline_task_id(raw)
        if bound and bound != my_tid:
            return pid, bound
    return None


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
        # tesseract "stdout tsv" often writes nothing to stdout; use a file.
        with tempfile.TemporaryDirectory(prefix="wake-ocr-") as tmp:
            prefix = str(Path(tmp) / "ocr")
            proc = run(
                ["tesseract", str(image), prefix, "-l", lang, "--psm", "6", "tsv"],
                timeout=60,
            )
            tsv_path = Path(prefix + ".tsv")
            if proc.returncode != 0 or not tsv_path.exists():
                continue
            raw_tsv = tsv_path.read_text(encoding="utf-8", errors="replace")
        if not raw_tsv.strip():
            continue
        lines = raw_tsv.splitlines()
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


def ocr_blob(state: UiState) -> str:
    title = (state.target.title if state.target else "") or ""
    return (state.ocr_text or "") + " " + title


def search_ui_open(state: UiState) -> bool:
    blob = ocr_blob(state)
    return any(s in blob for s in SEARCH_UI_MARKERS)


def command_palette_open(state: UiState) -> bool:
    blob = state.ocr_text or ""
    return any(s in blob for s in PALETTE_MARKERS)


def open_deeptask_sidebar(attempt: int = 0) -> str:
    """Open DeepTask sidebar via VSCodium IPC after the window exists.

    #deeptask-chat-input is a webview DOM id and does not exist until the
    sidebar mounts. vscode:// URIs and `codium --command` without a CLI
    socket land in the title-bar search and never stop typing. Skip the
    CLI when no socket exists.
    """
    command = OPEN_SIDEBAR_COMMAND
    if not cli_ready():
        log("skip_codium_command_no_ipc")
        return f"skip_no_ipc:{command}"
    run(
        [CODIUM_BIN, "--reuse-window", "--command", command],
        timeout=15,
    )
    return command


def open_deeptask_via_palette(workspace_hint: str = "", title_substr: str = "") -> str:
    """Open DeepTask from the command palette by exact command id.

    Paste only after OCR shows the command palette. Title-bar Quick Open
    looks similar; pasting there floods the top bar and never opens the
    sidebar. Never scan activity-bar Y slots.
    """
    command = OPEN_SIDEBAR_COMMANDS[0]
    dismiss_command_ui()
    hotkey("ctrl+shift+p")
    time.sleep(0.5)
    state = inspect(workspace_hint, title_substr)
    if not command_palette_open(state):
        dismiss_command_ui()
        log("skip_palette_not_open")
        return "skip_titlebar"
    paste_text(command)
    time.sleep(0.3)
    run(["xdotool", "key", "--clearmodifiers", "Return"])
    time.sleep(0.45)
    dismiss_command_ui()
    return command


def click_deeptask_activity_icon(state: UiState, attempt: int) -> str:
    """Click only an OCR-hit DeepTask activity-bar label.

    Never click guessed Y slots. Explorer/Search sit in the first slots, so
    slot scanning opens the wrong view and looks like a slow icon-by-icon tour.
    """
    del attempt
    if not state.target:
        return "no_window"
    win = state.target
    region = (0.0, 0.0, 0.12, 0.55)
    for marker in DEEPTASK_MARKERS:
        hits = find_boxes(state.words, marker, region, win)
        if hits:
            click_window(win, int(hits[0].cx), int(hits[0].cy))
            return "ocr"
    return "no_ocr"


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


def select_conversation(task_id: str) -> str:
    """Switch the left-rail chat by the daemon-bound id. Never OCR-click.

    Folder-name clicks start a new conversation. Cold-start --open-url
    without CLI IPC lands in the title-bar search. Wait for the socket,
    then open the URI once. Never steal another conversation's bind.
    """
    if not task_id:
        return "skip_empty"
    if not wait_cli_ipc(8.0):
        log("skip_select_no_ipc")
        return "skip_no_ipc"
    uri = f"{SELECT_URI}?id={task_id}"
    log(f"select conversation id={task_id}")
    run(
        [CODIUM_BIN, "--reuse-window", "--open-url", uri],
        timeout=15,
    )
    time.sleep(0.8)
    return "uri"


def send_conversation_message(task_id: str, message: str) -> str:
    """Send the wake phrase via sendConversationMessage URI, never clipboard."""
    from urllib.parse import quote

    if not task_id or not message:
        return "skip_empty"
    if not cli_ready():
        log("skip_send_no_ipc")
        return "skip_no_ipc"
    uri = f"{SEND_URI}?id={quote(task_id, safe='')}&text={quote(message, safe='')}"
    log(f"sendConversationMessage id={task_id}")
    run(
        [CODIUM_BIN, "--reuse-window", "--open-url", uri],
        timeout=15,
    )
    time.sleep(0.8)
    return "uri"


def close_extra_welcome_windows() -> list[str]:
    """One-shot: if a restored workspace window exists, close leftover 欢迎 windows.

    Never loop in the background. Manual VSCodium open must keep restored windows.
    """
    windows = list_codium_windows()
    restored = [w for w in windows if "欢迎" not in (w.title or "")]
    welcomes = [w for w in windows if "欢迎" in (w.title or "")]
    if not restored or not welcomes:
        return []
    closed: list[str] = []
    env = display_env()
    for win in welcomes:
        log(f"close extra welcome window {win.wid} {win.title}")
        subprocess.run(
            ["xdotool", "windowclose", str(win.wid)],
            capture_output=True,
            text=True,
            env=env,
            timeout=5,
        )
        closed.append(win.title)
    return closed


def launch_codium(workspace: str) -> None:
    """Restore the last VSCodium session. Do not pass a folder path.

    `codium <workspace>` opens that folder as an extra window and can cover
    the restored session with an empty 欢迎 window. Bare `codium` uses
    window.restoreWindows=all, which is also what a manual icon click does.
    """
    del workspace  # restore last session; folder path would spawn 欢迎
    existing = list_codium_windows()
    if existing:
        log(
            "skip launch; windows already open: "
            + " | ".join(w.title for w in existing)
        )
        close_extra_welcome_windows()
        return
    log("launch codium restore last session (no folder arg)")
    merged = display_env()
    subprocess.Popen(
        [CODIUM_BIN],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        env=merged,
        start_new_session=True,
    )
    for _ in range(40):
        time.sleep(0.25)
        if list_codium_windows():
            close_extra_welcome_windows()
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
    state.ocr_empty = len(text.strip()) == 0
    blob = text + " " + (state.target.title or "")
    deeptask_ui = any(s in blob for s in DEEPTASK_MARKERS) or any(
        s in blob
        for s in (
            "输入消息",
            "添加上下文",
            "DeepTask 说",
            "Deeptask 说",
            "新对话",
            "后台命令",
            "自动批准",
        )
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
                "ocr_empty": state.ocr_empty,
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


def ocr_contains_message(text: str, message: str) -> bool:
    blob = (text or "").replace(" ", "")
    needle = (message or "").replace(" ", "")
    if not needle:
        return False
    if needle in blob:
        return True
    return len(needle) >= 6 and needle[:6] in blob


def click_composer(state: UiState) -> str:
    """Click the DeepTask sidebar input, not the title-bar search.

    OCR of 「输入消息」hits the window search box. Use the lower-right
    webview instead of activity-bar slots.
    """
    if not state.target:
        return "no_window"
    win = state.target
    x = max(48, int(win.w * 0.78))
    y = max(48, int(win.h * 0.90))
    click_window(win, x, y)
    return f"sidebar_input:{x},{y}"


def clear_composer() -> None:
    """Drop leftover wake-phrase paste so the input box is empty after send."""
    run(["xdotool", "key", "--clearmodifiers", "Escape"])
    time.sleep(0.05)
    run(["xdotool", "key", "--clearmodifiers", "ctrl+a"])
    time.sleep(0.05)
    run(["xdotool", "key", "--clearmodifiers", "BackSpace"])


def send_in_composer(state: UiState, message: str, task_id: str) -> bool:
    """Focus #deeptask-chat-input, paste, submit only if OCR shows the phrase.

    Clicking 「输入消息」hits the title-bar search. Use deeptask.focusChatInput
    then, on miss, click the lower-right sidebar input. Never URI.
    Failed paste must be cleared so URI send does not leave text in the box.
    """
    del task_id
    if not state.target or not message:
        return False
    dismiss_command_ui()
    activate_window(state.target)
    attempts = ["focus", "sidebar_click"]
    for kind in attempts:
        if kind == "focus":
            focus_deeptask()
            state.actions.append("focus_deeptask_chat_input")
        else:
            clicked = click_composer(state)
            state.actions.append(f"click_composer:{clicked}")
        time.sleep(0.15)
        paste_text(message)
        state.actions.append(f"paste_composer:{kind}")
        time.sleep(0.45)
        check = inspect("", "")
        if ocr_contains_message(check.ocr_text, message):
            run(["xdotool", "key", "--clearmodifiers", "Return"])
            state.actions.append("submit_composer")
            dismiss_command_ui()
            return True
        state.actions.append(f"paste_not_in_ocr:{kind}")
        clear_composer()
        state.actions.append(f"clear_composer:{kind}")
    return False


def is_cli_ipc_sock(path: Path) -> bool:
    """CLI pipe only. vscode-*-main.sock is Electron mainIPCHandle."""
    name = path.name
    if name.endswith("-main.sock"):
        return False
    return name.startswith("vscode-ipc-") or name.startswith("vscodium-ipc-")


def cli_ipc_sockets() -> list[Path]:
    """CLI hook is vscode-ipc-*.sock or VSCODE_IPC_HOOK_CLI.

    VSCODE_IPC_HOOK / vscode-*-main.sock is the main process handle.
    Treating it as CLI makes `codium --command` dump into the title bar.
    Never rglob /run/user: that hangs. One directory level only.
    """
    roots: list[Path] = []
    xdg = os.environ.get("XDG_RUNTIME_DIR")
    if xdg:
        roots.append(Path(xdg))
    roots.append(Path(f"/run/user/{os.getuid()}"))
    roots.append(Path("/tmp"))
    seen: set[Path] = set()
    found: list[Path] = []
    for root in roots:
        if not root.is_dir():
            continue
        for pat in ("vscode-ipc-*.sock", "vscodium-ipc-*.sock"):
            for sock in root.glob(pat):
                if sock in seen or not is_cli_ipc_sock(sock):
                    continue
                seen.add(sock)
                found.append(sock)
    proc = Path("/proc")
    for pid in proc.iterdir():
        if not pid.name.isdigit():
            continue
        try:
            cmd = (pid / "cmdline").read_bytes()
        except OSError:
            continue
        if b"codium" not in cmd or b"self_wake" in cmd:
            continue
        try:
            env = (pid / "environ").read_bytes().split(b"\x00")
        except OSError:
            continue
        for item in env:
            if not item.startswith(b"VSCODE_IPC_HOOK_CLI="):
                continue
            sock = Path(item.split(b"=", 1)[1].decode("utf-8", "replace"))
            if sock in seen or not is_cli_ipc_sock(sock):
                continue
            seen.add(sock)
            found.append(sock)
    return found


def codium_cli_status_ok() -> bool:
    """True when `codium --status` can talk to the running instance.

    This machine has no vscode-ipc-*.sock. VSCODE_IPC_HOOK is mainIPCHandle
    (`*-main.sock`) and must not be treated as CLI. --status is the probe.
    """
    proc = run([CODIUM_BIN, "--status"], timeout=8)
    if proc.returncode != 0:
        return False
    out = (proc.stdout or "") + (proc.stderr or "")
    if "Version:" in out or "codium" in out.lower() or "vscode" in out.lower():
        return True
    return bool(out.strip())


def cli_ready() -> bool:
    socks = cli_ipc_sockets()
    if socks:
        log("cli_ipc " + " ".join(str(s) for s in socks))
        return True
    if codium_cli_status_ok():
        log("cli_ready_status")
        return True
    return False


def wait_cli_ipc(timeout_s: float = 25.0) -> bool:
    """Cold start: wait until CLI can reach the instance. Never use main.sock."""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if cli_ready():
            return True
        time.sleep(0.5)
    return False


def ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    ensure_dirs()
    cancel_composition()
    return _ensure_and_send(args)


def _ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    result: dict[str, Any] = {"ts": utc_now(), "ok": False, "skipped": [], "actions": []}
    if not codium_running() and not list_codium_windows():
        launch_codium(args.workspace)
        result["actions"].append("launch_codium")
        for _ in range(16):
            if list_codium_windows():
                break
            time.sleep(0.25)
        close_extra_welcome_windows()
    else:
        result["skipped"].append("codium_already_running")

    state = inspect(args.workspace_hint, args.title_substr)
    if state.target is None:
        wins = list_codium_windows()
        if wins:
            state.target = pick_target(wins, args.workspace_hint)
            result["actions"].append("reuse_existing_window")
        else:
            launch_codium(args.workspace)
            result["actions"].append("launch_codium_no_window")
            for _ in range(16):
                if list_codium_windows():
                    break
                time.sleep(0.25)
            close_extra_welcome_windows()
            state = inspect(args.workspace_hint, args.title_substr)
    if state.target is None:
        result["error"] = "no_vscodium_window"
        STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        return result

    activate_window(state.target)
    result["actions"].append(f"activate:{state.target.title}")
    # Never send workbench.view.extension.deeptask-ActivityBar: it toggles
    # an open panel closed. Click the OCR-hit activity-bar icon first, then
    # SidebarProvider.focus only.
    ipc_ok = wait_cli_ipc(25.0)
    result["actions"].append(f"wait_cli_ipc:{ipc_ok}")
    for wait_i in range(10):
        state = inspect(args.workspace_hint, args.title_substr)
        if state.sidebar_open:
            break
        if search_ui_open(state):
            dismiss_command_ui()
            result["actions"].append(f"search_ui_esc:{wait_i}")
            time.sleep(0.4)
            continue
        icon = click_deeptask_activity_icon(state, wait_i)
        result["actions"].append(f"click_icon:{icon}:{wait_i}")
        if icon == "ocr":
            time.sleep(0.4)
            continue
        if not ipc_ok:
            break
        command = open_deeptask_sidebar(wait_i)
        result["actions"].append(f"wait_extension:{command}:{wait_i}")
        time.sleep(0.4)
    if not state.sidebar_open:
        pal = open_deeptask_via_palette(args.workspace_hint, args.title_substr)
        result["actions"].append(f"palette_open_once:{pal}")
        time.sleep(0.8)
        state = inspect(args.workspace_hint, args.title_substr)
        dismiss_command_ui()

    if state.welcome_only:
        if click_first(state, args.workspace_hint, (0.05, 0.45, 0.45, 0.85)):
            result["actions"].append("click_welcome_recent_workspace")
            time.sleep(0.5)
            state = inspect(args.workspace_hint, args.title_substr)
        else:
            result["error"] = "workspace_window_already_open"
            result["actions"].append("abort_welcome_no_second_window")
            STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
            log("result " + json.dumps(result, ensure_ascii=False))
            return result

    if search_ui_open(state) and not state.sidebar_open:
        dismiss_command_ui()
        result["actions"].append("search_ui_stop")
        state = inspect(args.workspace_hint, args.title_substr)
    if state.sidebar_open:
        result["actions"].append("sidebar_open")
    if not state.sidebar_open:
        # OCR often misses the already-open panel. Keep going: select + send
        # still work once focusPanel has revealed the webview.
        result["actions"].append("ocr_sidebar_unconfirmed")

    selected = select_conversation(args.task_id)
    result["actions"].append(f"selectConversation:{args.task_id}:{selected}")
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
    for send_i in range(4):
        if not state.sidebar_open:
            result["actions"].append(f"wait_sidebar_before_send:{send_i}")
            open_deeptask_sidebar(send_i)
            time.sleep(1.2)
            state = inspect(args.workspace_hint, args.title_substr)
            if not state.sidebar_open:
                result["actions"].append(f"sidebar_still_closed:{send_i}")
                continue
        pasted = send_in_composer(state, args.message, args.task_id)
        result["actions"].append(f"send_in_composer:{send_i}:{pasted}")
        if pasted:
            time.sleep(1.0)
            verify = inspect(args.workspace_hint, args.title_substr)
            result["verify_sidebar"] = verify.sidebar_open
            result["verify_focused"] = verify.conversation_focused
            result["shot"] = verify.shot
            state = verify
            if verify.sidebar_open:
                sent_ok = True
                result["actions"].append("composer_confirmed")
                break
            result["actions"].append(f"composer_unconfirmed:{send_i}")
            continue
        sent_uri = send_conversation_message(args.task_id, args.message)
        result["actions"].append(f"sendConversationMessage:{send_i}:{sent_uri}")
        clear_composer()
        result["actions"].append(f"clear_composer_after_uri:{send_i}")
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


def cmd_status(args: argparse.Namespace | None = None) -> int:
    tid = ""
    if args is not None:
        tid = (getattr(args, "task_id", None) or "").strip()
    pid = read_pid(tid)
    print(f"pid={pid or 'none'}")
    print(f"pid_file={pid_path(tid)}")
    print(f"log={LOG_FILE}")
    print(f"state={STATE_FILE}")
    if STATE_FILE.exists():
        print(STATE_FILE.read_text(encoding="utf-8"))
    return 0 if pid else 1


def cmd_stop(args: argparse.Namespace | None = None) -> int:
    tid = ""
    if args is not None:
        tid = (getattr(args, "task_id", None) or "").strip()
    path = pid_path(tid)
    pid = read_pid(tid)
    if not pid:
        print("not running")
        if path.exists():
            path.unlink()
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
    if path.exists():
        path.unlink()
    log(f"stopped pid={pid} task-id={tid or '-'}")
    print(f"stopped {pid}")
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    tid = require_task_id(args)
    if not tid:
        return 2
    args.task_id = tid
    if getattr(args, "on", "") == TRIGGER_ALL_CLOSED:
        other = other_close_owner(tid)
        if other:
            print(
                f"refuse_steal_close_owner pid={other[0]} bound={other[1]} requested={tid}",
                file=sys.stderr,
            )
            return 2
    existing = read_pid(tid)
    if existing:
        bound = cmdline_task_id(read_cmdline(existing))
        if bound == tid:
            print(f"already running pid={existing} task-id={bound}")
            return 0
        print(
            f"stale_pid_file pid={existing} bound={bound or 'unknown'} requested={tid}",
            file=sys.stderr,
        )
        pid_path(tid).unlink(missing_ok=True)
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
    write_pid(proc.pid, tid)
    log(f"started pid={proc.pid} task-id={tid} in={args.delay}s every={args.every or 0}")
    print(f"started pid={proc.pid} delay={args.delay}s log={LOG_FILE}")
    return 0


def cmd_daemon(args: argparse.Namespace) -> int:
    write_pid(os.getpid(), getattr(args, "task_id", "") or "")
    trigger = getattr(args, "on", TRIGGER_ALL_CLOSED) or TRIGGER_ALL_CLOSED
    log(
        f"daemon begin trigger={trigger} delay={args.delay} every={args.every or 0} "
        f"message={args.message!r} task_id={args.task_id!r}"
    )
    try:
        while True:
            if trigger == TRIGGER_ALL_CLOSED:
                wait_until_all_vscodium_closed(stable_s=float(args.delay or 2))
                other = other_close_owner(str(args.task_id or ""), os.getpid())
                if other:
                    log(
                        f"skip_close_owned_by pid={other[0]} task-id={other[1]}"
                    )
                    cooldown = args.every or 5
                    time.sleep(cooldown)
                    continue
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
        tid = getattr(args, "task_id", "") or ""
        if read_pid(tid) == os.getpid() and pid_path(tid).exists():
            pid_path(tid).unlink()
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
    common.add_argument(
        "--task-id",
        default=DEFAULT_TASK_ID,
        help="Current conversation id. Required. Never hardcode a sibling id.",
    )
    common.add_argument("--title-substr", default=DEFAULT_TITLE)
    common.add_argument("--workspace", default=DEFAULT_WORKSPACE)
    common.add_argument("--workspace-hint", default=DEFAULT_WORKSPACE_HINT)
    sub.add_parser("start", parents=[common])
    sub.add_parser("stop", parents=[common])
    sub.add_parser("status", parents=[common])
    sub.add_parser("once", parents=[common])
    sub.add_parser("daemon", parents=[common])
    return p


def main() -> int:
    args = build_parser().parse_args()
    if args.cmd == "start":
        return cmd_start(args)
    if args.cmd == "stop":
        return cmd_stop(args)
    if args.cmd == "status":
        return cmd_status(args)
    if args.cmd == "once":
        if not require_task_id(args):
            return 2
        args.delay = 0
        args.every = 0
        ensure_and_send(args)
        return 0
    if args.cmd == "daemon":
        if not require_task_id(args):
            return 2
        return cmd_daemon(args)
    return 2


if __name__ == "__main__":
    sys.exit(main())
