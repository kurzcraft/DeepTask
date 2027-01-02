#!/usr/bin/env python3
"""Pure-function tests for close-window-after-visible. No real window wait."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import self_wake as sw  # noqa: E402


def win(*, w: int, h: int, title: str = "deeptask — VSCodium") -> sw.WindowInfo:
    return sw.WindowInfo(wid="0x1", title=title, w=w, h=h, pid=1234)


class RealEditorWindowTests(unittest.TestCase):
    def test_rejects_zero_size_window(self) -> None:
        self.assertFalse(sw.is_real_editor_window(win(w=0, h=0)))
        self.assertFalse(sw.is_real_editor_window(win(w=1920, h=0)))
        self.assertFalse(sw.is_real_editor_window(win(w=0, h=1080)))
        self.assertFalse(sw.is_real_editor_window(win(w=400, h=400)))

    def test_accepts_visible_nonzero_window(self) -> None:
        self.assertTrue(sw.is_real_editor_window(win(w=1920, h=1080)))
        self.assertTrue(sw.is_real_editor_window(win(w=800, h=500)))


class WaitUntilVisibleTests(unittest.TestCase):
    def test_zero_size_does_not_count_as_visible(self) -> None:
        ghost = [win(w=20, h=20)]
        real = [win(w=1400, h=900)]
        calls = {"n": 0}

        def fake_list():
            calls["n"] += 1
            return ghost if calls["n"] < 3 else real

        with (
            patch.object(sw, "list_codium_windows", side_effect=fake_list),
            patch.object(sw.time, "sleep", return_value=None),
            patch.object(sw.time, "time", side_effect=[0.0, 0.05, 0.1, 0.15, 0.2, 0.25]),
        ):
            found = sw.wait_until_workspace_windows_visible(timeout_s=1.0, poll_s=0.01)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].w, 1400)
        self.assertGreaterEqual(calls["n"], 3)

    def test_timeout_if_only_zero_size_windows(self) -> None:
        times = iter([0.0, 0.2, 0.4, 0.6, 2.0, 2.1])
        with (
            patch.object(sw, "list_codium_windows", return_value=[win(w=20, h=20)]),
            patch.object(sw.time, "sleep", return_value=None),
            patch.object(sw.time, "time", side_effect=lambda: next(times)),
        ):
            found = sw.wait_until_workspace_windows_visible(timeout_s=1.0, poll_s=0.01)
        self.assertEqual(found, [])


class CmdCloseWaitsFirstTests(unittest.TestCase):
    def test_cmd_close_waits_for_visible_before_closing(self) -> None:
        order: list[str] = []
        visible = [win(w=1400, h=900)]

        def fake_wait(timeout_s: float = 15.0, poll_s: float = 0.1):
            del timeout_s, poll_s
            order.append("wait")
            return visible

        def fake_run(cmd, **_kwargs):
            order.append(f"run:{cmd[0] if cmd else ''}")
            return None

        with (
            patch.object(sw, "wait_until_workspace_windows_visible", side_effect=fake_wait),
            patch.object(sw, "active_window_id", return_value=""),
            patch.object(sw, "window_owner_pid", return_value=1234),
            patch.object(sw, "audit_pid", return_value={}),
            patch.object(sw, "run", side_effect=fake_run),
            patch.object(sw, "log", return_value=None),
        ):
            code = sw.cmd_close()
        self.assertEqual(code, 0)
        self.assertEqual(order[0], "wait")
        self.assertTrue(any(item.startswith("run:") for item in order))

    def test_cmd_close_refuses_when_no_real_window(self) -> None:
        with (
            patch.object(sw, "wait_until_workspace_windows_visible", return_value=[]),
            patch.object(sw, "run") as fake_run,
            patch.object(sw, "log", return_value=None),
        ):
            code = sw.cmd_close()
        self.assertEqual(code, 1)
        fake_run.assert_not_called()


if __name__ == "__main__":
    unittest.main(verbosity=2)
