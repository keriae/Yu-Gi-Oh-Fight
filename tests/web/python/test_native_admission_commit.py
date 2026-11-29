"""A lost first COMMIT acknowledgement must not admit a second native game."""
import copy
from contextlib import contextmanager
import unittest
from unittest.mock import patch

from .test_multiplayer_persistence import MultiplayerPersistenceContract


class NativeAdmissionCommitTests(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    restart = MultiplayerPersistenceContract.restart
    state = MultiplayerPersistenceContract.state

    @contextmanager
    def failed_acknowledgement(self, *, committed=True, unreadable=False):
        original = self.app.storage.save_active_duel
        failed = False

        def save(duel_id, data):
            nonlocal failed
            if failed:
                return original(duel_id, data)
            failed = True
            if committed:
                original(duel_id, data)
            raise RuntimeError('isolated initial COMMIT acknowledgement loss')

        with patch.object(self.app.storage, 'save_active_duel', side_effect=save):
            if unreadable:
                with patch.object(self.app.storage, 'active_duels', side_effect=RuntimeError('isolated read outage')):
                    yield
            else:
                yield

    def create_ai(self):
        deck = self.app.storage.put_item('decks', self.user_ids[0], copy.deepcopy(self.deck))
        return {'mode': 'ai', 'deck_id': deck['id']}

    def assert_single_recoverable_room(self, did):
        self.assertEqual(set(self.app.engine.duels), {did})
        self.assertEqual(set(self.app.duel_meta), {did})
        self.assertEqual([record['id'] for record in self.app.storage.active_duels()], [did])
        self.assertEqual(self.state(did)['status'], 'playing')
        self.restart(crash=True)
        self.assertEqual(set(self.app.engine.duels), {did})
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(self.clients[0].request('/api/session')[1]['active_duel_id'], did)

    def test_solo_http_retry_and_restart_reuse_the_committed_game(self):
        body = self.create_ai()
        with self.failed_acknowledgement():
            self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 503)
        did = self.app.storage.active_duels()[0]['id']
        self.assertEqual(self.clients[0].request('/api/session')[1]['active_duel_id'], did)
        self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 409)
        self.assert_single_recoverable_room(did)

    def test_match_retry_returns_the_same_game_to_both_waiters(self):
        decks = [self.app.storage.put_item('decks', uid, copy.deepcopy(self.deck))
                 for uid in self.user_ids[:2]]
        self.assertEqual(self.clients[0].request('/api/match', 'POST', {'deck_id': decks[0]['id']})[0], 200)
        with self.failed_acknowledgement():
            self.assertEqual(self.clients[1].request('/api/match', 'POST', {'deck_id': decks[1]['id']})[0], 503)
        did = self.app.storage.active_duels()[0]['id']
        for index in range(2):
            status, result, _ = self.clients[index].request('/api/match', 'POST', {'deck_id': decks[index]['id']})
            self.assertEqual((status, result['status'], result['duel_id']), (200, 'matched', did))
        self.assertEqual(self.app.matchmaker.entries, {})
        self.assert_single_recoverable_room(did)

    def test_puzzle_and_academy_retry_cannot_create_a_second_game(self):
        for mode, field, resource in (('puzzle', 'puzzle_id', 'puzzle-sample1'),
                                      ('practice', 'academy_id', 'blue-eyes')):
            with self.subTest(mode=mode):
                body = {'mode': mode, field: resource}
                with self.failed_acknowledgement():
                    status, result, _ = self.clients[0].request('/api/duels', 'POST', body)
                    self.assertEqual(status, 503, result)
                did = self.app.storage.active_duels()[0]['id']
                self.assertEqual(self.clients[0].request('/api/session')[1]['active_duel_id'], did)
                self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 409)
                self.assert_single_recoverable_room(did)
                self.clients[0].request('/api/duels/' + did + '/surrender', 'POST', {})
                self.app.engine.close(did)
                self.app.duel_meta.pop(did)

    def test_unreadable_commit_result_keeps_identity_until_checkpoint_retry(self):
        for committed in (False, True):
            with self.subTest(committed=committed):
                body = self.create_ai()
                with self.failed_acknowledgement(committed=committed, unreadable=True):
                    self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 503)
                did = next(iter(self.app.engine.duels))
                self.assertEqual(bool(self.app.storage.active_duels()), committed)
                self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 409)
                self.app.maintenance()
                self.assert_single_recoverable_room(did)
                self.clients[0].request('/api/duels/' + did + '/surrender', 'POST', {})
                self.app.engine.close(did)
                self.app.duel_meta.pop(did)

    def test_lost_acknowledgement_never_closes_or_recreates_the_native_instance(self):
        body = self.create_ai()
        with patch.object(self.app.engine.core, 'end', wraps=self.app.engine.core.end) as end, \
                patch.object(self.app.engine, 'restore_duel', wraps=self.app.engine.restore_duel) as restore:
            with self.failed_acknowledgement():
                self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 503)
            did = next(iter(self.app.engine.duels))
            pointer = self.app.engine.duels[did]['pointer']
            self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 409)
            self.app.maintenance()
            self.assertEqual(self.app.engine.duels[did]['pointer'], pointer)
            end.assert_not_called()
            restore.assert_not_called()

    def test_unreadable_match_admission_preserves_both_seats_for_retry(self):
        decks = [self.app.storage.put_item('decks', uid, copy.deepcopy(self.deck))
                 for uid in self.user_ids[:2]]
        self.clients[0].request('/api/match', 'POST', {'deck_id': decks[0]['id']})
        with self.failed_acknowledgement(committed=False, unreadable=True):
            self.assertEqual(self.clients[1].request('/api/match', 'POST', {'deck_id': decks[1]['id']})[0], 503)
        did = next(iter(self.app.engine.duels))
        for index in range(2):
            status, result, _ = self.clients[index].request('/api/match', 'POST', {'deck_id': decks[index]['id']})
            self.assertEqual((status, result['duel_id']), (200, did))
        self.app.maintenance()
        self.assert_single_recoverable_room(did)

    def test_confirmed_failed_match_keeps_the_old_waiter_until_one_retry_succeeds(self):
        decks = [self.app.storage.put_item('decks', uid, copy.deepcopy(self.deck))
                 for uid in self.user_ids[:2]]
        self.clients[0].request('/api/match', 'POST', {'deck_id': decks[0]['id']})
        with self.failed_acknowledgement(committed=False):
            self.assertEqual(self.clients[1].request('/api/match', 'POST', {'deck_id': decks[1]['id']})[0], 503)
        self.assertEqual(set(self.app.matchmaker.entries), {self.user_ids[0]})
        self.assertEqual(self.app.matchmaker.matches, {})
        self.assertEqual(self.app.engine.duels, {})
        status, result, _ = self.clients[1].request('/api/match', 'POST', {'deck_id': decks[1]['id']})
        self.assertEqual(status, 200, result)
        did = result['duel_id']
        self.assertEqual(self.clients[0].request('/api/match')[1]['duel_id'], did)
        self.assert_single_recoverable_room(did)

    def test_confirmed_failed_write_releases_native_capacity_for_retry(self):
        body = self.create_ai()
        with self.failed_acknowledgement(committed=False):
            self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 503)
        self.assertEqual(self.app.storage.active_duels(), [])
        self.assertEqual(self.app.engine.duels, {})
        self.assertEqual(self.app.duel_meta, {})
        self.assertEqual(self.clients[0].request('/api/duels', 'POST', body)[0], 201)


if __name__ == '__main__':
    unittest.main()
