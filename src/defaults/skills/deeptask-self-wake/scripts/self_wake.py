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


def pid_slug(value: str) -> str:
    return "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in (value or "").strip())


def pid_path(task_id: str = "", trigger: str = "") -> Path:
    tid = pid_slug(task_id)
    on = pid_slug(trigger)
    if tid and on:
        return CACHE / f"daemon-{tid}-{on}.pid"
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
TRIGGER_TEXT_EDITOR = "text-editor"
DISPLAY_DEFAULT = ":1"
CODIUM_BIN = shutil.which("codium") or "/usr/bin/codium"
TESSDATA_HINTS = ("chi_sim+eng", "eng+chi_sim", "chi_sim", "eng")
# kilo-code.focusChatInput also claims ctrl+shift+a; never send that chord.
FOCUS_COMMAND = "deeptask.focusChatInput"
FOCUS_KEY = "ctrl+alt+shift+d"
SELECT_COMMAND = "deeptask.selectConversation"
# deeptask.open is plusButtonClicked (new editor tab), not the sidebar.
# SidebarProvider.focus is a no-op until the webview exists. The activity-bar
# container command toggles — send it at most once, then only wait/click.
OPEN_SIDEBAR_COMMAND = "deeptask.focusPanel"
OPEN_SIDEBAR_COMMANDS = (
    "deeptask.focusPanel",
)
ACTIVITY_BAR_COMMAND = "workbench.view.extension.deeptask-ActivityBar"
DEEPTASK_MARKERS = ("DEEPTASK", "DeepTask", "Deeptask", "新任务")
# Activity-bar icon OCR of "DeepTask" is not the sidebar. Require panel copy.
SIDEBAR_PANEL_MARKERS = (
    "输入消息",
    "添加上下文",
    "DeepTask 说",
    "Deeptask 说",
    "新对话",
    "后台命令",
    "自动批准",
    "新任务",
)
KILO_MARKERS = ("KILO CODE", "Kilo Code", "KiloCode", "KILOCODE")
SEARCH_UI_MARKERS = ("要运行的操作", "Go to File", "搜索文件", "Quick Open", "命令面板")
PALETTE_MARKERS = ("要运行的操作", "命令面板")


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def ensure_dirs() -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    SHOT_DIR.mkdir(parents=True, exist_ok=True)


def log(msg: str) -> None:
    """File-only. stdout of `start` must begin with pid= for the left rail."""
    ensure_dirs()
    line = f"{datetime.now().astimezone().isoformat()} {msg}"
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
    pid: int = 0


# Hidden singleton / splash surfaces stay after the editor closes (20x20, 400x400).
# Treating them as open windows makes launch_codium skip --reuse-window.
MIN_REAL_WINDOW_WIDTH = 800
MIN_REAL_WINDOW_HEIGHT = 500


def is_real_editor_window(win: WindowInfo) -> bool:
    """Ignore hidden singleton/splash surfaces that are not a usable editor."""
    return win.w >= MIN_REAL_WINDOW_WIDTH and win.h >= MIN_REAL_WINDOW_HEIGHT


def is_welcome_window(win: WindowInfo) -> bool:
    """Empty welcome/ghost surfaces are not a restored workspace."""
    title = win.title.strip().lower()
    return "欢迎" in win.title or title.startswith("welcome")


def is_workspace_window(win: WindowInfo) -> bool:
    """A usable restored editor, not a hidden surface or empty welcome page."""
    return is_real_editor_window(win) and not is_welcome_window(win)


def list_workspace_windows() -> list[WindowInfo]:
    return [win for win in list_codium_windows() if is_workspace_window(win)]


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


def cmdline_workspace(raw: str) -> str:
    parts = raw.split()
    for i, part in enumerate(parts):
        if part == "--workspace" and i + 1 < len(parts):
            return str(Path(parts[i + 1]).resolve())
        if part.startswith("--workspace="):
            return str(Path(part.split("=", 1)[1]).resolve())
    return ""


def cmdline_title(raw: str) -> str:
    parts = raw.split()
    for i, part in enumerate(parts):
        if part == "--title-substr" and i + 1 < len(parts):
            return parts[i + 1]
        if part.startswith("--title-substr="):
            return part.split("=", 1)[1]
    return ""


def iter_self_wake_daemons() -> list[tuple[int, str, str, str]]:
    """Live daemons with PID, task-id, workspace, and title from /proc cmdline."""
    found: list[tuple[int, str, str, str]] = []
    proc = Path("/proc")
    if not proc.is_dir():
        return found
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        pid = int(entry.name)
        raw = read_cmdline(pid)
        if "self_wake.py" not in raw:
            continue
        parts = raw.split()
        if "daemon" not in parts:
            continue
        found.append((pid, cmdline_task_id(raw), cmdline_workspace(raw), cmdline_title(raw)))
    return found


def stop_foreign_daemons(
    keep_task_id: str,
    keep_workspace: str = "",
    keep_title: str = "",
) -> list[int]:
    """Report unrelated daemons without terminating any process.

    A daemon cannot infer ownership of another GUI process safely.  PID files and
    cmdline matches are diagnostic evidence only; cleanup is reserved for
    ``cmd_stop`` after a complete identity check of the requested PID.
    """
    keep = (keep_task_id or "").strip()
    workspace = str(Path(keep_workspace).resolve()) if keep_workspace else ""
    me = os.getpid()
    foreign: list[int] = []
    for pid, tid, daemon_workspace, daemon_title in iter_self_wake_daemons():
        if pid == me:
            continue
        if (
            keep
            and tid == keep
            and (not workspace or daemon_workspace == workspace)
            and (not keep_title or daemon_title == keep_title)
        ):
            continue
        foreign.append(pid)
        log(
            f"foreign_daemon_detected pid={pid} task-id={tid or '-'} "
            f"workspace={daemon_workspace or '-'} title={daemon_title or '-'}; no signal sent"
        )
    return foreign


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


def proc_session_info(pid: int) -> tuple[int, int, int, int] | None:
    """Return PPID, process group, session, and start ticks for a live PID."""
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="utf-8")
        closing = stat.rfind(")")
        fields = stat[closing + 2 :].split()
        return int(fields[1]), int(fields[2]), int(fields[3]), int(fields[19])
    except (FileNotFoundError, OSError, ValueError, IndexError):
        return None


def daemon_identity(pid: int, task_id: str, workspace: str = "") -> tuple[bool, str]:
    """Prove that PID is this skill's detached daemon before allowing TERM."""
    raw = read_cmdline(pid)
    parts = raw.split()
    script = str(Path(__file__).resolve())
    normalized_workspace = str(Path(workspace).resolve()) if workspace else ""
    info = proc_session_info(pid)
    reasons: list[str] = []
    if not raw or script not in parts:
        reasons.append("script")
    if "daemon" not in parts:
        reasons.append("daemon")
    if cmdline_task_id(raw) != task_id:
        reasons.append("task-id")
    if not normalized_workspace or cmdline_workspace(raw) != normalized_workspace:
        reasons.append("workspace")
    if info is None:
        reasons.append("proc-stat")
    else:
        ppid, pgrp, session, _ = info
        if ppid <= 1:
            reasons.append(f"ppid={ppid}")
        if pgrp != pid:
            reasons.append(f"pgrp={pgrp}")
        if session != pid:
            reasons.append(f"sid={session}")
    return not reasons, ",".join(reasons) or "matched"


def read_pid(task_id: str = "", trigger: str = "") -> int | None:
    path = pid_path(task_id, trigger)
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
    if task_id and bound != task_id:
        return None
    return pid


def write_pid(pid: int, task_id: str = "", trigger: str = "") -> None:
    ensure_dirs()
    pid_path(task_id, trigger).write_text(str(pid) + "\n")


def list_codium_windows() -> list[WindowInfo]:
    """Enumerate visible windows for both Codium class spellings."""
    wids: list[str] = []
    for class_name in ("VSCodium", "codium"):
        proc = run(["xdotool", "search", "--class", class_name])
        wids.extend(w.strip() for w in proc.stdout.splitlines() if w.strip())
    out: list[WindowInfo] = []
    for wid in dict.fromkeys(wids):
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
        pid_proc = run(["xdotool", "getwindowpid", wid])
        try:
            info.pid = int(pid_proc.stdout.strip())
        except ValueError:
            info.pid = 0
        if not is_real_editor_window(info):
            continue
        out.append(info)
    return out


def window_owner_pid(wid: str) -> int:
    proc = run(["xdotool", "getwindowpid", wid])
    try:
        return int(proc.stdout.strip())
    except ValueError:
        return 0


def audit_pid(pid: int) -> dict[str, str]:
    argv = read_cmdline(pid)
    try:
        cwd = os.readlink(f"/proc/{pid}/cwd")
    except OSError:
        cwd = ""
    info = proc_session_info(pid)
    return {
        "argv": argv,
        "cwd": cwd,
        "ppid": str(info[0] if info else ""),
        "pgrp": str(info[1] if info else ""),
        "sid": str(info[2] if info else ""),
        "start_ticks": str(info[3] if info else ""),
    }


def active_window_id() -> str:
    """X11 active window; empty if none. Not a workspace-path filter."""
    proc = run(["xdotool", "getactivewindow"])
    return proc.stdout.strip()


def ordered_close_windows(
    windows: list[WindowInfo],
    active_wid: str = "",
) -> list[WindowInfo]:
    """Close every real editor window; the currently focused one last.

    Manual close is not bound to the opened folder. Scripted close must not
    match Path(workspace).name against titles (deeptask vs RSI), or the
    focused window is closed first and this process dies with others left.
    """
    if not windows:
        return []
    current = [win for win in windows if active_wid and win.wid == active_wid]
    if not current and len(windows) == 1:
        current = [windows[0]]
    others = [win for win in windows if win not in current]
    return others + current


def wait_until_workspace_windows_visible(
    timeout_s: float = 15.0, poll_s: float = 0.1
) -> list[WindowInfo]:
    """Force-close must see a real workspace window before closing anything.

    Hidden singleton/splash surfaces are not a close target. Wait until at least
    one restored editor is visible, then return those windows.
    """
    deadline = time.time() + max(timeout_s, 0.0)
    last_log = 0.0
    while True:
        windows = list_workspace_windows()
        if windows:
            log(f"workspace windows visible before close: {len(windows)}")
            return windows
        now = time.time()
        if now >= deadline:
            log("timeout waiting for workspace windows before close")
            return list_workspace_windows()
        if now - last_log >= 2:
            log("wait until workspace windows are visible before close")
            last_log = now
        time.sleep(max(poll_s, 0.05))


def cmd_close(args: argparse.Namespace | None = None) -> int:
    """One-shot foreground close: see a real workspace window, then close it."""
    del args
    windows = wait_until_workspace_windows_visible()
    if not windows:
        result = {
            "ok": False,
            "error": "no_workspace_window_visible",
            "closed": [],
            "leftover_term": [],
            "remaining": "none",
        }
        print(json.dumps(result, ensure_ascii=False))
        log("close_result " + json.dumps(result, ensure_ascii=False))
        return 1
    ordered = ordered_close_windows(windows, active_window_id())
    closed: list[dict[str, object]] = []
    for win in ordered:
        pid = win.pid or window_owner_pid(win.wid)
        audit = audit_pid(pid) if pid else {}
        log(
            "close_audit "
            f"wid={win.wid} title={win.title!r} pid={pid or '-'} "
            f"argv={audit.get('argv', '')!r} cwd={audit.get('cwd', '')} "
            f"ppid={audit.get('ppid', '-')} pgrp={audit.get('pgrp', '-')} "
            f"sid={audit.get('sid', '-')}"
        )
        run(["xdotool", "windowclose", win.wid])
        closed.append({"wid": win.wid, "title": win.title, "pid": pid})
    # Do not wait here: this command runs in the window being closed, so a
    # wait-for-gone loop blocks execute_command until the PTY dies. The
    # already-running all-windows-closed hook waits, then TERMs leftover mains.
    result = {
        "ok": True,
        "closed": closed,
        "leftover_term": [],
        "remaining": "deferred_to_hook",
    }
    print(json.dumps(result, ensure_ascii=False))
    log("close_result " + json.dumps(result, ensure_ascii=False))
    return 0


def codium_running() -> bool:
    """Return whether a VSCodium GUI process exists for the current user."""
    proc = run(["pgrep", "-u", str(os.getuid()), "-x", "codium"])
    return proc.returncode == 0 and bool(proc.stdout.strip())


def vscodium_is_open() -> bool:
    """Return whether a visible top-level VSCodium window exists.

    A hidden singleton process can remain after its window closes. Treating that
    process as an open window blocks recovery forever and can leave a stale lock.
    The process is retained for diagnostics; this predicate is deliberately
    window-only and never authorizes killing the process.
    """
    return bool(list_codium_windows())


def wait_until_all_vscodium_closed(poll_s: float = 0.1, stable_s: float = 0.2) -> None:
    """Block until every visible VSCodium window is gone, then debounce."""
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
        time.sleep(max(stable_s, 0.0))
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


def activate_window(win: WindowInfo) -> tuple[bool, str]:
    """Activate a target window without blocking on a WM sync condition."""
    try:
        focused = run(["xdotool", "getwindowfocus"], timeout=2)
        if focused.returncode == 0 and focused.stdout.strip() == win.wid:
            return True, "already focused"
        proc = run(["xdotool", "windowactivate", win.wid], timeout=3)
    except Exception as exc:  # noqa: BLE001
        return False, f"{type(exc).__name__}: {exc}"
    if proc.returncode != 0:
        return False, (proc.stderr or proc.stdout or "xdotool failed").strip()
    time.sleep(0.25)
    return True, ""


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
    del attempt
    command = OPEN_SIDEBAR_COMMAND
    if not cli_ready():
        log("skip_codium_command_no_ipc")
        return f"skip_no_ipc:{command}"
    run(
        [CODIUM_BIN, "--reuse-window", "--command", command],
        timeout=15,
    )
    return command


def open_activity_bar_container() -> str:
    """Create the DeepTask activity-bar container once.

    A second call toggles an opening/open panel closed. Callers must gate.
    """
    command = ACTIVITY_BAR_COMMAND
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
    time.sleep(0.1)
    state = inspect(workspace_hint, title_substr)
    if not command_palette_open(state):
        dismiss_command_ui()
        log("skip_palette_not_open")
        return "skip_titlebar"
    paste_text(command)
    time.sleep(0.1)
    run(["xdotool", "key", "--clearmodifiers", "Return"])
    time.sleep(0.1)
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
    time.sleep(0.1)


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
    time.sleep(0.1)


def select_conversation(task_id: str) -> str:
    """Switch the left-rail chat by command + clipboard. Never OCR, never URI.

    Folder-name clicks start a new conversation. vscode:// URIs land in the
    title-bar search. Put the daemon-bound id on the clipboard, then run
    deeptask.selectConversation with no CLI args so the command reads it.
    """
    if not task_id:
        return "skip_empty"
    if not wait_cli_ipc(8.0):
        log("skip_select_no_ipc")
        return "skip_no_ipc"
    log(f"select conversation id={task_id}")
    clipboard_set(task_id)
    time.sleep(0.1)
    run(
        [CODIUM_BIN, "--reuse-window", "--command", "deeptask.selectConversation"],
        timeout=15,
    )
    time.sleep(0.1)
    return "command"


def send_payload_path() -> Path:
    return CACHE / "send-payload.json"


def send_ack_path(token: str) -> Path:
    safe_token = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in token)
    return CACHE / f"send-ack-{safe_token}.json"


def write_send_payload(task_id: str, message: str, trigger: str = "") -> tuple[Path, str]:
    """Write a tokenized payload; success requires the extension's matching ack."""
    ensure_dirs()
    payload_path = send_payload_path()
    token = f"{os.getpid()}-{time.time_ns()}"
    send_ack_path(token).unlink(missing_ok=True)
    body = {
        "id": task_id,
        "text": message,
        "token": token,
        "createdAt": int(time.time() * 1000),
    }
    if trigger:
        body["trigger"] = trigger
    payload_path.write_text(json.dumps(body, ensure_ascii=False), encoding="utf-8")
    log(f"send payload path={payload_path} id={task_id} token={token} trigger={trigger or '-'}")
    return payload_path, token


def wait_payload_ack(token: str, timeout_s: float = 8.0) -> bool:
    deadline = time.time() + timeout_s
    ack_path = send_ack_path(token)
    while time.time() < deadline:
        try:
            ack = json.loads(ack_path.read_text(encoding="utf-8"))
            if ack.get("token") == token:
                log(f"payload ack token={token} id={ack.get('id', '')}")
                return True
        except (OSError, json.JSONDecodeError):
            pass
        time.sleep(0.25)
    return False


def nudge_send_command(task_id: str, payload_path: Path) -> None:
    """Send the current payload through the explicit extension URI contract.

    file= is the payload path for sendConversationMessage to read. A missing
    file must not become chat text; readSendPayload already returns "".
    """
    uri = (
        "vscode://deeptask.deeptask/sendConversationMessage?"
        f"id={quote(task_id, safe='')}&file={quote(str(payload_path), safe='')}"
    )
    run([CODIUM_BIN, "--reuse-window", "--open-url", uri], timeout=15)


def send_wake_phrase(task_id: str, message: str, token: str) -> str:
    """Trigger send as soon as CLI is ready, then require this round's ack."""
    if not task_id or not message:
        return "skip_empty"
    payload_path = send_payload_path()
    if payload_path.exists() and wait_cli_ipc(8.0):
        nudge_send_command(task_id, payload_path)
    if wait_payload_ack(token, 8.0):
        return "acknowledged"
    log(f"payload_unconfirmed token={token}")
    return "payload_unconfirmed"


def close_extra_welcome_windows() -> list[str]:
    """Keep every user opened VSCodium window alive.

    Welcome page cleanup was unsafe because a manually opened window can also
    have a welcome title while it is restoring a workspace. Automatic wake
    flows must never close user windows.
    """
    return []


_CODIUM_HELPER_MARKERS = (
    "--type=",
    "tsserver.js",
    "typingsInstaller.js",
    "serverWorkerMain",
    "extensionHost",
    "fileWatcher",
    "jsonServerMain",
    "htmlServerMain",
    "cssServerMain",
    "eslintServer",
    "markdown-language-features",
)


def is_codium_gui_main(raw: str) -> bool:
    """True for the Electron GUI main, never renderer/zygote/utility/helpers."""
    parts = raw.split()
    if not parts:
        return False
    if Path(parts[0]).name not in {"codium", "code"}:
        return False
    blob = " ".join(parts)
    return not any(marker in blob for marker in _CODIUM_HELPER_MARKERS)


def iter_codium_gui_mains() -> list[int]:
    """Current-user VSCodium GUI main PIDs from /proc, excluding helpers."""
    found: list[int] = []
    proc = Path("/proc")
    if not proc.is_dir():
        return found
    uid = os.getuid()
    for entry in proc.iterdir():
        if not entry.name.isdigit():
            continue
        try:
            status = (entry / "status").read_text(encoding="utf-8")
        except OSError:
            continue
        uid_line = next((ln for ln in status.splitlines() if ln.startswith("Uid:")), "")
        fields = uid_line.split()
        if len(fields) < 2 or fields[1] != str(uid):
            continue
        raw = read_cmdline(int(entry.name))
        if is_codium_gui_main(raw):
            found.append(int(entry.name))
    return found


def term_leftover_gui_mains_if_headless() -> list[int]:
    """TERM leftover GUI mains only when no real editor window remains.

    Window close does not exit the singleton. A leftover main holding the
    instance lock makes pathless --reuse-window attach and open a welcome window.
    """
    real_wins = [w for w in list_codium_windows() if is_real_editor_window(w)]
    if real_wins:
        log(
            "skip leftover TERM; real editor window still open: "
            + " | ".join(w.title for w in real_wins)
        )
        return []
    mains = iter_codium_gui_mains()
    terminated: list[int] = []
    for pid in mains:
        raw = read_cmdline(pid)
        info = proc_session_info(pid)
        try:
            cwd = os.readlink(f"/proc/{pid}/cwd")
        except OSError:
            cwd = "?"
        log(
            "leftover_gui_main "
            f"pid={pid} argv={raw!r} cwd={cwd} "
            f"ppid={info[0] if info else '-'} pgrp={info[1] if info else '-'} "
            f"sid={info[2] if info else '-'}"
        )
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError as exc:
            log(f"WARN leftover TERM failed pid={pid} err={exc}")
            continue
        terminated.append(pid)
        for _ in range(40):
            time.sleep(0.25)
            if not Path(f"/proc/{pid}").exists():
                log(f"leftover_gui_main exited pid={pid}")
                break
        else:
            log(f"WARN leftover_gui_main still alive after TERM pid={pid}")
    still = iter_codium_gui_mains()
    if still:
        log(f"WARN leftover GUI mains remain after TERM pids={still}")
    return terminated


def launch_codium(workspace: str) -> bool:
    """Attach with pathless --reuse-window so restoreWindows=all is not overridden."""
    import fcntl

    ensure_dirs()
    lock_path = CACHE / "launch.lock"
    with lock_path.open("w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        existing = list_workspace_windows()
        if existing:
            log(
                "skip launch; workspace windows already open: "
                + " | ".join(w.title for w in existing)
            )
            close_extra_welcome_windows()
            return True
        term_leftover_gui_mains_if_headless()
        workspace_hint = str(Path(workspace).expanduser().resolve()) if workspace else ""
        log(
            "launch codium mode=--reuse-window (no path; restoreWindows=all)"
            + (f" workspace_hint={workspace_hint}" if workspace_hint else "")
        )
        merged = display_env()
        proc = subprocess.Popen(
            [CODIUM_BIN, "--reuse-window"],
            stdout=subprocess.DEVNULL,
            stderr=LOG_FILE.open("a", encoding="utf-8"),
            env=merged,
            start_new_session=True,
        )
        log(f"launch cli pid={proc.pid} pgid={os.getpgid(proc.pid)} sid={os.getsid(proc.pid)}")
        for _ in range(40):
            time.sleep(0.25)
            if list_codium_windows():
                owner = ", ".join(f"wid={w.wid} title={w.title}" for w in list_codium_windows())
                log(f"launch window owner={owner}")
                close_extra_welcome_windows()
                return True
        log(f"WARN codium window not seen after --reuse-window pid={proc.pid} rc={proc.poll()}")
        return False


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
    # Icon/title OCR of "DeepTask" is not the sidebar. Require panel copy.
    deeptask_ui = any(s in blob for s in SIDEBAR_PANEL_MARKERS)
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
    """Unused. Wake send is send_wake_phrase (clipboard + Return), never OCR."""
    del state, message, task_id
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


def wait_cli_ipc(timeout_s: float = 8.0) -> bool:
    """Cold start: wait until CLI can reach the instance. Never use main.sock."""
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        if cli_ready():
            return True
        time.sleep(0.1)
    return False


def ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    ensure_dirs()
    cancel_composition()
    return _ensure_and_send(args)


TEXT_EDITOR_CLASSES = (
    "Gedit",
    "gedit",
    "Kate",
    "kate",
    "Mousepad",
    "mousepad",
    "Pluma",
    "pluma",
    "Leafpad",
    "leafpad",
    "TextEditor",
    "org.gnome.TextEditor",
)


def list_text_editor_windows() -> list[str]:
    """Visible non-Codium text editors. Used by the text-editor hook only."""
    wids: list[str] = []
    for cls in TEXT_EDITOR_CLASSES:
        proc = run(["xdotool", "search", "--onlyvisible", "--class", cls])
        wids.extend(wid for wid in proc.stdout.split() if wid)
    return wids


def wait_until_text_editor_rising_edge() -> None:
    """Fire only on a new open: if one is already up, wait until all close first."""
    last_log = 0.0
    if list_text_editor_windows():
        log("text-editor already open; wait until all close before next rising edge")
        while list_text_editor_windows():
            now = time.time()
            if now - last_log >= 10:
                log("wait until text editor windows close")
                last_log = now
            time.sleep(0.2)
    last_log = 0.0
    while not list_text_editor_windows():
        now = time.time()
        if now - last_log >= 10:
            log("wait until a text editor window is open; no payload, no URI")
            last_log = now
        time.sleep(0.2)
    log("text editor rising edge")


def wait_until_workspace_windows_closed(stable_s: float = 0.6) -> None:
    """Block until every real editor window is gone. Do not write payload or URI.

    A single empty poll is not enough: xdotool can miss a still-open window
    during task-end UI churn and would otherwise write a leftover payload.
    """
    last_log = 0.0
    closed_since = 0.0
    while True:
        open_now = any(is_real_editor_window(w) for w in list_codium_windows())
        now = time.time()
        if open_now:
            closed_since = 0.0
            if now - last_log >= 10:
                log("wait until workspace windows are closed; no payload, no URI")
                last_log = now
            time.sleep(0.2)
            continue
        if closed_since <= 0:
            closed_since = now
        if now - closed_since >= stable_s:
            return
        time.sleep(0.2)


def _ensure_and_send(args: argparse.Namespace) -> dict[str, Any]:
    """Cold start only: wait for close, then send-payload.json + pathless --reuse-window.

    Warm windows must not URI-nudge or write payload. That injects into the still-open
    chat, the daemon exits, and close never auto-opens. Extra-message contract is
    payload file + token ack after activate consumes it.
    """
    result: dict[str, Any] = {"ts": utc_now(), "ok": False, "skipped": [], "actions": []}
    trigger = getattr(args, "on", TRIGGER_TIMER) or TRIGGER_TIMER
    if trigger == TRIGGER_TEXT_EDITOR:
        result["actions"].append("wait_until_text_editor_rising_edge")
        wait_until_text_editor_rising_edge()
        if any(is_real_editor_window(w) for w in list_codium_windows()):
            _payload_path, payload_token = write_send_payload(args.task_id, args.message)
            result["actions"].append("write_send_payload")
            sent = send_wake_phrase(args.task_id, args.message, payload_token)
            result["actions"].append(f"send_wake_phrase:{sent}")
            if sent == "acknowledged":
                result["ok"] = True
            else:
                result["error"] = "send_unconfirmed"
            STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
            log("result " + json.dumps(result, ensure_ascii=False))
            return result
        leftover = term_leftover_gui_mains_if_headless()
        if leftover:
            result["actions"].append("term_leftover_gui_mains_if_headless")
        _payload_path, payload_token = write_send_payload(args.task_id, args.message)
        result["actions"].append("write_send_payload")
        launched = launch_codium(args.workspace)
        result["actions"].append("launch_codium")
        if not launched:
            result["error"] = "launch_failed_no_window"
            STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
            return result
        sent = send_wake_phrase(args.task_id, args.message, payload_token)
        result["actions"].append(f"send_wake_phrase:{sent}")
        if sent == "acknowledged":
            result["ok"] = True
        else:
            result["error"] = "send_unconfirmed"
        STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        log("result " + json.dumps(result, ensure_ascii=False))
        return result
    if any(is_real_editor_window(w) for w in list_codium_windows()):
        result["actions"].append("wait_until_workspace_windows_closed")
        wait_until_workspace_windows_closed()
    leftover = term_leftover_gui_mains_if_headless()
    if leftover:
        result["actions"].append("term_leftover_gui_mains_if_headless")
    _payload_path, payload_token = write_send_payload(args.task_id, args.message)
    result["actions"].append("write_send_payload")
    launched = launch_codium(args.workspace)
    result["actions"].append("launch_codium")
    if not launched:
        result["error"] = "launch_failed_no_window"
        STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
        return result
    sent = send_wake_phrase(args.task_id, args.message, payload_token)
    result["actions"].append(f"send_wake_phrase:{sent}")
    if sent == "acknowledged":
        result["ok"] = True
    else:
        result["error"] = "send_unconfirmed"
    STATE_FILE.write_text(json.dumps(result, ensure_ascii=False, indent=2))
    log("result " + json.dumps(result, ensure_ascii=False))
    return result


def iter_hook_pid_files(task_id: str) -> list[tuple[str, Path]]:
    """Return (trigger, pid_path) for this task, including legacy untagged files."""
    tid = pid_slug(task_id)
    found: list[tuple[str, Path]] = []
    seen: set[Path] = set()
    for trigger in TRIGGER_HOOKS:
        path = pid_path(task_id, trigger)
        if path not in seen:
            found.append((trigger, path))
            seen.add(path)
    legacy = pid_path(task_id)
    if legacy not in seen:
        found.append(("", legacy))
    prefix = f"daemon-{tid}-"
    if CACHE.exists():
        for path in sorted(CACHE.glob(f"daemon-{tid}*.pid")):
            if path in seen:
                continue
            name = path.name
            trigger = ""
            if name.startswith(prefix) and name.endswith(".pid"):
                trigger = name[len(prefix) : -4]
            found.append((trigger, path))
            seen.add(path)
    return found


def cmd_status(args: argparse.Namespace | None = None) -> int:
    tid = ""
    trigger = ""
    if args is not None:
        tid = (getattr(args, "task_id", None) or "").strip()
        trigger = str(getattr(args, "on", None) or "")
    alive = False
    if trigger:
        pid = read_pid(tid, trigger)
        print(f"on={trigger} daemon={pid or 'none'} file={pid_path(tid, trigger)}")
        alive = bool(pid)
    else:
        for on, path in iter_hook_pid_files(tid):
            pid = read_pid(tid, on) if on else read_pid(tid)
            print(f"on={on or 'legacy'} daemon={pid or 'none'} file={path}")
            alive = alive or bool(pid)
    print(f"log={LOG_FILE}")
    print(f"state={STATE_FILE}")
    if STATE_FILE.exists():
        # Host treats any stdout substring pid= as a background start. Never dump it.
        print(
            STATE_FILE.read_text(encoding="utf-8")
            .replace("pid=", "daemon=")
            .replace('"pid"', '"daemon"')
        )
    return 0 if alive else 1


def cmd_stop(args: argparse.Namespace | None = None) -> int:
    tid = ""
    workspace = ""
    if args is not None:
        tid = (getattr(args, "task_id", None) or "").strip()
        workspace = str(getattr(args, "workspace", "") or "")
    if not workspace or not Path(workspace).is_absolute():
        print("refusing to stop without an absolute --workspace", file=sys.stderr)
        return 2
    trigger = str(getattr(args, "on", None) or "") if args is not None else ""
    targets = [(trigger, pid_path(tid, trigger))] if trigger else iter_hook_pid_files(tid)
    stopped = 0
    for on, path in targets:
        pid = read_pid(tid, on) if on else read_pid(tid)
        if not pid:
            if path.exists():
                path.unlink()
            continue
        matched, reason = daemon_identity(pid, tid, workspace)
        info = proc_session_info(pid)
        log(
            f"stop_identity pid={pid} task-id={tid or '-'} on={on or 'legacy'} "
            f"matched={matched} reason={reason} "
            f"ppid={info[0] if info else '-'} pgrp={info[1] if info else '-'} "
            f"sid={info[2] if info else '-'} start_ticks={info[3] if info else '-'}"
        )
        if not matched:
            print(f"refusing to stop daemon={pid}: identity mismatch ({reason})", file=sys.stderr)
            return 2
        os.kill(pid, signal.SIGTERM)
        for _ in range(2):
            time.sleep(0.1)
            try:
                os.kill(pid, 0)
            except OSError:
                break
        else:
            print(f"refusing SIGKILL for verified daemon={pid}; leaving process for inspection", file=sys.stderr)
            return 2
        if path.exists():
            path.unlink()
        log(f"stopped pid={pid} task-id={tid or '-'} on={on or 'legacy'}")
        print(f"stopped daemon={pid} on={on or 'legacy'}")
        stopped += 1
    if not stopped:
        print("not running")
    return 0


def cmd_start(args: argparse.Namespace) -> int:
    tid = require_task_id(args)
    if not tid:
        return 2
    err = refuse_close_window_service(args)
    if err:
        print(err, file=sys.stderr)
        return 2
    args.task_id = tid
    workspace = str(Path(getattr(args, "workspace", "") or "").resolve()) if getattr(args, "workspace", "") else ""
    title = str(getattr(args, "title_substr", "") or "")
    detected = stop_foreign_daemons(tid, workspace, title)
    if detected:
        log(f"start left foreign daemons untouched task_id={tid} pids={detected}")
    trigger = getattr(args, "on", TRIGGER_TIMER) or TRIGGER_TIMER
    existing = read_pid(tid, trigger)
    if existing:
        bound = cmdline_task_id(read_cmdline(existing))
        if bound == tid:
            print(f"already_running daemon={existing} task-id={bound} on={trigger}")
            return 0
        print(
            f"stale_pid_file daemon={existing} bound={bound or 'unknown'} requested={tid} on={trigger}",
            file=sys.stderr,
        )
        pid_path(tid, trigger).unlink(missing_ok=True)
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
    write_pid(proc.pid, tid, trigger)
    log(f"started pid={proc.pid} task-id={tid} on={trigger} in={args.delay}s every={args.every or 0}")
    print(f"pid={proc.pid}", flush=True)
    return 0


# Extensible trigger hooks: add a name + persist flag; daemon loop stays generic.
TRIGGER_HOOKS: dict[str, dict[str, Any]] = {
    TRIGGER_TIMER: {"persist": False, "help": "delay then open+send once"},
    TRIGGER_ALL_CLOSED: {
        "persist": True,
        "help": "wait for every real window, then cold-start; stay for next close",
    },
    TRIGGER_TEXT_EDITOR: {
        "persist": True,
        "help": "send into the live chat even if a window is already open; stay for next fire",
    },
}


def cmd_daemon(args: argparse.Namespace) -> int:
    task_id = getattr(args, "task_id", "") or ""
    workspace = str(Path(getattr(args, "workspace", "") or "").resolve()) if getattr(args, "workspace", "") else ""
    title = str(getattr(args, "title_substr", "") or "")
    detected = stop_foreign_daemons(task_id, workspace, title)
    if detected:
        log(f"daemon left foreign daemons untouched task_id={task_id} pids={detected}")
    trigger = getattr(args, "on", TRIGGER_TIMER) or TRIGGER_TIMER
    write_pid(os.getpid(), task_id, trigger)
    trigger = getattr(args, "on", TRIGGER_TIMER) or TRIGGER_TIMER
    hook = TRIGGER_HOOKS.get(trigger, TRIGGER_HOOKS[TRIGGER_TIMER])
    err = refuse_close_window_service(args)
    if err:
        log(err)
        print(err, file=sys.stderr)
        return 2
    log(
        f"daemon begin trigger={trigger} delay={args.delay} every={args.every or 0} "
        f"message={args.message!r} task_id={args.task_id!r}"
    )
    persist = bool(hook.get("persist"))
    try:
        while True:
            if args.delay > 0:
                log(f"sleep {args.delay}")
                time.sleep(args.delay)
            try:
                ensure_and_send(args)
            except Exception as exc:  # noqa: BLE001
                log(f"ERROR {type(exc).__name__}: {exc}")
            if persist and trigger == TRIGGER_TEXT_EDITOR:
                log("persist: wait until text editor windows close, then wait for next open")
                while list_text_editor_windows():
                    time.sleep(0.2)
                continue
            if persist:
                log("persist: wait until a real editor window exists, then wait for next close")
                while not any(is_real_editor_window(w) for w in list_codium_windows()):
                    time.sleep(0.2)
                continue
            if not args.every:
                break
            log(f"sleep every {args.every}")
            time.sleep(args.every)
    finally:
        tid = task_id
        on = getattr(args, "on", TRIGGER_TIMER) or TRIGGER_TIMER
        if read_pid(tid, on) == os.getpid() and pid_path(tid, on).exists():
            pid_path(tid, on).unlink()
        log("daemon exit")
    return 0


def refuse_close_window_service(args: argparse.Namespace) -> str:
    """start/daemon may wait for all windows closed, then cold-start.

    They must not loop reuse-window. Close itself stays one-shot foreground.
    """
    if getattr(args, "every", 0):
        return (
            "error: --every cooldown loops that re-call codium --reuse-window "
            "are forbidden"
        )
    return ""


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="DeepTask detached open-window self-wake")
    sub = p.add_subparsers(dest="cmd", required=True)
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--message", default=DEFAULT_MESSAGE)
    common.add_argument("--task-id", default="", help="Current conversation id. Required.")
    common.add_argument("--title-substr", default=DEFAULT_TITLE)
    common.add_argument("--workspace", default=DEFAULT_WORKSPACE)
    common.add_argument("--workspace-hint", default=DEFAULT_WORKSPACE_HINT)
    common.add_argument(
        "--on",
        default=None,
        choices=tuple(TRIGGER_HOOKS),
        help="Extensible trigger hooks: " + "; ".join(f"{k}: {v['help']}" for k, v in TRIGGER_HOOKS.items())
        + ". Omit on status/stop to list or stop every hook for this task.",
    )
    common.add_argument("--in", dest="delay", type=float, default=0)
    common.add_argument(
        "--every",
        type=float,
        default=0,
        help="Must stay 0. A cooldown loop that keeps calling codium --reuse-window is forbidden.",
    )
    sub.add_parser("once", parents=[common])
    sub.add_parser("start", parents=[common])
    sub.add_parser("daemon", parents=[common])
    sub.add_parser("stop", parents=[common])
    sub.add_parser("status", parents=[common])
    sub.add_parser("close", parents=[common], help="One-shot foreground close: all real windows, focused last.")
    return p


def main() -> int:
    args = build_parser().parse_args()
    if args.cmd == "status":
        return cmd_status(args)
    if args.cmd == "close":
        return cmd_close(args)
    if args.cmd == "stop":
        return cmd_stop(args)
    if not require_task_id(args):
        return 2
    if args.cmd == "once":
        args.on = getattr(args, "on", None) or TRIGGER_TIMER
        args.delay = getattr(args, "delay", 0) or 0
        args.every = 0
        result = ensure_and_send(args)
        return 0 if result.get("ok") else 1
    if args.cmd in ("start", "daemon"):
        err = refuse_close_window_service(args)
        if err:
            print(err, file=sys.stderr)
            return 2
        args.on = getattr(args, "on", None) or TRIGGER_TIMER
        if args.cmd == "start":
            return cmd_start(args)
        return cmd_daemon(args)
    print(f"error: unknown cmd {args.cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
