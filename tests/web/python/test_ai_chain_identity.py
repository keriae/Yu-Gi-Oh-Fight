"""AI chain cards respect the same identity boundaries as native presentation."""
import copy
import struct
import unittest
from types import SimpleNamespace

from services.game.ai_memory import snapshot_memory
from services.game.ai_state import build_context
from services.game.catalog import Catalog
from . import test_native_board_state as native_board
from .resources import resource_config


class AiChainIdentityTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def test_shuffled_same_name_copy_cannot_supply_old_chain_stats_in_either_view(self):
        for viewer in (0, 1):
            for unbound in (False, True):
                with self.subTest(viewer=viewer, unbound=unbound):
                    at = {'player': viewer, 'location': 4, 'sequence': 0}
                    card = {**self.catalog.card(89631139), **at, 'position': 1}
                    current = {**card, 'atk': 4700, 'status': 1}
                    zones = [{'monster': []}, {'monster': []}]
                    zones[viewer]['monster'] = [current]
                    data = {'prompt': SimpleNamespace(player=viewer, kind=14, actions=[], meta={}),
                            'turn': 1, 'turn_player': viewer, 'phase_code': 4,
                            'lp': [8000, 8000], 'zones': zones,
                            'chains': [{'number': 1, 'at': at, 'card': card,
                                        '_identity_unbound': unbound}]}
                    before = copy.deepcopy(data)
                    context = build_context(data, {'prompt': {'actions': []}}, self.catalog, {})
                    old_chain = context['mac_state']['chain'][0]
                    self.assertEqual(old_chain['controller'], 0)
                    self.assertEqual(old_chain['id'], 89631139)
                    self.assertEqual(old_chain['attack'], 3000 if unbound else 4700)
                    self.assertEqual(old_chain['disabled'], not unbound)
                    self.assertEqual(context['mac_state']['players'][0]['monsters'][0]['attack'], 4700)
                    self.assertEqual(data, before)


class NativeAiChainIdentityTests(unittest.TestCase):
    setUpClass = classmethod(native_board.NativeBoardStateTests.setUpClass.__func__)
    setUp = native_board.NativeBoardStateTests.setUp
    tearDown = native_board.NativeBoardStateTests.tearDown
    scenario = native_board.NativeBoardStateTests.scenario
    record_native = native_board.NativeBoardStateTests.record_native
    respond = native_board.NativeBoardStateTests.respond
    pass_chains = native_board.NativeBoardStateTests.pass_chains

    def test_native_set_shuffle_replacement_keeps_its_buff_out_of_the_activating_card(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local d=Debug.AddCard(89631139,0,0,LOCATION_MZONE,1,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local g=Group.FromCards(c,d)
 Duel.ChangePosition(g,POS_FACEDOWN_DEFENSE)
 Duel.ShuffleSetCard(g)
 Duel.Hint(HINT_NUMBER,tp,c:GetSequence())
 local r=Duel.GetFieldCard(tp,LOCATION_MZONE,0)
 Duel.ChangePosition(r,POS_FACEUP_ATTACK)
 local x=Effect.CreateEffect(r)
 x:SetType(EFFECT_TYPE_SINGLE)
 x:SetCode(EFFECT_UPDATE_ATTACK)
 x:SetValue(1700)
 r:RegisterEffect(x)
 Duel.SelectOption(tp,1,2)
end)
c:RegisterEffect(e)'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertEqual(state['prompt']['kind'], 14)
            # The actual Lua handler moved to slot 1; slot 0 holds the other copy.
            self.assertIn((2, struct.pack('<BBI', 9, 0, 1)), recorded)
            data = self.engine.duels[room]
            self.assertTrue(data['chains'][0]['_identity_unbound'])
            self.assertEqual([(c['sequence'], c['atk']) for c in data['zones'][0]['monster']],
                             [(0, 4700), (1, 3000)])
            checkpoint = self.engine.export_duel(room)
            for restored in (False, True):
                with self.subTest(restored=restored):
                    if restored:
                        self.engine.close(room)
                        self.engine.restore_duel(checkpoint)
                        data = self.engine.duels[room]
                    self.assertTrue(data['chains'][0]['_identity_unbound'])
                    data['mode'] = 'ai'
                    data['players'][0].update(ai=True, controller='player')
                    context = self.engine.ai_context(room, 'player')['mac_state']
                    self.assertEqual(context['chain'][0]['attack'], 3000)
                    self.assertEqual(context['players'][0]['monsters'][0]['attack'], 4700)
                    self.assertEqual(context['decision_context']['resolving_effect']['card_id'], 89631139)
                    self.assertEqual(context['chain_resolution_order'], [1])
                    self.assertEqual(snapshot_memory(data, 0, self.catalog)['chain_effects'][0]['card_id'], 89631139)


if __name__ == '__main__':
    unittest.main()
