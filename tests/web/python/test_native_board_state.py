"""Native wire scenarios for persistent public field state, including replay."""
from contextlib import contextmanager
from pathlib import Path
import struct
import tempfile
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.native_replay import load_academy_replay
from services.game.presentation import public_presentation, update_board_flags
from services.game.protocol import frames
from . import test_blue_eyes_operations as operations
from .resources import native_config, resource_config


class NativeBoardStateTests(unittest.TestCase):
    respond = operations.BlueEyesOperations.respond
    pass_chains = operations.BlueEyesOperations.pass_chains

    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())

    def setUp(self):
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()

    @contextmanager
    def scenario(self, cards, *, deck_codes=None):
        deck_codes = deck_codes or [89631139] * 10
        source = '''Debug.ReloadFieldBegin(DUEL_ATTACK_FIRST_TURN,5)
Debug.SetPlayerInfo(0,8000,0,0)
Debug.SetPlayerInfo(1,8000,0,0)
''' + cards + '\nlocal deck={' + ','.join(map(str, deck_codes)) + '''}
for p=0,1 do
 for i,code in ipairs(deck) do Debug.AddCard(code,p,p,LOCATION_DECK,i-1,POS_FACEDOWN) end
end
Debug.ReloadFieldEnd()
'''
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'native-board.lua'
            path.write_text(source)
            key = 'test-native-board-state'
            self.catalog._puzzle_sources[key] = path
            try:
                room = self.engine.create_puzzle({'id': 'player', 'name': '玩家'}, key, _seed=42)
                yield room, self.engine.snapshot(room, 'player')
            finally:
                self.catalog._puzzle_sources.pop(key, None)

    @contextmanager
    def record_native(self):
        """Record actual core messages and complete publisher query batches."""
        original = self.engine.core.step
        recorded = []

        def step(pointer):
            state, data = original(pointer)
            recorded.extend(frames(data))
            recorded.extend(self.engine.core.query_packets(pointer))
            return state, data

        self.engine.core.step = step
        try:
            yield recorded
        finally:
            self.engine.core.step = original

    def replay_native(self, recorded):
        # Live recordings stop at a legal prompt rather than a forced winner.
        data = b''.join(bytes([kind]) + struct.pack('<I', len(payload)) + payload
                        for kind, payload in [*recorded, (11, b'')])
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'native-board.yrp3d'
            path.write_bytes(data)

            class FixtureCatalog:
                def replay_source(inner, identifier): return path, None
                def card(inner, code): return self.catalog.card(code)

            return load_academy_replay(FixtureCatalog(), {'id': 'native-board', 'name': '原生局面'})

    def test_counters_and_disabled_fields_survive_native_query_and_release(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
c:EnableCounterPermit(0x1)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local c=e:GetHandler()
 if c:GetCounter(0x1)==0 then
  c:AddCounter(0x1,3)
  local d=Effect.CreateEffect(c)
  d:SetType(EFFECT_TYPE_FIELD)
  d:SetCode(EFFECT_DISABLE_FIELD)
  d:SetRange(LOCATION_MZONE)
  d:SetValue(0x02000002)
  c:RegisterEffect(d)
  e:SetLabelObject(d)
 else
  c:RemoveCounter(tp,0x1,3,REASON_EFFECT)
  e:GetLabelObject():Reset()
 end
end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertIn((56, struct.pack('<I', 0x02000002)), recorded)
            self.assertEqual(state['board']['disabled_fields'], 0x02000002)
            self.assertEqual(state['players'][0]['zones']['monster'][0]['counters'], [0x30001])
            self.assertEqual(self.engine.spectator_snapshot(room)['board']['disabled_fields'], 0x02000002)
            replay = self.replay_native(recorded)
            self.assertEqual(replay['board']['disabled_fields'], 0x02000002)
            self.assertEqual(replay['players'][0]['zones']['monster'][0]['counters'], [0x30001])
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertIn((56, bytes(4)), recorded)
            self.assertNotIn('disabled_fields', state['board'])
            self.assertNotIn('counters', state['players'][0]['zones']['monster'][0])
            self.assertNotIn('disabled_fields', self.replay_native(recorded)['board'])

    def test_reverse_deck_reveals_only_top_card_and_returns_to_hidden(self):
        cards = '''Duel.EnableGlobalFlag(GLOBALFLAG_DECK_REVERSE_CHECK)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e)
 if e:GetLabel()==0 then
  local r=Effect.CreateEffect(e:GetHandler())
  r:SetType(EFFECT_TYPE_FIELD)
  r:SetCode(EFFECT_REVERSE_DECK)
  r:SetRange(LOCATION_MZONE)
  r:SetProperty(EFFECT_FLAG_PLAYER_TARGET)
  r:SetTargetRange(1,1)
  e:GetHandler():RegisterEffect(r)
  e:SetLabelObject(r)
  e:SetLabel(1)
 else
  e:GetLabelObject():Reset()
  e:SetLabel(0)
 end
end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards, deck_codes=[89631139] * 9 + [46986414]) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertIn((37, b''), recorded)
            self.assertTrue(state['board']['deck_reversed'])
            reveals = [event for event in state['events'] if event.get('native_message') == 38]
            self.assertEqual([event['player'] for event in reveals], [0, 1])
            self.assertEqual([event['cards'][0]['at']['sequence'] for event in reveals], [9, 9])
            self.assertTrue(all(event['cards'][0]['card']['code'] == 46986414 for event in reveals))
            for view in (state, self.engine.spectator_snapshot(room), self.replay_native(recorded)):
                for player in view['players']:
                    self.assertEqual([card['code'] for card in player['zones']['deck']], [0] * 9 + [46986414])
            self.assertEqual(state['log'].count('确认卡片 · 黑魔术师'), 2)
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertNotIn('deck_reversed', state['board'])
            for view in (state, self.engine.spectator_snapshot(room), self.replay_native(recorded)):
                self.assertTrue(all(card['code'] == 0 for player in view['players'] for card in player['zones']['deck']))

    def test_reverse_deck_draw_retains_previous_public_top_and_reveals_next_top(self):
        cards = '''Duel.EnableGlobalFlag(GLOBALFLAG_DECK_REVERSE_CHECK)
local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e)
 if e:GetLabel()==0 then
  local r=Effect.CreateEffect(e:GetHandler())
  r:SetType(EFFECT_TYPE_FIELD)
  r:SetCode(EFFECT_REVERSE_DECK)
  r:SetRange(LOCATION_MZONE)
  r:SetProperty(EFFECT_FLAG_PLAYER_TARGET)
  r:SetTargetRange(1,1)
  e:GetHandler():RegisterEffect(r)
  e:SetLabel(1)
 else Duel.Draw(1,2,REASON_EFFECT) end
end)
c:RegisterEffect(e)
'''
        deck = [89631139, 46986414, 97268402, 14558127, 40640057]
        with self.record_native() as recorded, self.scenario(cards, deck_codes=deck) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            filtered = []
            for kind, payload in recorded:
                if kind == 90 and payload[0] == 1:
                    payload = payload[:2] + bytes(payload[1] * 4)
                elif kind == 6 and payload[:2] == bytes([1, 1]):
                    # The publisher transport may clear opponent query codes;
                    # MSG_DECK_TOP remains the authoritative public identity.
                    payload = bytearray(payload)
                    cursor = 2
                    while cursor < len(payload):
                        size = struct.unpack_from('<I', payload, cursor)[0]
                        if size > 4:
                            payload[cursor + 8:cursor + 12] = bytes(4)
                        cursor += size
                    payload = bytes(payload)
                filtered.append((kind, payload))
            for view in (state, self.engine.spectator_snapshot(room), self.replay_native(recorded), self.replay_native(filtered)):
                next_top = [event for event in view['events'] if event.get('native_message') == 38][-1]
                self.assertEqual(next_top['cards'][0]['at'], {'player': 1, 'location': 1, 'sequence': 2})
                self.assertEqual(next_top['cards'][0]['card']['code'], 97268402)
                self.assertEqual([card['code'] for card in view['players'][1]['zones']['deck']], [0, 0, 97268402])
                self.assertEqual([card['code'] for card in view['players'][1]['zones']['hand']], [0, 0])
                draw = next(event for event in view['events'] if event['type'] == 'draw')
                self.assertTrue(draw['deck_reversed'])
                self.assertEqual(draw['from_position'], 1)
                # Only the previously exposed top is public. The second
                # drawn card was under it; the owner's private cards replace
                # this array only for that owner/omniscient playback.
                self.assertEqual(draw['cards'], [{'code': 40640057}, {'code': 0}])
            opponent = self.engine.snapshot(room, state['players'][1]['id'])
            draw = next(event for event in opponent['events'] if event['type'] == 'draw')
            self.assertEqual(draw['cards'], [{'code': 40640057}, {'code': 14558127}])

    def test_swap_sequence_retains_both_native_card_identities_and_positions(self):
        cards = '''local c=Debug.AddCard(89631139,0,0,LOCATION_MZONE,0,POS_FACEUP_ATTACK)
local other=Debug.AddCard(46986414,0,0,LOCATION_MZONE,1,POS_FACEUP_DEFENSE)
local e=Effect.CreateEffect(c)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function() Duel.SwapSequence(c,other) end)
c:RegisterEffect(e)
'''
        with self.record_native() as recorded, self.scenario(cards) as (room, state):
            state = self.respond(room, state, kind='activate', code=89631139)
            state = self.pass_chains(room, state)
            self.assertTrue(any(kind == 55 for kind, _ in recorded))
            event = next(event for event in state['events'] if event['type'] == 'swap')
            self.assertEqual([move['card']['code'] for move in event['moves']], [89631139, 46986414])
            self.assertEqual([move['from_position'] for move in event['moves']], [1, 4])
            self.assertEqual([move['to_position'] for move in event['moves']], [1, 4])
            self.assertEqual([move['from']['sequence'] for move in event['moves']], [0, 1])
            self.assertEqual([move['to']['sequence'] for move in event['moves']], [1, 0])
            self.assertEqual([card['code'] for card in state['players'][0]['zones']['monster']], [46986414, 89631139])
            replay = self.replay_native(recorded)
            self.assertEqual(next(event for event in replay['events'] if event['type'] == 'swap')['moves'], event['moves'])


class BoardWireDecodingTests(unittest.TestCase):
    def test_decktop_uses_offset_from_current_top_and_masks_public_code(self):
        payload = bytes([1, 2]) + struct.pack('<I', 89631139 | 0x80000000)
        event = public_presentation(38, payload, [], zone_counts={(1, 1): 12})[0]
        self.assertEqual(event['cards'][0]['at'], {'player': 1, 'location': 1, 'sequence': 9})
        self.assertEqual(event['cards'][0]['card']['code'], 89631139)
        self.assertEqual(public_presentation(38, payload, [], zone_counts={(1, 1): 2}), [])

    def test_reload_resets_previous_deck_orientation_and_field_locks(self):
        for reset in (4, 162):
            board = {'viewer_side': 1, 'deck_reversed': True, 'disabled_fields': 0x80000000}
            update_board_flags(reset, b'', board)
            self.assertEqual(board, {'viewer_side': 1})


if __name__ == '__main__':
    unittest.main()
