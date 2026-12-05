#!/usr/bin/env python3
"""URI builder for the sibling-conversation skill. No GUI."""

from __future__ import annotations

import unittest
from pathlib import Path
import importlib.util

SCRIPT = Path(__file__).with_name("new_conversation.py")
SPEC = importlib.util.spec_from_file_location("new_conversation", SCRIPT)
MOD = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MOD)


class NewConversationUriTests(unittest.TestCase):
    def test_folder_name_uses_folder_query(self) -> None:
        self.assertEqual(
            MOD.build_uri("Scientist"),
            "vscode://deeptask.deeptask/newConversation?folder=Scientist",
        )

    def test_absolute_path_uses_folderPath(self) -> None:
        uri = MOD.build_uri("/media/kurz/aleber/vscode/Scientist")
        self.assertIn("folderPath=", uri)
        self.assertIn("Scientist", uri)
        self.assertTrue(uri.startswith("vscode://deeptask.deeptask/newConversation?"))

    def test_print_uri_does_not_launch(self) -> None:
        self.assertEqual(
            MOD.main(["--folder", "Scientist", "--print-uri"]),
            0,
        )

    def test_send_uri_uses_id_and_file(self) -> None:
        uri = MOD.build_send_uri("cv-empty", "/tmp/continue.txt")
        self.assertTrue(uri.startswith("vscode://deeptask.deeptask/sendConversationMessage?"))
        self.assertIn("id=cv-empty", uri)
        self.assertIn("file=", uri)
        self.assertIn("continue.txt", uri)

    def test_send_print_uri_does_not_launch(self) -> None:
        self.assertEqual(
            MOD.main(["--send", "--id", "cv-empty", "--file", "/tmp/continue.txt", "--print-uri"]),
            0,
        )

    def test_send_requires_id_and_file(self) -> None:
        self.assertEqual(MOD.main(["--send", "--id", "cv-empty"]), 2)


if __name__ == "__main__":
    unittest.main()
