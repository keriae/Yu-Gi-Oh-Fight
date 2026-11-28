"""Default choices must remain legal under the engine's selection contract."""
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import Prompt
from .resources import native_config, resource_config
from .test_protocol_parity import ProtocolCatalog, card


class SelectionDefaults(unittest.TestCase):
    def test_zone_defaults_skip_the_other_view_of_a_shared_extra_monster_zone(self):
        # The two EMZ entries refer to the same physical zone. A different,
        # legal zone is still available after them in the native candidate list.
        available = (1 << 5) | (1 << 22) | (1 << 24)
        for kind in (18, 24):
            for player in (0, 1):
                with self.subTest(kind=kind, player=player):
                    prompt = Prompt(kind, bytes([player, 2]) + struct.pack('<I', ~available & 0xffffffff), ProtocolCatalog())
                    self.assertEqual(prompt.default_ids(), ['0', '2'])
                    self.assertEqual(prompt.encode(prompt.default_ids()),
                                     bytes([player, 4, 5, 1 - player, 8, 0]))
                    with self.assertRaisesRegex(ValueError, '额外怪兽区'):
                        prompt.encode(['0', '1'])

    def test_optional_zone_without_candidates_defaults_to_the_native_cancel(self):
        for player in (0, 1):
            with self.subTest(player=player):
                prompt = Prompt(18, bytes([player, 0]) + struct.pack('<I', 0xffffffff), ProtocolCatalog())
                self.assertEqual(prompt.default_ids(), ['0'])
                self.assertEqual(prompt.encode(prompt.default_ids()), bytes([player, 0, 0]))

    def test_zero_minimum_tribute_preserves_the_legal_empty_response(self):
        for player in (0, 1):
            with self.subTest(player=player):
                prompt = Prompt(20, bytes([player, 0, 0, 2, 2]) + card(tail=1) + card(1, tail=2), ProtocolCatalog())
                self.assertEqual(prompt.min, 0)
                self.assertEqual(prompt.default_ids(), [])
                self.assertEqual(prompt.encode([]), bytes([0]))
                self.assertEqual(prompt.encode(['1']), bytes([1, 1]))


class InstalledNativeSelectionDefaults(unittest.TestCase):
    def test_default_zone_and_zero_tribute_responses_advance_the_core(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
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
%s
Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
        cases = [
            ('shared-zone-default', 24, ['0', '2'],
             'local mask=Duel.SelectField(tp,2,LOCATION_MZONE,LOCATION_MZONE+LOCATION_SZONE,0xfebfffdf)\nDuel.Hint(HINT_NUMBER,tp,mask)',
             (1 << 5) | (1 << 22) | (1 << 24)),
            ('zero-tribute-default', 20, [],
             'local selected=Duel.SelectTribute(tp,e:GetHandler(),0,2)\nDuel.Hint(HINT_NUMBER,tp,selected:GetCount())', 0),
            ('empty-optional-zone-default', 18, ['0'],
             'local mask=Duel.SelectField(tp,0,LOCATION_MZONE,0,0xffffffff,89631139)\nDuel.Hint(HINT_NUMBER,tp,mask)', 0),
        ]
        try:
            with tempfile.TemporaryDirectory() as folder:
                for key, kind, expected, operation, result in cases:
                    with self.subTest(case=key):
                        error_count = len(engine.core.errors)
                        source = Path(folder) / (key + '.lua')
                        source.write_text(source_template % operation)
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
                        self.assertEqual(state['prompt']['kind'], kind)
                        self.assertEqual(state['prompt']['default_actions'], expected)
                        state = engine.respond(room, 'one', state['prompt']['id'], expected)
                        self.assertEqual(state['prompt']['kind'], 13)
                        self.assertIn('宣言数字 · ' + str(result), state['log'])
                        self.assertEqual(state['status'], 'playing')
                        self.assertEqual(len(engine.core.errors), error_count)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
