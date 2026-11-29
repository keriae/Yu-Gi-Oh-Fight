"""Native HTTP matches exercise clock authority, settlement, and recovery."""
import time
import unittest
from unittest.mock import patch

from services.game.duel_clock import DuelClock
from .test_multiplayer_persistence import MultiplayerPersistenceContract


class MatchClockRoomTests(unittest.TestCase):
    # Reuse the isolated native fixture without inheriting its unrelated tests.
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    restart = MultiplayerPersistenceContract.restart
    match = MultiplayerPersistenceContract.match
    step = MultiplayerPersistenceContract.step

    def state(self, room, index=None):
        state = MultiplayerPersistenceContract.state(self, room, 0 if index is None else index)
        if index is None and state.get('prompt'):
            actor = self.user_ids.index(state['prompt']['controller'])
            if actor != 0:
                state = MultiplayerPersistenceContract.state(self, room, actor)
        return state

    def timed_match(self, seconds=300):
        self.config['match_time_limit_seconds'] = seconds
        room = self.match()
        self.now = 100.0
        native = self.app.engine.snapshot(room, self.user_ids[0])
        clock = DuelClock([player['id'] for player in native['players']], seconds, now=lambda: self.now)
        self.app.duel_meta[room]['_clock'] = clock
        clock.update(native)
        return room, clock, self.state(room)

    def respond(self, room, state, actions=None, uid=None):
        return self.users[uid or state['prompt']['controller']].request(
            '/api/duels/' + room + '/respond', 'POST', {
                'prompt_id': state['prompt']['id'], 'revision': state['revision'],
                'action_ids': actions if actions is not None else state['prompt']['default_actions']})

    def ack(self, room, uid, revision, paused=False, client_id='clock-test'):
        return self.users[uid].request('/api/duels/' + room + '/presentation', 'POST', {
            'client_id': client_id, 'completed_revision': revision, 'paused': paused})

    def test_live_duel_default_and_current_responder_clock(self):
        room, clock, initial = self.timed_match()
        active = initial['prompt']['player']
        other = next(uid for uid in self.user_ids[:2] if uid != active)
        self.assertEqual(initial['clock']['limit_seconds'], 300)
        self.assertTrue(initial['clock']['enforced'])
        self.now += 2.5
        state = self.state(room)
        self.assertEqual(state['revision'], initial['revision'])
        self.assertEqual(state['clock']['remaining_ms'][active], 297500)
        self.assertEqual(state['clock']['remaining_ms'][other], 300000)
        self.assertEqual(self.state(room, 1)['clock']['remaining_ms'], state['clock']['remaining_ms'])
        practice_room = self.app.create_duel([
            {'id': uid, 'name': 'Practice fixture', 'deck': dict(self.deck)}
            for uid in self.user_ids[2:]], 'practice')
        practice = self.state(practice_room, 2)
        self.assertEqual(practice['clock']['limit_seconds'], 300)
        self.assertFalse(practice['clock']['enforced'])

    def test_invalid_stale_opponent_and_persistence_failure_do_not_earn_time(self):
        room, clock, initial = self.timed_match(180)
        actor = initial['prompt']['player']
        opponent = next(uid for uid in self.user_ids[:2] if uid != actor)
        self.now += 4
        for uid, actions, expected in ((actor, ['invalid'], 400),
                                      (opponent, initial['prompt']['default_actions'], 403)):
            status, _, _ = self.respond(room, initial, actions, uid)
            self.assertEqual(status, expected)
            self.assertEqual(clock.snapshot()['remaining_ms'][actor], 176000)
            self.assertEqual(clock.snapshot()['active_player'], actor)
        status, _, _ = self.users[actor].request('/api/duels/' + room + '/respond', 'POST', {
            'prompt_id': 'expired', 'action_ids': initial['prompt']['default_actions']})
        self.assertEqual(status, 409)
        action = next(a for a in initial['prompt']['actions'] if a['kind'] == 'summon')
        before = clock.checkpoint()
        with patch.object(self.app.storage, 'save_active_duel', side_effect=RuntimeError('isolated write outage')):
            status, _, _ = self.respond(room, initial, [action['id']])
        self.assertEqual(status, 503)
        after = self.app.duel_meta[room]['_clock'].checkpoint()
        self.assertEqual(after['increase_remaining'], before['increase_remaining'])
        self.assertEqual(after['confirmation_remaining_ms'], before['confirmation_remaining_ms'])
        self.assertLessEqual(after['remaining_ms'][actor], before['remaining_ms'][actor])
        self.assertEqual(after['active_player'], actor)
        self.assertEqual(self.state(room)['prompt']['id'], initial['prompt']['id'])

    def test_same_turn_selections_keep_budget_new_turn_resets_both(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        self.now += 4
        summon = next(a for a in state['prompt']['actions'] if a['kind'] == 'summon')
        status, state, _ = self.respond(room, state, [summon['id']])
        self.assertEqual(status, 200, state)
        self.assertEqual(state['clock']['remaining_ms'][actor], 177000)
        original_turn = state['turn']
        self.assertEqual(state['clock']['active_player'], state['prompt']['player'])
        for _ in range(5):
            if state['prompt']['kind'] == 11:
                break
            self.now += 2
            status, state, _ = self.respond(room, state)
            self.assertEqual(status, 200, state)
            self.assertEqual(state['turn'], original_turn)
            self.assertLess(state['clock']['remaining_ms'][actor], 180000)
        end = next(a for a in state['prompt']['actions'] if a['kind'] == 'end')
        status, state, _ = self.respond(room, state, [end['id']])
        self.assertEqual(status, 200, state)
        self.assertGreater(state['turn'], original_turn)
        self.assertEqual(set(state['clock']['remaining_ms'].values()), {180000})
        self.assertEqual(state['clock']['active_player'], state['prompt']['player'])

    def test_presentation_wait_excludes_animation_without_refunding_decision_time(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        opponent = next(uid for uid in self.user_ids[:2] if uid != actor)
        self.now += 3
        for uid, revision, paused in ((opponent, state['revision'], False),
                                     (actor, -1, False), (actor, state['revision'], True)):
            status, body, _ = self.ack(room, uid, revision, paused)
            self.assertEqual(status, 200, body)
            self.assertEqual(clock.snapshot()['remaining_ms'][actor], 177000)
            self.assertEqual(clock.snapshot()['active_player'], actor if uid == opponent else None)
        self.now += 20
        status, body, _ = self.ack(room, actor, self.state(room)['revision'])
        self.assertEqual(status, 200, body)
        self.assertEqual(body['clock']['remaining_ms'][actor], 177000)
        self.assertEqual(body['clock']['active_player'], actor)
        self.now += 2
        self.ack(room, actor, body['revision'], client_id='another-tab')
        self.assertEqual(clock.snapshot()['remaining_ms'][actor], 175000)
        self.assertEqual(clock.checkpoint()['confirmation_remaining_ms'][actor], 180000)

    def test_timeout_settles_native_winner_replay_statistics_and_next_match_once(self):
        room, clock, state = self.timed_match(10)
        loser = state['prompt']['player']
        winner = next(uid for uid in self.user_ids[:2] if uid != loser)
        self.now += 11
        # Maintenance settles the room even if neither player polls it.
        self.app.maintenance()
        terminal = self.state(room)
        self.assertEqual((terminal['status'], terminal['winner'], terminal['end_reason']),
                         ('finished', winner, 'time_limit'))
        self.assertIn('操作时间耗尽', '\n'.join(terminal['log']))
        self.assertEqual(self.respond(room, state)[0], 409)
        self.ack(room, loser, state['revision'])
        self.assertEqual(self.state(room)['winner'], winner)
        for index, uid in enumerate(self.user_ids[:2]):
            stats = self.clients[index].request('/api/player')[1]['stats']
            self.assertEqual(stats['duels'], 1)
            self.assertEqual(stats['wins' if uid == winner else 'losses'], 1)
            replay = self.clients[index].request('/api/replays/' + room)[1]
            self.assertEqual(replay['end_reason'], 'time_limit')
            self.assertEqual(replay['frames'][-1]['winner'], winner)
        self.assertEqual(self.app.storage.active_duels(), [])
        self.assertNotEqual(self.match(), room)

    def test_long_poll_wakes_at_deadline_without_other_requests(self):
        room = self.match()
        native = self.app.engine.snapshot(room, self.user_ids[0])
        clock = DuelClock([player['id'] for player in native['players']], .25)
        self.app.duel_meta[room]['_clock'] = clock
        clock.update(native)
        state = self.state(room)
        started = time.monotonic()
        status, terminal, _ = self.clients[0].request(
            '/api/duels/' + room + f'?since={state["revision"]}&wait=5')
        self.assertEqual(status, 200, terminal)
        self.assertEqual(terminal['end_reason'], 'time_limit')
        self.assertLess(time.monotonic() - started, 1.5)

    def test_clock_confirmation_wakes_old_subscription_without_invalidating_selection(self):
        room, clock, state = self.timed_match()
        actor = state['prompt']['player']
        self.ack(room, actor, -1)  # Enable presentation before recording the game revision.
        state = self.state(room)
        frames_before = len(self.app.duel_meta[room]['replay'][actor]['frames'])
        self.now += 3
        status, ack, _ = self.ack(room, actor, state['revision'])
        self.assertEqual(status, 200, ack)
        self.assertEqual(ack['revision'], state['revision'])
        started = time.monotonic()
        status, updated, _ = self.users[actor].request('/api/duels/' + room +
            f'?since={state["revision"]}&wait=5&since_clock_version={state["clock"]["version"]}')
        self.assertEqual(status, 200, updated)
        self.assertLess(time.monotonic() - started, 1)
        self.assertGreater(updated['clock']['version'], state['clock']['version'])
        self.assertEqual(updated['revision'], state['revision'])
        self.assertEqual(len(self.app.duel_meta[room]['replay'][actor]['frames']), frames_before)
        self.assertEqual(self.respond(room, state)[0], 200)
        for query in ('since=1&since_clock_version=-1', 'since=1&since_clock_version=NaN', 'since_clock_version=1'):
            self.assertEqual(self.clients[0].request('/api/duels/' + room + '?' + query)[0], 400)

    def test_valid_response_stops_at_receipt_before_slow_server_validation(self):
        room, clock, state = self.timed_match(10)
        validate = self.app.engine.validate_response
        def late(*args):
            result = validate(*args)
            self.now += 11
            return result
        with patch.object(self.app.engine, 'validate_response', side_effect=late):
            summon = next(action for action in state['prompt']['actions'] if action['kind'] == 'summon')
            status, current, _ = self.respond(room, state, [summon['id']])
        self.assertEqual(status, 200, current)
        self.assertEqual(current['status'], 'playing')
        self.assertNotEqual(current['prompt']['id'], state['prompt']['id'])
        self.assertEqual(current['clock']['remaining_ms'][state['prompt']['player']], 10000)

    def test_running_clock_recovers_downtime_and_keeps_original_room_limit(self):
        room, clock, state = self.timed_match(60)
        actor = state['prompt']['player']
        self.now += 8
        self.app.persist_room(room)
        saved = self.app.storage.active_duels()[0]
        saved['meta']['match_clock']['saved_at'] -= 6
        self.app.storage.save_active_duel(room, saved)
        self.config['match_time_limit_seconds'] = 180
        self.restart(crash=True)
        state = self.state(room)
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(state['clock']['limit_seconds'], 60)
        self.assertLessEqual(state['clock']['remaining_ms'][actor], 46000)
        self.assertGreater(state['clock']['remaining_ms'][actor], 44000)
        self.assertEqual(state['clock']['active_player'], actor)

    def test_pending_timeout_recovers_native_terminal_and_settles_once(self):
        room, clock, state = self.timed_match(10)
        loser = state['prompt']['player']
        self.now += 11
        with patch.object(self.app.engine, 'surrender', side_effect=RuntimeError('isolated process loss')):
            with self.assertRaises(RuntimeError):
                self.app.state(room, self.user_ids[0])
        self.assertEqual(self.app.storage.active_duels()[0]['pending']['command'], 'time_limit')
        self.restart(crash=True)
        terminal = self.state(room)
        self.assertEqual(terminal['end_reason'], 'time_limit')
        self.assertNotEqual(terminal['winner'], loser)
        self.assertEqual(self.app.storage.active_duels(), [])
        self.restart()
        for client in self.clients[:2]:
            self.assertEqual(client.request('/api/player')[1]['stats']['duels'], 1)

    def test_failed_timeout_termination_retries_without_replacing_durable_loss(self):
        room, clock, state = self.timed_match(10)
        self.now += 11
        with patch.object(self.app.engine, 'surrender', side_effect=RuntimeError('isolated native outage')):
            with self.assertRaises(RuntimeError):
                self.app.state(room, self.user_ids[0])
        terminal = self.state(room)
        self.assertEqual(terminal['end_reason'], 'time_limit')
        self.assertNotEqual(terminal['winner'], state['prompt']['player'])
        self.assertEqual(self.app.storage.active_duels(), [])

    def test_shutdown_releases_core_even_when_final_checkpoint_fails(self):
        self.match()
        close = self.app.engine.close
        with patch.object(self.app.storage, 'save_active_duel', side_effect=RuntimeError('isolated write outage')), \
                patch.object(self.app.engine, 'close', wraps=close) as closed:
            from services.game.validation import ApiError
            with self.assertRaises(ApiError):
                self.app.close()
            self.assertTrue(self.app.closing.is_set())
            self.assertTrue(self.app.maintenance_changed.is_set())
            closed.assert_called_once()
            self.app.close()
            closed.assert_called_once()
