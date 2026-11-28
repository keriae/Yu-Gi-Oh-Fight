"""Multi-zone prompts retain the pinned WindBot's zone preferences."""
import base64
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from services.game import cpu
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from .resources import native_config, resource_config


class NativeWindBotZoneSelection(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = Catalog(resource_config())
        try:
            cpu.native_command({})
        except ValueError as error:
            raise unittest.SkipTest(str(error))

    def setUp(self):
        # Existing native fixtures intentionally assign a particular core seat.
        fixed_order = patch('services.game.duel.secrets.randbelow', return_value=0)
        fixed_order.start()
        self.addCleanup(fixed_order.stop)
        self.engine = DuelEngine(native_config({'enforce_regulation': False}), self.catalog)
        if not self.engine.available:
            self.skipTest(self.engine.error)

    def tearDown(self):
        self.engine.close()
        cpu.close_cpu()

    def create_scenario(self, source, key):
        deck = self.catalog.deck('blue-eyes')
        room = self.engine.create([
            {'id': 'one', 'name': 'One', 'deck': deck},
            {'id': 'computer', 'name': 'Computer', 'deck': deck, 'cpu': True,
             'ai': True, 'cpu_executor': 'Lucky', 'controller': 'one'},
        ], 'cpu', {'seed': 123})
        state = self.engine.snapshot(room, 'one')
        summon = next(a for a in state['prompt']['actions'] if a.get('kind') == 'summon')
        # Register only the fixture's test effect on an existing native card;
        # its summon, movement, queries and subsequent prompts remain the real
        # duel's wire history, including the pinned WindBot's normal startup.
        source.write_text(source.read_text().replace('TEST_HAND_SEQUENCE', str(summon['card']['sequence'])))
        self.engine.core.preload_file(self.engine.duels[room]['pointer'], source)
        state = self.engine.respond(room, 'one', state['prompt']['id'], [summon['id']])
        for _ in range(16):
            if state['prompt']['kind'] == 11:
                break
            prompt = self.engine.duels[room]['prompt']
            state = self.engine.respond(room, 'one', prompt.id, prompt.default_ids())
        action = next(a for a in self.engine.duels[room]['prompt'].actions if a.get('_effect_id') == 3000)
        state = self.engine.respond(room, 'one', state['prompt']['id'], [action['id']])
        for _ in range(8):
            if state['prompt']['kind'] != 16:
                break
            passed = next(a for a in state['prompt']['actions'] if a.get('kind') == 'pass')
            state = self.engine.respond(room, 'one', state['prompt']['id'], [passed['id']])
        return room, state

    def context(self, room, side):
        duel = self.engine.duels[room]
        initial = bytearray(duel['cpu_initial'])
        initial[1] = side
        return {'id': room, 'side': side, 'executor': 'Lucky', 'seed': 123,
                'initial_packet': base64.b64encode(initial).decode('ascii'),
                'packets': list(duel['cpu_packets']), 'prompt': duel['prompt'],
                'catalog': self.catalog, 'deck': self.catalog.deck('blue-eyes'),
                'client_dir': self.catalog.client}

    def test_actual_host_assembles_shared_zone_choices_and_replays_the_same_history(self):
        source_template = '''local c=Duel.GetFieldCard(0,LOCATION_HAND,TEST_HAND_SEQUENCE)
local e=Effect.CreateEffect(c)
e:SetDescription(3000)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 for i=1,2 do
  Duel.Hint(HINT_SELECTMSG,%d,HINTMSG_DISABLE)
  local mask=Duel.SelectField(%d,2,LOCATION_MZONE,LOCATION_MZONE+LOCATION_SZONE,0xfebfffdf%s)
  Duel.Hint(HINT_NUMBER,tp,mask)
  Duel.SelectYesNo(tp,30)
 end
end)
c:RegisterEffect(e)
'''
        with tempfile.TemporaryDirectory() as folder:
            for kind in (18, 24):
                for side in (0, 1):
                    with self.subTest(kind=kind, side=side):
                        error_count = len(self.engine.core.errors)
                        key = f'cpu-zone-{kind}-{side}'
                        source = Path(folder) / (key + '.lua')
                        source.write_text(source_template % (side, side, ',89631139' if kind == 18 else ''))
                        room, state = self.create_scenario(source, key)
                        self.assertEqual(state['prompt']['kind'], kind)
                        self.assertEqual(self.engine.duels[room]['prompt'].player, side)
                        context = self.context(room, side)
                        with patch('services.game.ai.model_decision', side_effect=AssertionError('CPU called model')):
                            ids, _ = cpu.cpu_decision(context)
                        # Placement prefers our EMZ; disabling prefers the
                        # opposite EMZ. Retain those original preferences and
                        # skip the shared counterpart for the second choice.
                        self.assertEqual(ids, ['0' if kind == 18 else '1', '2'])
                        self.assertEqual(len(context['prompt'].encode(ids)), 6)
                        self.assertEqual(cpu.cpu_decision(context)[0], ids)
                        state = self.engine.respond(room, 'one', state['prompt']['id'], ids)
                        self.assertEqual(state['prompt']['kind'], 13)
                        state = self.engine.respond(room, 'one', state['prompt']['id'], ['0'])
                        self.assertEqual(state['prompt']['kind'], kind)
                        current = self.context(room, side)
                        expected, _ = cpu.cpu_decision(current)
                        previous_pid = cpu._CLIENTS[room].process.pid
                        cpu.close_cpu(room)
                        recovered, _ = cpu.cpu_decision(current)
                        self.assertEqual(recovered, expected)
                        self.assertNotEqual(cpu._CLIENTS[room].process.pid, previous_pid)
                        state = self.engine.respond(room, 'one', state['prompt']['id'], recovered)
                        self.assertEqual(state['prompt']['kind'], 13)
                        mask = (1 << 22) | (1 << 24) | ((1 << 5) if kind == 18 else 0)
                        self.assertIn('宣言数字 · ' + str(mask), state['log'])
                        self.assertEqual(len(self.engine.core.errors), error_count)
                        self.engine.close(room)

    def test_optional_zone_without_candidates_returns_the_only_core_cancel(self):
        source_template = '''local c=Duel.GetFieldCard(0,LOCATION_HAND,TEST_HAND_SEQUENCE)
local e=Effect.CreateEffect(c)
e:SetDescription(3000)
e:SetType(EFFECT_TYPE_IGNITION)
e:SetRange(LOCATION_MZONE)
e:SetOperation(function(e,tp)
 local mask=Duel.SelectField(%d,0,LOCATION_MZONE,0,0xffffffff%s)
 Duel.Hint(HINT_NUMBER,tp,mask)
 Duel.SelectYesNo(tp,30)
end)
c:RegisterEffect(e)
'''
        with tempfile.TemporaryDirectory() as folder:
            for kind in (18, 24):
                for side in (0, 1):
                    with self.subTest(kind=kind, side=side):
                        error_count = len(self.engine.core.errors)
                        key = f'cpu-empty-zone-{kind}-{side}'
                        source = Path(folder) / (key + '.lua')
                        source.write_text(source_template % (side, ',89631139' if kind == 18 else ''))
                        room, state = self.create_scenario(source, key)
                        self.assertEqual(state['prompt']['kind'], kind)
                        self.assertEqual(state['prompt']['actions'], [{'id': '0', 'label': '完成 / 取消', 'kind': 'cancel'}])
                        ids, _ = cpu.cpu_decision(self.context(room, side))
                        self.assertEqual(ids, ['0'])
                        self.assertEqual(self.engine.duels[room]['prompt'].encode(ids), bytes([side, 0, 0]))
                        state = self.engine.respond(room, 'one', state['prompt']['id'], ids)
                        self.assertEqual(state['prompt']['kind'], 13)
                        self.assertIn('宣言数字 · 0', state['log'])
                        self.assertEqual(len(self.engine.core.errors), error_count)
                        self.engine.close(room)


if __name__ == '__main__':
    unittest.main()
