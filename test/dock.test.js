'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { dockBounds, mergeDockItems, dockOccluded } = require('../app/lib/dock');
const { normalize, DEFAULTS } = require('../app/lib/settings');

test('Dock bottom stays fixed on negative-coordinate displays and work-area changes', () => {
  const display = { bounds: { x: -1920, y: -200, width: 1920, height: 1080 }, workArea: { x: -1920, y: -200, width: 1920, height: 1032 } };
  for (const count of [0, 1, 12, 80]) {
    const b = dockBounds(display, count, 48, true);
    assert.equal(b.y + b.height, 880);
    assert.ok(b.x >= -1920 && b.x + b.width <= 0);
    assert.equal(dockBounds(display, count, 48, false).y + b.height, 832);
  }
  const small = dockBounds({ bounds: { x: 0, y: 0, width: 400, height: 300 } }, 99, 64, true);
  assert.equal(small.y, 0);
  assert.equal(small.width, 400);
});

test('Dock merges shortcut targets case-insensitively and includes all running apps', () => {
  const catalog = [{ path: 'C:\\桌面\\浏览器.lnk', name: '浏览器', icon: 'icon' }];
  const windows = [{ exe: 'C:\\Apps\\Browser.exe', h: 1, t: '窗口一', v: true, a: true },
    { exe: 'c:\\apps\\browser.EXE', h: 2, t: '窗口二', m: true },
    ...Array.from({ length: 25 }, (_, i) => ({ exe: `C:\\Apps\\App${i}.exe`, h: i + 3, t: '任务', v: true }))];
  const items = mergeDockItems([catalog[0].path], catalog, windows, () => 'c:\\apps\\browser.exe');
  assert.equal(items.length, 26);
  assert.equal(items[0].windows.length, 2);
  assert.equal(items[0].active, true);
  assert.equal(items[0].pinned, true);
  assert.equal(items[25].pinned, false);
});

test('Pins retain order when apps stop, empty pins remain empty, and duplicates collapse', () => {
  const pins = ['C:\\A.exe', 'C:\\文件 目录', 'c:\\a.EXE'];
  const items = mergeDockItems(pins, [], [], (p) => p.endsWith('.exe') ? p : '');
  assert.deepEqual(items.map((i) => i.path), pins.slice(0, 2));
  assert.equal(items[0].running, false);
  assert.deepEqual(mergeDockItems([], [], [], () => ''), []);
});

test('Running application order remains stable when foreground and window Z-order change', () => {
  const windows = ['a', 'b', 'c'].map((name, i) => ({ exe: `C:\\${name}.exe`, h: i + 1, t: name, v: true }));
  const previous = mergeDockItems([], [], windows, (p) => p);
  const next = mergeDockItems([], [], [windows[2], windows[0], windows[1]], (p) => p, previous);
  assert.deepEqual(next.map((i) => i.path), previous.map((i) => i.path));
});

test('Dock settings survive migration, partial updates and invalid values', () => {
  const migrated = normalize({ favorites: ['旧收藏'] }, { hotkey: 'Alt+Q' });
  assert.equal(migrated.dockAutoHide, true);
  assert.deepEqual(migrated.dockPins, []);
  const saved = normalize({ dockPins: ['C:\\A.exe', 'C:\\A.exe'], dockPinsInitialized: true,
    dockAutoHide: false, dockIconSize: 1000, dockDisplay: '2' }, DEFAULTS);
  assert.equal(saved.dockIconSize, 64);
  assert.deepEqual(saved.dockPins, ['C:\\A.exe']);
  const invalid = normalize({ dockAutoHide: 'false', dockIconSize: NaN, dockDisplay: null }, saved);
  assert.equal(invalid.dockAutoHide, false);
  assert.equal(invalid.dockIconSize, 64);
  assert.equal(invalid.dockDisplay, '2');
  assert.equal(normalize({ dockMagnify: false }, invalid).dockPinsInitialized, true);
  assert.equal(migrated.dockSmartHide, false);
  assert.equal(normalize({ dockSmartHide: 'true' }, saved).dockSmartHide, false);
  assert.equal(normalize({ dockAccent: '#123456' }, normalize({ dockSmartHide: true }, saved)).dockSmartHide, true);
});

test('smart hide detects real overlap, including background windows and negative display coordinates', () => {
  const bar = { x: -1100, y: 720, width: 600, height: 70 };
  const window = { h: 1, v: true, x: -1400, y: 50, width: 900, height: 740 };
  assert.equal(dockOccluded(bar, [window]), true);
  assert.equal(dockOccluded(bar, [{ ...window, y: 0, height: 720 }]), false);
  assert.equal(dockOccluded(bar, [{ ...window, x: -500 }]), false);
  assert.equal(dockOccluded(bar, [window], { h: 2, v: true, x: 50, y: 50, width: 100, height: 100 }), true);
});

test('smart hide ignores minimized, hidden, click-through and own windows; desktop stays visible', () => {
  const bar = { x: 100, y: 700, width: 600, height: 70 };
  const window = { h: 1, v: true, x: 0, y: 0, width: 900, height: 900 };
  for (const patch of [{ m: true }, { v: false }, { overlay: true }, { own: true }, { desktop: true }]) {
    assert.equal(dockOccluded(bar, [{ ...window, ...patch }]), false, JSON.stringify(patch));
  }
  assert.equal(dockOccluded(bar, [window], { desktop: true }), false);
  assert.equal(dockOccluded(bar, [{ ...window, x: NaN }]), false);
});

test('fresh foreground geometry replaces the stale task snapshot during resize and minimize', () => {
  const bar = { x: 100, y: 700, width: 600, height: 70 };
  const window = { h: 1, v: true, x: 0, y: 0, width: 900, height: 900 };
  assert.equal(dockOccluded(bar, [window], { ...window, height: 400 }), false);
  assert.equal(dockOccluded(bar, [window], { ...window, m: true }), false);
  assert.equal(dockOccluded(bar, [], window), true);
});
