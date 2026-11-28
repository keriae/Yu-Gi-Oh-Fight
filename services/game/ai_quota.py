"""Persistent AI token budgets and one-use redemption codes.

The SQL mixin uses the adapters' account transaction boundary. SQLite takes a
write transaction and MySQL locks the stable player row before touching a
budget; requests and redemptions therefore share the same concurrency rules.
"""
from __future__ import annotations

from datetime import datetime, timedelta
import hashlib
import re
import secrets
import time
from zoneinfo import ZoneInfo

from .validation import ApiError, strict_fields


MAX_TOKENS = 1_000_000_000_000
QUOTA_DEFAULTS = {"daily_limit_tokens": 50_000_000, "timezone": "Asia/Shanghai",
                  "reservation_seconds": 600, "admin_usernames": [], "admin_accounts": []}


def quota_schema(mysql=False):
    """Only additive DDL; existing player resources remain intact."""
    identity = "VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin" if mysql else "TEXT"
    identifier = "CHAR(32) CHARACTER SET ascii COLLATE ascii_bin" if mysql else "TEXT"
    digest = "CHAR(64) CHARACTER SET ascii COLLATE ascii_bin" if mysql else "TEXT"
    day = "CHAR(10) CHARACTER SET ascii COLLATE ascii_bin" if mysql else "TEXT"
    text = "VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin" if mysql else "TEXT"
    integer = "BIGINT" if mysql else "INTEGER"
    suffix = " ENGINE=InnoDB" if mysql else ""
    return [
        f"""CREATE TABLE IF NOT EXISTS ai_accounts (
            user_id {identity} PRIMARY KEY,
            balance_tokens {integer} NOT NULL DEFAULT 0,
            total_used_tokens {integer} NOT NULL DEFAULT 0,
            updated_at {integer} NOT NULL,
            FOREIGN KEY(user_id) REFERENCES users(id)){suffix}""",
        f"""CREATE TABLE IF NOT EXISTS ai_daily_usage (
            user_id {identity} NOT NULL, day {day} NOT NULL,
            used_tokens {integer} NOT NULL DEFAULT 0,
            reserved_tokens {integer} NOT NULL DEFAULT 0,
            PRIMARY KEY(user_id,day), FOREIGN KEY(user_id) REFERENCES users(id)){suffix}""",
        f"""CREATE TABLE IF NOT EXISTS ai_reservations (
            id {identifier} PRIMARY KEY, user_id {identity} NOT NULL,
            request_key {digest}, day {day} NOT NULL,
            daily_limit_tokens {integer} NOT NULL,
            reserved_tokens {integer} NOT NULL,
            free_tokens {integer} NOT NULL, balance_tokens {integer} NOT NULL,
            actual_tokens {integer} NOT NULL DEFAULT 0,
            status {text} NOT NULL,
            created_at {integer} NOT NULL, expires_at {integer} NOT NULL,
            UNIQUE(user_id,request_key),
            {"INDEX ai_reservations_expiry(user_id,status,expires_at)," if mysql else ""}
            FOREIGN KEY(user_id) REFERENCES users(id)){suffix}""",
        f"""CREATE TABLE IF NOT EXISTS ai_redemption_codes (
            id {identifier} PRIMARY KEY, code_hash {digest} NOT NULL UNIQUE,
            hint {text} NOT NULL, tokens {integer} NOT NULL,
            created_by {identity} NOT NULL, created_at {integer} NOT NULL,
            expires_at {integer} NOT NULL, revoked_at {integer} NOT NULL DEFAULT 0,
            revoked_by {identity}, redeemed_by {identity}, redeemed_at {integer} NOT NULL DEFAULT 0,
            {"INDEX ai_redemption_created(created_at)," if mysql else ""}
            FOREIGN KEY(created_by) REFERENCES users(id),
            FOREIGN KEY(revoked_by) REFERENCES users(id),
            FOREIGN KEY(redeemed_by) REFERENCES users(id)){suffix}""",
    ]


class QuotaStorageMixin:
    """Portable persistence methods; adapters supply _quota_transaction."""

    def quota_identity(self, user_id):
        with self.connection() as db:
            row = db.execute("SELECT id,username FROM users WHERE id=?", (user_id,)).fetchone()
            return dict(row) if row else None

    def quota_identity_for_username(self, username):
        with self.connection() as db:
            row = db.execute("SELECT id,username FROM users WHERE username=?", (username,)).fetchone()
            return dict(row) if row else None

    @staticmethod
    def _quota_account(db, user_id, now):
        row = db.execute("SELECT * FROM ai_accounts WHERE user_id=?", (user_id,)).fetchone()
        if not row:
            db.execute("INSERT INTO ai_accounts VALUES (?,?,?,?)", (user_id, 0, 0, now))
            return {"user_id": user_id, "balance_tokens": 0, "total_used_tokens": 0}
        return dict(row)

    @staticmethod
    def _quota_day(db, user_id, day):
        row = db.execute("SELECT * FROM ai_daily_usage WHERE user_id=? AND day=?", (user_id, day)).fetchone()
        if not row:
            db.execute("INSERT INTO ai_daily_usage VALUES (?,?,?,?)", (user_id, day, 0, 0))
            return {"used_tokens": 0, "reserved_tokens": 0}
        return dict(row)

    def _quota_current_day(self, db, user_id, day, limit):
        usage = self._quota_day(db, user_id, day)
        account = db.execute("SELECT balance_tokens FROM ai_accounts WHERE user_id=?", (user_id,)).fetchone()
        reserved = db.execute("SELECT coalesce(sum(balance_tokens),0) AS tokens FROM ai_reservations WHERE user_id=? AND status=?",
                              (user_id, "active")).fetchone()["tokens"]
        # An over-estimate can temporarily borrow money held by another
        # request. Only actual net debt (including those held funds) may use a
        # new day's allowance; otherwise refunds could turn daily tokens into
        # permanent credit. Revisit existing day rows for late old-day usage.
        debt = max(0, -(account["balance_tokens"] + reserved))
        carry = min(max(0, limit - usage["used_tokens"]), debt)
        if carry:
            db.execute("UPDATE ai_daily_usage SET used_tokens=used_tokens+? WHERE user_id=? AND day=?", (carry, user_id, day))
            db.execute("UPDATE ai_accounts SET balance_tokens=balance_tokens+? WHERE user_id=?", (carry, user_id))
            usage = dict(usage, used_tokens=usage["used_tokens"] + carry)
        return usage

    @staticmethod
    def _quota_refund(db, row, now):
        db.execute("UPDATE ai_daily_usage SET reserved_tokens=reserved_tokens-? WHERE user_id=? AND day=?",
                   (row["free_tokens"], row["user_id"], row["day"]))
        db.execute("UPDATE ai_accounts SET balance_tokens=balance_tokens+?,updated_at=? WHERE user_id=?",
                   (row["balance_tokens"], now, row["user_id"]))

    def _quota_expire(self, db, user_id, now):
        rows = db.execute("SELECT * FROM ai_reservations WHERE user_id=? AND status=? AND expires_at<=?",
                          (user_id, "active", now)).fetchall()
        for row in rows:
            self._quota_refund(db, row, now)
            db.execute("UPDATE ai_reservations SET status=? WHERE id=?", ("expired", row["id"]))

    def quota_summary(self, user_id, day, limit, now):
        with self._quota_transaction(user_id) as db:
            self._quota_account(db, user_id, now)
            self._quota_expire(db, user_id, now)
            usage = self._quota_current_day(db, user_id, day, limit)
            account = self._quota_account(db, user_id, now)
            reserved = db.execute("SELECT coalesce(sum(balance_tokens),0) AS tokens FROM ai_reservations WHERE user_id=? AND status=?",
                                  (user_id, "active")).fetchone()["tokens"]
        remaining = max(0, limit - usage["used_tokens"] - usage["reserved_tokens"])
        return {"daily_limit_tokens": limit, "daily_used_tokens": usage["used_tokens"],
                "daily_reserved_tokens": usage["reserved_tokens"], "daily_remaining_tokens": remaining,
                "balance_tokens": max(0, account["balance_tokens"]), "balance_reserved_tokens": int(reserved),
                "debt_tokens": max(0, -(account["balance_tokens"] + reserved)),
                "total_remaining_tokens": max(0, remaining + account["balance_tokens"]),
                "total_used_tokens": account["total_used_tokens"]}

    def quota_reserve(self, user_id, tokens, request_key, day, limit, now, expires_at):
        with self._quota_transaction(user_id) as db:
            self._quota_account(db, user_id, now)
            self._quota_expire(db, user_id, now)
            if request_key:
                old = db.execute("SELECT id,status,reserved_tokens FROM ai_reservations WHERE user_id=? AND request_key=?",
                                 (user_id, request_key)).fetchone()
                if old:
                    if old["reserved_tokens"] != tokens or old["status"] != "active":
                        raise ApiError("此模型请求已结束，请使用新的请求编号", 409)
                    return old["id"]
            usage = self._quota_current_day(db, user_id, day, limit)
            account = self._quota_account(db, user_id, now)
            remaining = max(0, limit - usage["used_tokens"] - usage["reserved_tokens"])
            if remaining + account["balance_tokens"] < tokens:
                raise ApiError("服务端 AI 额度不足，请兑换额度或等待每日额度刷新", 429)
            free = min(tokens, remaining)
            paid = tokens - free
            reservation_id = secrets.token_hex(16)
            db.execute("UPDATE ai_daily_usage SET reserved_tokens=reserved_tokens+? WHERE user_id=? AND day=?", (free, user_id, day))
            db.execute("UPDATE ai_accounts SET balance_tokens=balance_tokens-?,updated_at=? WHERE user_id=?", (paid, now, user_id))
            db.execute("""INSERT INTO ai_reservations
                (id,user_id,request_key,day,daily_limit_tokens,reserved_tokens,free_tokens,balance_tokens,actual_tokens,status,created_at,expires_at)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                (reservation_id, user_id, request_key, day, limit, tokens, free, paid, 0, "active", now, expires_at))
            return reservation_id

    def quota_finish(self, reservation_id, actual_tokens, now):
        # The first read finds its account; the transaction re-reads after
        # locking that account, including when another worker just finished it.
        with self.connection() as db:
            found = db.execute("SELECT user_id FROM ai_reservations WHERE id=?", (reservation_id,)).fetchone()
        if not found:
            raise ApiError("找不到此模型额度预留", 404)
        with self._quota_transaction(found["user_id"]) as db:
            row = db.execute("SELECT * FROM ai_reservations WHERE id=?", (reservation_id,)).fetchone()
            if row["status"] in ("settled", "released") or row["status"] == "expired" and actual_tokens is None:
                return {"id": reservation_id, "status": row["status"], "actual_tokens": row["actual_tokens"]}
            if row["status"] == "active":
                self._quota_refund(db, row, now)
            status = "released" if actual_tokens is None else "settled"
            actual = 0 if actual_tokens is None else actual_tokens
            if actual:
                usage = self._quota_day(db, row["user_id"], row["day"])
                # Provider usage is real expenditure; other requests' estimates
                # must not turn still-unused free tokens into permanent debt.
                # Overshoot can temporarily make used+reserved exceed the cap;
                # reserve/summary keep that free budget unavailable meanwhile.
                free = min(actual, max(0, row["daily_limit_tokens"] - usage["used_tokens"]))
                db.execute("UPDATE ai_daily_usage SET used_tokens=used_tokens+? WHERE user_id=? AND day=?", (free, row["user_id"], row["day"]))
                db.execute("UPDATE ai_accounts SET balance_tokens=balance_tokens-?,total_used_tokens=total_used_tokens+?,updated_at=? WHERE user_id=?",
                           (actual - free, actual, now, row["user_id"]))
            db.execute("UPDATE ai_reservations SET status=?,actual_tokens=? WHERE id=?", (status, actual, reservation_id))
            return {"id": reservation_id, "status": status, "actual_tokens": actual}

    def quota_create_code(self, creator_id, code_id, code_hash, hint, tokens, now, expires_at):
        with self._quota_transaction(creator_id) as db:
            db.execute("""INSERT INTO ai_redemption_codes
                (id,code_hash,hint,tokens,created_by,created_at,expires_at) VALUES (?,?,?,?,?,?,?)""",
                (code_id, code_hash, hint, tokens, creator_id, now, expires_at))
            row = db.execute("SELECT * FROM ai_redemption_codes WHERE id=?", (code_id,)).fetchone()
        return dict(row)

    def quota_list_codes(self):
        with self.connection() as db:
            return [dict(row) for row in db.execute("SELECT * FROM ai_redemption_codes ORDER BY created_at DESC,id DESC LIMIT 100").fetchall()]

    def quota_revoke_code(self, admin_id, code_id, now):
        with self._quota_transaction(admin_id) as db:
            row = self._quota_code(db, "id", code_id)
            if not row:
                raise ApiError("找不到此兑换码", 404)
            if row["redeemed_by"]:
                raise ApiError("此兑换码已经兑换，不能停用", 409)
            if not row["revoked_at"]:
                db.execute("UPDATE ai_redemption_codes SET revoked_at=?,revoked_by=? WHERE id=?", (now, admin_id, code_id))
                row = dict(row, revoked_at=now, revoked_by=admin_id)
        return dict(row)

    def quota_redeem(self, user_id, code_hash, now):
        with self._quota_transaction(user_id) as db:
            row = self._quota_code(db, "code_hash", code_hash)
            if not row:
                raise ApiError("兑换码无效，请检查后重试", 404)
            if row["redeemed_by"]:
                raise ApiError("此兑换码已经兑换", 409)
            if row["revoked_at"] or row["expires_at"] <= now:
                raise ApiError("此兑换码已过期或停用", 410)
            account = self._quota_account(db, user_id, now)
            reserved = db.execute("SELECT coalesce(sum(balance_tokens),0) AS tokens FROM ai_reservations WHERE user_id=? AND status=?",
                                  (user_id, "active")).fetchone()["tokens"]
            if account["balance_tokens"] + reserved + row["tokens"] > MAX_TOKENS:
                raise ApiError("兑换后额度超过账户上限", 409)
            db.execute("UPDATE ai_redemption_codes SET redeemed_by=?,redeemed_at=? WHERE id=?", (user_id, now, row["id"]))
            db.execute("UPDATE ai_accounts SET balance_tokens=balance_tokens+?,updated_at=? WHERE user_id=?", (row["tokens"], now, user_id))
            return row["tokens"]


class AIQuota:
    """Application facade; API callers never receive model credentials."""
    def __init__(self, storage, config):
        self.storage = storage
        self.config = dict(QUOTA_DEFAULTS, **config.get("ai_quota", {}))
        self.zone = ZoneInfo(self.config["timezone"])
        # Resolve roles to identities at startup, so a later registration of
        # a previously configured name cannot acquire administrator rights.
        self.admin_ids = set()
        for account in self.config["admin_accounts"]:
            if not storage.quota_identity_for_username(account["username"]):
                from .storage import StorageConflict
                try:
                    storage.create_user(account["username"], account["password"])
                except StorageConflict:
                    # Another startup may have provisioned the same identity;
                    # never reset a pre-existing account's password.
                    if not storage.quota_identity_for_username(account["username"]):
                        raise
            self.admin_ids.add(storage.quota_identity_for_username(account["username"])["id"])
        for name in self.config["admin_usernames"]:
            identity = storage.quota_identity_for_username(name)
            if not identity:
                raise ValueError("Configured administrator does not exist; use ai_quota.admin_accounts to provision an account")
            self.admin_ids.add(identity["id"])

    def _identity(self, user):
        uid = user.get("id") if isinstance(user, dict) else user
        identity = self.storage.quota_identity(uid)
        if not identity:
            raise ApiError("登录已过期，请重新登录", 401)
        return identity

    def is_admin(self, user):
        return self._identity(user)["id"] in self.admin_ids

    def _admin(self, user):
        identity = self._identity(user)
        if identity["id"] not in self.admin_ids:
            raise ApiError("仅管理员可以管理兑换码", 403)
        return identity

    def _clock(self):
        now = int(time.time())
        local = datetime.fromtimestamp(now, self.zone)
        reset = datetime.combine(local.date() + timedelta(days=1), datetime.min.time(), self.zone)
        return now, local.date().isoformat(), int(reset.timestamp())

    @staticmethod
    def _tokens(value, allow_zero=False):
        if type(value) is not int or not (0 if allow_zero else 1) <= value <= MAX_TOKENS:
            raise ApiError("额度必须为有效的整数 Token 数量")
        return value

    def summary(self, user):
        identity = self._identity(user)
        now, day, reset = self._clock()
        result = self.storage.quota_summary(identity["id"], day, self.config["daily_limit_tokens"], now)
        return dict(result, is_admin=identity["id"] in self.admin_ids,
                    reset_at=reset, timezone=self.config["timezone"],
                    payment={"provider": "wechat", "enabled": False})

    def reserve(self, user_id, tokens, request_id=None, timeout=None):
        self._tokens(tokens)
        if request_id is not None and (not isinstance(request_id, str) or not 1 <= len(request_id) <= 128):
            raise ApiError("模型请求编号格式不正确")
        now, day, _ = self._clock()
        lifetime = self.config["reservation_seconds"]
        if timeout is not None:
            if type(timeout) not in (int, float) or not 0 < timeout <= 3600:
                raise ApiError("模型请求超时配置不正确")
            lifetime = max(lifetime, int(timeout) + 60)
        key = hashlib.sha256(request_id.encode()).hexdigest() if request_id is not None else None
        return self.storage.quota_reserve(user_id, tokens, key, day, self.config["daily_limit_tokens"], now, now + lifetime)

    def settle(self, reservation_id, actual_tokens):
        return self.storage.quota_finish(reservation_id, self._tokens(actual_tokens, allow_zero=True), int(time.time()))

    def release(self, reservation_id):
        return self.storage.quota_finish(reservation_id, None, int(time.time()))

    @staticmethod
    def _public_code(row, now):
        result = {key: row[key] for key in ("id", "hint", "tokens", "created_by", "created_at", "expires_at",
                                          "revoked_at", "revoked_by", "redeemed_by", "redeemed_at")}
        result["status"] = "redeemed" if row["redeemed_by"] else "revoked" if row["revoked_at"] else "expired" if row["expires_at"] <= now else "active"
        return result

    def create_code(self, admin_user, body):
        admin = self._admin(admin_user)
        strict_fields(body, {"tokens", "expires_days"})
        tokens = self._tokens(body.get("tokens"))
        days = body.get("expires_days", 30)
        if type(days) is not int or not 1 <= days <= 3650:
            raise ApiError("兑换码有效期需为 1–3650 天")
        now = int(time.time())
        raw = secrets.token_hex(16).upper()
        code = "YGO-" + "-".join(raw[index:index + 8] for index in range(0, 32, 8))
        digest = hashlib.sha256(("YGO" + raw).encode()).hexdigest()
        row = self.storage.quota_create_code(admin["id"], secrets.token_hex(16), digest, "YGO-****-" + raw[-8:], tokens, now, now + days * 86400)
        return dict(self._public_code(row, now), code=code)

    def list_codes(self, admin_user):
        self._admin(admin_user)
        now = int(time.time())
        return [self._public_code(row, now) for row in self.storage.quota_list_codes()]

    def revoke_code(self, admin_user, code_id):
        admin = self._admin(admin_user)
        if not isinstance(code_id, str) or not re.fullmatch(r"[a-f0-9]{32}", code_id):
            raise ApiError("兑换码编号格式不正确")
        now = int(time.time())
        return self._public_code(self.storage.quota_revoke_code(admin["id"], code_id, now), now)

    def redeem(self, user, body):
        identity = self._identity(user)
        strict_fields(body, {"code"})
        code = body.get("code")
        if not isinstance(code, str) or len(code) > 96:
            raise ApiError("兑换码格式不正确")
        normalized = re.sub(r"[\s-]", "", code).upper()
        if not re.fullmatch(r"YGO[A-F0-9]{32}", normalized):
            raise ApiError("兑换码格式不正确")
        tokens = self.storage.quota_redeem(identity["id"], hashlib.sha256(normalized.encode()).hexdigest(), int(time.time()))
        return {"redeemed_tokens": tokens, "quota": self.summary(identity)}
