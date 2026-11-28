"""Settings tests use temporary player databases and synthetic local resources."""
import base64
import copy
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

from services.game.client_settings import DEFAULT_SETTINGS
from services.game.application import Application
from shared.paths import CONTENT
from services.game.validation import ApiError
from services.game.config import DEFAULTS
from services.game.server import WebServer
from .helpers import FakeCatalog, FakeEngine


class SettingsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        config = {**copy.deepcopy(DEFAULTS), "client_dir": str(self.root), "data_dir": str(self.root / "data"),
                  "appearance_dir": str(self.root / "appearance"), "ai_autoplay": False}
        config["database"] = {"driver": "sqlite"}
        self.app = Application(config, catalog=FakeCatalog(), engine=FakeEngine())
        # Authentication is tested separately; these accounts have no password
        # and cannot be logged into. Only this temporary adapter contains them.
        self.users = [{"id": "settings-user-a", "username": "Settings A"}, {"id": "settings-user-b", "username": "Settings B"}]
        with self.app.storage.connection() as db:
            for user in self.users:
                db.execute("INSERT INTO users VALUES (?,?,?,?,?)", (user["id"], user["username"], "0" * 32, "not-a-password-hash", 0))

    def tearDown(self):
        self.app.close(); self.temp.cleanup()

    def install_wallpaper_resources(self):
        directory = self.root / "appearance" / "wallpaper"
        directory.mkdir(parents=True, exist_ok=True)
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=")
        for item_id, kind in (("1130001", "native-ui-sprite-layers"), ("1135001", "spine-atlas")):
            path = "wallpaper/" + item_id + ".png"
            (directory / (item_id + ".png")).write_bytes(png)
            self.app.appearance_catalog.add_entry({"category": "wallpaper", "id": item_id,
                "name": "Synthetic wallpaper", "path": path, "rendering_kind": kind,
                "native_ui_layers": [{"sprite_path": path, "transform_chain": [{"rect_transform": {}}],
                                      "active_in_hierarchy": True, "enabled": True, "native_color": {"a": 1}}],
                "native_reference_canvas": {"reference_resolution": [1920, 1080]}})
        self.assertEqual(self.app.appearance_catalog.defaults()["wallpaper"], "1130001")

    def install_player_appearance_resources(self):
        from services.game.appearance import AppearanceCatalog
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1sAAAAASUVORK5CYII=")
        for category, identifiers in (("face", ("1010001", "1010002", "1010003")),
                                      ("mate", ("1003001",)), ("field", ("1090001",))):
            directory = self.root / "appearance" / category
            directory.mkdir(parents=True, exist_ok=True)
            for item_id in identifiers:
                (directory / (item_id + ".png")).write_bytes(png)
        self.app.appearance_catalog = AppearanceCatalog(self.app.config)
        self.app.settings_resources.appearance = self.app.appearance_catalog

    def test_background_choices_do_not_mix_collectible_wallpapers_into_base_backgrounds(self):
        self.install_wallpaper_resources()
        resources = self.app.settings_resources.public()
        self.assertEqual([item["id"] for item in resources["backgrounds"]], ["0", "custom"])
        wallpapers = next(item for item in self.app.appearance_catalog.public()["categories"] if item["id"] == "wallpaper")
        self.assertEqual({item["id"] for item in wallpapers["items"]}, {"1130001", "1135001"})
        self.assertTrue(next(item for item in wallpapers["items"] if item["id"] == "1130001")["background_supported"])


    def test_unselected_wallpaper_follows_theme_without_unrelated_saves_fixing_the_default(self):
        self.install_wallpaper_resources()
        user = self.users[0]
        self.app.storage.put_preferences(user["id"], {"theme": "light"})
        initial = self.app.preferences(user)
        self.assertEqual(initial["appearance"]["wallpaper"], "0")
        self.assertEqual(initial["appearance_global"]["wallpaper"], "0")
        self.assertEqual(self.app.storage.get_preferences(user["id"]), {"theme": "light"})
        self.app.update_preferences(user, {"display_name": "Cloud traveler", "client_settings": {"BgmVol": .4}})
        saved = self.app.storage.get_preferences(user["id"])
        self.assertNotIn("wallpaper", saved["appearance"])
        self.assertNotIn("appearance_global", saved)
        for theme, expected in (("classic", "1130001"), ("light", "0"), ("classic", "1130001")):
            with self.subTest(theme=theme):
                returned = self.app.update_preferences(user, {"theme": theme})
                self.assertEqual(returned["appearance"]["wallpaper"], expected)
                self.assertEqual(returned["appearance_global"]["wallpaper"], expected)
                self.assertEqual(self.app.preferences(user)["appearance_global"]["wallpaper"], expected)
                saved = self.app.storage.get_preferences(user["id"])
                self.assertNotIn("wallpaper", saved["appearance"])
                self.assertNotIn("appearance_global", saved)

    def test_explicit_global_wallpapers_survive_unrelated_saves_and_theme_changes(self):
        self.install_wallpaper_resources()
        user = self.users[0]
        for wallpaper in ("1130001", "0"):
            with self.subTest(wallpaper=wallpaper):
                self.app.update_preferences(user, {"appearance_global": {"wallpaper": wallpaper}})
                for patch in ({"voice_enabled": True}, {"theme": "classic"}, {"theme": "light"}):
                    returned = self.app.update_preferences(user, patch)
                    self.assertEqual(returned["appearance_global"]["wallpaper"], wallpaper)
                    self.assertEqual(self.app.storage.get_preferences(user["id"])["appearance_global"]["wallpaper"], wallpaper)

    def test_wallpaper_updates_persist_only_the_requested_selection(self):
        self.install_wallpaper_resources()
        user = self.users[0]
        for field in ("appearance", "appearance_global"):
            for wallpaper in ("1130001", "0"):
                with self.subTest(field=field, wallpaper=wallpaper):
                    self.app.storage.put_preferences(user["id"], {"theme": "light"})
                    returned = self.app.update_preferences(user, {field: {"wallpaper": wallpaper}})
                    self.assertEqual(returned["appearance_global"]["wallpaper"], wallpaper)
                    saved = self.app.storage.get_preferences(user["id"])
                    self.assertEqual(saved[field]["wallpaper"], wallpaper)
                    if field == "appearance_global":
                        self.assertNotIn("wallpaper", saved["appearance"])
                    else:
                        self.assertNotIn("appearance_global", saved)
                    self.assertEqual(self.app.update_preferences(user, {"theme": "classic"})["appearance_global"]["wallpaper"], wallpaper)

    def test_new_player_wallpaper_is_unspecified_without_changing_catalog_or_ai_defaults(self):
        self.install_wallpaper_resources()
        user = self.users[0]
        expected = self.app.appearance_catalog.defaults()
        self.app.seed_user(user["id"])
        saved = self.app.storage.get_preferences(user["id"])
        self.assertNotIn("wallpaper", saved["appearance"])
        self.assertNotIn("appearance_global", saved)
        self.assertEqual(saved["appearance"], {key: value for key, value in expected.items() if key != "wallpaper"})
        self.assertEqual(self.app.preferences(user)["appearance_global"]["wallpaper"], "0")
        self.assertEqual(self.app.appearance_catalog.public()["defaults"], expected)
        self.assertEqual(self.app.storage.get_item("profiles", user["id"], "default")["appearance"], expected)
        self.assertEqual(self.app.update_preferences(user, {"theme": "classic"})["appearance_global"]["wallpaper"], "1130001")

    def test_native_schema_defaults_and_numeric_choices(self):
        resources = self.app.settings_resources
        self.assertEqual(len(DEFAULT_SETTINGS), 73)
        self.assertEqual(DEFAULT_SETTINGS["FPS"], 60)
        self.assertEqual(DEFAULT_SETTINGS["MenuFPS"], 30)
        self.assertEqual(resources.validate(resources.defaults()), resources.defaults())
        for condition in ("Duel", "Watch", "Replay"):
            self.assertFalse(DEFAULT_SETTINGS[condition + "Voice"])
            self.assertFalse(DEFAULT_SETTINGS[condition + "Closeup"])
            self.assertEqual(DEFAULT_SETTINGS[condition + "Acc"], 2)
        for patch in ({"FPS": 29}, {"FPS": 60.5}, {"FPS": True}, {"MenuFPS": 29}, {"MenuFPS": 45.5}, {"MenuFPS": True}, {"BgmVol": 2}, {"Scale": 0}, {"DuelAcc": 6},
                      {"Timing": "1"}, {"CardLanguage": "fake"}, {"ScreenMode": "0"}, {"Resolution": "../private"}):
            with self.assertRaises(ValueError): resources.validate(patch)
        self.assertEqual(resources.validate({"FPS": 0, "MenuFPS": 45, "Scale": .5, "WatchAcc": 2.5}), {"FPS": 0, "MenuFPS": 45, "Scale": .5, "WatchAcc": 2.5})

    def test_sparse_preferences_are_isolated_atomic_and_keep_flat_fallback(self):
        a, b = self.users
        initial = self.app.preferences(a)
        self.assertEqual(initial["appearance_slots"]["Duel"]["0"], initial["appearance_slots"]["Duel"]["1"])
        for condition in ("Watch", "Replay"):
            self.assertEqual(initial["appearance_slots"][condition], {"0": {}, "1": {}})
        patch = {"client_settings": {"DuelVoice": True, "WatchAcc": 3, "FPS": 120, "MenuFPS": 45},
                 "appearance_slots": {"Duel": {"0": {"mate": "0"}}, "Replay": {"1": {"character": "0"}}},
                 "appearance_global": {"override_deck_appearance": True}, "player_names": {"Watch": {"1": "Other viewer"}}}
        saved = self.app.update_preferences(a, patch)
        self.assertTrue(saved["client_settings"]["DuelVoice"])
        self.assertEqual(saved["client_settings"]["WatchAcc"], 3)
        self.assertEqual(saved["client_settings"]["FPS"], 120)
        self.assertEqual(saved["client_settings"]["MenuFPS"], 45)
        self.assertFalse(saved["client_settings"]["ReplayVoice"])
        self.assertEqual(saved["player_names"]["Watch"]["1"], "Other viewer")
        self.assertEqual(self.app.preferences(b), self.app.preferences(b))
        self.assertFalse(self.app.preferences(b)["client_settings"]["DuelVoice"])
        self.assertEqual(self.app.preferences(b)["client_settings"]["MenuFPS"], 30)
        before = self.app.storage.get_preferences(a["id"])
        for bad in ({"client_settings": {"FPS": 120, "sk": "cannot-store"}},
                    {"appearance_slots": {"Duel": {"0": {"case": "1080001"}}}},
                    {"appearance_slots": {"Duel": {"2": {}}}}, {"player_names": {"Duel": {"0": "bad\nname"}}},
                    {"appearance_global": {"wallpaper": "../secret"}},
                    {"display_name": "Should not be saved", "client_settings": {"FPS": 10}}):
            with self.assertRaises((ValueError, ApiError)):
                self.app.update_preferences(a, bad)
            self.assertEqual(self.app.storage.get_preferences(a["id"]), before)

    def test_explicit_fields_are_saved_independently_of_theme_default(self):
        a, b = self.users
        resources = self.app.settings_resources
        scenes = resources.public()["scenes"]
        self.assertEqual(scenes[0], {"id": "classic", "name": "经典场地"})
        self.assertEqual([item["id"] for item in scenes],
                         ["classic", "duel-city", "battle-academy", "ancient-egypt", "skyscraper", "theme-default", "light-court"])
        self.assertEqual(scenes[-1], {"id": "light-court", "name": "星辉决斗庭", "themes": ["light"]})
        self.assertEqual(resources.defaults()["scene_id"], "theme-default")
        self.assertEqual(self.app.preferences(a)["client_settings"]["scene_id"], "theme-default")
        self.assertEqual(self.app.storage.get_preferences(a["id"]), {})

        saved = self.app.update_preferences(a, {"theme": "light", "client_settings": {"scene_id": "classic"}})
        self.assertEqual((saved["theme"], saved["client_settings"]["scene_id"]), ("light", "classic"))
        self.app.update_preferences(a, {"theme": "classic"})
        self.assertEqual(self.app.preferences(a)["client_settings"]["scene_id"], "classic")
        self.app.update_preferences(b, {"theme": "classic", "client_settings": {"scene_id": "duel-city"}})
        self.assertEqual(self.app.preferences(b)["client_settings"]["scene_id"], "duel-city")

        before = self.app.storage.get_preferences(a["id"])
        with self.assertRaises(ValueError):
            self.app.update_preferences(a, {"theme": "light", "client_settings": {"scene_id": "unknown"}})
        self.assertEqual(self.app.storage.get_preferences(a["id"]), before)
        config = self.app.config
        self.app.close()
        config["database"] = {"driver": "sqlite"}
        self.app = Application(config, catalog=FakeCatalog(), engine=FakeEngine())
        self.assertEqual((self.app.preferences(a)["theme"], self.app.preferences(a)["client_settings"]["scene_id"]),
                         ("classic", "classic"))
        self.assertEqual(self.app.preferences(b)["client_settings"]["scene_id"], "duel-city")

    def test_new_light_field_and_theme_default_can_be_saved_without_migrating_existing_selections(self):
        a, b = self.users
        self.app.update_preferences(a, {"theme": "light", "client_settings": {"scene_id": "light-court"}})
        self.app.update_preferences(b, {"theme": "classic", "client_settings": {"scene_id": "theme-default"}})
        self.app.update_preferences(a, {"theme": "classic"})
        self.assertEqual(self.app.preferences(a)["client_settings"]["scene_id"], "light-court")
        self.assertEqual(self.app.preferences(b)["client_settings"]["scene_id"], "theme-default")

    def test_invalid_saved_fields_use_default_without_rewriting_data(self):
        user = self.users[0]
        raw = {"theme": "classic", "client_settings": {"FPS": 20, "DuelVoice": True, "api_key": "ignored"},
               "appearance_slots": {"Duel": {"0": {"case": "invalid"}}}}
        self.app.storage.put_preferences(user["id"], raw)
        prefs = self.app.preferences(user)
        self.assertEqual(prefs["theme"], "classic"); self.assertEqual(prefs["client_settings"]["FPS"], 60)
        self.assertEqual(prefs["client_settings"]["MenuFPS"], 30)
        self.assertTrue(prefs["client_settings"]["DuelVoice"])
        self.assertNotIn("api_key", prefs["client_settings"])
        self.assertEqual(self.app.storage.get_preferences(user["id"]), raw)

    def test_existing_custom_duel_limit_keeps_independent_menu_default(self):
        user = self.users[0]
        raw = {"client_settings": {"FPS": 120}}
        self.app.storage.put_preferences(user["id"], raw)
        prefs = self.app.preferences(user)
        self.assertEqual(prefs["client_settings"]["FPS"], 120)
        self.assertEqual(prefs["client_settings"]["MenuFPS"], 30)
        saved = self.app.update_preferences(user, {"client_settings": {"MenuFPS": 0}})
        self.assertEqual(saved["client_settings"]["FPS"], 120)
        self.assertEqual(saved["client_settings"]["MenuFPS"], 0)

    def test_registered_dynamic_art_rejects_unknown_and_directory_escaping_files(self):
        from services.game.client_settings import SettingsResources
        videos = self.root / "Video/Art"; videos.mkdir(parents=True)
        video = videos / "1.mp4"; video.write_bytes(b"synthetic-video")
        (videos / "bad.mp4").write_bytes(b"not-registered")
        outside = self.root.parent / (self.root.name + "-outside.mp4")
        outside.write_bytes(b"private-outside")
        try:
            (videos / "2.mp4").symlink_to(outside)
            resources = SettingsResources(self.app.config, self.app.catalog, self.app.appearance_catalog)
            self.assertEqual(resources.public()["dynamic_cards"], [1])
            self.assertEqual(resources.asset("/card-video/1"), video.resolve())
            self.assertIsNone(resources.asset("/card-video/2")); self.assertIsNone(resources.asset("/card-video/../1"))
        finally: outside.unlink()

    def test_locale_exports_keep_native_exact_copy_and_card_style_uses_separate_cache(self):
        from PIL import Image
        from services.game.card_images import STATIC
        source = CONTENT / "client-ui/localization/en-US.json"
        native = json.loads(source.read_text())
        exported = json.loads((STATIC / "assets/client-locale-en-US.json").read_text())["translations"]
        for key, value in native.items(): self.assertEqual(exported[key], value)
        art = self.root / "Picture/Art"; art.mkdir(parents=True)
        Image.new("RGB", (64, 64), (25, 100, 220)).save(art / "1.png")
        ocg = self.app.card_images.image(1); rush = self.app.card_images.image(1, style="RUSH_DUEL")
        self.assertNotEqual(ocg, rush)
        with Image.open(ocg) as first, Image.open(rush) as second:
            self.assertEqual(first.size, (704, 1024)); self.assertEqual(second.size, first.size)
            self.assertNotEqual(first.tobytes(), second.tobytes())
        self.assertEqual(self.app.card_images.image(1, style="RUSH_DUEL"), rush)

    def test_single_card_locale_reads_only_requested_text_and_keeps_rule_fields(self):
        folder = self.root / "Data/locales/en-US"; folder.mkdir(parents=True)
        database = folder / "cards.cdb"
        with closing(sqlite3.connect(database)) as db:
            # No datas table: a single display lookup must not load a rule pool.
            db.execute("CREATE TABLE texts (id INTEGER PRIMARY KEY,name TEXT,desc TEXT)")
            db.execute("INSERT INTO texts VALUES (1,'English card','Native English description')")
            db.commit()
        self.app.settings_resources.locales["en-US"] = "English"
        base = self.app.catalog.card(1)
        with patch("services.game.catalog.Catalog", side_effect=AssertionError("full catalog loaded")), \
             patch("services.game.catalog.sqlite3.connect", wraps=sqlite3.connect) as connections:
            catalog = self.app.card_catalog_for("en-US")
            card = catalog.card(1)
            self.assertEqual((card["name"], card["desc"]), ("English card", "Native English description"))
            self.assertEqual({key: value for key, value in card.items() if key not in {"name", "desc"}},
                             {key: value for key, value in base.items() if key not in {"name", "desc"}})
            card["name"] = "caller mutation"
            self.assertEqual(catalog.card(1)["name"], "English card")
            self.assertEqual(connections.call_count, 1)
            self.assertEqual(catalog.card(2), self.app.catalog.card(2))
            self.assertIsNone(catalog.card(61))
            self.assertEqual(connections.call_count, 2)
        self.assertEqual(self.app.catalog.card(1), base)
        self.assertNotIn("en-US", self.app.localized_catalogs)

    def test_http_locale_card_and_image_avoid_full_catalog_while_search_keeps_it(self):
        folder = self.root / "Data/locales/en-US"; folder.mkdir(parents=True)
        with closing(sqlite3.connect(folder / "cards.cdb")) as db:
            db.execute("CREATE TABLE texts (id INTEGER PRIMARY KEY,name TEXT,desc TEXT)")
            db.execute("INSERT INTO texts VALUES (1,'English card','English effect')")
            db.commit()
        self.app.settings_resources.locales["en-US"] = "English"
        target = self.root / "localized.png"; target.write_bytes(b"localized image route")
        images = Mock(); images.image.return_value = target
        server = WebServer(("127.0.0.1", 0), self.app)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        def request(path):
            try:
                with urlopen(base + path, timeout=60) as response: return response.status, response.read()
            except HTTPError as error: return error.code, error.read()
        try:
            with patch("services.game.catalog.Catalog", side_effect=AssertionError("full catalog loaded")), \
                 patch("services.game.application.CardImages", return_value=images) as image_factory:
                status, payload = request("/api/cards/1?locale=en-US")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(payload)["name"], "English card")
                self.assertEqual(request("/card-image/1?locale=en-US&style=RUSH_DUEL"), (200, target.read_bytes()))
                images.image.assert_called_once_with(1, style="RUSH_DUEL")
                self.assertEqual(image_factory.call_args.args[1].card(1)["desc"], "English effect")
                self.assertEqual(request("/api/cards/61?locale=en-US")[0], 404)
                self.assertEqual(request("/api/cards/1?locale=uninstalled")[0], 400)
            search_catalog = Mock()
            search_catalog.search.return_value = {"cards": [{"code": 1, "name": "English search result"}], "total": 1}
            with patch("services.game.catalog.Catalog", return_value=search_catalog) as full_catalog:
                status, payload = request("/api/catalog?locale=en-US&q=English")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(payload)["cards"][0]["name"], "English search result")
                full_catalog.assert_called_once()
                search_catalog.search.assert_called_once_with("English", 60, 0)
            self.assertEqual(json.loads(request("/api/cards/1?locale=en-US")[1])["name"], "English card")
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=10)

    def test_failed_locale_image_initialization_is_retryable(self):
        folder = self.root / "Data/locales/en-US"; folder.mkdir(parents=True)
        with closing(sqlite3.connect(folder / "cards.cdb")) as db:
            db.execute("CREATE TABLE texts (id INTEGER PRIMARY KEY,name TEXT,desc TEXT)")
            db.commit()
        self.app.settings_resources.locales["en-US"] = "English"
        images = Mock()
        with patch("services.game.application.CardImages", side_effect=[OSError("temporary locale resource error"), images]):
            with self.assertRaises(OSError): self.app.card_catalog_for("en-US")
            self.assertNotIn("en-US", self.app.localized_card_catalogs)
            self.assertNotIn("en-US", self.app.localized_images)
            self.assertIsNotNone(self.app.card_catalog_for("en-US"))
            self.assertIs(self.app.localized_images["en-US"], images)

    def test_slots_names_and_owner_decks_are_applied_to_actual_views_without_hidden_cards(self):
        from PIL import Image
        from services.game.appearance import AppearanceCatalog
        folder = self.root / "appearance/face"; folder.mkdir(parents=True)
        for code in ("1010001", "1010002"):
            Image.new("RGB", (2, 2), (20, 50, 80)).save(folder / (code + ".png"))
        self.app.appearance_catalog = AppearanceCatalog(self.app.config)
        self.app.settings_resources.appearance = self.app.appearance_catalog
        a, b = self.users
        deck = {"name": "Owned construction", "main": list(range(1, 41)), "extra": [], "side": []}
        self.app.update_preferences(a, {"theme": "classic"})
        self.assertNotIn("appearance_slots", self.app.storage.get_preferences(a["id"]))
        self.app.update_preferences(a, {"appearance_slots": {condition: {"0": {"face": "1010002"}} for condition in ("Duel", "Watch", "Replay")},
            "player_names": {"Duel": {"0": "Duel alias"}, "Watch": {"0": "Watch alias"}, "Replay": {"0": "Replay alias"}}})
        did = self.app.create_duel([{**a, "name": a["username"], "deck": deck}, {**b, "name": b["username"], "deck": {**deck, "name": "Opponent private construction"}}], "match")
        state = self.app.state(did, a["id"])
        self.assertEqual(state["players"][0]["appearance"]["face"]["id"], "1010002")
        self.assertEqual(state["players"][0]["name"], "Duel alias")
        self.assertEqual(self.app.state(did, b["id"])["players"][0]["name"], a["username"])
        self.app.engine.states[did]["mode"] = "ai-vs-ai"
        self.assertEqual(self.app.state(did, a["id"])["players"][0]["name"], "Watch alias")
        hidden = {"players": [{"id": a["id"]}, {"id": b["id"]}], "board": {"hand": [{"code": 0}]}}
        record = {**hidden, "frames": [copy.deepcopy(hidden)]}
        replay = self.app.replay_preferences(record, a["id"])
        self.assertEqual(replay["frames"][0]["players"][0]["name"], "Replay alias")
        self.assertEqual(replay["frames"][0]["board"]["hand"][0]["code"], 0)
        self.assertNotIn("name", record["frames"][0]["players"][0])
        self.app.engine.surrender(did, a["id"]); self.app.state(did, a["id"])
        saved = self.app.storage.replay(a["id"], did)
        self.assertEqual(saved["decks"][0]["name"], "Owned construction")
        self.assertIsNone(saved["decks"][1])
        other = self.app.storage.replay(b["id"], did)
        self.assertIsNone(other["decks"][0]); self.assertEqual(other["decks"][1]["name"], "Opponent private construction")

    def test_duel_personal_slot_follows_account_for_both_seats_and_is_public(self):
        self.install_player_appearance_resources()
        a, b = self.users
        self.app.update_preferences(a, {"appearance": {"face": "1010001", "mate": "1003001"},
            "appearance_slots": {"Duel": {"0": {"face": "1010002", "mate": "0", "grave": "8888", "stand": "8888"},
                                           "1": {"face": "1010003"}}},
            "player_names": {"Duel": {"0": "My A alias", "1": "Old opponent alias"}}})
        self.app.update_preferences(b, {"appearance": {"face": "1010001"},
            "appearance_slots": {"Duel": {"0": {"face": "1010003"}, "1": {"face": "1010001"}}},
            "player_names": {"Duel": {"0": "My B alias", "1": "Old first-seat alias"}}})
        deck = {"name": "Construction", "main": list(range(1, 41)), "extra": [], "side": []}
        players = [{**user, "name": user["username"], "deck": deck} for user in (a, b)]
        did = self.app.create_duel(players, "match")
        public = self.app.duel_meta[did]["appearances"]
        self.assertEqual(public[a["id"]]["face"]["id"], "1010002")
        self.assertEqual(public[b["id"]]["face"]["id"], "1010003")
        self.assertNotIn("mate", public[a["id"]])
        for category in ("grave", "stand"):
            self.assertEqual(public[a["id"]][category]["id"], "8888")
            self.assertTrue(public[a["id"]][category]["inherit_field"])
        original_public = copy.deepcopy(public)
        for user, names in ((a, ["My A alias", b["username"]]), (b, [a["username"], "My B alias"])):
            with self.subTest(viewer=user["id"]):
                state = self.app.state(did, user["id"])
                self.assertEqual([player["appearance"]["face"]["id"] for player in state["players"]], ["1010002", "1010003"])
                self.assertEqual([player["name"] for player in state["players"]], names)
                self.assertNotIn("mate", state["players"][0]["appearance"])
                self.assertTrue(state["players"][0]["appearance"]["grave"]["inherit_field"])
        self.assertEqual(public, original_public)
        self.assertEqual(self.app.storage.get_preferences(a["id"])["appearance_slots"]["Duel"]["1"], {"face": "1010003"})

    def test_unset_watch_and_replay_slots_follow_each_players_own_appearance(self):
        self.install_player_appearance_resources()
        user = self.users[0]
        self.app.update_preferences(user, {"appearance": {"face": "1010001"},
            "appearance_slots": {"Duel": {"0": {"face": "1010003"}}}})
        self.app.update_preferences(user, {"theme": "classic"})
        preferences = self.app.preferences(user)
        for condition in ("Watch", "Replay"):
            self.assertEqual(preferences["appearance_slots"][condition], {"0": {}, "1": {}})
        hidden = {"players": [{"id": "other-a", "name": "A", "appearance": self.app.resolve_player_appearance({"face": "1010002"})},
                              {"id": "other-b", "name": "B", "appearance": self.app.resolve_player_appearance({"face": "1010003"})}],
                  "board": {"hand": [{"code": 0}]}}
        self.assertEqual(self.app.apply_viewer_appearance(copy.deepcopy(hidden), user["id"], "Watch"), hidden)
        record = {**copy.deepcopy(hidden), "frames": [copy.deepcopy(hidden)]}
        self.assertEqual(self.app.replay_preferences(record, user["id"]), record)
        self.assertNotIn("Watch", self.app.storage.get_preferences(user["id"])["appearance_slots"])
        self.assertNotIn("Replay", self.app.storage.get_preferences(user["id"])["appearance_slots"])

    def test_ai_watch_slots_follow_ai_a_in_second_seat_without_remapping_spectators_or_replays(self):
        self.install_player_appearance_resources()
        user = self.users[0]
        self.app.update_preferences(user, {
            "appearance_slots": {condition: {"0": {"face": "1010002"}, "1": {"face": "1010003"}}
                                 for condition in ("Watch", "Replay")},
            "player_names": {condition: {"0": "AI A alias", "1": "AI B alias"}
                             for condition in ("Watch", "Replay")},
        })
        hidden = {"mode": "ai-vs-ai", "primary_player": "ai:a",
                  "players": [{"id": "ai:b"}, {"id": "ai:a"}],
                  "board": {"viewer_side": 1, "hand": [{"code": 0}]}}
        watch = self.app.apply_viewer_appearance(copy.deepcopy(hidden), user['id'], 'Watch')
        self.assertEqual([player['name'] for player in watch['players']], ['AI B alias', 'AI A alias'])
        self.assertEqual([player['appearance']['face']['id'] for player in watch['players']], ['1010003', '1010002'])
        self.assertEqual(watch['board'], hidden['board'])
        for condition, spectator in (('Watch', True), ('Replay', False)):
            with self.subTest(condition=condition, spectator=spectator):
                view = self.app.apply_viewer_appearance({**copy.deepcopy(hidden), 'spectator': spectator}, user['id'], condition)
                self.assertEqual([player['name'] for player in view['players']], ['AI A alias', 'AI B alias'])
                self.assertEqual([player['appearance']['face']['id'] for player in view['players']], ['1010002', '1010003'])
                self.assertEqual(view['board'], hidden['board'])

    def test_watch_and_replay_keep_two_explicit_viewer_slots_without_revealing_cards(self):
        self.install_player_appearance_resources()
        user = self.users[0]
        self.app.update_preferences(user, {
            "appearance_slots": {"Watch": {"0": {"face": "1010003"}, "1": {"face": "1010001"}},
                                 "Replay": {"0": {"face": "1010002"}, "1": {"face": "1010003"}}},
            "player_names": {condition: {"0": condition + " lower", "1": condition + " upper"} for condition in ("Watch", "Replay")}})
        hidden = {"players": [{"id": "other-a"}, {"id": "other-b"}], "board": {"hand": [{"code": 0}]}}
        watch = self.app.apply_viewer_appearance(copy.deepcopy(hidden), user["id"], "Watch")
        self.assertEqual([player["appearance"]["face"]["id"] for player in watch["players"]], ["1010003", "1010001"])
        self.assertEqual([player["name"] for player in watch["players"]], ["Watch lower", "Watch upper"])
        self.assertEqual(watch["board"], hidden["board"])
        record = {**copy.deepcopy(hidden), "frames": [copy.deepcopy(hidden)], "omniscient_frames": [copy.deepcopy(hidden)]}
        original = copy.deepcopy(record)
        replay = self.app.replay_preferences(record, user["id"])
        for frame in (replay, replay["frames"][0], replay["omniscient_frames"][0]):
            self.assertEqual([player["appearance"]["face"]["id"] for player in frame["players"]], ["1010002", "1010003"])
            self.assertEqual([player["name"] for player in frame["players"]], ["Replay lower", "Replay upper"])
            self.assertEqual(frame["board"], hidden["board"])
        self.assertEqual(record, original)

    def test_viewing_slot_categories_can_be_cleared_without_changing_other_choices(self):
        self.install_player_appearance_resources()
        user = self.users[0]
        self.app.update_preferences(user, {"appearance": {"face": "1010001"},
            "appearance_slots": {"Duel": {"0": {"face": "1010003"}, "1": {"mate": "1003001"}},
                                 "Watch": {"0": {"face": "1010002", "mate": "1003001"}, "1": {"face": "1010003"}},
                                 "Replay": {"0": {"face": "1010002", "mate": "1003001"}, "1": {"face": "1010003"}}},
            "player_names": {"Watch": {"0": "Personal viewing alias"}}})
        before = self.app.storage.get_preferences(user["id"])
        for condition in ("Watch", "Replay"):
            with self.subTest(condition=condition):
                previous = self.app.storage.get_preferences(user["id"])
                returned = self.app.update_preferences(user, {"appearance_slots": {condition: {"0": {"face": None}}}})
                slots = returned["appearance_slots"]
                self.assertEqual(slots[condition]["0"], {"mate": "1003001"})
                self.assertEqual(slots[condition]["1"], {"face": "1010003"})
                self.assertEqual(slots["Duel"]["0"]["face"], "1010003")
                self.assertEqual(slots["Duel"]["1"]["mate"], "1003001")
                saved = self.app.storage.get_preferences(user["id"])
                self.assertNotIn("face", saved["appearance_slots"][condition]["0"])
                self.assertEqual(saved["appearance_slots"]["Duel"], before["appearance_slots"]["Duel"])
                other = "Replay" if condition == "Watch" else "Watch"
                self.assertEqual(saved["appearance_slots"][other], previous["appearance_slots"][other])
                self.assertEqual(saved["player_names"], before["player_names"])
                state = {"players": [{"id": "other", "appearance": self.app.resolve_player_appearance({"face": "1010003"})}]}
                self.app.apply_viewer_appearance(state, user["id"], condition)
                self.assertEqual(state["players"][0]["appearance"]["face"]["id"], "1010003")
                self.assertEqual(state["players"][0]["appearance"]["mate"]["id"], "1003001")
                returned = self.app.update_preferences(user, {"appearance_slots": {condition: {"0": {}}}})
                self.assertEqual(returned["appearance_slots"][condition]["0"], {})
                self.assertEqual(returned["appearance_slots"][condition]["1"], {"face": "1010003"})
        self.app.update_preferences(user, {"theme": "classic"})
        for condition in ("Watch", "Replay"):
            self.assertEqual(self.app.preferences(user)["appearance_slots"][condition]["0"], {})
        saved = self.app.storage.get_preferences(user["id"])
        with self.assertRaises(ValueError):
            self.app.update_preferences(user, {"appearance_slots": {"Duel": {"0": {"face": None}}}})
        self.assertEqual(self.app.storage.get_preferences(user["id"]), saved)

    def test_personal_appearance_is_used_for_cpu_and_practice_without_overriding_ai_profiles(self):
        self.install_player_appearance_resources()
        user = self.users[0]
        self.app.update_preferences(user, {"appearance": {"face": "1010001", "mate": "1003001"},
            "appearance_slots": {"Duel": {"0": {"face": "1010002", "mate": "0"}, "1": {"face": "1010002"}}}})
        deck = {"name": "Construction", "main": list(range(1, 41)), "extra": [], "side": []}
        human = {**user, "name": user["username"], "deck": deck}
        with patch.object(self.app, "run_ai"):
            for mode, bot_face in (("ai", "1010003"), ("cpu", "1010001")):
                with self.subTest(mode=mode):
                    bot = {"id": mode + ":bot", "name": "Bot", "deck": deck, "ai": True, "controller": user["id"],
                           "profile": {"appearance": {"face": "1010003", "mate": "1003001"}}, **({"cpu": True} if mode == "cpu" else {})}
                    did = self.app.create_duel([human, bot], mode)
                    state = self.app.state(did, user["id"])
                    self.assertEqual(state["players"][0]["appearance"]["face"]["id"], "1010002")
                    self.assertNotIn("mate", state["players"][0]["appearance"])
                    self.assertEqual(state["players"][1]["appearance"]["face"]["id"], bot_face)
                    self.assertEqual(state["players"][1]["appearance"]["mate"]["id"], "1003001")
                    self.app.engine.surrender(did, user["id"])
                    self.app.state(did, user["id"])
            for academy, puzzle_id in ((False, "puzzle-sample1"), (True, "starter")):
                with self.subTest(academy=academy):
                    did = self.app.create_puzzle(user, puzzle_id, academy=academy)
                    public = self.app.duel_meta[did]["appearances"][user["id"]]
                    self.assertEqual(public["face"]["id"], "1010002")
                    self.assertNotIn("mate", public)
                    self.app.engine.surrender(did, user["id"])
                    self.app.state(did, user["id"])

    def test_http_typed_preferences_card_style_dynamic_art_and_media_ranges(self):
        from io import BytesIO
        from PIL import Image
        from services.game.client_settings import SettingsResources
        folder = self.root / "Video/Art"; folder.mkdir(parents=True)
        (folder / "1.mp4").write_bytes(b"0123456789")
        self.app.settings_resources = SettingsResources(self.app.config, self.app.catalog, self.app.appearance_catalog)
        server = WebServer(("127.0.0.1", 0), self.app)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        base = f"http://127.0.0.1:{server.server_address[1]}"
        token = self.app.storage.create_session(self.users[0]["id"])
        def request(path, method="GET", body=None, headers=None):
            req = Request(base + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                          headers={"Content-Type": "application/json", "Cookie": "ygo_session=" + token, **(headers or {})})
            try:
                with urlopen(req, timeout=60) as response: return response.status, response.read(), response.headers
            except HTTPError as error: return error.code, error.read(), error.headers
        try:
            code, data, _ = request("/api/settings/resources"); self.assertEqual(code, 200)
            self.assertEqual(json.loads(data)["dynamic_cards"], [1])
            code, data, _ = request("/api/preferences", "PUT", {"client_settings": {"DuelVoice": True, "FPS": 120}, "player_names": {"Replay": {"0": "Replay viewer"}}})
            self.assertEqual(code, 200); self.assertTrue(json.loads(data)["client_settings"]["DuelVoice"])
            self.assertEqual(request("/api/preferences", "PUT", {"client_settings": {"sk": "not-accepted"}})[0], 400)
            self.assertEqual(request("/api/cards/1?locale=zh-CN")[0], 200)
            self.assertEqual(json.loads(request("/api/cards/1")[1])["dynamic_image"], "/card-video/1")
            self.assertEqual(request("/api/cards/1?locale=uninstalled")[0], 400)
            code, image, headers = request("/card-image/1?style=RUSH_DUEL&locale=zh-CN")
            self.assertEqual(code, 200)
            with Image.open(BytesIO(image)) as face:
                self.assertEqual(face.size, (704, 1024))
                self.assertEqual(headers["Content-Type"], {"PNG":"image/png", "WEBP":"image/webp"}[face.format])
            code, thumbnail, headers = request("/card-image/1?style=RUSH_DUEL&locale=zh-CN&width=352")
            self.assertEqual(code, 200)
            with Image.open(BytesIO(thumbnail)) as face:
                self.assertEqual(face.size, (352, 512))
                self.assertEqual(headers["Content-Type"], {"PNG":"image/png", "WEBP":"image/webp"}[face.format])
            self.assertLess(len(thumbnail), len(image))
            self.assertEqual(request("/card-image/1?width=999")[0], 400)
            self.assertEqual(request("/card-image/1?width=not-a-number")[0], 400)
            code, video, headers = request("/card-video/1", headers={"Range": "bytes=3-7"})
            self.assertEqual((code, video), (206, b"34567")); self.assertEqual(headers["Content-Range"], "bytes 3-7/10")
            self.assertIn("media-src 'self' blob:", headers["Content-Security-Policy"])
            self.assertEqual(request("/card-video/2")[0], 404)
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=10)

    def test_native_field_music_metadata_and_all_http_ranges(self):
        import wave
        from services.game.client_settings import SettingsResources
        from services.game.card_images import STATIC
        music = SettingsResources.music_resources()
        self.assertEqual(len(music['tracks']), 9)
        self.assertEqual([music['fields'][key]['mat_id'] for key in ('1090001', '1090002', '1090003', '1090004')], [2, 3, 1, 4])
        self.assertEqual(music['tracks']['BGM_DUEL_NORMAL_01']['loop_start'], 9.6)
        self.assertEqual(music['tracks']['BGM_DUEL_NORMAL_01']['loop_end'], 115.2)
        server = WebServer(('127.0.0.1', 0), self.app)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        base = f'http://127.0.0.1:{server.server_address[1]}'
        try:
            with urlopen(base + '/api/settings/resources', timeout=60) as response:
                public = json.load(response)['music']
            self.assertEqual(public, music)
            for track in music['tracks'].values():
                with self.subTest(track=track['name']):
                    path = STATIC / urlsplit(track['url']).path.lstrip('/')
                    with wave.open(str(path.with_suffix('.wav')), 'rb') as audio:
                        self.assertAlmostEqual(audio.getnframes() / audio.getframerate(), track['duration'], delta=.05)
                    self.assertEqual(path.suffix, '.ogg')
                    # Read Vorbis identification and Ogg granules without a
                    # decoder dependency; the final granule preserves seconds.
                    data = path.read_bytes()
                    offset = 0; rate = None; granule = 0
                    while offset < len(data):
                        self.assertEqual(data[offset:offset + 4], b'OggS')
                        segments = data[offset + 26]
                        body = offset + 27 + segments
                        count = sum(data[offset + 27:body])
                        if data[body:body + 7] == b'\x01vorbis':
                            rate = int.from_bytes(data[body + 12:body + 16], 'little')
                        page_granule = int.from_bytes(data[offset + 6:offset + 14], 'little')
                        if page_granule != 2 ** 64 - 1:
                            granule = page_granule
                        offset = body + count
                    self.assertIsNotNone(rate)
                    self.assertAlmostEqual(granule / rate, track['duration'], delta=.05)
                    self.assertLess(path.stat().st_size, path.with_suffix('.wav').stat().st_size / 10)
                    self.assertLess(track['loop_start'], track['loop_end'])
                    self.assertLessEqual(track['loop_end'], track['duration'])
                    length = path.stat().st_size
                    with urlopen(Request(base + track['url'], method='HEAD'), timeout=60) as response:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(int(response.headers['Content-Length']), length)
                        self.assertIn('ogg', response.headers['Content-Type'])
                        self.assertIn('immutable', response.headers['Cache-Control'])
                    for start, end in ((0, 43), (length - 16, length - 1)):
                        request = Request(base + track['url'], headers={'Range': f'bytes={start}-{end}'})
                        with urlopen(request, timeout=60) as response:
                            self.assertEqual(response.status, 206)
                            self.assertEqual(response.headers['Content-Range'], f'bytes {start}-{end}/{length}')
                            with path.open('rb') as source:
                                source.seek(start)
                                self.assertEqual(response.read(), source.read(end - start + 1))
        finally:
            server.shutdown(); server.server_close(); thread.join(timeout=10)

    def test_music_prefers_compact_copy_and_falls_back_when_not_installed(self):
        from services.game.client_settings import SettingsResources
        from services.game.public_resources import content_sha
        folder = self.root / 'assets/mac-field-bgm'
        folder.mkdir(parents=True)
        native = folder / 'test.wav'; native.write_bytes(b'native audio')
        compressed = folder / 'test.ogg'
        (self.root / 'assets/mac-field-bgm.manifest.json').write_text(json.dumps({
            'tracks': {'track': {'name': 'track', 'url': '/assets/mac-field-bgm/test.wav',
                                 'duration': 120, 'loop_start': 9.6, 'loop_end': 115.2}}}))
        with patch('services.game.client_settings.WEB_CLIENT', self.root):
            original = SettingsResources.music_resources()['tracks']['track']
            self.assertEqual(original['url'], '/assets/mac-field-bgm/test.wav?v=' + content_sha(native))
            compressed.write_bytes(b'OggScompact audio')
            compact = SettingsResources.music_resources()['tracks']['track']
            self.assertEqual(compact['url'], '/assets/mac-field-bgm/test.ogg?v=' + content_sha(compressed))
            self.assertEqual((compact['duration'], compact['loop_start'], compact['loop_end']), (120, 9.6, 115.2))
            compressed.unlink()
            self.assertEqual(SettingsResources.music_resources()['tracks']['track'], original)


if __name__ == "__main__": unittest.main()
