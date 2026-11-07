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
  shell, dialog, screen, powerMonitor
} = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFile, execFileSync, spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const INTEGRATION_TEST = process.argv.includes('--integration-test');
const TEST_STATE_ARG = process.argv.find((arg) => arg.startsWith('--test-state='));
if (INTEGRATION_TEST && !TEST_STATE_ARG) throw new Error('隔离回归必须指定 --test-state=<临时目录>');
const STATE_ROOT = INTEGRATION_TEST && TEST_STATE_ARG ? path.resolve(TEST_STATE_ARG.slice(13)) : ROOT;
if (INTEGRATION_TEST) {
  fs.mkdirSync(path.join(STATE_ROOT, 'electron-profile'), { recursive: true });
  app.setPath('userData', path.join(STATE_ROOT, 'electron-profile'));
}
// 诊断开关：DOCK_DEBUG_PORT 环境变量或命令行 --debug-port=9222 才开远程调试端口
// （默认关闭，启动脚本里没有这个参数）。打开后可以用 CDP 连到「用户正在用的」这个
// 实例量帧时间、托盘面板、regions 次数，不必再起第二个实例（第二个实例会和真身
// 抢任务栏与托盘弹层）。
//   $env:DOCK_DEBUG_PORT=9222; 启动.vbs
//   或者用 WMI 启动时在命令行加 --debug-port=9222（WMI 不继承当前 shell 的环境变量）
const DEBUG_PORT_ARG = process.argv.find((arg) => arg.startsWith('--debug-port='));
const DEBUG_PORT = (DEBUG_PORT_ARG && DEBUG_PORT_ARG.split('=')[1]) || process.env.DOCK_DEBUG_PORT || '';
if (DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', String(DEBUG_PORT));
}
// 内存开关：--software-render（或 DOCK_SOFTWARE_RENDER=1）关掉硬件加速。
// 实测 GPU 进程本身要占两百多 MB（Chromium 的 GPU 侧缓冲/着色器缓存），而 Dock 只有
// 一条 200px 高的条、主面板是静态网格，用软件光栅完全够用，关掉能直接省掉整个 GPU
// 进程。默认仍然开硬件加速，需要在启动参数里显式打开这个开关。
const SOFTWARE_RENDER = process.argv.includes('--software-render')
  || process.env.DOCK_SOFTWARE_RENDER === '1';
if (SOFTWARE_RENDER) {
  app.disableHardwareAcceleration();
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
const { dockBounds, mergeDockItems, dockOccluded } = require('./lib/dock');
const { createFolderStack } = require('./lib/folder-stack');
const folderStack = createFolderStack({ pins: () => settings.dockPins,
  readShortcut: file => shell.readShortcutLink(file), openPath: file => shell.openPath(file) });
const { createAppTargetResolver } = require('./lib/app-target');
const { createDockActionGate } = require('./lib/dock-actions');
const { closeActionForExecutable } = require('./lib/window-close');
const dockAction = createDockActionGate();
const createDesktopShell = require('./desktop-shell');
const watchWindowEvents = require('./window-events');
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

// 主进程里 fs.appendFileSync 会阻塞事件循环：Dock 交互期间日志和光标轮询撞在一起
// 就是一次可感知的微卡。改成内存缓冲 + 异步批量落盘（退出时同步 flush）。
let logQueue = [];
let logFlushTimer = null;

// 性能计数器：DOCK_PROFILE=1 或命令行 --profile-dock 时每 10 秒打一行，用来量化
// “主进程侧”的开销（helper 进程 spawn 次数 / 条目推送次数 / moveTop 次数 / 区域消息次数）。
// 命令行开关是给 WMI 启动路径用的：WMI 创建的进程不继承当前 shell 的环境变量。
const DOCK_PROFILE = process.env.DOCK_PROFILE === '1' || process.argv.includes('--profile-dock');
const perfCount = { spawn: 0, oneShot: 0, items: 0, raise: 0, regions: 0, taskPoll: 0, tick: 0 };
if (DOCK_PROFILE) {
  setInterval(() => {
    logLine(`[perf 10s] helperSpawn=${perfCount.spawn} oneShot=${perfCount.oneShot} items=${perfCount.items} moveTop=${perfCount.raise} regions=${perfCount.regions} taskPoll=${perfCount.taskPoll} tick=${perfCount.tick}`);
    perfCount.spawn = 0; perfCount.oneShot = 0; perfCount.items = 0;
    perfCount.raise = 0; perfCount.regions = 0; perfCount.taskPoll = 0; perfCount.tick = 0;
  }, 10000).unref();
}

function logFlush() {
  logFlushTimer = null;
  if (!logQueue.length) return;
  const text = logQueue.join('');
  logQueue = [];
  try { fs.appendFile(path.join(LOGS_DIR, 'main.log'), text, () => {}); } catch (_) { /* ignore */ }
}

function logLine(line) {
  logQueue.push(line + '\n');
  if (logQueue.length > 400) {
    if (logFlushTimer) { clearTimeout(logFlushTimer); logFlushTimer = null; }
    logFlush();
    return;
  }
  if (!logFlushTimer) logFlushTimer = setTimeout(logFlush, 300);
}

function flushLogSync() {
  if (logFlushTimer) { clearTimeout(logFlushTimer); logFlushTimer = null; }
  const text = logQueue.join('');
  logQueue = [];
  if (!text) return;
  try { fs.appendFileSync(path.join(LOGS_DIR, 'main.log'), text); } catch (_) { /* ignore */ }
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
// 托盘清单来自系统「隐藏的图标」弹层，枚举一次要真的把弹层打开再关掉。
// 助手改常驻后单次只需百毫秒级，但弹层会闪一下，所以仍然给 60s 缓存。
const TRAYS_LIST_TTL = 60 * 1000;
// 面板打开时先给缓存（秒开），缓存太旧就在后台读一次真实清单再 push 回来。
// 15 秒是刻意选大的：连点面板不会重复去开系统弹层，也不会让「点了图标要等一下」
// 变成常态（后台读弹层时，排队的点击要等它做完，单次约 0.7~1s）。
const TRAY_BACKGROUND_REFRESH_MS = 15 * 1000;
let trayListCache = { at: 0, items: [] };
// 同一时刻只允许一次后台刷新，避免连点面板把系统弹层叠开。
let trayRefreshInFlight = null;
// warmTrayCache 定义在 registerIpc() 里，启动链在另一个作用域拿不到它。
// 以前这里用 typeof 兜底，结果函数永远不存在、预热从来没跑过，第一次点托盘
// 面板总要现场等系统弹层（0.7~1.4s）。改成从 registerIpc 里回填引用。
let warmTrayCacheRef = null;
// 自绘托盘面板读取列表时要短暂唤起系统托盘弹层，弹层会抢走焦点。
// 这段时间里不要因为丢焦/光标判断把 Dock 收起来，否则面板一闪就没。
let dockBusy = false;
// 渲染层是否已经知道 Dock 可见。窗口可见但页面停在 hidden 时（hide/show 交叠、
// 或 hideDock 先发了 false 又没真正隐藏），必须单独补发一次可见事件。
let dockVisibilitySent = false;
let dockItems = [];
let taskWindows = [];
let desktopShell = null;
let dockRefocusTimer = null;
let taskPollBusy = false;
let taskPollTimer = null;
let dockLayoutKey = '';
let dockAnchorQueue = Promise.resolve();
// setBounds() and the renderer's CSS reveal animation do not complete on the
// same tick.  Keep a short grace window so a transient, off-screen hit rect
// cannot make the watcher hide a Dock that is already being revealed.
let dockTransitionUntil = 0;
let dockAnchorTimer = null;
let dockAnchorGeneration = 0;
let dockContentKey = '';
let dockInteractive = false;
let dockDragging = false;
let lastTaskbarCheckAt = 0;
let taskbarChangeQueue = Promise.resolve();
let trayModeChangeQueue = Promise.resolve();
let trayModeGeneration = 0;
let dockHitRegions = [];
let dockBarRegion = null;
let dockOcclusionCache = null;
let dockTestOcclusion = null; // Only populated by isolated integration-test IPC.
const appTargets = createAppTargetResolver({ fs, readShortcut: file => shell.readShortcutLink(file),
  readIdentity: async file => {
    const result = await runDesktopIconsExeOnce('shortcut-app-id', [file], 2200);
    if (!result.ok) throw new Error(result.error || result.out || '读取应用标识失败');
    return JSON.parse(result.out);
  }, changed: () => refreshDock(), log });
const dockIconCache = new Map();
let dockPreviewCache = { at: 0, images: new Map() };
let dockPreviewPending = null;
// Explorer occasionally reports SHOWN for one sample while its hide/show
// animation is still settling.  A forced repair on that single sample moves
// the work area and makes a visible Dock jump upward.  Require persistence
// before repairing either the taskbar state or its work-area reservation.
let taskbarShownSince = 0;
let taskbarWorkAreaMismatchSince = 0;

async function windowPreviews(windows) {
  if (!windows.length) return windows;
  try {
    if (!dockPreviewPending && Date.now() - dockPreviewCache.at > 1500) {
      dockPreviewCache.at = Date.now();
      // Only the current foreground window is safe to copy. A hover never
      // enumerates/captures every application's hidden Chromium surfaces.
      dockPreviewPending = (async () => {
        const result = await runDesktopIconsExe('shell-context', [], 800);
        const current = JSON.parse(result.out);
        if (!windows.some(w => Number(w.h) === Number(current.h)) || current.m) return;
        const shot = await captureVisibleWindow(current.h);
        if (shot) {
          const image = nativeImage.createFromDataURL(shot.image).resize({ width: 220 }).toDataURL();
          dockPreviewCache.images.set(String(current.h), image);
          if (dockPreviewCache.images.size > 24) dockPreviewCache.images.delete(dockPreviewCache.images.keys().next().value);
        }
      })().catch(() => {}).finally(() => { dockPreviewPending = null; });
    }
    // Render title/state controls immediately; the next refresh adds a cached image.
    return windows.map((w) => ({ ...w, preview: dockPreviewCache.images.get(String(w.h)) || '' }));
  } catch (_) { return windows; }
}

async function captureVisibleWindow(hwnd) {
  const file = path.join(TMP_DIR, `genie-${process.pid}-${Date.now()}-${hwnd}.png`);
  try {
    const result = await runDesktopIconsExeOnce('window-snapshot', [String(hwnd), file], 900);
    if (!result.ok) { log('genie capture failed:', hwnd, result.error || result.out); return null; }
    let shot;
    try { shot = JSON.parse(result.out); }
    catch (_) { if (DEBUG_PORT) log('genie capture unavailable:', hwnd, result.out); return null; }
    if (shot.ok) return { ...shot, image: 'data:image/png;base64,' + fs.readFileSync(file).toString('base64') };
  } catch (error) { log('genie capture failed:', hwnd, error.message); }
  finally { try { fs.unlinkSync(file); } catch (_) { /* no snapshot */ } }
  return null;
}
let dockPollTimer = null;
let dockHideTimer = null;
let dockHoverTimer = null;
let dockPopoverOpen = false;
let popoverAwaySince = 0;
let dockRaiseAt = 0;
let dockMenuOpen = false;
let dockBlurArmed = false;
let dockBlurBound = false;
let trayFlyoutRect = null;
let trayFlyoutOpen = false;
let trayStateTimer = null;
let nativeTraySession = null;
let nativeTrayClosing = false;
// open 正在跑（还没拿到会话）时也要挡住别的弹层操作，否则排队执行会把刚开好的弹层顶掉。
let nativeTrayOpening = false;
// 原生弹层开/关之后的一小段时间里，Windows 的任务栏/工作区还在阻尼动画中，
// 这期间不要跑「任务栏被改回来了就重新隐藏」那段自愈，否则会和弹层互相拉扯。
let taskbarSettleUntil = 0;
let attentionState = { at: 0, offUntil: 0, paths: [], failures: 0 };
// UIA 读取与其他原生命令共用助手，以 8 秒间隔查询当前快照，减少后台占用。
const ATTENTION_POLL_MS = 8000;
// 隐藏/全屏时可能没有任务栏按钮树，保留旧提醒并退避后重试。
const ATTENTION_UNREADABLE_BACKOFF_MS = 10 * 1000;
// 查询期间避免启动任务栏自愈，以免读取到显隐切换过程中的不完整状态。
let taskbarProbeBusy = false;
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
//
// 每次 spawn 一个 .NET 进程要 ~79ms（进程创建 + CLR 启动 + JIT）。Dock 的
// 高频调用（task-windows 每 1.2s、taskbar/workarea 每 10s、每次点击的
// windows/toggle-window）原先全部按次启动，光进程开销就占掉单核 5%~8%，
// 系统整体观感就是“卡”。这里改成常驻 serve 进程（stdin 逐行命令，
// stdout 以 __DSH_END__ 分帧），单次往返 1~3ms；serve 不可用时自动退回一次性 spawn。
const HELPER_END = '__DSH_END__';
const HELPER_LINE_LIMIT = 60000;
// 「切换」语义的命令不能重跑：跑两遍等于点两下（窗口又关上了 / 托盘菜单又收了）。
const HELPER_NO_RETRY = new Set(['toggle-window', 'tray-click', 'minimize-window', 'shell-window-action']);
let helperProc = null;
let helperBuf = '';
let helperQueue = [];
// 一次只让一条命令在飞：helper 是单线程按行处理的，如果同时塞三条进去，
// 后面两条会在自己还没被处理时就开始计时（实测 taskbar-hide 要 2.7s，
// 后面排队的 taskbar-query 只有 2s 预算 → 误判超时、连带把整批请求都判失败）。
// 所以超时只统计“真正在等我这条回复”的时间。
let helperInFlight = null;
let helperStartAt = 0;
let helperBootFailures = 0;
let helperDisabledUntil = 0;
// 只有确认过“这个 exe 支持 serve”才走常驻进程。旧版 exe 不认识 serve，
// spawn 出来立刻退出，绝不能让它把每条命令都拖进超时。
let helperVerified = false;
let helperProbePromise = null;

function helperAlive() {
  return !!(helperProc && helperProc.exitCode === null && !helperProc.killed);
}

function helperQuoteArg(value) {
  const text = value == null ? '' : String(value);
  if (!text) return '""';
  if (!/[\s"]/.test(text)) return text;
  return '"' + text.replace(/"/g, '\\"') + '"';
}

function helperSettle(errorText, out) {
  const entry = helperInFlight;
  helperInFlight = null;
  if (entry) {
    clearTimeout(entry.timer);
    const text = String(out == null ? '' : out).trim();
    const ms = Date.now() - entry.startedAt;
    if (ms > 500) log(`native helper slow: ${entry.mode} ${ms}ms`);
    if (errorText) entry.resolve({ ok: false, error: errorText, out: text });
    else entry.resolve({ ok: true, out: text });
  }
  if (!errorText) helperPump();
}

function helperFailAll(errorText, retry) {
  const entries = [];
  if (helperInFlight) {
    entries.push(helperInFlight);
    helperInFlight = null;
  }
  entries.push(...helperQueue.splice(0));
  for (const entry of entries) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: errorText, out: '', retry: !!retry });
  }
}

// 把队头那条真正写进 stdin，并从这一刻开始算超时。
function helperPump() {
  if (helperInFlight) return;
  const entry = helperQueue.shift();
  if (!entry) return;
  const proc = helperProc;
  if (!proc || proc.exitCode !== null || proc.killed) {
    helperQueue.unshift(entry);
    helperFailAll('helper not running', true);
    return;
  }
  helperInFlight = entry;
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => {
    if (helperInFlight !== entry) return;
    helperInFlight = null;
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: `helper timeout: ${entry.mode}`, out: '', retry: true });
    // 卡住的进程不能再用：重启，排队的请求退回一次性 spawn
    helperStop(`timeout: ${entry.mode}`);
  }, entry.timeoutMs);
  try {
    proc.stdin.write(entry.line + '\n');
  } catch (error) {
    clearTimeout(entry.timer);
    helperInFlight = null;
    entry.resolve({ ok: false, error: `helper write failed: ${error.message}`, out: '', retry: true });
    helperStop(`write failed: ${error.message}`);
  }
}

function helperStop(reason) {
  const proc = helperProc;
  helperProc = null;
  helperBuf = '';
  helperVerified = false;
  if (reason) log('native helper stopped:', reason);
  // 正在飞和排队中的请求都退回一次性 spawn（退出过程中不要再起新进程）。
  // 注意这一步必须无条件执行：进程可能是被别处停掉的，队列里还压着没人叫醒的请求。
  helperFailAll(`helper stopped: ${reason || 'restart'}`, !quitting);
  if (!proc) return;
  try { proc.stdin.end(); } catch (_) { /* ignore */ }
  try { proc.kill(); } catch (_) { /* ignore */ }
}

function helperStart() {
  if (helperAlive()) return true;
  if (!fs.existsSync(DESKTOP_ICONS_EXE)) return false;
  if (Date.now() < helperDisabledUntil) return false;
  helperStartAt = Date.now();
  let proc;
  try {
    perfCount.spawn += 1;
    proc = spawn(DESKTOP_ICONS_EXE, ['serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (error) {
    log('native helper spawn failed', error.message);
    return false;
  }
  helperProc = proc;
  helperBuf = '';
  // 上一代进程可能还有请求悬着（被 kill 但 exit 事件还没到）：先让它们退回一次性 spawn
  if (helperInFlight) helperFailAll('helper restarting', true);
  helperInFlight = null;
  helperVerified = false;
  helperStartAt = Date.now();
  log('native helper spawned', proc.pid);
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    if (proc !== helperProc) return;
    helperBuf += chunk;
    for (;;) {
      const at = helperBuf.indexOf(HELPER_END);
      if (at < 0) break;
      const payload = helperBuf.slice(0, at).replace(/\r?\n$/, '');
      helperBuf = helperBuf.slice(at + HELPER_END.length).replace(/^\r?\n/, '');
      helperBootFailures = 0;
      helperSettle(null, payload);
    }
    // 防御：协议错位时不要无限吃内存
    if (helperBuf.length > 8 * 1024 * 1024) helperBuf = '';
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => {
    const text = String(chunk || '').trim();
    if (text) log('native helper stderr:', text.slice(0, 300));
  });
  proc.on('error', (error) => {
    log('native helper error', error.message);
    if (proc !== helperProc) return;
    helperProc = null;
    helperBuf = '';
    helperVerified = false;
    helperFailAll(error.message, true);
  });
  proc.on('exit', (code) => {
    if (proc !== helperProc) return;
    helperProc = null;
    helperBuf = '';
    helperVerified = false;
    helperFailAll(`helper exited (${code})`, !quitting);
    // 旧版 exe 不认识 serve 会立刻退出：连续两次就别再试，5 分钟后再说。
    if (Date.now() - helperStartAt < 500) {
      helperBootFailures += 1;
      if (helperBootFailures >= 2) {
        helperDisabledUntil = Date.now() + 5 * 60 * 1000;
        log('native helper serve unavailable, using one-shot spawns');
      }
    } else {
      helperBootFailures = 0;
    }
  });
  return true;
}

function helperRoundTrip(mode, args, timeoutMs) {
  return new Promise((resolve) => {
    if (!helperStart()) return resolve(null);
    const argv = [mode].concat(Array.isArray(args) ? args : []);
    const line = argv.map(helperQuoteArg).join(' ');
    if (line.length > HELPER_LINE_LIMIT) return resolve(null);
    helperQueue.push({ mode, line, timeoutMs: timeoutMs || 15000, timer: null, startedAt: 0, resolve });
    helperPump();
  });
}

function runDesktopIconsExeOnce(mode, args, timeoutMs) {
  return new Promise((resolve) => {
    if (!fs.existsSync(DESKTOP_ICONS_EXE)) {
      return resolve({ ok: false, error: '缺少 DesktopIcons.exe' });
    }
    perfCount.oneShot += 1;
    const argv = [mode].concat(Array.isArray(args) ? args : []);
    execFile(DESKTOP_ICONS_EXE, argv,
      { windowsHide: true, timeout: timeoutMs || 15000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        const out = String(stdout || '').trim();
        if (err) return resolve({ ok: false, error: err.message, out });
        resolve({ ok: true, out });
      });
  });
}

/**
 * 确认常驻助手可用。首次调用才探活；探活失败就长期退回一次性 spawn。
 * 探活用只读的 tray-state（旧版 exe 也有这条），它不会改动桌面状态。
 */
function ensureHelper() {
  if (Date.now() < helperDisabledUntil) return Promise.resolve(false);
  if (!helperAlive() && !helperStart()) return Promise.resolve(false);
  if (helperVerified) return Promise.resolve(true);
  if (!helperProbePromise) {
    helperProbePromise = (async () => {
      const probe = await helperRoundTrip('tray-state', [], 900);
      if (probe && probe.ok) {
        helperVerified = true;
        return true;
      }
      helperStop(`serve probe failed: ${(probe && (probe.error || probe.out)) || 'no output'}`);
      helperDisabledUntil = Date.now() + 30 * 60 * 1000;
      log('native helper serve unavailable, using one-shot spawns');
      return false;
    })().finally(() => { helperProbePromise = null; });
  }
  return helperProbePromise;
}

async function runDesktopIconsExe(mode, args, timeoutMs) {
  if (await ensureHelper()) {
    const viaHelper = await helperRoundTrip(mode, args, timeoutMs);
    if (viaHelper) {
      // 常驻助手这一趟没成功（超时/退出/写失败）就用一次性进程再兜一次：
      // 单次进程创建 ~80ms，比“让调用方拿到一个假的失败”划算得多。
      // 例外是「切换」语义的命令，跑两遍等于点两下，宁可如实报错。
      if (!viaHelper.ok && viaHelper.retry && !HELPER_NO_RETRY.has(mode)) {
        log('native helper fell back to one-shot:', mode, viaHelper.error || '');
      } else {
        return viaHelper;
      }
    }
  }
  return runDesktopIconsExeOnce(mode, args, timeoutMs);
}

function setTaskbarHidden(hidden, force) {
  taskbarChangeQueue = taskbarChangeQueue.then(() => applyTaskbarHidden(hidden, force))
    .catch((error) => ({ ok: false, hidden: taskbarHidden, error: error.message }));
  return taskbarChangeQueue;
}

async function applyTaskbarHidden(hidden, force) {
  if (quitting) return { ok: false, hidden: taskbarHidden };
  if (!force && taskbarHidden === !!hidden) return { ok: true, hidden: taskbarHidden };
  // 隐藏/显示任务栏是重活（实测 2.6~6.5 秒，Win11 的滑入滑出动画 + 改工作区），而常驻助手
  // 是单线程串行的：走助手的话，这段时间里用户的托盘点击/面板操作全都要排队，看起来就是
  // 「点了没反应」。所以这条命令故意绕过助手，单独开一个进程去跑，助手保持空闲。
  const result = await runDesktopIconsExeOnce(hidden ? 'taskbar-hide' : 'taskbar-show', [], 20000);
  if (!result.ok || result.out === 'FAILED' || result.out === 'NOTFOUND') {
    log('taskbar toggle failed', result.error || result.out);
    return { ok: false, hidden: taskbarHidden, error: result.error || result.out };
  }
  // 状态没变就不要动窗口：自动隐藏模式下 taskbar-query 会一直报 SHOWN，
  // 自愈逻辑每 10 秒“重新隐藏”一次；每次都重排一遍的话 Dock 会跟着上下跳 48px。
  const before = taskbarHidden;
  taskbarHidden = result.out === 'HIDDEN';
  if (before !== taskbarHidden) {
    dockLayoutKey = '';
    positionDock();
  }
  taskbarShownSince = 0;
  taskbarWorkAreaMismatchSince = 0;
  // Give Explorer time to finish its animation before the watcher probes it
  // again.  This also prevents the repair path from immediately re-entering.
  taskbarSettleUntil = Date.now() + 1400;
  log(`taskbar -> ${result.out}`);
  updateTrayMenu();
  return { ok: true, hidden: taskbarHidden };
}

// ---------------------------------------------------------------- Dock（替代任务栏）

const DOCK_HEIGHT = 460;
// Dock 窗口不是一个常驻 460px 的玻璃板：收起时只留“Dock 条 + 提示/放大余量”，
// 弹层打开才长高。整块 1431×460 的透明置顶窗口每帧都要合成，砍掉 3/4 面积
// 对桌面流畅度是实打实的收益。
let dockWinHeight = DOCK_HEIGHT;
let dockBarHeight = 98;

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
  // 原生弹层全程在动任务栏和工作区，这期间窗口位置一律不动：跟着算会把 Dock
  // 推上推下（任务栏出现时工作区矮 48px），用户看到的就是“整条 Dock 上下跳”。
  if (nativeTrayOpening || nativeTraySession) {
    clearTimeout(dockAnchorTimer);
    dockAnchorTimer = null;
    dockAnchorGeneration += 1;
    dockLayoutKey = '';
    return;
  }
  const display = dockDisplay();
  const bounds = dockBounds(display, dockItems.length, settings.dockIconSize, taskbarHidden);
  const height = Math.min(dockWinHeight, display.bounds.height);
  // dockBounds 的 460 是“画布上限”，实际窗口高度由 dockWinHeight 决定（底边不动）。
  if (bounds.height !== height) {
    bounds.y += bounds.height - height;
    bounds.height = height;
  }
  const key = JSON.stringify(bounds);
  const sameLayout = key === dockLayoutKey;
  if (sameLayout) {
    const actual = dockWin.getBounds();
    // Explorer may move a toolbar when its AppBar reservation changes without
    // emitting display-metrics-changed. A cached request is not proof that the
    // native window is still there. Allow mixed-DPI rounding by two DIP.
    if (['x', 'y', 'width', 'height'].every((axis) => Math.abs(actual[axis] - bounds[axis]) <= 2)) return;
  }
  dockLayoutKey = key;
  if (!sameLayout) dockWin.setBounds(bounds, false);
  // Windows may constrain a toolbar to the taskbar work area; correct once using
  // physical coordinates.  The helper call itself moves a native window, so
  // calling it for every intermediate resize/display event makes the Dock visibly
  // jump.  Debounce it until the requested layout has been stable for one frame.
  const generation = ++dockAnchorGeneration;
  clearTimeout(dockAnchorTimer);
  dockAnchorTimer = setTimeout(() => {
    dockAnchorTimer = null;
    if (quitting || nativeTrayOpening || nativeTraySession || generation !== dockAnchorGeneration || key !== dockLayoutKey || !dockWin || dockWin.isDestroyed()) return;
    const rect = screen.dipToScreenRect(dockWin, bounds);
    const handle = dockWin.getNativeWindowHandle().readBigUInt64LE().toString();
    dockAnchorQueue = dockAnchorQueue.then(async () => {
      // A newer layout may have arrived while an older helper call was queued.
      // Skip the stale correction before it can move the window back.
      if (quitting || nativeTrayOpening || nativeTraySession || generation !== dockAnchorGeneration || key !== dockLayoutKey || !dockWin || dockWin.isDestroyed()) return;
      const r = await runDesktopIconsExe('anchor-dock', [handle, String(rect.x), String(rect.y), String(rect.width), String(rect.height)], 2500);
      if (!r.ok || r.out !== 'OK') log('dock anchor failed', r.error || r.out);
      if (DEBUG_PORT && dockWin && !dockWin.isDestroyed()) log('dock anchor diagnostic:', JSON.stringify({ requested: bounds, physical: rect, actual: dockWin.getBounds(), taskbarHidden }));
    }).catch((error) => log('dock anchor failed', error.message));
  }, 70);
}

async function pollTaskWindows() {
  if (taskPollBusy || quitting) return;
  taskPollBusy = true;
  perfCount.taskPoll += 1;
  try {
    const result = await runDesktopIconsExe('task-windows', [], 4000);
    if (!result.ok) return;
    const list = JSON.parse(result.out);
    if (!Array.isArray(list)) return;
    taskWindows = list;
    const taskbarProbeInterval = taskbarShownSince || taskbarWorkAreaMismatchSince ? 1200 : 10000;
    if (!SAFE_MODE && settings.dockReplaceTaskbar && !trayFlyoutOpen && !taskbarProbeBusy && !nativeTrayOpening && !nativeTraySession && Date.now() > taskbarSettleUntil && Date.now() - lastTaskbarCheckAt > taskbarProbeInterval) {
      lastTaskbarCheckAt = Date.now();
      const taskbar = await runDesktopIconsExe('taskbar-query', [], 2000);
      if (taskbar.ok && taskbar.out === 'SHOWN') {
        taskbarWorkAreaMismatchSince = 0;
        if (!taskbarShownSince) taskbarShownSince = Date.now();
        // Do not fight a transient Explorer animation.  Two samples over
        // roughly a second are required before forcing the taskbar hidden.
        if (Date.now() - taskbarShownSince >= 1200) {
          taskbarShownSince = 0;
          await setTaskbarHidden(true, true);
        }
      } else if (taskbar.ok && taskbar.out === 'HIDDEN') {
        taskbarShownSince = 0;
        const areaResult = await runDesktopIconsExe('workarea-query', [], 2000);
        try {
          const area = JSON.parse(areaResult.out);
          // 只修复确认持续存在的工作区变化，不再重跑任务栏显隐/AppBar 切换。
          // 托盘宿主必须转发 AppBar 消息，否则隐藏状态下也会一直恢复 72px 预留。
          const mismatch = area.left !== 0 || area.top !== (area.topbarInset || 0) || area.right !== area.width || area.bottom !== area.height;
          if (!mismatch) {
            taskbarWorkAreaMismatchSince = 0;
          } else if (!taskbarWorkAreaMismatchSince) {
            taskbarWorkAreaMismatchSince = Date.now();
          } else if (Date.now() - taskbarWorkAreaMismatchSince >= 1200) {
            taskbarWorkAreaMismatchSince = 0;
            const repaired = await runDesktopIconsExe('workarea-repair', [], 1200);
            taskbarSettleUntil = Date.now() + 1400;
            if (!repaired.ok || !/^(FULL|SKIP)$/.test(repaired.out)) log('work area repair failed', repaired.error || repaired.out);
          }
        } catch (_) { /* helper unavailable during an update */ }
      } else {
        taskbarShownSince = 0;
        taskbarWorkAreaMismatchSince = 0;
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

/**
 * 任务栏窗口轮询：可见时才用 1s（点 Dock 后反应更快），
 * Dock 收起且无人交互时退到 2.6s，避免空闲时每秒都去枚举窗口。
 */
function scheduleTaskPoll(delay) {
  clearTimeout(taskPollTimer);
  taskPollTimer = setTimeout(async () => {
    taskPollTimer = null;
    if (quitting) return;
    await pollTaskWindows();
    // 只在 Dock 可见时低频读取未读快照；连续失败后退避，避免反复占用助手。
    if (dockVisible || dockPopoverOpen) pollAttention();
    const busy = dockVisible || dockPopoverOpen || dockMenuOpen || trayFlyoutOpen;
    scheduleTaskPoll(busy ? 1000 : 2600);
  }, delay == null ? 1200 : delay);
}

function createDockWindow() {
  if (dockWin && !dockWin.isDestroyed()) return;
  const area = dockDisplay().bounds;
  const width = Math.min(1000, area.width - 40);
  const height = dockCollapsedHeight();
  dockWinHeight = height;
  dockWin = new BrowserWindow({
    width,
    height,
    x: area.x + Math.round((area.width - width) / 2),
    y: area.y + area.height - height,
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
  // 渲染层的显隐只认 'dock:visibility' 这一条消息，而主进程只记“发过没”
  // （dockVisibilitySent）。只要窗口被系统/别的流程 hide 了一次而消息没补上，
  // 两边就会脱钩：主进程以为 Dock 在，渲染层 body 还挂着 hidden —— 表现就是
  // “Dock 不见了，但鼠标到底边又没反应”。这里直接以窗口真实事件为准做同步。
  dockWin.on('show', () => {
    dockVisible = true;
    dockTransitionUntil = Date.now() + 520;
    dockVisibilitySent = true;
    if (dockWin && !dockWin.isDestroyed()) {
      try { dockWin.webContents.send('dock:visibility', true); } catch (_) { /* ignore */ }
    }
    // 用户正看着 Dock：顺手把“有没有新消息”刷一次，红点不用等下一轮轮询才出现。
    pollAttention(true);
  });
  dockWin.on('hide', () => {
    dockVisible = false;
    dockTransitionUntil = 0;
    dockVisibilitySent = false;
    if (dockWin && !dockWin.isDestroyed()) {
      try { dockWin.webContents.send('dock:visibility', false); } catch (_) { /* ignore */ }
    }
  });
  dockWin.on('closed', () => { dockWin = null; dockVisible = false; });
  // Correct an unsolicited native move using the same debounced anchor.
  // Repeating setBounds here would let Chromium's work-area clamp fight us.
  dockWin.on('move', () => { if (!quitting) positionDock(); });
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
  return mergeDockItems(settings.dockPins, catalog, taskWindows, appTargets.resolve, dockItems)
    .map((item) => ({ ...item, icon: item.icon || dockIconCache.get(item.path) || dockIconCache.get(item.exe) || FALLBACK_ICON }));
}

// Dock 内容变更比对：只比“看得见”的字段。整条 JSON.stringify 会把每个条目的
// 10~30KB 图标 base64 一起序列化（17 条 ≈ 200~500KB），每 1.2s 一次纯属浪费。
function dockItemsKey(items) {
  let out = '';
  for (const item of items) {
    out += (item.path || '') + '\u0001'
      + (item.exe || '') + '|' + (item.appId || '') + '|'
      + (item.pinned ? 'p' : '') + (item.running ? 'r' : '') + (item.active ? 'a' : '')
      + '|' + (item.windows ? item.windows.length : 0)
      + '|' + (item.icon ? `${item.icon.length}:${item.icon.slice(-20)}` : '0')
      + '\u0002';
  }
  return out;
}

function refreshDock() {
  if (!dockWin || dockWin.isDestroyed()) return;
  dockItems = computeDockItems();
  positionDock();
  const key = dockItemsKey(dockItems);
  if (key !== dockContentKey) {
    dockContentKey = key;
    perfCount.items += 1;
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
    // moveTop() = SetWindowPos(HWND_TOPMOST)。watcher 每次 tick 都调 showDock()，
    // 于是鼠标停在底部时会以 6~12Hz 持续重排窗口 Z 序，DWM 合成器跟着重建，
    // 这是“Dock 一出来整机就发飘”的主因之一。改成节流到 1.2s 一次。
    if (Date.now() - dockRaiseAt > 1200) {
      dockRaiseAt = Date.now();
      perfCount.raise += 1;
      try { dockWin.moveTop(); } catch (_) { /* ignore */ }
    }
    if (!dockVisibilitySent) {
      dockTransitionUntil = Date.now() + 520;
      dockVisibilitySent = true;
      dockWin.webContents.send('dock:visibility', true);
    }
    return;
  }
  // 窗口可能被系统/上个流程隐藏但状态残留，这里自愈
  dockVisible = false;
  positionDock();
  dockWin.showInactive();
  dockRaiseAt = Date.now();
  dockTransitionUntil = Date.now() + 520;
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

// 收起状态下窗口要留的高度：Dock 条本身 + 上方 tooltip（bottom:100%+10px）、
// 放大镜最多 ~1.55 倍溢出、以及 .dock-status 提示条（bottom:140px）的余量。
function dockCollapsedHeight() {
  const bar = Number(dockBarHeight) > 40 ? Number(dockBarHeight) : 98;
  return Math.max(190, Math.min(DOCK_HEIGHT, Math.ceil(bar) + 100));
}

function resizeDockForPopover(open) {
  // 系统控制面板内容变多（9 个快捷块 + 媒体 + 亮度 + 音量 + 底栏），460px 画布装不下。
  // 弹层打开时把画布往上加高，窗口底边保持不动，Dock 条位置不变；关闭后收回收起高度。
  const want = !!open && dockVisible;
  if (!dockWin || dockWin.isDestroyed()) return;
  const display = dockDisplay();
  const area = taskbarHidden ? display.bounds : display.workArea;
  const height = want ? Math.min(720, Math.max(190, area.height - 24)) : dockCollapsedHeight();
  dockTall = want;
  if (height === dockWinHeight) return;
  dockWinHeight = height;
  dockLayoutKey = '';
  positionDock();
}

// 原生托盘会话：用户点 Dock 的托盘按钮时，把真任务栏临时请回屏幕底部，
// 再用真实鼠标点击「显示隐藏的图标」，让系统自己的弹层弹出来。
//
// 为什么要绕这一圈（2026-11-04 实测，四组实验）：
//   任务栏被我们隐藏之后，弹层窗口 IsWindowVisible 可以是 true、GetWindowRect 也报在
//   屏内 (1962,1237,351x291)，但 explorer 不把它合成到桌面 —— 屏幕上什么都看不到，
//   而我们裁剪取图标又能成功（说明它确实在自己的离屏合成层里画）。
//   cloak 任务栏 / layered+alpha=0 / SW_SHOWNA / UIA Invoke / 真实鼠标点击，全部一样看不见。
//   唯一有效做法是让 Shell_TrayWnd 真正显示在屏幕上，并且让它成为前台窗口
//   （不前台化的话 shell 会在几百毫秒内把它重新藏起来，因为前台是全屏窗口）。
function parseHelperJson(out) {
  const text = String(out || '').trim();
  const start = text.indexOf('{');
  if (start < 0) return null;
  try {
    return JSON.parse(text.slice(start, text.lastIndexOf('}') + 1));
  } catch (_) {
    return null;
  }
}

function startNativeTrayWatch() {
  if (trayStateTimer) clearInterval(trayStateTimer);
  let misses = 0;
  trayStateTimer = setInterval(async () => {
    if (!nativeTraySession) {
      clearInterval(trayStateTimer);
      trayStateTimer = null;
      return;
    }
    const res = await runDesktopIconsExe('tray-state', [], 2500);
    if (res.ok && String(res.out || '').startsWith('VISIBLE')) {
      misses = 0;
      // 兜底：用户可能把弹层忘了关。真任务栏一直露着不是我们要的常态，两分钟自动收起。
      if (Date.now() - (nativeTraySession ? nativeTraySession.at : 0) > 120000) dismissNativeTraySession('timeout');
      return;
    }
    // 弹层打开/重排的瞬间可能有一两帧读不到，连读两次都没了才算用户关掉了。
    misses += 1;
    if (misses >= 2) dismissNativeTraySession('flyout closed');
  }, 450);
}

async function dismissNativeTraySession(reason) {
  if (!nativeTraySession || nativeTrayClosing) return;
  nativeTrayClosing = true;
  trayFlyoutOpen = false;
  trayFlyoutRect = null;
  if (trayStateTimer) {
    clearInterval(trayStateTimer);
    trayStateTimer = null;
  }
  // 关闭期间保留会话标记，避免后台查询和定位占用恢复流程；收尾完成后再恢复轮询。
  const res = await runDesktopIconsExe('native-tray', ['close'], 6000);
  nativeTraySession = null;
  nativeTrayClosing = false;
  taskbarSettleUntil = Date.now() + 2500;
  log('native tray closed:', reason, String(res.out || res.error || '').trim());  if (dockWin && !dockWin.isDestroyed()) {
    dockLayoutKey = '';
    positionDock();
    // 不在这里 showDock()：光标可能早就离开底边了，让 watcher 按真实光标位置决定。
  }
}

async function openNativeTray() {
  if (nativeTraySession) return { ok: true, already: true };
  if (nativeTrayOpening) return { ok: false, error: '系统托盘正在打开，请稍候' };
  if (!dockWin || dockWin.isDestroyed()) return { ok: false, error: 'Dock 窗口不可用' };
  nativeTrayOpening = true;
  clearTimeout(dockAnchorTimer);
  dockAnchorTimer = null;
  dockAnchorGeneration += 1;
  // 弹层和真任务栏都要用屏幕底部这块地方，先把 Dock 收起来，免得挡住或抢点击。
  try {
    dockWin.setIgnoreMouseEvents(true, { forward: true });
    dockWin.hide();
  } catch (_) {
    /* ignore */
  }
  let res;
  let payload = null;
  try {
    // 先等已有的只读 UIA 查询结束，避免它占用串行助手，挤占原生托盘的打开超时。
    for (let waited = 0; waited < 3000 && taskbarProbeBusy; waited += 80) {
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    // 实测「重启后的第一次」有约三分之一概率点不到任务栏的溢出箭头（那一刻任务栏刚被
    // ShowWindow 出来，Win11 的滑入动画会让箭头坐标还在变），第二次就稳。失败重试一次，
    // 比退回自绘面板要好——用户要的就是系统那个弹层。
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      res = await runDesktopIconsExe('native-tray', ['open'], 9000);
      payload = parseHelperJson(res.out);
      if (res.ok && payload && payload.ok === true) break;
      const reason = (payload && payload.error) || res.error || '';
      if (attempt === 1) {
        log('native tray retry after:', reason || 'unknown');
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
    }
  } finally {
    nativeTrayOpening = false;
    // 失败时任务栏可能停在中间状态，先把自愈压住 2.5 秒，别让两边互相拉扯。
    taskbarSettleUntil = Date.now() + 2500;
  }
  if (!res.ok || !payload || payload.ok !== true) {
    const error = (payload && payload.error) || res.error || String(res.out || '').trim() || 'unknown';
    log('native tray failed:', error);
    try {
      positionDock();
      showDock();
    } catch (_) {
      /* ignore */
    }
    return { ok: false, error };
  }
  nativeTraySession = { at: Date.now(), fgSaved: payload.fgSaved || 0 };
  trayFlyoutOpen = true;
  trayFlyoutRect = null;
  startNativeTrayWatch();
  log('native tray opened:', String(res.out || '').trim());
  return { ok: true, rect: payload.flyRect || null };
}

// 「应用在请求注意」（QQ/微信来消息时任务栏按钮变红）在 UIA 里表现为任务栏按钮的
// HelpText 变成「已请求注意」。窗口自身的 UIA 读不到这个状态，只能读任务栏按钮；
// 只读取当前 UIA 树；任务栏隐藏且树不可用时保留旧状态，避免后台刷新唤起 Windows 任务栏。
// 系统自带应用在任务栏按钮里用的是中文名（「记事本 - 1 个运行窗口」），但快捷方式
// 常常是英文名（Notepad.lnk）。这里做一层中英别名归一，两边都过同一个函数才能对上。
const ATTENTION_ALIASES = new Map([
  ['记事本', 'notepad'],
  ['文件资源管理器', 'explorer'],
  ['资源管理器', 'explorer'],
  ['终端', 'windowsterminal'],
  ['计算器', 'calculator'],
  ['画图', 'mspaint'],
  ['照片', 'photos'],
  ['媒体播放器', 'mediaplayer'],
  ['设置', 'systemsettings'],
  ['微信', 'wechat'],
  ['火绒安全软件', 'huorong'],
]);

function attentionMatchKey(text) {
  const key = String(text || '')
    .split(' - ')[0]
    .replace(/\s+/g, '')
    .toLowerCase();
  return ATTENTION_ALIASES.get(key) || key;
}

function attentionPathsFrom(entries) {
  const names = new Map();
  const exes = new Map();
  for (const entry of entries) {
    if (!entry) continue;
    // C# 侧 `attentions` 是名字数组，`buttons` 是对象数组，两种都吃。
    const raw = typeof entry === 'string' ? entry : entry.name;
    const key = attentionMatchKey(raw);
    if (key) names.set(key, true);
    const appid = typeof entry === 'string' ? '' : String(entry.appid || '');
    if (/[\\/]/.test(appid)) exes.set(path.basename(appid).toLowerCase(), true);
  }
  const paths = [];
  for (const item of dockItems) {
    if (!item || !item.path) continue;
    const nameKey = attentionMatchKey(item.name);
    const exeKey = item.exe ? path.basename(item.exe).toLowerCase() : '';
    if ((nameKey && names.has(nameKey)) || (exeKey && exes.has(exeKey))) paths.push(item.path);
  }
  return paths;
}

async function pollAttention(force) {
  if (SAFE_MODE || !dockWin || dockWin.isDestroyed()) return;
  if (taskbarProbeBusy || trayFlyoutOpen || nativeTrayOpening || nativeTraySession) return;
  const now = Date.now();
  if (now < attentionState.offUntil) return;
  if (!force && now - attentionState.at < ATTENTION_POLL_MS) return;
  attentionState.at = now;
  taskbarProbeBusy = true;
  let res;
  try {
    res = await runDesktopIconsExe('attention', [], 4000);
  } finally {
    taskbarProbeBusy = false;
  }
  if (!res.ok) {
    attentionState.failures += 1;
    // 前台是全屏窗口时 Windows 会把任务栏按住不让它出现，读不到任务栏按钮是正常现象。
    // 前几次只当这轮没读到，连续失败多次才退避 5 分钟，避免日志刷屏。
    if (attentionState.failures >= 3) {
      attentionState.offUntil = now + 5 * 60 * 1000;
      attentionState.failures = 0;
      log('attention poll disabled:', String(res.error || res.out || '').trim());
    }
    return;
  }
  attentionState.failures = 0;
  const payload = parseHelperJson(res.out);
  if (!payload || payload.ok === false) return;
  // 隐藏或全屏状态下，Shell 可能不提供按钮树。助手只读当前快照，不能为此唤起任务栏。
  // 读不到数据时保留上一轮红点并退避，避免把“不可读”当成“没有未读”。
  if (payload.unreadable === true || (Array.isArray(payload.buttons) && payload.buttons.length === 0 && !Array.isArray(payload.attentions))) {
    attentionState.offUntil = Date.now() + ATTENTION_UNREADABLE_BACKOFF_MS;
    return;
  }
  const entries = Array.isArray(payload.buttons) && payload.buttons.length
    ? payload.buttons.filter((button) => button && button.attention)
    : (Array.isArray(payload.attentions) ? payload.attentions : []);
  const paths = attentionPathsFrom(entries);
  const changed = paths.length !== attentionState.paths.length || paths.some((value) => attentionState.paths.indexOf(value) < 0);
  attentionState.paths = paths;
  if (changed) {
    log('attention ->', paths.length ? paths.map((value) => path.basename(value)).join(', ') : 'none');
    try {
      dockWin.webContents.send('dock:attention', paths);
    } catch (_) {
      /* ignore */
    }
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
  if (settings && !settings.dockAutoHide && !settings.dockSmartHide && !quitting) return;
  dockVisible = false;
  dockPopoverOpen = false;
  dockInteractive = false;
  dockBusy = false;
  dockDragging = false;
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

function smartDockOccluded() {
  if (!settings.dockSmartHide || !dockWin || dockWin.isDestroyed()) return false;
  const b = dockWin.getBounds();
  const local = dockBarRegion || { center: 0, width: b.width, height: dockBarHeight, bottom: 8 };
  const bar = { x: b.x + b.width / 2 + local.center - local.width / 2,
    y: b.y + b.height - local.bottom - local.height, width: local.width, height: local.height };
  const snapshot = INTEGRATION_TEST && dockTestOcclusion;
  const rawWindows = snapshot ? snapshot.windows : taskWindows;
  const foreground = snapshot ? snapshot.foreground : desktopShell ? desktopShell.occlusionContext() : {};
  const signature = [foreground.h, foreground.desktop, foreground.m, foreground.overlay,
    foreground.x, foreground.y, foreground.width, foreground.height, bar.x, bar.y, bar.width, bar.height].join('/');
  if (dockOcclusionCache && dockOcclusionCache.windows === rawWindows && dockOcclusionCache.signature === signature) return dockOcclusionCache.occluded;
  const toDip = w => {
    if (![w.x, w.y, w.width, w.height].every(Number.isFinite)) return w;
    return { ...w, ...screen.screenToDipRect(null, { x: w.x, y: w.y, width: w.width, height: w.height }) };
  };
  const windows = dockOcclusionCache && dockOcclusionCache.windows === rawWindows ? dockOcclusionCache.dipWindows : rawWindows.map(toDip);
  const occluded = dockOccluded(bar, windows, toDip(foreground));
  dockOcclusionCache = { windows: rawWindows, signature, dipWindows: windows, occluded };
  return occluded;
}

function startDockWatcher() {
  clearInterval(dockPollTimer);
  dockPollTimer = setInterval(() => {
    if (!dockWin || dockWin.isDestroyed()) return;
    perfCount.tick += 1;
    // 原生托盘弹层开着的时候，Dock 必须让开：真任务栏已经请回底部，Dock 浮在上面
    // 会挡住托盘区和弹层。这段时间不显示也不收起 Dock，等弹层关掉再由 dismiss 收尾。
    // 原生弹层期间 Dock 既不该显示也不该收起。nativeTrayOpening 也要挡：open 里先把
    // Dock 藏起来、再让 C# 去点任务栏的溢出箭头，如果这 1~2 秒内 watcher 又把 Dock 显示
    // 回来（光标就停在底边），我们的置顶透明窗口正好盖住箭头，点击就落到空处了。
    if (nativeTrayOpening || nativeTraySession) return;
    const panelOpen = !!(win && !win.isDestroyed() && win.isVisible());
    const pt = INTEGRATION_TEST && dockTestOcclusion ? dockTestOcclusion.pointer : screen.getCursorScreenPoint();
    // 触发判定按“光标所在显示器”的底边算，多显示器各屏都能呼出。
    const display = screen.getDisplayNearestPoint(pt) || dockDisplay();
    const area = display.bounds;
    const bottom = taskbarHidden ? area.y + area.height : display.workArea.y + display.workArea.height;
    const nearBottom = pt.x >= area.x && pt.x < area.x + area.width && pt.y >= bottom - 3 && pt.y < bottom;
    // When following the cursor, a visible Dock must move with the pointer
    // across monitors too.  Previously this was only recalculated on show,
    // leaving the Dock stranded on the previous display until another refresh.
    if (settings.dockFollowCursor && dockVisible && !dockPopoverOpen && !dockMenuOpen && !trayFlyoutOpen) {
      const displayId = String(display.id);
      if (String(dockLiveDisplayId || '') !== displayId) {
        dockLiveDisplayId = displayId;
        dockLayoutKey = '';
        positionDock();
      }
    }
    let insideDock = false;
    let dockBoundsNow = null;
    if (dockWin.isVisible()) {
      try {
        const b = dockWin.getBounds();
        dockBoundsNow = b;
        if (dockVisible) {
          insideDock = dockHitRegions.some((r) => pt.x >= b.x + r.x && pt.x < b.x + r.x + r.width && pt.y >= b.y + r.y && pt.y < b.y + r.y + r.height);
        }
        // During the renderer's reveal transition getBoundingClientRect() can
        // still contain the old translateY(130%) value.  The native window is
        // stable, so use its lower portion as a conservative fallback while the
        // layout settles.  This prevents a visible Dock from being hidden just
        // because its first region report arrived one frame late.
        const barTop = b.y + Math.max(0, b.height - Math.max(56, dockBarHeight) - 42);
        if (!insideDock && (!dockHitRegions.length || Date.now() < dockTransitionUntil) && pt.x >= b.x && pt.x < b.x + b.width && pt.y >= barTop && pt.y < b.y + b.height) insideDock = true;
        // 渲染层上报有延迟：刚弹出时可能还没拿到命中区域，这时按“屏幕底边”
        // 兜底接管鼠标，否则第一下点击会穿到后面的窗口上。
        if (!insideDock && pt.x >= area.x && pt.x < area.x + area.width && pt.y >= bottom - 12) insideDock = true;
        // A visibility message starts a 220ms CSS transition.  Hold the Dock
        // open for that short period so stale hit regions cannot schedule a
        // hide before the new geometry is reported.
        if (!insideDock && Date.now() < dockTransitionUntil) insideDock = true;
      } catch (_) { /* ignore */ }
    }
    // toolbar + focusable:false 的窗口收不到转发来的 mousemove，页面自己永远
    // 不会报告“鼠标进来了”。交互开关必须由这里根据渲染层上报的命中区域决定，
    // 否则窗口一直处于忽略鼠标状态，Dock 看着在、点哪儿都没反应。
    const shouldInteract = dockVisible && (insideDock || dockPopoverOpen || dockBusy || dockMenuOpen || dockDragging);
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
    if (dockPopoverOpen && dockVisible && !dockKeyboardMode && !insideDock && !overTrayFlyout && !dockMenuOpen) {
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
    const keepVisible = settings.dockSmartHide ? !smartDockOccluded() : !settings.dockAutoHide;
    if (keepVisible || dockBusy || dockDragging || dockKeyboardMode || panelOpen || nearBottom || insideDock || overTrayFlyout || trayFlyoutOpen || dockPopoverOpen || dockMenuOpen) {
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
    // 从 150ms 提到 80ms：光标贴到底边到 Dock 弹出的延迟原来最多 150ms，
    // 加上这段轮询的粗糙粒度就是“鼠标到底了 Dock 才慢慢出来”的来源。
  }, 80);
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

// 面板是整屏透明窗口 + 一个完整渲染进程，常驻着要 110MB 左右的工作集。
// 隐藏超过 PANEL_TEARDOWN_MS 就把窗口 Destroy 掉，把渲染进程还给系统，
// 下次呼出时再重建（重建 + 渲染 122 条大约 300~500ms，可以接受）。
// 窗口销毁后 win 会被 'closed' 回调置空，所以这里要允许「没有窗口」的状态。
// --panel-teardown-ms=8000 可以临时调短（内存测量/调试用）。
const PANEL_TEARDOWN_ARG = process.argv.find((arg) => arg.startsWith('--panel-teardown-ms='));
const PANEL_TEARDOWN_MS = PANEL_TEARDOWN_ARG
  ? Math.max(1000, Number(PANEL_TEARDOWN_ARG.split('=')[1]) || 0)
  : 60 * 1000;
let panelTeardownTimer = null;

function schedulePanelTeardown() {
  clearTimeout(panelTeardownTimer);
  panelTeardownTimer = null;
  // 截图/集成测试/安全模式需要窗口一直在，别拆
  if (SAFE_MODE || INTEGRATION_TEST || quitting) return;
  panelTeardownTimer = setTimeout(() => {
    panelTeardownTimer = null;
    if (quitting || !win || win.isDestroyed() || win.isVisible()) return;
    if (modalOpen || nativeDialogOpen) { schedulePanelTeardown(); return; }
    perfCount.panelTeardown = (perfCount.panelTeardown || 0) + 1;
    log('panel teardown (hidden for', Math.round(PANEL_TEARDOWN_MS / 1000), 'sec)');
    win.destroy();
  }, PANEL_TEARDOWN_MS);
}

function showPanel() {
  if (!win || win.isDestroyed()) {
    // 窗口已被回收：重建一个，等首帧画好再走正常的显示流程
    log('showPanel (recreating window)');
    createWindow();
    if (!win) return;
    let shown = false;
    const again = () => {
      if (shown) return;
      shown = true;
      if (win && !win.isDestroyed()) showPanel();
    };
    win.once('ready-to-show', again);
    setTimeout(again, 1200);
    return;
  }
  clearTimeout(panelTeardownTimer);
  panelTeardownTimer = null;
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
  schedulePanelTeardown();
  hideDock();
}

function togglePanel() {
  // 窗口可能已经被空闲回收（见 schedulePanelTeardown），这时必须走重建分支，
  // 否则热键会「按了没反应」。
  if (!win || win.isDestroyed()) { showPanel(); return; }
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
  // IPC callers may pass an empty/invalid value while a renderer is closing.
  // Normalize once and use the same safe object for change detection below;
  // otherwise `undefined`/`null` is saved and then throws on `patch.foo`.
  const change = patch && typeof patch === 'object' && !Array.isArray(patch) ? patch : {};
  let next = settingsMod.normalize(change, settings);
  next = settingsMod.saveSettings(DATA_DIR, next);
  settings = next;

  if (typeof change.autoLaunch === 'boolean' && change.autoLaunch !== prev.autoLaunch) {
    applyAutoLaunch(change.autoLaunch);
  }
  if (typeof change.hideDesktopIcons === 'boolean' && change.hideDesktopIcons !== prev.hideDesktopIcons && change.hideDesktopIcons !== iconsHidden) {
    await applyIconsHidden(change.hideDesktopIcons);
  }
  if (settings.dockReplaceTaskbar !== prev.dockReplaceTaskbar && !SAFE_MODE) {
    const result = await setTaskbarHidden(settings.dockReplaceTaskbar, true);
    if (!result.ok) {
      settings = settingsMod.saveSettings(DATA_DIR, { ...settings, dockReplaceTaskbar: prev.dockReplaceTaskbar });
      send('vault:toast', '任务栏切换失败：' + result.error);
    }
  }
  if (settings.trayPanel !== prev.trayPanel) {
    const generation = ++trayModeGeneration;
    trayListCache = { at: 0, items: [] };
    if (!SAFE_MODE) {
      const mode = settings.trayPanel;
      // A quick host → custom → host change must finish stopping the old
      // host before starting the next one. Capture each requested transition.
      trayModeChangeQueue = trayModeChangeQueue.catch(() => {}).then(async () => {
        if (nativeTraySession) await dismissNativeTraySession('tray mode changed');
        if (prev.trayPanel === 'host') await runDesktopIconsExe('tray-host', ['stop'], 6000);
        if (mode === 'host') {
          const result = await runDesktopIconsExe('tray-host', ['start'], 6000);
          const payload = parseHelperJson(result.out);
          if ((!result.ok || !payload || !payload.ok) && generation === trayModeGeneration && settings.trayPanel === mode) {
            settings = settingsMod.saveSettings(DATA_DIR, { ...settings, trayPanel: 'native' });
            send('vault:toast', '托盘宿主启动失败，已切回系统原生托盘');
          }
        }
      });
      await trayModeChangeQueue;
    }
  }
  send('vault:settings-changed', settings);
  if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:settings', settings);
  if (desktopShell) await desktopShell.sync();
  refreshDock();
  if (!settings.dockAutoHide || settings.dockSmartHide) showDock();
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

/** Resolve a direct executable or associate an AppsFolder shortcut by package identity. */
function resolveAppExe(itemPath) {
  const target = appTargets.resolve(itemPath);
  return target.appId ? taskWindows.find(w => String(w.appId || '').toLowerCase() === target.appId.toLowerCase())?.exe || '' : target.exe || '';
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

async function closeManagedWindow(target, reducedMotion = false) {
  const window = typeof target === 'object' && target ? target : { h: target };
  const hwnd = String(window.h || '');
  if (!hwnd) return { ok: false, error: '窗口已失效' };
  if (!window.exe) return { ok: false, error: '窗口信息已更新，请重新打开列表再试' };
  if (closeActionForExecutable(window.exe) === 'minimize') {
    const result = desktopShell
      ? await desktopShell.minimize(window, '', !!reducedMotion)
      : await runDesktopIconsExeOnce('minimize-window', [hwnd], 1600);
    return { ok: !!result.ok, keptRunning: true,
      error: result.ok ? undefined : result.error || result.out || '微信窗口无法最小化' };
  }
  const result = await runDesktopIconsExe('close-window', [hwnd]);
  const ok = result.ok && (result.out === 'OK' || result.out === 'NOWINDOW');
  return { ok, error: ok ? undefined : '未能关闭窗口，请检查应用是否有权限限制或未处理的对话框。' };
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
/** 由“快捷方式名”找出托盘里对应图标的真实名字；找不到返回空串（别去猜） */
function findTrayNameForItem(name) {
  const items = trayListCache.items || [];
  if (!items.length) return '';
  const norm = (value) => String(value || '').toLowerCase().replace(/\s+/g, '');
  const wanted = norm(name);
  if (!wanted) return '';
  const aliases = [
    [/weixin|wechat|微信/, ['微信', 'weixin', 'wechat']],
    [/^qq|qq/, ['qq']],
    [/火绒|huorong|hips/, ['火绒']],
    [/bilibili|哔哩/, ['哔哩', 'bilibili']],
    [/baidu|网盘/, ['百度']],
    [/dingtalk|钉钉/, ['钉钉']],
    [/chatgpt|codex/, ['chatgpt']],
    [/rustdesk/, ['rustdesk']],
    [/claude/, ['claude']],
    [/harness/, ['harness']],
    [/nvidia|geforce/, ['nvidia']],
    [/vmware|虚拟机/, ['虚拟机', 'vmware']],
    [/wps|云盘/, ['wps']],
  ];
  for (const item of items) {
    const candidates = [item.t, item.n, item.label].map(norm).filter(Boolean);
    // 先精确匹配，再前缀匹配（快捷方式名常是托盘 tooltip 的开头）
    for (const candidate of candidates) {
      if (candidate === wanted) return item.n || item.t || item.label;
    }
    for (const candidate of candidates) {
      if (wanted.length >= 2 && (candidate.startsWith(wanted) || wanted.startsWith(candidate))) {
        return item.n || item.t || item.label;
      }
    }
  }
  for (const [pattern, words] of aliases) {
    if (!pattern.test(wanted)) continue;
    for (const item of items) {
      const text = norm([item.t, item.n, item.label].filter(Boolean).join(' '));
      if (words.some((word) => text.includes(word))) return item.n || item.t || item.label;
    }
  }
  return '';
}

async function restoreFromTrayIfHidden(itemPath, exe) {
  const listed = await runDesktopIconsExe('windows', [exe], 1500);
  if (!listed.ok || !listed.out) return false;
  let wins;
  try { wins = JSON.parse(listed.out); } catch (_) { return false; }
  if (!Array.isArray(wins) || !wins.length) return false;
  if (wins.some(isUsableWindow)) return false; // 还有用户看得见的窗口，走 activate
  const name = path.basename(itemPath, path.extname(itemPath)).trim();
  if (!name) return false;
  // 托盘里根本没有这个应用的图标时不要硬点：旧逻辑拿“快捷方式名字”当托盘名去匹配，
  // 匹配不到也要等满 3 秒才失败，DevEco Studio 这类压根没有托盘图标的应用每次
  // 点击都要白等一轮。现在先用托盘清单确认它确实在托盘里。
  const trayName = findTrayNameForItem(name);
  if (!trayName) {
    log('no tray icon for', name, '— skip tray restore');
    return false;
  }
  const res = await runDesktopIconsExe('tray-click', [trayName], 6000);
  const out = String((res && res.out) || '');
  const delivered = res && res.ok && (/^(INVOKED|CLICKED)/.test(out) || (out.startsWith('{') && /"ok"\s*:\s*true/.test(out)));
  if (!delivered) {
    log('tray-click failed for', trayName, out || (res && res.error));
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
    nativeHandle: dockWin.getNativeWindowHandle().readBigUInt64LE().toString(), visible: dockVisible, interactive: dockInteractive,
    smartHide: { enabled: settings.dockSmartHide, occluded: smartDockOccluded() },
    desktopShell: desktopShell ? desktopShell.diagnostic() : null }));
  if (INTEGRATION_TEST) handle('dock:test-occlusion', snapshot => {
    const physical = w => w && [w.x, w.y, w.width, w.height].every(Number.isFinite) ?
      { ...w, ...screen.dipToScreenRect(null, { x: w.x, y: w.y, width: w.width, height: w.height }) } : w;
    dockTestOcclusion = snapshot ? { windows: snapshot.windows.map(physical), foreground: physical(snapshot.foreground || {}),
      pointer: snapshot.pointer || { x: dockDisplay().bounds.x + 4, y: dockDisplay().bounds.y + 60 } } : null;
    dockOcclusionCache = null;
    return { ok: true };
  });
  if (INTEGRATION_TEST) handle('dock:test-displace', async () => {
    const bounds = dockWin.getBounds();
    const rect = screen.dipToScreenRect(dockWin, { ...bounds, y: bounds.y - 48 });
    const handle = dockWin.getNativeWindowHandle().readBigUInt64LE().toString();
    return runDesktopIconsExe('anchor-dock', [handle, String(rect.x), String(rect.y), String(rect.width), String(rect.height)], 2500);
  });
  handle('dock:settings', () => settings);
  for (const action of ['list', 'open']) ipcMain.handle('dock:folder-' + action, async (event, ...args) => {
    if (!dockWin || dockWin.isDestroyed() || event.sender !== dockWin.webContents) return { ok: false, error: '无效的请求来源' };
    try { return await folderStack[action](...args); }
    catch (error) {
      const message = ['EACCES', 'EPERM'].includes(error.code) ? '没有权限读取此文件夹' :
        ['ENOENT', 'ENOTDIR'].includes(error.code) ? '文件或文件夹已移动或删除' : error.message;
      return { ok: false, error: message };
    }
  });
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
    perfCount.regions += 1;
    // 收起高度按渲染层报上来的 Dock 条真实高度算（图标尺寸/缩放变了也跟着变）。
    const bar = next.length ? Number(next[0].height) : 0;
    if (bar > 40 && dockVisible && dockWin && !dockWin.isDestroyed()) {
      const b = dockWin.getBounds(), r = next[0];
      const bottom = b.height - r.y - r.height;
      if (bottom >= 0 && bottom < 32) dockBarRegion = { center: r.x + r.width / 2 - b.width / 2, width: r.width, height: r.height, bottom };
    }
    if (bar > 40 && Math.abs(bar - dockBarHeight) > 1) {
      dockBarHeight = bar;
      if (!dockTall) {
        const want = dockCollapsedHeight();
        if (Math.abs(want - dockWinHeight) > 4) {
          dockWinHeight = want;
          dockLayoutKey = '';
          positionDock();
        }
      }
    }
  });
  handle('dock:pin', async (itemPath, pinned) => {
    const item = dockItems.find((i) => i.path === itemPath);
    if (!item) return { ok: false, error: '应用已关闭，请刷新后重试' };
    const pins = settings.dockPins.filter((p) => p !== itemPath);
    if (pinned) pins.push(itemPath);
    await updateSettings({ dockPins: pins, dockPinsInitialized: true });
    return { ok: true };
  });
  // Explorer drops may contain shortcuts, files or folders outside the desktop
  // catalog. Keep the original path (and shortcut arguments) and extract its
  // icon immediately so a newly pinned item never waits for a task-window poll.
  handle('dock:pin-paths', async (paths, before) => {
    if (!Array.isArray(paths) || !paths.length || paths.length > 128) return { ok: false, error: '请选择要固定的文件、文件夹或快捷方式' };
    const valid = [];
    const seen = new Set();
    for (const value of paths) {
      if (typeof value !== 'string' || !path.isAbsolute(value)) continue;
      const target = path.normalize(value);
      const id = target.toLowerCase();
      if (seen.has(id)) continue;
      try { await fs.promises.access(target); } catch (_) { continue; }
      seen.add(id);
      valid.push(target);
      try {
        const source = iconSourceFor({ path: target, kind: 'shortcut', ext: path.extname(target).toLowerCase() });
        dockIconCache.set(target, (await app.getFileIcon(source, { size: 'large' })).toDataURL());
      } catch (_) { dockIconCache.set(target, FALLBACK_ICON); }
    }
    if (!valid.length) return { ok: false, error: '文件已不存在，无法固定到 Dock' };
    if (valid.length === 1 && typeof before === 'string' && valid[0].toLowerCase() === before.toLowerCase()) return { ok: true, count: 1 };
    // Read the current pins after icon extraction: another drop may have
    // completed while Windows was extracting an icon.
    const pins = settings.dockPins.filter((p) => !seen.has(path.normalize(p).toLowerCase()));
    const index = typeof before === 'string' ? pins.findIndex((p) => p.toLowerCase() === before.toLowerCase()) : -1;
    pins.splice(index < 0 ? pins.length : index, 0, ...valid);
    await updateSettings({ dockPins: pins, dockPinsInitialized: true });
    return { ok: true, count: valid.length };
  });
  ipcMain.on('dock:dragging', (_event, on) => { dockDragging = !!on; });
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
  ipcMain.on('dock:icon-targets', (event, targets) => {
    if (desktopShell && dockWin && !dockWin.isDestroyed() && event.sender === dockWin.webContents) desktopShell.updateTargets(targets);
  });
  const openDockItem = async (itemPath, newInstance, reducedMotion) => {
    clearTimeout(dockRefocusTimer); dockRefocusTimer = null;
    if (!newInstance && settings.dockPins.includes(itemPath)) {
      const root = await folderStack.rootFor(itemPath);
      if (root) {
        if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
        return { ok: true, chooseFolder: true, directory: root };
      }
    }
    // Resolve the user's intent before any asynchronous window enumeration.
    // A later foreground change must never turn an activation into a minimize.
    const foregroundRead = await runDesktopIconsExe('shell-context', [], 1200);
    let foreground = {};
    try { foreground = JSON.parse(foregroundRead.out); } catch (_) { /* activate only */ }
    const item = dockItems.find((i) => i.path === itemPath);
    // 条目可能刚被任务栏快照清掉（应用隐藏到托盘后 Dock 里就不再有它），
    // 但用户点的路径依然有效——直接按普通条目打开，别报“条目已失效”。
    if (!item) {
      const fallback = String(itemPath || '');
      if (fallback && fs.existsSync(fallback)) {
        const opened = await openItemPath(fallback);
        if (opened && opened.ok) scheduleTrayRefreshAfterLaunch();
        return opened;
      }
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
            live = JSON.parse(result.out).filter(w => isUsableWindow(w) && (!item.appId || String(w.appId || '').toLowerCase() === item.appId.toLowerCase()));
            liveRead = true;
          } catch (_) { /* use the current taskbar snapshot */ }
        }
      }
      const targets = liveRead ? live : item.windows;
      log('dock open:', item.name, 'path', itemPath, 'exe', exe || '-', 'live', live.length, 'read', liveRead, 'targets', targets.length);
      if (targets.length > 1) {
        // Keep the Dock alive while its chooser is open, but dismiss the full-screen overlay.
        if (win && !win.isDestroyed() && win.isVisible()) win.hide();
        // 把窗口列表直接带回渲染层，弹层可以立刻显示，不必再跑一次 windows 探测。
        return { ok: true, chooseWindow: true, windows: targets };
      }
      if (targets.length) {
        const target = targets.find((w) => w.a) || targets[0];
        // Read the foreground again: a cached task snapshot can be stale by
        // the time the user clicks. The animation must only minimize the
        // currently active window, never turn an activation into a minimize.
        if (desktopShell && !target.m && Number(foreground.h) === Number(target.h)) {
          const probe = await runDesktopIconsExe('shell-context', [], 1800);
          try {
            const current = JSON.parse(probe.out);
            if (Number(current.h) === Number(target.h) && !current.m) {
              const minimized = await desktopShell.minimize(current, itemPath, !!reducedMotion);
              if (minimized.ok && win && !win.isDestroyed() && win.isVisible()) hidePanel();
              return minimized;
            }
          } catch (_) { /* standard toggle below handles a failed probe */ }
        }
        if (desktopShell && target.m) {
          if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
          return desktopShell.restore({ ...target, exe }, itemPath, !!reducedMotion);
        }
        const result = await runDesktopIconsExe('focus', [String(target.h)], 2500);
        log('dock activate:', item.name, String(target.h), result.out || result.error || '');
        if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
        pollTaskWindows();
        const ok = result.ok && /^(OK|MINIMIZED)$/.test(result.out);
        return { ok, error: ok ? undefined : (result.error || result.out) };
      }
      const opened = await openItemPath(itemPath);
      if (opened && opened.ok) scheduleTrayRefreshAfterLaunch();
      return opened;
    }
    const error = await shell.openPath(itemPath);
    if (!error && settings.hideAfterLaunch) hidePanel();
    if (!error) scheduleTrayRefreshAfterLaunch();
    return error ? { ok: false, error } : { ok: true };
  };
  handle('dock:open', (itemPath, newInstance, reducedMotion) => newInstance ? openDockItem(itemPath, true, reducedMotion)
    : dockAction(itemPath, () => openDockItem(itemPath, false, reducedMotion)));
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
      const shown = list.filter(w => isUsableWindow(w) && (!item?.appId || String(w.appId || '').toLowerCase() === item.appId.toLowerCase()));
      const withExecutable = shown.map(window => ({ ...window, exe }));
      return preview ? windowPreviews(withExecutable) : withExecutable;
    } catch (error) { if (fresh) throw error; return []; }
  });
  handle('dock:focus', async (hwnd) => {
    clearTimeout(dockRefocusTimer);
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
    const target = taskWindows.find(w => String(w.h) === String(hwnd));
    const restored = desktopShell && target?.m ? await desktopShell.restore(target, '', false) : null;
    const res = restored ? { ok: restored.ok, out: restored.ok ? 'OK' : restored.error } : await runDesktopIconsExe('focus', [String(hwnd)], 2500);
    log('dock window focus result:', String(hwnd), res.out || res.error || '');
    if (res.ok && res.out === 'OK') {
      exitDockKeyboard();
      try { dockWin.setFocusable(false); } catch (_) { /* ignore */ }
      hideDock();
      if (win && !win.isDestroyed() && win.isVisible()) hidePanel();
      // 收起 Dock 的那一刻前台会掉给置顶小窗（如 dsh-pet），等它藏完再抢回来一次
      dockRefocusTimer = setTimeout(() => {
        dockRefocusTimer = null;
        runDesktopIconsExe('focus', [String(hwnd)], 2500).then((again) => {
          if (!again.ok || again.out !== 'OK') log('dock refocus after hide failed:', String(hwnd), again.out || again.error || '');
        }).catch(() => { /* ignore */ });
      }, 380);
    } else {
      try { dockWin.setFocusable(false); } catch (_) { /* ignore */ }
    }
    return { ok: res.ok && res.out === 'OK', out: res.out };
  });
  handle('dock:close-window', async (hwnd, reducedMotion) => {
    const target = taskWindows.find((window) => String(window.h) === String(hwnd)) || { h: hwnd };
    const result = await closeManagedWindow(target, reducedMotion);
    setTimeout(pollTaskWindows, 350);
    return result;
  });
  handle('dock:tray-native', async () => {
    const result = await openNativeTray();
    // 失败就让渲染层回退到自绘面板：用户点一下总得有东西出来。
    return { ok: !!result.ok, fallback: !result.ok, rect: result.rect || null, error: result.error };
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
    // 权威清单来自 Windows 的「隐藏的图标」溢出弹层（DesktopIcons.exe tray-list 新实现）：
    // 系统在弹层里放了哪些图标，面板就显示哪些，图标也是从弹层截图裁出来的。
    // 旧实现读 HKCU\Control Panel\NotifyIconSettings 再按 exe 去重，结果是
    // electron 应用（桌面仓库/Better DSH Pet）、nvcontainer 被当成噪音过滤掉，
    // 同一个 exe 的多个托盘项（QQ×2、火绒×2）被折叠成一个 —— 这就是“图标不全”。
    // 面板要「秒开」：只要有缓存就立刻给，绝不为了刷新让用户盯着空白等 0.7 秒。
    // 缓存超过几秒就在后台去读一次真实清单（系统弹层，任务栏隐身打开，用户看不见），
    // 读回来有变化就 push 给渲染层原位更新 —— 新开的托盘应用因此也能出现在已经打开的面板里。
    if (!force && trayListCache.items.length) {
      if (Date.now() - trayListCache.at > TRAY_BACKGROUND_REFRESH_MS) refreshTrayItemsInBackground('cache age');
      return { ok: true, items: trayListCache.items, cached: true, at: trayListCache.at };
    }
    // 集成测试专用：data/tray-fixture.json 存在时用它喂面板。真实实例在跑的时候，
    // 第二份实例去开系统弹层会跟它抢任务栏，测出来的东西不可信。
    if (INTEGRATION_TEST) {
      const fixtureItems = readTrayFixture();
      if (fixtureItems) {
        trayListCache = { at: Date.now(), items: fixtureItems };
        return { ok: true, items: fixtureItems, src: 'fixture', at: trayListCache.at };
      }
    }
    const res = await collectTrayItems();
    if (!res.ok) {
      // 刷新失败时宁可继续用旧清单，也别把面板清空
      if (trayListCache.items.length) return { ok: true, items: trayListCache.items, cached: true, stale: true, error: res.error };
      return res;
    }
    trayListCache = { at: Date.now(), items: res.items };
    return res;
  });
  // 集成测试用托盘夹具：只认 data/tray-fixture.json，且只在 --integration-test 下生效。
  // 每项可以直接写 {i,n,t,icon,e}；也能写 {n,icon} 由这里补下标。
  function readTrayFixture() {
    if (!INTEGRATION_TEST) return null;
    const file = path.join(DATA_DIR, 'tray-fixture.json');
    if (!fs.existsSync(file)) return null;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : null);
      if (!list || !list.length) return null;
      return list.map((entry, index) => {
        const item = entry || {};
        const clean = String(item.n == null ? '' : item.n).split(/[\r\n]/)[0].trim();
        return {
          i: Number.isFinite(Number(item.i)) ? Number(item.i) : index,
          n: clean || `图标 ${index + 1}`,
          t: String(item.t || item.n || ''),
          label: trayItemLabel(clean) || clean || `图标 ${index + 1}`,
          name: clean || `图标 ${index + 1}`,
          icon: String(item.icon || ''),
          exe: String(item.e || item.exe || ''),
          x: 0, y: 0, w: 0, h: 0
        };
      });
    } catch (error) {
      log('tray fixture invalid', error.message);
      return null;
    }
  }

  async function collectTrayItems() {
    const fixture = readTrayFixture();
    if (fixture) return { ok: true, items: fixture, src: 'fixture' };
    // 两种来源：
    //   native（默认）= 读系统「隐藏的图标」弹层（UIA + 截图），只有被折叠的图标；
    //   host（实验）= 自己注册 Shell_TrayWnd 当托盘宿主，应用把图标送来（带真 HICON），
    //                 拿到的是**全部**托盘图标（含任务栏上直接可见的那些），也不需要
    //                 把任务栏请回来。实现细节见 docs/tray-api-v2.md 的 tray-host 一节。
    const mode = settings.trayPanel;
    const generation = trayModeGeneration;
    const hostMode = mode === 'host';
    const res = await runDesktopIconsExe(hostMode ? 'tray-host' : 'tray-list', hostMode ? ['list'] : [], 12000);
    if (generation !== trayModeGeneration || mode !== settings.trayPanel) return { ok: false, error: '托盘模式已切换，请重试' };
    const out = String(res.out || '').trim();
    if (!res.ok) return { ok: false, error: res.error || '调用托盘失败' };
    let payload = null;
    if (out.startsWith('{')) {
      try { payload = JSON.parse(out); } catch (_) { return { ok: false, error: '托盘数据解析失败' }; }
    } else if (out.startsWith('[')) {
      // 兼容旧版助手（注册表清单）的输出
      try { payload = { ok: true, src: 'registry', items: JSON.parse(out).map((entry, index) => ({ i: index, n: entry.n, t: entry.n, icon: entry.i, e: entry.e })) }; } catch (_) { return { ok: false, error: '托盘数据解析失败' }; }
    } else {
      return { ok: false, error: out === 'NO_FLYOUT' ? '系统托盘弹层没有打开' : '托盘数据缺失' };
    }
    if (payload.ok === false) return { ok: false, error: payload.error || '系统托盘没有响应' };
    const collected = [];
    const usedLabels = new Map();
    for (const entry of Array.isArray(payload.items) ? payload.items : []) {
      const index = Number.isFinite(Number(entry && entry.i)) ? Number(entry.i) : collected.length;
      const raw = String((entry && entry.t) || (entry && entry.n) || '').replace(/\s+$/, '');
      const clean = String((entry && entry.n) || '').split(/[\r\n]/)[0].trim().replace(/\s{2,}/g, ' ');
      const icon = String((entry && entry.icon) || '');
      const exe = String((entry && entry.e) || '');
      // 名字可以为空（系统里有 2 个），仍然要显示：图标本身就是信息
      const name = clean || `图标 ${index + 1}`;
      let label = trayItemLabel(clean) || name;
      const seen = (usedLabels.get(label) || 0) + 1;
      usedLabels.set(label, seen);
      if (seen > 1) label = `${label} ${seen}`;
      collected.push({ i: index, n: name, t: raw || clean, label, name, icon, exe, x: Number(entry && entry.x) || 0, y: Number(entry && entry.y) || 0, w: Number(entry && entry.w) || 0, h: Number(entry && entry.h) || 0 });
    }
    // 只按「格子」去重：UIA 偶尔把同一个格子报两遍（同一个 BoundingRectangle），
    // 那才是真正的幽灵条目。**绝不能按图标内容去重** —— 同一个应用开两份（比如 QQ 双开）
    // 就是两个不同的格子、图标逐字节相同；按图标去重会把第二个实例吃掉，
    // 用户看到的就是「明明开着两个 QQ，托盘只显示一个」。
    const seenCells = new Set();
    const items = collected.filter((item) => {
      if (!item.w || !item.h) return true;
      const cell = `${item.x},${item.y},${item.w},${item.h}`;
      if (seenCells.has(cell)) return false;
      seenCells.add(cell);
      return true;
    });
    // 多开的第二个实例 tooltip 往往是空的（图标与第一个完全相同），给它沿用第一个的名字
    // 加序号，面板上就不会出现「图标 15」这种没信息量的标签。点击仍然按序号走，不受影响。
    const firstLabelByIcon = new Map();
    const iconSeen = new Map();
    for (const item of items) {
      if (!item.icon) continue;
      const seen = (iconSeen.get(item.icon) || 0) + 1;
      iconSeen.set(item.icon, seen);
      const base = firstLabelByIcon.get(item.icon);
      if (!base) { firstLabelByIcon.set(item.icon, item.label); continue; }
      if (!String(item.t || '').trim()) item.label = `${base} ${seen}`;
    }
    if (!items.length) return { ok: false, error: '系统托盘里没有图标' };
    log(`tray list: ${items.length} icons from ${payload.src || 'flyout'} in ${payload.ms || '?'}ms`);
    return { ok: true, items, src: payload.src || '', ms: payload.ms || 0 };
  }

  // 弹层里的 tooltip 往往很长（QQ 带号码、NVIDIA 带显卡型号、火绒带版本号），
  // 后台刷新托盘清单（stale-while-revalidate）：面板拿缓存秒开，这里补一次真实值。
  // 只有清单真的变了才会 push 给渲染层，面板打开时新启动的应用会自己长出来。
  function trayItemsSignature(items) {
    return (items || [])
      .map((item) => `${item.i}|${item.t || ''}|${item.icon ? item.icon.length : 0}|${item.x},${item.y}`)
      .join('\n');
  }

  function refreshTrayItemsInBackground(reason) {
    if (trayRefreshInFlight) return trayRefreshInFlight;
    // 读托盘清单本身要开一次系统弹层（打开→截图→关掉）。原生弹层正开着的时候跑这活
    // 会把它顶掉：用户点开托盘、1.8 秒后弹层自己消失，就是这个原因。
    if (nativeTrayOpening || nativeTraySession || trayFlyoutOpen) {
      log('tray refresh skipped during native tray:', reason);
      const later = setTimeout(() => { refreshTrayItemsInBackground(reason); }, 4000);
      if (later && typeof later.unref === 'function') later.unref();
      return null;
    }
    const before = trayItemsSignature(trayListCache.items);
    trayRefreshInFlight = collectTrayItems()
      .then((res) => {
        if (!res.ok) {
          log('tray refresh failed:', reason, res.error || '');
          return res;
        }
        const changed = trayItemsSignature(res.items) !== before;
        trayListCache = { at: Date.now(), items: res.items };
        if (changed) {
          log('tray list refreshed:', reason, res.items.length, 'icons');
          if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:tray-updated', { items: res.items, at: trayListCache.at });
        }
        return res;
      })
      .catch((error) => ({ ok: false, error: error.message }))
      .then((res) => { trayRefreshInFlight = null; return res; });
    return trayRefreshInFlight;
  }

  // 新启动的应用通常 2~3 秒后才往托盘注册图标。启动成功后安排一次后台刷新，
  // 用户下次打开面板（或面板还开着）时新图标就在里面了。
  function scheduleTrayRefreshAfterLaunch() {
    const timer = setTimeout(() => { refreshTrayItemsInBackground('after launch'); }, 2500);
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  // Dock 面板只放得下一行短标签，这里压成 4~14 个字。
  function trayItemLabel(name) {
    const text = String(name || '').trim();
    if (!text) return '';
    if (/没有正在运行|vmware|虚拟机/i.test(text)) return '虚拟机';
    if (/geforce|nvidia/i.test(text)) return 'NVIDIA';
    if (/^(腾讯|tim|qq)/i.test(text)) return 'QQ';
    if (/^(微信|weixin|wechat)/i.test(text)) return '微信';
    const head = text.split(/[:：·（(|]/)[0].trim();
    const short = (head || text).slice(0, 14).trim();
    return short;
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
    if (trayListCache.items.length && Date.now() - trayListCache.at < TRAYS_LIST_TTL) return;
    trayWarmTimer = setTimeout(() => {
      collectTrayItems().then((res) => {
        if (!res.ok) {
          log('tray cache warm failed:', res.error || 'unknown');
          return;
        }
        trayListCache = { at: Date.now(), items: res.items };
        log('tray cache warmed:', res.items.length);
      }).catch((error) => log('tray cache warm failed:', error.message));
    }, 4000);
  }
  // 启动链在模块作用域，拿不到这里的局部函数：回填一个引用给它。
  warmTrayCacheRef = warmTrayCache;
  // 可见窗口句柄快照：托盘点击前后各取一次，diff 出「应用自己冒出来的窗口」。
  async function visibleWindowHandles() {
    const seen = new Set();
    const res = await runDesktopIconsExe('task-windows', [], 2500);
    if (!res.ok) return seen;
    try {
      const list = JSON.parse(res.out);
      if (Array.isArray(list)) {
        for (const w of list) if (w && w.v && w.h) seen.add(String(w.h));
      }
    } catch (_) { /* ignore */ }
    return seen;
  }

  /**
   * 托盘图标点完之后，把应用自己冒出来的窗口带到前台。
   *
   * 应用收到 SHELL 消息后通常自己 ShowWindow，但 Windows 的前台锁会让后台进程只「把窗口画出来」
   * 而不「激活它」：屏幕上还是原来那个全屏窗口，用户看到的就是「点了没反应」。我们刚刚被用户
   * 点过、手里还有前台权限，由我们把新出现的窗口 SetForegroundWindow 最稳。
   */
  async function bringAppWindowForward(exeHint, beforeHandles) {
    await new Promise((resolve) => setTimeout(resolve, 380));
    const hint = String(exeHint || '').trim();
    const before = beforeHandles instanceof Set ? beforeHandles : new Set();
    // 首选：按 exe 找它自己已经存在的窗口（最常见的就是「窗口在、但被别的全屏窗口盖着」），
    // 这类窗口在点击前就已经是 visible=true，靠前后 diff 是找不到的。
    if (hint) {
      const own = await runDesktopIconsExe('windows', [hint], 2500);
      if (own.ok) {
        try {
          const list = JSON.parse(own.out);
          let best = null;
          let bestArea = -1;
          for (const w of Array.isArray(list) ? list : []) {
            if (!w || !w.v || !w.h || !String(w.t || '').trim()) continue;
            if (w.m) continue;
            const area = (Number(w.w) || 0) * (Number(w.h2) || 0);
            if (area > bestArea) { best = w; bestArea = area; }
          }
          if (best && bestArea > 0) {
            const focusRes = await runDesktopIconsExe('focus', [String(best.h)], 2500);
            log('tray click focus ->', best.t, focusRes.ok ? 'ok' : (focusRes.out || focusRes.error || ''));
            if (focusRes.ok) return true;
          }
        } catch (_) { /* fall through */ }
      }
    }
    // 兜底：有些应用（火绒这种）托盘图标在辅助进程里，窗口是另一个进程新开出来的，
    // 只能靠点击前后 diff 出「新出现的可见窗口」再聚焦。
    const res = await runDesktopIconsExe('task-windows', [], 4000);
    if (!res.ok) return false;
    let list = [];
    try { list = JSON.parse(res.out); } catch (_) { return false; }
    if (!Array.isArray(list)) return false;
    const hintBase = hint ? hint.split('\\').pop().toLowerCase() : '';
    let best = null;
    let bestScore = -1;
    for (const w of list) {
      if (!w || !w.v || !w.h) continue;
      if (!String(w.t || '').trim()) continue;
      if (before.has(String(w.h))) continue;
      const exe = String(w.exe || '').toLowerCase();
      const sameApp = hintBase && exe && (exe === hint.toLowerCase() || exe.endsWith('\\' + hintBase));
      const score = (sameApp ? 1e9 : 0) + (Number(w.w) || 0) * (Number(w.h2) || 0);
      if (score > bestScore) { best = w; bestScore = score; }
    }
    if (!best) return false;
    const focusRes = await runDesktopIconsExe('focus', [String(best.h)], 2500);
    log('tray click focus ->', best.t, focusRes.ok ? 'ok' : (focusRes.out || focusRes.error || ''));
    return focusRes.ok;
  }

  handle('dock:tray-click', async (first, second, third) => {
    // host 模式（实验）：图标是我们自己收的，点击直接给应用 owner 窗口发 SHELL 消息，
    // 不碰系统弹层、也不需要任务栏。第三个参数在 host 模式下是鼠标键
    // （'right' 弹应用自己的右键菜单）。
    if (settings.trayPanel === 'host') {
      const hostRef = /^\d+$/.test(String(first == null ? '' : first).trim())
        ? String(first).trim()
        : String(second || '').trim();
      const button = /^right$/i.test(String(third || '').trim()) ? 'right' : 'left';
      if (!hostRef) return { ok: false, error: '空托盘条目' };
      const hostArgs = ['click', hostRef];
      if (button === 'right') hostArgs.push('--button=right');
      const startedAt = Date.now();
      const before = button === 'left' ? await visibleWindowHandles() : null;
      const hostRes = await runDesktopIconsExe('tray-host', hostArgs, 6000);
      const hostOut = String(hostRes.out || '').trim();
      let hostParsed = null;
      if (hostOut.startsWith('{')) {
        try { hostParsed = JSON.parse(hostOut); } catch (_) { hostParsed = null; }
      }
      if (hostRes.ok && hostParsed && hostParsed.ok === true) {
        log('tray host click:', hostRef, button, `${Date.now() - startedAt}ms`);
        // 点完就把面板收起来：不然应用窗口被我们置顶的面板盖着，看起来仍是「没反应」。
        if (dockWin && !dockWin.isDestroyed()) dockWin.webContents.send('dock:close-popover');
        if (button === 'left') {
          const hit = trayListCache.items.find(
            (it) => String(it.i) === hostRef || it.n === hostRef || it.label === hostRef || it.t === hostRef,
          );
          hideDock();
          bringAppWindowForward(hit && hit.exe, before || new Set()).catch(() => {});
        }
        return { ok: true, how: 'HOST', button };
      }
      log('tray host click failed:', hostRef, button,
        (hostParsed && hostParsed.error) || hostRes.error || hostOut, `${Date.now() - startedAt}ms`);
      return { ok: false, error: '托盘图标没有响应', out: hostOut };
    }
    // 新协议 trayClick(index, name)；兼容旧协议 trayClick(name, exe)。
    const arg1 = String(first == null ? '' : first).trim();
    let index = '';
    let name = '';
    let exe = '';
    if (/^\d+$/.test(arg1)) {
      index = arg1;
      name = String(second || '').trim();
      exe = String(third || '').trim();
    } else {
      name = arg1;
      exe = String(second || '').trim();
    }
    if (!index && name) {
      const hit = trayListCache.items.find((it) => it.n === name || it.t === name || it.label === name);
      if (hit) index = String(hit.i);
    }
    if (!exe && index) {
      const hit = trayListCache.items.find((it) => String(it.i) === index);
      if (hit && hit.exe) exe = hit.exe;
    }
    // 名字可靠就按名字点（和弹层里的排列顺序无关）；系统里有 2 个图标没有名字，
    // 这类只能用枚举时记下的序号，所以序号必须一路带到这里。
    const placeholder = !name || /^图标\s*\d+$/.test(name);
    const ref = placeholder ? index : name;
    if (!ref) return { ok: false, error: '空托盘条目' };
    const startedAt = Date.now();
    // 一次调用 + 一条解析路径：失败后可以换另一种身份（名字 ↔ 序号）再试一次。
    async function tryTrayClick(reference) {
      const res = await runDesktopIconsExe('tray-click', [reference], 8000);
      const out = String(res.out || '').trim();
      let parsed = null;
      if (out.startsWith('{')) {
        try { parsed = JSON.parse(out); } catch (_) { parsed = null; }
      }
      const how = parsed ? String(parsed.how || '') : out;
      // 托盘图标的点击本来就该交给应用自己处理：火绒、微信这类点托盘图标是
      // “打开主界面/恢复窗口”，SetForegroundWindow 只会把背后的进程窗口顶上来
      // （火绒的 HipsTray 根本没有可见窗口，看起来就是没反应）。
      const delivered = res.ok && (parsed ? parsed.ok === true : /^(DIRECT|INVOKED|CLICKED)$/.test(out));
      return {
        delivered,
        how,
        out,
        reason: parsed ? String(parsed.error || parsed.how || '') : (res.error || out)
      };
    }
    let result = await tryTrayClick(ref);
    // 名字匹配失败但枚举时记过序号：弹层里的顺序变了/同名了，用序号再试一次。
    // 只有失败才付这一次额外的弹层开销，正常路径不受影响。
    if (!result.delivered && ref !== index && index) {
      const retryName = name;
      result = await tryTrayClick(index);
      if (result.delivered) log('tray callback retried by index:', `${index} (${retryName})`);
    }
    const { how, out, reason } = result;
    if (result.delivered) {
      log('tray callback delivered:', name || `#${index}`, how, `${Date.now() - startedAt}ms`);
      return { ok: true, how: how || 'INVOKED', out };
    }
    log('tray callback failed:', name || `#${index}`, reason, `${Date.now() - startedAt}ms`);
    // 旧版注册表清单会带上 exe：先试托盘回调，再退化到“激活已运行实例”。
    if (exe && fs.existsSync(exe)) {
      // HipsTray.exe 这类“托盘宿主”没有用户可见窗口，激活只会把隐藏的辅助
      // 窗口拉出来（看起来就是没反应），而且直接启动会弹系统错误框。
      if (/tray/i.test(path.basename(exe))) {
        return { ok: false, error: '这个托盘图标只能通过系统托盘打开' };
      }
      const activated = await runDesktopIconsExe('activate', [exe], 3000);
      if (activated.ok && String(activated.out || '').trim() === 'ACTIVATED') {
        log('tray app activated without flyout:', exe, `${Date.now() - startedAt}ms`);
        return { ok: true, how: 'ACTIVATED', out: 'ACTIVATED' };
      }
    }
    if (reason === 'NOTFOUND') return { ok: false, error: '系统托盘里找不到这个图标' };
    return { ok: false, error: '托盘图标没有响应', out };
  });
  handle('dock:keyboard-exit', () => { exitDockKeyboard(); return { ok: true }; });
  // 注意：handle() 的回调拿到的是「去掉 event 之后的参数」，所以这里直接是 (on)。
  // 老写法 `(_event, on) => ...` 把 true 接进了 _event，on 永远是 undefined，
  // 于是 dockBusy 恒为 false —— setBusy() 事实上失效，窗口列表/音量面板打开时
  // 主进程仍会按“鼠标离开 320ms”把 Dock 收起来，观感就是“面板一闪就没了”。
  handle('dock:busy', (on) => {
    dockBusy = !!on;
    log('dock busy ->', dockBusy, 'visible', dockWin ? dockWin.isVisible() : false,
      'state', dockVisible, 'sent', dockVisibilitySent);
    return { ok: true };
  });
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
      try { if (!dockKeyboardMode && dockWin.isFocusable()) dockWin.setFocusable(false); } catch (_) { /* ignore */ }
      // 弹层关掉之后再补一次后台刷新：这时候没有点击在排队，读系统弹层不会让谁等。
      // 下次打开面板时缓存就是新的，新启动的托盘应用也就自然在里面了。
      if (trayListCache.items.length && Date.now() - trayListCache.at > TRAY_BACKGROUND_REFRESH_MS) refreshTrayItemsInBackground('popover closed');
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
        { label: closeActionForExecutable(item.exe) === 'minimize'
          ? `最小化 ${item.windows.length} 个微信窗口（进程继续运行）`
          : `关闭 ${item.windows.length} 个窗口`,
          click: async () => { for (const w of item.windows) await closeManagedWindow(w); setTimeout(pollTaskWindows, 500); } }] : [])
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
      { label: 'Dock 显示方式', submenu: [
        { label: '始终显示', type: 'radio', checked: !settings.dockAutoHide && !settings.dockSmartHide, click: () => updateSettings({ dockAutoHide: false, dockSmartHide: false }) },
        { label: '自动隐藏', type: 'radio', checked: settings.dockAutoHide && !settings.dockSmartHide, click: () => updateSettings({ dockAutoHide: true, dockSmartHide: false }) },
        { label: '智能隐藏（窗口遮挡时）', type: 'radio', checked: settings.dockSmartHide, click: () => updateSettings({ dockAutoHide: true, dockSmartHide: true }) }
      ] },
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
      if (desktopShell) await desktopShell.sync();
      appTargets.clear();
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

  handle('vault:log:tail', (lines) => {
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
  desktopShell = createDesktopShell({ safe: SAFE_MODE, settings: () => settings,
    pointerPoint: () => INTEGRATION_TEST && dockTestOcclusion ? dockTestOcclusion.pointer : screen.getCursorScreenPoint(),
    watchWindows: fn => watchWindowEvents(DESKTOP_ICONS_EXE, fn, log),
    native: runDesktopIconsExe, log, items: () => dockItems, dockWindow: () => dockWin,
    minimizeNative: (hwnd, immediate) => runDesktopIconsExeOnce('minimize-window', [String(hwnd), ...(immediate ? ['immediate'] : [])], 1600),
    restoreNative: hwnd => runDesktopIconsExeOnce('focus', [String(hwnd)], 1600),
    beforeMinimize: () => { clearTimeout(dockRefocusTimer); dockRefocusTimer = null; },
    withAppBar: async job => {
      const hosted = settings.trayPanel === 'host';
      if (hosted && !SAFE_MODE) await runDesktopIconsExe('tray-host', ['stop'], 6000);
      try { await job(); }
      finally {
        if (hosted && !SAFE_MODE && !quitting && settings.trayPanel === 'host') {
          await runDesktopIconsExe('tray-host', ['start'], 6000);
          trayListCache = { at: 0, items: [] };
        }
      }
    },
    capture: captureVisibleWindow,
    closeWindow: (target, reducedMotion) => closeManagedWindow(target, reducedMotion),
    openTaskManager: () => new Promise((resolve) => {
      const child = spawn('taskmgr.exe', [], { windowsHide: true, detached: true, stdio: 'ignore' });
      child.once('error', (error) => resolve({ ok: false, error: error.message }));
      child.once('spawn', () => { child.unref(); resolve({ ok: true }); });
    }),
    appName: exe => { const item = dockItems.find(i => String(i.exe || '').toLowerCase() === String(exe).toLowerCase()); return item ? item.name : path.win32.basename(exe, '.exe'); },
    refresh: () => pollTaskWindows(), showPanel,
    showSettings: () => {
      showPanel();
      if (!win || win.isDestroyed()) return;
      const open = () => { if (win && !win.isDestroyed()) win.webContents.send('vault:open-view', 'settings'); };
      if (win.webContents.isLoading()) win.webContents.once('did-finish-load', open);
      else open();
    },
    openExplorer: () => shell.openPath(app.getPath('desktop')),
    systemSettings: () => shell.openExternal('ms-settings:'),
    releaseSync: () => { try { execFileSync(DESKTOP_ICONS_EXE, ['topbar-release'], { windowsHide: true, timeout: 4000, stdio: 'ignore' }); } catch (_) { /* watchdog also releases it */ } }
  });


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
    .then(async () => {
      refreshDock();
      // Dock 取代任务栏：扫描完成、有图标可展示后才隐藏任务栏
      if (settings.dockReplaceTaskbar && !SAFE_MODE) {
        await setTaskbarHidden(true).catch(() => {});
      }
      startDockWatcher();
      // warmTrayCache 定义在另一个初始化作用域里，缺失时跳过（否则整条启动链会中断，
      // 后续 pollTaskWindows 不执行 → Dock 只剩固定项、变得很短）。
      if (typeof warmTrayCacheRef === 'function') warmTrayCacheRef();
      await desktopShell.sync();
      // host 模式：常驻助手进程一起来就把托盘宿主张起来（窗口活在 serve 进程里，
      // 一次性 spawn 会随进程退出而丢掉）。start 内部失败会熔断还原，不会留半成品。
      if (settings.trayPanel === 'host' && !SAFE_MODE) {
        await runDesktopIconsExe('tray-host', ['start'], 6000)
          .then((res) => log('tray host start:', String(res.out || res.error || '').slice(0, 160)))
          .catch((error) => log('tray host start failed:', error.message));
      }
      pollTaskWindows();
      scheduleTaskPoll(1200);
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
    clearTimeout(dockAnchorTimer);
    clearTimeout(dockRefocusTimer);
    dockAnchorTimer = null;
    dockAnchorGeneration += 1;
    clearTimeout(panelTeardownTimer);
    panelTeardownTimer = null;
    if (desktopShell) desktopShell.dispose();
    // host 模式下先把托盘窗口交还 explorer（它会把 Shell_TrayWnd 类重新注册回来），
    // 必须在 helperStop 之前同步做完：这个窗口在我们进程里，进程一退就没了。
    if (settings && settings.trayPanel === 'host' && fs.existsSync(DESKTOP_ICONS_EXE) && !SAFE_MODE) {
      try {
        execFileSync(DESKTOP_ICONS_EXE, ['tray-host', 'stop'], { windowsHide: true, timeout: 5000, stdio: 'ignore' });
        log('tray host stopped on quit');
      } catch (_) { /* ignore */ }
    }
    helperStop('quit');
    flushLogSync();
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
    const relocateDock = (_event, _display, metrics) => {
      dockOcclusionCache = null;
      if (!metrics || metrics.some(metric => metric !== 'workArea')) {
        dockLayoutKey = ''; positionDock();
        if (desktopShell) desktopShell.layout();
      }
    };
    screen.on('display-metrics-changed', relocateDock);
    screen.on('display-added', relocateDock);
    screen.on('display-removed', relocateDock);
  });
}

process.on('uncaughtException', (err) => log('uncaughtException', err));
process.on('unhandledRejection', (err) => log('unhandledRejection', err));
