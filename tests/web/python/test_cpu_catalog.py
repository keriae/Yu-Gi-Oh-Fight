"""Preset CPU roster comes from SoloSelector, not account model profiles."""
import hashlib
import json
import re
import tarfile
import unittest

from services.game.catalog import Catalog
from shared.paths import CONTENT, ROOT
from .resources import resource_config


class NativeCpuCatalogTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def test_executor_mapping_matches_every_pinned_native_deck_attribute(self):
        archive = ROOT / 'vendor/MDPro3-release-source/Assets-Scripts.tar.gz'
        manifest = json.loads((CONTENT / 'cpu-opponents/executors.json').read_text())
        self.assertEqual(hashlib.sha256(archive.read_bytes()).hexdigest(), manifest['archive_sha256'])
        expected = {}
        with tarfile.open(archive) as source:
            for member in source:
                if member.name.endswith('.cs') and '/Assets/Scripts/Windbot/Game/AI/' in member.name:
                    text = source.extractfile(member).read().decode('utf-8-sig')
                    expected.update(re.findall(r'\[Deck\("([^"\n]+)",\s*"([^"\n]+)"', text))
        self.assertEqual(manifest['executors'], expected)
        self.assertEqual(expected['Level VIII'], 'AI_Level8')

    def test_roster_separates_custom_random_and_real_installed_decks(self):
        items = self.catalog.cpu_opponents()
        self.assertGreater(len(items), 10)
        self.assertEqual(len({item['id'] for item in items}), len(items))
        custom = next(item for item in items if item['custom'])
        self.assertNotIn('deck', custom)
        self.assertEqual(self.catalog.cpu_opponent(custom['id'])['executor'], 'Lucky')
        level = next(record for record in self.catalog._cpu_records if record['executor'] == 'Level VIII')
        path = self.catalog.client / 'Data/Windbot/Decks/AI_Level8.ydk'
        self.assertEqual(level['deck']['main'], self.catalog.read_ydk(path.read_text())['main'])
        for item in items:
            self.assertNotIn('command', item)
            self.assertNotIn('executor', item)
            if 'deck' in item:
                self.catalog.validate_deck(item['deck'], regulation=False)
        with self.assertRaises(ValueError): self.catalog.cpu_opponent('../../outside')

    def test_random_cpu_obeys_its_native_group_and_current_regulation(self):
        group = next(record for record in self.catalog._cpu_records if record['random_group'] == 'AI_LV1')
        for _ in range(8):
            actual = self.catalog.cpu_opponent(group['id'])
            self.assertIn('AI_LV1', actual['flags'])
            self.catalog.validate_deck(actual['deck'], regulation=True)
        first = self.catalog.cpu_opponents()[0]
        first['name'] = 'changed'
        self.assertNotEqual(self.catalog.cpu_opponents()[0]['name'], 'changed')
