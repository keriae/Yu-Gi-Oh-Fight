"""Public content identities follow files and catalogs without reading players."""
import hashlib
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from services.game.public_resources import (build_public_cache_manifest, content_sha,
                                           versioned_document, versioned_stylesheet)


class PublicResourceVersionsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "web"
        self.assets = self.root / "assets"
        self.assets.mkdir(parents=True)
        self.fallback = Path(self.temp.name) / "fallback"
        self.fallback.mkdir()
        self.font = self.assets / "font.woff2"
        self.font.write_bytes(b"font-before")
        (self.assets / "brand.png").write_bytes(b"brand-image")
        self.css = self.root / "style.css"
        self.css.write_text('@font-face{src:url("/assets/font.woff2")} .icon{background:url(/assets/brand.png#part)}')
        self.html = self.root / "index.html"
        self.html.write_text('<link href="/style.css"><script src="/app.js"></script><img src="/assets/brand.png?rv=old&amp;size=small">')

    def tearDown(self):
        self.temp.cleanup()

    def test_stylesheets_version_real_local_bytes_and_preserve_non_resource_urls(self):
        self.css.write_text(self.css.read_text() + '.other{a:url("data:image/svg+xml,a");b:url("https://else.invalid/font");c:url("/api/preferences/background");d:url("/assets/missing.png")}')
        source = self.css.read_bytes()
        rendered = versioned_stylesheet(self.css, static_root=self.root, content_root=self.fallback)
        self.assertIn(b'/assets/font.woff2?v=' + content_sha(self.font).encode(), rendered)
        self.assertIn(('/assets/brand.png?v=' + content_sha(self.assets / "brand.png") + '#part').encode(), rendered)
        for value in (b'data:image/svg+xml,a', b'https://else.invalid/font',
                      b'/api/preferences/background', b'/assets/missing.png'):
            self.assertIn(value, rendered)
        self.assertEqual(self.css.read_bytes(), source)

    def test_replacing_font_bytes_changes_css_even_with_unchanged_source_and_mtime(self):
        stamp = self.font.stat()
        before = versioned_stylesheet(self.css, static_root=self.root, content_root=self.fallback)
        source_stamp = self.css.stat().st_mtime_ns
        self.font.write_bytes(b"font-after!")
        os.utime(self.font, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        after = versioned_stylesheet(self.css, static_root=self.root, content_root=self.fallback)
        self.assertNotEqual(before, after)
        self.assertEqual(self.css.stat().st_mtime_ns, source_stamp)

    def test_same_timestamp_tick_cannot_reuse_an_old_content_version(self):
        stamp = self.font.stat()
        with patch.object(Path, "stat", return_value=stamp):
            before = content_sha(self.font)
            self.font.write_bytes(b"font-after!")
            after = content_sha(self.font)
        self.assertNotEqual(before, after)
        self.assertEqual(after, hashlib.sha256(b"font-after!").hexdigest())

    def test_documents_version_startup_media_without_adding_inline_scripts(self):
        rendered = versioned_document(self.html, static_root=self.root, content_root=self.fallback).decode()
        self.assertIn('src="/app.js"', rendered)
        self.assertIn('href="/style.css"', rendered)
        self.assertIn('/assets/brand.png?size=small&amp;v=' + content_sha(self.assets / "brand.png"), rendered)
        self.assertNotIn('rv=old', rendered)
        self.assertEqual(rendered.count('<script'), 1)

    def test_css_cannot_hash_files_outside_public_asset_roots(self):
        secret = Path(self.temp.name) / "private.txt"
        secret.write_text("private-test-only")
        self.css.write_text('.bad{a:url("/assets/../../private.txt");b:url("/assets/linked.txt")}')
        (self.assets / "linked.txt").symlink_to(secret)
        rendered = versioned_stylesheet(self.css, static_root=self.root, content_root=self.fallback)
        self.assertNotIn(b'?v=', rendered)
        self.assertNotIn(b'private-test-only', rendered)

    def app(self):
        client = Path(self.temp.name) / "client"
        client.mkdir(exist_ok=True)
        class Public:
            value = {"items": []}
            def public(self): return self.value
        class Catalog:
            def starter_decks(self): return [{"id": "public-deck"}]
            def recommendations(self): return []
            def puzzles(self): return [{"id": "public-puzzle"}]
        class PrivateStorage:
            def __getattribute__(self, name):
                raise AssertionError("Cache manifest must never read player storage")
        return SimpleNamespace(config={"client_dir": str(client), "database": {"password": "private-test-secret"}},
            catalog=Catalog(), appearance_catalog=Public(), settings_resources=Public(), storage=PrivateStorage())

    def test_manifest_uses_actual_api_response_hashes_and_ignores_private_files(self):
        (self.assets / "credentials.json").write_text('{"secret":"private-test-secret"}')
        app = self.app()
        result = build_public_cache_manifest(app, static_root=self.root)
        self.assertRegex(result["revision"], r"^[a-f0-9]{64}$")
        self.assertEqual(result["assets"]["/assets/font.woff2"], content_sha(self.font))
        self.assertNotIn('/assets/credentials.json', result["assets"])
        academy = {"items": app.catalog.starter_decks(), "recommendations": []}
        expected = hashlib.sha256(json.dumps(academy, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        self.assertEqual(result["api_versions"]["/api/academy"], expected)
        self.assertNotIn('private-test-secret', json.dumps(result))
        app.config["database"]["password"] = "another-private-value"
        self.assertEqual(result, build_public_cache_manifest(app, static_root=self.root))

    def test_public_catalog_and_asset_changes_invalidate_manifest_revision(self):
        app = self.app()
        before = build_public_cache_manifest(app, static_root=self.root)
        app.appearance_catalog.value = {"items": [{"id": "new-public-resource"}]}
        changed = build_public_cache_manifest(app, static_root=self.root)
        self.assertNotEqual(before["revision"], changed["revision"])
        self.assertNotEqual(before["api_versions"]["/api/appearance"], changed["api_versions"]["/api/appearance"])
        self.font.write_bytes(b"changed-font")
        after = build_public_cache_manifest(app, static_root=self.root)
        self.assertNotEqual(changed["revision"], after["revision"])
        self.assertNotEqual(changed["assets"]["/assets/font.woff2"], after["assets"]["/assets/font.woff2"])

    def test_manifest_prefers_fresh_public_digest_without_copying_or_reading_player_storage(self):
        class DigestPublic:
            value = {"items": [{"id": "public-appearance"}]}
            calls = 0
            def public(self):
                raise AssertionError("Digest-capable catalogs must not be copied for hashing")
            def public_digest(self):
                self.calls += 1
                return hashlib.sha256(json.dumps(self.value, ensure_ascii=False,
                    separators=(",", ":")).encode()).hexdigest()
        app = self.app()
        app.appearance_catalog = appearance = DigestPublic()
        before = build_public_cache_manifest(app, static_root=self.root)
        self.assertEqual(before["api_versions"]["/api/appearance"], appearance.public_digest())
        appearance.value["items"][0]["name"] = "updated public appearance"
        changed = build_public_cache_manifest(app, static_root=self.root)
        self.assertNotEqual(before["revision"], changed["revision"])
        self.assertNotEqual(before["api_versions"]["/api/appearance"], changed["api_versions"]["/api/appearance"])
        self.assertEqual(appearance.calls, 3)

    def test_compressed_music_tracks_have_verified_immutable_resource_addresses(self):
        music = self.assets / "mac-field-bgm"
        music.mkdir()
        compressed = music / "bgm_duel_normal_01.ogg"
        compressed.write_bytes(b"compressed-music")
        (music / "bgm_duel_normal_01.wav").write_bytes(b"large-source")
        app = self.app()
        result = build_public_cache_manifest(app, static_root=self.root)
        self.assertEqual(result["assets"]["/assets/mac-field-bgm/bgm_duel_normal_01.ogg"], content_sha(compressed))
        self.assertNotIn("/assets/mac-field-bgm/bgm_duel_normal_01.wav", result["assets"])
        compressed.write_bytes(b"updated-music")
        self.assertNotEqual(result["revision"], build_public_cache_manifest(app, static_root=self.root)["revision"])

    def test_fallback_media_versions_match_the_served_resource_and_static_precedence(self):
        (self.fallback / "fallback.png").write_bytes(b"fallback-image")
        (self.fallback / "brand.png").write_bytes(b"shadowed-fallback")
        (self.fallback / "credentials.json").write_text('{"secret":"private-test-secret"}')
        with patch("services.game.public_resources.CONTENT", self.fallback.parent):
            self.fallback.rename(self.fallback.parent / "client-ui")
            try:
                result = build_public_cache_manifest(self.app(), static_root=self.root)
            finally:
                (self.fallback.parent / "client-ui").rename(self.fallback)
        self.assertEqual(result["assets"]["/assets/fallback.png"], content_sha(self.fallback / "fallback.png"))
        self.assertEqual(result["assets"]["/assets/brand.png"], content_sha(self.assets / "brand.png"))
        self.assertNotIn("/assets/credentials.json", result["assets"])


if __name__ == "__main__":
    unittest.main()
