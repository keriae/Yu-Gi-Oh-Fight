"""Every solo-duel entry shares atomic admission with the matching queue."""
from concurrent.futures import ThreadPoolExecutor
import threading
import unittest
from unittest.mock import patch

from . import test_server as servers
from .test_cpu_rooms import CpuCatalog


class MatchmakingAdmissionHTTPTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def match(self, client):
        return client.request('/api/match', 'POST', {'deck_id': 'starter'})

    def finish_match(self):
        status, result, _ = self.match(self.b)
        self.assertEqual(status, 200, result)
        self.assertEqual(result['status'], 'matched')
        did = result['duel_id']
        self.assertEqual(self.a.request('/api/duels/'+did+'/surrender', 'POST', {})[0], 200)

    def test_academy_practice_cannot_start_while_account_is_matching(self):
        self.assertEqual(self.match(self.a)[1]['status'], 'queued')
        status, result, _ = self.a.request('/api/academy/starter/practice', 'POST', {})
        self.assertEqual(status, 409, result)
        self.assertEqual(self.app.engine.calls, 0)
        self.assertEqual(self.a.request('/api/match')[1]['status'], 'queued')
        self.finish_match()

    def assert_match_wins_race(self, route, body, method):
        entered, release = threading.Event(), threading.Event()
        original = getattr(self.app, method)

        def paused_admission(*args, **kwargs):
            entered.set()
            if not release.wait(timeout=5):
                raise RuntimeError('Solo admission was not released')
            return original(*args, **kwargs)

        with patch.object(self.app, method, side_effect=paused_admission), \
                ThreadPoolExecutor(max_workers=1) as pool:
            solo = pool.submit(self.a.request, route, 'POST', body)
            try:
                self.assertTrue(entered.wait(timeout=5))
                status, result, _ = self.match(self.a)
                self.assertEqual((status, result['status']), (200, 'queued'))
                release.set()
                status, result, _ = solo.result(timeout=5)
                self.assertEqual(status, 409, result)
            finally:
                release.set()

        self.assertEqual(self.app.engine.calls, 0)
        self.assertEqual(self.a.request('/api/match')[1]['status'], 'queued')
        self.finish_match()

    def test_ai_admission_cannot_race_a_match_join(self):
        self.assert_match_wins_race('/api/duels', {'mode': 'ai', 'deck_id': 'starter'}, 'create_duel')

    def test_ai_vs_ai_admission_cannot_race_a_match_join(self):
        self.assert_match_wins_race('/api/duels', {'mode': 'ai-vs-ai', 'deck_id': 'starter'}, 'create_duel')

    def test_cpu_admission_cannot_race_a_match_join(self):
        self.app.catalog = CpuCatalog()
        self.assert_match_wins_race('/api/duels', {'mode': 'cpu', 'deck_id': 'starter',
                                   'cpu_opponent_id': 'level-eight'}, 'create_duel')

    def test_puzzle_admission_cannot_race_a_match_join(self):
        self.assert_match_wins_race('/api/duels', {'mode': 'puzzle', 'puzzle_id': 'puzzle-sample1'}, 'create_puzzle')

    def test_practice_admission_cannot_race_a_match_join(self):
        self.assert_match_wins_race('/api/duels', {'mode': 'practice', 'academy_id': 'starter'}, 'create_puzzle')

    def test_academy_admission_cannot_race_a_match_join(self):
        self.assert_match_wins_race('/api/academy/starter/practice', {}, 'create_puzzle')

    def test_solo_admission_winning_the_race_rejects_own_match_and_retains_other_waiter(self):
        entered, release = threading.Event(), threading.Event()
        original = self.app.engine.create

        def paused_creation(*args, **kwargs):
            entered.set()
            if not release.wait(timeout=5):
                raise RuntimeError('Solo creation was not released')
            return original(*args, **kwargs)

        with patch.object(self.app.engine, 'create', side_effect=paused_creation), \
                ThreadPoolExecutor(max_workers=3) as pool:
            solo = pool.submit(self.a.request, '/api/duels', 'POST', {'mode': 'ai', 'deck_id': 'starter'})
            try:
                self.assertTrue(entered.wait(timeout=5))
                own_match = pool.submit(self.match, self.a)
                other_match = pool.submit(self.match, self.b)
                release.set()
                status, result, _ = solo.result(timeout=5)
                self.assertEqual(status, 201, result)
                self.assertEqual(own_match.result(timeout=5)[0], 409)
                waiting = other_match.result(timeout=5)
                self.assertEqual((waiting[0], waiting[1]['status']), (200, 'queued'))
            finally:
                release.set()

        self.assertEqual(self.app.engine.calls, 1)
        self.assertEqual(self.a.request('/api/match')[1]['status'], 'idle')
        self.assertEqual(self.b.request('/api/match')[1]['status'], 'queued')
        self.assertEqual(self.a.request('/api/duels/'+result['duel_id']+'/surrender', 'POST', {})[0], 200)
        status, matched, _ = self.match(self.a)
        self.assertEqual((status, matched['status']), (200, 'matched'))
        self.assertEqual(self.app.engine.calls, 2)


if __name__ == '__main__':
    unittest.main()
