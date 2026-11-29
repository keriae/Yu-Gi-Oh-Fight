"""Typed browser settings and installed resources, separate from player storage.

Names mirror FightClient.ClientSetting; MenuFPS is the independent web menu cap.
Numbers use displayed units rather than the desktop configuration file's
thousandths. AI credentials are excluded.
"""
from __future__ import annotations

import copy
import json
import math
from pathlib import Path
import re

from shared.paths import WEB_CLIENT
from .public_resources import content_sha

CONDITIONS = ("Duel", "Watch", "Replay")
SLOT_CATEGORIES = ("face", "frame", "protector", "field", "grave", "stand", "mate", "character")
LOCALE_NAMES = {"en-US": "English", "zh-CN": "简体中文", "zh-TW": "繁體中文", "ja-JP": "日本語",
                "ko-KR": "한국어", "de-DE": "Deutsch", "es-ES": "Español", "fr-FR": "Français",
                "it-IT": "Italiano", "pt-PT": "Português"}
SCENES = (("classic", "经典场地"), ("duel-city", "决斗都市"), ("battle-academy", "战斗学院"),
          ("ancient-egypt", "古埃及"), ("skyscraper", "摩天楼"),
          ("theme-default", "随界面主题"), ("light-court", "星辉决斗庭"))
DEFAULT_SETTINGS = {
    "Language": "zh-CN", "CardLanguage": "zh-CN", "DefaultBanlist": "2026.10", "Confirm": False,
    "Rumble": True, "Layout": "0", "CardStyle": "OCG_TCG", "VideoCard": True, "BGMbyMySide": True,
    "SyncDeck": True, "Background": "0", "ScreenMode": "2", "Resolution": "auto",
    "scene_3d": True, "scene_id": "theme-default", "Scale": 1, "Quality": 2, "FAA": 1, "AAA": 0,
    "Shadow": 0, "FPS": 60, "MenuFPS": 30, "ShowFPS": True, "BgmVol": .7, "SEVol": .7, "VoiceVol": .7,
    "Timing": False, "Expansions": True,
}
for condition in CONDITIONS:
    for suffix in ("Voice", "Closeup", "Pendulum", "Summon", "Cutin", "Effect", "Chain", "Dice", "Coin",
                   "AutoInfo", "FaceDown", "PlayerMessage", "SystemMessage", "AutoAcc"):
        DEFAULT_SETTINGS[condition + suffix] = suffix not in ("Voice", "Closeup")
    DEFAULT_SETTINGS[condition + "Acc"] = 2
NUMBER_RANGES = {"Scale": (.1, 2, False), "Quality": (0, 5, True), "FAA": (1, 1, True),
                 "AAA": (0, 5, True), "Shadow": (0, 4, True), "FPS": (0, 240, True), "MenuFPS": (0, 240, True),
                 "BgmVol": (0, 1, False), "SEVol": (0, 1, False), "VoiceVol": (0, 1, False),
                 **{condition + "Acc": (1, 5, False) for condition in CONDITIONS}}


class SettingsResources:
    """Replaceable resource catalog; only registered local files are served."""
    def __init__(self, config, catalog, appearance):
        self.client = Path(config["client_dir"]).resolve()
        self.catalog, self.appearance = catalog, appearance
        self.locale = config.get("locale", "zh-CN")
        self.locales = {code: name for code, name in LOCALE_NAMES.items()
                        if (self.client / "Data/locales" / code / "cards.cdb").is_file()}
        # Tests and small deployments may provide a standalone database only.
        self.locales.setdefault(self.locale, LOCALE_NAMES.get(self.locale, self.locale))
        self.banlists = {}
        path = self.client / "Data/lflist.conf"
        if path.is_file():
            active = None
            for line in path.read_text(encoding="utf-8-sig").splitlines():
                if line.startswith("!"):
                    active = line[1:].strip()
                    self.banlists.setdefault(active, {})
                elif active and re.match(r"^\d+\s+[0-3](?:\s|$)", line):
                    code, count = line.split()[:2]
                    self.banlists[active][int(code)] = int(count)
        default_banlist = getattr(catalog, "regulation", "2026.10")
        self.banlists.setdefault(default_banlist, dict(getattr(catalog, "limits", {})))
        self.assets = {}
        self.videos = {}
        folder = (self.client / "Video/Art").resolve()
        for path in sorted(folder.glob("*.mp4")):
            if re.fullmatch(r"\d{1,10}", path.stem) and path.resolve().is_relative_to(self.client):
                url = "/card-video/" + path.stem
                self.assets[url] = path.resolve()
                self.videos[int(path.stem)] = url
        self.backgrounds = {"0": {"id": "0", "name": "随机"}, "custom": {"id": "custom", "name": "自定义背景"}}
        diy = (self.client / "Picture/DIY/Background.png").resolve()
        if diy.is_file() and diy.is_relative_to(self.client):
            self.assets["/settings-resource/background/custom"] = diy
            self.backgrounds["custom"] = {"id": "custom", "name": "自定义背景", "image": "/settings-resource/background/custom"}

    def public(self):
        # MDPro3 keeps BackgroundManager's base background choices separate
        # from UIManager's collectible Wallpaper overlay. The web supports
        # its theme base and uploaded image here; collectible wallpapers are
        # selected in Appearance, even when their complete layers are installed.
        backgrounds = copy.deepcopy(self.backgrounds)
        return {"locales": [{"id": code, "name": name} for code, name in self.locales.items()],
                "banlists": [{"id": name, "name": name} for name in self.banlists],
                "backgrounds": list(backgrounds.values()), "scenes": [{"id": key, "name": name,
                    **({"themes": ["light"]} if key == "light-court" else {})} for key, name in SCENES],
                "dynamic_cards": sorted(self.videos), "defaults": self.defaults(), "music": self.music_resources(),
                "card_styles": [{"id": "OCG_TCG", "name": "标准卡面（OCG / TCG）"}, {"id": "RUSH_DUEL", "name": "超速决斗（RUSH DUEL）"}]}

    @staticmethod
    def music_resources():
        static = WEB_CLIENT
        manifest = static / 'assets/mac-field-bgm.manifest.json'
        if not manifest.is_file(): return {"fields": {}, "tracks": {}, "default_tracks": []}
        try: source = json.loads(manifest.read_text())
        except (OSError, ValueError): return {"fields": {}, "tracks": {}, "default_tracks": []}
        tracks = {}
        for name, record in source.get('tracks', {}).items():
            url = record.get('url', '') if isinstance(record, dict) else ''
            if not re.fullmatch(r'/assets/mac-field-bgm/[a-z0-9_]+\.(?:ogg|wav)', url): continue
            path = (static / url.lstrip('/')).resolve()
            if not path.is_file() or not path.is_relative_to(static.resolve()): continue
            # Preserve native metadata and loop seconds while serving the much
            # smaller browser copy when it was prepared by optimize_audio.py.
            compressed = path.with_suffix('.ogg')
            if path.suffix == '.wav' and compressed.is_file() and compressed.resolve().is_relative_to(static.resolve()):
                path = compressed.resolve()
                url = '/' + path.relative_to(static.resolve()).as_posix()
            tracks[name] = {key: record[key] for key in ('name', 'url', 'duration', 'loop_start', 'loop_end') if key in record}
            tracks[name]['url'] = url + '?v=' + content_sha(path)
        fields = {}
        for identifier, record in source.get('fields', {}).items():
            selected = [tracks[track['name']] for track in record.get('tracks', []) if isinstance(track, dict) and track.get('name') in tracks]
            if selected: fields[identifier] = {"mat_id": record['mat_id'], "tracks": selected}
        return {"fields": fields, "tracks": tracks,
                "default_tracks": [tracks[record['name']] for record in source.get('default_tracks', []) if record.get('name') in tracks]}

    def defaults(self):
        return {**DEFAULT_SETTINGS, "Language": self.locale, "CardLanguage": self.locale,
                "DefaultBanlist": getattr(self.catalog, "regulation", "2026.10")}

    def asset(self, route):
        target = self.assets.get(route)
        return target if target and target.is_file() and target.resolve().is_relative_to(self.client) else None

    def validate(self, values):
        if not isinstance(values, dict):
            raise ValueError("client_settings 需为对象")
        if set(values) - set(DEFAULT_SETTINGS):
            raise ValueError("设置包含不支持的字段；AI 请求配置只能保存在浏览器")
        choices = {"Language": self.locales, "CardLanguage": self.locales, "DefaultBanlist": self.banlists,
                   "Layout": ("0", "1000", "2000"), "CardStyle": ("OCG_TCG", "RUSH_DUEL"),
                   "ScreenMode": ("1", "2"), "scene_id": [key for key, _ in SCENES]}
        result = {}
        for key, value in values.items():
            if key in NUMBER_RANGES:
                low, high, whole = NUMBER_RANGES[key]
                if type(value) not in (int, float) or not math.isfinite(value) or not low <= value <= high or whole and int(value) != value:
                    raise ValueError(f"{key} 需为 {low}–{high} 范围内的" + ("整数" if whole else "数值"))
                if key in ("FPS", "MenuFPS") and value != 0 and value < 30:
                    raise ValueError(f"{key} 请输入 0 或 30–240 之间的整数")
            elif type(DEFAULT_SETTINGS[key]) is bool:
                if type(value) is not bool:
                    raise ValueError(f"{key} 需为布尔值")
            elif key == "Resolution":
                if not isinstance(value, str) or value != "auto" and not re.fullmatch(r"\d{3,4} x \d{3,4}", value):
                    raise ValueError("分辨率格式不正确")
                if value != "auto" and any(not 320 <= int(part) <= 7680 for part in value.split(" x ")):
                    raise ValueError("分辨率需在 320–7680 范围内")
            elif key == "Background":
                if not isinstance(value, str) or value not in self.backgrounds:
                    raise ValueError("找不到此背景资源")
            elif not isinstance(value, str) or value not in choices[key]:
                raise ValueError(f"{key} 找不到此设置资源")
            result[key] = value
        return result

    def clean_saved(self, values):
        result = self.defaults()
        if isinstance(values, dict):
            for key, value in values.items():
                try:
                    result.update(self.validate({key: value}))
                except ValueError:
                    continue
        return result

    def validate_slots(self, values, names=False):
        if not isinstance(values, dict) or set(values) - set(CONDITIONS):
            raise ValueError("外观情境需为 Duel、Watch 或 Replay")
        result = {}
        for condition, slots in values.items():
            if not isinstance(slots, dict) or set(slots) - {"0", "1"}:
                raise ValueError("玩家槽位需为 0 或 1")
            result[condition] = {}
            for player, selected in slots.items():
                if names:
                    if not isinstance(selected, str) or len(selected) > 80 or any(ord(c) < 32 for c in selected):
                        raise ValueError("玩家名称需为最多 80 字的文本")
                    result[condition][player] = selected.strip()
                    continue
                if not isinstance(selected, dict) or set(selected) - set(SLOT_CATEGORIES):
                    raise ValueError("玩家外观包含不支持的分类")
                result[condition][player] = {}
                for category, item_id in selected.items():
                    if item_id is None and condition in ("Watch", "Replay"):
                        result[condition][player][category] = None
                        continue
                    if not isinstance(item_id, str) or not self.appearance.valid(category, item_id):
                        raise ValueError("找不到此本地外观资源")
                    result[condition][player][category] = item_id
        return result

    def validate_global(self, values):
        if not isinstance(values, dict) or set(values) - {"wallpaper", "override_deck_appearance"}:
            raise ValueError("全局外观包含不支持的字段")
        result = dict(values)
        if "wallpaper" in result and (not isinstance(result["wallpaper"], str) or not self.appearance.valid("wallpaper", result["wallpaper"])):
            raise ValueError("找不到此壁纸资源")
        if "wallpaper" in result and not self.appearance.wallpaper_supported(result["wallpaper"]):
            raise ValueError("此壁纸暂不支持显示完整背景")
        if "override_deck_appearance" in result and type(result["override_deck_appearance"]) is not bool:
            raise ValueError("覆盖卡组外观需为布尔值")
        return result


def merge_slots(previous, patch):
    result = copy.deepcopy(previous)
    for condition, slots in patch.items():
        result.setdefault(condition, {})
        for player, selected in slots.items():
            if isinstance(selected, dict):
                if not selected and condition in ("Watch", "Replay"):
                    result[condition][player] = {}
                    continue
                current = result[condition].setdefault(player, {})
                for category, item_id in selected.items():
                    if item_id is None and condition in ("Watch", "Replay"):
                        current.pop(category, None)
                    else:
                        current[category] = item_id
            else:
                result[condition][player] = selected
    return result
