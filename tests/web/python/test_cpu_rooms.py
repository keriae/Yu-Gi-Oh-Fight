"""CPU rooms use native computer decisions without model/profile routing."""
import copy
import json
import sys
import threading
import time
from types import ModuleType
import unittest
from unittest.mock import Mock, patch

from services.game.rooms import RoomLifecycle
from services.game.catalog import Catalog
from services.game.duel import DuelEngine
from services.game import cpu
from .resources import native_config, resource_config
from .helpers import FakeCatalog
from . import test_server as server_tests


class CpuCatalog(FakeCatalog):
    def cpu_opponents(self):
        return [{'id': 'level-eight', 'name': 'Level VIII', 'description': '预设电脑', 'cover': 1, 'custom': False},
                {'id': 'custom', 'name': '自选卡组', 'description': '', 'cover': 0, 'custom': True}]

    def cpu_opponent(self, opponent_id, regulation=True):
        entry = next((copy.deepcopy(item) for item in self.cpu_opponents() if item['id'] == opponent_id), None)
        if entry is not None:
            entry['executor'] = 'Lucky' if entry['custom'] else 'Level VIII'
            if not entry['custom']:
                entry['deck'] = {**self.deck('starter'), 'name': '固定电脑卡组'}
        return entry


class CpuRoomTests(unittest.TestCase):
    setUp = server_tests.ServerTests.setUp
    tearDown = server_tests.ServerTests.tearDown
    register = server_tests.ServerTests.register

    def cpu_catalog(self):
        self.app.catalog = CpuCatalog()
        self.app.config['ai']['base_url'] = 'https://model.invalid/v1'

    def test_cpu_uses_its_executor_and_no_model_profile_or_quota_even_when_models_are_configured(self):
        self.cpu_catalog()
        decided, submitted = threading.Event(), threading.Event()
        module = ModuleType('services.game.cpu')
        module.CpuSurrender = type('CpuSurrender', (ValueError,), {})

        def decide(context):
            self.assertTrue(context['prompt']['player'].startswith('cpu:'))
            decided.set()
            return ['summon'], '电脑已操作'

        module.cpu_decision = Mock(side_effect=decide)
        original_get = self.app.storage.get_item
        original_create = self.app.engine.create
        original_respond = self.app.engine.respond

        def create(*args, **kwargs):
            room = original_create(*args, **kwargs)
            prompt = self.app.engine.states[room]['prompt']
            prompt.update(caption='secret effect', default_actions=['summon'], mandatory=[{'code': 46986414}])
            prompt['actions'][0].update(label='secret summon', card={'code': 46986414})
            return room

        def get(kind, *args, **kwargs):
            self.assertNotEqual(kind, 'profiles')
            return original_get(kind, *args, **kwargs)

        def respond(did, uid, prompt_id, ids):
            original_respond(did, uid, prompt_id, ids)
            state = self.app.engine.states[did]
            state['prompt'].update(player=uid, controller=uid)
            submitted.set()

        with patch.dict(sys.modules, {'services.game.cpu': module}), \
             patch.object(self.app.storage, 'get_item', side_effect=get), \
             patch.object(self.app.engine, 'create', side_effect=create), \
             patch.object(self.app.engine, 'cpu_context', create=True, side_effect=self.app.engine.snapshot), \
             patch.object(self.app.engine, 'ai_context', side_effect=AssertionError('CPU must not build model input')), \
             patch.object(self.app.engine, 'respond', side_effect=respond), \
             patch('services.game.rooms.model_decision') as model, \
             patch('services.game.rooms.default_decision') as fallback, \
             patch.object(self.app.ai_quota, 'reserve') as quota:
            status, roster, _ = self.a.request('/api/cpu-opponents')
            self.assertEqual(status, 200, roster)
            status, result, _ = self.a.request('/api/duels', 'POST',
                {'mode': 'cpu', 'deck_id': 'starter', 'cpu_opponent_id': 'level-eight', 'presentation_sync': True})
            self.assertEqual(status, 201, result)
            room, state = result['duel_id'], result['state']
            self.assertEqual(state['mode'], 'cpu')
            self.assertEqual(state['ai_status']['route'], 'cpu')
            self.assertTrue(state['ai_status']['autoplay'], 'computer play is independent of ai_autoplay=False')
            self.assertFalse(state['ai_local'])
            self.assertEqual(state['ai_profiles'], {})
            self.assertTrue(state['players'][1]['cpu'])
            self.assertEqual(state['prompt']['controller'], state['players'][1]['id'])
            self.assertEqual(state['prompt']['title'], '等待电脑操作')
            self.assertEqual(state['prompt']['actions'], [])
            self.assertNotIn('default_actions', state['prompt'])
            self.assertNotIn('mandatory', state['prompt'])
            self.assertNotIn('caption', state['prompt'])
            self.assertNotIn('46986414', json.dumps(state['prompt']))
            self.assertEqual(self.app.engine.created_players[1]['cpu_executor'], 'Level VIII')
            self.assertEqual(self.app.engine.created_players[1]['deck']['name'], '固定电脑卡组')
            self.assertTrue(decided.wait(3))
            self.assertFalse(submitted.is_set(), 'the native decision waits for presentation acknowledgement')
            self.assertEqual(self.a.request(f'/api/duels/{room}/ai-context')[0], 409)
            self.assertEqual(self.a.request(f'/api/duels/{room}/respond', 'POST',
                {'prompt_id': state['prompt']['id'], 'revision': state['revision'], 'action_ids': ['summon']})[0], 403)
            acknowledged = self.a.request(f'/api/duels/{room}/presentation', 'POST',
                {'client_id': 'cpu-test', 'completed_revision': state['revision']})
            self.assertEqual(acknowledged[0], 200, acknowledged[1])
            self.assertTrue(submitted.wait(3))
            model.assert_not_called()
            fallback.assert_not_called()
            quota.assert_not_called()
            module.cpu_decision.assert_called_once()

    def test_cpu_payload_rejects_model_fields_and_only_custom_mode_accepts_an_opponent_deck(self):
        self.cpu_catalog()
        base = {'mode': 'cpu', 'deck_id': 'starter', 'cpu_opponent_id': 'level-eight'}
        for value in ({'profile_id': 'default'}, {'ai_local': True}, {'ai_local_a': False}, {'profile_a_id': 'default'},
                      {'cpu_deck_id': 'starter'}, {'cpu_opponent_id': 'missing'}):
            with self.subTest(value=value):
                status, result, _ = self.a.request('/api/duels', 'POST', {**base, **value})
                self.assertEqual(status, 404 if value == {'cpu_opponent_id': 'missing'} else 400, result)
        self.assertEqual(self.a.request('/api/duels', 'POST', {**base, 'cpu_opponent_id': 'custom'})[0], 400)
        with patch.object(self.app, 'run_ai'):
            status, result, _ = self.a.request('/api/duels', 'POST',
                {**base, 'cpu_opponent_id': 'custom', 'cpu_deck_id': 'starter'})
            self.assertEqual(status, 201, result)
            self.assertEqual(self.app.engine.created_players[1]['cpu_executor'], 'Lucky')
            self.assertEqual(self.app.engine.created_players[1]['deck']['main'], list(range(1, 41)))

    def test_default_duel_mode_requires_a_computer_and_never_creates_a_model_room(self):
        self.cpu_catalog()
        with patch.object(self.app, 'run_ai'):
            status, result, _ = self.a.request('/api/duels', 'POST', {'deck_id': 'starter'})
            self.assertEqual(status, 400, result)
            self.assertIn('电脑对手', result['error'])
            self.assertEqual(self.app.engine.calls, 0)
            status, result, _ = self.a.request('/api/duels', 'POST',
                {'deck_id': 'starter', 'cpu_opponent_id': 'level-eight'})
            self.assertEqual(status, 201, result)
            self.assertEqual(result['state']['mode'], 'cpu')
            self.assertEqual(result['state']['ai_profiles'], {})

    def test_real_http_computer_plays_legal_preset_with_private_prompts_and_no_model_fallback(self):
        catalog = Catalog(resource_config())
        try:
            cpu.native_command({})
        except ValueError as error:
            self.skipTest(str(error))
        engine = DuelEngine(native_config({'enforce_regulation': True}), catalog)
        if not engine.available:
            self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        self.assertTrue(self.app.config['enforce_regulation'])
        self.app.config['ai']['base_url'] = 'https://model.invalid/v1'
        # This native preset and the human academy deck both obey the current
        # banlist, so the HTTP route exercises the production validation path.
        opponent = next(record for record in catalog._cpu_records
                        if record['executor'] == 'MokeyMokey' and 'deck' in record)
        deck = catalog.deck('blue-eyes')
        catalog.validate_deck(opponent['deck'], regulation=True)
        catalog.validate_deck(deck, regulation=True)
        status, copied, _ = self.a.request('/api/decks', 'POST',
            {'name': 'HTTP CPU regression', **{key: deck[key] for key in ('main', 'extra', 'side')}})
        self.assertEqual(status, 201, copied)
        committed, human_after_cpu, waits = [], [], set()
        original_respond = engine.respond

        def respond(room, owner, prompt_id, ids):
            duel = engine.duels[room]
            computer = bool(duel['players'][duel['prompt'].player].get('cpu'))
            result = original_respond(room, owner, prompt_id, ids)
            if computer:
                committed.append(prompt_id)
            elif committed:
                human_after_cpu.append(prompt_id)
            return result

        with patch.object(cpu, 'cpu_decision', wraps=cpu.cpu_decision) as native, \
             patch.object(engine, 'respond', side_effect=respond), \
             patch.object(engine, 'ai_context', side_effect=AssertionError('CPU built model input')), \
             patch('services.game.rooms.model_decision', side_effect=AssertionError('CPU called model')) as model, \
             patch('services.game.rooms.default_decision', side_effect=AssertionError('CPU used fallback')) as fallback, \
             patch.object(self.app.ai_quota, 'reserve', side_effect=AssertionError('CPU used model quota')) as quota:
            status, result, _ = self.a.request('/api/duels', 'POST',
                {'deck_id': copied['id'], 'cpu_opponent_id': opponent['id'],
                 'settings': {'seed': 123}, 'presentation_sync': True})
            self.assertEqual(status, 201, result)
            state, owner = result['state'], self.user_a['id']
            room = result['duel_id']
            self.assertEqual(state['mode'], 'cpu')
            deadline = time.monotonic() + 60
            denied_once = False
            while state['status'] == 'playing' and time.monotonic() < deadline:
                self.assertIsNone(state['ai_status']['error'], state['ai_status'])
                prompt = state.get('prompt')
                if prompt and prompt['player'] != owner:
                    self.assertEqual(set(prompt), {'id', 'player', 'kind', 'min', 'max', 'cancelable',
                                                   'controller', 'title', 'actions'})
                    self.assertEqual(prompt['controller'], prompt['player'])
                    self.assertEqual(prompt['title'], '等待电脑操作')
                    self.assertEqual(prompt['actions'], [])
                    self.assertEqual(state['ai_status']['route'], 'cpu')
                    waits.add(prompt['id'])
                    if not denied_once:
                        denied = self.a.request(f'/api/duels/{room}/respond', 'POST',
                            {'prompt_id': prompt['id'], 'revision': state['revision'], 'action_ids': []})
                        self.assertEqual(denied[0], 403, denied[1])
                        denied_once = True
                status, ack, _ = self.a.request(f'/api/duels/{room}/presentation', 'POST',
                    {'client_id': 'native-cpu-http', 'completed_revision': state['revision']})
                self.assertEqual(status, 200, ack)
                if prompt and prompt['player'] == owner:
                    status, updated, _ = self.a.request(f'/api/duels/{room}/respond', 'POST',
                        {'prompt_id': prompt['id'], 'revision': state['revision'],
                         'action_ids': prompt['default_actions']})
                    self.assertEqual(status, 200, updated)
                else:
                    status, updated, _ = self.a.request(
                        f'/api/duels/{room}?since={state["revision"]}&wait=0.25')
                    self.assertEqual(status, 200, updated)
                state = updated
                if len(committed) >= 2 and human_after_cpu:
                    break
            self.assertGreaterEqual(len(committed), 2, state)
            self.assertTrue(human_after_cpu, 'the human must be able to act after the computer turn')
            self.assertTrue(waits, 'the HTTP client must observe a private computer wait prompt')
            self.assertGreaterEqual(native.call_count, 2)
            model.assert_not_called()
            fallback.assert_not_called()
            quota.assert_not_called()
            self.assertEqual(engine.core.errors, [])
            self.assertEqual(self.a.request(f'/api/duels/{room}/surrender', 'POST', {})[0], 200)

    def test_native_computer_surrender_finishes_its_seat_and_publishes_through_the_owner(self):
        self.cpu_catalog()
        surrendered = threading.Event()
        module = ModuleType('services.game.cpu')
        module.CpuSurrender = type('CpuSurrender', (ValueError,), {})
        module.cpu_decision = Mock(side_effect=module.CpuSurrender('native surrender'))
        original = self.app.engine.surrender
        calls = []

        def surrender(room, player):
            calls.append(player)
            original(room, player)
            self.app.engine.states[room]['winner'] = self.user_a['id']
            self.app.engine.states[room]['end_reason'] = 'surrender'
            surrendered.set()

        with patch.dict(sys.modules, {'services.game.cpu': module}), \
             patch.object(self.app.engine, 'cpu_context', create=True, side_effect=self.app.engine.snapshot), \
             patch.object(self.app.engine, 'surrender', side_effect=surrender):
            status, result, _ = self.a.request('/api/duels', 'POST',
                {'mode': 'cpu', 'deck_id': 'starter', 'cpu_opponent_id': 'level-eight'})
            self.assertEqual(status, 201, result)
            self.assertTrue(surrendered.wait(3))
            room = result['duel_id']
            status, state, _ = self.a.request(f'/api/duels/{room}')
            self.assertEqual(status, 200, state)
            self.assertEqual(calls, [state['players'][1]['id']])
            self.assertEqual(state['status'], 'finished')
            self.assertEqual(state['winner'], self.user_a['id'])
            self.assertTrue(self.app.duel_meta[room]['settled'])
            self.assertIsNone(state['ai_status']['error'])

    def test_practice_compatibility_entry_uses_the_native_script_without_profiles_or_models(self):
        self.cpu_catalog()
        original_get = self.app.storage.get_item

        def get(kind, *args, **kwargs):
            self.assertNotEqual(kind, 'profiles')
            return original_get(kind, *args, **kwargs)

        with patch.object(self.app.storage, 'get_item', side_effect=get), \
             patch('services.game.rooms.model_decision') as model:
            status, result, _ = self.a.request('/api/duels', 'POST',
                {'mode': 'practice', 'academy_id': 'starter', 'presentation_sync': True})
            self.assertEqual(status, 201, result)
            self.assertEqual(self.app.engine.practice_id, 'starter')
            self.assertEqual(result['state']['mode'], 'practice')
            self.assertEqual(result['state']['ai_routes'], {})
            self.assertTrue(result['state']['presentation_sync'])
            model.assert_not_called()

    def test_restored_cpu_rooms_cannot_restore_model_routes_or_profiles(self):
        for computer_side in (0, 1):
            with self.subTest(computer_side=computer_side):
                meta = {'ai_routes': {'cpu:one': 'browser'}, 'ai_local': True,
                        'profiles': {'cpu:one': {'id': 'model-twin'}}, 'ai_paused': True, 'autoplay': False}
                players = [{'id': 'human'}, {'id': 'cpu:one'}]
                if computer_side == 0: players.reverse()
                RoomLifecycle.configure_cpu_routes(meta, {'mode': 'cpu', 'players': players})
                self.assertEqual(meta['ai_routes'], {'cpu:one': 'cpu'})
                self.assertFalse(meta['ai_local'])
                self.assertEqual(meta['profiles'], {})
                self.assertTrue(meta['autoplay'])
                self.assertTrue(meta['ai_paused'])

    def test_native_computer_first_restores_correct_route_and_private_hand(self):
        catalog = Catalog(resource_config())
        engine = DuelEngine(native_config({'enforce_regulation': False}), catalog)
        if not engine.available: self.skipTest(engine.error)
        self.app.engine.close()
        self.app.catalog, self.app.engine = catalog, engine
        owner = self.user_a['id']
        deck = catalog.deck('blue-eyes')
        with patch('services.game.duel.secrets.randbelow', return_value=1):
            room = self.app.create_duel([
                {'id': owner, 'name': 'Human', 'deck': deck},
                {'id': 'cpu:restore', 'name': 'Computer', 'deck': deck, 'cpu': True, 'ai': True,
                 'controller': owner, 'cpu_executor': 'Blue-Eyes'},
            ], 'cpu', settings={'seed': 42})
        meta = self.app.duel_meta[room]
        meta.update(ai_paused=True)
        self.app.persist_room(room)
        checkpoint = engine.export_duel(room)
        engine.close(room)
        self.app.duel_meta.pop(room)
        self.app.restore_rooms()
        self.assertEqual(self.app.recovery_report['restored'], 1)
        self.assertEqual(engine.export_duel(room), checkpoint)
        self.assertEqual(self.app.duel_meta[room]['ai_routes'], {'cpu:restore': 'cpu'})
        viewed = self.app.state(room, owner)
        self.assertEqual(viewed['board']['viewer_side'], 1)
        self.assertTrue(viewed['players'][0]['cpu'])
        self.assertTrue(all(card['code'] == 0 for card in viewed['players'][0]['zones']['hand']))
        context = engine.cpu_context(room, owner)
        self.assertEqual(context['side'], 0)
        self.assertEqual(context['executor'], 'Blue-Eyes')
