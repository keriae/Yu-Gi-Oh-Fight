"""Independent AI battle deck selection, account validation and saved choices."""
from concurrent.futures import ThreadPoolExecutor
import threading
import unittest
from unittest.mock import patch

from services.game.storage import SqliteStorage
from . import test_server as server_fixture
from .helpers import Client


class AiBattleDeckTests(unittest.TestCase):
    setUp = server_fixture.ServerTests.setUp
    tearDown = server_fixture.ServerTests.tearDown
    register = server_fixture.ServerTests.register

    def save_deck(self, name, start, client=None):
        status, deck, _ = (client or self.a).request("/api/decks", "POST", {
            "name": name, "main": list(range(start, start + 40)), "extra": [], "side": []})
        self.assertEqual(status, 201, deck)
        return deck

    def request_body(self, **values):
        return {"mode": "ai-vs-ai", "deck_id": "starter", "profile_id": "default",
                "profile_a_id": "default", "ai_local": True, "ai_local_a": True, **values}

    def test_same_profile_uses_independent_decks_without_changing_profile(self):
        first = self.save_deck("First AI", 1)
        second = self.save_deck("Second AI", 21)
        profile = self.a.request("/api/profiles/default")[1]
        status, result, _ = self.a.request("/api/duels", "POST", self.request_body(
            deck_a_id=first["id"], deck_b_id=second["id"]))
        self.assertEqual(status, 201, result)
        players = self.app.engine.created_players
        self.assertNotEqual(players[0]["id"], players[1]["id"])
        for index, deck in enumerate((first, second)):
            self.assertEqual(players[index]["deck"]["id"], deck["id"])
            self.assertEqual(players[index]["deck"]["main"], deck["main"])
            self.assertEqual(players[index]["profile"], profile)
            self.assertEqual(players[index]["controller"], self.user_a["id"])
            self.assertTrue(players[index]["ai_local"])
            submitted = self.a.request(f"/api/duels/{result['duel_id']}/deck?player={players[index]['id']}")[1]
            self.assertEqual(submitted["name"], deck["name"])
            self.assertEqual(submitted["main"], deck["main"])
        self.assertEqual(self.a.request("/api/profiles/default")[1], profile)
        self.assertEqual(self.app.duel_meta[result["duel_id"]]["ai_routes"],
                         {player["id"]: "browser" for player in players})

    def test_one_sided_selection_preserves_other_profile_default(self):
        first = self.save_deck("First AI", 1)
        second = self.save_deck("Second AI default", 21)
        self.assertEqual(self.a.request("/api/profiles/default", "PUT", {"deck_id": second["id"]})[0], 200)
        status, result, _ = self.a.request("/api/duels", "POST", self.request_body(deck_a_id=first["id"]))
        self.assertEqual(status, 201, result)
        self.assertEqual([player["deck"]["id"] for player in self.app.engine.created_players],
                         [first["id"], second["id"]])

    def test_invalid_or_foreign_side_selection_does_not_start_an_engine(self):
        foreign = self.save_deck("Foreign AI", 1, self.b)
        status, invalid, _ = self.a.request("/api/decks", "POST", {"name": "Incomplete", "main": [1]})
        self.assertEqual(status, 201, invalid)
        for field in ("deck_a_id", "deck_b_id"):
            for value, expected in ((foreign["id"], 404), ("missing", 404), ("", 404),
                                    (None, 404), (1, 400), (["starter"], 400),
                                    (invalid["id"], 400)):
                with self.subTest(field=field, value=value):
                    status, result, _ = self.a.request("/api/duels", "POST", self.request_body(**{field: value}))
                    self.assertEqual(status, expected, result)
        self.assertEqual(self.app.engine.calls, 0)
        self.assertEqual(self.app.storage.active_duels(), [])

    def test_side_selection_is_rejected_outside_ai_vs_ai(self):
        for mode in ("ai", "cpu", "practice", "puzzle"):
            for field in ("deck_a_id", "deck_b_id"):
                with self.subTest(mode=mode, field=field):
                    status, result, _ = self.a.request("/api/duels", "POST", {"mode": mode, field: "starter"})
                    self.assertEqual(status, 400, result)
        self.assertEqual(self.app.engine.calls, 0)

    def test_side_choices_are_database_backed_and_private_to_the_account(self):
        first = self.save_deck("First AI", 1)
        second = self.save_deck("Second AI", 21)
        values = {"battle_deck_a_id": first["id"], "battle_deck_b_id": second["id"]}
        status, result, _ = self.a.request("/api/preferences", "PUT", values)
        self.assertEqual(status, 200, result)
        for field, value in values.items():
            self.assertEqual(result[field], value)
            self.assertIn(field, result["saved_fields"])
        reopened = SqliteStorage(self.app.storage.path)
        self.assertEqual({field: reopened.get_preferences(self.user_a["id"])[field] for field in values}, values)
        device = Client(self.base)
        self.assertEqual(device.request("/api/auth/login", "POST", {"username": "alice", "password": "password123"})[0], 200)
        for field, value in values.items():
            self.assertEqual(device.request("/api/preferences")[1][field], value)
            self.assertEqual(self.b.request("/api/preferences")[1][field], "")
        profile = self.a.request("/api/profiles/default")[1]
        self.assertEqual(profile["deck_id"], "starter")

    def test_side_preferences_reject_foreign_references_and_preserve_existing_choices(self):
        first = self.save_deck("First AI", 1)
        foreign = self.save_deck("Foreign AI", 21, self.b)
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"battle_deck_a_id": first["id"]})[0], 200)
        before = self.app.storage.get_preferences(self.user_a["id"])
        for field in ("battle_deck_a_id", "battle_deck_b_id"):
            for value in (foreign["id"], "missing", 1, "x" * 81):
                with self.subTest(field=field, value=value):
                    status, result, _ = self.a.request("/api/preferences", "PUT", {field: value})
                    self.assertIn(status, (400, 404), result)
        self.assertEqual(self.app.storage.get_preferences(self.user_a["id"]), before)

    def test_deleting_selected_deck_resets_only_its_side(self):
        first = self.save_deck("First AI", 1)
        second = self.save_deck("Second AI", 21)
        values = {"battle_deck_a_id": first["id"], "battle_deck_b_id": second["id"], "current_deck_id": first["id"]}
        self.assertEqual(self.a.request("/api/preferences", "PUT", values)[0], 200)
        self.assertEqual(self.a.request("/api/decks/" + first["id"], "DELETE")[0], 200)
        saved = self.app.storage.get_preferences(self.user_a["id"])
        self.assertEqual(saved["battle_deck_a_id"], "")
        self.assertEqual(saved["battle_deck_b_id"], second["id"])
        self.assertIn(saved["current_deck_id"], ("starter", second["id"]))
        self.assertEqual(self.a.request("/api/preferences")[1]["battle_deck_a_id"], "")
        self.assertEqual(self.a.request("/api/decks/" + second["id"], "DELETE")[0], 200)
        self.assertEqual(self.app.storage.get_preferences(self.user_a["id"])["battle_deck_b_id"], "")

    def test_deletion_cleanup_does_not_overwrite_a_concurrent_other_side_choice(self):
        first = self.save_deck("First AI", 1)
        second = self.save_deck("Second AI", 21)
        user = self.user_a
        self.app.update_preferences(user, {"battle_deck_a_id": first["id"], "battle_deck_b_id": "starter"})
        read, release, saving, saved_choice = (threading.Event() for _ in range(4))
        original = self.app.storage.get_preferences

        def held_read(uid):
            result = original(uid)
            if threading.current_thread().name.startswith("deck-delete"):
                read.set()
                if not release.wait(5):
                    raise TimeoutError("Deletion preference read was not released")
            return result

        def save_other_side():
            saving.set()
            try:
                return self.app.update_preferences(user, {"battle_deck_b_id": second["id"]})
            finally:
                saved_choice.set()

        with patch.object(self.app.storage, "get_preferences", side_effect=held_read):
            with ThreadPoolExecutor(max_workers=1, thread_name_prefix="deck-delete") as deleting, \
                    ThreadPoolExecutor(max_workers=1, thread_name_prefix="deck-save") as updating:
                removal = deleting.submit(self.app.delete_item, user, "decks", first["id"])
                try:
                    self.assertTrue(read.wait(5))
                    save = updating.submit(save_other_side)
                    self.assertTrue(saving.wait(5))
                    self.assertFalse(saved_choice.wait(.1))
                finally:
                    release.set()
                removal.result(timeout=5)
                save.result(timeout=5)
        saved = original(user["id"])
        self.assertEqual(saved["battle_deck_a_id"], "")
        self.assertEqual(saved["battle_deck_b_id"], second["id"])

    def test_deletion_clears_a_choice_validated_before_the_delete(self):
        first = self.save_deck("First AI", 1)
        user = self.user_a
        read, release, deleting, deleted = (threading.Event() for _ in range(4))
        original = self.app.storage.list_items

        def held_decks(kind, uid):
            result = original(kind, uid)
            if kind == "decks" and threading.current_thread().name.startswith("deck-save"):
                read.set()
                if not release.wait(5):
                    raise TimeoutError("Preference deck validation was not released")
            return result

        def delete_selected():
            deleting.set()
            try:
                return self.app.delete_item(user, "decks", first["id"])
            finally:
                deleted.set()

        with patch.object(self.app.storage, "list_items", side_effect=held_decks):
            with ThreadPoolExecutor(max_workers=1, thread_name_prefix="deck-save") as updating, \
                    ThreadPoolExecutor(max_workers=1, thread_name_prefix="deck-delete") as removing:
                save = updating.submit(self.app.update_preferences, user, {"battle_deck_a_id": first["id"]})
                try:
                    self.assertTrue(read.wait(5))
                    removal = removing.submit(delete_selected)
                    self.assertTrue(deleting.wait(5))
                    self.assertFalse(deleted.wait(.1))
                finally:
                    release.set()
                save.result(timeout=5)
                removal.result(timeout=5)
        self.assertEqual(self.app.storage.get_preferences(user["id"])["battle_deck_a_id"], "")
        self.assertIsNone(self.app.storage.get_item("decks", user["id"], first["id"]))
