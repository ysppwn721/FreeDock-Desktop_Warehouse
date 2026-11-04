'use strict';

const path = require('node:path');
const key = (value) => path.win32.normalize(String(value || '')).toLowerCase();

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
    const id = key(win.exe);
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
    const exe = resolveExe(pin);
    const id = exe ? key(exe) : '';
    // Shortcuts with arguments (e.g. browser profiles) may share an exe; keep each pin.
    if (id) claimed.add(id);
    const wins = groups.get(id) || [];
    result.push({ ...item, exe, pinned: true, running: wins.length > 0, active: wins.some((w) => w.a), windows: wins });
  }
  const order = new Map(previousItems.map((item, index) => [key(item.exe || item.path), index]));
  const running = [...groups].sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
  for (const [id, wins] of running) {
    if (claimed.has(id)) continue;
    const exe = wins[0].exe;
    result.push({ path: exe, exe, name: path.win32.basename(exe, '.exe'), icon: '', pinned: false,
      running: true, active: wins.some((w) => w.a), windows: wins });
  }
  return result;
}

module.exports = { dockBounds, mergeDockItems };
