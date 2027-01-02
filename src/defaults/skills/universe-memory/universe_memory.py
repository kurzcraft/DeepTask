#!/usr/bin/env python3
"""Rebuild and query a local, disposable index for Obsidian memory Markdown.

Markdown remains the source of truth. The SQLite database is a derived cache and
can be deleted and rebuilt at any time.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import tempfile
from datetime import date, datetime
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

SCHEMA_VERSION = 1
DEFAULT_SHOW_MAX_CHARS = 8000
DEFAULT_MEMORY_DIR = Path(os.environ.get(
    "UNIVERSE_MEMORY_DIR", str(Path.home() / "Obsidian" / "宇宙" / "记忆")
))
DB_NAME = "index.sqlite3"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
WIKILINK_RE = re.compile(r"\[\[([^]|#]+)(?:#[^]|]+)?(?:\|[^]]+)?\]\]")
FRONTMATTER_RE = re.compile(r"\A---\s*\n(.*?)\n---\s*(?:\n|\Z)", re.DOTALL)
KEY_RE = re.compile(r"^([^:#][^:]*):(?:\s*)(.*)$")
LIST_ITEM_RE = re.compile(r"^\s+-\s+(.*)$")
CJK_RE = re.compile(r"[\u3400-\u9fff]+")

KNOWN_STATUSES = {"active", "candidate", "superseded", "retracted", "archived"}
KNOWN_TYPES = {"methodology", "engineering", "error", "principle", "research", "general"}


def scalar(value: str):
    value = value.strip()
    if not value:
        return ""
    if (value.startswith("[") and value.endswith("]")):
        return [item.strip().strip("'\"") for item in value[1:-1].split(",") if item.strip()]
    if (value.startswith("'") and value.endswith("'")) or (
        value.startswith('"') and value.endswith('"')
    ):
        return value[1:-1]
    if value.lower() in {"true", "false"}:
        return value.lower() == "true"
    try:
        return float(value) if "." in value else int(value)
    except ValueError:
        return value


def parse_frontmatter(text: str) -> Tuple[Dict[str, object], Optional[str]]:
    match = FRONTMATTER_RE.match(text)
    if not match:
        if text.startswith("---"):
            return {}, "frontmatter opening delimiter has no matching close"
        return {}, None
    data: Dict[str, object] = {}
    current_list: Optional[str] = None
    for number, line in enumerate(match.group(1).splitlines(), 1):
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        list_item = LIST_ITEM_RE.match(line)
        if list_item and current_list:
            data[current_list].append(scalar(list_item.group(1)))
            continue
        item = KEY_RE.match(line)
        if not item:
            return data, f"unsupported frontmatter line {number}: {line[:120]}"
        key, value = item.groups()
        key = key.strip()
        if not key:
            return data, f"empty frontmatter key at line {number}"
        parsed = scalar(value)
        data[key] = parsed
        current_list = key if not value else None
        if current_list:
            data[key] = []
    return data, None


def cjk_bigrams(text: str) -> str:
    pairs = set()
    for run in CJK_RE.findall(text):
        if len(run) == 1:
            pairs.add(run)
        else:
            pairs.update(run[index:index + 2] for index in range(len(run) - 1))
    return " ".join(sorted(pairs))


def as_text(value: object) -> str:
    if isinstance(value, list):
        return " ".join(str(item) for item in value)
    return "" if value is None else str(value)


def first(data: Dict[str, object], *keys: str) -> str:
    for key in keys:
        value = data.get(key)
        if value not in (None, "", []):
            return as_text(value)
    return ""


def normalized_date(value: str) -> str:
    if DATE_RE.match(value):
        return value
    return ""


def confidence(data: Dict[str, object]) -> Optional[float]:
    value = first(data, "confidence", "certainty")
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, min(1.0, number))


def memory_type(path: Path, data: Dict[str, object]) -> str:
    raw = first(data, "type", "memory_type").lower()
    if raw in KNOWN_TYPES:
        return raw
    for part in path.parts:
        lowered = part.lower()
        if "错误" in part or lowered == "error":
            return "error"
        if "方法" in part or lowered in {"methodology", "principles"}:
            return "methodology"
        if "工程" in part or lowered == "engineering":
            return "engineering"
    return "general"


def status(data: Dict[str, object]) -> str:
    value = first(data, "status", "state").lower()
    return value if value in KNOWN_STATUSES else "active"


def stable_id(path: Path, data: Dict[str, object], memory_root: Path) -> str:
    explicit = first(data, "id", "memory_id", "uid")
    if explicit:
        return explicit
    relative = path.relative_to(memory_root).as_posix()
    return "mem-" + hashlib.sha256(relative.encode("utf-8")).hexdigest()[:20]


def iter_markdown(memory_root: Path) -> Iterable[Path]:
    for path in sorted(memory_root.rglob("*.md")):
        if ".memory" in path.parts or path.is_symlink() or not path.is_file():
            continue
        try:
            path.resolve().relative_to(memory_root)
        except ValueError:
            continue
        yield path


def parse_memory(path: Path, memory_root: Path) -> Tuple[Optional[Dict[str, object]], Optional[str]]:
    try:
        raw = path.read_bytes()
        text = raw.decode("utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        return None, str(exc)
    data, error = parse_frontmatter(text)
    if error:
        return None, error
    relative = path.relative_to(memory_root).as_posix()
    title = first(data, "title", "name") or path.stem
    created = normalized_date(first(data, "created", "date"))
    updated = normalized_date(first(data, "updated", "modified", "verified"))
    tags = as_text(data.get("tags", ""))
    aliases = as_text(data.get("aliases", ""))
    links = sorted(set(WIKILINK_RE.findall(text)))
    content = text[match.end():] if (match := FRONTMATTER_RE.match(text)) else text
    object_data: Dict[str, object] = {
        "id": stable_id(path, data, memory_root),
        "path": relative,
        "title": title,
        "kind": memory_type(path, data),
        "status": status(data),
        "confidence": confidence(data),
        "created": created,
        "updated": updated,
        "tags": tags,
        "aliases": aliases,
        "content": content.strip(),
        "links": json.dumps(links, ensure_ascii=False),
        "cjk_terms": cjk_bigrams(title + " " + aliases + " " + tags + " " + content),
        "hash": hashlib.sha256(raw).hexdigest(),
        "mtime_ns": path.stat().st_mtime_ns,
    }
    return object_data, None


def create_schema(connection: sqlite3.Connection) -> None:
    connection.executescript(
        """
        PRAGMA journal_mode = DELETE;
        PRAGMA foreign_keys = ON;
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        CREATE TABLE memories (
            rowid INTEGER PRIMARY KEY,
            memory_id TEXT NOT NULL UNIQUE,
            path TEXT NOT NULL UNIQUE,
            title TEXT NOT NULL,
            kind TEXT NOT NULL,
            status TEXT NOT NULL,
            confidence REAL,
            created TEXT,
            updated TEXT,
            tags TEXT NOT NULL,
            aliases TEXT NOT NULL,
            content TEXT NOT NULL,
            links TEXT NOT NULL,
            cjk_terms TEXT NOT NULL,
            content_hash TEXT NOT NULL,
            mtime_ns INTEGER NOT NULL
        );
        CREATE TABLE errors (
            path TEXT PRIMARY KEY,
            error TEXT NOT NULL,
            mtime_ns INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE memory_fts USING fts5(
            title, aliases, tags, content, cjk_terms,
            content='memories', content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 0'
        );
        CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memory_fts(rowid, title, aliases, tags, content, cjk_terms)
            VALUES (new.rowid, new.title, new.aliases, new.tags, new.content, new.cjk_terms);
        END;
        CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memory_fts(memory_fts, rowid, title, aliases, tags, content, cjk_terms)
            VALUES ('delete', old.rowid, old.title, old.aliases, old.tags, old.content, old.cjk_terms);
        END;
        CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memory_fts(memory_fts, rowid, title, aliases, tags, content, cjk_terms)
            VALUES ('delete', old.rowid, old.title, old.aliases, old.tags, old.content, old.cjk_terms);
            INSERT INTO memory_fts(rowid, title, aliases, tags, content, cjk_terms)
            VALUES (new.rowid, new.title, new.aliases, new.tags, new.content, new.cjk_terms);
        END;
        """
    )


def rebuild(memory_root: Path, db_path: Path) -> int:
    memory_root = memory_root.resolve()
    if not memory_root.is_dir():
        print(f"memory directory does not exist: {memory_root}", file=sys.stderr)
        return 2
    db_path = db_path.resolve()
    db_path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix="index.", suffix=".sqlite3", dir=db_path.parent)
    os.close(fd)
    temporary_path = Path(temporary)
    indexed = 0
    errors = 0
    ids: Dict[str, str] = {}
    try:
        connection = sqlite3.connect(temporary_path)
        create_schema(connection)
        connection.commit()
        connection.execute("BEGIN")
        connection.execute("INSERT INTO meta VALUES (?, ?)", ("schema_version", str(SCHEMA_VERSION)))
        connection.execute("INSERT INTO meta VALUES (?, ?)", ("memory_root", str(memory_root)))
        for path in iter_markdown(memory_root):
            item, error = parse_memory(path, memory_root)
            if error:
                errors += 1
                connection.execute(
                    "INSERT INTO errors VALUES (?, ?, ?)",
                    (path.relative_to(memory_root).as_posix(), error, path.stat().st_mtime_ns),
                )
                continue
            assert item is not None
            if str(item["id"]) in ids:
                errors += 1
                connection.execute(
                    "INSERT INTO errors VALUES (?, ?, ?)",
                    (str(item["path"]), f"duplicate memory id: {item['id']}", int(item["mtime_ns"])),
                )
                continue
            ids[str(item["id"])] = str(item["path"])
            connection.execute(
                """INSERT INTO memories
                (memory_id,path,title,kind,status,confidence,created,updated,tags,aliases,
                 content,links,cjk_terms,content_hash,mtime_ns)
                VALUES (:id,:path,:title,:kind,:status,:confidence,:created,:updated,:tags,
                        :aliases,:content,:links,:cjk_terms,:hash,:mtime_ns)""",
                item,
            )
            indexed += 1
        connection.commit()
        connection.execute("INSERT INTO memory_fts(memory_fts) VALUES ('rebuild')")
        connection.commit()
        connection.close()
        os.replace(temporary_path, db_path)
    except sqlite3.Error as exc:
        connection = locals().get("connection")
        if connection is not None:
            connection.rollback()
            connection.close()
        temporary_path.unlink(missing_ok=True)
        print(f"rebuild failed: {exc}", file=sys.stderr)
        return 2
    except Exception:
        temporary_path.unlink(missing_ok=True)
        raise
    print(json.dumps({"indexed": indexed, "errors": errors, "database": str(db_path)}, ensure_ascii=False))
    return 1 if errors else 0


def cap_output(text: str, max_chars: int) -> str:
    if max_chars <= 0 or len(text) <= max_chars:
        return text
    marker = "\n[output truncated; raise --max-chars only if necessary]\n"
    keep = max(0, max_chars - len(marker))
    return text[:keep] + marker


def find_memory(connection: sqlite3.Connection, memory_id: str) -> Optional[sqlite3.Row]:
    connection.row_factory = sqlite3.Row
    row = connection.execute(
        "SELECT * FROM memories WHERE memory_id = ?", (memory_id,)
    ).fetchone()
    if row is not None:
        return row
    return connection.execute(
        "SELECT * FROM memories WHERE path = ?", (memory_id,)
    ).fetchone()


def show_memory(db_path: Path, memory_id: str, max_chars: int) -> int:
    if not db_path.exists():
        print(f"index does not exist: {db_path}; run rebuild", file=sys.stderr)
        return 2
    try:
        connection = sqlite3.connect(db_path)
        connection.row_factory = sqlite3.Row
    except sqlite3.Error as exc:
        print(f"cannot open index: {exc}; run rebuild", file=sys.stderr)
        return 2
    try:
        row = find_memory(connection, memory_id)
        if row is None:
            print(f"memory not found: {memory_id}", file=sys.stderr)
            return 2
        root_row = connection.execute(
            "SELECT value FROM meta WHERE key = ?", ("memory_root",)
        ).fetchone()
        body = row["content"] or ""
        source_path = None
        if root_row is not None:
            candidate = (Path(root_row["value"]) / row["path"]).resolve()
            if candidate.is_file():
                source_path = candidate
                body = candidate.read_text(encoding="utf-8")
        header = [
            f"id:\t{row['memory_id']}",
            f"path:\t{row['path']}",
            f"title:\t{row['title']}",
            f"kind:\t{row['kind']}",
            f"status:\t{row['status']}",
            f"confidence:\t{'' if row['confidence'] is None else row['confidence']}",
            f"created:\t{row['created'] or ''}",
            f"updated:\t{row['updated'] or ''}",
            f"tags:\t{row['tags'] or ''}",
        ]
        if source_path is not None:
            header.append(f"file:\t{source_path}")
        text = "\n".join(header) + "\n\n" + body.rstrip() + "\n"
        sys.stdout.write(cap_output(text, max_chars))
        return 0
    finally:
        connection.close()


def query(connection: sqlite3.Connection, text: str, include_inactive: bool, limit: int) -> List[sqlite3.Row]:
    connection.row_factory = sqlite3.Row
    latin_terms = re.findall(r"[A-Za-z0-9_-]+", text)
    cjk_terms = cjk_bigrams(text).split()
    terms = " OR ".join('"' + term.replace('"', '""') + '"' for term in latin_terms + cjk_terms)
    if not terms:
        return []
    where = "" if include_inactive else "AND m.status NOT IN ('retracted', 'archived')"
    sql = f"""
        SELECT m.*, bm25(memory_fts, 8.0, 2.0, 3.0, 1.0, 1.0) AS bm25_score,
               (CASE WHEN m.confidence IS NULL THEN 0.0 ELSE m.confidence END) AS confidence_score
        FROM memory_fts
        JOIN memories AS m ON m.rowid = memory_fts.rowid
        WHERE memory_fts MATCH ? {where}
        ORDER BY bm25_score ASC,
                 confidence_score DESC,
                 COALESCE(NULLIF(m.updated, ''), NULLIF(m.created, ''), '0000-00-00') DESC
        LIMIT ?
    """
    return connection.execute(sql, (terms, limit)).fetchall()


def search(db_path: Path, text: str, include_inactive: bool, limit: int, as_json: bool) -> int:
    if not db_path.exists():
        print("index missing; run rebuild first", file=sys.stderr)
        return 2
    connection = sqlite3.connect(db_path)
    try:
        rows = query(connection, text, include_inactive, limit)
    except sqlite3.Error as exc:
        print(f"search failed: {exc}", file=sys.stderr)
        return 2
    finally:
        connection.close()
    result = [
        {
            "id": row["memory_id"], "path": row["path"], "title": row["title"],
            "kind": row["kind"], "status": row["status"], "confidence": row["confidence"],
            "updated": row["updated"], "score": row["bm25_score"],
        }
        for row in rows
    ]
    if as_json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        for item in result:
            print(
                f"{item['id']}\t{item['score']:.4f}\t{item['status']}\t"
                f"{item['confidence'] or '-'}\t{item['path']}\t{item['title']}"
            )
    return 0


def verify(db_path: Path, memory_root: Path) -> int:
    if not db_path.exists():
        print("index missing; run rebuild first", file=sys.stderr)
        return 2
    try:
        connection = sqlite3.connect(db_path)
    except sqlite3.Error as exc:
        print(f"cannot open index: {exc}; run rebuild", file=sys.stderr)
        return 2
    try:
        memory_count = connection.execute("SELECT count(*) FROM memories").fetchone()[0]
        error_count = connection.execute("SELECT count(*) FROM errors").fetchone()[0]
        fts_count = connection.execute("SELECT count(*) FROM memory_fts").fetchone()[0]
        duplicate_ids = connection.execute(
            "SELECT count(*) FROM (SELECT memory_id FROM memories GROUP BY memory_id HAVING count(*) > 1)"
        ).fetchone()[0]
        missing = []
        stale = []
        for row in connection.execute("SELECT path, content_hash FROM memories"):
            path = memory_root / row[0]
            if not path.exists():
                missing.append(row[0])
                continue
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            if digest != row[1]:
                stale.append(row[0])
    finally:
        connection.close()
    report = {
        "memories": memory_count, "fts_rows": fts_count, "parse_errors": error_count,
        "duplicate_ids": duplicate_ids, "missing": missing, "stale": stale,
        "ok": not (error_count or duplicate_ids or missing or stale),
    }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["ok"] else 1


def initialize(memory_root: Path) -> int:
    memory_root = memory_root.expanduser().resolve()
    memory_root.mkdir(parents=True, exist_ok=True)
    try:
        with sqlite3.connect(":memory:") as connection:
            connection.execute("CREATE VIRTUAL TABLE fts_probe USING fts5(content)")
    except sqlite3.Error as exc:
        print(f"SQLite FTS5 is unavailable: {exc}", file=sys.stderr)
        return 2
    cache_dir = memory_root / ".memory"
    cache_dir.mkdir(exist_ok=True)
    config = {"version": SCHEMA_VERSION, "memory_dir": str(memory_root)}
    config_path = cache_dir / "config.json"
    temporary = config_path.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(temporary, config_path)
    print(json.dumps({
        "memory_dir": str(memory_root), "cache_dir": str(cache_dir),
        "config": str(config_path), "fts5": True,
    }, ensure_ascii=False))
    return 0


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--memory-dir", type=Path, default=DEFAULT_MEMORY_DIR)
    parser.add_argument("--db", type=Path, default=None)
    subparsers = parser.add_subparsers(dest="command", required=True)
    subparsers.add_parser("init")
    subparsers.add_parser("rebuild")
    search_parser = subparsers.add_parser("search")
    search_parser.add_argument("text", nargs="?", default=None)
    search_parser.add_argument("--query", dest="query", default=None)
    search_parser.add_argument("--limit", type=int, default=10)
    search_parser.add_argument("--include-inactive", action="store_true")
    search_parser.add_argument("--json", action="store_true")
    show_parser = subparsers.add_parser("show")
    show_parser.add_argument("--id", required=True, help="memory_id from search, or exact note path")
    show_parser.add_argument(
        "--max-chars",
        type=int,
        default=DEFAULT_SHOW_MAX_CHARS,
        help="cap stdout so a single note cannot poison the session",
    )
    subparsers.add_parser("verify")
    args = parser.parse_args(argv)
    memory_dir = args.memory_dir.expanduser().resolve()
    db_path = (args.db or memory_dir / ".memory" / DB_NAME).expanduser().resolve()
    if args.command == "init":
        return initialize(memory_dir)
    if args.command == "rebuild":
        return rebuild(memory_dir, db_path)
    if args.command == "search":
        text = args.query or args.text
        if not text:
            parser.error("search requires TEXT or --query")
        return search(db_path, text, args.include_inactive, max(1, args.limit), args.json)
    if args.command == "show":
        max_chars = args.max_chars if args.max_chars > 0 else DEFAULT_SHOW_MAX_CHARS
        return show_memory(db_path, args.id, max_chars)
    return verify(db_path, memory_dir)


if __name__ == "__main__":
    raise SystemExit(main())
