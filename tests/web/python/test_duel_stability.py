"""Interrupted HTTP requests, room isolation, and shutdown never lose a duel."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPConnection, HTTPResponse
import socket
import threading
import time
import unittest
from unittest.mock import Mock, patch

from services.game.duel_clock import DuelClock
from services.game.rooms import RoomLifecycle
from services.game.server import Handler, WebServer
from services.game.storage import StorageBusy
from services.game.validation import ApiError
from .test_multiplayer_persistence import MultiplayerPersistenceContract


class TransportHandler(Handler):
    REQUEST_TIMEOUT_SECONDS = .2

    def api(self, method, route, query):
        if method == 'POST':
            self.server.accepted_bodies.append(self.body())
        return self.json({'ready': True})


class DuelHTTPTransportStability(unittest.TestCase):
    def setUp(self):
        self.server = WebServer(('127.0.0.1', 0), None)
        self.server.RequestHandlerClass = TransportHandler
        self.server.accepted_bodies = []
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.address = self.server.server_address

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def connect(self):
        connection = socket.create_connection(self.address, timeout=2)
        self.addCleanup(connection.close)
        return connection

    def post_prefix(self, connection, length, body):
        connection.sendall((
            'POST /api/duels/transport/respond HTTP/1.1\r\n'
            'Host: localhost\r\nContent-Type: application/json\r\n'
            f'Content-Length: {length}\r\nConnection: close\r\n\r\n'
        ).encode() + body)

    def test_idle_request_line_and_incomplete_headers_expire_without_blocking_other_clients(self):
        for prefix in (b'', b'GET /api/config HTTP/1.1\r\nHost: localhost\r\n'):
            with self.subTest(prefix=bool(prefix)), self.connect() as stalled:
                if prefix:
                    stalled.sendall(prefix)
                with closing(HTTPConnection(*self.address, timeout=2)) as healthy:
                    healthy.request('GET', '/api/config')
                    response = healthy.getresponse()
                    self.assertEqual(response.status, 200)
                    response.read()
                self.assertEqual(stalled.recv(1), b'')

    def test_valid_json_prefix_with_truncated_body_never_executes_mutation(self):
        body = b'{"action_ids":["summon"]}'
        with self.connect() as connection:
            self.post_prefix(connection, len(body) + 10, body)
            connection.shutdown(socket.SHUT_WR)
            response = HTTPResponse(connection)
            response.begin()
            self.assertEqual(response.status, 400)
            response.read()
        self.assertEqual(self.server.accepted_bodies, [])

    def test_body_timeout_returns_retryable_receive_error_without_accepting_action(self):
        with self.connect() as connection:
            self.post_prefix(connection, 30, b'{')
            response = HTTPResponse(connection)
            response.begin()
            self.assertEqual(response.status, 408)
            response.read()
        self.assertEqual(self.server.accepted_bodies, [])

    def test_complete_body_remains_accepted(self):
        body = b'{"action_ids":["summon"]}'
        with self.connect() as connection:
            self.post_prefix(connection, len(body), body)
            response = HTTPResponse(connection)
            response.begin()
            self.assertEqual(response.status, 200)
            response.read()
        self.assertEqual(self.server.accepted_bodies, [{'action_ids': ['summon']}])

    def test_disconnected_error_response_does_not_escape_request_handler(self):
        for failure in (ApiError('temporary failure', 503), StorageBusy(),
                        ValueError('invalid choice'), RuntimeError('temporary failure'),
                        ConnectionRefusedError('isolated upstream connection failure')):
            with self.subTest(failure=type(failure).__name__):
                handler = Handler.__new__(Handler)
                handler.connection = Mock()
                handler.command = 'GET'
                handler.path = '/api/duels/transport'
                handler.api = Mock(side_effect=failure)
                handler.json = Mock(side_effect=BrokenPipeError)
                with patch('builtins.print'):
                    handler.handle_request()
                self.assertTrue(handler.close_connection)
                handler.json.assert_called_once()

    def test_logging_before_request_line_or_with_malformed_url_never_raises(self):
        handler = Handler.__new__(Handler)
        handler.client_address = ('127.0.0.1', 0)
        with patch('builtins.print'):
            handler.log_message('Request timed out: %s', 'test timeout')
            handler.command = 'GET'
            handler.path = 'http://[invalid'
            handler.log_message('Malformed request: %s', 'test URL')


class DuelRoomMaintenanceStability(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    match = MultiplayerPersistenceContract.match
    state = MultiplayerPersistenceContract.state

    def test_failed_settlement_does_not_block_another_room_clock_and_retries_safely(self):
        first, second = self.match(), self.match(2, 3)
        now = [100.0]
        clock = DuelClock(self.user_ids[2:], 1, now=lambda: now[0])
        self.app.duel_meta[second]['_clock'] = clock
        clock.update(self.app.engine.snapshot(second, self.user_ids[2]))
        loser = clock.snapshot()['active_player']
        original = self.app.storage.record_duel

        def failed_settlement(did, *args):
            if did == first:
                raise RuntimeError('isolated replay write outage')
            return original(did, *args)

        with patch.object(self.app.storage, 'record_duel', side_effect=failed_settlement):
            with self.assertRaises(RuntimeError):
                self.app.durable_command(first, self.user_ids[0], 'surrender')
            now[0] += 2
            with patch('builtins.print'):
                self.app.maintenance()
            self.assertFalse(self.app.duel_meta[first].get('settled'))
            self.assertTrue(self.app.duel_meta[second]['settled'])
            self.assertTrue(self.app.duel_meta[first]['replay'][self.user_ids[0]]['frames'])

        terminal = self.state(second, 2)
        self.assertEqual(terminal['end_reason'], 'time_limit')
        self.assertNotEqual(terminal['winner'], loser)
        with patch('services.game.rooms.time.monotonic', return_value=time.monotonic() + 1.1):
            self.app.maintenance()
        self.assertTrue(self.app.duel_meta[first]['settled'])
        self.assertEqual(self.app.storage.active_duels(), [])
        for uid in self.user_ids:
            self.assertEqual(self.app.storage.player_state(uid)['stats']['duels'], 1)

    def test_shutdown_wakes_long_poll_with_service_error_before_accessing_closed_core(self):
        room = self.match()
        state = self.state(room)
        changed = self.app.duel_meta[room]['changed']
        entered = threading.Event()
        original = changed.wait

        def waiting(timeout=None):
            entered.set()
            return original(timeout)

        with patch.object(changed, 'wait', side_effect=waiting), ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(self.app.wait_state, room, self.user_ids[0], state['revision'], 25)
            self.assertTrue(entered.wait(2))
            self.app.close()
            with self.assertRaises(ApiError) as error:
                pending.result(timeout=2)
            self.assertEqual(error.exception.status, 503)
            self.assertEqual(self.clients[0].request('/api/duels/' + room)[0], 503)

    def test_slow_context_surrender_and_match_response_allow_other_duel_inputs(self):
        first = self.app.create_duel([
            {'id': 'ai:stability-a', 'name': 'First test twin', 'deck': dict(self.deck),
             'ai': True, 'ai_local': True, 'controller': self.user_ids[0]},
            {'id': 'ai:stability-b', 'name': 'Second test twin', 'deck': dict(self.deck),
             'ai': True, 'ai_local': True, 'controller': self.user_ids[0]},
        ], 'ai-vs-ai')
        second = self.match(2, 3)
        first_state = self.state(first)
        actor = self.users[first_state['prompt']['controller']]
        deck = self.app.storage.put_item('decks', self.user_ids[0], dict(self.deck))
        requests = (
            (actor, '/api/duels/' + first + '/ai-context', 'GET', None),
            (self.clients[0], '/api/duels/' + first + '/surrender', 'POST', {}),
            (self.clients[0], '/api/match', 'POST', {'deck_id': deck['id']}),
        )
        original = Handler.json
        for client, path, method, body in requests:
            entered, release = threading.Event(), threading.Event()

            def stalled_response(handler, *args, **kwargs):
                if handler.path == path and handler.command == method:
                    entered.set()
                    release.wait(5)
                return original(handler, *args, **kwargs)

            current = self.state(second, 2)
            responder = self.users[current['prompt']['controller']]
            current = self.state(second, self.user_ids.index(current['prompt']['controller']))
            action = {'prompt_id': current['prompt']['id'], 'revision': current['revision'],
                      'action_ids': current['prompt']['default_actions']}
            with self.subTest(path=path), patch.object(Handler, 'json', new=stalled_response), \
                    ThreadPoolExecutor(max_workers=2) as pool:
                pending = pool.submit(client.request, path, method, body)
                try:
                    self.assertTrue(entered.wait(2))
                    other = pool.submit(responder.request, '/api/duels/' + second + '/respond', 'POST', action)
                    status, result, _ = other.result(timeout=2)
                    self.assertEqual(status, 200, result)
                    self.assertGreater(result['revision'], current['revision'])
                finally:
                    release.set()
                self.assertEqual(pending.result(timeout=2)[0], 200)


class DuelMaintenanceRetryStability(unittest.TestCase):
    def test_failed_timeout_retries_are_bounded_without_delaying_other_room_deadlines(self):
        app = RoomLifecycle.__new__(RoomLifecycle)
        app.duel_lock = threading.RLock()
        app.engine = Mock()
        app.duel_meta = {
            'failed': {'users': ['one'], '_clock': Mock()},
            'healthy': {'users': ['two'], '_clock': Mock()},
        }
        app.duel_meta['failed']['_clock'].seconds_until_timeout.return_value = 0
        app.duel_meta['healthy']['_clock'].seconds_until_timeout.return_value = .25
        failed = [True]

        def state(room, uid):
            if room == 'failed' and failed[0]:
                raise ApiError('isolated checkpoint outage', 503)
            return {'status': 'playing'}

        app.state = Mock(side_effect=state)
        with patch('services.game.rooms.time.monotonic', return_value=100.0), \
                patch('builtins.print') as logged:
            app.maintenance()
            self.assertEqual(app.maintenance_wait(), .25)
            app.maintenance()
            self.assertEqual(app.state.call_count, 3)
            logged.assert_called_once()
        with patch('services.game.rooms.time.monotonic', return_value=101.1), \
                patch('builtins.print') as logged:
            app.maintenance()
            logged.assert_not_called()
            self.assertEqual(app.state.call_count, 5)
        failed[0] = False
        with patch('services.game.rooms.time.monotonic', return_value=102.2):
            app.maintenance()
            self.assertEqual(app.state.call_count, 7)
            self.assertEqual(app.maintenance_wait(), .01)
