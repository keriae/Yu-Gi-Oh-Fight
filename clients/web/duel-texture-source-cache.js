/** Reuse decoded public images, never renderer-owned GPU textures. */
export function publicDuelTextureSource(url) {
  if (typeof url !== 'string' || /[\\#]/.test(url)) return false;
  let path;
  try { path = decodeURIComponent(url.split('?')[0]); } catch { return false; }
  if (path.split('/').some(part => part === '.' || part === '..')) return false;
  return (
    /^\/card-image\/[1-9]\d*(?:\?[^#]*)?$/.test(url) ||
    /^\/assets\/[^?#]+(?:\?[^#]*)?$/.test(url) || url === '/card-back.svg'
  );
}

export function createDuelTextureSourceCache({
  maxEntries = 128,
  maxBytes = 64 * 1024 * 1024,
  maxAge = 5 * 60 * 1000,
  now = () => Date.now(),
} = {}) {
  const entries = new Map();
  let bytes = 0;
  function remove(entry) {
    if (entries.get(entry.url) !== entry) return;
    entries.delete(entry.url);
    bytes -= entry.bytes;
  }
  function trim() {
    while (entries.size > maxEntries || bytes > maxBytes)
      remove(entries.values().next().value);
  }
  function notify(entry, kind, value) {
    const listeners = [...entry.listeners];
    entry.listeners.clear();
    // A disposed consumer must never stop delivery to another live renderer.
    for (const listener of listeners) {
      try { listener[kind]?.(value); } catch {}
    }
  }
  function lookup(url) {
    const entry = entries.get(url);
    if (!entry) return null;
    if (now() - entry.time >= maxAge) {
      remove(entry);
      return null;
    }
    entries.delete(url);
    entries.set(url, entry);
    return entry;
  }
  return {
    lookup,
    begin(url) {
      if (!publicDuelTextureSource(url) || maxEntries <= 0 || maxBytes <= 0 || maxAge <= 0) return null;
      const existing = lookup(url);
      if (existing) return existing;
      const entry = {url, image: null, bytes: 0, time: now(), status: 'pending', listeners: new Set()};
      entries.set(url, entry);
      trim();
      return entry;
    },
    subscribe(entry, load, error) {
      const listener = {load, error};
      entry.listeners.add(listener);
      return () => entry.listeners.delete(listener);
    },
    complete(entry, image) {
      if (!entry || entry.status !== 'pending') return;
      entry.status = 'ready';
      if (entries.get(entry.url) === entry) {
        const width = Number(image?.naturalWidth || image?.width) || 0;
        const height = Number(image?.naturalHeight || image?.height) || 0;
        const size = width * height * 4;
        if (size > 0 && Number.isFinite(size) && size <= maxBytes) {
          entry.image = image;
          entry.bytes = size;
          entry.time = now();
          bytes += size;
          trim();
        } else remove(entry);
      }
      notify(entry, 'load', image);
    },
    fail(entry, error) {
      if (!entry || entry.status !== 'pending') return;
      entry.status = 'failed';
      remove(entry);
      notify(entry, 'error', error);
    },
    clear() { entries.clear(); bytes = 0; },
    get size() { return entries.size; },
    get bytes() { return bytes; },
  };
}
