"""Page derivatives reduce transfer while retaining source artwork and geometry."""
import hashlib
import json
from pathlib import Path
import random
import tempfile
import unittest

from PIL import Image, features

from tools.web.optimize_images import optimize_pages


@unittest.skipUnless(features.check("webp"), "WebP codec is not installed")
class PageImageTests(unittest.TestCase):
    def test_page_images_keep_dimensions_sources_and_alpha_without_modifying_native_icons(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            assets = root / "clients/web/assets"
            originals = root / "shared/content/client-ui"
            assets.mkdir(parents=True)
            originals.mkdir(parents=True)
            pixels = random.Random(42).randbytes(256 * 160 * 3)
            source = originals / "hero.png"
            Image.frombytes("RGB", (256, 160), pixels).save(source)
            before = source.read_bytes()
            icon = assets / "mac-surface-button.png"
            Image.new("RGBA", (16, 16), (50, 80, 100, 100)).save(icon)
            original_icon = icon.read_bytes()
            background = assets / "light-hall.png"
            Image.new("RGBA", (320, 180), (30, 50, 80, 0)).save(background)
            result = optimize_pages(root)
            self.assertEqual({Path(item["path"]).stem for item in result}, {"hero", "light-hall"})
            self.assertEqual(source.read_bytes(), before)
            self.assertEqual(icon.read_bytes(), original_icon)
            self.assertFalse((assets / "mac-surface-button.webp").exists())
            with Image.open(assets / "hero.webp") as image:
                self.assertEqual(image.size, (256, 160))
                self.assertEqual(image.format, "WEBP")
            self.assertLess((assets / "hero.webp").stat().st_size, len(before))
            with Image.open(assets / "light-hall.webp") as image:
                self.assertEqual(image.size, (320, 180))
                self.assertEqual(image.getpixel((10, 10))[3], 0)
            manifest = json.loads((assets / "page-images.manifest.json").read_text())
            self.assertEqual(manifest["items"], result)
            for item in result:
                path = root / "clients/web" / item["path"]
                self.assertEqual(hashlib.sha256(path.read_bytes()).hexdigest(), item["sha256"])


if __name__ == "__main__":
    unittest.main()
