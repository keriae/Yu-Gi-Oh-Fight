"""Desktop YRP3D and YRP2 ConfirmCards headers preserve the same playback."""
import json
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.duel import ZONES
from services.game.native_replay import load_academy_replay


def packet(kind, payload):
    return bytes([kind]) + struct.pack('<I', len(payload)) + payload


class NativeReplayConfirmationCompatibilityTests(unittest.TestCase):
    def load(self, confirmation):
        initial = struct.pack('<I', 8000) + bytes(7 + 8 + 6)
        source = packet(162, b'\x05' + initial * 2)
        source += b''.join(packet(6, bytes([player, location]))
                           for player in (0, 1) for location in ZONES.values())
        source += packet(31, confirmation) + packet(11, b'')
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'confirm.yrp3d'
            path.write_bytes(source)

            class Cards:
                def replay_source(self, identifier): return path, None
                def card(self, code): return {'code': code, 'name': f'Card {code}'}

            return load_academy_replay(Cards(), {'id': 'confirm', 'name': '确认卡片'})

    def test_old_and_new_headers_decode_identical_cards_and_native_locations(self):
        for count in (1, 4):
            with self.subTest(count=count):
                cards = b''.join(struct.pack('<I', 89631139 + index) + bytes([1, 2, index])
                                 for index in range(count))
                old = self.load(bytes([0, count]) + cards)
                new = self.load(bytes([0, 0, count]) + cards)
                self.assertEqual(old['frames'], new['frames'])
                event = old['events'][0]
                self.assertEqual((event['count'], event['list_only']), (count, count > 3))
                self.assertEqual([row['card']['code'] for row in event['cards']],
                                 [89631139 + index for index in range(count)])
                self.assertEqual([row['at'] for row in event['cards']],
                                 [{'player': 1, 'location': 2, 'sequence': index}
                                  for index in range(count)])

    def test_both_headers_keep_opponent_confirmation_private_in_normal_playback(self):
        code = 89631139
        card = struct.pack('<I', code) + bytes([0, 1, 0])
        for header in (bytes([1, 1]), bytes([1, 0, 1])):
            with self.subTest(header=header):
                replay = self.load(header + card)
                event = replay['events'][0]
                self.assertEqual((event['count'], event['cards']), (1, []))
                self.assertNotIn(str(code), json.dumps(replay['frames']))
                self.assertEqual(replay['omniscient_frames'][-1]['events'][0]['cards'][0]['card']['code'], code)
                self.assertNotIn('_viewers', json.dumps(replay))

    def test_truncated_or_extra_rows_cannot_be_misread_as_the_other_header(self):
        card = struct.pack('<I', 89631139) + bytes([0, 1, 0])
        for payload in (b'', b'\x00', bytes([0, 2]) + card,
                        bytes([0, 0, 2]) + card, bytes([0, 0, 1]) + card + b'\x00'):
            with self.subTest(payload=payload):
                with self.assertRaisesRegex(ValueError, '确认卡片长度'):
                    self.load(payload)


if __name__ == '__main__':
    unittest.main()
