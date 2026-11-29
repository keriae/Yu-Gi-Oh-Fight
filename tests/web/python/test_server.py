"""HTTP integration and persistence tests; no network model calls or private credentials."""
from .resources import resource_config, native_config
import copy
import base64
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.parse import urlsplit

from services.game.application import Application
from services.game.validation import ApiError
from services.game.config import DEFAULTS
from services.game.matchmaking import Matchmaker
from services.game.server import WebServer
from services.game.ai import model_decision, model_text
from services.game.replays import replay_frame
from services.game.storage import SqliteStorage
from services.game.catalog import Catalog
from services.game.appearance import AppearanceCatalog
from services.game.duel import DuelEngine


from .helpers import Client, FakeCatalog, FakeEngine


class ModelChoiceEngine(FakeEngine):
    """A mock core with two legal continuations, so a model request is needed."""
    def create(self, players, mode, settings=None):
        did = super().create(players, mode, settings)
        self.states[did]["prompt"].update(kind=11, actions=[
            {"id": "summon", "kind": "summon", "label": "通常召唤"},
            {"id": "end", "kind": "end", "label": "结束回合"},
        ])
        return did

    def respond(self, did, uid, prompt_id, ids):
        # This mock models only revision progression, not real card rules.
        super().respond(did, uid, prompt_id, ["summon"] if ids == ["end"] else ids)


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.config = copy.deepcopy(DEFAULTS)
        self.config["database"] = {"driver": "sqlite"}
        self.config["ai_autoplay"] = False
        self.config["data_dir"] = self.temp.name
        self.config["client_dir"] = str(Path(self.temp.name))
        self.config["appearance_dir"] = str(Path(self.temp.name) / "appearance")
        appearance = Path(self.config["appearance_dir"])
        self.png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=")
        entries = []
        for category, ids in {"avatar": ("1010001", "1010002"), "frame": ("1030001",), "sleeve": ("1070001",), "field": ("1090001",)}.items():
            folder = appearance / category
            folder.mkdir(parents=True)
            for item_id in ids:
                (folder / (item_id + ".png")).write_bytes(self.png)
                entries.append({"category": category, "id": item_id, "path": category + "/" + item_id + ".png"})
                if category == "avatar" and item_id == "1010001":
                    thumbnails = folder / "thumb"
                    thumbnails.mkdir()
                    (thumbnails / (item_id + ".png")).write_bytes(self.png)
                    entries[-1]["preview_path"] = entries[-1]["path"]
                    entries[-1]["path"] = "avatar/thumb/1010001.png"
        # An invalid manifest entry cannot expose files outside the appearance root.
        (Path(self.temp.name) / "private.png").write_bytes(self.png)
        entries.append({"category": "avatar", "id": "1010999", "path": "../private.png"})
        (appearance / "manifest.json").write_text(json.dumps({"schema": 1, "items": entries}))
        self.config["ai"]["sk"] = "NEVER_EXPOSE_TEST_KEY"
        self.app = Application(self.config, catalog=FakeCatalog(), engine=FakeEngine())
        self.server = WebServer(("127.0.0.1", 0), self.app)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base = f"http://127.0.0.1:{self.server.server_address[1]}"
        self.a, self.b = Client(self.base), Client(self.base)
        self.user_a = self.register(self.a, "alice")
        self.user_b = self.register(self.b, "bob")

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)
        self.app.close()
        self.temp.cleanup()

    def register(self, client, username):
        code, body, headers = client.request("/api/auth/register", "POST", {"username": username, "password": "password123"})
        self.assertEqual(code, 200, body)
        cookie = headers.get("Set-Cookie")
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        return body["user"]

    def test_accounts_sessions_and_storage_isolation(self):
        self.assertEqual(self.a.request("/api/session")[1]["user"], self.user_a)
        new_deck = {"name": "Alice private", "main": [1], "extra": [], "side": []}
        code, deck, _ = self.a.request("/api/decks", "POST", new_deck)
        self.assertEqual(code, 201)
        self.assertEqual(self.b.request("/api/decks/" + deck["id"])[0], 404)
        self.assertEqual(self.b.request("/api/decks/" + deck["id"], "DELETE")[0], 404)
        self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
        self.assertEqual(self.a.request("/api/decks")[0], 401)
        self.assertEqual(self.a.request("/api/auth/login", "POST", {"username": "ALICE", "password": "password123"})[0], 200)
        self.assertEqual(self.a.request("/api/decks/" + deck["id"])[1]["name"], "Alice private")
        restarted = SqliteStorage(Path(self.temp.name) / "players.sqlite3")
        self.assertEqual(restarted.get_item("decks", self.user_a["id"], deck["id"])["name"], "Alice private")

    def test_native_counter_http_body_accepts_u16_total_without_expanding_other_routes(self):
        body = {'prompt_id': 'counter-room:1', 'action_ids': ['31'] * 65535}
        with patch.object(self.app, 'respond', side_effect=lambda did, uid, body: {'count': len(body['action_ids'])}) as respond:
            status, result, _ = self.a.request('/api/duels/counter-room/respond', 'POST', body)
            self.assertEqual((status, result), (200, {'count': 65535}))
            self.assertEqual(respond.call_count, 1)
            self.assertEqual(self.a.request('/api/duels/counter-room/ai', 'POST', body)[0], 413)
            body['action_ids'] = ['31'] * 100000
            self.assertEqual(self.a.request('/api/duels/counter-room/respond', 'POST', body)[0], 413)
            self.assertEqual(respond.call_count, 1)

    def test_deck_groups_are_account_scoped_and_survive_editor_saves(self):
        code, deck, _ = self.a.request("/api/decks", "POST", {"name": "Grouped", "group": "青眼构筑", "main": [1], "extra": [], "side": []})
        self.assertEqual(code, 201, deck)
        self.assertEqual(deck["group"], "青眼构筑")
        self.assertEqual(self.a.request("/api/decks/" + deck["id"], "PUT", {"name": "Edited", "main": [1, 2], "extra": [], "side": []})[1]["group"], "青眼构筑")
        self.assertEqual(self.b.request("/api/decks/" + deck["id"], "PUT", {"name": "Edited", "group": "他人分组", "main": [1]})[0], 404)
        self.assertEqual(self.a.request("/api/decks", "POST", {"name": "x", "group": "x" * 81, "main": [1]})[0], 400)
        self.assertEqual(self.a.request("/api/decks", "POST", {"name": "x", "group": "收藏", "sk": "private", "main": [1]})[0], 400)
        anonymous = Client(self.base)
        code, banlist, _ = anonymous.request("/api/banlist")
        self.assertEqual(code, 200)
        self.assertEqual(banlist["name"], "2026.10")
        self.assertEqual(banlist["items"][0]["limit"], 1)

    def test_personal_cover_uses_extra_monster_before_main_and_is_never_stored(self):
        original_card = self.app.catalog.card
        def typed_card(code):
            card = original_card(code)
            if card:
                card['type'] = {1: 2, 2: 4, 3: 1, 4: 0x41}.get(code, 1)
            return card
        with patch.object(self.app.catalog, 'card', side_effect=typed_card):
            for main, extra, side, expected in (([1, 3], [4], [2], 4), ([1, 3], [], [], 3),
                                                ([1, 2], [], [], 1), ([], [], [3], 0)):
                status, saved, _ = self.a.request('/api/decks', 'POST', {'name': 'Cover parity', 'main': main, 'extra': extra, 'side': side})
                self.assertEqual(status, 201, saved)
                self.assertEqual(saved['cover'], expected)
                stored = self.app.storage.get_item('decks', self.user_a['id'], saved['id'])
                self.assertNotIn('cover', stored)
                self.assertEqual(self.a.request('/api/decks/' + saved['id'])[1]['cover'], expected)
                listed = next(deck for deck in self.a.request('/api/decks')[1]['items'] if deck['id'] == saved['id'])
                self.assertEqual(listed['cover'], expected)
                changed = self.a.request('/api/decks/' + saved['id'], 'PUT', {'name': 'Renamed'})[1]
                self.assertEqual(changed['cover'], expected)
                self.assertNotIn('cover', self.app.storage.get_item('decks', self.user_a['id'], saved['id']))
                self.assertEqual(self.b.request('/api/decks/' + saved['id'])[0], 404)
            self.assertEqual(self.app.catalog.deck_cover({'main': [], 'extra': [2], 'side': [3]}), 0)

    def test_cover_preserves_explicit_recommendation_and_existing_pickup_read_metadata(self):
        deck = {'name': 'Source', 'main': [1], 'extra': [2], 'side': [3]}
        before = copy.deepcopy(deck)
        self.assertEqual(self.app.catalog.deck_cover({**deck, 'pickup': [0, -2, 4, 5]}), 4)
        self.assertEqual(self.app.catalog.deck_cover({**deck, 'Pickup': [0, 5]}), 5)
        self.assertEqual(self.app.catalog.deck_cover({**deck, 'cover': 6, 'pickup': [4]}), 6)
        self.assertEqual(deck, before)
        self.assertEqual(self.a.request('/api/decks', 'POST', {**deck, 'pickup': [4]})[0], 400)
        self.assertEqual(self.a.request('/api/decks', 'POST', {**deck, 'cover': 6})[0], 400)
        legacy = {**deck, 'id': 'native-metadata', 'extra': [], 'cover': 6, 'pickup': [0, 4]}
        self.app.storage.put_item('decks', self.user_a['id'], legacy)
        self.assertEqual(self.a.request('/api/decks/native-metadata')[1]['cover'], 6)
        self.assertEqual(self.a.request('/api/decks/native-metadata', 'PUT', {'name': 'Renamed'})[1]['cover'], 6)
        stored = self.app.storage.get_item('decks', self.user_a['id'], 'native-metadata')
        self.assertEqual(stored['cover'], 6)
        self.assertEqual(stored['pickup'], [0, 4])

    def test_wallpaper_writes_require_supported_whole_background(self):
        layer = {'sprite_path': 'avatar/1010001.png', 'transform_chain': [{'rect_transform': {}}],
                 'active_in_hierarchy': True, 'enabled': True, 'native_color': {'a': 1}}
        for item_id, kind in (('1130001', 'native-ui-sprite-layers'), ('1135001', 'spine-atlas')):
            self.app.appearance_catalog.add_entry({'category': 'wallpaper', 'id': item_id,
                'path': 'avatar/1010001.png', 'rendering_kind': kind, 'native_ui_layers': [layer],
                'native_reference_canvas': {'reference_resolution': [1920, 1080]}})
        for patch in ({'appearance_global': {'wallpaper': '1135001'}},
                      {'appearance': {'wallpaper': '1135001'}}, {'client_settings': {'Background': 'wallpaper:1135001'}}):
            self.assertEqual(self.a.request('/api/preferences', 'PUT', patch)[0], 400)
        self.assertEqual(self.a.request('/api/preferences', 'PUT', {'appearance_global': {'wallpaper': '1130001'}})[0], 200)
        self.assertEqual(self.a.request('/api/preferences', 'PUT', {'appearance_global': {'wallpaper': '0'}})[0], 200)

    def test_partial_updates_preserve_deck_and_profile_data_and_deleted_deck_references(self):
        code, deck, _ = self.a.request("/api/decks", "POST", {"name": "Original", "group": "战术", "main": [1, 2], "extra": [], "side": []})
        self.assertEqual(code, 201)
        did = deck["id"]
        renamed = self.a.request("/api/decks/" + did, "PUT", {"name": "Renamed"})[1]
        self.assertEqual(renamed["main"], [1, 2])
        self.assertEqual(renamed["group"], "战术")
        self.assertEqual(self.a.request("/api/decks/" + did, "PUT", {"group": "收藏"})[1]["name"], "Renamed")
        profile = self.a.request("/api/profiles/default")[1]
        updated = self.a.request("/api/profiles/default", "PUT", {"deck_id": did})[1]
        self.assertEqual(updated["name"], profile["name"])
        self.assertEqual(updated["persona"], profile["persona"])
        self.assertEqual(updated["appearance"], profile["appearance"])
        face = self.a.request("/api/profiles/default", "PUT", {"appearance": {"face": "1010002"}})[1]
        self.assertEqual(face["appearance"]["frame"], profile["appearance"]["frame"])
        self.a.request("/api/preferences", "PUT", {"current_deck_id": did})
        self.assertEqual(self.b.request("/api/decks/" + did, "DELETE")[0], 404)
        self.assertEqual(self.a.request("/api/decks/" + did, "DELETE")[0], 200)
        self.assertEqual(self.a.request("/api/profiles/default")[1]["deck_id"], "starter")
        self.assertEqual(self.app.storage.get_preferences(self.user_a["id"])["current_deck_id"], "starter")
        self.assertEqual(self.a.request("/api/profiles/default", "DELETE")[0], 409)
        self.assertEqual(self.a.request("/api/decks/starter", "PUT", {"sk": "private"})[0], 400)

    def test_empty_groups_copy_rename_delete_and_account_isolation(self):
        code, group, _ = self.a.request("/api/deck-groups", "POST", {"name": "青眼分组"})
        self.assertEqual(code, 201)
        gid = group["id"]
        groups = self.a.request("/api/deck-groups")[1]["items"]
        self.assertEqual(next(item for item in groups if item["id"] == gid)["count"], 0)
        self.assertFalse(any(item["name"] == "青眼分组" for item in self.b.request("/api/deck-groups")[1]["items"]))
        deck = self.a.request("/api/decks", "POST", {"name": "Grouped", "group": "青眼分组", "main": [1]})[1]
        self.a.request("/api/profiles/default", "PUT", {"deck_id": deck["id"]})
        self.assertEqual(self.b.request("/api/deck-groups/" + gid, "PUT", {"name": "Stolen"})[0], 404)
        renamed = self.a.request("/api/deck-groups/" + gid, "PUT", {"name": "青眼新版"})[1]
        self.assertEqual(renamed["count"], 1)
        self.assertEqual(self.a.request("/api/decks/" + deck["id"])[1]["group"], "青眼新版")
        code, duplicate, _ = self.a.request("/api/deck-groups", "POST", {"name": "独立副本", "source_id": gid})
        self.assertEqual(code, 201)
        self.assertEqual(duplicate["count"], 1)
        copied = next(item for item in self.a.request("/api/decks")[1]["items"] if item["group"] == "独立副本")
        self.assertNotEqual(copied["id"], deck["id"])
        self.assertEqual(copied["main"], [1])
        self.assertEqual(self.a.request("/api/deck-groups", "POST", {"name": "独立副本"})[0], 409)
        deleted = self.a.request("/api/deck-groups/" + gid, "DELETE", {})[1]
        self.assertEqual(deleted["deleted_decks"], 1)
        self.assertEqual(self.a.request("/api/decks/" + deck["id"])[0], 404)
        self.assertEqual(self.a.request("/api/decks/" + copied["id"])[0], 200)
        self.assertNotEqual(self.a.request("/api/profiles/default")[1]["deck_id"], deck["id"])
        self.assertEqual(self.a.request("/api/deck-groups/default", "DELETE", {})[0], 400)
        for invalid in ({"name": "x"*81}, {"name": "全部"}, {"name": "x", "sk": "secret"}):
            self.assertEqual(self.a.request("/api/deck-groups", "POST", invalid)[0], 400)

    def test_card_records_keep_bookmarks_and_rarity_private_and_persistent(self):
        code, item, _ = self.a.request("/api/card-records/1", "PUT", {"bookmarked": True})
        self.assertEqual(code, 200)
        self.assertEqual(item["rarity"], "normal")
        item = self.a.request("/api/card-records/1", "PUT", {"rarity": "royal"})[1]
        self.assertTrue(item["bookmarked"])
        self.assertEqual(self.b.request("/api/card-records")[1]["items"], [])
        self.assertEqual(self.b.request("/api/card-records/1", "DELETE", {})[0], 404)
        restarted = SqliteStorage(Path(self.temp.name)/"players.sqlite3")
        self.assertEqual(restarted.get_item("card-records", self.user_a["id"], "1")["rarity"], "royal")
        self.assertEqual(self.a.request("/api/card-records/999", "PUT", {"bookmarked": True})[0], 404)
        for invalid in ({"bookmarked": 1}, {"rarity": "unknown"}, {"sk": "private"}):
            self.assertEqual(self.a.request("/api/card-records/1", "PUT", invalid)[0], 400)
        self.assertEqual(self.a.request("/api/card-records/1", "DELETE", {})[0], 200)
        self.assertEqual(self.a.request("/api/card-records")[1]["items"], [])

    def test_replay_rename_delete_and_data_export_are_account_scoped(self):
        replay = {"id": "managed-replay", "status": "finished", "players": [], "frames": [{"revision": 1}], "log": []}
        self.app.storage.record_duel("managed-replay", self.user_a["id"], replay)
        code, renamed, _ = self.a.request("/api/replays/managed-replay", "PUT", {"name": "青眼胜局"})
        self.assertEqual(code, 200)
        self.assertEqual(renamed["frames"], replay["frames"])
        self.assertEqual(self.a.request("/api/replays")[1]["items"][0]["name"], "青眼胜局")
        self.assertEqual(self.b.request("/api/replays/managed-replay", "PUT", {"name": "Stolen"})[0], 404)
        self.assertEqual(self.b.request("/api/replays/managed-replay", "DELETE", {})[0], 404)
        exported = self.a.request("/api/data/export?kind=all")[1]
        self.assertEqual(exported["schema"], 1)
        self.assertEqual(exported["replays"][0]["name"], "青眼胜局")
        self.assertIn("profiles", exported)
        self.assertIn("preferences", exported)
        self.assertIn("groups", exported)
        self.assertNotIn("NEVER_EXPOSE_TEST_KEY", json.dumps(exported))
        self.assertEqual(self.b.request("/api/data/export?kind=replays")[1]["replays"], [])
        self.assertNotIn("replays", self.a.request("/api/data/export?kind=decks")[1])
        self.assertEqual(self.a.request("/api/data/export?kind=unknown")[0], 400)
        self.assertEqual(self.a.request("/api/replays/managed-replay", "PUT", {"name": "x", "sk": "private"})[0], 400)
        self.assertEqual(self.a.request("/api/replays/managed-replay", "DELETE", {})[0], 200)
        self.assertEqual(self.a.request("/api/replays/managed-replay")[0], 404)

    def test_catalog_codes_filters_sort_and_empty_codes(self):
        result = self.a.request("/api/catalog?codes=5,6&sort=code")[1]
        self.assertEqual([card["code"] for card in result["cards"]], [5, 6])
        result = self.a.request("/api/catalog?codes=5,6&kind=monster&sort=atk")[1]
        self.assertEqual([card["code"] for card in result["cards"]], [6, 5])
        self.assertEqual(self.a.request("/api/catalog?codes=")[1], {"cards": [], "total": 0})
        result = self.a.request("/api/catalog?codes=5,6&attribute=16&level=6&sort=name")[1]
        self.assertEqual([card["code"] for card in result["cards"]], [5])
        result = self.a.request("/api/catalog?codes=5,6&sort=atk&offset=1&limit=1")[1]
        self.assertEqual(result["total"], 2)
        self.assertEqual(result["cards"][0]["code"], 5)
        for query in ("codes=1,evil", "codes=1,,2", "kind=unknown", "attribute=nope", "level=99", "sort=unknown"):
            self.assertEqual(self.a.request("/api/catalog?"+query)[0], 400)

    def test_catalog_related_packed_archetypes_names_aliases_and_filter_composition(self):
        catalog = Catalog.__new__(Catalog)
        catalog.cards = {code: {"code": code, "name": f"Card {code}", "desc": "", "type": 1,
                               "alias": 0, "setcode": 0, "level": 5, "attribute": 32,
                               "atk": code * 100, "def": 0} for code in range(1, 15)}
        # A negative SQLite int64 still contains four unsigned 16-bit set slots.
        packed = (0x8000 << 48) | (0x1abc << 32) | (0x8123 << 16)
        catalog.cards[1].update(name="星之骑士", setcode=packed - (1 << 64),
                                desc="可以发动「检索法术」并检索「龙盟」卡。")
        catalog.cards[2].update(setcode=0x3123, attribute=16, level=6)
        catalog.cards[3]["setcode"] = 0x3124
        catalog.cards[4].update(alias=1, attribute=16, level=6)
        catalog.cards[5].update(name="检索法术", type=2)
        catalog.cards[6].update(desc="保护「星之骑士」。", type=2)
        catalog.cards[7]["name"] = "星之骑士"
        catalog.cards[8].update(type=0x4001, setcode=0x1123)
        catalog.cards[9]["desc"] = "未引用的泛用文字：星之骑士"
        catalog.cards[10]["setcode"] = 0x5abc << 48
        catalog.cards[11]["desc"] = "回收「检索法术」。"
        catalog.cards[12]["desc"] = "检索「星眷」卡。"
        catalog.cards[13]["desc"] = "检索「无关系列」卡。"
        catalog.cards[14]["setcode"] = 0x2789
        catalog._setnames = {"星眷": 0x123, "龙盟": 0x789}
        catalog._related_cache = {}
        before = copy.deepcopy(catalog.cards)
        with patch.object(self.app.catalog, "search", side_effect=catalog.search):
            related = self.a.request("/api/catalog?related=1&sort=atk")[1]
            self.assertEqual([card["code"] for card in related["cards"]], [14, 12, 11, 10, 7, 6, 5, 4, 2])
            filtered = self.a.request("/api/catalog?related=1&codes=1,2,4,5,6,7&kind=monster&sort=atk&offset=1&limit=1")[1]
            self.assertEqual(filtered["total"], 3)
            self.assertEqual([card["code"] for card in filtered["cards"]], [4])
            filtered = self.a.request("/api/catalog?related=1&attribute=16&level=6&sort=atk")[1]
            self.assertEqual([card["code"] for card in filtered["cards"]], [4, 2])
            self.assertEqual(self.a.request("/api/catalog?related=1&codes=1")[1], {"cards": [], "total": 0})
            self.assertEqual(self.a.request("/api/catalog?related=999")[1], {"cards": [], "total": 0})
        self.assertEqual(catalog.cards, before)
        for value in ("", "0", "-1", "1.5", "1,2", "4294967296"):
            self.assertEqual(self.a.request("/api/catalog?related=" + value)[0], 400)

    def test_academy_copy_provenance_survives_edits_and_rename_without_resetting_cards(self):
        existing = copy.deepcopy(self.app.storage.list_items("decks", self.user_a["id"]))
        status, copied, _ = self.a.request("/api/decks", "POST", {"academy_id": "starter", "group": "学院练习"})
        self.assertEqual(status, 201, copied)
        self.assertNotEqual(copied["id"], "starter")
        self.assertEqual(copied["academy_id"], "starter")
        self.assertEqual(copied["main"], list(range(1, 41)))
        path = "/api/decks/" + copied["id"]
        status, edited, _ = self.a.request(path, "PUT", {"name": "My opening", "main": [1, 2], "academy_id": "starter"})
        self.assertEqual(status, 200, edited)
        self.assertEqual(edited["main"], [1, 2])
        self.assertEqual(edited["name"], "My opening")
        self.assertEqual(edited["academy_id"], "starter")
        renamed = self.a.request(path, "PUT", {"name": "Renamed opening"})[1]
        self.assertEqual(renamed["main"], [1, 2])
        self.assertEqual(renamed["academy_id"], "starter")
        self.assertEqual(self.a.request(path)[1], renamed)
        listed = self.a.request("/api/decks")[1]["items"]
        self.assertEqual(next(deck for deck in listed if deck["id"] == copied["id"]), renamed)
        self.assertEqual(renamed['cover'],1)
        self.assertEqual([deck for deck in listed if deck["id"] != copied["id"]],
                         [{**deck,'cover':self.app.catalog.deck_cover(deck)} for deck in existing])
        self.assertEqual([deck for deck in self.app.storage.list_items('decks',self.user_a['id']) if deck['id']!=copied['id']],existing)
        stored_renamed=self.app.storage.get_item('decks',self.user_a['id'],copied['id'])
        self.assertNotIn('cover',stored_renamed)
        self.assertEqual(stored_renamed,{key:value for key,value in renamed.items() if key!='cover'})
        self.assertEqual(self.b.request(path)[0], 404)
        for invalid in ("unknown", "", None, True):
            self.assertEqual(self.a.request(path, "PUT", {"academy_id": invalid})[0], 400)
            self.assertEqual(self.a.request("/api/decks", "POST", {"academy_id": invalid})[0], 400)
        self.assertEqual(self.a.request(path)[1], renamed)
        restarted = SqliteStorage(Path(self.temp.name) / "players.sqlite3")
        self.assertEqual(restarted.get_item("decks", self.user_a["id"], copied["id"]), stored_renamed)

    def test_secrets_never_accepted_or_public(self):
        public = self.a.request("/api/config")[1]
        self.assertNotIn("sk", public)
        self.assertNotIn("base_url", public)
        self.assertNotIn("NEVER_EXPOSE", json.dumps(public))
        code, _, _ = self.a.request("/api/profiles", "POST", {"name": "Private", "sk": "browser-secret", "base_url": "http://private"})
        self.assertEqual(code, 400)
        profile = self.a.request("/api/profiles")[1]["items"][0]
        self.assertNotIn("sk", profile)
        self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "sk": "browser-secret"})[0], 400)

    def test_preferences_are_persistent_isolated_and_strictly_filtered(self):
        defaults = self.a.request("/api/preferences")[1]
        self.assertEqual(defaults["display_name"], "alice")
        self.assertEqual(defaults["theme"], "light")
        self.assertEqual(defaults["current_deck_id"], "starter")
        self.assertEqual(defaults["appearance"]["face"], "1010001")
        body = {"display_name": "青眼决斗者", "theme": "light", "appearance": {"face": "1010002"}, "voice_enabled": True}
        code, changed, _ = self.a.request("/api/preferences", "PUT", body)
        self.assertEqual(code, 200, changed)
        self.assertEqual(changed["appearance"]["face"], "1010002")
        self.assertEqual(changed["appearance"]["protector"], "1070001")
        self.assertEqual(self.b.request("/api/preferences")[1]["display_name"], "bob")
        self.assertEqual(self.b.request("/api/preferences")[1]["appearance"]["face"], "1010001")
        private_deck = self.a.request("/api/decks", "POST", {"name": "Private", "main": [1], "extra": [], "side": []})[1]
        self.assertEqual(self.b.request("/api/preferences", "PUT", {"current_deck_id": private_deck["id"]})[0], 404)
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"current_deck_id": private_deck["id"]})[0], 200)
        for invalid in ({"sk": "private"}, {"base_url": "https://private.invalid"}, {"appearance": {"sk": "private"}}, {"appearance": {"face": "1010999"}}, {"appearance": {"face": "../../private.png"}}, {"voice_enabled": "yes"}, {"theme": "unknown"}):
            self.assertEqual(self.a.request("/api/preferences", "PUT", invalid)[0], 400)
        restarted = SqliteStorage(Path(self.temp.name) / "players.sqlite3")
        persisted = restarted.get_preferences(self.user_a["id"])
        self.assertEqual(persisted["display_name"], "青眼决斗者")
        self.assertEqual(persisted["appearance"]["face"], "1010002")
        self.assertNotIn("private.invalid", json.dumps(persisted))
        self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
        self.assertEqual(self.a.request("/api/preferences")[0], 401)
        self.assertEqual(self.a.request("/api/preferences", "PUT", body)[0], 401)

    def test_light_default_preserves_existing_classic_and_does_not_write_fallback_preferences(self):
        self.assertEqual(self.app.storage.get_preferences(self.user_a["id"])["theme"], "light")
        self.assertEqual(self.a.request("/api/preferences", "PUT", {"theme": "classic"})[0], 200)
        classic = self.app.storage.get_preferences(self.user_a["id"])
        self.assertEqual(classic["theme"], "classic")
        self.assertEqual(self.a.request("/api/preferences")[1]["theme"], "classic")
        self.assertEqual(self.app.storage.get_preferences(self.user_a["id"]), classic)
        fallback = {"display_name": "旧账号", "current_deck_id": "starter"}
        self.app.storage.put_preferences(self.user_b["id"], fallback)
        self.assertEqual(self.b.request("/api/preferences")[1]["theme"], "light")
        self.assertEqual(self.app.storage.get_preferences(self.user_b["id"]), fallback)
        restarted = SqliteStorage(Path(self.temp.name) / "players.sqlite3")
        self.assertEqual(restarted.get_preferences(self.user_a["id"])["theme"], "classic")

    def test_public_appearance_catalog_and_resources_use_an_allowlist(self):
        anonymous = Client(self.base)
        for endpoint in ("/api/catalog", "/api/academy", "/api/puzzles", "/api/appearance"):
            self.assertEqual(anonymous.request(endpoint)[0], 200)
        catalog = anonymous.request("/api/appearance")[1]
        face = next(category for category in catalog["categories"] if category["id"] == "face")
        self.assertEqual([item["id"] for item in face["items"]], ["1010001", "1010002"])
        self.assertNotIn(self.temp.name, json.dumps(catalog))
        code, pixels, headers = anonymous.resource(face["items"][0]["image"])
        self.assertEqual(code, 200)
        self.assertEqual(pixels, self.png)
        self.assertEqual(headers["Content-Type"], "image/png")
        self.assertEqual(self.app.appearance_catalog.asset(face["items"][0]["image"]).parent.name, "thumb")
        self.assertEqual(anonymous.resource(face["items"][0]["preview"])[0], 200)
        for route in ("/appearance/../private.png", "/appearance/face/1010999.png", "/appearance/manifest.json", "/appearance/face/1010001.png/../../private.png"):
            self.assertEqual(anonymous.resource(route)[0], 404)
        self.assertEqual(anonymous.request("/api/decks")[0], 401)

    def test_card_images_prefer_existing_full_faces_and_reject_unknown_cards(self):
        folder = Path(self.config["client_dir"]) / "Picture/CardGenerated"
        folder.mkdir(parents=True)
        (folder / "1.png").write_bytes(self.png)
        anonymous = Client(self.base)
        code, pixels, headers = anonymous.resource("/card-image/1")
        self.assertEqual(code, 200)
        self.assertEqual(pixels, self.png)
        self.assertEqual(headers["Content-Type"], "image/png")
        self.assertFalse((Path(self.config["data_dir"]) / "card-images").exists())
        for route in ("/card-image/999", "/card-image/../../private.png", "/card-image/1.png", "/card-image/-1"):
            self.assertEqual(anonymous.resource(route)[0], 404)

    def test_appearance_upgrade_changes_cache_urls_and_serves_new_media_with_normal_caching(self):
        anonymous=Client(self.base)
        def face():
            catalog=anonymous.request('/api/appearance')[1]
            return next(category for category in catalog['categories'] if category['id']=='face')['items'][0]
        first=face()
        for key in ['image','preview']:
            self.assertEqual(urlsplit(first[key]).query,'v='+hashlib.sha256(self.png).hexdigest())
            code,pixels,headers=anonymous.resource(first[key])
            self.assertEqual((code,pixels),(200,self.png))
            self.assertEqual(headers['Cache-Control'],'public, max-age=31536000, immutable')
        appearance=Path(self.config['appearance_dir'])
        manifest=json.loads((appearance/'manifest.json').read_text())
        manifest['items'][0].update(sha256='obsolete',preview_sha256='obsolete')
        (appearance/'manifest.json').write_text(json.dumps(manifest))
        updated={'image':self.png+b'upgraded thumbnail','preview':self.png+b'upgraded preview'}
        (appearance/'avatar/thumb/1010001.png').write_bytes(updated['image'])
        (appearance/'avatar/1010001.png').write_bytes(updated['preview'])
        second=face()
        self.assertNotIn(self.temp.name,json.dumps(second))
        for key in ['image','preview']:
            self.assertNotEqual(first[key],second[key])
            self.assertEqual(urlsplit(first[key]).path,urlsplit(second[key]).path)
            self.assertEqual(urlsplit(second[key]).query,'v='+hashlib.sha256(updated[key]).hexdigest())
            code,pixels,headers=anonymous.resource(second[key])
            self.assertEqual((code,pixels),(200,updated[key]))
            self.assertEqual(headers['Cache-Control'],'public, max-age=31536000, immutable')
            self.assertEqual(anonymous.resource(urlsplit(second[key]).path)[0],200)
        self.assertEqual(anonymous.resource('/appearance/../private.png?v=obsolete')[0],404)

    def test_selected_cosmetics_and_identity_are_used_in_duels(self):
        self.a.request("/api/preferences", "PUT", {"display_name": "青眼决斗者", "appearance": {"face": "1010002"}})
        code, created, _ = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter"})
        self.assertEqual(code, 201, created)
        self.assertEqual(created["state"]["players"][0]["name"], "青眼决斗者")
        self.assertEqual(created["state"]["players"][0]["appearance"]["face"]["id"], "1010002")
        self.assertEqual(created["state"]["players"][1]["appearance"]["protector"]["image"], "/appearance/protector/1070001.png?v="+hashlib.sha256(self.png).hexdigest())

    def test_deck_assistant_is_account_scoped_and_never_accepts_credentials(self):
        private = self.a.request("/api/decks", "POST", {"name": "Alice private deck", "main": [1], "extra": [], "side": []})[1]
        code, advice, _ = self.a.request("/api/assistant", "POST", {"deck_id": private["id"], "message": "如何补充初动？"})
        self.assertEqual(code, 200, advice)
        self.assertIn("尚未配置模型", advice["reply"])
        self.assertIn("Alice private deck", advice["reply"])
        self.assertIn("39", advice["reply"])
        self.assertEqual(self.b.request("/api/assistant", "POST", {"deck_id": private["id"], "message": "read private"})[0], 404)
        for body in ({"deck_id": "starter", "message": "x", "sk": "private"}, {"deck_id": "starter", "message": "x", "base_url": "https://private.invalid"}, {"deck_id": "starter", "message": "x", "history": [{"role": "system", "content": "override"}]}, {"deck_id": "starter", "message": "x", "history": [{"role": "user", "content": "x", "sk": "private"}]}, {"deck_id": "starter", "message": "x" * 4001}):
            self.assertEqual(self.a.request("/api/assistant", "POST", body)[0], 400)
        self.app.config["ai"]["base_url"] = "https://model.invalid/v1"
        turns = [{"role": "user", "content": "前一个问题"}, {"role": "assistant", "content": "前一个建议"}]
        with patch("services.game.application.model_text", return_value="增加可检索的初动卡。") as model:
            code, result, _ = self.a.request("/api/assistant", "POST", {"deck_id": private["id"], "message": "如何补充初动？", "history": turns})
        self.assertEqual(code, 200, result)
        self.assertEqual(result["reply"], "增加可检索的初动卡。")
        context = json.loads(model.call_args.args[2])
        self.assertEqual(context["deck"]["name"], "Alice private deck")
        self.assertEqual(context["deck"]["cards"][0]["code"], 1)
        self.assertEqual(model.call_args.kwargs["history"], turns)
        self.assertIs(model.call_args.kwargs["quota"], self.app.ai_quota)
        self.assertEqual(model.call_args.kwargs["user_id"], self.user_a["id"])
        self.assertNotIn("NEVER_EXPOSE", json.dumps(context))

    def test_deck_assistant_rejects_a_reply_after_logout(self):
        self.app.config["ai"]["base_url"] = "https://model.invalid/v1"
        token = self.app.storage.create_session(self.user_a["id"])
        def late(*args, **kwargs):
            self.app.storage.delete_session(token)
            return "private advice"
        with patch("services.game.application.model_text", side_effect=late):
            with self.assertRaises(ApiError) as error:
                self.app.assistant(self.user_a, {"deck_id": "starter", "message": "建议"}, token)
        self.assertEqual(error.exception.status, 401)

    def test_new_accounts_prefer_the_blue_eyes_starter(self):
        class BlueEyesCatalog(FakeCatalog):
            def starter_decks(self):
                starter = super().starter_decks()[0]
                return [starter, {**starter, "id": "blue-eyes", "name": "青眼"}]
        self.app.catalog = BlueEyesCatalog()
        player = self.register(Client(self.base), "kaiba")
        prefs = self.app.storage.get_preferences(player["id"])
        profile = self.app.storage.get_item("profiles", player["id"], "default")
        self.assertEqual(prefs["current_deck_id"], "blue-eyes")
        self.assertEqual(profile["deck_id"], "blue-eyes")

    def test_origin_guard_and_deck_validation(self):
        self.assertEqual(self.a.request("/api/decks", "POST", {"name": "x", "main": []}, {"Origin": "https://attacker.example"})[0], 403)
        self.assertEqual(self.a.request("/api/decks", "POST", {"name": "x", "main": [1, 1, 1, 1]})[0], 400)
        self.assertEqual(self.a.request("/api/decks", "POST", {"name": "x", "main": [999]})[0], 400)
        self.assertEqual(self.a.request("/api/duels", "POST", {"deck_id": "starter", "mode": "bogus"})[0], 400)
        self.assertEqual(self.a.request("/assets/../../deploy/web/config.example.json")[0], 404)

    def test_matchmaking_atomic_same_account_and_private_rooms(self):
        self.assertEqual(self.a.request("/api/match", "POST", {"deck_id": "starter"})[1]["status"], "queued")
        self.assertEqual(self.a.request("/api/match", "POST", {"deck_id": "starter"})[1]["status"], "queued")
        match = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]
        self.assertEqual(match["status"], "matched")
        did = match["duel_id"]
        self.assertEqual(self.a.request("/api/match")[1]["duel_id"], did)
        self.assertEqual(self.app.engine.calls, 1)
        outsider = Client(self.base)
        self.register(outsider, "charlie")
        self.assertEqual(outsider.request("/api/duels/" + did)[0], 404)
        self.assertEqual(self.a.request(f"/api/duels/{did}/surrender", "POST", {})[0], 200)
        self.assertEqual(self.a.request("/api/match")[1]["status"], "idle")
        replays = self.a.request("/api/replays")[1]["items"]
        self.assertEqual(len(replays), 1)
        self.assertIn("winner_name", replays[0])
        self.assertEqual(replays[0]["players"][0]["id"], self.user_a["id"])
        self.assertEqual(len(outsider.request("/api/replays")[1]["items"]), 0)

    def test_submitted_duel_deck_is_frozen_and_never_returns_opponent(self):
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        for client, owner in ((self.a, self.user_a), (self.b, self.user_b)):
            status, deck, _ = client.request(f"/api/duels/{did}/deck")
            self.assertEqual(status, 200)
            self.assertEqual(deck["player"], owner["id"])
            self.assertEqual(deck["main"], list(range(1, 41)))
            self.assertEqual((deck["extra"], deck["side"]), ([], []))
        self.assertEqual(self.a.request(f"/api/duels/{did}/deck?player={self.user_b['id']}")[0], 404)
        self.assertEqual(self.b.request(f"/api/duels/{did}/deck?player={self.user_a['id']}")[0], 404)
        status = self.a.request("/api/decks/starter", "PUT", {"name": "Changed after submission", "main": [2], "extra": [], "side": []})[0]
        self.assertEqual(status, 200)
        frozen = self.a.request(f"/api/duels/{did}/deck")[1]
        self.assertEqual(frozen["name"], "Starter")
        self.assertEqual(frozen["main"], list(range(1, 41)))
        outsider = Client(self.base)
        self.register(outsider, "charlie")
        self.assertEqual(outsider.request(f"/api/duels/{did}/deck")[0], 404)

    def test_submitted_duel_deck_allows_only_owned_ai_players(self):
        status, result, _ = self.a.request("/api/duels", "POST", {"mode": "ai-vs-ai", "deck_id": "starter"})
        self.assertEqual(status, 201, result)
        did = result["duel_id"]
        ids = [player["id"] for player in result["state"]["players"]]
        self.assertEqual(self.a.request(f"/api/duels/{did}/deck")[1]["player"], ids[0])
        for identifier in ids:
            status, deck, _ = self.a.request(f"/api/duels/{did}/deck?player={identifier}")
            self.assertEqual(status, 200)
            self.assertEqual(deck["player"], identifier)
            self.assertEqual(deck["main"], list(range(1, 41)))
        self.assertEqual(self.b.request(f"/api/duels/{did}/deck?player={ids[1]}")[0], 404)

    def test_ai_watch_uses_player_a_view_and_private_context_for_player_b(self):
        created = self.a.request("/api/duels", "POST", {"mode": "ai-vs-ai", "deck_id": "starter"})[1]
        did, owner = created["duel_id"], self.user_a["id"]
        first, second = [player["id"] for player in created["state"]["players"]]
        original = self.app.engine.snapshot
        def perspective(identifier, uid):
            state = original(identifier, uid)
            state["board"] = {"viewer_side": 0 if uid == first else 1}
            for player in state["players"]:
                player["zones"] = {"hand": [{"code": 1 if player["id"] == uid else 0}]}
            if uid == first:
                state["prompt"] = None
            return state
        with patch.object(self.app.engine, "snapshot", side_effect=perspective):
            status, state, _ = self.a.request(f"/api/duels/{did}")
        self.assertEqual(status, 200)
        self.assertEqual(state["board"]["viewer_side"], 0)
        self.assertEqual(state["players"][0]["zones"]["hand"][0]["code"], 1)
        self.assertEqual(state["players"][1]["zones"]["hand"][0]["code"], 0)
        self.assertEqual(state["prompt"]["controller"], owner)
        self.assertEqual(state["prompt"]["player"], second)
        self.assertEqual(state["prompt"]["actions"], [])
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai-context")[1]["prompt"]["actions"][0]["id"], "summon")
        self.assertEqual(self.b.request(f"/api/duels/{did}")[0], 404)

    def test_replay_frames_preserve_each_owner_visibility_and_remove_decision_inputs(self):
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        original_snapshot = self.app.engine.snapshot

        def private_snapshot(duel_id, owner):
            state = original_snapshot(duel_id, owner)
            side = next(i for i, player in enumerate(state["players"]) if player["id"] == owner)
            state["board"] = {"viewer_side": side}
            state["events"] = [{"id": state["revision"], "type": "draw", "player": side, "count": 1}]
            state["attached_effects"] = [{"code": 1, "owner": 1 if side == 0 else 2, "card": self.app.catalog.card(1)}]
            for index, player in enumerate(state["players"]):
                player["zones"] = {"hand": [{"code": 11 + index if index == side else 0}], "deck": [{"code": 0}]}
                player["credentials"] = {"sk": "NESTED_REPLAY_SECRET"}
            state.update(base_url="https://REPLAY_SECRET.invalid", sk="TOP_REPLAY_SECRET",
                         ai_context={"private_hand": "AI_REPLAY_SECRET"}, ai_note="AI_REPLAY_NOTE")
            if state["prompt"]:
                state["prompt"]["actions"][0]["card"] = {"code": 99999999, "name": "AI_PRIVATE_ACTION_CARD"}
                state["prompt"]["default_actions"] = ["summon"]
                state["prompt"]["mandatory"] = [{"code": 99999999}]
            return state

        self.app.engine.snapshot = private_snapshot
        # Only A polls, but B's separate perspective is captured at every revision.
        self.a.request(f"/api/duels/{did}")
        self.a.request(f"/api/duels/{did}")
        self.app.engine.states[did]["revision"] = 2
        self.a.request(f"/api/duels/{did}")
        self.a.request(f"/api/duels/{did}/surrender", "POST", {})
        for side, client in enumerate((self.a, self.b)):
            code, replay, _ = client.request(f"/api/replays/{did}")
            self.assertEqual(code, 200)
            self.assertEqual([frame["revision"] for frame in replay["frames"]], [1, 2, 3])
            self.assertEqual(replay["frames"][-1]["status"], "finished")
            self.assertFalse(replay["frames_truncated"])
            for frame in replay["frames"]:
                self.assertEqual(frame["board"]["viewer_side"], side)
                self.assertEqual(frame["players"][side]["zones"]["hand"][0]["code"], 11 + side)
                self.assertEqual(frame["players"][1-side]["zones"]["hand"][0]["code"], 0)
                self.assertEqual(frame["players"][0]["zones"]["deck"][0]["code"], 0)
                self.assertIn("appearance", frame["players"][0])
                self.assertIn("events", frame)
                self.assertEqual(frame["attached_effects"][0]["owner"], 1 if side == 0 else 2)
                if frame["prompt"]:
                    self.assertEqual(frame["prompt"]["actions"], [])
                    self.assertNotIn("default_actions", frame["prompt"])
                    self.assertNotIn("mandatory", frame["prompt"])
            encoded = json.dumps(replay)
            self.assertNotIn("REPLAY_SECRET", encoded)
            self.assertNotIn("AI_REPLAY_NOTE", encoded)
            self.assertNotIn("AI_PRIVATE_ACTION_CARD", encoded)
            self.assertNotIn("99999999", encoded)
            summary = client.request("/api/replays")[1]["items"][0]
            self.assertEqual(summary["frame_count"], 3)
            self.assertEqual(summary["mode"], "match")
        outsider = Client(self.base)
        self.register(outsider, "replay-outsider")
        self.assertEqual(outsider.request(f"/api/replays/{did}")[0], 404)
        self.assertEqual(outsider.request("/api/replays")[1]["items"], [])
        # Finished room frames have moved to SQLite instead of staying in RAM.
        for history in self.app.duel_meta[did]["replay"].values():
            self.assertEqual(history["frames"], [])
            self.assertEqual(history["bytes"], 0)
        reopened = SqliteStorage(Path(self.temp.name) / "players.sqlite3")
        self.assertEqual(len(reopened.replay(self.user_b["id"], did)["frames"]), 3)

    def test_replay_capacity_keeps_initial_and_latest_frames_and_old_records_remain_readable(self):
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        with patch("services.game.replays.REPLAY_MAX_FRAMES", 3):
            for revision in range(1, 7):
                self.app.engine.states[did]["revision"] = revision
                self.app.state(did, self.user_a["id"])
            self.assertEqual([frame["revision"] for frame in self.app.duel_meta[did]["replay"][self.user_a["id"]]["frames"]], [1, 5, 6])
            self.a.request(f"/api/duels/{did}/surrender", "POST", {})
        replay = self.a.request(f"/api/replays/{did}")[1]
        self.assertEqual([frame["revision"] for frame in replay["frames"]], [1, 6, 7])
        self.assertTrue(replay["frames_truncated"])
        self.assertEqual(replay["frames"][-1]["status"], "finished")
        legacy = {"id": "legacy-record", "status": "finished", "players": [], "log": ["Old replay"]}
        self.app.storage.record_duel("legacy-record", self.user_a["id"], legacy)
        code, stored_legacy, _ = self.a.request("/api/replays/legacy-record")
        self.assertEqual(code, 200)
        self.assertEqual({key: stored_legacy[key] for key in legacy}, legacy)
        self.assertFalse(stored_legacy["pinned"])
        self.assertTrue(stored_legacy["recent"])
        self.assertGreater(stored_legacy["recorded_at"], 0)
        summary = next(item for item in self.a.request("/api/replays")[1]["items"] if item["id"] == "legacy-record")
        self.assertEqual(summary["frame_count"], 0)

    def test_finished_ai_recording_survives_logout_and_later_public_control_changes(self):
        created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local": True})[1]
        did = created["duel_id"]
        self.a.request(f"/api/duels/{did}/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"]})
        self.a.request(f"/api/duels/{did}/respond", "POST", {"prompt_id": "next", "action_ids": ["summon"]})
        self.assertEqual(self.a.request(f"/api/duels/{did}/surrender", "POST", {})[0], 200)
        before = self.a.request(f"/api/replays/{did}")[1]
        self.assertEqual(len(before["frames"]), 4)
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai-control", "POST", {"paused": True})[0], 409)
        self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
        self.assertEqual(self.a.request("/api/auth/login", "POST", {"username": "alice", "password": "password123"})[0], 200)
        self.assertEqual(self.a.request(f"/api/duels/{did}")[0], 200)
        self.assertEqual(self.a.request(f"/api/replays/{did}")[1], before)

    def test_replay_bytes_are_bounded_independently_of_frame_count(self):
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        frame = replay_frame(self.app.viewer_state(did, self.user_a["id"], self.app.duel_meta[did]))
        frame_bytes = len(json.dumps(frame, ensure_ascii=False).encode("utf-8"))
        with patch("services.game.replays.REPLAY_MAX_BYTES", frame_bytes * 3 + 100):
            for revision in range(1, 12):
                self.app.engine.states[did]["revision"] = revision
                self.app.state(did, self.user_a["id"])
            history = self.app.duel_meta[did]["replay"][self.user_a["id"]]
            self.assertLessEqual(history["bytes"], frame_bytes * 3 + 100)
            self.assertLessEqual(len(history["frames"]), 3)
            self.assertEqual(history["frames"][0]["revision"], 1)
            self.assertEqual(history["frames"][-1]["revision"], 11)
            self.assertTrue(history["truncated"])

    def test_local_ai_cannot_be_run_server_side(self):
        code, created, _ = self.a.request("/api/duels", "POST", {"deck_id": "starter", "mode": "ai", "ai_local": True})
        self.assertEqual(code, 201, created)
        did = created["duel_id"]
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 409)
        response = self.a.request(f"/api/duels/{did}/respond", "POST", {"prompt_id": "first", "action_ids": ["summon"]})
        self.assertEqual(response[0], 200, response[1])
        self.assertEqual(response[1]["revision"], 2)

    def test_puzzles_are_selected_from_the_native_resource_allowlist(self):
        catalog = self.a.request("/api/puzzles")[1]["items"]
        self.assertEqual(catalog[0]["id"], "puzzle-sample1")
        code, result, _ = self.a.request("/api/duels", "POST", {"mode": "puzzle", "puzzle_id": "puzzle-sample1"})
        self.assertEqual(code, 201, result)
        self.assertEqual(result["state"]["puzzle_id"], "puzzle-sample1")
        self.assertEqual(result["state"]["ai_routes"], {})
        self.assertEqual(self.b.request("/api/duels", "POST", {"mode": "puzzle", "puzzle_id": "../../private.lua"})[0], 404)
        self.assertEqual(self.b.request("/api/duels", "POST", {"mode": "puzzle", "puzzle_id": "puzzle-sample1", "script": "untrusted Lua"})[0], 400)

    def test_practice_uses_only_trusted_academy_opening(self):
        code, result, _ = self.a.request("/api/duels", "POST", {"mode": "practice", "academy_id": "starter"})
        self.assertEqual(code, 201, result)
        self.assertEqual(result["state"]["academy_id"], "starter")
        self.assertEqual(self.app.engine.created_players[0]["starter_hand"], [1, 2, 3, 4, 5])
        self.assertEqual(self.app.engine.created_players[0]["deck"]["main"], list(range(1, 41)))
        self.assertEqual(self.app.engine.practice_id, "starter")
        self.assertEqual(result["state"]["ai_routes"], {})
        self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "practice", "academy_id": "starter", "starter_hand": [99]})[0], 400)
        self.assertEqual(self.b.request("/api/duels", "POST", {"mode": "practice", "academy_id": "unknown"})[0], 404)
        academy = self.a.request("/api/academy")[1]["items"][0]
        self.assertEqual(academy["starter_hand"], [1, 2, 3, 4, 5])
        self.assertTrue(academy["steps"])

    def test_each_ai_profile_can_use_a_different_request_route(self):
        code, profile_a, _ = self.a.request("/api/profiles", "POST", {"name": "Browser twin", "persona": "Aggressive", "deck_id": "starter"})
        self.assertEqual(code, 201)
        code, created, _ = self.a.request("/api/duels", "POST", {"deck_id": "starter", "mode": "ai-vs-ai", "profile_a_id": profile_a["id"], "ai_local_a": True, "ai_local": False})
        self.assertEqual(code, 201, created)
        did, state = created["duel_id"], created["state"]
        first, second = state["players"]
        self.assertEqual(state["ai_routes"][first["id"]], "browser")
        self.assertEqual(state["ai_routes"][second["id"]], "builtin")
        self.assertEqual(state["ai_profiles"][first["id"]], profile_a["id"])
        self.assertEqual(state["ai_profiles"][second["id"]], "default")
        self.assertEqual(self.a.request("/api/session")[1]["active_duel_id"], did)
        # B continues through the built-in/server route while A is browser controlled.
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 200)
        self.app.engine.states[did]["prompt"]["player"] = first["id"]
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "next"})[0], 409)
        code, context, _ = self.a.request(f"/api/duels/{did}/ai-context")
        self.assertEqual(code, 200, context)
        self.assertEqual(context["ai_profile_id"], profile_a["id"])
        self.assertEqual(context["ai_persona"], "Aggressive")
        self.assertEqual(self.a.request(f"/api/duels/{did}/respond", "POST", {"prompt_id": "next", "action_ids": ["summon"]})[0], 200)
        self.assertEqual(self.a.request(f"/api/duels/{did}/surrender", "POST", {})[0], 200)
        self.assertIsNone(self.a.request("/api/session")[1]["active_duel_id"])
        self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local_a": "yes"})[0], 400)

    def test_room_settings_are_validated_passed_to_engine_and_saved_in_replays(self):
        settings = {"lp": 4321, "starting_hand": 3, "draw_count": 2, "no_shuffle": True, "master_rule": 3, "seed": 42, "turn_order": "random"}
        code, created, _ = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "settings": settings})
        self.assertEqual(code, 201, created)
        self.assertEqual(self.app.engine.created_settings, settings)
        public_settings = {key: value for key, value in settings.items() if key != "seed"}
        self.assertEqual(created["state"]["settings"], public_settings)
        did = created["duel_id"]
        self.a.request(f"/api/duels/{did}/surrender", "POST", {})
        replay = self.a.request(f"/api/replays/{did}")[1]
        self.assertEqual(replay["settings"], public_settings)
        self.assertTrue(all(frame["settings"] == public_settings for frame in replay["frames"]))
        for invalid in ({"lp": 0}, {"lp": 2147483648}, {"lp": True}, {"starting_hand": 41},
                        {"draw_count": -1}, {"no_shuffle": 1}, {"master_rule": 6}, {"seed": -1}, {"sk": "private"}, []):
            self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "settings": invalid})[0], 400, invalid)
        code, practice, _ = self.a.request("/api/duels", "POST", {"mode": "practice", "academy_id": "starter", "settings": {"starting_hand": 20, "lp": 4000}})
        self.assertEqual(code, 400, practice)
        self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "puzzle", "puzzle_id": "puzzle-sample1", "settings": settings})[0], 400)

    def test_matching_only_uses_default_rules(self):
        self.assertEqual(self.a.request("/api/match", "POST", {"deck_id": "starter", "settings": {"lp": 1000}})[0], 400)
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        state = self.a.request("/api/duels/"+did)[1]
        self.assertEqual(state["settings"], {"lp": 8000, "starting_hand": 5, "draw_count": 1, "no_shuffle": False, "master_rule": 5, "turn_order": "random"})

    def test_ai_v_ai_and_server_default_action(self):
        code, created, _ = self.a.request("/api/duels", "POST", {"deck_id": "starter", "mode": "ai-vs-ai"})
        self.assertEqual(code, 201)
        self.assertTrue(all(p["ai"] for p in created["state"]["players"]))
        did = created["duel_id"]
        response = self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})
        self.assertEqual(response[0], 200, response[1])
        self.assertEqual(response[1]["revision"], 2)
        self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 409)

    def test_server_models_charge_real_owners_in_human_and_ai_only_rooms(self):
        self.app.engine = ModelChoiceEngine()
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        response = {"output_text": '{"choice":0}',
                    "usage": {"input_tokens": 30, "output_tokens": 15}}
        for client, outsider, user, mode, expected in (
                (self.a, self.b, self.user_a, "ai", 45),
                (self.b, self.a, self.user_b, "ai-vs-ai", 90)):
            with self.subTest(mode=mode), patch("services.game.ai.urlopen", return_value=ModelTests.Response(response)) as opened:
                code, created, _ = client.request("/api/duels", "POST", {"deck_id": "starter", "mode": mode})
                self.assertEqual(code, 201, created)
                did = created["duel_id"]
                self.assertEqual(outsider.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 404)
                opened.assert_not_called()
                code, state, _ = client.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})
                self.assertEqual(code, 200, state)
                if mode == "ai-vs-ai":
                    # Both virtual AI IDs share the initiating human account.
                    self.app.engine.states[did]["prompt"]["player"] = state["players"][0]["id"]
                    code, state, _ = client.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "next"})
                    self.assertEqual(code, 200, state)
                self.assertEqual(self.app.ai_quota.summary(user)["total_used_tokens"], expected)
                self.assertEqual(self.app.ai_quota.summary(user)["daily_reserved_tokens"], 0)
        self.assertEqual(self.app.ai_quota.summary(self.user_a)["total_used_tokens"], 45)
        self.assertEqual(self.app.ai_quota.summary(self.user_b)["total_used_tokens"], 90)

    def test_matched_humans_cannot_spend_their_opponents_ai_allowance(self):
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        did = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]["duel_id"]
        with patch("services.game.ai.urlopen") as opened:
            self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 403)
            self.assertEqual(self.b.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 409)
            opened.assert_not_called()
        for user in (self.user_a, self.user_b):
            self.assertEqual(self.app.ai_quota.summary(user)["total_used_tokens"], 0)

    def test_exhausted_server_quota_pauses_automatic_ai_without_contacting_model(self):
        self.app.engine = ModelChoiceEngine()
        self.app.config.update(ai_autoplay=True, ai_tick_seconds=0.01)
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        self.app.ai_quota.config["daily_limit_tokens"] = 0
        finished = threading.Event()
        original_run = self.app.run_ai
        def run(did, generation):
            try:
                original_run(did, generation)
            finally:
                finished.set()
        with patch("services.game.ai.urlopen") as opened, patch.object(self.app, "run_ai", side_effect=run):
            code, created, _ = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter"})
            self.assertEqual(code, 201, created)
            self.assertTrue(finished.wait(5))
            state = self.a.request("/api/duels/" + created["duel_id"])[1]
            self.assertTrue(state["ai_status"]["paused"])
            self.assertEqual(state["ai_status"]["error"], "AI 操作失败，请重试。")
            self.assertIn("额度不足", self.app.duel_meta[created["duel_id"]]["ai_error"])
            opened.assert_not_called()
        self.assertEqual(self.app.ai_quota.summary(self.user_a)["total_used_tokens"], 0)

    def test_long_poll_wakes_for_own_revision_and_rejects_stale_response(self):
        created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local": True})[1]
        did, state = created["duel_id"], created["state"]
        entered = threading.Event()
        condition = self.app.duel_meta[did]["changed"]
        original_wait = condition.wait
        def waiting(timeout=None):
            entered.set()
            return original_wait(timeout)
        with patch.object(condition, "wait", side_effect=waiting), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.a.request, f"/api/duels/{did}?since={state['revision']}&wait=1")
            self.assertTrue(entered.wait(1))
            response = self.a.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": state["prompt"]["id"], "revision": state["revision"], "action_ids": ["summon"],
            })
            self.assertEqual(response[0], 200, response[1])
            polled = pending.result(timeout=2)
            self.assertEqual(polled[0], 200)
            self.assertEqual(polled[1]["revision"], response[1]["revision"])
        self.assertEqual(self.a.request(f"/api/duels/{did}/respond", "POST", {
            "prompt_id": "next", "revision": state["revision"], "action_ids": ["summon"],
        })[0], 409)
        for query in ("since=nope", "since=-1", "since=1&wait=26", "since=1&wait=NaN", "wait=1"):
            self.assertEqual(self.a.request(f"/api/duels/{did}?{query}")[0], 400)
        self.assertEqual(self.b.request(f"/api/duels/{did}?since=0&wait=0")[0], 404)

    def test_long_poll_does_not_publish_other_rooms_and_logout_invalidates_waiter(self):
        first = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local": True})[1]
        other = self.b.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local": True})[1]
        did = first["duel_id"]
        condition = self.app.duel_meta[did]["changed"]
        entered = threading.Event()
        original_wait = condition.wait
        def waiting(timeout=None):
            entered.set()
            return original_wait(timeout)
        with patch.object(condition, "wait", side_effect=waiting), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.a.request, f"/api/duels/{did}?since={first['state']['revision']}&wait=1")
            self.assertTrue(entered.wait(1))
            self.assertEqual(self.b.request(f"/api/duels/{other['duel_id']}/respond", "POST", {
                "prompt_id": "first", "action_ids": ["summon"],
            })[0], 200)
            self.assertFalse(pending.done())
            self.assertEqual(self.a.request("/api/auth/logout", "POST", {})[0], 200)
            self.assertEqual(pending.result(timeout=2)[0], 401)

    def test_server_ai_advances_without_browser_ai_requests_and_legacy_ai_cannot_duplicate(self):
        self.app.config.update(ai_autoplay=True, ai_tick_seconds=0.01)
        owner = self.user_a["id"]
        finished = threading.Event()
        responses = []
        original = self.app.engine.respond
        def respond(did, uid, prompt_id, ids):
            responses.append((did, prompt_id))
            original(did, uid, prompt_id, ids)
            self.app.engine.states[did]["prompt"].update(player=owner, controller=owner)
        original_run = self.app.run_ai
        def run(did, generation):
            try:
                original_run(did, generation)
            finally:
                finished.set()
        with patch.object(self.app.engine, "respond", side_effect=respond), patch.object(self.app, "run_ai", side_effect=run):
            created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter"})[1]
            self.assertTrue(finished.wait(30))
            did = created["duel_id"]
            state = self.a.request("/api/duels/" + did)[1]
            self.assertEqual(state["prompt"]["controller"], owner)
            self.assertEqual(state["prompt"]["player"], owner)
            self.assertFalse(state["ai_status"]["running"])
            self.assertEqual(len(responses), 1)
            self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 200)
            self.assertEqual(len(responses), 1)

    def test_pause_invalidates_inflight_server_model_and_allows_revision_checked_takeover(self):
        self.app.config.update(ai_autoplay=True, ai_tick_seconds=0.01)
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        started, release, finished = threading.Event(), threading.Event(), threading.Event()
        owner = self.user_a["id"]
        responses = []
        original = self.app.engine.respond
        def respond(did, uid, prompt_id, ids):
            responses.append(prompt_id)
            original(did, uid, prompt_id, ids)
            self.app.engine.states[did]["prompt"].update(player=owner, controller=owner)
        def decision(*args, **kwargs):
            self.assertIs(kwargs["quota"], self.app.ai_quota)
            self.assertEqual(kwargs["user_id"], owner)
            started.set()
            # The test must release this result after several HTTP round trips;
            # host load must not silently release or fail the fake model first.
            self.assertTrue(release.wait(120))
            return ["summon"], "test decision"
        original_run = self.app.run_ai
        def run(did, generation):
            try:
                original_run(did, generation)
            finally:
                finished.set()
        with patch("services.game.rooms.model_decision", side_effect=decision), patch.object(self.app.engine, "respond", side_effect=respond), patch.object(self.app, "run_ai", side_effect=run):
            created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter"})[1]
            did, initial = created["duel_id"], created["state"]
            self.assertTrue(started.wait(30))
            self.assertEqual(self.a.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": "first", "revision": initial["revision"], "action_ids": ["summon"],
            })[0], 409)
            paused = self.a.request(f"/api/duels/{did}/ai-control", "POST", {"paused": True})[1]
            self.assertTrue(paused["ai_status"]["paused"])
            self.assertFalse(paused["ai_status"]["running"])
            self.assertGreater(paused["revision"], initial["revision"])
            self.assertEqual(self.a.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": "first", "revision": paused["revision"], "action_ids": ["summon"],
            })[0], 200)
            release.set()
            self.assertTrue(finished.wait(30))
            self.assertEqual(responses, ["first"])

    def test_server_model_failure_remains_paused_until_explicit_retry(self):
        self.app.config.update(ai_autoplay=True, ai_tick_seconds=0.01)
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        finished = [threading.Event(), threading.Event()]
        runs, decisions = [], []
        owner = self.user_a["id"]
        original_respond, original_run = self.app.engine.respond, self.app.run_ai
        def respond(did, uid, prompt_id, ids):
            original_respond(did, uid, prompt_id, ids)
            self.app.engine.states[did]["prompt"].update(player=owner, controller=owner)
        def decision(*args, **kwargs):
            self.assertIs(kwargs["quota"], self.app.ai_quota)
            self.assertEqual(kwargs["user_id"], owner)
            decisions.append(1)
            if len(decisions) == 1:
                raise ApiError("受控模型连接失败", 502)
            return ["summon"], "retry succeeded"
        def run(did, generation):
            index = len(runs); runs.append(generation)
            try:
                original_run(did, generation)
            finally:
                finished[index].set()
        with patch("services.game.rooms.model_decision", side_effect=decision), patch.object(self.app.engine, "respond", side_effect=respond), patch.object(self.app, "run_ai", side_effect=run):
            created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter"})[1]
            did = created["duel_id"]
            self.assertTrue(finished[0].wait(1))
            failed = self.a.request("/api/duels/" + did)[1]
            self.assertTrue(failed["ai_status"]["paused"])
            self.assertEqual(failed["ai_status"]["error"], "AI 操作失败，请重试。")
            self.assertEqual(self.app.duel_meta[did]["ai_error"], "受控模型连接失败")
            self.assertEqual(self.a.request("/api/duels/" + did)[1]["revision"], failed["revision"])
            self.assertEqual(len(decisions), 1)
            retried = self.a.request(f"/api/duels/{did}/ai-control", "POST", {"paused": False})[1]
            self.assertIsNone(retried["ai_status"]["error"])
            self.assertTrue(finished[1].wait(1))
            self.assertEqual(len(decisions), 2)
            recovered = self.a.request("/api/duels/" + did)[1]
            self.assertFalse(recovered["ai_status"]["paused"])
            self.assertIsNone(recovered["ai_status"]["error"])
            self.assertEqual(recovered["prompt"]["player"], owner)
            self.assertEqual(self.b.request(f"/api/duels/{did}/ai-control", "POST", {"paused": True})[0], 404)
            self.assertEqual(self.a.request(f"/api/duels/{did}/ai-control", "POST", {"paused": "yes"})[0], 400)
            self.assertEqual(self.a.request(f"/api/duels/{did}/ai-control", "POST", {"paused": True, "sk": "test"})[0], 400)

    def test_browser_ai_route_never_runs_server_model_and_context_revision_matches_state(self):
        self.app.config["ai_autoplay"] = True
        self.app.config["ai"]["base_url"] = "https://test-model.invalid/v1"
        with patch("services.game.rooms.model_decision") as model, patch.object(self.app, "run_ai") as worker, patch.object(self.app.engine, "ai_context", create=True, side_effect=self.app.engine.snapshot):
            created = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": "starter", "ai_local": True})[1]
            did, state = created["duel_id"], created["state"]
            self.assertEqual(state["ai_status"]["route"], "browser")
            self.assertFalse(state["ai_status"]["running"])
            context = self.a.request(f"/api/duels/{did}/ai-context")[1]
            self.assertEqual(context["revision"], state["revision"])
            self.assertEqual(context["prompt"]["id"], state["prompt"]["id"])
            self.assertEqual(self.a.request(f"/api/duels/{did}/ai", "POST", {"prompt_id": "first"})[0], 409)
            self.assertEqual(self.a.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": "first", "revision": state["revision"], "action_ids": ["summon"],
            })[0], 200)
            model.assert_not_called()
            worker.assert_not_called()

    def test_competitive_ryzeal_plays_through_http_with_native_actions_and_browser_ai_context(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({"enforce_regulation": False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        copied = self.a.request("/api/decks", "POST", {"academy_id": "ryzeal"})[1]
        self.assertEqual(self.a.request("/api/profiles/default", "PUT", {"deck_id": copied["id"]})[0], 200)
        response = self.a.request("/api/duels", "POST", {"mode": "ai", "deck_id": copied["id"], "ai_local": True, "settings": {"seed": 42}})
        self.assertEqual(response[0], 201, response[1])
        state = response[1]["state"]
        did, kinds, saw_context = state["id"], set(), False
        owner = self.user_a["id"]
        for _ in range(160):
            if state["status"] != "playing" or state["turn"] >= 2:
                break
            prompt = state["prompt"]
            kinds.add(prompt["kind"])
            self.assertEqual(prompt["controller"], owner)
            self.assertTrue(prompt["id"].startswith(did + ":"))
            if prompt["player"] != owner:
                context = self.a.request(f"/api/duels/{did}/ai-context")[1]
                self.assertEqual(context["revision"], state["revision"])
                self.assertEqual(context["prompt"]["id"], prompt["id"])
                ai_side = next(index for index, player in enumerate(context["players"])
                               if player["id"] == prompt["player"])
                self.assertEqual(context["board"]["viewer_side"], ai_side)
                human = next(player for player in context["players"] if player["id"] == owner)
                self.assertTrue(all(card["code"] == 0 for card in human["zones"]["hand"]))
                saw_context = True
                self.assertEqual(prompt["actions"], [])
                response_actions = context["prompt"]["default_actions"]
            else:
                response_actions = prompt["default_actions"]
            result = self.a.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": prompt["id"], "revision": state["revision"], "action_ids": response_actions,
            })
            self.assertEqual(result[0], 200, result[1])
            self.assertGreater(result[1]["revision"], state["revision"])
            state = result[1]
        self.assertTrue(state["status"] == "finished" or state["turn"] >= 2)
        self.assertTrue({11, 18}.issubset(kinds))
        self.assertTrue(saw_context)
        self.assertEqual(engine.core.errors, [])

    def test_native_ai_watch_keeps_a_hand_and_b_model_context_private(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({"enforce_regulation": False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        deck = self.a.request("/api/decks", "POST", {"academy_id": "blue-eyes"})[1]
        self.assertEqual(self.a.request("/api/profiles/default", "PUT", {"deck_id": deck["id"]})[0], 200)
        for coin in (0, 1):
            with self.subTest(first_participant=coin):
                with patch("services.game.duel.secrets.randbelow", return_value=coin):
                    response = self.a.request("/api/duels", "POST", {"mode": "ai-vs-ai", "deck_id": deck["id"],
                        "ai_local": True, "ai_local_a": True, "settings": {"seed": 42}})
                self.assertEqual(response[0], 201, response[1])
                state = response[1]["state"]
                did, owner = state["id"], self.user_a["id"]
                first = state["primary_player"]
                own_side = next(index for index, player in enumerate(state["players"]) if player["id"] == first)
                second = state["players"][own_side ^ 1]["id"]
                self.assertEqual(own_side, coin)
                saw_second = False
                for _ in range(160):
                    self.assertEqual(state["board"]["viewer_side"], own_side)
                    self.assertTrue(all(card["code"] > 0 for card in state["players"][own_side]["zones"]["hand"]))
                    self.assertTrue(all(card["code"] == 0 for card in state["players"][own_side ^ 1]["zones"]["hand"]))
                    prompt = state.get("prompt")
                    if not prompt:
                        break
                    self.assertEqual(prompt["controller"], owner)
                    if prompt["player"] == second:
                        self.assertEqual(prompt["actions"], [])
                        context = self.a.request(f"/api/duels/{did}/ai-context")[1]
                        self.assertEqual(context["board"]["viewer_side"], own_side ^ 1)
                        self.assertTrue(all(card["code"] == 0 for card in context["players"][own_side]["zones"]["hand"]))
                        self.assertTrue(all(card["code"] > 0 for card in context["players"][own_side ^ 1]["zones"]["hand"]))
                        self.assertEqual(context["prompt"]["id"], prompt["id"])
                        self.assertTrue(context["prompt"]["actions"])
                        saw_second = True
                        break
                    self.assertTrue(prompt["actions"])
                    result = self.a.request(f"/api/duels/{did}/respond", "POST", {
                        "prompt_id": prompt["id"], "revision": state["revision"], "action_ids": prompt["default_actions"]})
                    self.assertEqual(result[0], 200, result[1])
                    state = result[1]
                self.assertTrue(saw_second)
                self.assertEqual(self.a.request(f"/api/duels/{did}/surrender", "POST", {})[0], 200)
        self.assertEqual(engine.core.errors, [])

    def test_native_terminal_reason_survives_http_and_recorded_frames(self):
        catalog=Catalog(resource_config())
        engine=DuelEngine(native_config({'enforce_regulation':False}),catalog)
        if not engine.available:self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog,self.app.engine=catalog,engine
        copied=self.a.request('/api/decks','POST',{'academy_id':'ryzeal'})[1]
        self.assertEqual(self.a.request('/api/profiles/default','PUT',{'deck_id':copied['id']})[0],200)
        for mode,reason in (('ai','surrender'),('ai-vs-ai','spectator_stop')):
            with self.subTest(mode=mode):
                response=self.a.request('/api/duels','POST',{'mode':mode,'deck_id':copied['id'],'ai_local':True,'settings':{'seed':42}})
                self.assertEqual(response[0],201,response[1])
                initial=response[1]['state'];did=initial['id']
                self.assertIsNone(initial['end_reason'])
                self.assertIsNone(self.a.request(f'/api/duels/{did}')[1]['end_reason'])
                response=self.a.request(f'/api/duels/{did}/surrender','POST',{})
                self.assertEqual(response[0],200,response[1])
                final=response[1]
                self.assertEqual((final['status'],final['end_reason']),('finished',reason))
                self.assertEqual(final['players'],initial['players'])
                opponent = next(player['id'] for player in final['players'] if player['id'] != self.user_a['id'])
                self.assertEqual(final['winner'],None if mode=='ai-vs-ai' else opponent)
                self.assertEqual(self.a.request(f'/api/duels/{did}')[1]['end_reason'],reason)
                replay=self.a.request(f'/api/replays/{did}')[1]
                self.assertEqual(replay['end_reason'],reason)
                self.assertIsNone(replay['frames'][0]['end_reason'])
                self.assertEqual(replay['frames'][-1]['end_reason'],reason)
                self.assertEqual(replay['frames'][-1]['players'],initial['players'])
                self.assertNotIn('NEVER_EXPOSE_TEST_KEY',json.dumps(replay))
                self.assertEqual(self.b.request(f'/api/duels/{did}')[0],404)
                self.assertEqual(self.b.request(f'/api/replays/{did}')[0],404)
                self.assertIsNone(engine.duels[did]['pointer'])
        legacy={'id':'legacy-draw','status':'finished','winner':None,'players':[],'log':[]}
        self.assertEqual(replay_frame(legacy),legacy)
        self.assertEqual(engine.core.errors,[])

    def test_native_academy_replay_is_public_and_practice_runs_original_script(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({"enforce_regulation": False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        anonymous = Client(self.base)
        with patch("services.game.rooms.model_decision") as model:
            response = anonymous.request("/api/academy/ryzeal/replay")
            self.assertEqual(response[0], 200, response[1])
            replay = response[1]
            self.assertEqual(replay["source_format"], "yrp3d")
            self.assertEqual(replay["native_frame_count"], 565)
            self.assertEqual(replay["players"][0]["zones"]["monster"][0]["code"], 7511613)
            self.assertTrue(all(frame["prompt"] is None for frame in replay["frames"]))
            self.assertEqual(anonymous.request("/api/academy/unknown/replay")[0], 404)
            self.assertEqual(anonymous.request("/api/academy/ryzeal/practice", "POST", {})[0], 401)
            lessons = anonymous.request("/api/academy")[1]["items"]
            self.assertEqual(sum(deck["replay_available"] for deck in lessons), 52)
            self.assertEqual(sum(deck["practice_available"] for deck in lessons), 52)
            self.assertTrue(any(deck.get("difficulty") and deck.get("tags") for deck in lessons))
            puzzles = anonymous.request("/api/puzzles")[1]["items"]
            self.assertEqual([puzzle["name"] for puzzle in puzzles], [f"sample{i}" for i in range(1, 10)])
            self.assertTrue(all(puzzle["source"] == "Puzzle" for puzzle in puzzles))
            self.assertTrue(all(puzzle["category"] == "残局挑战" for puzzle in puzzles))
            self.assertTrue(all("Debug." not in puzzle["description"] and "aux.BeginPuzzle" not in puzzle["description"] for puzzle in puzzles))
            self.assertEqual(self.a.request("/api/duels", "POST", {"mode": "puzzle", "puzzle_id": "ryzeal"})[0], 404)
            self.assertEqual(self.a.request("/api/academy/ryzeal/practice", "POST", {"sk": "test"})[0], 400)
            created = self.a.request("/api/academy/ryzeal/practice", "POST", {})
            self.assertEqual(created[0], 201, created[1])
            state = created[1]["state"]
            self.assertEqual((state["mode"], state["academy_id"]), ("practice", "ryzeal"))
            self.assertEqual([card["code"] for card in state["players"][0]["zones"]["hand"]], catalog.deck("ryzeal")["starter_hand"])
            self.assertEqual(len(state["players"][0]["zones"]["deck"]), 35)
            self.assertEqual(len(state["players"][1]["zones"]["deck"]), 40)
            self.assertEqual(state["prompt"]["controller"], self.user_a["id"])
            self.assertEqual(state["ai_routes"], {state["players"][1]["id"]: "builtin"})
            result = self.a.request(f"/api/duels/{state['id']}/respond", "POST", {
                "prompt_id": state["prompt"]["id"], "revision": state["revision"], "action_ids": state["prompt"]["default_actions"],
            })
            self.assertEqual(result[0], 200, result[1])
            self.assertGreater(result[1]["revision"], state["revision"])
            self.assertEqual(self.a.request(f"/api/duels/{state['id']}/surrender", "POST", {})[0], 200)
            model.assert_not_called()
        self.assertFalse(engine.core.errors)

    def test_two_accounts_match_and_play_native_duel_with_isolated_replays(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({"enforce_regulation": False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        self.app.config["ai_autoplay"] = True
        decks = [client.request("/api/decks", "POST", {"academy_id": academy})[1]
                 for client, academy in ((self.a, "ryzeal"), (self.b, "blue-eyes"))]
        clients = {self.user_a["id"]: self.a, self.user_b["id"]: self.b}
        with ThreadPoolExecutor(max_workers=2) as pool:
            joined = list(pool.map(lambda pair: pair[0].request("/api/match", "POST", {"deck_id": pair[1]["id"]}), zip((self.a, self.b), decks)))
        self.assertTrue(all(item[0] == 200 for item in joined), joined)
        matches = [client.request("/api/match")[1] for client in clients.values()]
        self.assertTrue(all(item["status"] == "matched" for item in matches))
        did = matches[0]["duel_id"]
        self.assertEqual(did, matches[1]["duel_id"])
        initial = self.a.request(f"/api/duels/{did}")[1]
        self.assertEqual(initial["mode"], "match")
        self.assertEqual(initial["ai_routes"], {})
        actor = clients[initial["prompt"]["controller"]]
        observer = next(client for client in clients.values() if client is not actor)
        state = actor.request(f"/api/duels/{did}")[1]
        other = observer.request(f"/api/duels/{did}")[1]
        self.assertEqual(state["revision"], other["revision"])
        self.assertTrue(state["prompt"]["actions"])
        self.assertEqual(other["prompt"]["actions"], [])
        for snapshot, uid in ((state, state["prompt"]["controller"]), (other, next(uid for uid, client in clients.items() if client is observer))):
            for player in snapshot["players"]:
                if player["id"] != uid:
                    self.assertTrue(all(card["code"] == 0 for card in player["zones"]["hand"]))
        body = {"prompt_id": state["prompt"]["id"], "revision": state["revision"], "action_ids": state["prompt"]["default_actions"]}
        self.assertEqual(observer.request(f"/api/duels/{did}/respond", "POST", body)[0], 403)
        entered = threading.Event()
        condition = self.app.duel_meta[did]["changed"]
        original_wait = condition.wait
        def waiting(timeout=None):
            entered.set()
            return original_wait(timeout)
        with patch.object(condition, "wait", side_effect=waiting), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(observer.request, f"/api/duels/{did}?since={state['revision']}&wait=2")
            self.assertTrue(entered.wait(1))
            response = actor.request(f"/api/duels/{did}/respond", "POST", body)
            self.assertEqual(response[0], 200, response[1])
            polled = pending.result(timeout=3)
            self.assertEqual(polled[0], 200)
            self.assertEqual(polled[1]["revision"], response[1]["revision"])
        self.assertEqual(actor.request(f"/api/duels/{did}/respond", "POST", body)[0], 409)
        for _ in range(160):
            snapshot = self.a.request(f"/api/duels/{did}")[1]
            if snapshot["turn"] >= 2 or snapshot["status"] != "playing":
                break
            actor = clients[snapshot["prompt"]["controller"]]
            state = actor.request(f"/api/duels/{did}")[1]
            response = actor.request(f"/api/duels/{did}/respond", "POST", {
                "prompt_id": state["prompt"]["id"], "revision": state["revision"], "action_ids": state["prompt"]["default_actions"],
            })
            self.assertEqual(response[0], 200, response[1])
        self.assertTrue(snapshot["turn"] >= 2 or snapshot["status"] == "finished")
        self.assertEqual(self.a.request(f"/api/duels/{did}/surrender", "POST", {})[0], 200)
        for uid, client in clients.items():
            replay = client.request(f"/api/replays/{did}")[1]
            self.assertGreater(len(replay["frames"]), 2)
            for frame in replay["frames"]:
                for player in frame["players"]:
                    if player["id"] != uid:
                        self.assertTrue(all(card["code"] == 0 for card in player["zones"]["hand"]))
            self.assertEqual(client.request("/api/match")[1]["status"], "idle")
        outsider = Client(self.base)
        self.register(outsider, "outsider")
        self.assertEqual(outsider.request(f"/api/duels/{did}")[0], 404)
        self.assertEqual(outsider.request(f"/api/replays/{did}")[0], 404)
        self.assertFalse(engine.core.errors)


class MatchmakerTests(unittest.TestCase):
    def test_concurrent_join_creates_exactly_one_room_per_pair(self):
        created = []
        lock = threading.Lock()
        def create(players, mode):
            with lock:
                created.append([p["id"] for p in players])
                return "duel" + str(len(created))
        matcher = Matchmaker(create)
        with ThreadPoolExecutor(max_workers=8) as pool:
            list(pool.map(lambda i: matcher.join({"id": str(i), "username": str(i)}, {}), range(8)))
        self.assertEqual(len(created), 4)
        self.assertEqual(len({uid for pair in created for uid in pair}), 8)
        self.assertFalse(matcher.entries)
        self.assertTrue(all(matcher.status(str(i))["status"] == "matched" for i in range(8)))

    def test_expired_waiter_does_not_get_matched(self):
        matcher = Matchmaker(lambda players, mode: "x")
        matcher.join({"id": "old", "username": "old"}, {})
        matcher.entries["old"]["heartbeat"] = 0
        self.assertEqual(matcher.join({"id": "new", "username": "new"}, {})["status"], "queued")
        self.assertEqual(matcher.status("old")["status"], "idle")


class ModelTests(unittest.TestCase):
    class Response:
        def __init__(self, value): self.value = value
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def read(self, maximum): return json.dumps(self.value).encode()

    def state(self):
        return {"mac_state": {"you": 0, "players": []}, "prompt": {"id": "p1", "kind": 11, "min": 1, "max": 1,
                "actions": [{"id": "legal", "label": "召唤"}, {"id": "pass", "kind": "end", "label": "结束回合"}]}}

    def test_responses_uses_server_credentials_and_original_action_ids(self):
        config = {"base_url": "https://model.invalid/v1", "sk": "test-server-secret", "model": "test-model", "api": "responses"}
        response = {"output": [{"content": [{"type": "output_text", "text": '{"choice":0}'}]}]}
        with patch("services.game.ai.urlopen", return_value=self.Response(response)) as opened:
            ids, note = model_decision(config, self.state(), {"persona": "友好"})
        request = opened.call_args.args[0]
        self.assertEqual(request.full_url, "https://model.invalid/v1/responses")
        self.assertEqual(request.headers["Authorization"], "Bearer test-server-secret")
        payload = json.loads(request.data)
        self.assertEqual(payload["model"], "test-model")
        model_input = json.loads(payload['input'])
        self.assertEqual(model_input['state'], self.state()['mac_state'])
        self.assertNotIn('profile', model_input)
        self.assertNotIn("test-server-secret", json.dumps(payload))
        self.assertEqual(ids, ["legal"])
        self.assertEqual(note, "召唤")

    def test_responses_gateway_receives_strict_desktop_schema_and_numbered_choices(self):
        config = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model", "api": "responses"}
        def gateway(request, **kwargs):
            payload = json.loads(request.data)
            self.assertEqual(payload["text"]["format"]["type"], "json_schema")
            self.assertTrue(payload["text"]["format"]["strict"])
            choices = json.loads(payload["input"])["prompt"]["choices"]
            self.assertEqual([choice["index"] for choice in choices], [0, 1])
            self.assertEqual(choices[0]["action"], "召唤")
            self.assertNotIn('"id":"legal"', payload["input"])
            self.assertNotIn('"id":"p1"', payload["input"])
            return self.Response({"output_text": '{"choice":0}'})
        with patch("services.game.ai.urlopen", side_effect=gateway):
            self.assertEqual(model_decision(config, self.state(), {})[0], ["legal"])

    def test_provider_headers_are_server_only_and_override_names_case_insensitively(self):
        config = {"base_url": "https://model.invalid/v1", "sk": "test-server-secret", "model": "test-model",
                  "http_headers": {"X-Provider-Token": "test-private-header", "authorization": "Bearer test-custom-secret"}}
        with patch("services.game.ai.urlopen", return_value=self.Response({"output_text": "连接成功"})) as opened:
            self.assertEqual(model_text(config, "system", "input"), "连接成功")
        request = opened.call_args.args[0]
        headers = {name.lower(): value for name, value in request.header_items()}
        self.assertEqual(headers["x-provider-token"], "test-private-header")
        self.assertEqual(headers["authorization"], "Bearer test-custom-secret")
        self.assertEqual(sum(name.lower() == "authorization" for name, _ in request.header_items()), 1)
        self.assertNotIn("test-private-header", request.data.decode())
        self.assertNotIn("test-custom-secret", request.data.decode())
        self.assertNotIn("test-server-secret", request.data.decode())

    def test_invalid_provider_headers_are_rejected_before_network(self):
        config = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model",
                  "http_headers": {"X-Provider-Token": "private-secret\r\ninjected"}}
        with patch("services.game.ai.urlopen") as opened, self.assertRaises(ApiError) as caught:
            model_text(config, "system", "input")
        opened.assert_not_called()
        self.assertNotIn("private-secret", str(caught.exception))

    def test_chat_completion_invalid_selection_is_rejected_without_fallback(self):
        config = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model", "api": "chat_completions"}
        response = {"choices": [{"message": {"content": '{"choice":999}'}}]}
        with patch("services.game.ai.urlopen", return_value=self.Response(response)) as opened:
            with self.assertRaises(ApiError):
                model_decision(config, self.state(), {})
        request = opened.call_args.args[0]
        self.assertTrue(request.full_url.endswith("/chat/completions"))
        self.assertNotIn("Authorization", request.headers)
        self.assertEqual(json.loads(request.data)["messages"][0]["role"], "system")
        self.assertEqual(opened.call_count, 3)

    def test_text_models_preserve_history_without_requesting_json_actions(self):
        turns = [{"role": "user", "content": "previous"}, {"role": "assistant", "content": "advice"}]
        for api, response in (("responses", {"output_text": "具体构筑建议"}), ("chat_completions", {"choices": [{"message": {"content": "具体构筑建议"}}]})):
            config = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model", "api": api}
            with patch("services.game.ai.urlopen", return_value=self.Response(response)) as opened:
                self.assertEqual(model_text(config, "deck assistant", "current deck", history=turns), "具体构筑建议")
            payload = json.loads(opened.call_args.args[0].data)
            if api == "responses":
                self.assertEqual(payload["input"][:2], turns)
                self.assertNotIn("text", payload)
            else:
                self.assertEqual(payload["messages"][1:3], turns)
                self.assertNotIn("response_format", payload)

    def test_counters_allow_repeating_the_same_legal_card(self):
        state = self.state()
        state["prompt"].update(kind=22, min=2, max=2, allow_duplicates=True)
        for action in state["prompt"]["actions"]:
            action["capacity"] = 2
        config = {"base_url": "https://model.invalid/v1", "sk": "", "model": "test-model", "api": "responses"}
        response = {"output_text": '{"amounts":[2,0]}'}
        with patch("services.game.ai.urlopen", return_value=self.Response(response)):
            self.assertEqual(model_decision(config, state, {})[0], ["legal", "legal"])

    def test_server_model_root_url_and_native_cancel_choices_are_validated(self):
        state = self.state()
        state["prompt"].update(kind=15, min=1, max=2, cancelable=True)
        state["prompt"]["actions"].append({"id":"cancel", "kind":"cancel", "label":"完成 / 取消"})
        for api in ("responses", "chat_completions"):
            config = {"base_url":"https://model.invalid", "sk":"", "model":"test-model", "api":api}
            text = json.dumps({"selected":[]})
            response = {"output_text":text} if api == "responses" else {"choices":[{"message":{"content":text}}]}
            with patch("services.game.ai.urlopen", return_value=self.Response(response)) as opened:
                self.assertEqual(model_decision(config, state, {})[0], ["cancel"])
            endpoint = "responses" if api == "responses" else "chat/completions"
            self.assertEqual(opened.call_args.args[0].full_url, "https://model.invalid/v1/" + endpoint)
            self.assertFalse(json.loads(opened.call_args.args[0].data)["stream"])
            response = {"output_text":'{"selected":[2,0]}'}
            if api == "responses":
                with patch("services.game.ai.urlopen", return_value=self.Response(response)):
                    with self.assertRaises(ApiError):
                        model_decision(config, state, {})


if __name__ == "__main__":
    unittest.main()
