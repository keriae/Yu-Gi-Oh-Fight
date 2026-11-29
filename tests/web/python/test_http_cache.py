"""Real HTTP validators save public transfers without caching player state."""
import hashlib
from io import BytesIO
import json
import os
import time
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request

from PIL import Image

from .helpers import Client, FakeCatalog
from . import test_server as fixture


class HTTPCacheTests(unittest.TestCase):
    register = fixture.ServerTests.register

    def setUp(self):
        fixture.ServerTests.setUp(self)
        self.static = Path(self.temp.name) / "http-static"
        (self.static / "assets").mkdir(parents=True)
        for name, data in {"index.html": b"<html>entry</html>", "app.js": b"old!",
                           "assets/font.woff2": b"font-data", "assets/texture.png": self.png,
                           "assets/movie.mp4": b"0123456789"}.items():
            path = self.static / name
            path.write_bytes(data)
            os.utime(path, (1_600_000_000, 1_600_000_000))
        self.static_patch = patch("services.game.server.STATIC", self.static)
        self.static_patch.start()
        self.anonymous = Client(self.base)

    def tearDown(self):
        self.static_patch.stop()
        fixture.ServerTests.tearDown(self)

    def fetch(self, path, *, client=None, method="GET", headers=None):
        client = client or self.anonymous
        request = Request(self.base + path, method=method, headers=headers or {})
        try:
            response = client.opener.open(request, timeout=10)
        except HTTPError as error:
            response = error
        with response:
            return response.code, response.read(), response.headers

    def test_static_files_and_fonts_revalidate_without_a_response_body(self):
        for path in ("/", "/app.js", "/assets/font.woff2", "/assets/texture.png"):
            with self.subTest(path=path):
                status, body, headers = self.fetch(path)
                self.assertEqual(status, 200)
                policy = "no-cache" if path in ("/", "/app.js") else "public, max-age=300, must-revalidate"
                self.assertEqual(headers["Cache-Control"], policy)
                self.assertTrue(headers["ETag"].startswith('W/"'))
                if path == "/":
                    self.assertIsNone(headers.get("Last-Modified"))
                else:
                    self.assertIn("Last-Modified", headers)
                for method in ("GET", "HEAD"):
                    status, cached, revalidated = self.fetch(path, method=method, headers={
                        "If-None-Match": headers["ETag"], "Accept-Encoding": "gzip"})
                    self.assertEqual((status, cached), (304, b""))
                    self.assertEqual(revalidated["ETag"], headers["ETag"])
                    self.assertEqual(revalidated["Vary"], "Accept-Encoding")
                    self.assertIsNone(revalidated.get("Content-Length"))
                status, head, head_headers = self.fetch(path, method="HEAD")
                self.assertEqual((status, head), (200, b""))
                self.assertEqual(head_headers["Content-Length"], str(len(body)))

    def test_entity_tags_take_precedence_over_last_modified_dates(self):
        _, _, headers = self.fetch("/app.js")
        self.assertEqual(self.fetch("/app.js", headers={"If-Modified-Since": headers["Last-Modified"]})[:2],
                         (304, b""))
        for value in ("not a date", "Thu, 01 Jan 1970 00:00:00 GMT"):
            self.assertEqual(self.fetch("/app.js", headers={"If-Modified-Since": value})[0], 200)
        self.assertEqual(self.fetch("/app.js", headers={"If-None-Match": '"different"',
                        "If-Modified-Since": headers["Last-Modified"]})[0], 200)
        # Nginx and clients may send a strong spelling or a list of validators.
        for value in ("*", '"unrelated", ' + headers["ETag"].removeprefix("W/")):
            self.assertEqual(self.fetch("/app.js", headers={"If-None-Match": value})[0], 304)

    def test_card_faces_and_art_use_the_same_conditional_cache_boundary(self):
        for folder in ("CardGenerated", "Art"):
            directory = Path(self.config["client_dir"]) / "Picture" / folder
            directory.mkdir(parents=True)
            (directory / "1.png").write_bytes(self.png)
        for route in ("/card-image/1", "/card-art/1"):
            status, body, headers = self.fetch(route)
            self.assertEqual((status, body), (200, self.png))
            self.assertEqual(headers["Cache-Control"], "public, max-age=300, must-revalidate")
            self.assertEqual(self.fetch(route, headers={"If-None-Match": headers["ETag"]})[:2],
                             (304, b""))

    def test_replaced_bytes_invalidate_even_when_size_and_mtime_are_preserved(self):
        path = self.static / "app.js"
        before = path.stat()
        _, _, headers = self.fetch("/app.js")
        path.write_bytes(b"new!")
        os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
        status, body, updated = self.fetch("/app.js", headers={"If-None-Match": headers["ETag"]})
        self.assertEqual((status, body), (200, b"new!"))
        self.assertNotEqual(updated["ETag"], headers["ETag"])

    def test_same_stat_replacement_does_not_return_304_or_validate_an_old_content_url(self):
        path = (self.static / "assets/font.woff2").resolve()
        frozen = path.stat()
        original_stat = Path.stat
        def stat(target, *args, **kwargs):
            return frozen if target == path else original_stat(target, *args, **kwargs)
        with patch.object(Path, "stat", new=stat), \
                patch("time.time_ns", return_value=frozen.st_ctime_ns + 100_000_000):
            _, old_bytes, headers = self.fetch("/assets/font.woff2")
            old_hash = hashlib.sha256(old_bytes).hexdigest()
            replacement = b"font-next"
            self.assertEqual(len(replacement), len(old_bytes))
            path.write_bytes(replacement)
            status, body, updated = self.fetch("/assets/font.woff2", headers={
                "If-None-Match": headers["ETag"], "If-Modified-Since": headers["Last-Modified"]})
            self.assertEqual((status, body), (200, replacement))
            self.assertNotEqual(updated["ETag"], headers["ETag"])
            self.assertEqual(self.fetch("/assets/font.woff2?v=" + old_hash)[2]["Cache-Control"],
                             "public, max-age=300, must-revalidate")
            new_hash = hashlib.sha256(replacement).hexdigest()
            self.assertEqual(self.fetch("/assets/font.woff2?v=" + new_hash)[2]["Cache-Control"],
                             "public, max-age=31536000, immutable")

    def test_only_verified_content_versions_are_immutable(self):
        digest = hashlib.sha256(self.png).hexdigest()
        for version in (digest, digest[:12]):
            _, body, headers = self.fetch("/assets/texture.png?v=" + version)
            self.assertEqual(body, self.png)
            self.assertEqual(headers["Cache-Control"], "public, max-age=31536000, immutable")
        for version in ("arbitrary-version", "0" * 64):
            self.assertEqual(self.fetch("/assets/texture.png?v=" + version)[2]["Cache-Control"], "public, max-age=300, must-revalidate")
        for suffix, expected in ((digest[:12], "public, max-age=31536000, immutable"),
                                 ("0" * 12, "public, max-age=300, must-revalidate")):
            name = f"texture-{suffix}.png"
            (self.static / "assets" / name).write_bytes(self.png)
            self.assertEqual(self.fetch("/assets/" + name)[2]["Cache-Control"], expected)
        # A stale exported URL must not give new bytes an immutable policy.
        (self.static / "assets/texture.png").write_bytes(self.png + b"updated")
        self.assertEqual(self.fetch("/assets/texture.png?v=" + digest)[2]["Cache-Control"], "public, max-age=300, must-revalidate")
        self.assertEqual(self.fetch("/assets/texture.png?rv=" + digest)[2]["Cache-Control"], "public, max-age=300, must-revalidate")

    def test_ranges_head_and_if_range_have_correct_fallbacks(self):
        _, whole, headers = self.fetch("/assets/movie.mp4")
        status, part, ranged = self.fetch("/assets/movie.mp4", headers={"Range": "bytes=2-5"})
        self.assertEqual((status, part), (206, b"2345"))
        self.assertEqual(ranged["Content-Range"], "bytes 2-5/10")
        self.assertEqual(ranged["ETag"], headers["ETag"])
        self.assertEqual(self.fetch("/assets/movie.mp4", headers={"Range": "bytes=-2"})[:2], (206, b"89"))
        self.assertEqual(self.fetch("/assets/movie.mp4", headers={"Range": "bytes=2-5",
                         "If-Range": headers["Last-Modified"]})[:2], (206, b"2345"))
        for validator in (headers["ETag"], headers["ETag"].removeprefix("W/"),
                          "Thu, 01 Jan 1970 00:00:00 GMT", "invalid", ""):
            self.assertEqual(self.fetch("/assets/movie.mp4", headers={"Range": "bytes=2-5",
                             "If-Range": validator})[:2], (200, whole))
        status, body, head = self.fetch("/assets/movie.mp4", method="HEAD", headers={"Range": "bytes=2-5"})
        self.assertEqual((status, body, head["Content-Length"]), (200, b"", "10"))
        self.assertEqual(self.fetch("/assets/movie.mp4", headers={"Range": "bytes=2-5",
                         "If-None-Match": headers["ETag"]})[:2], (304, b""))

    def test_invalid_range_errors_are_not_cacheable(self):
        for value in ("bytes=10-", "bytes=5-2", "bytes=-0", "bytes=0-1,3-4", "invalid"):
            status, body, headers = self.fetch("/assets/movie.mp4", headers={"Range": value})
            self.assertEqual(status, 416)
            self.assertIn("error", json.loads(body))
            self.assertEqual(headers["Content-Range"], "bytes */10")
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIsNone(headers.get("ETag"))

    def test_public_json_can_be_reused_across_accounts_with_conditional_requests(self):
        routes = ("/api/config", "/api/academy", "/api/puzzles", "/api/appearance",
                  "/api/settings/resources", "/api/banlist", "/api/catalog?q=one", "/api/cards/1")
        for path in routes:
            with self.subTest(path=path):
                status, body, headers = self.fetch(path)
                self.assertEqual(status, 200)
                self.assertEqual(headers["Cache-Control"], "public, no-cache" if path == "/api/config"
                                 else "public, max-age=60, must-revalidate")
                self.assertNotIn(b"NEVER_EXPOSE_TEST_KEY", body)
                for client, method in ((self.a, "GET"), (self.b, "HEAD")):
                    status, cached, cached_headers = self.fetch(path, client=client, method=method,
                        headers={"If-None-Match": headers["ETag"], "Accept-Encoding": "gzip"})
                    self.assertEqual((status, cached), (304, b""))
                    self.assertEqual(cached_headers["ETag"], headers["ETag"])
                    self.assertIsNone(cached_headers.get("Set-Cookie"))

    def test_language_and_catalog_updates_invalidate_json_validators(self):
        class LocalizedCatalog(FakeCatalog):
            def __init__(self, locale):
                self.locale = locale
            def card(self, code):
                return {**super().card(code), "name": self.locale}
        with patch.object(self.app, "card_catalog_for", side_effect=lambda locale: LocalizedCatalog(locale)):
            _, _, chinese = self.fetch("/api/cards/1?locale=zh-CN")
            status, body, english = self.fetch("/api/cards/1?locale=en-US",
                headers={"If-None-Match": chinese["ETag"]})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["name"], "en-US")
            self.assertNotEqual(chinese["ETag"], english["ETag"])
        _, _, before = self.fetch("/api/puzzles")
        with patch.object(self.app.catalog, "puzzles", return_value=[{"id": "new-puzzle"}]):
            status, body, after = self.fetch("/api/puzzles", headers={"If-None-Match": before["ETag"]})
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(body)["items"], [{"id": "new-puzzle"}])
            self.assertNotEqual(before["ETag"], after["ETag"])

    def test_public_json_versions_use_only_the_exact_response_content_hash(self):
        _, body, _ = self.fetch("/api/puzzles")
        digest = hashlib.sha256(body).hexdigest()
        for query, policy in (("v=" + digest, "public, max-age=31536000, immutable"),
                              ("rv=" + digest, "public, max-age=60, must-revalidate"),
                              ("v=" + "0" * 64, "public, max-age=60, must-revalidate"),
                              ("v=" + digest + "&v=" + digest, "public, max-age=60, must-revalidate")):
            status, value, headers = self.fetch("/api/puzzles?" + query)
            self.assertEqual((status, value), (200, body))
            self.assertEqual(headers["Cache-Control"], policy)
        for path in ("/api/config", "/api/cache-manifest", "/api/session"):
            _, payload, _ = self.fetch(path)
            status, _, headers = self.fetch(path + "?v=" + hashlib.sha256(payload).hexdigest())
            self.assertEqual(status, 200)
            self.assertEqual(headers["Cache-Control"], "no-store" if path == "/api/session" else "public, no-cache")

    def test_anonymous_manifest_versions_correspond_to_public_response_bytes(self):
        status, body, headers = self.fetch("/api/cache-manifest")
        self.assertEqual(status, 200)
        manifest = json.loads(body)
        self.assertRegex(manifest["revision"], r"^[a-f0-9]{64}$")
        self.assertEqual(headers["Cache-Control"], "public, no-cache")
        self.assertIsNone(headers.get("Set-Cookie"))
        self.assertNotIn(b"NEVER_EXPOSE_TEST_KEY", body)
        font = (self.static / "assets/font.woff2").read_bytes()
        self.assertEqual(manifest["assets"]["/assets/font.woff2"], hashlib.sha256(font).hexdigest())
        for route, version in manifest["api_versions"].items():
            _, payload, _ = self.fetch(route)
            self.assertEqual(version, hashlib.sha256(payload).hexdigest(), route)
            _, cached, cache_headers = self.fetch(route + "?v=" + version)
            self.assertEqual(cached, payload)
            self.assertEqual(cache_headers["Cache-Control"], "public, max-age=31536000, immutable")
        self.assertEqual(self.fetch("/api/cache-manifest", headers={"If-None-Match": headers["ETag"]})[:2], (304, b""))

    def test_rewritten_css_follows_font_bytes_and_preserves_head_and_ranges(self):
        path = self.static / "style.css"
        raw = b'@font-face{src:url("/assets/font.woff2")} .x{background:url("/assets/texture.png")}'
        path.write_bytes(raw)
        status, body, headers = self.fetch("/style.css")
        self.assertEqual(status, 200)
        self.assertIn(hashlib.sha256((self.static / "assets/font.woff2").read_bytes()).hexdigest().encode(), body)
        self.assertEqual(headers["ETag"], 'W/"' + hashlib.sha256(body).hexdigest() + '"')
        self.assertIsNone(headers.get("Last-Modified"))
        self.assertEqual(headers["Cache-Control"], "no-cache")
        status, head, head_headers = self.fetch("/style.css", method="HEAD")
        self.assertEqual((status, head, head_headers["Content-Length"]), (200, b"", str(len(body))))
        self.assertEqual(self.fetch("/style.css", headers={"Range": "bytes=0-20"})[:2], (206, body[:21]))
        digest = hashlib.sha256(body).hexdigest()
        self.assertEqual(self.fetch("/style.css?v=" + digest)[2]["Cache-Control"], "public, max-age=31536000, immutable")
        self.assertEqual(self.fetch("/style.css?v=" + hashlib.sha256(raw).hexdigest())[2]["Cache-Control"], "no-cache")
        font = self.static / "assets/font.woff2"
        before = font.stat()
        font.write_bytes(b"font-next")
        os.utime(font, ns=(before.st_atime_ns, before.st_mtime_ns))
        status, changed, updated = self.fetch("/style.css", headers={"If-None-Match": headers["ETag"],
                               "If-Modified-Since": "Thu, 01 Jan 2099 00:00:00 GMT"})
        self.assertEqual(status, 200)
        self.assertNotEqual(changed, body)
        self.assertNotEqual(updated["ETag"], headers["ETag"])

    def test_rewritten_html_tracks_brand_content_without_changing_source_or_csp(self):
        path = self.static / "index.html"
        raw = b'<html><img src="/assets/texture.png"><script src="/app.js"></script></html>'
        path.write_bytes(raw)
        _, body, headers = self.fetch("/")
        self.assertEqual(path.read_bytes(), raw)
        self.assertIn(b'?v=' + hashlib.sha256(self.png).hexdigest().encode(), body)
        self.assertIn(b'<script src="/app.js">', body)
        self.assertIn("script-src 'self'", headers["Content-Security-Policy"])
        self.assertIsNone(headers.get("Last-Modified"))
        self.assertEqual(self.fetch("/", headers={"If-None-Match": headers["ETag"]})[:2], (304, b""))
        (self.static / "assets/texture.png").write_bytes(self.png + b"new brand")
        status, updated, _ = self.fetch("/", headers={"If-None-Match": headers["ETag"]})
        self.assertEqual(status, 200)
        self.assertNotEqual(updated, body)

    def test_private_account_duel_and_replay_json_never_return_304(self):
        self.a.request("/api/match", "POST", {"deck_id": "starter"})
        match = self.b.request("/api/match", "POST", {"deck_id": "starter"})[1]
        duel = match["duel_id"]
        replay = {"id": "private-replay", "status": "finished", "players": [],
                  "frames": [{"revision": 1}], "log": []}
        self.app.storage.record_duel(replay["id"], self.user_a["id"], replay)
        for path in ("/api/session", "/api/player", "/api/preferences", "/api/decks", "/api/replays",
                     "/api/data/export", "/api/duels/" + duel, "/api/replays/private-replay"):
            status, body, headers = self.fetch(path, client=self.a, headers={"If-None-Match": "*"})
            self.assertEqual(status, 200, path)
            self.assertEqual(headers["Cache-Control"], "no-store", path)
            self.assertIsNone(headers.get("ETag"), path)
            self.assertIsNone(headers.get("Last-Modified"), path)
            self.assertTrue(body, path)
        self.assertEqual(self.fetch("/api/replays/private-replay", client=self.b,
                         headers={"If-None-Match": "*"})[0], 404)
        self.assertEqual(self.fetch("/api/duels/" + duel, headers={"If-None-Match": "*"})[0], 401)
        a = json.loads(self.fetch("/api/session", client=self.a)[1])
        b = json.loads(self.fetch("/api/session", client=self.b)[1])
        self.assertNotEqual(a["user"]["id"], b["user"]["id"])

    def test_personalized_academy_replays_and_backgrounds_are_private(self):
        record = {"id": "academy-starter", "players": [], "frames": [], "log": []}
        with patch.object(self.app, "academy_replay", return_value=record):
            status, _, headers = self.fetch("/api/academy/starter/replay", client=self.a,
                                          headers={"If-None-Match": "*"})
            self.assertEqual((status, headers["Cache-Control"]), (200, "no-store"))
        import base64
        image = BytesIO()
        Image.new("RGB", (2, 2), "red").save(image, format="PNG")
        private_png = image.getvalue()
        data_url = "data:image/png;base64," + base64.b64encode(private_png).decode()
        saved = self.a.request("/api/preferences/background", "PUT", {"data_url": data_url})
        self.assertEqual(saved[0], 200)
        url = saved[1]["custom_background"]["url"]
        status, body, headers = self.fetch(url, client=self.a, headers={"If-None-Match": "*"})
        self.assertEqual((status, body), (200, private_png))
        self.assertEqual(headers["Cache-Control"], "private, no-store")
        self.assertIsNone(headers.get("ETag"))
        self.assertEqual(self.fetch(url, client=self.b, headers={"If-None-Match": "*"})[0], 404)
        self.assertEqual(self.fetch(url, headers={"If-None-Match": "*"})[0], 401)

    def test_authentication_and_errors_never_receive_public_validators(self):
        status, _, headers = self.a.request("/api/auth/login", "POST",
            {"username": "alice", "password": "password123"}, headers={"If-None-Match": "*"})
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertIsNone(headers.get("ETag"))
        self.assertIn("Set-Cookie", headers)
        for path in ("/api/cards/999", "/missing.json", "/api/cards/1?locale=missing-language"):
            status, _, headers = self.fetch(path, headers={"If-None-Match": "*"})
            self.assertGreaterEqual(status, 400)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertIsNone(headers.get("ETag"))


if __name__ == "__main__":
    unittest.main()
