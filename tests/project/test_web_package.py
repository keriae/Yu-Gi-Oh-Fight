"""Small deployment fixtures prove archive integrity, privacy and publication."""
import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

from tools import build_web


class WebPackageTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name).resolve() / "checkout"
        self.root.mkdir()
        sources = {
            ".dockerignore": "web/data\n*.local.json\n",
            "services/__init__.py": "",
            "services/game/__init__.py": "",
            "services/game/server.py": "VERSION = 'fixture'\n",
            "services/game/README.md": "Fixture standalone startup instructions",
            "services/game/lobbies.py": "ROOMS = True\n",
            "services/game/account_preferences.py": "PREFERENCES = True\n",
            "services/game/friend_storage.py": "FRIENDS = True\n",
            "clients/web/index.html": "<!doctype html><title>fixture</title>",
            "clients/web/app.js": "export const ready = true;\n",
            "clients/web/room-lobby.js": "export const rooms = true;\n",
            "clients/web/room-lobby.css": ".room-lobby { display: grid; }",
            "clients/web/account-preferences.js": "export const preferences = true;\n",
            "clients/web/friends-panel.js": "export const friends = true;\n",
            "clients/web/friends-panel.css": ".friends-page { display: grid; }",
            "clients/web/assets/card.webp": "public-image",
            "shared/content/client-ui/layout.json": "{}",
            "shared/content/deck-academy/manifest.json": "{}",
            "shared/content/cpu-opponents/executors.json": "{}",
            "shared/content/ai/duel-prompts.json": "{}",
            "shared/content/ai/tokenizers/o200k_base.tiktoken": "YQ== 0\n",
            "shared/content/ai/tokenizers/LICENSE.tiktoken": "Fixture tokenizer license",
            "tools/web/export_ai_duel_prompts.py": "READY = True\n",
            "tools/web/build_windbot.py": "READY = True\n",
            "tools/web/optimize_audio.py": "READY = True\n",
            "tools/web/optimize_images.py": "READY = True\n",
            "tools/web/subset_ui_fonts.py": "READY = True\n",
            "tools/web/windbot-host/WindBotHost.csproj": "<Project />",
            "tools/web/windbot-host/Host.cs": "class Host {}",
            "vendor/MDPro3-release-source/Assets-Scripts.tar.gz": "pinned source fixture",
            "vendor/MDPro3-release-source/manifest.json": "{}",
            "shared/rules/__init__.py": "",
            "shared/__init__.py": "",
            "shared/paths.py": "ROOT = 'repository'\n",
            "tools/client/native_core.py": "CARD_BYTES = 80\n",
            "tools/web/build_core.py": "ABI = 'legacy'\n",
            "tools/web/verify_native_core_parity.py": "PARITY = True\n",
            "deploy/web/config.example.json": "{}",
            "docs/web/README.md": "Fixture server instructions",
            "docs/web/CUSTOM_ROOMS.md": "Fixture room invitations",
            "docs/web/PLAYER_DATA_STORAGE.md": "Fixture account data storage",
            "README.md": "Fixture project",
            "COPYRIGHT.md": "Fixture notice",
            "THIRD_PARTY_NOTICES.md": "Fixture licenses",
        }
        for path, text in sources.items():
            self.write(path, text)
        self.output = self.root / "dist/web.zip"

    def write(self, relative, text):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        return path

    def test_archive_contains_runtime_and_hashes_but_no_players_credentials_or_caches(self):
        excluded = (
            "services/game/data/players.sqlite3", "services/game/card-images/1.jpg",
            "services/game/credentials.json", "services/game/.cache/model.json",
            "services/game/__pycache__/server.pyc", "clients/web/.cache/temp.js",
            "tools/web/windbot-host/bin/Release/private.dll", "tools/web/windbot-host/obj/project.assets.json",
            "deploy/web/.env.production", "deploy/web/server.local.json",
            "tests/web/private-player.json",
        )
        for path in excluded:
            self.write(path, "PRIVATE TEST DATA")
        hashes = build_web.package(self.output, self.root)
        with zipfile.ZipFile(self.output) as archive:
            self.assertIsNone(archive.testzip())
            names = set(archive.namelist())
            self.assertTrue(names.isdisjoint(excluded))
            self.assertIn("services/game/server.py", names)
            self.assertIn("services/game/README.md", names)
            for room_source in ("services/game/lobbies.py", "clients/web/room-lobby.js",
                                "clients/web/room-lobby.css", "docs/web/CUSTOM_ROOMS.md",
                                "clients/web/account-preferences.js", "docs/web/PLAYER_DATA_STORAGE.md",
                                "services/game/account_preferences.py", "services/game/friend_storage.py",
                                "clients/web/friends-panel.js", "clients/web/friends-panel.css"):
                self.assertIn(room_source, names)
            self.assertIn("clients/web/assets/card.webp", names)
            self.assertIn("shared/content/cpu-opponents/executors.json", names)
            self.assertIn("shared/content/ai/duel-prompts.json", names)
            self.assertIn("shared/content/ai/tokenizers/o200k_base.tiktoken", names)
            self.assertIn("tools/web/windbot-host/Host.cs", names)
            self.assertIn("tools/web/verify_native_core_parity.py", names)
            self.assertIn(".dockerignore", names)
            self.assertIn("vendor/MDPro3-release-source/Assets-Scripts.tar.gz", names)
            record = json.loads(archive.read("web-distribution.json"))
            self.assertEqual(record["files"], hashes)
            self.assertEqual(names, set(hashes) | {"web-distribution.json"})
            for name, checksum in hashes.items():
                self.assertEqual(hashlib.sha256(archive.read(name)).hexdigest(), checksum)
                self.assertEqual(archive.read(name), (self.root / name).read_bytes())

    def test_invalid_sources_crc_failure_and_publication_failure_keep_existing_archive(self):
        self.output.parent.mkdir()
        previous = b"previous usable distribution"
        self.output.write_bytes(previous)
        source = self.root / "services/game/server.py"
        source.write_text("def invalid(:\n")
        with self.assertRaises(SyntaxError):
            build_web.package(self.output, self.root)
        self.assertEqual(self.output.read_bytes(), previous)
        source.write_text("VERSION = 'repaired'\n")
        with patch.object(zipfile.ZipFile, "testzip", return_value="services/game/server.py"), self.assertRaises(ValueError):
            build_web.package(self.output, self.root)
        self.assertEqual(self.output.read_bytes(), previous)
        with patch.object(build_web.os, "replace", side_effect=OSError("publication failed")), self.assertRaises(OSError):
            build_web.package(self.output, self.root)
        self.assertEqual(self.output.read_bytes(), previous)
        self.assertEqual(list(self.output.parent.glob("*.tmp")), [])

    def test_linked_sources_and_output_inside_runtime_are_rejected(self):
        outside = self.root.parent / "outside.py"
        outside.write_text("SECRET = 'outside'\n")
        self.write("services/game/source.py", "VALID = True\n").unlink()
        (self.root / "services/game/source.py").symlink_to(outside)
        with self.assertRaises(ValueError):
            build_web.validate(self.root)
        (self.root / "services/game/source.py").unlink()
        with self.assertRaises(ValueError):
            build_web.package(self.root / "services/game/distribution.zip", self.root)
        self.assertFalse((self.root / "services/game/distribution.zip").exists())
        link = self.root / "linked-output.zip"
        link.symlink_to(outside)
        with self.assertRaises(ValueError):
            build_web.package(link, self.root)
        self.assertEqual(outside.read_text(), "SECRET = 'outside'\n")

    def test_source_edit_during_archive_verification_cannot_publish_a_stale_package(self):
        self.output.parent.mkdir()
        self.output.write_bytes(b"previous verified distribution")
        source = self.root / "services/game/server.py"

        def edit_after_compression():
            source.write_text("VERSION = 'changed during packaging'\n")
            return None

        with patch.object(zipfile.ZipFile, "testzip", side_effect=edit_after_compression), self.assertRaises(ValueError):
            build_web.package(self.output, self.root)
        self.assertEqual(self.output.read_bytes(), b"previous verified distribution")
        self.assertEqual(list(self.output.parent.glob("*.tmp")), [])
