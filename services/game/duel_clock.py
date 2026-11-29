"""Response clocks for live native duels.

MDPro3/YGOSharp replenishes both players' clocks at every new turn and charges
only the player whose response the core is waiting for. A monotonic clock owns
the live budget; a wall timestamp allows a running clock to survive recovery.
The room lifecycle serializes access to this object with its duel lock.
"""
from __future__ import annotations

import math
import time


DEFAULT_MATCH_TIME_LIMIT = 300
TIME_CONFIRM_GRACE_SECONDS = 10


def can_increase_time(prompt, action_ids):
    """Mirror libygoserver's ResponseTimeRefresh for validated choices.

    Native action IDs are resolved from the current player's prompt; labels and
    browser-provided action kinds never decide whether a response earns time.
    """
    if not isinstance(prompt, dict):
        return False
    kind = prompt.get("kind")
    if type(kind) is not int:
        return False
    if kind in (1, 26):
        return False
    if kind not in (10, 11, 16):
        return True
    selected_ids = {str(value) for value in action_ids}
    selected = [action for action in prompt.get("actions", ())
                if str(action.get("id")) in selected_ids]
    if len(selected) != 1:
        return False
    action_kind = selected[0].get("kind")
    if kind == 10:
        return action_kind in ("activate", "attack")
    if kind == 11:
        return action_kind in ("summon", "special", "position", "set", "set_spell", "activate")
    return action_kind == "activate"


class DuelClock:
    """Keep millisecond budgets without granting time for prompt transitions.

    ``update`` takes a native viewer snapshot. Call ``stop`` only after a valid
    response has been checked, before persistence/core processing. Calling
    ``update`` with the next prompt resumes that player's remaining budget.
    Each turn also supplies independent finite animation-confirmation and
    response-increase allowances, following modern MDPro3's libygoserver.
    Enforced clocks latch a timeout until the room records the native result.
    Advisory clocks stay at zero and continue accepting responses until the
    next native turn replenishes both players' budgets.
    """

    def __init__(self, player_ids, limit_seconds=DEFAULT_MATCH_TIME_LIMIT, *,
                 enforced=True, checkpoint=None, now=time.monotonic, wall=time.time):
        self.player_ids = tuple(player_ids)
        if (len(self.player_ids) != 2 or
                any(not isinstance(player, str) or not player for player in self.player_ids) or
                len(set(self.player_ids)) != 2):
            raise ValueError("A duel clock requires two distinct player IDs")
        self.limit_seconds = self._number(limit_seconds, "time limit")
        if self.limit_seconds <= 0:
            raise ValueError("The time limit must be positive")
        if type(enforced) is not bool:
            raise ValueError("Invalid duel clock enforcement")
        self.enforced = enforced
        self._now, self._wall = now, wall
        self._remaining = {player: self.limit_seconds * 1000 for player in self.player_ids}
        self._confirmation_remaining = dict(self._remaining)
        self._increase_remaining = {player: int(self.limit_seconds) for player in self.player_ids}
        self._active_player = None
        self._anchor = None
        self._turn = 0
        self._prompt_id = None
        self._prompt_elapsed_ms = 0.0
        self._prompt_confirmed = False
        self._pause_reason = None
        self._timeout_player = None
        self._version = 0
        if checkpoint is not None:
            self._restore(checkpoint)

    @staticmethod
    def _number(value, label):
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            raise ValueError(f"Invalid duel clock {label}")
        return float(value)

    def _restore(self, saved):
        if (not isinstance(saved, dict) or saved.get("format") != 1 or
                saved.get("player_ids") != list(self.player_ids) or
                saved.get("limit_seconds") != self.limit_seconds or
                saved.get("enforced", True) is not self.enforced):
            raise ValueError("The saved duel clock does not match this room")
        remaining = saved.get("remaining_ms")
        if not isinstance(remaining, dict) or set(remaining) != set(self.player_ids):
            raise ValueError("Invalid saved duel clock balances")
        confirmation = saved.get("confirmation_remaining_ms")
        increases = saved.get("increase_remaining")
        if (not isinstance(confirmation, dict) or set(confirmation) != set(self.player_ids) or
                not isinstance(increases, dict) or set(increases) != set(self.player_ids)):
            raise ValueError("Invalid saved duel clock response budgets")
        for player in self.player_ids:
            value = self._number(remaining[player], "balance")
            grace = self._number(confirmation[player], "confirmation balance")
            increase = increases[player]
            if (not 0 <= value <= self.limit_seconds * 1000 or
                    not 0 <= grace <= self.limit_seconds * 2000 or
                    type(increase) is not int or not 0 <= increase <= int(self.limit_seconds)):
                raise ValueError("Invalid saved duel clock balance")
            self._remaining[player], self._confirmation_remaining[player] = value, grace
            self._increase_remaining[player] = increase
        turn, version = saved.get("turn"), saved.get("version")
        if (type(turn) is not int or turn < 0 or
                type(version) is not int or version < 0):
            raise ValueError("Invalid saved duel clock turn/version")
        active, timeout = saved.get("active_player"), saved.get("timeout_player")
        if (active is not None and active not in self.player_ids or
                timeout is not None and timeout not in self.player_ids or
                timeout is not None and (active is not None or not self.enforced)):
            raise ValueError("Invalid saved duel clock player")
        prompt_id = saved.get("prompt_id")
        if prompt_id is not None and not isinstance(prompt_id, (str, int)):
            raise ValueError("Invalid saved duel clock prompt")
        elapsed = self._number(saved.get("prompt_elapsed_ms"), "prompt elapsed time")
        confirmed = saved.get("prompt_confirmed")
        if elapsed < 0 or type(confirmed) is not bool:
            raise ValueError("Invalid saved duel clock confirmation")
        pause_reason = saved.get("pause_reason")
        if pause_reason not in (None, "presentation", "ai", "resources"):
            raise ValueError("Invalid saved duel clock pause")
        saved_at = self._number(saved.get("saved_at"), "timestamp")
        if saved_at < 0:
            raise ValueError("Invalid saved duel clock timestamp")
        self._turn, self._version = turn, version
        self._prompt_id, self._pause_reason = prompt_id, pause_reason
        self._prompt_elapsed_ms, self._prompt_confirmed = elapsed, confirmed
        self._timeout_player, self._active_player = timeout, active
        if active is not None:
            # Restarting must not grant a fresh decision budget. Wall time is
            # used only here; NTP/user clock changes never affect a live duel.
            elapsed_ms = max(0.0, self._wall() - saved_at) * 1000
            self._remaining[active] = max(0.0, self._remaining[active] - elapsed_ms)
            self._prompt_elapsed_ms += elapsed_ms
            self._anchor = self._now()
            self._settle()

    def _settle(self, at=None):
        if self._active_player is None or self._timeout_player is not None:
            return self._timeout_player
        current = self._now() if at is None else self._number(at, "server receipt time")
        elapsed_ms = max(0.0, current - self._anchor) * 1000
        self._anchor = max(self._anchor, current)
        player = self._active_player
        previous_remaining = self._remaining[player]
        self._prompt_elapsed_ms += elapsed_ms
        self._remaining[player] = max(0.0, self._remaining[player] - elapsed_ms)
        if self._remaining[player] <= 0:
            if self.enforced:
                self._timeout_player = player
                self._active_player = self._anchor = self._pause_reason = None
                self._version += 1
            elif previous_remaining > 0:
                # An advisory deadline is observable once, but never blocks
                # native input or wakes the room repeatedly at a zero delay.
                self._version += 1
        return self._timeout_player

    def _transition(self, active, pause_reason=None):
        previous = self._active_player
        if (active, pause_reason) != (self._active_player, self._pause_reason):
            self._version += 1
        self._active_player, self._pause_reason = active, pause_reason
        if active is None:
            self._anchor = None
        elif active != previous:
            self._anchor = self._now()

    def update(self, state, ready=True, pause_reason="presentation"):
        """Charge the current responder, then follow a new native prompt.

        A timeout is checked before any new-turn reset, so an overdue response
        cannot revive a player. ``ready=False`` is an optional, server-owned
        resources/presentation/AI pause; a browser's own timestamps are never consumed here.
        """
        if pause_reason not in ("presentation", "ai", "resources"):
            raise ValueError("Invalid duel clock pause")
        loser = self._settle()
        if loser is not None:
            return loser
        if state.get("status") != "playing":
            self._transition(None)
            return None
        turn = state.get("turn", 0)
        if type(turn) is not int or turn < 0:
            raise ValueError("Invalid native duel turn")
        if turn < self._turn:
            return None
        if turn > self._turn:
            self._turn = turn
            self._remaining = {player: self.limit_seconds * 1000 for player in self.player_ids}
            self._confirmation_remaining = dict(self._remaining)
            self._increase_remaining = {player: int(self.limit_seconds) for player in self.player_ids}
            self._prompt_elapsed_ms, self._prompt_confirmed = 0.0, False
            self._version += 1
        prompt = state.get("prompt") or {}
        prompt_id = prompt.get("id")
        if prompt_id != self._prompt_id:
            self._prompt_id = prompt_id
            self._prompt_elapsed_ms, self._prompt_confirmed = 0.0, False
            self._version += 1
        player = prompt.get("player")
        if player not in self.player_ids:
            self._transition(None)
        elif not ready:
            self._transition(None, pause_reason)
        else:
            self._transition(player)
            # Enforced recovery must still reject a paused zero balance.
            self._settle()
        return self._timeout_player

    def confirm(self, player_id, prompt_id):
        """Apply one finite TIME_CONFIRM animation/network allowance.

        A prompt acknowledged in under ten seconds can refund that elapsed time
        only while the player's independent turn allowance covers it. Late or
        duplicate confirmations cannot refresh the deadline or revive a loser.
        """
        loser = self._settle()
        if loser is not None:
            return loser
        if (player_id != self._active_player or prompt_id != self._prompt_id or
                self._prompt_confirmed or
                not self.enforced and self._remaining[player_id] <= 0):
            return None
        self._prompt_confirmed = True
        elapsed = self._prompt_elapsed_ms
        if (elapsed < TIME_CONFIRM_GRACE_SECONDS * 1000 and
                self._confirmation_remaining[player_id] >= elapsed):
            self._confirmation_remaining[player_id] -= elapsed
            self._remaining[player_id] = min(self.limit_seconds * 1000,
                                              self._remaining[player_id] + elapsed)
        self._version += 1
        return None

    def receipt_time(self):
        """Sample the server monotonic clock before validating received input."""
        return self._now()

    def stop(self, increase=False, *, at=None):
        """Stop valid input at server receipt; exclude its later processing."""
        loser = self._settle(at)
        if loser is None:
            player = self._active_player
            if (increase and player is not None and self._increase_remaining[player] > 0 and
                    self._remaining[player] < self.limit_seconds * 1000 and
                    (self.enforced or self._remaining[player] > 0)):
                self._remaining[player] = min(self.limit_seconds * 1000,
                                              self._remaining[player] + 1000)
                self._confirmation_remaining[player] += 1000
                self._increase_remaining[player] -= 1
                self._version += 1
            self._transition(None)
        return loser

    def seconds_until_timeout(self):
        """Return the active deadline delay, zero for a latched timeout."""
        if self._settle() is not None:
            return 0.0
        if self._active_player is None or not self.enforced and self._remaining[self._active_player] <= 0:
            return None
        return self._remaining[self._active_player] / 1000

    def snapshot(self):
        """Sample public balances; ticking alone does not change version."""
        self._settle()
        return {
            "enabled": True,
            "enforced": self.enforced,
            "limit_seconds": self.limit_seconds,
            "remaining_ms": {player: int(value) for player, value in self._remaining.items()},
            "active_player": self._active_player,
            "turn": self._turn,
            "version": self._version,
            "sampled_at": int(self._wall() * 1000),
            "pause_reason": self._pause_reason,
        }

    def checkpoint(self, *, at=None):
        """Copy durable state; no process-local monotonic anchor is serialized.

        ``saved_at`` is Unix seconds. Fractional millisecond balances are kept
        here so frequent durability writes do not round away a player's time.
        """
        self._settle(at)
        return {
            "format": 1,
            "player_ids": list(self.player_ids),
            "limit_seconds": self.limit_seconds,
            "enforced": self.enforced,
            "remaining_ms": dict(self._remaining),
            "confirmation_remaining_ms": dict(self._confirmation_remaining),
            "increase_remaining": dict(self._increase_remaining),
            "active_player": self._active_player,
            "turn": self._turn,
            "prompt_id": self._prompt_id,
            "prompt_elapsed_ms": self._prompt_elapsed_ms,
            "prompt_confirmed": self._prompt_confirmed,
            "version": self._version,
            "pause_reason": self._pause_reason,
            "timeout_player": self._timeout_player,
            "saved_at": self._wall(),
        }
