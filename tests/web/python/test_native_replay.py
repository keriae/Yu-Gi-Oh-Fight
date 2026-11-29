"""Verify real academy packet recordings, field identities and teaching markers."""
from .resources import resource_config
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from shared.paths import CONTENT
from services.game.native_replay import load_academy_replay, packets, query_rows


class NativeReplayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def test_all_installed_academy_recordings_preserve_real_native_fields(self):
        proof = json.loads((CONTENT / 'deck-academy/native-full-replay-proof.json').read_text())
        expected = {entry['id']: entry for entry in proof['decks']}
        lessons = [deck for deck in self.catalog.starter_decks() if deck.get('steps')]
        self.assertEqual(len(lessons), 52)
        for deck in lessons:
            with self.subTest(deck=deck['id']):
                self.assertTrue(deck['practice_available'])
                self.assertTrue(deck['replay_available'])
                result = load_academy_replay(self.catalog, deck)
                recording = expected[deck['id']]
                self.assertEqual(result['native_frame_count'], recording['frames'])
                self.assertEqual(result['source_sha256'], recording['replay_sha256'])
                self.assertEqual(result['source_format'], 'yrp3d')
                first, last = result['frames'][0], result['frames'][-1]
                self.assertEqual([card['code'] for card in first['players'][0]['zones']['hand']], deck['starter_hand'])
                self.assertEqual(len(first['players'][0]['zones']['deck']), len(deck['main']) - 5)
                self.assertEqual(len(first['players'][0]['zones']['extra']), len(deck['extra']))
                self.assertTrue(all(card['code'] == 0 for frame in result['frames'] for card in frame['players'][1]['zones']['hand']))
                self.assertTrue(all(frame['prompt'] is None for frame in result['frames']))
                self.assertEqual(last['native_frame'], recording['frames'] - 1)
                self.assertEqual(last['status'], 'finished')
                markers = [step['frame_index'] for step in result['steps']]
                self.assertEqual(markers, sorted(markers))
                for step in result['steps']:
                    self.assertGreaterEqual(result['frames'][step['frame_index']]['native_frame'], step['replay_frame'])
                for name, location in (('monster', 4), ('spell', 8), ('grave', 16), ('banished', 32), ('extra', 64)):
                    rows = [row for row in recording['native_final_queries'][f'0:{location}'] if row]
                    cards = last['players'][0]['zones'][name]
                    self.assertEqual([card['code'] for card in cards], [row['code'] for row in rows])
                    self.assertEqual([card.get('materials', []) for card in cards], [row.get('overlay', []) for row in rows])

    def test_packet_and_query_readers_reject_truncation_and_unknown_layouts(self):
        for data in (b'', b'\xa2\x01', b'\xa2\x03\x00\x00\x00\x00', b'\x01\x00\x00\x00\x00'):
            with self.subTest(data=data), self.assertRaises(ValueError):
                packets(data)
        for data in (b'\x01', struct.pack('<I', 7), struct.pack('<II', 8, 1), struct.pack('<II', 8, 0x10000000)):
            with self.subTest(query=data), self.assertRaises(ValueError):
                query_rows(data, 0, 4)
        # Signed ATK/DEF and flag-only IsPublic match the old native ABI.
        row = struct.pack('<IIIII', 20, 1 | 256 | 512 | 1048576, 89631139, 0xffffffff, 0xfffffffe)
        card = query_rows(row, 0, 4)[0]
        self.assertEqual((card['code'], card['atk'], card['def']), (89631139, -1, -2))

    def test_modified_teaching_file_is_rejected_before_decoding(self):
        deck = self.catalog.deck('ryzeal')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'changed.yrp3d'
            path.write_bytes(b'changed')
            class ChangedCatalog:
                def replay_source(self, identifier):
                    return path, '0' * 64
            with self.assertRaisesRegex(ValueError, '校验值'):
                load_academy_replay(ChangedCatalog(), deck)

    def test_public_player_hints_and_summon_counts_survive_native_replay(self):
        def packet(kind, payload): return bytes([kind]) + struct.pack('<I', len(payload)) + payload
        lp = struct.pack('<I', 8000) + bytes(7 + 8 + 6)
        data = packet(162, b'\x05' + lp * 2)
        for player in (0, 1):
            for location in (1, 2, 4, 8, 16, 32, 64):
                data += packet(6, bytes([player, location]) + struct.pack('<I', 4))
        code = 89631139
        data += packet(41, struct.pack('<H', 8))
        data += packet(165, struct.pack('<BBi', 0, 6, code << 4))
        data += packet(60, struct.pack('<I', code) + bytes([0, 4, 0, 1]))
        data += packet(62, struct.pack('<I', code) + bytes([1, 4, 0, 1]))
        data += packet(64, struct.pack('<I', 46986414) + bytes([1, 4, 1, 8]))
        data += packet(165, struct.pack('<BBi', 1, 6, code << 4))
        data += packet(91, b'\x00' + struct.pack('<I', 7000))
        data += packet(92, b'\x00' + struct.pack('<I', 6000))
        data += packet(41, struct.pack('<H', 32))
        data += packet(41, struct.pack('<H', 128))
        data += packet(11, b'')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'hints.yrp3d'; path.write_bytes(data)
            class FixtureCatalog:
                def replay_source(self, identifier): return path, None
                def card(inner, identifier): return self.catalog.card(identifier)
            result = load_academy_replay(FixtureCatalog(), {'id': 'hints', 'name': 'Public hints'})
            self.assertEqual(result['attached_effects'][0]['owner'], 3)
            self.assertEqual(result['attached_effects'][0]['code'], code)
            self.assertEqual(result['initial_lp'], [8000, 8000])
            self.assertEqual(result['phase_code'], 128)
            self.assertEqual(result['players'][0]['lp'], 7000)
            self.assertEqual([event['resulting_lp'] for event in result['events'] if event['type'] in ('damage', 'recover')], [1000, 7000])
            self.assertEqual([event['phase_code'] for event in result['events'] if event['type']=='phase'], [8, 32, 128])
            summons = [event for event in result['events'] if event['type'] == 'summon']
            self.assertEqual([event['card']['code'] for event in summons if 'card' in event], [code, code])
            self.assertEqual(summons[0]['card']['position'], 1)
            self.assertEqual(summons[2]['position'], 8)
            self.assertNotIn('card', summons[2])
            self.assertNotIn('46986414', json.dumps(result['events']))
            self.assertEqual([(p['summon_count'], p['special_summon_count']) for p in result['players']], [(1, 0), (0, 1)])


class SyntheticNativeReplayEventsTests(unittest.TestCase):
    def test_question_replay_blocks_only_grave_inspection_without_removing_public_cards(self):
        from services.game.duel import ZONES
        def packet(kind, payload): return bytes([kind]) + struct.pack('<I', len(payload)) + payload
        lp = struct.pack('<I', 8000) + bytes(7 + 8 + 6)
        data = packet(162, b'\x05' + lp * 2)
        for player in (0, 1):
            for location in ZONES.values():
                row = (struct.pack('<IIII', 16, 3, 46986414, 1 | 16 << 8 | 1 << 24)
                       if (player, location) == (1, 16) else b'')
                data += packet(6, bytes([player, location]) + row)
        data += packet(165, struct.pack('<BBi', 0, 6, 38723936)) + packet(11, b'')
        data += packet(165, struct.pack('<BBi', 0, 7, 38723936)) + packet(11, b'')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'question.yrp3d'; path.write_bytes(data)
            class Cards:
                def replay_source(self, identifier): return path, None
                def card(self, code): return {'code': code, 'name': 'Public grave card', 'image': '/art'}
            result = load_academy_replay(Cards(), {'id': 'question', 'name': 'Question'})
        self.assertEqual([frame['board'].get('cannot_check_grave', False) for frame in result['frames']],
                         [False, True, False])
        self.assertTrue(all(frame['players'][1]['zones']['grave'][0]['code'] == 46986414
                            for frame in result['frames']))

    def test_target_refs_follow_native_moves_and_persist_without_target_event_history(self):
        from services.game.duel import ZONES
        def packet(kind, payload): return bytes([kind]) + struct.pack('<I',len(payload)) + payload
        def gps(player, location, sequence): return bytes([player,location,sequence,1])
        def row(player, location, sequence):
            position=player | location<<8 | sequence<<16 | 1<<24
            return struct.pack('<IIII',16,3,46986414,position)
        def queries(areas):
            return b''.join(packet(6,bytes([player,location])+b''.join(row(player,location,sequence) for sequence in areas.get((player,location),())))
                            for player in (0,1) for location in ZONES.values())
        lp=struct.pack('<I',8000)+bytes(7+8+6)
        initial={(1,4):[0,1],(1,16):[0,1]}
        final={(1,4):[1],(1,16):[0,1],(1,2):[0]}
        data=packet(162,b'\x05'+lp*2)+queries(initial)
        data+=packet(83,b'\x01'+gps(1,4,0))
        for source,destination in ((gps(1,4,0),gps(1,16,2)),(gps(1,16,0),gps(1,2,0))):
            data+=packet(50,struct.pack('<I',46986414)+source+destination+struct.pack('<I',0))
        data+=queries(final)
        data+=b''.join(packet(94,b'\x00'+struct.pack('<I',8000)) for _ in range(66))+queries(final)+packet(11,b'')
        data+=packet(74,b'')+packet(11,b'')
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'target-moves.yrp3d'; path.write_bytes(data)
            class Cards:
                def replay_source(self, identifier): return path,None
                def card(self, code): return {'code':code,'name':'Same named card','image':'/art'}
            result=load_academy_replay(Cards(),{'id':'target-moves','name':'Target moves'})
        self.assertEqual(result['frames'][1]['target_refs'],[{'player':1,'location':16,'sequence':1}])
        for frame in result['frames'][2:-1]:
            self.assertFalse(any(event['type']=='targets' for event in frame['events']))
            self.assertEqual(frame['target_refs'],[{'player':1,'location':16,'sequence':1}])
        self.assertEqual(result['target_refs'],[])
        self.assertEqual(result['frames'][-1]['target_refs'],[])
        self.assertEqual([frame['target_refs'] for frame in result['frames']],
                         [frame['target_refs'] for frame in result['omniscient_frames']])
        self.assertTrue(all(set(ref)=={'player','location','sequence'} for frame in result['frames'] for ref in frame['target_refs']))

    def test_target_refs_follow_draw_using_recorded_pre_draw_zone_counts(self):
        from services.game.duel import ZONES
        def packet(kind,payload): return bytes([kind])+struct.pack('<I',len(payload))+payload
        def queries(deck_count,hand_count):
            result=b''
            for player in (0,1):
                for location in ZONES.values():
                    count=deck_count if (player,location)==(0,1) else hand_count if (player,location)==(0,2) else 0
                    rows=b''.join(struct.pack('<IIII',16,3,89631139,player|location<<8|sequence<<16|1<<24) for sequence in range(count))
                    result+=packet(6,bytes([player,location])+rows)
            return result
        lp=struct.pack('<I',8000)+bytes(7+8+6)
        private_draw_code=987654321
        data=packet(162,b'\x05'+lp*2)+queries(3,1)
        data+=packet(83,bytes([1,0,1,2,1]))+packet(90,b'\x00\x01'+struct.pack('<I',private_draw_code))
        data+=queries(2,2)+packet(11,b'')
        with tempfile.TemporaryDirectory() as directory:
            path=Path(directory)/'target-draw.yrp3d'; path.write_bytes(data)
            class Cards:
                def replay_source(self, identifier): return path,None
                def card(self, code): return {'code':code,'name':'Known query card','image':'/art'}
            result=load_academy_replay(Cards(),{'id':'target-draw','name':'Target draw'})
        self.assertEqual(result['target_refs'],[{'player':0,'location':2,'sequence':1}])
        self.assertNotIn(str(private_draw_code),json.dumps(result))

    def test_native_private_confirmation_is_filtered_in_normal_and_preserved_in_full_replay(self):
        from services.game.duel import ZONES
        queries = [(6, bytes((player, location))) for player in (0, 1) for location in ZONES.values()]
        private_code = 89631139
        confirm = bytes([1, 0, 1]) + struct.pack('<I', private_code) + bytes([0, 1, 0])
        source = queries + [(31, confirm), (11, b'')]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'confirm.yrp3d'
            path.write_bytes(b'synthetic packets supplied by the test')
            class FakeCatalog:
                def replay_source(self, identifier): return path, None
                def card(self, code): return {'code': code, 'name': 'Confirmed card', 'image': '/art'}
            with patch('services.game.native_replay.packets', return_value=source), patch('services.game.native_replay.query_rows', return_value=[]):
                result = load_academy_replay(FakeCatalog(), {'id': 'synthetic', 'name': 'Synthetic replay'})
        normal = result['frames'][-1]['events'][0]
        full = result['omniscient_frames'][-1]['events'][0]
        self.assertEqual((normal['type'], normal['cards']), ('confirm', []))
        self.assertEqual(full['cards'][0]['card']['code'], private_code)
        self.assertEqual((normal['id'], normal['count']), (full['id'], full['count']))
        self.assertNotIn('_viewers', json.dumps(result))
        self.assertNotIn(str(private_code), json.dumps(result['frames']))

    def test_capture_keeps_complete_public_batch_and_only_recent_history_afterward(self):
        from services.game.duel import ZONES

        queries = [(6, bytes((player, location))) for player in (0, 1) for location in ZONES.values()]
        private_code = 987654321
        # The real native draw packet includes card IDs after its public count.
        # Those private bytes must never enter either public or full-frame events.
        draws = [(90, bytes((index % 2, 1)) + struct.pack('<I', private_code)) for index in range(160)]
        source = queries + draws + queries + [(11, b'')] + queries + [(11, b'')]
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'synthetic.yrp3d'
            path.write_bytes(b'synthetic packets supplied by the test')

            class FakeCatalog:
                def replay_source(self, identifier):
                    return path, None

                def card(self, code):
                    return {'code': code, 'name': 'Synthetic card', 'image': '/card-art/' + str(code)}

            with patch('services.game.native_replay.packets', return_value=source), \
                 patch('services.game.native_replay.query_rows', return_value=[]) as query:
                result = load_academy_replay(FakeCatalog(), {'id': 'synthetic', 'name': 'Synthetic replay'})
        self.assertEqual(query.call_count, 42)
        self.assertEqual([len(frame['events']) for frame in result['frames']], [0, 160, 64, 64])
        complete = result['frames'][1]['events']
        self.assertEqual([event['id'] for event in complete], list(range(1, 161)))
        self.assertTrue(all(set(event) == {'id', 'type', 'player', 'count'} and
                            event['type'] == 'draw' and event['count'] == 1 for event in complete))
        self.assertNotIn(str(private_code), json.dumps(complete))
        # Omniscient cards do not make the public event protocol omniscient.
        self.assertEqual(result['omniscient_frames'][1]['events'], complete)
        for frame in result['frames'][2:]:
            self.assertEqual(frame['events'], complete[-64:])
        self.assertEqual(result['events'], complete[-64:])
        self.assertFalse(result['frames_truncated'])


if __name__ == '__main__':
    unittest.main()
