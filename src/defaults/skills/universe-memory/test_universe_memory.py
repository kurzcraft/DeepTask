#!/usr/bin/env python3
"""CLI contract for universe_memory.py: search --query and show --id."""
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("universe_memory.py")
NOTE = """---
title: Show Command Fixture
kind: principle
status: active
confidence: 0.9
created: 2027-01-01
updated: 2027-01-01
tags: [cli, show]
---

# Show Command Fixture

Agents must call `show --id` after search instead of dumping the vault.
"""


def run_cli(*args: str, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=False,
    )


class UniverseMemoryShowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.memory_dir = self.root / "记忆"
        self.memory_dir.mkdir()
        (self.memory_dir / "show-command-fixture.md").write_text(NOTE, encoding="utf-8")
        rebuilt = run_cli("--memory-dir", str(self.memory_dir), "rebuild")
        self.assertEqual(rebuilt.returncode, 0, rebuilt.stderr)
        payload = json.loads(rebuilt.stdout)
        self.assertEqual(payload["indexed"], 1)

    def tearDown(self) -> None:
        self.tmpdir.cleanup()

    def test_search_query_flag_prints_memory_id(self) -> None:
        result = run_cli(
            "--memory-dir",
            str(self.memory_dir),
            "search",
            "--query",
            "show command fixture",
            "--limit",
            "5",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        first = result.stdout.strip().splitlines()[0]
        memory_id, *_rest = first.split("\t")
        self.assertTrue(memory_id)
        self.assertIn("show-command-fixture.md", first)

    def test_show_id_reads_note_from_search(self) -> None:
        search = run_cli(
            "--memory-dir",
            str(self.memory_dir),
            "search",
            "--query",
            "show command fixture",
            "--json",
        )
        self.assertEqual(search.returncode, 0, search.stderr)
        hits = json.loads(search.stdout)
        self.assertGreaterEqual(len(hits), 1)
        memory_id = hits[0]["id"]
        shown = run_cli("--memory-dir", str(self.memory_dir), "show", "--id", memory_id)
        self.assertEqual(shown.returncode, 0, shown.stderr)
        self.assertIn(f"id:\t{memory_id}", shown.stdout)
        self.assertIn("Show Command Fixture", shown.stdout)
        self.assertIn("Agents must call `show --id`", shown.stdout)

    def test_show_unknown_id_fails(self) -> None:
        shown = run_cli("--memory-dir", str(self.memory_dir), "show", "--id", "missing-id")
        self.assertEqual(shown.returncode, 2)
        self.assertIn("memory not found", shown.stderr)

    def test_show_caps_stdout(self) -> None:
        search = run_cli(
            "--memory-dir",
            str(self.memory_dir),
            "search",
            "--query",
            "show command fixture",
            "--json",
        )
        memory_id = json.loads(search.stdout)[0]["id"]
        shown = run_cli(
            "--memory-dir",
            str(self.memory_dir),
            "show",
            "--id",
            memory_id,
            "--max-chars",
            "80",
        )
        self.assertEqual(shown.returncode, 0, shown.stderr)
        self.assertLessEqual(len(shown.stdout), 80)
        self.assertIn("output truncated", shown.stdout)


if __name__ == "__main__":
    unittest.main()
