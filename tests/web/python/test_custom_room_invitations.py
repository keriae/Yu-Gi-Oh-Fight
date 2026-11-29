"""Account-addressed room invitations use generated accounts and real HTTP."""
from concurrent.futures import ThreadPoolExecutor
import json
import threading
import time
import unittest
from unittest.mock import patch

from services.game.application import Application
from services.game.lobbies import CustomRooms
from .helpers import Client, FakeCatalog, FakeEngine
from .test_custom_rooms import DurableLobbyEngine
from . import test_server as servers


class CustomRoomInvitationHttpTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def new_account(self, username):
        client = Client(self.base)
        return client, self.register(client, username)

    def create_room(self, client=None, **fields):
        status, room, _ = (client or self.a).request('/api/rooms', 'POST',
            {'name': '用户名邀请房间', 'deck_id': 'starter', **fields})
        self.assertEqual(status, 201, room)
        return room

    def action(self, client, room, action, body=None):
        return client.request('/api/rooms/' + room['id'] + '/' + action,
                              'PUT' if action == 'ready' else 'POST', body or {})

    def invite(self, room, username='bob', role='player', client=None):
        status, invitation, _ = self.action(client or self.a, room, 'invite', {'username': username, 'role': role})
        self.assertEqual(status, 201, invitation)
        self.assertEqual(invitation['room_id'], room['id'])
        self.assertEqual(invitation['role'], role)
        self.assertEqual(invitation['status'], 'pending')
        self.assertGreater(invitation['expires_at'], invitation['created_at'])
        return invitation

    def inbox(self, client):
        status, result, _ = client.request('/api/room-invitations')
        self.assertEqual(status, 200, result)
        return result['items']

    def respond(self, client, invitation, action='accept', body=None):
        return client.request('/api/room-invitations/' + invitation['id'] + '/' + action, 'POST', body or {})

    def restart(self):
        self.app.close()
        self.app = self.server.app = Application(self.config, catalog=FakeCatalog(), engine=FakeEngine())

    def test_registration_uses_unique_username_while_display_names_can_match(self):
        contender = Client(self.base)
        status, error, _ = contender.request('/api/auth/register', 'POST',
            {'username': 'ALICE', 'password': 'password456'})
        self.assertEqual(status, 409, error)
        self.assertEqual(contender.request('/api/session')[1]['user'], None)
        for client in (self.a, self.b):
            status, preferences, _ = client.request('/api/preferences', 'PUT', {'display_name': '同名决斗者'})
            self.assertEqual(status, 200, preferences)
        self.assertEqual(self.a.request('/api/session')[1]['user']['username'], 'alice')
        self.assertEqual(self.b.request('/api/session')[1]['user']['username'], 'bob')
        status, login, _ = contender.request('/api/auth/login', 'POST',
            {'username': 'AlIcE', 'password': 'password123'})
        self.assertEqual(status, 200, login)
        self.assertEqual(login['user'], self.user_a)
        with self.app.storage.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM users WHERE username=?', ('alice',)).fetchone()[0], 1)
        room = self.create_room()
        invitation = self.invite(room, username='BoB')
        self.assertEqual(invitation['recipient']['id'], self.user_b['id'])
        self.assertEqual(invitation['recipient']['username'], 'bob')
        self.assertEqual(invitation['recipient']['name'], '同名决斗者')
        self.assertEqual(self.action(self.a, room, 'invite', {'username': '同名决斗者', 'role': 'player'})[0], 404)

    def test_concurrent_registration_allows_only_one_case_insensitive_username(self):
        clients = [Client(self.base) for _ in range(8)]
        barrier = threading.Barrier(len(clients))
        names = ['InvitePlayer', 'inviteplayer', 'INVITEPLAYER', 'InvitePLAYER'] * 2
        def attempt(index):
            barrier.wait(timeout=10)
            return clients[index].request('/api/auth/register', 'POST',
                {'username': names[index], 'password': 'password123'})
        with ThreadPoolExecutor(max_workers=len(clients)) as pool:
            results = list(pool.map(attempt, range(len(clients))))
        self.assertEqual(sorted(result[0] for result in results), [200] + [409] * 7, results)
        winner = next(result[1]['user'] for result in results if result[0] == 200)
        for client, result in zip(clients, results):
            session = client.request('/api/session')[1]['user']
            self.assertEqual(session, winner if result[0] == 200 else None)
        with self.app.storage.connection() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM users WHERE username=?', ('inviteplayer',)).fetchone()[0], 1)

    def test_private_username_invitation_is_delivered_only_to_its_registered_recipient(self):
        stranger, _ = self.new_account('charlie')
        room = self.create_room(visibility='private', settings={'seed': 42})
        invitation = self.invite(room, username='bOb')
        self.assertEqual(invitation['inviter']['id'], self.user_a['id'])
        self.assertEqual(invitation['inviter']['username'], 'alice')
        self.assertEqual(invitation['recipient']['id'], self.user_b['id'])
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(self.inbox(self.a), [])
        self.assertEqual(self.inbox(stranger), [])
        self.assertEqual(stranger.request('/api/rooms')[1]['items'], [])
        public_room = stranger.request('/api/rooms/' + room['id'])[1]
        self.assertNotIn(invitation['id'], json.dumps(public_room))
        self.assertNotIn('password', json.dumps(invitation))
        self.assertNotIn('salt', invitation)
        self.assertNotIn('deck_id', invitation)
        self.assertNotIn('seed', invitation)
        self.assertIsNone(self.b.request('/api/session')[1]['active_room_id'])
        self.assertEqual(self.b.request('/api/session')[1]['room_invitations']['items'], [invitation])
        self.assertEqual(self.b.request('/api/presence', 'POST', {})[1]['room_invitations']['items'], [invitation])
        self.assertEqual(Client(self.base).request('/api/session')[1]['room_invitations']['items'], [])
        self.assertEqual(self.app.engine.calls, 0)

    def test_accepting_a_player_invitation_validates_own_deck_and_joins_exactly_once(self):
        room = self.create_room(visibility='private')
        invitation = self.invite(room)
        foreign = self.a.request('/api/decks', 'POST', {'name': 'Host private', 'main': [1], 'extra': [], 'side': []})[1]
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': foreign['id']})[0], 404)
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        status, joined, _ = self.respond(self.b, invitation, body={'deck_id': 'starter'})
        self.assertEqual(status, 200, joined)
        self.assertEqual(joined['id'], room['id'])
        self.assertEqual(joined['my_role'], 'player')
        self.assertEqual(joined['my_deck_id'], 'starter')
        self.assertEqual([person['id'] for person in joined['players']], [self.user_a['id'], self.user_b['id']])
        self.assertTrue(all(not person['ready'] for person in joined['players']))
        self.assertEqual(self.inbox(self.b), [])
        self.assertEqual(self.b.request('/api/session')[1]['active_room_id'], room['id'])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 2)
        self.assertEqual(self.app.engine.calls, 0)

    def test_spectator_invitation_can_join_a_started_game_without_native_write_permission(self):
        self.app.engine = DurableLobbyEngine()
        spectator, user = self.new_account('charlie')
        room = self.create_room()
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)
        for client in (self.a, self.b):
            self.assertEqual(self.action(client, room, 'ready', {'ready': True})[0], 200)
        status, started, _ = self.action(self.a, room, 'start')
        self.assertEqual(status, 200, started)
        invitation = self.invite(room, username='charlie', role='spectator')
        self.assertEqual(self.respond(spectator, invitation, body={'deck_id': 'starter'})[0], 400)
        status, joined, _ = self.respond(spectator, invitation)
        self.assertEqual(status, 200, joined)
        self.assertEqual(joined['my_role'], 'spectator')
        self.assertEqual([person['id'] for person in joined['spectators']], [user['id']])
        self.assertEqual(self.respond(spectator, invitation, body={'deck_id': 'starter'})[0], 400)
        self.assertEqual([person['id'] for person in self.a.request('/api/rooms/' + room['id'])[1]['spectators']], [user['id']])
        state = spectator.request('/api/duels/' + started['duel_id'])[1]
        self.assertTrue(state['spectator'])
        self.assertIsNone(state['prompt'])
        self.assertEqual(spectator.request('/api/duels/' + started['duel_id'] + '/surrender', 'POST', {})[0], 403)
        self.assertEqual(self.inbox(spectator), [])
        self.assertEqual(self.app.engine.calls, 1)

    def test_declining_is_durable_and_does_not_join_or_accept_a_new_invitation(self):
        room = self.create_room()
        invitation = self.invite(room)
        status, declined, _ = self.respond(self.b, invitation, 'decline')
        self.assertEqual((status, declined), (200, {'declined': True}))
        self.assertEqual(self.inbox(self.b), [])
        self.assertIsNone(self.b.request('/api/session')[1]['active_room_id'])
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        self.assertEqual(self.respond(self.b, invitation, 'decline')[0], 200)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 409)
        replacement = self.invite(room)
        self.assertNotEqual(replacement['id'], invitation['id'])
        self.assertEqual(self.inbox(self.b), [replacement])
        self.restart()
        self.assertEqual(self.inbox(self.b), [replacement])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 409)

    def test_duplicate_invites_do_not_extend_expiry_or_room_lifetime_and_role_change_invalidates_old_id(self):
        room = self.create_room()
        invitation = self.invite(room)
        updated_at = self.app.lobbies.rooms[room['id']]['updated_at']
        with patch('services.game.lobbies.time.time', return_value=invitation['created_at'] + 30):
            repeated = self.invite(room, username='BOB')
        self.assertEqual(repeated, invitation)
        self.assertEqual(self.app.lobbies.rooms[room['id']]['updated_at'], updated_at)
        switched = self.invite(room, role='spectator')
        self.assertNotEqual(switched['id'], invitation['id'])
        self.assertEqual(self.inbox(self.b), [switched])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 404)
        status, joined, _ = self.respond(self.b, switched)
        self.assertEqual(status, 200, joined)
        self.assertEqual(joined['my_role'], 'spectator')

    def test_concurrent_duplicate_sends_create_one_durable_invitation(self):
        room = self.create_room()
        second_host_session = Client(self.base)
        self.assertEqual(second_host_session.request('/api/auth/login', 'POST',
            {'username': 'ALICE', 'password': 'password123'})[0], 200)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda client: self.action(client, room, 'invite',
                {'username': 'BOB', 'role': 'player'}), (self.a, second_host_session)))
        self.assertEqual([result[0] for result in results], [201, 201], results)
        self.assertEqual(results[0][1]['id'], results[1][1]['id'])
        self.assertEqual(self.inbox(self.b), [results[0][1]])
        self.restart()
        self.assertEqual(self.inbox(self.b), [results[0][1]])

    def test_room_invitation_limit_is_bounded_and_expired_entries_release_capacity(self):
        self.new_account('charlie')
        fourth, _ = self.new_account('dave')
        room = self.create_room()
        with patch.object(CustomRooms, 'MAX_ROOM_INVITATIONS', 2):
            first = self.invite(room)
            second = self.invite(room, username='charlie')
            self.assertEqual(self.action(self.a, room, 'invite', {'username': 'dave', 'role': 'player'})[0], 409)
            self.assertEqual(self.invite(room)['id'], first['id'])
            self.assertEqual(self.inbox(fourth), [])
            with patch('services.game.lobbies.time.time', return_value=max(first['expires_at'], second['expires_at']) + 1):
                replacement = self.invite(room, username='dave')
                self.assertEqual(self.inbox(fourth), [replacement])
                self.assertEqual(self.inbox(self.b), [])
        saved_room = next(record for record in self.app.storage.lobbies() if record['id'] == room['id'])
        self.assertEqual(len(saved_room['invitations']), 1)

    def test_authentication_host_permission_username_and_payload_validation_prevent_unwanted_invites(self):
        room = self.create_room()
        outsider, _ = self.new_account('charlie')
        anonymous = Client(self.base)
        self.assertEqual(anonymous.request('/api/room-invitations')[0], 401)
        self.assertEqual(self.action(anonymous, room, 'invite', {'username': 'bob', 'role': 'player'})[0], 401)
        self.assertEqual(self.action(self.b, room, 'invite', {'username': 'charlie', 'role': 'player'})[0], 403)
        for body, expected in [
            ({'username': 'alice', 'role': 'player'}, 400),
            ({'username': 'does-not-exist', 'role': 'player'}, 404),
            ({'username': '', 'role': 'player'}, 400),
            ({'username': None, 'role': 'player'}, 400),
            ({'username': 'x' * 33, 'role': 'player'}, 400),
            ({'username': 'bob', 'role': 'unknown'}, 400),
            ({'username': 'bob', 'role': 'player', 'user_id': self.user_b['id']}, 400),
        ]:
            with self.subTest(body=body):
                self.assertEqual(self.action(self.a, room, 'invite', body)[0], expected)
        invitation = self.invite(room)
        for client in (self.a, outsider):
            for action in ('accept', 'decline'):
                with self.subTest(client=client, action=action):
                    self.assertEqual(self.respond(client, invitation, action, {'deck_id': 'starter'} if action == 'accept' else {})[0], 404)
        self.assertEqual(self.respond(anonymous, invitation, body={'deck_id': 'starter'})[0], 401)
        self.assertEqual(self.respond(self.b, invitation, 'decline', {'accepted': True})[0], 400)
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(self.inbox(outsider), [])

    def test_busy_recipients_are_rechecked_when_accepting_and_failed_acceptance_preserves_invite(self):
        room = self.create_room()
        self.assertEqual(self.b.request('/api/match', 'POST', {'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.action(self.a, room, 'invite', {'username': 'bob', 'role': 'player'})[0], 409)
        self.b.request('/api/match', 'DELETE')
        invitation = self.invite(room)
        self.assertEqual(self.b.request('/api/match', 'POST', {'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 409)
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        self.b.request('/api/match', 'DELETE')
        other = self.create_room(self.b, name='Bob room')
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 409)
        self.assertEqual(self.action(self.b, other, 'close')[0], 200)
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)

    def test_two_invitees_compete_for_one_remaining_seat_without_reservation(self):
        competitor, user = self.new_account('charlie')
        room = self.create_room()
        invitations = [self.invite(room), self.invite(room, username='charlie')]
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        clients = (self.b, competitor)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda index: self.respond(clients[index], invitations[index], body={'deck_id': 'starter'}), range(2)))
        self.assertEqual(sorted(result[0] for result in results), [200, 409], results)
        final = self.a.request('/api/rooms/' + room['id'])[1]
        self.assertEqual(len(final['players']), 2)
        winner = self.user_b['id'] if results[0][0] == 200 else user['id']
        self.assertEqual(final['players'][1]['id'], winner)
        loser = competitor if results[0][0] == 200 else self.b
        self.assertIsNone(loser.request('/api/session')[1]['active_room_id'])
        self.assertEqual(self.inbox(loser), [])
        self.assertEqual(self.action(self.a, room, 'invite', {'username': 'charlie' if winner == self.user_b['id'] else 'bob', 'role': 'player'})[0], 409)

    def test_spectator_permission_and_capacity_are_rechecked_on_acceptance(self):
        spectator, _ = self.new_account('charlie')
        room = self.create_room(allow_spectators=False)
        self.assertEqual(self.action(self.a, room, 'invite', {'username': 'charlie', 'role': 'spectator'})[0], 403)
        self.action(self.a, room, 'close')
        room = self.create_room()
        invitation = self.invite(room, username='charlie', role='spectator')
        with patch.object(CustomRooms, 'MAX_SPECTATORS', 1):
            self.assertEqual(self.action(self.b, room, 'join', {'role': 'spectator'})[0], 200)
            self.assertEqual(self.respond(spectator, invitation)[0], 409)
            self.assertEqual(self.inbox(spectator), [])
            self.assertEqual(self.action(self.b, room, 'leave')[0], 200)
            self.assertEqual(self.respond(spectator, invitation)[0], 200)

    def test_expiry_and_closed_or_transferred_rooms_invalidate_invitations(self):
        room = self.create_room()
        invitation = self.invite(room)
        with patch('services.game.lobbies.time.time', return_value=invitation['expires_at'] + 1):
            self.assertEqual(self.inbox(self.b), [])
            self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 404)
            self.assertEqual(self.respond(self.b, invitation, 'decline')[0], 404)
        invitation = self.invite(room)
        self.assertEqual(self.action(self.a, room, 'close')[0], 200)
        self.assertEqual(self.inbox(self.b), [])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 404)
        observer, _ = self.new_account('charlie')
        room = self.create_room()
        invitation = self.invite(room, username='charlie', role='spectator')
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.action(self.a, room, 'leave')[0], 200)
        self.assertEqual(self.a.request('/api/rooms/' + room['id'])[1]['host_id'], self.user_b['id'])
        self.assertEqual(self.inbox(observer), [])
        self.assertEqual(self.respond(observer, invitation)[0], 404)

    def test_offline_recipient_and_server_restart_preserve_pending_invitation_identity(self):
        room = self.create_room(visibility='private')
        self.assertEqual(self.b.request('/api/auth/logout', 'POST', {})[0], 200)
        invitation = self.invite(room)
        self.assertIsNone(self.b.request('/api/session')[1]['user'])
        self.restart()
        status, logged_in, _ = self.b.request('/api/auth/login', 'POST', {'username': 'BOB', 'password': 'password123'})
        self.assertEqual(status, 200, logged_in)
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(self.b.request('/api/session')[1]['room_invitations']['items'], [invitation])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)
        self.restart()
        self.assertEqual(self.inbox(self.b), [])
        self.assertEqual(self.b.request('/api/session')[1]['active_room_id'], room['id'])
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.app.engine.calls, 0)

    def test_storage_failures_leave_invitation_delivery_and_acceptance_retryable(self):
        room = self.create_room()
        with patch.object(self.app.storage, 'save_lobby', side_effect=RuntimeError('generated unavailable storage')):
            self.assertEqual(self.action(self.a, room, 'invite', {'username': 'bob', 'role': 'player'})[0], 503)
        self.assertEqual(self.inbox(self.b), [])
        invitation = self.invite(room)
        with patch.object(self.app.storage, 'save_lobby', side_effect=RuntimeError('generated unavailable storage')):
            self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 503)
        self.assertEqual(self.inbox(self.b), [invitation])
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)

    def test_used_invitation_cannot_rejoin_after_the_recipient_leaves(self):
        room = self.create_room()
        invitation = self.invite(room)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 200)
        self.assertEqual(self.action(self.b, room, 'leave')[0], 200)
        self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 409)
        self.assertIsNone(self.b.request('/api/session')[1]['active_room_id'])
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 1)
        replacement = self.invite(room)
        self.assertNotEqual(replacement['id'], invitation['id'])
        self.assertEqual(self.respond(self.b, replacement, body={'deck_id': 'starter'})[0], 200)
        self.assertEqual(len(self.a.request('/api/rooms/' + room['id'])[1]['players']), 2)

    def test_spectator_sync_failure_recovers_committed_acceptance_without_duplicate_members(self):
        self.app.engine = DurableLobbyEngine()
        spectator, user = self.new_account('charlie')
        room = self.create_room()
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)
        for client in (self.a, self.b):
            self.assertEqual(self.action(client, room, 'ready', {'ready': True})[0], 200)
        started = self.action(self.a, room, 'start')[1]
        invitation = self.invite(room, username='charlie', role='spectator')
        with patch.object(self.app, 'persist_room', side_effect=RuntimeError('generated spectator sync failure')):
            self.assertEqual(self.respond(spectator, invitation)[0], 500)
        saved_room = next(record for record in self.app.storage.lobbies() if record['id'] == room['id'])
        self.assertEqual([person['id'] for person in saved_room['spectators']], [user['id']])
        recovered = self.a.request('/api/rooms/' + room['id'])[1]
        self.assertEqual([person['id'] for person in recovered['spectators']], [user['id']])
        self.assertEqual(self.app.duel_meta[started['duel_id']]['spectators'], [user['id']])
        status, repeated, _ = self.respond(spectator, invitation)
        self.assertEqual(status, 200, repeated)
        self.assertEqual(repeated['my_role'], 'spectator')
        self.assertEqual([person['id'] for person in repeated['spectators']], [user['id']])
        self.assertTrue(spectator.request('/api/duels/' + started['duel_id'])[1]['spectator'])
        journal = next(record for record in self.app.storage.active_duels() if record['id'] == started['duel_id'])
        self.assertEqual(journal['meta']['spectators'], [user['id']])
        self.assertEqual(self.inbox(spectator), [])

    def test_finished_duel_invalidates_unaccepted_spectator_invitation(self):
        self.app.engine = DurableLobbyEngine()
        spectator, _ = self.new_account('charlie')
        room = self.create_room()
        invitation = self.invite(room, username='charlie', role='spectator')
        self.assertEqual(self.action(self.b, room, 'join', {'deck_id': 'starter'})[0], 200)
        for client in (self.a, self.b):
            self.assertEqual(self.action(client, room, 'ready', {'ready': True})[0], 200)
        started = self.action(self.a, room, 'start')[1]
        self.assertEqual(self.inbox(spectator), [invitation])
        self.assertEqual(self.a.request('/api/duels/' + started['duel_id'] + '/surrender', 'POST', {})[0], 200)
        self.assertEqual(self.inbox(spectator), [])
        self.assertEqual(self.respond(spectator, invitation)[0], 404)
        self.assertIsNone(spectator.request('/api/session')[1]['active_room_id'])

    def test_new_invitation_does_not_revive_an_expiring_waiting_room(self):
        room = self.create_room()
        now = int(time.time())
        updated_at = now - max(60, int(self.config['duel_timeout_seconds'])) + 1
        self.app.lobbies.rooms[room['id']]['updated_at'] = updated_at
        self.app.storage.save_lobby(room['id'], self.app.lobbies.rooms[room['id']])
        invitation = self.invite(room)
        self.assertEqual(self.app.lobbies.rooms[room['id']]['updated_at'], updated_at)
        with patch('services.game.lobbies.time.time', return_value=now + 2):
            self.assertEqual(self.inbox(self.b), [])
            self.assertEqual(self.respond(self.b, invitation, body={'deck_id': 'starter'})[0], 404)
        self.assertEqual(self.app.lobbies.rooms[room['id']]['status'], 'closed')


if __name__ == '__main__':
    unittest.main()
