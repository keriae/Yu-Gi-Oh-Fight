"""Negotiated gzip with a bounded cache of public file representations."""
from collections import OrderedDict
import gzip
import threading

MIN_GZIP_BYTES = 512
MAX_GZIP_BYTES = 16 * 1024 * 1024
MAX_CACHE_BYTES = 32 * 1024 * 1024
MAX_CACHE_ENTRIES = 128
GZIP_SUFFIXES = {".html", ".css", ".js", ".mjs", ".json", ".svg", ".txt", ".tiktoken", ".bin"}
_cache = OrderedDict()
_cache_bytes = 0
_lock = threading.Lock()


def accepts_gzip(header):
    qualities = {}
    for entry in (header or "").split(","):
        name, *parameters = entry.strip().lower().split(";")
        quality = 1.0
        for parameter in parameters:
            key, _, value = parameter.strip().partition("=")
            if key == "q":
                try:
                    quality = float(value)
                except ValueError:
                    quality = 0
        qualities[name] = quality if 0 <= quality <= 1 else 0
    return qualities.get("gzip", qualities.get("*", 0)) > 0


def gzip_payload(payload, cache_key=None):
    """Return gzip only when it saves bytes; private JSON is never retained."""
    global _cache_bytes
    if not MIN_GZIP_BYTES <= len(payload) <= MAX_GZIP_BYTES:
        return None
    if cache_key is not None:
        with _lock:
            cached = _cache.get(cache_key)
            if cached is not None:
                _cache.move_to_end(cache_key)
                return cached or None
    compressed = gzip.compress(payload, compresslevel=6, mtime=0)
    result = compressed if len(compressed) + 32 < len(payload) else b""
    if cache_key is not None:
        with _lock:
            previous = _cache.pop(cache_key, b"")
            _cache_bytes -= len(previous)
            _cache[cache_key] = result
            _cache_bytes += len(result)
            while _cache_bytes > MAX_CACHE_BYTES or len(_cache) > MAX_CACHE_ENTRIES:
                _, removed = _cache.popitem(last=False)
                _cache_bytes -= len(removed)
    return result or None
