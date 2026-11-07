'use strict';

/**
 * 桌面仓库 · 设置模块（纯 Node，无 Electron 依赖）
 *
 * 契约：CONTRACT.md 第 4.2 节 / 第 5 节
 *  - DEFAULTS 与契约第 2 节逐字段一致
 *  - 原子写：<file>.tmp -> fsync -> rename
 *  - 读取失败/JSON 损坏时回退 DEFAULTS，并把原文件改名为 settings.json.corrupt-<ts>
 *  - normalize(patch, current)：白名单 + 类型/枚举校验 + 数字 clamp + 数组去重
 */

const fs = require('node:fs');
const path = require('node:path');

const SETTINGS_FILE = 'settings.json';
// v2：托盘按钮从「自绘面板」改成「系统原生弹层」（trayPanel 默认 native）。
// 老配置里写死过 trayPanel: "custom"，光改默认值不会影响它们，所以用版本号做一次性迁移。
const SCHEMA_VERSION = 2;

const SORT_MODES = ['name', 'mtime', 'kind', 'size'];
const GRID_SIZES = ['s', 'm', 'l'];
const THEME_MODES = ['wallpaper', 'pure'];

/** 数字字段的合法区间（契约 4.2 / 任务书） */
const LIMITS = {
  panelOpacity: [0.6, 1],
  panelWidth: [900, 1600],
  recentLimit: [1, 50],
};

/** 数据模型最大值，防止异常输入把文件写爆 */
const MAX_ARRAY_ITEMS = 10000;
const MAX_GROUPS = 500;
const MAX_LAST_OPENED = 500;

// ---------------------------------------------------------------------------
// 小工具（同样被 backup.js 复用）
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* 退化为 JSON 深拷贝 */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function clampNumber(value, min, max, fallback) {
  const n = typeof value === 'number' ? value : NaN;
  if (Number.isFinite(n)) return Math.min(max, Math.max(min, n));
  const fb = typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : min;
  return Math.min(max, Math.max(min, fb));
}

function clampInt(value, min, max, fallback) {
  return Math.round(clampNumber(value, min, max, fallback));
}

function cleanString(value, fallback, maxLength) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) return maxLength ? trimmed.slice(0, maxLength) : trimmed;
  }
  return typeof fallback === 'string' ? fallback : '';
}

/** #RGB / #RRGGBB / #RRGGBBAA → 统一小写 #rrggbb；非法值回退 */
function cleanColor(value, fallback) {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
  if (typeof value === 'string' && hex.test(value.trim())) {
    const v = value.trim().toLowerCase();
    if (v.length === 4) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    return v;
  }
  return typeof fallback === 'string' && hex.test(fallback) ? fallback.toLowerCase() : '#4aa3ff';
}

function cleanBool(value, fallback) {
  if (typeof value === 'boolean') return value;
  return typeof fallback === 'boolean' ? fallback : false;
}

function cleanEnum(value, allowed, fallback) {
  if (typeof value === 'string' && allowed.indexOf(value) !== -1) return value;
  if (typeof fallback === 'string' && allowed.indexOf(fallback) !== -1) return fallback;
  return allowed[0];
}

function cleanStringArray(value, fallback) {
  let source = Array.isArray(value) ? value : null;
  if (source === null) source = Array.isArray(fallback) ? fallback : [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < source.length; i++) {
    if (out.length >= MAX_ARRAY_ITEMS) break;
    const entry = source[i];
    if (typeof entry !== 'string') continue; // 只留字符串
    const trimmed = entry.trim();
    if (!trimmed) continue;
    if (seen.has(trimmed)) continue; // 去重（保序）
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function cleanGroups(value, fallback) {
  let source = Array.isArray(value) ? value : null;
  if (source === null) source = Array.isArray(fallback) ? fallback : [];
  const out = [];
  const usedIds = new Set();
  for (let i = 0; i < source.length; i++) {
    if (out.length >= MAX_GROUPS) break;
    const raw = source[i];
    if (!isPlainObject(raw)) continue;
    const name = cleanString(raw.name, '', 80);
    if (!name) continue; // 无名分组没有意义
    const baseId = cleanString(raw.id, '', 80) || `group-${out.length + 1}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);
    out.push({
      id,
      name,
      icon: cleanString(raw.icon, '📁', 16) || '📁',
      paths: cleanStringArray(raw.paths, []),
    });
  }
  return out;
}

function cleanLastOpened(value, fallback) {
  const source = isPlainObject(value) ? value : isPlainObject(fallback) ? fallback : {};
  const entries = [];
  for (const key of Object.keys(source)) {
    if (typeof key !== 'string' || !key.trim()) continue;
    const ts = source[key];
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
    entries.push([key, Math.trunc(ts)]);
  }
  // 只保留最近的 MAX_LAST_OPENED 条，避免文件无限膨胀
  entries.sort((a, b) => b[1] - a[1]);
  const out = {};
  for (const [key, ts] of entries.slice(0, MAX_LAST_OPENED)) out[key] = ts;
  return out;
}

// ---------------------------------------------------------------------------
// 原子写
// ---------------------------------------------------------------------------

/**
 * 原子写 JSON：同目录 <file>.tmp -> fsync -> rename 覆盖。
 * 任何一步失败都会清理 tmp 再抛错，绝不留下半截文件。
 */
function atomicWriteJson(file, data) {
  const target = path.resolve(file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  const json = `${JSON.stringify(data, null, 2)}\n`;

  let fd;
  try {
    fd = fs.openSync(tmp, 'w');
    fs.writeFileSync(fd, json, 'utf8');
    try {
      fs.fsyncSync(fd); // 尽量落盘；个别文件系统不支持时忽略
    } catch {
      /* ignore */
    }
    fs.closeSync(fd);
    fd = undefined;
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw err;
  }

  let lastError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      fs.renameSync(tmp, target);
      return target;
    } catch (err) {
      lastError = err;
      // Windows 上偶发 EPERM（杀毒/索引占用），短暂等待后重试
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
      } catch {
        /* ignore */
      }
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {
    /* ignore */
  }
  throw lastError;
}

// ---------------------------------------------------------------------------
// 默认值（CONTRACT.md 第 2 节）
// ---------------------------------------------------------------------------

const DEFAULTS = {
  schemaVersion: SCHEMA_VERSION,
  hotkey: 'Control+Alt+Space',
  autoLaunch: false,
  hideAfterLaunch: true,
  showHidden: false,
  hideDesktopIcons: true, // CONTRACT 5.1：启动即隐藏桌面图标（不写注册表）
  restoreIconsOnQuit: true, // CONTRACT 5.1：退出应用/回档时自动恢复图标
  sortMode: 'name',
  gridSize: 'm',
  favorites: [],
  hidden: [],
  groups: [],
  lastOpened: {},
  recentLimit: 12,
  panelWidth: 1180,
  panelOpacity: 0.8,
  themeMode: 'wallpaper',
  firstRunDone: false,
  dockPins: [],
  dockPinsInitialized: false,
  dockAutoHide: true,
  dockReplaceTaskbar: true,
  dockMagnify: true,
  topbarEnabled: true,
  dockGenie: true,
  dockIconSize: 48,
  dockDisplay: 'primary',
  dockFollowCursor: true,
  dockAccent: '#4aa3ff',
  dockTint: 46,
  trayPanel: 'native',
  updatedAt: 0,
  dockSmartHide: false,
};

function settingsPath(dataDir) {
  return path.join(dataDir, SETTINGS_FILE);
}

// ---------------------------------------------------------------------------
// normalize
// ---------------------------------------------------------------------------

/**
 * 把 patch 叠加到 current 上，只输出契约里的已知字段。
 * 未知键丢弃；类型不符回退 current（再回退 DEFAULTS）；数字 clamp；数组去重。
 */
function normalize(patch, current) {
  const base = isPlainObject(current) ? current : DEFAULTS;
  const src = isPlainObject(patch) ? patch : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(src, key);
  const take = (key) => (has(key) ? src[key] : base[key]);
  const baseValue = (key) => (base[key] === undefined ? DEFAULTS[key] : base[key]);

  return {
    schemaVersion: SCHEMA_VERSION,
    hotkey: cleanString(take('hotkey'), baseValue('hotkey'), 100) || DEFAULTS.hotkey,
    autoLaunch: cleanBool(take('autoLaunch'), baseValue('autoLaunch')),
    hideAfterLaunch: cleanBool(take('hideAfterLaunch'), baseValue('hideAfterLaunch')),
    showHidden: cleanBool(take('showHidden'), baseValue('showHidden')),
    hideDesktopIcons: cleanBool(take('hideDesktopIcons'), baseValue('hideDesktopIcons')),
    restoreIconsOnQuit: cleanBool(take('restoreIconsOnQuit'), baseValue('restoreIconsOnQuit')),
    sortMode: cleanEnum(take('sortMode'), SORT_MODES, baseValue('sortMode')),
    gridSize: cleanEnum(take('gridSize'), GRID_SIZES, baseValue('gridSize')),
    favorites: cleanStringArray(take('favorites'), baseValue('favorites')),
    hidden: cleanStringArray(take('hidden'), baseValue('hidden')),
    groups: cleanGroups(take('groups'), baseValue('groups')),
    lastOpened: cleanLastOpened(take('lastOpened'), baseValue('lastOpened')),
    recentLimit: clampInt(take('recentLimit'), LIMITS.recentLimit[0], LIMITS.recentLimit[1], baseValue('recentLimit')),
    panelWidth: clampInt(take('panelWidth'), LIMITS.panelWidth[0], LIMITS.panelWidth[1], baseValue('panelWidth')),
    panelOpacity: clampNumber(take('panelOpacity'), LIMITS.panelOpacity[0], LIMITS.panelOpacity[1], baseValue('panelOpacity')),
    themeMode: cleanEnum(take('themeMode'), THEME_MODES, baseValue('themeMode')),
    firstRunDone: cleanBool(take('firstRunDone'), baseValue('firstRunDone')),
    dockPins: cleanStringArray(take('dockPins'), baseValue('dockPins')),
    dockPinsInitialized: cleanBool(take('dockPinsInitialized'), baseValue('dockPinsInitialized')),
    dockAutoHide: cleanBool(take('dockAutoHide'), baseValue('dockAutoHide')),
    dockReplaceTaskbar: cleanBool(take('dockReplaceTaskbar'), baseValue('dockReplaceTaskbar')),
    dockMagnify: cleanBool(take('dockMagnify'), baseValue('dockMagnify')),
    topbarEnabled: cleanBool(take('topbarEnabled'), baseValue('topbarEnabled')),
    dockGenie: cleanBool(take('dockGenie'), baseValue('dockGenie')),
    dockIconSize: clampInt(take('dockIconSize'), 32, 64, baseValue('dockIconSize')),
    dockDisplay: cleanString(take('dockDisplay'), baseValue('dockDisplay'), 40),
    dockFollowCursor: cleanBool(take('dockFollowCursor'), baseValue('dockFollowCursor')),
    dockAccent: cleanColor(take('dockAccent'), baseValue('dockAccent')),
    dockTint: clampInt(take('dockTint'), 20, 92, baseValue('dockTint')),
    trayPanel: cleanEnum(take('trayPanel'), ['custom', 'native', 'host'], baseValue('trayPanel')),
    updatedAt: clampInt(take('updatedAt'), 0, Number.MAX_SAFE_INTEGER, baseValue('updatedAt')),
    dockSmartHide: cleanBool(take('dockSmartHide'), baseValue('dockSmartHide')),
  };
}

// ---------------------------------------------------------------------------
// 读写
// ---------------------------------------------------------------------------

/**
 * 损坏文件留档：settings.json -> settings.json.corrupt-<timestamp>
 * 任何一步失败都吞掉——绝不能因为“留档失败”导致启动失败。
 */
function quarantine(file) {
  const stamp = Date.now();
  const backup = `${file}.corrupt-${stamp}`;
  try {
    fs.renameSync(file, backup);
    return backup;
  } catch {
    /* rename 失败时退化为复制 + 删除 */
  }
  try {
    fs.copyFileSync(file, backup);
    try {
      fs.unlinkSync(file);
    } catch {
      /* ignore */
    }
    return backup;
  } catch {
    return null;
  }
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 老配置迁移（只动需要改的字段，绝不覆盖用户其它设置）。
 *  v1 -> v2：托盘按钮改用系统原生弹层。v1 时代 trayPanel 只能是 'custom'，
 *  而且界面上没有开关，留着它等于永远停在自绘面板上，所以直接升级。
 */
function migrate(parsed) {
  const version = Number(parsed.schemaVersion);
  if (!Number.isFinite(version) || version < 2) {
    parsed.trayPanel = 'native';
  }
  return parsed;
}

/**
 * 读取设置。
 *  - 文件不存在 -> DEFAULTS 深拷贝
 *  - JSON 损坏/结构不是对象 -> 原文件改名 .corrupt-<ts> 并返回 DEFAULTS
 *  - 正常 -> normalize（自动补齐缺失字段）
 */
function loadSettings(dataDir) {
  const file = settingsPath(dataDir);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err) {
    // ENOENT / EACCES 等一律回退默认值（写权限问题不应阻断界面）
    return clone(DEFAULTS);
  }

  let parsed;
  try {
    parsed = JSON.parse(stripBom(raw));
  } catch {
    quarantine(file);
    return clone(DEFAULTS);
  }

  if (!isPlainObject(parsed)) {
    quarantine(file);
    return clone(DEFAULTS);
  }

  return normalize(migrate(parsed), DEFAULTS);
}

/**
 * 保存设置：normalize 后原子写，并自动补 updatedAt = Date.now()。
 * 返回值是真正落盘的那份设置（调用方可以直接广播）。
 */
function saveSettings(dataDir, settings) {
  const out = normalize(settings, DEFAULTS);
  out.updatedAt = Date.now();
  atomicWriteJson(settingsPath(dataDir), out);
  return out;
}

/** 恢复出厂设置（写 DEFAULTS） */
function resetSettings(dataDir) {
  return saveSettings(dataDir, clone(DEFAULTS));
}

module.exports = {
  SETTINGS_FILE,
  SCHEMA_VERSION,
  SORT_MODES,
  GRID_SIZES,
  THEME_MODES,
  LIMITS,
  DEFAULTS,
  settingsPath,
  loadSettings,
  normalize,
  saveSettings,
  resetSettings,
  // 供 backup.js / 测试复用的内部工具
  atomicWriteJson,
  isPlainObject,
  clone,
};
