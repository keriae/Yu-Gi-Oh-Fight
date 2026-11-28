"""The final native field must survive releasing a completed duel's pointer."""
from pathlib import Path
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from .resources import native_config, resource_config


class NativeTerminalStateTests(unittest.TestCase):
    def setUp(self):
        self.catalog = Catalog(resource_config())
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)
        self.addCleanup(self.engine.close)

    def test_last_effect_movement_is_retained_in_terminal_views_and_recovery(self):
        script = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
for p=0,1 do
 for i=0,9 do Debug.AddCard(89631139,p,p,LOCATION_DECK,i,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)
e:SetCode(EVENT_PHASE+PHASE_END)
e:SetCountLimit(1)
e:SetOperation(function()
 Duel.Draw(0,1,REASON_EFFECT)
 Duel.SendtoGrave(c,REASON_EFFECT)
 Duel.Win(0,1)
end)
Duel.RegisterEffect(e,0)
'''
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / 'terminal-field.lua'
            source.write_text(script)
            key = 'test-terminal-field'
            self.catalog._puzzle_sources[key] = source
            self.addCleanup(self.catalog._puzzle_sources.pop, key, None)
            room = self.engine.create_puzzle({'id': 'player', 'name': '玩家'}, key, _seed=42)
            initial = self.engine.snapshot(room, 'player')
            self.assertEqual([c['code'] for c in initial['players'][0]['zones']['monster']], [89631139])
            end = next(a for a in initial['prompt']['actions'] if a.get('kind') == 'end')
            final = self.engine.respond(room, 'player', initial['prompt']['id'], [end['id']])
            self.assertEqual((final['status'], final['winner']), ('finished', 'player'))
            self.assertIsNone(self.engine.duels[room]['pointer'])
            self.assertTrue(any(e['type'] == 'move' and e['to']['location'] == 16 for e in final['events']))
            self.assertEqual(final['players'][0]['zones']['monster'], [])
            self.assertEqual([c['code'] for c in final['players'][0]['zones']['grave']], [89631139])
            self.assertEqual([c['code'] for c in final['players'][0]['zones']['hand']], [89631139])
            self.assertEqual(len(final['players'][0]['zones']['deck']), 9)
            spectator = self.engine.spectator_snapshot(room)
            self.assertEqual(spectator['players'][0]['zones']['monster'], [])
            self.assertEqual(spectator['players'][0]['zones']['grave'], final['players'][0]['zones']['grave'])
            self.assertEqual(len(spectator['players'][0]['zones']['deck']), 9)
            self.assertEqual([c['code'] for c in spectator['players'][0]['zones']['hand']], [0])
            checkpoint = self.engine.export_duel(room)
            self.engine.close(room)
            self.engine.restore_duel(checkpoint)
            self.assertEqual(self.engine.snapshot(room, 'player'), final)
            self.assertEqual(self.engine.export_duel(room), checkpoint)
