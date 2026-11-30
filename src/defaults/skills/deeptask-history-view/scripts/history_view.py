#!/usr/bin/env python3
"""Bounded DeepTask conversation history lookup.

Never print a full ui_messages.json / api_conversation_history.json dump.
Search taskHistory.json and extract a capped transcript from ui_messages.json.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Iterator

PUBLISHER_NAME = "deeptask.deeptask"
LEGACY_PUBLISHER_NAMES = ("kilocode.kilo-code", "rooveterinaryinc.roo-code")
INDEX_NAME = "taskHistory.json"
UI_NAME = "ui_messages.json"
API_NAME = "api_conversation_history.json"

USER_SAYS = {"task", "user_feedback"}
ASSISTANT_SAYS = {"text", "completion_result", "error"}
TOOL_ASKS = {"command", "tool", "followup", "browser_action_launch", "use_mcp_server"}
TOOL_SAYS = {"command_output", "browser_action", "browser_action_result", "mcp_server_response", "subtask_result"}
DEFAULT_KINDS = ("user", "assistant")
DEFAULT_SEARCH_LIMIT = 20
DEFAULT_LAST = 30
DEFAULT_MAX_MSG_CHARS = 800
DEFAULT_MAX_CHARS = 12000
MAX_STDOUT_CHARS = 16000

SETTINGS_CANDIDATES = (
    Path.home() / ".config/VSCodium/User/settings.json",
    Path.home() / ".config/Code/User/settings.json",
    Path.home() / ".config/Cursor/User/settings.json",
)

GLOBAL_STORAGE_PARENTS = (
    Path.home() / ".config/VSCodium/User/globalStorage",
    Path.home() / ".config/Code/User/globalStorage",
    Path.home() / ".config/Cursor/User/globalStorage",
    Path.home() / ".vscode-oss/User/globalStorage",
)


def eprint(*args: Any) -> None:
    print(*args, file=sys.stderr)


def strip_json_comments(raw: str) -> str:
    raw = re.sub(r"/\*.*?\*/", "", raw, flags=re.S)
    raw = re.sub(r"//.*?$", "", raw, flags=re.M)
    return raw


def read_json_object(path: Path) -> dict[str, Any] | None:
    try:
        raw = path.read_text(encoding="utf-8")
    except OSError:
        return None
    try:
        data = json.loads(raw)
    except json.JSONDecodeError:
        try:
            data = json.loads(strip_json_comments(raw))
        except json.JSONDecodeError:
            return None
    return data if isinstance(data, dict) else None


def custom_storage_paths() -> list[Path]:
    found: list[Path] = []
    for settings in SETTINGS_CANDIDATES:
        data = read_json_object(settings)
        if not data:
            continue
        for key in ("deeptask.customStoragePath", "kilo-code.customStoragePath", "roo-cline.customStoragePath"):
            value = data.get(key)
            if isinstance(value, str) and value.strip():
                found.append(Path(os.path.expanduser(value.strip())))
    return found


def candidate_roots() -> list[Path]:
    roots: list[Path] = []
    seen: set[str] = set()

    def add(path: Path) -> None:
        resolved = str(path)
        if resolved in seen:
            return
        seen.add(resolved)
        roots.append(path)

    for custom in custom_storage_paths():
        add(custom)
    for parent in GLOBAL_STORAGE_PARENTS:
        add(parent / PUBLISHER_NAME)
        for legacy in LEGACY_PUBLISHER_NAMES:
            add(parent / legacy)
    return roots


def is_history_root(path: Path) -> bool:
    return (path / INDEX_NAME).is_file() or (path / "tasks").is_dir()


def discover_roots(explicit: str | None) -> list[Path]:
    if explicit:
        path = Path(os.path.expanduser(explicit))
        if not is_history_root(path):
            raise SystemExit(f"not a history root: {path}")
        return [path]
    return [path for path in candidate_roots() if is_history_root(path)]


def load_index(root: Path) -> list[dict[str, Any]]:
    index_path = root / INDEX_NAME
    if not index_path.is_file():
        return []
    try:
        data = json.loads(index_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        eprint(f"failed to read {index_path}: {exc}")
        return []
    if not isinstance(data, list):
        return []
    return [item for item in data if isinstance(item, dict) and item.get("id")]


def fmt_ts(ts: Any) -> str:
    try:
        value = int(ts)
    except (TypeError, ValueError):
        return "-"
    if value > 10_000_000_000:
        value = value / 1000.0
    try:
        return datetime.fromtimestamp(value, tz=timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M")
    except (OSError, OverflowError, ValueError):
        return str(ts)


def one_line(text: str, limit: int = 180) -> str:
    compact = re.sub(r"\s+", " ", text).strip()
    if len(compact) <= limit:
        return compact
    return compact[: limit - 1] + "…"


def item_blob(item: dict[str, Any]) -> str:
    parts = [
        str(item.get("id") or ""),
        str(item.get("task") or ""),
        str(item.get("workspace") or ""),
        str(item.get("mode") or ""),
        str(item.get("parentTaskId") or ""),
        str(item.get("rootTaskId") or ""),
        str(item.get("apiConfigName") or ""),
        str(item.get("apiModelId") or ""),
    ]
    return "\n".join(parts).lower()


def match_item(item: dict[str, Any], args: argparse.Namespace) -> bool:
    if args.id and str(item.get("id")) != args.id:
        return False
    if args.workspace:
        workspace = str(item.get("workspace") or "")
        if args.workspace.rstrip("/") not in workspace:
            return False
    if args.mode and str(item.get("mode") or "") != args.mode:
        return False
    if args.status and str(item.get("status") or "") != args.status:
        return False
    if args.query:
        blob = item_blob(item)
        query = args.query.lower()
        if args.regex:
            try:
                if re.search(args.query, blob, flags=re.I) is None:
                    return False
            except re.error as exc:
                raise SystemExit(f"invalid regex: {exc}") from exc
        elif query not in blob:
            return False
    return True


def family_expand(matches: list[dict[str, Any]], index: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id = {str(item.get("id")): item for item in index}
    selected: dict[str, dict[str, Any]] = {str(item.get("id")): item for item in matches}
    changed = True
    while changed:
        changed = False
        for item in list(selected.values()):
            for key in ("parentTaskId", "rootTaskId"):
                related = by_id.get(str(item.get(key) or ""))
                if related and str(related.get("id")) not in selected:
                    selected[str(related.get("id"))] = related
                    changed = True
            item_id = str(item.get("id"))
            for candidate in index:
                if str(candidate.get("parentTaskId") or "") == item_id or str(candidate.get("rootTaskId") or "") == item_id:
                    cid = str(candidate.get("id"))
                    if cid not in selected:
                        selected[cid] = candidate
                        changed = True
    return sorted(selected.values(), key=lambda item: int(item.get("ts") or 0), reverse=True)


def iter_json_array(path: Path) -> Iterator[Any]:
    decoder = json.JSONDecoder()
    with path.open("r", encoding="utf-8") as handle:
        buf = ""
        started = False
        while True:
            chunk = handle.read(1024 * 1024)
            if chunk:
                buf += chunk
            buf = buf.lstrip()
            if not started:
                if not buf:
                    if not chunk:
                        return
                    continue
                if buf[0] != "[":
                    raise json.JSONDecodeError("expected JSON array", buf[:80], 0)
                buf = buf[1:].lstrip()
                started = True
            progressed = False
            while buf:
                buf = buf.lstrip()
                if not buf:
                    break
                if buf[0] == "]":
                    return
                if buf[0] == ",":
                    buf = buf[1:]
                    progressed = True
                    continue
                try:
                    obj, idx = decoder.raw_decode(buf)
                except json.JSONDecodeError:
                    break
                yield obj
                buf = buf[idx:]
                progressed = True
            if not chunk and not progressed:
                return


def stream_selected_messages(
    task_dir: Path,
    kinds: Iterable[str],
    query: str | None,
    last: int,
    offset: int,
) -> tuple[list[tuple[int, dict[str, Any], str]], int, int]:
    """Stream ui_messages.json and keep only the tail window.

    --last/--offset count from the end so a 60MB transcript never lands in RAM.
    """
    from collections import deque

    path = task_dir / UI_NAME
    if not path.is_file():
        return [], 0, 0
    wanted = set(kinds)
    keep = max(last, 0) + max(offset, 0)
    window: deque[tuple[int, dict[str, Any], str]] = deque(maxlen=keep or None)
    total = 0
    rows = 0
    try:
        for obj in iter_json_array(path):
            rows += 1
            if not isinstance(obj, dict):
                continue
            kind = classify(obj)
            if kind is None or kind not in wanted:
                continue
            if query:
                blob = (
                    message_text(obj)
                    + " "
                    + str(obj.get("say") or "")
                    + " "
                    + str(obj.get("ask") or "")
                ).lower()
                if query.lower() not in blob:
                    continue
            total += 1
            window.append((rows - 1, obj, kind))
    except (OSError, json.JSONDecodeError) as exc:
        eprint(f"failed to stream {path}: {exc}")
        return [], 0, rows
    selected = list(window)
    if offset > 0:
        selected = selected[:-offset] if offset < len(selected) else []
    if last > 0:
        selected = selected[-last:]
    return selected, total, rows


def classify(message: dict[str, Any]) -> str | None:
    say = message.get("say")
    ask = message.get("ask")
    if say in USER_SAYS:
        return "user"
    if say in ASSISTANT_SAYS:
        return "assistant"
    if say == "reasoning":
        return "reasoning"
    if ask in TOOL_ASKS or say in TOOL_SAYS:
        return "tool"
    return None


def message_text(message: dict[str, Any]) -> str:
    raw = message.get("text")
    if not isinstance(raw, str):
        raw = ""
    stripped = raw.strip()
    if stripped.startswith("{") and stripped.endswith("}"):
        try:
            parsed = json.loads(stripped)
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, dict):
            for key in ("text", "feedback", "content", "command", "path", "result"):
                value = parsed.get(key)
                if isinstance(value, str) and value.strip():
                    return value
            request = parsed.get("request")
            if isinstance(request, str) and request.strip():
                return request
    return raw


def looks_like_binary_payload(text: str) -> bool:
    if "data:image" in text[:200] or "base64," in text[:200]:
        return True
    if len(text) > 4000 and re.search(r"[A-Za-z0-9+/]{400,}={0,2}", text):
        return True
    return False


def render_message(message: dict[str, Any], kind: str, max_msg_chars: int) -> str:
    ts = fmt_ts(message.get("ts"))
    label = message.get("say") or message.get("ask") or message.get("type") or kind
    text = message_text(message)
    notes: list[str] = []
    images = message.get("images")
    if isinstance(images, list) and images:
        notes.append(f"{len(images)} images omitted")
    if looks_like_binary_payload(text):
        text = "[binary/base64 payload omitted]"
        notes.append("payload stripped")
    text = text.strip() or "(empty)"
    if len(text) > max_msg_chars:
        text = text[: max_msg_chars - 1] + "…"
        notes.append(f"truncated to {max_msg_chars} chars")
    header = f"{ts}  {kind}/{label}"
    if notes:
        header += "  [" + "; ".join(notes) + "]"
    return f"{header}\n{text}"


def cap_output(text: str, max_chars: int) -> str:
    if len(text) <= max_chars:
        return text
    omitted = len(text) - max_chars
    return text[: max_chars - 80].rstrip() + f"\n\n[output truncated: {omitted} chars omitted. Page with --last/--offset.]"


def cmd_roots(args: argparse.Namespace) -> int:
    roots = discover_roots(args.root)
    if not roots:
        print("no DeepTask history roots found")
        return 1
    lines = ["# DeepTask history roots"]
    for root in roots:
        index = root / INDEX_NAME
        tasks = root / "tasks"
        n_tasks = sum(1 for _ in tasks.iterdir()) if tasks.is_dir() else 0
        size = index.stat().st_size if index.is_file() else 0
        lines.append(f"- {root}")
        lines.append(f"  taskHistory.json bytes={size}  task dirs={n_tasks}")
    print(cap_output("\n".join(lines), args.max_chars))
    return 0


def summarize_item(item: dict[str, Any], root: Path) -> str:
    task_id = str(item.get("id"))
    task_dir = root / "tasks" / task_id
    ui = task_dir / UI_NAME
    api = task_dir / API_NAME
    ui_size = ui.stat().st_size if ui.is_file() else 0
    api_size = api.stat().st_size if api.is_file() else 0
    parent = item.get("parentTaskId") or "-"
    status = item.get("status") or "-"
    mode = item.get("mode") or "-"
    workspace = item.get("workspace") or "-"
    cost = item.get("totalCost")
    tokens_in = item.get("tokensIn")
    tokens_out = item.get("tokensOut")
    lines = [
        f"{fmt_ts(item.get('ts'))}  {mode}  {task_id}",
        f"workspace: {workspace}",
        f"status: {status}  parent: {parent}  cost: {cost}  tokens: {tokens_in}/{tokens_out}",
        f"files: ui_messages={ui_size}B  api_conversation_history={api_size}B",
        f"task: {one_line(str(item.get('task') or ''), 240)}",
    ]
    return "\n".join(lines)


def cmd_search(args: argparse.Namespace) -> int:
    roots = discover_roots(args.root)
    if not roots:
        print("no DeepTask history roots found")
        return 1
    blocks: list[str] = []
    total_matches = 0
    for root in roots:
        index = load_index(root)
        matched = [item for item in index if match_item(item, args)]
        if args.family:
            matched = family_expand(matched, index)
        matched.sort(key=lambda item: int(item.get("ts") or 0), reverse=True)
        total_matches += len(matched)
        limited = matched[: args.limit]
        header = f"## {root}\nscanned={len(index)} matches={len(matched)} shown={len(limited)}"
        body = [header]
        for i, item in enumerate(limited, 1):
            body.append(f"\n{i}. {summarize_item(item, root)}")
        if len(matched) > len(limited):
            body.append(f"\n[{len(matched) - len(limited)} more matches omitted; raise --limit]")
        blocks.append("\n".join(body))
    report = "# DeepTask history search\n\n" + "\n\n".join(blocks)
    if args.format == "json":
        payload = []
        for root in roots:
            index = load_index(root)
            matched = [item for item in index if match_item(item, args)]
            if args.family:
                matched = family_expand(matched, index)
            matched.sort(key=lambda item: int(item.get("ts") or 0), reverse=True)
            payload.append(
                {
                    "root": str(root),
                    "matches": [
                        {
                            "id": item.get("id"),
                            "ts": item.get("ts"),
                            "mode": item.get("mode"),
                            "workspace": item.get("workspace"),
                            "status": item.get("status"),
                            "parentTaskId": item.get("parentTaskId"),
                            "task": one_line(str(item.get("task") or ""), 240),
                        }
                        for item in matched[: args.limit]
                    ],
                }
            )
        report = json.dumps(payload, ensure_ascii=False, indent=2)
    print(cap_output(report, args.max_chars))
    return 0 if total_matches else 2


def resolve_item(roots: list[Path], task_id: str) -> tuple[Path, dict[str, Any]] | None:
    for root in roots:
        for item in load_index(root):
            if str(item.get("id")) == task_id:
                return root, item
        task_dir = root / "tasks" / task_id
        if task_dir.is_dir():
            return root, {"id": task_id, "task": "(missing from taskHistory.json)"}
    return None


def cmd_show(args: argparse.Namespace) -> int:
    roots = discover_roots(args.root)
    resolved = resolve_item(roots, args.id)
    if not resolved:
        print(f"conversation not found: {args.id}")
        return 2
    root, item = resolved
    task_dir = root / "tasks" / args.id
    ui_path = task_dir / UI_NAME
    if not ui_path.is_file():
        print(f"missing {ui_path}")
        return 2
    kinds = tuple(k.strip() for k in args.kinds.split(",") if k.strip()) or DEFAULT_KINDS
    last = args.last if args.last > 0 else DEFAULT_LAST
    offset = max(args.offset, 0)
    window, total, rows = stream_selected_messages(task_dir, kinds, args.query, last, offset)
    lines = [
        f"# Conversation {args.id}",
        summarize_item(item, root),
        f"ui_messages rows={rows}  selected={total}  shown={len(window)}  kinds={','.join(kinds)}  last={last}  offset={offset}",
        "Do not read_file this JSON into the main session; page with --last/--offset/--query.",
        "",
    ]
    for index, message, kind in window:
        lines.append(f"[{index}] {render_message(message, kind, args.max_msg_chars)}")
        lines.append("")
    omitted = max(total - offset - len(window), 0)
    if omitted:
        lines.append(f"[{omitted} older selected rows omitted; raise --last or page with --offset]")
    print(cap_output("\n".join(lines).rstrip(), args.max_chars))
    return 0


def build_parser() -> argparse.ArgumentParser:
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument("--root", help="Override history storage root")
    shared.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, help="Cap total stdout")

    parser = argparse.ArgumentParser(description="Bounded DeepTask history lookup")
    sub = parser.add_subparsers(dest="cmd", required=True)

    roots = sub.add_parser("roots", help="List discovered history roots", parents=[shared])
    roots.set_defaults(func=cmd_roots)

    search = sub.add_parser("search", help="Search taskHistory.json", parents=[shared])
    search.add_argument("--query", help="Substring match on id/task/workspace/mode")
    search.add_argument("--regex", action="store_true", help="Treat --query as regex")
    search.add_argument("--id", help="Exact conversation id")
    search.add_argument("--workspace", help="Workspace path substring")
    search.add_argument("--mode", help="Exact mode slug")
    search.add_argument("--status", help="Exact status (active/completed/delegated)")
    search.add_argument("--limit", type=int, default=DEFAULT_SEARCH_LIMIT)
    search.add_argument("--family", action="store_true", help="Include parent/child conversations")
    search.add_argument("--format", choices=("md", "json"), default="md")
    search.set_defaults(func=cmd_search)

    show = sub.add_parser("show", help="Extract a bounded ui_messages transcript", parents=[shared])
    show.add_argument("--id", required=True, help="Conversation / task id")
    show.add_argument("--kinds", default=",".join(DEFAULT_KINDS), help="user,assistant,tool,reasoning")
    show.add_argument("--query", help="Keep selected rows whose text contains this substring")
    show.add_argument("--last", type=int, default=DEFAULT_LAST, help="Max selected rows to print")
    show.add_argument("--offset", type=int, default=0, help="Skip this many selected rows")
    show.add_argument("--max-msg-chars", type=int, default=DEFAULT_MAX_MSG_CHARS)
    show.set_defaults(func=cmd_show)
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.max_chars > MAX_STDOUT_CHARS:
        args.max_chars = MAX_STDOUT_CHARS
    try:
        return int(args.func(args))
    except BrokenPipeError:
        return 0


if __name__ == "__main__":
    sys.exit(main())
