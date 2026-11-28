"""Regression scheduling cannot launch packages or hide missing native coverage."""
import io
from contextlib import redirect_stdout
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

from shared.paths import ROOT
from tests import run as repository_runner
from tests.web import run as web_runner
from tests.web.python.resources import native_config


def native_unavailable_case():
    def run_test(self):
        self.skipTest("native library missing")
    return type("NativeUnavailable", (unittest.TestCase,), {"runTest": run_test})()


class RegressionRunnerTests(unittest.TestCase):
    def test_default_suite_runs_project_and_web_and_forwards_strict_resources(self):
        commands = repository_runner.suite_commands(strict=True, native_library="/native/core", resources="/resources")
        self.assertEqual([name for name, _ in commands], ["Project", "Web"])
        self.assertIn("tests/project", commands[0][1])
        self.assertEqual(commands[1][1][-5:], ["--strict", "--native-library", "/native/core", "--resources", "/resources"])

    def test_macos_checks_compile_and_verify_without_packaging_or_opening_the_game(self):
        commands = repository_runner.suite_commands("macos", host="Darwin")
        flattened = [str(value) for _, command in commands for value in command]
        self.assertIn("--code-only", flattened)
        self.assertIn("--target", flattened)
        self.assertTrue(any(value.endswith("verify-source-runtime.py") for value in flattened))
        self.assertFalse(any("package_macos" in value or value == "--open" for value in flattened))
        for suite in ("macos", "all", "unknown"):
            with self.subTest(suite=suite), self.assertRaises(ValueError):
                repository_runner.suite_commands(suite, host="Linux")

    def test_failed_project_validation_stops_before_web_or_macos(self):
        with patch.object(repository_runner, "test_environment", return_value={}), patch.object(repository_runner, "run", return_value=3) as run, redirect_stdout(io.StringIO()):
            self.assertEqual(repository_runner.main(["--suite", "web"]), 3)
        self.assertEqual(run.call_count, 1)

    def test_strict_tap_summary_rejects_successful_process_with_skipped_tests(self):
        for skipped, expected in ((0, 0), (1, 1)):
            process = SimpleNamespace(stdout=io.StringIO(f"# pass 5\n# skipped {skipped}\n"), wait=lambda: 0)
            with patch.object(web_runner.subprocess, "Popen", return_value=process), redirect_stdout(io.StringIO()):
                self.assertEqual(web_runner.run(["node", "--test", "--test-reporter=tap"], {}, reject_skips=True), expected)

    def test_strict_rejects_native_skips_and_configured_mysql_cannot_hide_missing_coverage(self):
        for strict, expected in ((False, 0), (True, 1)):
            suite = unittest.TestSuite([native_unavailable_case()])
            self.assertEqual(web_runner.run_python_tests(suite=suite, strict=strict, stream=io.StringIO(), environment={}), expected)
        mysql = type("MySqlStorageTests", (unittest.TestCase,), {"runTest": lambda self: None})()
        skips = [(mysql, web_runner.OPTIONAL_MYSQL_REASON)]
        self.assertEqual(web_runner.unexpected_skips(skips, {}), [])
        self.assertEqual(web_runner.unexpected_skips(skips, {"YGO_TEST_MYSQL_CONFIG": "configured"}), skips)
        self.assertEqual(web_runner.unexpected_skips([(mysql, "native library missing")], {}), [(mysql, "native library missing")])

    def test_mysql_configuration_guard_runs_before_loading_any_store(self):
        with patch.dict(os.environ, {"YGO_TEST_MYSQL_CONFIG": '{"name":"live_players"}'}, clear=True), self.assertRaisesRegex(ValueError, "dedicated"):
            web_runner.test_environment()
        with patch.dict(os.environ, {"YGO_TEST_MYSQL_CONFIG": "invalid json"}, clear=True), self.assertRaisesRegex(ValueError, "valid JSON"):
            web_runner.test_environment()

    def test_portable_library_reaches_native_config_without_server_credentials(self):
        with tempfile.TemporaryDirectory() as directory:
            library = Path(directory).resolve() / "libocgcore.so"
            library.write_bytes(b"isolated fixture")
            resources = Path(directory).resolve() / "resources"
            resources.mkdir()
            with patch.dict(os.environ, {}, clear=True):
                environment = web_runner.test_environment(native_library=library, resources=resources)
            with patch.dict(os.environ, environment, clear=True):
                config = native_config({"enforce_regulation": False, "native_library": ""})
            self.assertEqual(config["native_library"], str(library))
            self.assertEqual(config["client_dir"], str(resources))
            self.assertNotIn("database", config)
            self.assertNotIn("ai", config)
