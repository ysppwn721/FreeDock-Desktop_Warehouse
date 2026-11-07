/* ==========================================================================
   桌面仓库 · 渲染层
   - 唯一数据入口：window.vault（CONTRACT.md §3 + §5.1）
   - 无 window.vault（Edge 直接打开 / ?mock=1）时自动降级到 mock.js
   - 无构建、无外网、无外部字体
   ========================================================================== */
(function () {
  'use strict';

  /* ------------------------------------------------------------------------
     0. 运行环境
     ------------------------------------------------------------------------ */
  var query = new URLSearchParams(location.search);
  var hasVaultBridge = !!(window.vault && typeof window.vault.getSettings === 'function');
  var forceMock = query.has('mock');
  var DEMO = (!hasVaultBridge || forceMock) && !!(window.VaultMock && typeof window.VaultMock.create === 'function');
  var api = DEMO ? window.VaultMock.create() : (hasVaultBridge ? window.vault : null);

  var DEFAULT_SETTINGS = {
    schemaVersion: 2,
    hotkey: 'Control+Alt+Space',
    autoLaunch: false,
    hideAfterLaunch: true,
    showHidden: false,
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
    hideDesktopIcons: false,
    restoreIconsOnQuit: true,
    dockPins: [],
    dockPinsInitialized: false,
    dockAutoHide: true,
    dockSmartHide: false,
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
    firstRunDone: false,
    updatedAt: 0
  };

  var BASE_SECTIONS = [
    { id: 'all', label: '全部', icon: 'grid' },
    { id: 'shortcut', label: '快捷方式', icon: 'shortcut' },
    { id: 'folder', label: '文件夹', icon: 'folder' },
    { id: 'file', label: '文件', icon: 'file' },
    { id: 'favorite', label: '收藏', icon: 'star' },
    { id: 'recent', label: '最近', icon: 'clock' }
  ];

  var SNAPSHOT_KIND = {
    'first-run': { label: '首次快照', short: '首次' },
    auto: { label: '自动快照', short: '自动' },
    manual: { label: '手动快照', short: '手动' },
    'pre-restore': { label: '回档前自动', short: '回档前' },
    'pre-reset': { label: '重置前自动', short: '重置前' }
  };

  var TILE_WIDTH = { s: 88, m: 104, l: 120 };

  /* ------------------------------------------------------------------------
     1. 图标（内联 SVG）
     ------------------------------------------------------------------------ */
  var ICONS = {
    search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.4 15.4 4.1 4.1"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>',
    history: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v5h5"/><path d="M12 7.5V12l3.2 2"/>',
    gear: '<circle cx="12" cy="12" r="3.1"/><path d="M12 3.2v2.2M12 18.6v2.2M3.2 12h2.2M18.6 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6"/><circle cx="12" cy="12" r="7.6" opacity=".4"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    grid: '<rect x="3.6" y="3.6" width="7" height="7" rx="1.7"/><rect x="13.4" y="3.6" width="7" height="7" rx="1.7"/><rect x="3.6" y="13.4" width="7" height="7" rx="1.7"/><rect x="13.4" y="13.4" width="7" height="7" rx="1.7"/>',
    shortcut: '<path d="M14 4.2h5.8v5.8"/><path d="M19.8 4.2 11 13"/><path d="M18.2 14v4.2a2.6 2.6 0 0 1-2.6 2.6H5.8a2.6 2.6 0 0 1-2.6-2.6V8.4a2.6 2.6 0 0 1 2.6-2.6H10"/>',
    folder: '<path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l1.8 2h7.8a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/>',
    file: '<path d="M6.2 3.6h7.2l4.8 4.8v12H6.2z"/><path d="M13.4 3.6v4.8h4.8"/>',
    star: '<path d="m12 3.8 2.5 5.1 5.6.8-4.1 4 .9 5.6-4.9-2.6-4.9 2.6.9-5.6-4.1-4 5.6-.8z"/>',
    starFill: '<path d="m12 3.8 2.5 5.1 5.6.8-4.1 4 .9 5.6-4.9-2.6-4.9 2.6.9-5.6-4.1-4 5.6-.8z" fill="currentColor" stroke="none"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.4V12l3.2 2"/>',
    keyboard: '<rect x="2.8" y="6.2" width="18.4" height="11.6" rx="2.4"/><path d="M6.4 10.2h.01M9.7 10.2h.01M13 10.2h.01M16.3 10.2h.01M7.8 13.8h8.4"/>',
    snapshot: '<path d="M4 8.6h3.8l1.5-2.2h5.4l1.5 2.2H20v10H4z"/><circle cx="12" cy="13.2" r="3.1"/>',
    warning: '<path d="M12 3.9 21 20H3z"/><path d="M12 9.2v4.6"/><circle cx="12" cy="16.9" r=".95" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".95" fill="currentColor" stroke="none"/>',
    check: '<path d="m4.8 12.4 4.8 4.8L19.6 6.6"/>',
    trash: '<path d="M4.6 7.2h14.8"/><path d="M9.6 7.2V5.4c0-.7.5-1.2 1.2-1.2h2.4c.7 0 1.2.5 1.2 1.2v1.8"/><path d="m6.6 7.2.8 11.9c.1.9.8 1.6 1.7 1.6h5.8c.9 0 1.6-.7 1.7-1.6l.8-11.9"/><path d="M10.2 11v5.4M13.8 11v5.4"/>',
    export: '<path d="M12 3.8v10.4"/><path d="m7.8 8 4.2-4.2L16.2 8"/><path d="M5 14.4v5.8h14v-5.8"/>',
    restore: '<path d="M4.4 12a7.6 7.6 0 1 0 2.3-5.5"/><path d="M4.4 4.6v5h5"/><path d="M12 8.4v4.1l2.8 1.7"/>',
    layout: '<rect x="3.6" y="3.6" width="16.8" height="16.8" rx="2.6"/><path d="M3.6 9.4h16.8M9.4 9.4v11"/>',
    eyeOff: '<path d="M3.2 3.2 20.8 20.8"/><path d="M10.6 6.2c.5-.1.9-.2 1.4-.2 5 0 8.7 4.1 9.8 6-.4.7-1.2 1.8-2.3 2.8"/><path d="M6.3 7.7C4.8 8.7 3.6 10.1 3 12c1.1 1.9 4.8 6 9.8 6 1.4 0 2.6-.3 3.8-.8"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    eye: '<path d="M2.8 12c1.1-1.9 4.8-6 9.2-6s8.1 4.1 9.2 6c-1.1 1.9-4.8 6-9.2 6s-8.1-4.1-9.2-6z"/><circle cx="12" cy="12" r="2.8"/>',
    group: '<path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l1.8 2h7.8a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/><path d="M9.8 13.2h4.4M12 10.9v4.6"/>',
    folderPlus: '<path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l1.8 2h7.8a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/><path d="M12 10.6v5M9.5 13.1h5"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.4v5h-5"/>',
    emptyBox: '<path d="M4 8.4 12 4l8 4.4v7.2L12 20l-8-4.4z"/><path d="M4 8.4 12 12.8l8-4.4M12 12.8V20"/>',
    searchEmpty: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.4 15.4 4.1 4.1"/><path d="M8.6 10.8h4.4"/>',
    open: '<path d="M14 4.2h5.8v5.8"/><path d="M19.8 4.2 11 13"/><path d="M18.2 14v4.2a2.6 2.6 0 0 1-2.6 2.6H5.8a2.6 2.6 0 0 1-2.6-2.6V8.4a2.6 2.6 0 0 1 2.6-2.6H10"/>',
    reveal: '<path d="M3.6 7.4a2 2 0 0 1 2-2h3.2l1.8 2h7.8a2 2 0 0 1 2 2v7.6a2 2 0 0 1-2 2H5.6a2 2 0 0 1-2-2z"/><path d="M14.6 4.4h5v5"/><path d="M19.6 4.4 13 11"/>',
    more: '<circle cx="5.5" cy="12" r="1.25" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.25" fill="currentColor" stroke="none"/>',
    chevronLeft: '<path d="m14.5 6-6 6 6 6"/>',
    chevronRight: '<path d="m9.5 6 6 6-6 6"/>',
    whaleLine: '<path d="M3.2 13.4c0-4.3 4.1-7.8 9.2-7.8 4.2 0 7.6 2.3 8.4 5.4 1.6 0 2.9-.5 4-1.7-.4 2.4-1.9 4.1-4.4 4.8-1.2 2.9-4.2 4.9-8.1 4.9-1.1.7-2.4 1.1-3.9 1.1 1.1-.9 1.9-2 2.2-3.4-4.1-.6-7.4-1.6-7.4-3.3z"/><circle cx="15.2" cy="12" r=".85" fill="currentColor" stroke="none"/>',
    lock: '<rect x="5" y="10" width="14" height="10" rx="2.2"/><path d="M8.2 10V7.6a3.8 3.8 0 0 1 7.6 0V10"/>'
  };

  function icon(name, cls) {
    var body = ICONS[name] || ICONS.info;
    return '<svg class="ic ' + (cls || '') + '" viewBox="0 0 24 24" width="16" height="16" fill="none" ' +
      'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  function hydrateStaticIcons() {
    var nodes = document.querySelectorAll('[data-icon]');
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].innerHTML = icon(nodes[i].getAttribute('data-icon'));
    }
  }

  /* ------------------------------------------------------------------------
     2. 基础工具
     ------------------------------------------------------------------------ */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function esc(value) {
    return String(value === undefined || value === null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function errorText(err) {
    if (!err) return '未知错误';
    if (typeof err === 'string') return err;
    if (err.message) return err.message;
    if (err.error) return err.error;
    try { return String(err); } catch (e) { return '未知错误'; }
  }

  function unique(arr) {
    var out = [];
    var seen = Object.create(null);
    arr.forEach(function (v) {
      if (typeof v !== 'string' || !v) return;
      if (seen[v]) return;
      seen[v] = 1;
      out.push(v);
    });
    return out;
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function formatBytes(n) {
    n = Number(n) || 0;
    if (n <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (n >= 1024 && i < units.length - 1) { n = n / 1024; i += 1; }
    var text = n >= 100 ? String(Math.round(n)) : (n >= 10 ? n.toFixed(1) : n.toFixed(2));
    text = text.replace(/\.0+$/, '').replace(/(\.\d)0$/, '$1');
    return text + ' ' + units[i];
  }

  function isSameDay(a, b) {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function formatShortTime(ts) {
    var d = new Date(Number(ts));
    if (!Number.isFinite(d.getTime())) return '—';
    var now = new Date();
    if (isSameDay(d, now)) return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatFullTime(ts) {
    var d = new Date(Number(ts));
    if (!Number.isFinite(d.getTime())) return '—';
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  var HOTKEY_NAMES = {
    Control: 'Ctrl', Ctrl: 'Ctrl', CommandOrControl: 'Ctrl', Command: 'Win', Super: 'Win', Meta: 'Win',
    Alt: 'Alt', Shift: 'Shift', Space: 'Space', Tab: 'Tab', Escape: 'Esc', Esc: 'Esc',
    Return: 'Enter', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Del', Insert: 'Ins',
    Up: '↑', Down: '↓', Left: '←', Right: '→', PageUp: 'PgUp', PageDown: 'PgDn',
    Home: 'Home', End: 'End', Capslock: 'Caps', Plus: '+'
  };

  function formatHotkeyParts(accel) {
    if (!accel || typeof accel !== 'string') return ['—'];
    return accel.split('+').filter(Boolean).map(function (part) {
      return HOTKEY_NAMES[part] || (part.length === 1 ? part.toUpperCase() : part);
    });
  }

  function formatHotkey(accel) { return formatHotkeyParts(accel).join('+'); }

  function hotkeyHtml(accel) {
    var parts = formatHotkeyParts(accel);
    return parts.map(function (part) {
      return '<kbd class="kbd">' + esc(part) + '</kbd>';
    }).join('<span class="kbd-sep">+</span>');
  }

  function shortenPath(path, max) {
    path = String(path || '');
    max = max || 52;
    if (path.length <= max) return path;
    var keep = max - 3;
    return path.slice(0, Math.ceil(keep * 0.55)) + '…' + path.slice(-Math.floor(keep * 0.45));
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments;
      var self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  /* ------------------------------------------------------------------------
     3. DOM / 状态
     ------------------------------------------------------------------------ */
  var dom = {
    stage: $('#stage'),
    panel: $('#panel'),
    bgCanvas: $('#bgCanvas'),
    searchInput: $('#searchInput'),
    searchClear: $('#searchClear'),
    searchKbd: $('#searchKbd'),
    searchBox: $('#searchBox'),
    btnRollback: $('#btnRollback'),
    btnSettings: $('#btnSettings'),
    btnClose: $('#btnClose'),
    navBase: $('#navBase'),
    navGroups: $('#navGroups'),
    btnNewGroup: $('#btnNewGroup'),
    btnAddGroupTop: $('#btnAddGroupTop'),
    sectionTitle: $('#sectionTitle'),
    sectionHint: $('#sectionHint'),
    scanState: $('#scanState'),
    gridScroll: $('#gridScroll'),
    grid: $('#grid'),
    stateEl: $('#state'),
    statusCounts: $('#statusCounts'),
    hotkeyChip: $('#hotkeyChip'),
    snapChip: $('#snapChip'),
    desktopIconFlag: $('#desktopIconFlag'),
    toastLayer: $('#toastLayer'),
    menuLayer: $('#menuLayer'),
    modalHost: $('#modalLayer'),
    fatal: $('#fatal'),
    sidebar: $('#sidebar')
  };

  var state = {
    settings: normalizeSettings(null),
    status: null,
    snapshots: null,
    scan: null,
    items: [],
    itemMap: new Map(),
    counts: { all: 0, shortcut: 0, folder: 0, file: 0, favorite: 0, recent: 0 },
    section: 'all',
    query: '',
    selectedPath: null,
    loading: true,
    error: null,
    lastListKey: '',
    loadingEls: null,
    wallpaper: undefined,
    wallpaperImg: null,
    lastRestoreAt: 0,
    booted: false
  };

  var lockDepth = 0;
  var modalStack = [];
  var menuState = null;
  var clickTimer = null;
  var resizeTimer = null;
  var lastTheme = null;
  var pendingView = null;
  // 图标 DOM 复用缓存：切分栏时不再重建节点/重新解码 PNG（这是之前卡顿的主因）
  var tileCache = Object.create(null);

  /* ------------------------------------------------------------------------
     4. 设置归一化 / 应用
     ------------------------------------------------------------------------ */
  function normalizeSettings(raw) {
    var s = Object.assign({}, DEFAULT_SETTINGS, (raw && typeof raw === 'object') ? raw : {});
    s.favorites = unique(Array.isArray(s.favorites) ? s.favorites : []);
    s.hidden = unique(Array.isArray(s.hidden) ? s.hidden : []);
    s.groups = (Array.isArray(s.groups) ? s.groups : []).map(function (g) {
      g = g && typeof g === 'object' ? g : {};
      return {
        id: String(g.id || ('g-' + Math.random().toString(36).slice(2, 8))),
        name: String(g.name || '未命名分组'),
        icon: typeof g.icon === 'string' && g.icon ? g.icon : '📁',
        paths: unique(Array.isArray(g.paths) ? g.paths : [])
      };
    }).filter(function (g) { return !!g.name; });
    s.lastOpened = (s.lastOpened && typeof s.lastOpened === 'object' && !Array.isArray(s.lastOpened)) ? s.lastOpened : {};
    s.recentLimit = Number.isFinite(Number(s.recentLimit)) ? clamp(Math.round(Number(s.recentLimit)), 1, 60) : 12;
    s.panelWidth = Number.isFinite(Number(s.panelWidth)) ? clamp(Math.round(Number(s.panelWidth)), 900, 1600) : 1180;
    s.panelOpacity = Number.isFinite(Number(s.panelOpacity)) ? clamp(Number(s.panelOpacity), 0.6, 1) : 0.94;
    s.gridSize = ['s', 'm', 'l'].indexOf(s.gridSize) >= 0 ? s.gridSize : 'm';
    s.sortMode = ['name', 'mtime', 'kind', 'size'].indexOf(s.sortMode) >= 0 ? s.sortMode : 'name';
    s.themeMode = (s.themeMode === 'pure' || s.themeMode === 'wallpaper') ? s.themeMode : 'wallpaper';
    s.hotkey = (typeof s.hotkey === 'string' && s.hotkey.trim()) ? s.hotkey.trim() : DEFAULT_SETTINGS.hotkey;
    s.hideDesktopIcons = typeof s.hideDesktopIcons === 'boolean' ? s.hideDesktopIcons : null;
    s.restoreIconsOnQuit = typeof s.restoreIconsOnQuit === 'boolean' ? s.restoreIconsOnQuit : true;
    s.hideAfterLaunch = s.hideAfterLaunch !== false;
    s.showHidden = !!s.showHidden;
    s.autoLaunch = !!s.autoLaunch;
    return s;
  }

  function effectiveHideIcons() {
    if (state.settings && typeof state.settings.hideDesktopIcons === 'boolean') return state.settings.hideDesktopIcons;
    if (state.status && typeof state.status.desktopIconsHidden === 'boolean') return state.status.desktopIconsHidden;
    return false;
  }

  function setTintOpacity(opacity) {
    var v = clamp(Number(opacity) || 0.8, 0.6, 1);
    // 更透明的映射：默认值下白色 tint 明显变薄，让壁纸水色透出来
    var tint = 0.34 + (v - 0.6) * 1.35;
    document.documentElement.style.setProperty('--tint-op', tint.toFixed(3));
  }

  function applySettings() {
    var s = state.settings;
    if (!s) return;
    document.documentElement.style.setProperty('--panel-max-w', clamp(Number(s.panelWidth) || 1180, 900, 1600) + 'px');
    document.documentElement.style.setProperty('--tile-w', (TILE_WIDTH[s.gridSize] || 104) + 'px');
    setTintOpacity(s.panelOpacity);
    dom.panel.classList.toggle('pure', s.themeMode === 'pure');
    if (lastTheme !== null && lastTheme !== s.themeMode) {
      paintBackground();
    }
    lastTheme = s.themeMode;
  }

  /* ------------------------------------------------------------------------
     5. Toast
     ------------------------------------------------------------------------ */
  var TOAST_ICONS = { success: 'check', error: 'warning', info: 'info' };

  function toast(message, type, duration) {
    if (!dom.toastLayer || !message) return;
    type = type || 'info';
    var box = el('div', 'toast ' + type);
    box.innerHTML = '<span class="toast-ic">' + icon(TOAST_ICONS[type] || 'info') + '</span><span class="toast-msg"></span>';
    box.querySelector('.toast-msg').textContent = String(message);
    dom.toastLayer.appendChild(box);
    requestAnimationFrame(function () { box.classList.add('in'); });
    while (dom.toastLayer.children.length > 3) {
      dom.toastLayer.removeChild(dom.toastLayer.firstElementChild);
    }
    setTimeout(function () {
      box.classList.remove('in');
      box.classList.add('out');
      setTimeout(function () { if (box.parentNode) box.parentNode.removeChild(box); }, 240);
    }, duration || 2500);
  }

  /* ------------------------------------------------------------------------
     6. 模态锁（与主进程保持“弹窗时不失焦隐藏”）
     ------------------------------------------------------------------------ */
  function syncModalLock() {
    if (!api || typeof api.setModalOpen !== 'function') return;
    try { api.setModalOpen(lockDepth > 0); } catch (e) { /* 旧版主进程忽略 */ }
  }

  function pushModalLock() {
    lockDepth += 1;
    syncModalLock();
    return function () {
      lockDepth = Math.max(0, lockDepth - 1);
      syncModalLock();
    };
  }

  /* ------------------------------------------------------------------------
     7. 壁纸底图（canvas 模糊）
     ------------------------------------------------------------------------ */
  function loadImage(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.decoding = 'async';
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片加载失败')); };
      img.src = src;
    });
  }

  function drawWallpaper(img) {
    if (!img || !dom.bgCanvas || !dom.panel) return;
    var w = Math.max(1, dom.panel.clientWidth);
    var h = Math.max(1, dom.panel.clientHeight);
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var canvas = dom.bgCanvas;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var sw = Math.max(80, Math.round(w * 0.32));
    var sh = Math.max(60, Math.round(h * 0.32));
    var off = document.createElement('canvas');
    off.width = sw;
    off.height = sh;
    var octx = off.getContext('2d');
    if (!octx) return;
    try { octx.filter = 'blur(46px)'; } catch (e) { /* 忽略 */ }
    var iw = img.naturalWidth || img.width || 1;
    var ih = img.naturalHeight || img.height || 1;
    var scale = Math.max(sw / iw, sh / ih) * 1.28;
    var dw = iw * scale;
    var dh = ih * scale;
    octx.drawImage(img, (sw - dw) / 2, (sh - dh) / 2, dw, dh);
    try { octx.filter = 'none'; } catch (e) { /* 忽略 */ }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, 0, 0, w, h);
    canvas.style.opacity = '1';
    dom.panel.classList.remove('wallpaper-failed');
  }

  async function paintBackground() {
    if (!state.settings || state.settings.themeMode === 'pure') {
      dom.panel.classList.add('pure');
      return;
    }
    dom.panel.classList.remove('pure');
    if (state.wallpaper === undefined) {
      var wp = null;
      try {
        if (api && typeof api.getWallpaper === 'function') wp = await api.getWallpaper();
      } catch (e) {
        wp = null;
      }
      state.wallpaper = (wp && typeof wp === 'object') ? wp : null;
    }
    var sources = [];
    if (state.wallpaper && state.wallpaper.dataUrl && typeof state.wallpaper.dataUrl === 'string') {
      sources.push(state.wallpaper.dataUrl);
    }
    sources.push('../../assets/wallpaper.jpg');
    for (var i = 0; i < sources.length; i += 1) {
      try {
        var img = await loadImage(sources[i]);
        state.wallpaperImg = img;
        drawWallpaper(img);
        if (state.wallpaper && state.wallpaper.palette) {
          var palette = state.wallpaper.palette;
          if (palette && /^#[0-9a-f]{6}$/i.test(String(palette.light || ''))) {
            dom.panel.style.setProperty('--wp-light', palette.light);
          }
        }
        return;
      } catch (e) { /* 尝试下一个来源 */ }
    }
    state.wallpaperImg = null;
    dom.panel.classList.add('wallpaper-failed');
    dom.bgCanvas.style.opacity = '0';
    console.warn('[vault] 壁纸不可用，已降级为水蓝渐变');
  }

  /* ------------------------------------------------------------------------
     8. 数据加载
     ------------------------------------------------------------------------ */
  function fallbackStatus() {
    return {
      version: '—', hotkey: state.settings ? state.settings.hotkey : 'Control+Alt+Space',
      hotkeyOk: true, autoLaunch: false, itemCount: 0, lastSnapshot: null,
      desktopLayoutBackedUp: false, wallpaperPath: '', dataDir: '', backupsDir: '',
      loggedIn: false, desktopIconsHidden: false
    };
  }

  async function loadStatus(opts) {
    opts = opts || {};
    try {
      var s = await api.status();
      if (s && typeof s === 'object') {
        state.status = Object.assign(fallbackStatus(), s);
        if (state.status.lastSnapshot === undefined) state.status.lastSnapshot = null;
        return state.status;
      }
      throw new Error('状态数据为空');
    } catch (err) {
      if (!state.status) state.status = fallbackStatus();
      if (!opts.silent) toast('读取运行状态失败：' + errorText(err), 'error');
      return state.status;
    }
  }

  async function loadSettings(opts) {
    opts = opts || {};
    try {
      var raw = await api.getSettings();
      state.settings = normalizeSettings(raw);
      if (!raw || typeof raw.hideDesktopIcons !== 'boolean') {
        if (state.status && typeof state.status.desktopIconsHidden === 'boolean') {
          state.settings.hideDesktopIcons = state.status.desktopIconsHidden;
        }
      }
      applySettings();
      return state.settings;
    } catch (err) {
      if (!opts.silent) toast('读取设置失败：' + errorText(err), 'error');
      if (!state.settings) state.settings = normalizeSettings(null);
      return state.settings;
    }
  }

  async function loadSnapshots(silent) {
    try {
      var list = await api.listSnapshots();
      state.snapshots = Array.isArray(list) ? list.filter(function (s) { return s && s.id; }) : [];
      if (state.status && !state.status.lastSnapshot && state.snapshots.length) {
        state.status.lastSnapshot = state.snapshots[0];
      }
      return state.snapshots;
    } catch (err) {
      state.snapshots = state.snapshots || [];
      if (!silent) toast('读取快照列表失败：' + errorText(err), 'error');
      return state.snapshots;
    }
  }

  function normalizeItem(raw) {
    if (!raw || typeof raw.path !== 'string' || !raw.path) return null;
    var kind = ['shortcut', 'folder', 'file'].indexOf(raw.kind) >= 0 ? raw.kind : 'file';
    var fileName = String(raw.fileName || raw.name || '');
    var name = String(raw.name || fileName || raw.path.split('\\').pop() || raw.path);
    return {
      path: raw.path,
      name: name,
      fileName: fileName,
      ext: typeof raw.ext === 'string' ? raw.ext.toLowerCase() : '',
      kind: kind,
      subtype: String(raw.subtype || 'other'),
      root: raw.root || 'desktop',
      size: Number(raw.size) || 0,
      mtime: Number(raw.mtime) || 0,
      icon: typeof raw.icon === 'string' ? raw.icon : '',
      target: raw.target,
      missing: !!raw.missing
    };
  }

  function computeCounts(items) {
    var favSet = Object.create(null);
    (state.settings.favorites || []).forEach(function (p) { favSet[p] = 1; });
    var counts = { all: items.length, shortcut: 0, folder: 0, file: 0, favorite: 0, recent: 0 };
    var recentSeen = 0;
    items.forEach(function (it) {
      if (it.kind === 'shortcut') counts.shortcut += 1;
      else if (it.kind === 'folder') counts.folder += 1;
      else counts.file += 1;
      if (favSet[it.path]) counts.favorite += 1;
      if (state.settings.lastOpened && state.settings.lastOpened[it.path]) recentSeen += 1;
    });
    counts.recent = Math.min(recentSeen, state.settings.recentLimit || 12);
    return counts;
  }

  function recomputeCounts() { state.counts = computeCounts(state.items); }

  async function loadScan(opts) {
    opts = opts || {};
    state.loading = true;
    state.error = null;
    if (!state.items.length) {
      showLoadingState('正在整理桌面…', '读取桌面条目、图标与快捷方式');
    } else if (!opts.silent) {
      setScanBusy('正在刷新…');
    }
    try {
      var res = await api.scan(!!opts.force);
      if (!res || !Array.isArray(res.items)) throw new Error('扫描结果不完整');
      state.scan = res;
      state.items = res.items.map(normalizeItem).filter(Boolean);
      state.itemMap = new Map();
      state.items.forEach(function (it) { state.itemMap.set(it.path, it); });
      // 新一轮扫描（图标/顺序可能变了）：整块缓存失效，重建一次后切分栏即复用
      tileCache = Object.create(null);
      state.loading = false;
      state.error = null;
      recomputeCounts();
      clearScanState();
      renderSidebar();
      renderContent(!!opts.animate);
      renderStatus();
      if (res.errors && res.errors.length) {
        renderStatus();
      }
    } catch (err) {
      state.loading = false;
      state.error = errorText(err);
      clearScanState();
      if (!state.items.length) {
        showErrorState(state.error);
      } else {
        toast('刷新桌面失败：' + state.error, 'error');
      }
      renderStatus();
    }
  }

  /* ------------------------------------------------------------------------
     9. 分栏 / 列表数据
     ------------------------------------------------------------------------ */
  function sectionLabel(id) {
    for (var i = 0; i < BASE_SECTIONS.length; i += 1) {
      if (BASE_SECTIONS[i].id === id) return BASE_SECTIONS[i].label;
    }
    if (typeof id === 'string' && id.indexOf('group:') === 0) {
      var g = findGroup(id.slice(6));
      return g ? g.name : '分组';
    }
    return '全部';
  }

  function findGroup(id) {
    var groups = state.settings ? state.settings.groups : [];
    for (var i = 0; i < groups.length; i += 1) if (groups[i].id === id) return groups[i];
    return null;
  }

  function itemsForSection(id) {
    var items = state.items;
    switch (id) {
      case 'all': return items.slice();
      case 'shortcut': return items.filter(function (it) { return it.kind === 'shortcut'; });
      case 'folder': return items.filter(function (it) { return it.kind === 'folder'; });
      case 'file': return items.filter(function (it) { return it.kind === 'file'; });
      case 'favorite': {
        var out = [];
        (state.settings.favorites || []).forEach(function (p) {
          var it = state.itemMap.get(p);
          if (it) out.push(it);
        });
        return out;
      }
      case 'recent': {
        var lastOpened = state.settings.lastOpened || {};
        var pairs = [];
        Object.keys(lastOpened).forEach(function (p) {
          var it = state.itemMap.get(p);
          if (it) pairs.push([it, Number(lastOpened[p]) || 0]);
        });
        pairs.sort(function (a, b) { return b[1] - a[1]; });
        return pairs.slice(0, state.settings.recentLimit || 12).map(function (pair) { return pair[0]; });
      }
      default: {
        if (typeof id === 'string' && id.indexOf('group:') === 0) {
          var group = findGroup(id.slice(6));
          if (!group) return [];
          var result = [];
          group.paths.forEach(function (p) {
            var it = state.itemMap.get(p);
            if (it) result.push(it);
          });
          return result;
        }
        return [];
      }
    }
  }

  function matchQuery(item, q) {
    if (!q) return true;
    if (item.name && item.name.toLowerCase().indexOf(q) >= 0) return true;
    if (item.fileName && item.fileName.toLowerCase().indexOf(q) >= 0) return true;
    if (item.target && String(item.target).toLowerCase().indexOf(q) >= 0) return true;
    if (item.path && item.path.toLowerCase().indexOf(q) >= 0) return true;
    return false;
  }

  function currentList() {
    var q = state.query.trim().toLowerCase();
    if (q) {
      return state.items.filter(function (it) { return matchQuery(it, q); });
    }
    return itemsForSection(state.section);
  }

  /* ------------------------------------------------------------------------
     10. 侧栏渲染
     ------------------------------------------------------------------------ */
  function groupCount(group) {
    var n = 0;
    (group.paths || []).forEach(function (p) { if (state.itemMap.has(p)) n += 1; });
    return n;
  }

  function makeNavItem(sec) {
    var btn = el('button', 'nav-item' + (state.section === sec.id ? ' active' : ''));
    btn.type = 'button';
    var count = state.counts && Number.isFinite(Number(state.counts[sec.id])) ? Number(state.counts[sec.id]) : 0;
    btn.innerHTML = '<span class="nav-ic">' + icon(sec.icon) + '</span>' +
      '<span class="nav-label">' + esc(sec.label) + '</span>' +
      '<span class="nav-count">' + count + '</span>';
    btn.setAttribute('aria-pressed', state.section === sec.id ? 'true' : 'false');
    btn.addEventListener('click', function () { selectSection(sec.id); });
    return btn;
  }

  function renderSidebar() {
    dom.navBase.innerHTML = '';
    BASE_SECTIONS.forEach(function (sec) { dom.navBase.appendChild(makeNavItem(sec)); });

    dom.navGroups.innerHTML = '';
    var groups = (state.settings && state.settings.groups) || [];
    if (!groups.length) {
      var empty = el('div', 'nav-empty', '还没有自定义分组。右键图标即可加入，或点下方新建。');
      dom.navGroups.appendChild(empty);
    }
    groups.forEach(function (group) {
      var row = el('div', 'nav-row');
      var btn = el('button', 'nav-item' + (state.section === 'group:' + group.id ? ' active' : ''));
      btn.type = 'button';
      var icoHtml = ICONS[group.icon] ? '<span class="nav-ic">' + icon(group.icon) + '</span>'
        : '<span class="nav-emoji" aria-hidden="true">' + esc(group.icon || '📁') + '</span>';
      btn.innerHTML = icoHtml +
        '<span class="nav-label">' + esc(group.name) + '</span>' +
        '<span class="nav-count">' + groupCount(group) + '</span>';
      btn.setAttribute('aria-pressed', state.section === 'group:' + group.id ? 'true' : 'false');
      btn.addEventListener('click', function () { selectSection('group:' + group.id); });
      btn.addEventListener('contextmenu', function (event) {
        event.preventDefault();
        event.stopPropagation();
        openGroupMenu(group, event.clientX, event.clientY);
      });

      var more = el('button', 'nav-more');
      more.type = 'button';
      more.innerHTML = icon('more');
      more.setAttribute('aria-label', '管理分组「' + group.name + '」');
      more.title = '重命名 / 删除分组';
      more.addEventListener('click', function (event) {
        event.preventDefault();
        event.stopPropagation();
        var rect = more.getBoundingClientRect();
        openGroupMenu(group, rect.right, rect.bottom + 2);
      });
      row.appendChild(btn);
      row.appendChild(more);
      dom.navGroups.appendChild(row);
    });

    requestAnimationFrame(function () {
      var active = dom.navBase.querySelector('.nav-item.active') || dom.navGroups.querySelector('.nav-item.active');
      if (active && active.scrollIntoView) active.scrollIntoView({ block: 'nearest' });
    });
  }

  function selectSection(id) {
    if (typeof id === 'string' && id.indexOf('group:') === 0 && !findGroup(id.slice(6))) {
      id = 'all';
    }
    var changed = state.section !== id || !!state.query;
    state.section = id;
    if (state.query) {
      state.query = '';
      dom.searchInput.value = '';
      updateSearchClear();
    }
    // 点当前分栏不做无谓重绘
    if (!changed) {
      renderSidebar();
      return;
    }
    state.selectedPath = null;
    renderSidebar();
    // 切分栏不播 stagger 动画：118 项逐个延迟最多 240ms，会明显感觉"卡"
    renderContent(false);
    dom.grid.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     11. 内容头 / 网格渲染
     ------------------------------------------------------------------------ */
  function updateSectionHead(list) {
    var title;
    var hint;
    if (state.query) {
      title = '搜索结果';
      hint = list.length + ' 项 · “' + state.query + '”';
    } else if (state.section === 'all' || ['shortcut', 'folder', 'file', 'favorite', 'recent'].indexOf(state.section) >= 0) {
      title = sectionLabel(state.section);
      hint = list.length + ' 项';
    } else {
      title = '分组 · ' + sectionLabel(state.section);
      hint = list.length + ' 项';
    }
    dom.sectionTitle.textContent = title;
    dom.sectionHint.textContent = hint;
  }

  function setScanBusy(text) {
    dom.scanState.innerHTML = '<span class="spinner-mini"></span><span></span>';
    dom.scanState.lastElementChild.textContent = text;
  }

  function clearScanState() {
    dom.scanState.textContent = '';
  }

  function hideStatePanel() {
    dom.stateEl.hidden = true;
    dom.stateEl.innerHTML = '';
    dom.grid.hidden = false;
  }

  function showLoadingState(title, desc) {
    dom.grid.hidden = true;
    dom.stateEl.hidden = false;
    dom.stateEl.className = 'state loading';
    dom.stateEl.innerHTML = '<div class="state-illu"><div class="spinner"></div></div>' +
      '<div class="state-title"></div><div class="state-desc"></div>' +
      '<div class="progress"><i style="width:5%"></i></div>';
    dom.stateEl.querySelector('.state-title').textContent = title || '正在整理桌面…';
    dom.stateEl.querySelector('.state-desc').textContent = desc || '';
    state.loadingEls = {
      titleEl: dom.stateEl.querySelector('.state-title'),
      descEl: dom.stateEl.querySelector('.state-desc'),
      barEl: dom.stateEl.querySelector('.progress > i')
    };
  }

  function showStatePanel(cfg) {
    dom.grid.hidden = true;
    dom.stateEl.hidden = false;
    dom.stateEl.className = 'state ' + (cfg.kind || '');
    dom.stateEl.innerHTML = '<div class="state-illu">' + icon(cfg.icon || 'emptyBox') + '</div>' +
      '<div class="state-title"></div><div class="state-desc"></div>' +
      '<div class="state-actions"></div>';
    dom.stateEl.querySelector('.state-title').textContent = cfg.title || '';
    dom.stateEl.querySelector('.state-desc').textContent = cfg.desc || '';
    var actions = dom.stateEl.querySelector('.state-actions');
    (cfg.actions || []).forEach(function (action) {
      var btn = el('button', 'state-btn', action.label);
      btn.type = 'button';
      btn.addEventListener('click', action.onClick);
      actions.appendChild(btn);
    });
    if (!(cfg.actions && cfg.actions.length)) actions.remove();
    state.loadingEls = null;
  }

  function showErrorState(message) {
    showStatePanel({
      kind: 'error',
      icon: 'warning',
      title: '桌面读取失败',
      desc: (message || '未知错误') + '。请确认主进程已启动，或稍后重试。',
      actions: [{ label: '重新扫描', onClick: function () { loadScan({ force: true }); } }]
    });
  }

  function showEmptyForContext() {
    var q = state.query.trim();
    if (q) {
      showStatePanel({
        kind: 'empty',
        icon: 'searchEmpty',
        title: '没有找到“' + q + '”',
        desc: '换个关键词试试，或清空搜索查看全部条目。',
        actions: [{ label: '清空搜索', onClick: function () { clearSearch(); } }]
      });
      return;
    }
    if (state.section === 'favorite') {
      showStatePanel({
        kind: 'empty', icon: 'star', title: '收藏还是空的',
        desc: '在任意条目上点击右键，选择「收藏」；收藏的内容会集中在这里。'
      });
      return;
    }
    if (state.section === 'recent') {
      showStatePanel({
        kind: 'empty', icon: 'clock', title: '还没有最近记录',
        desc: '在这个面板里打开过的条目，会按时间出现在这里。'
      });
      return;
    }
    if (state.section.indexOf('group:') === 0) {
      var group = findGroup(state.section.slice(6));
      showStatePanel({
        kind: 'empty', icon: 'folder', title: '「' + (group ? group.name : '分组') + '」里还没有条目',
        desc: '右键任意条目 →「加入分组」，把它收进这个分组。'
      });
      return;
    }
    if (state.items.length) {
      showStatePanel({
        kind: 'empty', icon: 'emptyBox', title: '这一栏还是空的',
        desc: '切换到别的分栏看看，或按 Ctrl+F 搜索整个桌面仓库。'
      });
      return;
    }
    showStatePanel({
      kind: 'empty', icon: 'whaleLine', title: '桌面上还没有可显示的条目',
      desc: '把文件放到桌面后重新扫描；如果你隐藏过条目，可以在设置里恢复。',
      actions: [{ label: '重新扫描', onClick: function () { loadScan({ force: true }); } }]
    });
  }

  var FALLBACK_ICON_CACHE = {};
  function fallbackIcon(subtype) {
    if (FALLBACK_ICON_CACHE[subtype]) return FALLBACK_ICON_CACHE[subtype];
    var palettes = {
      folder: ['#8ec9ee', '#4f86c8'], image: ['#8fe0d6', '#3fa79d'], sheet: ['#8fd9a8', '#3f9a6c'],
      pdf: ['#f2b0b6', '#cf6573'], doc: ['#9dc3f2', '#5d82c6'], slide: ['#f2bd93', '#d17c49'],
      exe: ['#a5b4ee', '#5d6cc2'], link: ['#a6d6f4', '#4f94c9'], lnk: ['#a6d6f4', '#4f94c9'],
      archive: ['#d8bb90', '#a97f52'], code: ['#9fd0a4', '#4e9562'], text: ['#c2cedb', '#7d8fa4'],
      video: ['#aeb1ef', '#6a6dc7'], audio: ['#f0b1cf', '#c66a99'], disk: ['#a9c2d6', '#6887a3']
    };
    var p = palettes[subtype] || ['#c3d3e1', '#8399ae'];
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">' +
      '<defs><linearGradient id="g" x1="8" y1="4" x2="88" y2="92" gradientUnits="userSpaceOnUse">' +
      '<stop offset="0" stop-color="' + p[0] + '"/><stop offset="1" stop-color="' + p[1] + '"/></linearGradient></defs>' +
      '<rect width="96" height="96" rx="23" fill="url(#g)"/>' +
      '<path d="M0 0h96v46C64 36 30 30 0 38z" fill="#fff" opacity=".16"/>' +
      '<path d="M30 22h26l14 14v38H30z" fill="#fff" opacity=".92"/>' +
      '<path d="M56 22v14h14" fill="none" stroke="' + p[1] + '" stroke-width="4"/>' +
      '<path d="M39 48h24M39 58h24M39 68h14" stroke="' + p[1] + '" stroke-opacity=".5" stroke-width="3.4" stroke-linecap="round"/>' +
      '</svg>';
    var uri = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    FALLBACK_ICON_CACHE[subtype] = uri;
    return uri;
  }

  function kindLabel(item) {
    if (item.kind === 'folder') return '文件夹';
    if (item.kind === 'shortcut') return '快捷方式';
    return '文件';
  }

  function buildTile(item, index, animate) {
    var tile = el('div', 'tile');
    tile.dataset.path = item.path;
    tile.dataset.kind = item.kind;
    tile.id = 'tile-' + index;
    tile.setAttribute('role', 'option');
    tile.setAttribute('aria-selected', 'false');
    tile.setAttribute('aria-label', kindLabel(item) + '：' + item.name);
    tile.tabIndex = -1;
    tile.title = item.path + (item.target ? '\n目标：' + item.target : '');
    if (item.missing) tile.classList.add('is-missing');
    if (animate) {
      tile.classList.add('stagger');
      tile.style.setProperty('--d', Math.min(index * 12, 240) + 'ms');
    }

    var iconWrap = el('span', 'tile-icon');
    var img = document.createElement('img');
    img.width = 44;
    img.height = 44;
    img.alt = '';
    img.draggable = false;
    img.decoding = 'async';
    img.src = item.icon || fallbackIcon(item.subtype);
    img.addEventListener('error', function handleIconError() {
      img.removeEventListener('error', handleIconError);
      img.src = fallbackIcon(item.subtype || 'other');
    });
    iconWrap.appendChild(img);
    var dot = el('span', 'tile-kind-dot k-' + (item.kind === 'shortcut' ? 'shortcut' : item.kind));
    dot.setAttribute('aria-hidden', 'true');
    iconWrap.appendChild(dot);

    var name = el('span', 'tile-name', item.name);
    tile.appendChild(iconWrap);
    tile.appendChild(name);

    var favorite = (state.settings.favorites || []).indexOf(item.path) >= 0;
    if (favorite) {
      var flag = el('span', 'tile-flag');
      flag.innerHTML = icon('starFill');
      flag.setAttribute('aria-hidden', 'true');
      tile.appendChild(flag);
    } else if (item.missing) {
      var miss = el('span', 'tile-flag is-missing');
      miss.innerHTML = icon('warning');
      miss.setAttribute('aria-hidden', 'true');
      tile.appendChild(miss);
    }
    return tile;
  }

  var lastSelectedEl = null;
  function setSelected(path, scroll) {
    state.selectedPath = path || null;
    var tiles = dom.grid.querySelectorAll('.tile');
    var nextEl = null;
    for (var i = 0; i < tiles.length; i += 1) {
      if (state.selectedPath && tiles[i].dataset.path === state.selectedPath) { nextEl = tiles[i]; break; }
    }
    if (lastSelectedEl && lastSelectedEl !== nextEl) {
      lastSelectedEl.classList.remove('selected');
      lastSelectedEl.setAttribute('aria-selected', 'false');
      lastSelectedEl.tabIndex = -1;
    }
    if (nextEl) {
      nextEl.classList.add('selected');
      nextEl.setAttribute('aria-selected', 'true');
      nextEl.tabIndex = 0;
      if (dom.grid.getAttribute('aria-activedescendant') !== nextEl.id) {
        dom.grid.setAttribute('aria-activedescendant', nextEl.id);
      }
    } else {
      dom.grid.removeAttribute('aria-activedescendant');
    }
    lastSelectedEl = nextEl;
    if (scroll && nextEl && nextEl.scrollIntoView) nextEl.scrollIntoView({ block: 'nearest' });
  }

  function renderTiles(list, animate, key) {
    if (!list.length) {
      if (state.loading && !state.items.length) {
        if (!dom.stateEl.classList.contains('loading')) showLoadingState('正在整理桌面…', '读取桌面条目、图标与快捷方式');
      } else if (state.error && !state.items.length) {
        showErrorState(state.error);
      } else {
        showEmptyForContext();
      }
      return;
    }
    hideStatePanel();
    var scrollTop = dom.gridScroll.scrollTop;
    var sameKey = key === state.lastListKey;
    state.lastListKey = key;

    dom.grid.textContent = '';
    var frag = document.createDocumentFragment();
    list.forEach(function (item, index) {
      var favorite = (state.settings.favorites || []).indexOf(item.path) >= 0;
      var missing = !!item.missing;
      var entry = tileCache[item.path];
      if (!entry || entry.icon !== item.icon || entry.fav !== favorite || entry.missing !== missing) {
        entry = { el: buildTile(item, index, false), icon: item.icon, fav: favorite, missing: missing };
        tileCache[item.path] = entry;
      }
      var node = entry.el;
      node.id = 'tile-' + index;
      if (animate) {
        node.classList.add('stagger');
        node.style.setProperty('--d', Math.min(index * 12, 240) + 'ms');
      } else if (node.classList.contains('stagger')) {
        node.classList.remove('stagger');
        node.style.removeProperty('--d');
      }
      frag.appendChild(node);
    });
    dom.grid.appendChild(frag);

    var stillThere = false;
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].path === state.selectedPath) { stillThere = true; break; }
    }
    if (!stillThere) state.selectedPath = list[0].path;
    setSelected(state.selectedPath, false);

    dom.gridScroll.scrollTop = sameKey ? scrollTop : 0;
  }

  function renderContent(animate) {
    var list = currentList();
    updateSectionHead(list);
    var key = state.query.trim() ? 'q:' + state.query.trim() : 's:' + state.section;
    renderTiles(list, animate, key);
  }

  /* ------------------------------------------------------------------------
     12. 底栏渲染
     ------------------------------------------------------------------------ */
  function renderStatus() {
    var counts = state.counts || { all: 0, shortcut: 0, folder: 0, file: 0, favorite: 0, recent: 0 };
    var errors = (state.scan && Array.isArray(state.scan.errors)) ? state.scan.errors : [];
    var html = '<span>共 <b>' + counts.all + '</b> 项</span>' +
      '<span class="status-dot"></span>' +
      '<span>快捷方式 <b>' + counts.shortcut + '</b></span>' +
      '<span class="status-dot"></span>' +
      '<span>文件夹 <b>' + counts.folder + '</b></span>' +
      '<span class="status-dot"></span>' +
      '<span>文件 <b>' + counts.file + '</b></span>';
    if (errors.length) {
      html += '<span class="status-dot"></span><span class="status-warn" title="' + esc(errors.join('；')) + '">' +
        icon('warning') + '<span>' + errors.length + ' 个错误</span></span>';
    }
    dom.statusCounts.innerHTML = html;

    var status = state.status || fallbackStatus();
    var accel = status.hotkey || state.settings.hotkey;
    var hotkeyOk = status.hotkeyOk !== false;
    dom.hotkeyChip.classList.toggle('warn', !hotkeyOk);
    dom.hotkeyChip.innerHTML = icon('keyboard') + hotkeyHtml(accel);
    dom.hotkeyChip.title = hotkeyOk
      ? '呼出 / 收起面板：' + formatHotkey(accel)
      : '热键 ' + formatHotkey(accel) + ' 可能被占用，主进程已尝试回退';

    var last = status.lastSnapshot || (state.snapshots && state.snapshots[0]) || null;
    if (last && last.createdAt) {
      dom.snapChip.innerHTML = icon('snapshot') + '<span>上次快照 ' + esc(formatShortTime(last.createdAt)) + '</span>';
      dom.snapChip.title = '上次快照：' + formatFullTime(last.createdAt) +
        (last.label ? ' · ' + last.label : '') + '（' + formatBytes(last.sizeBytes) + '）';
    } else {
      dom.snapChip.innerHTML = icon('snapshot') + '<span>暂无快照</span>';
      dom.snapChip.title = '还没有备份快照，可在回档中心创建';
    }

    var hidden = !!(state.status && state.status.desktopIconsHidden === true);
    dom.desktopIconFlag.hidden = !hidden;
  }

  /* ------------------------------------------------------------------------
     13. 条目操作
     ------------------------------------------------------------------------ */
  function requestOpen(item) {
    if (!item) return;
    openItem(item);
  }

  function openItem(item) {
    if (!item) return;
    if (DEMO) {
      toast('演示模式：打开「' + item.name + '」', 'info');
    }
    Promise.resolve()
      .then(function () { return api.openItem(item.path); })
      .then(function (res) {
        if (res && res.ok === false) {
          toast('打开失败：' + (res.error || '未知错误'), 'error');
          return;
        }
        state.settings.lastOpened[item.path] = Date.now();
        if (!DEMO && state.settings.hideAfterLaunch) {
          try {
            var hideResult = api.hidePanel();
            if (hideResult && typeof hideResult.catch === 'function') hideResult.catch(function () {});
          } catch (e) { /* 忽略 */ }
        }
      })
      .catch(function (err) {
        toast('打开失败：' + errorText(err), 'error');
      });
  }

  function revealItem(item) {
    if (!item) return;
    Promise.resolve()
      .then(function () { return api.revealItem(item.path); })
      .then(function (res) {
        if (res && res.ok === false) {
          toast('打开所在位置失败', 'error');
          return;
        }
        if (DEMO) toast('演示模式：已请求打开「' + item.name + '」所在位置', 'info');
      })
      .catch(function (err) { toast('打开所在位置失败：' + errorText(err), 'error'); });
  }

  async function patchSettings(patch, opts) {
    opts = opts || {};
    try {
      var s = await api.updateSettings(patch);
      if (!s || typeof s !== 'object') throw new Error('设置更新返回为空');
      state.settings = normalizeSettings(s);
      applySettings();
      recomputeCounts();
      renderSidebar();
      renderStatus();
      if (opts.rescan) {
        await loadScan({ silent: true, force: true, animate: false });
      } else {
        renderContent(false);
      }
      if (opts.toastMsg) toast(opts.toastMsg, 'success');
      return state.settings;
    } catch (err) {
      toast((opts.errorLabel || '保存设置') + '失败：' + errorText(err), 'error');
      return null;
    }
  }

  async function toggleFavorite(item) {
    var favorites = (state.settings.favorites || []).slice();
    var index = favorites.indexOf(item.path);
    var added = index < 0;
    if (added) favorites.unshift(item.path);
    else favorites.splice(index, 1);
    await patchSettings({ favorites: favorites }, { toastMsg: added ? '已收藏「' + item.name + '」' : '已取消收藏' });
  }

  async function hideItem(item) {
    var hidden = unique((state.settings.hidden || []).concat([item.path]));
    await patchSettings({ hidden: hidden }, {
      rescan: true,
      toastMsg: '已隐藏「' + item.name + '」，可在设置里恢复'
    });
  }

  async function addItemToGroup(item, groupId) {
    var group = findGroup(groupId);
    if (!group) return;
    if (group.paths.indexOf(item.path) >= 0) {
      toast('「' + item.name + '」已经在「' + group.name + '」中', 'info');
      return;
    }
    var groups = state.settings.groups.map(function (g) {
      if (g.id !== groupId) return g;
      return Object.assign({}, g, { paths: g.paths.concat([item.path]) });
    });
    await patchSettings({ groups: groups }, { toastMsg: '已加入「' + group.name + '」' });
  }

  async function setDesktopIconsHidden(hidden) {
    hidden = !!hidden;
    if (!api || typeof api.setDesktopIconsHidden !== 'function') {
      try {
        var saved = await api.updateSettings({ hideDesktopIcons: hidden });
        if (saved) state.settings = normalizeSettings(saved);
        state.settings.hideDesktopIcons = hidden;
        if (state.status) state.status.desktopIconsHidden = hidden;
        renderStatus();
        syncIconsUI();
        toast(hidden ? '设置已保存（当前主进程不支持实时隐藏）' : '设置已保存（当前主进程不支持实时恢复）', 'info');
        return { ok: true, hidden: hidden };
      } catch (err) {
        toast('切换桌面图标失败：' + errorText(err), 'error');
        return null;
      }
    }
    try {
      var res = await api.setDesktopIconsHidden(hidden);
      if (!res || res.ok === false) {
        toast((hidden ? '隐藏' : '恢复') + '桌面图标失败：' + ((res && res.error) || '未知错误'), 'error');
        return null;
      }
      var actual = typeof res.hidden === 'boolean' ? res.hidden : hidden;
      if (state.status) state.status.desktopIconsHidden = actual;
      state.settings.hideDesktopIcons = actual;
      try {
        var s2 = await api.updateSettings({ hideDesktopIcons: actual });
        if (s2) state.settings = normalizeSettings(s2);
      } catch (e) { /* 设置落盘失败不影响实时状态 */ }
      try { state.settings.hideDesktopIcons = actual; } catch (e) { /* 忽略 */ }
      renderStatus();
      syncIconsUI();
      toast(actual ? '桌面图标已隐藏' : '桌面图标已恢复', 'success');
      return { ok: true, hidden: actual };
    } catch (err) {
      toast('切换桌面图标失败：' + errorText(err), 'error');
      return null;
    }
  }

  function syncIconsUI() {
    var modal = findModal('settings');
    if (!modal) return;
    var checkbox = modal.layer.querySelector('#setHideDesktopIcons');
    if (checkbox) checkbox.checked = effectiveHideIcons();
    var hint = modal.layer.querySelector('#iconsStateHint');
    if (hint) {
      hint.textContent = effectiveHideIcons()
        ? '当前：桌面图标已隐藏，只在本面板里可见。'
        : '当前：桌面图标正常显示。';
    }
  }

  /* ------------------------------------------------------------------------
     14. 滚动容器 / 键盘选择
     ------------------------------------------------------------------------ */
  function currentTiles() { return $$('.tile', dom.grid); }

  function focusSearch() {
    if (!dom.searchInput) return;
    dom.searchInput.focus();
    try { dom.searchInput.select(); } catch (e) { /* 忽略 */ }
  }

  function openSelectedOrFirst() {
    var list = currentList();
    if (!list.length) return;
    var item = state.itemMap.get(state.selectedPath) || list[0];
    if (item) openItem(item);
  }

  function moveSelection(dx, dy) {
    var tiles = currentTiles();
    if (!tiles.length) return;
    var idx = -1;
    for (var i = 0; i < tiles.length; i += 1) {
      if (tiles[i].dataset.path === state.selectedPath) { idx = i; break; }
    }
    if (idx < 0) {
      setSelected(tiles[0].dataset.path, true);
      dom.grid.focus({ preventScroll: true });
      return;
    }
    var rows = [];
    var lastTop = null;
    tiles.forEach(function (tile, index) {
      var top = Math.round(tile.offsetTop);
      if (lastTop === null || top !== lastTop) {
        rows.push([]);
        lastTop = top;
      }
      rows[rows.length - 1].push(index);
    });
    var row = 0;
    var col = 0;
    rows.forEach(function (columns, r) {
      var c = columns.indexOf(idx);
      if (c >= 0) { row = r; col = c; }
    });
    var next = idx;
    if (dy) {
      var targetRow = clamp(row + dy, 0, rows.length - 1);
      if (targetRow === row) return;
      var targetColumns = rows[targetRow];
      next = targetColumns[clamp(col, 0, targetColumns.length - 1)];
    } else if (dx) {
      next = idx + dx;
      if (next < 0 || next >= tiles.length) return;
    } else {
      return;
    }
    setSelected(tiles[next].dataset.path, true);
    dom.grid.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     15. 搜索
     ------------------------------------------------------------------------ */
  function updateSearchClear() {
    if (!dom.searchClear) return;
    dom.searchClear.hidden = !dom.searchInput.value;
    if (dom.searchKbd) dom.searchKbd.hidden = !!dom.searchInput.value;
  }

  function clearSearch() {
    state.query = '';
    state.selectedPath = null;
    dom.searchInput.value = '';
    updateSearchClear();
    renderContent(false);
    focusSearch();
  }

  function bindSearch() {
    dom.searchInput.addEventListener('input', function () {
      state.query = dom.searchInput.value.trim();
      updateSearchClear();
      renderContent(false);
    });
    dom.searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        var list = currentList();
        if (state.query.trim() && list.length) {
          event.preventDefault();
          event.stopPropagation();
          openItem(list[0]);
        }
      }
    });
    dom.searchClear.addEventListener('click', function () {
      clearSearch();
    });
  }

  /* ------------------------------------------------------------------------
     16. 模态基础
     ------------------------------------------------------------------------ */
  function findModal(type) {
    for (var i = modalStack.length - 1; i >= 0; i -= 1) {
      if (modalStack[i].type === type) return modalStack[i];
    }
    return null;
  }

  function topModal() { return modalStack.length ? modalStack[modalStack.length - 1] : null; }

  function closeModal(result) {
    var m = modalStack.pop();
    if (!m) return;
    if (m.layer && m.layer.parentNode) m.layer.parentNode.removeChild(m.layer);
    if (m.release) m.release();
    if (!modalStack.length) document.body.classList.remove('modal-open');
    if (m.trigger && document.contains(m.trigger)) {
      try { m.trigger.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    } else if (modalStack.length) {
      var top = topModal();
      if (top && top.card) { try { top.card.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ } }
    }
    if (typeof m.onClose === 'function') {
      m.onClose(result === undefined ? false : result);
    }
  }

  function closeAllModals() {
    while (modalStack.length) closeModal(false);
  }

  function mountModal(opts) {
    closeMenu();
    var layer = el('div', 'modal-layer' + (modalStack.length ? ' stacked' : ''));
    layer.innerHTML = '<div class="modal-scrim"></div><div class="modal-wrap"></div>';
    var wrap = layer.querySelector('.modal-wrap');
    var card = el('section', 'modal' + (opts.size ? ' ' + opts.size : ''));
    card.tabIndex = -1;
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.setAttribute('aria-labelledby', 'modalTitle');
    card.innerHTML = '<header class="modal-head"><div class="modal-head-copy">' +
      '<h2 class="modal-title" id="modalTitle">' + (opts.icon ? icon(opts.icon) : '') +
      '<span>' + esc(opts.title || '') + '</span></h2>' +
      (opts.subtitle ? '<div class="modal-sub"></div>' : '') +
      '</div><button type="button" class="modal-close" aria-label="关闭弹窗">' + icon('close') + '</button></header>' +
      '<div class="modal-body"></div>' +
      (opts.footEl ? '<div class="modal-foot"></div>' : '');
    if (opts.subtitle) card.querySelector('.modal-sub').textContent = opts.subtitle;
    var bodyEl = card.querySelector('.modal-body');
    if (opts.bodyEl) bodyEl.appendChild(opts.bodyEl);
    var footEl = card.querySelector('.modal-foot');
    if (footEl && opts.footEl) footEl.appendChild(opts.footEl);
    wrap.appendChild(card);
    if (dom.modalHost) dom.modalHost.appendChild(layer);
    else document.body.appendChild(layer);

    var trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    var entry = {
      type: opts.type || 'generic',
      layer: layer,
      card: card,
      bodyEl: bodyEl,
      footEl: footEl,
      trigger: trigger,
      release: pushModalLock(),
      onClose: opts.onClose,
      closable: opts.closable !== false,
      refs: {}
    };
    modalStack.push(entry);
    document.body.classList.add('modal-open');

    var closeBtn = card.querySelector('.modal-close');
    if (entry.closable) {
      closeBtn.addEventListener('click', function () { closeModal(false); });
      layer.querySelector('.modal-scrim').addEventListener('click', function () { closeModal(false); });
    } else {
      closeBtn.hidden = true;
    }

    requestAnimationFrame(function () {
      if (modalStack.indexOf(entry) < 0) return;
      var focusTarget = opts.initialFocus;
      if (!focusTarget && bodyEl) focusTarget = bodyEl.querySelector('[data-autofocus]');
      if (!focusTarget) focusTarget = card;
      try { focusTarget.focus({ preventScroll: true }); } catch (e) { /* 忽略 */ }
    });
    return entry;
  }

  function trapFocus(event, card) {
    var nodes = $$('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])', card)
      .filter(function (node) { return node.offsetParent !== null || node === document.activeElement; });
    if (!nodes.length) {
      event.preventDefault();
      card.focus();
      return;
    }
    var first = nodes[0];
    var last = nodes[nodes.length - 1];
    if (event.shiftKey && (document.activeElement === first || document.activeElement === card)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ------------------------------------------------------------------------
     17. 确认框 / 输入框
     ------------------------------------------------------------------------ */
  function confirmDialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var body = el('div', 'dialog-body');
      if (opts.icon) {
        var ic = el('div', 'dialog-icon ' + (opts.tone || ''));
        ic.innerHTML = icon(opts.icon);
        body.appendChild(ic);
      }
      var msg = el('p', 'dialog-msg');
      msg.textContent = opts.message || '';
      body.appendChild(msg);

      var checkbox = null;
      if (opts.checkbox) {
        var label = el('label', 'dialog-check');
        var input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = !!opts.checkbox.checked;
        label.appendChild(input);
        label.appendChild(document.createTextNode(' ' + (opts.checkbox.label || '')));
        body.appendChild(label);
        checkbox = input;
      }

      var foot = document.createDocumentFragment();
      foot.appendChild(el('span', 'spacer'));
      var cancel = el('button', 'btn-soft', opts.cancelText || '取消');
      cancel.type = 'button';
      var ok = el('button', opts.danger ? 'btn-danger' : 'btn-primary', opts.okText || '确定');
      ok.type = 'button';
      foot.appendChild(cancel);
      foot.appendChild(ok);

      var m = mountModal({
        type: 'confirm',
        title: opts.title || '请确认',
        icon: opts.titleIcon || null,
        bodyEl: body,
        footEl: foot,
        size: 'small',
        initialFocus: ok,
        onClose: function (result) {
          resolve(result && typeof result === 'object'
            ? { ok: !!result.ok, checked: checkbox ? checkbox.checked : undefined }
            : { ok: false, checked: checkbox ? checkbox.checked : undefined });
        }
      });
      if (!m) return;
      cancel.addEventListener('click', function () { closeModal({ ok: false }); });
      ok.addEventListener('click', function () { closeModal({ ok: true, checked: checkbox ? checkbox.checked : undefined }); });
    });
  }

  function groupDialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var body = el('div', 'dialog-body');
      if (opts.message) {
        var msg = el('p', 'dialog-msg');
        msg.textContent = opts.message;
        body.appendChild(msg);
      }
      var field = el('div', 'field');
      var label = el('label', 'field-label', opts.fieldLabel || '分组名称');
      label.htmlFor = 'groupNameInput';
      var input = document.createElement('input');
      input.className = 'field-input';
      input.id = 'groupNameInput';
      input.type = 'text';
      input.maxLength = 16;
      input.placeholder = '例如：网安资料';
      input.value = opts.initial || '';
      input.setAttribute('aria-label', '分组名称');
      var hint = el('div', 'hint-line', '最多 16 个字。分组只记录路径，不会移动文件。');
      field.appendChild(label);
      field.appendChild(input);
      field.appendChild(hint);
      body.appendChild(field);

      var foot = document.createDocumentFragment();
      foot.appendChild(el('span', 'spacer'));
      var cancel = el('button', 'btn-soft', '取消');
      cancel.type = 'button';
      var ok = el('button', 'btn-primary', opts.okText || '创建');
      ok.type = 'button';
      foot.appendChild(cancel);
      foot.appendChild(ok);

      function submit() {
        var name = input.value.trim().replace(/\s+/g, ' ');
        if (!name) {
          hint.textContent = '请输入分组名称';
          hint.className = 'hint-line error';
          input.focus();
          return;
        }
        if (name.length > 16) {
          hint.textContent = '分组名称最多 16 个字';
          hint.className = 'hint-line error';
          input.focus();
          return;
        }
        var duplicated = state.settings.groups.some(function (g) {
          return g.id !== opts.excludeId && g.name === name;
        });
        if (duplicated) {
          hint.textContent = '已经有同名分组了';
          hint.className = 'hint-line error';
          input.focus();
          return;
        }
        closeModal({ ok: true, name: name });
      }

      mountModal({
        type: 'group-dialog',
        title: opts.title || '新建分组',
        icon: 'folderPlus',
        bodyEl: body,
        footEl: foot,
        size: 'small',
        initialFocus: input,
        onClose: function (result) {
          resolve(result && result.ok ? { name: result.name } : null);
        }
      });
      cancel.addEventListener('click', function () { closeModal({ ok: false }); });
      ok.addEventListener('click', submit);
      input.addEventListener('keydown', function (event) {
        if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          submit();
        }
      });
    });
  }

  /* ------------------------------------------------------------------------
     18. 设置弹窗
     ------------------------------------------------------------------------ */
  function makeSettingRow(labelText, descText, controlNode) {
    var row = el('div', 'setting-row');
    var copy = el('div', 'setting-copy');
    copy.appendChild(el('div', 'setting-label', labelText));
    if (descText) copy.appendChild(el('div', 'setting-desc', descText));
    var control = el('div', 'setting-control');
    if (controlNode) control.appendChild(controlNode);
    row.appendChild(copy);
    row.appendChild(control);
    return row;
  }

  function makeSection(title, rows) {
    var section = el('section', 'settings-group');
    section.appendChild(el('div', 'settings-group-title', title));
    rows.forEach(function (row) { if (row) section.appendChild(row); });
    return section;
  }

  function toggleControl(checked, onChange, ariaLabel) {
    var label = el('label', 'toggle');
    var input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    if (ariaLabel) input.setAttribute('aria-label', ariaLabel);
    var track = el('span', 'track');
    label.appendChild(input);
    label.appendChild(track);
    input.addEventListener('change', function () { onChange(input.checked, input); });
    return { wrap: label, input: input };
  }

  function segControl(options, value, onChange) {
    var seg = el('div', 'seg');
    seg.setAttribute('role', 'group');
    options.forEach(function (option) {
      var btn = el('button', option.value === value ? 'active' : '', option.label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', option.value === value ? 'true' : 'false');
      btn.addEventListener('click', function () {
        $$('button', seg).forEach(function (node) {
          node.classList.remove('active');
          node.setAttribute('aria-pressed', 'false');
        });
        btn.classList.add('active');
        btn.setAttribute('aria-pressed', 'true');
        onChange(option.value);
      });
      seg.appendChild(btn);
    });
    return seg;
  }

  function selectControl(options, value, onChange) {
    var select = document.createElement('select');
    select.className = 'select';
    options.forEach(function (option) {
      var opt = document.createElement('option');
      opt.value = option.value;
      opt.textContent = option.label;
      if (option.value === value) opt.selected = true;
      select.appendChild(opt);
    });
    select.addEventListener('change', function () { onChange(select.value); });
    return select;
  }

  var hotkeyRecording = false;

  function renderHotkeyInto(rec, accel) {
    rec.innerHTML = formatHotkeyParts(accel).map(function (part) {
      return '<kbd>' + esc(part) + '</kbd>';
    }).join('<span class="kbd-sep" style="color:rgba(36,64,107,.35);font-size:10px">+</span>');
  }

  function buildAccel(event) {
    if (['Control', 'Alt', 'Shift', 'Meta', 'CapsLock', 'Dead'].indexOf(event.key) >= 0) return null;
    var mods = [];
    if (event.ctrlKey) mods.push('Control');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (event.metaKey) mods.push('Super');
    if (!mods.length) return null;
    var key = event.key;
    var map = {
      arrowup: 'Up', arrowdown: 'Down', arrowleft: 'Left', arrowright: 'Right',
      enter: 'Return', ' ': 'Space', escape: 'Escape', tab: 'Tab', backspace: 'Backspace',
      delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
      pageup: 'PageUp', pagedown: 'PageDown', capslock: 'Capslock', contextmenu: 'Menu',
      '+': 'Plus'
    };
    if (key.length === 1) {
      key = key.toUpperCase();
    } else {
      var mapped = map[key.toLowerCase()];
      if (!mapped) return null;
      key = mapped;
    }
    return mods.concat([key]).join('+');
  }

  function saveHotkey(accel) {
    return Promise.resolve()
      .then(function () { return api.setHotkey(accel); })
      .then(function (res) {
        if (!res || res.ok === false) {
          return { ok: false, error: (res && res.error) || '热键注册失败' };
        }
        state.settings.hotkey = res.hotkey || accel;
        if (state.status) {
          state.status.hotkey = state.settings.hotkey;
          state.status.hotkeyOk = true;
        }
        renderStatus();
        return { ok: true, hotkey: state.settings.hotkey };
      })
      .catch(function (err) { return { ok: false, error: errorText(err) }; });
  }

  function buildHotkeyRow() {
    var rec = el('button', 'hotkey-rec');
    rec.type = 'button';
    rec.setAttribute('aria-label', '呼出热键，点击后录制组合键');
    renderHotkeyInto(rec, state.settings.hotkey);
    var hint = el('div', 'hint-line', '点击后按下组合键；按 Esc 取消。');
    var control = el('div', 'setting-control stacked');
    control.appendChild(rec);
    control.appendChild(hint);

    function stopRecording(message, tone) {
      hotkeyRecording = false;
      rec.classList.remove('recording');
      renderHotkeyInto(rec, state.settings.hotkey);
      if (message) {
        hint.textContent = message;
        hint.className = 'hint-line ' + (tone || '');
      } else {
        hint.textContent = '点击后按下组合键；按 Esc 取消。';
        hint.className = 'hint-line';
      }
    }

    rec.addEventListener('click', function () {
      if (hotkeyRecording) return;
      hotkeyRecording = true;
      rec.classList.add('recording');
      rec.innerHTML = '<span style="font-size:11px;letter-spacing:.02em">请按下组合键…</span>';
      hint.textContent = '需要至少一个 Ctrl / Alt / Shift / Win；按 Esc 取消。';
      hint.className = 'hint-line';
      rec.focus();
    });
    rec.addEventListener('blur', function () {
      if (hotkeyRecording) stopRecording(null);
    });
    rec.addEventListener('keydown', function (event) {
      if (!hotkeyRecording) return;
      event.stopPropagation();
      if (event.key === 'Escape') {
        event.preventDefault();
        stopRecording(null);
        return;
      }
      var accel = buildAccel(event);
      if (!accel) {
        event.preventDefault();
        hint.textContent = '组合键需要包含 Ctrl / Alt / Shift / Win，且不能只有修饰键。';
        hint.className = 'hint-line error';
        return;
      }
      event.preventDefault();
      hotkeyRecording = false;
      rec.classList.remove('recording');
      renderHotkeyInto(rec, accel);
      hint.textContent = '正在应用…';
      hint.className = 'hint-line';
      saveHotkey(accel).then(function (result) {
        if (result.ok) {
          stopRecording('热键已更新为 ' + formatHotkey(result.hotkey) + '。', 'ok');
          toast('呼出热键已更新：' + formatHotkey(result.hotkey), 'success');
        } else {
          stopRecording('热键设置失败：' + result.error, 'error');
          toast('热键设置失败：' + result.error, 'error');
        }
      });
    });
    return { row: makeSettingRow('呼出热键', '全局快捷键，在其他窗口里也能随时呼出面板。', control), rec: rec };
  }

  function buildSettingsFooter() {
    var frag = document.createDocumentFragment();
    var reset = el('button', 'btn-text danger');
    reset.type = 'button';
    reset.innerHTML = icon('restore') + '<span>恢复默认</span>';
    reset.addEventListener('click', resetSettingsDefault);
    var spacer = el('span', 'spacer');
    var done = el('button', 'btn-primary', '完成');
    done.type = 'button';
    done.addEventListener('click', function () { closeModal(true); });
    frag.appendChild(reset);
    frag.appendChild(spacer);
    frag.appendChild(done);
    return frag;
  }

  function renderSettingsBody(bodyEl) {
    bodyEl.innerHTML = '';

    /* 启动与呼出 */
    var hotkeyRow = buildHotkeyRow();
    var autoLaunchToggle = toggleControl(state.settings.autoLaunch, function (checked, input) {
      input.disabled = true;
      Promise.resolve()
        .then(function () { return api.setAutoLaunch(checked); })
        .then(function (res) {
          if (!res || res.ok === false) throw new Error((res && res.error) || '系统拒绝');
          state.settings.autoLaunch = !!res.autoLaunch;
          if (state.status) state.status.autoLaunch = !!res.autoLaunch;
          toast(checked ? '已开启开机自启' : '已关闭开机自启', 'success');
        })
        .catch(function (err) {
          input.checked = !checked;
          toast('设置开机自启失败：' + errorText(err), 'error');
        })
        .then(function () { input.disabled = false; });
    }, '开机自启');
    var hideAfterToggle = toggleControl(state.settings.hideAfterLaunch, function (checked) {
      patchSettings({ hideAfterLaunch: checked });
    }, '打开后自动收起');

    bodyEl.appendChild(makeSection('启动与呼出', [
      hotkeyRow.row,
      makeSettingRow('开机自启', '登录 Windows 后在后台待命，等待热键呼出。', autoLaunchToggle.wrap),
      makeSettingRow('打开后自动收起', '点击条目打开文件或快捷方式后，面板立即隐藏。', hideAfterToggle.wrap)
    ]));

    var topbarEnabled = toggleControl(state.settings.topbarEnabled, function (checked) { patchSettings({ topbarEnabled: checked }); }, '显示顶部菜单栏');
    var dockGenie = toggleControl(state.settings.dockGenie, function (checked) { patchSettings({ dockGenie: checked }); }, '窗口神奇效果');
    bodyEl.appendChild(makeSection('顶部菜单栏与窗口', [
      makeSettingRow('顶部菜单栏', '在主屏显示前台应用、通用菜单、窗口管理与系统状态。全屏时自动隐藏，移到顶部边缘呼出。', topbarEnabled.wrap),
      makeSettingRow('窗口神奇效果', '最小化时缩进 Dock，从 Dock 恢复时反向展开。系统关闭动画或缺少可用画面时使用系统操作。', dockGenie.wrap)
    ]));

    var dockAutoHide = selectControl([
      { value: 'always', label: '始终显示' }, { value: 'auto', label: '自动隐藏' }, { value: 'smart', label: '智能隐藏' }
    ], state.settings.dockSmartHide ? 'smart' : state.settings.dockAutoHide ? 'auto' : 'always', function (value) {
      patchSettings({ dockAutoHide: value !== 'always', dockSmartHide: value === 'smart' });
    });
    dockAutoHide.id = 'setDockVisibility';
    dockAutoHide.setAttribute('aria-label', 'Dock 显示方式');
    var dockReplace = toggleControl(state.settings.dockReplaceTaskbar, function (checked) { patchSettings({ dockReplaceTaskbar: checked }); }, '使用 Dock 替代 Windows 任务栏');
    var dockMagnify = toggleControl(state.settings.dockMagnify, function (checked) { patchSettings({ dockMagnify: checked }); }, '图标悬停放大');
    var dockFollow = toggleControl(state.settings.dockFollowCursor, function (checked) { patchSettings({ dockFollowCursor: checked }); }, 'Dock 跟随鼠标所在显示器');
    var dockSize = segControl([{ value: '36', label: '小' }, { value: '48', label: '中' }, { value: '60', label: '大' }], String(state.settings.dockIconSize), function (value) { patchSettings({ dockIconSize: Number(value) }); });
    var dockScreen = selectControl([{ value: 'primary', label: '主显示器' }], state.settings.dockDisplay, function (value) { patchSettings({ dockDisplay: value }); });
    var trayMode = selectControl([
      { value: 'native', label: '系统原生托盘' },
      { value: 'custom', label: '浅水蓝托盘面板' },
      { value: 'host', label: '托盘宿主（实验）' }
    ], state.settings.trayPanel, function (value) { patchSettings({ trayPanel: value }); });
    trayMode.id = 'setTrayPanel';
    trayMode.setAttribute('aria-label', '托盘显示方式');
    dockScreen.setAttribute('aria-label', 'Dock 所在显示器');
    if (api && api.getDockDisplays) api.getDockDisplays().then(function (displays) {
      if (!Array.isArray(displays) || !dockScreen.isConnected) return;
      displays.forEach(function (display) {
        var option = document.createElement('option');
        option.value = display.id;
        option.textContent = display.label;
        option.selected = state.settings.dockDisplay === display.id;
        dockScreen.appendChild(option);
      });
    });
    bodyEl.appendChild(makeSection('Dock 与任务栏', [
      makeSettingRow('替代 Windows 任务栏', '关闭后立即恢复原生任务栏，Dock 显示在任务栏上方。', dockReplace.wrap),
      makeSettingRow('显示方式', '智能隐藏仅在窗口遮挡时收起；桌面保持显示。隐藏后移到屏幕底边呼出。', dockAutoHide),
      makeSettingRow('文件夹堆栈', '把文件夹拖入 Dock，点击展开网格或列表；Shift + 点击在资源管理器打开。', el('span', '', '点击展开')),
      makeSettingRow('运行中应用', '自动收录当前桌面的应用；圆点表示运行，蓝条表示当前窗口。点击切换，再点最小化。', el('span', '', '自动更新')),
      makeSettingRow('图标大小', '应用过多时可以在应用区域横向滚动。', dockSize),
      makeSettingRow('悬停放大', '鼠标悬停时放大应用图标。', dockMagnify.wrap),
      makeSettingRow('多显示器跟随', '多屏时滑到任意一块屏幕底边都能呼出 Dock；关闭后固定在下面选定的显示器。', dockFollow.wrap),
      makeSettingRow('所在显示器', '仅关闭“多显示器跟随”时生效，Dock 固定在该屏幕底部。', dockScreen),
      makeSettingRow('托盘显示方式', '系统原生托盘支持应用右键菜单；浅水蓝面板与 Dock 风格一致。切换后立即生效。', trayMode)
    ]));

    /* 外观与主题 */
    function normalizeAccent(value) {
      var raw = String(value || '').trim().toLowerCase();
      if (/^#[0-9a-f]{6}$/.test(raw)) return raw;
      if (/^#[0-9a-f]{3}$/.test(raw)) return '#' + raw[1] + raw[1] + raw[2] + raw[2] + raw[3] + raw[3];
      return '#4aa3ff';
    }
    var accentInput = el('input', 'color-input');
    accentInput.type = 'color';
    accentInput.value = normalizeAccent(state.settings.dockAccent);
    accentInput.setAttribute('aria-label', 'Dock 强调色');
    accentInput.addEventListener('change', function () { patchSettings({ dockAccent: accentInput.value }); });
    var tintRange = el('input', 'range-input');
    tintRange.type = 'range';
    tintRange.min = '20';
    tintRange.max = '92';
    tintRange.value = String(Number(state.settings.dockTint) || 46);
    tintRange.setAttribute('aria-label', '玻璃不透明度');
    var tintValue = el('span', 'range-value', tintRange.value + '%');
    tintRange.addEventListener('input', function () { tintValue.textContent = tintRange.value + '%'; });
    tintRange.addEventListener('change', function () { patchSettings({ dockTint: Number(tintRange.value) }); });
    var tintWrap = el('div', 'inline-control');
    tintWrap.appendChild(tintRange);
    tintWrap.appendChild(tintValue);
    var presetWrap = el('div', 'theme-presets');
    [['冰蓝', '#4aa3ff'], ['午夜', '#1e2a44'], ['暖橙', '#ff9a4d'], ['薄荷', '#2fbfa0']].forEach(function (pair) {
      var chip = el('button', 'theme-chip');
      chip.type = 'button';
      chip.textContent = pair[0];
      chip.style.background = pair[1];
      chip.addEventListener('click', function () {
        accentInput.value = pair[1];
        patchSettings({ dockAccent: pair[1] });
      });
      presetWrap.appendChild(chip);
    });
    bodyEl.appendChild(makeSection('外观与主题', [
      makeSettingRow('强调色', 'Dock 选中项、运行指示与键盘模式的描边颜色。', accentInput),
      makeSettingRow('玻璃不透明度', '越大越不透明；太透明时浅色桌面上图标会看不清。', tintWrap),
      makeSettingRow('配色预设', '一键切换常用配色，之后还能继续微调强调色。', presetWrap)
    ]));

    /* 诊断与日志 */
    var logPre = el('pre', 'log-view', '点击「刷新日志」查看最近记录。');
    var logButtons = el('div', 'button-row');
    var logRefresh = el('button', 'btn-soft');
    logRefresh.type = 'button';
    logRefresh.textContent = '刷新日志';
    var logOpen = el('button', 'btn-soft');
    logOpen.type = 'button';
    logOpen.textContent = '打开日志文件夹';
    logButtons.appendChild(logRefresh);
    logButtons.appendChild(logOpen);
    function refreshLog() {
      logRefresh.disabled = true;
      Promise.resolve(api && api.readLog ? api.readLog(300) : null).then(function (result) {
        logRefresh.disabled = false;
        if (!result || result.ok === false) {
          logPre.textContent = (result && result.error) || '读取日志失败';
          return;
        }
        logPre.textContent = result.text || '（日志为空）';
        logPre.scrollTop = logPre.scrollHeight;
      }).catch(function (error) {
        logRefresh.disabled = false;
        logPre.textContent = String(error && error.message ? error.message : error);
      });
    }
    logRefresh.addEventListener('click', refreshLog);
    logOpen.addEventListener('click', function () { if (api && api.openLogFolder) api.openLogFolder(); });
    bodyEl.appendChild(makeSection('诊断与日志', [
      makeSettingRow('运行日志', '排障时把这段发给开发者即可；日志超过 2MB 会自动切分。', logButtons),
      logPre
    ]));

    /* 桌面图标 */
    var hiddenNow = effectiveHideIcons();
    var iconsToggle = toggleControl(hiddenNow, function (checked) {
      setDesktopIconsHidden(checked);
    }, '隐藏桌面图标');
    iconsToggle.input.id = 'setHideDesktopIcons';
    var restoreIconsBtn = el('button', 'btn-soft');
    restoreIconsBtn.type = 'button';
    restoreIconsBtn.setAttribute('data-restore-icons', '1');
    restoreIconsBtn.innerHTML = icon('eye') + '<span>立即恢复桌面图标</span>';
    restoreIconsBtn.addEventListener('click', function () {
      restoreIconsBtn.disabled = true;
      setDesktopIconsHidden(false).then(function () { restoreIconsBtn.disabled = false; });
    });
    var iconsStateHint = el('div', 'hint-line');
    iconsStateHint.id = 'iconsStateHint';
    iconsStateHint.textContent = hiddenNow ? '当前：桌面图标已隐藏，只在本面板里可见。' : '当前：桌面图标正常显示。';
    var iconsCopy = el('div', 'setting-copy');
    iconsCopy.appendChild(el('div', 'setting-label', '隐藏桌面图标（仅显示在分栏里）'));
    iconsCopy.appendChild(el('div', 'setting-desc', '实时隐藏，不改注册表；退出应用会自动恢复。桌面上的快捷方式 / 文件夹 / 文件都只在「桌面仓库」里浏览。'));
    iconsCopy.appendChild(iconsStateHint);
    var iconsControl = el('div', 'setting-control');
    iconsControl.appendChild(iconsToggle.wrap);
    var iconsRow = el('div', 'setting-row');
    iconsRow.appendChild(iconsCopy);
    iconsRow.appendChild(iconsControl);
    var restoreOnQuitToggle = toggleControl(state.settings.restoreIconsOnQuit, function (checked) {
      patchSettings({ restoreIconsOnQuit: checked });
    }, '退出时恢复桌面图标');
    bodyEl.appendChild(makeSection('桌面显示', [
      iconsRow,
      makeSettingRow('立即恢复桌面图标', '临时让桌面图标重新显示，面板里的条目不受影响。', restoreIconsBtn),
      makeSettingRow('退出应用时恢复桌面图标', '关闭程序或重启后，桌面恢复正常显示。', restoreOnQuitToggle.wrap)
    ]));

    /* 浏览与外观 */
    var sortControl = selectControl([
      { value: 'name', label: '名称' },
      { value: 'mtime', label: '修改时间' },
      { value: 'kind', label: '类型' },
      { value: 'size', label: '大小' }
    ], state.settings.sortMode, function (value) {
      patchSettings({ sortMode: value }, { rescan: true }).then(function (s) { if (s) toast('排序方式已更新', 'success'); });
    });
    var gridSizeSeg = segControl([
      { value: 's', label: '小' },
      { value: 'm', label: '中' },
      { value: 'l', label: '大' }
    ], state.settings.gridSize, function (value) {
      patchSettings({ gridSize: value });
    });
    var opacityRange = document.createElement('input');
    opacityRange.type = 'range';
    opacityRange.className = 'range';
    opacityRange.min = '60';
    opacityRange.max = '100';
    opacityRange.step = '1';
    opacityRange.value = String(Math.round(state.settings.panelOpacity * 100));
    opacityRange.setAttribute('aria-label', '面板不透明度');
    var opacityValue = el('span', 'range-value', opacityRange.value + '%');
    opacityRange.addEventListener('input', function () {
      opacityValue.textContent = opacityRange.value + '%';
      setTintOpacity(Number(opacityRange.value) / 100);
    });
    opacityRange.addEventListener('change', function () {
      patchSettings({ panelOpacity: Number(opacityRange.value) / 100 });
    });
    var rangeWrap = el('div', 'range-wrap');
    rangeWrap.appendChild(opacityRange);
    rangeWrap.appendChild(opacityValue);

    var themeSeg = segControl([
      { value: 'wallpaper', label: '壁纸水蓝' },
      { value: 'pure', label: '纯色水蓝' }
    ], state.settings.themeMode, function (value) {
      patchSettings({ themeMode: value });
    });

    bodyEl.appendChild(makeSection('浏览与外观', [
      makeSettingRow('排序方式', '文件夹始终排在前面。', sortControl),
      makeSettingRow('图标大小', '分栏网格的图标密度。', gridSizeSeg),
      makeSettingRow('面板不透明度', '数值越低，越能透出壁纸。', rangeWrap),
      makeSettingRow('主题模式', '壁纸水蓝会读取当前壁纸生成玻璃底图；纯色水蓝不依赖壁纸。', themeSeg)
    ]));

    /* 扫描与隐藏项 */
    var showHiddenToggle = toggleControl(state.settings.showHidden, function (checked) {
      patchSettings({ showHidden: checked }, { rescan: true }).then(function (s) {
        if (s) toast(checked ? '已显示隐藏条目' : '已隐藏点开头的条目', 'success');
      });
    }, '显示隐藏条目');
    var hiddenRows = [makeSettingRow('显示隐藏条目', '显示以「.」开头的文件和文件夹。', showHiddenToggle.wrap)];
    if (state.settings.hidden.length) {
      var restoreHiddenBtn = el('button', 'btn-soft');
      restoreHiddenBtn.type = 'button';
      restoreHiddenBtn.innerHTML = icon('eye') + '<span>恢复全部隐藏项（' + state.settings.hidden.length + '）</span>';
      restoreHiddenBtn.addEventListener('click', function () {
        patchSettings({ hidden: [] }, { rescan: true, toastMsg: '已恢复全部隐藏项' });
      });
      hiddenRows.push(makeSettingRow('被面板隐藏的条目', '仅从面板隐藏，文件仍在桌面上。', restoreHiddenBtn));
    } else {
      hiddenRows.push(makeSettingRow('被面板隐藏的条目', '还没有隐藏任何条目。', el('span', 'hidden-manage', '0 项')));
    }
    bodyEl.appendChild(makeSection('扫描与隐藏项', hiddenRows));
  }

  function openSettingsModal() {
    closeMenu();
    closeAllModals();
    var body = el('div');
    var m = mountModal({
      type: 'settings',
      title: '设置',
      subtitle: '所有设置即时生效；设置较多，可向下滚动。收藏、分组与隐藏项都会随快照一起回档。',
      icon: 'gear',
      bodyEl: body,
      footEl: buildSettingsFooter(),
      size: '',
      onClose: function () { hotkeyRecording = false; }
    });
    m.refs.body = body;
    renderSettingsBody(body);
  }

  async function resetSettingsDefault() {
    var answer = await confirmDialog({
      title: '恢复默认设置',
      message: '将把呼出热键、开机自启、排序方式、图标大小、不透明度与主题恢复为默认值。收藏、分组、隐藏项会保留。',
      okText: '恢复默认',
      icon: 'restore'
    });
    if (!answer.ok) return;
    var patch = {
      hideAfterLaunch: true,
      showHidden: false,
      sortMode: 'name',
      gridSize: 'm',
      panelOpacity: DEFAULT_SETTINGS.panelOpacity,
      themeMode: 'wallpaper',
      recentLimit: 12,
      restoreIconsOnQuit: true,
      autoLaunch: false,
      dockAutoHide: true, dockSmartHide: false, dockReplaceTaskbar: true, dockMagnify: true, topbarEnabled: true, dockGenie: true, dockIconSize: 48, dockDisplay: 'primary',
      dockFollowCursor: true, dockAccent: '#4aa3ff', dockTint: 46, trayPanel: 'native'
    };
    try {
      if (state.settings.hotkey !== DEFAULT_SETTINGS.hotkey) {
        var hotkeyResult = await api.setHotkey(DEFAULT_SETTINGS.hotkey);
        if (hotkeyResult && hotkeyResult.ok) state.settings.hotkey = hotkeyResult.hotkey || DEFAULT_SETTINGS.hotkey;
      }
      if (state.settings.autoLaunch) {
        try {
          var al = await api.setAutoLaunch(false);
          if (al && al.ok) state.settings.autoLaunch = false;
        } catch (e) { /* 忽略 */ }
      }
      var saved = await api.updateSettings(patch);
      if (saved) state.settings = normalizeSettings(saved);
      await loadStatus({ silent: true });
      await loadScan({ silent: true, force: true, animate: false });
      applySettings();
      renderAll(false);
      renderStatus();
      paintBackground();
      var m = findModal('settings');
      if (m) renderSettingsBody(m.refs.body);
      toast('已恢复默认设置', 'success');
    } catch (err) {
      toast('恢复默认失败：' + errorText(err), 'error');
    }
  }

  /* ------------------------------------------------------------------------
     19. 回档中心
     ------------------------------------------------------------------------ */
  function snapshotTypeLabel(kind) {
    return (SNAPSHOT_KIND[kind] || { label: '快照' }).label;
  }

  function renderSnapshotList(m) {
    var listEl = m.refs.listEl;
    if (!listEl) return;
    listEl.innerHTML = '';
    var snapshots = state.snapshots || [];
    if (!snapshots.length) {
      var empty = el('div', 'snap-empty');
      empty.innerHTML = icon('snapshot');
      empty.appendChild(el('div', '', '还没有任何快照'));
      var createEmpty = el('button', 'btn-soft', '创建第一个快照');
      createEmpty.type = 'button';
      createEmpty.addEventListener('click', function () { createSnapshotNow(createEmpty); });
      empty.appendChild(createEmpty);
      listEl.appendChild(empty);
      return;
    }
    snapshots.forEach(function (snapshot) {
      var row = el('div', 'snap-row');
      var main = el('div', 'snap-main');
      var line1 = el('div', 'snap-line1');
      var type = el('span', 'snap-type k-' + snapshot.kind, (SNAPSHOT_KIND[snapshot.kind] || { short: '快照' }).short);
      var time = el('span', 'snap-time', formatShortTime(snapshot.createdAt));
      line1.appendChild(type);
      line1.appendChild(time);
      if (snapshot.label) {
        var label = el('span', 'snap-label', snapshot.label);
        line1.appendChild(label);
      }
      main.appendChild(line1);

      var meta = el('div', 'snap-meta');
      meta.appendChild(el('span', '', Number(snapshot.itemCount) + ' 项'));
      meta.appendChild(el('span', 'dot'));
      meta.appendChild(el('span', '', formatBytes(snapshot.sizeBytes)));
      if (snapshot.hasDesktopLayout) {
        meta.appendChild(el('span', 'dot'));
        var layoutFlag = el('span', 'layout-flag');
        layoutFlag.innerHTML = icon('layout') + '<span>含桌面布局</span>';
        meta.appendChild(layoutFlag);
      }
      meta.appendChild(el('span', 'dot'));
      meta.appendChild(el('span', '', String(snapshot.id)));
      main.appendChild(meta);
      row.appendChild(main);

      var actions = el('div', 'snap-actions');
      var restoreBtn = el('button', 'snap-btn restore', '回档');
      restoreBtn.type = 'button';
      restoreBtn.title = '回档到这个快照';
      restoreBtn.addEventListener('click', function () { restoreSnapshotNow(snapshot); });
      actions.appendChild(restoreBtn);
      if (snapshot.hasDesktopLayout) {
        var layoutBtn = el('button', 'snap-btn', '布局');
        layoutBtn.type = 'button';
        layoutBtn.title = '只恢复桌面图标布局（Bags）';
        layoutBtn.addEventListener('click', function () { restoreLayoutNow(snapshot); });
        actions.appendChild(layoutBtn);
      }
      var exportBtn = el('button', 'snap-btn', '导出');
      exportBtn.type = 'button';
      exportBtn.title = '导出这个快照';
      exportBtn.addEventListener('click', function () { exportSnapshotNow(snapshot); });
      actions.appendChild(exportBtn);
      var deleteBtn = el('button', 'snap-btn danger', '删除');
      deleteBtn.type = 'button';
      deleteBtn.title = '删除这个快照';
      deleteBtn.addEventListener('click', function () { deleteSnapshotNow(snapshot); });
      actions.appendChild(deleteBtn);
      row.appendChild(actions);
      listEl.appendChild(row);
    });
  }

  async function refreshRollbackUI() {
    var m = findModal('rollback');
    await loadSnapshots(true);
    await loadStatus({ silent: true });
    renderStatus();
    if (m && findModal('rollback') === m) renderSnapshotList(m);
  }

  async function createSnapshotNow(button) {
    if (button) button.disabled = true;
    try {
      var snapshot = await api.createSnapshot('手动快照');
      if (!snapshot) throw new Error('创建失败');
      toast('已创建快照' + (snapshot.createdAt ? ' · ' + formatShortTime(snapshot.createdAt) : ''), 'success');
      await refreshRollbackUI();
    } catch (err) {
      toast('创建快照失败：' + errorText(err), 'error');
    } finally {
      if (button && document.contains(button)) button.disabled = false;
    }
  }

  async function restoreSnapshotNow(snapshot) {
    var answer = await confirmDialog({
      title: '回档到这个快照？',
      message: '将把设置与面板内容恢复到 ' + formatFullTime(snapshot.createdAt) + ' 的状态。开始前会自动再存一份当前状态的快照，回档本身也可以再撤销。',
      okText: '开始回档',
      icon: 'history',
      checkbox: { label: '同时恢复桌面图标布局（Bags 注册表）', checked: false }
    });
    if (!answer.ok) return;
    try {
      var result = await api.restoreSnapshot(snapshot.id, { restoreDesktopLayout: !!answer.checked });
      if (!result || result.ok === false) {
        toast('回档失败：' + ((result && result.error) || '未知错误'), 'error');
        return;
      }
      if (result.warning) {
        await handleRestored(false, result.warning);
      } else {
        await handleRestored(false);
      }
      await refreshRollbackUI();
    } catch (err) {
      toast('回档失败：' + errorText(err), 'error');
    }
  }

  async function restoreLayoutNow(snapshot) {
    var answer = await confirmDialog({
      title: '恢复桌面图标布局？',
      message: '只会把桌面图标的位置与排列恢复为快照「' + formatShortTime(snapshot.createdAt) + '」时的布局，不会改动面板设置。',
      okText: '恢复布局',
      icon: 'layout'
    });
    if (!answer.ok) return;
    try {
      var result = await api.restoreDesktopLayout(snapshot.id);
      if (!result || result.ok === false) {
        toast('恢复桌面布局失败：' + ((result && result.error) || '未知错误'), 'error');
        return;
      }
      toast('桌面图标布局已恢复', 'success');
    } catch (err) {
      toast('恢复桌面布局失败：' + errorText(err), 'error');
    }
  }

  async function deleteSnapshotNow(snapshot) {
    var answer = await confirmDialog({
      title: '删除这个快照？',
      message: '删除后无法再从「' + formatFullTime(snapshot.createdAt) + '」回档。当前桌面与设置不会受到影响。',
      okText: '删除',
      danger: true,
      icon: 'trash',
      tone: 'danger'
    });
    if (!answer.ok) return;
    try {
      var result = await api.deleteSnapshot(snapshot.id);
      if (!result || result.ok === false) {
        toast('删除快照失败', 'error');
        return;
      }
      toast('快照已删除', 'success');
      await refreshRollbackUI();
    } catch (err) {
      toast('删除快照失败：' + errorText(err), 'error');
    }
  }

  async function exportSnapshotNow(snapshot) {
    var release = pushModalLock();
    try {
      var result = await api.exportSnapshot(snapshot.id);
      if (!result || result.ok === false) {
        if (!(result && result.error && /取消|cancel/i.test(result.error))) {
          toast('导出快照失败' + (result && result.error ? '：' + result.error : ''), 'error');
        }
        return;
      }
      toast(result.path ? '快照已导出到 ' + shortenPath(result.path, 64) : '快照已导出', 'success');
    } catch (err) {
      toast('导出快照失败：' + errorText(err), 'error');
    } finally {
      release();
    }
  }

  async function importSnapshotNow(button) {
    if (button) button.disabled = true;
    var release = pushModalLock();
    try {
      var result = await api.importSnapshot();
      if (!result || result.ok === false) {
        if (result && result.error && !/取消|cancel/i.test(result.error)) {
          toast('导入快照失败：' + result.error, 'error');
        }
        return;
      }
      toast('快照已导入', 'success');
      await refreshRollbackUI();
    } catch (err) {
      toast('导入快照失败：' + errorText(err), 'error');
    } finally {
      release();
      if (button && document.contains(button)) button.disabled = false;
    }
  }

  async function openBackupsFolderNow() {
    var release = pushModalLock();
    try {
      await api.openBackupsFolder();
      toast('已打开备份目录', 'success');
    } catch (err) {
      toast('打开备份目录失败：' + errorText(err), 'error');
    } finally {
      release();
    }
  }

  function openRollbackModal() {
    closeMenu();
    closeAllModals();
    var body = el('div');

    var banner = el('div', 'warn-banner');
    banner.innerHTML = icon('warning') +
      '<div><b>回档前会自动再存一份当前状态的快照</b>，所以回档本身也可以再撤销。快照保存在 backups 目录，不会删除桌面上的任何文件。</div>';
    body.appendChild(banner);

    var toolbar = el('div', 'snap-toolbar');
    var createBtn = el('button', 'btn-primary');
    createBtn.type = 'button';
    createBtn.innerHTML = icon('snapshot') + '<span>创建快照</span>';
    createBtn.addEventListener('click', function () { createSnapshotNow(createBtn); });
    var importBtn = el('button', 'btn-soft');
    importBtn.type = 'button';
    importBtn.innerHTML = icon('export') + '<span>导入快照</span>';
    importBtn.addEventListener('click', function () { importSnapshotNow(importBtn); });
    var openDirBtn = el('button', 'btn-soft');
    openDirBtn.type = 'button';
    openDirBtn.innerHTML = icon('folder') + '<span>打开备份目录</span>';
    openDirBtn.addEventListener('click', openBackupsFolderNow);
    var spacer = el('span', 'spacer');
    var restoreIconsBtn = el('button', 'btn-soft');
    restoreIconsBtn.type = 'button';
    restoreIconsBtn.innerHTML = icon('eye') + '<span>立即恢复桌面图标</span>';
    restoreIconsBtn.addEventListener('click', function () {
      restoreIconsBtn.disabled = true;
      setDesktopIconsHidden(false).then(function () { restoreIconsBtn.disabled = false; });
    });
    toolbar.appendChild(createBtn);
    toolbar.appendChild(importBtn);
    toolbar.appendChild(openDirBtn);
    toolbar.appendChild(spacer);
    toolbar.appendChild(restoreIconsBtn);
    body.appendChild(toolbar);

    var listEl = el('div', 'snap-list');
    body.appendChild(listEl);

    var frag = document.createDocumentFragment();
    frag.appendChild(el('span', 'spacer'));
    var closeBtn = el('button', 'btn-primary', '完成');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', function () { closeModal(true); });
    frag.appendChild(closeBtn);

    var m = mountModal({
      type: 'rollback',
      title: '回档中心',
      subtitle: '设置、收藏、分组、隐藏项和桌面布局都可以回到过去的某个时间点。',
      icon: 'history',
      bodyEl: body,
      footEl: frag,
      size: 'wide'
    });
    m.refs.listEl = listEl;
    m.refs.restoreIconsBtn = restoreIconsBtn;
    renderSnapshotList(m);
    refreshRollbackUI();
  }

  /* ------------------------------------------------------------------------
     20. 右键菜单
     ------------------------------------------------------------------------ */
  function closeMenu() {
    if (!menuState) return;
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    try { menuState.release(); } catch (e) { /* 忽略 */ }
    menuState = null;
    dom.menuLayer.hidden = true;
    dom.menuLayer.innerHTML = '';
  }

  function onDocumentPointerDown(event) {
    if (menuState && !menuState.menu.contains(event.target)) closeMenu();
  }

  function layoutMenu(menu, x, y) {
    var panelRect = dom.panel.getBoundingClientRect();
    menu.style.left = '0px';
    menu.style.top = '0px';
    var rect = menu.getBoundingClientRect();
    var pad = 10;
    var left = x;
    var top = y;
    var minLeft = panelRect.left + pad;
    var maxLeft = panelRect.right - rect.width - pad;
    var minTop = panelRect.top + pad;
    var maxTop = panelRect.bottom - rect.height - pad;
    left = clamp(left, minLeft, Math.max(minLeft, maxLeft));
    top = clamp(top, minTop, Math.max(minTop, maxTop));
    menu.style.left = Math.round(left) + 'px';
    menu.style.top = Math.round(top) + 'px';
  }

  function menuItem(iconName, label, onClick, opts) {
    opts = opts || {};
    var btn = el('button', 'ctx-item' + (opts.danger ? ' danger' : ''));
    btn.type = 'button';
    btn.setAttribute('role', 'menuitem');
    btn.innerHTML = '<span class="ctx-ic">' + icon(iconName) + '</span>' +
      '<span class="ctx-label"></span>' +
      (opts.count !== undefined ? '<span class="nav-count">' + opts.count + '</span>' : '') +
      (opts.arrow ? '<span class="ctx-arrow">' + opts.arrow + '</span>' : '');
    btn.querySelector('.ctx-label').textContent = label;
    btn.addEventListener('click', function (event) {
      event.preventDefault();
      event.stopPropagation();
      onClick(btn);
    });
    return btn;
  }

  function showMenu(menu, x, y) {
    closeMenu();
    dom.menuLayer.hidden = false;
    dom.menuLayer.innerHTML = '';
    dom.menuLayer.appendChild(menu);
    layoutMenu(menu, x, y);
    var release = pushModalLock();
    menuState = { menu: menu, release: release, x: x, y: y };
    setTimeout(function () {
      if (menuState) document.addEventListener('pointerdown', onDocumentPointerDown, true);
    }, 0);
  }

  function openItemMenu(item, x, y) {
    closeMenu();
    var menu = el('div', 'ctx-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', item.name);
    var title = el('div', 'ctx-title', item.path);
    menu.appendChild(title);

    menu.appendChild(menuItem('open', '打开', function () {
      closeMenu();
      openItem(item);
    }));
    menu.appendChild(menuItem('reveal', '打开所在位置', function () {
      closeMenu();
      revealItem(item);
    }));
    var isFavorite = (state.settings.favorites || []).indexOf(item.path) >= 0;
    var isDockPinned = (state.settings.dockPins || []).indexOf(item.path) >= 0;
    menu.appendChild(menuItem('star', isDockPinned ? '从 Dock 取消固定' : '固定到 Dock', function () {
      closeMenu();
      var pins = (state.settings.dockPins || []).filter(function (p) { return p !== item.path; });
      if (!isDockPinned) pins.push(item.path);
      patchSettings({ dockPins: pins, dockPinsInitialized: true });
    }));
    menu.appendChild(menuItem(isFavorite ? 'starFill' : 'star', isFavorite ? '取消收藏' : '收藏', function () {
      closeMenu();
      toggleFavorite(item);
    }));
    menu.appendChild(el('div', 'ctx-sep'));
    menu.appendChild(menuItem('group', '加入分组', function () {
      openGroupChooser(item, menu, x, y);
    }, { arrow: '›' }));
    menu.appendChild(menuItem('eyeOff', '隐藏此项', function () {
      closeMenu();
      hideItem(item);
    }));
    showMenu(menu, x, y);
  }

  function openGroupChooser(item, menu, x, y) {
    if (!menuState) return;
    menu.innerHTML = '';
    menu.appendChild(el('div', 'ctx-title', '加入分组'));
    var groups = (state.settings.groups || []);
    if (!groups.length) {
      menu.appendChild(el('div', 'ctx-title', '还没有分组'));
    }
    groups.forEach(function (group) {
      var inGroup = group.paths.indexOf(item.path) >= 0;
      var entry = menuItem('folder', group.name, function () {
        if (inGroup) return;
        closeMenu();
        addItemToGroup(item, group.id);
      }, { count: group.paths.length, danger: false });
      if (inGroup) {
        entry.disabled = true;
        entry.title = '已在这个分组中';
      }
      menu.appendChild(entry);
    });
    menu.appendChild(el('div', 'ctx-sep'));
    menu.appendChild(menuItem('plus', '新建分组…', async function () {
      closeMenu();
      var created = await groupDialog({ title: '新建分组', okText: '创建' });
      if (!created) return;
      await createGroup(created.name, item.path);
    }));
    menu.appendChild(menuItem('chevronLeft', '返回', function () {
      closeMenu();
      openItemMenu(item, x, y);
    }));
    layoutMenu(menu, x, y);
  }

  function openGroupMenu(group, x, y) {
    closeMenu();
    var menu = el('div', 'ctx-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', '管理分组 ' + group.name);
    menu.appendChild(el('div', 'ctx-title', group.name));
    menu.appendChild(menuItem('folder', '在分栏中查看', function () {
      closeMenu();
      selectSection('group:' + group.id);
    }));
    menu.appendChild(menuItem('restore', '重命名分组', async function () {
      closeMenu();
      var renamed = await groupDialog({
        title: '重命名分组',
        message: '给「' + group.name + '」换一个名字。分组里的条目不会变化。',
        initial: group.name,
        okText: '保存',
        excludeId: group.id
      });
      if (!renamed) return;
      var groups = state.settings.groups.map(function (g) {
        return g.id === group.id ? Object.assign({}, g, { name: renamed.name }) : g;
      });
      await patchSettings({ groups: groups }, { toastMsg: '分组已重命名' });
    }));
    menu.appendChild(el('div', 'ctx-sep'));
    menu.appendChild(menuItem('trash', '删除分组', async function () {
      closeMenu();
      var answer = await confirmDialog({
        title: '删除分组',
        message: '删除分组「' + group.name + '」？只会移除这个分组，不会删除任何文件。',
        okText: '删除',
        danger: true,
        icon: 'trash',
        tone: 'danger'
      });
      if (!answer.ok) return;
      var groups = state.settings.groups.filter(function (g) { return g.id !== group.id; });
      await patchSettings({ groups: groups }, { toastMsg: '分组已删除' });
      if (state.section === 'group:' + group.id) selectSection('all');
    }, { danger: true }));
    showMenu(menu, x, y);
  }

  async function createGroup(name, firstPath) {
    var group = {
      id: 'g-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      name: name,
      icon: '📁',
      paths: firstPath ? [firstPath] : []
    };
    var groups = (state.settings.groups || []).concat([group]);
    var saved = await patchSettings({ groups: groups }, {
      toastMsg: firstPath ? '已创建分组并加入条目' : '已创建分组「' + name + '」'
    });
    if (saved) selectSection('group:' + group.id);
    return group;
  }

  /* ------------------------------------------------------------------------
     21. 事件绑定
     ------------------------------------------------------------------------ */
  function bindUi() {
    hydrateStaticIcons();
    bindSearch();

    dom.btnSettings.addEventListener('click', function () { openSettingsModal(); });
    dom.btnRollback.addEventListener('click', function () { openRollbackModal(); });
    dom.btnClose.addEventListener('click', function () { hidePanel(); });
    dom.btnNewGroup.addEventListener('click', async function () {
      var created = await groupDialog({ title: '新建分组', okText: '创建' });
      if (created) createGroup(created.name);
    });
    dom.btnAddGroupTop.addEventListener('click', async function () {
      var created = await groupDialog({ title: '新建分组', okText: '创建' });
      if (created) createGroup(created.name);
    });
    dom.desktopIconFlag.addEventListener('click', async function () {
      var answer = await confirmDialog({
        title: '恢复桌面图标',
        message: '将立即让桌面上的快捷方式、文件夹与文件重新显示。桌面仓库本身不受影响。',
        okText: '恢复显示',
        icon: 'eye'
      });
      if (answer.ok) setDesktopIconsHidden(false);
    });

    dom.grid.addEventListener('click', function (event) {
      var tile = event.target.closest ? event.target.closest('.tile') : null;
      if (!tile && event.target === dom.grid) {
        dom.grid.focus({ preventScroll: true });
        return;
      }
      if (!tile) return;
      var item = state.itemMap.get(tile.dataset.path);
      if (!item) return;
      setSelected(item.path, false);
      dom.grid.focus({ preventScroll: true });
      clearTimeout(clickTimer);
      clickTimer = setTimeout(function () { requestOpen(item); }, 200);
    });
    dom.grid.addEventListener('dblclick', function (event) {
      var tile = event.target.closest ? event.target.closest('.tile') : null;
      if (!tile) return;
      event.preventDefault();
      clearTimeout(clickTimer);
      var item = state.itemMap.get(tile.dataset.path);
      if (item) openItem(item);
    });
    dom.grid.addEventListener('contextmenu', function (event) {
      var tile = event.target.closest ? event.target.closest('.tile') : null;
      if (!tile) return;
      event.preventDefault();
      event.stopPropagation();
      var item = state.itemMap.get(tile.dataset.path);
      if (!item) return;
      setSelected(item.path, false);
      openItemMenu(item, event.clientX, event.clientY);
    });
    dom.grid.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') {
        var tile = event.target.closest ? event.target.closest('.tile') : null;
        if (tile) {
          event.preventDefault();
          event.stopPropagation();
          var item = state.itemMap.get(tile.dataset.path);
          if (item) openItem(item);
        }
      }
    });

    window.addEventListener('resize', function () {
      if (menuState) closeMenu();
    });

    document.addEventListener('keydown', onGlobalKeyDown);

    if (window.ResizeObserver) {
      var observer = new ResizeObserver(debounce(function () {
        if (state.wallpaperImg && state.settings && state.settings.themeMode !== 'pure') {
          drawWallpaper(state.wallpaperImg);
        }
      }, 120));
      observer.observe(dom.panel);
    }
  }

  function isEditingTarget(target) {
    if (!target || !target.closest) return false;
    return !!target.closest('input, textarea, select, [contenteditable="true"]');
  }

  function isInteractiveTarget(target) {
    if (!target || !target.closest) return false;
    return !!target.closest('button, a[href], input, select, textarea, [contenteditable="true"]');
  }

  function onGlobalKeyDown(event) {
    if (modalStack.length) {
      var top = topModal();
      if (top) {
        if (event.key === 'Escape') {
          event.preventDefault();
          if (top.closable) closeModal(false);
          return;
        }
        if (event.key === 'Tab') {
          trapFocus(event, top.card);
          return;
        }
      }
      return;
    }

    if (menuState) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu();
      }
      return;
    }

    var target = event.target;
    var editing = isEditingTarget(target);

    if ((event.ctrlKey || event.metaKey) && (event.key === 'f' || event.key === 'F')) {
      event.preventDefault();
      focusSearch();
      return;
    }

    if (!editing && !event.ctrlKey && !event.altKey && !event.metaKey && event.key === '/') {
      event.preventDefault();
      focusSearch();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      hidePanel();
      return;
    }

    if (editing) return;

    if (/^[1-6]$/.test(event.key) && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      var section = BASE_SECTIONS[Number(event.key) - 1];
      if (section) {
        event.preventDefault();
        selectSection(section.id);
      }
      return;
    }

    if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      if (isInteractiveTarget(target) && target !== dom.grid) return;
      event.preventDefault();
      if (event.key === 'ArrowUp') moveSelection(0, -1);
      else if (event.key === 'ArrowDown') moveSelection(0, 1);
      else if (event.key === 'ArrowLeft') moveSelection(-1, 0);
      else moveSelection(1, 0);
      return;
    }

    if (event.key === 'Home') {
      var tiles = currentTiles();
      if (tiles.length && !isInteractiveTarget(target)) {
        event.preventDefault();
        setSelected(tiles[0].dataset.path, true);
        dom.grid.focus({ preventScroll: true });
      }
      return;
    }
    if (event.key === 'End') {
      var allTiles = currentTiles();
      if (allTiles.length && !isInteractiveTarget(target)) {
        event.preventDefault();
        setSelected(allTiles[allTiles.length - 1].dataset.path, true);
        dom.grid.focus({ preventScroll: true });
      }
      return;
    }

    if (event.key === 'Enter') {
      if (isInteractiveTarget(target)) return;
      event.preventDefault();
      openSelectedOrFirst();
    }
  }

  function hidePanel() {
    try {
      if (api && typeof api.hidePanel === 'function') {
        var result = api.hidePanel();
        if (result && typeof result.catch === 'function') result.catch(function () {});
      }
      if (DEMO) toast('演示模式：面板将收起（Electron 中生效）', 'info');
    } catch (err) {
      toast('收起面板失败：' + errorText(err), 'error');
    }
  }

  /* ------------------------------------------------------------------------
     22. 事件订阅
     ------------------------------------------------------------------------ */
  function handleOpenView(view) {
    if (!state.booted) {
      pendingView = view;
      return;
    }
    closeMenu();
    if (view === 'settings') openSettingsModal();
    else if (view === 'rollback') openRollbackModal();
  }

  function subscribe(apiName, handler) {
    if (!api || typeof api[apiName] !== 'function') return;
    try {
      api[apiName](handler);
    } catch (err) {
      console.warn('[vault] subscribe failed:', apiName, err);
    }
  }

  function subscribeEvents() {
    subscribe('onShow', function () {
      document.body.classList.remove('is-hidden');
      dom.panel.classList.remove('enter');
      void dom.panel.offsetWidth;
      dom.panel.classList.add('enter');
      setTimeout(function () { dom.panel.classList.remove('enter'); }, 460);
      refreshOnShow();
    });

    // 面板收起后暂停所有动画/重绘，避免后台空转拖慢整机（切应用卡顿的主因）
    subscribe('onHidden', function () {
      document.body.classList.add('is-hidden');
    });

    subscribe('onSettingsChanged', function (settings) {
      var previousTheme = state.settings ? state.settings.themeMode : null;
      state.settings = normalizeSettings(settings);
      applySettings();
      recomputeCounts();
      renderSidebar();
      renderContent(false);
      renderStatus();
      syncIconsUI();
      if (previousTheme !== state.settings.themeMode) paintBackground();
    });

    subscribe('onScanProgress', function (progress) {
      if (!progress || !state.loadingEls) return;
      var done = Number(progress.done) || 0;
      var total = Number(progress.total) || 0;
      if (state.loadingEls.descEl) {
        state.loadingEls.descEl.textContent = (progress.phase || '扫描中') +
          (total ? ' · ' + done + ' / ' + total : '');
      }
      if (state.loadingEls.barEl) {
        state.loadingEls.barEl.style.width = (total ? clamp((done / total) * 100, 4, 100) : 8) + '%';
      }
    });

    subscribe('onRestored', function (payload) {
      handleRestored(false, payload && payload.warning);
    });

    subscribe('onToast', function (payload) {
      if (!payload) return;
      if (typeof payload === 'string') toast(payload, 'success');
      else toast(payload.message || payload.text || '操作完成', payload.type || 'info');
    });

    subscribe('onIconsChanged', function (hidden) {
      if (!state.status) state.status = fallbackStatus();
      state.status.desktopIconsHidden = !!hidden;
      if (state.settings) state.settings.hideDesktopIcons = !!hidden;
      renderStatus();
      syncIconsUI();
      var modal = findModal('settings');
      if (modal && modal.refs.body) {
        var checkbox = modal.layer.querySelector('#setHideDesktopIcons');
        if (checkbox) checkbox.checked = !!hidden;
      }
    });
  }

  async function refreshOnShow() {
    await loadStatus({ silent: true });
    await loadSettings({ silent: true });
    await loadSnapshots(true);
    await loadScan({ silent: !!state.items.length, force: false, animate: true });
    renderStatus();
  }

  async function handleRestored(force, warning) {
    var now = Date.now();
    if (!force && now - state.lastRestoreAt < 1500) return;
    state.lastRestoreAt = now;
    var previousSection = state.section;
    try {
      await loadStatus({ silent: true });
      await loadSettings({ silent: true });
      await loadSnapshots(true);
      await loadScan({ silent: true, force: true, animate: false });
      if (previousSection.indexOf('group:') === 0) {
        if (!findGroup(previousSection.slice(6))) state.section = 'all';
      }
      state.section = state.section || 'all';
      applySettings();
      renderAll(false);
      renderStatus();
      paintBackground();
      var settingsModal = findModal('settings');
      if (settingsModal && settingsModal.refs.body) renderSettingsBody(settingsModal.refs.body);
      await refreshRollbackUI();
      if (warning) toast(warning, 'info');
      toast('已回档', 'success');
    } catch (err) {
      toast('回档后刷新失败：' + errorText(err), 'error');
    }
  }

  /* ------------------------------------------------------------------------
     23. 启动
     ------------------------------------------------------------------------ */
  function renderAll(animate) {
    recomputeCounts();
    renderSidebar();
    renderContent(animate);
    renderStatus();
  }

  function showFatal(title, detail) {
    if (!dom.fatal) return;
    dom.fatal.hidden = false;
    dom.fatal.innerHTML = '<div class="fatal-card">' +
      '<div class="dialog-icon warn" style="margin:0 auto">' + icon('warning') + '</div>' +
      '<h2></h2><p>请通过 Electron 启动桌面仓库；如果只是查看界面，可在地址后加 <code>?mock=1</code> 使用演示数据。</p>' +
      '<code class="fatal-detail"></code></div>';
    dom.fatal.querySelector('h2').textContent = title || '界面无法启动';
    var detailNode = dom.fatal.querySelector('.fatal-detail');
    if (detailNode) detailNode.textContent = detail || 'window.vault 不可用';
  }

  function handleViewQuery() {
    var view = query.get('view');
    if (query.get('q')) {
      dom.searchInput.value = query.get('q');
      state.query = String(query.get('q')).trim();
      updateSearchClear();
      renderContent(false);
    }
    requestAnimationFrame(function () {
      if (view === 'settings') openSettingsModal();
      else if (view === 'rollback') openRollbackModal();
      else if (view === 'context') {
        var tile = dom.grid.querySelector('.tile');
        if (tile) {
          var rect = tile.getBoundingClientRect();
          var item = state.itemMap.get(tile.dataset.path);
          if (item) {
            setSelected(item.path, false);
            openItemMenu(item, rect.left + 36, rect.bottom - 8);
          }
        }
      }
    });
  }

  /* Dock 悬停放大：以鼠标为圆心，邻近图标按距离平滑放大并上浮 */
  function initDockMagnify() {
    var grid = dom.grid;
    if (!grid) return;
    var RADIUS = 158;
    var MAX_SCALE = 0.34;
    var MAX_LIFT = 13;
    var rafId = 0;
    var pointer = null;
    var saved = [];

    function resetNode(node) {
      if (!node.__dockScale || node.__dockScale === 1) return;
      node.__dockScale = 1;
      node.style.setProperty('--dock-scale', '1');
      node.style.setProperty('--dock-lift', '0px');
      node.style.zIndex = '';
    }

    function resetAll(animate) {
      if (animate) grid.classList.add('dock-reset');
      var nodes = grid.querySelectorAll('.tile');
      for (var i = 0; i < nodes.length; i += 1) resetNode(nodes[i]);
      if (animate) {
        clearTimeout(grid.__dockResetTimer);
        grid.__dockResetTimer = setTimeout(function () { grid.classList.remove('dock-reset'); }, 220);
      }
    }

    function apply() {
      rafId = 0;
      if (!pointer) return;
      var rect = grid.getBoundingClientRect();
      var px = pointer.x - rect.left;
      var py = pointer.y - rect.top;
      if (px < -RADIUS || py < -RADIUS || px > grid.clientWidth + RADIUS || py > grid.clientHeight + RADIUS) {
        resetAll(false);
        return;
      }
      var nodes = grid.querySelectorAll('.tile');
      saved = [];
      for (var i = 0; i < nodes.length; i += 1) {
        var node = nodes[i];
        var w = node.offsetWidth;
        if (!w) continue; // content-visibility 跳过的离屏项
        var dx = (node.offsetLeft + w / 2) - px;
        var dy = (node.offsetTop + node.offsetHeight / 2) - py;
        var dist = Math.sqrt(dx * dx + dy * dy);
        var scale = 1;
        var lift = 0;
        if (dist < RADIUS) {
          var f = 1 - dist / RADIUS;
          f = f * f;
          scale = 1 + MAX_SCALE * f;
          lift = MAX_LIFT * f;
        }
        if (Math.abs(scale - (node.__dockScale || 1)) > 0.004) {
          node.__dockScale = scale;
          node.style.setProperty('--dock-scale', scale.toFixed(3));
          node.style.setProperty('--dock-lift', lift.toFixed(1) + 'px');
          node.style.zIndex = scale > 1.02 ? '3' : '';
        }
      }
    }
    saved = null;

    grid.addEventListener('mousemove', function (event) {
      pointer = { x: event.clientX, y: event.clientY };
      if (!rafId) rafId = requestAnimationFrame(apply);
    }, { passive: true });

    grid.addEventListener('mouseleave', function () {
      pointer = null;
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      resetAll(true);
    });

    grid.addEventListener('scroll', function () { resetAll(false); }, true);
    window.addEventListener('resize', function () { resetAll(false); });
  }

  async function boot() {
    document.documentElement.dataset.vaultMode = DEMO ? 'mock' : 'electron';
    document.body.classList.toggle('is-demo', DEMO);
    bindUi();
    subscribe('onOpenView', handleOpenView);
    showLoadingState('正在整理桌面…', '读取桌面条目、图标与快捷方式');

    await loadStatus({ silent: true });
    await loadSettings({ silent: true });
    if (!state.settings.hideDesktopIcons && state.status && typeof state.status.desktopIconsHidden === 'boolean') {
      state.settings.hideDesktopIcons = state.status.desktopIconsHidden;
    }
    applySettings();
    paintBackground();

    renderSidebar();
    renderStatus();
    await Promise.all([
      loadSnapshots(true),
      loadScan({ silent: true, force: false, animate: false })
    ]);
    renderStatus();
    subscribeEvents();
    initDockMagnify();
    handleViewQuery();
    state.booted = true;
    document.documentElement.dataset.booted = '1';
    if (pendingView) {
      var queuedView = pendingView;
      pendingView = null;
      handleOpenView(queuedView);
    }
  }

  /* 最早期错误上报：方便离线自检（页面根节点 data-js-error 可被截图工具/DOM dump 观察） */
  window.addEventListener('error', function (event) {
    document.documentElement.dataset.jsError = String((event && event.message) || 'error');
    console.error('[renderer] uncaught:', event && (event.error || event.message));
  });
  window.addEventListener('unhandledrejection', function (event) {
    document.documentElement.dataset.jsError = errorText(event && event.reason);
    console.error('[renderer] unhandled rejection:', event && event.reason);
  });

  if (!api) {
    hydrateStaticIcons();
    showFatal('未检测到主进程桥（window.vault）', 'window.vault 不存在，且 app/renderer/mock.js 未加载。');
    return;
  }

  boot().catch(function (err) {
    console.error('[renderer] boot failed:', err);
    showFatal('界面初始化失败', errorText(err));
  });
})();
