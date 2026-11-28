"""Deterministic MDPro3 response-clock rules; no real server or sleeps."""
from __future__ import annotations

import copy
import json
import unittest

from services.game.duel_clock import DEFAULT_MATCH_TIME_LIMIT, DuelClock, can_increase_time


class FakeTime:
    def __init__(self, mono=100, wall=1_700_000_000):
        self.mono, self.wall_time = mono, wall

    def now(self):
        return self.mono

    def wall(self):
        return self.wall_time

    def advance(self, seconds):
        self.mono += seconds
        self.wall_time += seconds


def native_state(player="alice", *, turn=1, prompt="choice", status="playing"):
    return {"status": status, "turn": turn, "turn_player": "alice",
            "prompt": {"id": prompt, "player": player, "actions": []} if player else None}


class MatchClockTests(unittest.TestCase):
    def setUp(self):
        self.time = FakeTime()
        self.clock = self.make_clock()

    def make_clock(self, *, saved=None, timer=None):
        timer = timer or self.time
        # Exercise a configured 180-second room independently of the default.
        return DuelClock(["alice", "bob"], 180, checkpoint=saved,
                         now=timer.now, wall=timer.wall)

    def balances(self, clock=None):
        return (clock or self.clock).snapshot()["remaining_ms"]

    def test_default_clock_has_five_minute_turn_and_response_budgets(self):
        self.assertEqual(DEFAULT_MATCH_TIME_LIMIT, 300)
        clock = DuelClock(["alice", "bob"], now=self.time.now, wall=self.time.wall)
        self.assertEqual(self.balances(clock), {"alice": 300_000, "bob": 300_000})
        self.assertEqual(clock.checkpoint()["confirmation_remaining_ms"],
                         {"alice": 300_000, "bob": 300_000})
        self.assertEqual(clock.checkpoint()["increase_remaining"], {"alice": 300, "bob": 300})

    def test_configured_initial_clock_is_stopped(self):
        self.assertEqual(self.balances(), {"alice": 180_000, "bob": 180_000})
        self.assertIsNone(self.clock.seconds_until_timeout())
        self.time.advance(1000)
        self.assertEqual(self.balances()["alice"], 180_000)

    def test_response_owner_ticks_even_with_hidden_actions(self):
        self.clock.update(native_state("bob"))
        self.time.advance(12.125)
        self.assertEqual(self.balances(), {"alice": 180_000, "bob": 167_875})
        self.assertEqual(self.clock.seconds_until_timeout(), 167.875)

    def test_same_prompt_and_polling_do_not_refill_or_change_version(self):
        self.clock.update(native_state())
        version = self.clock.snapshot()["version"]
        for _ in range(10):
            self.time.advance(0.5)
            self.assertIsNone(self.clock.update(native_state()))
        self.assertEqual(self.balances()["alice"], 175_000)
        self.assertEqual(self.clock.snapshot()["version"], version)

    def test_chain_switches_charge_responder_without_refill(self):
        self.clock.update(native_state())
        self.time.advance(10)
        self.clock.update(native_state("bob", prompt="chain-1"))
        self.time.advance(5)
        self.clock.update(native_state("alice", prompt="chain-2"))
        self.time.advance(4)
        self.assertEqual(self.balances(), {"alice": 166_000, "bob": 175_000})

    def test_new_turn_refills_both_players_without_accumulating_time(self):
        self.clock.update(native_state())
        self.time.advance(10)
        self.clock.update(native_state("bob", prompt="chain"))
        self.time.advance(5)
        self.clock.update(native_state("bob", turn=2, prompt="turn-2"))
        self.assertEqual(self.balances(), {"alice": 180_000, "bob": 180_000})
        self.time.advance(3)
        self.clock.update(native_state("bob", turn=2, prompt="option-2"))
        self.assertEqual(self.balances()["bob"], 177_000)

    def test_stale_turn_cannot_refill_or_switch_player(self):
        self.clock.update(native_state("bob", turn=2))
        self.time.advance(4)
        self.clock.update(native_state("alice", turn=1, prompt="stale"))
        self.time.advance(2)
        self.assertEqual(self.balances(), {"alice": 180_000, "bob": 174_000})
        self.assertEqual(self.clock.snapshot()["active_player"], "bob")

    def test_valid_response_stop_excludes_storage_and_core_time(self):
        self.clock.update(native_state())
        self.time.advance(2.125)
        self.assertIsNone(self.clock.stop())
        self.time.advance(200)
        self.assertIsNone(self.clock.seconds_until_timeout())
        self.clock.update(native_state(prompt="retry-after-core"))
        self.time.advance(1.875)
        self.assertEqual(self.balances()["alice"], 176_000)

    def test_missing_prompt_pauses_automatic_resolution(self):
        self.clock.update(native_state())
        self.time.advance(3)
        self.clock.update(native_state(None))
        self.time.advance(300)
        self.assertEqual(self.balances()["alice"], 177_000)
        self.clock.update(native_state("bob", prompt="resolved"))
        self.time.advance(2)
        self.assertEqual(self.balances()["bob"], 178_000)

    def test_server_owned_presentation_pause_keeps_budget(self):
        self.clock.update(native_state())
        self.time.advance(3)
        self.clock.update(native_state(prompt="next"), ready=False)
        self.assertEqual(self.clock.snapshot()["pause_reason"], "presentation")
        self.assertIsNone(self.clock.snapshot()["active_player"])
        self.time.advance(20)
        self.clock.update(native_state(prompt="next"))
        self.assertIsNone(self.clock.snapshot()["pause_reason"])
        self.time.advance(4)
        self.assertEqual(self.balances()["alice"], 173_000)

    def test_timeout_is_exact_and_overdue_turn_cannot_revive_player(self):
        self.clock.update(native_state())
        self.time.advance(179.875)
        self.assertIsNone(self.clock.update(native_state()))
        self.assertEqual(self.clock.seconds_until_timeout(), 0.125)
        self.time.advance(0.125)
        self.assertEqual(self.clock.stop(), "alice")
        self.assertEqual(self.clock.update(native_state("bob", turn=2)), "alice")
        self.assertEqual(self.clock.seconds_until_timeout(), 0)
        self.assertEqual(self.balances()["alice"], 0)
        self.assertIsNone(self.clock.snapshot()["active_player"])

    def test_deadline_and_snapshot_also_latch_timeout(self):
        for sample in ("seconds_until_timeout", "snapshot", "checkpoint"):
            with self.subTest(sample=sample):
                timer = FakeTime()
                clock = self.make_clock(timer=timer)
                clock.update(native_state("bob"))
                timer.advance(181)
                getattr(clock, sample)()
                self.assertEqual(clock.update(native_state(turn=2)), "bob")

    def test_finished_native_state_stops_without_refill(self):
        self.clock.update(native_state())
        self.time.advance(5)
        self.clock.update(native_state(None, status="finished", turn=2))
        self.time.advance(200)
        self.assertEqual(self.balances()["alice"], 175_000)
        self.assertIsNone(self.clock.seconds_until_timeout())

    def test_running_checkpoint_charges_disconnect_and_restart_elapsed(self):
        self.clock.update(native_state())
        self.time.advance(10)
        saved = json.loads(json.dumps(self.clock.checkpoint()))
        restarted = FakeTime(mono=3, wall=self.time.wall() + 20)
        clock = self.make_clock(saved=saved, timer=restarted)
        self.assertEqual(self.balances(clock)["alice"], 150_000)
        clock.update(native_state())
        restarted.advance(7)
        self.assertEqual(self.balances(clock)["alice"], 143_000)

    def test_restart_cannot_revive_expired_clock_with_new_turn(self):
        self.clock.update(native_state("bob"))
        saved = self.clock.checkpoint()
        restarted = FakeTime(mono=1, wall=self.time.wall() + 181)
        clock = self.make_clock(saved=saved, timer=restarted)
        self.assertEqual(clock.update(native_state(turn=2)), "bob")
        again = self.make_clock(saved=clock.checkpoint(), timer=restarted)
        self.assertEqual(again.update(native_state(turn=3)), "bob")

    def test_paused_checkpoint_does_not_charge_restart_elapsed(self):
        self.clock.update(native_state())
        self.time.advance(8)
        self.clock.stop()
        restarted = FakeTime(mono=2, wall=self.time.wall() + 3600)
        clock = self.make_clock(saved=self.clock.checkpoint(), timer=restarted)
        self.assertEqual(self.balances(clock)["alice"], 172_000)
        clock.update(native_state(prompt="next"))
        restarted.advance(2)
        self.assertEqual(self.balances(clock)["alice"], 170_000)

    def test_live_wall_clock_changes_do_not_change_budget(self):
        self.clock.update(native_state())
        self.time.wall_time += 100_000
        self.time.mono += 3
        self.assertEqual(self.balances()["alice"], 177_000)
        self.time.wall_time -= 200_000
        self.time.mono += 2
        self.assertEqual(self.balances()["alice"], 175_000)

    def test_backward_wall_on_restart_never_adds_time(self):
        self.clock.update(native_state())
        self.time.advance(6)
        restarted = FakeTime(mono=2, wall=self.time.wall() - 300)
        clock = self.make_clock(saved=self.clock.checkpoint(), timer=restarted)
        self.assertEqual(self.balances(clock)["alice"], 174_000)

    def test_public_and_durable_balances_are_independent_copies(self):
        self.clock.update(native_state())
        saved, public = self.clock.checkpoint(), self.clock.snapshot()
        saved["remaining_ms"]["alice"] = 1
        saved["player_ids"][0] = "other"
        public["remaining_ms"]["bob"] = 1
        self.assertEqual(self.balances(), {"alice": 180_000, "bob": 180_000})
        self.assertNotIn("anchor", json.dumps(self.clock.checkpoint()))

    def test_corrupt_checkpoint_is_rejected_instead_of_granting_fresh_time(self):
        self.clock.update(native_state())
        saved = self.clock.checkpoint()
        for key, value in (("player_ids", ["alice", "mallory"]),
                           ("limit_seconds", 999), ("version", -1),
                           ("remaining_ms", {"alice": float("nan"), "bob": 180_000}),
                           ("active_player", "mallory"), ("saved_at", "yesterday")):
            with self.subTest(key=key):
                invalid = copy.deepcopy(saved)
                invalid[key] = value
                with self.assertRaises(ValueError):
                    self.make_clock(saved=invalid)

    def test_time_confirm_refunds_animation_then_charges_response_time(self):
        self.clock.update(native_state())
        self.time.advance(2.125)
        before = self.clock.snapshot()["version"]
        self.assertIsNone(self.clock.confirm("alice", "choice"))
        self.assertEqual(self.balances()["alice"], 180_000)
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"]["alice"], 177_875)
        self.assertGreater(self.clock.snapshot()["version"], before)
        self.time.advance(3.875)
        self.assertEqual(self.balances()["alice"], 176_125)

    def test_time_confirm_strict_ten_second_boundary(self):
        for elapsed, refundable in ((9.999, True), (10, False), (12, False)):
            with self.subTest(elapsed=elapsed):
                timer = FakeTime()
                clock = self.make_clock(timer=timer)
                clock.update(native_state())
                timer.advance(elapsed)
                charged = clock.snapshot()["remaining_ms"]["alice"]
                clock.confirm("alice", "choice")
                self.assertEqual(clock.snapshot()["remaining_ms"]["alice"],
                                 180_000 if refundable else charged)
                if not refundable:
                    self.assertEqual(clock.checkpoint()["confirmation_remaining_ms"]["alice"],
                                     180_000)

    def test_wrong_stale_and_duplicate_confirms_cannot_grant_time(self):
        self.clock.update(native_state())
        self.time.advance(2)
        self.clock.confirm("bob", "choice")
        self.clock.confirm("alice", "old-choice")
        self.assertEqual(self.balances()["alice"], 178_000)
        self.clock.confirm("alice", "choice")
        self.time.advance(4)
        self.clock.confirm("alice", "choice")
        self.clock.update(native_state())
        self.clock.confirm("alice", "choice")
        self.assertEqual(self.balances()["alice"], 176_000)

    def test_confirmation_budget_is_finite_per_player_and_turn(self):
        for index in range(60):
            prompt = "ack-" + str(index)
            self.clock.update(native_state(prompt=prompt))
            self.time.advance(3)
            self.clock.confirm("alice", prompt)
            self.clock.stop()
        self.assertEqual(self.balances()["alice"], 180_000)
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"],
                         {"alice": 0, "bob": 180_000})
        self.clock.update(native_state(prompt="no-grace"))
        self.time.advance(3)
        self.clock.confirm("alice", "no-grace")
        self.assertEqual(self.balances()["alice"], 177_000)
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"]["alice"], 0)
        self.clock.update(native_state("bob", turn=2, prompt="new-turn"))
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"],
                         {"alice": 180_000, "bob": 180_000})

    def test_insufficient_grace_is_not_consumed_partially(self):
        saved = self.clock.checkpoint()
        saved["confirmation_remaining_ms"]["alice"] = 1500
        clock = self.make_clock(saved=saved)
        clock.update(native_state(turn=0))
        self.time.advance(2)
        clock.confirm("alice", "choice")
        self.assertEqual(self.balances(clock)["alice"], 178_000)
        self.assertEqual(clock.checkpoint()["confirmation_remaining_ms"]["alice"], 1500)

    def test_time_confirm_cannot_revive_timeout(self):
        saved = self.clock.checkpoint()
        saved["remaining_ms"]["alice"] = 2000
        clock = self.make_clock(saved=saved)
        clock.update(native_state(turn=0))
        self.time.advance(2)
        self.assertEqual(clock.confirm("alice", "choice"), "alice")
        self.assertEqual(clock.stop(increase=True), "alice")
        self.assertEqual(self.balances(clock)["alice"], 0)

    def test_qualifying_response_adds_one_second_with_cap(self):
        self.clock.update(native_state())
        self.time.advance(2.125)
        self.clock.stop(increase=True)
        self.assertEqual(self.balances()["alice"], 178_875)
        self.assertEqual(self.clock.checkpoint()["increase_remaining"]["alice"], 179)
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"]["alice"], 181_000)
        self.clock.update(native_state(prompt="near-full"))
        self.clock.confirm("alice", "near-full")
        self.time.advance(0.125)
        self.clock.stop(increase=True)
        self.assertEqual(self.balances()["alice"], 179_750)
        self.clock.update(native_state("bob", prompt="bob"))
        self.time.advance(0.125)
        self.clock.stop(increase=True)
        self.assertEqual(self.balances()["bob"], 180_000)

    def test_full_balance_or_duplicate_stop_cannot_consume_increase(self):
        self.clock.update(native_state())
        self.clock.stop(increase=True)
        self.clock.stop(increase=True)
        self.assertEqual(self.clock.checkpoint()["increase_remaining"]["alice"], 180)
        self.clock.update(native_state(prompt="later"))
        self.time.advance(2)
        self.clock.stop(increase=True)
        self.clock.stop(increase=True)
        self.assertEqual(self.balances()["alice"], 179_000)
        self.assertEqual(self.clock.checkpoint()["increase_remaining"]["alice"], 179)

    def test_increase_budget_is_finite_and_new_turn_replenishes_both(self):
        for index in range(180):
            self.clock.update(native_state(prompt="response-" + str(index)))
            self.time.advance(1)
            self.clock.stop(increase=True)
        self.assertEqual(self.balances()["alice"], 180_000)
        self.assertEqual(self.clock.checkpoint()["increase_remaining"]["alice"], 0)
        self.assertEqual(self.clock.checkpoint()["confirmation_remaining_ms"]["alice"], 360_000)
        restored = self.make_clock(saved=self.clock.checkpoint())
        self.assertEqual(restored.checkpoint()["confirmation_remaining_ms"]["alice"], 360_000)
        self.clock.update(native_state(prompt="no-increase"))
        self.time.advance(2)
        self.clock.stop(increase=True)
        self.assertEqual(self.balances()["alice"], 178_000)
        self.clock.update(native_state("bob", turn=2))
        self.assertEqual(self.clock.checkpoint()["increase_remaining"],
                         {"alice": 180, "bob": 180})

    def test_confirmation_and_increase_budgets_survive_restart(self):
        self.clock.update(native_state())
        self.time.advance(2)
        self.clock.confirm("alice", "choice")
        self.time.advance(3)
        self.clock.stop(increase=True)
        self.clock.update(native_state(prompt="pending"))
        saved = self.clock.checkpoint()
        restarted = FakeTime(mono=2, wall=self.time.wall() + 3)
        clock = self.make_clock(saved=json.loads(json.dumps(saved)), timer=restarted)
        self.assertEqual(clock.checkpoint()["confirmation_remaining_ms"]["alice"], 179_000)
        self.assertEqual(clock.checkpoint()["increase_remaining"]["alice"], 179)
        self.assertEqual(self.balances(clock)["alice"], 175_000)
        clock.confirm("alice", "pending")
        self.assertEqual(self.balances(clock)["alice"], 178_000)
        self.assertEqual(clock.checkpoint()["confirmation_remaining_ms"]["alice"], 176_000)
        again = self.make_clock(saved=clock.checkpoint(), timer=restarted)
        restarted.advance(2)
        again.confirm("alice", "pending")
        self.assertEqual(self.balances(again)["alice"], 176_000)

    def test_native_response_increase_action_rules(self):
        for kind, action_kind, expected in (
                (10, "attack", True), (10, "activate", True),
                (10, "phase", False), (10, "end", False),
                (11, "summon", True), (11, "special", True), (11, "position", True),
                (11, "set", True), (11, "set_spell", True), (11, "activate", True),
                (11, "phase", False), (11, "end", False), (11, "shuffle", False),
                (16, "activate", True), (16, "pass", False), (16, "cancel", False),
                (1, "activate", False), (26, "select", False),
                (12, "yes", True), (15, "select", True), (18, "place", True)):
            with self.subTest(kind=kind, action=action_kind):
                prompt = {"kind": kind, "actions": [{"id": "picked", "kind": action_kind}]}
                self.assertEqual(can_increase_time(prompt, ["picked"]), expected)
        self.assertFalse(can_increase_time(None, []))
        self.assertFalse(can_increase_time({}, []))
        self.assertFalse(can_increase_time({"kind": 10, "actions": []}, ["stale"]))


if __name__ == "__main__":
    unittest.main()
