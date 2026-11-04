'use strict';

/**
 * 桌面仓库 · 备份 / 回档模块（纯 Node，无 Electron 依赖）
 *
 * 契约：CONTRACT.md 第 4.3 节 / 第 5 节
 *
 * 安全设计（用户最关心的“一定要能回档”）：
 *  1. 每个快照目录 = backups/<id>/，内含 meta.json / settings.json /
 *     desktop-manifest.json / desktop-bags.reg / README.txt
 *  2. restoreSnapshot 一律先 createSnapshot({kind:'pre-restore'})，回档本身可撤销；
 *     pre-restore 创建失败则**中止回档**（绝不出现“回档了但无法撤回”）。
 *  3. 写入一律 tmp + fsync + rename 原子替换。
 *  4. 外部副作用（reg export / reg import / 弹窗）全部通过 ctx 注入；
 *     注入函数抛异常只降级为 meta.desktop.ok=false 或 warning，不让流程半途而废。
 *  5. 保留策略：最多 30 个；first-run / manual 永不自动删；pre-restore 最多留 5 个。
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { DEFAULTS, normalize, atomicWriteJson, isPlainObject } = require('./settings');
const { classify } = require('./scanner');

const META_FILE = 'meta.json';
const SETTINGS_COPY = 'settings.json';
const MANIFEST_FILE = 'desktop-manifest.json';
const REG_FILE = 'desktop-bags.reg';
const README_FILE = 'README.txt';
const JOURNAL_FILE = 'journal.jsonl';

const MAX_SNAPSHOTS = 30;
const MAX_PRE_RESTORE = 5;
const SNAPSHOT_KINDS = ['first-run', 'auto', 'manual', 'pre-restore', 'pre-reset'];
/** 允许被 prune 自动删除的类型（first-run / manual 永不删） */
const AUTO_DELETABLE_KINDS = ['auto', 'pre-restore', 'pre-reset'];

const DEFAULT_LABELS = {
  'first-run': '首次启动备份',
  auto: '自动备份',
  manual: '手动备份',
  'pre-restore': '回档前自动快照',
  'pre-reset': '重置前自动快照',
};

// ---------------------------------------------------------------------------
// 基础工具
// ---------------------------------------------------------------------------

function errText(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function isSafeId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    id.length <= 128 &&
    id !== '.' &&
    id !== '..' &&
    /^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(id)
  );
}

/** 'YYYYMMDD-HHmmss-xxxx'（本地时间 + 4 位随机 hex） */
function makeId(now) {
  const date = new Date(typeof now === 'number' && Number.isFinite(now) ? now : Date.now());
  const pad = (value, width) => String(Math.trunc(Math.abs(value))).padStart(width, '0');
  const stamp =
    `${pad(date.getFullYear(), 4)}${pad(date.getMonth() + 1, 2)}${pad(date.getDate(), 2)}` +
    `-${pad(date.getHours(), 2)}${pad(date.getMinutes(), 2)}${pad(date.getSeconds(), 2)}`;
  return `${stamp}-${crypto.randomBytes(2).toString('hex')}`;
}

function allocateId(backupsDir, now) {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const id = makeId(now);
    if (!fs.existsSync(path.join(backupsDir, id))) return id;
  }
  // 极端情况下（同一秒 64 次碰撞）追加序号兜底
  const base = makeId(now);
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const id = `${base}-${suffix}`;
    if (!fs.existsSync(path.join(backupsDir, id))) return id;
  }
  throw new Error('无法生成唯一快照 ID');
}

function dirSize(dir) {
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    try {
      if (entry.isDirectory()) total += dirSize(full);
      else {
        const stat = fs.statSync(full);
        if (stat.isFile()) total += stat.size;
      }
    } catch {
      /* 单个文件统计失败不影响整体 */
    }
  }
  return total;
}

function readJsonFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return { ok: false, error: '文件不存在' };
  }
  try {
    const value = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    return { ok: true, value };
  } catch (err) {
    return { ok: false, error: `JSON 解析失败：${errText(err)}` };
  }
}

/** 从 ctx 推导设置文件路径（ctx.settingsFile 优先，否则 dataDir/settings.json） */
function resolveSettingsFile(ctx) {
  if (ctx && typeof ctx.settingsFile === 'string' && ctx.settingsFile.trim()) {
    return path.resolve(ctx.settingsFile);
  }
  if (ctx && typeof ctx.dataDir === 'string' && ctx.dataDir.trim()) {
    return path.join(path.resolve(ctx.dataDir), SETTINGS_COPY);
  }
  return null;
}

/** 读取当前设置（文件缺失 / 损坏都回退 DEFAULTS，绝不抛） */
function readSettingsOrDefault(file) {
  if (!file) return normalize(DEFAULTS, DEFAULTS);
  const parsed = readJsonFile(file);
  if (!parsed.ok || !isPlainObject(parsed.value)) return normalize(DEFAULTS, DEFAULTS);
  return normalize(parsed.value, DEFAULTS);
}

/**
 * 原样写回一份设置（normalize 后原子写，**保留快照里的 updatedAt**）。
 * 回档的语义是“完全回到快照时”，因此这里刻意不像 saveSettings 那样刷新 updatedAt。
 */
function writeSettingsExact(file, settings) {
  const out = normalize(settings, DEFAULTS);
  atomicWriteJson(file, out);
  return out;
}

// ---------------------------------------------------------------------------
// 桌面清单
// ---------------------------------------------------------------------------

/**
 * 生成桌面清单：[{ path, name, size, mtime, kind }]
 * 逐项 stat 容错——任何一项坏掉都不影响清单整体成功。
 */
function buildDesktopManifest(desktopDirs) {
  const dirs = Array.isArray(desktopDirs) ? desktopDirs : [];
  const visited = new Set();
  const seen = new Set();
  const manifest = [];

  for (const dir of dirs) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    let rootPath;
    try {
      rootPath = path.resolve(dir);
    } catch {
      continue;
    }
    const rootKey = rootPath.toLowerCase();
    if (visited.has(rootKey)) continue;
    visited.add(rootKey);

    let entries;
    try {
      entries = fs.readdirSync(rootPath, { withFileTypes: true });
    } catch {
      continue; // 桌面根不可读：跳过，不算失败
    }

    for (const entry of entries) {
      const name = entry && typeof entry.name === 'string' ? entry.name : '';
      if (!name) continue;
      const fullPath = path.join(rootPath, name);
      const key = fullPath.toLowerCase();
      if (seen.has(key)) continue;

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch {
        continue; // 单项 stat 失败：跳过，不影响快照
      }

      const isDirectory = stat.isDirectory();
      const info = classify({ name, isDirectory });
      seen.add(key);
      manifest.push({
        path: fullPath,
        name,
        size: isDirectory ? 0 : stat.size,
        mtime: Math.round(stat.mtimeMs),
        kind: info.kind,
      });
    }
  }

  manifest.sort((a, b) => {
    const pa = a.path.toLowerCase();
    const pb = b.path.toLowerCase();
    if (pa === pb) return 0;
    return pa < pb ? -1 : 1;
  });
  return manifest;
}

/**
 * 调注入的 exportDesktopLayout()，把产物移动/复制成快照目录里的 desktop-bags.reg。
 * 任何异常都降级成 { ok:false, error }，绝不向外抛。
 */
function exportLayoutInto(ctx, snapshotDir) {
  if (!ctx || typeof ctx.exportDesktopLayout !== 'function') {
    return { ok: false, error: '未提供桌面布局导出函数' };
  }

  let result;
  try {
    result = ctx.exportDesktopLayout();
  } catch (err) {
    return { ok: false, error: `导出桌面布局时抛异常：${errText(err)}` };
  }

  if (!result || result.ok !== true) {
    const reason = result && result.error ? String(result.error) : '导出桌面布局失败';
    return { ok: false, error: reason };
  }
  if (typeof result.file !== 'string' || !result.file.trim()) {
    return { ok: false, error: '导出桌面布局未返回文件路径' };
  }

  let source;
  try {
    source = path.resolve(result.file);
  } catch (err) {
    return { ok: false, error: `导出路径无效：${errText(err)}` };
  }

  const destination = path.join(snapshotDir, REG_FILE);
  try {
    if (!fs.existsSync(source)) {
      return { ok: false, error: `导出文件不存在：${source}` };
    }
    if (source !== destination) {
      try {
        fs.renameSync(source, destination);
      } catch {
        // 跨盘 / 占用时退化为复制 + 删除源文件
        fs.copyFileSync(source, destination);
        try {
          fs.unlinkSync(source);
        } catch {
          /* 源文件删不掉也不影响快照 */
        }
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `保存桌面布局失败：${errText(err)}` };
  }
}

// ---------------------------------------------------------------------------
// README.txt
// ---------------------------------------------------------------------------

function formatLocalTime(ms) {
  const date = new Date(ms);
  const pad = (value) => String(value).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

function buildReadme(meta, regPath) {
  const layoutText = meta.desktop && meta.desktop.ok
    ? '已备份（desktop-bags.reg）'
    : `未备份（${(meta.desktop && meta.desktop.error) || '未知原因'}）`;
  const lines = [
    '桌面仓库 · 快照说明',
    '====================',
    '',
    `快照 ID：${meta.id}`,
    `创建时间：${formatLocalTime(meta.createdAt)}（本地时间）`,
    `类型：${meta.kind}（${meta.label}）`,
    `应用版本：${meta.appVersion}`,
    `面板条目数：${meta.itemCount}`,
    `桌面条目数：${meta.desktopItemCount}`,
    `桌面图标布局：${layoutText}`,
    '',
    '本目录内容：',
    '  meta.json               快照元信息',
    '  settings.json           面板设置（收藏 / 隐藏 / 自定义分组 / 排序 / 面板外观等）',
    '  desktop-manifest.json   桌面条目清单（用于校验“回档前后桌面是否一致”）',
    '  desktop-bags.reg        桌面图标布局（Windows 注册表导出，可能因系统限制缺失）',
    '  README.txt              本文件',
    '',
    '如何回档：',
    '  1. 打开桌面仓库面板 → 回档中心 → 选择本快照 → 恢复',
    '  2. 恢复前程序会自动再生成一个「回档前自动快照」，所以回档本身也能撤销',
    '  3. 只想恢复桌面图标布局时，可以手动导入：',
    `     reg import "${regPath}"`,
    '',
    '注意：',
    '  - 本目录由程序自动生成，可以整个目录复制到别处长期保存；',
    '  - 导入 .reg 会重排桌面图标；请不要同时运行其它桌面整理软件；',
    '  - 面板里的“隐藏”只影响面板显示，绝不会删除你桌面上的任何文件。',
    '',
  ];
  return lines.join('\r\n');
}

// ---------------------------------------------------------------------------
// createSnapshot
// ---------------------------------------------------------------------------

/**
 * 创建快照。成功返回 Snapshot；参数非法或磁盘写入失败时抛异常。
 * opts: { label?, kind: Snapshot['kind'], settings: Settings, itemCount? }
 */
function createSnapshot(ctx, opts) {
  if (!ctx || typeof ctx !== 'object') throw new TypeError('createSnapshot: 缺少 ctx');
  if (typeof ctx.backupsDir !== 'string' || !ctx.backupsDir.trim()) {
    throw new TypeError('createSnapshot: ctx.backupsDir 必须是绝对路径字符串');
  }
  const options = opts && typeof opts === 'object' ? opts : {};
  const kind = SNAPSHOT_KINDS.indexOf(options.kind) !== -1 ? options.kind : 'manual';
  const label =
    typeof options.label === 'string' && options.label.trim()
      ? options.label.trim()
      : DEFAULT_LABELS[kind] || '备份';
  const itemCount =
    typeof options.itemCount === 'number' && Number.isFinite(options.itemCount) && options.itemCount > 0
      ? Math.trunc(options.itemCount)
      : 0;

  const backupsDir = path.resolve(ctx.backupsDir);
  ensureDir(backupsDir);

  const now = Date.now();
  const id = allocateId(backupsDir, now);
  const dir = path.join(backupsDir, id);
  fs.mkdirSync(dir, { recursive: true });

  try {
    // 1) settings.json —— 即使调用方没给也写默认值
    const settings = normalize(
      isPlainObject(options.settings) ? options.settings : readSettingsOrDefault(resolveSettingsFile(ctx)),
      DEFAULTS,
    );
    atomicWriteJson(path.join(dir, SETTINGS_COPY), settings);

    // 2) desktop-manifest.json —— 逐项 stat 容错
    const manifest = buildDesktopManifest(ctx.desktopDirs);
    atomicWriteJson(path.join(dir, MANIFEST_FILE), manifest);

    // 3) desktop-bags.reg —— 注入函数，失败降级
    const desktop = exportLayoutInto(ctx, dir);

    // 4) README.txt
    const meta = {
      id,
      createdAt: now,
      label,
      kind,
      itemCount,
      desktopItemCount: manifest.length,
      appVersion: typeof ctx.appVersion === 'string' && ctx.appVersion ? ctx.appVersion : '0.0.0',
      desktop: desktop.ok ? { ok: true } : { ok: false, error: desktop.error || '未知错误' },
      sizeBytes: 0,
    };
    const regPath = path.join(dir, REG_FILE);
    fs.writeFileSync(path.join(dir, README_FILE), buildReadme(meta, regPath), 'utf8');

    // 5) meta.json 最后写：它存在 = 快照完整（崩溃留下的半成品不会被列出）
    atomicWriteJson(path.join(dir, META_FILE), meta);

    // 体积统计（meta 自身大小会在两次写入间变化，迭代到稳定）
    let size = 0;
    for (let round = 0; round < 4; round += 1) {
      const current = dirSize(dir);
      if (current === size) break;
      size = current;
      meta.sizeBytes = size;
      atomicWriteJson(path.join(dir, META_FILE), meta);
    }
    const finalSize = dirSize(dir);
    if (finalSize !== meta.sizeBytes) {
      meta.sizeBytes = finalSize;
      atomicWriteJson(path.join(dir, META_FILE), meta);
    }

    // 6) 保留策略：主进程可以不调 pruneSnapshots，这里兜底保证“最多 30 个”。
    //    protectIds 用于回档时保护正在使用的快照。清理失败绝不影响快照本身。
    try {
      pruneSnapshots(backupsDir, options.protectIds);
    } catch {
      /* ignore */
    }

    return snapshotFromMeta(meta, dir, id);
  } catch (err) {
    // 快照没写成就清掉半成品，避免留下“看起来存在但读不了”的目录
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    throw err;
  }
}

// ---------------------------------------------------------------------------
// 读取
// ---------------------------------------------------------------------------

function readMeta(dir) {
  const parsed = readJsonFile(path.join(dir, META_FILE));
  if (!parsed.ok || !isPlainObject(parsed.value)) return null;
  const meta = parsed.value;
  const createdAt = Number(meta.createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0) return null; // 必填字段缺失 -> 视为损坏
  return meta;
}

function snapshotFromMeta(meta, dir, fallbackId) {
  const kind = SNAPSHOT_KINDS.indexOf(meta.kind) !== -1 ? meta.kind : 'manual';
  const label =
    typeof meta.label === 'string' && meta.label.trim()
      ? meta.label.trim()
      : DEFAULT_LABELS[kind] || '备份';
  const id = isSafeId(meta.id) ? meta.id : fallbackId;
  const itemCount =
    typeof meta.itemCount === 'number' && Number.isFinite(meta.itemCount) && meta.itemCount > 0
      ? Math.trunc(meta.itemCount)
      : 0;
  let sizeBytes =
    typeof meta.sizeBytes === 'number' && Number.isFinite(meta.sizeBytes) && meta.sizeBytes >= 0
      ? Math.trunc(meta.sizeBytes)
      : -1;
  if (sizeBytes < 0) sizeBytes = dirSize(dir);

  return {
    id,
    createdAt: Math.trunc(Number(meta.createdAt)),
    label,
    kind,
    itemCount,
    sizeBytes,
    // 以文件是否真的存在为准，比 meta 更可信
    hasDesktopLayout: fs.existsSync(path.join(dir, REG_FILE)),
  };
}

/** 列出所有快照，按 createdAt 倒序；坏掉的目录直接跳过（绝不抛） */
function listSnapshots(backupsDir) {
  if (typeof backupsDir !== 'string' || !backupsDir.trim()) return [];
  let entries;
  try {
    entries = fs.readdirSync(backupsDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const snapshots = [];
  for (const entry of entries) {
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    const dir = path.join(backupsDir, entry.name);
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const meta = readMeta(dir);
    if (!meta) continue; // meta.json 坏了就跳过
    snapshots.push(snapshotFromMeta(meta, dir, entry.name));
  }

  snapshots.sort((a, b) => {
    if (b.createdAt !== a.createdAt) return b.createdAt - a.createdAt;
    if (a.id === b.id) return 0;
    return a.id < b.id ? 1 : -1;
  });
  return snapshots;
}

function latestSnapshot(backupsDir) {
  const snapshots = listSnapshots(backupsDir);
  return snapshots.length ? snapshots[0] : null;
}

// ---------------------------------------------------------------------------
// 日志
// ---------------------------------------------------------------------------

/** 追加一行 journal.jsonl；日志失败绝不影响主流程 */
function appendJournal(dataDir, entry) {
  try {
    if (typeof dataDir !== 'string' || !dataDir.trim()) return;
    const input = entry && typeof entry === 'object' ? entry : {};
    const line = JSON.stringify({
      ts: Date.now(),
      action: typeof input.action === 'string' && input.action ? input.action : 'unknown',
      detail: input.detail === undefined ? null : input.detail,
    });
    const dir = path.resolve(dataDir);
    ensureDir(dir);
    fs.appendFileSync(path.join(dir, JOURNAL_FILE), `${line}\n`, 'utf8');
  } catch {
    /* 日志不可写不是回档失败的理由 */
  }
}

// ---------------------------------------------------------------------------
// restoreSnapshot
// ---------------------------------------------------------------------------

/**
 * 回档。返回 { ok:true, warning? } / { ok:false, error }。
 *
 * 顺序：
 *  0. 先只读校验快照内容（settings.json 坏了就中止，不留副作用）
 *  1. 建 pre-restore 快照（失败则中止，保证回档可撤销）
 *  2. 原子写回 settings.json
 *  3. opts.restoreDesktopLayout 时调用注入的 importDesktopLayout，失败只记 warning
 *  4. appendJournal
 */
function restoreSnapshot(ctx, id, opts) {
  if (!ctx || typeof ctx !== 'object') return { ok: false, error: '缺少 ctx' };
  if (!isSafeId(id)) return { ok: false, error: '无效的快照 ID' };
  if (typeof ctx.backupsDir !== 'string' || !ctx.backupsDir.trim()) {
    return { ok: false, error: 'backupsDir 无效' };
  }

  const backupsDir = path.resolve(ctx.backupsDir);
  const dir = path.join(backupsDir, id);
  const meta = readMeta(dir);
  if (!meta) return { ok: false, error: '快照不存在' };

  const settingsFile = resolveSettingsFile(ctx);
  if (!settingsFile) return { ok: false, error: '无法确定 settings.json 路径' };

  const currentSettings = readSettingsOrDefault(settingsFile);

  // 1) 先校验快照内容（纯只读，坏了就中止，不产生任何副作用）
  const settingsRead = readJsonFile(path.join(dir, SETTINGS_COPY));
  if (!settingsRead.ok || !isPlainObject(settingsRead.value)) {
    return { ok: false, error: '快照内 settings.json 缺失或损坏，回档已中止（未做任何修改）' };
  }
  const regFile = path.join(dir, REG_FILE);
  const hasDesktopLayoutFile = fs.existsSync(regFile);

  // 2) pre-restore 快照（先做，做不成就不回档）
  //    protectIds 保证清理旧快照时绝不删掉正在恢复的这一份
  let preSnapshot;
  try {
    preSnapshot = createSnapshot(
      {
        backupsDir,
        dataDir: ctx.dataDir,
        settingsFile,
        desktopDirs: ctx.desktopDirs,
        appVersion: ctx.appVersion,
        exportDesktopLayout: ctx.exportDesktopLayout,
      },
      {
        kind: 'pre-restore',
        label: '回档前自动快照',
        settings: currentSettings,
        itemCount: opts && typeof opts.itemCount === 'number' && opts.itemCount > 0 ? Math.trunc(opts.itemCount) : 0,
        protectIds: [id],
      },
    );
  } catch (err) {
    return { ok: false, error: `创建回档前快照失败，已中止回档：${errText(err)}` };
  }

  // 3) 原子写回设置
  let restoredSettings;
  try {
    restoredSettings = writeSettingsExact(settingsFile, settingsRead.value);
  } catch (err) {
    return {
      ok: false,
      error: `写入设置失败：${errText(err)}（已生成回档前快照 ${preSnapshot.id}）`,
    };
  }

  // 4) 可选：恢复桌面图标布局（失败只降级为 warning）
  const warnings = [];
  const snapshotKind = SNAPSHOT_KINDS.indexOf(meta.kind) !== -1 ? meta.kind : 'manual';
  const snapshotLabel = typeof meta.label === 'string' ? meta.label : '';

  if (opts && opts.restoreDesktopLayout) {
    if (!hasDesktopLayoutFile) {
      warnings.push('快照中不包含桌面布局文件 desktop-bags.reg，已跳过桌面布局恢复');
    } else if (typeof ctx.importDesktopLayout !== 'function') {
      warnings.push('未提供桌面布局导入函数，已跳过桌面布局恢复');
    } else {
      let result;
      try {
        result = ctx.importDesktopLayout(regFile);
      } catch (err) {
        result = { ok: false, error: `导入桌面布局时抛异常：${errText(err)}` };
      }
      if (!result || result.ok !== true) {
        warnings.push(`恢复桌面布局失败：${(result && result.error) || '未知错误'}`);
      }
    }
  }

  // 5) 写日志（失败无副作用）
  const warning = warnings.length ? warnings.join('；') : undefined;
  appendJournal(ctx.dataDir, {
    action: 'restore',
    detail: {
      id,
      label: snapshotLabel,
      kind: snapshotKind,
      preRestoreId: preSnapshot.id,
      restoreDesktopLayout: !!(opts && opts.restoreDesktopLayout),
      hideDesktopIcons: restoredSettings.hideDesktopIcons,
      warning: warning || null,
    },
  });

  return warning ? { ok: true, warning } : { ok: true };
}

// ---------------------------------------------------------------------------
// 删除 / 导出 / 导入 / 清理
// ---------------------------------------------------------------------------

function removeSnapshotDir(backupsDir, id) {
  if (!isSafeId(id)) return false;
  const dir = path.join(path.resolve(backupsDir), id);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** 删除快照；不存在也算成功（幂等） */
function deleteSnapshot(backupsDir, id) {
  if (typeof backupsDir !== 'string' || !backupsDir.trim()) return { ok: false };
  if (!isSafeId(id)) return { ok: false };
  const dir = path.join(path.resolve(backupsDir), id);
  try {
    if (!fs.existsSync(dir)) return { ok: true };
    fs.rmSync(dir, { recursive: true, force: true });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** 把快照目录整个复制到 destDir/<id>/ */
function exportSnapshot(backupsDir, id, destDir) {
  if (typeof backupsDir !== 'string' || !backupsDir.trim()) return { ok: false, error: 'backupsDir 无效' };
  if (!isSafeId(id)) return { ok: false, error: '无效的快照 ID' };
  const sourceDir = path.join(path.resolve(backupsDir), id);
  if (!readMeta(sourceDir)) return { ok: false, error: '快照不存在' };
  if (typeof destDir !== 'string' || !destDir.trim()) return { ok: false, error: '导出目录无效' };

  const destination = path.join(path.resolve(destDir), id);
  const sourceKey = sourceDir.toLowerCase();
  const destinationKey = destination.toLowerCase();
  // 导出到原位置：幂等返回，绝不做“删了再复制”
  if (destinationKey === sourceKey) return { ok: true, path: sourceDir };
  // 目标目录位于快照内部会递归自我复制，直接拒绝
  if (destinationKey.startsWith(`${sourceKey}${path.sep}`)) {
    return { ok: false, error: '导出目录不能位于快照目录内部' };
  }

  try {
    ensureDir(path.dirname(destination));
    if (fs.existsSync(destination)) fs.rmSync(destination, { recursive: true, force: true });
    fs.cpSync(sourceDir, destination, { recursive: true, force: true, errorOnExist: false });
    return { ok: true, path: destination };
  } catch (err) {
    return { ok: false, error: `导出失败：${errText(err)}` };
  }
}

/**
 * 导入外部快照目录：校验 meta.json 必填字段 -> 生成新 id -> 整目录复制 -> 改写 meta.id
 */
function importSnapshot(backupsDir, srcDir) {
  if (typeof backupsDir !== 'string' || !backupsDir.trim()) return { ok: false, error: 'backupsDir 无效' };
  if (typeof srcDir !== 'string' || !srcDir.trim()) return { ok: false, error: '未选择要导入的快照目录' };

  let sourceDir;
  try {
    sourceDir = path.resolve(srcDir);
  } catch {
    return { ok: false, error: '导入目录无效' };
  }

  const sourceMeta = readJsonFile(path.join(sourceDir, META_FILE));
  if (!sourceMeta.ok || !isPlainObject(sourceMeta.value)) {
    return { ok: false, error: '不是有效的快照目录（缺少或损坏 meta.json）' };
  }
  const meta = sourceMeta.value;
  const createdAt = Number(meta.createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0) {
    return { ok: false, error: 'meta.json 缺少必填字段 createdAt' };
  }
  if (!fs.existsSync(path.join(sourceDir, SETTINGS_COPY))) {
    return { ok: false, error: '快照缺少 settings.json' };
  }

  const parsedSettings = readJsonFile(path.join(sourceDir, SETTINGS_COPY));
  if (!parsedSettings.ok || !isPlainObject(parsedSettings.value)) {
    return { ok: false, error: '快照内 settings.json 损坏' };
  }

  const kind = SNAPSHOT_KINDS.indexOf(meta.kind) !== -1 ? meta.kind : 'manual';
  const label =
    typeof meta.label === 'string' && meta.label.trim() ? meta.label.trim() : DEFAULT_LABELS[kind];

  const backupsAbs = path.resolve(backupsDir);
  try {
    ensureDir(backupsAbs);
  } catch (err) {
    return { ok: false, error: `无法创建备份目录：${errText(err)}` };
  }

  const newId = allocateId(backupsAbs, Date.now());
  const destination = path.join(backupsAbs, newId);

  try {
    fs.cpSync(sourceDir, destination, { recursive: true, force: true, errorOnExist: false });
    const nextMeta = {
      ...meta,
      id: newId,
      createdAt,
      label,
      kind,
      importedAt: Date.now(),
      importedFrom: isSafeId(meta.id) ? meta.id : path.basename(sourceDir),
    };
    atomicWriteJson(path.join(destination, META_FILE), nextMeta);
    const size = dirSize(destination);
    nextMeta.sizeBytes = size;
    atomicWriteJson(path.join(destination, META_FILE), nextMeta);
    return { ok: true, snapshot: snapshotFromMeta(nextMeta, destination, newId) };
  } catch (err) {
    try {
      fs.rmSync(destination, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    return { ok: false, error: `导入失败：${errText(err)}` };
  }
}

/**
 * 保留策略：最多 30 个；first-run / manual 永不自动删；pre-restore 最多 5 个。
 * keepIds（可选）里的快照永不删除——回档时用它保护正在恢复的那份。
 * 返回被删除的 id 列表（按删除顺序）。
 */
function pruneSnapshots(backupsDir, keepIds) {
  const deleted = [];
  if (typeof backupsDir !== 'string' || !backupsDir.trim()) return deleted;
  const keep = new Set(Array.isArray(keepIds) ? keepIds.filter((id) => isSafeId(id)) : []);

  const initial = listSnapshots(backupsDir);
  if (initial.length === 0) return deleted;

  // 1) pre-restore 上限：从最旧的开始删，keep 保护的不动
  const preRestores = initial.filter((snapshot) => snapshot.kind === 'pre-restore');
  let preCount = preRestores.length;
  for (let index = preRestores.length - 1; index >= 0 && preCount > MAX_PRE_RESTORE; index -= 1) {
    const snapshot = preRestores[index];
    if (keep.has(snapshot.id)) continue;
    if (removeSnapshotDir(backupsDir, snapshot.id)) {
      deleted.push(snapshot.id);
      preCount -= 1;
    }
  }

  // 2) 总数上限：从最旧的 auto / pre-restore / pre-reset 开始删
  let remaining = listSnapshots(backupsDir);
  let guard = 0;
  while (remaining.length > MAX_SNAPSHOTS && guard < 10000) {
    guard += 1;
    const candidates = remaining.filter(
      (snapshot) => AUTO_DELETABLE_KINDS.indexOf(snapshot.kind) !== -1 && !keep.has(snapshot.id),
    );
    if (candidates.length === 0) break; // 剩下的全是 first-run / manual / 受保护快照，只能超限
    const oldest = candidates[candidates.length - 1];
    if (!removeSnapshotDir(backupsDir, oldest.id)) break; // 删不掉就停，避免死循环
    deleted.push(oldest.id);
    remaining = listSnapshots(backupsDir);
  }

  return deleted;
}

module.exports = {
  // 契约要求的导出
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
  // 追加导出（主进程 / 测试复用）
  META_FILE,
  SETTINGS_COPY,
  MANIFEST_FILE,
  REG_FILE,
  README_FILE,
  JOURNAL_FILE,
  MAX_SNAPSHOTS,
  MAX_PRE_RESTORE,
  SNAPSHOT_KINDS,
  DEFAULT_LABELS,
  buildDesktopManifest,
  dirSize,
};
