"""Native sum shortcuts advance the core without changing real choices."""
from contextlib import contextmanager
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine, native_sum_auto_response
from services.game.protocol import Prompt
from .resources import native_config, resource_config


class WireCatalog:
    def card(self, code): return {'code': code, 'name': str(code)}
    def effect(self, description): return str(description)


def sum_prompt(values, target, *, mandatory=(), minimum=1, maximum=None, exact=True):
    def material(index, pair):
        first, second = pair
        packed = first | 0x80000000 if first > 65535 else first | second << 16
        return struct.pack('<IBBBI', 89631139, 0, 4, index, packed)
    payload = bytes([0 if exact else 1, 0]) + struct.pack('<I', target & 0xffffffff)
    payload += bytes([minimum, len(values) if maximum is None else maximum, len(mandatory)])
    payload += b''.join(material(index, pair) for index, pair in enumerate(mandatory))
    payload += bytes([len(values)])
    payload += b''.join(material(index + len(mandatory), pair) for index, pair in enumerate(values))
    return Prompt(23, payload, WireCatalog())


class NativeSumWireShortcuts(unittest.TestCase):
    def test_singleton_and_full_column_totals_send_native_count_and_indices(self):
        for values, target, expected in (
            ([(4, 0)], 4, bytes([1, 0])),
            ([(2, 0), (2, 0)], 4, bytes([2, 0, 1])),
            ([(2, 4), (2, 4)], 8, bytes([2, 0, 1])),
            ([(1_000_000_000, 0)], 1_000_000_000, bytes([1, 0])),
        ):
            with self.subTest(values=values, target=target):
                self.assertEqual(native_sum_auto_response(sum_prompt(values, target)), expected)

    def test_mandatory_only_selection_precedes_optional_materials(self):
        prompt = sum_prompt([(1, 0)], 4, mandatory=[(2, 4)], minimum=0)
        self.assertEqual(native_sum_auto_response(prompt), bytes([1, 0]))
        empty = sum_prompt([(1, 0), (1, 0)], 0, minimum=0, exact=False)
        self.assertEqual(native_sum_auto_response(empty), bytes([0]))

    def test_mixed_alternatives_and_multiple_subsets_still_require_a_choice(self):
        mixed = sum_prompt([(2, 4), (2, 4)], 6, minimum=2)
        self.assertEqual(mixed.encode(['0', '1']), bytes([2, 0, 1]))
        self.assertIsNone(native_sum_auto_response(mixed))
        subsets = sum_prompt([(2, 0)] * 3, 4, minimum=2, maximum=2)
        self.assertEqual(subsets.encode(['0', '1']), bytes([2, 0, 1]))
        self.assertIsNone(native_sum_auto_response(subsets))

    def test_shortcuts_respect_core_count_sum_and_packet_validation(self):
        prompts = (
            sum_prompt([(2, 0), (2, 0)], 4, maximum=1),
            sum_prompt([(1, 0)], 4, mandatory=[(4, 0)], minimum=1),
            sum_prompt([(1, 0)] * 64, 64, minimum=64, maximum=64),
            sum_prompt([(1_500_000_000, 0)] * 2, 3_000_000_000, minimum=2),
        )
        for prompt in prompts:
            with self.subTest(target=prompt.meta['target'], count=len(prompt.actions)):
                self.assertIsNone(native_sum_auto_response(prompt))


class InstalledNativeSumShortcuts(unittest.TestCase):
    def setUp(self):
        self.catalog = Catalog(resource_config())
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        self.addCleanup(self.engine.close)
        if not self.engine.available: self.skipTest(self.engine.error)

    @contextmanager
    def scenario(self, count, value, target=4, *, exact=True, ai_mode=None):
        additional = '\n'.join(
            f'Debug.AddCard(46986414,0,0,LOCATION_MZONE,{index},POS_FACEUP_ATTACK)'
            for index in range(1, count))
        operation = 'SelectWithSumEqual' if exact else 'SelectWithSumGreater'
        bounds = f',1,{count}' if exact else ''
        source = f'''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
{additional}
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Duel.GetMatchingGroup(aux.TRUE,tp,LOCATION_MZONE,0,nil)
 local selected=g:{operation}(tp,function(c) return {value} end,{target}{bounds})
 Duel.Hint(HINT_NUMBER,tp,selected:GetCount())
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'native-sum-shortcut.lua'
            path.write_text(source)
            key = 'test-native-sum-shortcut'
            self.catalog._puzzle_sources[key] = path
            room = self.engine.create_puzzle({'id': 'one', 'name': 'One'}, key)
            duel = self.engine.duels[room]
            if ai_mode:
                duel['mode'] = ai_mode
                duel['players'][0].update(ai=True, controller='one')
            responses = []
            original = self.engine._native_response
            def capture(pointer, response):
                if duel['prompt'] and duel['prompt'].kind == 23:
                    responses.append(response)
                return original(pointer, response)
            self.engine._native_response = capture
            try:
                state = self.engine.snapshot(room, 'one')
                action = next(action for action in state['prompt']['actions'] if action.get('kind') == 'activate')
                state = self.engine.respond(room, 'one', state['prompt']['id'], [action['id']])
                for _ in range(8):
                    if state['prompt']['kind'] != 16: break
                    action = next(action for action in state['prompt']['actions'] if action.get('kind') == 'pass')
                    state = self.engine.respond(room, 'one', state['prompt']['id'], [action['id']])
                yield room, state, responses
                self.assertFalse(self.engine.core.errors)
            finally:
                self.engine._native_response = original
                self.engine.close(room)
                self.catalog._puzzle_sources.pop(key, None)

    def test_human_sum_shortcuts_advance_to_the_following_prompt(self):
        for count, value, target, exact, expected in (
            (1, 4, 4, True, bytes([1, 0])),
            (2, 2, 4, True, bytes([2, 0, 1])),
            (2, 2, 0, False, bytes([0])),
        ):
            with self.subTest(count=count, target=target), self.scenario(count, value, target, exact=exact) as (_, state, responses):
                self.assertEqual(state['prompt']['kind'], 13)
                self.assertEqual(responses, [expected])
                self.assertIn('宣言数字 · ' + str(expected[0]), state['log'])

    def test_human_selection_with_multiple_subsets_waits_for_response(self):
        with self.scenario(3, 2) as (room, state, responses):
            self.assertEqual(state['prompt']['kind'], 23)
            self.assertEqual(responses, [])
            state = self.engine.respond(room, 'one', state['prompt']['id'], ['0', '1'])
            self.assertEqual(state['prompt']['kind'], 13)
            self.assertEqual(responses, [bytes([2, 0, 1])])

    def test_responses_ai_keeps_the_same_sum_as_a_recorded_model_choice(self):
        for mode in ('ai', 'ai-vs-ai'):
            with self.subTest(mode=mode), self.scenario(1, 4, ai_mode=mode) as (room, state, responses):
                self.assertEqual(state['prompt']['kind'], 23)
                self.assertEqual(responses, [])
                prompt_id = state['prompt']['id']
                state = self.engine.respond(room, 'one', prompt_id, ['0'])
                self.assertEqual(state['prompt']['kind'], 13)
                self.assertEqual(responses, [bytes([1, 0])])
                self.assertEqual(self.engine.duels[room]['journal'][-1]['prompt_id'], prompt_id)


if __name__ == '__main__':
    unittest.main()
