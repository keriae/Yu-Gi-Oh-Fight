"""Native response ID, clock and unsigned counter request boundaries."""
import struct
from pathlib import Path
import tempfile
import threading
import unittest

from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game.duel_clock import DuelClock, can_increase_time
from services.game.protocol import Prompt
from services.game.rooms import RoomLifecycle
from services.game.validation import ApiError
from .resources import native_config, resource_config
from .test_protocol_parity import ProtocolCatalog, card


class NativeResponseClockIDs(unittest.TestCase):
    def test_integer_and_string_ids_encode_and_refresh_the_same_response(self):
        cases = [
            (10, bytes([0, 0, 1]) + card(tail=1) + bytes([0, 0])),
            (11, bytes([0, 1]) + card() + bytes(8)),
            (16, bytes([0, 1, 0]) + bytes(8) + bytes([0, 0]) + card(tail=1) + struct.pack('<I', 10)),
        ]
        for kind, payload in cases:
            with self.subTest(kind=kind):
                prompt = Prompt(kind, payload, ProtocolCatalog())
                self.assertEqual(prompt.encode(['0']), prompt.encode([0]))
                state = {'status': 'playing', 'turn': 1,
                         'prompt': {'id': 'room:1', 'kind': kind, 'player': 'one', 'actions': prompt.actions}}
                balances = []
                for ids in (['0'], [0]):
                    now = [100.0]
                    clock = DuelClock(['one', 'two'], 10, now=lambda: now[0])
                    clock.update(state)
                    now[0] += 2
                    clock.stop(increase=can_increase_time(state['prompt'], ids))
                    balances.append(clock.snapshot()['remaining_ms']['one'])
                self.assertEqual(balances, [9000, 9000])


class NativeCounterResponseSize(unittest.TestCase):
    def test_generic_prompt_limit_and_uint16_hard_limit_remain_enforced(self):
        app = RoomLifecycle.__new__(RoomLifecycle)
        app.duel_lock = threading.RLock()
        app.duel_meta = {'room': {'users': ['one'], 'ai_routes': {}}}
        app.state = lambda did, uid: {
            'status': 'playing', 'revision': 1,
            'prompt': {'id': 'room:1', 'kind': 11, 'controller': 'one', 'player': 'one'}}
        app.durable_command = lambda *args: self.fail('Oversized response reached the core')
        with self.assertRaisesRegex(ApiError, '动作编号数组'):
            app.respond('room', 'one', {'prompt_id': 'room:1', 'action_ids': ['0'] * 4097})
        for kind in (11, 22):
            with self.subTest(kind=kind):
                app.state = lambda did, uid: {
                    'status': 'playing', 'revision': 1,
                    'prompt': {'id': 'room:1', 'kind': kind, 'controller': 'one', 'player': 'one'}}
                with self.assertRaisesRegex(ApiError, '动作编号数组'):
                    app.respond('room', 'one', {'prompt_id': 'room:1', 'action_ids': ['0'] * 65536})

    def test_legal_two_byte_counter_response_is_not_cut_off_by_generic_id_limit(self):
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
 c:AddCounter(0x1001,65535)
 Duel.RemoveCounter(tp,1,0,0x1001,65535,REASON_EFFECT)
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
aux.BeginPuzzle()
'''
        try:
            with tempfile.TemporaryDirectory() as folder:
                source = Path(folder) / 'counter-limit.lua'
                source.write_text(script)
                catalog._puzzle_sources['protocol-counter-limit'] = source
                room = engine.create_puzzle({'id': 'one', 'name': 'One'}, 'protocol-counter-limit')
                state = engine.snapshot(room, 'one')
                activate = next(a for a in state['prompt']['actions'] if a.get('kind') == 'activate')
                state = engine.respond(room, 'one', state['prompt']['id'], [activate['id']])
                for _ in range(8):
                    if state['prompt']['kind'] != 16:
                        break
                    passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
                    state = engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
                self.assertEqual(state['prompt']['kind'], 22)
                prompt = engine.duels[room]['prompt']
                ids = prompt.default_ids()
                self.assertEqual(len(ids), 65535)
                self.assertEqual(prompt.encode(ids), struct.pack('<H', 65535))
                # The room API's independent request guard is under test; WAL
                # ordering is covered by the multiplayer persistence tests.
                app = RoomLifecycle.__new__(RoomLifecycle)
                app.duel_lock = threading.RLock()
                app.config = {'ai_autoplay': False}
                app.duel_meta = {room: {'users': ['one'], 'ai_routes': {}}}
                app.state = engine.snapshot
                app.durable_command = lambda did, uid, command, pid, selected: engine.respond(did, uid, pid, selected)
                state = app.respond(room, 'one', {'prompt_id': prompt.id, 'action_ids': ids})
                self.assertEqual(state['prompt']['kind'], 13)
        finally:
            engine.close()


if __name__ == '__main__':
    unittest.main()
