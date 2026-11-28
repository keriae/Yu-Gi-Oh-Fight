"""Public hand effects stay visible to observers without granting ownership."""
import json
from pathlib import Path
import tempfile
import struct
import unittest
from unittest.mock import patch

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.protocol import frames
from .resources import native_config, resource_config


SOURCE = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,0,0,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,1,1,LOCATION_HAND,0,POS_FACEDOWN)
Debug.AddCard(89631139,0,0,LOCATION_DECK,0,POS_FACEDOWN)
Debug.AddCard(46986414,1,1,LOCATION_DECK,0,POS_FACEDOWN)
local public=Effect.GlobalEffect()
public:SetType(EFFECT_TYPE_FIELD)
public:SetCode(EFFECT_PUBLIC)
public:SetTargetRange(%s)
Duel.RegisterEffect(public,0)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() public:Reset() end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''


DRAW_SOURCE = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN+DUEL_SIMPLE_AI,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
local draw_side=%d
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
Debug.AddCard(46986414,draw_side,draw_side,LOCATION_DECK,0,POS_FACEDOWN)
Debug.AddCard(89631139,draw_side,draw_side,LOCATION_DECK,1,POS_FACEDOWN)
Debug.AddCard(46986414,draw_side,draw_side,LOCATION_DECK,2,POS_FACEDOWN)
local public=Effect.GlobalEffect()
public:SetType(EFFECT_TYPE_FIELD)
public:SetCode(EFFECT_PUBLIC)
public:SetTargetRange(LOCATION_HAND,LOCATION_HAND)
public:SetTarget(function(e,c) return c:GetControler()==draw_side and c:IsCode(46986414) end)
Duel.RegisterEffect(public,0)
Debug.ReloadFieldEnd()
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.Draw(draw_side,2,REASON_EFFECT) end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''


class NativePublicHandSnapshotTests(unittest.TestCase):
    def test_native_draw_public_marker_preserves_only_public_identities_for_other_viewers(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        try:
            with tempfile.TemporaryDirectory() as directory:
                for draw_side in (0, 1):
                    with self.subTest(draw_side=draw_side):
                        source = Path(directory) / f'public-draw-{draw_side}.lua'
                        source.write_text(DRAW_SOURCE % draw_side)
                        key = f'public-draw-{draw_side}'
                        catalog._puzzle_sources[key] = source
                        recorded = []
                        native_step = engine.core.step

                        def trace(pointer):
                            status, wire = native_step(pointer)
                            recorded.extend(frames(wire))
                            return status, wire

                        with patch.object(engine.core, 'step', side_effect=trace):
                            room = engine.create_puzzle({'id': 'one', 'name': 'Public draw'}, key)
                            state = engine.snapshot(room, 'one')
                            action = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                            state = engine.respond(room, 'one', state['prompt']['id'], [action['id']])
                            for _ in range(8):
                                if state['prompt']['kind'] != 16:
                                    break
                                passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                                state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                        raw = next(payload for kind, payload in recorded if kind == 90)
                        self.assertEqual(raw[:2], bytes([draw_side, 2]))
                        self.assertEqual(struct.unpack('<II', raw[2:]), (46986414 | 0x80000000, 89631139))
                        data = engine.duels[room]
                        owner = data['players'][draw_side]['id']
                        other = data['players'][1 - draw_side]['id']
                        for view in (engine.snapshot(room, other), engine.spectator_snapshot(room),
                                     engine.snapshot(room, owner, _hand_presentation=False)):
                            draw = next(event for event in view['events'] if event['type'] == 'draw')
                            self.assertEqual(draw['cards'], [{'code': 46986414, 'position': 5}, {'code': 0}])
                        draw = next(event for event in engine.snapshot(room, owner)['events'] if event['type'] == 'draw')
                        self.assertEqual(draw['cards'], [{'code': 46986414, 'position': 5}, {'code': 89631139}])
                        public = engine.spectator_snapshot(room)
                        self.assertEqual([card['code'] for card in public['players'][draw_side]['zones']['hand']],
                                         [46986414, 0])
                        checkpoint = json.loads(json.dumps(engine.export_duel(room)))
                        engine.close(room)
                        engine.restore_duel(checkpoint)
                        self.assertEqual(engine.spectator_snapshot(room), public)
                        engine.close(room)
        finally:
            engine.close()

    def test_native_public_hand_is_visible_to_both_players_and_observers_then_hides_on_reset(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        try:
            with tempfile.TemporaryDirectory() as directory:
                for public_side in (0, 1):
                    with self.subTest(public_side=public_side):
                        source = Path(directory) / f'public-hand-{public_side}.lua'
                        source.write_text(SOURCE % ('LOCATION_HAND,0' if public_side == 0 else '0,LOCATION_HAND'))
                        key = f'public-hand-{public_side}'
                        catalog._puzzle_sources[key] = source
                        room = engine.create_puzzle({'id': 'one', 'name': 'Public hand'}, key)
                        data = engine.duels[room]
                        opponent = data['players'][1]['id']
                        native_hand = data['zones'][public_side]['hand'][0]
                        self.assertEqual(native_hand['position'] & 5, 5)
                        self.assertEqual(data['zones'][1 - public_side]['hand'][0]['position'] & 5, 0)
                        public = engine.spectator_snapshot(room)
                        for view in (engine.snapshot(room, 'one'), engine.snapshot(room, opponent), public):
                            self.assertEqual(view['players'][public_side]['zones']['hand'][0]['code'], native_hand['code'])
                        concealed = public['players'][1 - public_side]['zones']['hand'][0]
                        self.assertEqual(concealed['code'], 0)
                        self.assertLessEqual(set(concealed), {'player', 'location', 'sequence', 'position', 'code'})
                        self.assertEqual(public['prompt']['actions'], [])
                        for player in public['players']:
                            self.assertTrue(all(card['code'] == 0 for card in player['zones']['deck']))
                        checkpoint = json.loads(json.dumps(engine.export_duel(room)))
                        engine.close(room)
                        engine.restore_duel(checkpoint)
                        self.assertEqual(engine.spectator_snapshot(room), public)
                        state = engine.snapshot(room, 'one')
                        action = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                        state = engine.respond(room, 'one', state['prompt']['id'], [action['id']])
                        for _ in range(8):
                            if state['prompt']['kind'] != 16:
                                break
                            passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                            state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                        self.assertEqual(state['prompt']['kind'], 11)
                        self.assertTrue(all(card['code'] == 0 for player in engine.spectator_snapshot(room)['players']
                                            for card in player['zones']['hand']))
                        self.assertEqual(engine.duels[room]['zones'][public_side]['hand'][0]['position'] & 5, 0)
                        engine.close(room)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
