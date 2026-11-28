"""Live practice clocks display deadlines without ending native duels."""
import copy
import unittest

from services.game.duel_clock import DuelClock
from .test_match_clock import FakeTime, native_state


class AdvisoryDuelClockTests(unittest.TestCase):
    def setUp(self):
        self.time = FakeTime()
        self.clock = DuelClock(['alice', 'bob'], 3, enforced=False,
                               now=self.time.now, wall=self.time.wall)
        self.clock.update(native_state())

    def test_zero_budget_keeps_responder_without_a_repeating_deadline(self):
        self.time.advance(4)
        self.assertIsNone(self.clock.update(native_state()))
        zero = self.clock.snapshot()
        self.assertFalse(zero['enforced'])
        self.assertEqual(zero['remaining_ms']['alice'], 0)
        self.assertEqual(zero['active_player'], 'alice')
        self.assertIsNone(self.clock.seconds_until_timeout())
        self.time.advance(500)
        self.clock.update(native_state())
        self.assertEqual(self.clock.snapshot()['version'], zero['version'])
        self.assertIsNone(self.clock.checkpoint()['timeout_player'])

    def test_confirm_and_legal_input_cannot_revive_expired_advisory_budget(self):
        self.time.advance(4)  # Still inside TIME_CONFIRM's ten-second grace.
        before = self.clock.checkpoint()
        self.clock.confirm('alice', 'choice')
        self.assertIsNone(self.clock.stop(increase=True))
        self.clock.update(native_state(prompt='next-choice'))
        self.clock.confirm('alice', 'next-choice')
        after = self.clock.checkpoint()
        self.assertEqual(after['remaining_ms']['alice'], 0)
        self.assertEqual(after['increase_remaining'], before['increase_remaining'])
        self.assertEqual(after['confirmation_remaining_ms'], before['confirmation_remaining_ms'])
        self.clock.update(native_state('bob', prompt='opponent-chain'))
        self.time.advance(1)
        self.assertEqual(self.clock.snapshot()['remaining_ms'], {'alice': 0, 'bob': 2000})
        self.clock.update(native_state('bob', turn=2, prompt='new-turn'))
        self.assertEqual(self.clock.snapshot()['remaining_ms'], {'alice': 3000, 'bob': 3000})

    def test_ai_and_presentation_pauses_survive_checkpoint_without_offline_debit(self):
        for reason in ('ai', 'presentation'):
            with self.subTest(reason=reason):
                clock = DuelClock(['alice', 'bob'], 3, enforced=False,
                                  now=self.time.now, wall=self.time.wall)
                clock.update(native_state(), ready=False, pause_reason=reason)
                saved = clock.checkpoint()
                self.time.advance(100)
                restored = DuelClock(['alice', 'bob'], 3, enforced=False, checkpoint=saved,
                                     now=self.time.now, wall=self.time.wall)
                self.assertEqual(restored.snapshot()['pause_reason'], reason)
                self.assertEqual(restored.snapshot()['remaining_ms']['alice'], 3000)
                restored.update(native_state())
                self.time.advance(1)
                self.assertEqual(restored.snapshot()['remaining_ms']['alice'], 2000)

    def test_active_advisory_recovery_can_expire_without_latching_loss(self):
        saved = self.clock.checkpoint()
        self.time.advance(100)
        restored = DuelClock(['alice', 'bob'], 3, enforced=False, checkpoint=saved,
                             now=self.time.now, wall=self.time.wall)
        self.assertEqual(restored.snapshot()['remaining_ms']['alice'], 0)
        self.assertEqual(restored.snapshot()['active_player'], 'alice')
        self.assertIsNone(restored.seconds_until_timeout())
        self.assertIsNone(restored.stop(increase=True))

    def test_old_match_checkpoint_keeps_enforced_timeout_semantics(self):
        clock = DuelClock(['alice', 'bob'], 3, now=self.time.now, wall=self.time.wall)
        clock.update(native_state())
        saved = clock.checkpoint()
        saved.pop('enforced')
        self.time.advance(4)
        restored = DuelClock(['alice', 'bob'], 3, checkpoint=saved,
                             now=self.time.now, wall=self.time.wall)
        self.assertTrue(restored.snapshot()['enforced'])
        self.assertEqual(restored.update(native_state()), 'alice')
        with self.assertRaises(ValueError):
            DuelClock(['alice', 'bob'], 3, enforced=False, checkpoint=saved)

    def test_checkpoint_cannot_change_room_enforcement_or_accept_nonboolean(self):
        saved = self.clock.checkpoint()
        for value in (True, 0, 1, None, 'false'):
            with self.subTest(value=value):
                bad = copy.deepcopy(saved)
                bad['enforced'] = value
                with self.assertRaises(ValueError):
                    DuelClock(['alice', 'bob'], 3, enforced=False, checkpoint=bad)
        with self.assertRaises(ValueError):
            DuelClock(['alice', 'bob'], enforced=0)


if __name__ == '__main__':
    unittest.main()
