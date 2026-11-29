"""Repository boundaries and target dispatch, without compiling or packaging."""
from contextlib import redirect_stderr
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

import build
from shared import paths
from shared.project import target_config, tool_path


class RepositoryLayoutTests(unittest.TestCase):
    def test_runtime_and_tools_resolve_to_separate_repository_trees(self):
        expected_files = {
            paths.WEB_CLIENT: "index.html",
            paths.GAME_SERVICE: "server.py",
            paths.UNITY_CLIENT: "Assets/Scripts/YuGiOhFight/Client/Duel/Message/DuelMessage.cs",
            paths.CONTENT: "deck-academy/manifest.json",
            paths.CLIENT_TOOLS: "compile_unity.py",
            paths.WEB_TOOLS: "build_core.py",
            paths.MACOS: "client.json",
            paths.WEB_DEPLOY: "config.example.json",
            paths.WEB_TESTS: "run.py",
        }
        for root, relative in expected_files.items():
            with self.subTest(root=root.relative_to(paths.ROOT)):
                self.assertTrue(root.is_relative_to(paths.ROOT))
                self.assertTrue((root / relative).is_file())
        from services.game.catalog import STATIC
        self.assertEqual(STATIC, paths.WEB_CLIENT)

    def test_supported_and_planned_targets_have_explicit_boundaries(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            (root / "project.json").write_text(json.dumps({"schema_version": 1, "targets": {
                "macos": {"status": "supported", "host": "Darwin"},
                "web": {"status": "supported"}, "windows": {"status": "planned"},
            }}))
            self.assertEqual(target_config("web", root, "Linux")["status"], "supported")
            self.assertEqual(target_config("macos", root, "Darwin")["host"], "Darwin")
            for target, host in (("unknown", "Darwin"), ("windows", "Windows"), ("macos", "Linux")):
                with self.subTest(target=target), self.assertRaises(ValueError):
                    target_config(target, root, host)

    def test_missing_external_and_symlinked_tools_cannot_escape_the_checkout(self):
        with tempfile.TemporaryDirectory() as directory:
            root, outside = Path(directory).resolve() / "checkout", Path(directory).resolve() / "external.py"
            root.mkdir(); outside.write_text("print('external')\n")
            (root / "tool.py").write_text("print('owned')\n")
            (root / "linked.py").symlink_to(outside)
            self.assertEqual(tool_path("tool.py", root), root / "tool.py")
            for path in ("missing.py", "../external.py", str(outside), "linked.py"):
                with self.subTest(path=path), self.assertRaises(ValueError):
                    tool_path(path, root)

    def test_build_commands_select_platform_adapters_and_never_package_code_only(self):
        web = build.build_commands("web", code_only=True, host="Linux")
        self.assertEqual(web, [[sys.executable, str(paths.ROOT / "tools/build_web.py"), "--check"]])
        mac = build.build_commands("macos", code_only=True, host="Darwin")
        self.assertEqual(mac, [[sys.executable, str(paths.CLIENT_TOOLS / "compile_unity.py")]])
        mac_zip = build.build_commands("macos", package="zip", host="Darwin")
        self.assertEqual([Path(command[1]).name for command in mac_zip], ["build_macos.py", "package_macos_zip.py"])
        for target, options in (("macos", {"code_only": True, "package": "zip"}), ("web", {"package": "dmg"})):
            with self.subTest(target=target), self.assertRaises(ValueError):
                build.build_commands(target, host="Darwin", **options)

    def test_invalid_open_and_targets_fail_before_subprocesses(self):
        with patch.object(build.subprocess, "run") as run, redirect_stderr(io.StringIO()):
            for arguments in (("--target", "web", "--open"), ("--code-only", "--open"), ("--target", "windows")):
                with self.subTest(arguments=arguments), self.assertRaises(SystemExit):
                    build.main(list(arguments))
            run.assert_not_called()

    def test_isolated_build_and_package_dispatch_share_one_application_output(self):
        output = "artifacts/macos-audit/Verification.app"
        commands = build.build_commands("macos", package="dmg", output=output, host="Darwin")
        self.assertEqual(commands[0][-2:], ["--output", output])
        self.assertEqual(commands[1][-2:], ["--app", output])
        with self.assertRaises(ValueError):
            build.build_commands("macos", code_only=True, output=output, host="Darwin")
