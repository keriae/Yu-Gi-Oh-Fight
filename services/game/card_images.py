"""Full OCG faces rendered locally from desktop frames, fonts and card data."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
from pathlib import Path
import re
import threading

from shared.paths import WEB_CLIENT
from .public_resources import content_sha
STATIC = WEB_CLIENT
# Match the code loaded in this process, even while a developer edits sources.
_RENDERER_CODE_SHA = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()


class CardImages:
    VERSION = "desktop-card-7"
    SIZE = (704, 1024)
    THUMBNAIL_SIZE = (352, 512)
    THUMBNAIL_VERSION = "card-preview-1"
    ART_THUMBNAIL_VERSION = "art-preview-1"
    # RectTransform coordinates from the shipped CardBuilderOCG prefab.
    NATIVE_SIZE = (723.093, 1054.0)
    RACES = ("战士", "魔法师", "天使", "恶魔", "不死", "机械", "水", "炎", "岩石", "鸟兽", "植物", "昆虫", "雷", "龙", "兽", "兽战士", "恐龙", "鱼", "海龙", "爬虫类", "念动力", "幻神兽", "创造神", "幻龙", "电子界", "幻想魔")
    TYPES = ((0x40, "融合"), (0x80, "仪式"), (0x2000, "同调"), (0x800000, "超量"), (0x4000000, "连接"), (0x1000000, "灵摆"), (0x400000, "反转"), (0x200, "灵魂"), (0x400, "同盟"), (0x800, "二重"), (0x1000, "调整"), (0x4000000, "连接"))

    def __init__(self, config, catalog):
        self.catalog = catalog
        self.client = Path(config["client_dir"]).resolve()
        self.locale = config.get("locale", "zh-CN")
        self.prefer_original_faces = config.get("prefer_original_faces", True)
        self.cache = Path(config["data_dir"]).resolve() / "card-images"
        self.templates = STATIC / "assets/mac-card-templates"
        self.fonts = STATIC / "assets/mac-fonts"
        self.lock = threading.RLock()
        self._font_signature = None
        self.systems = {}
        strings = self.client / "Data/locales" / self.locale / "strings.conf"
        if strings.is_file():
            for line in strings.read_text(encoding="utf-8-sig").splitlines():
                match = re.match(r"!system\s+(\d+)\s+(.+)", line)
                if match:
                    self.systems[int(match[1])] = match[2]

    def find(self, folders, code):
        for folder in folders:
            base = self.client / folder
            if not base.is_dir():
                continue
            base = base.resolve()
            if not base.is_relative_to(self.client):
                continue
            for suffix in (".png", ".jpg", ".webp"):
                candidate = base / (str(code) + suffix)
                if candidate.is_file():
                    path = candidate.resolve()
                    if path.is_relative_to(self.client):
                        return path
        return None

    @staticmethod
    def webp_supported():
        try:
            from PIL import features
        except ImportError:
            return False
        return features.check("webp")

    @staticmethod
    def pillow_version():
        try:
            import PIL
        except ImportError:
            return None
        return PIL.__version__

    def render_dependencies(self):
        dependencies = []
        for name, folder, suffixes in (("frames", self.templates, ("*.png",)),
                                       ("rush", STATIC / "assets/mac-rush-templates", ("*.png",)),
                                       ("fonts", self.fonts, ("*.ttf", "*.otf"))):
            for path in sorted(path for suffix in suffixes for path in folder.glob(suffix)):
                dependencies.append((name + "/" + path.name, content_sha(path)))
        font_signature = tuple(item for item in dependencies if item[0].startswith("fonts/"))
        if self._font_signature is not None and self._font_signature != font_signature:
            self.font.cache_clear()
        self._font_signature = font_signature
        return dependencies

    def render_signature(self, card, style, *, dependencies=None):
        artwork = self.find(("Picture/Art", "Picture/Art2", "Picture/OverFrame"), card["code"])
        dependencies = list(self.render_dependencies() if dependencies is None else dependencies)
        if artwork:
            dependencies.append(("art", content_sha(artwork)))
        encoding = "lossless-webp-q50-m0" if self.webp_supported() else "png-level3"
        signature = (self.VERSION, _RENDERER_CODE_SHA, self.pillow_version(), self.locale,
                     style, encoding, card, self.systems, dependencies)
        return hashlib.sha256(json.dumps(signature, ensure_ascii=False, sort_keys=True).encode()).hexdigest(), artwork

    def cache_identity(self, code, style="OCG_TCG", width=352, *, dependencies=None):
        """A card's render inputs stay stable across unrelated UI releases."""
        if type(width) is not int or width not in (352, 704):
            raise ValueError("卡面宽度仅支持 352 或 704")
        card = self.catalog.card(code)
        if not card or card.get("code") != code:
            raise ValueError("找不到卡片")
        if style not in ("OCG_TCG", "RUSH_DUEL"):
            raise ValueError("卡面风格不正确")
        if 120000000 <= code < 130000000:
            style = "RUSH_DUEL"
        original = self.find(("Picture/CardGenerated", "Picture/CardPics", "CardPics", "Picture/Card"), code) if style == "OCG_TCG" and self.prefer_original_faces else None
        with self.lock:
            source = ("original", content_sha(original)) if original else ("rendered", self.render_signature(card, style, dependencies=dependencies)[0])
            variant = ("card-cache-1", source, self.locale, style, width)
            if width == 352:
                variant += (self.THUMBNAIL_VERSION, self.THUMBNAIL_SIZE, self.pillow_version(),
                            _RENDERER_CODE_SHA, "webp-q90-m2" if self.webp_supported() else "png-level3")
            return hashlib.sha256(json.dumps(variant, ensure_ascii=False).encode()).hexdigest()

    def cache_identities(self, codes, style="OCG_TCG", width=352):
        # Fonts and frames are shared by the whole batch. Hash them once rather
        # than restatting the exported library for every card in an inventory.
        with self.lock:
            dependencies = self.render_dependencies()
            return {code: self.cache_identity(code, style=style, width=width, dependencies=dependencies) for code in codes}

    def art_cache_identity(self, source):
        variant = (self.ART_THUMBNAIL_VERSION, content_sha(source), 352, _RENDERER_CODE_SHA,
                   self.pillow_version(), "webp-q85-m2" if self.webp_supported() else "png-level3")
        return hashlib.sha256(json.dumps(variant).encode()).hexdigest()

    def thumbnail(self, source, code, style):
        try:
            from PIL import Image
        except ImportError:
            raise RuntimeError("小卡面需要 Pillow；请安装 services/game/requirements.txt") from None
        stamp = source.stat()
        source_hash = content_sha(source)
        webp = self.webp_supported()
        fingerprint = (self.THUMBNAIL_VERSION, self.locale, style, self.THUMBNAIL_SIZE,
                       source_hash, stamp.st_size, stamp.st_mtime_ns, _RENDERER_CODE_SHA,
                       self.pillow_version(), "webp-q90-m2" if webp else "png-level3")
        digest = hashlib.sha256(json.dumps(fingerprint).encode()).hexdigest()[:20]
        target = self.cache / f"{code}-352-{digest}.{'webp' if webp else 'png'}"
        if target.is_file():
            return target
        self.cache.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix(".tmp")
        with Image.open(source) as original:
            mode = "RGBA" if "A" in original.getbands() or "transparency" in original.info else "RGB"
            image = original.convert(mode).resize(self.THUMBNAIL_SIZE, Image.Resampling.LANCZOS)
            if webp:
                image.save(temporary, format="WEBP", quality=90, method=2)
            else:
                image.save(temporary, format="PNG", compress_level=3, optimize=False)
        temporary.replace(target)
        return target

    def art_thumbnail(self, source, code):
        """Small deck covers retain the artwork's aspect ratio and original file."""
        try:
            from PIL import Image
        except ImportError:
            raise RuntimeError("小卡图需要 Pillow；请安装 services/game/requirements.txt") from None
        source = Path(source)
        with self.lock:
            webp = self.webp_supported()
            fingerprint = (self.ART_THUMBNAIL_VERSION, content_sha(source), 352, _RENDERER_CODE_SHA,
                           self.pillow_version(),
                           "webp-q85-m2" if webp else "png-level3")
            digest = hashlib.sha256(json.dumps(fingerprint).encode()).hexdigest()[:20]
            target = self.cache / f"{code}-art-352-{digest}.{'webp' if webp else 'png'}"
            if target.is_file():
                return target
            self.cache.mkdir(parents=True, exist_ok=True)
            temporary = target.with_suffix(".tmp")
            with Image.open(source) as original:
                mode = "RGBA" if "A" in original.getbands() or "transparency" in original.info else "RGB"
                image = original.convert(mode)
                if image.width > 352:
                    image = image.resize((352, max(1, round(image.height * 352 / image.width))), Image.Resampling.LANCZOS)
                if webp:
                    image.save(temporary, format="WEBP", quality=85, method=2)
                else:
                    image.save(temporary, format="PNG", compress_level=3, optimize=False)
            temporary.replace(target)
            return target

    def image(self, code, style="OCG_TCG", width=704):
        if type(width) is not int or width not in (352, 704):
            raise ValueError("卡面宽度仅支持 352 或 704")
        card = self.catalog.card(code)
        if not card or card.get("code") != code:
            raise ValueError("找不到卡片")
        # Some deployments already have full faces exported by the native client.
        if style not in ("OCG_TCG", "RUSH_DUEL"):
            raise ValueError("卡面风格不正确")
        if 120000000 <= code < 130000000:
            style = "RUSH_DUEL"
        if width == 352:
            with self.lock:
                source = self.image(code, style=style)
                return self.thumbnail(source, code, style)
        original = self.find(("Picture/CardGenerated", "Picture/CardPics", "CardPics", "Picture/Card"), code) if style == "OCG_TCG" and self.prefer_original_faces else None
        if original:
            return original
        with self.lock:
            signature, artwork = self.render_signature(card, style)
            webp = self.webp_supported()
            digest = signature[:20]
            target = self.cache / f"{code}-{digest}.{'webp' if webp else 'png'}"
            if target.is_file():
                return target
            image = self.render_rush(card, artwork) if style == "RUSH_DUEL" else self.render(card, artwork)
            self.cache.mkdir(parents=True, exist_ok=True)
            temporary = target.with_suffix(".tmp")
            # Full faces remain pixel exact. With lossless WebP, quality controls
            # encoding effort rather than visual quality; method 0 keeps the
            # first uncached request responsive. Small views use the derivative.
            if webp:
                image.save(temporary, format="WEBP", lossless=True, quality=50, method=0)
            else:
                image.save(temporary, format="PNG", compress_level=3, optimize=False)
            temporary.replace(target)
            return target

    @staticmethod
    def frame_name(card):
        ctype = card["type"]
        special = {10000000: "Obelisk", 10000010: "Ra", 10000020: "Osiris", 69890967: "Raviel", 6007213: "Uria", 32491822: "Hamon"}
        if card.get("alias") or card["code"] in special:
            name = special.get(card.get("alias") or card["code"])
            if name:
                return "cardFrame" + name
        if ctype & 0x1000000:
            for flag, name in ((0x800000, "Xyz"), (0x2000, "Synchro"), (0x80, "Ritual"), (0x40, "Fusion"), (0x10, "Normal")):
                if ctype & flag:
                    return "cardFramePendulum" + name
            return "cardFramePendulumEffect"
        for flag, name in ((0x4000000, "Link"), (0x800000, "Xyz"), (0x2000, "Synchro"), (0x80, "Ritual"), (0x40, "Fusion"), (0x4000, "Token"), (0x10, "Normal"), (0x2, "Spell"), (0x4, "Trap")):
            if ctype & flag:
                return "cardFrame" + name
        return "cardFrameEffect"

    def texture(self, name):
        from PIL import Image
        path = self.templates / (name + ".png")
        if not path.is_file():
            return None
        with Image.open(path) as image:
            return image.convert("RGBA")

    @classmethod
    def box(cls, values):
        return tuple(round(value * cls.SIZE[index % 2] / cls.NATIVE_SIZE[index % 2]) for index, value in enumerate(values))

    @classmethod
    def point_size(cls, value):
        return round(value * cls.SIZE[1] / cls.NATIVE_SIZE[1])

    @lru_cache(maxsize=96)
    def font(self, size, numbers=False):
        from PIL import ImageFont
        languages = {"zh-CN": "ChineseSimplified", "zh-TW": "ChineseTraditional", "ja-JP": "Japanese", "ko-KR": "Korean"}
        preferred = ("AtkDef",) if numbers else ("RenderFont" + languages.get(self.locale, "English"), "RenderFontChineseSimplified", "FZZYJW", "Ro_GSan_Serif_Std")
        paths = sorted((*self.fonts.glob("*.ttf"), *self.fonts.glob("*.otf")))
        for name in preferred:
            for path in paths:
                if name.lower() in path.stem.lower():
                    return ImageFont.truetype(str(path), size=size)
        if paths:
            return ImageFont.truetype(str(paths[0]), size=size)
        raise RuntimeError("缺少桌面卡牌字体；请检查 clients/web/assets/mac-fonts")

    def line(self, image, text, xy, size, width, fill="black", numbers=False, align="left"):
        from PIL import Image, ImageDraw
        font = self.font(size, numbers)
        bbox = font.getbbox(text or " ")
        layer = Image.new("RGBA", (max(1, bbox[2] - bbox[0] + 3), max(1, bbox[3] - bbox[1] + 3)))
        ImageDraw.Draw(layer).text((-bbox[0], -bbox[1]), text, font=font, fill=fill)
        if layer.width > width:
            layer = layer.resize((int(width), layer.height), Image.Resampling.LANCZOS)
        x = xy[0] + (width - layer.width if align == "right" else (width - layer.width) // 2 if align == "center" else 0)
        image.alpha_composite(layer, (int(x), int(xy[1])))

    @staticmethod
    def wrapped(text, font, width):
        lines = []
        for paragraph in text.replace("\r", "").split("\n"):
            line = ""
            for char in paragraph:
                candidate = line + char
                if line and font.getlength(candidate) > width:
                    lines.append(line.rstrip())
                    line = char.lstrip()
                else:
                    line = candidate
            lines.append(line.rstrip())
        return lines

    def paragraph(self, image, text, box, maximum=21):
        from PIL import ImageDraw
        x, y, width, height = box
        # Every rule line is included, shrinking only when the native text area requires it.
        for size in range(maximum, 4, -1):
            font = self.font(size)
            lines = self.wrapped(text, font, width)
            spacing = max(size + 2, int(size * 1.16))
            if len(lines) * spacing <= height:
                break
        draw = ImageDraw.Draw(image)
        for index, text_line in enumerate(lines):
            draw.text((x, y + index * spacing), text_line, font=font, fill="black", anchor="lt")

    @staticmethod
    def pendulum_text(desc):
        lines = desc.replace("\r", "").splitlines()
        start = next((i for i in range(1, len(lines)) if lines[i].startswith(("【", "["))), 0)
        if not start:
            return "", desc
        return "\n".join(lines[1:start]).strip(), "\n".join(lines[start + 1:]).strip()

    @staticmethod
    def text_for_render(text):
        return (text.replace("\r", "").replace("\t\n", "\f\f").replace("\n●", "●●●")
                .replace("\n", "").replace("\f\f", "\n").replace("●●●", "\n●")
                .replace("/", "／").replace("\n\n", "\n"))

    def monster_type_text(self, card):
        ids = {0x40: 1056, 0x80: 1057, 0x2000: 1063, 0x800000: 1073, 0x4000000: 1076,
               0x1000000: 1074, 0x400000: 1071, 0x200: 1059, 0x400: 1060, 0x800: 1061, 0x1000: 1062}
        ctype = card["type"]
        suffix = "族" if self.locale.startswith(("zh", "ja")) else ""
        races = [self.systems.get(1020 + index, name) + suffix for index, name in enumerate(self.RACES) if card.get("race", 0) & (1 << index)]
        types = list(dict.fromkeys(self.systems.get(ids[flag], name) for flag, name in self.TYPES if ctype & flag))
        types.append(self.systems.get(1054, "通常") if ctype & 0x10 else self.systems.get(1055, "效果") if ctype & 0x20 else "")
        return "【" + "／".join(filter(None, [*races, *types])) + "】"

    def spell_type_text(self, card):
        name = self.systems.get(1051 if card["type"] & 2 else 1052, "魔法" if card["type"] & 2 else "陷阱")
        suffix = "卡" if self.locale.startswith("zh") else "カード" if self.locale.startswith("ja") else " 카드" if self.locale.startswith("ko") else " Card"
        return "【" + name + suffix

    def render(self, card, artwork):
        try:
            from PIL import Image, ImageDraw, ImageOps
        except ImportError:
            raise RuntimeError("完整卡面需要 Pillow；请执行 python3 -m pip install -r services/game/requirements.txt") from None
        frame = self.texture(self.frame_name(card) + "OF")
        if frame is None:
            raise RuntimeError("缺少桌面 OCG 牌框；请检查 clients/web/assets/mac-card-templates")
        image = Image.new("RGBA", self.SIZE, (0, 0, 0, 255))
        ctype = card["type"]
        monster, pendulum, link, xyz = bool(ctype & 1), bool(ctype & 0x1000000), bool(ctype & 0x4000000), bool(ctype & 0x800000)
        art_box = self.box((89.5465, 196, 544, 544))
        if artwork:
            with Image.open(artwork) as source:
                if pendulum:
                    # The native renderer uses a separate crop for square, wide and tall artwork.
                    native_height, native_center = (622.2, 500) if source.width == source.height else (467.16, 423) if source.width > source.height else (797.64, 589.22)
                    art_box = self.box((50.4465, native_center - native_height / 2, 622.2, native_height))
                art = ImageOps.fit(source.convert("RGBA"), art_box[2:], method=Image.Resampling.LANCZOS)
                image.alpha_composite(art, art_box[:2])
        # The OF sprite contains the original transparent illustration window.
        image.alpha_composite(frame.resize(self.SIZE, Image.Resampling.LANCZOS))
        white_name = link or xyz or not monster
        self.line(image, card["name"], self.box((55, 51)), self.point_size(52), self.box((544, 0))[0], "white" if white_name else "black")
        attribute = "Spell" if ctype & 2 else "Trap" if ctype & 4 else next((name for flag, name in ((0x10, "Light"), (0x20, "Dark"), (0x2, "Water"), (0x4, "Fire"), (0x1, "Earth"), (0x8, "Wind"), (0x40, "Divine")) if card.get("attribute", 0) & flag), "Divine")
        icon = self.texture("attribute" + attribute)
        if icon:
            icon_box = self.box((602, 49, 70, 70))
            image.alpha_composite(icon.resize(icon_box[2:], Image.Resampling.LANCZOS), icon_box[:2])
        if monster and not link:
            level = min(13, max(0, int(card.get("level", 0))))
            star = self.texture("typeRank" if xyz else "typeLevel")
            if star:
                star = star.resize(self.box((50, 50)), Image.Resampling.LANCZOS)
                for index in range(level):
                    x = 61.5465 + index * 50 if xyz else 610.5465 - index * 50
                    image.alpha_composite(star, self.box((x, 128)))
        elif not monster:
            subtype = next((name for flag, name in ((0x100000, "Counter"), (0x80000, "Field"), (0x40000, "Equip"), (0x20000, "Continuous"), (0x10000, "QuickPlay"), (0x80, "Ritual")) if ctype & flag), "None")
            type_icon = self.texture("type" + subtype)
            type_text = self.spell_type_text(card)
            size = self.point_size(41)
            font = self.font(size)
            symbol = self.point_size(36) if type_icon and subtype != "None" else 0
            prefix_width, closing_width = round(font.getlength(type_text)), round(font.getlength("】"))
            right = self.box((655.6135, 0))[0]
            top = self.box((0, 123.35))[1]
            left = right - prefix_width - symbol - closing_width
            self.line(image, type_text, (left, top), size, prefix_width)
            if symbol:
                image.alpha_composite(type_icon.resize((symbol, symbol), Image.Resampling.LANCZOS), (left + prefix_width, top + 3))
            self.line(image, "】", (right - closing_width, top), size, closing_width)
        description = re.sub(r"<[^>]+>", "", card.get("desc", ""))
        if pendulum:
            pendulum_desc, description = self.pendulum_text(description)
            self.paragraph(image, self.text_for_render(pendulum_desc), self.box((116.5465, 667, 490, 110)), maximum=self.point_size(25))
            for x, key in ((57.5465, "lscale"), (623.5465, "rscale")):
                self.line(image, str(card.get(key, 0)), self.box((x, 733)), self.point_size(55), self.box((42, 0))[0], numbers=True, align="center")
        if monster:
            label = self.monster_type_text(card)
            self.line(image, label, self.box((57.5965, 793.838)), self.point_size(26), self.box((607.9, 0))[0])
            self.paragraph(image, self.text_for_render(description), self.box((57.5965, 821.838, 607.9, 132)), maximum=self.point_size(25))
            attack = "?" if card.get("atk", 0) < 0 else str(card.get("atk", 0))
            self.line(image, "ATK/" + attack, self.box((350.0265, 961.838)), self.point_size(46), self.box((150, 0))[0], numbers=True)
            if link:
                count = self.texture("link" + str(card.get("level", 0)) + "R")
                count_box = self.box((515.5465, 965, 145, 24))
                if count:
                    image.alpha_composite(count.resize(count_box[2:], Image.Resampling.LANCZOS), count_box[:2])
                self.link_markers(image, int(card.get("def", 0)))
            else:
                defense = "?" if card.get("def", 0) < 0 else str(card.get("def", 0))
                self.line(image, "DEF/" + defense, self.box((515.5465, 961.838)), self.point_size(46), self.box((145, 0))[0], numbers=True)
            ImageDraw.Draw(image).line((self.box((59, 957.838)), self.box((664, 957.838))), fill="black", width=2)
        else:
            self.paragraph(image, self.text_for_render(description), self.box((57.5965, 793.838, 607.9, 192)), maximum=self.point_size(25))
        self.line(image, str(card["code"]).zfill(8), self.box((36, 1000)), self.point_size(22), self.box((200, 0))[0], "white" if xyz and not pendulum else "black", numbers=True)
        return image.convert("RGB")

    def render_rush(self, card, artwork):
        """Use exported RUSH frames and the native CardBuilderRushDuel anchors."""
        try:
            from PIL import Image, ImageDraw, ImageOps
        except ImportError:
            raise RuntimeError("完整卡面需要 Pillow；请安装 services/game/requirements.txt") from None
        directory = STATIC / "assets/mac-rush-templates"
        def sprite(name):
            path = directory / (name + ".png")
            if not path.is_file():
                return None
            with Image.open(path) as original:
                return original.convert("RGBA")
        name = self.frame_name(card).removeprefix("cardFrame")
        name = {"Osiris": "Slifer"}.get(name, name)
        frame = sprite("rd_Frame_" + name)
        if frame is None:
            raise RuntimeError("缺少原生 RUSH 牌框；请运行 python -m tools.web.export_rush_assets")
        image = Image.new("RGBA", self.SIZE, (0, 0, 0, 255))
        ctype = card["type"]
        monster, pendulum, link, xyz = bool(ctype & 1), bool(ctype & 0x1000000), bool(ctype & 0x4000000), bool(ctype & 0x800000)
        if artwork:
            with Image.open(artwork) as original:
                height, center = (829.6315, 517) if pendulum and original.width < original.height else (513.3859, 362) if pendulum and original.width > original.height else (652, 431)
                art_box = self.box((35.5465, center - height / 2, 652, height))
                image.alpha_composite(ImageOps.fit(original.convert("RGBA"), art_box[2:], method=Image.Resampling.LANCZOS), art_box[:2])
        image.alpha_composite(frame.resize(self.SIZE, Image.Resampling.LANCZOS))
        name_size = 57 if self.locale in ("zh-TW", "ja-JP") else 52 if self.locale in ("zh-CN", "ko-KR") else 65
        self.line(image, card["name"], self.box((40, 27)), self.point_size(name_size), self.box((530, 0))[0], "white" if xyz or link else "black")
        attr = "Spell" if ctype & 2 else "Trap" if ctype & 4 else next((label for flag, label in ((0x10, "Light"), (0x20, "Dark"), (0x2, "Water"), (0x4, "Fire"), (0x1, "Earth"), (0x8, "Wind"), (0x40, "Divine")) if card.get("attribute", 0) & flag), "Divine")
        icon = sprite("native-rd_Attribute_" + attr)
        if icon:
            image.alpha_composite(icon.resize(self.SIZE, Image.Resampling.LANCZOS))
        description = re.sub(r"<[^>]+>", "", card.get("desc", ""))
        # The native MoveParts translates its number/type widgets for pendulum.
        offset = 0
        if pendulum:
            pendulum_desc, description = self.pendulum_text(description)
            self.paragraph(image, self.text_for_render(pendulum_desc), self.box((105.5465, 633, 512, 114)), maximum=self.point_size(28))
            for x, key in ((45.5465, "lscale"), (627.5465, "rscale")):
                self.line(image, str(card.get(key, 0)), self.box((x, 679)), self.point_size(48), self.box((50, 0))[0], "white", numbers=True, align="center")
            offset = 136
        if monster:
            # Tight packed sprites are reconstructed onto their original full
            # card canvas by the exporter, including their textureRectOffset.
            for widget in ("Atk", "Rank" if xyz else "Level" if not link else "", "Def" if not link else ""):
                mark = sprite("native-" + widget) if widget else None
                if mark:
                    translated = Image.new("RGBA", self.SIZE)
                    translated.paste(mark.resize(self.SIZE, Image.Resampling.LANCZOS), (0, -self.box((0, offset))[1]))
                    image.alpha_composite(translated)
            if link:
                for flag, direction in ((1, "BL"), (2, "B"), (4, "BR"), (8, "L"), (32, "R"), (64, "UL"), (128, "U"), (256, "UR")):
                    arrow = sprite("native-rd_Arrow_" + direction)
                    if card.get("def", 0) & flag and arrow:
                        box = self.box((33.2465, 603.5 - offset, 124, 158))
                        image.alpha_composite(arrow.resize(box[2:], Image.Resampling.LANCZOS), box[:2])
            self.line(image, str(card.get("level", 0)), self.box((50.5465, 662 - offset)), self.point_size(72), self.box((90, 0))[0], "white", numbers=True, align="center")
            self.line(image, "?" if card.get("atk", 0) < 0 else str(card.get("atk", 0)), self.box((195.5465, 709 - offset)), self.point_size(46), self.box((180, 0))[0], "white", numbers=True, align="right")
            if not link:
                self.line(image, "?" if card.get("def", 0) < 0 else str(card.get("def", 0)), self.box((419.5465, 709 - offset)), self.point_size(46), self.box((180, 0))[0], "white", numbers=True, align="right")
            label = self.monster_type_text(card)
            self.line(image, label, self.box((57.5465, 757)), self.point_size(28), self.box((516, 0))[0], "white")
        else:
            self.line(image, self.spell_type_text(card) + "】", self.box((57.5465, 757)), self.point_size(28), self.box((516, 0))[0], "white")
        self.paragraph(image, self.text_for_render(description), self.box((49.5465, 803, 624, 174)), maximum=self.point_size(28))
        self.line(image, str(card["code"]).zfill(8), self.box((480, 987)), self.point_size(22), self.box((200, 0))[0], "white", numbers=True, align="right")
        return image.convert("RGB")

    def link_markers(self, image, markers):
        from PIL import Image
        # Native marker bits are carried in the card database's DEF field.
        positions = {1: ("left-down", (51.5465, 694, 85, 85)), 2: ("down", (244.0935, 740, 234.906, 50.5)),
                     4: ("right-down", (587.5465, 694, 85, 85)), 8: ("left", (39.8465, 322.665, 50, 289.87)),
                     32: ("right", (633.5465, 322.665, 51, 289.87)), 64: ("left-up", (51.5465, 156.5, 85, 85)),
                     128: ("up", (244.0935, 145, 234.906, 50.5)), 256: ("right-up", (587.5465, 156.5, 85, 85))}
        for flag, (name, native_box) in positions.items():
            if markers & flag:
                arrow = self.texture("arrow-" + name + "-on")
                if arrow:
                    box = self.box(native_box)
                    image.alpha_composite(arrow.resize(box[2:], Image.Resampling.LANCZOS), box[:2])
