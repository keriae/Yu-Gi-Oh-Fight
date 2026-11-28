"""Failed room initialization releases native instances before admission retries."""
import unittest
from unittest.mock import patch

from .test_multiplayer_persistence import MultiplayerPersistenceContract


class NativeRoomInitializationTests(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    match = MultiplayerPersistenceContract.match
    state = MultiplayerPersistenceContract.state

    def test_failed_duel_setup_releases_only_its_native_instance_and_allows_retry(self):
        existing = self.match()
        self.config['max_duels'] = 2
        players = [{'id': uid, 'name': '初始化测试', 'deck': dict(self.deck)}
                   for uid in self.user_ids[2:]]
        for method in ('preferences', 'resolve_player_appearance', 'configure_presentation', 'persist_room'):
            with self.subTest(method=method):
                with patch.object(self.app, method, side_effect=RuntimeError('isolated setup failure')):
                    with self.assertRaisesRegex(RuntimeError, 'isolated setup failure'):
                        self.app.create_duel(players, 'match')
                self.assertEqual(set(self.app.engine.duels), {existing})
                self.assertEqual(set(self.app.duel_meta), {existing})
                self.assertEqual([room['id'] for room in self.app.storage.active_duels()], [existing])
                self.assertEqual(self.app.active_duel_count(), 1)
        created = self.app.create_duel(players, 'match')
        self.assertEqual(set(self.app.engine.duels), {existing, created})
        self.assertEqual(self.state(existing)['status'], 'playing')

    def test_failed_puzzle_or_academy_setup_does_not_consume_native_capacity(self):
        self.config['max_duels'] = 1
        user = {'id': self.user_ids[0], 'username': 'player0'}
        preferences = self.app.preferences

        def late_preferences(user):
            if self.app.engine.duels:
                raise RuntimeError('isolated setup failure')
            return preferences(user)

        for academy, key in ((False, 'puzzle-sample1'), (True, 'blue-eyes')):
            for method in ('preferences', 'resolve_player_appearance', 'configure_presentation', 'persist_room'):
                with self.subTest(academy=academy, method=method):
                    failure = late_preferences if method == 'preferences' else RuntimeError('isolated setup failure')
                    with patch.object(self.app, method, side_effect=failure):
                        with self.assertRaisesRegex(RuntimeError, 'isolated setup failure'):
                            self.app.create_puzzle(user, key, academy=academy)
                    self.assertEqual(self.app.engine.duels, {})
                    self.assertEqual(self.app.duel_meta, {})
                    self.assertEqual(self.app.storage.active_duels(), [])
        created = self.app.create_puzzle(user, 'puzzle-sample1')
        self.assertEqual(set(self.app.engine.duels), {created})
        self.assertEqual(self.app.active_duel_count(), 1)
