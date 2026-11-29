"""Resource packs are version-bound, compressed and safe over actual HTTP."""
import gzip
import json
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from . import test_server as fixture


class PreloadHTTPTests(unittest.TestCase):
    register = fixture.ServerTests.register

    def setUp(self):
        fixture.ServerTests.setUp(self)

    def tearDown(self):
        fixture.ServerTests.tearDown(self)

    def fetch(self,path,headers=None,method="GET"):
        try:
            response=urlopen(Request(self.base+path,headers=headers or {},method=method),timeout=30)
        except HTTPError as error:
            response=error
        with response:
            return response.code,response.read(),response.headers

    def test_card_pack_stream_has_verified_entries_and_gzip_identity_head_parity(self):
        status,body,_=self.fetch('/api/resources/cards?codes=1&locale=zh-CN&style=OCG_TCG&width=352')
        self.assertEqual(status,200)
        manifest=json.loads(body)
        self.assertEqual(manifest['count'],1)
        url=manifest['packs'][0]['url']
        status,identity,raw_headers=self.fetch(url)
        self.assertEqual(status,200)
        self.assertTrue(identity.startswith(b'YGORESOURCEPACK1\n'))
        self.assertIn(b'"done":true',identity)
        status,encoded,headers=self.fetch(url,{'Accept-Encoding':'gzip'})
        self.assertEqual(status,200)
        self.assertEqual(gzip.decompress(encoded),identity)
        self.assertEqual(headers['Content-Length'],str(len(encoded)))
        self.assertEqual(headers['Content-Encoding'],'gzip')
        self.assertEqual(headers['ETag'],raw_headers['ETag'])
        self.assertEqual(headers['Cache-Control'],'public, max-age=31536000, immutable')
        status,head,head_headers=self.fetch(url,{'Accept-Encoding':'gzip'},'HEAD')
        self.assertEqual((status,head,head_headers['Content-Length']),(200,b'',str(len(encoded))))
        self.assertEqual(self.fetch(url,{'If-None-Match':headers['ETag']})[:2],(304,b''))
        self.assertNotIn(b'NEVER_EXPOSE_TEST_KEY',identity)

    def test_pack_version_and_card_inputs_cannot_bypass_validation(self):
        manifest=json.loads(self.fetch('/api/resources/cards?codes=1&width=352')[1])
        url=manifest['packs'][0]['url']
        stale=url.replace(manifest['revision'],'0'*64)
        self.assertEqual(self.fetch(stale)[0],409)
        for path in ('/api/resources/cards?codes=0','/api/resources/cards?codes=1&width=1000',
                     '/api/resources/cards?codes=999','/api/resources/cards?codes=1&style=invalid'):
            with self.subTest(path=path):
                status,_,headers=self.fetch(path)
                self.assertGreaterEqual(status,400)
                self.assertEqual(headers['Cache-Control'],'no-store')
