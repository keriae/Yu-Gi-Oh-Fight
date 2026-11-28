"""Cosmetic presentation and media caching outside the native rule fingerprint."""
from __future__ import annotations

import hashlib
import json
import threading
import time
from urllib.parse import urlsplit

from .catalog import AppearanceCatalog as NativeAppearanceCatalog


class AppearanceCatalog(NativeAppearanceCatalog):
    """Extend the pinned asset allowlist without changing card/rule readers.

    JSON descriptors keep their native revision fields. Cacheable media URLs
    follow installed file bytes, including nested model and wallpaper assets.
    """

    def __init__(self, config=None):
        self._asset_revisions = {}
        self._asset_stamps = {}
        self._asset_lock = threading.RLock()
        self._building = True
        super().__init__(config)
        self._building = False
        self._version_media()

    def add_entry(self, entry):
        with self._asset_lock:
            category = self.ALIASES.get(entry.get('category'), entry.get('category'))
            item_id = str(entry.get('id', ''))
            previous = self._items.get(category, {}).get(item_id)
            super().add_entry(entry)
            item = self._items.get(category, {}).get(item_id)
            if item is not None and item is not previous and entry.get('preview_unavailable') is True:
                item.update(preview_unavailable=True, preview_unavailable_reason=str(
                    entry.get('preview_unavailable_reason') or '资源未就绪，暂不能预览或选用。'))
            # The base constructor dispatches add_entry for every installed asset.
            if not self._building:
                self._version_media(force=True)

    def _version_media(self, force=False):
        with self._asset_lock:
            versions, descriptors = {}, {}
            raw_assets = {route: path for route, path in self._assets.items() if not urlsplit(route).query}
            changed = force
            for route, path in raw_assets.items():
                try:
                    info = path.stat()
                    stamp = (info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_dev, info.st_ino)
                    recent = time.time_ns() - info.st_ctime_ns < 2_000_000_000
                    if self._asset_stamps.get(path) != stamp or recent:
                        digest = hashlib.sha256()
                        with path.open('rb') as source:
                            for chunk in iter(lambda: source.read(1024 * 1024), b''):
                                digest.update(chunk)
                        after = path.stat()
                        if stamp != (after.st_size, after.st_mtime_ns, after.st_ctime_ns, after.st_dev, after.st_ino):
                            raise OSError('Appearance asset changed while hashing')
                        revision = digest.hexdigest()
                        changed |= self._asset_revisions.get(path) != revision
                        self._asset_revisions[path] = revision
                        if recent:
                            # Same-tick writes can retain every stat field. Do
                            # not certify a stamp until the write window ends.
                            self._asset_stamps.pop(path, None)
                        else:
                            self._asset_stamps[path] = stamp
                except OSError:
                    changed |= path in self._asset_revisions
                    self._asset_revisions.pop(path, None)
                    self._asset_stamps.pop(path, None)
                    continue
                revision = self._asset_revisions[path]
                if path.suffix.lower() == '.json':
                    # Keep descriptor structure and URLs native. Only their
                    # existing content revision fields follow replacement bytes.
                    descriptors[route] = revision
                else:
                    versions[route] = f'{route}?v={revision}'
            if not changed:
                return
            # Retire old query aliases rather than accumulating every export.
            self._assets = dict(raw_assets)
            self._assets.update({version: raw_assets[route] for route, version in versions.items()})

            def replace(value):
                if isinstance(value, dict):
                    result = {key: replace(item) for key, item in value.items()}
                    for field, revision_field in (('model', 'model_revision'), ('json', 'json_revision')):
                        if revision_field in result and isinstance(result.get(field), str):
                            route = urlsplit(result[field]).path
                            if route in descriptors:
                                result[revision_field] = descriptors[route]
                            elif route in raw_assets:
                                result.pop(revision_field, None)
                    return result
                if isinstance(value, list):
                    return [replace(item) for item in value]
                if isinstance(value, str) and value.startswith('/appearance/'):
                    parts = urlsplit(value)
                    return versions.get(parts.path, parts.path if parts.path in raw_assets else value)
                return value

            self._items = replace(self._items)

    def public(self):
        with self._asset_lock:
            self._version_media()
            return super().public()

    def public_digest(self):
        """Hash the exact public JSON without copying its large model layouts.

        The temporary view stays inside the asset lock and only its hash leaves
        this method. Ordinary public callers still receive isolated deep copies.
        """
        with self._asset_lock:
            self._version_media()
            view = super().public(_copy_item=lambda item: item)
            payload = json.dumps(view, ensure_ascii=False, separators=(",", ":")).encode()
            return hashlib.sha256(payload).hexdigest()

    def defaults(self):
        return {category: next((key for key in sorted(items, key=int)
                                if not items[key].get('preview_unavailable')), '0')
                for category, items in self._items.items()}

    def asset(self, route):
        parts = urlsplit(route)
        if parts.scheme or parts.netloc:
            return None
        return super().asset(parts.path)
