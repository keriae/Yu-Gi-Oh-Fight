"""Reproducible transport CPU/allocation measurements; no running server is used.

Run from the repository root with ``python -m tools.web.benchmark_duel_transport``.
Optional --baseline and --rooms-baseline accept saved pre-change source files.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import importlib.util
import json
from pathlib import Path
import statistics
import tempfile
import timeit
import tracemalloc

from services.game import duel_transport, rooms


def movement_event(index):
    return {"id": index, "kind": "move", "card": {"code": index * 7919, "name": "卡片" + str(index)},
            "from": {"player": 0, "location": 2, "sequence": index % 5},
            "to": {"player": 0, "location": 4, "sequence": index % 7}}


def movement_log(index):
    return f"步骤 {index}：卡片 {index * 7919} 发动效果，选择目标并结算。"


def representative_state(*, long_game=False):
    cards = 15 if long_game else 5
    events = 150 if long_game else 5
    return {"id": "benchmark-room", "revision": 4, "status": "playing", "mode": "match",
            "players": [{"id": uid, "name": uid, "zones": {"hand": [
                {"code": 123 + index if player == 0 else 0, "name": "卡片" + str(index),
                 "desc": "公开卡片效果描述。" * (30 if long_game else 2), "atk": 3000, "def": 2500,
                 "counters": {"1": 2}} for index in range(cards)], "grave": []}}
                for player, uid in enumerate(("alice", "bob"))],
            "events": [movement_event(index) for index in range(events)],
            "log": [movement_log(index) for index in range(events)],
            "prompt": {"id": "choice", "player": "bob", "controller": "bob", "actions": [{"id": "summon"}]},
            "clock": {"version": 3, "remaining_ms": {"alice": 1000, "bob": 1000}, "sampled_at": 10}}


def next_state(state):
    changed = copy.deepcopy(state)
    changed["revision"] += 1
    changed["players"][0]["zones"]["hand"][0]["atk"] += 100
    changed["log"] = [*changed["log"][1:], "下一次动作"]
    changed["events"] = [*changed["events"][1:], {"id": 999, "kind": "move", "card": {"code": 999}}]
    return changed


def source_module(path, name):
    spec = importlib.util.spec_from_file_location("services.game._benchmark_" + name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def measure(operation, iterations):
    operation()
    samples = timeit.repeat(operation, number=iterations, repeat=5)
    tracemalloc.start()
    operation()
    _, peak = tracemalloc.get_traced_memory()
    tracemalloc.stop()
    return {"median_ms": round(statistics.median(samples) * 1000 / iterations, 6), "peak_allocated_bytes": peak}


def transport_measurements(module, state, iterations):
    cache = module.DuelStateCache()
    token = cache.response(state, "alice", delta=True)["transport"]["state_token"]
    changed = next_state(state)
    cache.response(changed, "alice", since=state["revision"], state_token=token, delta=True)
    result = {name: measure(operation, iterations) for name, operation in {
        "token": lambda: module.viewer_state_token("alice", state),
        "unchanged": lambda: cache.response(state, "alice", since=state["revision"], state_token=token, delta=True),
        "delta_repeat": lambda: cache.response(changed, "alice", since=state["revision"], state_token=token, delta=True),
    }.items()}
    live = copy.deepcopy(state)
    live_cache = module.DuelStateCache()
    live_token = live_cache.response(live, "alice", delta=True)["transport"]["state_token"]

    def fresh_delta():
        nonlocal live_token
        previous_revision = live["revision"]
        live["revision"] += 1
        live["players"][0]["zones"]["hand"][0]["atk"] += 100
        live["log"] = [*live["log"][1:], movement_log(live["revision"] + 10000)]
        live["events"] = [*live["events"][1:], movement_event(live["revision"] + 10000)]
        response = live_cache.response(live, "alice", since=previous_revision, state_token=live_token, delta=True)
        if response["transport"]["kind"] != "delta":
            raise RuntimeError("The fresh-delta workload unexpectedly fell back to a full state")
        live_token = response["transport"]["state_token"]

    result["delta_fresh"] = measure(fresh_delta, iterations)
    return result


def room_measurements(module, iterations):
    # The actual Application/RoomLifecycle runs on an isolated temporary SQLite
    # database and a deterministic engine double; no player data is read.
    from services.game.application import Application
    from services.game.config import DEFAULTS
    from tests.web.python.helpers import FakeCatalog, FakeEngine

    with tempfile.TemporaryDirectory() as folder:
        config = {**copy.deepcopy(DEFAULTS), "data_dir": folder, "client_dir": folder,
                  "appearance_dir": folder, "database": {"driver": "sqlite"}, "ai_autoplay": False}
        app = Application(config, catalog=FakeCatalog(), engine=FakeEngine())
        try:
            players = []
            for name in ("alice", "bob"):
                user = app.storage.create_user(name, "temporary-benchmark-password")
                app.seed_user(user["id"])
                players.append({"id": user["id"], "name": name, "deck": app.catalog.deck("starter")})
            duel = app.create_duel(players, "match")
            value = representative_state(long_game=True)
            value["id"] = duel
            for player, owner in zip(value["players"], players):
                player["id"] = owner["id"]
            value["prompt"].update(player=players[1]["id"], controller=players[1]["id"])
            app.engine.states[duel] = value
            uid = players[0]["id"]
            app.state(duel, uid)
            operations = {"state": lambda: module.RoomLifecycle.state(app, duel, uid),
                          "wait_zero": lambda: module.RoomLifecycle.wait_state(app, duel, uid, 0, 0)}
            return {name: measure(operation, iterations) for name, operation in operations.items()}
        finally:
            app.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--rooms-baseline", type=Path)
    parser.add_argument("--iterations", type=int, default=200)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.iterations < 1:
        parser.error("--iterations must be positive")
    modules = {"after": duel_transport}
    if args.baseline:
        modules = {"before": source_module(args.baseline, "transport_before"), **modules}
    result = {"iterations": args.iterations, "transport": {}}
    for name, long_game in (("opening", False), ("long_game", True)):
        state = representative_state(long_game=long_game)
        result["transport"][name] = {"state_bytes": len(json.dumps(state, ensure_ascii=False).encode()),
                                    **{label: transport_measurements(module, state, args.iterations) for label, module in modules.items()}}
    result["rooms"] = {"after": room_measurements(rooms, args.iterations)}
    if args.rooms_baseline:
        result["rooms"]["before"] = room_measurements(source_module(args.rooms_baseline, "rooms_before"), args.iterations)
    if args.baseline:
        result["baseline_sha256"] = hashlib.sha256(args.baseline.read_bytes()).hexdigest()
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(text + "\n", encoding="utf-8")
    print(text)


if __name__ == "__main__":
    main()
