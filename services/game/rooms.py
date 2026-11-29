"""Room creation, persistence, native responses, AI workers, and presentation leases."""
from __future__ import annotations

import json
import re
import threading
import time

from .ai import default_decision, model_decision
from .duel import normalize_duel_settings
from .duel_clock import DEFAULT_MATCH_TIME_LIMIT, DuelClock, can_increase_time
from .duel_feedback import augment_duel_log
from .duel_transport import DuelStateCache, viewer_state_token
from .matchmaking import Matchmaker
from .replays import capture_replay, replay_frame, restore_replay_identity
from .validation import ApiError, strict_fields


class RoomLifecycle:
    """Native room state and durability used by the account application.

    The host application supplies storage, engine, catalogs, and user preferences.
    A single lock orders matchmaking, native responses, and replay settlement.
    """

    capture_replay = staticmethod(capture_replay)
    restore_replay_identity = staticmethod(restore_replay_identity)

    PRESENTATION_LEASE_SECONDS = 30.0

    PRESENTATION_CLIENT_LIMIT = 16
    MAINTENANCE_RETRY_SECONDS = 1.0

    ROOM_META_FIELDS = ("users", "ai_local", "ai_routes", "profiles", "appearances",
                        "academy_id", "puzzle_id", "settings", "identity_names", "owner_decks",
                        "replay", "presentation_sync", "ai_paused", "ai_paused_player", "ai_error", "ai_error_player", "autoplay",
                        "public_revision", "started_at", "duel_feedback", "match_clock", "clock_forfeit", "cpu_opponent",
                        "custom_room_id", "allow_spectators", "spectators", "resource_loading")

    def init_rooms(self):
        self.duel_lock = threading.RLock()
        self.duel_changed = threading.Condition(self.duel_lock)
        self.closing = threading.Event()
        self.maintenance_changed = threading.Event()
        self.duel_meta = {}
        self.matchmaker = Matchmaker(self.create_duel, self.config.get("match_timeout", 90))
        self.matchmaker.lock = self.duel_lock
        self.recovery_report = {"restored": 0, "interrupted": 0}
        self.restore_rooms()

    def persist_room(self, duel_id, pending=None):
        """A private engine journal is durable before any native input is sent."""
        meta = self.duel_meta[duel_id]
        if meta.get("_clock"):
            meta["match_clock"] = meta["_clock"].checkpoint()
        data = {"format": 1, "id": duel_id,
                "meta": {key: meta[key] for key in self.ROOM_META_FIELDS if key in meta},
                "engine": self.engine.export_duel(duel_id) if hasattr(self.engine, "export_duel") else None}
        if pending is not None:
            data["pending"] = pending
        else:
            history = meta.get("replay", {}).get(meta["users"][0], {})
            frames = history.get("frames", [])
            if frames and frames[-1].get("status") in ("finished", "ended", "complete", "error"):
                # This summary is written only from a native terminal state,
                # never from a player-imported or renamed replay.
                data["terminal"] = {key: frames[-1].get(key) for key in
                                    ("id", "status", "mode", "winner", "end_reason", "turn")}
        try:
            self.storage.save_active_duel(duel_id, data)
        except Exception:
            # Never acknowledge an action that cannot be recovered after a crash.
            raise ApiError("对战存储暂时不可用，操作尚未确认，请稍后重试", 503) from None

    def durable_command(self, duel_id, uid, command, prompt_id=None, action_ids=None):
        with self.duel_lock:
            meta = self.duel_meta[duel_id]
            # Computer self-surrender uses its native seat, while every Web
            # spectator remains a reader even when it knows the current prompt.
            if uid not in meta["users"]:
                if command != 'surrender' or meta.get('ai_routes', {}).get(uid) != 'cpu':
                    raise ApiError("观战者不能操作对局", 403)
            if self.closing.is_set():
                raise ApiError("服务器正在停止，请稍后重新连接", 503)
            if command == "respond" and self.resources_pending(meta):
                raise ApiError("双方正在加载对战资源，请等待加载完成", 409)
            clock = meta.get("_clock")
            received_at = clock.receipt_time() if clock and command == "respond" else None
            clock_before = clock.checkpoint(at=received_at) if clock and command == "respond" else None
            if command == "respond" and hasattr(self.engine, "validate_response"):
                self.engine.validate_response(duel_id, uid, prompt_id, action_ids)
            if clock and command == "respond":
                prompt = self.engine.snapshot(duel_id, uid).get("prompt") or {}
                loser = clock.stop(increase=can_increase_time(prompt, action_ids), at=received_at)
                if loser:
                    self.forfeit_match_clock(duel_id, loser)
                    self.state(duel_id, uid)
                    raise ApiError("操作时间已耗尽，本局已结束", 409)
            pending = {"command": command, "user_id": uid}
            if command == "respond":
                pending.update(prompt_id=prompt_id, action_ids=action_ids)
            try:
                self.persist_room(duel_id, pending)
            except ApiError:
                if clock_before:
                    # The valid response ended decision time at receipt even
                    # when its durable write failed. Restore balances/bonuses
                    # without charging validation/storage as offline downtime.
                    rollback = {**clock_before, "active_player": None}
                    clock = DuelClock(clock.player_ids, clock.limit_seconds,
                                      enforced=clock.enforced, checkpoint=rollback,
                                      now=clock._now, wall=clock._wall)
                    meta["_clock"] = clock
                    self.update_duel_clock(meta, self.engine.snapshot(duel_id, uid),
                                           meta.get("public_revision", 0))
                raise
            # A failed response can still advance the core's retry prompt.
            meta.pop("persisted_stamp", None)
            try:
                if command == "respond":
                    return self.engine.respond(duel_id, uid, prompt_id, action_ids)
                return self.engine.surrender(duel_id, uid)
            finally:
                # A native computer may surrender its own seat; publish the
                # durable transition through a human room owner's perspective.
                self.state(duel_id, uid if uid in meta["users"] else meta["users"][0])

    def forfeit_match_clock(self, duel_id, loser):
        """Journal a clock loss before terminating the native duel.

        The core's surrender command supplies its terminal winner and recovery
        fingerprint; room metadata retains the distinct authoritative reason.
        """
        meta = self.duel_meta[duel_id]
        if meta.get("clock_forfeit"):
            # A failed native termination still has its durable timeout input.
            # Retry it while the core remains live instead of leaving a zero
            # budget room permanently unable to finish.
            self.engine.surrender(duel_id, meta["clock_forfeit"]["loser"])
            return
        meta["clock_forfeit"] = {"loser": loser, "at": int(time.time() * 1000)}
        try:
            self.persist_room(duel_id, {"command": "time_limit", "user_id": loser})
        except ApiError:
            meta.pop("clock_forfeit", None)
            raise
        meta.pop("persisted_stamp", None)
        self.engine.surrender(duel_id, loser)

    def duel_outcomes(self, meta, state, interrupted=False):
        outcomes = []
        for owner in meta["users"]:
            result = "aborted"
            if not interrupted and state.get("status") != "error" and state.get("end_reason") not in (
                    "spectator_stop", "timeout", "server_restart") and state.get("mode") != "ai-vs-ai":
                winner = state.get("winner")
                result = "draw" if winner is None else "win" if winner == owner else "loss"
            outcome = {"user_id": owner, "result": result, "mode": state.get("mode", "duel"),
                       "turns": state.get("turn", 0)}
            if meta.get("academy_id"):
                outcome["academy_id"] = meta["academy_id"]
            elif meta.get("puzzle_id"):
                outcome["puzzle_id"] = meta["puzzle_id"]
            outcomes.append(outcome)
        return outcomes

    def interrupt_record(self, data):
        """Keep the last private perspectives; a changed core never awards a loss."""
        meta = data["meta"]
        terminal = {"mode": (data.get("engine") or {}).get("initialization", {}).get("mode", "duel")}
        for owner in meta["users"]:
            history = meta.get("replay", {}).get(owner, {})
            frames = history.get("frames", [])
            state = dict(frames[-1]) if frames else {"id": data["id"], "players": [], **terminal}
            state.update(status="finished", winner=None, end_reason="server_restart", prompt=None)
            state["revision"] = state.get("revision", 0) + 1
            replay = replay_frame(state)
            replay.update(frames=frames + [replay_frame(state)], frames_truncated=bool(history.get("truncated")),
                          decks=meta.get("owner_decks", {}).get(owner, []))
            self.storage.record_duel(data["id"], owner, replay)
            terminal = state
        self.storage.settle_duel(data["id"], self.duel_outcomes(meta, terminal, interrupted=True))

    def complete_terminal_record(self, data):
        meta, terminal = data["meta"], data["terminal"]
        for owner in meta["users"]:
            history = meta.get("replay", {}).get(owner, {})
            frames = history.get("frames", [])
            if not frames and history.get("recorded_revision") is not None:
                frames = (self.storage.replay(owner, data["id"]) or {}).get("frames", [])
            state = {**(frames[-1] if frames else {}), **terminal}
            replay = replay_frame(state)
            self.restore_replay_identity(meta, replay)
            replay["frames"] = frames if frames and frames[-1] == replay else frames + [dict(replay)]
            replay["frames_truncated"] = bool(history.get("truncated"))
            replay["decks"] = meta.get("owner_decks", {}).get(owner, [])
            self.storage.record_duel(data["id"], owner, replay)
        self.storage.settle_duel(data["id"], self.duel_outcomes(meta, terminal))

    def restore_rooms(self):
        records = self.storage.active_duels()
        with self.duel_lock:
            for data in records:
                duel_id = data["id"]
                meta = data["meta"]
                if not data.get("pending") and data.get("terminal", {}).get("status") in ("finished", "ended", "complete", "error"):
                    # A committed result remains authoritative when game
                    # resources change or the core is temporarily unavailable.
                    self.complete_terminal_record(data)
                    continue
                if self.engine is None:
                    raise RuntimeError("Stored games require an available native core before this server can start")
                restored = False
                try:
                    if not self.config.get("recovery", {}).get("enabled", True) or not data.get("engine"):
                        raise ValueError("Room recovery unavailable")
                    self.engine.restore_duel(data["engine"])
                    restored = True
                    pending = data.get("pending")
                    if pending:
                        try:
                            if pending["command"] == "respond":
                                self.engine.respond(duel_id, pending["user_id"], pending["prompt_id"], pending["action_ids"])
                            else:
                                self.engine.surrender(duel_id, pending["user_id"])
                        except ValueError:
                            # The journal also preserves native rejection transitions.
                            pass
                except ValueError:
                    if restored:
                        self.engine.close(duel_id)
                    self.interrupt_record(data)
                    self.recovery_report["interrupted"] += 1
                    continue
                meta["created_at"] = time.monotonic()
                meta["started_at"] = meta.get("started_at", int(time.time()))
                self.duel_meta[duel_id] = meta
                self.restore_resource_loading(meta)
                self.configure_presentation(meta, bool(meta.get("presentation_sync")), duel_id)
                meta["changed"] = threading.Condition(self.duel_lock)
                first = self.engine.snapshot(duel_id, meta["users"][0])
                self.configure_puzzle_ai_routes(meta, first)
                self.configure_cpu_routes(meta, first)
                self.configure_duel_clock(meta, first, saved=meta.get("match_clock"))
                if first.get("status") == "playing" and first.get("mode") == "match":
                    for owner in meta["users"]:
                        self.matchmaker.matches[owner] = duel_id
                # Persist pending inputs and terminal settlement before scheduling AI.
                self.persist_room(duel_id)
                self.recovery_report["restored"] += 1

    def maintenance(self):
        with self.duel_lock:
            if hasattr(self.engine, "_expire"):
                self.engine._expire()
            for duel_id, meta in list(self.duel_meta.items()):
                if meta.get("_maintenance_retry_at", 0) > time.monotonic():
                    continue
                try:
                    if meta.get("settled") and time.monotonic() - meta.get("finished_at", time.monotonic()) > 600:
                        self.engine.close(duel_id)
                        self.duel_meta.pop(duel_id, None)
                        continue
                    self.state(duel_id, meta["users"][0])
                except ValueError:
                    meta["_maintenance_retry_at"] = time.monotonic() + self.MAINTENANCE_RETRY_SECONDS
                    continue
                except Exception as error:
                    # Retry this room's checkpoint/settlement on the next pass;
                    # other rooms must still reach their response deadlines.
                    kind = type(error).__name__
                    if meta.get("_maintenance_error") != kind:
                        print("Room maintenance deferred:", kind)
                    meta["_maintenance_error"] = kind
                    meta["_maintenance_retry_at"] = time.monotonic() + self.MAINTENANCE_RETRY_SECONDS
                else:
                    meta.pop("_maintenance_error", None)
                    meta.pop("_maintenance_retry_at", None)

    def maintenance_wait(self):
        """Wake at the nearest response deadline without polling every room."""
        with self.duel_lock:
            delays = [5.0]
            now = time.monotonic()
            for meta in self.duel_meta.values():
                retry = meta.get("_maintenance_retry_at", 0) - now
                if retry > 0:
                    delays.append(retry)
                elif meta.get("_clock") and not meta.get("settled"):
                    deadline = meta["_clock"].seconds_until_timeout()
                    if deadline is not None:
                        delays.append(deadline)
                    presentation = self.clock_presentation_delay(meta, meta.get("public_revision", 0))
                    if presentation > 0:
                        delays.append(presentation)
            return max(.01, min(delays))

    def active_duel_count(self):
        """Count live rules instances, excluding terminal result caches."""
        with self.duel_lock:
            if self.engine is None:
                return 0
            native_rooms = getattr(self.engine, "duels", None)
            if isinstance(native_rooms, dict):
                # Native snapshots read all card zones. Capacity needs only
                # the lifecycle status, including a restored native instance.
                return sum(room.get("status") == "playing" for room in native_rooms.values())
            count = 0
            for duel_id, meta in self.duel_meta.items():
                if meta.get("settled"):
                    continue
                try:
                    status = self.engine.snapshot(duel_id, meta["users"][0]).get("status")
                except (ValueError, KeyError):
                    continue
                count += status == "playing"
            return count

    def require_duel_capacity(self):
        """Call while holding duel_lock through the subsequent native create."""
        if self.active_duel_count() >= self.config["max_duels"]:
            raise ApiError("服务器同时进行的对战已达上限，请稍后再试", 503)

    def retain_uncertain_admission(self, duel_id):
        """Keep an initialized game when its first COMMIT may have succeeded.

        A lost write acknowledgement is not proof that the database rejected
        the game. Keep its native identity until a read rules out that commit;
        normal state/maintenance checkpoints can then finish the same admission.
        """
        try:
            committed = any(record['id'] == duel_id for record in self.storage.active_duels())
        except Exception:
            committed = True
        if not committed:
            return False
        meta = self.duel_meta[duel_id]
        if self.engine.snapshot(duel_id, meta['users'][0]).get('mode') == 'match':
            # Matchmaker.join has not yet published its result. A retry must
            # return this match rather than create another one for its waiter.
            for owner in meta['users']:
                self.matchmaker.entries.pop(owner, None)
                self.matchmaker.matches[owner] = duel_id
        return True

    def create_duel(self, players, mode, settings=None, presentation_sync=False, custom_room=None,
                    loading_resources=False):
        if self.engine is None:
            raise ApiError(self.engine_error or "规则核心未就绪", 503)
        with self.duel_lock:
            settings = normalize_duel_settings(settings, practice=mode == "practice")
            self.configure_resource_loading({"users": list(dict.fromkeys(p.get("controller", p["id"]) for p in players))}, loading_resources)
            if custom_room is not None:
                if (mode != 'custom' or not isinstance(custom_room, dict)
                        or not isinstance(custom_room.get('id'), str) or not 1 <= len(custom_room['id']) <= 80
                        or type(custom_room.get('allow_spectators')) is not bool
                        or not isinstance(custom_room.get('spectators', []), list)
                        or any(not isinstance(uid, str) or not uid for uid in custom_room.get('spectators', []))):
                    raise ApiError("自定义房间信息不正确")
            for owner in dict.fromkeys(p.get("controller", p["id"]) for p in players):
                # HTTP preparation can race a match join. Admission and queue
                # membership must be checked under their shared duel lock.
                if mode != "match" and self.matchmaker.status(owner)["status"] == "queued":
                    raise ApiError("正在匹配中，请先取消匹配", 409)
                if custom_room is None and hasattr(self, 'lobbies'):
                    self.lobbies.ensure_no_lobby(owner)
                for duel_id, meta in list(self.duel_meta.items()):
                    if owner in meta["users"]:
                        try:
                            state = self.engine.snapshot(duel_id, owner)
                        except ValueError:
                            self.duel_meta.pop(duel_id, None)
                            self.matchmaker.finish(duel_id)
                            continue
                        if state.get("status") not in ("finished", "ended", "complete", "error"):
                            raise ApiError("已有进行中的对战，请先返回对战或认输", 409)
            self.require_duel_capacity()
            duel_id = self.engine.create(players, mode, settings=settings)
            checkpoint_attempted = False
            try:
                users = list(dict.fromkeys(p.get("controller", p["id"]) for p in players))
                routes = ({p["id"]: "cpu" for p in players if p.get("cpu")}
                          if mode == "cpu" else
                          {p["id"]: "browser" if p.get("ai_local") else "server" if self.config["ai"].get("base_url") else "builtin" for p in players if p.get("ai")})
                appearances = {}
                for player in players:
                    owner = player.get("controller", player["id"])
                    preferences = self.preferences({"id": owner, "username": player["name"]})
                    selected = dict(preferences["appearance"])
                    if not player.get("ai") and not player.get("cpu"):
                        selected.update(preferences["appearance_slots"]["Duel"]["0"])
                    if mode != "cpu":
                        selected.update(player.get("profile", {}).get("appearance", {}))
                    appearances[player["id"]] = self.resolve_player_appearance(selected)
                self.duel_meta[duel_id] = {"users": users, "ai_local": mode != "cpu" and any(p.get("ai_local") for p in players), "ai_routes": routes, "profiles": {} if mode == "cpu" else {p["id"]: p.get("profile", {}) for p in players}, "appearances": appearances, "created_at": time.monotonic(), "academy_id": next((p.get("academy_id") for p in players if p.get("academy_id")), None), "settings": settings}
                if custom_room is not None:
                    self.duel_meta[duel_id].update(custom_room_id=custom_room['id'],
                        allow_spectators=bool(custom_room.get('allow_spectators')),
                        spectators=list(dict.fromkeys(custom_room.get('spectators', []))))
                if mode == "cpu":
                    self.duel_meta[duel_id]["autoplay"] = True
                    self.duel_meta[duel_id]["cpu_opponent"] = next((p.get("cpu_opponent", {}) for p in players if p.get("cpu")), {})
                self.duel_meta[duel_id]["identity_names"] = {player["id"]: player["name"] for player in players}
                submitted_players = {player["id"]: player for player in players}
                core_players = [submitted_players[player["id"]] for player in self.engine.snapshot(duel_id, users[0])["players"]]
                self.duel_meta[duel_id]["owner_decks"] = {
                    owner: [{key: json.loads(json.dumps(player["deck"][key])) for key in ("name", "main", "extra", "side") if key in player["deck"]}
                            if player.get("controller", player["id"]) == owner and isinstance(player.get("deck"), dict) else None
                            for player in core_players] for owner in users}
                self.configure_resource_loading(self.duel_meta[duel_id], loading_resources)
                self.configure_presentation(self.duel_meta[duel_id], presentation_sync, duel_id)
                self.duel_meta[duel_id]["started_at"] = int(time.time())
                native = self.engine.snapshot(duel_id, users[0])
                self.configure_duel_clock(self.duel_meta[duel_id], native)
                self.update_duel_clock(self.duel_meta[duel_id], native, 0)
                self.maintenance_changed.set()
                checkpoint_attempted = True
                self.persist_room(duel_id)
            except Exception as error:
                if (custom_room is None and checkpoint_attempted and isinstance(error, ApiError) and error.status == 503
                        and self.retain_uncertain_admission(duel_id)):
                    raise
                # Admission owns the native pointer until all room setup and
                # its first durable checkpoint succeed or remain uncertain.
                self.engine.close(duel_id)
                self.duel_meta.pop(duel_id, None)
                raise
            return duel_id

    @staticmethod
    def configure_cpu_routes(meta, state):
        """A restored CPU room never follows saved model/profile routing."""
        if state.get("mode") != "cpu":
            return
        players = state.get("players", [])
        if len(players) == 2:
            computer = next((player for player in players if player.get("cpu") or player.get("ai")
                             or str(player.get("id", "")).startswith("cpu:")), players[1])
            meta["ai_routes"] = {computer["id"]: "cpu"}
        meta["ai_local"] = False
        meta["profiles"] = {}
        meta["autoplay"] = True

    @staticmethod
    def configure_puzzle_ai_routes(meta, state):
        """Native puzzle opponents use legal built-in replies, never a model.

        Older practice checkpoints omitted these routes despite marking their
        opponent as AI. Preserve saved pause state and any explicit route.
        """
        if state.get("mode") not in ("puzzle", "practice"):
            return
        for player in state.get("players", []):
            if player.get("ai") and player["id"] not in meta["users"]:
                meta["ai_routes"].setdefault(player["id"], "builtin")

    def create_puzzle(self, user, puzzle_id, academy=False, presentation_sync=False, loading_resources=False):
        if self.engine is None:
            raise ApiError(self.engine_error or "规则核心未就绪", 503)
        available = {p["id"] for p in self.catalog.puzzles()}
        if academy:
            try:
                lesson = self.catalog.deck(puzzle_id)
            except ValueError:
                lesson = None
            if lesson and lesson.get("practice_available"):
                available.add(puzzle_id)
        if puzzle_id not in available:
            raise ApiError("找不到此残局", 404)
        with self.duel_lock:
            uid = user["id"]
            self.configure_resource_loading({"users": [uid]}, loading_resources)
            if self.matchmaker.status(uid)["status"] == "queued":
                raise ApiError("正在匹配中，请先取消匹配", 409)
            if hasattr(self, 'lobbies'): self.lobbies.ensure_no_lobby(uid)
            for duel_id, meta in list(self.duel_meta.items()):
                if uid in meta["users"]:
                    try:
                        state = self.engine.snapshot(duel_id, uid)
                    except ValueError:
                        self.duel_meta.pop(duel_id, None)
                        self.matchmaker.finish(duel_id)
                        continue
                    if state.get("status") not in ("finished", "ended", "complete", "error"):
                        raise ApiError("已有进行中的对战，请先返回对战或认输", 409)
            self.require_duel_capacity()
            player = {"id": uid, "name": self.preferences(user)["display_name"]}
            if academy:
                if not hasattr(self.engine, "create_practice"):
                    raise ApiError("当前规则引擎未提供学院原生练习", 503)
                duel_id = self.engine.create_practice(player, puzzle_id)
            else:
                duel_id = self.engine.create_puzzle(player, puzzle_id)
            checkpoint_attempted = False
            try:
                preferences = self.preferences(user)
                selected = {**preferences["appearance"], **preferences["appearance_slots"]["Duel"]["0"]}
                appearance = self.resolve_player_appearance(selected)
                self.duel_meta[duel_id] = {"users": [uid], "ai_local": False, "ai_routes": {}, "profiles": {}, "appearances": {uid: appearance}, "created_at": time.monotonic(), "academy_id": puzzle_id if academy else None, "puzzle_id": puzzle_id}
                self.configure_resource_loading(self.duel_meta[duel_id], loading_resources)
                self.configure_puzzle_ai_routes(self.duel_meta[duel_id], self.engine.snapshot(duel_id, uid))
                self.configure_presentation(self.duel_meta[duel_id], presentation_sync, duel_id)
                self.duel_meta[duel_id]["started_at"] = int(time.time())
                native = self.engine.snapshot(duel_id, uid)
                self.configure_duel_clock(self.duel_meta[duel_id], native)
                self.update_duel_clock(self.duel_meta[duel_id], native, 0)
                self.maintenance_changed.set()
                checkpoint_attempted = True
                self.persist_room(duel_id)
            except Exception as error:
                if (checkpoint_attempted and isinstance(error, ApiError) and error.status == 503
                        and self.retain_uncertain_admission(duel_id)):
                    raise
                self.engine.close(duel_id)
                self.duel_meta.pop(duel_id, None)
                raise
            return duel_id

    @staticmethod
    def is_spectator(meta, uid):
        return bool(meta.get('custom_room_id') and meta.get('allow_spectators')
                    and uid not in meta.get('users', ()) and uid in meta.get('spectators', ()))

    def require_duel_player(self, duel_id, uid):
        """All HTTP writes require a participating account, never a viewer."""
        meta = self.duel_meta.get(duel_id)
        if not meta or uid not in meta['users'] and not self.is_spectator(meta, uid):
            raise ApiError('找不到对战', 404)
        if uid not in meta['users']:
            raise ApiError('观战者不能操作对局', 403)
        return meta

    def spectator_viewer_state(self, duel_id, uid, meta):
        if not self.is_spectator(meta, uid): raise ApiError('找不到对战', 404)
        if not hasattr(self.engine, 'spectator_snapshot'):
            raise ApiError('当前规则核心未提供安全观战视图', 503)
        state = self.engine.spectator_snapshot(duel_id)
        for player in state.get('players', []):
            player['appearance'] = meta.get('appearances', {}).get(player['id'], {})
        self.apply_viewer_appearance(state, uid, 'Watch')
        state.update(spectator=True, custom_room_id=meta['custom_room_id'], ai_local=False,
                     allow_spectators=bool(meta.get('allow_spectators')),
                     ai_routes={}, ai_profiles={}, presentation_sync=bool(meta.get('presentation_sync')))
        state['ai_status'] = {'running': False, 'paused': False, 'error': None,
                              'player': None, 'route': None, 'autoplay': False}
        return state

    @staticmethod
    def ai_paused_for(meta, player):
        """A manual pause in AI vs AI belongs only to the viewer's own seat."""
        return bool(meta.get("ai_paused") and (not meta.get("ai_paused_player") or meta["ai_paused_player"] == player))

    def configure_duel_clock(self, meta, native, saved=None):
        """All live seats share turn budgets; only matches enforce a loss."""
        meta["_clock"] = DuelClock([player["id"] for player in native["players"]],
            saved["limit_seconds"] if saved else self.config.get("match_time_limit_seconds", DEFAULT_MATCH_TIME_LIMIT),
            enforced=native.get("mode") == "match", checkpoint=saved)

    def update_duel_clock(self, meta, native, revision):
        clock = meta["_clock"]
        prompt = native.get("prompt") or {}
        meta["clock_prompt_owner"] = prompt.get("controller") or prompt.get("player")
        reason = "resources" if self.resources_pending(meta) else None
        if reason is None:
            player = prompt.get("player")
            if player in meta.get("ai_routes", {}) and self.ai_paused_for(meta, player):
                reason = "ai"
            elif self.clock_presentation_delay(meta, revision, native) > 0:
                reason = "presentation"
        return clock.update(native, ready=reason is None, pause_reason=reason or "presentation")

    def clock_presentation_delay(self, meta, revision, native=None):
        """Wait only for the current responder's presentation of this prompt.

        One ready tab is enough to make a decision. Other seats and additional
        paused tabs still participate in AI playback pacing, but cannot stop
        this player's decision clock. Ranked prompts use an immutable server
        deadline, so renewing a paused or incomplete lease cannot stop time
        indefinitely. Advisory modes retain their playback-pause semantics.
        """
        if not meta.get("presentation_sync"):
            return 0.0
        prompt = (native.get("prompt") or {}) if native is not None else None
        owner = ((prompt.get("controller") or prompt.get("player")) if prompt is not None
                 else meta.get("clock_prompt_owner"))
        if not owner:
            return 0.0
        now = time.monotonic()
        leases = [lease for (uid, _), lease in self.prune_presentation_leases(meta, now).items()
                  if uid == owner]
        if leases:
            meta["clock_prompt_connected"] = True
        prompt_revision = meta.get("clock_prompt_revision", revision)
        if any(not lease.get("paused") and lease["completed_revision"] >= prompt_revision
               for lease in leases):
            return 0.0
        if leases:
            deadline = min(lease["expires"] for lease in leases)
            if meta["_clock"].enforced:
                deadline = min(deadline, meta.get("clock_prompt_until",
                                                 meta.get("presentation_initial_until", 0.0)))
            return max(0.0, deadline - now)
        if meta.get("clock_prompt_connected"):
            return 0.0
        return max(0.0, meta.get("clock_prompt_until", meta.get("presentation_initial_until", 0.0)) - now)

    @staticmethod
    def configure_resource_loading(meta, enabled):
        if type(enabled) is bool:
            required = list(meta["users"]) if enabled else []
        elif isinstance(enabled, (list, tuple)) and all(isinstance(uid, str) and uid in meta["users"] for uid in enabled):
            required = list(dict.fromkeys(enabled))
        else:
            raise ApiError("loading_resources 需为布尔值")
        if required:
            meta["resource_loading"] = {"required": required, "ready": [], "released": False}

    @staticmethod
    def resources_pending(meta):
        loading = meta.get("resource_loading")
        return bool(loading and not loading.get("released", False))

    @staticmethod
    def restore_resource_loading(meta):
        loading = meta.get("resource_loading")
        if loading and not loading.get("released", False):
            # A pending room must receive fresh acknowledgements after restart;
            # no disconnected browser may release its opponent's loading gate.
            loading["ready"] = []

    @staticmethod
    def resource_loading_state(meta, uid):
        loading = meta.get("resource_loading")
        if not loading:
            return None
        ready = loading.get("ready", [])
        waiting = [] if loading.get("cancelled") else [owner for owner in loading["required"] if owner not in ready]
        return {"enabled": True, "pending": not loading.get("released", False),
                "ready": uid not in loading["required"] or uid in ready, "waiting_for": waiting}

    def resources_ready(self, duel_id, uid, body):
        strict_fields(body, ("ready",))
        if body.get("ready") is not True:
            raise ApiError("ready 仅支持 true")
        with self.duel_lock:
            meta = self.require_duel_player(duel_id, uid)
            if self.closing.is_set():
                raise ApiError("服务器正在停止，请稍后重新连接", 503)
            loading = meta.get("resource_loading")
            if (not loading or loading.get("released", False) or uid not in loading["required"]
                    or uid in loading.get("ready", [])):
                return self.state(duel_id, uid)
            ready = [*loading.get("ready", []), uid]
            next_loading = {**loading, "ready": ready,
                            "released": all(owner in ready for owner in loading["required"])}
            meta["resource_loading"] = next_loading
            try:
                # Commit the readiness decision before it can schedule an AI
                # worker or resume the clock. A failed save keeps the gate shut.
                self.persist_room(duel_id)
            except Exception:
                meta["resource_loading"] = loading
                raise
            if next_loading["released"] and meta.get("presentation_sync"):
                meta["presentation_initial_until"] = time.monotonic() + self.PRESENTATION_LEASE_SECONDS
                meta["clock_prompt_until"] = meta["presentation_initial_until"]
            if meta.get("changed"):
                meta["changed"].notify_all()
            self.maintenance_changed.set()
            return self.state(duel_id, uid)

    def duel_resources(self, duel_id, uid):
        """Only owned deck snapshots and the authorized current view are exposed."""
        with self.duel_lock:
            state = self.state(duel_id, uid)
            meta = self.duel_meta[duel_id]
            codes = set()

            def include(value):
                if type(value) is int and 0 < value <= 0xffffffff:
                    codes.add(value)

            for deck in meta.get("owner_decks", {}).get(uid, []):
                if isinstance(deck, dict):
                    for name in ("main", "extra", "side"):
                        for code in deck.get(name, []):
                            include(code)
            if state.get("mode") == "practice" and uid in meta["users"] and meta.get("academy_id"):
                lesson = self.catalog.deck(meta["academy_id"])
                if isinstance(lesson, dict):
                    for name in ("main", "extra", "side"):
                        for code in lesson.get(name, []):
                            include(code)

            def visible(value):
                if isinstance(value, dict):
                    for name, item in value.items():
                        if name in ("code", "card_code", "art_code"):
                            include(item)
                        else:
                            visible(item)
                elif isinstance(value, list):
                    for item in value:
                        visible(item)

            visible(state)
            return {"duel_id": duel_id, "preload_codes": sorted(codes),
                    "resource_loading": self.resource_loading_state(meta, uid)}

    @staticmethod
    def own_ai_player(state):
        players = state.get("players", [])
        if state.get("mode") != "ai-vs-ai" or not players:
            return None
        primary = state.get("primary_player")
        return primary if any(player.get("id") == primary for player in players) else players[0].get("id")

    @staticmethod
    def viewer_player(state, uid):
        """The watched seat is independent of a browser AI's controller."""
        players = state.get("players", [])
        if not players:
            return None
        if state.get("mode") == "ai-vs-ai":
            return RoomLifecycle.own_ai_player(state)
        side = (state.get("board") or {}).get("viewer_side")
        if type(side) is not int or not 0 <= side < len(players):
            side = next((index for index, player in enumerate(players) if player.get("id") == uid), 0)
        return players[side].get("id")

    def publish_ai_note(self, state, uid, meta):
        # Older adapters or a previous prompt must not supply an unowned note.
        for key in ("ai_note", "ai_note_player", "ai_note_prompt_id"):
            state.pop(key, None)
        prompt = state.get("prompt") or {}
        player = meta.get("ai_note_player")
        if (player in meta.get("ai_routes", {}) and player == self.viewer_player(state, uid)
                and player == prompt.get("player") and meta.get("ai_note_prompt_id") == prompt.get("id")
                and isinstance(meta.get("ai_note"), str) and meta["ai_note"]):
            state.update(ai_note=meta["ai_note"], ai_note_player=player,
                         ai_note_prompt_id=meta["ai_note_prompt_id"])

    def viewer_state(self, duel_id, uid, meta, *, native_snapshot=None):
        if self.is_spectator(meta, uid): return self.spectator_viewer_state(duel_id, uid, meta)
        state = self.engine.snapshot(duel_id, uid) if native_snapshot is None else native_snapshot
        if state.get("mode") == "ai-vs-ai" and uid in meta["users"]:
            # Both browser AI workers share the owner. The duel page watches
            # AI A even when random turn order puts it in the second core seat.
            # Manual takeover belongs only to that watched participant.
            players = state.get("players", [])
            primary = self.own_ai_player(state)
            watched = next((player for player in players if player.get("id") == primary), None)
            if watched and watched.get("ai") and primary in meta["ai_routes"]:
                perspective = self.engine.snapshot(duel_id, primary)
                for key in ("board", "players", "events", "log", "attached_effects"):
                    if key in perspective:
                        state[key] = perspective[key]
        if meta.get("clock_forfeit") and state.get("status") == "finished" and state.get("end_reason") == "surrender":
            loser = meta["clock_forfeit"]["loser"]
            name = meta.get("identity_names", {}).get(loser, "决斗者")
            state["end_reason"] = "time_limit"
            state["log"] = list(state.get("log", []))
            if state["log"] and state["log"][-1] == name + " 投降":
                state["log"].pop()
            state["log"].append(name + " 操作时间耗尽，本局判负")
        augment_duel_log(state, meta.setdefault("duel_feedback", {}).setdefault(uid, {}))
        for player in state.get("players", []):
            player["appearance"] = meta.get("appearances", {}).get(player["id"], {})
        self.apply_viewer_appearance(state, uid, "Watch" if state.get("mode") == "ai-vs-ai" else "Duel")
        state["ai_local"] = meta["ai_local"]
        state["presentation_sync"] = bool(meta.get("presentation_sync"))
        state["ai_routes"] = dict(meta["ai_routes"])
        state["ai_profiles"] = {pid: profile.get("id", "default") for pid, profile in meta["profiles"].items() if pid in meta["ai_routes"] and meta["ai_routes"][pid] != "cpu"}
        if state.get("mode") == "cpu":
            state["cpu_opponent"] = dict(meta.get("cpu_opponent", {}))
            for player in state.get("players", []):
                if meta["ai_routes"].get(player["id"]) == "cpu":
                    player["cpu"] = True
            prompt = state.get("prompt")
            if prompt and meta["ai_routes"].get(prompt.get("player")) == "cpu":
                # The browser only controls its human seat. The server worker
                # uses the private native controller and candidates. Publishing
                # those candidates would reveal the computer's hidden hand.
                state["prompt"] = {key: prompt[key] for key in
                                   ("id", "player", "kind", "min", "max", "cancelable") if key in prompt}
                state["prompt"].update(controller=prompt["player"], title="等待电脑操作", actions=[])
        if meta.get("academy_id"):
            state["academy_id"] = meta["academy_id"]
        if meta.get("puzzle_id"):
            state["puzzle_id"] = meta["puzzle_id"]
        if meta.get("settings"):
            state["settings"] = {key: value for key, value in meta["settings"].items() if key != "seed"}
        if meta.get('custom_room_id'):
            state['custom_room_id'] = meta['custom_room_id']
            state['allow_spectators'] = bool(meta.get('allow_spectators'))
        prompt = state.get("prompt") or {}
        ai_player = prompt.get("player") if prompt.get("player") in meta["ai_routes"] else None
        own_ai = ai_player is not None and ai_player == self.viewer_player(state, uid)
        if ai_player is not None and not own_ai:
            # Both local AI seats may share one controller. Normal polling is
            # still a board view; only ai-context supplies private model input.
            state["prompt"] = {key: prompt[key] for key in
                               ("id", "player", "controller", "kind", "min", "max", "cancelable") if key in prompt}
            state["prompt"].update(title="等待电脑操作" if state.get("mode") == "cpu" else "等待对手操作", actions=[])
        error = meta.get("ai_error")
        error_player = meta.get("ai_error_player")
        if error and (not own_ai or error_player != ai_player):
            error = "电脑操作失败，请重试。" if state.get("mode") == "cpu" else "AI 操作失败，请重试。"
        state["ai_status"] = {"running": meta.get("ai_worker") is not None and meta["ai_routes"].get(ai_player) in ("builtin", "server", "cpu"),
                              "paused": self.ai_paused_for(meta, ai_player), "error": error,
                              "player": ai_player, "route": meta["ai_routes"].get(ai_player),
                              "autoplay": bool(meta.get("autoplay", self.config.get("ai_autoplay", True)))}
        return state

    def configure_presentation(self, meta, enabled, duel_id=None):
        meta["presentation_sync"] = bool(enabled)
        meta["presentation_leases"] = {}
        # The first response may already be an AI prompt. Hold it while the
        # browser mounts its presentation lease.
        meta["presentation_initial_until"] = time.monotonic() + self.PRESENTATION_LEASE_SECONDS if enabled else 0.0
        if duel_id is not None and hasattr(self.engine, "set_presentation_sync"):
            self.engine.set_presentation_sync(duel_id, bool(enabled))

    @staticmethod
    def prune_presentation_leases(meta, now):
        leases = meta.setdefault("presentation_leases", {})
        for key in [key for key, lease in leases.items() if lease["expires"] <= now]:
            del leases[key]
        return leases

    def presentation_delay(self, meta, revision):
        if not meta.get("presentation_sync"):
            return 0.0
        now = time.monotonic()
        leases = self.prune_presentation_leases(meta, now)
        if not leases:
            return max(0.0, meta.get("presentation_initial_until", 0.0) - now)
        deadlines = [lease["expires"] for lease in leases.values()
                     if lease.get("paused") or lease["completed_revision"] < revision]
        return max(0.0, min(deadlines) - now) if deadlines else 0.0

    def presentation(self, duel_id, uid, body, release=False):
        strict_fields(body, ("client_id",) if release else ("client_id", "completed_revision", "paused"))
        client_id = body.get("client_id")
        if not isinstance(client_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", client_id):
            raise ApiError("client_id 需为 1–80 位字母、数字、下划线或连字符")
        completed = body.get("completed_revision", -1)
        if not release and (type(completed) is not int or not -1 <= completed <= 0x7fffffffffffffff):
            raise ApiError("completed_revision 需为大于等于 -1 的整数")
        paused = body.get("paused", False)
        if not release and type(paused) is not bool:
            raise ApiError("paused 需为布尔值")
        with self.duel_lock:
            self.require_duel_player(duel_id, uid)
            state = self.state(duel_id, uid)
            meta = self.duel_meta[duel_id]
            leases = self.prune_presentation_leases(meta, time.monotonic())
            key = (uid, client_id)
            if release:
                leases.pop(key, None)
                prompt = state.get("prompt") or {}
                if uid == (prompt.get("controller") or prompt.get("player")) and not any(owner == uid for owner, _ in leases):
                    meta["clock_prompt_until"] = 0.0
                state = self.state(duel_id, uid)
                meta["changed"].notify_all()
                return {"released": True, "revision": state["revision"]}
            if key not in leases and sum(owner == uid for owner, _ in leases) >= self.PRESENTATION_CLIENT_LIMIT:
                raise ApiError("当前账号的演出连接已达上限", 409)
            prompt = state.get("prompt") or {}
            if (uid == (prompt.get("controller") or prompt.get("player"))
                    and not meta.get("clock_prompt_connected") and not meta.get("clock_prompt_until")):
                meta["clock_prompt_until"] = time.monotonic() + self.PRESENTATION_LEASE_SECONDS
            meta["presentation_sync"] = True
            if hasattr(self.engine, "set_presentation_sync"):
                self.engine.set_presentation_sync(duel_id, True)
            meta["presentation_initial_until"] = 0.0
            state = self.state(duel_id, uid)
            completed = max(leases.get(key, {}).get("completed_revision", -1), min(completed, state["revision"]))
            leases[key] = {"completed_revision": completed, "paused": paused,
                           "expires": time.monotonic() + self.PRESENTATION_LEASE_SECONDS}
            state = self.state(duel_id, uid)
            # Presentation readiness pauses elapsed time before it is charged;
            # refunding TIME_CONFIRM here would also restore decision time.
            meta["changed"].notify_all()
            return {"revision": state["revision"], "completed_revision": completed,
                    "lease_seconds": self.PRESENTATION_LEASE_SECONDS, "presentation_sync": True, "paused": paused,
                    **({"clock": state["clock"]} if state.get("clock") else {})}

    def wait_ai_presentation(self, duel_id, uid, revision, prompt_id, generation=None, session_token=None):
        """Wait with no native lock; already requested model results stay local.

        Callers hold duel_lock. Condition.wait releases it for heartbeats,
        human input, pause/logout, other rooms and server shutdown.
        """
        while not self.closing.is_set():
            meta = self.duel_meta.get(duel_id)
            if not meta or generation is not None and meta.get("ai_worker") != generation:
                return None
            if session_token is not None:
                active = self.storage.session_user(session_token)
                if not active or active["id"] != uid:
                    raise ApiError("当前登录已失效，AI 操作已取消", 401)
            state = self.state(duel_id, uid)
            if state.get("status") != "playing" or state["revision"] != revision or str((state.get("prompt") or {}).get("id")) != str(prompt_id):
                return None
            if generation is not None and self.ai_paused_for(meta, (state.get("prompt") or {}).get("player")):
                return None
            delay = self.presentation_delay(meta, revision)
            if delay <= 0:
                return state
            meta["changed"].wait(delay)
        return None

    def submitted_duel_deck(self, duel_id, uid, player_id=None):
        """Return the submitted deck snapshot of an owned or controlled player."""
        with self.duel_lock:
            meta = self.duel_meta.get(duel_id)
            if not meta or uid not in meta["users"]:
                raise ApiError("找不到对战", 404)
            state = self.engine.snapshot(duel_id, uid)
            players = state.get("players", [])
            decks = meta.get("owner_decks", {}).get(uid, [])
            available = [index for index, deck in enumerate(decks) if isinstance(deck, dict) and index < len(players)]
            if player_id is None:
                watched = self.own_ai_player(state) or uid
                index = next((index for index in available if players[index]["id"] == watched), available[0] if available else None)
            else:
                index = next((index for index in available if players[index]["id"] == player_id), None)
            if index is None:
                raise ApiError("找不到可查看的对局构筑", 404)
            submitted = decks[index]
            return {"name": str(submitted.get("name", "对局卡组")),
                    **{key: list(submitted.get(key, [])) for key in ("main", "extra", "side")},
                    "player": players[index]["id"], "player_index": index}

    def schedule_ai(self, duel_id, state, meta):
        """Start one room worker; browser-model routes never enter this worker."""
        if (self.closing.is_set() or meta.get("ai_worker") is not None or self.ai_paused_for(meta, (state.get("prompt") or {}).get("player"))
                or meta.get("ai_error") or not meta.get("autoplay", self.config.get("ai_autoplay", True))
                or state.get("status") != "playing" or self.resources_pending(meta)):
            return
        prompt = state.get("prompt") or {}
        if meta["ai_routes"].get(prompt.get("player")) not in ("builtin", "server", "cpu"):
            return
        generation = meta.setdefault("ai_generation", 0)
        meta["ai_worker"] = generation
        threading.Thread(target=self.run_ai, args=(duel_id, generation),
                         name="ygo-ai-" + duel_id[:12], daemon=True).start()

    def validate_ai_decision(self, duel_id, uid, prompt_id, action_ids, *, generation=None, session_token=None):
        """Validate before model retry/recording without advancing the native core."""
        with self.duel_lock:
            meta = self.duel_meta.get(duel_id)
            if (self.closing.is_set() or not meta
                    or generation is not None and meta.get("ai_worker") != generation or self.resources_pending(meta)):
                raise ApiError("AI 提示已过期，请刷新对战", 409)
            if session_token is not None:
                account = self.storage.session_user(session_token)
                if not account or account["id"] != uid:
                    raise ApiError("当前登录已失效，AI 操作已取消", 401)
            state = self.engine.snapshot(duel_id, uid)
            prompt = state.get("prompt") or {}
            if generation is not None and self.ai_paused_for(meta, prompt.get("player")):
                raise ApiError("AI 提示已过期，请刷新对战", 409)
            if state.get("status") != "playing" or prompt.get("id") != prompt_id or prompt.get("controller") != uid:
                raise ApiError("AI 提示已过期，请刷新对战", 409)
            if hasattr(self.engine, "validate_response"):
                self.engine.validate_response(duel_id, uid, prompt_id, action_ids)

    def run_ai(self, duel_id, generation):
        prompt = {}
        try:
            while not self.closing.is_set():
                with self.duel_lock:
                    meta = self.duel_meta.get(duel_id)
                    if not meta or meta.get("ai_worker") != generation:
                        return
                    uid = meta["users"][0]
                    state = self.state(duel_id, uid)
                    prompt = state.get("prompt") or {}
                    if (self.ai_paused_for(meta, prompt.get("player")) or state.get("status") != "playing" or self.resources_pending(meta)
                            or meta["ai_routes"].get(prompt.get("player")) not in ("builtin", "server", "cpu")):
                        return
                    route = meta["ai_routes"][prompt["player"]]
                    if route == "cpu":
                        native = self.engine.snapshot(duel_id, uid)
                        prompt = native.get("prompt") or {}
                    uid = prompt.get("controller")
                    if uid not in meta["users"]:
                        raise ApiError("当前 AI 缺少有效的控制者", 409)
                    if route == "cpu":
                        context = self.engine.cpu_context(duel_id, uid)
                        context["revision"] = state["revision"]
                    elif hasattr(self.engine, "ai_context"):
                        context = self.engine.ai_context(duel_id, uid)
                        context["revision"] = state["revision"]
                    else:
                        context = self.engine.snapshot(duel_id, uid)
                        context["revision"] = state["revision"]
                    if route == "server":
                        profile = dict(meta["profiles"].get(prompt["player"], {}))
                        ai_config = dict(self.config["ai"])
                # Model I/O holds no native or room lock. Pausing invalidates
                # this generation even when an already sent request finishes late.
                if route == "cpu":
                    from .cpu import CpuSurrender, cpu_decision
                    try:
                        action_ids, note = cpu_decision(context)
                    except CpuSurrender:
                        with self.duel_lock:
                            current = self.wait_ai_presentation(duel_id, uid, context["revision"], prompt["id"], generation=generation)
                            if current is not None:
                                self.durable_command(duel_id, prompt["player"], "surrender")
                        return
                elif route == "server":
                    action_ids, note = model_decision(ai_config, context, profile,
                                                      quota=self.ai_quota, user_id=uid,
                                                      validate=lambda ids: self.validate_ai_decision(duel_id,uid,prompt["id"],ids,generation=generation))
                else:
                    action_ids, note = default_decision(context["prompt"]), "内置对战策略"
                with self.duel_lock:
                    meta = self.duel_meta.get(duel_id)
                    if (self.closing.is_set() or not meta or meta.get("ai_worker") != generation
                            or self.ai_paused_for(meta, prompt.get("player"))):
                        return
                    current = self.wait_ai_presentation(duel_id, uid, context["revision"], prompt["id"], generation=generation)
                    if current is None:
                        return
                    try:
                        self.durable_command(duel_id, uid, "respond", str(prompt["id"]), action_ids)
                    except ValueError as error:
                        raise ApiError(str(error)) from None
                    meta["ai_note"] = note[:240]
                    meta["ai_note_player"] = prompt["player"]
                    meta["ai_note_prompt_id"] = prompt["id"]
                # A small presentation interval allows clients to observe each
                # native step and play its visible event sequence continuously.
                tick = .01 if route == "cpu" else min(1.0, max(0.01, float(self.config.get("ai_tick_seconds", 0.25))))
                if self.closing.wait(tick):
                    return
        except Exception as error:
            with self.duel_lock:
                meta = self.duel_meta.get(duel_id)
                if not self.closing.is_set() and meta and meta.get("ai_worker") == generation:
                    meta["ai_paused"] = True
                    meta.pop("ai_paused_player", None)
                    cpu = any(route == "cpu" for route in meta["ai_routes"].values())
                    meta["ai_error"] = error.message if isinstance(error, ApiError) else (str(error) if cpu and isinstance(error, ValueError) else "电脑操作失败，请重试。" if cpu else "AI 操作失败，请重试或接管当前提示。")
                    meta["ai_error_player"] = prompt.get("player") if isinstance(prompt, dict) else None
        finally:
            with self.duel_lock:
                meta = self.duel_meta.get(duel_id)
                if meta and meta.get("ai_worker") == generation:
                    meta["ai_worker"] = None
                    if not self.closing.is_set():
                        try:
                            self.state(duel_id, meta["users"][0])
                        except (ApiError, ValueError):
                            pass

    def ai_control(self, duel_id, uid, body):
        strict_fields(body, ("paused",))
        if type(body.get("paused")) is not bool:
            raise ApiError("paused 需为布尔值")
        with self.duel_lock:
            self.require_duel_player(duel_id, uid)
            state = self.state(duel_id, uid)
            meta = self.duel_meta[duel_id]
            if not meta["ai_routes"]:
                raise ApiError("此对战没有 AI 分身", 409)
            if state.get("status") != "playing":
                raise ApiError("对战已结束，不能修改 AI 状态", 409)
            own_player = self.own_ai_player(state)
            prompt_player = (state.get("prompt") or {}).get("player")
            if body["paused"] and own_player and prompt_player != own_player:
                raise ApiError("只能接管我方 AI 的操作", 403)
            meta["ai_generation"] = meta.get("ai_generation", 0) + 1
            meta["ai_worker"] = None
            meta["ai_paused"] = body["paused"]
            if body["paused"] and own_player:
                meta["ai_paused_player"] = own_player
            else:
                meta.pop("ai_paused_player", None)
            if not body["paused"]:
                meta["ai_error"] = None
                meta.pop("ai_error_player", None)
            return self.state(duel_id, uid)

    def notify_viewer_state(self, uid):
        """Wake subscriptions after viewer preferences change, without advancing rules."""
        with self.duel_lock:
            for meta in self.duel_meta.values():
                if uid in meta["users"] or self.is_spectator(meta, uid):
                    changed = meta.get("changed")
                    if changed is not None:
                        changed.notify_all()

    def compact_duel_state(self, state, uid, *, since=None, state_token=None, delta=False):
        # The caller must first obtain an authorized viewer-filtered state.
        with self.duel_lock:
            if not hasattr(self, "_transport_cache"):
                self._transport_cache = DuelStateCache()
            cache = self._transport_cache
        return cache.response(state, uid, since=since, state_token=state_token, delta=delta)

    def wait_state(self, duel_id, uid, since, wait, session_token=None, since_clock_version=None,
                   *, since_state_token=None):
        deadline = time.monotonic() + wait
        with self.duel_lock:
            initial = self.state(duel_id, uid)
            clock_version = since_clock_version if since_clock_version is not None else (initial.get("clock") or {}).get("version")
            changed = self.duel_meta[duel_id]["changed"]
            state = initial
            while True:
                if self.closing.is_set():
                    raise ApiError("服务器正在停止，请稍后重新连接", 503)
                if session_token is not None:
                    active = self.storage.session_user(session_token)
                    if not active or active["id"] != uid:
                        raise ApiError("登录已过期，请重新登录", 401)
                if state is None:
                    state = self.state(duel_id, uid)
                else:
                    clock = self.duel_meta[duel_id].get("_clock")
                    if clock and state.get("status") == "playing":
                        # Session lookup may take time even while rules stay
                        # unchanged under this lock. Charge that time without
                        # rebuilding both card views unless a clock transition
                        # requires native forfeit/persistence to be published.
                        loser = self.update_duel_clock(self.duel_meta[duel_id], state, state["revision"])
                        sampled = clock.snapshot()
                        if loser is not None or sampled["version"] != (state.get("clock") or {}).get("version"):
                            state = self.state(duel_id, uid)
                        else:
                            state = {**state, "clock": sampled}
                remaining = deadline - time.monotonic()
                if (state["revision"] != since or (state.get("clock") or {}).get("version") != clock_version
                        or since_state_token is not None and viewer_state_token(uid, state) != since_state_token
                        or state.get("status") != "playing" or remaining <= 0 or self.closing.is_set()):
                    return state
                clock = self.duel_meta[duel_id].get("_clock")
                clock_wait = clock.seconds_until_timeout() if clock else None
                delays = [remaining]
                if clock_wait is not None:
                    delays.append(max(.01, clock_wait))
                if clock:
                    presentation = self.clock_presentation_delay(self.duel_meta[duel_id], state["revision"])
                    if presentation > 0:
                        delays.append(presentation)
                changed.wait(min(delays))
                # The condition releases this same duel_lock. Rebuild only
                # after waking and after rechecking the session above.
                state = None

    def close(self):
        self.closing.set()
        self.maintenance_changed.set()
        with self.duel_changed:
            if getattr(self, "_rooms_closed", False):
                return
            self._rooms_closed = True
            failure = None
            for duel_id, meta in self.duel_meta.items():
                if meta.get("_clock") and not meta.get("settled"):
                    try:
                        self.persist_room(duel_id)
                    except Exception as error:
                        failure = error
                meta["ai_worker"] = None
                meta["ai_generation"] = meta.get("ai_generation", 0) + 1
                if meta.get("changed"):
                    meta["changed"].notify_all()
            self.duel_changed.notify_all()
            if self.engine is not None:
                self.engine.close()
            if failure:
                raise failure

    def state(self, duel_id, uid):
        with self.duel_lock:
            if self.closing.is_set():
                raise ApiError("服务器正在停止，请稍后重新连接", 503)
            meta = self.duel_meta.get(duel_id)
            if not meta or uid not in meta["users"] and not self.is_spectator(meta, uid):
                raise ApiError("找不到对战", 404)
            spectator = uid not in meta['users']
            if "changed" not in meta:
                meta["changed"] = threading.Condition(self.duel_lock)
            clock = meta.get("_clock")
            native = None
            sampled_owner = None
            if clock and clock.enforced:
                sampled_owner = meta['users'][0] if spectator else uid
                native = self.engine.snapshot(duel_id, sampled_owner)
                # Settle the old responder before a new native turn can reset
                # budgets. New-prompt readiness is evaluated only after its
                # public revision has been assigned below.
                loser = clock.checkpoint().get("timeout_player")
                if loser and native.get("status") == "playing":
                    self.forfeit_match_clock(duel_id, loser)
                if loser is not None:
                    native = None
            # Capture both perspectives at each published revision, even when
            # only one player polls. Never substitute ai_context for snapshot.
            states = {owner: self.viewer_state(duel_id, owner, meta,
                      native_snapshot=native if owner == sampled_owner else None) for owner in meta["users"]}
            first = states[meta["users"][0]]
            if first.get("status") != "playing" and self.resources_pending(meta):
                # Surrender/termination during download ends the wait instead
                # of leaving an unusable loading screen attached to the result.
                meta["resource_loading"] = {**meta["resource_loading"], "released": True, "cancelled": True}
            self.schedule_ai(duel_id, first, meta)
            # Revisions cover public game and AI-control changes. No private
            # prompt inputs or per-owner hidden cards enter the change key.
            visible_running = (meta.get("ai_worker") is not None
                               and meta["ai_routes"].get((first.get("prompt") or {}).get("player")) in ("builtin", "server", "cpu"))
            stamp = (first["revision"], first.get("status"), first.get("winner"), first.get("end_reason"), visible_running, bool(meta.get("ai_paused")), meta.get("ai_paused_player"),
                     meta.get("ai_error"), bool(meta.get("autoplay", self.config.get("ai_autoplay", True))), bool(meta.get("presentation_sync")),
                     tuple((meta.get("resource_loading") or {}).get("ready", [])), self.resources_pending(meta))
            if stamp != meta.get("public_stamp"):
                meta["public_stamp"] = stamp
                meta["public_revision"] = meta.get("public_revision", 0) + 1
                meta["changed"].notify_all()
            prompt_id = str((first.get("prompt") or {}).get("id", ""))
            if clock and meta.get("clock_public_prompt") != prompt_id:
                meta["clock_public_prompt"] = prompt_id
                meta["clock_prompt_revision"] = meta["public_revision"]
                meta["clock_prompt_until"] = (time.monotonic() + self.PRESENTATION_LEASE_SECONDS
                                              if meta.get("presentation_sync") else 0.0)
                meta["clock_prompt_connected"] = False
            if clock:
                # Animation readiness belongs to the stable prompt revision;
                # AI-status-only revisions do not hide a presented decision.
                loser = self.update_duel_clock(meta, first, meta["public_revision"])
                if loser and first.get("status") == "playing":
                    self.forfeit_match_clock(duel_id, loser)
                    return self.state(duel_id, uid)
            clock_state = clock.snapshot() if clock else None
            if clock_state:
                clock_state.update(prompt_id=(first.get("prompt") or {}).get("id"),
                                   prompt_revision=meta.get("clock_prompt_revision"))
            clock_version = clock_state["version"] if clock_state else None
            if clock_version != meta.get("clock_version"):
                meta["clock_version"] = clock_version
                meta["changed"].notify_all()
                self.maintenance_changed.set()
            for owner, state in states.items():
                loading = self.resource_loading_state(meta, owner)
                if loading is not None:
                    state["resource_loading"] = loading
                if clock_state:
                    state["clock"] = clock_state
                state["revision"] = meta["public_revision"]
                state["ai_status"]["running"] = visible_running
                self.publish_ai_note(state, owner, meta)
            for owner, state in states.items():
                self.capture_replay(meta, owner, state)
            if not meta.get("settled") and (stamp != meta.get("persisted_stamp")
                    or clock_version != meta.get("persisted_clock_version")):
                self.persist_room(duel_id)
                meta["persisted_stamp"] = stamp
                meta["persisted_clock_version"] = clock_version
            for owner, state in states.items():
                history = self.capture_replay(meta, owner, state)
                if state.get("status") in ("finished", "ended", "complete", "error"):
                    self.matchmaker.finish(duel_id)
                    if history["recorded_revision"] is None:
                        replay = replay_frame(state)
                        self.restore_replay_identity(meta, replay)
                        replay["frames"] = history["frames"]
                        replay["frames_truncated"] = history["truncated"]
                        # Only the viewer's own or explicitly controlled AI's
                        # original deck is retained. Online opponents remain
                        # unknown even after game end.
                        replay["decks"] = meta.get("owner_decks", {}).get(owner, [])
                        self.storage.record_duel(duel_id, owner, replay)
                        history["recorded_revision"] = state.get("revision")
            if first.get("status") in ("finished", "ended", "complete", "error") and not meta.get("settled"):
                self.storage.settle_duel(duel_id, self.duel_outcomes(meta, first))
                meta["settled"] = True
                meta["finished_at"] = time.monotonic()
                # Keep every perspective until settlement commits. A failed
                # transaction must still have complete recovery/replay input.
                for history in meta.get("replay", {}).values():
                    history["frames"] = []; history["sizes"] = []; history["bytes"] = 0
            if spectator:
                public = self.spectator_viewer_state(duel_id, uid, meta)
                public['revision'] = meta['public_revision']
                if clock_state: public['clock'] = clock_state
                loading = self.resource_loading_state(meta, uid)
                if loading is not None: public['resource_loading'] = loading
                return public
            return states[uid]

    def respond(self, duel_id, uid, body):
        strict_fields(body, ("prompt_id", "action_ids", "revision", "browser_ai"))
        if "browser_ai" in body and type(body["browser_ai"]) is not bool:
            raise ApiError("browser_ai 需为布尔值")
        action_ids = body.get("action_ids")
        if not isinstance(action_ids, list) or len(action_ids) > 65535 or any(type(value) not in (str, int) or isinstance(value, str) and len(value) > 80 for value in action_ids):
            raise ApiError("action_ids 必须是合法动作编号数组")
        with self.duel_lock:
            self.require_duel_player(duel_id, uid)
            state = self.state(duel_id, uid)
            if self.resources_pending(self.duel_meta[duel_id]):
                raise ApiError("双方正在加载对战资源，请等待加载完成", 409)
            prompt = self.input_prompt(state, uid, body)
            # SelectCounter carries a uint16 quantity but serializes one uint16
            # per candidate. Repeated IDs may therefore exceed the ordinary
            # request limit while the native response is only a few bytes.
            if prompt.get('kind') != 22 and len(action_ids) > 4096:
                raise ApiError("action_ids 必须是合法动作编号数组")
            meta = self.duel_meta[duel_id]
            browser_ai = body.get("browser_ai", False)
            if browser_ai and (meta["ai_routes"].get(prompt["player"]) != "browser" or self.ai_paused_for(meta, prompt["player"])):
                raise ApiError("当前不能提交浏览器 AI 动作", 409)
            own_player = self.own_ai_player(state)
            if own_player and prompt["player"] != own_player and not browser_ai:
                raise ApiError("只能接管我方 AI 的操作", 403)
            if (meta.get("autoplay", self.config.get("ai_autoplay", True)) and not self.ai_paused_for(meta, prompt["player"])
                    and meta["ai_routes"].get(prompt["player"]) in ("builtin", "server", "cpu")):
                raise ApiError("请先暂停 AI，再接管此分身的操作", 409)
            if prompt["player"] in meta["ai_routes"] and not self.ai_paused_for(meta, prompt["player"]) and self.presentation_delay(meta, state["revision"]) > 0:
                raise ApiError("请等待当前演出完成，再提交 AI 动作", 409)
            # durable_command publishes native retry/error transitions too.
            self.durable_command(duel_id, uid, "respond", str(prompt["id"]), action_ids)
            return self.state(duel_id, uid)

    @staticmethod
    def input_prompt(state, uid, body):
        if "revision" in body:
            revision = body["revision"]
            if type(revision) is not int or revision < 0:
                raise ApiError("revision 需为非负整数")
            if revision != state["revision"]:
                raise ApiError("对战状态已更新，请按当前提示重新选择", 409)
        prompt_id = body.get("prompt_id")
        if type(prompt_id) not in (str, int) or len(str(prompt_id)) > 120:
            raise ApiError("prompt_id 格式不正确")
        prompt = state.get("prompt")
        if state.get("status") != "playing" or not prompt or str(prompt.get("id")) != str(prompt_id):
            raise ApiError("操作提示已过期，请刷新对战", 409)
        if prompt.get("controller") != uid:
            raise ApiError("尚未轮到你操作此提示", 403)
        return prompt

    def ai(self, duel_id, uid, body, session_token=None):
        strict_fields(body, ("prompt_id", "revision"))
        with self.duel_lock:
            self.require_duel_player(duel_id, uid)
            state = self.state(duel_id, uid)
            meta = self.duel_meta[duel_id]
            if self.resources_pending(meta):
                raise ApiError("双方正在加载对战资源，请等待加载完成", 409)
            if meta.get("autoplay", self.config.get("ai_autoplay", True)) and meta["ai_routes"]:
                # Old browsers may still ask for each step. The server worker
                # already owns those prompts; return its latest state harmlessly.
                prompt = state.get("prompt") or {}
                if meta["ai_routes"].get(prompt.get("player")) != "browser":
                    return state
            prompt = self.input_prompt(state, uid, body)
            ai_player = next((p for p in state["players"] if p["id"] == prompt.get("player")), {})
            if not ai_player.get("ai") and not str(prompt.get("player", "")).startswith("ai:"):
                raise ApiError("当前需要你亲自选择动作", 409)
            if self.duel_meta[duel_id]["ai_routes"].get(prompt["player"]) == "browser":
                raise ApiError("此分身的 AI 由浏览器运行，请在本地完成请求", 409)
            ai_config = self.config["ai"]
            ai_route = meta["ai_routes"].get(prompt["player"])
            watched_player = self.viewer_player(state, uid)
            profile = self.duel_meta[duel_id]["profiles"].get(prompt["player"], {})
            if hasattr(self.engine, "ai_context"):
                state = self.engine.ai_context(duel_id, uid)
            else:
                state = self.engine.snapshot(duel_id, uid)
            state["revision"] = self.duel_meta[duel_id]["public_revision"]
        # A slow model must not stop other rooms. Prompt revision is checked again after I/O.
        try:
            if ai_config.get("base_url") and ai_route != "builtin":
                action_ids, note = model_decision(ai_config, state, profile,
                                                  quota=self.ai_quota, user_id=uid,
                                                  validate=lambda ids: self.validate_ai_decision(duel_id,uid,prompt["id"],ids,session_token=session_token))
            else:
                action_ids = default_decision(state["prompt"])
                note = "内置对战策略"
        except Exception as error:
            if prompt["player"] != watched_player:
                raise ApiError("AI 操作失败，请重试。", error.status if isinstance(error, ApiError) else 502) from None
            raise
        with self.duel_lock:
            if session_token is not None:
                session_user = self.storage.session_user(session_token)
                if not session_user or session_user["id"] != uid:
                    raise ApiError("当前登录已失效，AI 操作已取消", 401)
            current = self.wait_ai_presentation(duel_id, uid, state["revision"], prompt["id"], session_token=session_token)
            if current is None:
                raise ApiError("AI 提示已过期，请刷新对战", 409)
            self.durable_command(duel_id, uid, "respond", str(prompt["id"]), action_ids)
            meta["ai_note"] = note[:240]
            meta["ai_note_player"] = prompt["player"]
            meta["ai_note_prompt_id"] = prompt["id"]
            return self.state(duel_id, uid)
