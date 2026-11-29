"""Native signed sums, variable message frames and extended series declarations."""
import ctypes
from itertools import combinations, product
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt, announce_matches, frames, sum_valid
from .resources import native_config, resource_config
from .test_protocol_parity import ProtocolCatalog, card


def signed(value):
    return ctypes.c_int32(value).value


def native_sum(values, target, exact):
    """Independent translation of playerop.cpp's final response checks."""
    target = signed(target)
    if exact:
        def check(index, acc, opmin):
            if acc == 0 or index == len(values):
                return False
            first, second = values[index]
            if index == len(values) - 1:
                return ((acc == first and signed(acc + opmin) > first)
                        or (second != 0 and acc == second and signed(acc + opmin) > second))
            return ((acc > first and check(index + 1, acc - first, min(first, opmin)))
                    or (second > 0 and acc > second and check(index + 1, acc - second, min(second, opmin))))
        return bool(check(0, target, 0xffff))
    low, high, smallest = 0, 0, 0x7fffffff
    for first, second in values:
        minimum = second if second != 0 and second < first else first
        low = signed(low + minimum)
        high = signed(high + max(first, second))
        smallest = min(smallest, minimum)
    return high >= target and signed(low - smallest) < target


def sum_prompt(pairs, target, exact, minimum=0, maximum=3):
    def packed(pair):
        first, second = pair
        return (first | 0x80000000) if first > 65535 else first | second << 16
    payload = bytes([0 if exact else 1, 0]) + struct.pack('<I', target & 0xffffffff)
    payload += bytes([minimum, maximum, 0, len(pairs)])
    payload += b''.join(card(index, value=packed(pair)) for index, pair in enumerate(pairs))
    return Prompt(23, payload, ProtocolCatalog())


class SignedNativeSum(unittest.TestCase):
    def test_all_selected_material_checks_match_native_signed_arithmetic(self):
        pairs = [(0, 0), (0, 3), (1, 0), (4, 2), (1_500_000_000, 0), (2_147_483_600, 0)]
        targets = [0, 1, 3, 5, 7, 1_600_000_000, 2_147_483_600, 0xffffffff]
        for count in range(4):
            for values in product(pairs, repeat=count):
                for target in targets:
                    for exact in (True, False):
                        self.assertEqual(sum_valid(values, target, exact), native_sum(values, target, exact),
                                         (values, target, exact))

    def test_default_replaces_rejected_single_full_width_material(self):
        prompt = sum_prompt([(2_147_483_600, 0), (1_073_741_800, 0), (1_073_741_800, 0)],
                            2_147_483_600, True, 1, 2)
        with self.assertRaisesRegex(ValueError, '素材数值'):
            prompt.encode(['0'])
        self.assertEqual(prompt.default_ids(), ['1', '2'])
        self.assertEqual(prompt.encode(prompt.default_ids()), bytes([2, 1, 2]))

    def test_defaults_find_a_native_legal_subset_when_one_exists(self):
        pairs = [(0, 2), (1, 0), (4, 2), (1_500_000_000, 0), (1_600_000_000, 0), (2_147_483_600, 0)]
        for values in product(pairs, repeat=3):
            for target in (1, 5, 1_600_000_000, 2_147_483_600):
                for exact in (True, False):
                    legal = any(native_sum([values[i] for i in indices], target, exact)
                                for count in range(1, 4) for indices in combinations(range(3), count))
                    prompt = sum_prompt(values, target, exact, 1 if exact else 0)
                    ids = prompt.default_ids()
                    if legal:
                        self.assertTrue(native_sum([values[int(i)] for i in ids], target, exact),
                                        (values, target, exact, ids))
                        prompt.encode(ids)
                    else:
                        self.assertEqual(ids, [], (values, target, exact))

    def test_threshold_default_preserves_full_signed_accumulators(self):
        prompt = sum_prompt([(1_500_000_000, 0), (1_500_000_000, 0), (1_600_000_000, 0)],
                            1_600_000_000, False)
        with self.assertRaisesRegex(ValueError, '素材数值'):
            prompt.encode(['0', '1'])
        self.assertEqual(prompt.default_ids(), ['2'])
        self.assertEqual(prompt.encode(prompt.default_ids()), bytes([1, 2]))

    def test_threshold_zero_alternative_and_zero_target_have_native_defaults(self):
        alternative = sum_prompt([(0, 2)], 1, False)
        self.assertEqual(alternative.default_ids(), ['0'])
        self.assertEqual(alternative.encode(alternative.default_ids()), bytes([1, 0]))
        empty = sum_prompt([(1, 0)], 0, False)
        self.assertEqual(empty.default_ids(), [])
        self.assertEqual(empty.encode([]), bytes([0]))

    def test_signed_target_is_preserved_in_the_prompt(self):
        prompt = sum_prompt([(1, 0)], 0xffffffff, False)
        self.assertEqual(prompt.meta['target'], -1)
        self.assertEqual(prompt.encode([]), bytes([0]))


class NativeRemainingMessageFrames(unittest.TestCase):
    def test_nonprompt_variable_frames_preserve_the_next_native_message(self):
        # Layouts independently taken from ocgapi::query_field_info,
        # field::tag_swap and libduel's message writers. ReloadField's chain
        # list follows BOTH players, as in core output and DuelMessage.
        player = struct.pack('<I', 8000) + bytes([1, 1, 2, 0, 0, 0, 0, 0, 0])
        player += bytes([1, 8, 0, 0, 0, 0, 0, 0, 0]) + bytes([40, 5, 2, 1, 10, 2])
        cases = [
            (30, bytes([0, 2]) + card() + card(1)),
            (31, bytes([1, 1, 2]) + card() + card(1)),
            (33, bytes([0, 2]) + struct.pack('<II', 89631139, 46986414)),
            (36, bytes([8, 2]) + bytes([0, 8, 0, 8, 0, 8, 1, 8]) + bytes(8)),
            (39, bytes([1, 2]) + struct.pack('<II', 89631139, 46986414)),
            (42, bytes([1, 2]) + card() + card(1)),
            (80, bytes([0, 2]) + bytes([0, 4, 0, 1, 0, 4, 1, 1])),
            (81, bytes([1, 2]) + bytes([0, 4, 0, 1, 0, 4, 1, 1])),
            (83, bytes([2]) + bytes([0, 4, 0, 1, 0, 4, 1, 1])),
            (90, bytes([1, 2]) + struct.pack('<II', 89631139, 46986414)),
            (130, bytes([0, 3, 1, 0, 1])),
            (131, bytes([1, 3, 6, 3, 1])),
            (161, bytes([1, 40, 2, 1, 3]) + struct.pack('<I', 89631139) + bytes(5 * 4)),
            (162, bytes([5]) + player + player + bytes([2]) + bytes(2 * 15)),
        ]
        for kind in (163, 164):
            value = '原生消息'.encode('utf-8')
            cases.append((kind, struct.pack('<H', len(value)) + value + bytes([0])))
        following = bytes([13, 0]) + struct.pack('<I', 30)
        for kind, payload in cases:
            with self.subTest(kind=kind):
                self.assertEqual(list(frames(bytes([kind]) + payload + following)),
                                 [(kind, payload), (13, following[1:])])
                for end in range(len(payload)):
                    with self.assertRaises(ValueError):
                        list(frames(bytes([kind]) + payload[:end]))


class NativeAnnounceSetcode(unittest.TestCase):
    def test_extended_native_series_is_a_legal_announce_candidate(self):
        catalog = Catalog(resource_config())
        for code in (8512558, 55088578):
            self.assertTrue(announce_matches(catalog.card(code), [0x13a, 0x40000101]))
        for kind in (142, 144):
            prompt = Prompt(kind, bytes([0, 2]) + struct.pack('<II', 0x13a, 0x40000101), catalog)
            for code in (8512558, 55088578):
                action = next(a for a in prompt.actions if a['_response'] == code)
                self.assertEqual(prompt.encode([action['id']]), code)
                for name in catalog.native_set_names(catalog.card(code)):
                    self.assertIn(name, action['search_text'])

    def test_extended_series_announcement_advances_the_installed_core(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local code=Duel.AnnounceCard(tp,0x13a,OPCODE_ISSETCARD)
 Duel.Hint(HINT_NUMBER,tp,code)
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
        try:
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / 'extended-setcode.lua'
                source.write_text(script)
                catalog._puzzle_sources['protocol-extended-setcode'] = source
                for code in (8512558, 55088578):
                    with self.subTest(code=code):
                        room = engine.create_puzzle({'id': 'one', 'name': 'One'}, 'protocol-extended-setcode')
                        state = engine.snapshot(room, 'one')
                        activate = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                        state = engine.respond(room, 'one', state['prompt']['id'], [activate['id']])
                        for _ in range(8):
                            if state['prompt']['kind'] != 16:
                                break
                            passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                            state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                        self.assertEqual(state['prompt']['kind'], 142)
                        action = next(a for a in state['prompt']['actions'] if a['card']['code'] == code)
                        state = engine.respond(room, 'one', state['prompt']['id'], [action['id']])
                        self.assertEqual(state['prompt']['kind'], 13)
                        self.assertIn('宣言数字 · ' + str(code), state['log'])
                        self.assertFalse(engine.core.errors)
        finally:
            engine.close()


class InstalledNativeSignedSum(unittest.TestCase):
    def test_valid_defaults_advance_the_core_after_native_boundary_checks(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        cases = [
            ('exact-int32', True, 2_147_483_600,
             [0x80000000 + 2_147_483_600, 0x80000000 + 1_073_741_800, 0x80000000 + 1_073_741_800],
             ['0'], ['1', '2'], 2),
            ('threshold-int32', False, 1_600_000_000,
             [0x80000000 + 1_500_000_000, 0x80000000 + 1_500_000_000, 0x80000000 + 1_600_000_000],
             ['0', '1'], ['2'], 1),
            ('threshold-zero-alternative', False, 1, [2 << 16, 2 << 16, 2 << 16],
             None, ['0'], 1),
            ('threshold-zero-target', False, 0, [1, 1, 1], None, [], 0),
        ]
        try:
            with tempfile.TemporaryDirectory() as folder:
                for key, exact, target, values, rejected, expected, selected_count in cases:
                    with self.subTest(case=key):
                        operation = 'SelectWithSumEqual' if exact else 'SelectWithSumGreater'
                        bounds = ',1,2' if exact else ''
                        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_MZONE,2,POS_FACEUP_ATTACK)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 local values={%s}
 local selected=g:%s(tp,function(c) return values[c:GetSequence()+1] end,%d%s)
 Duel.Hint(HINT_NUMBER,tp,selected:GetCount())
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
''' % (','.join(map(str, values)), operation, target, bounds)
                        source = Path(folder) / (key + '.lua')
                        source.write_text(script)
                        catalog._puzzle_sources[key] = source
                        room = engine.create_puzzle({'id': 'one', 'name': 'One'}, key)
                        state = engine.snapshot(room, 'one')
                        activate = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                        state = engine.respond(room, 'one', state['prompt']['id'], [activate['id']])
                        for _ in range(8):
                            if state['prompt']['kind'] != 16:
                                break
                            passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                            state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                        # MDPro3 immediately confirms the empty zero-target
                        # sum; other boundary cases still need a selection.
                        self.assertEqual(state['prompt']['kind'], 13 if target == 0 else 23)
                        query = engine.core.lib.query_field_info
                        query.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
                        query.restype = ctypes.c_int32
                        buffer = ctypes.create_string_buffer(65536)
                        length = query(engine.duels[room]['pointer'], buffer)
                        wire = buffer.raw[:length]
                        self.assertEqual(list(frames(wire)), [(162, wire[1:])])
                        if target != 0:
                            prompt = engine.duels[room]['prompt']
                            if rejected is not None:
                                with self.assertRaisesRegex(ValueError, '素材数值'):
                                    prompt.encode(rejected)
                            self.assertEqual(prompt.default_ids(), expected)
                            state = engine.respond(room, 'one', prompt.id, prompt.default_ids())
                        self.assertEqual(state['prompt']['kind'], 13)
                        self.assertIn('宣言数字 · ' + str(selected_count), state['log'])
                        self.assertEqual(state['status'], 'playing')
                        self.assertFalse(engine.core.errors)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
