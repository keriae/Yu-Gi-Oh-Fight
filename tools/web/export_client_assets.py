#!/usr/bin/env python3
"""Export browser assets from the shipped mac client without Unity or screenshots.

Requires UnityPy, Pillow, fonttools[woff] and imageio-ffmpeg. Source bundles remain
the authority; manifests record the original bundle and exported object name.
"""
from __future__ import annotations

import argparse
from collections import defaultdict
import hashlib
from functools import lru_cache
import io
import json
import math
from pathlib import Path
import re
import subprocess
import sqlite3
import tempfile

from PIL import Image, ImageDraw, ImageFont
import UnityPy

from shared.paths import ROOT, UNITY_CLIENT, WEB_CLIENT
BUNDLES = ROOT / "vendor/MDPro3-mac/StandaloneOSX/MDPro3"
MASTER = ROOT / "vendor/MDPro3-mac/StandaloneOSX/MasterDuel"
ASSETS = WEB_CLIENT / "assets"
DEFAULTS = {"avatar": 1010001, "frame": 1030001, "sleeve": 1070001, "field": 1090001}
CATEGORIES = {"profileicon": "avatar", "profileframe": "frame", "fieldicon": "field"}


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_manifest(path: Path, items: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps({"schema": 1, "items": items}, ensure_ascii=False, indent=2) + "\n")
    temporary.replace(path)


def image_objects(bundle: Path):
    env = UnityPy.load(str(bundle))
    sprites, textures = [], []
    for obj in env.objects:
        if obj.type.name in ("Sprite", "Texture2D"):
            data = obj.read()
            try:
                img = data.image
            except Exception:
                continue
            (sprites if obj.type.name == "Sprite" else textures).append((data.m_Name, img))
    return sprites or textures


def native_sleeve_image(directory: Path):
    """Follow the native protector material instead of choosing auxiliary art.

    Protector bundles can include larger mask/focus textures or numbered pairs.
    Only PMat._MainTex identifies the image displayed on the physical sleeve.
    """
    env = UnityPy.load(str(directory))
    images = {}
    for obj in env.objects:
        if obj.type.name != "Material":
            continue
        material = obj.read()
        if material.m_Name != "PMat":
            continue
        for key, value in material.m_SavedProperties.m_TexEnvs:
            if key != "_MainTex" or not value.m_Texture.m_PathID:
                continue
            try:
                texture = value.m_Texture.read()
                reader = texture.object_reader
                if reader.type.name != "Texture2D":
                    raise ValueError("main image is not a Texture2D")
                bundle = reader.assets_file.parent
                source = next(Path(path) for path, file in env.files.items() if file is bundle)
                image = texture.image
            except Exception as error:
                raise ValueError(f"Cannot read native sleeve main texture in {directory}: {error}") from error
            images[(source, texture.m_Name)] = (source, texture.m_Name, image)
    if len(images) != 1:
        raise ValueError(f"Expected one native sleeve main texture in {directory}, found {len(images)}")
    return next(iter(images.values()))


@lru_cache(maxsize=2)
def item_text(prefix: str):
    path = ROOT / "vendor/MDPro3-mac/Data/locales/zh-CN/IDS" / (prefix + ".txt")
    result, current, lines = {}, None, []
    if not path.exists(): return result
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        match = re.fullmatch(r"\[" + prefix + r"\.ID(\d+)\]", line)
        if match or line.startswith("["):
            if current is not None: result[current] = "\n".join(lines).strip()
            current, lines = (int(match[1]) if match else None), []
        elif current is not None: lines.append(line)
    if current is not None: result[current] = "\n".join(lines).strip()
    return result


def image_record(category: str, code: int, bundle: Path, name: str, image: Image.Image) -> dict:
    path = ASSETS / "mac-appearance" / category / f"{code}.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    # Retain native pixels, including the client's exact alpha mask and borders.
    image.save(path, optimize=True)
    return {"category": category, "id": code, "name": item_text("IDS_ITEM").get(code, ""),
            "description": item_text("IDS_ITEMDESC").get(code, ""), "path": str(path.relative_to(ASSETS.parent)),
            "source_bundle": str(bundle.relative_to(ROOT)), "object_name": name,
            "sha256": sha(path), "width": image.width, "height": image.height}


def export_appearance(defaults_only: bool = False, appearance_ids: set[int] | None = None):
    selected_ids = None if appearance_ids is None else set(appearance_ids)
    candidates = defaultdict(list)
    for path in BUNDLES.glob("icon_assets_*.bundle"):
        match = re.fullmatch(r"icon_assets_(profileicon|profileframe|fieldicon)(\d+)(.*?)\.bundle", path.name)
        if match:
            category = CATEGORIES[match[1]]
            code = int(match[2])
            if (selected_ids is None or code in selected_ids) and (not defaults_only or DEFAULTS[category] == code):
                priority = 2 if "_hd" in match[3] else 1 if "_sd" in match[3] else 0
                candidates[(category, code)].append((priority, path))
    for directory in (MASTER / "Protector").iterdir():
        if directory.is_dir() and directory.name.isdigit():
            code = int(directory.name)
            if (selected_ids is None or code in selected_ids) and (not defaults_only or DEFAULTS["sleeve"] == code):
                candidates[("sleeve", code)].append((2, directory))
    out = []
    for (category, code), options in sorted(candidates.items(), key=lambda x: (x[0][1] not in DEFAULTS.values(), x[0])):
        for _, path in sorted(options, reverse=True):
            if category == "sleeve":
                bundle, name, img = native_sleeve_image(path)
                record = image_record(category, code, bundle, name, img)
                if img.width <= 4 or img.height <= 4:
                    record.update(preview_unavailable=True, preview_unavailable_reason="原生卡套图像尚未提供，暂不能预览或选用。")
                out.append(record)
                break
            images = image_objects(path)
            if images:
                name, img = max(images, key=lambda x: x[1].width * x[1].height)
                out.append(image_record(category, code, path, name, img))
                break
    exported_count = len(out)
    manifest = ASSETS / "mac-appearance/manifest.json"
    if manifest.exists():
        previous = json.loads(manifest.read_text())["items"]
        by_key = {(v["category"], str(v["id"])): v for v in previous}
        for record in out:
            key = (record["category"], str(record["id"]))
            merged = {**by_key.get(key, {}), **record}
            # The new path contains native pixels until thumbnails are rebuilt.
            # Keep model/animation metadata, but never retain stale image hashes.
            merged.pop("preview_path", None)
            merged.pop("preview_sha256", None)
            if record["category"] == "sleeve" and not record.get("preview_unavailable"):
                merged.pop("preview_unavailable", None)
                merged.pop("preview_unavailable_reason", None)
            by_key[key] = merged
        out = list(by_key.values())
    write_manifest(manifest, out)
    print(f"Exported {exported_count} appearance images; retained {len(out)} manifest entries.", flush=True)


def export_fonts():
    from fontTools.ttLib import TTFont
    names = {"SourceHanSansSC-Medium": "mac-body-medium", "SourceHanSansSC-Bold": "mac-body-bold",
             "RenderFontChineseSimplified": "mac-card-chinese", "RenderFontEnglish": "mac-card-english",
             "Yu-Gi-Oh! ITC Stone Serif M": "mac-card-serif", "AtkDef": "mac-card-atkdef"}
    bundle = BUNDLES / "font_assets_all.bundle"
    out = []
    for obj in UnityPy.load(str(bundle)).objects:
        if obj.type.name != "Font":
            continue
        data = obj.read()
        if data.m_Name not in names:
            continue
        payload = bytes(data.m_FontData)
        raw = ASSETS / "mac-fonts" / (data.m_Name + (".otf" if payload[:4] == b"OTTO" else ".ttf"))
        raw.parent.mkdir(parents=True, exist_ok=True)
        raw.write_bytes(payload)
        font = TTFont(io.BytesIO(payload))
        font.flavor = "woff2"
        path = ASSETS / (names[data.m_Name] + ".woff2")
        font.save(path)
        out.append({"name": data.m_Name, "path": str(path.relative_to(ASSETS.parent)),
                    "native_path": str(raw.relative_to(ASSETS.parent)),
                    "source_bundle": str(bundle.relative_to(ROOT)), "sha256": sha(path)})
    write_manifest(ASSETS / "mac-fonts.manifest.json", out)
    print(f"Exported {len(out)} bundled fonts.", flush=True)


def export_audio():
    from imageio_ffmpeg import get_ffmpeg_exe
    names = {"bgm_menu_01": "mac-menu", "se_menu_decide": "mac-decide", "se_menu_cancel": "mac-cancel"}
    out = []
    for source, name in names.items():
        bundle = BUNDLES / f"sound_assets_{source}.bundle"
        for obj in UnityPy.load(str(bundle)).objects:
            if obj.type.name != "AudioClip":
                continue
            clip = obj.read()
            for sample_name, sample in clip.samples.items():
                path = ASSETS / (name + ".ogg")
                with tempfile.TemporaryDirectory(prefix="fight-audio-") as td:
                    wave = Path(td) / sample_name
                    wave.write_bytes(sample)
                    subprocess.run([get_ffmpeg_exe(), "-v", "error", "-y", "-i", str(wave),
                                    "-c:a", "libvorbis", "-q:a", "5", str(path)], check=True)
                record = {"name": clip.m_Name, "path": str(path.relative_to(ASSETS.parent)),
                          "source_bundle": str(bundle.relative_to(ROOT)), "sha256": sha(path)}
                if source == "bgm_menu_01":
                    record.update(loop_start=12.433, loop_end=151.100)
                out.append(record)
    write_manifest(ASSETS / "mac-audio.manifest.json", out)
    print(f"Exported {len(out)} audio clips.", flush=True)


def subset_fonts():
    from fontTools import subset
    from fontTools.ttLib import TTFont
    characters = set(chr(i) for i in range(32, 127))
    for start, end in ((0x2000, 0x206f), (0x3000, 0x303f), (0xff00, 0xffef)):
        characters.update(chr(i) for i in range(start, end + 1))
    sources = list((UNITY_CLIENT / "Assets/Scripts/YuGiOhFight/Client/UI/Client").glob("*.cs"))
    sources += list(WEB_CLIENT.glob("*.js"))
    sources += list((ROOT / "vendor/MDPro3-mac/Data/locales/zh-CN/IDS").glob("IDS_ITEM*.txt"))
    for path in sources:
        characters.update(path.read_text(encoding="utf-8"))
    for locale in ("zh-CN", "zh-SC", "zh-TW"):
        path = ROOT / "vendor/MDPro3-mac/Data/locales" / locale / "cards.cdb"
        if path.exists():
            with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
                for row in db.execute("SELECT * FROM texts"):
                    for text in row:
                        if isinstance(text, str): characters.update(text)
    records = []
    for style, source in (("medium", "SourceHanSansSC-Medium"), ("bold", "SourceHanSansSC-Bold")):
        native = ASSETS / "mac-fonts" / (source + ".otf")
        font = TTFont(native)
        options = subset.Options()
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes={ord(character) for character in characters})
        subsetter.subset(font)
        font.flavor = "woff2"
        path = ASSETS / f"mac-body-{style}.woff2"
        temporary = path.with_suffix(".tmp.woff2")
        font.save(temporary)
        temporary.replace(path)
        records.append({"name": source, "path": str(path.relative_to(ASSETS.parent)), "sha256": sha(path),
                        "native_path": str(native.relative_to(ASSETS.parent)), "characters": len(characters),
                        "bytes": path.stat().st_size, "sources": "FightClient C# + browser UI + Chinese appearance IDS + zh-CN/zh-SC/zh-TW cards.cdb"})
    write_manifest(ASSETS / "mac-body-subset.manifest.json", records)
    fonts_manifest = ASSETS / "mac-fonts.manifest.json"
    if fonts_manifest.exists():
        items = json.loads(fonts_manifest.read_text())["items"]
        for item in items:
            match = next((record for record in records if record["name"] == item["name"]), None)
            if match: item.update(sha256=match["sha256"], subset_characters=match["characters"])
        write_manifest(fonts_manifest, items)
    print(f"Subset body fonts to {len(characters)} game/UI characters.", flush=True)


def export_lp_font():
    from fontTools import subset
    from fontTools.ttLib import TTFont
    bundle = BUNDLES / "font_assets_all.bundle"
    for obj in UnityPy.load(str(bundle)).objects:
        if obj.type.name != "Font": continue
        data = obj.read()
        if data.m_Name != "FOT-KafuTechnoStd-H": continue
        native = ASSETS / "mac-fonts/FOT-KafuTechnoStd-H.otf"
        payload = bytes(data.m_FontData)
        native.write_bytes(payload)
        font = TTFont(io.BytesIO(payload))
        subsetter = subset.Subsetter(subset.Options())
        subsetter.populate(unicodes=range(32, 127))
        subsetter.subset(font)
        font.flavor = "woff2"
        path = ASSETS / "mac-lp.woff2"
        font.save(path)
        manifest = ASSETS / "mac-fonts.manifest.json"
        items = json.loads(manifest.read_text())["items"] if manifest.exists() else []
        items = [item for item in items if item["name"] != data.m_Name]
        items.append({"name": data.m_Name, "path": str(path.relative_to(ASSETS.parent)), "sha256": sha(path),
                      "native_path": str(native.relative_to(ASSETS.parent)), "source_bundle": str(bundle.relative_to(ROOT)),
                      "subset_characters": "ASCII 32–126"})
        write_manifest(manifest, items)
        print("Exported original native LP font, with ASCII subset.", flush=True)
        return
    raise RuntimeError("Native LP font was not found.")


def appearance_thumbnails(appearance_ids: set[int] | None = None):
    selected_ids = None if appearance_ids is None else set(appearance_ids)
    manifest = ASSETS / "mac-appearance/manifest.json"
    items = json.loads(manifest.read_text())["items"]
    updated = 0
    for item in items:
        if selected_ids is not None and int(item["id"]) not in selected_ids:
            continue
        original = ASSETS.parent / item.get("preview_path", item["path"])
        image = Image.open(original)
        image.thumbnail((256, 256), Image.Resampling.LANCZOS)
        path = ASSETS / "mac-appearance" / item["category"] / "thumb" / f'{item["id"]}.png'
        path.parent.mkdir(parents=True, exist_ok=True)
        image.save(path, optimize=True)
        item.update(preview_path=str(original.relative_to(ASSETS.parent)), preview_sha256=sha(original),
                    path=str(path.relative_to(ASSETS.parent)), sha256=sha(path), width=image.width, height=image.height)
        updated += 1
    write_manifest(manifest, items)
    print(f"Created {updated} 256px browsing thumbnails; native previews retained.", flush=True)


def export_mates():
    from tools.web.export_native_mates import inventory
    manifest = ASSETS / "mac-appearance/manifest.json"
    items = json.loads(manifest.read_text())["items"] if manifest.exists() else []
    previous = {int(item["id"]): item for item in items if item["category"] == "mate"}
    # Items is the native availability and ordering authority, including the
    # interleaved premium forms. Never truncate or sort this inventory by ID.
    records = inventory()
    candidates = {record["id"]: BUNDLES / f'icon_assets_{record["id"]}.bundle' for record in records}
    rules = UNITY_CLIENT / "Assets/Scripts/YuGiOhFight/Client/Duel/BG/PremiumMateRules.cs"
    variant_bases = {}
    if rules.is_file():
        for match in re.finditer(r"new PremiumMateRule\((\d+),\s*(\d+),([^\n]*)\)", rules.read_text()):
            base, sub = int(match[1]), int(match[2])
            variant_bases[sub] = base
            for variant in re.findall(r"\b100\d{4}\b", match[3]):
                variant_bases[int(variant)] = base
    atlas = BUNDLES / "icon_assets_spriteatlas_mate.bundle"
    environment = UnityPy.load(str(atlas), *(str(path) for path in candidates.values() if path.is_file()))
    sprites = {}
    for obj in environment.objects:
        if obj.type.name == "Sprite":
            data = obj.read()
            if re.fullmatch(r"100\d{4}", data.m_Name): sprites[int(data.m_Name)] = data
    added, failed, icon_fallbacks = [], [], []
    names, descriptions = item_text("IDS_ITEM"), item_text("IDS_ITEMDESC")
    for record in records:
        code = int(record["id"])
        icon_code = code
        sprite = sprites.get(icon_code)
        if sprite is None and code in variant_bases:
            # A premium form without an installed icon keeps its real base icon.
            # The distinct model remains registered and the provenance is explicit.
            icon_code = variant_bases[code]
            sprite = sprites.get(icon_code)
        if sprite is None:
            failed.append({"id": code, "error": "No installed native companion sprite"})
            continue
        try:
            name, image = sprite.m_Name, sprite.image
            bundle = candidates.get(icon_code) or BUNDLES / f"icon_assets_{icon_code}.bundle"
            if not bundle.is_file(): bundle = atlas
            item = {**previous.get(code, {}), **image_record("mate", code, bundle, name, image)}
        except Exception as error:
            failed.append({"id": code, "error": str(error)})
            continue
        item.update(name=names.get(code) or record.get("native_name") or "coming soon",
                    description=descriptions.get(code) or record.get("native_description") or "coming soon")
        item["source_atlas_bundle"] = str(atlas.relative_to(ROOT))
        item["native_resource_path"] = record["path"]
        item["icon_source_id"] = icon_code
        if code in variant_bases:
            item.update(premium_variant=True, premium_base_id=variant_bases[code])
        if icon_code != code:
            item["icon_fallback"] = "premium_base"
            icon_fallbacks.append({"id": code, "icon_source_id": icon_code})
        original = ASSETS.parent / item["path"]
        image.thumbnail((256, 256), Image.Resampling.LANCZOS)
        path = ASSETS / "mac-appearance/mate/thumb" / f"{code}.png"
        path.parent.mkdir(parents=True, exist_ok=True)
        image.save(path, optimize=True)
        item.update(preview_path=str(original.relative_to(ASSETS.parent)), preview_sha256=sha(original),
                    path=str(path.relative_to(ASSETS.parent)), sha256=sha(path), width=image.width, height=image.height)
        added.append(item)
    if not added: raise RuntimeError("Native companion atlas export produced no images.")
    write_manifest(manifest, [item for item in items if item["category"] != "mate"] + added)
    print(json.dumps({"native_ready_installed": len(records), "exported_mates": len(added),
                      "icon_fallbacks": icon_fallbacks, "failed": failed}, ensure_ascii=False), flush=True)
    if failed: raise RuntimeError("Native companion icon export failed for: " + ", ".join(str(item["id"]) for item in failed))


def appearance_metadata():
    path = ASSETS / "mac-appearance/manifest.json"
    items = json.loads(path.read_text())["items"]
    for item in items:
        code = int(item["id"])
        item.update(name=item_text("IDS_ITEM").get(code, ""), description=item_text("IDS_ITEMDESC").get(code, ""))
    write_manifest(path, items)
    print(f"Embedded native Chinese names/descriptions for {len(items)} appearances.", flush=True)


def export_cutins():
    from tools.web.export_summon_assets import export_selected
    export_selected()


def export_skin():
    # Exact CPU equivalent of FightSkin.MakeAmbient. Unity texture y=0 is bottom.
    width, height = 512, 288
    image = Image.new("RGBA", (width, height))
    pixels = image.load()
    for y in range(height):
        for x in range(width):
            u, v = x / width, y / height
            blue = math.exp(-((u - .68) ** 2 * 7 + (v - .62) ** 2 * 5))
            low = math.exp(-((u - .08) ** 2 * 14 + (v - .02) ** 2 * 13))
            arc = abs(math.sqrt((u - .78) ** 2 + (v - .14) ** 2) - .67)
            line = max(0, min(1, (.003 - arc) / .003)) * .018
            grain = ((x * 29 + y * 71) % 19) / 19 * .002
            rgb = (.016 + blue * .009 + low * .003 + grain + line,
                   .035 + blue * .021 + low * .027 + grain + line,
                   .052 + blue * .037 + low * .039 + grain + line)
            pixels[x, height - 1 - y] = tuple(round(min(1, z) * 255) for z in rgb) + (255,)
    image.save(ASSETS / "mac-ambient.png", optimize=True)
    for kind, name in enumerate(("panel", "button", "action")):
        im = Image.new("RGBA", (96, 96))
        px = im.load()
        for y in range(96):
            for x in range(96):
                edge = min(x+y, x+95-y, 95-x+y, 190-x-y)
                alpha = max(0, min(1, edge-6))
                t = y/95
                grain = ((x*37+y*61)%23-11)*.0009
                shade = (.88 + .175*t if kind == 0 else .76 + .38*t if kind == 1 else .81+.26*t+.07*t**8) + grain
                gray = round(min(1, shade)*255)
                px[x, 95-y] = (gray, gray, gray, round(alpha*255))
        im.save(ASSETS / f"mac-surface-{name}.png", optimize=True)
    # Nine-slice frame has the same clipped 7px corner, top highlight and lower rim.
    for name, rgb in {"gold":(117,99,69), "border":(43,65,77), "cyan":(98,214,232)}.items():
        points=[(8,1),(88,1),(95,8),(95,88),(88,95),(8,95),(1,88),(1,8)]
        paths=[]
        for i,a in enumerate(points):
            b=points[(i+1)%8]
            elevation=1-(a[1]+b[1])/192
            color=tuple(round(c*(f+(1-f)*elevation)) for c,f in zip(rgb,(.62,.65,.69)))
            paths.append(f'<path d="M{a[0]} {a[1]}L{b[0]} {b[1]}" stroke="rgb{color}"/>')
        svg='<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><g fill="none" stroke-width="1">'+''.join(paths)+'</g><path d="M9 3H87L93 9V87L87 93H9L3 87V9Z" fill="none" stroke="rgb'+str(rgb)+'" stroke-opacity=".15"/></svg>'
        (ASSETS/f"mac-frame-{name}.svg").write_text(svg)
    print("Exported client procedural skin.", flush=True)

    # A fixed inscription is artwork, rendered using the mac client's actual
    # Songti SC Bold (TTC index 1). The Apple font itself is not redistributed.
    songti = Path("/System/Library/Fonts/Supplemental/Songti.ttc")
    if songti.exists():
        font = ImageFont.truetype(str(songti), 120, index=1)
        text = "唤醒传说中的白龙"
        width = math.ceil(sum(font.getlength(c) for c in text) + 2*(len(text)-1))
        mask = Image.new("L", (width, 216))
        draw = ImageDraw.Draw(mask)
        x = 0
        for character in text:
            draw.text((x, 0), character, font=font, fill=255)
            x += font.getlength(character) + 2
        title = Image.new("RGBA", mask.size)
        bounds = mask.getbbox()
        top, bottom = bounds[1], bounds[3]
        for y in range(216):
            fraction = max(0, min(1, (y-top)/max(1,bottom-top)))
            color = tuple(round(a+(b-a)*fraction) for a,b in zip((233,217,184),(165,139,97)))+(255,)
            ImageDraw.Draw(title).line((0,y,width,y), fill=color)
        title.putalpha(mask)
        title.save(ASSETS / "mac-home-title.png", optimize=True)


def export_card_textures():
    bundle = BUNDLES / "prefab_assets_scriptableobjects.bundle"
    env = UnityPy.load(str(bundle), str(BUNDLES / "texture_assets_all.bundle"))
    out = []
    path_root = ASSETS / "mac-card-templates"
    path_root.mkdir(parents=True, exist_ok=True)
    by_id = {obj.path_id: obj for obj in env.objects}
    container = next(obj.read_typetree() for obj in env.objects if obj.type.name == "MonoBehaviour"
                     and obj.read_typetree().get("m_Name") == "TextureContainer")
    for name, pointer in container.items():
        if not re.match(r"cardFrame|attribute|type|link\d|unknownCard|cardBackDefault|banned|limit", name):
            continue
        if not isinstance(pointer, dict) or not pointer.get("m_PathID"):
            continue
        obj = by_id.get(pointer["m_PathID"])
        if not obj or obj.type.name not in ("Sprite", "Texture2D"):
            continue
        data = obj.read()
        image = data.image
        path = path_root / (name + ".png")
        image.save(path, optimize=True)
        out.append({"name": name, "object_name": data.m_Name, "path": str(path.relative_to(ASSETS.parent)),
                    "width": image.width, "height": image.height, "sha256": sha(path),
                    "source_bundle": str(bundle.relative_to(ROOT))})
    for obj in env.objects:
        if obj.type.name != "Sprite":
            continue
        data = obj.read()
        if not re.fullmatch(r"arrow-[A-Za-z-]+-(on|off)", data.m_Name):
            continue
        image = data.image
        path = path_root / (data.m_Name + ".png")
        image.save(path, optimize=True)
        out.append({"name": data.m_Name, "object_name": data.m_Name, "path": str(path.relative_to(ASSETS.parent)),
                    "width": image.width, "height": image.height, "sha256": sha(path),
                    "source_bundle": str((BUNDLES / "texture_assets_all.bundle").relative_to(ROOT))})
    write_manifest(path_root / "manifest.json", out)
    print(f"Exported {len(out)} card textures.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--appearance", action="store_true")
    parser.add_argument("--defaults-only", action="store_true")
    parser.add_argument("--fonts", action="store_true")
    parser.add_argument("--audio", action="store_true")
    parser.add_argument("--skin", action="store_true")
    parser.add_argument("--card-textures", action="store_true")
    parser.add_argument("--subset-fonts", action="store_true")
    parser.add_argument("--appearance-thumbnails", action="store_true")
    parser.add_argument("--appearance-ids", type=int, nargs="+", help="Only refresh these appearance IDs; retain other manifest entries")
    parser.add_argument("--cutins", action="store_true")
    parser.add_argument("--lp-font", action="store_true")
    parser.add_argument("--mates", action="store_true")
    parser.add_argument("--appearance-metadata", action="store_true")
    args = parser.parse_args()
    ASSETS.mkdir(parents=True, exist_ok=True)
    if args.appearance_ids and not (args.appearance or args.appearance_thumbnails):
        parser.error("--appearance-ids requires --appearance or --appearance-thumbnails")
    if args.appearance: export_appearance(args.defaults_only, args.appearance_ids)
    if args.fonts: export_fonts()
    if args.audio: export_audio()
    if args.skin: export_skin()
    if args.card_textures: export_card_textures()
    if args.subset_fonts: subset_fonts()
    if args.appearance_thumbnails: appearance_thumbnails(args.appearance_ids)
    if args.cutins: export_cutins()
    if args.lp_font: export_lp_font()
    if args.mates: export_mates()
    if args.appearance_metadata: appearance_metadata()
    if not any((args.appearance, args.fonts, args.audio, args.skin, args.card_textures, args.subset_fonts, args.appearance_thumbnails, args.cutins, args.lp_font, args.mates, args.appearance_metadata)):
        parser.error("Choose one or more asset export switches.")


if __name__ == "__main__":
    main()
