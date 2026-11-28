"""Curated public resource inventories and resumable, gzip-compressed batches.

The decoded pack is ``YGORESOURCEPACK1\n``, then repeated JSON metadata lines,
exactly ``size`` raw bytes, and a newline. A final JSON ``done`` line terminates
the pack. Browsers can retain/decode each resource as its bytes arrive without
base64 overhead, ZIP support, or hundreds of independent HTTP connections.
"""
from __future__ import annotations

from collections import OrderedDict
from dataclasses import dataclass
import gzip
import hashlib
import json
import mimetypes
import os
from pathlib import Path
import re
import tempfile
import threading
from urllib.parse import quote, urlencode, urlsplit, unquote

from shared.paths import CONTENT, WEB_CLIENT
from .public_resources import build_public_cache_manifest, content_sha, versioned_stylesheet
from .validation import ApiError

PACK_MAGIC = b"YGORESOURCEPACK1\n"
PACK_TYPE = "application/vnd.ygo.resource-pack"
PACK_MAX_COUNT = 24
PACK_TARGET_BYTES = 2 * 1024 * 1024
MAX_CARD_CODES = 128
_ASSET_URL = re.compile(r"/assets/[A-Za-z0-9_./%~-]+\.(?:png|jpe?g|webp|svg|ogg|woff2|json|bin|js)", re.I)
_CSS_LINK = re.compile(r'<link\b[^>]*rel="stylesheet"[^>]*href="(/[^"?]+\.css)"', re.I)
_PUBLIC_FOLDERS = ("mac-duel-effects", "mac-duel-popup", "mac-duel-labels", "mac-duel-chain", "duel-scenes")
_MEDIA = {".png", ".jpg", ".jpeg", ".webp", ".svg", ".ogg", ".woff2", ".json", ".bin", ".js", ".atlas"}


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def common_card_codes(catalog):
    """Use only installed public CPU, academy, recommendation and puzzle decks."""
    codes = set()
    def visit(value):
        if isinstance(value, dict):
            for key, item in value.items():
                if key in {"main", "extra", "side", "starter_hand"} and isinstance(item, list):
                    codes.update(code for code in item if type(code) is int and 0 < code <= 0x7FFFFFFF)
                elif key in {"cover", "code"} and type(item) is int and 0 < item <= 0x7FFFFFFF:
                    codes.add(item)
                elif isinstance(item, (dict, list)):
                    visit(item)
        elif isinstance(value, list):
            for item in value:
                visit(item)
    for name in ("decks", "starter_decks", "recommendations", "cpu_opponents", "puzzles"):
        method = getattr(catalog, name, None)
        if callable(method):
            visit(method())
    return sorted(code for code in codes
                  if isinstance(card := catalog.card(code), dict) and card.get("code") == code)


def common_cover_codes(catalog):
    codes = set()
    for name in ("decks", "starter_decks", "recommendations", "cpu_opponents"):
        method = getattr(catalog, name, None)
        for item in method() if callable(method) else []:
            code = item.get("cover") if isinstance(item, dict) else None
            if type(code) is int and code > 0:
                codes.add(code)
    return sorted(codes)


def parse_card_codes(value):
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]+(?:,[0-9]+)*", value):
        raise ApiError("请提供逗号分隔的卡片编号")
    values = value.split(",")
    if len(values) > MAX_CARD_CODES:
        raise ApiError(f"每次最多准备 {MAX_CARD_CODES} 种卡片")
    codes = sorted(set(int(code) for code in values))
    if any(code <= 0 or code > 0x7FFFFFFF for code in codes):
        raise ApiError("卡片编号不正确")
    return codes


@dataclass(frozen=True)
class _Resource:
    url: str
    version: str
    size: int
    kind: str
    path: Path | None = None
    payload: bytes | None = None
    code: int | None = None
    width: int | None = None
    exact: bool = True
    cache_id: str | None = None

    def public(self):
        return {"url": self.url, "version": self.version, "bytes": self.size,
                "bytes_exact": self.exact, "kind": self.kind,
                "cache_id": self.cache_id or self.version,
                "decode": "image" if self.kind in {"image", "card", "art"} else None}


class PreloadResources:
    def __init__(self, app, *, static_root=None, content_root=None):
        self.app = app
        self.static = Path(static_root or WEB_CLIENT).resolve()
        self.content = Path(content_root or CONTENT / "client-ui").resolve()
        self.lock = threading.RLock()
        self.plans = OrderedDict()
        self.pack_locks = {}

    def revision(self):
        return build_public_cache_manifest(self.app, static_root=self.static)["revision"]

    def variant(self, locale="", style="OCG_TCG"):
        locale = locale or self.app.config.get("locale", "zh-CN")
        if not isinstance(locale, str) or not re.fullmatch(r"[A-Za-z0-9-]{2,20}", locale):
            raise ApiError("卡片语言不正确")
        if style not in {"OCG_TCG", "RUSH_DUEL"}:
            raise ApiError("卡面风格不正确")
        catalog = self.app.card_catalog_for(locale)
        return locale, style, catalog

    def _asset(self, url):
        route = unquote(urlsplit(url).path)
        if not route.startswith("/assets/"):
            return None
        relative = route.removeprefix("/assets/")
        if "\\" in relative or any(part.startswith(".") for part in Path(relative).parts):
            return None
        for base in ((self.static / "assets").resolve(), self.content):
            target = (base / relative).resolve()
            if target.is_relative_to(base) and target.is_file() and not target.is_symlink():
                return target
        return None

    def _static_resource(self, route, path, payload=None):
        digest = hashlib.sha256(payload).hexdigest() if payload is not None else content_sha(path)
        kind = "image" if path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".svg"} else "asset"
        return _Resource(route + "?v=" + digest, digest, len(payload) if payload is not None else path.stat().st_size,
                         kind, path=path, payload=payload)

    def presentation_resources(self, codes=None):
        """Only installed card videos and registered native summon assets."""
        selected = set(codes) if codes is not None else None
        resources = {}
        settings = getattr(self.app, "settings_resources", None)
        asset = getattr(settings, "asset", None)
        client = Path(self.app.config["client_dir"]).resolve()
        for code, url in getattr(settings, "videos", {}).items():
            if selected is not None and code not in selected:
                continue
            if type(code) is not int or not isinstance(url, str) or not re.fullmatch(r"/card-video/\d{1,10}", url):
                continue
            if int(url.rsplit("/", 1)[1]) != code or not callable(asset):
                continue
            path = asset(url)
            if path is not None:
                path = Path(path).resolve()
                if path.is_file() and path.suffix.lower() == ".mp4" and path.is_relative_to(client):
                    resources[url] = self._static_resource(url, path)

        manifest_route = "/assets/mac-cutins/manifest.json"
        manifest = self._asset(manifest_route)
        if manifest is None:
            return list(resources.values())
        try:
            source = json.loads(manifest.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return list(resources.values())
        items = source.get("items", []) if isinstance(source, dict) else []
        matches = []
        for item in items if isinstance(items, list) else []:
            if not isinstance(item, dict):
                continue
            aliases = item.get("native_aliases", [])
            identities = [item.get("code"), item.get("source_code"), *(aliases if isinstance(aliases, list) else [])]
            if selected is None or any(type(code) is int and code in selected for code in identities):
                matches.append(item)
        if not matches:
            return list(resources.values())
        resources[manifest_route] = self._static_resource(manifest_route, manifest)
        routes = set()
        for item in matches:
            paths = [item.get("json"), item.get("atlas")]
            textures = item.get("textures", [])
            paths.extend(texture.get("path") for texture in (textures if isinstance(textures, list) else []) if isinstance(texture, dict))
            for value in paths:
                if isinstance(value, str):
                    route = value if value.startswith("/") else "/" + value
                    if route.startswith("/assets/mac-cutins/") and Path(urlsplit(route).path).suffix.lower() in _MEDIA - {".js"}:
                        routes.add(urlsplit(route).path)
        common = self.static / "assets/mac-cutins/common"
        if common.is_dir():
            routes.update("/assets/" + quote(path.relative_to(self.static / "assets").as_posix())
                          for path in common.rglob("*") if path.is_file() and not path.is_symlink() and path.suffix.lower() in _MEDIA - {".js"})
        for route in sorted(routes):
            path = self._asset(route)
            if path is not None:
                resources[route] = self._static_resource(route, path)
        return list(resources.values())

    def static_resources(self, locale):
        routes = {"/assets/client-locale-" + quote(locale) + ".json"}
        resources = {}
        index = self.static / "index.html"
        sheets = _CSS_LINK.findall(index.read_text(encoding="utf-8")) if index.is_file() else []
        for route in sheets:
            path = (self.static / route.lstrip("/")).resolve()
            if not path.is_relative_to(self.static) or not path.is_file():
                continue
            payload = versioned_stylesheet(path, static_root=self.static, content_root=self.content)
            resource = self._static_resource(route, path, payload)
            resources[route] = resource
            routes.update(_ASSET_URL.findall(payload.decode("utf-8")))
        for path in sorted(self.static.glob("*.js")):
            routes.update(_ASSET_URL.findall(path.read_text(encoding="utf-8")))
        if index.is_file():
            routes.update(_ASSET_URL.findall(index.read_text(encoding="utf-8")))
        routes.add("/assets/duel-scenes/duel-city-ai-battle-v3.png")
        for folder in _PUBLIC_FOLDERS:
            root = self.static / "assets" / folder
            if root.is_dir():
                for path in sorted(root.rglob("*")):
                    if path.is_file() and not path.is_symlink() and path.suffix.lower() in _MEDIA:
                        routes.add("/assets/" + quote(path.relative_to(self.static / "assets").as_posix()))
        # Video card layers use frame masks and link icons outside the artwork.
        for folder, patterns in (("mac-card-templates", ("*OF.png", "link*.png")),
                                 ("mac-rush-templates", ("rd_Frame_*.png",))):
            directory = self.static / "assets" / folder
            for pattern in patterns:
                for path in directory.glob(pattern):
                    if path.is_file() and not path.is_symlink():
                        routes.add("/assets/" + quote(path.relative_to(self.static / "assets").as_posix()))
        music = self.static / "assets/mac-field-bgm"
        if music.is_dir():
            routes.update("/assets/mac-field-bgm/" + quote(path.name) for path in music.glob("*.ogg") if path.is_file())
        # Top-level clips are short menu/duel sounds; WAV originals are excluded.
        routes.update("/assets/" + quote(path.name) for path in (self.static / "assets").glob("*.ogg") if path.is_file())
        # Page renderers also assemble URLs from filename arrays, so literal
        # source scanning alone would miss mode and academy cover illustrations.
        referenced = set(routes)
        for base in (self.static / "assets", self.content):
            for path in base.iterdir():
                if path.is_file() and path.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp", ".svg"}:
                    route = "/assets/" + quote(path.name)
                    if path.suffix.lower() == ".png" and route not in referenced and self._asset(route[:-4] + ".webp") is not None:
                        continue
                    routes.add(route)
        for route in sorted(routes):
            if "/ui-font-subsets/" in route and "-ui-" not in route:
                continue
            if route.startswith(("/assets/mac-cutins/", "/assets/mac-appearance/mate/")):
                continue
            if route.startswith("/assets/mac-duel-effects/"):
                name = Path(route).name
                if name.endswith(".js"):
                    continue
            path = self._asset(route)
            if path is not None:
                resources[route] = self._static_resource(route, path)
        for route in ("/card-back.svg", "/favicon.svg"):
            path = self.static / route.lstrip("/")
            if path.is_file():
                resources[route] = self._static_resource(route, path)
        # Default identity art comes from the same public allowlist as HTTP.
        appearance = getattr(self.app, "appearance_catalog", None)
        if appearance is not None:
            public = appearance.public()
            defaults = public.get("defaults", {})
            for category in public.get("categories", []):
                if category.get("id") not in {"face", "frame", "protector", "case"}:
                    continue
                for item in category.get("items", []):
                    if str(item.get("id")) != str(defaults.get(category["id"])):
                        continue
                    for key in ("image", "preview"):
                        url = item.get(key)
                        if isinstance(url, str) and url.startswith("/appearance/"):
                            path = appearance.asset(url)
                            if path is not None:
                                route = urlsplit(url).path
                                resources[route] = self._static_resource(route, path)
        resources.update((resource.url.split("?")[0], resource) for resource in self.presentation_resources())
        return list(resources.values())

    def card_resources(self, codes, locale, style, width, revision, catalog):
        if type(width) is not int or width not in {352, 704}:
            raise ApiError("卡面宽度必须为 352 或 704")
        if len(codes) > MAX_CARD_CODES:
            raise ApiError(f"每次最多准备 {MAX_CARD_CODES} 种卡片")
        if any(type(code) is not int or not 0 < code <= 0x7FFFFFFF for code in codes):
            raise ApiError("卡片编号不正确")
        resources = []
        renderer = self.app.localized_images[locale]
        codes = sorted(set(codes))
        for code in codes:
            card = catalog.card(code)
            if not isinstance(card, dict) or card.get("code") != code:
                raise ApiError("找不到卡片", 404)
        identities = renderer.cache_identities(codes, style=style, width=width) if hasattr(renderer, "cache_identities") else {}
        for code in codes:
            query = {"locale": locale, "style": style}
            if width == 352:
                query["width"] = "352"
            query["rv"] = revision
            cache_id = identities.get(code) or renderer.cache_identity(code, style=style, width=width)
            resources.append(_Resource(f"/card-image/{code}?" + urlencode(query), revision,
                                       64 * 1024 if width == 352 else 256 * 1024,
                                       "card", code=code, width=width, exact=False, cache_id=cache_id))
        return resources

    def _plan(self, resources, revision, locale, style, kind, width=None):
        groups, group, group_bytes = [], [], 0
        for resource in resources:
            if group and (len(group) >= PACK_MAX_COUNT or group_bytes + resource.size > PACK_TARGET_BYTES):
                groups.append(group); group, group_bytes = [], 0
            group.append(resource); group_bytes += resource.size
        if group:
            groups.append(group)
        descriptors, packs, records = [], [], {}
        query_codes = sorted({resource.code for resource in resources if resource.kind == "card"})
        for group in groups:
            identity = hashlib.sha256(_json([(resource.url, resource.cache_id or resource.version)
                                            for resource in group])).hexdigest()[:24]
            query = {"kind": kind, "pack": identity, "revision": revision, "locale": locale, "style": style}
            if kind == "cards":
                query.update(codes=",".join(map(str, query_codes)), width=width)
            packs.append({"id": identity, "url": "/api/resources/pack?" + urlencode(query), "count": len(group),
                          "estimated_bytes": sum(resource.size for resource in group),
                          "resource_urls": [resource.url for resource in group]})
            records[identity] = tuple(group)
            descriptors.extend({**resource.public(), "pack_id": identity} for resource in group)
        return {"schema": 1, "revision": revision, "locale": locale, "style": style, "count": len(resources),
                "estimated_bytes": sum(resource.size for resource in resources),
                "bytes_exact": all(resource.exact for resource in resources),
                "resources": descriptors, "packs": packs}, records

    @staticmethod
    def _input_stamp(paths):
        stamps = []
        for path in paths:
            try:
                info = path.stat()
                stamps.append((info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_dev, info.st_ino))
            except OSError:
                stamps.append(None)
        return tuple(stamps)

    def _watch_inputs(self, codes, resources):
        # Keep a small inventory of common card inputs. Stat only these files
        # on a manifest read; no re-render or rescan of the entire art library.
        client = Path(self.app.config["client_dir"])
        folders = [client / name for name in ("Picture/Art", "Picture/Art2", "Picture/OverFrame",
                                              "Picture/CardGenerated", "Picture/CardPics", "Picture/Card", "CardPics")]
        paths = set(folders)
        code_names = {str(code) for code in codes}
        for folder in folders:
            if folder.is_dir():
                for path in folder.iterdir():
                    if path.stem in code_names and path.suffix.lower() in {".png", ".jpg", ".webp"}:
                        paths.add(path)
        paths.update(resource.path for resource in resources if resource.path is not None)
        return tuple(sorted(paths))

    def common_manifest(self, locale="", style="OCG_TCG", *, _check_inputs=True):
        locale, style, catalog = self.variant(locale, style)
        revision = self.revision()
        key = (revision, locale, style)
        with self.lock:
            if key in self.plans:
                cached = self.plans[key]
                if not _check_inputs or self._input_stamp(cached[2]) == cached[3]:
                    self.plans.move_to_end(key)
                    return cached[0]
                self.plans.pop(key)
        codes = common_card_codes(self.app.catalog)
        card_inputs = self._watch_inputs(codes, ())
        initial_card_stamp = self._input_stamp(card_inputs)
        resources = self.static_resources(locale)
        public_apis = {
            "/api/academy": {"items": getattr(self.app.catalog, "decks", self.app.catalog.starter_decks)(),
                             "recommendations": getattr(self.app.catalog, "recommendations", lambda: [])()},
            "/api/puzzles": {"items": self.app.catalog.puzzles()},
        }
        for route, value in public_apis.items():
            payload = _json(value)
            digest = hashlib.sha256(payload).hexdigest()
            resources.append(_Resource(route + "?v=" + digest, digest, len(payload), "json", payload=payload))
        client = Path(self.app.config["client_dir"])
        for code in common_cover_codes(self.app.catalog):
            if code not in codes:
                continue
            source = None
            for folder in ("Art", "Art2", "OverFrame"):
                for suffix in (".jpg", ".png", ".webp"):
                    candidate = client / "Picture" / folder / (str(code) + suffix)
                    if candidate.is_file():
                        source = candidate; break
                if source is not None:
                    break
            if source is not None:
                resources.append(_Resource(f"/card-art/{code}?width=352&rv={revision}", revision,
                                           48 * 1024, "art", path=source, code=code, width=352, exact=False,
                                           cache_id=self.app.card_images.art_cache_identity(source)))
        # Field/card grids use 352px. Full inspection faces can be requested
        # through cards_manifest(width=704) without delaying first preparation.
        for offset in range(0, len(codes), MAX_CARD_CODES):
            resources.extend(self.card_resources(codes[offset:offset + MAX_CARD_CODES], locale, style, 352, revision, catalog))
        plan = self._plan(resources, revision, locale, style, "common")
        plan[0]["common_cards"] = len(codes)
        watched = self._watch_inputs(codes, resources)
        watched_stamp = self._input_stamp(watched)
        if initial_card_stamp != self._input_stamp(card_inputs):
            raise ApiError("资源版本已更新，请重新准备资源", 409)
        plan = (*plan, watched, watched_stamp)
        with self.lock:
            self.plans[key] = plan
            while len(self.plans) > 8:
                self.plans.popitem(last=False)
        return plan[0]

    def cards_manifest(self, codes, locale="", style="OCG_TCG", width=352):
        locale, style, catalog = self.variant(locale, style)
        revision = self.revision()
        resources = self.card_resources(codes, locale, style, width, revision, catalog)
        resources.extend(self.presentation_resources(codes))
        return self._plan(resources, revision, locale, style, "cards", width)[0]

    def pack(self, pack_id, revision, *, kind="common", locale="", style="OCG_TCG", codes=None, width=352):
        locale, style, catalog = self.variant(locale, style)
        if revision != self.revision():
            raise ApiError("资源版本已更新，请重新准备资源", 409)
        if not isinstance(pack_id, str) or not re.fullmatch(r"[a-f0-9]{24}", pack_id):
            raise ApiError("资源包编号不正确")
        if kind == "common":
            # Packs validate their own (at most 24) input identities below.
            # Rechecking all common art is reserved for public manifest reads.
            self.common_manifest(locale, style, _check_inputs=False)
            with self.lock:
                plan = self.plans.get((revision, locale, style))
                if plan is None:
                    raise ApiError("资源版本已更新，请重新准备资源", 409)
                resources = plan[1].get(pack_id)
        elif kind == "cards":
            resources = self.card_resources(codes or [], locale, style, width, revision, catalog)
            resources.extend(self.presentation_resources(codes or []))
            resources = self._plan(resources, revision, locale, style, "cards", width)[1].get(pack_id)
        else:
            raise ApiError("资源包类型不正确")
        if resources is None:
            raise ApiError("找不到资源包", 404)
        # Input identities also detect an in-place artwork update when the
        # export directory's timestamp itself did not change.
        renderer = self.app.localized_images[locale]
        card_identities = {}
        if hasattr(renderer, "cache_identities"):
            for size in {resource.width for resource in resources if resource.kind == "card"}:
                codes_at_size = [resource.code for resource in resources if resource.kind == "card" and resource.width == size]
                card_identities.update({(code, size): identity for code, identity in renderer.cache_identities(codes_at_size, style=style, width=size).items()})
        for resource in resources:
            if resource.kind == "art":
                identity = self.app.card_images.art_cache_identity(resource.path)
            elif resource.code is not None:
                identity = card_identities.get((resource.code, resource.width)) or renderer.cache_identity(resource.code, style=style, width=resource.width)
            elif resource.path is not None and resource.payload is None:
                identity = content_sha(resource.path)
            else:
                identity = resource.cache_id or resource.version
            if identity != (resource.cache_id or resource.version):
                with self.lock:
                    self.plans.pop((revision, locale, style), None)
                raise ApiError("资源版本已更新，请重新准备资源", 409)
        folder = Path(self.app.config["data_dir"]).resolve() / "resource-packs" / revision / (locale + "-" + style)
        folder.mkdir(parents=True, exist_ok=True)
        lock_key = (revision, locale, style, pack_id)
        with self.lock:
            lock = self.pack_locks.setdefault(lock_key, threading.Lock())
        with lock:
            cached = sorted(folder.glob(pack_id + "-*.pack.gz"))
            if cached:
                return cached[0]
            fd, temporary = tempfile.mkstemp(prefix=pack_id + "-", suffix=".tmp", dir=folder)
            os.close(fd)
            temporary = Path(temporary)
            digest = hashlib.sha256()
            try:
                with temporary.open("wb") as destination, gzip.GzipFile(fileobj=destination, mode="wb", filename="", mtime=0, compresslevel=6) as packed:
                    def write(data):
                        digest.update(data); packed.write(data)
                    write(PACK_MAGIC)
                    for resource in resources:
                        payload = resource.payload
                        path = resource.path
                        if resource.kind == "art":
                            path = self.app.card_images.art_thumbnail(path, resource.code)
                        elif resource.code is not None:
                            path = self.app.localized_images[locale].image(resource.code, style=style, width=resource.width)
                        size = len(payload) if payload is not None else path.stat().st_size
                        sha = hashlib.sha256(payload).hexdigest() if payload is not None else content_sha(path)
                        if resource.exact and sha != resource.version:
                            raise ApiError("资源版本已更新，请重新准备资源", 409)
                        mime = "application/json" if resource.kind == "json" else mimetypes.guess_type(str(path))[0] or "application/octet-stream"
                        write(_json({"url": resource.url, "type": mime, "size": size, "sha256": sha,
                                     "cache_id": resource.cache_id or resource.version}) + b"\n")
                        if payload is not None:
                            write(payload)
                        else:
                            emitted = hashlib.sha256()
                            emitted_bytes = 0
                            with path.open("rb") as source:
                                for block in iter(lambda: source.read(64 * 1024), b""):
                                    emitted.update(block); emitted_bytes += len(block)
                                    write(block)
                            if emitted_bytes != size or emitted.hexdigest() != sha:
                                raise ApiError("资源版本已更新，请重新准备资源", 409)
                        write(b"\n")
                    write(_json({"done": True, "count": len(resources)}) + b"\n")
                if revision != self.revision():
                    raise ApiError("资源版本已更新，请重新准备资源", 409)
                target = folder / f"{pack_id}-{digest.hexdigest()}.pack.gz"
                temporary.replace(target)
                return target
            finally:
                temporary.unlink(missing_ok=True)


_SERVICES_LOCK = threading.Lock()


def preload_resources(app, *, static_root=None, content_root=None):
    with _SERVICES_LOCK:
        service = getattr(app, "_public_preload_resources", None)
        if service is None:
            service = PreloadResources(app, static_root=static_root, content_root=content_root)
            app._public_preload_resources = service
        return service
