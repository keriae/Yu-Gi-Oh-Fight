"""First-turn policy is server-owned except for the custom-room host's rules."""
import copy
import unittest
from unittest.mock import patch

from services.game.application import Application
from .helpers import FakeCatalog, FakeEngine
from . import test_server as servers
from .test_cpu_rooms import CpuCatalog
from . import test_custom_rooms as customs


class TurnOrderHttpTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register
    create = customs.CustomRoomHttpTests.create
    action = customs.CustomRoomHttpTests.action
    prepared = customs.CustomRoomHttpTests.prepared

    def test_solo_modes_default_to_random_and_reject_forced_turns(self):
        self.app.catalog = CpuCatalog()
        for mode in ('cpu', 'ai', 'ai-vs-ai'):
            with self.subTest(mode=mode), patch.object(self.app, 'run_ai'):
                body = {'mode': mode, 'deck_id': 'starter'}
                if mode == 'cpu': body['cpu_opponent_id'] = 'level-eight'
                before = self.app.engine.calls
                for turn_order in ('host', 'guest'):
                    status, result, _ = self.a.request('/api/duels', 'POST',
                        {**body, 'settings': {'turn_order': turn_order}})
                    self.assertEqual(status, 400, result)
                    self.assertIn('自定义房间', result['error'])
                self.assertEqual(self.app.engine.calls, before)
                status, result, _ = self.a.request('/api/duels', 'POST', body)
                self.assertEqual(status, 201, result)
                self.assertEqual(self.app.engine.created_settings['turn_order'], 'random')
                self.assertEqual(result['state']['settings']['turn_order'], 'random')
                self.assertEqual(self.a.request('/api/duels/'+result['duel_id']+'/surrender', 'POST', {})[0], 200)

    def test_matching_rejects_turn_configuration_and_uses_random_default(self):
        for fields in ({'turn_order': 'host'}, {'settings': {'turn_order': 'guest'}},
                       {'settings': {'turn_order': 'random'}}):
            status, result, _ = self.a.request('/api/match', 'POST', {'deck_id': 'starter', **fields})
            self.assertEqual(status, 400, result)
        self.assertEqual(self.app.engine.calls, 0)
        self.assertEqual(self.a.request('/api/match', 'POST', {'deck_id': 'starter'})[1]['status'], 'queued')
        status, result, _ = self.b.request('/api/match', 'POST', {'deck_id': 'starter'})
        self.assertEqual((status, result['status']), (200, 'matched'))
        self.assertEqual(self.app.engine.created_settings['turn_order'], 'random')

    def test_custom_room_default_and_choices_survive_restart_and_reach_core(self):
        for turn_order in (None, 'random', 'host', 'guest'):
            with self.subTest(turn_order=turn_order):
                fields = {} if turn_order is None else {'settings': {'turn_order': turn_order}}
                room = self.prepared(**fields)
                chosen = turn_order or 'random'
                self.assertEqual(room['settings']['turn_order'], chosen)
                self.app.close()
                self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=FakeEngine())
                status, restored, _ = self.a.request('/api/rooms/'+room['id'])
                self.assertEqual(status, 200, restored)
                self.assertEqual(restored['settings']['turn_order'], chosen)
                status, started, _ = self.action(self.a, room, 'start')
                self.assertEqual(status, 200, started)
                self.assertEqual(self.app.engine.created_settings['turn_order'], chosen)
                self.assertEqual([person['id'] for person in self.app.engine.created_players],
                                 [self.user_a['id'], self.user_b['id']])
                self.assertEqual(self.a.request('/api/duels/'+started['duel_id']+'/surrender', 'POST', {})[0], 200)
                self.assertEqual(self.action(self.a, room, 'close')[0], 200)

    def test_legacy_waiting_room_gets_random_default_on_restart_and_start(self):
        room = self.prepared()
        legacy = copy.deepcopy(self.app.lobbies.rooms[room['id']])
        legacy['settings'].pop('turn_order')
        self.app.storage.save_lobby(room['id'], legacy)
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=FakeEngine())
        status, restored, _ = self.a.request('/api/rooms/'+room['id'])
        self.assertEqual(status, 200, restored)
        self.assertEqual(restored['settings']['turn_order'], 'random')
        status, started, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, started)
        self.assertEqual(self.app.engine.created_settings['turn_order'], 'random')
        self.assertEqual(self.app.storage.lobbies()[0]['settings']['turn_order'], 'random')

    def test_custom_room_rejects_invalid_values_before_storage(self):
        for value in ('first', '', 0, True, None, [], {}):
            with self.subTest(value=value):
                status, result, _ = self.a.request('/api/rooms', 'POST',
                    {'name': '好友决斗', 'deck_id': 'starter', 'settings': {'turn_order': value}})
                self.assertEqual(status, 400, result)
                self.assertEqual(self.app.storage.lobbies(), [])


if __name__ == '__main__': unittest.main()
