'use strict';

/**
 * 桌面仓库 (Desktop Vault) · 主进程
 * - 全局热键呼出悬浮面板（默认 Ctrl+Alt+Space）
 * - 扫描桌面 → 分类 → 取真实图标 → 分栏展示
 * - 隐藏桌面图标（窗口级，可恢复；退出自动恢复）
 * - 完整回档：设置 / 分栏 / 收藏 / 隐藏项 / 桌面图标布局
 */

process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = 'true';

const {
  app, BrowserWindow, ipcMain, globalShortcut, Tray, Menu, nativeImage,
  shell, dialog, screen, powerMonitor, desktopCapturer
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFile, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const INTEGRATION_TEST = process.argv.includes('--integration-test');
const TEST_STATE_ARG = process.argv.find((arg) => arg.startsWith('--test-state='));
if (INTEGRATION_TEST && !TEST_STATE_ARG) throw new Error('隔离回归必须指定 --test-state=<临时目录>');
const STATE_ROOT = INTEGRATION_TEST && TEST_STATE_ARG ? path.resolve(TEST_STATE_ARG.slice(13)) : ROOT;
if (INTEGRATION_TEST) {
  fs.mkdirSync(path.join(STATE_ROOT, 'electron-profile'), { recursive: true });
  app.setPath('userData', path.join(STATE_ROOT, 'electron-profile'));
}
const DATA_DIR = path.join(STATE_ROOT, 'data');
const BACKUPS_DIR = path.join(STATE_ROOT, 'backups');
const LOGS_DIR = path.join(STATE_ROOT, 'logs');
const TMP_DIR = path.join(DATA_DIR, 'tmp');
const ASSETS_DIR = path.join(ROOT, 'assets');
const APP_VERSION = require('./package.json').version;
const ICON_DUMP_EXE = path.join(__dirname, 'bin', 'IconDump.exe');
const DESKTOP_ICONS_EXE = path.join(__dirname, 'bin', INTEGRATION_TEST ? 'DesktopIcons-next.exe' : 'DesktopIcons.exe');
const DOCK_HTML = path.join(__dirname, 'renderer', 'dock.html');
const { dockBounds, mergeDockItems } = require('./lib/dock');
const ICON_CACHE_VERSION = 3;

const PS_EXE = path.join(process.env.SystemRoot || 'C:\\Windows',
  'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const PS_ICONS = path.join(__dirname, 'ps', 'desktop-icons.ps1');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const ICON_CACHE_FILE = path.join(DATA_DIR, 'icon-cache.json');
const TRAY_ICON_MAP_FILES = [path.join(DATA_DIR, 'tray-icons.json'), path.join(ROOT, 'tray-icons.json')];
const WALLPAPER_TXT = path.join(TMP_DIR, 'wallpaper.txt');

const FALLBACK_ICON = 'data:image/svg+xml;base64,' + Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
  '<rect width="32" height="32" rx="8" fill="#dff1ff"/>' +
  '<path d="M9 11h5l2 2h7v9a2 2 0 0 1-2 2H11a2 2 0 0 1-2-2z" fill="#5b9fd8"/></svg>'
).toString('base64');

const WINDOW_MAX_W = 1320;
const WINDOW_MAX_H = 900;
const BLUR_HIDE_DELAY = 160;

// Win 键式整屏浮层：铺满工作区 + 背景压暗，点面板外即收起
const PANEL_OVERLAY_CSS = `
  body::before {
    content: '';
    position: fixed;
    inset: 0;
    z-index: 0;
    background:
      radial-gradient(120% 85% at 50% 38%, rgba(9, 28, 52, 0.14) 0%, rgba(8, 22, 42, 0.30) 58%, rgba(6, 15, 28, 0.46) 100%),
      linear-gradient(180deg, rgba(8, 22, 42, 0.10), rgba(6, 15, 28, 0.30));
    pointer-events: none;
  }
  .stage { z-index: 1; }
`;

const OUTSIDE_CLICK_JS = `
(() => {
  if (window.__vaultOutsideClick) return;
  window.__vaultOutsideClick = true;
  const dismiss = (event) => {
    const target = event.target;
    if (!target || !target.closest) return;
    if (target.closest('#panel, #modalLayer, #menuLayer, #toastLayer, .fatal')) return;
    if (window.vault && typeof window.vault.hidePanel === 'function') window.vault.hidePanel();
  };
  document.addEventListener('mousedown', dismiss, true);
})();
`;

// 开发辅助：--screenshot=<png> 截图后退出；--mock 加载 mock 数据；--safe 不隐藏桌面图标
const SCREENSHOT_ARG = process.argv.find((arg) => arg.startsWith('--screenshot='));
const MOCK_MODE = process.argv.includes('--mock');
const SAFE_MODE = INTEGRATION_TEST || process.argv.includes('--safe');
const TEST_ICONS = process.argv.includes('--test-icons');

// ---------------------------------------------------------------- 基础工具

for (const dir of [DATA_DIR, BACKUPS_DIR, LOGS_DIR, TMP_DIR]) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) { /* ignore */ }
}

function logLine(line) {
  try { fs.appendFileSync(path.join(LOGS_DIR, 'main.log'), line + '\n'); } catch (_) { /* ignore */ }
}

function log(...args) {
  const text = args.map((a) => {
    if (typeof a === 'string') return a;
    if (a && a.stack) return a.stack;
    try { return JSON.stringify(a); } catch (_) { return String(a); }
  }).join(' ');
  logLine(`[${new Date().toISOString()}] ${text}`);
}

function rotateLog() {
  const file = path.join(LOGS_DIR, 'main.log');
  try {
    const st = fs.statSync(file);
    if (st.size > 2 * 1024 * 1024) fs.renameSync(file, path.join(LOGS_DIR, `main-${Date.now()}.log`));
  } catch (_) { /* ignore */ }
}

function atomicWriteJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(channel, payload); } catch (_) { /* ignore */ }
  }
}

// ---------------------------------------------------------------- 核心模块

let libError = null;
let scanner = null;
let settingsMod = null;
let backup = null;
let theme = null;
try {
  scanner = require('./lib/scanner');
  settingsMod = require('./lib/settings');
  backup = require('./lib/backup');
  theme = require('./lib/theme');
} catch (err) {
  libError = err;
}

// ---------------------------------------------------------------- 状态

let win = null;
let tray = null;
let settings = null;
let wallpaperInfo = null;

let lastScan = null;
let lastScanAt = 0;
let scanInFlight = null;

let iconsHidden = false;
let taskbarHidden = false;
let hotkeyOk = false;
let currentHotkey = '';
let modalOpen = false;
let nativeDialogOpen = false;
let quitting = false;
let blurTimer = null;
let dockWin = null;
let dockVisible = false;
let dockLiveDisplayId = null;
// 托盘列表要唤起一次系统弹层（约 2.7 秒），短期内复用结果，避免每次打开面板都等
let trayListCache = { at: 0, items: [] };
// 自绘托盘面板读取列表时要短暂唤起系统托盘弹层，弹层会抢走焦点。
// 这段时间里不要因为丢焦/光标判断把 Dock 收起来，否则面板一闪就没。
let dockBusy = false;
// 渲染层是否已经知道 Dock 可见。窗口可见但页面停在 hidden 时（hide/show 交叠、
// 或 hideDock 先发了 false 又没真正隐藏），必须单独补发一次可见事件。
let dockVisibilitySent = false;
let dockItems = [];
let taskWindows = [];
let taskPollBusy = false;
let taskPollTimer = null;
let dockLayoutKey = '';
let dockAnchorQueue = Promise.resolve();
let dockContentKey = '';
let dockInteractive = false;
let lastTaskbarCheckAt = 0;
let taskbarChangeQueue = Promise.resolve();
let dockHitRegions = [];
const dockExeCache = new Map();
const dockIconCache = new Map();
let dockPreviewCache = { at: 0, images: new Map() };

async function windowPreviews(windows) {
  if (!windows.length) return windows;
  try {
    if (Date.now() - dockPreviewCache.at > 2500) {
      const sources = await desktopCapturer.getSources({ types: ['window'], thumbnailSize: { width: 220, height: 130 }, fetchWindowIcons: false });
      dockPreviewCache = { at: Date.now(), images: new Map(sources.map((source) => [source.id.split(':')[1], source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL()])) };
    }
    return windows.map((w) => ({ ...w, preview: dockPreviewCache.images.get(String(w.h)) || '' }));
  } catch (_) { return windows; }
}
let dockPollTimer = null;
let dockHideTimer = null;
let dockHoverTimer = null;
let dockPopoverOpen = false;
let popoverAwaySince = 0;
let dockMenuOpen = false;
let dockBlurArmed = false;
let dockBlurBound = false;
let trayFlyoutRect = null;
let trayFlyoutOpen = false;
let trayStateTimer = null;
let blurGuardUntil = 0;
let hasShownOnce = false;

let autoSnapTimer = null;
let lastAutoSnapAt = 0;

let iconCache = {};
let iconSaveTimer = null;

// ---------------------------------------------------------------- 图标缓存

function loadIconCache() {
  try {
    const raw = JSON.parse(fs.readFileSync(ICON_CACHE_FILE, 'utf8'));
    if (raw && raw.version === ICON_CACHE_VERSION && raw.icons && typeof raw.icons === 'object') {
      iconCache = raw.icons;
    }
  } catch (_) { /* 无缓存正常 */ }
  log(`icon cache loaded: ${Object.keys(iconCache).length}`);
}

function saveIconCache() {
  try {
    atomicWriteJson(ICON_CACHE_FILE, { version: ICON_CACHE_VERSION, savedAt: Date.now(), icons: iconCache });
  } catch (err) { log('icon cache save failed', err); }
}

function scheduleIconCacheSave() {
  clearTimeout(iconSaveTimer);
  iconSaveTimer = setTimeout(saveIconCache, 1200);
}

function pruneIconCache(items) {
  const keep = new Set(items.map((it) => `${it.path}|${it.mtime}`));
  let removed = 0;
  for (const key of Object.keys(iconCache)) {
    if (!keep.has(key)) { delete iconCache[key]; removed += 1; }
  }
  if (removed) log(`icon cache pruned: ${removed}`);
}

// 真正决定显示哪个图标的路径：
//  .lnk -> 快捷方式的目标（Chrome/QQ 等真实图标）；.url -> IconFile；其余 -> 自身
function iconSourceFor(item) {
  if (item.kind === 'shortcut') {
    if (item.ext === '.lnk') {
      try {
        const link = shell.readShortcutLink(item.path);
        if (link) {
          if (link.target) item.target = link.target;
          if (link.icon && fs.existsSync(link.icon)) return link.icon;
          if (link.target && fs.existsSync(link.target)) return link.target;
        }
      } catch (_) { /* 损坏的快捷方式 */ }
    } else if (item.ext === '.url') {
      try {
        const text = fs.readFileSync(item.path, 'utf8');
        const match = /^\s*IconFile\s*=\s*(.+)$/im.exec(text);
        if (match) {
          const iconPath = match[1].trim().replace(/^"|"$/g, '');
          if (iconPath && fs.existsSync(iconPath)) return iconPath;
        }
      } catch (_) { /* ignore */ }
    }
  }
  return item.path;
}

// 批量调用 IconDump.exe（IShellItemImageFactory），一次拿回全部真实图标
function extractIconsBatch(sources) {
  return new Promise((resolve) => {
    if (!sources.length || !fs.existsSync(ICON_DUMP_EXE)) return resolve(new Map());
    const listFile = path.join(TMP_DIR, `icon-paths-${process.pid}.txt`);
    const outFile = path.join(TMP_DIR, `icon-map-${process.pid}.json`);
    try {
      fs.writeFileSync(listFile, sources.join('\r\n'), 'utf8');
    } catch (err) {
      log('icon list write failed', err.message);
      return resolve(new Map());
    }
    execFile(ICON_DUMP_EXE, [listFile, outFile, '64'],
      { windowsHide: true, timeout: 45000 },
      (err) => {
        const map = new Map();
        if (err) {
          log('IconDump failed', err.message);
        } else {
          try {
            const raw = JSON.parse(fs.readFileSync(outFile, 'utf8'));
            for (const [source, base64] of Object.entries(raw)) {
              if (typeof base64 === 'string' && base64) {
                map.set(source.toLowerCase(), `data:image/png;base64,${base64}`);
              }
            }
          } catch (parseErr) {
            log('IconDump parse failed', parseErr.message);
          }
        }
        try { fs.unlinkSync(listFile); } catch (_) { /* ignore */ }
        try { fs.unlinkSync(outFile); } catch (_) { /* ignore */ }
        resolve(map);
      });
  });
}

async function enrichIcons(items, onProgress) {
  const missing = items.filter((it) => !iconCache[`${it.path}|${it.mtime}`]);
  const total = missing.length;
  let done = 0;

  if (total > 0) {
    const sourceByPath = new Map();
    const sources = new Set();
    for (const item of missing) {
      const source = iconSourceFor(item);
      sourceByPath.set(item.path, source);
      sources.add(source);
    }

    const iconMap = await extractIconsBatch([...sources]);
    log(`icon batch: ${sources.size} sources, ${iconMap.size} extracted, ${total} items`);

    for (const item of missing) {
      const source = sourceByPath.get(item.path) || item.path;
      let icon = iconMap.get(String(source).toLowerCase()) || '';
      if (!icon) {
        // 兜底：个别条目（损坏快捷方式等）退回 Electron 自带提取
        try {
          const img = await app.getFileIcon(item.path, { size: 'large' });
          if (img && !img.isEmpty()) icon = img.toDataURL();
        } catch (_) { /* ignore */ }
      }
      if (!icon) icon = FALLBACK_ICON;
      iconCache[`${item.path}|${item.mtime}`] = icon;
      done += 1;
      if (onProgress && (done % 8 === 0 || done === total)) onProgress(done, total);
    }
  }

  for (const item of items) {
    if (!item.icon) item.icon = iconCache[`${item.path}|${item.mtime}`] || FALLBACK_ICON;
  }
}

// ---------------------------------------------------------------- 壁纸 / 主题

function readWallpaperPath() {
  const safeTxt = WALLPAPER_TXT.replace(/'/g, "''");
  const cmd = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    "$p=(Get-ItemProperty -Path 'HKCU:\\Control Panel\\Desktop' -Name Wallpaper -ErrorAction SilentlyContinue).Wallpaper;",
    `if ($p) { Set-Content -LiteralPath '${safeTxt}' -Value $p -Encoding UTF8 }`
  ].join(' ');
  try {
    execFileSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { timeout: 12000, windowsHide: true, stdio: 'ignore' });
  } catch (err) {
    log('wallpaper registry query failed', err.message);
  }
  try {
    const text = fs.readFileSync(WALLPAPER_TXT, 'utf8').replace(/^\uFEFF/, '').trim();
    return text || null;
  } catch (_) {
    return null;
  }
}

function bgraToRgba(buf) {
  const out = Buffer.from(buf);
  for (let i = 0; i + 3 < out.length; i += 4) {
    const b = out[i];
    out[i] = out[i + 2];
    out[i + 2] = b;
  }
  return out;
}

function loadWallpaperInfo() {
  const wp = readWallpaperPath();
  if (!wp || !fs.existsSync(wp)) {
    log('wallpaper not found:', wp);
    return null;
  }
  let buf;
  try { buf = fs.readFileSync(wp); } catch (err) { log('wallpaper read failed', err); return null; }

  const ext = path.extname(wp).toLowerCase();
  const mime = ext === '.png' ? 'image/png'
    : ext === '.webp' ? 'image/webp'
      : ext === '.bmp' ? 'image/bmp'
        : 'image/jpeg';

  let palette = null;
  try {
    const img = nativeImage.createFromPath(wp);
    if (!img.isEmpty()) {
      const small = img.resize({ width: 64, quality: 'good' });
      const size = small.getSize();
      let bitmap = small.toBitmap();
      if (process.platform === 'win32') bitmap = bgraToRgba(bitmap);
      palette = theme.paletteFromRgba(bitmap, size.width, size.height);
    }
  } catch (err) {
    log('palette failed', err.message);
  }

  return {
    path: wp,
    dataUrl: `data:${mime};base64,` + buf.toString('base64'),
    palette: palette || theme.paletteFallback(),
    width: null,
    height: null
  };
}

// ---------------------------------------------------------------- 扫描

function desktopRoots() {
  const roots = [];
  try {
    const desktop = app.getPath('desktop');
    if (desktop && fs.existsSync(desktop)) roots.push({ path: desktop, root: 'desktop' });
  } catch (err) { log('getPath desktop failed', err); }
  const pub = path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop');
  if (fs.existsSync(pub)) roots.push({ path: pub, root: 'public' });
  return roots;
}

function currentCtx() {
  return {
    backupsDir: BACKUPS_DIR,
    dataDir: DATA_DIR,
    settingsFile: SETTINGS_FILE,
    desktopDirs: desktopRoots().map((r) => r.path),
    appVersion: APP_VERSION,
    exportDesktopLayout,
    importDesktopLayout
  };
}

async function doScan(force) {
  if (!force && lastScan && Date.now() - lastScanAt < 2000) return lastScan;
  if (scanInFlight) return scanInFlight;

  scanInFlight = (async () => {
    const result = scanner.scan(desktopRoots(), {
      showHidden: !!settings.showHidden,
      hiddenPaths: settings.hidden || [],
      favorites: settings.favorites || [],
      recent: settings.lastOpened || {},
      recentLimit: settings.recentLimit || 12,
      sortMode: settings.sortMode || 'name'
    });
    await enrichIcons(result.items, (done, total) => send('vault:scan-progress', { done, total, phase: 'icons' }));
    pruneIconCache(result.items);
    scheduleIconCacheSave();
    lastScan = result;
    lastScanAt = Date.now();
    log(`scan done: ${result.items.length} items, ${result.errors.length} errors, icons=${Object.keys(iconCache).length}`);
    refreshDock();
    return result;
  })();

  try {
    return await scanInFlight;
  } finally {
    scanInFlight = null;
  }
}

// ---------------------------------------------------------------- 桌面图标显隐

function runIconsPs(mode) {
  return new Promise((resolve) => {
    execFile(PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_ICONS, mode],
      { windowsHide: true, timeout: 25000 },
      (err, stdout) => {
        const out = String(stdout || '').trim();
        if (err) return resolve({ ok: false, error: err.message, out });
        return resolve({ ok: true, out });
      });
  });
}

async function applyIconsHidden(hidden, retries = 2) {
  let result = await runIconsPs(hidden ? 'hide' : 'show');
  let attempt = 0;
  while (result.ok && result.out === 'NOTFOUND' && attempt < retries) {
    attempt += 1;
    await new Promise((r) => setTimeout(r, 1200));
    result = await runIconsPs(hidden ? 'hide' : 'show');
  }
  if (!result.ok) {
    log('desktop icons toggle failed', result.error);
    return { ok: false, hidden: iconsHidden, error: result.error || '执行失败' };
  }
  if (result.out === 'NOTFOUND') {
    return { ok: false, hidden: iconsHidden, error: '找不到桌面图标窗口（资源管理器可能未就绪）' };
  }
  if (result.out === 'FAILED') {
    log('desktop icons toggle denied (integrity)');
    return {
      ok: false,
      hidden: iconsHidden,
      error: '系统拒绝修改桌面图标（应用权限过低）。请运行文件夹里的「修复启动权限.cmd」后重试。'
    };
  }
  iconsHidden = result.out === 'HIDDEN';
  log(`desktop icons -> ${result.out}`);
  send('vault:icons-changed', iconsHidden);
  updateTrayMenu();
  return { ok: true, hidden: iconsHidden };
}

// ---------------------------------------------------------------- 桌面图标布局（回档用）

function exportDesktopLayout() {
  const file = path.join(TMP_DIR, `desktop-bags-${Date.now()}.reg`);
  try {
    execFileSync('reg', ['export', 'HKCU\\Software\\Microsoft\\Windows\\Shell\\Bags\\1\\Desktop', file, '/y'],
      { windowsHide: true, timeout: 20000, stdio: 'ignore' });
    if (!fs.existsSync(file)) return { ok: false, error: 'reg export 未生成文件' };
    return { ok: true, file };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function importDesktopLayout(file) {
  try {
    execFileSync('reg', ['import', file], { windowsHide: true, timeout: 25000, stdio: 'ignore' });
    try { execFileSync('ie4uinit.exe', ['-show'], { windowsHide: true, timeout: 10000, stdio: 'ignore' }); } catch (_) { /* ignore */ }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// ---------------------------------------------------------------- 窗口

function panelSize() {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  // 铺满整块屏幕（含任务栏区域）：面板打开时任务栏会被隐藏，避免底部露黑
  return display.bounds;
}

// 原生小工具：任务栏显隐（比每次起 PowerShell 快得多）
function runDesktopIconsExe(mode, args, timeoutMs) {
  return new Promise((resolve) => {
    if (!fs.existsSync(DESKTOP_ICONS_EXE)) {
      return resolve({ ok: false, error: '缺少 DesktopIcons.exe' });
    }
    const argv = [mode].concat(Array.isArray(args) ? args : []);
    execFile(DESKTOP_ICONS_EXE, argv, { windowsHide: true, timeout: timeoutMs || 15000 }, (err, stdout) => {
      const out = String(stdout || '').trim();
      if (err) return resolve({ ok: false, error: err.message, out });
      resolve({ ok: true, out });
    });
  });
}

function setTaskbarHidden(hidden, force) {
  taskbarChangeQueue = taskbarChangeQueue.then(() => applyTaskbarHidden(hidden, force))
    .catch((error) => ({ ok: false, hidden: taskbarHidden, error: error.message }));
  return taskbarChangeQueue;
}

async function applyTaskbarHidden(hidden, force) {
  if (quitting) return { ok: false, hidden: taskbarHidden };
  if (!force && taskbarHidden === !!hidden) return { ok: true, hidden: taskbarHidden };
  const result = await runDesktopIconsExe(hidden ? 'taskbar-hide' : 'taskbar-show');
  if (!result.ok || result.out === 'FAILED' || result.out === 'NOTFOUND') {
    log('taskbar toggle failed', result.error || result.out);
    return { ok: false, hidden: taskbarHidden, error: result.error || result.out };
  }
  taskbarHidden = result.out === 'HIDDEN';
  dockLayoutKey = '';
  positionDock();
  log(`taskbar -> ${result.out}`);
  updateTrayMenu();
  return { ok: true, hidden: taskbarHidden };
}

// ---------------------------------------------------------------- Dock（替代任务栏）

const DOCK_HEIGHT = 460;

function dockDisplay() {
  const displays = screen.getAllDisplays();
  if (displays.length > 1 && settings.dockFollowCursor) {
    // 多显示器：Dock 跟着鼠标走，滑到哪块屏幕底边就在哪块屏幕呼出。
    // 弹层/菜单操作期间固定住，避免鼠标刚移开 Dock 就被搬走。
    if (dockLiveDisplayId != null) {
      const live = displays.find((d) => String(d.id) === String(dockLiveDisplayId));
      if (live && dockVisible && (dockPopoverOpen || dockMenuOpen)) return live;
    }
    const near = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    if (near) {
      dockLiveDisplayId = String(near.id);
      return near;
    }
  }
  const picked = displays.find((d) => String(d.id) === settings.dockDisplay);
  return picked || screen.getPrimaryDisplay();
}

function positionDock() {
  if (!dockWin || dockWin.isDestroyed()) return;
  const bounds = dockBounds(dockDisplay(), dockItems.length, settings.dockIconSize, taskbarHidden);
  const key = JSON.stringify(bounds);
  if (key === dockLayoutKey) return;
  dockLayoutKey = key;
  dockWin.setBounds(bounds, false);
  // Windows may constrain a toolbar to the taskbar work area; correct once using
  // physical coordinates. Never read a previous window position as the next base.
  const rect = screen.dipToScreenRect(dockWin, bounds);
  const handle = dockWin.getNativeWindowHandle().readBigUInt64LE().toString();
  dockAnchorQueue = dockAnchorQueue.then(async () => {
    if (quitting || key !== dockLayoutKey || !dockWin || dockWin.isDestroyed()) return;
    const r = await runDesktopIconsExe('anchor-dock', [handle, String(rect.x), String(rect.y), String(rect.width), String(rect.height)], 2500);
    if (!r.ok || r.out !== 'OK') log('dock anchor failed', r.error || r.out);
  }).catch((error) => log('dock anchor failed', error.message));
}

async function pollTaskWindows() {
  if (taskPollBusy || quitting) return;
  taskPollBusy = true;
  try {
    const result = await runDesktopIconsExe('task-windows', [], 4000);
    if (!result.ok) return;
    const list = JSON.parse(result.out);
    if (!Array.isArray(list)) return;
    taskWindows = list;
    if (!SAFE_MODE && settings.dockReplaceTaskbar && !trayFlyoutOpen && Date.now() - lastTaskbarCheckAt > 10000) {
      lastTaskbarCheckAt = Date.now();
      const taskbar = await runDesktopIconsExe('taskbar-query', [], 2000);
      if (taskbar.ok && taskbar.out === 'SHOWN') await setTaskbarHidden(true, true);
      else if (taskbar.ok && taskbar.out === 'HIDDEN') {
        const areaResult = await runDesktopIconsExe('workarea-query', [], 2000);
        try {
          const area = JSON.parse(areaResult.out);
          if (!area.autoHide || area.left !== 0 || area.top !== 0 || area.right !== area.width || area.bottom !== area.height)
            await setTaskbarHidden(true, true);
        } catch (_) { /* helper unavailable during an update */ }
      }
    }
    const sources = [...new Set([...list.map((w) => w.exe), ...settings.dockPins])].filter((exe) => !dockIconCache.has(exe));
    for (const exe of sources) {
      try { dockIconCache.set(exe, (await app.getFileIcon(exe, { size: 'large' })).toDataURL()); }
      catch (_) { dockIconCache.set(exe, FALLBACK_ICON); }
    }
    refreshDock();
  } catch (error) { log('task window scan failed', error.message); }
  finally { taskPollBusy = false; }
}

function createDockWindow() {
  if (dockWin && !dockWin.isDestroyed()) return;
  const area = dockDisplay().bounds;
  const width = Math.min(1000, area.width - 40);
  dockWin = new BrowserWindow({
    width,
    height: DOCK_HEIGHT,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + area.height - DOCK_HEIGHT,
    show: false,
    frame: false,
    type: 'toolbar',
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: false,
    title: '桌面仓库 Dock',
    webPreferences: {
      preload: path.join(__dirname, 'preload-dock.js'),
      additionalArguments: INTEGRATION_TEST ? ['--vault-integration-test'] : [],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: true
    }
  });
  dockWin.setAlwaysOnTop(true, 'screen-saver');
  dockWin.setIgnoreMouseEvents(true, { forward: true });
  dockWin.loadFile(DOCK_HTML);
  dockWin.webContents.on('did-finish-load', () => {
    if (!dockWin || dockWin.isDestroyed()) return;
    dockWin.webContents.send('dock:items-changed', dockItems);
    dockWin.webContents.send('dock:settings', settings);
    positionDock();
    if (win && !win.isDestroyed() && win.isVisible()) showDock();
  });
  dockWin.on('closed', () => { dockWin = null; dockVisible = false; });
}

function computeDockItems() {
  const catalog = (lastScan && lastScan.items) || [];
  if (!settings.dockPinsInitialized && lastScan) {
    const candidates = [...settings.favorites, ...Object.keys(settings.lastOpened).sort((a, b) => settings.lastOpened[b] - settings.lastOpened[a]),
      ...catalog.filter((i) => i.kind === 'shortcut').map((i) => i.path)];
    settings = settingsMod.saveSettings(DATA_DIR, { ...settings, dockPinsInitialized: true,
      dockPins: [...new Set(candidates)].filter((p) => fs.existsSync(p)).slice(0, 8) });
    send('vault:settings-changed', settings);
  }
  return mergeDockItems(settings.dockPins, catalog, taskWindows, (p) => {
    if (!dockExeCache.has(p)) dockExeCache.set(p, resolveAppExe(p));
    return dockExeCache.get(p);
  }, dockItems).map((item) => ({ ...item, icon: item.icon || dockIconCache.get(item.path) || dockIconCache.get(item.exe) || FALLBACK_ICON }));
}

function refreshDock() {
  if (!dockWin || dockWin.isDestroyed()) return;
  dockItems = computeDockItems();
  positionDock();
  const key = JSON.stringify(dockItems);
  if (key !== dockContentKey) {
    dockContentKey = key;
    dockWin.webContents.send('dock:items-changed', dockItems);
  }
}

function showDock() {
  if (!dockWin || dockWin.isDestroyed()) return;
  // 页面还没加载完先不显示，did-finish-load / watcher 会再调
  if (dockWin.webContents.isLoading()) return;
  clearTimeout(dockHideTimer);
  clearTimeout(dockHoverTimer);
  dockHideTimer = null;
  dockHoverTimer = null;
  if (dockWin.isVisible()) {
    dockVisible = true;
    if (dockTall && !dockPopoverOpen) resizeDockForPopover(false);
    try { dockWin.moveTop(); } catch (_) { /* ignore */ }
    if (!dockVisibilitySent) {
      dockVisibilitySent = true;
      dockWin.webContents.send('dock:visibility', true);
    }
    return;
  }
  // 窗口可能被系统/上个流程隐藏但状态残留，这里自愈
  dockVisible = false;
  positionDock();
  dockWin.showInactive();
  try { dockWin.moveTop(); } catch (_) { /* ignore */ }
  dockLayoutKey = '';
  positionDock();
  dockVisible = true;
  dockVisibilitySent = true;
  dockWin.webContents.send('dock:visibility', true);
  // 用户滑到底部就是要点 Dock：立刻接收鼠标，别等页面 mousemove 回传造成“第一下点不到”。
  if (!dockInteractive) {
    dockInteractive = true;
    try { dockWin.setIgnoreMouseEvents(false, { forward: true }); } catch (_) { /* ignore */ }
  }
}

let dockTall = false;

function resizeDockForPopover(open) {
  // Popovers use the same transparent surface. Resizing here caused vertical jumps.
  positionDock();
  // 系统控制面板内容变多（9 个快捷块 + 媒体 + 亮度 + 音量 + 底栏），460px 画布装不下。
  // 弹层打开时把画布往上加高，窗口底边保持不动，Dock 条位置不变；关闭后恢复。
  const want = !!open && dockVisible;
  if (!dockWin || dockWin.isDestroyed() || want === dockTall) return;
  try {
    const b = dockWin.getBounds();
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const height = want ? Math.min(720, Math.max(DOCK_HEIGHT, area.height - 24)) : DOCK_HEIGHT;
    dockTall = want;
    dockWin.setBounds({ x: b.x, y: b.y + b.height - height, width: b.width, height }, false);
  } catch (error) {
    log('resize dock for popover failed', error.message);
  }
}

function startTrayStateWatch() {
  clearInterval(trayStateTimer);
  trayStateTimer = setInterval(async () => {
    if (!trayFlyoutOpen) {
      clearInterval(trayStateTimer);
      trayStateTimer = null;
      return;
    }
    const res = await runDesktopIconsExe('tray-state');
    if (!res.ok || !String(res.out || '').startsWith('VISIBLE')) {
      trayFlyoutOpen = false;
      trayFlyoutRect = null;
      clearInterval(trayStateTimer);
      trayStateTimer = null;
    }
  }, 500);
}

function hideDock() {
  if (!dockWin || dockWin.isDestroyed() || !dockVisible) return;
  if (settings && !settings.dockAutoHide && !quitting) return;
  dockVisible = false;
  dockPopoverOpen = false;
  dockInteractive = false;
  dockBusy = false;
  if (dockKeyboardMode) {
    dockKeyboardMode = false;
    try { dockWin.webContents.send('dock:keyboard-mode', false); } catch (_) { /* ignore */ }
  }
  dockWin.setIgnoreMouseEvents(true, { forward: true });
  dockWin.setFocusable(false);
  dockVisibilitySent = false;
  trayFlyoutOpen = false;
  trayFlyoutRect = null;
  if (trayStateTimer) { clearInterval(trayStateTimer); trayStateTimer = null; }
  resizeDockForPopover(false);
  clearTimeout(dockHoverTimer);
  dockHoverTimer = null;
  dockWin.webContents.send('dock:visibility', false);
  clearTimeout(dockHideTimer);
  dockHideTimer = setTimeout(() => {
    if (dockWin && !dockWin.isDestroyed() && !dockVisible) dockWin.hide();
  }, 240);
}

function startDockWatcher() {
  clearInterval(dockPollTimer);
  dockPollTimer = setInterval(() => {
    if (!dockWin || dockWin.isDestroyed()) return;
    const panelOpen = !!(win && !win.isDestroyed() && win.isVisible());
    const pt = screen.getCursorScreenPoint();
    // 触发判定按“光标所在显示器”的底边算，多显示器各屏都能呼出。
    const display = screen.getDisplayNearestPoint(pt) || dockDisplay();
    const area = display.bounds;
    const bottom = taskbarHidden ? area.y + area.height : display.workArea.y + display.workArea.height;
    const nearBottom = pt.x >= area.x && pt.x < area.x + area.width && pt.y >= bottom - 3 && pt.y < bottom;
    let insideDock = false;
    let dockBoundsNow = null;
    if (dockVisible) {
      try {
        const b = dockWin.getBounds();
        dockBoundsNow = b;
        insideDock = dockHitRegions.some((r) => pt.x >= b.x + r.x && pt.x < b.x + r.x + r.width && pt.y >= b.y + r.y && pt.y < b.y + r.y + r.height);
        // 渲染层上报有延迟：刚弹出时可能还没拿到命中区域，这时按“屏幕底边”
        // 兜底接管鼠标，否则第一下点击会穿到后面的窗口上。
        if (!insideDock && pt.x >= area.x && pt.x < area.x + area.width && pt.y >= bottom - 12) insideDock = true;
      } catch (_) { /* ignore */ }
    }
    // toolbar + focusable:false 的窗口收不到转发来的 mousemove，页面自己永远
    // 不会报告“鼠标进来了”。交互开关必须由这里根据渲染层上报的命中区域决定，
    // 否则窗口一直处于忽略鼠标状态，Dock 看着在、点哪儿都没反应。
    const shouldInteract = dockVisible && (insideDock || dockPopoverOpen || dockBusy || dockMenuOpen);
    if (shouldInteract !== dockInteractive) {
      dockInteractive = shouldInteract;
      dockWin.setIgnoreMouseEvents(!shouldInteract, { forward: true });
      log('dock interact ->', shouldInteract, 'pt', pt.x, pt.y, 'inside', insideDock, 'bounds', dockBoundsNow ? [dockBoundsNow.x, dockBoundsNow.y, dockBoundsNow.width, dockBoundsNow.height].join(',') : '-', 'regions', JSON.stringify(dockHitRegions));
    }
    let overTrayFlyout = false;
    if (trayFlyoutRect) {
      overTrayFlyout = pt.x >= trayFlyoutRect.x - 8 && pt.x <= trayFlyoutRect.x + trayFlyoutRect.w + 8 &&
        pt.y >= trayFlyoutRect.y - 8 && pt.y <= trayFlyoutRect.y + trayFlyoutRect.h + 8;
    }
    // 弹层关闭不能只靠渲染层的 mousemove：窗口忽略鼠标时收不到事件，鼠标移开后
    // 弹层会一直挂在屏幕上。这里按光标位置兜底，离开 Dock 区域 0.8 秒就关掉。
    if (dockPopoverOpen && dockVisible && !insideDock && !overTrayFlyout && !dockMenuOpen) {
      const now = Date.now();
      if (!popoverAwaySince) popoverAwaySince = now;
      else if (now - popoverAwaySince > 800) {
        popoverAwaySince = 0;
        dockPopoverOpen = false;
        dockInteractive = false;
        try { dockWin.setIgnoreMouseEvents(true, { forward: true }); } catch (_) { /* ignore */ }
        dockWin.webContents.send('dock:close-popover');
      }
    } else {
      popoverAwaySince = 0;
    }
    // 鼠标在 Dock 窗口内（含放大图标、窗口列表、功能按钮）、托盘弹层打开/其上或原生菜单打开时，不自动收起
    if (!settings.dockAutoHide || dockBusy || dockKeyboardMode || panelOpen || nearBottom || insideDock || overTrayFlyout || trayFlyoutOpen || dockPopoverOpen || dockMenuOpen) {
      clearTimeout(dockHoverTimer);
      dockHoverTimer = null;
      showDock();
      return;
    }
    if (dockVisible && !dockHoverTimer) {
      dockHoverTimer = setTimeout(() => {
        dockHoverTimer = null;
        hideDock();
      }, 320);
    }
  }, 150);
}

function createWindow() {
  const area = panelSize();
  const w = area.width;
  const h = area.height;
  win = new BrowserWindow({
    width: w,
    height: h,
    x: area.x,
    y: area.y,
    show: false,
    frame: false,
    type: 'toolbar', // WS_EX_TOOLWINDOW：不出现在任务栏 / Alt+Tab，像系统浮层而不是 App 窗口
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    title: '桌面仓库',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: true,
      devTools: true
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenuBarVisibility(false);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  win.loadFile(path.join(__dirname, 'renderer', 'index.html'),
    MOCK_MODE ? { query: { mock: '1' } } : undefined);

  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('render-process-gone', (_e, details) => log('renderer gone', details));
  win.webContents.on('did-fail-load', (_e, code, desc) => log('did-fail-load', code, desc));
  win.webContents.on('did-finish-load', () => {
    win.webContents.insertCSS(PANEL_OVERLAY_CSS).catch(() => {});
    win.webContents.executeJavaScript(OUTSIDE_CLICK_JS).catch(() => {});
  });

  win.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      hidePanel();
    }
  });

  win.on('blur', () => {
    if (modalOpen || nativeDialogOpen || quitting) return;
    if (Date.now() < blurGuardUntil) return;
    // 终端/后台程序抢焦点时，鼠标通常还停在面板上：这种情况不要收起。
    // 只有鼠标已经在面板外（任务栏、其他显示器等）才理解为"用户点走了"。
    let cursorInside = false;
    try {
      const pt = screen.getCursorScreenPoint();
      const bounds = win.getBounds();
      cursorInside = pt.x >= bounds.x && pt.x < bounds.x + bounds.width &&
        pt.y >= bounds.y && pt.y < bounds.y + bounds.height;
    } catch (_) { /* 取不到就按老逻辑 */ }
    if (cursorInside) {
      log('blur ignored (cursor still over panel)');
      return;
    }
    clearTimeout(blurTimer);
    blurTimer = setTimeout(() => {
      if (!win || win.isDestroyed() || !win.isVisible()) return;
      if (modalOpen || nativeDialogOpen) return;
      hidePanel();
    }, BLUR_HIDE_DELAY);
  });

  win.on('hide', () => send('vault:hidden'));
  win.on('closed', () => { win = null; });
}

function positionWindow() {
  if (!win || win.isDestroyed()) return;
  try {
    const area = panelSize();
    win.setBounds({ x: area.x, y: area.y, width: area.width, height: area.height });
  } catch (err) { log('positionWindow failed', err); }
}

function showPanel() {
  if (!win || win.isDestroyed()) return;
  log('showPanel');
  blurGuardUntil = Date.now() + (hasShownOnce ? 500 : 3500);
  hasShownOnce = true;
  positionWindow();
  win.show();
  win.focus();
  win.moveTop();
  send('vault:show');
  // 呼出面板时 Dock 一起出现（用户按 Win/热键唤起时能看到底栏）
  showDock();
  if (settings && settings.hideDesktopIcons && !iconsHidden && !SAFE_MODE) {
    applyIconsHidden(true).catch(() => {});
  }
}

function hidePanel() {
  if (!win || win.isDestroyed()) return;
  log('hidePanel (hotkey/explicit)');
  clearTimeout(blurTimer);
  win.hide();
  hideDock();
}

function togglePanel() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible()) hidePanel();
  else showPanel();
}

// ---------------------------------------------------------------- 热键

const HOTKEY_FALLBACKS = ['Control+Alt+Space', 'Control+Shift+Space', 'Alt+Space', 'Control+Alt+D'];

function registerHotkey(accel) {
  if (INTEGRATION_TEST) { currentHotkey = accel; hotkeyOk = true; return { ok: true, hotkey: accel }; }
  const candidates = [...new Set([accel, ...HOTKEY_FALLBACKS].filter(Boolean))];
  if (currentHotkey) {
    try { globalShortcut.unregister(currentHotkey); } catch (_) { /* ignore */ }
    currentHotkey = '';
  }
  for (const candidate of candidates) {
    try {
      if (globalShortcut.register(candidate, togglePanel)) {
        currentHotkey = candidate;
        hotkeyOk = true;
        if (settings && settings.hotkey !== candidate) {
          settings = settingsMod.saveSettings(DATA_DIR, { ...settings, hotkey: candidate });
        }
        updateTrayMenu();
        log('hotkey registered:', candidate);
        return { ok: true, hotkey: candidate };
      }
    } catch (err) {
      log('hotkey attempt failed', candidate, err.message);
    }
  }
  hotkeyOk = false;
  log('all hotkeys failed');
  return { ok: false, error: '所有候选热键都被占用，请到设置里换一个' };
}

function hotkeyLabel() {
  return currentHotkey || (settings && settings.hotkey) || '';
}

// ---------------------------------------------------------------- Dock 键盘模式

const DOCK_KBD_ACCEL = 'Control+Alt+C';
let dockKeyboardAccel = DOCK_KBD_ACCEL;
let dockKeyboardMode = false;

function enterDockKeyboard() {
  if (!dockWin || dockWin.isDestroyed()) return;
  showDock();
  dockKeyboardMode = true;
  try {
    dockWin.setFocusable(true);
    dockWin.focus();
  } catch (error) { log('dock keyboard focus failed', error.message); }
  dockWin.webContents.send('dock:keyboard-mode', true);
  log('dock keyboard mode on');
}

function exitDockKeyboard() {
  dockKeyboardMode = false;
  if (!dockWin || dockWin.isDestroyed()) return;
  try { dockWin.webContents.send('dock:keyboard-mode', false); } catch (_) { /* ignore */ }
  try { dockWin.setFocusable(false); } catch (_) { /* ignore */ }
  try { dockWin.blur(); } catch (_) { /* ignore */ }
  dockInteractive = false;
  try { dockWin.setIgnoreMouseEvents(true, { forward: true }); } catch (_) { /* ignore */ }
}

function registerDockHotkey() {
  if (INTEGRATION_TEST) return;
  try {
    // Ctrl+Alt+K 为主；C 在本机常被截图/输入法工具占用，作为备选。
    const candidates = ['Control+Alt+K', 'Control+Alt+C', 'Control+Alt+J', 'Control+Alt+D'];
    for (const accel of candidates) {
      try { globalShortcut.unregister(accel); } catch (_) { /* ignore */ }
      const ok = globalShortcut.register(accel, () => {
        if (dockKeyboardMode) exitDockKeyboard();
        else enterDockKeyboard();
      });
      if (ok) {
        dockKeyboardAccel = accel;
        log('dock keyboard hotkey:', 'ok', accel);
        return;
      }
      log('dock keyboard hotkey busy:', accel);
    }
    log('dock keyboard hotkey: none available');
  } catch (error) {
    log('dock keyboard hotkey failed', error.message);
  }
}

// ---------------------------------------------------------------- 开机自启

function applyAutoLaunch(on) {
  if (INTEGRATION_TEST) return { ok: true, autoLaunch: !!on };
  try {
    app.setLoginItemSettings({
      openAtLogin: !!on,
      path: process.execPath,
      args: [app.getAppPath()]
    });
    return { ok: true, autoLaunch: app.getLoginItemSettings().openAtLogin };
  } catch (err) {
    log('setLoginItemSettings failed', err);
    return { ok: false, error: err.message };
  }
}

// ---------------------------------------------------------------- 托盘

function trayImage() {
  const file = path.join(ASSETS_DIR, 'tray.png');
  try {
    if (fs.existsSync(file)) {
      const img = nativeImage.createFromPath(file);
      if (!img.isEmpty()) return img.resize({ width: 16, height: 16 });
    }
  } catch (_) { /* ignore */ }
  return nativeImage.createFromPath(file);
}

function updateTrayMenu() {
  if (!tray) return;
  try {
    tray.setToolTip(`桌面仓库 · ${hotkeyLabel() || '热键未生效'}`);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '打开桌面仓库', click: () => showPanel() },
      { label: '回档中心…', click: () => { showPanel(); setTimeout(() => send('vault:open-view', 'rollback'), 420); } },
      { type: 'separator' },
      {
        label: '创建快照',
        click: () => {
          try {
            const snap = backup.createSnapshot(currentCtx(), {
              kind: 'manual',
              label: '托盘创建',
              settings,
              itemCount: lastScan ? lastScan.items.length : 0
            });
            send('vault:toast', `已创建快照 ${snap.id}`);
          } catch (err) {
            send('vault:toast', `快照失败：${err.message}`);
          }
          updateTrayMenu();
        }
      },
      {
        label: iconsHidden ? '恢复桌面图标' : '隐藏桌面图标',
        click: async () => { await applyIconsHidden(!iconsHidden); updateTrayMenu(); }
      },
      {
        label: taskbarHidden ? '显示 Windows 任务栏' : '隐藏 Windows 任务栏',
        click: async () => { await updateSettings({ dockReplaceTaskbar: !taskbarHidden }); }
      },
      { label: '打开备份目录', click: () => { shell.openPath(BACKUPS_DIR); } },
      { type: 'separator' },
      { label: '退出（恢复图标与任务栏）', click: () => app.quit() }
    ]));
  } catch (err) { log('updateTrayMenu failed', err); }
}

function createTray() {
  try {
    const img = trayImage();
    tray = new Tray(img);
    tray.on('click', () => showPanel());
    tray.on('double-click', () => showPanel());
    updateTrayMenu();
  } catch (err) {
    log('tray create failed', err);
  }
}

// ---------------------------------------------------------------- 首次运行：安全网

function ensureEmergencyScript() {
  const file = path.join(ROOT, '紧急恢复桌面图标.cmd');
  if (fs.existsSync(file)) return;
  const content = [
    '@echo off',
    'title Restore Desktop Vault environment',
    'echo Restoring desktop icons and taskbar...',
    'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0app\\ps\\desktop-icons.ps1" show',
    'powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0app\\ps\\desktop-icons.ps1" taskbar-show',
    'echo.',
    'echo If anything is still hidden: Task Manager (Ctrl+Shift+Esc) - restart "Windows Explorer".',
    'echo.',
    'pause'
  ].join('\r\n');
  try { fs.writeFileSync(file, content + '\r\n', 'utf8'); } catch (err) { log('emergency script failed', err); }
}

function ensureStartMenuShortcut() {
  const startMenu = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const lnk = path.join(startMenu, '桌面仓库.lnk');
  if (fs.existsSync(lnk)) return;
  const target = path.join(ROOT, '启动.vbs');
  if (!fs.existsSync(target)) return;
  const esc = (s) => s.replace(/'/g, "''");
  const ps = [
    "$s=(New-Object -ComObject WScript.Shell).CreateShortcut('" + esc(lnk) + "');",
    "$s.TargetPath='" + esc(target) + "';",
    "$s.WorkingDirectory='" + esc(ROOT) + "';",
    "$s.IconLocation='" + esc(path.join(process.execPath)) + ",0';",
    "$s.Description='桌面仓库 · 一键呼出桌面分栏';",
    '$s.Save()'
  ].join(' ');
  try {
    execFileSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
      { timeout: 20000, windowsHide: true, stdio: 'ignore' });
    log('start menu shortcut created');
  } catch (err) {
    log('start menu shortcut failed', err.message);
  }
}

// ---------------------------------------------------------------- 设置

function ensureSettingsDefaults() {
  let dirty = false;
  if (typeof settings.hideDesktopIcons !== 'boolean') { settings.hideDesktopIcons = true; dirty = true; }
  if (typeof settings.restoreIconsOnQuit !== 'boolean') { settings.restoreIconsOnQuit = true; dirty = true; }
  if (typeof settings.firstRunDone !== 'boolean') { settings.firstRunDone = false; dirty = true; }
  if (dirty) settings = settingsMod.saveSettings(DATA_DIR, settings);
}

function maybeAutoSnapshot() {
  const now = Date.now();
  if (now - lastAutoSnapAt < 180000) return;
  clearTimeout(autoSnapTimer);
  autoSnapTimer = setTimeout(() => {
    try {
      backup.createSnapshot(currentCtx(), {
        kind: 'auto',
        label: '设置变更自动快照',
        settings,
        itemCount: lastScan ? lastScan.items.length : 0
      });
      lastAutoSnapAt = Date.now();
      updateTrayMenu();
    } catch (err) { log('auto snapshot failed', err); }
  }, 2500);
}

function trimLastOpened() {
  const entries = Object.entries(settings.lastOpened || {});
  if (entries.length <= 300) return;
  entries.sort((a, b) => b[1] - a[1]);
  settings.lastOpened = Object.fromEntries(entries.slice(0, 300));
}

async function updateSettings(patch) {
  const prev = settings;
  let next = settingsMod.normalize(patch || {}, settings);
  next = settingsMod.saveSettings(DATA_DIR, next);
  settings = next;

  if (typeof patch.autoLaunch === 'boolean' && patch.autoLaunch !== prev.autoLaunch) {
    applyAutoLaunch(patch.autoLaunch);
  }
  if (typeof patch.hideDesktopIcons === 'boolean' && patch.hideDesktopIcons !== prev.hideDesktopIcons && patch.hideDesktopIcons !== iconsHidden) {
    await applyIconsHidden(patch.hideDesktopIcons);
  }
  if (settings.dockReplaceTaskbar !== prev.dockReplaceTaskbar && !SAFE_MODE) {
    const result = await setTaskbarHidden(settings.dockReplaceTaskbar, true);
    if (!result.ok) {
      settings = settingsMod.saveSettings(DATA_DIR, { ...settings, dockReplaceTaskbar: prev.dockReplaceTaskbar });
      send('vault:toast', '任务栏切换失败：' + result.error);
    }
  }
  send('vault:settings-changed', settings);
  if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:settings', settings);
  refreshDock();
  if (!settings.dockAutoHide) showDock();
  updateTrayMenu();
  maybeAutoSnapshot();
  return settings;
}

// ---------------------------------------------------------------- IPC

function handle(channel, fn) {
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return await fn(...args);
    } catch (err) {
      log(`IPC ${channel} failed`, err && err.stack ? err.stack : err);
      return { ok: false, error: (err && err.message) || String(err) };
    }
  });
}

async function openItemPath(itemPath) {
  const target = String(itemPath || '');
  if (!target) return { ok: false, error: '路径为空' };
  if (!fs.existsSync(target)) return { ok: false, error: '文件已不存在' };
  settings.lastOpened = settings.lastOpened || {};
  settings.lastOpened[target] = Date.now();
  trimLastOpened();
  settings = settingsMod.saveSettings(DATA_DIR, settings);
  // 先把面板收起来再做激活：面板隐藏时 Windows 会把焦点还给“上一个应用”（如 Edge），
  // 如果放在激活之后，刚激活的窗口会被挤到后台——魔戒这类“失焦就最小化”的应用
  // 看起来就像点了没反应。
  if (win && !win.isDestroyed() && win.isVisible()) {
    hidePanel();
    await new Promise((resolve) => setTimeout(resolve, 160));
  }
  // 应用快捷方式：如果该应用已经在运行，直接把现有窗口带到前台，而不是再开一个
  if (await tryActivateShortcut(target)) {
    log('item open activated:', target);
    refreshDock();
    if (settings.hideAfterLaunch) setTimeout(() => hidePanel(), 200);
    return { ok: true, activated: true };
  }
  const message = await shell.openPath(target);
  if (message) {
    log('item open failed:', target, message);
    return { ok: false, error: message };
  }
  log('item open launched:', target);
  refreshDock();
  if (settings.hideAfterLaunch) setTimeout(() => hidePanel(), 260);
  return { ok: true };
}

/** 把 Dock/面板条目解析成可执行文件：直接 .exe 或 .lnk 的目标 exe */
function resolveAppExe(itemPath) {
  const target = String(itemPath || '');
  if (!target) return '';
  if (/\.exe$/i.test(target)) return fs.existsSync(target) ? target : '';
  if (!/\.lnk$/i.test(target)) return '';
  try {
    const link = shell.readShortcutLink(target);
    const exe = link && link.target ? String(link.target) : '';
    if (exe && /\.exe$/i.test(exe) && fs.existsSync(exe)) return exe;
  } catch (_) { /* ignore */ }
  return '';
}

/**
 * 快捷方式指向 .exe 且该应用已在运行时，用 DesktopIcons.exe activate 激活现有窗口。
 * explorer.exe 不激活：它常带参数打开某个目录，激活会变成"只切窗口、不开目录"。
 */
async function tryActivateShortcut(itemPath) {
  const exe = resolveAppExe(itemPath);
  if (!exe) return false;
  if (/[\\/]explorer\.exe$/i.test(exe)) return false;
  // 已经“隐藏到托盘”的应用（有窗口但全部不可见）不能用外部 ShowWindow 拉出来：
  // QQ/微信会变成一张点不动的静态页面（键盘能进、鼠标点哪都不响应）。
  // 这种情况改点系统托盘里的图标，让应用自己恢复窗口。
  if (await restoreFromTrayIfHidden(itemPath, exe)) {
    log('restored app from tray:', exe);
    return true;
  }
  const result = await runDesktopIconsExe('activate', [exe]);
  if (result.ok && result.out === 'ACTIVATED') {
    log('activated existing app:', exe);
    return true;
  }
  log('existing app activation did not complete:', exe, result.error || result.out);
  return false;
}

/**
 * 激活后再守两秒：有的应用（如魔戒）被系统短暂夺焦后会把窗口自己缩回托盘，
 * 用户看到的是“点了一下又没了”。这里复查窗口状态，没顶住就再前置一次。
 */
/**
 * 判断一个窗口是不是“用户眼里的窗口”。
 * QQ/微信这类应用会常驻一些 48×56 之类的小助手窗口，它们可见但用户根本看不见；
 * 只要它们还活着，就不能算“应用已经打开”，否则会误判成无需恢复。
 */
function isUsableWindow(w) {
  if (!w || !w.t) return false;
  if (w.m) return true;
  const width = Number(w.w) || 0;
  const height = Number(w.h2) || 0;
  return !!w.v && width >= 80 && height >= 60;
}

function keepWindowUp(exe) {
  [700, 1600].forEach((delay) => {
    setTimeout(() => {
      (async () => {
        try {
          const res = await runDesktopIconsExe('windows', [exe], 1200);
          if (!res.ok || !res.out) return;
          const list = JSON.parse(res.out);
          const shown = Array.isArray(list) && list.some((w) => isUsableWindow(w) && w.v);
          if (!shown) await runDesktopIconsExe('activate', [exe], 2500);
        } catch (_) { /* ignore */ }
      })();
    }, delay);
  });
}

/** 应用有窗口但全部隐藏时，点托盘图标让应用自己把窗口恢复出来；成功返回 true */
async function restoreFromTrayIfHidden(itemPath, exe) {
  const listed = await runDesktopIconsExe('windows', [exe], 1500);
  if (!listed.ok || !listed.out) return false;
  let wins;
  try { wins = JSON.parse(listed.out); } catch (_) { return false; }
  if (!Array.isArray(wins) || !wins.length) return false;
  if (wins.some(isUsableWindow)) return false; // 还有用户看得见的窗口，走 activate
  const name = path.basename(itemPath, path.extname(itemPath)).trim();
  if (!name) return false;
  const res = await runDesktopIconsExe('tray-click', [name], 6000);
  const out = String((res && res.out) || '');
  if (!res || !res.ok || !/^(INVOKED|CLICKED)/.test(out)) {
    log('tray-click failed for', name, out || (res && res.error));
    return false;
  }
  // 点完托盘图标要确认窗口真的出来了：有些应用（如魔戒）左键点托盘只弹自己的菜单，
  // 不会恢复主窗口。若不校验就返回 true，用户看到的是“点了没反应”。
  for (let i = 0; i < 10; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const again = await runDesktopIconsExe('windows', [exe], 1200);
    if (!again.ok || !again.out) continue;
    let ws;
    try { ws = JSON.parse(again.out); } catch (_) { continue; }
    if (Array.isArray(ws) && ws.some((w) => w && (w.v || w.m))) return true;
  }
  log('tray-click did not restore window, falling back to activate:', name);
  return false;
}

function registerIpc() {
  if (INTEGRATION_TEST) handle('dock:test-state', () => ({ bounds: dockWin.getBounds(), display: dockDisplay(),
    nativeHandle: dockWin.getNativeWindowHandle().readBigUInt64LE().toString(), visible: dockVisible, interactive: dockInteractive }));
  handle('dock:settings', () => settings);
  handle('dock:displays', () => screen.getAllDisplays().map((d) => ({ id: String(d.id), label: d.label || `${d.bounds.width} × ${d.bounds.height}` })));
  ipcMain.on('dock:interactive', (_event, value) => {
    if (!dockWin || dockWin.isDestroyed()) return;
    // 只接受“进入交互”的即时请求；退出交互统一交给 watcher，避免鼠标移动事件
    // 在窗口忽略鼠标时根本收不到、状态却先被置回忽略导致点击丢失。
    const interactive = !!value && dockVisible;
    if (!interactive || dockInteractive) return;
    dockInteractive = true;
    dockWin.setIgnoreMouseEvents(false, { forward: true });
  });
  ipcMain.on('dock:regions', (_event, regions) => {
    if (!Array.isArray(regions)) return;
    const next = regions.filter((r) => r && ['x', 'y', 'width', 'height'].every((k) => Number.isFinite(r[k]))).slice(0, 8);
    if (next.length !== dockHitRegions.length) {
      log('dock regions:', next.length, next.map((r) => [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]).map((a) => a.join(',')).join(' | '));
    }
    dockHitRegions = next;
  });
  handle('dock:pin', async (itemPath, pinned) => {
    const item = dockItems.find((i) => i.path === itemPath);
    if (!item) return { ok: false, error: '应用已关闭，请刷新后重试' };
    const pins = settings.dockPins.filter((p) => p !== itemPath);
    if (pinned) pins.push(itemPath);
    await updateSettings({ dockPins: pins, dockPinsInitialized: true });
    return { ok: true };
  });
  handle('dock:reorder', async (from, to) => {
    const pins = settings.dockPins.slice();
    const a = pins.indexOf(from);
    if (a < 0 || !pins.includes(to)) return { ok: false };
    pins.splice(a, 1);
    pins.splice(pins.indexOf(to), 0, from);
    await updateSettings({ dockPins: pins });
    return { ok: true };
  });
  handle('dock:system-action', async (action) => {
    if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
    const result = await runDesktopIconsExe('system-action', [String(action)], 2500);
    return { ok: result.ok && result.out === 'OK', error: result.error };
  });
  handle('dock:items', () => dockItems);
  handle('dock:open', async (itemPath, newInstance) => {
    const item = dockItems.find((i) => i.path === itemPath);
    // 条目可能刚被任务栏快照清掉（应用隐藏到托盘后 Dock 里就不再有它），
    // 但用户点的路径依然有效——直接按普通条目打开，别报“条目已失效”。
    if (!item) {
      const fallback = String(itemPath || '');
      if (fallback && fs.existsSync(fallback)) return openItemPath(fallback);
      return { ok: false, error: '条目已失效' };
    }
    if (!newInstance) {
      const exe = item.exe || resolveAppExe(itemPath);
      let live = [];
      let liveRead = false;
      if (exe) {
        const result = await runDesktopIconsExe('windows', [exe], 2500);
        if (result.ok && result.out) {
          try {
            live = JSON.parse(result.out).filter(isUsableWindow);
            liveRead = true;
          } catch (_) { /* use the current taskbar snapshot */ }
        }
      }
      const targets = liveRead ? live : item.windows;
      log('dock open:', item.name, 'live', live.length, 'read', liveRead, 'targets', targets.length);
      if (targets.length > 1) {
        // Keep the Dock alive while its chooser is open, but dismiss the full-screen overlay.
        if (win && !win.isDestroyed() && win.isVisible()) win.hide();
        // 把窗口列表直接带回渲染层，弹层可以立刻显示，不必再跑一次 windows 探测。
        return { ok: true, chooseWindow: true, windows: targets };
      }
      if (targets.length) {
        const target = targets.find((w) => w.a) || targets[0];
        const result = await runDesktopIconsExe('toggle-window', [String(target.h)], 2500);
        log('dock toggle:', item.name, String(target.h), result.out || result.error || '');
        if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
        pollTaskWindows();
        return { ok: result.ok && /^(OK|MINIMIZED)$/.test(result.out), error: result.error || result.out };
      }
      return openItemPath(itemPath);
    }
    const error = await shell.openPath(itemPath);
    if (!error && settings.hideAfterLaunch) hidePanel();
    return error ? { ok: false, error } : { ok: true };
  });
  handle('dock:windows', async (itemPath, preview, fresh) => {
    const item = dockItems.find((i) => i.path === itemPath);
    if (!fresh && item) return preview ? windowPreviews(item.windows) : item.windows;
    const exe = (item && item.exe) || resolveAppExe(String(itemPath || ''));
    if (!exe) return [];
    const res = await runDesktopIconsExe('windows', [exe]);
    if (!res.ok || !res.out) {
      if (fresh) throw new Error('窗口状态读取失败');
      return [];
    }
    try {
      const list = JSON.parse(res.out);
      if (!Array.isArray(list)) return [];
      // 只列真实可见/最小化的窗口：隐藏窗口和 48×56 之类的小助手窗口都不算
      const shown = list.filter(isUsableWindow);
      return preview ? windowPreviews(shown) : shown;
    } catch (error) { if (fresh) throw error; return []; }
  });
  handle('dock:focus', async (hwnd) => {
    // A transparent, non-focusable Dock does not have Windows foreground
    // activation rights when the helper process calls SetForegroundWindow.
    // Acquire them only for an explicit window selection, then hand focus on.
    try {
      dockWin.setFocusable(true);
      dockWin.show();
      dockWin.focus();
      await new Promise((resolve) => setTimeout(resolve, 60));
    } catch (error) {
      log('dock focus preparation failed:', error && error.message);
    }
    const res = await runDesktopIconsExe('focus', [String(hwnd)], 2500);
    log('dock window focus result:', String(hwnd), res.out || res.error || '');
    if (res.ok && res.out === 'OK') {
      hideDock();
      if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
      // 收起 Dock 的那一刻前台会掉给置顶小窗（如 dsh-pet），等它藏完再抢回来一次
      setTimeout(() => {
        runDesktopIconsExe('focus', [String(hwnd)], 2500).then((again) => {
          if (!again.ok || again.out !== 'OK') log('dock refocus after hide failed:', String(hwnd), again.out || again.error || '');
        }).catch(() => { /* ignore */ });
      }, 380);
    } else {
      try { dockWin.setFocusable(false); } catch (_) { /* ignore */ }
    }
    return { ok: res.ok && res.out === 'OK', out: res.out };
  });
  handle('dock:close-window', async (hwnd) => {
    const result = await runDesktopIconsExe('close-window', [String(hwnd)]);
    setTimeout(pollTaskWindows, 350);
    const ok = result.ok && (result.out === 'OK' || result.out === 'NOWINDOW');
    return { ok, error: ok ? undefined : '未能关闭窗口，请检查应用是否有权限限制或未处理的对话框。' };
  });
  handle('dock:tray-popup', async () => {
    const res = await runDesktopIconsExe('tray-popup');
    const match = /^OK,(-?\d+),(-?\d+),(\d+),(\d+)$/.exec(String(res.out || '').trim());
    if (res.ok && match) {
      const rect = screen.screenToDipRect(dockWin, { x: Number(match[1]), y: Number(match[2]), width: Number(match[3]), height: Number(match[4]) });
      trayFlyoutRect = { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
      trayFlyoutOpen = true;
      startTrayStateWatch();
      return { ok: true, rect: trayFlyoutRect };
    }
    if (!SAFE_MODE && taskbarHidden) await updateSettings({ dockReplaceTaskbar: false });
    return { ok: false, out: res.out, error: '系统托盘未能呼出，已保留 Windows 任务栏入口；可从任务栏访问托盘图标。' };
  });
  handle('dock:tray-list', async (force) => {
    // 清单来自注册表和当前运行进程，默认不会唤起 Windows 原生弹层；
    // 缓存只负责避免重复扫描，面板打开时可以立即显示。
    if (!force && trayListCache.items.length && Date.now() - trayListCache.at < 30 * 60 * 1000) {
      return { ok: true, items: trayListCache.items, cached: true };
    }
    const res = await collectTrayItems();
    if (!res.ok) return res;
    trayListCache = { at: Date.now(), items: res.items };
    return res;
  });
  async function collectTrayItems() {
    const res = await runDesktopIconsExe('tray-list', [], 20000);
    const out = String(res.out || '').trim();
    if (!res.ok) return { ok: false, error: res.error || '调用托盘失败' };
    if (out === 'NO_FLYOUT' || !out.startsWith('[')) return { ok: false, error: '系统托盘弹层没有打开' };
    let list;
    try { list = JSON.parse(out); } catch (_) { return { ok: false, error: '托盘数据解析失败' }; }
    const seen = new Map();
    const items = [];
    // 注册表里混着大量“非托盘”的常驻进程（Explorer、nvcontainer、wpscloudsvr、
    // electron 宿主）以及同一 exe 的多条状态项；面板只保留用户真正认识的那一个。
    const NOISE_NAME = /^(electron|explorer|nvcontainer|nvdisplay|wpscloudsvr|textinputhost|searchhost|startmenuexperiencehost)/i;
    const NOISE_EXE = /^(explorer|nvcontainer|wpscloudsvr)\.exe$/i;
    const byExe = new Map();
    for (const entry of list) {
      const full = String((entry && entry.n) || '').trim();
      if (!full) continue;
      const exe = String((entry && entry.e) || '').trim();
      if (NOISE_NAME.test(full) || (exe && NOISE_EXE.test(path.basename(exe)))) continue;
      if (/没有正在运行/.test(full)) continue;
      const preLabel = String((entry && entry.l) || '').trim();
      let short = preLabel || full.split(/[\r\n]/)[0].split(/[:：·]/)[0].trim();
      if (short.length > 12) short = short.slice(0, 12);
      if (!short) short = '托盘';
      const key = exe ? exe.toLowerCase() : short.toLowerCase();
      const previous = byExe.get(key);
      // 同一 exe 有多条（火绒：U盘防护 + 安全软件），保留名字更完整的那个
      if (previous) {
        const helperName = /(U盘|防护|拦截)/;
        const shorter = short.length < previous.short.length;
        const sameLengthHelper = short.length === previous.short.length && helperName.test(short) && !helperName.test(previous.short);
        if (shorter || sameLengthHelper) continue;
        const index = items.indexOf(previous.item);
        if (index >= 0) items.splice(index, 1);
      }
      const count = (seen.get(short) || 0) + 1;
      seen.set(short, count);
      const label = count > 1 ? `${short} ${count}` : short;
      const mappedIcon = trayMappedIcon(entry, full, label);
      const item = { name: full, label, icon: mappedIcon || String((entry && entry.i) || ''), exe, x: entry.x, y: entry.y, w: entry.w, h: entry.h };
      items.push(item);
      byExe.set(key, { short, item });
    }
    return { ok: true, items };
  }

  let trayIconMapCache = { stamp: '', values: {} };
  function readTrayIconMap() {
    let source = null;
    let stamp = '';
    for (const file of TRAY_ICON_MAP_FILES) {
      try {
        const stat = fs.statSync(file);
        if (stat.isFile()) { source = file; stamp = `${file}:${stat.mtimeMs}:${stat.size}`; break; }
      } catch (_) { /* optional mapping file */ }
    }
    if (!source) return {};
    if (trayIconMapCache.stamp === stamp) return trayIconMapCache.values;
    try {
      const parsed = JSON.parse(fs.readFileSync(source, 'utf8'));
      const values = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      trayIconMapCache = { stamp, values };
      return values;
    } catch (error) {
      log('tray icon map ignored:', error.message);
      trayIconMapCache = { stamp, values: {} };
      return {};
    }
  }

  function trayMappedIcon(entry, name, label) {
    const map = readTrayIconMap();
    const exe = String((entry && entry.e) || '');
    const keys = [name, label, exe, exe && path.basename(exe), exe && path.basename(exe, path.extname(exe))]
      .filter(Boolean).map((key) => String(key).toLowerCase());
    let value;
    for (const key of keys) {
      if (Object.prototype.hasOwnProperty.call(map, key)) { value = map[key]; break; }
      const original = Object.keys(map).find((candidate) => String(candidate).toLowerCase() === key);
      if (original) { value = map[original]; break; }
    }
    if (!value) return '';
    const candidate = String(value);
    if (candidate.startsWith('data:image/')) return candidate;
    try {
      if (!fs.existsSync(candidate)) return '';
      const ext = path.extname(candidate).toLowerCase();
      const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/png';
      return `data:${mime};base64,${fs.readFileSync(candidate).toString('base64')}`;
    } catch (_) { return ''; }
  }
  let trayWarmTimer = null;
  function warmTrayCache() {
    clearTimeout(trayWarmTimer);
    if (SAFE_MODE) return;
    if (trayListCache.items.length && Date.now() - trayListCache.at < 30 * 60 * 1000) return;
    trayWarmTimer = setTimeout(() => {
      collectTrayItems().then((res) => {
        if (!res.ok) return;
        trayListCache = { at: Date.now(), items: res.items };
        log('tray cache warmed:', res.items.length);
      }).catch(() => {});
    }, 4000);
  }
  handle('dock:tray-click', async (name, exe) => {
    const target = String(name || '').trim();
    if (!target) return { ok: false, error: '空托盘条目' };
    const executable = String(exe || '').trim();
    if (executable && fs.existsSync(executable)) {
      // Multi-window clients (QQ/WeChat and similar) must receive their own
      // tray callback. A generic SetForegroundWindow can leave a Chromium UI
      // visually present but unable to accept mouse input.
      let nativeWindows = [];
      try {
        const listed = await runDesktopIconsExe('windows', [executable], 2200);
        if (listed.ok && listed.out) nativeWindows = JSON.parse(listed.out) || [];
      } catch (_) { /* activation fallback below */ }
      const multiWindow = Array.isArray(nativeWindows) && nativeWindows.length > 1;
      const multiThreadClient = /(?:^|[\\/])(QQ|Weixin|微信)(?:\.exe)?$/i.test(executable);
      // 托盘图标的点击本来就该交给应用自己处理：火绒、微信这类点托盘图标是
      // “打开主界面/恢复窗口”，而 SetForegroundWindow 只会把背后的进程窗口
      // 顶上来（火绒的 HipsTray 根本没有可见窗口，看起来就是没反应）。
      // 所以所有条目都先走原生托盘回调，失败再退回普通激活。
      const trayResult = await runDesktopIconsExe('tray-click', [target], 15000);
      const trayOut = String(trayResult.out || '').trim();
      if (trayResult.ok && /^(DIRECT|INVOKED|CLICKED)$/.test(trayOut)) {
        log('tray callback delivered:', executable, trayOut);
        return { ok: true, out: trayOut };
      }
      log('tray callback failed, trying activation:', executable, trayOut || trayResult.error, multiWindow ? 'multi' : '');
      // Registry-backed entries carry the owning executable. Prefer the
      // normal application activation path so a click never opens the native
      // flyout on modern XAML taskbars.
      // HipsTray.exe 这类“托盘宿主”进程没有用户可见窗口，激活只会把隐藏的
      // 辅助窗口拉出来（看起来就是没反应），所以这类条目只走托盘回调。
      const trayHost = /tray/i.test(path.basename(executable));
      if (trayHost) {
        log('tray host needs native callback:', executable, trayOut || trayResult.error);
        return { ok: false, error: '这个托盘图标只能通过系统托盘打开' };
      }
      const activated = await runDesktopIconsExe('activate', [executable], 3000);
      if (activated.ok && activated.out === 'ACTIVATED') {
        log('tray app activated without flyout:', executable);
        return { ok: true, out: 'ACTIVATED' };
      }
      // 千万不要直接 shell.openPath 托盘 exe：HipsTray.exe 这类辅助进程不接受
      // 直接启动，会弹“Windows 无法访问指定设备/路径”的系统错误框。
      log('tray entry could not be opened:', executable, trayOut || activated.out || activated.error);
      return { ok: false, error: '这个托盘图标只能通过系统托盘打开' };
    }
    const res = await runDesktopIconsExe('tray-click', [target], 15000);
    const out = String(res.out || '').trim();
    const ok = res.ok && (out === 'DIRECT' || out === 'INVOKED' || out === 'CLICKED');
    if (!ok) log('tray click failed:', out || res.error);
    return { ok, out, error: ok ? '' : (out || res.error || '托盘图标没有响应') };
  });
  handle('dock:keyboard-exit', () => { exitDockKeyboard(); return { ok: true }; });
  handle('dock:busy', (_event, on) => { dockBusy = !!on; return { ok: true }; });
  ipcMain.on('dock:popover', (_event, open, focus) => {
    dockPopoverOpen = !!open;
    if (dockPopoverOpen) {
      showDock();
      resizeDockForPopover(true);
      // Hovering an app must not steal focus from its foreground window.
      dockBlurArmed = false;
      if (focus) {
        // Hiding the full-screen panel must not route through hidePanel(),
        // which also hides an auto-hide Dock even while this popover is open.
        if (win && !win.isDestroyed() && win.isVisible()) {
          log('hidePanel (dock control focus)');
          win.hide();
        }
        dockWin.setFocusable(true);
        dockWin.focus();
      }
      setTimeout(() => { dockBlurArmed = true; }, 250);
      if (!dockBlurBound) {
        dockBlurBound = true;
        dockWin.on('blur', () => {
          if (dockBusy) {
            setTimeout(() => { dockBlurArmed = true; }, 400);
            return;
          }
          if (!dockPopoverOpen || !dockBlurArmed) return;
          // 打开弹层时焦点本来就会转给被激活的应用；只要光标还在 Dock / 弹层上，
          // 丢焦不代表用户想关掉弹层，否则“点图标 → 弹层一闪就没了”。
          let overDock = false;
          try {
            const pt = screen.getCursorScreenPoint();
            const b = dockWin.getBounds();
            overDock = dockHitRegions.some((r) => pt.x >= b.x + r.x && pt.x < b.x + r.x + r.width && pt.y >= b.y + r.y && pt.y < b.y + r.y + r.height);
          } catch (_) { /* ignore */ }
          if (overDock) {
            setTimeout(() => { dockBlurArmed = true; }, 400);
            return;
          }
          dockPopoverOpen = false;
          dockBlurArmed = false;
          try { dockWin.setFocusable(false); } catch (_) { /* ignore */ }
          resizeDockForPopover(false);
          if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:close-popover');
        });
      }
    } else {
      dockBlurArmed = false;
      resizeDockForPopover(false);
      try { if (dockWin.isFocusable()) dockWin.setFocusable(false); } catch (_) { /* ignore */ }
    }
  });
  ipcMain.on('dock:hide', () => hideDock());
  ipcMain.on('dock:open-panel', () => showPanel());
  ipcMain.on('dock:quit', () => app.quit());
  let fileManagerInFlight = null;
  const openFileManager = () => {
    if (fileManagerInFlight) return fileManagerInFlight;
    fileManagerInFlight = launchFileManager().finally(() => { fileManagerInFlight = null; });
    return fileManagerInFlight;
  };
  const launchFileManager = async () => {
    // Release the full-screen overlay before handing foreground control to Explorer.
    hidePanel();
    if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:close-popover');
    try {
      const explorerExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
      const beforeResult = await runDesktopIconsExe('windows', [explorerExe], 2500);
      const before = new Set(beforeResult.ok ? JSON.parse(beforeResult.out).map((w) => w.h) : []);
      await shell.openExternal('shell:MyComputerFolder');
      for (let attempt = 0; attempt < 20; attempt++) {
        const listed = await runDesktopIconsExe('windows', [explorerExe], 2500);
        if (listed.ok) {
          const windows = JSON.parse(listed.out).filter((w) => w.v && !w.m);
          const opened = windows.find((w) => !before.has(w.h)) || windows.find((w) => /此电脑|This PC/i.test(w.t));
          if (opened) {
            const focused = await runDesktopIconsExe('focus', [String(opened.h)], 2500);
            if (!focused.ok || focused.out !== 'OK') throw new Error('窗口已打开，但 Windows 未允许切换到前台');
            log('file manager opened: This PC', opened.h);
            pollTaskWindows();
            return { ok: true, hwnd: opened.h };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error('Windows 没有返回可见的“此电脑”窗口');
    } catch (error) {
      log('file manager open failed', error.message);
      showDock();
      return { ok: false, error: '无法打开文件资源管理器：' + error.message };
    }
  };
  const popupDockMenu = (menu) => {
    dockMenuOpen = true;
    menu.once('menu-will-close', () => { dockMenuOpen = false; });
    menu.popup({});
  };
  ipcMain.on('dock:item-menu', (_event, itemPath) => {
    const item = dockItems.find((i) => i.path === itemPath);
    if (!item) return;
    const pins = () => settings.dockPins.filter((p) => p !== itemPath);
    popupDockMenu(Menu.buildFromTemplate([
      { label: item.name, enabled: false },
      { label: item.pinned ? '从 Dock 取消固定' : '固定到 Dock', click: () => updateSettings({ dockPins: item.pinned ? pins() : [...pins(), itemPath], dockPinsInitialized: true }) },
      { label: '打开新实例', click: () => shell.openPath(item.path).then((error) => { if (error) log('dock open failed', error); }) },
      { label: '打开所在位置', click: () => shell.showItemInFolder(item.path) },
      ...(item.windows.length ? [{ type: 'separator' }, ...item.windows.map((w) => ({ label: (w.m ? '还原：' : '切换：') + w.t, click: () => runDesktopIconsExe('focus', [String(w.h)]) })),
        { label: `关闭 ${item.windows.length} 个窗口`, click: async () => { for (const w of item.windows) await runDesktopIconsExe('close-window', [String(w.h)]); setTimeout(pollTaskWindows, 500); } }] : [])
    ]));
  });
  handle('dock:file-manager', openFileManager);
  ipcMain.on('dock:start-menu', () => {
    try {
      if (fs.existsSync(DESKTOP_ICONS_EXE)) {
        execFile(DESKTOP_ICONS_EXE, ['start-menu'], { windowsHide: true });
      }
    } catch (_) { /* ignore */ }
  });
  ipcMain.on('dock:system-control', () => {
    if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:open-volume');
  });
  const quickSettings = (mode, target = '', value = 0) => new Promise((resolve) => {
    execFile(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File',
      path.join(__dirname, 'ps', 'quick-settings.ps1'), mode, target, String(value)],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' }, (error, stdout) => {
      if (error) return resolve({ ok: false, error: '系统控制暂时不可用，请重试或打开 Windows 设置。' });
      try { resolve(JSON.parse(stdout.replace(/^\uFEFF/, '').trim())); }
      catch (_) { resolve({ ok: false, error: '未能读取系统设置。' }); }
    });
  });
  let quickQuery = null;
  let quickWriteQueue = Promise.resolve();
  handle('dock:quick-state', () => {
    if (!quickQuery) quickQuery = quickSettings('query').finally(() => { quickQuery = null; });
    return quickQuery;
  });
  handle('dock:quick-set', (kind, value) => {
    const toggles = ['airplane', 'darkmode', 'notifications'];
    if (!['wifi', 'bluetooth', 'brightness'].concat(toggles).includes(kind) || !Number.isFinite(value) ||
      (kind === 'brightness' ? value < 0 || value > 100 : value !== 0 && value !== 1)) {
      return { ok: false, error: '无效的系统设置。' };
    }
    const mode = kind === 'brightness' ? 'brightness' : (kind === 'wifi' || kind === 'bluetooth') ? 'radio' : kind;
    quickWriteQueue = quickWriteQueue.then(() => quickSettings(mode, kind, Math.round(value)));
    return quickWriteQueue;
  });
  handle('dock:volume-mixer', async () => {
    try {
      execFile('sndvol.exe', [], { windowsHide: false }, () => { /* 用户自己关掉即可 */ });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  handle('dock:media', async (action) => {
    const act = String(action || '').trim();
    if (!['prev', 'play', 'next', 'stop'].includes(act)) return { ok: false, error: '不支持的媒体操作' };
    const res = await runDesktopIconsExe('media', [act], 4000);
    const out = String(res.out || '').trim();
    return out === 'OK' ? { ok: true } : { ok: false, error: out || res.error || '媒体键发送失败' };
  });
  handle('dock:display-switch', async () => {
    try {
      execFile('DisplaySwitch.exe', ['/invoke'], { windowsHide: true }, () => { });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  handle('dock:screen-clip', async () => {
    try {
      execFile('explorer.exe', ['ms-screenclip:'], { windowsHide: true }, () => { });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  handle('dock:lock', async () => {
    try {
      execFile('rundll32.exe', ['user32.dll,LockWorkStation'], { windowsHide: true }, () => { });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });
  handle('dock:quick-open', async (target) => {
    const destinations = { wifi: 'network-wifi', bluetooth: 'bluetooth', airplane: 'network-airplanemode',
      nightlight: 'nightlight', battery: 'batterysaver', accessibility: 'easeofaccess',
      display: 'display', sound: 'sound', settings: '' };
    if (target === 'native' || target === 'project') {
      hidePanel();
      const result = await runDesktopIconsExe('system-action', [target === 'native' ? 'quick-settings' : 'project']);
      return { ok: result.ok && result.out === 'OK' };
    }
    if (!Object.hasOwn(destinations, target)) return { ok: false, error: '无效的设置入口。' };
    hidePanel();
    await shell.openExternal('ms-settings:' + destinations[target]);
    return { ok: true };
  });
  handle('dock:volume-get', async () => {
    const res = await runDesktopIconsExe('volume-get');
    const match = /^OK,(\d+),([01])$/.exec(String(res.out || '').trim());
    if (!match) return { ok: false, level: 0, muted: false };
    return { ok: true, level: Number(match[1]), muted: match[2] === '1' };
  });
  handle('dock:volume-set', async (value) => {
    const level = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    const res = await runDesktopIconsExe('volume-set', [String(level)]);
    return { ok: res.ok && res.out === 'OK', level };
  });
  handle('dock:volume-mute', async () => {
    const res = await runDesktopIconsExe('volume-mute', ['toggle']);
    const match = /^OK,([01])$/.exec(String(res.out || '').trim());
    return { ok: !!match, muted: match ? match[1] === '1' : false };
  });
  handle('dock:battery', async () => {
    const res = await runDesktopIconsExe('battery');
    const match = /^OK,(-?\d+),([01]),([01]),([01])$/.exec(String(res.out || '').trim());
    if (!match) return { ok: false };
    return {
      ok: true,
      percent: Number(match[1]),
      ac: match[2] === '1',
      charging: match[3] === '1',
      present: match[4] === '1'
    };
  });
  ipcMain.on('dock:clock-menu', () => {
    const now = new Date();
    const weekdays = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日 ${weekdays[now.getDay()]}`;
    const timeStr = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    const yearStart = new Date(now.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((now - yearStart) / 86400000);
    const week = (() => {
      const d = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      const dayNum = d.getUTCDay() || 7;
      d.setUTCDate(d.getUTCDate() + 4 - dayNum);
      const weekYearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
      return Math.ceil(((d - weekYearStart) / 86400000 + 1) / 7);
    })();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '本地时间';
    const menu = Menu.buildFromTemplate([
      { label: timeStr, enabled: false },
      { label: dateStr, enabled: false },
      { label: `第 ${week} 周 · 第 ${dayOfYear} 天`, enabled: false },
      { label: `时区：${tz}`, enabled: false },
      { type: 'separator' },
      { label: '日期和时间设置', click: () => { try { shell.openExternal('ms-settings:dateandtime'); } catch (_) { /* ignore */ } } }
    ]);
    popupDockMenu(menu);
  });
  ipcMain.on('dock:context-menu', () => {
    const menu = Menu.buildFromTemplate([
      { label: '打开桌面仓库', click: () => showPanel() },
      { label: '文件资源管理器', click: () => openFileManager().then((result) => { if (!result.ok) send('vault:toast', result.error); }) },
      { label: '开始菜单', click: () => {
        try { execFile(DESKTOP_ICONS_EXE, ['start-menu'], { windowsHide: true }); } catch (_) { /* ignore */ }
      } },
      { label: '搜索', click: () => runDesktopIconsExe('system-action', ['search']) },
      { label: '任务视图 / 虚拟桌面', click: () => runDesktopIconsExe('system-action', ['task-view']) },
      { label: '显示桌面', click: () => runDesktopIconsExe('system-action', ['desktop']) },
      { label: '通知与日历', click: () => runDesktopIconsExe('system-action', ['notifications']) },
      { label: '回收站', click: () => shell.openExternal('shell:RecycleBinFolder') },
      { label: '任务管理器', click: () => { try { execFile('taskmgr.exe', [], { windowsHide: true }); } catch (_) { /* ignore */ } } },
      { label: 'Windows 设置', click: () => { try { execFile('explorer.exe', ['ms-settings:'], { windowsHide: true }); } catch (_) { /* ignore */ } } },
      { type: 'separator' },
      { label: '自动隐藏 Dock', type: 'checkbox', checked: settings.dockAutoHide, click: (entry) => updateSettings({ dockAutoHide: entry.checked }) },
      { label: '图标悬停放大', type: 'checkbox', checked: settings.dockMagnify, click: (entry) => updateSettings({ dockMagnify: entry.checked }) },
      { label: taskbarHidden ? '显示 Windows 任务栏' : '隐藏 Windows 任务栏', click: () => updateSettings({ dockReplaceTaskbar: !taskbarHidden }) },
      { type: 'separator' },
      { label: '退出桌面仓库（恢复图标与任务栏）', click: () => app.quit() }
    ]);
    popupDockMenu(menu);
  });
  handle('dock:toggle-taskbar', async () => {
    await updateSettings({ dockReplaceTaskbar: !taskbarHidden });
    return { ok: true, hidden: taskbarHidden };
  });

  handle('vault:status', () => {
    const latest = backup.latestSnapshot(BACKUPS_DIR);
    return {
      version: APP_VERSION,
      hotkey: hotkeyLabel(),
      hotkeyOk,
      autoLaunch: app.getLoginItemSettings().openAtLogin,
      itemCount: lastScan ? lastScan.items.length : 0,
      lastSnapshot: latest,
      desktopLayoutBackedUp: latest ? !!latest.hasDesktopLayout : false,
      wallpaperPath: wallpaperInfo ? wallpaperInfo.path : '',
      dataDir: DATA_DIR,
      backupsDir: BACKUPS_DIR,
      loggedIn: false,
      desktopIconsHidden: iconsHidden
    };
  });

  handle('vault:scan', (force) => doScan(!!force));

  handle('vault:settings:get', () => settings);

  handle('vault:settings:update', (patch) => updateSettings(patch));

  handle('vault:wallpaper', () => wallpaperInfo);

  handle('vault:item:open', (itemPath) => openItemPath(itemPath));

  handle('vault:item:reveal', (itemPath) => {
    const target = String(itemPath || '');
    if (!target) return { ok: false, error: '路径为空' };
    shell.showItemInFolder(target);
    return { ok: true };
  });

  handle('vault:hotkey:set', (accel) => {
    const wanted = String(accel || '').trim();
    if (!wanted) return { ok: false, hotkey: hotkeyLabel(), error: '热键不能为空' };
    const previous = currentHotkey;
    const result = registerHotkey(wanted);
    if (!result.ok) {
      if (previous) registerHotkey(previous);
      return { ok: false, hotkey: hotkeyLabel(), error: result.error };
    }
    send('vault:settings-changed', settings);
    return { ok: true, hotkey: result.hotkey };
  });

  handle('vault:autolaunch:set', (on) => {
    const result = applyAutoLaunch(!!on);
    if (result.ok) {
      settings = settingsMod.saveSettings(DATA_DIR, { ...settings, autoLaunch: result.autoLaunch });
      send('vault:settings-changed', settings);
    }
    return result;
  });

  handle('vault:icons:set', async (hidden) => {
    const result = await applyIconsHidden(!!hidden);
    if (result.ok) {
      settings = settingsMod.saveSettings(DATA_DIR, { ...settings, hideDesktopIcons: result.hidden });
      send('vault:settings-changed', settings);
    }
    return result;
  });

  handle('vault:snap:list', () => backup.listSnapshots(BACKUPS_DIR));

  handle('vault:snap:create', (label) => {
    const snap = backup.createSnapshot(currentCtx(), {
      kind: 'manual',
      label: typeof label === 'string' && label.trim() ? label.trim() : '手动快照',
      settings,
      itemCount: lastScan ? lastScan.items.length : 0
    });
    updateTrayMenu();
    return snap;
  });

  handle('vault:snap:restore', async (id, opts) => {
    const result = backup.restoreSnapshot(currentCtx(), id, {
      ...(opts || {}),
      itemCount: lastScan ? lastScan.items.length : 0
    });
    if (result.ok) {
      settings = settingsMod.loadSettings(DATA_DIR);
      ensureSettingsDefaults();
      lastAutoSnapAt = Date.now();
      if (typeof settings.hideDesktopIcons === 'boolean') {
        await applyIconsHidden(settings.hideDesktopIcons);
      }
      applyAutoLaunch(!!settings.autoLaunch);
      registerHotkey(settings.hotkey);
      if (!SAFE_MODE) await setTaskbarHidden(settings.dockReplaceTaskbar, true);
      if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:settings', settings);
      dockExeCache.clear();
      lastScan = null;
      await doScan(true).catch((err) => log('post-restore scan failed', err));
      send('vault:settings-changed', settings);
      send('vault:restored', { id, warning: result.warning || null });
      updateTrayMenu();
    }
    return result;
  });

  handle('vault:snap:delete', (id) => {
    const result = backup.deleteSnapshot(BACKUPS_DIR, id);
    updateTrayMenu();
    return result;
  });

  handle('vault:snap:export', async (id) => {
    nativeDialogOpen = true;
    try {
      const picked = await dialog.showOpenDialog(win, {
        title: '导出快照到…',
        buttonLabel: '导出到这里',
        properties: ['openDirectory', 'createDirectory']
      });
      if (picked.canceled || !picked.filePaths[0]) return { ok: false, error: '已取消' };
      return backup.exportSnapshot(BACKUPS_DIR, id, picked.filePaths[0]);
    } finally {
      nativeDialogOpen = false;
    }
  });

  handle('vault:snap:import', async () => {
    nativeDialogOpen = true;
    try {
      const picked = await dialog.showOpenDialog(win, {
        title: '选择要导入的快照目录（含 meta.json）',
        buttonLabel: '导入',
        properties: ['openDirectory']
      });
      if (picked.canceled || !picked.filePaths[0]) return { ok: false, error: '已取消' };
      const result = backup.importSnapshot(BACKUPS_DIR, picked.filePaths[0]);
      updateTrayMenu();
      return result;
    } finally {
      nativeDialogOpen = false;
    }
  });

  handle('vault:snap:open-dir', () => { shell.openPath(BACKUPS_DIR); });

  handle('vault:log:tail', (_event, lines) => {
    const count = Math.max(20, Math.min(2000, Number(lines) || 240));
    const file = path.join(LOGS_DIR, 'main.log');
    try {
      if (!fs.existsSync(file)) return { ok: true, text: '（还没有日志）', file };
      const text = fs.readFileSync(file, 'utf8');
      const all = text.split(/\r?\n/);
      return { ok: true, text: all.slice(-count).join('\n'), file };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  handle('vault:log:open-dir', () => { shell.openPath(LOGS_DIR); });

  handle('vault:desktop-layout:restore', (id) => {
    const file = path.join(BACKUPS_DIR, String(id || ''), 'desktop-bags.reg');
    if (!fs.existsSync(file)) return { ok: false, error: '该快照没有桌面布局备份' };
    return importDesktopLayout(file);
  });

  handle('vault:panel:hide', () => { hidePanel(); });

  handle('vault:app:quit', () => { app.quit(); });

  handle('vault:open-external', (url) => {
    const target = String(url || '');
    if (!/^https?:\/\//i.test(target)) return { ok: false, error: '只允许 http/https' };
    shell.openExternal(target);
    return { ok: true };
  });

  ipcMain.on('vault:panel:modal', (_event, open) => {
    modalOpen = !!open;
    if (!modalOpen) clearTimeout(blurTimer);
  });
}

// ---------------------------------------------------------------- 启动

async function boot() {
  rotateLog();
  log('=== boot', APP_VERSION, process.platform, process.arch, '===');

  app.setAppUserModelId('com.dsh.desktopvault');
  Menu.setApplicationMenu(null);

  loadIconCache();
  settings = settingsMod.loadSettings(DATA_DIR);
  ensureSettingsDefaults();

  // 上次异常退出可能把任务栏留成隐藏状态：启动时先同步恢复（later 扫描完再按 Dock 策略隐藏）
  try {
    if (fs.existsSync(DESKTOP_ICONS_EXE) && !SAFE_MODE) {
      execFileSync(DESKTOP_ICONS_EXE, ['taskbar-show'], { windowsHide: true, timeout: 8000, stdio: 'ignore' });
      taskbarHidden = false;
    }
  } catch (_) { /* ignore */ }

  // 保证开机自启项与实际设置一致（换目录/重装后也能自愈）
  if (settings.autoLaunch && !INTEGRATION_TEST) {
    const auto = applyAutoLaunch(true);
    if (!auto.ok) log('ensure autoLaunch failed', auto.error);
  }

  wallpaperInfo = loadWallpaperInfo();
  log('wallpaper:', wallpaperInfo ? wallpaperInfo.path : 'none');

  createTray();
  createWindow();
  createDockWindow();
  registerIpc();


  if (!INTEGRATION_TEST) { ensureEmergencyScript(); ensureStartMenuShortcut(); }

  const hotkey = registerHotkey(settings.hotkey);
  registerDockHotkey();

  // 首次运行：先存一份安全快照
  const firstRun = !settings.firstRunDone;
  if (firstRun) {
    try {
      backup.createSnapshot(currentCtx(), {
        kind: 'first-run',
        label: '首次运行（出厂状态）',
        settings,
        itemCount: 0
      });
      lastAutoSnapAt = Date.now();
    } catch (err) {
      log('first-run snapshot failed', err);
    }
    settings = settingsMod.saveSettings(DATA_DIR, { ...settings, firstRunDone: true, autoLaunch: true });
    // 首次运行默认开启开机自启：这样重启后热键依然可用（设置里随时可关）
    const auto = applyAutoLaunch(true);
    if (!auto.ok) log('enable autoLaunch failed', auto.error);
  }

  const loginLaunch = (() => {
    try { return app.getLoginItemSettings().wasOpenedAtLogin; } catch (_) { return false; }
  })();

  // 等渲染层就绪再显示，避免空白闪一下就被抢焦点收起。
  // 注意：首个 did-finish-load 可能在注册监听前就已触发（安装快捷方式时主进程被同步阻塞），
  // 所以这里用 isLoading() 兜底，并加一个最终保底定时器，确保首次一定展示。
  const showAtStart = firstRun || !loginLaunch;
  let startHandled = false;
  const onStartReady = () => {
    if (startHandled) return;
    startHandled = true;
    log('startup reveal, showAtStart=', showAtStart, 'firstRun=', firstRun);
    setTimeout(() => {
      if (showAtStart) {
        showPanel();
        if (!hotkey.ok) send('vault:toast', '热键注册失败，请打开设置换一个组合键');
        else if (firstRun) send('vault:toast', `已就绪：按 ${currentHotkey} 随时呼出，设置里可改快捷键`);
      }
      if (settings.hideDesktopIcons !== false && !SAFE_MODE) {
        applyIconsHidden(true).catch(() => {});
      }
      if (!showAtStart && loginLaunch && settings.hideDesktopIcons !== false) {
        setTimeout(() => {
          try {
            tray.displayBalloon({
              title: '桌面仓库',
              content: `桌面图标已隐藏，按 ${currentHotkey} 呼出面板`
            });
          } catch (_) { /* 通知不可用则忽略 */ }
        }, 1600);
      }
    }, 300);
  };

  const attachReady = () => {
    if (!win || win.isDestroyed()) return;
    if (!win.webContents.isLoading()) {
      onStartReady();
    } else {
      win.webContents.once('did-finish-load', onStartReady);
    }
  };
  attachReady();
  setTimeout(() => { if (!startHandled) onStartReady(); }, 6000);

  if (TEST_ICONS) {
    setTimeout(async () => {
      const psRun = (mode) => new Promise((resolve) => {
        execFile(PS_EXE,
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_ICONS, mode],
          { windowsHide: true, timeout: 25000 },
          (err, stdout, stderr) => resolve({
            err: err ? err.message : null,
            out: String(stdout || '').trim(),
            stderr: String(stderr || '').trim().slice(0, 300)
          }));
      });
      log('TEST diag:', JSON.stringify(await psRun('debug')));
      log('TEST hide:', JSON.stringify(await psRun('hide')));
      await new Promise((resolve) => setTimeout(resolve, 700));
      log('TEST query:', JSON.stringify(await psRun('query')));
      log('TEST show:', JSON.stringify(await psRun('show')));
      app.quit();
    }, 1200);
    return;
  }

  if (SCREENSHOT_ARG) {
    const target = SCREENSHOT_ARG.slice('--screenshot='.length);
    setTimeout(async () => {
      try {
        await doScan(true);
        showPanel();
        await new Promise((resolve) => setTimeout(resolve, 1600));
        const image = await win.webContents.capturePage();
        fs.writeFileSync(target, image.toPNG());
        log('screenshot saved:', target);
      } catch (err) {
        log('screenshot failed', err);
      }
      app.quit();
    }, 2400);
    return;
  }

  doScan(false)
    .then(() => {
      refreshDock();
      // Dock 取代任务栏：扫描完成、有图标可展示后才隐藏任务栏
      if (settings.dockReplaceTaskbar && !SAFE_MODE) {
        setTaskbarHidden(true).catch(() => {});
      }
      startDockWatcher();
      // warmTrayCache 定义在另一个初始化作用域里，缺失时跳过（否则整条启动链会中断，
      // 后续 pollTaskWindows 不执行 → Dock 只剩固定项、变得很短）。
      if (typeof warmTrayCache === 'function') warmTrayCache();
      pollTaskWindows();
      taskPollTimer = setInterval(pollTaskWindows, 1200);
      if (!settings.dockAutoHide) showDock();
    })
    .catch((err) => log('initial scan failed', err));
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (settings) showPanel();
  });

  app.whenReady().then(() => {
    if (libError) {
      log('lib load failed', libError);
      dialog.showErrorBox('桌面仓库启动失败',
        '核心模块加载失败：\n' + libError.message + '\n\n请确认 app/lib 目录完整。');
      app.quit();
      return;
    }
    boot().catch((err) => {
      log('boot failed', err);
      dialog.showErrorBox('桌面仓库启动失败', String(err && err.stack ? err.stack : err));
      app.quit();
    });
  });

  app.on('window-all-closed', () => { /* 托盘常驻 */ });

  app.on('before-quit', () => {
    if (quitting) return;
    quitting = true;
    clearTimeout(blurTimer);
    clearTimeout(autoSnapTimer);
    clearInterval(dockPollTimer);
    clearInterval(taskPollTimer);
    clearInterval(trayStateTimer);
    clearTimeout(dockHideTimer);
    clearTimeout(dockHoverTimer);
    try { if (dockWin && !dockWin.isDestroyed()) dockWin.destroy(); } catch (_) { /* ignore */ }
    try { saveIconCache(); } catch (_) { /* ignore */ }
    // 退出时务必把任务栏还回来（防止隐藏状态被留下）
    try {
    if (fs.existsSync(DESKTOP_ICONS_EXE) && !SAFE_MODE) {
        execFileSync(DESKTOP_ICONS_EXE, ['taskbar-show'], { windowsHide: true, timeout: 8000, stdio: 'ignore' });
        taskbarHidden = false;
      }
    } catch (_) { /* ignore */ }
    if (settings && settings.restoreIconsOnQuit !== false && iconsHidden) {
      try {
        execFileSync(PS_EXE,
          ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', PS_ICONS, 'show'],
          { windowsHide: true, timeout: 20000, stdio: 'ignore' });
        iconsHidden = false;
        log('desktop icons restored on quit');
      } catch (err) {
        log('restore icons on quit failed', err.message);
      }
    }
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
  });

  app.on('activate', () => showPanel());

  app.whenReady().then(() => {
    powerMonitor.on('resume', () => {
      log('system resume, re-registering hotkey');
      registerHotkey(hotkeyLabel());
      registerDockHotkey();
      dockLayoutKey = '';
      positionDock();
      pollTaskWindows();
    });
    const relocateDock = () => { dockLayoutKey = ''; positionDock(); };
    screen.on('display-metrics-changed', relocateDock);
    screen.on('display-added', relocateDock);
    screen.on('display-removed', relocateDock);
  });
}

process.on('uncaughtException', (err) => log('uncaughtException', err));
process.on('unhandledRejection', (err) => log('unhandledRejection', err));
