'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { DEFAULTS, normalize, loadSettings, saveSettings } = require('../app/lib/settings');
const {
  makeId,
  createSnapshot,
  listSnapshots,
  latestSnapshot,
  restoreSnapshot,
  deleteSnapshot,
  exportSnapshot,
  importSnapshot,
  appendJournal,
  pruneSnapshots,
  MAX_SNAPSHOTS,
  MAX_PRE_RESTORE,
} = require('../app/lib/backup');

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

/**
 * 搭建一个完整的“项目工作区”：data / backups / desktop 三个目录 + 注入的 reg 函数。
 */
function makeWorkspace(root) {
  const dataDir = path.join(root, '数据 data');
  const backupsDir = path.join(root, '备份 backups');
  const desktopDir = path.join(root, '桌面 desktop');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupsDir, { recursive: true });
  fs.mkdirSync(desktopDir, { recursive: true });

  fs.mkdirSync(path.join(desktopDir, '工作 文件夹'), { recursive: true });
  fs.writeFileSync(path.join(desktopDir, '一个 图标.lnk'), 'shortcut', 'utf8');
  fs.writeFileSync(path.join(desktopDir, '报告.txt'), 'hello', 'utf8');

  const settingsFile = path.join(dataDir, 'settings.json');
  const calls = { exports: 0, imports: [] };

  const ctx = {
    backupsDir,
    dataDir,
    settingsFile,
    desktopDirs: [desktopDir],
    appVersion: '1.0.0-test',
    exportDesktopLayout() {
      calls.exports += 1;
      const file = path.join(root, `layout-export-${calls.exports}.reg`);
      fs.writeFileSync(file, 'Windows Registry Editor Version 5.00\r\n\r\n[HKEY_CURRENT_USER\\Software\\Test]\r\n', 'utf8');
      return { ok: true, file };
    },
    importDesktopLayout(file) {
      calls.imports.push(file);
      return { ok: true };
    },
  };

  return { root, ctx, dataDir, backupsDir, desktopDir, settingsFile, calls };
}

const SNAPSHOT_KEYS = ['createdAt', 'hasDesktopLayout', 'id', 'itemCount', 'kind', 'label', 'sizeBytes'];

/**
 * 手工“造”一个合法快照目录（不经过 createSnapshot），
 * 用于构造大量/带指定时间戳的保留策略测试夹具。
 */
function craftSnapshot(backupsDir, { id, kind, createdAt, label }) {
  const dir = path.join(backupsDir, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(normalize({}, DEFAULTS), null, 2), 'utf8');
  const meta = {
    id,
    createdAt,
    label: label || `造-${kind}`,
    kind,
    itemCount: 0,
    desktopItemCount: 0,
    appVersion: '0.0.0-test',
    desktop: { ok: false, error: '测试构造' },
    sizeBytes: 0,
  };
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return { id, kind, createdAt };
}

const CRAFT_BASE_TIME = new Date(2025, 0, 1, 12, 0, 0).getTime();

function craftMany(backupsDir, plan) {
  return plan.map((kind, index) =>
    craftSnapshot(backupsDir, {
      id: `craft-${index}`,
      kind,
      createdAt: CRAFT_BASE_TIME + index * 60000,
    }),
  );
}

// ---------------------------------------------------------------------------
// makeId
// ---------------------------------------------------------------------------

test('makeId: 格式 YYYYMMDD-HHmmss-xxxx', () => {
  const fixed = new Date(2026, 10, 2, 17, 15, 30).getTime(); // 本地时间 2026-11-02 17:15:30
  const id = makeId(fixed);
  assert.match(id, /^20261102-171530-[0-9a-f]{4}$/);

  // 不同时间戳必然不同
  const ids = [1, 2, 3, 4, 5].map((offset) => makeId(fixed + offset * 1000));
  assert.strictEqual(new Set(ids).size, 5);

  // 同一毫秒内也能靠随机后缀区分（只验证格式，允许极小概率碰撞）
  assert.match(makeId(), /^\d{8}-\d{6}-[0-9a-f]{4}$/);
});

// ---------------------------------------------------------------------------
// createSnapshot
// ---------------------------------------------------------------------------

test('createSnapshot: 产出 5 个文件，meta / Snapshot 字段齐全', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const settings = normalize({ ...DEFAULTS, favorites: ['C:\\收藏 项.txt'] }, DEFAULTS);

    const snapshot = createSnapshot(ws.ctx, {
      kind: 'manual',
      label: '我的 备份',
      settings,
      itemCount: 7,
    });

    // 1. 目录里恰好 5 个文件
    const snapshotDir = path.join(ws.backupsDir, snapshot.id);
    assert.deepStrictEqual(fs.readdirSync(snapshotDir).sort(), [
      'README.txt',
      'desktop-bags.reg',
      'desktop-manifest.json',
      'meta.json',
      'settings.json',
    ]);

    // 2. meta.json 字段齐全
    const meta = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'meta.json'), 'utf8'));
    assert.strictEqual(meta.id, snapshot.id);
    assert.strictEqual(meta.label, '我的 备份');
    assert.strictEqual(meta.kind, 'manual');
    assert.strictEqual(meta.itemCount, 7);
    assert.strictEqual(meta.appVersion, '1.0.0-test');
    assert.strictEqual(meta.desktop.ok, true);
    assert.strictEqual(meta.desktopItemCount, 3); // 文件夹 + .lnk + .txt
    assert.ok(Number.isFinite(meta.createdAt) && meta.createdAt > 0);
    assert.ok(Number.isFinite(meta.sizeBytes) && meta.sizeBytes > 0);

    // 3. 返回的 Snapshot 结构
    assert.deepStrictEqual(Object.keys(snapshot).sort(), SNAPSHOT_KEYS);
    assert.strictEqual(snapshot.hasDesktopLayout, true);
    assert.ok(snapshot.sizeBytes > 0);
    assert.strictEqual(snapshot.itemCount, 7);
    assert.strictEqual(snapshot.id, path.basename(snapshotDir));

    // 4. settings.json 是设置副本
    const settingsCopy = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'settings.json'), 'utf8'));
    assert.deepStrictEqual(settingsCopy, settings);
    assert.deepStrictEqual(settingsCopy.favorites, ['C:\\收藏 项.txt']);

    // 5. desktop-manifest.json 逐项正确（中文/空格路径）
    const manifest = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'desktop-manifest.json'), 'utf8'));
    assert.strictEqual(manifest.length, 3);
    for (const entry of manifest) {
      assert.ok(path.isAbsolute(entry.path));
      assert.ok(Number.isFinite(entry.mtime));
      assert.ok(['folder', 'file', 'shortcut'].includes(entry.kind));
      assert.strictEqual(typeof entry.size, 'number');
    }
    const lnkEntry = manifest.find((entry) => entry.name === '一个 图标.lnk');
    assert.ok(lnkEntry, '清单里应有 .lnk');
    assert.strictEqual(lnkEntry.kind, 'shortcut');
    const folderEntry = manifest.find((entry) => entry.name === '工作 文件夹');
    assert.strictEqual(folderEntry.kind, 'folder');
    assert.strictEqual(folderEntry.size, 0);

    // 6. reg 已移动进快照目录（原始导出文件不残留）
    assert.ok(fs.existsSync(path.join(snapshotDir, 'desktop-bags.reg')));
    assert.strictEqual(fs.existsSync(path.join(root, 'layout-export-1.reg')), false);
    assert.strictEqual(ws.calls.exports, 1);

    // 7. README 是人话说明，且包含 id
    const readme = fs.readFileSync(path.join(snapshotDir, 'README.txt'), 'utf8');
    assert.match(readme, /桌面仓库/);
    assert.ok(readme.includes(snapshot.id));
    assert.match(readme, /reg import/);
  }));

test('createSnapshot: settings 缺省时读 ctx.settingsFile，读不到就写默认值', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    // a) 没有设置文件 + 没有传 settings -> 写 DEFAULTS
    const snapA = createSnapshot(ws.ctx, { kind: 'auto' });
    assert.strictEqual(snapA.label, '自动备份'); // 默认 label
    assert.strictEqual(snapA.kind, 'auto');
    const settingsA = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, snapA.id, 'settings.json'), 'utf8'),
    );
    assert.deepStrictEqual(settingsA, DEFAULTS);

    // b) 有设置文件 -> 自动带上
    const live = saveSettings(ws.dataDir, {
      ...DEFAULTS,
      favorites: ['C:\\在线.txt'],
      hideDesktopIcons: false,
      panelWidth: 1400,
    });
    const snapB = createSnapshot(ws.ctx, { kind: 'manual', label: '二次' });
    const settingsB = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, snapB.id, 'settings.json'), 'utf8'),
    );
    assert.deepStrictEqual(settingsB, live);
    assert.deepStrictEqual(settingsB.favorites, ['C:\\在线.txt']);
    assert.strictEqual(settingsB.hideDesktopIcons, false);

    // c) 参数非法 -> 抛 TypeError
    assert.throws(() => createSnapshot(null, { kind: 'manual' }), /ctx/);
    assert.throws(() => createSnapshot({}, { kind: 'manual' }), /backupsDir/);
  }));

test('createSnapshot: exportDesktopLayout 抛异常 / 返回失败 / 文件不存在都只降级', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const settings = normalize({}, DEFAULTS);

    // a) 抛异常
    const throwingCtx = {
      ...ws.ctx,
      exportDesktopLayout() {
        throw new Error('reg export 失败');
      },
    };
    const snapA = createSnapshot(throwingCtx, { kind: 'manual', label: '降级 A', settings });
    const dirA = path.join(ws.backupsDir, snapA.id);
    assert.strictEqual(snapA.hasDesktopLayout, false);
    assert.strictEqual(fs.existsSync(path.join(dirA, 'desktop-bags.reg')), false);
    // 其它 4 个文件仍然齐全
    assert.deepStrictEqual(fs.readdirSync(dirA).sort(), [
      'README.txt',
      'desktop-manifest.json',
      'meta.json',
      'settings.json',
    ]);
    const metaA = JSON.parse(fs.readFileSync(path.join(dirA, 'meta.json'), 'utf8'));
    assert.strictEqual(metaA.desktop.ok, false);
    assert.match(metaA.desktop.error, /reg export 失败/);
    assert.ok(fs.existsSync(path.join(dirA, 'settings.json')));
    assert.ok(fs.existsSync(path.join(dirA, 'desktop-manifest.json')));

    // b) 返回 ok:false
    const failCtx = { ...ws.ctx, exportDesktopLayout: () => ({ ok: false, error: '策略禁止' }) };
    const snapB = createSnapshot(failCtx, { kind: 'auto', settings });
    const metaB = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, snapB.id, 'meta.json'), 'utf8'),
    );
    assert.strictEqual(metaB.desktop.ok, false);
    assert.match(metaB.desktop.error, /策略禁止/);
    assert.strictEqual(snapB.hasDesktopLayout, false);

    // c) 返回 ok 但文件不存在
    const ghostCtx = {
      ...ws.ctx,
      exportDesktopLayout: () => ({ ok: true, file: path.join(root, '根本不存在.reg') }),
    };
    const snapC = createSnapshot(ghostCtx, { kind: 'auto', settings });
    const metaC = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, snapC.id, 'meta.json'), 'utf8'),
    );
    assert.strictEqual(metaC.desktop.ok, false);
    assert.match(metaC.desktop.error, /不存在/);

    // d) 完全没提供导出函数
    const noExportCtx = { ...ws.ctx, exportDesktopLayout: undefined };
    const snapD = createSnapshot(noExportCtx, { kind: 'auto', settings });
    const metaD = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, snapD.id, 'meta.json'), 'utf8'),
    );
    assert.strictEqual(metaD.desktop.ok, false);
    assert.match(metaD.desktop.error, /未提供桌面布局导出函数/);

    // 四次都快照成功、都能列出来
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 4);
  }));

// ---------------------------------------------------------------------------
// listSnapshots / latestSnapshot
// ---------------------------------------------------------------------------

test('listSnapshots: 坏 meta 跳过、非目录忽略、按 createdAt 倒序', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const first = createSnapshot(ws.ctx, { kind: 'manual', label: '旧', settings: normalize({}, DEFAULTS) });
    const second = createSnapshot(ws.ctx, { kind: 'auto', label: '新', settings: normalize({}, DEFAULTS) });

    // 坏 meta
    const brokenDir = path.join(ws.backupsDir, 'broken-meta');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'meta.json'), '{ 不是 JSON', 'utf8');
    // meta 合法但缺 createdAt
    const noCreatedDir = path.join(ws.backupsDir, 'no-created');
    fs.mkdirSync(noCreatedDir, { recursive: true });
    fs.writeFileSync(path.join(noCreatedDir, 'meta.json'), JSON.stringify({ id: 'no-created', kind: 'manual' }), 'utf8');
    // 裸文件（不是快照目录）
    fs.writeFileSync(path.join(ws.backupsDir, 'stray.txt'), 'x', 'utf8');

    const list = listSnapshots(ws.backupsDir);
    assert.strictEqual(list.length, 2);
    assert.deepStrictEqual(list.map((entry) => entry.id).sort(), [first.id, second.id].sort());
    assert.ok(list[0].createdAt >= list[1].createdAt);
    for (const entry of list) {
      assert.deepStrictEqual(Object.keys(entry).sort(), SNAPSHOT_KEYS);
      assert.strictEqual(typeof entry.hasDesktopLayout, 'boolean');
    }

    const latest = latestSnapshot(ws.backupsDir);
    assert.ok(latest);
    assert.strictEqual(latest.id, list[0].id);

    // 不存在 / 非法路径 -> 空数组 / null，不抛
    assert.deepStrictEqual(listSnapshots(path.join(root, '不存在')), []);
    assert.strictEqual(latestSnapshot(path.join(root, '不存在')), null);
    assert.deepStrictEqual(listSnapshots(null), []);
    assert.strictEqual(latestSnapshot(undefined), null);
  }));

// ---------------------------------------------------------------------------
// restoreSnapshot（回档命门）
// ---------------------------------------------------------------------------

test('restoreSnapshot: 改设置后回档，设置内容确实回到快照时', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    const snapshotSettings = normalize(
      {
        ...DEFAULTS,
        favorites: ['C:\\旧收藏.txt'],
        hidden: ['C:\\隐藏 项.txt'],
        panelWidth: 1300,
        panelOpacity: 0.8,
        hideDesktopIcons: false,
        restoreIconsOnQuit: false,
        sortMode: 'name',
        groups: [{ id: 'g1', name: '工作', icon: '💼', paths: ['C:\\工作\\a.txt'] }],
        lastOpened: { 'C:\\旧收藏.txt': 1700000000000 },
      },
      DEFAULTS,
    );

    const snapshot = createSnapshot(ws.ctx, {
      kind: 'manual',
      label: '基线',
      settings: snapshotSettings,
      itemCount: 3,
    });
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 1);

    // 用户之后改了一堆设置（并且已经落盘）
    const changed = saveSettings(ws.dataDir, {
      ...snapshotSettings,
      favorites: ['C:\\新收藏.txt'],
      panelWidth: 1500,
      panelOpacity: 0.95,
      hideDesktopIcons: true,
      sortMode: 'size',
      groups: [],
      lastOpened: { 'C:\\新收藏.txt': Date.now() },
    });
    assert.strictEqual(loadSettings(ws.dataDir).panelWidth, 1500);
    assert.strictEqual(changed.hideDesktopIcons, true);

    // 回档
    const result = restoreSnapshot(ws.ctx, snapshot.id, {});
    assert.deepStrictEqual(result, { ok: true });

    const after = loadSettings(ws.dataDir);
    assert.deepStrictEqual(after, snapshotSettings, '设置必须完全回到快照时');
    assert.strictEqual(after.panelWidth, 1300);
    assert.strictEqual(after.panelOpacity, 0.8);
    assert.strictEqual(after.hideDesktopIcons, false);
    assert.strictEqual(after.restoreIconsOnQuit, false);
    assert.strictEqual(after.sortMode, 'name');
    assert.deepStrictEqual(after.favorites, ['C:\\旧收藏.txt']);
    assert.deepStrictEqual(after.hidden, ['C:\\隐藏 项.txt']);
    assert.deepStrictEqual(after.groups, snapshotSettings.groups);
    assert.deepStrictEqual(after.lastOpened, { 'C:\\旧收藏.txt': 1700000000000 });
    assert.strictEqual('C:\\新收藏.txt' in after.lastOpened, false);

    // 回档前自动多出一个 pre-restore 快照，内容是“回档前的状态”
    const all = listSnapshots(ws.backupsDir);
    assert.strictEqual(all.length, 2);
    const pre = all.find((entry) => entry.kind === 'pre-restore');
    assert.ok(pre, '必须存在 pre-restore 快照');
    assert.strictEqual(pre.label, '回档前自动快照');
    const preSettings = JSON.parse(
      fs.readFileSync(path.join(ws.backupsDir, pre.id, 'settings.json'), 'utf8'),
    );
    assert.strictEqual(preSettings.panelWidth, 1500);
    assert.strictEqual(preSettings.hideDesktopIcons, true);
    assert.deepStrictEqual(preSettings.favorites, ['C:\\新收藏.txt']);

    // journal.jsonl 记录一条 restore
    const journalPath = path.join(ws.dataDir, 'journal.jsonl');
    assert.ok(fs.existsSync(journalPath));
    const lines = fs.readFileSync(journalPath, 'utf8').trim().split(/\r?\n/);
    assert.strictEqual(lines.length, 1);
    const entry = JSON.parse(lines[0]);
    assert.strictEqual(entry.action, 'restore');
    assert.ok(Number.isFinite(entry.ts));
    assert.strictEqual(entry.detail.id, snapshot.id);
    assert.strictEqual(entry.detail.preRestoreId, pre.id);
    assert.strictEqual(entry.detail.hideDesktopIcons, false);
  }));

test('restoreSnapshot: 快照不存在 / 非法 ID 时不产生任何副作用', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const settings = normalize({ ...DEFAULTS, panelWidth: 1400 }, DEFAULTS);
    const current = saveSettings(ws.dataDir, settings);
    createSnapshot(ws.ctx, { kind: 'manual', label: '基线', settings });

    const before = listSnapshots(ws.backupsDir).length;

    const missing = restoreSnapshot(ws.ctx, '20260101-000000-abcd', {});
    assert.strictEqual(missing.ok, false);
    assert.match(missing.error, /快照不存在/);

    assert.strictEqual(restoreSnapshot(ws.ctx, '../evil', {}).ok, false);
    assert.strictEqual(restoreSnapshot(ws.ctx, '', {}).ok, false);
    assert.strictEqual(restoreSnapshot(ws.ctx, 'a/b', {}).ok, false);
    assert.strictEqual(restoreSnapshot(null, 'x', {}).ok, false);
    assert.strictEqual(restoreSnapshot(ws.ctx, 'x', {}).ok, false); // 非法 id 之后的合法 id 不存在

    assert.strictEqual(listSnapshots(ws.backupsDir).length, before, '失败不应产生新快照');
    assert.strictEqual(fs.existsSync(path.join(ws.dataDir, 'journal.jsonl')), false);
    assert.deepStrictEqual(loadSettings(ws.dataDir), current);
  }));

test('restoreSnapshot: importDesktopLayout 抛错仍 ok 且带 warning，设置照常恢复', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const snapshotSettings = normalize({ ...DEFAULTS, favorites: ['C:\\a.txt'], panelWidth: 1250 }, DEFAULTS);
    const snapshot = createSnapshot(ws.ctx, { kind: 'manual', label: '基线', settings: snapshotSettings });
    saveSettings(ws.dataDir, { ...snapshotSettings, favorites: ['C:\\b.txt'], panelWidth: 1500 });

    // a) 抛异常 -> ok + warning，设置恢复
    const throwingCtx = {
      ...ws.ctx,
      importDesktopLayout() {
        throw new Error('reg import 被系统拒绝');
      },
    };
    const result = restoreSnapshot(throwingCtx, snapshot.id, { restoreDesktopLayout: true });
    assert.strictEqual(result.ok, true);
    assert.ok(result.warning, '应有 warning');
    assert.match(result.warning, /恢复桌面布局失败/);
    assert.match(result.warning, /reg import 被系统拒绝/);
    assert.deepStrictEqual(loadSettings(ws.dataDir), snapshotSettings);
    assert.deepStrictEqual(loadSettings(ws.dataDir).favorites, ['C:\\a.txt']);

    // b) 返回 ok:false -> ok + warning
    const failingCtx = {
      ...ws.ctx,
      importDesktopLayout: () => ({ ok: false, error: '注册表被锁定' }),
    };
    const result2 = restoreSnapshot(failingCtx, snapshot.id, { restoreDesktopLayout: true });
    assert.strictEqual(result2.ok, true);
    assert.match(result2.warning, /注册表被锁定/);

    // c) 没提供导入函数 -> ok + warning
    const noImportCtx = { ...ws.ctx, importDesktopLayout: undefined };
    const result3 = restoreSnapshot(noImportCtx, snapshot.id, { restoreDesktopLayout: true });
    assert.strictEqual(result3.ok, true);
    assert.match(result3.warning, /未提供桌面布局导入函数/);

    // d) restoreDesktopLayout 为 false / 不传 -> 完全不碰 reg
    ws.calls.imports.length = 0;
    const result4 = restoreSnapshot(ws.ctx, snapshot.id, { restoreDesktopLayout: false });
    assert.deepStrictEqual(result4, { ok: true });
    assert.strictEqual(ws.calls.imports.length, 0, '未要求恢复布局时不得调用 importDesktopLayout');
  }));

test('restoreSnapshot: 正常恢复桌面布局时会把快照里的 reg 传给注入函数', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const snapshotSettings = normalize({ ...DEFAULTS, panelOpacity: 0.7 }, DEFAULTS);
    const snapshot = createSnapshot(ws.ctx, { kind: 'manual', label: '带布局', settings: snapshotSettings });
    assert.strictEqual(snapshot.hasDesktopLayout, true);

    const result = restoreSnapshot(ws.ctx, snapshot.id, { restoreDesktopLayout: true });
    assert.deepStrictEqual(result, { ok: true });
    assert.strictEqual(ws.calls.imports.length, 1);
    assert.strictEqual(ws.calls.imports[0], path.join(ws.backupsDir, snapshot.id, 'desktop-bags.reg'));
    assert.deepStrictEqual(loadSettings(ws.dataDir), snapshotSettings);
  }));

test('restoreSnapshot: 快照内 settings.json 损坏 -> 只读校验阶段中止，不留任何副作用', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const snapshotSettings = normalize({ ...DEFAULTS, panelWidth: 1200 }, DEFAULTS);
    const snapshot = createSnapshot(ws.ctx, { kind: 'manual', label: '坏设置', settings: snapshotSettings });

    // 人为破坏快照里的设置副本
    fs.writeFileSync(path.join(ws.backupsDir, snapshot.id, 'settings.json'), '{ 坏掉了', 'utf8');

    const current = saveSettings(ws.dataDir, { ...snapshotSettings, panelWidth: 1234 });
    const before = listSnapshots(ws.backupsDir).length;

    const result = restoreSnapshot(ws.ctx, snapshot.id, {});
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /settings\.json/);

    // 当前设置一格都没变（回档没写坏它）
    assert.strictEqual(loadSettings(ws.dataDir).panelWidth, 1234);
    assert.deepStrictEqual(loadSettings(ws.dataDir), current);

    // 校验在任何写操作之前完成：不改快照、不产生新快照、不写日志
    assert.strictEqual(listSnapshots(ws.backupsDir).length, before);
    assert.strictEqual(fs.existsSync(path.join(ws.dataDir, 'journal.jsonl')), false);
  }));

test('restoreSnapshot: 桌面没有 reg 时请求恢复布局只给 warning', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const degradingCtx = {
      ...ws.ctx,
      exportDesktopLayout: () => ({ ok: false, error: '策略禁用' }),
    };
    const snapshot = createSnapshot(degradingCtx, {
      kind: 'manual',
      label: '无布局',
      settings: normalize({ ...DEFAULTS, panelOpacity: 0.66 }, DEFAULTS),
    });
    assert.strictEqual(snapshot.hasDesktopLayout, false);

    const result = restoreSnapshot(degradingCtx, snapshot.id, { restoreDesktopLayout: true });
    assert.strictEqual(result.ok, true);
    assert.match(result.warning, /不包含桌面布局文件/);
    assert.strictEqual(loadSettings(ws.dataDir).panelOpacity, 0.66);
  }));

// ---------------------------------------------------------------------------
// pruneSnapshots（保留策略）
// ---------------------------------------------------------------------------

test('pruneSnapshots: 40 个快照后总数 <= 30，先删最旧的 auto/pre-restore，first-run/manual 永不删', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    // 时间递增（越靠后越新）：auto×10 / first-run×3 / manual×4 / pre-restore×10 / auto×13
    const plan = [
      ...Array.from({ length: 10 }, () => 'auto'),
      ...Array.from({ length: 3 }, () => 'first-run'),
      ...Array.from({ length: 4 }, () => 'manual'),
      ...Array.from({ length: 10 }, () => 'pre-restore'),
      ...Array.from({ length: 13 }, () => 'auto'),
    ];
    assert.strictEqual(plan.length, 40);
    const crafted = craftMany(ws.backupsDir, plan);
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 40);

    const deleted = pruneSnapshots(ws.backupsDir);
    const after = listSnapshots(ws.backupsDir);

    // 40 个 -> 30 个：删掉 5 个最旧 pre-restore（保留最近 5 个）+ 5 个最旧 auto
    assert.strictEqual(deleted.length, 10);
    assert.deepStrictEqual(
      new Set(deleted),
      new Set(['craft-0', 'craft-1', 'craft-2', 'craft-3', 'craft-4', 'craft-17', 'craft-18', 'craft-19', 'craft-20', 'craft-21']),
      '应该恰好删掉最旧的 5 个 auto 与最旧的 5 个 pre-restore',
    );

    assert.strictEqual(after.length, MAX_SNAPSHOTS);
    assert.strictEqual(after.filter((entry) => entry.kind === 'first-run').length, 3, 'first-run 一个都不能少');
    assert.strictEqual(after.filter((entry) => entry.kind === 'manual').length, 4, 'manual 一个都不能少');
    assert.strictEqual(
      after.filter((entry) => entry.kind === 'pre-restore').length,
      MAX_PRE_RESTORE,
      `pre-restore 应恰好保留 ${MAX_PRE_RESTORE} 个`,
    );
    // 每个被删的目录确实没了，保留下来的目录都还在
    for (const id of deleted) {
      assert.strictEqual(fs.existsSync(path.join(ws.backupsDir, id)), false, '返回的 id 目录应已删除');
    }
    const deletedSet = new Set(deleted);
    for (const snapshot of crafted) {
      if (deletedSet.has(snapshot.id)) continue;
      assert.ok(fs.existsSync(path.join(ws.backupsDir, snapshot.id)), `${snapshot.id} 不该被删`);
    }
    for (const id of deleted) {
      const snapshot = crafted.find((entry) => entry.id === id);
      assert.ok(['auto', 'pre-restore', 'pre-reset'].includes(snapshot.kind), `不应删除 ${snapshot.kind}`);
    }
  }));

test('pruneSnapshots: 数量未超限时是空操作', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const settings = normalize({}, DEFAULTS);
    createSnapshot(ws.ctx, { kind: 'first-run', settings });
    createSnapshot(ws.ctx, { kind: 'manual', settings });
    createSnapshot(ws.ctx, { kind: 'auto', settings });

    assert.deepStrictEqual(pruneSnapshots(ws.backupsDir), []);
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 3);
    assert.deepStrictEqual(pruneSnapshots(path.join(root, '不存在')), []);
    assert.deepStrictEqual(pruneSnapshots(null), []);
  }));

test('createSnapshot: 超过 30 个时自动兜底清理（主进程不调 prune 也不会无限增长）', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    // 32 个旧快照：first-run×2 / manual×4 / auto×26
    craftMany(ws.backupsDir, [
      ...Array.from({ length: 2 }, () => 'first-run'),
      ...Array.from({ length: 4 }, () => 'manual'),
      ...Array.from({ length: 26 }, () => 'auto'),
    ]);
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 32);

    const snapshot = createSnapshot(ws.ctx, {
      kind: 'manual',
      label: '新快照',
      settings: normalize({ ...DEFAULTS, panelOpacity: 0.9 }, DEFAULTS),
    });

    const after = listSnapshots(ws.backupsDir);
    assert.ok(after.length <= MAX_SNAPSHOTS, `自动清理后应 <= ${MAX_SNAPSHOTS}，实际 ${after.length}`);
    assert.ok(after.some((entry) => entry.id === snapshot.id), '新快照必须保留');
    assert.strictEqual(after.filter((entry) => entry.kind === 'first-run').length, 2);
    assert.strictEqual(after.filter((entry) => entry.kind === 'manual').length, 5); // 4 个旧 manual + 新快照
    assert.ok(fs.existsSync(path.join(ws.backupsDir, snapshot.id)));
  }));

test('restoreSnapshot: 快照超过上限时，正在恢复的快照不会被清理掉', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    // 31 个旧快照，最老的是 auto（属于“可被清理”的类型）
    craftMany(ws.backupsDir, [
      ...Array.from({ length: 3 }, () => 'auto'),
      ...Array.from({ length: 4 }, () => 'manual'),
      ...Array.from({ length: 24 }, () => 'auto'),
    ]);
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 31);
    const target = 'craft-0';

    const result = restoreSnapshot(ws.ctx, target, {});
    assert.deepStrictEqual(result, { ok: true });

    assert.ok(
      fs.existsSync(path.join(ws.backupsDir, target)),
      '正在回档的快照必须被保护，不能被保留策略删掉',
    );
    const after = listSnapshots(ws.backupsDir);
    assert.ok(after.length <= MAX_SNAPSHOTS, `清理后应 <= ${MAX_SNAPSHOTS}，实际 ${after.length}`);
    assert.ok(after.some((entry) => entry.id === target));
    // 回档前快照也一定存在
    assert.ok(after.some((entry) => entry.kind === 'pre-restore'));
  }));

// ---------------------------------------------------------------------------
// exportSnapshot / importSnapshot
// ---------------------------------------------------------------------------

test('exportSnapshot / importSnapshot: 往返后设置与元信息保持', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const settings = normalize(
      { ...DEFAULTS, favorites: ['C:\\往返.txt'], hideDesktopIcons: false, groups: [{ id: 'g', name: '组', paths: [] }] },
      DEFAULTS,
    );
    const snapshot = createSnapshot(ws.ctx, {
      kind: 'manual',
      label: '待导出',
      settings,
      itemCount: 5,
    });

    // 导出
    const exportRoot = path.join(root, '导出 目录');
    const exported = exportSnapshot(ws.backupsDir, snapshot.id, exportRoot);
    assert.strictEqual(exported.ok, true);
    assert.strictEqual(exported.path, path.join(exportRoot, snapshot.id));
    for (const name of ['meta.json', 'settings.json', 'desktop-manifest.json', 'desktop-bags.reg', 'README.txt']) {
      assert.ok(fs.existsSync(path.join(exported.path, name)), `导出目录缺 ${name}`);
    }

    // 导出不存在的 id
    assert.strictEqual(exportSnapshot(ws.backupsDir, '20260101-000000-abcd', exportRoot).ok, false);

    // 导入到另一个备份目录
    const otherBackups = path.join(root, '另一个 backups');
    fs.mkdirSync(otherBackups, { recursive: true });
    const imported = importSnapshot(otherBackups, exported.path);
    assert.strictEqual(imported.ok, true);
    const importedSnapshot = imported.snapshot;
    assert.ok(importedSnapshot);
    assert.notStrictEqual(importedSnapshot.id, snapshot.id, '导入必须生成新 id');
    assert.strictEqual(importedSnapshot.label, '待导出');
    assert.strictEqual(importedSnapshot.kind, 'manual');
    assert.strictEqual(importedSnapshot.createdAt, snapshot.createdAt);
    assert.strictEqual(importedSnapshot.itemCount, 5);
    assert.strictEqual(importedSnapshot.hasDesktopLayout, true);

    const importedDir = path.join(otherBackups, importedSnapshot.id);
    const importedMeta = JSON.parse(fs.readFileSync(path.join(importedDir, 'meta.json'), 'utf8'));
    assert.strictEqual(importedMeta.id, importedSnapshot.id);
    assert.strictEqual(importedMeta.importedFrom, snapshot.id);

    const importedSettings = JSON.parse(fs.readFileSync(path.join(importedDir, 'settings.json'), 'utf8'));
    assert.deepStrictEqual(importedSettings, settings);
    assert.deepStrictEqual(importedSettings.favorites, ['C:\\往返.txt']);

    // 导入的快照可以正常回档
    const restore = restoreSnapshot({ ...ws.ctx, backupsDir: otherBackups }, importedSnapshot.id, {});
    assert.deepStrictEqual(restore, { ok: true });
    assert.deepStrictEqual(loadSettings(ws.dataDir), settings);

    // 非法来源
    assert.strictEqual(importSnapshot(otherBackups, path.join(root, '不存在')).ok, false);
    const emptyDir = path.join(root, '空目录');
    fs.mkdirSync(emptyDir, { recursive: true });
    const badEmpty = importSnapshot(otherBackups, emptyDir);
    assert.strictEqual(badEmpty.ok, false);
    assert.match(badEmpty.error, /meta\.json/);

    // 缺 createdAt
    const noCreated = path.join(root, '缺 createdAt');
    fs.mkdirSync(noCreated, { recursive: true });
    fs.writeFileSync(path.join(noCreated, 'meta.json'), JSON.stringify({ id: 'x', kind: 'manual', label: 'x' }), 'utf8');
    fs.writeFileSync(path.join(noCreated, 'settings.json'), '{}', 'utf8');
    const badCreated = importSnapshot(otherBackups, noCreated);
    assert.strictEqual(badCreated.ok, false);
    assert.match(badCreated.error, /createdAt/);

    // 缺 settings.json
    const noSettings = path.join(root, '缺设置');
    fs.mkdirSync(noSettings, { recursive: true });
    fs.writeFileSync(
      path.join(noSettings, 'meta.json'),
      JSON.stringify({ id: 'y', kind: 'manual', label: 'y', createdAt: Date.now() }),
      'utf8',
    );
    const badSettings = importSnapshot(otherBackups, noSettings);
    assert.strictEqual(badSettings.ok, false);
    assert.match(badSettings.error, /settings\.json/);

    assert.strictEqual(importSnapshot(null, exported.path).ok, false);
  }));

// ---------------------------------------------------------------------------
// deleteSnapshot / appendJournal
// ---------------------------------------------------------------------------

test('deleteSnapshot: 删除后列表更新，重复删除幂等，非法 id 拒绝', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);
    const snapshot = createSnapshot(ws.ctx, {
      kind: 'manual',
      label: '待删',
      settings: normalize({}, DEFAULTS),
    });

    assert.deepStrictEqual(deleteSnapshot(ws.backupsDir, snapshot.id), { ok: true });
    assert.strictEqual(fs.existsSync(path.join(ws.backupsDir, snapshot.id)), false);
    assert.strictEqual(listSnapshots(ws.backupsDir).length, 0);
    // 幂等
    assert.deepStrictEqual(deleteSnapshot(ws.backupsDir, snapshot.id), { ok: true });
    // 非法 id
    assert.deepStrictEqual(deleteSnapshot(ws.backupsDir, '../evil'), { ok: false });
    assert.deepStrictEqual(deleteSnapshot(ws.backupsDir, ''), { ok: false });
    assert.deepStrictEqual(deleteSnapshot(null, 'x'), { ok: false });
  }));

test('appendJournal: 追加多行 JSON、坏目录不抛', () =>
  withTemp((root) => {
    const ws = makeWorkspace(root);

    appendJournal(ws.dataDir, { action: 'create', detail: { id: 'a' } });
    appendJournal(ws.dataDir, { action: 'restore' });

    const journalPath = path.join(ws.dataDir, 'journal.jsonl');
    const lines = fs.readFileSync(journalPath, 'utf8').trim().split(/\r?\n/);
    assert.strictEqual(lines.length, 2);
    const first = JSON.parse(lines[0]);
    const second = JSON.parse(lines[1]);
    assert.strictEqual(first.action, 'create');
    assert.deepStrictEqual(first.detail, { id: 'a' });
    assert.ok(Number.isFinite(first.ts));
    assert.strictEqual(second.action, 'restore');
    assert.strictEqual(second.detail, null);

    // 各种坏输入都不能抛
    assert.doesNotThrow(() => appendJournal(null, { action: 'x' }));
    assert.doesNotThrow(() => appendJournal(undefined, null));
    assert.doesNotThrow(() => appendJournal(path.join(root, '不存在 的目录'), { action: 'y' }));
    const asFile = path.join(root, '这是个文件');
    fs.writeFileSync(asFile, 'x', 'utf8');
    assert.doesNotThrow(() => appendJournal(asFile, { action: 'z' }));
  }));
