"""Model replies use the same signed selection rules as the native core."""
from itertools import combinations, product
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from services.game.ai import model_decision
from services.game.ai_decision import decode_decision, prepare_decision
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt
from .resources import native_config, resource_config
from .test_protocol_parity import ProtocolCatalog, card


def sum_prompt(values, target, exact, mandatory=()):
    def packed(pair):
        first, second = pair
        return first | 0x80000000 if first > 65535 else first | second << 16
    payload = bytes([0 if exact else 1, 0]) + struct.pack('<I', target & 0xffffffff)
    payload += bytes([0, len(values), len(mandatory)])
    payload += b''.join(card(index, value=packed(pair)) for index, pair in enumerate(mandatory))
    payload += bytes([len(values)])
    payload += b''.join(card(index, value=packed(pair)) for index, pair in enumerate(values))
    return Prompt(23, payload, ProtocolCatalog())


def decision_state(prompt):
    return {'mac_state': {}, 'prompt': {
        'kind': prompt.kind, 'min': prompt.min, 'max': prompt.max,
        'cancelable': prompt.cancelable, 'actions': prompt.actions,
        'target': prompt.meta['target'], 'exact': prompt.meta['exact'],
        'mandatory': prompt.meta['mandatory'],
    }}


class AiSumBoundaries(unittest.TestCase):
    def test_model_decoder_accepts_exactly_the_core_encoder_sum_subsets(self):
        pairs = [(0, 2), (1, 0), (3, 5), (1_500_000_000, 0), (2_147_483_600, 0)]
        for values in product(pairs, repeat=3):
            for target in (0, 5, 1_600_000_000, 2_147_483_600, 0xffffffff):
                for exact in (True, False):
                    for mandatory in ((), ((2, 4),)):
                        prompt = sum_prompt(values, target, exact, mandatory)
                        contract = prepare_decision(decision_state(prompt))
                        for count in range(4):
                            for indices in combinations(range(3), count):
                                ids = list(map(str, indices))
                                try:
                                    prompt.encode(ids)
                                except ValueError:
                                    expected = False
                                else:
                                    expected = True
                                try:
                                    decoded, _ = decode_decision(contract, {'selected': list(indices)})
                                except ValueError:
                                    accepted = False
                                else:
                                    accepted = True
                                    self.assertEqual(decoded, ids)
                                self.assertEqual(accepted, expected, (values, target, exact, mandatory, indices))


class InstalledNativeAiSumBoundaries(unittest.TestCase):
    def test_valid_model_boundary_replies_advance_the_core_without_retries(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        cases = [
            ('zero-target', False, 0, [1, 1, 1], [], None),
            ('signed-threshold', False, 1_600_000_000,
             [0x80000000 + 1_500_000_000, 0x80000000 + 1_500_000_000, 0x80000000 + 1_600_000_000],
             [2], [0, 1]),
            ('large-exact', True, 2_147_483_600,
             [0x80000000 + 2_147_483_600, 0x80000000 + 1_073_741_800, 0x80000000 + 1_073_741_800],
             [1, 2], [0]),
        ]
        source_template = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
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
'''
        try:
            with tempfile.TemporaryDirectory() as folder:
                for key, exact, target, values, selected, rejected in cases:
                    with self.subTest(case=key):
                        error_count = len(engine.core.errors)
                        operation = 'SelectWithSumEqual' if exact else 'SelectWithSumGreater'
                        bounds = ',1,2' if exact else ''
                        source = Path(folder) / (key + '.lua')
                        source.write_text(source_template % (','.join(map(str, values)), operation, target, bounds))
                        catalog._puzzle_sources[key] = source
                        room = engine.create_puzzle({'id': 'one', 'name': 'One'}, key)
                        # This fixture exercises model decisions, including an
                        # empty sum that the native human UI auto-responds to.
                        duel = engine.duels[room]
                        duel['mode'] = 'ai'
                        duel['players'][0].update(ai=True, controller='one')
                        state = engine.snapshot(room, 'one')
                        activate = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                        state = engine.respond(room, 'one', state['prompt']['id'], [activate['id']])
                        for _ in range(8):
                            if state['prompt']['kind'] != 16:
                                break
                            passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                            state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                        self.assertEqual(state['prompt']['kind'], 23)
                        prompt = engine.duels[room]['prompt']
                        model_state = decision_state(prompt)
                        if rejected is not None:
                            with self.assertRaisesRegex(ValueError, '素材数值'):
                                decode_decision(prepare_decision(model_state), {'selected': rejected})
                        with patch('services.game.ai.model_text', return_value=json.dumps({'selected': selected})) as request:
                            ids, _ = model_decision({'base_url': 'https://model.invalid/v1', 'model': 'test', 'sk': ''}, model_state, {}, validate=prompt.encode)
                        self.assertEqual(request.call_count, 1)
                        self.assertEqual(ids, list(map(str, selected)))
                        state = engine.respond(room, 'one', prompt.id, ids)
                        self.assertEqual(state['prompt']['kind'], 13)
                        self.assertIn('宣言数字 · ' + str(len(selected)), state['log'])
                        self.assertEqual(len(engine.core.errors), error_count)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
