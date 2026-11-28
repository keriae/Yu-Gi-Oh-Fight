"""Content versions for public presentation resources, never player storage."""
from __future__ import annotations

from functools import lru_cache
import hashlib
from html import unescape
import json
from pathlib import Path
import re
import stat
import time
from urllib.parse import parse_qsl, quote, unquote, urlencode, urlsplit, urlunsplit

from shared.paths import CONTENT, WEB_CLIENT

_MEDIA = {".png", ".jpg", ".jpeg", ".webp", ".svg", ".woff2", ".ttf", ".otf",
          ".ogg", ".mp3", ".m4a", ".wav", ".mp4", ".webm"}
_IGNORED_PARTS = {"node_modules", "__pycache__", "cache", "data", "logs", "tmp"}
_IGNORED_NAMES = {"credentials.json", "secrets.json", "config.json", "server.json"}
_CSS_URL = re.compile(r"url\(\s*(?:([\"'])(.*?)\1|([^\s\"'()]+))\s*\)", re.I)
_HTML_URL = re.compile(r"\b(src|href|poster)=(['\"])(/assets/[^'\"]+)\2", re.I)


def _stamp(info):
    return info.st_size, info.st_mtime_ns, info.st_ctime_ns


@lru_cache(maxsize=8192)
def _digest(path, size, modified, changed, device, inode):
    with Path(path).open("rb") as source:
        result = hashlib.sha256()
        for block in iter(lambda: source.read(1024 * 1024), b""):
            result.update(block)
        return result.hexdigest()


def content_sha(path):
    path = Path(path)
    for _ in range(3):
        info = path.stat()
        before = (*_stamp(info), info.st_dev, info.st_ino)
        # Linux can give rapid in-place writes the same ctime tick. Hash recent
        # files directly so a preserved mtime cannot reuse the previous bytes.
        # Stable exported resources still benefit from the bounded digest cache.
        hash_file = _digest.__wrapped__ if info.st_ctime_ns >= time.time_ns() - 2_000_000_000 else _digest
        digest = hash_file(str(path), *before)
        after = path.stat()
        if before == (*_stamp(after), after.st_dev, after.st_ino):
            return digest
    raise OSError("Public resource changed while hashing")


def _asset_path(url, static_root, content_root):
    parts = urlsplit(url)
    if parts.scheme or parts.netloc or not parts.path.startswith("/assets/"):
        return None
    relative = unquote(parts.path[len("/assets/"):])
    for base in ((static_root / "assets").resolve(), content_root.resolve()):
        candidate = (base / relative).resolve()
        if candidate.is_relative_to(base) and candidate.is_file():
            return candidate
    return None


def _version_url(url, static_root, content_root):
    target = _asset_path(url, static_root, content_root)
    if target is None:
        return url
    try:
        digest = content_sha(target)
    except OSError:
        return url
    parts = urlsplit(url)
    query = [(key, value) for key, value in parse_qsl(parts.query, keep_blank_values=True)
             if key not in ("v", "rv")]
    query.append(("v", digest))
    return urlunsplit(("", "", parts.path, urlencode(query), parts.fragment))


def versioned_stylesheet(path, *, static_root=None, content_root=None):
    static_root = Path(static_root or WEB_CLIENT)
    content_root = Path(content_root or CONTENT / "client-ui")
    text = Path(path).read_text(encoding="utf-8")
    def replace(match):
        url = match[2] if match[1] else match[3]
        versioned = _version_url(url, static_root, content_root)
        if versioned == url:
            return match[0]
        return f'url("{versioned}")'
    return _CSS_URL.sub(replace, text).encode("utf-8")


def versioned_document(path, *, static_root=None, content_root=None):
    static_root = Path(static_root or WEB_CLIENT)
    content_root = Path(content_root or CONTENT / "client-ui")
    text = Path(path).read_text(encoding="utf-8")
    def replace(match):
        url = _version_url(unescape(match[3]), static_root, content_root)
        # Query delimiters must retain their meaning when parsed as HTML.
        return f'{match[1]}={match[2]}{url.replace("&", "&amp;")}{match[2]}'
    return _HTML_URL.sub(replace, text).encode("utf-8")


def _public_files(root):
    if not root.is_dir():
        return
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if (_IGNORED_PARTS.intersection(relative.parts) or path.name in _IGNORED_NAMES
                or any(part.startswith(".") for part in relative.parts) or ".local." in path.name):
            continue
        try:
            info = path.lstat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            yield path, relative.as_posix(), info


def _root_files(root):
    if not root.is_dir():
        return
    for path in sorted(root.iterdir()):
        if path.name.startswith(".") or path.name in _IGNORED_NAMES or ".local." in path.name:
            continue
        try:
            info = path.lstat()
        except OSError:
            continue
        if stat.S_ISREG(info.st_mode):
            yield path, path.name, info


def _json_sha(value):
    # This deliberately matches Handler.json's response bytes and key order.
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def build_public_cache_manifest(app, *, static_root=None):
    static_root = Path(static_root or WEB_CLIENT)
    content_root = CONTENT / "client-ui"
    assets = {}
    footprint = []
    for path, name, info in _root_files(static_root):
        if path.suffix.lower() not in (".html", ".js", ".mjs", ".css", ".json"):
            continue
        footprint.append(("web/" + name, content_sha(path)))
        if path.suffix.lower() == ".css":
            for match in _CSS_URL.finditer(path.read_text(encoding="utf-8")):
                url = match[2] if match[1] else match[3]
                target = _asset_path(url, static_root, content_root)
                if target is not None:
                    assets[urlsplit(url).path] = content_sha(target)
    for path, name, info in _root_files(static_root / "assets"):
        footprint.append(("assets/" + name, *_stamp(info)))
        if (path.suffix.lower() in _MEDIA or path.name.startswith("client-locale-")
                or path.name.endswith(".manifest.json")):
            assets["/assets/" + quote(name)] = content_sha(path)
    for path, name, info in _public_files(static_root / "assets/mac-field-bgm"):
        if path.suffix.lower() != ".ogg":
            continue
        footprint.append(("mac-field-bgm/" + name, *_stamp(info)))
        assets["/assets/mac-field-bgm/" + quote(name)] = content_sha(path)
    # Card render dependencies are a small, explicit subset of the 2+ GiB
    # exported library. Unmapped media uses bounded freshness, never immutable.
    for folder in ("mac-card-templates", "mac-rush-templates", "mac-fonts"):
        for _, name, info in _public_files(static_root / "assets" / folder):
            footprint.append((folder + "/" + name, *_stamp(info)))
    for path in (Path(__file__), Path(__file__).with_name("card_images.py"),
                 Path(__file__).with_name("preload_resources.py")):
        if not path.is_file():
            continue
        footprint.append(("renderer/" + path.name, content_sha(path)))
    for prefix, folder in (("ui", content_root), ("academy", CONTENT / "deck-academy"),
                           ("cpu", CONTENT / "cpu-opponents"), ("ai", CONTENT / "ai")):
        for path, name, info in _public_files(folder):
            footprint.append((prefix + "/" + name, *_stamp(info)))
            if prefix == "ui" and path.suffix.lower() in _MEDIA:
                url = "/assets/" + quote(name)
                target = _asset_path(url, static_root, content_root)
                if target is not None:
                    assets.setdefault(url, content_sha(target))
    client = Path(app.config["client_dir"])
    inputs = [("regulation", client / "Data/lflist.conf")]
    inputs.extend(("locale/" + path.parent.name, path)
                  for path in sorted((client / "Data/locales").glob("*/cards.cdb")))
    for key in ("card_database", "script_archive"):
        if app.config.get(key):
            inputs.append((key, Path(app.config[key])))
    for name, path in inputs:
        if path.is_file():
            footprint.append((name, *_stamp(path.stat())))
    # Normal exporters replace/add art files atomically, changing the directory
    # stamp. In-place art edits remain bounded by the 300-second media freshness.
    for folder in ("Art", "Art2", "OverFrame", "Card", "CardPics", "CardGenerated"):
        path = client / "Picture" / folder
        if path.is_dir():
            footprint.append(("picture/" + folder, *_stamp(path.stat())))
    catalog = app.catalog
    appearance_digest = getattr(app.appearance_catalog, "public_digest", None)
    api_versions = {
        "/api/academy": _json_sha({"items": getattr(catalog, "decks", catalog.starter_decks)(),
            "recommendations": getattr(catalog, "recommendations", lambda: [])()}),
        "/api/puzzles": _json_sha({"items": catalog.puzzles()}),
        "/api/appearance": (appearance_digest() if callable(appearance_digest)
                            else _json_sha(app.appearance_catalog.public())),
        "/api/settings/resources": _json_sha(app.settings_resources.public()),
    }
    revision = _json_sha({"files": footprint, "assets": assets, "api_versions": api_versions})
    return {"revision": revision, "assets": assets, "api_versions": api_versions}
