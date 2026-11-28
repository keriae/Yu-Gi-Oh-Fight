"""MDPro3's native default free-chain timing is verified through actual turns."""
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from .resources import native_config, resource_config


class NativeFreeChainDefaultTiming(unittest.TestCase):
    def test_default_explicit_and_nonquick_registration_timings(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        cases = [
            ('default-quick', 'EFFECT_TYPE_QUICK_O', '', {0: 0, 1: 1}),
            ('explicit-own', 'EFFECT_TYPE_QUICK_O', 'e:SetHintTiming(TIMING_END_PHASE,0)', {0: 1, 1: 0}),
            ('explicit-opponent', 'EFFECT_TYPE_QUICK_O', 'e:SetHintTiming(0,TIMING_END_PHASE)', {0: 0, 1: 1}),
            ('registered-nonquick', 'EFFECT_TYPE_ACTIVATE', '', {0: 0, 1: 0}),
        ]
        try:
            with tempfile.TemporaryDirectory() as folder:
                for name, kind, hint, expected in cases:
                    with self.subTest(case=name):
                        # Changing a nonquick effect to quick AFTER registration
                        # makes its original timing observable. add_effect must
                        # leave that nonquick registration's zero timing intact.
                        after_registration = 'e:SetType(EFFECT_TYPE_QUICK_O)' if name == 'registered-nonquick' else ''
                        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
for i=0,9 do
 Debug.AddCard(89631139,0,0,LOCATION_DECK,i,POS_FACEDOWN_DEFENSE)
 Debug.AddCard(89631139,1,1,LOCATION_DECK,i,POS_FACEDOWN_DEFENSE)
end
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetDescription(100)
e:SetType(%s)
e:SetRange(LOCATION_MZONE)
e:SetCode(EVENT_FREE_CHAIN)
e:SetCondition(function(e) return Duel.GetCurrentPhase()==PHASE_END end)
%s
c:RegisterEffect(e)
%s
''' % (kind, hint, after_registration)
                        source = Path(folder) / (name + '.lua')
                        source.write_text(script)
                        catalog._puzzle_sources[name] = source
                        room = engine.create_puzzle({'id': 'one', 'name': 'One'}, name)
                        counts = {}
                        for _ in range(60):
                            duel = engine.duels[room]
                            prompt = duel['prompt']
                            if prompt.kind == 16 and duel['phase_code'] == 0x200 and prompt.player == 0:
                                counts[duel['turn_player']] = prompt.meta['special_count']
                                if len(counts) == 2:
                                    break
                            player = duel['players'][prompt.player]
                            uid = player.get('controller', player['id'])
                            ids = [a['id'] for a in prompt.actions if a.get('kind') == 'end'][:1] if prompt.kind == 11 else prompt.default_ids()
                            state = engine.respond(room, uid, prompt.id, ids)
                            self.assertEqual(state['status'], 'playing')
                        self.assertEqual(counts, expected)
                        self.assertFalse(engine.core.errors)
                        engine.close(room)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
