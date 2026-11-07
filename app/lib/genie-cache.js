'use strict';

// Keep only a few compressed pictures, never decoded full-screen surfaces.
function createGenieCache({ maxEntries = 2, maxBytes = 6 * 1024 * 1024, ttl = 180000, now = Date.now } = {}) {
  const entries = new Map();
  const key = window => String(window.h);
  const sameIdentity = (a, b) => a.appId && b.appId ? a.appId.toLowerCase() === b.appId.toLowerCase() :
    !!a.exe && String(a.exe).toLowerCase() === String(b.exe || '').toLowerCase();
  function prune() {
    for (const [id, value] of entries) if (now() - value.at > ttl) entries.delete(id);
    let bytes = [...entries.values()].reduce((total, value) => total + value.bytes, 0);
    while (entries.size > maxEntries || bytes > maxBytes) {
      const id = entries.keys().next().value;
      bytes -= entries.get(id).bytes; entries.delete(id);
    }
  }
  function remember(window, source) {
    if (!source?.image || !window.h) return;
    const bytes = source.image.length * 2;
    if (bytes > maxBytes) return;
    entries.delete(key(window));
    entries.set(key(window), { window: { ...window }, source, bytes, at: now() });
    prune();
  }
  function get(window) {
    prune();
    const value = entries.get(key(window));
    if (value && sameIdentity(value.window, window)) return value;
    entries.delete(key(window)); return null;
  }
  return { remember, get, remove: window => entries.delete(key(window)), clear: () => entries.clear(),
    size: () => { prune(); return entries.size; } };
}

module.exports = { createGenieCache };
