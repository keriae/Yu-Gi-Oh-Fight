"""Model JSON must revalidate after an exporter publishes new native clips."""
from io import BytesIO
from pathlib import Path
import tempfile
import unittest
from services.game.server import Handler


class AssetCacheTests(unittest.TestCase):
    def test_model_json_revalidates_and_native_texture_cache_is_retained(self):
        with tempfile.TemporaryDirectory() as directory:
            for filename,expected in [('model.json','no-cache'),('runtime.js','no-cache'),('runtime.css','no-cache'),('native.png','public, max-age=300, must-revalidate')]:
                with self.subTest(filename=filename):
                    path=Path(directory)/filename;payload=b'native resource';path.write_bytes(payload)
                    handler=Handler.__new__(Handler);handler.headers={};handler.command='GET';handler.wfile=BytesIO();headers={}
                    handler.send_response=lambda status:None
                    handler.send_header=lambda name,value:headers.update({name:value})
                    handler.end_headers=lambda:None
                    handler.send_file(path)
                    self.assertEqual(headers['Cache-Control'],expected)
                    self.assertEqual(handler.wfile.getvalue(),payload)
                    self.assertEqual(headers['Content-Length'],str(len(payload)))


if __name__=='__main__': unittest.main()
