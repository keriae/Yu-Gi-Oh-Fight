"""Render installed desktop resources and exercise complete-face cache invalidation."""
from .resources import resource_config, card_database
from pathlib import Path
import os
import shutil
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image, ImageChops, ImageDraw, features

from services.game.card_images import CardImages, STATIC
from services.game.catalog import Catalog
from services.game.config import DEFAULTS


@unittest.skipUnless(card_database().is_file(), "Desktop card resources are not installed")
class CardImageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = {**DEFAULTS, **resource_config()}
        cls.catalog = Catalog(cls.config)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.renderer = CardImages({**self.config, "data_dir": self.temp.name}, self.catalog)

    def tearDown(self):
        self.temp.cleanup()

    def test_actual_desktop_faces_render_every_major_card_style(self):
        # Normal, effect, spell, trap, fusion, ritual, synchro, XYZ, Link and Pendulum.
        for code in (89631139, 38517737, 12580477, 62089826, 23995346, 55410871, 50954680, 84013237, 86066372, 16178681):
            with self.subTest(code=code):
                path = self.renderer.image(code)
                with Image.open(path) as image:
                    self.assertEqual(image.size, (704, 1024))
                    self.assertEqual(image.mode, "RGB")
                    self.assertGreater(path.stat().st_size, 30000)
                    self.assertGreater(len(image.crop((90, 192, 616, 717)).getcolors(1000000)), 1000)
                    self.assertGreater(len(image.crop((57, 800, 640, 919)).getcolors(1000000)), 100)

    def test_cached_faces_change_when_card_content_changes(self):
        code = 89631139
        first = self.renderer.image(code)
        stamp = first.stat().st_mtime_ns
        self.assertEqual(self.renderer.image(code), first)
        self.assertEqual(first.stat().st_mtime_ns, stamp)
        original = self.catalog.cards[code]["name"]
        try:
            self.catalog.cards[code]["name"] = "青眼白龙 · 更新"
            changed = self.renderer.image(code)
            self.assertNotEqual(first, changed)
            with Image.open(first) as before, Image.open(changed) as after:
                self.assertIsNotNone(ImageChops.difference(before.crop((52, 45, 580, 115)), after.crop((52, 45, 580, 115))).getbbox())
        finally:
            self.catalog.cards[code]["name"] = original

    @unittest.skipUnless(features.check("webp"), "WebP codec is not installed")
    def test_small_faces_reduce_transfer_and_keep_full_card_available(self):
        for code in (89631139, 84013237, 86066372):
            with self.subTest(code=code):
                full = self.renderer.image(code)
                full_stamp = full.stat().st_mtime_ns
                small = self.renderer.image(code, width=352)
                self.assertNotEqual(full, small)
                with Image.open(small) as image:
                    self.assertEqual(image.size, (352, 512))
                    self.assertEqual(image.format, "WEBP")
                self.assertLess(small.stat().st_size, full.stat().st_size / 4)
                self.assertEqual(self.renderer.image(code, width=352), small)
                self.assertEqual(self.renderer.image(code, width=704), full)
                self.assertEqual(full.stat().st_mtime_ns, full_stamp)

    @unittest.skipUnless(features.check("webp"), "WebP codec is not installed")
    def test_deck_art_previews_reduce_transfer_without_changing_original_art(self):
        for code in (89631139, 84013237, 86066372):
            with self.subTest(code=code):
                original = self.renderer.find(("Picture/Art", "Picture/Art2", "Picture/OverFrame"), code)
                before = original.read_bytes()
                small = self.renderer.art_thumbnail(original, code)
                with Image.open(small) as image:
                    self.assertEqual(image.width, 352)
                    self.assertEqual(image.format, "WEBP")
                self.assertLess(small.stat().st_size, len(before) / 3)
                self.assertEqual(self.renderer.art_thumbnail(original, code), small)
                self.assertEqual(original.read_bytes(), before)


class CardImageEncodingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.card = {"code": 1, "name": "Readable card text", "type": 0x21}
        self.catalog = type("Catalog", (), {"card": lambda _, code: self.card if code == 1 else None})()
        self.renderer = CardImages({"client_dir": str(self.root / "client"), "data_dir": str(self.root / "cache")}, self.catalog)
        self.face = Image.new("RGB", CardImages.SIZE, "#d8c7a5")
        draw = ImageDraw.Draw(self.face)
        draw.rectangle((85, 190, 620, 720), fill="#235681")
        draw.text((52, 45), "CARD NAME", fill="black")
        draw.multiline_text((57, 800), "Full rules remain pixel exact.\nATK / DEF / effect text", fill="black", spacing=8)
        self.renderer.render = lambda card, artwork: self.face.copy()
        self.renderer.render_rush = lambda card, artwork: Image.new("RGB", CardImages.SIZE, "#268a36")

    def tearDown(self):
        self.temp.cleanup()

    @unittest.skipUnless(features.check("webp"), "WebP codec is not installed")
    def test_generated_full_webp_is_pixel_exact_and_cached(self):
        full = self.renderer.image(1)
        self.assertEqual(full.suffix, ".webp")
        with Image.open(full) as image:
            self.assertEqual(image.format, "WEBP")
            self.assertEqual(image.size, CardImages.SIZE)
            self.assertIsNone(ImageChops.difference(image.convert("RGB"), self.face).getbbox())
        stamp = full.stat().st_mtime_ns
        self.assertEqual(self.renderer.image(1), full)
        self.assertEqual(full.stat().st_mtime_ns, stamp)

    def test_original_full_face_is_returned_without_reencoding(self):
        original = self.root / "client/Picture/CardGenerated/1.png"
        original.parent.mkdir(parents=True)
        self.face.save(original)
        before = original.read_bytes()
        self.assertEqual(self.renderer.image(1), original)
        self.assertEqual(original.read_bytes(), before)
        self.assertFalse(self.renderer.cache.exists())

    def test_original_thumbnail_changes_when_source_is_replaced(self):
        original = self.root / "client/Picture/CardGenerated/1.png"
        original.parent.mkdir(parents=True)
        Image.new("RGB", CardImages.SIZE, "red").save(original)
        stamp = original.stat()
        first = self.renderer.image(1, width=352)
        Image.new("RGB", CardImages.SIZE, "blue").save(original)
        os.utime(original, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        second = self.renderer.image(1, width=352)
        self.assertNotEqual(first, second)
        self.assertEqual(self.renderer.image(1), original)
        with Image.open(second) as image:
            self.assertEqual(image.size, CardImages.THUMBNAIL_SIZE)
            red, green, blue = image.convert("RGB").getpixel((100, 100))
            self.assertLess(red, 10)
            self.assertLess(green, 10)
            self.assertGreater(blue, 240)

    def test_thumbnail_language_and_card_style_have_separate_cache_entries(self):
        first = self.renderer.image(1, width=352)
        rush = self.renderer.image(1, style="RUSH_DUEL", width=352)
        self.assertNotEqual(first, rush)
        self.renderer.locale = "en-US"
        english = self.renderer.image(1, width=352)
        self.assertNotEqual(first, english)
        for path in (first, rush, english):
            with Image.open(path) as image:
                self.assertEqual(image.size, CardImages.THUMBNAIL_SIZE)

    def test_full_render_changes_when_art_bytes_change_with_preserved_mtime(self):
        artwork = self.root / "client/Picture/Art/1.png"
        artwork.parent.mkdir(parents=True)
        Image.new("RGB", (624, 624), "red").save(artwork)
        self.renderer.render = lambda card, source: Image.open(source).convert("RGB").resize(CardImages.SIZE)
        first = self.renderer.image(1)
        stamp = artwork.stat()
        Image.new("RGB", (624, 624), "blue").save(artwork)
        os.utime(artwork, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        second = self.renderer.image(1)
        self.assertNotEqual(first, second)
        with Image.open(second) as image:
            self.assertEqual(image.convert("RGB").getpixel((100, 100)), (0, 0, 255))

    def test_art_preview_preserves_proportions_and_replaced_source_identity(self):
        artwork = self.root / "art.png"
        Image.new("RGB", (624, 400), "red").save(artwork)
        stamp = artwork.stat()
        first = self.renderer.art_thumbnail(artwork, 1)
        Image.new("RGB", (624, 400), "blue").save(artwork)
        os.utime(artwork, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        second = self.renderer.art_thumbnail(artwork, 1)
        self.assertNotEqual(first, second)
        with Image.open(second) as image:
            self.assertEqual(image.size, (352, 226))
            red, _, blue = image.convert("RGB").getpixel((100, 100))
            self.assertLess(red, 10)
            self.assertGreater(blue, 240)

    def test_art_preview_does_not_upscale_and_can_fall_back_to_png(self):
        artwork = self.root / "art.png"
        Image.new("RGBA", (176, 100), (50, 100, 150, 0)).save(artwork)
        with patch.object(CardImages, "webp_supported", return_value=False):
            small = self.renderer.art_thumbnail(artwork, 1)
        self.assertEqual(small.suffix, ".png")
        with Image.open(small) as image:
            self.assertEqual(image.size, (176, 100))
            self.assertEqual(image.getpixel((50, 50))[3], 0)

    def test_card_cache_identity_tracks_only_its_render_inputs_and_view_variant(self):
        first = self.renderer.cache_identity(1)
        artwork = self.root / "client/Picture/Art/1.png"
        artwork.parent.mkdir(parents=True)
        Image.new("RGB", (624, 624), "red").save(artwork)
        with_art = self.renderer.cache_identity(1)
        self.assertNotEqual(first, with_art)
        stamp = artwork.stat()
        Image.new("RGB", (624, 624), "blue").save(artwork)
        os.utime(artwork, ns=(stamp.st_atime_ns, stamp.st_mtime_ns))
        self.assertNotEqual(with_art, self.renderer.cache_identity(1))
        current = self.renderer.cache_identity(1)
        self.assertNotEqual(current, self.renderer.cache_identity(1, width=704))
        self.assertNotEqual(current, self.renderer.cache_identity(1, style="RUSH_DUEL"))
        self.card["name"] = "Updated card text"
        self.assertNotEqual(current, self.renderer.cache_identity(1))
        current = self.renderer.cache_identity(1)
        self.renderer.systems[1055] = "Localized effect"
        self.assertNotEqual(current, self.renderer.cache_identity(1))
        current = self.renderer.cache_identity(1)
        self.renderer.fonts = self.root / "fonts"
        self.renderer.fonts.mkdir()
        (self.renderer.fonts / "font.ttf").write_bytes(b"changed-render-font")
        self.assertNotEqual(current, self.renderer.cache_identity(1))
        current = self.renderer.cache_identity(1)
        self.renderer.locale = "en-US"
        self.assertNotEqual(current, self.renderer.cache_identity(1))

    def test_original_face_and_art_cache_identities_do_not_depend_on_unrelated_ui_assets(self):
        original = self.root / "client/Picture/CardGenerated/1.png"
        original.parent.mkdir(parents=True)
        Image.new("RGB", CardImages.SIZE, "red").save(original)
        face_id = self.renderer.cache_identity(1)
        art_id = self.renderer.art_cache_identity(original)
        (self.root / "app.js").write_text("Changed UI code")
        (self.root / "style.css").write_text("Changed page style")
        self.assertEqual(face_id, self.renderer.cache_identity(1))
        self.assertEqual(art_id, self.renderer.art_cache_identity(original))
        Image.new("RGB", CardImages.SIZE, "blue").save(original)
        self.assertNotEqual(face_id, self.renderer.cache_identity(1))
        self.assertNotEqual(art_id, self.renderer.art_cache_identity(original))

    def test_replaced_font_invalidates_loaded_glyphs_as_well_as_card_identity(self):
        self.renderer.fonts = self.root / "fonts"
        self.renderer.fonts.mkdir()
        target = self.renderer.fonts / "AtkDef.ttf"
        shutil.copyfile(STATIC / "assets/mac-fonts/AtkDef.ttf", target)
        first_id = self.renderer.cache_identity(1)
        first_font = self.renderer.font(24, numbers=True)
        first_width = first_font.getlength("0123456789")
        shutil.copyfile(STATIC / "assets/mac-fonts/RenderFontEnglish.ttf", target)
        self.assertNotEqual(first_id, self.renderer.cache_identity(1))
        new_font = self.renderer.font(24, numbers=True)
        self.assertIsNot(first_font, new_font)
        self.assertNotEqual(first_width, new_font.getlength("0123456789"))

    def test_missing_webp_codec_falls_back_to_png(self):
        with patch.object(CardImages, "webp_supported", return_value=False):
            full = self.renderer.image(1)
            small = self.renderer.image(1, width=352)
        self.assertEqual((full.suffix, small.suffix), (".png", ".png"))
        with Image.open(full) as image:
            self.assertEqual(image.format, "PNG")
            self.assertIsNone(ImageChops.difference(image.convert("RGB"), self.face).getbbox())
        with Image.open(small) as image:
            self.assertEqual(image.format, "PNG")
            self.assertEqual(image.size, CardImages.THUMBNAIL_SIZE)

    def test_only_bounded_card_face_widths_are_accepted(self):
        for width in (0, 351, 353, 1024, True, None, "352", 352.0):
            with self.subTest(width=width), self.assertRaisesRegex(ValueError, "352.*704"):
                self.renderer.image(1, width=width)


if __name__ == "__main__":
    unittest.main()
