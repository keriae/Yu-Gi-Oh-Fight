"""Validated server-only startup configuration; never returned to browsers."""
from __future__ import annotations

import copy
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .ai_quota import MAX_TOKENS, QUOTA_DEFAULTS

from shared.paths import ROOT
DEFAULTS = {
    "host": "0.0.0.0", "port": 8080, "data_dir": "web/data",
    "client_dir": "vendor/MDPro3-mac", "locale": "zh-CN",
    "native_library": "", "card_database": "", "appearance_dir": "",
    "script_archive": "", "resources_dir": "",
    "secure_cookies": False, "match_timeout": 90, "match_time_limit_seconds": 300,
    "max_online_users": 128, "max_duels": 32, "duel_timeout_seconds": 7200,
    "enforce_regulation": True, "duel_options": 0, "prefer_original_faces": True,
    "ai_autoplay": True, "ai_tick_seconds": 0.25,
    "cpu_command": [],
    "recovery": {"enabled": True},
    "database": {
        "driver": "mysql", "host": "127.0.0.1", "port": 3306,
        "name": "ygo_fight", "user": "ygo_fight", "password": "", "password_file": "",
        "connect_timeout": 10, "read_timeout": 30, "write_timeout": 30,
        "charset": "utf8mb4", "sqlite_path": "",
        "tls": {"enabled": False, "ca": "", "cert": "", "key": "", "verify_identity": True},
    },
    "ai": {"base_url": "", "sk": "", "model": "gpt-6.1-sol", "api": "responses", "timeout": 90,
           "max_output_tokens": 4096, "reasoning_effort": "low", "prompt_budget_tokens": 200000,
           "http_headers": {}, "extra_body": {}},
    "ai_quota": copy.deepcopy(QUOTA_DEFAULTS),
}


def _merge(target, supplied, prefix=""):
    if not isinstance(supplied, dict):
        raise ValueError(f"{prefix.rstrip('.') or 'Server configuration'} must be a JSON object")
    unknown = set(supplied) - set(target)
    if unknown:
        # Only print field names, never the rejected values (which may be secrets).
        raise ValueError(f"Unknown configuration fields in {prefix.rstrip('.') or 'server'}")
    for key, value in supplied.items():
        if prefix + key == "ai.extra_body":
            target[key] = copy.deepcopy(value)
        elif prefix + key == "ai.http_headers":
            target[key] = validate_ai_http_headers(value)
        elif isinstance(target[key], dict):
            _merge(target[key], value, prefix + key + ".")
        else:
            target[key] = value


def _boolean(value, field):
    if type(value) is not bool:
        raise ValueError(f"{field} must be a boolean")


def _integer(value, field, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{field} must be an integer between {minimum} and {maximum}")


def _text(value, field, allow_empty=False):
    if not isinstance(value, str) or (not allow_empty and not value.strip()) or any(ord(c) < 32 for c in value):
        raise ValueError(f"{field} must be a {'possibly empty ' if allow_empty else 'nonempty '}string without control characters")


def _env_bool(name):
    value = os.environ[name].strip().lower()
    if value not in ("true", "false", "1", "0"):
        raise ValueError(f"{name} must be true, false, 1 or 0")
    return value in ("true", "1")


def validate_ai_http_headers(value):
    """Validate server-only provider headers without echoing names or values."""
    if not isinstance(value, dict) or len(value) > 64:
        raise ValueError("ai.http_headers must be an object with at most 64 headers")
    seen = set()
    for name, content in value.items():
        if (not isinstance(name, str) or not re.fullmatch(r"[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}", name)
                or name.lower() in seen or not isinstance(content, str) or len(content) > 8192
                or any(ord(character) < 32 or ord(character) == 127 or ord(character) > 255 for character in content)):
            raise ValueError("ai.http_headers must contain unique valid HTTP header names and string values")
        if name.lower() in {"host", "content-length", "transfer-encoding", "connection", "cookie"}:
            raise ValueError("ai.http_headers cannot override HTTP transport headers")
        seen.add(name.lower())
    return copy.deepcopy(value)


def _path(value, field):
    _text(value, field, allow_empty=True)
    return str((ROOT / value).resolve()) if value else ""


def load_config(path=None):
    """Merge JSON and environment, validate, and resolve paths against repo root."""
    config = copy.deepcopy(DEFAULTS)
    if path:
        try:
            with open(path, encoding="utf-8") as handle:
                supplied = json.load(handle)
        except json.JSONDecodeError:
            raise ValueError("Server configuration is not valid JSON") from None
        _merge(config, supplied)

    strings = {
        "YGO_HOST": (config, "host"), "YGO_DATA_DIR": (config, "data_dir"),
        "YGO_DB_DRIVER": (config["database"], "driver"),
        "YGO_DB_HOST": (config["database"], "host"),
        "YGO_DB_NAME": (config["database"], "name"),
        "YGO_DB_USER": (config["database"], "user"),
        "YGO_DB_PASSWORD": (config["database"], "password"),
        "YGO_DB_PASSWORD_FILE": (config["database"], "password_file"),
        "YGO_DB_SQLITE_PATH": (config["database"], "sqlite_path"),
        "YGO_DB_TLS_CA": (config["database"]["tls"], "ca"),
        "YGO_DB_TLS_CERT": (config["database"]["tls"], "cert"),
        "YGO_DB_TLS_KEY": (config["database"]["tls"], "key"),
        "YGO_AI_BASE_URL": (config["ai"], "base_url"),
        "YGO_AI_SK": (config["ai"], "sk"),
        "YGO_AI_MODEL": (config["ai"], "model"),
        "YGO_AI_API": (config["ai"], "api"),
        "YGO_AI_REASONING_EFFORT": (config["ai"], "reasoning_effort"),
        "YGO_AI_QUOTA_TIMEZONE": (config["ai_quota"], "timezone"),
    }
    for name, (section, key) in strings.items():
        if name in os.environ:
            section[key] = os.environ[name]
    if "YGO_AI_HTTP_HEADERS" in os.environ:
        try:
            config["ai"]["http_headers"] = validate_ai_http_headers(json.loads(os.environ["YGO_AI_HTTP_HEADERS"]))
        except (ValueError, TypeError):
            raise ValueError("YGO_AI_HTTP_HEADERS must be a valid HTTP header JSON object") from None
    for name, section, key in (
        ("YGO_PORT", config, "port"),
        ("YGO_MATCH_TIME_LIMIT_SECONDS", config, "match_time_limit_seconds"),
        ("YGO_MAX_ONLINE_USERS", config, "max_online_users"),
        ("YGO_MAX_DUELS", config, "max_duels"),
        ("YGO_DB_PORT", config["database"], "port"),
        ("YGO_DB_CONNECT_TIMEOUT", config["database"], "connect_timeout"),
        ("YGO_DB_READ_TIMEOUT", config["database"], "read_timeout"),
        ("YGO_DB_WRITE_TIMEOUT", config["database"], "write_timeout"),
        ("YGO_AI_MAX_OUTPUT_TOKENS", config["ai"], "max_output_tokens"),
        ("YGO_AI_PROMPT_BUDGET_TOKENS", config["ai"], "prompt_budget_tokens"),
        ("YGO_AI_DAILY_LIMIT_TOKENS", config["ai_quota"], "daily_limit_tokens"),
    ):
        if name in os.environ:
            try:
                section[key] = int(os.environ[name])
            except ValueError:
                raise ValueError(f"{name} must be an integer") from None
    for name, section, key in (
        ("YGO_SECURE_COOKIES", config, "secure_cookies"),
        ("YGO_DB_TLS_ENABLED", config["database"]["tls"], "enabled"),
        ("YGO_DB_TLS_VERIFY_IDENTITY", config["database"]["tls"], "verify_identity"),
    ):
        if name in os.environ:
            section[key] = _env_bool(name)

    _text(config["host"], "host")
    _integer(config["port"], "port", 0, 65535)
    _text(config["locale"], "locale")
    if not re.fullmatch(r"[A-Za-z0-9_-]{2,32}", config["locale"]):
        raise ValueError("locale must be a locale directory name")
    for field in ("secure_cookies", "ai_autoplay", "enforce_regulation", "prefer_original_faces"):
        _boolean(config[field], field)
    if not isinstance(config['cpu_command'],list) or len(config['cpu_command'])>32:
        raise ValueError('cpu_command must be an argument array with at most 32 items')
    for argument in config['cpu_command']:
        _text(argument,'cpu_command argument')
        if len(argument)>4096: raise ValueError('cpu_command argument is too long')
    _boolean(config["recovery"]["enabled"], "recovery.enabled")
    for field, minimum, maximum in (("match_timeout", 15, 86400), ("match_time_limit_seconds", 1, 3600),
                                    ("max_online_users", 1, 10000), ("max_duels", 1, 10000),
                                    ("duel_timeout_seconds", 60, 604800), ("duel_options", 0, 0xFFFFFFFF)):
        _integer(config[field], field, minimum, maximum)
    tick = config["ai_tick_seconds"]
    if type(tick) not in (int, float) or not 0 <= tick <= 60:
        raise ValueError("ai_tick_seconds must be a number between 0 and 60")
    for field in ("data_dir", "client_dir"):
        _text(config[field], field)
    for field in ("data_dir", "client_dir", "native_library", "card_database", "appearance_dir", "script_archive", "resources_dir"):
        config[field] = _path(config[field], field)

    database = config["database"]
    if database["driver"] not in ("mysql", "sqlite"):
        raise ValueError("database.driver must be mysql or sqlite")
    _text(database["host"], "database.host")
    _integer(database["port"], "database.port", 1, 65535)
    for field in ("name", "user"):
        _text(database[field], "database." + field)
    if not re.fullmatch(r"[A-Za-z0-9_]{1,64}", database["name"]):
        raise ValueError("database.name must contain 1–64 ASCII letters, digits or underscores")
    if database["charset"] != "utf8mb4":
        raise ValueError("database.charset must be utf8mb4")
    if not isinstance(database["password"], str):
        raise ValueError("database.password must be a string")
    for field in ("connect_timeout", "read_timeout", "write_timeout"):
        _integer(database[field], "database." + field, 1, 3600)
    database["sqlite_path"] = _path(database["sqlite_path"], "database.sqlite_path") or str(Path(config["data_dir"]) / "players.sqlite3")
    password_file = _path(database["password_file"], "database.password_file")
    if password_file:
        if database["password"]:
            raise ValueError("Configure database.password or database.password_file, not both")
        try:
            database["password"] = Path(password_file).read_text(encoding="utf-8").rstrip("\r\n")
        except (OSError, UnicodeError):
            raise ValueError("Cannot read database.password_file") from None
    database["password_file"] = ""
    tls = database["tls"]
    for field in ("enabled", "verify_identity"):
        _boolean(tls[field], "database.tls." + field)
    for field in ("ca", "cert", "key"):
        tls[field] = _path(tls[field], "database.tls." + field)
        if tls[field] and not Path(tls[field]).is_file():
            raise ValueError(f"database.tls.{field} must point to an existing file")
    if bool(tls["cert"]) != bool(tls["key"]):
        raise ValueError("database.tls.cert and database.tls.key must be configured together")
    if not tls["enabled"] and any(tls[field] for field in ("ca", "cert", "key")):
        raise ValueError("database.tls.enabled must be true when TLS files are configured")

    ai = config["ai"]
    for field in ("base_url", "sk"):
        _text(ai[field], "ai." + field, allow_empty=True)
    _text(ai["model"], "ai.model")
    ai["http_headers"] = validate_ai_http_headers(ai["http_headers"])
    if ai["base_url"]:
        try:
            target = urlsplit(ai["base_url"])
        except ValueError:
            raise ValueError("ai.base_url must be a valid HTTP(S) endpoint") from None
        if target.scheme not in ("http", "https") or not target.netloc or target.username or target.password or target.query or target.fragment:
            raise ValueError("ai.base_url must be an HTTP(S) endpoint without embedded credentials, query or fragment")
    if ai["api"] not in ("responses", "chat_completions"):
        raise ValueError("ai.api must be responses or chat_completions")
    _integer(ai["timeout"], "ai.timeout", 5, 600)
    _integer(ai["max_output_tokens"], "ai.max_output_tokens", 128, 128000)
    if ai["reasoning_effort"] not in ("", "none", "minimal", "low", "medium", "high", "xhigh", "max"):
        raise ValueError("ai.reasoning_effort must be a supported reasoning effort")
    _integer(ai["prompt_budget_tokens"], "ai.prompt_budget_tokens", 8192, 2000000)
    extra = ai["extra_body"]
    protected = {"model", "input", "instructions", "text", "stream", "store", "tools", "tool_choice", "previous_response_id", "conversation", "background", "messages", "response_format"}
    if not isinstance(extra, dict) or any(not isinstance(key, str) or key.lower() in protected for key in extra):
        raise ValueError("ai.extra_body cannot override model, duel input, output format or conversation settings")
    try:
        if len(json.dumps(extra, allow_nan=False)) > 64000:
            raise ValueError()
    except (TypeError, ValueError, RecursionError):
        raise ValueError("ai.extra_body must contain a JSON object with at most 64000 characters") from None
    output_key = "max_output_tokens" if ai["api"] == "responses" else "max_completion_tokens"
    effective_output = extra.get(output_key, ai["max_output_tokens"])
    _integer(effective_output, "ai.extra_body." + output_key, 128, 128000)
    if ai["prompt_budget_tokens"] <= effective_output + 1024:
        raise ValueError("ai.prompt_budget_tokens must reserve output tokens and 1024 envelope tokens")
    quota = config["ai_quota"]
    _integer(quota["daily_limit_tokens"], "ai_quota.daily_limit_tokens", 0, MAX_TOKENS)
    _integer(quota["reservation_seconds"], "ai_quota.reservation_seconds", 60, 86400)
    _text(quota["timezone"], "ai_quota.timezone")
    try:
        ZoneInfo(quota["timezone"])
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError("ai_quota.timezone must be a valid IANA time zone") from None
    names = quota["admin_usernames"]
    if not isinstance(names, list) or len(names) > 100 or any(not isinstance(name, str) or not re.fullmatch(r"[\w.-]{2,32}", name) for name in names):
        raise ValueError("ai_quota.admin_usernames must be a list of valid player usernames")
    accounts = quota["admin_accounts"]
    if not isinstance(accounts, list) or len(accounts) > 100:
        raise ValueError("ai_quota.admin_accounts must be a list of administrator account objects")
    seen = set()
    for account in accounts:
        if not isinstance(account, dict) or set(account) != {"username", "password"}:
            raise ValueError("ai_quota.admin_accounts entries must contain username and password")
        username, password = account["username"], account["password"]
        if not isinstance(username, str) or not re.fullmatch(r"[\w.-]{2,32}", username):
            raise ValueError("ai_quota.admin_accounts username must be a valid player username")
        if not isinstance(password, str) or not 8 <= len(password) <= 128 or "\x00" in password:
            raise ValueError("ai_quota.admin_accounts password must contain 8–128 characters without NUL")
        key = username.translate(str.maketrans("ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz"))
        if key in seen:
            raise ValueError("ai_quota.admin_accounts contains duplicate usernames")
        seen.add(key)
    return config
