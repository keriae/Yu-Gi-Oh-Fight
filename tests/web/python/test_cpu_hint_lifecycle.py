"""Multi-zone transport preserves the pinned executor's actual hint lifetime."""
import base64
import struct
import unittest

from services.game import cpu
from services.game.catalog import Catalog
from .resources import resource_config


class NativeWindBotHintLifecycle(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())
        try:
            cpu.native_command({})
        except ValueError as error:
            raise unittest.SkipTest(str(error))

    def setUp(self):
        deck = self.catalog.deck('blue-eyes')
        initial = bytes([4, 0, 5]) + struct.pack(
            '<iiHHHH', 8000, 8000, len(deck['main']), len(deck['extra']),
            len(deck['main']), len(deck['extra']))
        self.client = cpu._CpuClient({
            'side': 0, 'executor': 'Brave', 'seed': 123,
            'initial_packet': base64.b64encode(initial).decode('ascii'),
            'catalog': self.catalog, 'deck': deck, 'client_dir': self.catalog.client,
        })
        self.addCleanup(self.client.close)
        # The original Brave executor prefers extra monster zones for Almiraj;
        # without that card hint it prefers main zones 1 and 3 on this board.
        self.hint = bytes([2, 3, 0]) + struct.pack('<I', 60303245)
        available = (1 << 1) | (1 << 3) | (1 << 5) | (1 << 6)
        self.place = bytes([18, 0, 2]) + struct.pack('<I', ~available & 0xffffffff)

    def feed(self, *packets):
        result = self.client._rpc({
            'command': 'feed',
            'packets': [base64.b64encode(packet).decode('ascii') for packet in packets],
        })
        self.assertFalse(result.get('surrendered'))
        return [base64.b64decode(response) for response in result['responses']]

    def test_immediate_hint_applies_to_every_selected_zone(self):
        self.assertEqual(self.feed(self.hint, self.place), [bytes([0, 4, 6, 0, 4, 5])])

    def test_yes_no_preserves_hint_between_feed_requests(self):
        self.assertEqual(self.feed(self.hint), [])
        self.assertEqual(len(self.feed(bytes([13, 0]) + struct.pack('<I', 1))), 1)
        self.assertEqual(self.feed(self.place), [bytes([0, 4, 6, 0, 4, 5])])

    def test_option_preserves_hint_for_subsequent_multi_zone_prompt(self):
        self.assertEqual(self.feed(self.hint), [])
        self.assertEqual(self.feed(bytes([14, 0, 1]) + struct.pack('<I', 1)), [bytes(4)])
        self.assertEqual(self.feed(self.place), [bytes([0, 4, 6, 0, 4, 5])])

    def test_new_phase_clears_hint_for_every_selected_zone(self):
        self.assertEqual(self.feed(self.hint), [])
        self.assertEqual(self.feed(bytes([41]) + struct.pack('<H', 4)), [])
        self.assertEqual(self.feed(self.place), [bytes([0, 4, 1, 0, 4, 3])])


if __name__ == '__main__':
    unittest.main()
