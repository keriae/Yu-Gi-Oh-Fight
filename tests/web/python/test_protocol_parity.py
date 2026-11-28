"""Wire contracts from MDPro3 72fb92ad CoreWrapper and DuelMessage.

The response values are native indices, not card codes or browser positions.
The large-value regression also drives the installed core through a Lua effect.
"""
import struct
import tempfile
import tracemalloc
import unittest
from itertools import product
from pathlib import Path

from services.game.catalog import Catalog
from services.game.duel import DuelEngine, PROMPTS
from services.game.protocol import Prompt, frames, sum_valid
from .resources import native_config, resource_config


class ProtocolCatalog:
    cards = {89631139: {'code': 89631139, 'name': 'Blue-Eyes', 'alias': 0,
                        'type': 0x11, 'setcode': 0, 'race': 0x2000, 'attribute': 0x10}}

    def card(self, code):
        return self.cards.get(code, {'code': code, 'name': str(code)})

    def effect(self, description):
        return str(description)


def card(sequence=0, tail=None, value=None):
    data = struct.pack('<IBBB', 89631139, 0, 4, sequence)
    if tail is not None:
        data += bytes([tail])
    if value is not None:
        data += struct.pack('<I', value)
    return data


class NativeProtocolParity(unittest.TestCase):
    def test_every_prompt_frame_and_response_contract(self):
        # Each packet is followed by a Hint and another prompt. A wrong count
        # or GPS width must not consume the beginning of the following packet.
        cases = [
            (10, bytes([0, 1]) + card() + struct.pack('<I', 10) + bytes([1]) + card(tail=1) + bytes([1, 1]), ['1'], 1),
            (11, bytes([0, 0, 0, 0, 0, 0, 1]) + card() + struct.pack('<I', 10) + bytes([1, 1, 1]), ['0'], 5),
            (12, bytes([0]) + card(tail=1) + struct.pack('<I', 10), ['0'], 1),
            (13, bytes([0]) + struct.pack('<I', 10), ['1'], 0),
            (14, bytes([0, 2]) + struct.pack('<II', 10, 20), ['1'], 1),
            (15, bytes([0, 1, 1, 2, 2]) + card(tail=1) + card(1, tail=8), ['1'], bytes([1, 1])),
            (16, bytes([0, 2, 1]) + struct.pack('<II', 0, 0) + bytes([0, 0]) + card(tail=1) + struct.pack('<I', 10) + bytes([0, 1]) + card(1, tail=1) + struct.pack('<I', 20), ['1'], 1),
            (18, bytes([1, 2]) + struct.pack('<I', ~(1 | 256) & 0xffffffff), ['0', '1'], bytes([1, 4, 0, 1, 8, 0])),
            (19, bytes([1]) + struct.pack('<I', 89631139) + bytes([9]), ['1'], 8),
            (20, bytes([0, 0, 2, 2, 2]) + card(tail=1) + card(1, tail=2), ['1'], bytes([1, 1])),
            (21, bytes([0, 3]) + card() + card(1) + card(2), ['2', '0', '1'], bytes([1, 2, 0])),
            (22, bytes([0]) + struct.pack('<HHB', 0x10, 3, 2) + card() + struct.pack('<H', 1) + card(1) + struct.pack('<H', 3), ['0', '1', '1'], struct.pack('<HH', 1, 2)),
            (23, bytes([0, 0]) + struct.pack('<I', 8) + bytes([1, 2, 1]) + card(value=2 | 4 << 16) + bytes([2]) + card(1, value=4) + card(2, value=1), ['0'], bytes([2, 0, 0])),
            (24, bytes([0, 1]) + struct.pack('<I', ~(1 << 16) & 0xffffffff), ['0'], bytes([1, 4, 0])),
            (25, bytes([0, 3]) + card() + card(1) + card(2), ['1', '2', '0'], bytes([2, 0, 1])),
            (26, bytes([0, 0, 1, 1, 2, 1]) + card(tail=1) + bytes([1]) + card(1, tail=1), ['1'], bytes([1, 1])),
            (132, bytes([1]), ['2'], 3),
            (140, bytes([0, 2]) + struct.pack('<I', 0x201), ['0', '1'], 0x201),
            (141, bytes([0, 2]) + struct.pack('<I', 0x11), ['0', '1'], 0x11),
            (142, bytes([0, 1]) + struct.pack('<I', 1), ['0'], 89631139),
            (143, bytes([0, 2]) + struct.pack('<II', 0xffffffff, 7), ['1'], 1),
            (144, bytes([0, 1]) + struct.pack('<I', 1), ['0'], 89631139),
        ]
        self.assertEqual({kind for kind, *_ in cases}, set(PROMPTS))
        hint = struct.pack('<BBI', 3, 0, 512)
        following = struct.pack('<BI', 0, 30)
        for kind, payload, ids, response in cases:
            with self.subTest(kind=kind):
                wire = bytes([kind]) + payload + bytes([2]) + hint + bytes([13]) + following
                self.assertEqual(list(frames(wire)), [(kind, payload), (2, hint), (13, following)])
                prompt = Prompt(kind, payload, ProtocolCatalog())
                self.assertEqual(prompt.encode(ids), response)
                for boundary in range(1, len(payload)):
                    with self.assertRaises(ValueError):
                        list(frames(bytes([kind]) + payload[:boundary]))

    def test_both_native_sort_dialogs_require_an_order(self):
        for kind in (21, 25):
            with self.subTest(kind=kind):
                prompt = Prompt(kind, bytes([0, 2]) + card() + card(1), ProtocolCatalog())
                self.assertFalse(prompt.cancelable)
                self.assertFalse(any(action.get('kind') == 'cancel' for action in prompt.actions))
                with self.assertRaises(ValueError):
                    prompt.encode([])

    def test_legacy_response_capacity_is_checked_before_a_durable_command(self):
        payload = bytes([0, 0, 1, 64, 64]) + b''.join(card(i, tail=1) for i in range(64))
        prompt = Prompt(15, payload, ProtocolCatalog())
        prompt.id = 'room:1'
        engine = DuelEngine.__new__(DuelEngine)
        duel = {'players': [{'id': 'one'}, {'id': 'two'}], 'status': 'playing', 'prompt': prompt}
        engine.duels = {'room': duel}
        self.assertEqual(len(prompt.encode([str(i) for i in range(63)])), 64)
        with self.assertRaisesRegex(ValueError, '规则核心限制'):
            engine.validate_response('room', 'one', prompt.id, [str(i) for i in range(64)])
        self.assertEqual(duel['prompt'].id, 'room:1')
        self.assertEqual(duel['status'], 'playing')
        # Sort and zone payloads have no count byte; counter payloads use u16.
        sort = Prompt(25, bytes([0, 65]) + b''.join(card(i) for i in range(65)), ProtocolCatalog())
        with self.assertRaisesRegex(ValueError, '规则核心限制'):
            sort.encode([str(i) for i in range(65)])
        counter = Prompt(22, bytes([0]) + struct.pack('<HHB', 0x10, 1, 33) + b''.join(card(i) + struct.pack('<H', 1) for i in range(33)), ProtocolCatalog())
        with self.assertRaisesRegex(ValueError, '规则核心限制'):
            counter.encode(['0'])

    def test_exact_sum_matches_native_alternative_values_without_target_sized_allocation(self):
        # Independent exhaustive choices catch mixed alternative values and
        # ensure suffix pruning does not discard a legitimate native sum.
        pairs = [(1, 0), (2, 4), (5, 3)]
        for values in product(pairs, repeat=3):
            for target in range(1, 16):
                expected = any(sum(choice) == target for choice in product(*(set((a, b or a)) for a, b in values)))
                self.assertEqual(sum_valid(values, target, True), expected, (values, target))
        tracemalloc.start()
        try:
            self.assertTrue(sum_valid([(1_000_000_000, 0), (900_000_000, 0)], 1_900_000_000, True))
            self.assertFalse(sum_valid([(1_000_000_000, 0), (900_000_000, 0)], 1_900_000_001, True))
            self.assertLess(tracemalloc.get_traced_memory()[1], 1024 * 1024)
        finally:
            tracemalloc.stop()


class NativeLargeSum(unittest.TestCase):
    def test_full_31_bit_material_values_advance_the_installed_core(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 local selected=g:SelectWithSumEqual(tp,function(c) return 0x80000000+1000000000 end,1000000000,1,1)
 Duel.Hint(HINT_NUMBER,tp,selected:GetCount())
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
        try:
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / 'large-sum.lua'
                source.write_text(script)
                catalog._puzzle_sources['protocol-large-sum'] = source
                room = engine.create_puzzle({'id': 'one', 'name': 'One'}, 'protocol-large-sum')
                state = engine.snapshot(room, 'one')
                activate = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                state = engine.respond(room, 'one', state['prompt']['id'], [activate['id']])
                for _ in range(8):
                    if state['prompt']['kind'] != 16:
                        break
                    passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                    state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                self.assertEqual(state['prompt']['kind'], 23)
                self.assertEqual(state['prompt']['target'], 1_000_000_000)
                self.assertEqual(state['prompt']['actions'][0]['values'], (1_000_000_000, 0))
                state = engine.respond(room, 'one', state['prompt']['id'], ['0'])
                self.assertEqual(state['prompt']['kind'], 13)
                self.assertIn('宣言数字 · 1', state['log'])
                self.assertEqual(state['status'], 'playing')
                self.assertFalse(engine.core.errors)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
