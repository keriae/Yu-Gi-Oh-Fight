"""AI allowance contracts, including concurrent requests and one-use codes.

MySQL follows the existing explicit ygo_test_* isolation requirement. No test
reads the running game's configuration, credentials or player database.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zoneinfo import ZoneInfo

from services.game.ai_quota import AIQuota
from services.game.migrate_storage import migrate_sqlite
from services.game.storage import SqliteStorage
from services.game.validation import ApiError
from .helpers import clear_mysql_players


DAY = int(datetime(2026, 11, 16, 12, tzinfo=ZoneInfo("Asia/Shanghai")).timestamp())


class QuotaContract:
    def init_players(self):
        self.admin = self.storage.create_user("operator", "admin-password")
        self.alice = self.storage.create_user("alice", "player-password")
        self.bob = self.storage.create_user("bob", "player-password")
        self.config = {"ai_quota": {"daily_limit_tokens": 100, "admin_usernames": ["OPERATOR"],
                                   "timezone": "Asia/Shanghai", "reservation_seconds": 60}}
        self.quota = AIQuota(self.storage, self.config)
        self.clock = patch("services.game.ai_quota.time.time", return_value=DAY)
        self.clock.start()
        self.addCleanup(self.clock.stop)

    def assert_api(self, status, callback):
        with self.assertRaises(ApiError) as caught:
            callback()
        self.assertEqual(caught.exception.status, status)

    def test_default_budget_and_reset_boundary(self):
        quota = AIQuota(self.storage, {})
        summary = quota.summary(self.alice)
        self.assertEqual(summary["daily_limit_tokens"], 50_000_000)
        self.assertEqual(summary["daily_remaining_tokens"], 50_000_000)
        self.assertEqual(summary["reset_at"], DAY + 12 * 3600)
        self.assertFalse(summary["payment"]["enabled"])

    def test_settlement_refunds_estimate_and_is_idempotent(self):
        request = self.quota.reserve(self.alice["id"], 80, request_id="request-one")
        self.assertEqual(self.quota.reserve(self.alice["id"], 80, request_id="request-one"), request)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_reserved_tokens"], summary["daily_remaining_tokens"]), (80, 20))
        self.quota.settle(request, 30)
        self.quota.settle(request, 30)
        self.quota.release(request)
        summary = AIQuota(self.reopen(), self.config).summary(self.alice)
        self.assertEqual((summary["daily_used_tokens"], summary["daily_reserved_tokens"], summary["total_used_tokens"]), (30, 0, 30))
        self.assert_api(409, lambda: self.quota.reserve(self.alice["id"], 80, request_id="request-one"))

    def test_free_budget_precedes_persistent_redemption_balance(self):
        code = self.quota.create_code(self.admin, {"tokens": 200})
        self.quota.redeem(self.alice, {"code": code["code"]})
        request = self.quota.reserve(self.alice["id"], 150)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_reserved_tokens"], summary["balance_tokens"], summary["balance_reserved_tokens"]), (100, 150, 50))
        self.quota.settle(request, 110)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_used_tokens"], summary["balance_tokens"]), (100, 190))
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            summary = AIQuota(self.reopen(), self.config).summary(self.alice)
            self.assertEqual((summary["daily_remaining_tokens"], summary["balance_tokens"]), (100, 190))

    def test_failed_requests_release_free_and_paid_reservations_once(self):
        code = self.quota.create_code(self.admin, {"tokens": 50})
        self.quota.redeem(self.alice, {"code": code["code"]})
        request = self.quota.reserve(self.alice["id"], 130)
        self.quota.release(request)
        self.quota.release(request)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_remaining_tokens"], summary["balance_tokens"], summary["total_used_tokens"]), (100, 50, 0))

    def test_insufficient_quota_rejects_without_changing_account(self):
        self.assert_api(429, lambda: self.quota.reserve(self.alice["id"], 101))
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_remaining_tokens"], summary["daily_reserved_tokens"]), (100, 0))
        self.assertEqual(self.quota.summary(self.bob)["daily_remaining_tokens"], 100)

    def test_concurrent_reservations_never_overspend(self):
        def reserve(_):
            try:
                return AIQuota(self.reopen(), self.config).reserve(self.alice["id"], 30)
            except ApiError as error:
                self.assertEqual(error.status, 429)
                return None
        with ThreadPoolExecutor(max_workers=8) as workers:
            result = list(workers.map(reserve, range(12)))
        self.assertEqual(sum(bool(item) for item in result), 3)
        self.assertEqual(self.quota.summary(self.alice)["daily_reserved_tokens"], 90)

    def test_concurrent_settlement_is_charged_once(self):
        request = self.quota.reserve(self.alice["id"], 100)
        def settle(_):
            return AIQuota(self.reopen(), self.config).settle(request, 45)
        with ThreadPoolExecutor(max_workers=8) as workers:
            list(workers.map(settle, range(12)))
        self.assertEqual(self.quota.summary(self.alice)["total_used_tokens"], 45)

    def test_expired_reservations_survive_restart_then_release(self):
        code = self.quota.create_code(self.admin, {"tokens": 50})
        self.quota.redeem(self.alice, {"code": code["code"]})
        request = self.quota.reserve(self.alice["id"], 130)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 61):
            summary = AIQuota(self.reopen(), self.config).summary(self.alice)
            self.assertEqual((summary["daily_reserved_tokens"], summary["balance_tokens"]), (0, 50))
            self.assertEqual(self.quota.release(request)["status"], "expired")

    def test_delayed_success_after_expiry_still_accounts_actual_usage(self):
        request = self.quota.reserve(self.alice["id"], 90)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 61):
            self.quota.summary(self.alice)
            self.quota.settle(request, 40)
            self.quota.settle(request, 40)
        self.assertEqual(self.quota.summary(self.alice)["total_used_tokens"], 40)

    def test_midnight_refund_and_settlement_do_not_credit_new_day(self):
        near_midnight = DAY + 12 * 3600 - 20
        with patch("services.game.ai_quota.time.time", return_value=near_midnight):
            previous = self.quota.reserve(self.alice["id"], 90)
            released = self.quota.reserve(self.bob["id"], 90)
        with patch("services.game.ai_quota.time.time", return_value=near_midnight + 30):
            current = self.quota.reserve(self.alice["id"], 80)
            self.quota.settle(previous, 70)
            self.quota.release(released)
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_used_tokens"], summary["daily_reserved_tokens"], summary["daily_remaining_tokens"]), (0, 80, 20))
            self.assertEqual(self.quota.summary(self.bob)["daily_remaining_tokens"], 100)
            self.quota.release(current)

    def test_actual_over_estimate_is_recorded_without_free_overage(self):
        request = self.quota.reserve(self.alice["id"], 80)
        self.quota.settle(request, 120)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_used_tokens"], summary["debt_tokens"], summary["total_used_tokens"]), (100, 20, 120))
        self.assert_api(429, lambda: self.quota.reserve(self.alice["id"], 1))
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_remaining_tokens"], summary["debt_tokens"], summary["total_used_tokens"]), (80, 0, 120))

    def test_over_estimate_does_not_turn_other_free_reservations_into_debt(self):
        request = self.quota.reserve(self.alice["id"], 80)
        pending = self.quota.reserve(self.alice["id"], 20)
        self.quota.settle(request, 90)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["daily_used_tokens"], summary["daily_reserved_tokens"], summary["debt_tokens"]), (90, 20, 0))
        self.assertEqual(summary["total_remaining_tokens"], 0)
        self.quota.release(pending)
        self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 10)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 100)

    def test_over_estimate_then_pending_success_records_only_actual_daily_excess(self):
        request = self.quota.reserve(self.alice["id"], 80)
        pending = self.quota.reserve(self.alice["id"], 20)
        self.quota.settle(request, 90)
        self.quota.settle(pending, 20)
        summary = self.quota.summary(self.alice)
        self.assertEqual((summary["total_used_tokens"], summary["debt_tokens"]), (110, 10))
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 90)

    def test_late_expired_success_with_new_reservation_does_not_make_false_debt(self):
        request = self.quota.reserve(self.alice["id"], 90)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 61):
            self.quota.summary(self.alice)
            pending = self.quota.reserve(self.alice["id"], 80)
            self.quota.settle(request, 50)
            self.quota.release(pending)
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 50)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 100)

    def test_account_balance_cap_includes_paid_reservations(self):
        quota = AIQuota(self.storage, {"ai_quota": {"daily_limit_tokens": 0, "admin_usernames": ["operator"]}})
        maximum = quota.create_code(self.admin, {"tokens": 1_000_000_000_000})
        quota.redeem(self.alice, {"code": maximum["code"]})
        request = quota.reserve(self.alice["id"], 1_000_000_000_000)
        extra = quota.create_code(self.admin, {"tokens": 1})
        self.assert_api(409, lambda: quota.redeem(self.alice, {"code": extra["code"]}))
        quota.release(request)
        self.assertEqual(quota.summary(self.alice)["balance_tokens"], 1_000_000_000_000)

    def test_paid_over_estimate_does_not_convert_next_day_free_tokens_to_balance(self):
        spent = self.quota.reserve(self.alice["id"], 100)
        self.quota.settle(spent, 100)
        code = self.quota.create_code(self.admin, {"tokens": 100})
        self.quota.redeem(self.alice, {"code": code["code"]})
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 - 10):
            request = self.quota.reserve(self.alice["id"], 80)
            pending = self.quota.reserve(self.alice["id"], 20)
            self.quota.settle(request, 90)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 + 10):
            self.assertEqual(self.quota.summary(self.alice)["debt_tokens"], 0)
            self.quota.release(pending)
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_remaining_tokens"], summary["balance_tokens"], summary["total_used_tokens"]), (100, 10, 190))

    def test_true_late_previous_day_debt_uses_existing_current_day_free_budget(self):
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 - 10):
            request = self.quota.reserve(self.alice["id"], 100)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 + 10):
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 100)
            self.quota.settle(request, 110)
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_remaining_tokens"], summary["daily_used_tokens"], summary["debt_tokens"]), (90, 10, 0))
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400 + 12 * 3600 + 10):
            self.assertEqual(self.quota.summary(self.alice)["daily_remaining_tokens"], 100)

    def test_late_debt_precedes_current_free_estimate_without_charging_another_day(self):
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 - 10):
            old = self.quota.reserve(self.alice["id"], 100)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 12 * 3600 + 10):
            current = self.quota.reserve(self.alice["id"], 100)
            self.quota.settle(old, 120)
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_used_tokens"], summary["daily_reserved_tokens"], summary["debt_tokens"]), (20, 100, 0))
            self.quota.settle(current, 80)
            self.assertEqual(self.quota.summary(self.alice)["daily_used_tokens"], 100)
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400 + 12 * 3600 + 10):
            summary = self.quota.summary(self.alice)
            self.assertEqual((summary["daily_remaining_tokens"], summary["total_used_tokens"]), (100, 200))

    def test_missing_admin_whitelist_fails_and_roles_bind_original_ids(self):
        with self.assertRaises(ValueError):
            AIQuota(self.storage, {"ai_quota": {"admin_usernames": ["future-admin"]}})
        with self.storage.connection() as db:
            db.execute("DELETE FROM users WHERE id=?", (self.admin["id"],))
        replacement = self.storage.create_user("operator", "new-owner-password")
        self.assertFalse(self.quota.is_admin(replacement))
        self.assert_api(403, lambda: self.quota.create_code(replacement, {"tokens": 50}))
        quota = AIQuota(self.storage, {"ai_quota": {"admin_accounts": [{"username": "operator.name", "password": "private-password"}]}})
        self.assertTrue(quota.is_admin(self.storage.authenticate("operator.name", "private-password")))

    def test_admin_provisioning_preserves_existing_password_and_identity(self):
        config = {"ai_quota": {"admin_accounts": [{"username": "fresh-admin", "password": "initial-password"},
                                                  {"username": "ALICE", "password": "replacement-password"}]}}
        quota = AIQuota(self.storage, config)
        fresh = self.storage.authenticate("fresh-admin", "initial-password")
        self.assertIsNotNone(fresh)
        self.assertTrue(quota.is_admin(fresh))
        self.assertTrue(quota.is_admin(self.alice))
        self.assertIsNone(self.storage.authenticate("alice", "replacement-password"))
        self.assertEqual(self.storage.authenticate("alice", "player-password"), self.alice)
        config["ai_quota"]["admin_accounts"][0]["password"] = "new-configuration-password"
        AIQuota(self.reopen(), config)
        self.assertEqual(self.storage.authenticate("fresh-admin", "initial-password"), fresh)
        self.assertIsNone(self.storage.authenticate("fresh-admin", "new-configuration-password"))
        with self.storage.connection() as db:
            row = db.execute("SELECT salt,password_hash FROM users WHERE id=?", (fresh["id"],)).fetchone()
            self.assertNotIn("initial-password", str(dict(row)))

    def test_only_configured_actual_identity_has_admin_permissions(self):
        self.assertTrue(self.quota.summary(self.admin)["is_admin"])
        self.assertFalse(self.quota.summary(self.alice)["is_admin"])
        forged = dict(self.alice, username="operator")
        self.assertFalse(self.quota.is_admin(forged))
        self.assert_api(403, lambda: self.quota.create_code(forged, {"tokens": 50}))
        self.assert_api(403, lambda: self.quota.list_codes(self.alice))
        self.assertFalse(AIQuota(self.storage, {}).summary(self.admin)["is_admin"])

    def test_code_plaintext_only_returned_once_and_case_insensitive_redeem(self):
        code = self.quota.create_code(self.admin, {"tokens": 75, "expires_days": 2})
        self.assertEqual(code["expires_at"], DAY + 2 * 86400)
        self.assertNotIn("code", self.quota.list_codes(self.admin)[0])
        with self.storage.connection() as db:
            row = db.execute("SELECT * FROM ai_redemption_codes WHERE id=?", (code["id"],)).fetchone()
            self.assertNotIn(code["code"], str(dict(row)))
        result = self.quota.redeem(self.alice, {"code": "  " + code["code"].lower() + "\n"})
        self.assertEqual(result["redeemed_tokens"], 75)
        self.assertEqual(result["quota"]["balance_tokens"], 75)
        listed = AIQuota(self.reopen(), self.config).list_codes(self.admin)[0]
        self.assertEqual((listed["status"], listed["redeemed_by"]), ("redeemed", self.alice["id"]))
        self.assert_api(409, lambda: self.quota.redeem(self.alice, {"code": code["code"]}))
        self.assert_api(409, lambda: self.quota.redeem(self.bob, {"code": code["code"]}))
        self.assertEqual(self.quota.summary(self.bob)["balance_tokens"], 0)

    def test_two_users_cannot_redeem_same_code(self):
        code = self.quota.create_code(self.admin, {"tokens": 200})
        def redeem(user):
            try:
                AIQuota(self.reopen(), self.config).redeem(user, {"code": code["code"]})
                return True
            except ApiError as error:
                self.assertEqual(error.status, 409)
                return False
        with ThreadPoolExecutor(max_workers=2) as workers:
            result = list(workers.map(redeem, [self.alice, self.bob]))
        self.assertEqual(sum(result), 1)
        self.assertEqual(sum(self.quota.summary(user)["balance_tokens"] for user in (self.alice, self.bob)), 200)

    def test_revoked_expired_and_unknown_codes_never_add_balance(self):
        code = self.quota.create_code(self.admin, {"tokens": 50, "expires_days": 1})
        self.assertEqual(self.quota.revoke_code(self.admin, code["id"])["status"], "revoked")
        self.assertEqual(self.quota.revoke_code(self.admin, code["id"])["status"], "revoked")
        self.assert_api(410, lambda: self.quota.redeem(self.alice, {"code": code["code"]}))
        expired = self.quota.create_code(self.admin, {"tokens": 60, "expires_days": 1})
        with patch("services.game.ai_quota.time.time", return_value=DAY + 86400):
            self.assert_api(410, lambda: self.quota.redeem(self.alice, {"code": expired["code"]}))
        self.assert_api(404, lambda: self.quota.redeem(self.alice, {"code": "YGO-" + "0" * 32}))
        self.assertEqual(self.quota.summary(self.alice)["balance_tokens"], 0)

    def test_strict_inputs_and_unknown_players(self):
        for tokens in (True, -1, 0, "50", 1_000_000_000_001):
            self.assert_api(400, lambda: self.quota.reserve(self.alice["id"], tokens))
            self.assert_api(400, lambda: self.quota.create_code(self.admin, {"tokens": tokens}))
        self.assert_api(400, lambda: self.quota.create_code(self.admin, {"tokens": 50, "admin": True}))
        self.assert_api(400, lambda: self.quota.redeem(self.alice, {"code": "invalid"}))
        self.assert_api(400, lambda: self.quota.create_code(self.admin, {"tokens": 50, "expires_days": True}))
        self.assert_api(401, lambda: self.quota.reserve("missing", 1))
        self.assert_api(401, lambda: self.quota.summary({"id": "missing", "username": "operator"}))


class SqliteQuotaTests(QuotaContract, unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "players.sqlite3"
        self.storage = SqliteStorage(self.path)
        self.init_players()

    def reopen(self):
        return SqliteStorage(self.path)

    def test_offline_migration_preserves_allowance_codes_and_reservations(self):
        code = self.quota.create_code(self.admin, {"tokens": 200})
        self.quota.redeem(self.alice, {"code": code["code"]})
        request = self.quota.reserve(self.alice["id"], 110)
        self.quota.settle(request, 105)
        active = self.quota.reserve(self.alice["id"], 20)
        available = self.quota.create_code(self.admin, {"tokens": 30})
        destination = SqliteStorage(self.path.parent / "destination.sqlite3")
        counts = migrate_sqlite(self.path, destination)
        self.assertEqual(counts["ai_redemption_codes"], 2)
        quota = AIQuota(SqliteStorage(destination.path), self.config)
        self.assertEqual(quota.summary(self.alice), self.quota.summary(self.alice))
        quota.release(active)
        result = quota.redeem(self.bob, {"code": available["code"]})
        self.assertEqual(result["quota"]["balance_tokens"], 30)
        self.assert_api(409, lambda: quota.redeem(self.bob, {"code": code["code"]}))


@unittest.skipUnless(os.environ.get("YGO_TEST_MYSQL_CONFIG"), "No isolated MySQL configuration supplied")
class MySqlQuotaTests(QuotaContract, unittest.TestCase):
    def setUp(self):
        from services.game.mysql_storage import MySqlStorage
        self.database_config = json.loads(os.environ["YGO_TEST_MYSQL_CONFIG"])
        if not self.database_config["name"].startswith("ygo_test_"):
            raise RuntimeError("Quota tests require an isolated database named ygo_test_*")
        self.storage = MySqlStorage(self.database_config)
        clear_mysql_players(self.storage)
        self.init_players()

    def reopen(self):
        from services.game.mysql_storage import MySqlStorage
        return MySqlStorage(self.database_config)


if __name__ == "__main__":
    unittest.main()
