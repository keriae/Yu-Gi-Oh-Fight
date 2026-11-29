"""Concurrent first logins cannot replace an account's newly edited data."""
from concurrent.futures import ThreadPoolExecutor
import threading
import unittest
from unittest.mock import patch

from .helpers import Client
from . import test_server as servers


class AccountInitializationHTTPTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def login(self, client, name):
        return client.request('/api/auth/login', 'POST',
                              {'username': name, 'password': 'password123'})

    def test_two_first_logins_preserve_edits_after_the_first_login_returns(self):
        user = self.app.storage.create_user('first-login', 'password123')
        first, second = Client(self.base), Client(self.base)
        entered, duplicate, release_first, release_second = (threading.Event() for _ in range(4))
        second_login_ready = threading.Event()
        calls = 0
        logins = 0
        guard = threading.Lock()
        original = self.app.catalog.starter_decks
        original_seed = self.app.seed_user

        def seed_user(uid):
            nonlocal logins
            with guard:
                logins += 1
                if logins == 2:
                    second_login_ready.set()
            return original_seed(uid)

        def starter_decks():
            nonlocal calls
            with guard:
                calls += 1
                number = calls
            if number == 1:
                entered.set()
                if not release_first.wait(timeout=5):
                    raise RuntimeError('First initialization was not released')
            else:
                duplicate.set()
                if not release_second.wait(timeout=5):
                    raise RuntimeError('Duplicate initialization was not released')
            return original()

        with patch.object(self.app.catalog, 'starter_decks', side_effect=starter_decks), \
                patch.object(self.app, 'seed_user', side_effect=seed_user), \
                ThreadPoolExecutor(max_workers=2) as pool:
            initial = pool.submit(self.login, first, 'first-login')
            try:
                self.assertTrue(entered.wait(timeout=5))
                other = pool.submit(self.login, second, 'first-login')
                self.assertTrue(second_login_ready.wait(timeout=5))
                # Without account initialization serialization, this login
                # passes the same empty-inventory checks before the first save.
                duplicate.wait(timeout=0.3)
                release_first.set()
                self.assertEqual(initial.result(timeout=5)[0], 200)
                self.assertEqual(first.request('/api/decks/starter', 'PUT',
                                 {'name': 'My edited deck', 'main': list(range(40, 0, -1))})[0], 200)
                self.assertEqual(first.request('/api/preferences', 'PUT',
                                 {'display_name': 'My name', 'theme': 'classic'})[0], 200)
                release_second.set()
                self.assertEqual(other.result(timeout=5)[0], 200)
            finally:
                release_first.set()
                release_second.set()

        saved = self.app.storage.get_item('decks', user['id'], 'starter')
        self.assertEqual(saved['name'], 'My edited deck')
        self.assertEqual(saved['main'], list(range(40, 0, -1)))
        preferences = first.request('/api/preferences')[1]
        self.assertEqual(preferences['display_name'], 'My name')
        self.assertEqual(preferences['theme'], 'classic')
        self.assertEqual(calls, 1)

    def test_first_login_preserves_existing_inventory_and_preferences(self):
        user = self.app.storage.create_user('existing-account', 'password123')
        deck = {'id': 'mine', 'name': 'Existing', 'main': list(range(1, 41)), 'extra': [], 'side': []}
        self.app.storage.put_item('decks', user['id'], deck)
        self.app.storage.put_preferences(user['id'], {'theme': 'classic', 'display_name': 'Existing name'})
        client = Client(self.base)
        self.assertEqual(self.login(client, 'existing-account')[0], 200)
        self.assertEqual(self.app.storage.list_items('decks', user['id']), [deck])
        preferences = client.request('/api/preferences')[1]
        self.assertEqual(preferences['theme'], 'classic')
        self.assertEqual(preferences['display_name'], 'Existing name')
        self.assertIsNotNone(self.app.storage.get_item('account-state', user['id'], 'initialized'))


if __name__ == '__main__':
    unittest.main()
