import json
import struct
import unittest

from services.game.presentation import public_presentation, presentation_snapshot


class HandShufflePresentationTests(unittest.TestCase):
    def test_native_shuffle_slots_keep_private_codes_only_after_owner_opt_in(self):
        payload = bytes([1, 3]) + struct.pack('<III', 89631139, 14558127, 97268402)
        event = {'id': 42, **public_presentation(33, payload, [])[0]}
        self.assertEqual(event, {'id': 42, 'type': 'shuffle_hand', 'native_message': 33,
                                 'player': 1, 'count': 3, 'cards': [
                                     {'code': 0, 'player': 1, 'location': 2, 'sequence': i, 'position': 10}
                                     for i in range(3)]})
        for viewers in ([0], [1], []):
            self.assertEqual(presentation_snapshot([event], viewers), [event])
        self.assertEqual(presentation_snapshot([event], omniscient=True), [event])
        self.assertNotIn('89631139', json.dumps(event))
        private = public_presentation(33, payload, [], hand_identity=True)[0]
        self.assertEqual([card['code'] for card in presentation_snapshot([private], [1])[0]['cards']],
                         [89631139, 14558127, 97268402])
        for viewers in ([0], []):
            self.assertEqual(presentation_snapshot([private], viewers)[0]['cards'], event['cards'])
        self.assertEqual(presentation_snapshot([private], [1], hand_identity=False)[0]['cards'], event['cards'])


if __name__ == '__main__':
    unittest.main()
