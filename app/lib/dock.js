'use strict';

const path = require('node:path');
const key = (value) => path.win32.normalize(String(value || '')).toLowerCase();
const groupKey = win => win.appId ? 'app:' + String(win.appId).toLowerCase() : key(win.exe);

// One stable screen and one constant-height native window, including popovers.
function dockBounds(display, count, iconSize, replaceTaskbar) {
  const area = display.bounds;
  const work = display.workArea || area;
  const bottom = replaceTaskbar ? area.y + area.height : Math.min(area.y + area.height, work.y + work.height);
  const width = Math.min(Math.max(count * (iconSize + 12) + 530, 600), area.width);
  const height = Math.min(460, area.height);
  return { x: area.x + Math.round((area.width - width) / 2), y: bottom - height, width, height };
}

// Pins keep their order; every unpinned running app is appended without a cap.
function mergeDockItems(pins, catalog, windows, resolveExe, previousItems = []) {
  const byPath = new Map(catalog.map((item) => [key(item.path), item]));
  const groups = new Map();
  for (const win of windows) {
    if (!win || !win.exe || !win.t || !(win.v || win.m)) continue;
    const id = groupKey(win);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(win);
  }
  const result = [];
  const claimed = new Set();
  const seenPins = new Set();
  for (const pin of pins) {
    if (seenPins.has(key(pin))) continue;
    seenPins.add(key(pin));
    const item = byPath.get(key(pin)) || { path: pin, name: path.win32.basename(pin, path.win32.extname(pin)), icon: '' };
    const resolved = resolveExe(pin);
    const target = typeof resolved === 'string' ? { exe: resolved } : resolved || {};
    const appId = target.appId || '';
    const matches = [...groups].filter(([id, wins]) => appId ? id === 'app:' + appId.toLowerCase() : target.exe && key(wins[0].exe) === key(target.exe));
    // Shortcuts with arguments (e.g. browser profiles) may share an exe; keep each pin.
    for (const [id] of matches) claimed.add(id);
    const wins = matches.flatMap(([, windows]) => windows);
    const exe = wins[0]?.exe || target.exe || '';
    result.push({ ...item, exe, appId, pinned: true, running: wins.length > 0, active: wins.some((w) => w.a), windows: wins });
  }
  const order = new Map(previousItems.map((item, index) => [groupKey({ ...item, exe: item.exe || item.path }), index]));
  const running = [...groups].sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
  for (const [id, wins] of running) {
    if (claimed.has(id)) continue;
    const exe = wins[0].exe;
    result.push({ path: exe, exe, appId: wins[0].appId || '', name: path.win32.basename(exe, '.exe'), icon: '', pinned: false,
      running: true, active: wins.some((w) => w.a), windows: wins });
  }
  return result;
}

// Rectangles are all in DIP; native physical coordinates are converted by main.
function dockOccluded(bar, windows, foreground = {}) {
  if (foreground.desktop) return false;
  const candidates = windows.filter(w => String(w.h) !== String(foreground.h));
  if (foreground.h && !foreground.own) candidates.push({ v: true, ...foreground });
  return candidates.some(w => w.v && !w.m && !w.overlay && !w.own && !w.desktop &&
    [w.x, w.y, w.width, w.height].every(Number.isFinite) && w.width >= 80 && w.height >= 60 &&
    w.x < bar.x + bar.width && w.x + w.width > bar.x && w.y < bar.y + bar.height && w.y + w.height > bar.y);
}

module.exports = { dockBounds, mergeDockItems, dockOccluded };
