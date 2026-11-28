"""Card hints follow native objects, resets, and MultiStringMaster counts."""
import struct
import unittest

from services.game.card_hints import annotate_card_hints, card_hints_snapshot, update_card_hints
from services.game.catalog import Catalog
from .resources import resource_config


def hint(at, kind, value):
    return bytes(at) + bytes([kind]) + struct.pack('<i', value)


def move(source, destination):
    return struct.pack('<I', 89631139) + bytes(source) + bytes(destination) + bytes(4)


class CardHintBoundaryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.records = []

    def apply(self, kind, payload, *, zones=(), counts=None):
        update_card_hints(kind, payload, self.records, self.catalog, zones=zones, zone_counts=counts)

    def read(self, at):
        card = {'player': at[0], 'location': at[1], 'sequence': at[2]}
        if at[1] & 128:
            card['value'] = at[3]
        return card_hints_snapshot(self.records, card)

    def test_numeric_card_race_and_attribute_replace_only_their_own_records(self):
        at = (0, 4, 0, 1)
        for kind, value in ((1, -3), (2, 89631139), (3, 8192), (4, 16), (5, 17), (2, 46986414)):
            self.apply(160, hint(at, kind, value))
        actual = self.read(at)
        self.assertEqual([(entry['type'], entry['value']) for entry in actual], [(3, 8192), (4, 16), (5, 17), (2, 46986414)])
        self.assertEqual([entry['text'] for entry in actual], ['种族记录：龙族', '属性记录：光', '数字记录：17', '卡片记录：黑魔术师'])

    def test_description_add_remove_counts_duplicates_without_affecting_other_records(self):
        at = (0, 8, 0, 1)
        description = 43711255 << 4
        self.apply(160, hint(at, 2, 89631139))
        for _ in range(2):
            self.apply(160, hint(at, 6, description))
        actual = self.read(at)
        self.assertEqual(actual[1]['count'], 2)
        self.assertTrue(actual[1]['text'].endswith('*2'))
        self.apply(160, hint(at, 7, description))
        self.assertEqual(len(self.read(at)), 2)
        self.assertEqual(self.read(at)[1].get('count', 1), 1)
        self.assertFalse(self.read(at)[1]['text'].endswith('*2'))
        self.apply(160, hint(at, 7, description))
        self.assertEqual([(entry['type'], entry['value']) for entry in self.read(at)], [(2, 89631139)])
        self.apply(160, hint(at, 7, description))
        self.assertEqual(len(self.read(at)), 1)

    def test_same_name_copies_keep_separate_records_during_same_zone_move_and_swap(self):
        first, second = (0, 4, 0, 1), (0, 4, 1, 1)
        self.apply(160, hint(first, 2, 89631139))
        self.apply(160, hint(second, 2, 46986414))
        self.apply(50, move(first, (1, 4, 2, 1)))
        self.assertFalse(self.read(first))
        self.assertEqual(self.read((1, 4, 2, 1))[0]['value'], 89631139)
        swap = struct.pack('<I', 89631139) + bytes((1, 4, 2, 1)) + struct.pack('<I', 89631139) + bytes(second)
        self.apply(55, swap)
        self.assertEqual(self.read(second)[0]['value'], 89631139)
        self.assertEqual(self.read((1, 4, 2, 1))[0]['value'], 46986414)

    def test_location_change_facedown_position_flip_summoning_and_new_field_clear_records(self):
        for kind, payload in ((50, move((0, 4, 0, 1), (0, 16, 0, 1))),
                              (50, move((0, 4, 0, 1), (0, 4, 1, 8))),
                              (53, struct.pack('<I', 89631139) + bytes((0, 4, 0, 1, 8))),
                              (64, struct.pack('<I', 89631139) + bytes((0, 4, 0, 1))),
                              (4, b''), (162, b'')):
            with self.subTest(kind=kind, payload=payload.hex()):
                self.records = []
                self.apply(160, hint((0, 4, 0, 1), 2, 46986414))
                self.apply(kind, payload)
                self.assertEqual(self.records, [])

    def test_all_erase_data_shuffles_clear_participants_and_keep_unaffected_objects(self):
        for kind, payload, location in ((32, b'\x00', 1), (34, b'\x00', 1),
                                         (33, bytes([0, 1]) + struct.pack('<I', 89631139), 2),
                                         (39, bytes([0, 1]) + struct.pack('<I', 89631139), 64),
                                         (36, bytes([4, 1, 0, 4, 0, 8, 0, 4, 3, 8]), 4),
                                         (161, b'\x00', 2)):
            with self.subTest(kind=kind):
                self.records = []
                at = (0, location, 0, 8)
                self.apply(160, hint(at, 2, 89631139))
                self.apply(160, hint((1, location, 0, 8), 2, 46986414))
                self.apply(kind, payload)
                self.assertFalse(self.read(at))
                self.assertEqual(self.read((1, location, 0, 8))[0]['value'], 46986414)
        self.records = []
        self.apply(160, hint((0, 64, 1, 1), 2, 89631139))
        self.apply(39, bytes([0, 2]) + bytes(8))
        self.assertEqual(self.read((0, 64, 1, 1))[0]['value'], 89631139)

    def test_overlay_index_zero_two_and_host_are_distinct_and_survive_reindexing(self):
        host, first, third = (0, 4, 0, 1), (0, 132, 0, 0), (0, 132, 0, 2)
        self.apply(160, hint(host, 2, 43711255))
        self.apply(160, hint(first, 2, 89631139))
        self.apply(160, hint(third, 2, 46986414))
        self.apply(50, move(first, (0, 16, 0, 1)))
        self.assertFalse(self.read(first))
        self.assertEqual(self.read((0, 132, 0, 1))[0]['value'], 46986414)
        self.assertEqual(self.read(host)[0]['value'], 43711255)
        self.apply(50, move(host, (1, 4, 3, 1)))
        self.assertEqual(self.read((1, 132, 3, 1))[0]['value'], 46986414)
        card = annotate_card_hints(self.records, {'player': 1, 'location': 4, 'sequence': 3,
                                                 'materials': [100, 200]})
        self.assertEqual(card['materials'], [100, 200])
        self.assertEqual(card['material_hints'][0]['index'], 1)
        self.assertEqual(card['material_hints'][0]['card_hints'][0]['value'], 46986414)
        self.assertEqual(card['card_hints'][0]['value'], 43711255)
        self.apply(36, bytes([4, 1, 1, 4, 3, 8]) + bytes(4))
        self.assertEqual(self.records, [])

    def test_draw_clears_departing_deck_cards_and_ordered_compaction_keeps_other_instances(self):
        self.apply(160, hint((0, 1, 2, 8), 1, 17))
        self.apply(160, hint((0, 2, 0, 1), 1, 42))
        self.apply(160, hint((0, 2, 1, 1), 1, 99))
        self.apply(90, bytes([0, 1]) + struct.pack('<I', 89631139), counts={(0, 1): 3, (0, 2): 1})
        self.assertFalse(self.read((0, 1, 2, 8)))
        self.assertEqual(self.read((0, 2, 1, 1))[0]['value'], 99)
        self.apply(50, move((0, 2, 0, 1), (0, 16, 0, 1)))
        self.assertEqual(self.read((0, 2, 0, 1))[0]['value'], 99)
        self.assertFalse(self.read((0, 16, 0, 1)))

    def test_disclosed_set_shuffle_moves_material_records_but_erases_the_host(self):
        self.apply(160,hint((0,4,0,8),2,43711255))
        self.apply(160,hint((0,132,0,2),2,89631139))
        self.apply(36,bytes([4,1,0,4,0,8,0,4,3,8]))
        self.assertFalse(self.read((0,4,0,8)))
        self.assertFalse(self.read((0,4,3,8)))
        self.assertEqual(self.read((0,132,3,2))[0]['value'],89631139)

    def test_grave_compaction_before_swap_does_not_replace_the_saved_instance_type(self):
        zones=[{'grave':[{'sequence':0,'type':17}, {'sequence':1,'type':0x800001}],
                'extra':[]},{}]
        self.apply(160,hint((0,16,1,1),2,89631139),zones=zones)
        self.apply(50,move((0,16,0,1),(0,32,0,1)),zones=zones)
        # This is still the previous complete query: its old sequence zero
        # belongs to the other card, not the just-compacted hinted Xyz.
        self.apply(35,b'\x00',zones=zones)
        self.apply(32,b'\x00')
        self.assertEqual(self.records[0]['at']['location'],64)
        self.assertEqual(self.records[0]['hints'][0]['value'],89631139)

    def test_incomplete_query_rows_keep_materials_without_binding_or_leaking_hint_records(self):
        self.apply(160,hint((0,4,0,1),2,89631139))
        self.apply(160,hint((0,132,0,0),2,46986414))
        for partial in ({}, {'player':0}, {'player':0,'sequence':0},
                        {'player':0,'location':4}, {'player':0,'location':None,'sequence':0},
                        {'player':0,'location':'4','sequence':0},
                        {'player':0,'location':132,'sequence':0}):
            with self.subTest(partial=partial):
                card={**partial,'materials':[100,200],'card_hints':[{'text':'stale'}],
                      'material_hints':[{'index':0,'card_hints':[{'text':'stale'}]}]}
                self.assertEqual(annotate_card_hints(self.records,card),{**partial,'materials':[100,200]})
                self.assertEqual(card_hints_snapshot(self.records,card),[])
