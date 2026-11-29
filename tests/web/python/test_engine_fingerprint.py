"""Current checkpoint integrity and native recovery without historical migrations."""
import copy
import ctypes
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from services.game import engine_fingerprint
from services.game.appearance import AppearanceCatalog
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from shared.paths import ROOT
from shared.rules.abi import CardData, CARD_DATA_SIZE, CARD_DATA_OFFSETS, card_data_layout
from .resources import native_config, resource_config


class EngineFingerprintTests(unittest.TestCase):
    def test_shared_native_record_keeps_binary_layout(self):
        self.assertEqual(ctypes.sizeof(CardData), CARD_DATA_SIZE)
        self.assertEqual(card_data_layout(), {"size": 80, "offsets": CARD_DATA_OFFSETS})
        card = CardData()
        card.code, card.atk, card.rule_code = 89631139, -1, 42
        restored = CardData.from_buffer_copy(bytes(card))
        self.assertEqual((restored.code, restored.atk, restored.rule_code), (89631139, -1, 42))

    def test_fingerprint_binds_native_resources_and_duel_options(self):
        fingerprint = engine_fingerprint.interpreter_fingerprint("resources", 0)
        self.assertEqual(fingerprint, engine_fingerprint.interpreter_fingerprint("resources", 0))
        self.assertNotEqual(fingerprint, engine_fingerprint.interpreter_fingerprint("changed-resources", 0))
        self.assertNotEqual(fingerprint, engine_fingerprint.interpreter_fingerprint("resources", 1))

    def test_interpreter_or_binary_abi_edits_change_current_fingerprint(self):
        fingerprint = engine_fingerprint.interpreter_fingerprint("resources", 0)
        read_bytes = Path.read_bytes
        sources = (*("services/game/" + name for name in engine_fingerprint.RULE_MODULES),
                   *engine_fingerprint.GUARD_SOURCES)
        for name in sources:
            target = ROOT / name
            with self.subTest(source=name):
                def changed(path):
                    source = read_bytes(path)
                    return source + b"\n" if path == target else source
                with patch.object(Path, "read_bytes", changed):
                    self.assertNotEqual(fingerprint, engine_fingerprint.interpreter_fingerprint("resources", 0))


class NativeCheckpointRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.catalog = Catalog(resource_config())
        self.config = native_config({"enforce_regulation": False})
        self.engine = DuelEngine(self.config, self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)
        self.addCleanup(self.engine.close)

    def checkpoint(self):
        normals = [card["code"] for card in self.catalog.cards.values()
                   if card["type"] == 0x11 and card["level"] == 4
                   and card["atk"] >= 1700 and not card["alias"]][:14]
        deck = {"main": [code for code in normals for _ in range(3)][:40], "extra": [], "side": []}
        players = [{"id": name, "name": name, "deck": deck} for name in ("one", "two")]
        room = self.engine.create(players, settings={"seed": 42})
        for _ in range(4):
            duel = self.engine.duels[room]
            prompt = duel["prompt"]
            self.engine.respond(room, duel["players"][prompt.player]["id"], prompt.id, prompt.default_ids())
        before = {player["id"]: self.engine.snapshot(room, player["id"]) for player in players}
        checkpoint = self.engine.export_duel(room)
        self.engine.close(room)
        return checkpoint, before

    def test_current_checkpoint_restores_both_private_views_and_journal_twice(self):
        checkpoint, before = self.checkpoint()
        for _ in range(2):
            room = self.engine.restore_duel(checkpoint)
            self.assertEqual({uid: self.engine.snapshot(room, uid) for uid in before}, before)
            self.assertEqual(self.engine.export_duel(room), checkpoint)
            self.engine.close(room)

    def test_other_versions_forged_state_and_unknown_commands_cannot_restore(self):
        checkpoint, _ = self.checkpoint()
        for fingerprint in ("historical-interpreter", None):
            damaged = copy.deepcopy(checkpoint)
            damaged["resources_fingerprint"] = fingerprint
            with self.assertRaisesRegex(ValueError, "版本已变化"):
                self.engine.restore_duel(damaged)
            self.assertNotIn(checkpoint["id"], self.engine.duels)
        damaged = copy.deepcopy(checkpoint)
        damaged["state_fingerprint"] = "forged"
        with self.assertRaisesRegex(ValueError, "规则状态与存档不一致"):
            self.engine.restore_duel(damaged)
        self.assertNotIn(checkpoint["id"], self.engine.duels)
        damaged = copy.deepcopy(checkpoint)
        damaged["journal"].append({"command": "unknown-command"})
        with self.assertRaisesRegex(ValueError, "未知命令"):
            self.engine.restore_duel(damaged)
        self.assertNotIn(checkpoint["id"], self.engine.duels)

    def test_cosmetic_changes_preserve_current_checkpoint_integrity(self):
        checkpoint, before = self.checkpoint()
        fingerprint = self.engine.resources_fingerprint
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "protector").mkdir()
            path = root / "protector/1.png"
            path.write_bytes(b"original cosmetic pixels")
            (root / "manifest.json").write_text(json.dumps({"items": [
                {"category": "protector", "id": 1, "path": "protector/1.png", "sha256": "obsolete"}]}))
            config = {"appearance_dir": directory, "client_dir": str(root / "none")}
            old = AppearanceCatalog(config).resolve({"protector": "1"})["protector"]["image"]
            path.write_bytes(b"new cosmetic pixels")
            fresh = AppearanceCatalog(config).resolve({"protector": "1"})["protector"]["image"]
            self.assertNotEqual(old, fresh)
            self.engine.close()
            restored = DuelEngine(self.config, self.catalog)
            self.addCleanup(restored.close)
            self.assertTrue(restored.available)
            self.assertEqual(restored.resources_fingerprint, fingerprint)
            room = restored.restore_duel(checkpoint)
            self.assertEqual({uid: restored.snapshot(room, uid) for uid in before}, before)
