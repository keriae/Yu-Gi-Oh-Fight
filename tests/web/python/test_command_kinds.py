"""MDPro3 command buttons retain independent native response indices."""
import struct
import unittest

from services.game.protocol import Prompt, frames


class CommandCatalog:
    def card(self, code):
        return {'code': code, 'name': 'Pendulum card', 'type': 0x1000001}

    def effect(self, description):
        return str(description)


def card(sequence=0, location=4, tail=None):
    wire = struct.pack('<IBBB', 100001, 0, location, sequence)
    return wire if tail is None else wire + bytes([tail])


class CommandKindTests(unittest.TestCase):
    def test_idle_pendulum_activation_and_effects_keep_their_native_indices(self):
        descriptors = (1160, 1600016, 1600017)
        payload = bytes([0, 0, 0, 0, 0, 0, len(descriptors)])
        payload += b''.join(card(location=2) + struct.pack('<I', value)
                            for value in descriptors)
        payload += bytes([1, 1, 0])
        prompt = Prompt(11, payload, CommandCatalog())

        self.assertEqual(prompt.actions[0]['command_kind'], 'set_pendulum')
        self.assertEqual([action['card'] for action in prompt.actions[:3]],
                         [prompt.actions[0]['card']] * 3)
        for index, descriptor in enumerate(descriptors):
            with self.subTest(index=index):
                action = prompt.actions[index]
                self.assertEqual(action['kind'], 'activate')
                self.assertEqual(action['_effect_id'], descriptor)
                self.assertEqual(prompt.encode([action['id']]), (index << 16) | 5)
                if index:
                    self.assertNotIn('command_kind', action)
        self.assertEqual(prompt.encode(['3']), 6)
        self.assertEqual(prompt.encode(['4']), 7)
        self.assertEqual(list(frames(bytes([11]) + payload + bytes([13, 0]) + struct.pack('<I', 30))),
                         [(11, payload), (13, bytes([0]) + struct.pack('<I', 30))])

    def test_battle_descriptor_1160_stays_a_normal_activation(self):
        payload = bytes([0, 1]) + card() + struct.pack('<I', 1160)
        payload += bytes([1]) + card(tail=0) + bytes([1, 1])
        prompt = Prompt(10, payload, CommandCatalog())

        self.assertEqual(prompt.actions[0]['kind'], 'activate')
        self.assertEqual(prompt.actions[0]['_effect_id'], 1160)
        self.assertNotIn('command_kind', prompt.actions[0])
        self.assertEqual(prompt.encode(['0']), 0)
        self.assertEqual(prompt.encode(['1']), 1)
        self.assertEqual(prompt.encode(['2']), 2)
        self.assertEqual(prompt.encode(['3']), 3)

    def test_field_effects_and_attacks_encode_separate_responses(self):
        payload = bytes([0, 2])
        payload += card() + struct.pack('<I', 1600016)
        payload += card() + struct.pack('<I', 1600017)
        payload += bytes([2]) + card(tail=0) + card(sequence=1, tail=1) + bytes([0, 1])
        prompt = Prompt(10, payload, CommandCatalog())

        self.assertEqual([action['kind'] for action in prompt.actions[:4]],
                         ['activate', 'activate', 'attack', 'attack'])
        self.assertEqual(prompt.actions[0]['card'], prompt.actions[1]['card'])
        self.assertEqual(prompt.actions[2]['card']['sequence'], 0)
        self.assertEqual(prompt.actions[3]['card']['sequence'], 1)
        self.assertFalse(prompt.actions[2]['direct'])
        self.assertTrue(prompt.actions[3]['direct'])
        for action_id, response in (('0', 0), ('1', 1 << 16), ('2', 1), ('3', (1 << 16) | 1)):
            with self.subTest(action_id=action_id):
                self.assertEqual(prompt.encode([action_id]), response)
        with self.assertRaises(ValueError):
            prompt.encode(['0', '2'])


if __name__ == '__main__':
    unittest.main()
