"""Quota endpoints use session identity and enforce administrator permissions."""
import copy
import tempfile
import threading
import unittest

from services.game.application import Application
from services.game.config import DEFAULTS
from services.game.server import WebServer
from .helpers import Client, FakeCatalog, FakeEngine


class AIQuotaHTTPTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        config = copy.deepcopy(DEFAULTS)
        config.update(database={"driver": "sqlite"}, data_dir=self.temp.name,
                      client_dir=self.temp.name, appearance_dir=self.temp.name,
                      ai_autoplay=False)
        config["ai_quota"]["admin_accounts"] = [{"username":"admin","password":"test-password"}]
        self.app = Application(config, catalog=FakeCatalog(), engine=FakeEngine())
        self.server = WebServer(("127.0.0.1", 0), self.app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.admin, self.player, self.other = [Client(self.base) for _ in range(3)]
        for client, name in ((self.admin, "admin"), (self.player, "player"), (self.other, "other")):
            mode = "login" if client is self.admin else "register"
            status, result, _ = client.request(f"/api/auth/{mode}", "POST", {"username": name, "password": "test-password"})
            self.assertEqual(status, 200, result)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.app.close()
        self.temp.cleanup()

    def create_code(self, tokens=1000):
        status, result, _ = self.admin.request("/api/admin/ai/codes", "POST", {"tokens": tokens, "expires_days": 30})
        self.assertEqual(status, 201, result)
        return result

    def test_login_and_server_administrator_permissions(self):
        anonymous = Client(self.base)
        for path, method, body in (("/api/ai/quota", "GET", None),
                                   ("/api/ai/quota/redeem", "POST", {"code": "fake"}),
                                   ("/api/admin/ai/codes", "GET", None),
                                   ("/api/admin/ai/codes", "POST", {"tokens": 1000})):
            self.assertEqual(anonymous.request(path, method, body)[0], 401)
        self.assertTrue(self.admin.request("/api/ai/quota")[1]["is_admin"])
        self.assertFalse(self.player.request("/api/ai/quota")[1]["is_admin"])
        self.assertEqual(self.player.request("/api/admin/ai/codes")[0], 403)
        self.assertEqual(self.player.request("/api/admin/ai/codes", "POST", {"tokens": 1000, "is_admin": True})[0], 403)
        code = self.create_code()
        self.assertEqual(self.player.request(f'/api/admin/ai/codes/{code["id"]}/revoke', "POST", {})[0], 403)

    def test_redeem_is_account_scoped_and_code_plaintext_is_not_listed(self):
        code = self.create_code(12345)
        listed = self.admin.request("/api/admin/ai/codes")[1]["items"]
        self.assertEqual(len(listed), 1)
        self.assertNotIn(code["code"], str(listed))
        status, result, _ = self.player.request("/api/ai/quota/redeem", "POST", {"code": code["code"]})
        self.assertEqual(status, 200, result)
        self.assertEqual(result["redeemed_tokens"], 12345)
        self.assertEqual(result["quota"]["balance_tokens"], 12345)
        self.assertEqual(result["quota"]["daily_remaining_tokens"], 50_000_000)
        self.assertEqual(self.other.request("/api/ai/quota")[1]["balance_tokens"], 0)
        self.assertEqual(self.other.request("/api/ai/quota/redeem", "POST", {"code": code["code"]})[0], 409)
        self.assertEqual(self.player.request("/api/ai/quota")[1]["balance_tokens"], 12345)

    def test_revoke_and_cross_origin_redeem_cannot_grant_balance(self):
        code = self.create_code()
        path = f'/api/admin/ai/codes/{code["id"]}/revoke'
        self.assertEqual(self.admin.request(path, "POST", {})[0], 200)
        self.assertNotEqual(self.player.request("/api/ai/quota/redeem", "POST", {"code": code["code"]})[0], 200)
        usable = self.create_code()
        status = self.player.request("/api/ai/quota/redeem", "POST", {"code": usable["code"]}, {"Origin": "https://foreign.invalid"})[0]
        self.assertEqual(status, 403)
        self.assertEqual(self.player.request("/api/ai/quota")[1]["balance_tokens"], 0)

    def test_client_cannot_supply_a_different_quota_identity(self):
        code = self.create_code()
        status = self.player.request("/api/ai/quota/redeem", "POST", {"code": code["code"], "user_id": "admin"})[0]
        self.assertEqual(status, 400)
        self.assertEqual(self.player.request("/api/ai/quota")[1]["balance_tokens"], 0)
