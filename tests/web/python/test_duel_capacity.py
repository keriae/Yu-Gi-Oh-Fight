"""Admission limits cover every native game entry and retain ongoing games."""
from concurrent.futures import ThreadPoolExecutor
import copy
import threading
import unittest
from unittest.mock import patch

from services.game.rooms import RoomLifecycle
from services.game.validation import ApiError
from .helpers import Client
from .test_cpu_rooms import CpuCatalog
from .test_multiplayer_persistence import MultiplayerPersistenceContract
from . import test_server as servers


class DuelCapacityHTTPTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def ai(self, client):
        return client.request('/api/duels', 'POST', {'mode': 'ai', 'deck_id': 'starter'})

    def test_all_single_player_game_entry_points_reject_full_capacity_before_native_creation(self):
        self.config['max_duels'] = 1
        self.app.catalog = CpuCatalog()
        status, first, _ = self.ai(self.a)
        self.assertEqual(status, 201, first)
        original = copy.deepcopy(self.app.storage.active_duels())
        requests = (
            ('/api/duels', {'mode': 'ai', 'deck_id': 'starter'}),
            ('/api/duels', {'mode': 'ai-vs-ai', 'deck_id': 'starter'}),
            ('/api/duels', {'mode': 'cpu', 'deck_id': 'starter', 'cpu_opponent_id': 'level-eight'}),
            ('/api/duels', {'mode': 'puzzle', 'puzzle_id': 'puzzle-sample1'}),
            ('/api/duels', {'mode': 'practice', 'academy_id': 'starter'}),
            ('/api/academy/starter/practice', {}),
        )
        for route, body in requests:
            with self.subTest(mode=body.get('mode', 'academy')):
                status, result, _ = self.b.request(route, 'POST', body)
                self.assertEqual(status, 503, result)
                self.assertIn('对战已达上限', result['error'])
                self.assertEqual(self.app.engine.calls, 1)
                self.assertEqual(self.app.active_duel_count(), 1)
        self.assertEqual(self.app.storage.active_duels(), original)
        self.assertEqual(self.a.request('/api/duels/'+first['duel_id'])[0], 200)

    def test_finished_result_cache_releases_game_slot_immediately(self):
        self.config['max_duels'] = 1
        status, first, _ = self.ai(self.a)
        self.assertEqual(status, 201, first)
        did = first['duel_id']
        status, terminal, _ = self.a.request('/api/duels/'+did+'/surrender', 'POST', {})
        self.assertEqual(status, 200, terminal)
        self.assertEqual(self.app.active_duel_count(), 0)
        self.assertIn(did, self.app.engine.states, 'result cache remains available while its slot is free')
        status, second, _ = self.ai(self.b)
        self.assertEqual(status, 201, second)
        self.assertEqual(self.app.active_duel_count(), 1)
        self.assertEqual(len(self.app.engine.states), 2)
        self.assertEqual(len(self.app.storage.active_duels()), 1)

    def test_concurrent_new_games_cannot_both_take_the_last_slot(self):
        self.config['max_duels'] = 1
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(self.ai, (self.a, self.b)))
        self.assertEqual(sorted(item[0] for item in results), [201, 503], results)
        self.assertEqual(self.app.engine.calls, 1)
        self.assertEqual(self.app.active_duel_count(), 1)
        self.assertEqual(len(self.app.storage.active_duels()), 1)

    def test_failed_native_creation_does_not_reserve_a_game_slot(self):
        self.config['max_duels'] = 1
        with patch.object(self.app.engine, 'create', side_effect=ValueError('native allocation failed')):
            self.assertEqual(self.ai(self.a)[0], 400)
        self.assertEqual(self.app.active_duel_count(), 0)
        status, second, _ = self.ai(self.b)
        self.assertEqual(status, 201, second)
        self.assertEqual(self.app.active_duel_count(), 1)

    def test_waiting_lobbies_use_their_own_bounded_capacity_without_consuming_game_slots(self):
        self.config['max_duels'] = 1
        self.config['max_online_users'] = 2
        created = []
        for client in (self.a, self.b):
            status, room, _ = client.request('/api/rooms', 'POST', {'name': '等待好友', 'deck_id': 'starter'})
            self.assertEqual(status, 201, room)
            created.append(room)
        self.assertEqual(self.app.active_duel_count(), 0)
        user = self.app.storage.create_user('capacity-third', 'password123')
        self.app.seed_user(user['id'])
        with self.assertRaises(ApiError) as full:
            self.app.lobbies.create(user, {'name': '另一个等待房间', 'deck_id': 'starter'})
        self.assertEqual(full.exception.status, 409)
        self.assertIn('房间已满', full.exception.message)
        self.assertEqual(self.a.request('/api/rooms/'+created[0]['id']+'/close', 'POST', {})[0], 200)
        status, admitted, _ = self.ai(self.a)
        self.assertEqual(status, 201, admitted)
        self.assertEqual(self.app.active_duel_count(), 1)

    def test_custom_room_capacity_rejection_preserves_seats_readiness_and_start_identity(self):
        self.config['max_duels'] = 1
        status, room, _ = self.a.request('/api/rooms', 'POST', {'name': '好友决斗', 'deck_id': 'starter'})
        self.assertEqual(status, 201, room)
        path = '/api/rooms/'+room['id']
        self.assertEqual(self.b.request(path+'/join', 'POST', {'deck_id': 'starter'})[0], 200)
        for client in (self.a, self.b):
            self.assertEqual(client.request(path+'/ready', 'PUT', {'ready': True})[0], 200)
        third = Client(self.base)
        self.register(third, 'capacity-third')
        status, active, _ = self.ai(third)
        self.assertEqual(status, 201, active)
        before = copy.deepcopy(self.app.storage.lobbies())
        status, result, _ = self.a.request(path+'/start', 'POST', {})
        self.assertEqual(status, 503, result)
        self.assertEqual(self.app.storage.lobbies(), before, 'a full server writes no uncertain start intent')
        self.assertEqual(self.app.engine.calls, 1)
        self.assertEqual(third.request('/api/duels/'+active['duel_id']+'/surrender', 'POST', {})[0], 200)
        status, started, _ = self.a.request(path+'/start', 'POST', {})
        self.assertEqual(status, 200, started)
        self.assertEqual(started['status'], 'playing')
        self.assertEqual(started['players'], self.a.request(path)[1]['players'])
        self.assertEqual(self.app.active_duel_count(), 1)


class NativeDuelCapacityTests(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    restart = MultiplayerPersistenceContract.restart
    match = MultiplayerPersistenceContract.match
    state = MultiplayerPersistenceContract.state
    step = MultiplayerPersistenceContract.step

    def test_full_match_creation_retains_older_waiter_and_can_retry_after_another_game_finishes(self):
        self.config['max_duels'] = 1
        first = self.match()
        decks = [self.app.storage.put_item('decks', uid, dict(self.deck)) for uid in self.user_ids[2:]]
        status, queued, _ = self.clients[2].request('/api/match', 'POST', {'deck_id': decks[0]['id']})
        self.assertEqual(status, 200, queued)
        self.assertEqual(queued['status'], 'queued')
        status, rejected, _ = self.clients[3].request('/api/match', 'POST', {'deck_id': decks[1]['id']})
        self.assertEqual(status, 503, rejected)
        self.assertEqual(self.clients[2].request('/api/match')[1], queued)
        self.assertEqual(self.clients[3].request('/api/match')[1]['status'], 'idle')
        self.assertEqual(self.app.active_duel_count(), 1)
        self.assertEqual(self.clients[0].request('/api/duels/'+first+'/surrender', 'POST', {})[0], 200)
        status, paired, _ = self.clients[3].request('/api/match', 'POST', {'deck_id': decks[1]['id']})
        self.assertEqual(status, 200, paired)
        self.assertEqual(paired['status'], 'matched')
        self.assertEqual(self.clients[2].request('/api/match')[1]['duel_id'], paired['duel_id'])
        self.assertEqual(self.app.active_duel_count(), 1)

    def test_lowered_limit_restores_existing_games_and_blocks_only_new_admission(self):
        self.config['max_duels'] = 2
        # Cover both starting seats rather than depending on random order.
        with patch('services.game.duel.secrets.randbelow', side_effect=(0, 1)):
            first, second = self.match(), self.match(2, 3)
        original = {first, second}
        self.assertEqual(self.state(first)['prompt']['controller'], self.user_ids[0])
        self.assertEqual(self.state(second, 2)['prompt']['controller'], self.user_ids[3])
        self.config['max_duels'] = 1
        self.restart(crash=True)
        self.assertEqual(self.app.recovery_report['restored'], 2)
        self.assertEqual(self.app.active_duel_count(), 2)
        self.assertEqual(set(self.app.duel_meta), original)
        for room in original:
            owner = self.app.duel_meta[room]['users'][0]
            status, state, _ = self.users[owner].request('/api/duels/'+room)
            self.assertEqual(status, 200, state)
            status, state, _ = self.users[state['prompt']['controller']].request('/api/duels/'+room)
            self.assertEqual(status, 200, state)
            prompt = state['prompt']
            status, next_state, _ = self.users[prompt['controller']].request('/api/duels/'+room+'/respond', 'POST', {
                'prompt_id': prompt['id'], 'revision': state['revision'], 'action_ids': prompt['default_actions']})
            self.assertEqual(status, 200, next_state)
        user = self.app.storage.create_user('capacity-after-restart', 'password123')
        self.app.seed_user(user['id'])
        players = [
            {'id': user['id'], 'name': user['username'], 'deck': dict(self.deck)},
            {'id': 'capacity-ai', 'name': '测试分身', 'ai': True, 'controller': user['id'], 'deck': dict(self.deck)},
        ]
        with self.assertRaises(ApiError) as rejected:
            self.app.create_duel(players, 'ai')
        self.assertEqual(rejected.exception.status, 503)
        self.assertEqual(self.app.active_duel_count(), 2)
        self.assertEqual(set(self.app.duel_meta), original)


class NativeCapacityCountingTests(unittest.TestCase):
    def test_actual_native_instances_are_counted_without_copying_private_snapshots(self):
        class Engine:
            duels = {'restored': {'status': 'playing'}, 'finished': {'status': 'finished'}, 'error': {'status': 'error'}}

            def snapshot(self, *args):
                raise AssertionError('capacity must not copy private card snapshots')

        app = RoomLifecycle.__new__(RoomLifecycle)
        app.engine = Engine()
        app.duel_lock = threading.RLock()
        app.duel_meta = {}
        app.config = {'max_duels': 1}
        self.assertEqual(app.active_duel_count(), 1)
        with self.assertRaises(ApiError) as full:
            app.require_duel_capacity()
        self.assertEqual(full.exception.status, 503)


if __name__ == '__main__':
    unittest.main()
