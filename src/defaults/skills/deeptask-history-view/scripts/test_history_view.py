#!/usr/bin/env python3
"""Fixture tests for bounded history_view.py."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("history_view.py")


def write_fixture(root: Path) -> str:
    tasks = root / "tasks"
    task_id = "01aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
    task_dir = tasks / task_id
    task_dir.mkdir(parents=True)
    index = [
        {
            "id": task_id,
            "ts": 1_700_000_000_000,
            "task": "fix gray screen in long chat",
            "workspace": "/media/kurz/aleber/vscode/deeptask",
            "mode": "evolve-19",
            "parentTaskId": None,
            "status": "completed",
            "tokensIn": 10,
            "tokensOut": 20,
            "totalCost": 0.1,
        }
    ]
    (root / "taskHistory.json").write_text(json.dumps(index), encoding="utf-8")
    messages = [
        {"ts": 1, "type": "say", "say": "task", "text": "please look at the old conversation"},
        {"ts": 2, "type": "say", "say": "api_req_started", "text": '{"tokensIn":1}'},
        {"ts": 3, "type": "say", "say": "text", "text": "first assistant reply"},
        {"ts": 4, "type": "ask", "ask": "command", "text": "ls"},
        {"ts": 5, "type": "say", "say": "command_output", "text": "file.txt"},
        {"ts": 6, "type": "say", "say": "text", "text": "second assistant reply with data:image/png;base64,AAAA"},
        {"ts": 7, "type": "say", "say": "user_feedback", "text": "show me the later turns"},
        {"ts": 8, "type": "say", "say": "text", "text": "latest assistant reply"},
        {"ts": 9, "type": "say", "say": "completion_result", "text": "done"},
    ]
    (task_dir / "ui_messages.json").write_text(json.dumps(messages), encoding="utf-8")
    (task_dir / "api_conversation_history.json").write_text("[]", encoding="utf-8")
    return task_id


def run(args: list[str], root: Path) -> subprocess.CompletedProcess[str]:
    cmd, *rest = args
    return subprocess.run(
        [sys.executable, str(SCRIPT), cmd, "--root", str(root), *rest],
        check=False,
        capture_output=True,
        text=True,
    )


class HistoryViewTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.task_id = write_fixture(self.root)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_search_finds_task_without_dumping_json(self) -> None:
        proc = run(["search", "--query", "gray screen", "--limit", "5"], self.root)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn(self.task_id, proc.stdout)
        self.assertIn("fix gray screen", proc.stdout)
        self.assertNotIn("first assistant reply", proc.stdout)

    def test_show_defaults_to_tail_user_assistant_text(self) -> None:
        proc = run(["show", "--id", self.task_id, "--last", "3"], self.root)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("latest assistant reply", proc.stdout)
        self.assertIn("show me the later turns", proc.stdout)
        self.assertNotIn("first assistant reply", proc.stdout)
        self.assertNotIn("file.txt", proc.stdout)

    def test_strips_base64_image_payloads(self) -> None:
        proc = run(["show", "--id", self.task_id, "--last", "4"], self.root)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("binary/base64 payload omitted", proc.stdout)
        self.assertNotIn("data:image/png;base64", proc.stdout)

    def test_offset_pages_older_selected_rows(self) -> None:
        proc = run(["show", "--id", self.task_id, "--last", "2", "--offset", "4"], self.root)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertIn("first assistant reply", proc.stdout)
        self.assertNotIn("latest assistant reply", proc.stdout)

    def test_stdout_is_capped(self) -> None:
        proc = run(["show", "--id", self.task_id, "--last", "20", "--max-chars", "200"], self.root)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        self.assertLessEqual(len(proc.stdout), 280)
        self.assertIn("output truncated", proc.stdout)


if __name__ == "__main__":
    unittest.main()
