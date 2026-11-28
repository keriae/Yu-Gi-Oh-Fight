#!/usr/bin/env python3
"""Copy native FightText dictionaries and installed InterString overrides."""
import json
import re

from services.game.client_settings import LOCALE_NAMES

from shared.paths import ROOT, CONTENT, WEB_CLIENT
FACT_LABELS = {
    'en-US': ('Level', 'Rank'), 'zh-TW': ('等級', '階級'), 'ja-JP': ('レベル', 'ランク'),
    'ko-KR': ('레벨', '랭크'), 'de-DE': ('Stufe', 'Rang'), 'es-ES': ('Nivel', 'Rango'),
    'fr-FR': ('Niveau', 'Rang'), 'it-IT': ('Livello', 'Rango'), 'pt-PT': ('Nível', 'Classe'),
}


def system_strings(path):
    result = {}
    if path.is_file():
        for line in path.read_text(encoding="utf-8-sig").splitlines():
            match = re.fullmatch(r"!system\s+(\d+)\s+(.+)", line)
            if match: result[int(match[1])] = match[2].strip()
    return result


def main():
    source = CONTENT / "client-ui/localization"
    locale_root = ROOT / "vendor/MDPro3-mac/Data/locales"
    output = WEB_CLIENT / "assets"
    native_chinese = system_strings(locale_root / "zh-CN/strings.conf")
    for locale in LOCALE_NAMES:
        fallback = "zh-TW" if locale == "zh-TW" else "en-US"
        entries = {} if locale == "zh-CN" else json.loads((source / (fallback + ".json")).read_text())
        path = locale_root / locale / "translation.conf"
        if locale not in ("zh-CN", "en-US", "zh-TW") and path.is_file():
            for line in path.read_text(encoding="utf-8-sig").splitlines():
                if line.startswith("#") or "->" not in line:
                    continue
                key, value = line.split("->", 1)
                if key and value and key != value:
                    entries[key] = value.replace("@n", "\n")
        for key, value in list(entries.items()):
            normalized = key.replace("▾", "· 选择").replace("☑", "✓")
            entries.setdefault(normalized, value.replace("▾", "·").replace("☑", "✓"))
        localized_system = system_strings(locale_root / locale / "strings.conf")
        if locale != "zh-CN":
            for key, value in zip(('等级', '阶级'), FACT_LABELS.get(locale, ())):
                entries.setdefault(key, value)
            for identifier in range(1010, 1077):
                key, value = native_chinese.get(identifier), localized_system.get(identifier)
                if key and value and key != "？？？":
                    entries.setdefault(key, value)
                    if 1020 <= identifier <= 1045:
                        entries.setdefault(key + "族", value)
        target = output / ("client-locale-" + locale + ".json")
        target.write_text(json.dumps({"locale": locale, "translations": entries,
            "source": str((source / (fallback + ".json")).relative_to(ROOT)) if locale != "zh-CN" else "native simplified Chinese",
            "native_locale": str(path.relative_to(ROOT))}, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(locale, len(entries))


if __name__ == "__main__": main()
