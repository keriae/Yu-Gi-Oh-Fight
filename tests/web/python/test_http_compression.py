"""Verify negotiated transfers over real HTTP, including persistent sockets."""
import gzip
from http.client import HTTPConnection
import json
import socket
from pathlib import Path
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from services.game.http_encoding import accepts_gzip
from . import test_server as fixture


class HTTPCompressionTests(unittest.TestCase):
    register = fixture.ServerTests.register

    def setUp(self):
        fixture.ServerTests.setUp(self)
        self.static = Path(self.temp.name) / "compressed-static"
        self.static.mkdir()
        self.payload = ("export const 中文 = 'repeat repeat repeat';\n" * 1000).encode()
        (self.static / "app.js").write_bytes(self.payload)
        (self.static / "geometry.bin").write_bytes(self.payload)
        (self.static / "already.woff2").write_bytes(self.payload)
        self.static_patch = patch("services.game.server.STATIC", self.static)
        self.static_patch.start()

    def tearDown(self):
        self.static_patch.stop()
        fixture.ServerTests.tearDown(self)

    def fetch(self, path, headers=None, method="GET"):
        try:
            response = urlopen(Request(self.base + path, headers=headers or {}, method=method), timeout=10)
        except HTTPError as error:
            response = error
        with response:
            return response.code, response.read(), response.headers

    def test_gzip_static_and_binary_keep_identical_validators_and_revalidate(self):
        for path in ("/app.js", "/geometry.bin"):
            _, raw, identity = self.fetch(path)
            status, compressed, headers = self.fetch(path, {"Accept-Encoding": "gzip"})
            self.assertEqual(status, 200)
            self.assertEqual(gzip.decompress(compressed), raw)
            self.assertLess(len(compressed), len(raw) // 10)
            self.assertEqual(headers["Content-Encoding"], "gzip")
            self.assertEqual(headers["Content-Length"], str(len(compressed)))
            self.assertEqual(headers["ETag"], identity["ETag"])
            self.assertEqual(headers["Vary"], "Accept-Encoding")
            status, body, head = self.fetch(path, {"Accept-Encoding": "gzip"}, "HEAD")
            self.assertEqual((status, body, head["Content-Length"]), (200, b"", str(len(compressed))))
            status, body, cached = self.fetch(path, {"Accept-Encoding": "gzip", "If-None-Match": headers["ETag"]})
            self.assertEqual((status, body), (304, b""))
            self.assertIsNone(cached.get("Content-Encoding"))

    def test_gzip_refusal_ranges_and_already_compressed_files(self):
        for accept in ("", "br", "gzip;q=0", "*;q=1, gzip;q=0"):
            _, body, headers = self.fetch("/app.js", {"Accept-Encoding": accept})
            self.assertEqual(body, self.payload)
            self.assertIsNone(headers.get("Content-Encoding"))
        status, body, headers = self.fetch("/app.js", {"Accept-Encoding": "gzip", "Range": "bytes=2-5"})
        self.assertEqual((status, body), (206, self.payload[2:6]))
        self.assertIsNone(headers.get("Content-Encoding"))
        self.assertIsNone(self.fetch("/already.woff2", {"Accept-Encoding": "gzip"})[2].get("Content-Encoding"))

    def test_json_is_minified_and_private_responses_stay_no_store(self):
        data = {"cards": [{"name": "青眼白龙", "desc": "卡片效果" * 30}] * 100}
        with patch.object(self.app, "public_config", return_value=data):
            _, raw, identity = self.fetch("/api/config")
            _, compressed, headers = self.fetch("/api/config", {"Accept-Encoding": "gzip"})
            self.assertEqual(raw, json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode())
            self.assertEqual(gzip.decompress(compressed), raw)
            self.assertEqual(headers["ETag"], identity["ETag"])
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        try:
            cookie = next(cookie for cookie in self.a.cookies if cookie.name == "ygo_session")
            connection.request("GET", "/api/session", headers={"Accept-Encoding": "gzip", "Cookie": "ygo_session=" + cookie.value})
            response = connection.getresponse()
            response.read()
            self.assertEqual(response.getheader("Cache-Control"), "no-store")
            self.assertIsNone(response.getheader("ETag"))
        finally:
            connection.close()

    def test_keepalive_reuses_socket_and_rejected_post_closes_unread_body(self):
        connection = HTTPConnection("127.0.0.1", self.server.server_address[1], timeout=10)
        try:
            connection.request("GET", "/app.js", headers={"Accept-Encoding": "gzip"})
            response = connection.getresponse()
            response.read()
            self.assertEqual(response.version, 11)
            original = connection.sock
            connection.request("GET", "/app.js", headers={"If-None-Match": response.getheader("ETag")})
            response = connection.getresponse()
            self.assertEqual((response.status, response.read()), (304, b""))
            self.assertIs(connection.sock, original)
            connection.request("POST", "/api/auth/login", b"unread", headers={"Content-Length": "200000"})
            response = connection.getresponse()
            self.assertEqual(response.status, 413)
            self.assertEqual(response.getheader("Connection"), "close")
            response.read()
            self.assertIsNone(connection.sock)
        finally:
            connection.close()

    def test_accept_encoding_quality_is_respected(self):
        for header in ("gzip", "br, gzip;q=0.5", "*;q=1", "GZIP; Q=1"):
            self.assertTrue(accepts_gzip(header))
        for header in (None, "br", "gzip;q=0", "gzip;q=bad", "gzip;q=2", "*;q=1, gzip;q=0"):
            self.assertFalse(accepts_gzip(header))

    def test_ambiguous_or_unconsumed_request_bodies_never_enter_the_next_request(self):
        for request in (
            b"POST /api/auth/logout HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n",
            b"POST /api/auth/logout HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\nContent-Length: 3\r\n\r\n{}",
            b"GET /app.js HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\n{}",
        ):
            with self.subTest(request=request.split(b"\r\n")[0]), socket.create_connection(self.server.server_address, timeout=5) as connection:
                connection.sendall(request + b"GET /app.js HTTP/1.1\r\nHost: localhost\r\n\r\n")
                received = b""
                while chunk := connection.recv(65536):
                    received += chunk
                self.assertTrue(received.startswith(b"HTTP/1.1 400"), received[:100])
                self.assertEqual(received.count(b"HTTP/1.1 "), 1)
                self.assertIn(b"Connection: close\r\n", received)
