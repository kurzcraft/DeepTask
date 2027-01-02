import importlib.util
import sys
import unittest
from argparse import Namespace
from pathlib import Path
from unittest.mock import MagicMock, patch

SCRIPT = Path(__file__).with_name("self_wake.py")
SPEC = importlib.util.spec_from_file_location("self_wake_under_test", SCRIPT)
self_wake = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
sys.modules[SPEC.name] = self_wake
SPEC.loader.exec_module(self_wake)


class WindowTriggerTests(unittest.TestCase):
    def test_orphan_renderer_does_not_keep_window_trigger_open(self):
        with patch.object(self_wake, "codium_running", return_value=True), patch.object(
            self_wake, "list_codium_windows", return_value=[]
        ):
            self.assertFalse(self_wake.vscodium_is_open())

    def test_visible_window_keeps_trigger_waiting(self):
        with patch.object(self_wake, "codium_running", return_value=False), patch.object(
            self_wake, "list_codium_windows", return_value=[object()]
        ):
            self.assertTrue(self_wake.vscodium_is_open())

    def test_closed_window_is_debounced_and_returns(self):
        with patch.object(self_wake, "list_codium_windows", return_value=[]), patch.object(
            self_wake.time, "sleep"
        ) as sleep:
            self_wake.wait_until_all_vscodium_closed(stable_s=0)
            sleep.assert_called_once()

    def test_orphan_renderer_does_not_block_relaunch(self):
        args = Namespace(
            task_id="test-task",
            message="wake",
            workspace="/tmp/workspace",
            workspace_hint="/tmp/workspace",
            title_substr="",
            on=self_wake.TRIGGER_ALL_CLOSED,
        )
        with patch.object(
            self_wake, "write_send_payload", return_value=(Path("/tmp/payload"), "tok")
        ), patch.object(self_wake, "list_workspace_windows", return_value=[]), patch.object(
            self_wake, "codium_running", return_value=True
        ), patch.object(self_wake, "launch_codium") as launch, patch.object(
            self_wake, "inspect"
        ) as inspect, patch.object(self_wake, "nudge_send_command") as nudge, patch.object(
            self_wake, "wait_payload_ack", return_value=True
        ) as ack:
            result = self_wake._ensure_and_send(args)
        launch.assert_called_once_with("/tmp/workspace")
        inspect.assert_not_called()
        nudge.assert_not_called()
        ack.assert_called_once()
        self.assertEqual(ack.call_args.args[1], 8.0)
        self.assertIn("launch_codium", result["actions"])
        self.assertTrue(result["ok"])

    def test_wait_until_workspace_windows_closed_blocks_until_empty(self):
        remaining = {"n": 2}

        def fake_windows():
            if remaining["n"] > 0:
                remaining["n"] -= 1
                return [MagicMock()]
            return []

        with patch.object(
            self_wake, "list_codium_windows", side_effect=fake_windows
        ), patch.object(
            self_wake, "is_real_editor_window", return_value=True
        ), patch.object(self_wake.time, "sleep") as sleep:
            self_wake.wait_until_workspace_windows_closed()
        self.assertEqual(remaining["n"], 0)
        self.assertGreaterEqual(sleep.call_count, 2)

    def test_warm_window_waits_for_close_then_cold_starts(self):
        args = Namespace(
            task_id="test-task",
            message="wake",
            workspace="/tmp/workspace",
            workspace_hint="/tmp/workspace",
            title_substr="",
            on=self_wake.TRIGGER_TIMER,
        )
        wrote_during_wait = []

        def fake_wait():
            wrote_during_wait.append(write_payload.called)

        with patch.object(
            self_wake, "write_send_payload", return_value=(Path("/tmp/payload"), "tok")
        ) as write_payload, patch.object(
            self_wake, "list_codium_windows", return_value=[MagicMock()]
        ), patch.object(
            self_wake, "is_real_editor_window", return_value=True
        ), patch.object(
            self_wake, "wait_until_workspace_windows_closed", side_effect=fake_wait
        ) as wait_close, patch.object(
            self_wake, "term_leftover_gui_mains_if_headless", return_value=[1]
        ) as leftover, patch.object(self_wake, "launch_codium") as launch, patch.object(
            self_wake, "inspect"
        ) as inspect, patch.object(
            self_wake, "send_wake_phrase", return_value="acknowledged"
        ) as send:
            result = self_wake._ensure_and_send(args)
        wait_close.assert_called_once()
        leftover.assert_called_once()
        self.assertEqual(wrote_during_wait, [False])
        write_payload.assert_called_once()
        launch.assert_called_once_with("/tmp/workspace")
        inspect.assert_not_called()
        send.assert_called_once()
        self.assertEqual(send.call_args.args[0], "test-task")
        self.assertIn("wait_until_workspace_windows_closed", result["actions"])
        self.assertIn("term_leftover_gui_mains_if_headless", result["actions"])
        self.assertIn("write_send_payload", result["actions"])
        self.assertIn("launch_codium", result["actions"])
        self.assertIn("send_wake_phrase:acknowledged", result["actions"])
        self.assertNotIn("codium_already_running", result["skipped"])
        self.assertNotEqual(result.get("error"), "skip_warm_no_uri")
        self.assertTrue(result["ok"])
        self.assertIsNone(result.get("error"))


class OpenWindowServiceTests(unittest.TestCase):
    def test_parser_exposes_start_daemon_stop_status(self):
        parser = self_wake.build_parser()
        start = parser.parse_args(["start", "--task-id", "tid"])
        self.assertEqual(start.cmd, "start")
        self.assertEqual(start.on, self_wake.TRIGGER_TIMER)
        self.assertEqual(start.every, 0)
        self.assertEqual(parser.parse_args(["daemon", "--task-id", "tid"]).cmd, "daemon")
        self.assertEqual(parser.parse_args(["stop", "--task-id", "tid"]).cmd, "stop")
        self.assertEqual(parser.parse_args(["status", "--task-id", "tid"]).cmd, "status")
        self.assertEqual(parser.parse_args(["close", "--workspace", "/tmp/ws"]).cmd, "close")

    def test_start_allows_all_windows_closed_trigger(self):
        args = Namespace(
            task_id="tid",
            on=self_wake.TRIGGER_ALL_CLOSED,
            every=0,
            delay=0,
            message="wake",
            workspace="/tmp/workspace",
        )
        self.assertEqual(self_wake.refuse_close_window_service(args), "")

    def test_start_refuses_reuse_window_cooldown_loop(self):
        args = Namespace(
            task_id="tid",
            on=self_wake.TRIGGER_TIMER,
            every=5,
            delay=0,
            message="wake",
            workspace="/tmp/workspace",
        )
        self.assertIn("cooldown", self_wake.refuse_close_window_service(args))
        self.assertEqual(self_wake.cmd_start(args), 2)

    def test_close_orders_current_workspace_last(self):
        current = self_wake.WindowInfo("1", "deeptask — Visual Studio Code", pid=11)
        other = self_wake.WindowInfo("2", "resume — Visual Studio Code", pid=22)
        ordered = self_wake.ordered_close_windows([current, other], "/media/kurz/aleber/vscode/deeptask")
        self.assertEqual([win.wid for win in ordered], ["2", "1"])

    def test_cmd_close_closes_other_windows_before_current(self):
        current = self_wake.WindowInfo("1", "deeptask — Visual Studio Code", pid=11)
        other = self_wake.WindowInfo("2", "resume — Visual Studio Code", pid=22)
        closed: list[str] = []

        def fake_run(cmd, timeout=15):
            if cmd[:2] == ["xdotool", "windowclose"]:
                closed.append(cmd[2])
            return type("R", (), {"stdout": "", "returncode": 0})()

        leftover = MagicMock(return_value=[])
        with patch.object(self_wake, "list_codium_windows", return_value=[other, current]), patch.object(
            self_wake, "run", side_effect=fake_run
        ), patch.object(self_wake, "audit_pid", return_value={"argv": "codium", "cwd": "/tmp", "ppid": "1", "pgrp": "1", "sid": "1"}), patch.object(
            self_wake, "term_leftover_gui_mains_if_headless", leftover
        ):
            args = Namespace(workspace="/media/kurz/aleber/vscode/deeptask")
            self.assertEqual(self_wake.cmd_close(args), 0)
        self.assertEqual(closed, ["2", "1"])
        leftover.assert_not_called()

    def test_launch_codium_uses_reuse_window_not_new_window(self):
        captured = {}

        class FakePopen:
            def __init__(self, cmd, **kwargs):
                captured["cmd"] = cmd
                self.pid = 4242

            def poll(self):
                return None

        with patch.object(self_wake, "list_codium_windows", return_value=[]), patch.object(
            self_wake, "close_extra_welcome_windows"
        ), patch.object(self_wake, "term_leftover_gui_mains_if_headless", return_value=[]), patch.object(
            self_wake, "display_env", return_value={}
        ), patch.object(self_wake.subprocess, "Popen", FakePopen), patch.object(
            self_wake.os, "getpgid", return_value=1
        ), patch.object(self_wake.os, "getsid", return_value=1), patch.object(
            self_wake.time, "sleep"
        ), patch.object(self_wake, "ensure_dirs"), patch("fcntl.flock"):
            win = self_wake.WindowInfo("1", "workspace")
            windows = iter([[], [win]])

            def list_windows():
                try:
                    return next(windows)
                except StopIteration:
                    return [win]

            with patch.object(self_wake, "list_codium_windows", side_effect=list_windows):
                ok = self_wake.launch_codium("/tmp/workspace")
        self.assertTrue(ok)
        self.assertEqual(captured["cmd"], [self_wake.CODIUM_BIN, "--reuse-window"])
        self.assertNotIn("--new-window", captured["cmd"])
        self.assertNotIn("/tmp/workspace", captured["cmd"])

    def test_hidden_singleton_surfaces_are_not_real_editor_windows(self):
        hidden = self_wake.WindowInfo("1", "codium", w=20, h=20)
        splash = self_wake.WindowInfo("2", "codium", w=400, h=400)
        real = self_wake.WindowInfo("3", "RSI - VSCodium", w=3956, h=2506)
        welcome = self_wake.WindowInfo("4", "欢迎 - VSCodium", w=3956, h=2506)
        self.assertFalse(self_wake.is_real_editor_window(hidden))
        self.assertFalse(self_wake.is_real_editor_window(splash))
        self.assertTrue(self_wake.is_real_editor_window(real))
        self.assertTrue(self_wake.is_real_editor_window(welcome))
        self.assertTrue(self_wake.is_welcome_window(welcome))
        self.assertFalse(self_wake.is_workspace_window(welcome))
        self.assertTrue(self_wake.is_workspace_window(real))

    def test_list_codium_windows_skips_hidden_singleton_surfaces(self):
        def fake_run(cmd, **_kwargs):
            if cmd[:3] == ["xdotool", "search", "--class"]:
                stdout = "1\n2\n3\n" if cmd[3] == "VSCodium" else ""
            elif cmd[:2] == ["xdotool", "getwindowname"]:
                stdout = "codium" if cmd[2] in {"1", "2"} else "RSI - VSCodium"
            elif cmd[:3] == ["xdotool", "getwindowgeometry", "--shell"]:
                sizes = {
                    "1": "WIDTH=20\nHEIGHT=20\n",
                    "2": "WIDTH=400\nHEIGHT=400\n",
                    "3": "WIDTH=3956\nHEIGHT=2506\n",
                }
                stdout = sizes[cmd[3]]
            else:
                stdout = ""

            class Result:
                def __init__(self, out: str):
                    self.stdout = out
                    self.returncode = 0

            return Result(stdout)

        with patch.object(self_wake, "run", side_effect=fake_run):
            windows = self_wake.list_codium_windows()
        self.assertEqual([(w.wid, w.w, w.h) for w in windows], [("3", 3956, 2506)])

    def test_ordered_close_puts_focused_window_last_not_folder_name(self):
        rsi = self_wake.WindowInfo("11", "RSI - VSCodium", w=3956, h=2506)
        deeptask = self_wake.WindowInfo("22", "deeptask - VSCodium", w=3956, h=2506)
        ordered = self_wake.ordered_close_windows([rsi, deeptask], active_wid="11")
        self.assertEqual([w.wid for w in ordered], ["22", "11"])
        by_name = self_wake.ordered_close_windows([rsi, deeptask], active_wid="")
        self.assertEqual({w.wid for w in by_name}, {"11", "22"})

    def test_text_editor_classes_exclude_vscodium(self):
        lowered = {cls.lower() for cls in self_wake.TEXT_EDITOR_CLASSES}
        self.assertNotIn("code", lowered)
        self.assertNotIn("code-oss", lowered)
        self.assertIn("gedit", lowered)

    def test_is_codium_gui_main_excludes_helpers(self):
        self.assertTrue(self_wake.is_codium_gui_main("/usr/share/codium/codium --new-window"))
        self.assertTrue(self_wake.is_codium_gui_main("/usr/share/codium/codium --reuse-window"))
        self.assertFalse(
            self_wake.is_codium_gui_main("/usr/share/codium/codium --type=zygote")
        )
        self.assertFalse(
            self_wake.is_codium_gui_main(
                "/usr/share/codium/codium /usr/share/codium/resources/app/extensions/node_modules/typescript/lib/tsserver.js"
            )
        )

    def test_term_leftover_skips_when_real_window_open(self):
        killed: list[int] = []
        win = self_wake.WindowInfo("1", "RSI - VSCodium", w=3956, h=2506)
        with patch.object(self_wake, "list_codium_windows", return_value=[win]), patch.object(
            self_wake, "iter_codium_gui_mains", return_value=[925004]
        ), patch.object(self_wake.os, "kill", side_effect=lambda pid, _sig: killed.append(pid)):
            self.assertEqual(self_wake.term_leftover_gui_mains_if_headless(), [])
        self.assertEqual(killed, [])

    def test_term_leftover_terms_when_only_welcome_window(self):
        killed: list[int] = []
        welcome = self_wake.WindowInfo("1", "欢迎 - VSCodium", w=3956, h=2506)

        def fake_kill(pid, sig):
            killed.append((pid, sig))

        with patch.object(self_wake, "list_codium_windows", return_value=[welcome]), patch.object(
            self_wake, "iter_codium_gui_mains", side_effect=[[925004], []]
        ), patch.object(
            self_wake, "read_cmdline", return_value="/usr/share/codium/codium --new-window"
        ), patch.object(self_wake, "proc_session_info", return_value=(1, 2, 3, 4)), patch.object(
            self_wake.os, "kill", side_effect=fake_kill
        ), patch.object(self_wake.os, "readlink", return_value="/home/kurz"), patch.object(
            self_wake.time, "sleep"
        ), patch.object(self_wake.Path, "exists", return_value=False):
            self.assertEqual(self_wake.term_leftover_gui_mains_if_headless(), [925004])
        self.assertEqual(killed, [(925004, self_wake.signal.SIGTERM)])

    def test_term_leftover_terms_headless_gui_main(self):
        killed: list[int] = []

        def fake_kill(pid, sig):
            killed.append((pid, sig))

        with patch.object(self_wake, "list_codium_windows", return_value=[]), patch.object(
            self_wake, "iter_codium_gui_mains", side_effect=[[925004], []]
        ), patch.object(
            self_wake, "read_cmdline", return_value="/usr/share/codium/codium --new-window"
        ), patch.object(self_wake, "proc_session_info", return_value=(1, 2, 3, 4)), patch.object(
            self_wake.os, "kill", side_effect=fake_kill
        ), patch.object(self_wake.os, "readlink", return_value="/home/kurz"), patch.object(
            self_wake.time, "sleep"
        ), patch.object(self_wake.Path, "exists", return_value=False):
            self.assertEqual(self_wake.term_leftover_gui_mains_if_headless(), [925004])
        self.assertEqual(killed, [(925004, self_wake.signal.SIGTERM)])

    def test_nudge_send_command_uses_file_query(self):
        calls: list[list[str]] = []

        def fake_run(cmd, timeout=0):
            del timeout
            calls.append(list(cmd))
            return type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()

        with patch.object(self_wake, "run", side_effect=fake_run):
            self_wake.nudge_send_command("cv-empty", Path("/tmp/send-payload.json"))
        self.assertEqual(len(calls), 1)
        uri = calls[0][-1]
        self.assertIn("--open-url", calls[0])
        self.assertIn("id=cv-empty", uri)
        self.assertIn("file=", uri)
        self.assertIn("send-payload.json", uri)


class HostProtocolTests(unittest.TestCase):
    def test_status_stdout_has_no_pid_equals(self) -> None:
        args = Namespace(task_id="tid", on="")
        state = MagicMock()
        state.exists.return_value = True
        state.read_text.return_value = '{"pid": 4242, "task_id": "tid"}'
        state.__str__.return_value = "/tmp/state.json"
        with (
            patch.object(self_wake, "iter_hook_pid_files", return_value=[("all-windows-closed", Path("/tmp/x"))]),
            patch.object(self_wake, "read_pid", return_value=4242),
            patch.object(self_wake, "pid_path", return_value=Path("/tmp/x")),
            patch.object(self_wake, "STATE_FILE", state),
            patch("builtins.print") as printed,
        ):
            self.assertEqual(self_wake.cmd_status(args), 0)
        stdout = "\n".join(str(call.args[0]) for call in printed.call_args_list if call.args)
        self.assertNotIn("pid=", stdout)
        self.assertIn("daemon=4242", stdout)
        self.assertIn('"daemon": 4242', stdout)

    def test_already_running_start_stdout_has_no_pid_equals(self) -> None:
        args = Namespace(
            task_id="tid",
            on=self_wake.TRIGGER_ALL_CLOSED,
            every=0,
            delay=0,
            message="wake",
            workspace="/tmp/workspace",
            title_substr="",
            workspace_hint="",
        )
        with (
            patch.object(self_wake, "refuse_close_window_service", return_value=""),
            patch.object(self_wake, "stop_foreign_daemons", return_value=[]),
            patch.object(self_wake, "read_pid", return_value=4242),
            patch.object(self_wake, "read_cmdline", return_value=["python", "self_wake.py", "--task-id", "tid"]),
            patch.object(self_wake, "cmdline_task_id", return_value="tid"),
            patch("builtins.print") as printed,
        ):
            self.assertEqual(self_wake.cmd_start(args), 0)
        stdout = "\n".join(str(call.args[0]) for call in printed.call_args_list if call.args)
        self.assertNotIn("pid=", stdout)
        self.assertIn("already_running daemon=4242", stdout)


if __name__ == "__main__":
    unittest.main()
