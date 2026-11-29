"""Compact state tokens bind a complete private view, excluding only its clock."""
import copy
import gzip
import json
import unittest

from services.game.duel_transport import DuelStateCache, compact_state, parse_compact_query, viewer_state_token
from services.game.validation import ApiError


class DuelTransportTests(unittest.TestCase):
    def setUp(self):
        self.state = {"id": "room", "revision": 4, "status": "playing",
                      "players": [{"id": "alice", "name": "Alice", "hand": [1]}],
                      "settings": {"theme": "light"}, "events": [{"id": 1}],
                      "clock": {"version": 3, "remaining_ms": {"alice": 1000}, "sampled_at": 10}}

    def test_clock_samples_do_not_invalidate_a_view_and_full_does_not_mutate_it(self):
        token = viewer_state_token("alice", self.state)
        updated = copy.deepcopy(self.state)
        updated["clock"].update(version=4, sampled_at=20, remaining_ms={"alice": 900})
        self.assertEqual(token, viewer_state_token("alice", updated))
        full = compact_state(updated, "alice")
        self.assertEqual(full["transport"], {"version": 1, "kind": "full", "state_token": token})
        self.assertNotIn("transport", updated)
        self.assertEqual(token, viewer_state_token("alice", full))

    def test_tokens_include_the_viewer_revision_and_every_nonclock_field(self):
        token = viewer_state_token("alice", self.state)
        self.assertNotEqual(token, viewer_state_token("bob", self.state))
        variants = []
        for key, value in (("revision", 5), ("status", "finished"), ("settings", {"theme": "classic"}),
                           ("players", [{"id": "alice", "name": "Changed", "hand": [2]}]),
                           ("events", [{"id": 2}]), ("ai_note", "new viewer-only note")):
            changed = copy.deepcopy(self.state)
            changed[key] = value
            variants.append(changed)
        for variant in variants:
            self.assertNotEqual(token, viewer_state_token("alice", variant))

    def test_only_a_matching_live_baseline_receives_an_unchanged_envelope(self):
        token = viewer_state_token("alice", self.state)
        result = compact_state(self.state, "alice", since=4, state_token=token)
        self.assertEqual(set(result), {"id", "revision", "clock", "transport"})
        self.assertEqual(result["transport"], {"version": 1, "kind": "unchanged",
                         "base_revision": 4, "state_token": token})
        for uid, since, supplied in (("alice", 3, token), ("alice", 4, "0" * 64),
                                     ("bob", 4, token), ("alice", 4, None)):
            self.assertEqual(compact_state(self.state, uid, since=since,
                             state_token=supplied)["transport"]["kind"], "full")

    def test_terminal_states_are_full_even_with_a_matching_token(self):
        for status in ("finished", "ended", "complete", "error"):
            state = {**self.state, "status": status}
            token = viewer_state_token("alice", state)
            self.assertEqual(compact_state(state, "alice", since=4,
                             state_token=token)["transport"]["kind"], "full")

    def test_opt_in_query_is_strict_and_legacy_queries_are_unchanged(self):
        self.assertEqual(parse_compact_query({"since": ["4"]}), (False, None))
        self.assertEqual(parse_compact_query({"compact": ["1"]}), (True, None))
        token = "a" * 64
        self.assertEqual(parse_compact_query({"compact": ["1"], "since": ["4"],
                         "state_token": [token]}), (True, token))
        for query in ({"compact": ["0"]}, {"compact": [""]}, {"compact": ["1", "1"]},
                      {"state_token": [token]}, {"compact": ["1"], "state_token": [token]},
                      {"compact": ["1"], "since": ["4"], "state_token": ["A" * 64]},
                      {"compact": ["1"], "since": ["4"], "state_token": [""]},
                      {"compact": ["1"], "since": ["4", "4"]}, {"delta": ["1"]},
                      {"compact": ["1"], "delta": ["0"]}, {"compact": ["1"], "delta": ["1", "1"]}):
            with self.subTest(query=query), self.assertRaises(ApiError):
                parse_compact_query(query)
        self.assertEqual(parse_compact_query({"compact": ["1"], "delta": ["1"]}), (True, None))


class DuelStateCacheTests(unittest.TestCase):
    def setUp(self):
        DuelTransportTests.setUp(self)
        self.state["log"] = [f"步骤 {index}：卡片 {index * 7919} 发动效果，选择目标并结算。" for index in range(500)]
        self.cache = DuelStateCache()

    def remember(self, state=None, uid="alice"):
        return self.cache.response(state or self.state, uid, delta=True)["transport"]["state_token"]

    def changed(self, state, token, uid="alice", since=4):
        return self.cache.response(state, uid, delta=True, since=since, state_token=token)

    def test_changed_view_sends_only_appended_logs_and_nested_changes(self):
        token = self.remember()
        changed = copy.deepcopy(self.state)
        changed["revision"] = 5
        changed["log"].append("新的通常召唤")
        changed["players"][0]["hand"][0] = 9
        changed["players"][0]["lp"] = 7000
        del changed["settings"]["theme"]
        changed["events"] = []
        result = self.changed(changed, token)
        self.assertEqual(result["transport"]["kind"], "delta")
        self.assertEqual(result["transport"]["base_token"], token)
        self.assertIn(["append", ["log"], ["新的通常召唤"]], result["changes"])
        self.assertIn(["set", ["players", 0, "hand", 0], 9], result["changes"])
        self.assertIn(["set", ["players", 0, "lp"], 7000], result["changes"])
        self.assertIn(["delete", ["settings", "theme"]], result["changes"])
        full_bytes = json.dumps(compact_state(changed, "alice"), ensure_ascii=False).encode()
        delta_bytes = json.dumps(result, ensure_ascii=False).encode()
        self.assertLess(len(delta_bytes), len(full_bytes) / 20)
        self.assertLess(len(gzip.compress(delta_bytes)), len(gzip.compress(full_bytes)) / 5)

    def test_recent_log_windows_send_the_dropped_count_and_new_tail(self):
        token = self.remember()
        changed = {**self.state, "revision": 5, "log": [*self.state["log"][2:], "step 501", "step 502"]}
        result = self.changed(changed, token)
        self.assertEqual(result["transport"]["kind"], "delta")
        self.assertEqual(result["changes"], [["shift", ["log"], 2, ["step 501", "step 502"]]])

    def test_delta_is_opt_in_and_baselines_are_viewer_room_revision_and_token_scoped(self):
        token = self.remember()
        changed = {**self.state, "revision": 5}
        self.assertEqual(self.cache.response(changed, "alice", since=4, state_token=token)["transport"]["kind"], "full")
        for uid, since, supplied, room in (("bob", 4, token, "room"), ("alice", 3, token, "room"),
                                          ("alice", 4, "0" * 64, "room"), ("alice", 4, token, "other")):
            result = self.changed({**changed, "id": room}, supplied, uid, since)
            self.assertEqual(result["transport"]["kind"], "full")

    def test_same_revision_viewer_changes_can_be_delta_and_terminal_views_are_complete(self):
        token = self.remember()
        changed = {**self.state, "settings": {"theme": "classic"}}
        result = self.changed(changed, token)
        self.assertEqual(result["transport"]["kind"], "delta")
        self.assertNotEqual(result["transport"]["state_token"], token)
        terminal = self.changed({**changed, "status": "finished"}, result["transport"]["state_token"])
        self.assertEqual(terminal["transport"]["kind"], "full")
        self.assertEqual(len(self.cache.entries), 0)

    def test_cached_snapshots_survive_mutation_and_a_new_delta_establishes_its_next_baseline(self):
        token = self.remember()
        self.state["players"][0]["name"] = "Updated"
        result = self.changed({**self.state, "revision": 5}, token)
        self.assertIn(["set", ["players", 0, "name"], "Updated"], result["changes"])
        token = result["transport"]["state_token"]
        next_state = {**self.state, "revision": 6, "log": [*self.state["log"], "next"]}
        result = self.changed(next_state, token, since=5)
        self.assertEqual(result["transport"]["kind"], "delta")
        self.assertEqual(result["changes"], [["append", ["log"], ["next"]]])

    def test_cache_expiry_eviction_and_oversized_views_fall_back_to_full(self):
        clock = [0]
        for options in ({"max_entries": 1}, {"max_bytes": 50000}, {"max_state_bytes": 1}, {"ttl_seconds": 1}):
            with self.subTest(options=options):
                self.cache = DuelStateCache(now=lambda: clock[0], **options)
                token = self.remember()
                self.remember({**self.state, "id": "other"})
                clock[0] += 2
                result = self.changed({**self.state, "revision": 5}, token)
                self.assertEqual(result["transport"]["kind"], "full")
                self.assertLessEqual(self.cache.bytes, self.cache.max_bytes)
                self.assertLessEqual(len(self.cache.entries), self.cache.max_entries)
                self.assertEqual(self.cache.bytes, sum(len(entry[0]) for entry in self.cache.entries.values()))

    def test_booleans_and_numbers_are_distinct_and_unsupported_paths_fall_back(self):
        self.state["settings"]["enabled"] = True
        token = self.remember()
        changed = copy.deepcopy(self.state)
        changed["revision"] += 1
        changed["settings"]["enabled"] = 1
        self.assertIn(["set", ["settings", "enabled"], 1], self.changed(changed, token)["changes"])
        changed["settings"]["__proto__"] = {"polluted": True}
        self.assertEqual(self.changed(changed, token)["transport"]["kind"], "full")

    def test_native_numeric_object_keys_follow_the_json_wire_shape(self):
        self.state["settings"]["counters"] = {1: 2}
        token = self.remember()
        changed = copy.deepcopy(self.state)
        changed["revision"] += 1
        changed["settings"]["counters"][1] = 3
        result = self.changed(changed, token)
        self.assertEqual(result["changes"], [["set", ["settings", "counters", "1"], 3]])


if __name__ == "__main__":
    unittest.main()
