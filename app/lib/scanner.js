'use strict';

/**
 * 桌面仓库 · 扫描模块（纯 Node，无 Electron 依赖）
 *
 * 契约：CONTRACT.md 第 4.1 节 / 第 5 节
 *  - scan(rootDefs, opts) -> ScanResult（items 不含 icon）
 *  - 过滤：desktop.ini 永远排除；`.` 开头仅 showHidden 时收录；hiddenPaths 始终排除
 *  - 容错：单个条目 stat 失败只记 errors，不中断整次扫描
 *  - 排序：目录优先 + sortMode（name 用中文 Collator 自然序）
 */

const fs = require('node:fs');
const path = require('node:path');

const DESKTOP_INI = 'desktop.ini';

const DEFAULT_RECENT_LIMIT = 12;

/** 中文自然序：'文件2' < '文件10' */
let collator;
try {
  collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
} catch {
  collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });
}

/** 扩展名 -> subtype 映射表（先出现的优先，重复扩展名不会覆盖） */
const EXT_GROUPS = [
  [
    'exe',
    ['.exe', '.msi', '.msix', '.appx', '.bat', '.cmd', '.com', '.scr', '.pif'],
  ],
  [
    'archive',
    ['.zip', '.rar', '.7z', '.tar', '.gz', '.bz2', '.xz', '.zst', '.tgz', '.cab', '.lzh', '.lz4'],
  ],
  [
    'image',
    ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.ico', '.tif', '.tiff', '.heic', '.avif', '.jfif'],
  ],
  [
    'video',
    // 注意：'.ts' 留给 TypeScript（code）——桌面上 .ts 是源码的概率远高于 MPEG-TS
    ['.mp4', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm', '.m4v', '.mpg', '.mpeg', '.rmvb', '.3gp'],
  ],
  ['audio', ['.mp3', '.wav', '.flac', '.aac', '.ogg', '.m4a', '.wma', '.opus', '.aiff', '.ape', '.mid', '.midi']],
  ['doc', ['.doc', '.docx', '.rtf', '.odt', '.wps', '.pages']],
  ['sheet', ['.xls', '.xlsx', '.xlsm', '.xlsb', '.csv', '.ods', '.et']],
  ['slide', ['.ppt', '.pptx', '.odp', '.dps', '.key']],
  ['pdf', ['.pdf']],
  ['disk', ['.iso', '.img', '.vhd', '.vhdx', '.vmdk', '.vdi', '.dmg']],
  [
    'code',
    ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.json5', '.html', '.htm', '.css', '.scss',
      '.less', '.py', '.java', '.c', '.cc', '.cpp', '.h', '.hpp', '.cs', '.go', '.rs', '.rb', '.php',
      '.sh', '.sql', '.xml', '.yml', '.yaml', '.vue', '.swift', '.kt', '.lua', '.dart', '.toml', '.ini',
      '.cfg', '.conf', '.gradle', '.ipynb', '.ps1', '.psm1'],
  ],
  ['text', ['.txt', '.md', '.markdown', '.log', '.nfo', '.rst', '.srt', '.ass', '.text', '.readme']],
];

const EXT_TO_SUBTYPE = new Map();
for (const [subtype, exts] of EXT_GROUPS) {
  for (const ext of exts) {
    if (!EXT_TO_SUBTYPE.has(ext)) EXT_TO_SUBTYPE.set(ext, subtype);
  }
}

const SHORTCUT_EXTS = new Set(['.lnk', '.url', '.website']);

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function errText(err) {
  if (err && typeof err.message === 'string' && err.message) return err.message;
  return String(err);
}

/** Windows 路径归一化键：resolve + 小写（大小写不敏感） */
function pathKey(input) {
  try {
    return path.resolve(input).toLowerCase();
  } catch {
    return String(input || '').toLowerCase();
  }
}

function toKeySet(list) {
  const set = new Set();
  if (!Array.isArray(list)) return set;
  for (const entry of list) {
    if (typeof entry !== 'string' || !entry.trim()) continue;
    set.add(pathKey(entry));
  }
  return set;
}

function byName(a, b) {
  const byCollator = collator.compare(a && a.name ? a.name : '', b && b.name ? b.name : '');
  if (byCollator !== 0) return byCollator;
  const pa = String((a && a.path) || '');
  const pb = String((b && b.path) || '');
  if (pa === pb) return 0;
  return pa < pb ? -1 : 1;
}

// ---------------------------------------------------------------------------
// 分类
// ---------------------------------------------------------------------------

/**
 * classify({name, isDirectory}) -> { kind, subtype, name, ext }
 *  - 目录: kind=folder, subtype=folder, ext=''
 *  - .lnk/.url: kind=shortcut, subtype=link, name 去扩展名
 *  - 其他文件: kind=file, subtype 由扩展名映射
 */
function classify(entry) {
  const name = entry && typeof entry.name === 'string' ? entry.name : '';
  const isDirectory = !!(entry && entry.isDirectory);

  if (isDirectory) {
    return { kind: 'folder', subtype: 'folder', name, ext: '' };
  }

  const ext = path.extname(name).toLowerCase();

  if (SHORTCUT_EXTS.has(ext)) {
    return {
      kind: 'shortcut',
      subtype: 'link',
      // '.lnk' / '.url' 去掉扩展名作为显示名
      name: name.slice(0, name.length - ext.length) || name,
      ext,
    };
  }

  return {
    kind: 'file',
    subtype: EXT_TO_SUBTYPE.get(ext) || 'other',
    name,
    ext,
  };
}

// ---------------------------------------------------------------------------
// 排序
// ---------------------------------------------------------------------------

const KIND_RANK = { folder: 0, shortcut: 1, file: 2 };

function kindRank(item) {
  const rank = item ? KIND_RANK[item.kind] : undefined;
  return typeof rank === 'number' ? rank : 3;
}

/**
 * sortItems(items, mode)
 *  永远目录优先；同组内按 mode：
 *   name  -> Collator 自然序
 *   mtime -> 新的在前
 *   size  -> 大的在前
 *   kind  -> folder -> shortcut -> file，再按名字
 * 不修改传入数组。
 */
function sortItems(items, mode) {
  const list = Array.isArray(items) ? items.slice() : [];
  const sortMode = mode === 'mtime' || mode === 'kind' || mode === 'size' ? mode : 'name';

  list.sort((a, b) => {
    const aFolder = kindRank(a) === 0 ? 0 : 1;
    const bFolder = kindRank(b) === 0 ? 0 : 1;
    if (aFolder !== bFolder) return aFolder - bFolder;

    if (sortMode === 'mtime') {
      const diff = (Number(b && b.mtime) || 0) - (Number(a && a.mtime) || 0);
      if (diff !== 0) return diff;
      return byName(a, b);
    }

    if (sortMode === 'size') {
      const diff = (Number(b && b.size) || 0) - (Number(a && a.size) || 0);
      if (diff !== 0) return diff;
      return byName(a, b);
    }

    if (sortMode === 'kind') {
      const diff = kindRank(a) - kindRank(b);
      if (diff !== 0) return diff;
      return byName(a, b);
    }

    return byName(a, b);
  });

  return list;
}

// ---------------------------------------------------------------------------
// 体积格式化
// ---------------------------------------------------------------------------

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

/** 1024 进制，最多一位小数：1536 -> '1.5 KB'，0 -> '0 B' */
function formatBytes(n) {
  const value = typeof n === 'number' && Number.isFinite(n) ? n : 0;
  if (value <= 0) return '0 B';
  let unitIndex = 0;
  let size = value;
  while (size >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }
  if (unitIndex === 0) return `${Math.round(size)} B`;
  const rounded = Math.round(size * 10) / 10;
  return `${rounded} ${BYTE_UNITS[unitIndex]}`;
}

// ---------------------------------------------------------------------------
// 扫描
// ---------------------------------------------------------------------------

const ROOT_LABELS = { desktop: '桌面', public: '公共桌面', custom: '自定义' };

/**
 * scan(rootDefs, opts) -> ScanResult
 * opts: { showHidden?, hiddenPaths?, favorites?, recent?, recentLimit?, sortMode? }
 *   recentLimit 是契约之外的追加可选项（默认 12），用于计算 counts.recent；
 *   不传时按 DEFAULTS.recentLimit 处理，向后兼容。
 */
function scan(rootDefs, opts) {
  const options = opts && typeof opts === 'object' ? opts : {};
  const showHidden = options.showHidden === true;
  const hiddenKeys = toKeySet(options.hiddenPaths);
  const favoriteKeys = toKeySet(options.favorites);
  const recentLimit = (() => {
    const raw = options.recentLimit;
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_RECENT_LIMIT;
    return Math.min(500, Math.max(1, Math.trunc(raw)));
  })();

  const roots = Array.isArray(rootDefs) ? rootDefs : [];
  const items = [];
  const errors = [];
  const rootList = [];
  const seenPaths = new Set();

  for (const def of roots) {
    if (!def || typeof def.path !== 'string' || !def.path.trim()) {
      errors.push('扫描根配置无效：缺少 path');
      continue;
    }

    let rootPath;
    try {
      rootPath = path.resolve(def.path);
    } catch (err) {
      errors.push(`扫描根路径无效：${errText(err)}`);
      continue;
    }

    const rootTag = def.root === 'desktop' || def.root === 'public' ? def.root : 'custom';
    const label =
      typeof def.label === 'string' && def.label.trim()
        ? def.label.trim()
        : ROOT_LABELS[rootTag] || ROOT_LABELS.custom;

    rootList.push({ path: rootPath, label });

    let entries;
    try {
      entries = fs.readdirSync(rootPath, { withFileTypes: true });
    } catch (err) {
      errors.push(`无法读取目录 ${rootPath}：${errText(err)}`);
      continue;
    }

    for (const dirent of entries) {
      const fileName = dirent && typeof dirent.name === 'string' ? dirent.name : '';
      if (!fileName) continue;

      // desktop.ini 永远排除
      if (fileName.toLowerCase() === DESKTOP_INI) continue;
      // `.` 开头只有 showHidden 才收录
      if (!showHidden && fileName.startsWith('.')) continue;

      const fullPath = path.join(rootPath, fileName);
      const key = pathKey(fullPath);

      // settings.hidden 中的路径始终排除（归一化后比较，大小写不敏感）
      if (hiddenKeys.has(key)) continue;
      // 多个扫描根重叠时去重
      if (seenPaths.has(key)) continue;

      let stat;
      try {
        stat = fs.statSync(fullPath);
      } catch (err) {
        // 单个条目失败不中断
        errors.push(`无法读取条目 ${fullPath}：${errText(err)}`);
        continue;
      }

      const isDirectory = stat.isDirectory();
      const info = classify({ name: fileName, isDirectory });

      seenPaths.add(key);
      items.push({
        path: fullPath,
        name: info.name,
        fileName,
        ext: info.ext,
        kind: info.kind,
        subtype: info.subtype,
        root: rootTag,
        size: isDirectory ? 0 : stat.size,
        mtime: Math.round(stat.mtimeMs),
      });
    }
  }

  const sorted = sortItems(items, options.sortMode);
  const itemKeys = new Set(sorted.map((item) => pathKey(item.path)));

  // 收藏计数：只统计“当前确实扫描到的”条目，和「收藏」分栏内容保持一致
  let favoriteCount = 0;
  for (const key of favoriteKeys) {
    if (itemKeys.has(key)) favoriteCount += 1;
  }

  // 最近计数：lastOpened 值降序取前 recentLimit 条，再与扫描结果取交集
  const recentEntries = [];
  const recentMap = options.recent && typeof options.recent === 'object' ? options.recent : {};
  for (const key of Object.keys(recentMap)) {
    const ts = recentMap[key];
    if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue;
    recentEntries.push([key, ts]);
  }
  recentEntries.sort((a, b) => b[1] - a[1]);
  let recentCount = 0;
  const topRecent = recentEntries.slice(0, recentLimit);
  for (const [key] of topRecent) {
    if (itemKeys.has(pathKey(key))) recentCount += 1;
  }

  const counts = {
    all: sorted.length,
    shortcut: 0,
    folder: 0,
    file: 0,
    favorite: favoriteCount,
    recent: recentCount,
  };
  for (const item of sorted) {
    if (item.kind === 'folder') counts.folder += 1;
    else if (item.kind === 'shortcut') counts.shortcut += 1;
    else counts.file += 1;
  }

  return {
    scannedAt: Date.now(),
    items: sorted,
    counts,
    roots: rootList,
    errors,
  };
}

module.exports = {
  // 契约要求的导出
  scan,
  classify,
  sortItems,
  formatBytes,
  // 追加导出（方便测试 / 主进程复用）
  DESKTOP_INI,
  EXT_TO_SUBTYPE,
  pathKey,
};
