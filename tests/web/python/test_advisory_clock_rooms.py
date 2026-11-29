"""Temporary-store native duels exercise advisory deadlines and room recovery."""
import time
import unittest
from unittest.mock import patch

from services.game.duel_clock import DuelClock
from .test_multiplayer_persistence import MultiplayerPersistenceContract


class AdvisoryClockRoomTests(unittest.TestCase):
    setUpClass = classmethod(MultiplayerPersistenceContract.setUpClass.__func__)
    setUp = MultiplayerPersistenceContract.setUp
    tearDown = MultiplayerPersistenceContract.tearDown
    prepare_database = MultiplayerPersistenceContract.prepare_database
    storage = MultiplayerPersistenceContract.storage
    start = MultiplayerPersistenceContract.start
    stop = MultiplayerPersistenceContract.stop
    restart = MultiplayerPersistenceContract.restart
    state = MultiplayerPersistenceContract.state

    def create(self, mode='custom', *, spectators=False):
        players = [{'id': uid, 'name': '计时测试', 'deck': dict(self.deck)}
                   for uid in self.user_ids[:2]]
        if mode in ('ai', 'ai-vs-ai', 'cpu'):
            players[1].update(id='clock-opponent:' + mode, controller=self.user_ids[0])
            players[1].update(cpu=True) if mode == 'cpu' else players[1].update(ai=True, ai_local=True)
            if mode == 'ai-vs-ai':
                players[0].update(id='clock-own-ai', controller=self.user_ids[0], ai=True, ai_local=True)
        custom = {'id': 'clock-lobby', 'allow_spectators': True,
                  'spectators': [self.user_ids[2]]} if spectators else None
        room = self.app.create_duel(players, mode, custom_room=custom)
        if mode in ('ai', 'ai-vs-ai', 'cpu'):
            self.app.duel_meta[room]['ai_paused'] = True
        return room

    def timed_room(self, *, spectators=False):
        room = self.create(spectators=spectators)
        self.now = 100.0
        clock = DuelClock(self.user_ids[:2], 3, enforced=False, now=lambda: self.now)
        self.app.duel_meta[room]['_clock'] = clock
        clock.update(self.app.engine.snapshot(room, self.user_ids[0]))
        return room, clock, self.state(room)

    def respond(self, room, state, actions=None):
        if actions is None:
            state = self.state(room, self.user_ids.index(state['prompt']['controller']))
        return self.users[state['prompt']['controller']].request('/api/duels/' + room + '/respond', 'POST', {
            'prompt_id': state['prompt']['id'], 'revision': state['revision'],
            'action_ids': actions if actions is not None else state['prompt']['default_actions']})

    def ack(self, room, owner, revision, *, paused=False, client='advisory-test'):
        status, body, _ = self.users[owner].request('/api/duels/' + room + '/presentation', 'POST', {
            'client_id': client, 'completed_revision': revision, 'paused': paused})
        self.assertEqual(status, 200, body)
        return body

    def test_every_live_duel_mode_and_both_puzzle_entries_have_advisory_clocks(self):
        for mode in ('custom', 'practice', 'ai', 'ai-vs-ai', 'cpu'):
            with self.subTest(mode=mode):
                room = self.create(mode)
                state = self.state(room)
                self.assertEqual(state['mode'], mode)
                self.assertFalse(state['clock']['enforced'])
                self.assertEqual(state['clock']['limit_seconds'], 300)
                self.assertEqual(set(state['clock']['remaining_ms']), {p['id'] for p in state['players']})
                self.app.durable_command(room, self.user_ids[0], 'surrender')
        user = {'id': self.user_ids[0], 'username': 'player0'}
        for academy, key in ((False, 'puzzle-sample1'), (True, 'blue-eyes')):
            with self.subTest(academy=academy):
                room = self.app.create_puzzle(user, key, academy=academy)
                state = self.state(room)
                self.assertEqual(state['mode'], 'practice' if academy else 'puzzle')
                self.assertFalse(state['clock']['enforced'])
                self.assertEqual(state['clock']['limit_seconds'], 300)
                self.app.durable_command(room, self.user_ids[0], 'surrender')

    def test_zero_budget_remains_live_for_players_and_spectators_until_turn_reset(self):
        # Exercise the other starting seat: its private actions are absent
        # from player0's otherwise valid board and clock view.
        with patch('services.game.duel.secrets.randbelow', return_value=1):
            room, clock, initial = self.timed_room(spectators=True)
        actor = initial['prompt']['player']
        self.assertEqual(actor, self.user_ids[1])
        self.now += 4
        self.app.maintenance()
        state = self.state(room, self.user_ids.index(actor))
        self.assertEqual(state['status'], 'playing')
        self.assertEqual(state['clock']['remaining_ms'][actor], 0)
        self.assertEqual(state['clock']['active_player'], actor)
        self.assertEqual(self.state(room)['clock']['remaining_ms'], state['clock']['remaining_ms'])
        self.assertEqual(self.state(room, 2)['clock']['remaining_ms'], state['clock']['remaining_ms'])
        self.assertGreater(self.app.maintenance_wait(), 1)
        self.assertNotIn('clock_forfeit', self.app.duel_meta[room])
        self.assertEqual(self.clients[0].request('/api/player')[1]['stats']['duels'], 0)
        summon = next(a for a in state['prompt']['actions'] if a['kind'] == 'summon')
        status, state, _ = self.respond(room, state, [summon['id']])
        self.assertEqual(status, 200, state)
        self.assertEqual(state['clock']['remaining_ms'][actor], 0)
        for _ in range(10):
            if state['prompt']['kind'] == 11:
                break
            status, state, _ = self.respond(room, state)
            self.assertEqual(status, 200, state)
        state = self.state(room, self.user_ids.index(state['prompt']['controller']))
        end = next(a for a in state['prompt']['actions'] if a['kind'] == 'end')
        turn = state['turn']
        status, state, _ = self.respond(room, state, [end['id']])
        self.assertEqual(status, 200, state)
        self.assertGreater(state['turn'], turn)
        self.assertEqual(set(state['clock']['remaining_ms'].values()), {3000})

    def test_presentation_uses_stable_own_prompt_and_last_lease_release_resumes(self):
        room, clock, state = self.timed_room()
        actor = state['prompt']['player']
        self.app.duel_meta[room]['public_revision'] = 100
        self.now += 1
        self.ack(room, actor, 0)  # Earlier than the prompt's stable public revision.
        paused = self.state(room)
        self.assertGreater(paused['revision'], 100)
        self.assertLess(paused['clock']['prompt_revision'], paused['revision'])
        self.assertEqual(paused['clock']['pause_reason'], 'presentation')
        self.assertIsNone(paused['clock']['active_player'])
        self.now += 100
        self.assertEqual(self.state(room)['clock']['remaining_ms'][actor], 2000)
        resumed = self.ack(room, actor, paused['clock']['prompt_revision'])
        self.assertIsNone(resumed['clock']['pause_reason'])
        self.assertEqual(resumed['clock']['active_player'], actor)
        self.now += .5
        state = self.state(room)
        self.ack(room, actor, state['clock']['prompt_revision'], paused=True, client='paused-tab')
        self.assertEqual(clock.snapshot()['active_player'], actor, 'one ready own tab is sufficient')
        self.ack(room, actor, state['clock']['prompt_revision'], paused=True)
        self.assertEqual(clock.snapshot()['pause_reason'], 'presentation')
        status, body, _ = self.users[actor].request('/api/duels/' + room + '/presentation', 'DELETE', {
            'client_id': 'paused-tab'})
        self.assertEqual(status, 200, body)
        self.assertEqual(clock.snapshot()['pause_reason'], 'presentation')
        status, body, _ = self.users[actor].request('/api/duels/' + room + '/presentation', 'DELETE', {
            'client_id': 'advisory-test'})
        self.assertEqual(status, 200, body)
        self.assertIsNone(clock.snapshot()['pause_reason'])
        self.assertEqual(clock.snapshot()['remaining_ms'][actor], 1500)

    def test_long_poll_wakes_when_presentation_lease_expires(self):
        room = self.create()
        state = self.state(room)
        actor = state['prompt']['player']
        paused = self.ack(room, actor, -1, paused=True)
        self.assertEqual(paused['clock']['pause_reason'], 'presentation')
        # Shorten the already acknowledged lease, so a slow native snapshot or
        # HTTP handshake cannot expire it before the paused assertion runs.
        with self.app.duel_lock:
            leases = self.app.duel_meta[room]['presentation_leases']
            leases[(actor, 'advisory-test')]['expires'] = time.monotonic() + .15
        self.assertLessEqual(self.app.maintenance_wait(), .15)
        started = time.monotonic()
        status, resumed, _ = self.clients[0].request('/api/duels/' + room +
            f'?since={paused["revision"]}&wait=5&since_clock_version={paused["clock"]["version"]}')
        self.assertEqual(status, 200, resumed)
        self.assertLess(time.monotonic() - started, 2.5)
        self.assertEqual(resumed['clock']['active_player'], actor)
        self.assertIsNone(resumed['clock']['pause_reason'])

    def test_paused_ai_clock_recovers_without_charging_offline_time(self):
        room = self.create('ai-vs-ai')
        native = self.app.engine.snapshot(room, self.user_ids[0])
        self.now = 100.0
        clock = DuelClock([p['id'] for p in native['players']], 3, enforced=False, now=lambda: self.now)
        self.app.duel_meta[room]['_clock'] = clock
        state = self.state(room)
        self.assertEqual(state['clock']['pause_reason'], 'ai')
        self.app.persist_room(room)
        saved = self.app.storage.active_duels()[0]
        saved['meta']['match_clock']['saved_at'] -= 100
        self.app.storage.save_active_duel(room, saved)
        self.config['match_time_limit_seconds'] = 180
        self.restart(crash=True)
        recovered = self.state(room)
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(recovered['clock']['limit_seconds'], 3)
        self.assertFalse(recovered['clock']['enforced'])
        self.assertEqual(recovered['clock']['pause_reason'], 'ai')
        self.assertEqual(recovered['clock']['remaining_ms'], state['clock']['remaining_ms'])
        self.assertEqual(self.app.matchmaker.matches, {})

    def test_legacy_nonmatch_checkpoint_gains_configured_clock_without_changing_native_state(self):
        room = self.create()
        before = self.state(room)
        saved = self.app.storage.active_duels()[0]
        saved['meta'].pop('match_clock')
        self.app.storage.save_active_duel(room, saved)
        self.config['match_time_limit_seconds'] = 180
        self.restart(crash=True)
        recovered = self.state(room)
        self.assertEqual(self.app.recovery_report, {'restored': 1, 'interrupted': 0})
        self.assertEqual(recovered['prompt']['id'], before['prompt']['id'])
        self.assertEqual(recovered['turn'], before['turn'])
        self.assertEqual(recovered['clock']['limit_seconds'], 180)
        self.assertFalse(recovered['clock']['enforced'])
        self.assertEqual(self.app.matchmaker.matches, {})

    def test_failed_response_checkpoint_keeps_zero_advisory_budget_and_native_prompt(self):
        room, clock, initial = self.timed_room()
        actor = initial['prompt']['player']
        self.now += 4
        # Random turn order may put the responder in the other seat. Its
        # default actions are intentionally absent from the opponent's view.
        state = self.state(room, self.user_ids.index(actor))
        with patch.object(self.app.storage, 'save_active_duel', side_effect=RuntimeError('isolated write failure')):
            status, body, _ = self.respond(room, state)
        self.assertEqual(status, 503, body)
        state = self.state(room, self.user_ids.index(actor))
        self.assertFalse(state['clock']['enforced'])
        self.assertEqual(state['clock']['remaining_ms'][actor], 0)
        self.assertEqual(state['prompt']['id'], initial['prompt']['id'])
        self.assertEqual(state['status'], 'playing')
        self.assertEqual(self.respond(room, state)[0], 200)


if __name__ == '__main__':
    unittest.main()
