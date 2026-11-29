"""Decision budgets exclude the responder's animation, not another viewer's."""
import time
import unittest
from unittest.mock import patch

from services.game.duel_clock import DuelClock
from services.game.rooms import RoomLifecycle
from .test_match_clock import FakeTime, native_state
from . import test_match_clock_rooms as clock_rooms


class DecisionTimeReadinessTests(unittest.TestCase):
    def fixture(self, mode='match', player='alice', controller='alice'):
        timer = FakeTime()
        clock = DuelClock([player, 'bob'], 180, enforced=mode == 'match', now=timer.now, wall=timer.wall)
        app = RoomLifecycle.__new__(RoomLifecycle)
        native = {**native_state(player), 'mode': mode}
        native['prompt']['controller'] = controller
        meta = {'_clock': clock, 'presentation_sync': True, 'presentation_initial_until': 0,
                'clock_prompt_revision': 10, 'clock_prompt_until': timer.now() + 30,
                'presentation_leases': {}}
        return app, timer, clock, native, meta

    def update(self, app, timer, clock, native, meta, revision=10):
        with patch('services.game.rooms.time.monotonic', side_effect=timer.now):
            app.update_duel_clock(meta, native, revision)
            return clock.snapshot()

    def test_animations_preserve_budgets_within_ranked_deadline_and_long_advisory_playback(self):
        for mode in ('match', 'custom', 'practice', 'ai', 'ai-vs-ai', 'cpu', 'puzzle'):
            with self.subTest(mode=mode):
                app, timer, clock, native, meta = self.fixture(mode)
                meta['presentation_leases'][('alice', 'animating')] = {
                    'completed_revision': 9, 'paused': False, 'expires': timer.now() + 100}
                self.assertEqual(self.update(app, timer, clock, native, meta)['pause_reason'], 'presentation')
                timer.advance(20 if mode == 'match' else 40)
                waiting = self.update(app, timer, clock, native, meta)
                self.assertEqual(waiting['remaining_ms']['alice'], 180000)
                self.assertIsNone(waiting['active_player'])
                meta['presentation_leases'][('alice', 'animating')]['completed_revision'] = 10
                self.assertEqual(self.update(app, timer, clock, native, meta)['active_player'], 'alice')
                timer.advance(3)
                self.assertEqual(self.update(app, timer, clock, native, meta)['remaining_ms']['alice'], 177000)

    def test_ranked_paused_and_incomplete_lease_renewals_cannot_extend_prompt_deadline(self):
        for paused, completed in ((True, 10), (False, 9)):
            with self.subTest(paused=paused, completed=completed):
                app, timer, clock, native, meta = self.fixture()
                deadline = meta['clock_prompt_until']
                for elapsed in (0, 10, 10, 10):
                    timer.advance(elapsed)
                    meta['presentation_leases'][('alice', 'renewed')] = {
                        'completed_revision': completed, 'paused': paused,
                        'expires': timer.now() + app.PRESENTATION_LEASE_SECONDS}
                    state = self.update(app, timer, clock, native, meta)
                    self.assertEqual(meta['clock_prompt_until'], deadline)
                    self.assertEqual(state['remaining_ms']['alice'], 180000)
                    self.assertEqual(state['active_player'], 'alice' if timer.now() >= deadline else None)
                timer.advance(4)
                meta['presentation_leases'][('alice', 'renewed')]['expires'] = timer.now() + 30
                state = self.update(app, timer, clock, native, meta)
                self.assertEqual(state['active_player'], 'alice')
                self.assertEqual(state['remaining_ms']['alice'], 176000)

    def test_ranked_acknowledged_prompt_cannot_repause_after_its_server_deadline(self):
        app, timer, clock, native, meta = self.fixture()
        meta['presentation_leases'][('alice', 'ready')] = {
            'completed_revision': 10, 'paused': False, 'expires': timer.now() + 100}
        self.assertEqual(self.update(app, timer, clock, native, meta)['active_player'], 'alice')
        timer.advance(31)
        meta['presentation_leases'][('alice', 'ready')]['paused'] = True
        state = self.update(app, timer, clock, native, meta)
        self.assertEqual(state['active_player'], 'alice')
        self.assertEqual(state['remaining_ms']['alice'], 149000)

    def test_one_ready_own_tab_releases_clock_despite_other_seat_and_paused_own_tab(self):
        app, timer, clock, native, meta = self.fixture()
        for owner, client, completed, paused in [('alice', 'ready', 10, False), ('alice', 'paused', 10, True), ('bob', 'animation', 9, False)]:
            meta['presentation_leases'][(owner, client)] = {
                'completed_revision': completed, 'paused': paused, 'expires': timer.now() + 100}
        self.assertEqual(self.update(app, timer, clock, native, meta)['active_player'], 'alice')
        timer.advance(4)
        self.assertEqual(self.update(app, timer, clock, native, meta)['remaining_ms']['alice'], 176000)
        with patch('services.game.rooms.time.monotonic', side_effect=timer.now):
            self.assertGreater(app.presentation_delay(meta, 10), 0, 'AI pacing still waits for all viewers')

    def test_public_status_revision_cannot_repause_a_presented_prompt(self):
        app, timer, clock, native, meta = self.fixture()
        meta['presentation_leases'][('alice', 'ready')] = {'completed_revision': 10, 'paused': False, 'expires': timer.now() + 100}
        self.assertEqual(self.update(app, timer, clock, native, meta, 99)['active_player'], 'alice')
        timer.advance(2)
        self.assertEqual(self.update(app, timer, clock, native, meta, 100)['remaining_ms']['alice'], 178000)
        self.assertEqual(meta['clock_prompt_revision'], 10)

    def test_controller_acknowledgement_releases_the_native_ai_seat_clock(self):
        app, timer, clock, native, meta = self.fixture('ai', 'native-ai', 'alice')
        meta['presentation_leases'][('alice', 'ready')] = {'completed_revision': 10, 'paused': False, 'expires': timer.now() + 100}
        self.assertEqual(self.update(app, timer, clock, native, meta)['active_player'], 'native-ai')
        timer.advance(2)
        self.assertEqual(self.update(app, timer, clock, native, meta)['remaining_ms']['native-ai'], 178000)

    def test_expired_own_lease_resumes_without_waiting_for_the_initial_mount_deadline(self):
        app, timer, clock, native, meta = self.fixture()
        meta['presentation_leases'][('alice', 'lost')] = {'completed_revision': 9, 'paused': True, 'expires': timer.now() + .1}
        self.assertIsNone(self.update(app, timer, clock, native, meta)['active_player'])
        timer.advance(.2)
        self.assertEqual(self.update(app, timer, clock, native, meta)['active_player'], 'alice')
        self.assertEqual(clock.snapshot()['remaining_ms']['alice'], 180000)

    def test_server_receipt_excludes_valid_input_processing_and_preserves_latched_deadlines(self):
        for scenario in ('valid', 'late', 'already-settled'):
            with self.subTest(scenario=scenario):
                timer = FakeTime()
                clock = DuelClock(['alice', 'bob'], 10, now=timer.now, wall=timer.wall)
                clock.update(native_state())
                timer.advance(3 if scenario == 'valid' else 11)
                received_at = clock.receipt_time()
                if scenario == 'already-settled':
                    self.assertEqual(clock.snapshot()['remaining_ms']['alice'], 0)
                timer.advance(40)
                loser = clock.stop(at=received_at)
                self.assertEqual(loser, None if scenario == 'valid' else 'alice')
                self.assertEqual(clock.snapshot()['remaining_ms']['alice'], 7000 if scenario == 'valid' else 0)


class DecisionTimeRoomTests(unittest.TestCase):
    setUpClass = classmethod(clock_rooms.MatchClockRoomTests.setUpClass.__func__)
    setUp = clock_rooms.MatchClockRoomTests.setUp
    tearDown = clock_rooms.MatchClockRoomTests.tearDown
    prepare_database = clock_rooms.MatchClockRoomTests.prepare_database
    storage = clock_rooms.MatchClockRoomTests.storage
    start = clock_rooms.MatchClockRoomTests.start
    stop = clock_rooms.MatchClockRoomTests.stop
    restart = clock_rooms.MatchClockRoomTests.restart
    match = clock_rooms.MatchClockRoomTests.match
    state = clock_rooms.MatchClockRoomTests.state
    timed_match = clock_rooms.MatchClockRoomTests.timed_match
    respond = clock_rooms.MatchClockRoomTests.respond
    ack = clock_rooms.MatchClockRoomTests.ack

    def test_ranked_animation_ack_excludes_wait_and_does_not_refund_prior_decision(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        self.now += 3
        status, waiting, _ = self.ack(room, actor, -1)
        self.assertEqual(status, 200, waiting)
        self.assertEqual(waiting['clock']['pause_reason'], 'presentation')
        self.assertEqual(waiting['clock']['remaining_ms'][actor], 177000)
        self.now += 40
        self.assertEqual(self.state(room)['clock']['remaining_ms'][actor], 177000)
        ready = self.state(room)
        status, acknowledged, _ = self.ack(room, actor, ready['clock']['prompt_revision'])
        self.assertEqual(status, 200, acknowledged)
        self.assertEqual(acknowledged['clock']['prompt_id'], ready['prompt']['id'])
        self.assertEqual(acknowledged['clock']['active_player'], actor)
        self.assertEqual(acknowledged['clock']['remaining_ms'][actor], 177000)
        self.now += 2
        self.assertEqual(self.state(room)['clock']['remaining_ms'][actor], 175000)

    def test_one_second_ranked_budget_survives_long_animation_then_expires_on_decision(self):
        room, _, state = self.timed_match(10)
        native = self.app.engine.snapshot(room, self.user_ids[0])
        clock = DuelClock([player['id'] for player in native['players']], 1, now=lambda: self.now)
        clock.update(native)
        self.app.duel_meta[room]['_clock'] = clock
        state = self.state(room)
        actor = state['prompt']['player']
        status, waiting, _ = self.ack(room, actor, -1, paused=True)
        self.assertEqual(status, 200, waiting)
        self.now += 40  # The own presentation lease remains valid throughout.
        current = self.state(room)
        self.assertEqual(current['status'], 'playing')
        self.assertEqual(current['clock']['remaining_ms'][actor], 1000)
        self.assertIsNone(current['clock']['active_player'])
        status, ready, _ = self.ack(room, actor, current['clock']['prompt_revision'])
        self.assertEqual(status, 200, ready)
        self.assertEqual(ready['clock']['active_player'], actor)
        self.now += .5
        deciding = self.state(room)
        self.assertEqual(deciding['status'], 'playing')
        self.assertEqual(deciding['clock']['remaining_ms'][actor], 500)
        self.now += .6
        terminal = self.state(room)
        self.assertEqual(terminal['end_reason'], 'time_limit')
        self.assertNotEqual(terminal['winner'], actor)
        self.assertEqual(terminal['clock']['remaining_ms'][actor], 0)

    def test_ranked_opponent_and_extra_paused_tab_do_not_stop_a_ready_responder(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        other = next(uid for uid in self.user_ids[:2] if uid != actor)
        self.ack(room, actor, -1, paused=True, client_id='paused-tab')
        state = self.state(room)
        self.ack(room, actor, state['clock']['prompt_revision'], client_id='ready-tab')
        self.ack(room, other, -1, paused=True, client_id='other-seat')
        self.now += 4
        current = self.state(room)
        self.assertEqual(current['clock']['active_player'], actor)
        self.assertEqual(current['clock']['remaining_ms'][actor], 176000)
        self.assertGreater(self.app.presentation_delay(self.app.duel_meta[room], current['revision']), 0)

    def test_ranked_renewal_endpoint_keeps_fixed_deadline_and_cannot_prevent_timeout(self):
        for paused in (False, True):
            with self.subTest(paused=paused):
                room, clock, state = self.timed_match(10)
                actor = state['prompt']['player']
                completed = state['revision'] if paused else -1
                meta = self.app.duel_meta[room]
                # Advance the lease deadlines and DuelClock receipt samples
                # together while exercising the actual HTTP endpoint.
                with patch('services.game.rooms.time.monotonic', side_effect=lambda: self.now):
                    status, waiting, _ = self.ack(room, actor, completed, paused=paused)
                    self.assertEqual(status, 200, waiting)
                    self.assertIsNone(waiting['clock']['active_player'])
                    deadline = meta['clock_prompt_until']
                    self.assertEqual(deadline, self.now + self.app.PRESENTATION_LEASE_SECONDS)
                    for _ in range(2):
                        self.now += 10
                        status, waiting, _ = self.ack(room, actor, completed, paused=paused)
                        self.assertEqual(status, 200, waiting)
                        self.assertEqual(meta['clock_prompt_until'], deadline)
                        self.assertIsNone(waiting['clock']['active_player'])
                    self.now += 10
                    status, resumed, _ = self.ack(room, actor, completed, paused=paused)
                    self.assertEqual(status, 200, resumed)
                    self.assertEqual(meta['clock_prompt_until'], deadline)
                    self.assertEqual(resumed['clock']['active_player'], actor)
                    self.assertEqual(resumed['clock']['remaining_ms'][actor], 10000)
                    self.assertGreater(meta['presentation_leases'][(actor, 'clock-test')]['expires'], self.now)
                    self.now += 11
                    status, terminal, _ = self.ack(room, actor, completed, paused=paused)
                    self.assertEqual(status, 200, terminal)
                    self.assertEqual(self.state(room)['end_reason'], 'time_limit')
                    self.assertEqual(self.state(room)['clock']['remaining_ms'][actor], 0)

    def test_ranked_release_and_reregister_cannot_grant_a_new_mount_deadline(self):
        room, clock, state = self.timed_match(10)
        actor = state['prompt']['player']
        with patch('services.game.rooms.time.monotonic', side_effect=lambda: self.now):
            status, waiting, _ = self.ack(room, actor, -1, paused=True)
            self.assertEqual(status, 200, waiting)
            self.assertIsNone(waiting['clock']['active_player'])
            status, released, _ = self.users[actor].request(
                '/api/duels/' + room + '/presentation', 'DELETE', {'client_id': 'clock-test'})
            self.assertEqual(status, 200, released)
            meta = self.app.duel_meta[room]
            self.assertEqual(meta['clock_prompt_until'], 0)
            self.assertEqual(clock.snapshot()['active_player'], actor)
            self.now += 2
            status, resumed, _ = self.ack(room, actor, -1, paused=True, client_id='new-tab')
            self.assertEqual(status, 200, resumed)
            self.assertEqual(meta['clock_prompt_until'], 0)
            self.assertEqual(resumed['clock']['active_player'], actor)
            self.assertEqual(resumed['clock']['remaining_ms'][actor], 8000)

    def test_status_only_revision_preserves_stable_prompt_clock_readiness(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        self.ack(room, actor, state['clock']['prompt_revision'])
        before = self.state(room)
        self.app.duel_meta[room]['ai_paused'] = True
        self.now += 2
        after = self.state(room)
        self.assertGreater(after['revision'], before['revision'])
        self.assertEqual(after['clock']['prompt_revision'], before['clock']['prompt_revision'])
        self.assertEqual(after['clock']['prompt_id'], before['prompt']['id'])
        self.assertEqual(after['clock']['active_player'], actor)
        self.assertEqual(after['clock']['remaining_ms'][actor], 178000)

    def test_next_prompt_waits_for_new_animation_before_slow_core_snapshot_publication(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        self.ack(room, actor, state['clock']['prompt_revision'])
        state = self.state(room)
        summon = next(action for action in state['prompt']['actions'] if action['kind'] == 'summon')
        original = self.app.engine.snapshot

        def slow_snapshot(*args, **kwargs):
            native = original(*args, **kwargs)
            if (native.get('prompt') or {}).get('id') != state['prompt']['id']:
                self.now += 7
            return native

        self.now += 3
        with patch.object(self.app.engine, 'snapshot', side_effect=slow_snapshot):
            status, next_state, _ = self.respond(room, state, [summon['id']])
        self.assertEqual(status, 200, next_state)
        self.assertNotEqual(next_state['prompt']['id'], state['prompt']['id'])
        self.assertGreater(next_state['clock']['prompt_revision'], state['clock']['prompt_revision'])
        self.assertIsNone(next_state['clock']['active_player'])
        self.assertEqual(next_state['clock']['pause_reason'], 'presentation')
        self.assertEqual(next_state['clock']['remaining_ms'][actor], 178000)
        status, ready, _ = self.ack(room, actor, next_state['clock']['prompt_revision'])
        self.assertEqual(status, 200, ready)
        self.assertEqual(ready['clock']['active_player'], next_state['prompt']['player'])
        self.assertEqual(ready['clock']['remaining_ms'][actor], 178000)

    def test_ranked_lease_expiry_wakes_long_poll_without_a_player_request(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        status, waiting, _ = self.ack(room, actor, -1, paused=True)
        self.assertEqual(status, 200, waiting)
        with self.app.duel_lock:
            self.app.duel_meta[room]['presentation_leases'][(actor, 'clock-test')]['expires'] = time.monotonic() + .15
        self.assertLessEqual(self.app.maintenance_wait(), .15)
        started = time.monotonic()
        status, resumed, _ = self.users[actor].request('/api/duels/' + room +
            f'?since={waiting["revision"]}&wait=5&since_clock_version={waiting["clock"]["version"]}')
        self.assertEqual(status, 200, resumed)
        self.assertLess(time.monotonic() - started, 2)
        self.assertEqual(resumed['clock']['active_player'], actor)
        self.assertEqual(resumed['clock']['remaining_ms'][actor], 180000)

    def test_invalid_processing_and_input_received_after_deadline_cannot_stop_or_revive_clock(self):
        for scenario in ('invalid', 'late'):
            with self.subTest(scenario=scenario):
                room, clock, state = self.timed_match(10)
                if scenario == 'late':
                    self.now += 11
                    status, _, _ = self.respond(room, state)
                    self.assertEqual(status, 409)
                else:
                    validate = self.app.engine.validate_response

                    def slow_invalid(*args):
                        self.now += 11
                        return validate(*args)

                    with patch.object(self.app.engine, 'validate_response', side_effect=slow_invalid):
                        status, _, _ = self.respond(room, state, ['invalid'])
                    self.assertEqual(status, 400)
                self.assertEqual(self.state(room)['end_reason'], 'time_limit')

    def test_slow_failed_valid_write_restores_receipt_budget_and_resumes_after_processing(self):
        room, clock, state = self.timed_match(180)
        actor = state['prompt']['player']
        summon = next(action for action in state['prompt']['actions'] if action['kind'] == 'summon')
        self.now += 3
        before = clock.checkpoint()

        def slow_failure(*args, **kwargs):
            self.now += 20
            raise RuntimeError('isolated slow persistence failure')

        with patch.object(self.app.storage, 'save_active_duel', side_effect=slow_failure):
            status, body, _ = self.respond(room, state, [summon['id']])
        self.assertEqual(status, 503, body)
        restored = self.app.duel_meta[room]['_clock']
        after = restored.checkpoint()
        self.assertEqual(after['remaining_ms'][actor], before['remaining_ms'][actor])
        self.assertEqual(after['increase_remaining'], before['increase_remaining'])
        self.assertEqual(after['confirmation_remaining_ms'], before['confirmation_remaining_ms'])
        self.assertEqual(after['active_player'], actor)
        self.now += 2
        current = self.state(room)
        self.assertEqual(current['status'], 'playing')
        self.assertEqual(current['prompt']['id'], state['prompt']['id'])
        self.assertEqual(current['clock']['remaining_ms'][actor], 175000)


if __name__ == '__main__':
    unittest.main()
