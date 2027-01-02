#!/usr/bin/env python3
from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import spawn_agent as sa  # noqa: E402


class SpawnAgentTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = Path(tempfile.mkdtemp(prefix="spawn-agent-test-"))
        self.send_cache = self.tmp / "send-cache"
        self.send_cache.mkdir()
        self.last = self.tmp / "last-new-conversation.json"
        self.uris: list[str] = []

    def opener(self, uri: str) -> None:
        self.uris.append(uri)
        if "/sendConversationMessage" in uri:
            payload = self.send_cache / "send-payload.json"
            body = json.loads(payload.read_text(encoding="utf-8"))
            ack = self.send_cache / f"send-ack-{body['token']}.json"
            ack.write_text(json.dumps({"token": body["token"], "ok": True}), encoding="utf-8")
            return
        if "/createWorkspace" in uri:
            self.last.write_text(
                json.dumps(
                    {
                        "id": "cv-ws-1",
                        "folderPath": "/tmp/Scientist",
                        "workspacePath": "/tmp/Scientist/.deeptask-workspaces/ws-live",
                        "createdAt": 9_001,
                    }
                ),
                encoding="utf-8",
            )
            return
        if "/newConversation" in uri:
            self.last.write_text(
                json.dumps({"id": "cv-spawn-1", "folderPath": "/tmp/Scientist", "createdAt": 9_000}),
                encoding="utf-8",
            )

    def test_folder_name_uses_folder_query(self) -> None:
        with (
            patch.object(sa, "LAST_NEW", self.last),
            patch.object(sa, "DEEPTASK_DIR", self.tmp),
            patch.object(sa, "inject_prompt", return_value="sent") as inject,
        ):
            result = sa.spawn_agent("Scientist", "独立任务", timeout_s=2.0, opener=self.opener)
        self.assertEqual(result["id"], "cv-spawn-1")
        self.assertEqual(result["sendVia"], "self_wake.payload_ack")
        self.assertEqual(result["sendStatus"], "sent")
        self.assertEqual(len(self.uris), 1)
        self.assertIn("/newConversation?folder=Scientist", self.uris[0])
        self.assertNotIn("--new-window", self.uris[0])
        self.assertNotIn("--reuse-window", self.uris[0])
        inject.assert_called_once_with("cv-spawn-1", "独立任务", self.opener)
        payload = Path(result["payload"])
        self.assertEqual(payload.read_text(encoding="utf-8"), "独立任务")

    def test_absolute_folder_uses_folderPath_query(self) -> None:
        wake = self.tmp / "self_wake.py"
        wake.write_text("# stub\n", encoding="utf-8")
        with (
            patch.object(sa, "LAST_NEW", self.last),
            patch.object(sa, "DEEPTASK_DIR", self.tmp),
            patch.object(sa, "inject_prompt", return_value="sent"),
        ):
            sa.spawn_agent("/media/kurz/aleber/vscode/Scientist", "go", timeout_s=2.0, opener=self.opener)
        self.assertIn("folderPath=%2Fmedia%2Fkurz%2Faleber%2Fvscode%2FScientist", self.uris[0])
        self.assertEqual(len(self.uris), 1)

    def test_workspace_uses_createWorkspace_uri(self) -> None:
        with (
            patch.object(sa, "LAST_NEW", self.last),
            patch.object(sa, "DEEPTASK_DIR", self.tmp),
            patch.object(sa, "inject_prompt", return_value="sent") as inject,
        ):
            result = sa.spawn_agent(
                "Scientist",
                "独立工作区任务",
                timeout_s=2.0,
                opener=self.opener,
                workspace="ws-live",
            )
        self.assertEqual(result["id"], "cv-ws-1")
        self.assertEqual(result["workspace"], "ws-live")
        self.assertEqual(result["workspacePath"], "/tmp/Scientist/.deeptask-workspaces/ws-live")
        self.assertEqual(result["sendVia"], "self_wake.payload_ack")
        self.assertEqual(len(self.uris), 1)
        self.assertIn("/createWorkspace?name=ws-live&folder=Scientist", self.uris[0])
        self.assertNotIn("/newConversation", self.uris[0])
        inject.assert_called_once_with("cv-ws-1", "独立工作区任务", self.opener)
        payload = Path(result["payload"])
        self.assertEqual(payload.read_text(encoding="utf-8"), "独立工作区任务")

    def test_inject_prompt_writes_payload_and_opens_send_uri(self) -> None:
        with patch.object(sa, "SEND_CACHE", self.send_cache):
            status = sa.inject_prompt("cv-spawn-1", "独立任务", opener=self.opener)
        self.assertEqual(status, "acknowledged")
        self.assertEqual(len(self.uris), 1)
        self.assertIn("/sendConversationMessage?id=cv-spawn-1&file=", self.uris[0])
        payload = self.send_cache / "send-payload.json"
        body = json.loads(payload.read_text(encoding="utf-8"))
        self.assertEqual(body["id"], "cv-spawn-1")
        self.assertEqual(body["text"], "独立任务")
        self.assertEqual(body["trigger"], "spawn-agent")

    def test_refuses_empty_message(self) -> None:
        with self.assertRaises(ValueError):
            sa.spawn_agent("Scientist", "  ", opener=self.opener)

    def test_open_deeptask_uri_rejects_new_window_token(self) -> None:
        with self.assertRaises(ValueError):
            sa.open_deeptask_uri("vscode://deeptask.deeptask/newConversation --new-window")

    def test_open_deeptask_uri_uses_codium_reuse_window_not_gio(self) -> None:
        with (
            patch.object(sa.shutil, "which", return_value="/usr/bin/codium"),
            patch.object(sa.subprocess, "run") as run,
        ):
            sa.open_deeptask_uri("vscode://deeptask.deeptask/newConversation?folder=Scientist")
        run.assert_called_once()
        args = run.call_args[0][0]
        self.assertEqual(args[:3], ["/usr/bin/codium", "--reuse-window", "--open-url"])
        self.assertTrue(args[3].startswith("vscode://deeptask.deeptask/"))
        self.assertNotIn("gio", args)
        self.assertNotIn("xdg-open", args)


if __name__ == "__main__":
    unittest.main(verbosity=2)
