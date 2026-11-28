"""Account UI data survives devices/restarts without importing model secrets."""
import base64
import copy
from io import BytesIO
import random
import tempfile
import threading
import unittest
from pathlib import Path

from PIL import Image

from services.game.account_preferences import BACKGROUND_ID, BACKGROUND_KIND, MAX_BACKGROUND_BYTES
from services.game.application import Application
from services.game.config import DEFAULTS
from services.game.server import WebServer
from .helpers import Client, FakeCatalog, FakeEngine


def image_url(size=(4, 4), mode="RGB", noisy=False):
    image = Image.frombytes(mode, size, random.Random(17).randbytes(size[0] * size[1] * 3)) if noisy else Image.new(mode, size, "blue")
    output = BytesIO()
    image.save(output, format="PNG")
    data = output.getvalue()
    return "data:image/png;base64," + base64.b64encode(data).decode(), data


class AccountPreferencesTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.config = {**copy.deepcopy(DEFAULTS), "client_dir": str(self.root),
                       "data_dir": str(self.root / "data"), "appearance_dir": str(self.root / "appearance"),
                       "ai_autoplay": False, "database": {"driver": "sqlite"}}
        self.start()
        self.a = Client(self.base)
        self.b = Client(self.base)
        self.users = []
        for client, name in ((self.a, "account_prefs_a"), (self.b, "account_prefs_b")):
            status, value, _ = client.request("/api/auth/register", "POST", {"username": name, "password": "test-prefs-password"})
            self.assertEqual(status, 200)
            self.users.append(value["user"])

    def start(self):
        catalog = FakeCatalog()
        catalog.cpu_opponents = lambda: [{"id": "test-cpu", "name": "Test CPU", "custom": True}]
        self.app = Application(self.config, catalog=catalog, engine=FakeEngine())
        self.server = WebServer(("127.0.0.1", 0), self.app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = "http://127.0.0.1:" + str(self.server.server_port)

    def stop(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.app.close()

    def tearDown(self):
        self.stop()
        self.temporary.cleanup()

    def test_account_ui_preferences_survive_fresh_session_and_server_restart(self):
        values = {"current_profile_id": "default", "deck_display_order": "type-rarity",
                  "card_history": [7, 3, 7], "battle_mode": "ai-vs-ai", "battle_profile_a_id": "default",
                  "cpu_opponent_id": "test-cpu", "cpu_deck_id": "starter",
                  "show_match_win_rate": False,
                  "battle_settings": {"lp": 6000, "starting_hand": 4, "draw_count": 2, "master_rule": 4, "no_shuffle": True}}
        status, saved, _ = self.a.request("/api/preferences", "PUT", values)
        self.assertEqual(status, 200)
        self.assertEqual(saved["card_history"], [7, 3])
        self.assertEqual(set(values) - set(saved["saved_fields"]), set())
        other = self.b.request("/api/preferences")[1]
        self.assertEqual(other["card_history"], [])
        self.assertEqual(other["deck_display_order"], "construction")
        self.assertTrue(other["show_match_win_rate"])
        self.stop()
        self.start()
        device = Client(self.base)
        self.assertEqual(device.request("/api/auth/login", "POST", {"username": "account_prefs_a", "password": "test-prefs-password"})[0], 200)
        restored = device.request("/api/preferences")[1]
        for key, value in values.items():
            expected = [7, 3] if key == "card_history" else value
            if key == "battle_settings":
                expected = {**value, "turn_order": "random"}
            self.assertEqual(restored[key], expected)
        persisted = self.app.storage.get_preferences(self.users[0]["id"])
        self.assertNotIn("saved_fields", persisted)
        self.assertNotIn("custom_background", persisted)


    def test_setting_validation_rejects_foreign_references_invalid_values_and_model_fields(self):
        foreign = self.app.save_item(self.users[1], "profiles", None, {"name": "Other profile", "persona": "", "deck_id": "starter"})
        invalid = [{"current_profile_id": foreign["id"]}, {"cpu_opponent_id": "missing-cpu"},
                   {"cpu_deck_id": "foreign-deck"}, {"card_history": [True]}, {"card_history": [0]},
                   {"card_history": list(range(1, 102))}, {"deck_display_order": "shuffle"},
                   {"battle_mode": "model-secret"}, {"battle_settings": {"seed": 7}},
                   {"show_match_win_rate": 1}, {"show_match_win_rate": "false"}, {"show_match_win_rate": None},
                   {"battle_settings": {"lp": 0}}, {"base_url": "secret-address"},
                   {"sk": "secret-token"}, {"client_settings": {"sk": "secret-token"}},
                   {"saved_fields": ["sk"]}]
        before = self.app.storage.get_preferences(self.users[0]["id"])
        for values in invalid:
            with self.subTest(values=list(values)):
                self.assertIn(self.a.request("/api/preferences", "PUT", values)[0], (400, 404))
        self.assertEqual(self.app.storage.get_preferences(self.users[0]["id"]), before)

    def test_hiding_match_win_rate_preserves_server_results_and_new_sessions(self):
        uid = self.users[0]["id"]
        match = [{"user_id": uid, "mode": "match", "result": "win"},
                 {"user_id": self.users[1]["id"], "mode": "match", "result": "loss"}]
        self.assertTrue(self.app.storage.settle_duel("finished-match", match))
        self.assertFalse(self.app.storage.settle_duel("finished-match", match))
        self.app.storage.settle_duel("practice-win", [{"user_id": uid, "mode": "practice", "result": "win"}])
        self.app.storage.settle_duel("computer-loss", [{"user_id": uid, "mode": "cpu", "result": "loss"}])
        before = self.a.request("/api/player")[1]["stats"]
        self.assertEqual(before["by_mode"]["match"], {"duels": 1, "wins": 1, "losses": 0, "draws": 0, "aborted": 0})
        self.assertEqual((before["duels"], before["wins"], before["losses"]), (3, 2, 1))
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"show_match_win_rate": False})[0], 200)
        self.assertEqual(self.a.request("/api/player")[1]["stats"], before)
        self.assertEqual(self.a.request("/api/player", "PUT", {"stats": {"wins": 900}})[0], 400)
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"show_match_win_rate": False, "sk": "secret-token"})[0], 400)
        self.stop()
        self.start()
        device = Client(self.base)
        self.assertEqual(device.request("/api/auth/login", "POST", {"username": "account_prefs_a", "password": "test-prefs-password"})[0], 200)
        self.assertFalse(device.request("/api/preferences")[1]["show_match_win_rate"])
        self.assertEqual(device.request("/api/player")[1]["stats"], before)
        self.assertEqual(device.request("/api/data/export")[1]["player"]["stats"], before)
        other = Client(self.base)
        self.assertEqual(other.request("/api/auth/login", "POST", {"username": "account_prefs_b", "password": "test-prefs-password"})[0], 200)
        self.assertTrue(other.request("/api/preferences")[1]["show_match_win_rate"])
        self.assertEqual(other.request("/api/player")[1]["stats"]["by_mode"]["match"]["losses"], 1)

    def test_large_background_is_database_private_survives_restart_and_exports_with_account(self):
        data_url, payload = image_url((256, 256), noisy=True)
        self.assertGreater(len(payload), 128 * 1024)
        status, value, _ = self.a.request("/api/preferences/background", "PUT", {"data_url": data_url})
        self.assertEqual(status, 200)
        metadata = value["custom_background"]
        self.assertEqual(metadata["size"], len(payload))
        self.assertEqual(self.a.request("/api/preferences")[1]["custom_background"], metadata)
        self.assertNotIn("data", metadata)
        self.assertNotIn("custom_background", self.app.storage.get_preferences(self.users[0]["id"]))
        status, data, headers = self.a.resource(metadata["url"])
        self.assertEqual((status, data), (200, payload))
        self.assertEqual(headers["Cache-Control"], "private, no-store")
        self.assertEqual(headers["Content-Type"], "image/png")
        self.assertEqual(Client(self.base).resource(metadata["url"])[0], 401)
        self.assertEqual(self.b.resource(metadata["url"])[0], 404)
        exported = self.a.request("/api/data/export")[1]
        self.assertEqual(base64.b64decode(exported["custom_background"]["data"]), payload)
        self.stop()
        self.start()
        device = Client(self.base)
        device.request("/api/auth/login", "POST", {"username": "account_prefs_a", "password": "test-prefs-password"})
        self.assertEqual(device.resource(metadata["url"])[1], payload)

    def test_background_replacement_and_clear_remove_stored_image(self):
        first_url, _ = image_url((2, 2))
        next_url, next_payload = image_url((3, 3))
        first = self.a.request("/api/preferences/background", "PUT", {"data_url": first_url})[1]
        current = self.a.request("/api/preferences/background", "PUT", {"data_url": next_url})[1]
        self.assertNotEqual(first, current)
        self.assertEqual(self.a.resource(current["custom_background"]["url"])[1], next_payload)
        self.assertEqual(self.a.request("/api/preferences/background", "DELETE", {})[1], {"custom_background": None})
        self.assertIsNone(self.a.request("/api/preferences")[1]["custom_background"])
        self.assertEqual(self.a.resource("/api/preferences/background")[0], 404)
        self.assertIsNone(self.app.storage.get_item(BACKGROUND_KIND, self.users[0]["id"], BACKGROUND_ID))
        self.assertNotIn("custom_background", self.a.request("/api/data/export")[1])

    def test_background_validation_is_atomic_and_does_not_expand_other_request_limits(self):
        valid_url, payload = image_url()
        self.a.request("/api/preferences/background", "PUT", {"data_url": valid_url})
        invalid = [{"data_url": "data:image/svg+xml;base64," + base64.b64encode(b"<svg/>").decode()},
                   {"data_url": valid_url.replace("image/png", "image/jpeg")},
                   {"data_url": "data:image/png;base64,broken="},
                   {"data_url": image_url((8193, 1))[0]},
                   {"data_url": "data:image/png;base64," + base64.b64encode(b"x" * (MAX_BACKGROUND_BYTES + 1)).decode()},
                   {"data_url": valid_url, "sk": "secret-token"}]
        for values in invalid:
            with self.subTest(kind=values["data_url"][:30]):
                self.assertIn(self.a.request("/api/preferences/background", "PUT", values)[0], (400, 413))
        self.assertEqual(self.a.resource("/api/preferences/background")[1], payload)
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"display_name": "x" * (129 * 1024)})[0], 413)
        self.assertEqual(self.a.request("/api/preferences/background", "PUT", {"data_url": valid_url}, headers={"Origin": "http://other.example"})[0], 403)
