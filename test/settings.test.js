'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULTS,
  SETTINGS_FILE,
  settingsPath,
  loadSettings,
  normalize,
  saveSettings,
  resetSettings,
} = require('../app/lib/settings');

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  try {
    return fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

test('DEFAULTS 与契约第 2 节 / 5.1 节逐字段一致', () => {
  assert.strictEqual(DEFAULTS.schemaVersion, 2); // v2：托盘按钮默认改 native，见 settings.js 的 migrate()
  assert.strictEqual(DEFAULTS.hotkey, 'Control+Alt+Space');
  assert.strictEqual(DEFAULTS.autoLaunch, false);
  assert.strictEqual(DEFAULTS.hideAfterLaunch, true);
  assert.strictEqual(DEFAULTS.showHidden, false);
  assert.strictEqual(DEFAULTS.sortMode, 'name');
  assert.strictEqual(DEFAULTS.gridSize, 'm');
  assert.deepStrictEqual(DEFAULTS.favorites, []);
  assert.deepStrictEqual(DEFAULTS.hidden, []);
  assert.deepStrictEqual(DEFAULTS.groups, []);
  assert.deepStrictEqual(DEFAULTS.lastOpened, {});
  assert.strictEqual(DEFAULTS.recentLimit, 12);
  assert.strictEqual(DEFAULTS.panelWidth, 1180);
  assert.strictEqual(DEFAULTS.panelOpacity, 0.8);
  assert.strictEqual(DEFAULTS.themeMode, 'wallpaper');
  assert.strictEqual(DEFAULTS.firstRunDone, false);
  assert.strictEqual(DEFAULTS.updatedAt, 0);
  // CONTRACT 5.1 追加字段
  assert.strictEqual(DEFAULTS.hideDesktopIcons, true);
  assert.strictEqual(DEFAULTS.restoreIconsOnQuit, true);

  assert.strictEqual(SETTINGS_FILE, 'settings.json');
  assert.strictEqual(settingsPath('C:\\data'), path.join('C:\\data', 'settings.json'));
});

test('loadSettings: 文件不存在返回 DEFAULTS 深拷贝，互不影响', () =>
  withTemp((dir) => {
    const loaded = loadSettings(path.join(dir, '不存在的目录'));
    assert.deepStrictEqual(loaded, DEFAULTS);

    loaded.favorites.push('C:\\污染.txt');
    loaded.groups.push({ id: 'x', name: 'x', icon: '📁', paths: [] });
    loaded.panelWidth = 9999;
    assert.deepStrictEqual(DEFAULTS.favorites, []);
    assert.deepStrictEqual(DEFAULTS.groups, []);
    assert.strictEqual(DEFAULTS.panelWidth, 1180);
  }));

test('saveSettings: 原子写 + 自动补 updatedAt + roundtrip（中文/空格路径）', () =>
  withTemp((dir) => {
    const target = path.join(dir, '数据 目录');
    const before = Date.now();
    const saved = saveSettings(target, {
      ...DEFAULTS,
      favorites: ['C:\\Users\\我 的\\桌面\\一个 文件.txt'],
      panelOpacity: 0.88,
      hideDesktopIcons: false,
      themeMode: 'pure',
    });

    assert.ok(saved.updatedAt >= before && saved.updatedAt <= Date.now());
    assert.strictEqual(saved.panelOpacity, 0.88);
    assert.strictEqual(saved.hideDesktopIcons, false);
    assert.strictEqual(saved.themeMode, 'pure');

    const file = settingsPath(target);
    assert.ok(fs.existsSync(file), 'settings.json 应该已落盘');
    assert.strictEqual(fs.existsSync(`${file}.tmp`), false, '不应残留 .tmp 文件');

    const loaded = loadSettings(target);
    assert.deepStrictEqual(loaded, saved);
    assert.strictEqual(loaded.favorites[0], 'C:\\Users\\我 的\\桌面\\一个 文件.txt');

    // 覆盖写：第二次保存应替换旧内容
    const second = saveSettings(target, { ...loaded, panelWidth: 1500 });
    const reloaded = loadSettings(target);
    assert.strictEqual(reloaded.panelWidth, 1500);
    assert.deepStrictEqual(reloaded, second);
  }));

test('saveSettings: 允许传局部 patch，缺失字段补默认值', () =>
  withTemp((dir) => {
    const saved = saveSettings(dir, { panelOpacity: 0.7 });
    assert.strictEqual(saved.panelOpacity, 0.7);
    assert.strictEqual(saved.panelWidth, DEFAULTS.panelWidth);
    assert.strictEqual(saved.hotkey, DEFAULTS.hotkey);
    assert.deepStrictEqual(saved.favorites, []);
    assert.ok(saved.updatedAt > 0);
  }));

test('loadSettings: JSON 损坏 -> 原文件改名 .corrupt-<ts> 并回退默认', () =>
  withTemp((dir) => {
    fs.mkdirSync(dir, { recursive: true });
    const file = settingsPath(dir);
    fs.writeFileSync(file, '{ 这不是 JSON', 'utf8');

    const loaded = loadSettings(dir);
    assert.deepStrictEqual(loaded, DEFAULTS);
    assert.strictEqual(fs.existsSync(file), false, '损坏文件应被移走');

    const corruptFiles = fs.readdirSync(dir).filter((name) => name.startsWith('settings.json.corrupt-'));
    assert.strictEqual(corruptFiles.length, 1);
    assert.match(corruptFiles[0], /^settings\.json\.corrupt-\d+$/);
    // 原内容必须原样保留，方便人工抢救
    assert.strictEqual(fs.readFileSync(path.join(dir, corruptFiles[0]), 'utf8'), '{ 这不是 JSON');

    // 再读一次不再产生新的 .corrupt 文件
    assert.deepStrictEqual(loadSettings(dir), DEFAULTS);
    assert.strictEqual(
      fs.readdirSync(dir).filter((name) => name.startsWith('settings.json.corrupt-')).length,
      1,
    );
  }));

test('loadSettings: 顶层不是对象（数组/字符串）也按损坏处理', () =>
  withTemp((dir) => {
    const file = settingsPath(dir);
    for (const bad of ['[]', '"hello"', 'null', '42']) {
      fs.writeFileSync(file, bad, 'utf8');
      assert.deepStrictEqual(loadSettings(dir), DEFAULTS, `${bad} 应回退默认值`);
    }
    const corruptFiles = fs.readdirSync(dir).filter((name) => name.startsWith('settings.json.corrupt-'));
    assert.strictEqual(corruptFiles.length, 4);
  }));

test('normalize: 白名单 / 类型校验 / 数字 clamp / 数组去重 / groups 清洗', () => {
  const out = normalize(
    {
      hotkey: '  Control+Shift+D  ',
      autoLaunch: true,
      hideAfterLaunch: false,
      showHidden: true,
      hideDesktopIcons: false,
      restoreIconsOnQuit: false,
      sortMode: 'mtime',
      gridSize: 'l',
      favorites: ['C:\\a', 'C:\\a', 42, null, ' C:\\b '],
      hidden: ['C:\\h', 'C:\\h', ''],
      groups: [
        { id: 'g1', name: '工作', icon: '💼', paths: ['C:\\x', 'C:\\x', 7] },
        { name: '无 id 分组', paths: [] },
        { id: 'g1', name: '重复 id', paths: [] },
        'not-a-group',
        { id: 'g3', name: '   ', paths: [] },
        { id: 'g4', name: '默认图标', extraUnknown: true },
      ],
      lastOpened: { 'C:\\a': 1234, 'C:\\b': 'bad', 'C:\\c': -1, '': 99 },
      recentLimit: 999,
      panelWidth: 100,
      panelOpacity: 0.3,
      themeMode: 'pure',
      firstRunDone: true,
      unknownKey: '应当被丢弃',
      schemaVersion: 99,
    },
    DEFAULTS,
  );

  assert.strictEqual(out.hotkey, 'Control+Shift+D');
  assert.strictEqual(out.autoLaunch, true);
  assert.strictEqual(out.hideAfterLaunch, false);
  assert.strictEqual(out.showHidden, true);
  assert.strictEqual(out.hideDesktopIcons, false);
  assert.strictEqual(out.restoreIconsOnQuit, false);
  assert.strictEqual(out.sortMode, 'mtime');
  assert.strictEqual(out.gridSize, 'l');
  assert.deepStrictEqual(out.favorites, ['C:\\a', 'C:\\b']);
  assert.deepStrictEqual(out.hidden, ['C:\\h']);
  assert.strictEqual(out.recentLimit, 50); // clamp 到上限
  assert.strictEqual(out.panelWidth, 900); // clamp 到下限
  assert.strictEqual(out.panelOpacity, 0.6); // clamp 到下限
  assert.strictEqual(out.themeMode, 'pure');
  assert.strictEqual(out.firstRunDone, true);
  assert.strictEqual(out.schemaVersion, 2); // 强制当前版本（输入给的是 99）
  assert.strictEqual('unknownKey' in out, false);
  assert.deepStrictEqual(Object.keys(out).sort(), Object.keys(DEFAULTS).sort());

  // groups：非法项丢弃、无名丢弃、id 去重、内部 paths 去重
  assert.strictEqual(out.groups.length, 4);
  assert.deepStrictEqual(out.groups[0], {
    id: 'g1',
    name: '工作',
    icon: '💼',
    paths: ['C:\\x'],
  });
  assert.strictEqual(out.groups[1].id, 'group-2');
  assert.strictEqual(out.groups[2].id, 'g1-2');
  assert.strictEqual(out.groups[3].id, 'g4');
  assert.strictEqual(out.groups[3].icon, '📁'); // 默认图标
  assert.strictEqual('extraUnknown' in out.groups[3], false);

  // lastOpened：只留正数时间戳
  assert.deepStrictEqual(out.lastOpened, { 'C:\\a': 1234 });
});

test('normalize: 非法类型一律回退当前值，不会写坏设置', () => {
  const current = normalize({ favorites: ['C:\\keep.txt'], hideDesktopIcons: false }, DEFAULTS);
  const out = normalize(
    {
      hotkey: '',
      autoLaunch: 'yes',
      showHidden: 1,
      hideDesktopIcons: 'false',
      restoreIconsOnQuit: 0,
      sortMode: 'bogus',
      gridSize: 'xl',
      themeMode: 'neon',
      favorites: 'not-an-array',
      hidden: 5,
      groups: 'bad',
      lastOpened: [],
      recentLimit: '3',
      panelWidth: null,
      panelOpacity: Number.NaN,
      updatedAt: -1,
    },
    current,
  );

  assert.strictEqual(out.hotkey, DEFAULTS.hotkey);
  assert.strictEqual(out.autoLaunch, false);
  assert.strictEqual(out.showHidden, false);
  assert.strictEqual(out.hideDesktopIcons, false); // 非法值 -> 保留 current
  assert.strictEqual(out.restoreIconsOnQuit, true); // 非法值 -> 保留 current
  assert.strictEqual(out.sortMode, 'name');
  assert.strictEqual(out.gridSize, 'm');
  assert.strictEqual(out.themeMode, 'wallpaper');
  assert.deepStrictEqual(out.favorites, ['C:\\keep.txt']); // 非法数组 -> 保留 current
  assert.deepStrictEqual(out.hidden, []);
  assert.deepStrictEqual(out.groups, []);
  assert.deepStrictEqual(out.lastOpened, {});
  assert.strictEqual(out.recentLimit, DEFAULTS.recentLimit);
  assert.strictEqual(out.panelWidth, DEFAULTS.panelWidth);
  assert.strictEqual(out.panelOpacity, DEFAULTS.panelOpacity);
  assert.strictEqual(out.updatedAt, 0);
});

test('normalize: clamp 边界值（panelOpacity/panelWidth/recentLimit）', () => {
  assert.strictEqual(normalize({ panelOpacity: 5 }, DEFAULTS).panelOpacity, 1);
  assert.strictEqual(normalize({ panelOpacity: 0.6 }, DEFAULTS).panelOpacity, 0.6);
  assert.strictEqual(normalize({ panelWidth: 900 }, DEFAULTS).panelWidth, 900);
  assert.strictEqual(normalize({ panelWidth: 5000 }, DEFAULTS).panelWidth, 1600);
  assert.strictEqual(normalize({ panelWidth: 1600 }, DEFAULTS).panelWidth, 1600);
  assert.strictEqual(normalize({ recentLimit: 0 }, DEFAULTS).recentLimit, 1);
  assert.strictEqual(normalize({ recentLimit: 1 }, DEFAULTS).recentLimit, 1);
  assert.strictEqual(normalize({ recentLimit: 30.4 }, DEFAULTS).recentLimit, 30);
});

test('normalize: 合并语义（patch 覆盖 current，未提供字段保留 current）', () => {
  const current = normalize({ favorites: ['C:\\a'], panelWidth: 1400, hideDesktopIcons: false }, DEFAULTS);
  const out = normalize({ panelOpacity: 0.8 }, current);
  assert.strictEqual(out.panelOpacity, 0.8);
  assert.strictEqual(out.panelWidth, 1400);
  assert.strictEqual(out.hideDesktopIcons, false);
  assert.deepStrictEqual(out.favorites, ['C:\\a']);
  // patch 为空对象时完整保留
  assert.deepStrictEqual(normalize({}, current), current);
  // patch 非对象时安全回退
  assert.deepStrictEqual(normalize(null, current), current);
  assert.deepStrictEqual(normalize('garbage', current), current);
});

test('resetSettings: 写回 DEFAULTS', () =>
  withTemp((dir) => {
    saveSettings(dir, {
      ...DEFAULTS,
      favorites: ['C:\\x'],
      panelWidth: 1500,
      hideDesktopIcons: false,
      firstRunDone: true,
    });

    const reset = resetSettings(dir);
    assert.strictEqual(reset.panelWidth, 1180);
    assert.strictEqual(reset.firstRunDone, false);
    assert.strictEqual(reset.hideDesktopIcons, true);
    assert.deepStrictEqual(reset.favorites, []);
    assert.ok(reset.updatedAt > 0);

    const loaded = loadSettings(dir);
    assert.deepStrictEqual(loaded, reset);
  }));
