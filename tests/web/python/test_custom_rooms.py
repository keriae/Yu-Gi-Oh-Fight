"""Custom-room HTTP roles, readiness, concurrency and durable start identity."""
import copy
from concurrent.futures import ThreadPoolExecutor
import time
import unittest
from unittest.mock import patch

from services.game.application import Application
from services.game.validation import ApiError
from .helpers import Client, FakeEngine, FakeCatalog
from . import test_server as servers


class DurableLobbyEngine(FakeEngine):
    def export_duel(self, did):
        return {'id': did, 'state': copy.deepcopy(self.states[did])}

    def restore_duel(self, checkpoint):
        self.states[checkpoint['id']] = copy.deepcopy(checkpoint['state'])
        return checkpoint['id']

    def spectator_snapshot(self, did):
        state = copy.deepcopy(self.states[did])
        state.update(prompt=None, spectator=True)
        return state

    def close(self, did=None):
        if did: self.states.pop(did, None)
        else: self.states.clear()


class CustomRoomHttpTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def create(self, **fields):
        status, room, _ = self.a.request('/api/rooms', 'POST',
            {'name': '好友决斗', 'deck_id': 'starter', **fields})
        self.assertEqual(status, 201, room)
        return room

    def action(self, client, room, action, body=None):
        return client.request('/api/rooms/'+room['id']+'/'+action,
                              'PUT' if action == 'ready' else 'POST', body or {})

    def prepared(self, **fields):
        room = self.create(**fields)
        self.assertEqual(self.action(self.b, room, 'join', {'role': 'player', 'deck_id': 'starter'})[0], 200)
        for client in (self.a, self.b):
            self.assertEqual(self.action(client, room, 'ready', {'ready': True})[0], 200)
        return room

    def viewer(self, room, name='charlie'):
        client = Client(self.base)
        user = self.register(client, name)
        self.assertEqual(self.action(client, room, 'join', {'role': 'spectator'})[0], 200)
        return client, user

    def test_private_room_is_invite_only_in_directory_and_never_discloses_deck_contents(self):
        room = self.create(visibility='private', settings={'lp': 4000, 'seed': 123})
        self.assertEqual(self.b.request('/api/rooms')[1]['items'], [])
        self.assertEqual(self.a.request('/api/rooms')[1]['items'][0]['id'], room['id'])
        viewed = self.b.request('/api/rooms/'+room['id'].lower())[1]
        self.assertEqual(viewed['code'], room['id'])
        self.assertIsNone(viewed['my_role'])
        self.assertIsNone(viewed['my_deck_id'])
        self.assertNotIn('deck', viewed['players'][0])
        self.assertNotIn('deck_id', viewed['players'][0])
        self.assertNotIn('seed', viewed['settings'])
        self.assertEqual(room['my_deck_id'], 'starter')
        self.assertEqual(Client(self.base).request('/api/rooms')[0], 401)
        self.assertEqual(self.b.request('/api/rooms/missing')[0], 404)
        self.assertEqual(self.a.request('/api/session')[1]['active_room_id'], room['id'])

    def test_two_players_ready_before_host_start_and_repeat_start_returns_one_game(self):
        room = self.create(settings={'lp': 4000})
        self.assertEqual(self.action(self.a, room, 'start')[0], 409)
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.action(self.b, room, 'start')[0], 403)
        for client in (self.a, self.b): self.assertEqual(self.action(client, room, 'ready', {'ready': True})[0], 200)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: self.action(self.a, room, 'start'), range(2)))
        self.assertTrue(all(result[0] == 200 for result in results), results)
        self.assertEqual(results[0][1]['duel_id'], results[1][1]['duel_id'])
        self.assertEqual(self.app.engine.calls, 1)
        did = results[0][1]['duel_id']
        self.assertEqual(self.app.engine.created_settings['lp'], 4000)
        self.assertEqual(self.a.request('/api/duels/'+did)[1]['mode'], 'custom')
        record = self.app.storage.active_duels()[0]
        self.assertEqual(record['meta']['custom_room_id'], room['id'])
        self.assertTrue(record['meta']['allow_spectators'])
        self.assertEqual(record['meta']['users'], [self.user_a['id'], self.user_b['id']])
        self.assertEqual(self.action(self.a, room, 'leave')[0], 409)
        self.assertEqual(self.action(self.a, room, 'close')[0], 409)

    def test_join_competition_claims_only_one_remaining_seat_and_role_switch_requires_leave(self):
        room = self.create()
        c = Client(self.base); self.register(c, 'charlie')
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: self.action(client, room, 'join', {'role': 'player', 'deck_id': 'starter'}), (self.b, c)))
        self.assertEqual(sorted(result[0] for result in results), [200, 409])
        self.assertEqual(len(self.a.request('/api/rooms/'+room['id'])[1]['players']), 2)
        winner = self.b if results[0][0] == 200 else c
        self.assertEqual(self.action(winner, room, 'join', {'role': 'spectator'})[0], 409)
        self.assertEqual(self.action(winner, room, 'leave')[0], 200)
        self.assertEqual(self.action(winner, room, 'join', {'role': 'spectator'})[0], 200)

    def test_changed_deck_clears_readiness_and_foreign_decks_are_rejected(self):
        room = self.prepared()
        self.app.storage.put_item('decks', self.user_a['id'],
            {**FakeCatalog().deck('starter'), 'id': 'second', 'name': '替换卡组'})
        status, changed, _ = self.action(self.a, room, 'ready', {'ready': True, 'deck_id': 'second'})
        self.assertEqual(status, 200, changed)
        own = next(person for person in changed['players'] if person['id'] == self.user_a['id'])
        self.assertFalse(own['ready'])
        self.assertEqual(self.action(self.a, room, 'start')[0], 409)
        self.assertEqual(self.action(self.b, room, 'ready', {'ready': True, 'deck_id': 'second'})[0], 404)
        viewer, _ = self.viewer(room)
        self.assertEqual(self.action(viewer, room, 'ready', {'ready': True})[0], 403)

    def test_waiting_host_leave_transfers_room_and_closed_rooms_release_all_members(self):
        room = self.create()
        self.action(self.b, room, 'join', {'deck_id': 'starter'})
        viewer, _ = self.viewer(room)
        status, transferred, _ = self.action(self.a, room, 'leave')
        self.assertEqual(status, 200, transferred)
        self.assertEqual(transferred['host_id'], self.user_b['id'])
        self.assertEqual(self.action(self.a, room, 'close')[0], 403)
        self.assertEqual(self.action(self.b, room, 'close')[1]['status'], 'closed')
        self.assertIsNone(viewer.request('/api/session')[1]['active_room_id'])
        self.assertIsNone(self.b.request('/api/session')[1]['active_room_id'])
        self.assertEqual(self.action(viewer, room, 'join', {'role': 'spectator'})[0], 409)

    def test_spectator_permissions_revoked_on_leave_and_cannot_write_any_native_action(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared(presentation_sync=True)
        viewer, user = self.viewer(room)
        stranger = Client(self.base); self.register(stranger, 'dave')
        status, started, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, started)
        did = started['duel_id']
        self.assertTrue(viewer.request('/api/duels/'+did)[1]['spectator'])
        self.assertIsNone(viewer.request('/api/duels/'+did)[1]['prompt'])
        self.assertEqual(stranger.request('/api/duels/'+did)[0], 404)
        for action, body in (('respond', {'prompt_id': 'first', 'action_ids': ['summon']}),
                             ('surrender', {}), ('ai', {}), ('ai-control', {'paused': False}),
                             ('presentation', {'client_id': 'viewer', 'completed_revision': 1})):
            with self.subTest(action=action):
                self.assertEqual(viewer.request('/api/duels/'+did+'/'+action, 'POST', body)[0], 403)
        self.assertEqual(viewer.request('/api/duels/'+did+'/deck')[0], 404)
        self.assertEqual(self.action(viewer, room, 'leave')[0], 200)
        self.assertNotIn(user['id'], self.app.duel_meta[did]['spectators'])
        self.assertEqual(viewer.request('/api/duels/'+did)[0], 404)
        self.assertEqual(stranger.request('/api/rooms/'+room['id'])[1]['my_role'], None)
        self.assertEqual(self.action(stranger, room, 'join', {'role': 'spectator'})[0], 200)
        self.assertTrue(stranger.request('/api/duels/'+did)[1]['spectator'])

    def test_finished_observer_leave_and_room_close_never_restore_active_journal(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        viewer, _ = self.viewer(room)
        started = self.action(self.a, room, 'start')[1]
        did = started['duel_id']
        self.assertEqual(self.a.request('/api/duels/'+did+'/surrender', 'POST', {})[0], 200)
        self.assertTrue(self.app.duel_meta[did]['settled'])
        self.assertEqual(self.app.storage.active_duels(), [])
        with patch.object(self.app, 'persist_room', side_effect=AssertionError('Settled room recreated')):
            self.assertEqual(self.action(viewer, room, 'leave')[0], 200)
            self.assertEqual(self.action(self.a, room, 'close')[1]['status'], 'closed')
        self.assertEqual(self.app.storage.active_duels(), [])

    def test_disabled_spectators_and_active_queue_or_other_room_are_rejected(self):
        room = self.create(allow_spectators=False)
        self.assertEqual(self.action(self.b, room, 'join', {'role': 'spectator'})[0], 403)
        self.assertEqual(self.a.request('/api/duels', 'POST', {'mode': 'ai', 'deck_id': 'starter'})[0], 409)
        self.assertEqual(self.a.request('/api/match', 'POST', {'deck_id': 'starter'})[0], 409)
        self.assertEqual(self.a.request('/api/rooms', 'POST', {'name': 'Second', 'deck_id': 'starter'})[0], 409)
        self.assertEqual(self.b.request('/api/match', 'POST', {'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 409)
        self.b.request('/api/match', 'DELETE')
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)

    def test_waiting_lobby_survives_restart_and_terminal_lobbies_expire(self):
        room = self.create()
        self.action(self.b, room, 'join', {'deck_id': 'starter'})
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=DurableLobbyEngine())
        restored = self.a.request('/api/rooms/'+room['id'])[1]
        self.assertEqual([person['id'] for person in restored['players']], [self.user_a['id'], self.user_b['id']])
        self.assertEqual(restored['settings'], room['settings'])
        self.action(self.a, room, 'close')
        stored = self.app.lobbies.rooms[room['id']]
        stored['updated_at'] = int(time.time()) - int(self.config['duel_timeout_seconds']) - 10
        self.app.storage.save_lobby(room['id'], stored)
        self.assertEqual(self.a.request('/api/rooms/'+room['id'])[0], 404)
        self.assertEqual(self.app.storage.lobbies(), [])

    def test_expired_room_cannot_be_revived_by_join_and_admitted_game_outlives_stale_lobby(self):
        room = self.create()
        self.app.lobbies.rooms[room['id']]['updated_at'] = int(time.time()) - int(self.config['duel_timeout_seconds']) - 10
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 409)
        self.assertEqual(self.app.lobbies.rooms[room['id']]['status'], 'closed')
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        started = self.action(self.a, room, 'start')[1]
        stale = self.app.lobbies.rooms[room['id']]
        stale.update(status='waiting', duel_id=None, start_intent=True,
                     updated_at=int(time.time()) - int(self.config['duel_timeout_seconds']) - 10)
        recovered = self.a.request('/api/rooms/'+room['id'])[1]
        self.assertEqual(recovered['status'], 'playing')
        self.assertEqual(recovered['duel_id'], started['duel_id'])

    def test_final_lobby_write_failure_keeps_durable_game_and_restart_relinks_it(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        original = self.app.storage.save_lobby
        def save(room_id, data):
            if data.get('duel_id'): raise RuntimeError('lost lobby commit')
            return original(room_id, data)
        with patch.object(self.app.storage, 'save_lobby', side_effect=save):
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
        self.assertEqual(self.app.engine.calls, 1)
        did = next(iter(self.app.duel_meta))
        self.assertEqual(self.app.storage.active_duels()[0]['meta']['custom_room_id'], room['id'])
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=DurableLobbyEngine())
        status, recovered, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, recovered)
        self.assertEqual(recovered['duel_id'], did)
        self.assertEqual(self.app.engine.calls, 0)

    def test_failed_initial_intent_write_or_native_creation_never_loses_prepared_room(self):
        room = self.prepared()
        with patch.object(self.app.storage, 'save_lobby', side_effect=RuntimeError('unavailable')):
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
        self.assertEqual(self.app.engine.calls, 0)
        with patch.object(self.app.engine, 'create', side_effect=ValueError('native creation failed')):
            self.assertEqual(self.action(self.a, room, 'start')[0], 400)
        current = self.a.request('/api/rooms/'+room['id'])[1]
        self.assertEqual(current['status'], 'waiting')
        self.assertTrue(all(person['ready'] for person in current['players']))

    def test_native_commit_acknowledgement_loss_reuses_game_on_retry_and_restart(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        original = self.app.storage.save_active_duel
        failed = False
        def save(duel_id, data):
            nonlocal failed
            original(duel_id, data)
            if not failed and data['meta'].get('custom_room_id') == room['id']:
                failed = True
                raise RuntimeError('COMMIT succeeded but acknowledgement was lost')
        with patch.object(self.app.storage, 'save_active_duel', side_effect=save):
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
        records = self.app.storage.active_duels()
        self.assertEqual(len(records), 1)
        did = records[0]['id']
        self.assertEqual(self.app.engine.calls, 1)
        status, recovered, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, recovered)
        self.assertEqual(recovered['duel_id'], did)
        self.assertEqual(self.app.engine.calls, 1)
        self.assertEqual(list(self.app.engine.states), [did])
        self.assertNotIn('start_intent', self.app.lobbies.rooms[room['id']])
        self.assertNotIn('start_uncertain', self.app.lobbies.rooms[room['id']])
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=DurableLobbyEngine())
        status, restarted, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, restarted)
        self.assertEqual(restarted['duel_id'], did)
        self.assertEqual(self.app.engine.calls, 0)
        self.assertEqual([record['id'] for record in self.app.storage.active_duels()], [did])

    def test_uncertain_native_commit_blocks_another_start_until_durable_lookup_recovers(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        original = self.app.storage.save_active_duel
        def save(duel_id, data):
            original(duel_id, data)
            raise RuntimeError('COMMIT succeeded but acknowledgement was lost')
        with patch.object(self.app.storage, 'save_active_duel', side_effect=save), \
             patch.object(self.app.storage, 'active_duels', side_effect=RuntimeError('durable lookup unavailable')):
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
            self.assertEqual(self.app.engine.calls, 1)
            self.assertEqual(self.app.engine.states, {})
            intent = self.app.lobbies.rooms[room['id']]
            self.assertTrue(intent['start_intent'])
            self.assertTrue(intent['start_uncertain'])
            self.assertTrue(self.app.storage.lobbies()[0]['start_uncertain'])
        records = self.app.storage.active_duels()
        self.assertEqual(len(records), 1)
        did = records[0]['id']
        status, recovered, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, recovered)
        self.assertEqual(recovered['duel_id'], did)
        self.assertEqual(self.app.engine.calls, 1)
        self.assertEqual(list(self.app.engine.states), [did])

    def test_native_save_failure_before_commit_keeps_room_ready_for_one_new_game(self):
        self.app.engine = DurableLobbyEngine()
        room = self.prepared()
        with patch.object(self.app.storage, 'save_active_duel', side_effect=RuntimeError('failed before COMMIT')):
            self.assertEqual(self.action(self.a, room, 'start')[0], 503)
        self.assertEqual(self.app.storage.active_duels(), [])
        current = self.a.request('/api/rooms/'+room['id'])[1]
        self.assertEqual(current['status'], 'waiting')
        self.assertTrue(all(person['ready'] for person in current['players']))
        self.assertNotIn('start_uncertain', self.app.lobbies.rooms[room['id']])
        status, recovered, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, recovered)
        self.assertEqual(len(self.app.engine.states), 1)
        self.assertEqual([record['id'] for record in self.app.storage.active_duels()], [recovered['duel_id']])

    def test_invalid_room_payload_fields_and_values_do_not_create_rooms(self):
        for fields in ({'name': ''}, {'visibility': 'unknown'}, {'allow_spectators': 'yes'},
                       {'profile_id': 'default'}, {'settings': {'lp': -1}}, {'deck_id': 'missing'}):
            with self.subTest(fields=fields):
                status = self.a.request('/api/rooms', 'POST', {'name': 'Room', 'deck_id': 'starter', **fields})[0]
                self.assertEqual(status, 404 if fields == {'deck_id': 'missing'} else 400)
        self.assertEqual(self.app.storage.lobbies(), [])


if __name__ == '__main__': unittest.main()
