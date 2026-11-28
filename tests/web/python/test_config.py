"""Startup validation tests: invalid configuration must fail before serving users."""
import copy
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from services.game.config import DEFAULTS, ROOT, load_config


class ConfigurationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.config_path = Path(self.directory.name) / "server.json"
        self.environment = patch.dict(os.environ, {}, clear=True)
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def load(self, supplied):
        self.config_path.write_text(json.dumps(supplied), encoding="utf-8")
        return load_config(self.config_path)

    def test_default_mysql_and_deep_merge_do_not_mutate_defaults(self):
        before = copy.deepcopy(DEFAULTS)
        config = self.load({"database": {"host": "remote-db", "tls": {"enabled": True}}, "ai": {"model": "custom"}})
        self.assertEqual(config["database"]["driver"], "mysql")
        self.assertEqual(config["database"]["host"], "remote-db")
        self.assertEqual(config["database"]["tls"], {"enabled": True, "ca": "", "cert": "", "key": "", "verify_identity": True})
        self.assertEqual(config["ai"]["api"], "responses")
        self.assertEqual(DEFAULTS, before)

    def test_environment_overrides_files_and_parses_types(self):
        with patch.dict(os.environ, {"YGO_DB_HOST": "database", "YGO_DB_PORT": "4406", "YGO_DB_PASSWORD": "private",
                                     "YGO_DB_TLS_ENABLED": "true", "YGO_PORT": "8099", "YGO_SECURE_COOKIES": "1",
                                     "YGO_AI_SK": "model-secret"}):
            config = self.load({"database": {"host": "file-db"}})
        self.assertEqual((config["database"]["host"], config["database"]["port"]), ("database", 4406))
        self.assertEqual(config["database"]["password"], "private")
        self.assertTrue(config["database"]["tls"]["enabled"])
        self.assertTrue(config["secure_cookies"])
        self.assertEqual(config["port"], 8099)
        self.assertEqual(config["ai"]["sk"], "model-secret")

    def test_capacity_defaults_and_templates(self):
        config = self.load({})
        self.assertEqual((config["max_online_users"], config["max_duels"]), (128, 32))
        for template in ("config.example.json", "config.container.json"):
            with self.subTest(template=template):
                config = load_config(ROOT / "deploy/web" / template)
                self.assertEqual((config["max_online_users"], config["max_duels"]), (128, 32))

    def test_capacity_environment_overrides_json_and_checks_bounds(self):
        with patch.dict(os.environ, {"YGO_MAX_ONLINE_USERS": "96", "YGO_MAX_DUELS": "24"}):
            config = self.load({"max_online_users": 32, "max_duels": 8})
        self.assertEqual((config["max_online_users"], config["max_duels"]), (96, 24))
        for field in ("max_online_users", "max_duels"):
            for value in (1, 10000):
                with self.subTest(field=field, value=value):
                    self.assertEqual(self.load({field: value})[field], value)
            for value in (0, -1, 10001, True, 16.0, "16"):
                with self.subTest(field=field, value=value), self.assertRaisesRegex(ValueError, field):
                    self.load({field: value})
        for name in ("YGO_MAX_ONLINE_USERS", "YGO_MAX_DUELS"):
            for value in ("0", "10001", "true", "16.5", "private-invalid-value"):
                with self.subTest(name=name, value=value), patch.dict(os.environ, {name: value}), self.assertRaises(ValueError) as caught:
                    self.load({})
                self.assertNotIn("private-invalid-value", str(caught.exception))

    def test_ai_defaults_and_configured_budget_match_desktop_request_limits(self):
        ai = self.load({})["ai"]
        self.assertEqual((ai["timeout"], ai["reasoning_effort"], ai["prompt_budget_tokens"]), (90, "low", 200000))
        with patch.dict(os.environ, {"YGO_AI_REASONING_EFFORT": "medium", "YGO_AI_PROMPT_BUDGET_TOKENS": "32000"}):
            configured = self.load({})["ai"]
        self.assertEqual((configured["reasoning_effort"], configured["prompt_budget_tokens"]), ("medium", 32000))
        for supplied in ({"prompt_budget_tokens": 8191}, {"prompt_budget_tokens": 2000001},
                         {"prompt_budget_tokens": True}, {"reasoning_effort": "unsupported"},
                         {"prompt_budget_tokens": 8192, "max_output_tokens": 8192}):
            with self.subTest(supplied=supplied), self.assertRaises(ValueError):
                self.load({"ai": supplied})

    def test_provider_headers_allow_dynamic_names_without_mutating_defaults(self):
        supplied = {"X-Provider-Token": "test-private-header", "authorization": "Bearer test-custom-key"}
        config = self.load({"ai": {"http_headers": supplied}})
        self.assertEqual(config["ai"]["http_headers"], supplied)
        self.assertEqual(DEFAULTS["ai"]["http_headers"], {})
        config["ai"]["http_headers"]["X-Provider-Token"] = "changed"
        self.assertEqual(supplied["X-Provider-Token"], "test-private-header")
        with patch.dict(os.environ, {"YGO_AI_HTTP_HEADERS": '{"X-Gateway":"test-env-header"}'}):
            overridden = self.load({"ai": {"http_headers": supplied}})
        self.assertEqual(overridden["ai"]["http_headers"], {"X-Gateway": "test-env-header"})

    def test_invalid_provider_headers_fail_without_echoing_private_values(self):
        invalid = [[], {"X-Header": 1}, {"X Header": "private-secret"},
                   {"X-Header": "private-secret\r\ninjected"}, {"X-Header": "private-secret\x7f"},
                   {"X-Header": "private-secret😀"}, {"X-Header": "a" * 8193},
                   {"X-Header": "private-secret", "x-header": "duplicate"},
                   {"X" * 129: "private-secret"}, {f"X-{index}": "private-secret" for index in range(65)}]
        invalid += [{header: "private-secret"} for header in ("Host", "content-length", "transfer-encoding", "Connection", "Cookie")]
        for supplied in invalid:
            with self.subTest(headers=type(supplied).__name__), self.assertRaises(ValueError) as caught:
                self.load({"ai": {"http_headers": supplied}})
            self.assertNotIn("private-secret", str(caught.exception))
        for value in ('{"X-Header":"private-secret\\r\\n"}', 'private-secret', '[]'):
            with patch.dict(os.environ, {"YGO_AI_HTTP_HEADERS": value}), self.assertRaises(ValueError) as caught:
                load_config()
            self.assertNotIn("private-secret", str(caught.exception))

    def test_sqlite_is_explicit_and_paths_use_repository_root(self):
        config = self.load({"database": {"driver": "sqlite"}, "data_dir": "state/test-relative"})
        self.assertEqual(config["database"]["sqlite_path"], str(ROOT / "state/test-relative/players.sqlite3"))
        config = self.load({"database": {"driver": "sqlite", "sqlite_path": "state/custom.sqlite3"}})
        self.assertEqual(config["database"]["sqlite_path"], str(ROOT / "state/custom.sqlite3"))

    def test_password_file_and_conflict(self):
        password_path = Path(self.directory.name) / "password"
        password_path.write_text("a-private-password\n", encoding="utf-8")
        config = self.load({"database": {"password_file": str(password_path)}})
        self.assertEqual(config["database"]["password"], "a-private-password")
        self.assertEqual(config["database"]["password_file"], "")
        with self.assertRaisesRegex(ValueError, "not both"):
            self.load({"database": {"password": "private", "password_file": str(password_path)}})

    def test_rejected_configuration_does_not_echo_secret_values(self):
        for supplied in ({"database": {"password": {"private-secret": True}}},
                         {"database": {"unexpected-private-secret": "secret"}},
                         {"ai": {"base_url": "https://private-secret@example.com/v1"}}):
            with self.subTest(supplied=supplied), self.assertRaises(ValueError) as caught:
                self.load(supplied)
            self.assertNotIn("private-secret", str(caught.exception))

    def test_invalid_types_ranges_and_nested_sections(self):
        invalid = [
            {"port": True}, {"port": -1}, {"port": 65536}, {"max_duels": 0},
            {"secure_cookies": "false"}, {"ai_tick_seconds": True}, {"ai_tick_seconds": float("nan")},
            {"database": []}, {"database": {"tls": None}}, {"database": {"port": "3306"}},
            {"database": {"driver": "postgres"}}, {"database": {"name": "bad-name"}},
            {"database": {"connect_timeout": 0}}, {"database": {"charset": "latin1"}},
            {"recovery": {"enabled": "true"}}, {"locale": "../../tmp"}, {"ai": {"api": "unknown"}},
        ]
        for supplied in invalid:
            with self.subTest(supplied=supplied), self.assertRaises(ValueError):
                self.load(supplied)

    def test_bad_environment_values_fail(self):
        for name, value in (("YGO_DB_PORT", "secret"), ("YGO_DB_TLS_ENABLED", "sure"),
                            ("YGO_MATCH_TIME_LIMIT_SECONDS", "secret")):
            with self.subTest(name=name), patch.dict(os.environ, {name: value}), self.assertRaises(ValueError) as caught:
                load_config()
            self.assertNotIn(value, str(caught.exception))

    def test_match_time_limit_default_range_and_environment_override(self):
        self.assertEqual(self.load({})["match_time_limit_seconds"], 300)
        for limit in (1, 300, 3600):
            with self.subTest(limit=limit):
                self.assertEqual(self.load({"match_time_limit_seconds": limit})["match_time_limit_seconds"], limit)
        with patch.dict(os.environ, {"YGO_MATCH_TIME_LIMIT_SECONDS": "240"}):
            self.assertEqual(self.load({"match_time_limit_seconds": 300})["match_time_limit_seconds"], 240)

    def test_match_time_limit_rejects_invalid_configuration_and_environment(self):
        for limit in (0, -1, 3601, True, 180.0, "180", None):
            with self.subTest(limit=limit), self.assertRaisesRegex(ValueError, "match_time_limit_seconds"):
                self.load({"match_time_limit_seconds": limit})
        for value in ("0", "3601", "1.5", "false"):
            with self.subTest(value=value), patch.dict(os.environ, {"YGO_MATCH_TIME_LIMIT_SECONDS": value}), self.assertRaises(ValueError):
                load_config()

    def test_ai_budget_admin_accounts_and_output_limit(self):
        config = self.load({"ai_quota": {"admin_accounts": [{"username": "operator", "password": "replace-private-password"}]}})
        self.assertEqual(config["ai_quota"]["daily_limit_tokens"], 50_000_000)
        self.assertEqual(config["ai_quota"]["timezone"], "Asia/Shanghai")
        self.assertEqual(config["ai"]["max_output_tokens"], 4096)
        with patch.dict(os.environ, {"YGO_AI_MAX_OUTPUT_TOKENS": "2048", "YGO_AI_DAILY_LIMIT_TOKENS": "25000000", "YGO_AI_QUOTA_TIMEZONE": "UTC"}):
            config = self.load({})
        self.assertEqual(config["ai"]["max_output_tokens"], 2048)
        self.assertEqual(config["ai_quota"]["daily_limit_tokens"], 25_000_000)
        self.assertEqual(config["ai_quota"]["timezone"], "UTC")

    def test_invalid_quota_and_admin_configuration_is_rejected_without_secrets(self):
        invalid = [{"daily_limit_tokens": True}, {"daily_limit_tokens": -1},
                   {"daily_limit_tokens": 1_000_000_000_001}, {"reservation_seconds": 1},
                   {"timezone": "private-secret/unknown"}, {"admin_usernames": "private-secret"},
                   {"admin_accounts": [{"username": "valid", "password": "short"}]},
                   {"admin_accounts": [{"username": "bad/name", "password": "private-secret"}]},
                   {"admin_accounts": [{"username": "valid", "password": "private-secret", "unexpected": True}]},
                   {"admin_accounts": [{"username": "valid", "password": "private-secret"}, {"username": "VALID", "password": "other-secret"}]},
                   {"admin_accounts": [{"username": "valid", "password": {"private-secret": True}}]}]
        for quota in invalid:
            with self.subTest(quota=quota), self.assertRaises(ValueError) as caught:
                self.load({"ai_quota": quota})
            self.assertNotIn("private-secret", str(caught.exception))
        for limit in (True, 127, 128001):
            with self.subTest(limit=limit), self.assertRaises(ValueError):
                self.load({"ai": {"max_output_tokens": limit}})

    def test_tls_file_pairs_and_enabled_requirement(self):
        certificate = Path(self.directory.name) / "certificate.pem"
        certificate.write_text("fixture")
        for tls in ({"cert": str(certificate), "enabled": True}, {"ca": str(certificate)},
                    {"ca": str(certificate) + ".missing", "enabled": True}):
            with self.subTest(tls=tls), self.assertRaises(ValueError):
                self.load({"database": {"tls": tls}})

    def test_malformed_json_error_does_not_print_contents(self):
        self.config_path.write_text('{"private-secret":', encoding="utf-8")
        with self.assertRaises(ValueError) as caught:
            load_config(self.config_path)
        self.assertNotIn("private-secret", str(caught.exception))


if __name__ == "__main__":
    unittest.main()
