"""Check native deck ordering against MDPro3 CoreWrapper.AddDeck."""
import ctypes
import struct
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine, NativeRuntime
from .resources import native_config, resource_config


class NativeInitializationTests(unittest.TestCase):
    def test_extra_sequence_matches_mdpro3_insertion_order_for_both_players(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        try:
            deck = catalog.deck('blue-eyes')
            players = [{'id': 'one', 'name': 'One', 'deck': deck},
                       {'id': 'two', 'name': 'Two', 'deck': deck}]
            for no_shuffle in (False, True):
                with self.subTest(no_shuffle=no_shuffle):
                    room = engine.create(players, settings={'seed': 42, 'no_shuffle': no_shuffle})
                    try:
                        # Native queries preserve the sequence used by engine
                        # selection packets, including duplicate card codes.
                        for side in (0, 1):
                            extra = engine.duels[room]['zones'][side]['extra']
                            self.assertEqual([card['code'] for card in extra], deck['extra'])
                            self.assertEqual([card['sequence'] for card in extra], list(range(len(deck['extra']))))
                    finally:
                        engine.close(room)
        finally:
            engine.close()


class NativeQueryBoundariesTests(unittest.TestCase):
    def query(self, data):
        runtime = NativeRuntime.__new__(NativeRuntime)
        runtime.activate = lambda: None

        def field(pointer, player, location, flags, buffer, use_cache):
            raw = data if location == 4 else b''
            ctypes.memmove(buffer, raw, len(raw))
            return len(raw)

        runtime.query_field = field
        return runtime.zones(None, 0)['monster']

    def test_truncated_query_cannot_borrow_values_from_the_next_card(self):
        empty = struct.pack('<I', 4)
        for data in (b'\x00', struct.pack('<I', 7) + b'abc',
                     struct.pack('<III', 12, 1 | 256, 89631139) + empty,
                     struct.pack('<IIII', 16, 1 | 0x10000, 89631139, 1) + empty,
                     struct.pack('<III', 12, 0x1000000 | 1, 89631139),
                     struct.pack('<IIII', 16, 1, 89631139, 123)):
            with self.subTest(data=data), self.assertRaises(ValueError):
                self.query(data)

    def test_query_keeps_empty_slot_sequence_signed_values_and_overlay_array(self):
        mask = 1 | 2 | 256 | 512 | 0x10000 | 0x100000 | 0x800000
        fields = (89631139, 0x01010400, 0xffffffff, 0xfffffffe, 2, 46986414, 46986414, 3, 0x41)
        raw = struct.pack('<I', 4) + struct.pack('<II' + 'I' * len(fields), 8 + 4 * len(fields), mask, *fields)
        self.assertEqual(self.query(raw), [{'player': 0, 'location': 4, 'sequence': 1,
                                          'code': 89631139, 'position': 1, 'atk': -1, 'def': -2,
                                          'materials': [46986414, 46986414], 'link': 3, 'link_marker': 0x41}])
