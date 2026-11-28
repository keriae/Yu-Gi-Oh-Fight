"""Real HTTP retention checks use temporary accounts and deterministic replays."""
from concurrent.futures import ThreadPoolExecutor
import copy
import json
import threading
import unittest

from .helpers import Client
from . import test_server as servers


class ReplayRetentionHTTPTests(unittest.TestCase):
    setUp = servers.ServerTests.setUp
    tearDown = servers.ServerTests.tearDown
    register = servers.ServerTests.register

    def save_replay(self, index, user=None):
        user = user or self.user_a
        did = f"retention-{index:02d}"
        record = {
            "id": did, "name": f"Game {index}", "mode": "match",
            "status": "finished", "winner": user["id"], "turn": index,
            "players": [{"id": user["id"], "name": user["username"], "lp": 8000}],
            "frames": [{"revision": 1, "status": "finished", "prompt": None}],
            "log": [f"Finished game {index}"],
        }
        self.app.storage.record_duel(did, user["id"], record)
        return record

    def directory(self, client=None):
        status, body, _ = (client or self.a).request("/api/replays")
        self.assertEqual(status, 200, body)
        self.assertEqual(body["retention"]["recent_limit"], 10)
        self.assertEqual(body["retention"]["pinned_limit"], 10)
        self.assertEqual(body["retention"]["pinned_count"], sum(item["pinned"] for item in body["items"]))
        for item in body["items"]:
            self.assertIs(type(item["pinned"]), bool)
            self.assertIs(type(item["recent"]), bool)
            self.assertIsInstance(item["recorded_at"], (int, float))
            self.assertNotIn("frames", item)
        return body

    def pin(self, did, pinned=True, client=None):
        return (client or self.a).request("/api/replays/" + did, "PUT", {"pinned": pinned})

    def test_automatic_pruning_preserves_every_permanent_result_and_settlement(self):
        records = []
        outcomes = [{"user_id": self.user_a["id"], "result": "win", "mode": "match"}]
        for index in range(25):
            record = self.save_replay(index)
            records.append(record)
            self.assertTrue(self.app.storage.settle_duel(record["id"], outcomes))
        body = self.directory()
        self.assertEqual([item["id"] for item in body["items"]], [record["id"] for record in reversed(records[-10:])])
        self.assertTrue(all(item["recent"] and not item["pinned"] for item in body["items"]))
        for record in records[:-10]:
            self.assertEqual(self.a.request("/api/replays/" + record["id"])[0], 404)
        before = self.a.request("/api/player")[1]["stats"]
        self.assertEqual((before["duels"], before["wins"], before["by_mode"]["match"]["duels"]), (25, 25, 25))
        with self.app.storage.connection() as db:
            permanent = db.execute("SELECT duel_id,data FROM settled_duels").fetchall()
        self.assertEqual({row["duel_id"] for row in permanent}, {record["id"] for record in records})
        for row in permanent:
            self.assertEqual(json.loads(row["data"]), [{"user_id": self.user_a["id"], "result": "win", "mode": "match"}])
        self.assertFalse(self.app.storage.settle_duel(records[0]["id"], outcomes))
        status, deleted, _ = self.a.request("/api/replays/" + records[-1]["id"], "DELETE", {})
        self.assertEqual((status, deleted), (200, {"deleted": True}))
        self.assertEqual(self.a.request("/api/player")[1]["stats"], before)
        self.assertEqual(len(self.directory()["items"]), 9)

    def test_pins_add_ten_old_replays_without_displacing_recent_ten(self):
        old = []
        for index in range(10):
            record = self.save_replay(index)
            old.append(record)
            status, pinned, _ = self.pin(record["id"])
            self.assertEqual(status, 200, pinned)
            self.assertTrue(pinned["pinned"])
        recent = [self.save_replay(index) for index in range(10, 20)]
        body = self.directory()
        self.assertEqual(len(body["items"]), 20)
        self.assertEqual(body["retention"]["pinned_count"], 10)
        self.assertEqual({item["id"] for item in body["items"] if item["recent"]}, {record["id"] for record in recent})
        self.assertEqual({item["id"] for item in body["items"] if item["pinned"]}, {record["id"] for record in old})
        self.assertEqual(self.pin(recent[-1]["id"])[0], 409)
        self.assertEqual(self.pin(old[0]["id"])[0], 200, "pinning an existing pin remains idempotent at capacity")
        status, removed, _ = self.pin(old[0]["id"], False)
        self.assertEqual((status, removed), (200, {"id": old[0]["id"], "pinned": False, "deleted": True}))
        self.assertEqual(self.a.request("/api/replays/" + old[0]["id"])[0], 404)
        self.assertEqual(self.directory()["retention"]["pinned_count"], 9)
        self.assertEqual(self.pin(recent[-1]["id"])[0], 200)
        status, kept, _ = self.pin(recent[-1]["id"], False)
        self.assertEqual(status, 200, kept)
        self.assertFalse(kept["pinned"])
        self.assertTrue(kept["recent"])
        self.assertNotIn("deleted", kept)
        self.assertEqual(self.a.request("/api/replays/" + recent[-1]["id"])[0], 200)
        # Releasing an old pin cannot remove any of the latest ten games.
        self.assertEqual({item["id"] for item in self.directory()["items"] if item["recent"]}, {record["id"] for record in recent})
        self.assertEqual(self.a.request("/api/replays/" + old[1]["id"], "DELETE", {})[0], 200)
        self.assertEqual(self.directory()["retention"]["pinned_count"], 8)
        self.assertEqual(self.a.request("/api/replays/" + old[1]["id"])[0], 404)

    def test_concurrent_requests_cannot_claim_the_same_last_pin_slot(self):
        for index in range(9):
            self.assertEqual(self.pin(self.save_replay(index)["id"])[0], 200)
        candidates = [self.save_replay(index)["id"] for index in (9, 10)]
        clients = [Client(self.base), Client(self.base)]
        for client in clients:
            status, result, _ = client.request("/api/auth/login", "POST", {"username": "alice", "password": "password123"})
            self.assertEqual(status, 200, result)
        barrier = threading.Barrier(2)

        def reserve(index):
            barrier.wait(timeout=5)
            return self.pin(candidates[index], client=clients[index])

        with ThreadPoolExecutor(max_workers=2) as executor:
            results = list(executor.map(reserve, (0, 1)))
        self.assertEqual(sorted(result[0] for result in results), [200, 409], results)
        body = self.directory()
        self.assertEqual(body["retention"]["pinned_count"], 10)
        self.assertEqual(sum(item["pinned"] for item in body["items"] if item["id"] in candidates), 1)

    def test_each_account_has_an_independent_pin_and_recent_limit(self):
        for user, client in ((self.user_a, self.a), (self.user_b, self.b)):
            for index in range(10):
                record = self.save_replay(index, user)
                status, pinned, _ = self.pin(record["id"], client=client)
                self.assertEqual(status, 200, pinned)
                self.assertEqual(pinned["winner"], user["id"])
            recent = [self.save_replay(index, user) for index in range(10, 20)]
            self.assertEqual(self.pin(recent[-1]["id"], client=client)[0], 409)
        for user, client in ((self.user_a, self.a), (self.user_b, self.b)):
            body = self.directory(client)
            self.assertEqual(len(body["items"]), 20)
            self.assertEqual(body["retention"]["pinned_count"], 10)
            self.assertEqual(sum(item["recent"] for item in body["items"]), 10)
            self.assertTrue(all(item["winner"] == user["id"] for item in body["items"]))

    def test_updates_validate_types_and_are_private_to_the_owner(self):
        record = self.save_replay(0)
        did = record["id"]
        route = "/api/replays/" + did
        anonymous = Client(self.base)
        self.assertEqual(anonymous.request("/api/replays")[0], 401)
        for client, expected in ((self.b, 404), (anonymous, 401)):
            for method, data in (("GET", None), ("PUT", {"pinned": True}), ("DELETE", {})):
                with self.subTest(client=expected, method=method):
                    self.assertEqual(client.request(route, method, data)[0], expected)
        self.assertEqual(self.directory(self.b)["items"], [])
        self.assertEqual(self.a.request("/api/replays/unknown", "PUT", {"pinned": True})[0], 404)
        before = self.directory()
        bad_bodies = [{}, {"unknown": True}, {"name": "Renamed", "sk": "private"}]
        bad_bodies += [{"pinned": value} for value in (0, 1, "true", None, [], {})]
        bad_bodies += [{"name": value} for value in ("", "   ", "x" * 81, 5, True, [], {}, None, "bad\x00name")]
        for body in bad_bodies:
            with self.subTest(body=body):
                self.assertEqual(self.a.request(route, "PUT", body)[0], 400)
                self.assertEqual(self.directory(), before)
        self.assertEqual(self.a.request(route, "PUT")[0], 400)
        status, changed, _ = self.a.request(route, "PUT", {"name": "  青眼胜局  ", "pinned": True})
        self.assertEqual(status, 200, changed)
        self.assertEqual(changed["name"], "青眼胜局")
        self.assertTrue(changed["pinned"])
        self.assertTrue(changed["recent"])
        self.assertEqual(changed["recorded_at"], before["items"][0]["recorded_at"])
        self.assertEqual(changed["frames"], record["frames"])

    def test_quota_failure_does_not_partially_rename_the_replay(self):
        for index in range(10):
            self.assertEqual(self.pin(self.save_replay(index)["id"])[0], 200)
        record = self.save_replay(10)
        route = "/api/replays/" + record["id"]
        before = self.a.request(route)[1]
        status, result, _ = self.a.request(route, "PUT", {"name": "Should not change", "pinned": True})
        self.assertEqual(status, 409, result)
        self.assertEqual(self.a.request(route)[1], before)
        self.assertEqual(self.directory()["retention"]["pinned_count"], 10)

    def test_rename_and_room_retry_preserve_order_and_cannot_resurrect_removed_replay(self):
        records = [self.save_replay(index) for index in range(10)]
        first = records[0]
        route = "/api/replays/" + first["id"]
        before = self.a.request(route)[1]
        status, renamed, _ = self.a.request(route, "PUT", {"name": "Favourite opening"})
        self.assertEqual(status, 200, renamed)
        retry = copy.deepcopy(first)
        retry["frames"].append({"revision": 2, "status": "finished", "prompt": None})
        self.app.storage.record_duel(first["id"], self.user_a["id"], retry)
        after = self.a.request(route)[1]
        self.assertEqual(after["recorded_at"], before["recorded_at"])
        self.assertEqual(after["name"], "Favourite opening")
        self.assertTrue(after["recent"])
        self.assertEqual(self.directory()["items"][-1]["id"], first["id"])
        self.save_replay(10)
        self.assertEqual(self.a.request(route)[0], 404)
        self.app.storage.record_duel(first["id"], self.user_a["id"], retry)
        self.assertEqual(self.a.request(route)[0], 404)
        self.assertEqual(len(self.directory()["items"]), 10)
        newest = "/api/replays/retention-10"
        self.assertEqual(self.a.request(newest, "DELETE", {})[0], 200)
        self.save_replay(10)
        self.assertEqual(self.a.request(newest)[0], 404)
        self.assertEqual(len(self.directory()["items"]), 9)


if __name__ == "__main__":
    unittest.main()
