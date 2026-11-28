"""Opt-in compact transport for an already authorized, viewer-filtered state."""
from __future__ import annotations

import hashlib
import hmac
import json
import re
from collections import OrderedDict
import threading
import time

from .validation import ApiError

_TOKEN_ENCODER = json.JSONEncoder(ensure_ascii=False, sort_keys=True, separators=(",", ":"))
_WIRE_ENCODER = json.JSONEncoder(ensure_ascii=False, separators=(",", ":"))
_FULL_TRANSPORT_OVERHEAD = len(b',"transport":') + len(_WIRE_ENCODER.encode(
    {"version": 1, "kind": "full", "state_token": "0" * 64}).encode("utf-8"))


def parse_compact_query(query):
    if "compact" not in query and "state_token" not in query and "delta" not in query:
        return False, None
    if query.get("compact") != ["1"]:
        raise ApiError("compact 仅支持单个值 1")
    if "delta" in query and query["delta"] != ["1"]:
        raise ApiError("delta 仅支持单个值 1，并提供 compact=1")
    for key in ("since", "wait", "since_clock_version", "state_token"):
        if key in query and len(query[key]) != 1:
            raise ApiError(f"{key} 仅支持单个值")
    token = query.get("state_token", [None])[0]
    if token is not None:
        if "since" not in query or not re.fullmatch(r"[a-f0-9]{64}", token):
            raise ApiError("state_token 需为 64 位小写十六进制，并提供 since")
    return True, token


def viewer_state_token(uid, state):
    # Clock samples naturally tick between requests. Everything else matters,
    # including private hand projections, prompt IDs and viewer preferences.
    payload = {"viewer": uid, "state": {key: value for key, value in state.items()
                                        if key not in ("clock", "transport")}}
    encoded = _TOKEN_ENCODER.encode(payload).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def compact_state(state, uid, *, since=None, state_token=None):
    token = viewer_state_token(uid, state)
    if (state.get("status") == "playing" and since == state.get("revision")
            and state_token is not None and hmac.compare_digest(token, state_token)):
        return {"id": state["id"], "revision": state["revision"], "clock": state.get("clock"),
                "transport": {"version": 1, "kind": "unchanged", "base_revision": since,
                              "state_token": token}}
    return {**state, "transport": {"version": 1, "kind": "full", "state_token": token}}


def _encoded(value):
    return _WIRE_ENCODER.encode(value).encode("utf-8")


def _same_value(first, second):
    # JSON distinguishes booleans from numbers, unlike Python equality.
    if first is second and not isinstance(first, (dict, list, float)):
        return True
    if type(first) is not type(second):
        return False
    if isinstance(first, dict):
        if len(first) != len(second):
            return False
        for key, value in first.items():
            if key not in second or not _same_value(value, second[key]):
                return False
        return True
    if isinstance(first, list):
        if len(first) != len(second):
            return False
        for index, value in enumerate(first):
            if not _same_value(value, second[index]):
                return False
        return True
    return first == second


def _full_payload_size(serialized, decoded, state):
    """Reuse a serialized board while accounting for a fresh clock sample."""
    size = len(serialized) + _FULL_TRANSPORT_OVERHEAD
    old_clock, new_clock = "clock" in decoded, "clock" in state
    if old_clock:
        size -= len(_encoded(decoded["clock"]))
    if new_clock:
        size += len(_encoded(state["clock"]))
    if old_clock != new_clock:
        size += len(b',"clock":') if new_clock else -len(b',"clock":')
    return size


def _state_changes(previous, current):
    changes = []

    def visit(old, new, path):
        if len(path) > 16 or any(key in ("__proto__", "prototype", "constructor") for key in path if isinstance(key, str)):
            raise ValueError("unsupported patch path")
        if _same_value(old, new):
            return
        if isinstance(old, dict) and isinstance(new, dict):
            for key in old.keys() - new.keys():
                changes.append(["delete", [*path, key]])
            for key, value in new.items():
                if key in old:
                    visit(old[key], value, [*path, key])
                else:
                    changes.append(["set", [*path, key], value])
        elif isinstance(old, list) and isinstance(new, list):
            if len(new) > len(old) and _same_value(old, new[:len(old)]):
                changes.append(["append", path, new[len(old):]])
            else:
                # Logs/events retain a recent window. Send its new tail even
                # when dropping the oldest entries keeps the array length fixed.
                overlap = None
                if path and path[-1] in ("log", "events") and new and len(old) <= 512:
                    for dropped in range(1, len(old)):
                        kept = len(old) - dropped
                        if (kept <= len(new) and _same_value(old[dropped], new[0])
                                and _same_value(old[dropped:], new[:kept])):
                            overlap = ["shift", path, dropped, new[kept:]]
                            break
                if overlap is not None:
                    changes.append(overlap)
                elif len(old) == len(new):
                    for index, (a, b) in enumerate(zip(old, new)):
                        visit(a, b, [*path, index])
                else:
                    changes.append(["set", path, new])
        else:
            changes.append(["set", path, new])
        if len(changes) > 512:
            raise ValueError("patch too large")

    before = {key: value for key, value in previous.items() if key not in ("id", "revision", "clock", "transport")}
    after = {key: value for key, value in current.items() if key not in ("id", "revision", "clock", "transport")}
    visit(before, after, [])
    if any(len(change[1]) > 16 or any(key in ("__proto__", "prototype", "constructor")
           for key in change[1] if isinstance(key, str)) for change in changes):
        raise ValueError("unsupported patch path")
    return changes


class DuelStateCache:
    """Bounded, short-lived private baselines; cache misses always send a full view."""

    def __init__(self, *, max_bytes=8 * 1024 * 1024, max_entries=128,
                 max_state_bytes=512 * 1024, ttl_seconds=120, now=time.monotonic):
        self.max_bytes, self.max_entries = max_bytes, max_entries
        self.max_state_bytes, self.ttl_seconds = max_state_bytes, ttl_seconds
        self.now = now
        self.entries = OrderedDict()
        self.bytes = 0
        self.lock = threading.Lock()

    def _drop(self, key):
        value, _ = self.entries.pop(key)
        self.bytes -= len(value)

    def _prune(self, now):
        for key, (_, expires) in list(self.entries.items()):
            if expires <= now:
                self._drop(key)

    def response(self, state, uid, *, since=None, state_token=None, delta=False):
        result = compact_state(state, uid, since=since, state_token=state_token)
        if not delta:
            return result
        token = result["transport"]["state_token"]
        with self.lock:
            now = self.now()
            self._prune(now)
            if state.get("status") != "playing":
                for key in list(self.entries):
                    if key[1] == state["id"]:
                        self._drop(key)
                return result
            key = (uid, state["id"], token)
            base = self.entries.get((uid, state["id"], state_token))
            cached = self.entries.get(key)
            serialized = None
            if result["transport"]["kind"] == "full" and base is not None:
                previous = json.loads(base[0])
                if previous["revision"] == since and state["revision"] >= since:
                    try:
                        serialized = cached[0] if cached is not None else _encoded(
                            {name: item for name, item in state.items() if name != "transport"})
                        # JSON object keys are strings, including native maps
                        # whose Python keys are numeric. Diff the actual wire view.
                        current = json.loads(serialized)
                        candidate = {"id": state["id"], "revision": state["revision"], "clock": state.get("clock"),
                                     "changes": _state_changes(previous, current),
                                     "transport": {"version": 1, "kind": "delta", "base_revision": since,
                                                   "base_token": state_token, "state_token": token}}
                        if len(_encoded(candidate)) + 64 < _full_payload_size(serialized, current, state):
                            result = candidate
                    except (ValueError, RecursionError):
                        pass
            # A clock sample does not change the token; retain its serialized
            # board instead of copying the complete state on every heartbeat.
            if key in self.entries:
                value = self.entries[key][0]
                self.entries[key] = (value, now + self.ttl_seconds)
                self.entries.move_to_end(key)
            else:
                value = serialized if serialized is not None else _encoded({name: item for name, item in state.items() if name != "transport"})
                if len(value) <= min(self.max_state_bytes, self.max_bytes) and self.max_entries > 0:
                    while self.entries and (self.bytes + len(value) > self.max_bytes or len(self.entries) >= self.max_entries):
                        self._drop(next(iter(self.entries)))
                    self.entries[key] = (value, now + self.ttl_seconds)
                    self.bytes += len(value)
            return result
