"""Capacity admission through real HTTP without touching any player database."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import threading
import unittest
from unittest.mock import patch

from services.game.storage import StorageBusy
from .helpers import Client
from . import test_server as server_fixture


class OnlineCapacityHTTPTests(unittest.TestCase):
    setUp = server_fixture.ServerTests.setUp
    tearDown = server_fixture.ServerTests.tearDown
    register = server_fixture.ServerTests.register

    def account(self, name):
        return self.app.storage.create_user(name, "password123")

    def login(self, client, name):
        return client.request('/api/auth/login', 'POST',
                              {'username': name, 'password': 'password123'})

    def test_heartbeat_reports_capacity_and_requires_an_authenticated_account(self):
        self.config.update(max_online_users=2, max_duels=1)
        status, data, _ = self.a.request('/api/presence', 'POST', {})
        self.assertEqual(status, 200)
        self.assertEqual(data, {'online_users': 2, 'active_duels': 0,
                                'max_online_users': 2, 'max_duels': 1,
                                'room_invitations': {'items': []},
                                'friends': {'items': [], 'requests': {'incoming': [], 'outgoing': []}}})
        self.assertEqual(Client(self.base).request('/api/presence', 'POST', {})[0], 401)
        self.assertEqual(self.a.request('/api/presence', 'POST', {'user_id': 'fake'})[0], 400)

    def test_full_login_preserves_an_existing_cookie_and_full_registration_creates_nothing(self):
        self.config['max_online_users'] = 2
        self.account('charlie')
        status, data, headers = self.login(self.a, 'charlie')
        self.assertEqual(status, 503)
        self.assertIn('在线人数', data['error'])
        self.assertIsNone(headers.get('Set-Cookie'))
        self.assertEqual(self.a.request('/api/session')[1]['user'], self.user_a)
        status, _, _ = Client(self.base).request('/api/auth/register', 'POST',
                              {'username': 'overflow', 'password': 'password123'})
        self.assertEqual(status, 503)
        self.assertIsNone(self.app.storage.authenticate('overflow', 'password123'))

    def test_same_account_multiple_devices_share_a_seat_and_last_logout_frees_it(self):
        self.config['max_online_users'] = 2
        device = Client(self.base)
        self.assertEqual(self.login(device, 'alice')[0], 200)
        self.assertEqual(self.app.storage.online_user_count(), 2)
        self.assertEqual(self.a.request('/api/auth/logout', 'POST', {})[0], 200)
        self.assertEqual(self.app.storage.online_user_count(), 2)
        self.assertEqual(device.request('/api/auth/logout', 'POST', {})[0], 200)
        self.assertEqual(self.app.storage.online_user_count(), 1)
        self.account('charlie')
        self.assertEqual(self.login(Client(self.base), 'charlie')[0], 200)
        self.assertEqual(self.app.storage.online_user_count(), 2)

    def test_expired_online_lease_frees_capacity_without_counting_seven_day_sessions(self):
        self.config['max_online_users'] = 2
        user = self.account('charlie')
        self.app.storage.create_session(user['id'])
        self.assertEqual(self.app.storage.online_user_count(), 2)
        token = next(cookie.value for cookie in self.b.cookies if cookie.name == 'ygo_session')
        with self.app.storage.connection() as db:
            db.execute('UPDATE online_sessions SET expires_at=0 WHERE token_hash=?',
                       (hashlib.sha256(token.encode()).hexdigest(),))
        self.assertEqual(self.login(Client(self.base), 'charlie')[0], 200)
        self.assertEqual(self.b.request('/api/player')[0], 503)
        # Logout must work even when an expired session cannot regain a seat.
        self.assertEqual(self.b.request('/api/auth/logout', 'POST', {})[0], 200)
        self.assertEqual(self.app.storage.online_user_count(), 2)

    def test_concurrent_logins_cannot_exceed_distinct_user_capacity(self):
        self.config['max_online_users'] = 4
        names = [f'arrival{index}' for index in range(6)]
        for name in names:
            self.account(name)
        barrier = threading.Barrier(len(names))
        def arrive(name):
            client = Client(self.base)
            barrier.wait(timeout=5)
            return self.login(client, name)[0]
        with ThreadPoolExecutor(max_workers=len(names)) as pool:
            codes = list(pool.map(arrive, names))
        self.assertEqual(codes.count(200), 2, codes)
        self.assertEqual(codes.count(503), 4, codes)
        self.assertEqual(self.app.storage.online_user_count(), 4)

    def test_lowering_limit_keeps_admitted_accounts_and_denies_new_arrivals(self):
        self.config['max_online_users'] = 1
        self.assertEqual(self.a.request('/api/player')[0], 200)
        self.assertEqual(self.b.request('/api/player')[0], 200)
        self.account('charlie')
        self.assertEqual(self.login(Client(self.base), 'charlie')[0], 503)
        self.assertEqual(self.app.storage.online_user_count(), 2)

    def test_failed_online_write_does_not_destroy_the_browser_session(self):
        with patch.object(self.app.storage, 'try_online_session', side_effect=StorageBusy()):
            self.assertEqual(self.login(self.a, 'alice')[0], 503)
        self.assertEqual(self.a.request('/api/session')[1]['user'], self.user_a)
        self.assertEqual(self.app.storage.online_user_count(), 2)

    def test_registration_race_reports_created_account_without_issuing_a_session(self):
        with patch.object(self.app.storage, 'online_user_count', return_value=0), \
                patch.object(self.app.storage, 'try_online_session', return_value=False):
            status, data, headers = Client(self.base).request('/api/auth/register', 'POST',
                               {'username': 'race', 'password': 'password123'})
        self.assertEqual(status, 503)
        self.assertIn('账号已创建', data['error'])
        self.assertIsNone(headers.get('Set-Cookie'))
        self.assertIsNotNone(self.app.storage.authenticate('race', 'password123'))
        self.assertEqual(self.app.storage.online_user_count(), 2)
