"""Account provisioning, player resources, preferences, and read-only game catalogs."""
from __future__ import annotations

from collections import Counter, deque
import hashlib
import importlib
import json
import re
import secrets
import threading
import time

from .ai import model_text
from .ai_quota import AIQuota
from .account_preferences import (BACKGROUND_ID, BACKGROUND_KIND, UI_FIELDS, background_metadata,
                                  ui_defaults, validate_background, validate_ui_value)
from .card_images import CardImages
from .catalog import APPEARANCE_CATEGORIES
from .appearance import AppearanceCatalog
from .client_settings import CONDITIONS, SLOT_CATEGORIES, SettingsResources, merge_slots
from .rooms import RoomLifecycle
from .lobbies import CustomRooms
from .storage import Storage, create_storage
from .validation import ApiError, safe_text, strict_fields

CARD_RARITIES = ("normal", "shine", "royal", "gold", "millennium")
PREFERENCE_FIELDS = ("display_name", "theme", "current_deck_id", "appearance", "voice_enabled",
                     "client_settings", "appearance_slots", "appearance_global", "player_names", *UI_FIELDS)


class Application(RoomLifecycle):
    """Account resources and catalogs shared by the HTTP host and native rooms."""

    ONLINE_LEASE_SECONDS = 120

    def __init__(self, config, storage: Storage | None = None, catalog=None, engine=None):
        self.config = config
        self.storage = storage or create_storage(config)
        self.ai_quota = AIQuota(self.storage, config)
        self.catalog = catalog or importlib.import_module(".catalog", __package__).Catalog(config)
        self.appearance_catalog = AppearanceCatalog(config)
        self.settings_resources = SettingsResources(config, self.catalog, self.appearance_catalog)
        self.card_images = CardImages(config, self.catalog)
        self.localized_catalogs = {config.get("locale", "zh-CN"): self.catalog}
        self.localized_card_catalogs = {config.get("locale", "zh-CN"): self.catalog}
        self.localized_images = {config.get("locale", "zh-CN"): self.card_images}
        self.catalog_lock = threading.RLock()
        self.preferences_lock = threading.RLock()
        self.inventory_lock = threading.RLock()
        self.academy_replay_lock = threading.RLock()
        self.academy_replays = {}
        self.engine = engine
        self.engine_error = None
        if self.engine is None:
            try:
                self.engine = importlib.import_module(".duel", __package__).DuelEngine(config, self.catalog)
                if not getattr(self.engine, "available", True):
                    self.engine = None
                    self.engine_error = "规则核心未就绪。请检查 client_dir、card_database、native_library 和对应架构的本地 OCG 核心。"
            except Exception as error:
                self.engine_error = "规则核心未就绪。请检查 client_dir、card_database、native_library 和对应架构的本地 OCG 核心。"
                print("Web duel engine unavailable:", type(error).__name__)
        self.auth_attempts = {}
        self.auth_lock = threading.Lock()
        self.init_rooms()
        self.lobbies = CustomRooms(self)

    def public_config(self):
        return {"ai_available": bool(self.config["ai"].get("base_url")), "model": self.config["ai"].get("model"), "api": self.config["ai"].get("api"), "engine_available": self.engine is not None, "engine_error": self.engine_error}

    def online_limit_error(self):
        limit = self.config["max_online_users"]
        return ApiError(f"当前在线人数已达到服务器上限（{limit} 人），请稍后重试", 503)

    def admit_online_session(self, token):
        if self.closing.is_set():
            raise ApiError("服务器正在停止，请稍后重新连接", 503)
        if not self.storage.try_online_session(token, self.config["max_online_users"],
                                              self.ONLINE_LEASE_SECONDS):
            raise self.online_limit_error()

    def capacity_status(self):
        return {"online_users": self.storage.online_user_count(),
                "active_duels": self.active_duel_count(),
                "max_online_users": self.config["max_online_users"],
                "max_duels": self.config["max_duels"]}

    @staticmethod
    def friend_username(value):
        username = safe_text(value, "用户名", 32)
        if not re.fullmatch(r"[\w\-.]{2,32}", username):
            raise ApiError("用户名需 2–32 字，仅含文字、数字、下划线、横线和点")
        return username

    def friend_search(self, user, query):
        if set(query) != {"username"} or len(query["username"]) != 1:
            raise ApiError("请提供一个用户名")
        username = self.friend_username(query["username"][0])
        return {"user": self.storage.friend_search(user["id"], username)}

    def friend_request(self, user, body):
        strict_fields(body, ("username",))
        return self.storage.friend_request(user["id"], self.friend_username(body.get("username")))

    def friend_request_action(self, user, request_id, action, body):
        strict_fields(body, ())
        operation = {"accept": self.storage.friend_accept,
                     "reject": self.storage.friend_reject,
                     "cancel": self.storage.friend_cancel}[action]
        return operation(user["id"], request_id)

    def friend_remove(self, user, peer_id, body):
        strict_fields(body, ())
        return self.storage.friend_remove(user["id"], peer_id)

    @staticmethod
    def friend_message_id(value, field, allow_zero=False):
        minimum = 0 if allow_zero else 1
        if type(value) is not int or not minimum <= value <= (1 << 63) - 1:
            raise ApiError(f"{field} 需为{'非负' if allow_zero else '正'}整数")
        return value

    def friend_messages(self, user, peer_id, query):
        if (set(query) - {"before", "after", "limit"}
                or any(len(values) != 1 for values in query.values())
                or {"before", "after"}.issubset(query)):
            raise ApiError("聊天分页参数不正确")
        values = {}
        for key, entries in query.items():
            if not re.fullmatch(r"[0-9]{1,19}", entries[0]):
                raise ApiError("聊天分页参数不正确")
            values[key] = int(entries[0])
        limit = values.get("limit", 50)
        if not 1 <= limit <= 100:
            raise ApiError("聊天每页需为 1–100 条")
        before = values.get("before")
        if before is not None:
            before = self.friend_message_id(before, "before")
        after = values.get("after")
        if after is not None:
            after = self.friend_message_id(after, "after", allow_zero=True)
        return self.storage.friend_messages(user["id"], peer_id, before=before, limit=limit, after=after)

    def friend_send(self, user, peer_id, body):
        strict_fields(body, ("text", "client_id"))
        text = safe_text(body.get("text"), "消息", 2000)
        if not text:
            raise ApiError("请输入消息内容")
        client_id = safe_text(body.get("client_id"), "client_id", 128)
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}", client_id):
            raise ApiError("client_id 需为 1–128 个英文字母、数字、下划线或连字符")
        return {"message": self.storage.friend_send(user["id"], peer_id, text, client_id)}

    def friend_read(self, user, peer_id, body):
        strict_fields(body, ("through_id",))
        through_id = self.friend_message_id(body.get("through_id"), "through_id", allow_zero=True)
        return self.storage.friend_read(user["id"], peer_id, through_id)

    def player_state(self, user):
        state = self.storage.player_state(user["id"])
        state["profile"]["display_name"] = self.preferences(user)["display_name"]
        return state

    def update_player(self, user, body):
        strict_fields(body, ("profile",))
        profile = body.get("profile")
        if not isinstance(profile, dict):
            raise ApiError("profile 需为对象")
        strict_fields(profile, ("display_name", "bio", "avatar"))
        clean = {key: safe_text(value, key, 500 if key == "bio" else 80)
                 for key, value in profile.items()}
        if "display_name" in clean:
            self.update_preferences(user, {"display_name": clean["display_name"]})
        self.storage.patch_player_state(user["id"], profile=clean)
        return self.player_state(user)

    def academy_replay(self, deck_id):
        # Static teaching playback has no account, model, room or storage side
        # effects. Its cache lock never blocks the native duel lock.
        with self.academy_replay_lock:
            if deck_id not in self.academy_replays:
                try:
                    deck = self.catalog.deck(deck_id)
                except ValueError:
                    raise ApiError("找不到此学院教学", 404) from None
                if not deck or not deck.get("replay_available"):
                    raise ApiError("此教学没有可播放的原生展开演示", 404)
                try:
                    replay = importlib.import_module(".native_replay", __package__).load_academy_replay(self.catalog, deck)
                except (ValueError, OSError):
                    raise ApiError("原生展开演示资源无法读取，请检查服务器学院资源", 503) from None
                # Keep only a few expanded recordings; the source packet files
                # remain the authoritative reusable resources.
                if len(self.academy_replays) >= 4:
                    self.academy_replays.pop(next(iter(self.academy_replays)))
                self.academy_replays[deck_id] = replay
            return self.academy_replays[deck_id]

    def rate_auth(self, address):
        with self.auth_lock:
            now = time.monotonic()
            attempts = self.auth_attempts.setdefault(address, deque())
            while attempts and attempts[0] < now - 60:
                attempts.popleft()
            if len(attempts) >= 25:
                raise ApiError("登录尝试过于频繁，请一分钟后再试", 429)
            attempts.append(now)
            if len(self.auth_attempts) > 10000:
                self.auth_attempts = {k: v for k, v in self.auth_attempts.items() if v and v[-1] > now - 60}

    def seed_user(self, uid):
        # Use the same lock order as inventory deletion. Two first logins must
        # not both pass the empty-account check, and the initialization marker
        # must not expose the account before its preference write completes.
        with self.inventory_lock, self.preferences_lock:
            if self.storage.get_item("account-state", uid, "initialized"):
                return
            if self.storage.list_items("decks", uid) or self.storage.list_items("profiles", uid):
                # Preserve existing inventory if account initialization is retried.
                self.storage.put_item("account-state", uid, {"id": "initialized"})
                return
            decks = self.catalog.starter_decks()
            blue_eyes = next((deck for deck in decks if deck["id"] == "blue-eyes"), None)
            if blue_eyes:
                decks = [blue_eyes] + [deck for deck in decks if deck["id"] != "blue-eyes"]
            puts = [("decks", {**{key: deck[key] for key in ("id", "name", "main", "extra", "side")}, "group": "默认分组"})
                    for deck in decks[:6]]
            first = decks[0]["id"] if decks else ""
            puts.extend([("profiles", {"id": "default", "name": "决斗搭档", "persona": "冷静而友好的决斗者，重视资源管理，解释关键选择。", "avatar": "hero", "deck_id": first, "appearance": self.appearance_catalog.defaults()}),
                         ("account-state", {"id": "initialized"})])
            self.storage.batch_items(uid, puts, [])
            appearance = self.appearance_catalog.defaults()
            # No wallpaper selection lets each theme supply its own background.
            appearance.pop("wallpaper", None)
            self.storage.put_preferences(uid, {"theme": "light", "current_deck_id": first, "appearance": appearance, "voice_enabled": False})

    def preferences(self, user):
        with self.preferences_lock:
            decks = self.storage.list_items("decks", user["id"])
            deck_ids = {deck["id"] for deck in decks}
            default_deck = "blue-eyes" if "blue-eyes" in deck_ids else (decks[0]["id"] if decks else "")
            result = {"display_name": user["username"], "theme": "light", "current_deck_id": default_deck,
                      "appearance": self.appearance_catalog.defaults(), "voice_enabled": False}
            saved = self.storage.get_preferences(user["id"])
            profiles = self.storage.list_items("profiles", user["id"])
            profile_ids = {profile["id"] for profile in profiles}
            cpu_ids = {item["id"] for item in self.catalog.cpu_opponents()} if hasattr(self.catalog, "cpu_opponents") else None
            result.update(ui_defaults(profiles[0]["id"] if profiles else ""))
            for key in UI_FIELDS:
                if key in saved:
                    try:
                        result[key] = validate_ui_value(key, saved[key], deck_ids=deck_ids, profile_ids=profile_ids, cpu_ids=cpu_ids)
                    except (ValueError, ApiError):
                        continue
            if isinstance(saved.get("display_name"), str) and saved["display_name"].strip() and len(saved["display_name"]) <= 80:
                result["display_name"] = saved["display_name"].strip()
            if saved.get("theme") in ("classic", "light"):
                result["theme"] = saved["theme"]
            # Explicit wallpaper choices override this theme fallback.
            if result["theme"] == "light":
                result["appearance"]["wallpaper"] = "0"
            if saved.get("current_deck_id") in deck_ids:
                result["current_deck_id"] = saved["current_deck_id"]
            if type(saved.get("voice_enabled")) is bool:
                result["voice_enabled"] = saved["voice_enabled"]
            if isinstance(saved.get("appearance"), dict):
                for category, item_id in saved["appearance"].items():
                    if isinstance(item_id, str) and self.appearance_catalog.valid(category, item_id):
                        result["appearance"][category] = item_id
            result["client_settings"] = self.settings_resources.clean_saved(saved.get("client_settings"))
            slot_fallback = {key: item for key, item in result["appearance"].items() if key in SLOT_CATEGORIES}
            result["appearance_slots"] = {condition: {str(player): dict(slot_fallback) if condition == "Duel" else {}
                                                     for player in range(2)} for condition in CONDITIONS}
            result["player_names"] = {condition: {"0": "", "1": ""} for condition in CONDITIONS}
            result["appearance_global"] = {"wallpaper": result["appearance"].get("wallpaper", "0"), "override_deck_appearance": False}
            for key, names in (("appearance_slots", False), ("player_names", True)):
                raw = saved.get(key, {})
                if isinstance(raw, dict):
                    for condition, slots in raw.items():
                        if isinstance(slots, dict):
                            for player, item in slots.items():
                                try:
                                    clean = self.settings_resources.validate_slots({condition: {player: item}}, names)
                                    result[key] = merge_slots(result[key], clean)
                                except ValueError:
                                    continue
            if isinstance(saved.get("appearance_global"), dict):
                for key, item in saved["appearance_global"].items():
                    try:
                        result["appearance_global"].update(self.settings_resources.validate_global({key: item}))
                    except ValueError:
                        continue
            result["saved_fields"] = sorted(set(saved) & (set(result) - {"saved_fields", "custom_background"}))
            background = self.storage.get_item(BACKGROUND_KIND, user["id"], BACKGROUND_ID)
            result["custom_background"] = background_metadata(background)
            if background is not None:
                result["saved_fields"] = sorted([*result["saved_fields"], "custom_background"])
            return result

    def catalog_for(self, locale):
        locale = locale or self.config.get("locale", "zh-CN")
        if locale not in self.settings_resources.locales:
            raise ApiError("找不到此卡片语言")
        with self.catalog_lock:
            if locale not in self.localized_catalogs:
                config = {**self.config, "locale": locale, "prefer_original_faces": False,
                          "card_database": str(self.settings_resources.client / "Data/locales" / locale / "cards.cdb")}
                catalog = importlib.import_module(".catalog", __package__).Catalog(config)
                self.localized_catalogs[locale] = catalog
            return self.localized_catalogs[locale]

    def card_catalog_for(self, locale):
        locale = locale or self.config.get("locale", "zh-CN")
        if locale not in self.settings_resources.locales:
            raise ApiError("找不到此卡片语言")
        with self.catalog_lock:
            if locale not in self.localized_card_catalogs:
                config = {**self.config, "locale": locale, "prefer_original_faces": False}
                database = self.settings_resources.client / "Data/locales" / locale / "cards.cdb"
                catalog = importlib.import_module(".catalog", __package__).LocalizedCardCatalog(self.catalog, database)
                images = CardImages(config, catalog)
                self.localized_card_catalogs[locale] = catalog
                self.localized_images[locale] = images
            return self.localized_card_catalogs[locale]

    def validate_appearance(self, values):
        if not isinstance(values, dict):
            raise ApiError("外观必须为对象")
        strict_fields(values, APPEARANCE_CATEGORIES)
        result = {}
        for category, value in values.items():
            item_id = safe_text(value, "外观编号", 10)
            if not self.appearance_catalog.valid(category, item_id):
                raise ApiError("找不到此本地外观资源", 400)
            if category == "wallpaper" and not self.appearance_catalog.wallpaper_supported(item_id):
                raise ApiError("此壁纸暂不支持显示完整背景", 400)
            result[category] = item_id
        return result

    def update_preferences(self, user, body):
        strict_fields(body, PREFERENCE_FIELDS)
        with self.preferences_lock:
            result = self.preferences(user)
            previous_saved = self.storage.get_preferences(user["id"])
            deck_ids = {item["id"] for item in self.storage.list_items("decks", user["id"])}
            profile_ids = {item["id"] for item in self.storage.list_items("profiles", user["id"])}
            cpu_ids = {item["id"] for item in self.catalog.cpu_opponents()} if hasattr(self.catalog, "cpu_opponents") else None
            for key in UI_FIELDS:
                if key in body:
                    result[key] = validate_ui_value(key, body[key], deck_ids=deck_ids, profile_ids=profile_ids, cpu_ids=cpu_ids)
            if "display_name" in body:
                value = safe_text(body["display_name"], "玩家名称", 80)
                if not value:
                    raise ApiError("请输入玩家名称")
                result["display_name"] = value
            if "theme" in body:
                if body["theme"] not in ("classic", "light"):
                    raise ApiError("主题需为 classic 或 light")
                result["theme"] = body["theme"]
            if "current_deck_id" in body:
                deck_id = safe_text(body["current_deck_id"], "deck_id", 80)
                if not self.storage.get_item("decks", user["id"], deck_id):
                    raise ApiError("找不到这副卡组", 404)
                result["current_deck_id"] = deck_id
            if "appearance" in body:
                result["appearance"].update(self.validate_appearance(body["appearance"]))
            if "voice_enabled" in body:
                if type(body["voice_enabled"]) is not bool:
                    raise ApiError("voice_enabled 需为布尔值")
                result["voice_enabled"] = body["voice_enabled"]
            if "client_settings" in body:
                result["client_settings"].update(self.settings_resources.validate(body["client_settings"]))
            for key, names in (("appearance_slots", False), ("player_names", True)):
                if key in body:
                    patch = self.settings_resources.validate_slots(body[key], names)
                    result[key] = merge_slots(result[key], patch)
            if "appearance_global" in body:
                result["appearance_global"].update(self.settings_resources.validate_global(body["appearance_global"]))
            persisted = json.loads(json.dumps(result))
            for key in ("saved_fields", "custom_background"):
                persisted.pop(key, None)
            # A default shown by the UI is not a saved account choice. Keep
            # unrelated saves from turning defaults into explicit choices.
            for key in UI_FIELDS:
                if key not in body and key not in previous_saved:
                    persisted.pop(key, None)
            previous_client = previous_saved.get("client_settings")
            previous_client = previous_client if isinstance(previous_client, dict) else {}
            if "client_settings" in body:
                persisted["client_settings"] = {**previous_client, **self.settings_resources.validate(body["client_settings"])}
            elif "client_settings" in previous_saved:
                persisted["client_settings"] = previous_client
            else:
                persisted.pop("client_settings", None)
            # Theme backgrounds stay implicit unless a wallpaper was selected.
            previous_appearance = previous_saved.get("appearance", {})
            if not isinstance(previous_appearance, dict):
                previous_appearance = {}
            if "wallpaper" in body.get("appearance", {}):
                persisted["appearance"]["wallpaper"] = result["appearance"]["wallpaper"]
            elif "wallpaper" in previous_appearance:
                persisted["appearance"]["wallpaper"] = previous_appearance["wallpaper"]
            else:
                persisted["appearance"].pop("wallpaper", None)
            # Expanded fallback values are useful to the UI but must not turn
            # an unrelated theme save into explicit overrides of AI/opponent
            # cosmetics. Store only requested slot/name/global overrides.
            for key in ("appearance_slots", "player_names"):
                if key in body:
                    persisted[key] = merge_slots(previous_saved.get(key, {}), body[key])
                elif key in previous_saved:
                    persisted[key] = previous_saved[key]
                else:
                    persisted.pop(key, None)
            if "appearance_global" in body:
                persisted["appearance_global"] = {**previous_saved.get("appearance_global", {}), **body["appearance_global"]}
            elif "appearance_global" in previous_saved:
                persisted["appearance_global"] = previous_saved["appearance_global"]
            else:
                persisted.pop("appearance_global", None)
            self.storage.put_preferences(user["id"], persisted)
            return self.preferences(user)

    def background(self, user):
        record = self.storage.get_item(BACKGROUND_KIND, user["id"], BACKGROUND_ID)
        if not record:
            raise ApiError("尚未导入背景图片", 404)
        return record


    def save_background(self, user, body):
        strict_fields(body, ("data_url",))
        record = validate_background(body.get("data_url"))
        with self.preferences_lock:
            self.storage.put_item(BACKGROUND_KIND, user["id"], record)
        return {"custom_background": background_metadata(record)}

    def delete_background(self, user, body):
        strict_fields(body, ())
        with self.preferences_lock:
            self.storage.delete_item(BACKGROUND_KIND, user["id"], BACKGROUND_ID)
        return {"custom_background": None}

    def resolve_player_appearance(self, selected):
        appearance = self.appearance_catalog.resolve(selected)
        for category in ("grave", "stand"):
            if selected.get(category) == "8888":
                appearance[category] = {"id": "8888", "name": "与场地一致", "inherit_field": True}
        return appearance

    def apply_viewer_appearance(self, state, uid, condition, saved=None):
        """Apply a viewer's explicit native slots; never add card information."""
        saved = self.storage.get_preferences(uid) if saved is None else saved
        slots, names = {}, {}
        for key, target, is_name in (("appearance_slots", slots, False), ("player_names", names, True)):
            raw = saved.get(key, {}).get(condition, {}) if isinstance(saved.get(key), dict) else {}
            if isinstance(raw, dict):
                for player, value in raw.items():
                    try:
                        target.update(self.settings_resources.validate_slots({condition: {player: value}}, is_name)[condition])
                    except ValueError:
                        continue
        for index, player in enumerate(state.get("players", [])):
            # Duel slot 0 belongs to this account, independent of engine seat.
            # AI watch slot zero follows the viewed AI A when random turn
            # order changes its native seat. Other viewing contexts keep their
            # existing two-seat overrides.
            if condition == "Duel" and player.get("id") != uid:
                continue
            watch_side = int((state.get("board") or {}).get("viewer_side") == 1)
            relative_watch = condition == "Watch" and state.get("mode") == "ai-vs-ai" and not state.get("spectator")
            slot = "0" if condition == "Duel" else str(index ^ watch_side if relative_watch else index)
            selected = slots.get(slot, {})
            appearance = dict(player.get("appearance", {}))
            resolved = self.resolve_player_appearance(selected)
            for category in selected:
                appearance.pop(category, None)
            appearance.update(resolved)
            player["appearance"] = appearance
            if names.get(slot):
                player["name"] = names[slot]
        global_values = {}
        if isinstance(saved.get("appearance_global"), dict):
            for key, value in saved["appearance_global"].items():
                try:
                    global_values.update(self.settings_resources.validate_global({key: value}))
                except ValueError:
                    continue
        if global_values:
            state["appearance_global"] = global_values
            if global_values.get("wallpaper"):
                state["appearance_global"]["wallpaper_resource"] = self.appearance_catalog.resolve({"wallpaper": global_values["wallpaper"]}).get("wallpaper")
        return state

    def replay_preferences(self, replay, uid):
        replay = json.loads(json.dumps(replay))
        saved = self.storage.get_preferences(uid)
        self.apply_viewer_appearance(replay, uid, "Replay", saved)
        for frame in replay.get("frames", []):
            self.apply_viewer_appearance(frame, uid, "Replay", saved)
        for frame in replay.get("omniscient_frames", []):
            self.apply_viewer_appearance(frame, uid, "Replay", saved)
        return replay

    def assistant(self, user, body, session_token=None):
        strict_fields(body, ("deck_id", "message", "history"))
        deck_id = safe_text(body.get("deck_id"), "deck_id", 80)
        deck = self.storage.get_item("decks", user["id"], deck_id)
        if not deck:
            raise ApiError("找不到这副卡组", 404)
        deck = self.validate_deck(deck, playable=False)
        message = safe_text(body.get("message"), "聊天内容", 4000)
        if not message:
            raise ApiError("请输入聊天内容")
        history = body.get("history", [])
        if not isinstance(history, list) or len(history) > 12:
            raise ApiError("聊天历史最多 12 条")
        turns = []
        for turn in history:
            if not isinstance(turn, dict):
                raise ApiError("聊天历史格式不正确")
            strict_fields(turn, ("role", "content"))
            if turn.get("role") not in ("user", "assistant"):
                raise ApiError("聊天历史只能包含 user 和 assistant")
            turns.append({"role": turn["role"], "content": safe_text(turn.get("content"), "聊天历史", 4000)})
        if sum(len(turn["content"]) for turn in turns) > 24000:
            raise ApiError("聊天历史过长，请开始新的对话")
        cards = []
        for part in ("main", "extra", "side"):
            for code, count in Counter(deck[part]).items():
                card = self.catalog.card(code)
                cards.append({"part": part, "code": code, "count": count, "name": card["name"], "type": card["type"], "limit": card.get("limit", 3), "desc": card.get("desc", "")[:1500]})
        if not self.config["ai"].get("base_url"):
            main_cards = [self.catalog.card(code) for code in deck["main"]]
            monsters = sum(bool(card["type"] & 1) for card in main_cards)
            spells = sum(bool(card["type"] & 2) for card in main_cards)
            traps = sum(bool(card["type"] & 4) for card in main_cards)
            size = len(deck["main"])
            checks = [f"服务端尚未配置模型；以下为「{deck['name']}」的本地构筑检查。",
                      f"主卡组 {size} 张（怪兽 {monsters}、魔法 {spells}、陷阱 {traps}）；额外 {len(deck['extra'])} 张，副卡组 {len(deck['side'])} 张。",
                      f"主卡组还需至少补充 {40-size} 张才能开始对战。" if size < 40 else "主卡组张数符合 40–60 张要求；建议先明确胜利路线，再检查初动、检索与补点的数量。"]
            illegal = [card["name"] for card in cards if card["count"] > card["limit"]]
            if illegal:
                checks.append("当前禁限表需复核：" + "、".join(dict.fromkeys(illegal)) + "。")
            checks.append("可以先做手牌测试，统计五张起手能完成核心展开的比例，再调整保护、解场与非引擎卡。配置服务端模型或浏览器本地模型后，可针对你的问题进行完整对话。")
            return {"reply": "\n\n".join(checks)}
        system = "你是游戏王卡组编辑助手。根据当前账号提供的这副卡组、卡片规则文字和用户问题，用中文给出具体而审慎的建议。引用已提供的卡片事实；如不确定新卡或规则，明确说明。你不能自动保存或修改卡组，不要声称已经执行。输出普通文本。"
        content = json.dumps({"deck": {"name": deck["name"], "cards": cards}, "message": message}, ensure_ascii=False)
        reply = model_text(self.config["ai"], system, content, history=turns,
                           quota=self.ai_quota, user_id=user["id"])
        if session_token is not None:
            active = self.storage.session_user(session_token)
            if not active or active["id"] != user["id"]:
                raise ApiError("登录已过期，请重新登录", 401)
        return {"reply": reply[:24000]}

    def deck(self, uid, deck_id):
        deck = self.storage.get_item("decks", uid, safe_text(deck_id, "deck_id", 80))
        if not deck:
            raise ApiError("找不到这副卡组", 404)
        return self.present_deck(self.validate_deck(deck), source=deck)

    def present_deck(self, deck, source=None):
        result = dict(deck)
        result.setdefault("group", "默认分组")
        result["cover"] = self.catalog.deck_cover(source if source is not None else deck)
        return result

    def save_item(self, user, kind, item_id, body):
        with self.inventory_lock:
            uid = user["id"]
            previous = self.storage.get_item(kind, uid, item_id) if item_id else {}
            if item_id and not previous:
                raise ApiError("找不到此记录", 404)
            if kind == "decks":
                strict_fields(body, ("id", "name", "main", "extra", "side", "academy_id", "group"))
                merged = {**previous, **body}
                if not item_id and "academy_id" in body:
                    academy_id = safe_text(body["academy_id"], "academy_id", 80)
                    if not academy_id:
                        raise ApiError("学院卡组编号不能为空")
                    template = self.catalog.deck(academy_id)
                    if not template:
                        raise ApiError("找不到精选卡组")
                    merged = {**{key: template[key] for key in ("name", "main", "extra", "side")},
                              "academy_id": academy_id,
                              "group": body.get("group", previous.get("group", "默认分组"))}
                item = self.validate_deck(merged, playable=False)
                for key in ("cover", "pickup", "Pickup"):
                    if key in previous:
                        item[key] = previous[key]
            else:
                strict_fields(body, ("id", "name", "persona", "avatar", "deck_id", "appearance"))
                merged = {**previous, **body}
                item = {"name": safe_text(merged.get("name"), "分身名称", 80),
                        "persona": safe_text(merged.get("persona"), "分身性格", 6000),
                        "avatar": safe_text(merged.get("avatar"), "头像", 120, "hero"),
                        "deck_id": safe_text(merged.get("deck_id"), "deck_id", 80)}
                appearance = dict(previous.get("appearance", {}))
                if "appearance" in body:
                    appearance.update(self.validate_appearance(body["appearance"]))
                item["appearance"] = self.validate_appearance(appearance)
                if not item["name"]:
                    raise ApiError("请输入分身名称")
                if item["deck_id"] and not self.storage.get_item("decks", uid, item["deck_id"]):
                    raise ApiError("找不到分身卡组", 404)
            item["id"] = item_id or secrets.token_hex(12)
            saved = self.storage.put_item(kind, uid, item)
            return self.present_deck(saved, source=merged) if kind == "decks" else saved

    def remove_decks(self, user, deck_ids, extra_deletes=()):
        with self.preferences_lock:
            uid = user["id"]
            deleted = set(deck_ids)
            remaining = [deck for deck in self.storage.list_items("decks", uid) if deck["id"] not in deleted]
            fallback = next((deck["id"] for deck in remaining if deck["id"] == "blue-eyes"), remaining[0]["id"] if remaining else "")
            profiles = [{**profile, "deck_id": fallback} for profile in self.storage.list_items("profiles", uid) if profile.get("deck_id") in deleted]
            self.storage.batch_items(uid, [("profiles", profile) for profile in profiles],
                                     [("decks", item_id) for item_id in deleted] + list(extra_deletes))
            preferences = self.storage.get_preferences(uid)
            changed = False
            for key in ("current_deck_id", "battle_deck_a_id", "battle_deck_b_id"):
                if preferences.get(key) in deleted:
                    preferences[key] = fallback if key == "current_deck_id" else ""
                    changed = True
            if changed:
                self.storage.put_preferences(uid, preferences)

    def delete_item(self, user, kind, item_id):
        with self.inventory_lock:
            if not self.storage.get_item(kind, user["id"], item_id):
                raise ApiError("找不到此记录", 404)
            if kind == "decks":
                self.remove_decks(user, [item_id])
            else:
                if len(self.storage.list_items("profiles", user["id"])) <= 1:
                    raise ApiError("请保留至少一个 AI 分身", 409)
                self.storage.delete_item(kind, user["id"], item_id)

    def deck_groups(self, uid):
        groups = {item["name"]: {"id": item["id"], "name": item["name"], "count": 0}
                  for item in self.storage.list_items("deck-groups", uid)}
        groups["默认分组"] = {"id": "default", "name": "默认分组", "count": 0}
        for deck in self.storage.list_items("decks", uid):
            name = deck.get("group") or "默认分组"
            groups.setdefault(name, {"id": "group-" + hashlib.sha256(name.encode()).hexdigest()[:24], "name": name, "count": 0})["count"] += 1
        return sorted(groups.values(), key=lambda item: (item["id"] != "default", item["name"]))

    def manage_group(self, user, method, group_id, body):
        with self.inventory_lock:
            uid = user["id"]
            groups = self.deck_groups(uid)
            original = next((group for group in groups if group["id"] == group_id), None)
            if method != "POST" and not original:
                raise ApiError("找不到此分组", 404)
            if method != "POST" and group_id == "default":
                raise ApiError("默认分组不能重命名或删除", 400)
            strict_fields(body, ("name", "source_id") if method == "POST" else ("name",) if method == "PUT" else ())
            if method == "DELETE":
                ids = [deck["id"] for deck in self.storage.list_items("decks", uid) if (deck.get("group") or "默认分组") == original["name"]]
                self.remove_decks(user, ids, [("deck-groups", group_id)])
                return {"deleted": True, "deleted_decks": len(ids)}
            name = safe_text(body.get("name"), "分组名称", 80)
            if not name or name in ("全部", "默认分组"):
                raise ApiError("请输入独立分组名称")
            if any(group["name"] == name and group["id"] != group_id for group in groups):
                raise ApiError("这个分组已经存在", 409)
            item = {"id": group_id or secrets.token_hex(12), "name": name}
            puts = [("deck-groups", item)]
            source = original
            if method == "POST" and body.get("source_id"):
                source_id = safe_text(body["source_id"], "source_id", 80)
                source = next((group for group in groups if group["id"] == source_id), None)
                if not source:
                    raise ApiError("找不到此分组", 404)
            count = 0
            if source:
                for deck in self.storage.list_items("decks", uid):
                    if (deck.get("group") or "默认分组") == source["name"]:
                        copy = {**deck, "group": name}
                        if method == "POST": copy["id"] = secrets.token_hex(12)
                        puts.append(("decks", copy)); count += 1
            self.storage.batch_items(uid, puts, [])
            return {**item, "count": count}

    def card_record(self, uid, code, body):
        strict_fields(body, ("bookmarked", "rarity"))
        card = self.catalog.card(code)
        if not card or card.get("code") != code:
            raise ApiError("找不到卡片", 404)
        with self.inventory_lock:
            item = {"id": str(code), "code": code, "bookmarked": False, "rarity": "normal",
                    **(self.storage.get_item("card-records", uid, str(code)) or {}), **body}
            if type(item["bookmarked"]) is not bool:
                raise ApiError("bookmarked 需为布尔值")
            if item["rarity"] not in CARD_RARITIES:
                raise ApiError("找不到此卡面样式")
            return self.storage.put_item("card-records", uid, item)

    def export_data(self, user, kind):
        if kind not in ("decks", "replays", "all"):
            raise ApiError("导出类型需为 decks、replays 或 all")
        uid = user["id"]
        result = {"schema": 1, "kind": kind}
        with self.inventory_lock:
            if kind in ("decks", "all"):
                result["decks"] = self.storage.list_items("decks", uid)
                result["groups"] = self.deck_groups(uid)
            if kind == "all":
                result.update(profiles=self.storage.list_items("profiles", uid), preferences=self.preferences(user),
                              card_records=self.storage.list_items("card-records", uid), player=self.player_state(user))
                background = self.storage.get_item(BACKGROUND_KIND, uid, BACKGROUND_ID)
                if background:
                    result["custom_background"] = background
            if kind in ("replays", "all"):
                result["replays"] = []
                size = 0
                for entry in self.storage.list_replays(uid):
                    replay = self.storage.replay(uid, entry["id"])
                    size += len(json.dumps(replay, ensure_ascii=False).encode())
                    if size > 64 * 1024 * 1024:
                        raise ApiError("回放合计超过 64 MiB，请在回放页分别导出", 413)
                    result["replays"].append(replay)
        return result

    def validate_deck(self, data, playable=True):
        result = {"name": safe_text(data.get("name"), "卡组名称", 80)}
        result["group"] = safe_text(data.get("group"), "卡组分组", 80, "默认分组") or "默认分组"
        if not result["name"]:
            raise ApiError("请输入卡组名称")
        if "id" in data:
            result["id"] = safe_text(data["id"], "id", 80)
        if "academy_id" in data:
            academy_id = safe_text(data["academy_id"], "academy_id", 80)
            if not academy_id or not self.catalog.deck(academy_id):
                raise ApiError("找不到关联的学院卡组")
            result["academy_id"] = academy_id
        counts = Counter()
        for part, maximum in (("main", 60), ("extra", 15), ("side", 15)):
            cards = data.get(part, [])
            if not isinstance(cards, list) or len(cards) > maximum:
                raise ApiError(f"{part} 卡组最多 {maximum} 张")
            if playable and part == "main" and not 40 <= len(cards) <= 60:
                raise ApiError("对战主卡组需要 40–60 张卡片")
            result[part] = []
            for code in cards:
                if type(code) is not int or code <= 0:
                    raise ApiError("卡片编号必须为正整数")
                card = self.catalog.card(code)
                if not card or card.get("code") != code:
                    raise ApiError("卡组中存在未知卡片")
                ctype = card.get("type", 0)
                extra = bool(ctype & (0x40 | 0x2000 | 0x800000 | 0x4000000))
                if part == "extra" and not extra or part == "main" and extra:
                    raise ApiError("融合、同调、超量、连接怪兽应放在额外卡组")
                if ctype & 0x4000:
                    raise ApiError("衍生物不能加入卡组")
                alias = card.get("alias", 0) or code
                counts[alias] += 1
                if counts[alias] > 3:
                    raise ApiError("同名卡合计不能超过 3 张")
                result[part].append(code)
        return result
