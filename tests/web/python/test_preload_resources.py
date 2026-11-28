"""Public batches preserve response bytes, resumability and resource boundaries."""
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from services.game.preload_resources import (PACK_MAGIC, PACK_MAX_COUNT, PreloadResources,
                                             common_card_codes, parse_card_codes)
from services.game.public_resources import versioned_stylesheet
from services.game.validation import ApiError


def unpack(path):
    with gzip.open(path, "rb") as source:
        raw = source.read()
    stream = io.BytesIO(raw)
    assert stream.readline() == PACK_MAGIC
    entries = []
    while True:
        header = json.loads(stream.readline())
        if header.get("done"):
            assert header["count"] == len(entries)
            assert stream.read() == b""
            return entries, raw
        payload = stream.read(header["size"])
        assert len(payload) == header["size"]
        assert stream.read(1) == b"\n"
        assert hashlib.sha256(payload).hexdigest() == header["sha256"]
        entries.append((header, payload))


class Catalog:
    def card(self, code):
        return {"code": code, "name": f"card {code}"} if code in range(1, 80) else None
    def decks(self):
        return [{"main": [1, 2, 1], "extra": [3], "side": [4], "cover": 1}]
    starter_decks = decks
    def recommendations(self):
        return [{"main": [5], "extra": [], "side": [], "cover": 5}]
    def cpu_opponents(self):
        return [{"deck": {"main": [6, 7], "extra": [8], "side": []}, "cover": 6}, {"custom": True, "cover": 1}]
    def puzzles(self):
        return [{"starter_hand": [9], "board": [{"code": 10}]}]


class PreloadResourceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.web = self.root / "web"
        self.assets = self.web / "assets"
        self.assets.mkdir(parents=True)
        self.content = self.root / "fallback"
        self.content.mkdir()
        self.client = self.root / "client"
        art = self.client / "Picture/Art"
        art.mkdir(parents=True)
        (art / "1.jpg").write_bytes(b"artwork-source")
        self.data = self.root / "data"
        self.data.mkdir()
        self.write("index.html", '<link rel="stylesheet" href="/style.css"><img src="/assets/brand.webp">')
        self.write("style.css", '.x{background:url("/assets/picture.png")}')
        self.write("app.js", 'const image="/assets/brand.webp";const back="/assets/mac-appearance/sleeve/1070001.png";')
        for name, value in {"brand.webp": b"brand", "picture.png": b"image\x00\nimage",
                            "client-locale-zh-CN.json": b'{"translations":{}}',
                            "mac-duel-test.ogg": b"short-audio", "old.wav": b"large-original",
                            "ui-font-subsets/body-ui-1234567890abcdef.woff2": b"ui-font",
                            "ui-font-subsets/body-01-1234567890abcdef.woff2": b"rare-font",
                            "mac-duel-effects/effect.png": b"common-effect",
                            "mac-field-bgm/bgm_duel_normal_01.ogg": b"compressed-music",
                            "mac-field-bgm/bgm_duel_normal_01.wav": b"original-music",
                            "mac-appearance/sleeve/1070001.png": b"default-sleeve",
                            "mac-appearance/sleeve/1070999.png": b"unselected-large-sleeve"}.items():
            path = self.assets / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(value)
        self.write("style.css", (self.web / "style.css").read_text() +
                   '@font-face{src:url("/assets/ui-font-subsets/body-ui-1234567890abcdef.woff2")}' +
                   '@font-face{src:url("/assets/ui-font-subsets/body-01-1234567890abcdef.woff2")}')
        self.catalog = Catalog()
        self.image_calls = []
        def renderer(locale):
            def image(code, style="OCG_TCG", width=704):
                self.image_calls.append((code, locale, style, width))
                path = self.data / f"{code}-{locale}-{style}-{width}.webp"
                path.write_bytes(f"card-{code}-{locale}-{style}-{width}".encode() + b"\n\x00")
                return path
            def cache_identity(code, style="OCG_TCG", width=352):
                artwork = self.client / "Picture/Art" / (str(code) + ".jpg")
                source = artwork.read_bytes() if artwork.is_file() else b""
                return hashlib.sha256(f"card-{code}-{locale}-{style}-{width}".encode() + source).hexdigest()
            return SimpleNamespace(image=image, cache_identity=cache_identity)
        def art_thumbnail(source, code):
            path = self.data / (str(code) + "-art.webp")
            path.write_bytes(b"small-art")
            return path
        class PrivateStorage:
            def __getattribute__(self, name):
                raise AssertionError("Public resource preloading must not read players")
        self.app = SimpleNamespace(config={"locale": "zh-CN", "client_dir": str(self.client), "data_dir": str(self.data)},
            catalog=self.catalog, card_catalog_for=lambda locale: self.catalog,
            localized_images={"zh-CN": renderer("zh-CN"), "en-US": renderer("en-US")},
            card_images=SimpleNamespace(art_thumbnail=art_thumbnail,
                                        art_cache_identity=lambda source: hashlib.sha256(source.read_bytes()).hexdigest()),
            storage=PrivateStorage())
        self.service = PreloadResources(self.app, static_root=self.web, content_root=self.content)
        self.current_revision = "a" * 64
        self.service.revision = lambda: self.current_revision

    def write(self, name, value):
        (self.web / name).write_text(value)

    def test_common_cards_deduplicate_all_installed_public_deck_sources(self):
        self.assertEqual(common_card_codes(self.catalog), list(range(1, 11)))
        manifest = self.service.common_manifest()
        self.assertEqual(manifest["common_cards"], 10)
        cards = [entry for entry in manifest["resources"] if entry["kind"] == "card"]
        self.assertEqual(len(cards), 10)
        self.assertEqual(sum("width=352" in entry["url"] for entry in cards), 10)
        self.assertFalse(manifest["bytes_exact"])
        self.assertEqual(self.image_calls, [], "Listing common cards must not block on rendering every face")

    def test_truthy_unknown_catalog_fallback_does_not_block_common_preparation(self):
        class UnknownCatalog(Catalog):
            def card(self, code):
                return super().card(code) or {"code": 0, "name": "Unknown card"}
            def decks(self):
                return super().decks() + [{"main": [999], "extra": [], "side": [], "cover": 999}]
        catalog = UnknownCatalog()
        self.app.catalog = catalog
        self.app.card_catalog_for = lambda locale: catalog
        self.assertEqual(common_card_codes(catalog), list(range(1, 11)))
        manifest = self.service.common_manifest()
        self.assertEqual(manifest["common_cards"], 10)
        self.assertFalse(any("/999?" in resource["url"] for resource in manifest["resources"]))
        with self.assertRaises(ApiError) as error:
            self.service.cards_manifest([999])
        self.assertEqual(error.exception.status, 404)

    def test_manifest_rechecks_inplace_common_art_without_rerendering_the_inventory(self):
        original = self.service.common_manifest()
        artwork = self.client / "Picture/Art/1.jpg"
        stamp = artwork.stat()
        directory_stamp = artwork.parent.stat()
        artwork.write_bytes(b"replaced-artwork-source")
        os.utime(artwork, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertEqual(artwork.stat().st_mtime_ns, stamp.st_mtime_ns)
        self.assertEqual(artwork.parent.stat().st_mtime_ns, directory_stamp.st_mtime_ns)
        fresh = self.service.common_manifest()
        self.assertEqual(original["revision"], fresh["revision"], "Directory-only revision can remain unchanged")
        before = {resource["url"].split("?")[0]: resource for resource in original["resources"]}
        after = {resource["url"].split("?")[0]: resource for resource in fresh["resources"]}
        for route in ("/card-image/1", "/card-art/1"):
            self.assertNotEqual(before[route]["cache_id"], after[route]["cache_id"])
            self.assertNotEqual(before[route]["pack_id"], after[route]["pack_id"])
        self.assertEqual(before["/card-image/2"]["cache_id"], after["/card-image/2"]["cache_id"])
        self.assertEqual(self.image_calls, [], "A new inventory hashes inputs rather than rendering every card")
        with patch.object(self.service, "static_resources", side_effect=AssertionError("Unchanged plan was rebuilt")):
            self.assertIs(self.service.common_manifest(), fresh)

    def test_pack_reads_validate_only_their_own_batch_not_every_common_card(self):
        manifest = self.service.common_manifest()
        with patch.object(self.service, "_input_stamp", side_effect=AssertionError("Pack rescanned the complete inventory")):
            for descriptor in manifest["packs"]:
                path = self.service.pack(descriptor["id"], manifest["revision"])
                self.assertTrue(path.is_file())

    def test_curated_assets_include_pages_ui_fonts_compressed_music_and_default_scene_only(self):
        manifest = self.service.common_manifest()
        urls = [entry["url"].split("?")[0] for entry in manifest["resources"]]
        for route in ("/style.css", "/assets/brand.webp", "/assets/picture.png", "/assets/mac-duel-effects/effect.png",
                      "/assets/mac-field-bgm/bgm_duel_normal_01.ogg", "/assets/mac-duel-test.ogg",
                      "/assets/ui-font-subsets/body-ui-1234567890abcdef.woff2",
                      "/assets/mac-appearance/sleeve/1070001.png", "/card-art/1"):
            self.assertIn(route, urls)
        for route in ("/assets/old.wav", "/assets/mac-field-bgm/bgm_duel_normal_01.wav",
                      "/assets/ui-font-subsets/body-01-1234567890abcdef.woff2",
                      "/assets/mac-appearance/sleeve/1070999.png"):
            self.assertNotIn(route, urls)

    def test_common_video_frame_masks_link_icons_and_rush_frames_have_versioned_cache_identities(self):
        expected = ("mac-card-templates/cardFrameMonsterOF.png", "mac-card-templates/link3.png",
                    "mac-rush-templates/rd_Frame_Effect.png")
        for name in (*expected, "mac-card-templates/unrelated-large.png", "mac-rush-templates/unrelated-large.png"):
            path = self.assets / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(name.encode())
        manifest = self.service.common_manifest()
        resources = {entry["url"].split("?")[0]: entry for entry in manifest["resources"]}
        for name in expected:
            entry = resources["/assets/" + name]
            digest = hashlib.sha256((self.assets / name).read_bytes()).hexdigest()
            self.assertEqual(entry["url"], "/assets/" + name + "?v=" + digest)
            self.assertEqual(entry["cache_id"], digest)
            self.assertEqual(entry["decode"], "image")
        self.assertNotIn("/assets/mac-card-templates/unrelated-large.png", resources)
        self.assertNotIn("/assets/mac-rush-templates/unrelated-large.png", resources)
        first = resources["/assets/mac-card-templates/cardFrameMonsterOF.png"]
        (self.assets / "mac-card-templates/cardFrameMonsterOF.png").write_bytes(b"replaced-video-frame-mask")
        fresh = {entry["url"].split("?")[0]: entry for entry in self.service.common_manifest()["resources"]}
        self.assertNotEqual(first["cache_id"], fresh["/assets/mac-card-templates/cardFrameMonsterOF.png"]["cache_id"])

    def test_native_effect_textures_are_ready_but_unreferenced_original_pages_and_js_are_not_duplicated(self):
        (self.assets / "page.png").write_bytes(b"original-page")
        (self.assets / "page.webp").write_bytes(b"optimized-page")
        effects = self.assets / "mac-duel-effects"
        (effects / "summon-huge.png").write_bytes(b"large-special-summon")
        (effects / "hit-huge.png").write_bytes(b"large-hit")
        (effects / "chain-resolve-data.js").write_bytes(b"already-loaded-module")
        resources = self.service.static_resources("zh-CN")
        routes = {entry.url.split("?")[0] for entry in resources}
        self.assertIn("/assets/page.webp", routes)
        self.assertNotIn("/assets/page.png", routes)
        for route in ("/assets/mac-duel-effects/summon-huge.png", "/assets/mac-duel-effects/hit-huge.png"):
            self.assertIn(route, routes)
        self.assertNotIn("/assets/mac-duel-effects/chain-resolve-data.js", routes)
        self.write("app.js", 'const stillUsed="/assets/page.png"')
        self.assertIn("/assets/page.png", {entry.url.split("?")[0] for entry in self.service.static_resources("zh-CN")})

    def presentation_fixture(self):
        cutins = self.assets / "mac-cutins"
        records = []
        for code in (1, 2):
            folder = cutins / str(code)
            folder.mkdir(parents=True)
            for name, payload in (("skeleton.json", b'{"skeleton":{}}'), ("skeleton.atlas", b"skeleton.png\n"),
                                  ("skeleton.png", b"native-summon-texture")):
                (folder / name).write_bytes(payload)
            records.append({"code": code, "native_aliases": [17] if code == 1 else [],
                            "json": f"assets/mac-cutins/{code}/skeleton.json",
                            "atlas": f"assets/mac-cutins/{code}/skeleton.atlas",
                            "textures": [{"path": f"assets/mac-cutins/{code}/skeleton.png"}]})
        common = cutins / "common"
        common.mkdir()
        (common / "attribute.png").write_bytes(b"shared-native-summon-attribute")
        (common / "runtime.js").write_bytes(b"already-imported-runtime")
        (cutins / "manifest.json").write_text(json.dumps({"items": records}))
        unknown = cutins / "unregistered"
        unknown.mkdir()
        (unknown / "huge.png").write_bytes(b"uninstalled-large-native-cutin")
        mate = self.assets / "mac-appearance/mate/models/999"
        mate.mkdir(parents=True)
        (mate / "huge.png").write_bytes(b"unselected-large-mate-texture")
        videos = self.client / "Video/Art"
        videos.mkdir(parents=True)
        (videos / "1.mp4").write_bytes(b"registered-card-animation")
        outside = self.root / "private-video.mp4"
        outside.write_bytes(b"must-never-preload-private-video")
        mapping = {"/card-video/1": videos / "1.mp4", "/card-video/2": outside}
        self.app.settings_resources = SimpleNamespace(videos={1: "/card-video/1", 2: "/card-video/2", 3: "/card-video/3"},
                                                       asset=lambda route: mapping.get(route))

    def test_common_preloads_registered_cutins_atlases_and_safe_installed_card_videos(self):
        self.presentation_fixture()
        manifest = self.service.common_manifest()
        routes = {entry["url"].split("?")[0]: entry for entry in manifest["resources"]}
        for route in ("/card-video/1", "/assets/mac-cutins/manifest.json", "/assets/mac-cutins/common/attribute.png",
                      "/assets/mac-cutins/1/skeleton.json", "/assets/mac-cutins/1/skeleton.atlas",
                      "/assets/mac-cutins/1/skeleton.png", "/assets/mac-cutins/2/skeleton.png"):
            self.assertIn(route, routes)
            self.assertRegex(routes[route]["cache_id"], r"^[a-f0-9]{64}$")
        for route in ("/card-video/2", "/card-video/3", "/assets/mac-cutins/unregistered/huge.png",
                      "/assets/mac-appearance/mate/models/999/huge.png", "/assets/mac-cutins/common/runtime.js"):
            self.assertNotIn(route, routes)
        video = routes["/card-video/1"]
        path = self.service.pack(video["pack_id"], manifest["revision"])
        entries, _ = unpack(path)
        self.assertTrue(any(header["type"] == "video/mp4" and body == b"registered-card-animation" for header, body in entries))

    def test_dynamic_card_batches_include_only_their_video_and_registered_alias_cutin_dependencies(self):
        self.presentation_fixture()
        manifest = self.service.cards_manifest([1, 17], width=352)
        routes = {entry["url"].split("?")[0] for entry in manifest["resources"]}
        self.assertIn("/card-video/1", routes)
        self.assertIn("/assets/mac-cutins/1/skeleton.atlas", routes)
        self.assertNotIn("/assets/mac-cutins/2/skeleton.png", routes)
        for pack in manifest["packs"]:
            query = parse_qs(urlsplit(pack["url"]).query)
            self.assertEqual(query["codes"], ["1,17"])
            path = self.service.pack(pack["id"], manifest["revision"], kind="cards", codes=[1, 17], width=352)
            entries, _ = unpack(path)
            self.assertEqual([header["url"] for header, _ in entries], pack["resource_urls"])

    def test_pack_keeps_binary_frames_stylesheet_response_bytes_hashes_and_reuses_disk_cache(self):
        manifest = self.service.common_manifest()
        for descriptor in manifest["packs"]:
            path = self.service.pack(descriptor["id"], manifest["revision"])
            entries, raw = unpack(path)
            self.assertEqual([entry[0]["url"] for entry in entries], descriptor["resource_urls"])
            self.assertEqual(len(entries), descriptor["count"])
            self.assertIn(hashlib.sha256(raw).hexdigest(), path.name)
            calls = list(self.image_calls)
            stamp = path.stat().st_mtime_ns
            self.assertEqual(self.service.pack(descriptor["id"], manifest["revision"]), path)
            self.assertEqual(path.stat().st_mtime_ns, stamp)
            self.assertEqual(self.image_calls, calls)
            for header, payload in entries:
                if header["url"].startswith("/style.css?"):
                    expected = versioned_stylesheet(self.web / "style.css", static_root=self.web, content_root=self.content)
                    self.assertEqual(payload, expected)
                if header["url"].startswith("/card-image/"):
                    self.assertEqual(header["type"], "image/webp")
        self.assertEqual(list(self.data.rglob("*.tmp")), [])

    def test_dynamic_card_packs_are_bounded_and_reconstruct_without_private_path_input(self):
        manifest = self.service.cards_manifest(list(range(1, 70)), locale="en-US", style="RUSH_DUEL", width=352)
        self.assertEqual(manifest["count"], 69)
        for descriptor in manifest["packs"]:
            self.assertLessEqual(descriptor["count"], PACK_MAX_COUNT)
            codes = [int(url.split("/")[2].split("?")[0]) for url in descriptor["resource_urls"]]
            path = self.service.pack(descriptor["id"], manifest["revision"], kind="cards", locale="en-US",
                                     style="RUSH_DUEL", codes=codes, width=352)
            entries, _ = unpack(path)
            self.assertEqual(len(entries), descriptor["count"])
            self.assertTrue(all(b"en-US-RUSH_DUEL-352" in body for _, body in entries))

    def test_ui_release_changes_resource_urls_without_invalidating_card_cache_identities(self):
        old = self.service.common_manifest()
        self.current_revision = "b" * 64
        fresh = self.service.common_manifest()
        before = {entry["url"].split("?")[0]: entry for entry in old["resources"] if entry["kind"] in {"card", "art"}}
        after = {entry["url"].split("?")[0]: entry for entry in fresh["resources"] if entry["kind"] in {"card", "art"}}
        for route, old_entry in before.items():
            self.assertNotEqual(old_entry["url"], after[route]["url"])
            self.assertEqual(old_entry["cache_id"], after[route]["cache_id"])

    def test_old_revision_and_changes_during_pack_creation_cannot_publish_stale_bytes(self):
        manifest = self.service.common_manifest()
        self.current_revision = "b" * 64
        with self.assertRaises(ApiError) as error:
            self.service.pack(manifest["packs"][0]["id"], manifest["revision"])
        self.assertEqual(error.exception.status, 409)
        self.current_revision = manifest["revision"]
        (self.assets / "picture.png").write_bytes(b"changed-after-inventory")
        with self.assertRaises(ApiError) as error:
            self.service.pack(manifest["packs"][0]["id"], manifest["revision"])
        self.assertEqual(error.exception.status, 409)
        self.assertEqual(list(self.data.rglob("*.tmp")), [])
        self.assertEqual(list(self.data.rglob("*.pack.gz")), [])

    def test_invalid_codes_variants_pack_ids_and_asset_escape_are_rejected(self):
        for text in ("", "../secret", "1,abc", "0", "2147483648", ",".join(["1"] * 129)):
            with self.subTest(text=text), self.assertRaises(ApiError):
                parse_card_codes(text)
        self.assertEqual(parse_card_codes("3,1,3,2"), [1, 2, 3])
        for options in ({"style": "wrong"}, {"locale": "../../private"}, {"width": 1024}):
            with self.subTest(options=options), self.assertRaises(ApiError):
                self.service.cards_manifest([1], **options)
        with self.assertRaises(ApiError):
            self.service.cards_manifest([999])
        with self.assertRaises(ApiError):
            self.service.pack("../../secret", self.current_revision)
        secret = self.root / "secret.png"
        secret.write_bytes(b"private")
        (self.assets / "linked.png").symlink_to(secret)
        self.assertIsNone(self.service._asset("/assets/../../secret.png"))
        self.assertIsNone(self.service._asset("/assets/linked.png"))


if __name__ == "__main__":
    unittest.main()
