"""Validated account UI preferences and database-backed background images."""
from __future__ import annotations

import base64
import hashlib
from io import BytesIO
import re

from PIL import Image

from .duel import DEFAULT_DUEL_SETTINGS, normalize_duel_settings
from .validation import ApiError, safe_text


UI_FIELDS = ("current_profile_id", "deck_display_order", "card_history", "battle_settings",
             "battle_mode", "battle_profile_a_id", "battle_deck_a_id", "battle_deck_b_id",
             "cpu_opponent_id", "cpu_deck_id", "show_match_win_rate")
BACKGROUND_KIND = "player-background"
BACKGROUND_ID = "custom"
MAX_BACKGROUND_BYTES = 4 * 1024 * 1024


def ui_defaults(profile_id=""):
    return {"current_profile_id": profile_id, "deck_display_order": "construction", "card_history": [],
            "battle_settings": dict(DEFAULT_DUEL_SETTINGS), "battle_mode": "cpu",
            "battle_profile_a_id": profile_id, "battle_deck_a_id": "", "battle_deck_b_id": "",
            "cpu_opponent_id": "", "cpu_deck_id": "", "show_match_win_rate": True}


def validate_ui_value(key, value, *, deck_ids, profile_ids, cpu_ids=None):
    if key == "show_match_win_rate":
        if type(value) is not bool:
            raise ApiError("显示匹配胜率需为布尔值")
        return value
    if key in ("current_profile_id", "battle_profile_a_id", "battle_deck_a_id",
               "battle_deck_b_id", "cpu_deck_id", "cpu_opponent_id"):
        value = safe_text(value, key, 80)
        if key in ("battle_deck_a_id", "battle_deck_b_id", "cpu_deck_id"):
            allowed = deck_ids
        elif key == "cpu_opponent_id":
            allowed = cpu_ids
        else:
            allowed = profile_ids
        if value and allowed is not None and value not in allowed:
            raise ApiError("找不到账号选中的卡组或对手", 404)
        return value
    if key == "deck_display_order":
        if value not in ("construction", "type-rarity"):
            raise ApiError("卡组显示顺序不正确")
        return value
    if key == "battle_mode":
        if value not in ("cpu", "practice", "ai", "ai-vs-ai", "match"):
            raise ApiError("对战模式不正确")
        return value
    if key == "battle_settings":
        if not isinstance(value, dict) or set(value) - set(DEFAULT_DUEL_SETTINGS):
            raise ApiError("对战设置包含不支持的字段")
        return normalize_duel_settings(value)
    if key == "card_history":
        if not isinstance(value, list) or len(value) > 100 or any(type(code) is not int or not 1 <= code <= 4294967295 for code in value):
            raise ApiError("最近卡片需为最多 100 个有效卡号")
        return list(dict.fromkeys(value))
    raise ApiError("不支持的账号设置")


def validate_background(data_url):
    if not isinstance(data_url, str) or len(data_url) > ((MAX_BACKGROUND_BYTES + 2) // 3) * 4 + 64:
        raise ApiError("背景图片不能超过 4 MiB", 413)
    match = re.fullmatch(r"data:image/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)", data_url)
    if not match:
        raise ApiError("背景需为 PNG、JPEG、WebP 或 GIF 图片")
    try:
        payload = base64.b64decode(match[2], validate=True)
        if not payload or len(payload) > MAX_BACKGROUND_BYTES:
            raise ApiError("背景图片不能超过 4 MiB", 413)
        with Image.open(BytesIO(payload)) as image:
            actual = {"PNG": "png", "JPEG": "jpeg", "WEBP": "webp", "GIF": "gif"}.get(image.format)
            if actual != match[1] or max(image.size) > 8192 or image.width * image.height > 16 * 1024 * 1024:
                raise ApiError("背景图片格式或尺寸不正确")
            image.verify()
    except ApiError:
        raise
    except (ValueError, OSError, Image.DecompressionBombError):
        raise ApiError("背景图片无法读取") from None
    return {"id": BACKGROUND_ID, "data": base64.b64encode(payload).decode("ascii"),
            "mime_type": "image/" + actual, "size": len(payload), "version": hashlib.sha256(payload).hexdigest()}


def background_metadata(record):
    if not isinstance(record, dict) or not isinstance(record.get("version"), str):
        return None
    return {key: record[key] for key in ("version", "mime_type", "size")} | {
        "url": "/api/preferences/background?version=" + record["version"]}
