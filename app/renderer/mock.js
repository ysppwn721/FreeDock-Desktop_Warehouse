/* ==========================================================================
   桌面仓库 · 渲染层演示数据（仅 Edge / ?mock=1 时使用）
   - 不依赖 window.vault，实现 CONTRACT.md 第 3 节全部方法（含 5.1 追加 API）
   - 图标全部为内联 SVG data URL，无外网 / 无外部资源
   ========================================================================== */
(function () {
  'use strict';

  var DESKTOP = 'C:\\Users\\Administrator\\Desktop\\';
  var PUBLIC = 'C:\\Users\\Public\\Desktop\\';
  var APP_DIR = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';

  /* ---------------- 占位图标：不同子类型不同配色与字形 ---------------- */
  var ICON_STYLES = {
    folder: { a: '#8ec9ee', b: '#4f86c8', glyph: '<path d="M22 36c0-3.3 2.7-6 6-6h14l5 5h21c3.3 0 6 2.7 6 6v24c0 3.3-2.7 6-6 6H28c-3.3 0-6-2.7-6-6z" fill="#fff" opacity=".94"/><path d="M22 43h52v22c0 3.3-2.7 6-6 6H28c-3.3 0-6-2.7-6-6z" fill="#fff" opacity=".34"/>' },
    image: { a: '#8fe0d6', b: '#3fa79d', glyph: '<rect x="21" y="25" width="54" height="46" rx="7" fill="#fff" opacity=".92"/><circle cx="37" cy="40" r="5" fill="#59bdb3"/><path d="M26 64l14-16 9 10 7-6 12 12z" fill="#3fa79d"/>' },
    sheet: { a: '#8fd9a8', b: '#3f9a6c', glyph: '<rect x="25" y="20" width="46" height="56" rx="6" fill="#fff" opacity=".93"/><rect x="31" y="29" width="34" height="6" rx="2" fill="#4f9a6c"/><path d="M31 43h34M31 52h34M31 61h23" stroke="#8fcdb0" stroke-width="3" stroke-linecap="round"/><path d="M43 39v28M54 39v28" stroke="#8fcdb0" stroke-width="2" opacity=".65"/>' },
    pdf: { a: '#f2b0b6', b: '#cf6573', glyph: '<rect x="24" y="19" width="48" height="58" rx="6" fill="#fff" opacity=".94"/><text x="48" y="55" font-family="Segoe UI, Microsoft YaHei UI, sans-serif" font-size="19" font-weight="800" fill="#cf6573" text-anchor="middle">PDF</text><path d="M31 65h34" stroke="#f0b0b6" stroke-width="3" stroke-linecap="round"/>' },
    doc: { a: '#9dc3f2', b: '#5d82c6', glyph: '<rect x="25" y="19" width="46" height="58" rx="6" fill="#fff" opacity=".93"/><path d="M32 32h32M32 41h32M32 50h32M32 59h22" stroke="#8fa9d8" stroke-width="3.4" stroke-linecap="round"/>' },
    slide: { a: '#f2bd93', b: '#d17c49', glyph: '<rect x="20" y="24" width="56" height="40" rx="6" fill="#fff" opacity=".93"/><path d="M30 54V44M41 54V36M52 54V48M63 54V31" stroke="#e19a63" stroke-width="5" stroke-linecap="round"/><path d="M38 70h20M48 64v6" stroke="#fff" stroke-width="3" stroke-linecap="round" opacity=".8"/>' },
    exe: { a: '#a5b4ee', b: '#5d6cc2', glyph: '<rect x="22" y="22" width="52" height="52" rx="12" fill="#fff" opacity=".92"/><circle cx="48" cy="48" r="13" fill="none" stroke="#5d6cc2" stroke-width="6"/><path d="M48 30v6M48 60v6M30 48h6M60 48h6M35 35l4 4M57 57l4 4M61 35l-4 4M39 57l-4 4" stroke="#5d6cc2" stroke-width="4" stroke-linecap="round"/>' },
    lnk: { a: '#a6d6f4', b: '#4f94c9', glyph: '<circle cx="48" cy="48" r="25" fill="#fff" opacity=".93"/><path d="M38 58l20-20M42 38h16v16" stroke="#4f94c9" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>' },
    archive: { a: '#d8bb90', b: '#a97f52', glyph: '<path d="M22 36l8-10h36l8 10v30c0 3-2 5-5 5H27c-3 0-5-2-5-5z" fill="#fff" opacity=".92"/><path d="M22 40h52M40 40v8h16v-8M48 52v14" stroke="#a97f52" stroke-width="4" fill="none" opacity=".55"/>' },
    code: { a: '#9fd0a4', b: '#4e9562', glyph: '<rect x="24" y="20" width="48" height="56" rx="7" fill="#fff" opacity=".93"/><path d="M41 40l-9 8 9 8M55 40l9 8-9 8M51 36l-6 24" stroke="#4e9562" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/>' },
    text: { a: '#c2cedb', b: '#7d8fa4', glyph: '<rect x="25" y="20" width="46" height="56" rx="6" fill="#fff" opacity=".92"/><path d="M33 32h30M33 41h30M33 50h30M33 59h18" stroke="#93a3b5" stroke-width="3.4" stroke-linecap="round"/>' },
    video: { a: '#aeb1ef', b: '#6a6dc7', glyph: '<rect x="20" y="26" width="56" height="44" rx="8" fill="#fff" opacity=".92"/><path d="M43 39l16 9-16 9z" fill="#6a6dc7"/>' },
    audio: { a: '#f0b1cf', b: '#c66a99', glyph: '<circle cx="48" cy="48" r="26" fill="#fff" opacity=".9"/><path d="M56 34v21a7 7 0 1 1-4-6.3V38l-12 3v18a7 7 0 1 1-4-6.3" fill="none" stroke="#c66a99" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/>' },
    disk: { a: '#a9c2d6', b: '#6887a3', glyph: '<rect x="24" y="26" width="48" height="44" rx="7" fill="#fff" opacity=".92"/><circle cx="48" cy="48" r="12" fill="none" stroke="#6887a3" stroke-width="4"/><circle cx="48" cy="48" r="3" fill="#6887a3"/>' },
    other: { a: '#c3d3e1', b: '#8399ae', glyph: '<path d="M30 18h26l14 14v46H30z" fill="#fff" opacity=".92"/><path d="M56 18v14h14" fill="none" stroke="#8399ae" stroke-width="4"/><path d="M39 45h24M39 55h24M39 65h15" stroke="#a9b8c7" stroke-width="3.4" stroke-linecap="round"/>' }
  };

  function svgIcon(subtype) {
    var st = ICON_STYLES[subtype] || ICON_STYLES.other;
    var svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96">' +
      '<defs><linearGradient id="g" x1="8" y1="4" x2="88" y2="92" gradientUnits="userSpaceOnUse">' +
      '<stop offset="0" stop-color="' + st.a + '"/><stop offset="1" stop-color="' + st.b + '"/></linearGradient></defs>' +
      '<rect width="96" height="96" rx="23" fill="url(#g)"/>' +
      '<path d="M0 0h96v46C64 36 30 30 0 38z" fill="#fff" opacity=".16"/>' +
      '<rect x="1.6" y="1.6" width="92.8" height="92.8" rx="21.5" fill="none" stroke="#fff" stroke-opacity=".5" stroke-width="1.6"/>' +
      st.glyph +
      '</svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  var ICONS = {};
  Object.keys(ICON_STYLES).forEach(function (k) { ICONS[k] = svgIcon(k); });

  /* ---------------- 桌面条目 ---------------- */
  var now = Date.now();
  var H = 3600 * 1000;
  var D = 24 * H;
  var items = [];
  var seq = 0;

  function add(spec) {
    seq += 1;
    var path = (spec.root === 'public' ? PUBLIC : DESKTOP) + spec.fileName;
    var subtype = spec.subtype;
    var kind = spec.kind || 'file';
    items.push({
      path: path,
      name: spec.name,
      fileName: spec.fileName,
      ext: kind === 'folder' ? '' : (spec.ext || ''),
      kind: kind,
      subtype: subtype,
      root: spec.root || 'desktop',
      size: kind === 'folder' ? 0 : (spec.size || 0),
      mtime: spec.mtime || (now - seq * 37 * 60 * 1000),
      icon: ICONS[subtype] || ICONS.other,
      target: spec.target
    });
  }

  /* 文件夹 12 */
  [
    ['网安资料', '网安资料', 'folder', now - 2 * H],
    ['ctf-all-in-one', 'ctf-all-in-one', 'folder', now - 30 * H],
    ['长城杯资料', '长城杯资料', 'folder', now - 5 * D],
    ['课程截图', '课程截图', 'folder', now - 8 * H],
    ['壁纸收藏', '壁纸收藏', 'folder', now - 20 * H],
    ['学习笔记', '学习笔记', 'folder', now - 3 * D],
    ['实习申请', '实习申请', 'folder', now - 4 * H],
    ['桌面备份', '桌面备份', 'folder', now - 9 * D],
    ['Projects', 'Projects', 'folder', now - 26 * H],
    ['Steam Screenshots', 'Steam Screenshots', 'folder', now - 6 * D],
    ['游戏', '游戏', 'folder', now - 11 * D],
    ['旧电脑迁移', '旧电脑迁移', 'folder', now - 14 * D]
  ].forEach(function (r) {
    add({ name: r[0], fileName: r[1], kind: 'folder', subtype: 'folder', mtime: r[3] });
  });

  /* 文件 20 */
  [
    ['长城杯网安证书', '长城杯网安证书.png', '.png', 'image', 1.4 * 1024 * 1024, now - 3 * H],
    ['2027gwy', '2027gwy.xls', '.xls', 'sheet', 88 * 1024, now - 7 * H],
    ['简历v3最终版', '简历v3最终版.docx', '.docx', 'doc', 312 * 1024, now - 4 * H],
    ['数据结构复习', '数据结构复习.pdf', '.pdf', 'pdf', 8.2 * 1024 * 1024, now - 22 * H],
    ['王者荣耀截图_2026', '王者荣耀截图_2026.png', '.png', 'image', 2.1 * 1024 * 1024, now - 2 * D],
    ['家庭预算表', '家庭预算表.xlsx', '.xlsx', 'sheet', 64 * 1024, now - 3 * D],
    ['会议纪要20261012', '会议纪要20261012.docx', '.docx', 'doc', 52 * 1024, now - 26 * H],
    ['鲸鱼少女壁纸', '鲸鱼少女壁纸.jpg', '.jpg', 'image', 2.4 * 1024 * 1024, now - 5 * H],
    ['实验报告', '实验报告.docx', '.docx', 'doc', 208 * 1024, now - 6 * D],
    ['英语六级词汇', '英语六级词汇.pdf', '.pdf', 'pdf', 6.6 * 1024 * 1024, now - 12 * H],
    ['报名表', '报名表.xlsx', '.xlsx', 'sheet', 41 * 1024, now - 9 * H],
    ['项目答辩', '项目答辩.pptx', '.pptx', 'slide', 5.3 * 1024 * 1024, now - 2 * D],
    ['backup-2026', 'backup-2026.zip', '.zip', 'archive', 128 * 1024 * 1024, now - 13 * D],
    ['杂项笔记', '杂项笔记.txt', '.txt', 'text', 3 * 1024, now - 40 * H],
    ['python爬虫', 'python爬虫.py', '.py', 'code', 9 * 1024, now - 7 * D],
    ['线代作业', '线代作业.pdf', '.pdf', 'pdf', 2.8 * 1024 * 1024, now - 4 * D],
    ['视频素材', '视频素材.mp4', '.mp4', 'video', 340 * 1024 * 1024, now - 18 * D],
    ['录音_面试复盘', '录音_面试复盘.m4a', '.m4a', 'audio', 12 * 1024 * 1024, now - 6 * D],
    ['docker-compose', 'docker-compose.yml', '.yml', 'code', 2 * 1024, now - 5 * D],
    ['requirements', 'requirements.txt', '.txt', 'text', 1 * 1024, now - 5 * D]
  ].forEach(function (r) {
    add({ name: r[0], fileName: r[1], ext: r[2], subtype: r[3], size: Math.round(r[4]), mtime: r[5] });
  });

  /* 快捷方式 12 */
  [
    ['Google Chrome', 'Google Chrome.lnk', now - 1 * H, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
    ['DeepSeek Harness', 'DeepSeek Harness.lnk', now - 40 * 60 * 1000, 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\DeepSeek Harness\\DeepSeek Harness.exe'],
    ['Visual Studio Code', 'Visual Studio Code.lnk', now - 3 * H, 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'],
    ['微信', '微信.lnk', now - 2 * H, 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe'],
    ['QQ', 'QQ.lnk', now - 13 * H, 'C:\\Program Files\\Tencent\\QQNT\\QQ.exe'],
    ['网易云音乐', '网易云音乐.lnk', now - 8 * H, 'C:\\Program Files\\NetEase\\CloudMusic\\cloudmusic.exe'],
    ['Steam', 'Steam.lnk', now - 2 * D, 'C:\\Program Files (x86)\\Steam\\steam.exe'],
    ['原神', '原神.lnk', now - 3 * D, 'C:\\Program Files\\Genshin Impact\\GenshinImpact.exe'],
    ['Typora', 'Typora.lnk', now - 17 * H, 'C:\\Program Files\\Typora\\Typora.exe'],
    ['Wireshark', 'Wireshark.lnk', now - 9 * H, 'C:\\Program Files\\Wireshark\\Wireshark.exe'],
    ['钉钉', '钉钉.lnk', now - 10 * H, 'C:\\Program Files (x86)\\DingDing\\DingtalkLauncher.exe'],
    ['百度网盘', '百度网盘.lnk', now - 6 * D, 'C:\\Program Files\\BaiduNetdisk\\BaiduNetdisk.exe']
  ].forEach(function (r) {
    add({ name: r[0], fileName: r[1], ext: '.lnk', kind: 'shortcut', subtype: 'lnk', mtime: r[2], target: r[3], size: 1280 });
  });

  var PATH = {};
  items.forEach(function (it) { PATH[it.name] = it.path; });

  var FAV_TARGETS = ['Google Chrome', '网安资料', '长城杯网安证书', 'ctf-all-in-one', 'DeepSeek Harness', '数据结构复习'];
  var RECENT = ['DeepSeek Harness', 'Google Chrome', '长城杯网安证书', '网安资料', '2027gwy', 'Visual Studio Code', '鲸鱼少女壁纸', '微信', '会议纪要20261012', 'Steam'];

  var lastOpened = {};
  RECENT.forEach(function (name, i) {
    if (PATH[name]) lastOpened[PATH[name]] = now - (i * 17 + 3) * 60 * 1000;
  });

  var groups = [
    {
      id: 'g-security',
      name: '网安资料',
      icon: '🛡️',
      paths: ['网安资料', 'ctf-all-in-one', '长城杯资料', '长城杯网安证书', 'Wireshark', '数据结构复习']
        .map(function (n) { return PATH[n]; }).filter(Boolean)
    },
    {
      id: 'g-project',
      name: '项目文档',
      icon: '🗂️',
      paths: ['Projects', '项目答辩', '简历v3最终版', '实习申请', '会议纪要20261012']
        .map(function (n) { return PATH[n]; }).filter(Boolean)
    },
    {
      id: 'g-wallpaper',
      name: '壁纸收藏',
      icon: '🌊',
      paths: ['壁纸收藏', '鲸鱼少女壁纸', '课程截图']
        .map(function (n) { return PATH[n]; }).filter(Boolean)
    }
  ];

  var settings = {
    schemaVersion: 1,
    hotkey: 'Control+Alt+Space',
    autoLaunch: false,
    hideAfterLaunch: true,
    showHidden: false,
    sortMode: 'name',
    gridSize: 'm',
    favorites: FAV_TARGETS.map(function (n) { return PATH[n]; }).filter(Boolean),
    hidden: [],
    groups: groups,
    lastOpened: lastOpened,
    recentLimit: 12,
    panelWidth: 1180,
    panelOpacity: 0.94,
    themeMode: 'wallpaper',
    hideDesktopIcons: true,
    restoreIconsOnQuit: true,
    firstRunDone: true,
    updatedAt: now - H
  };

  /* ---------------- 快照 ---------------- */
  function makeId(ts) {
    var d = new Date(ts || Date.now());
    function p(n) { return String(n).padStart(2, '0'); }
    var rand = Math.random().toString(16).slice(2, 6);
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '-' + rand;
  }

  var snapshots = [
    { id: makeId(now - 20 * 60 * 1000), createdAt: now - 20 * 60 * 1000, label: '回档前自动备份', kind: 'pre-restore', itemCount: 44, sizeBytes: 184320, hasDesktopLayout: true },
    { id: makeId(now - 1 * H), createdAt: now - 1 * H, label: '手动快照 · 整理前', kind: 'manual', itemCount: 44, sizeBytes: 176128, hasDesktopLayout: true },
    { id: makeId(now - 6 * H), createdAt: now - 6 * H, label: '自动备份', kind: 'auto', itemCount: 43, sizeBytes: 169984, hasDesktopLayout: false },
    { id: makeId(now - 2 * D), createdAt: now - 2 * D, label: '首次使用自动备份', kind: 'first-run', itemCount: 41, sizeBytes: 155648, hasDesktopLayout: true },
    { id: makeId(now - 9 * D), createdAt: now - 9 * D, label: '自动备份', kind: 'auto', itemCount: 39, sizeBytes: 143360, hasDesktopLayout: false }
  ];

  var status = {
    version: '1.1.0',
    hotkey: settings.hotkey,
    hotkeyOk: true,
    autoLaunch: false,
    itemCount: 44,
    lastSnapshot: snapshots[0],
    desktopLayoutBackedUp: true,
    wallpaperPath: APP_DIR + '\\assets\\wallpaper.jpg',
    dataDir: APP_DIR + '\\data',
    backupsDir: APP_DIR + '\\backups',
    loggedIn: false,
    desktopIconsHidden: true
  };

  /* ---------------- 工具 ---------------- */
  var collator = new Intl.Collator('zh-Hans', { numeric: true, sensitivity: 'base' });

  function sortItems(list, mode) {
    var copy = list.slice();
    copy.sort(function (a, b) {
      if (a.kind === 'folder' && b.kind !== 'folder') return -1;
      if (b.kind === 'folder' && a.kind !== 'folder') return 1;
      if (mode === 'mtime') return b.mtime - a.mtime;
      if (mode === 'size') return b.size - a.size;
      if (mode === 'kind') {
        var k = { shortcut: 0, folder: 1, file: 2 };
        var d = (k[a.kind] || 9) - (k[b.kind] || 9);
        if (d) return d;
      }
      return collator.compare(a.name, b.name);
    });
    return copy;
  }

  function visibleItems() {
    return items.filter(function (it) {
      if (it.fileName === 'desktop.ini') return false;
      if (it.name.charAt(0) === '.' && !settings.showHidden) return false;
      if (settings.hidden.indexOf(it.path) >= 0) return false;
      return true;
    });
  }

  function countsOf(list) {
    var counts = { all: list.length, shortcut: 0, folder: 0, file: 0, favorite: 0, recent: 0 };
    var favSet = {};
    settings.favorites.forEach(function (p) { favSet[p] = 1; });
    var recent = 0;
    list.forEach(function (it) {
      if (it.kind === 'shortcut') counts.shortcut += 1;
      else if (it.kind === 'folder') counts.folder += 1;
      else counts.file += 1;
      if (favSet[it.path]) counts.favorite += 1;
      if (settings.lastOpened[it.path]) recent += 1;
    });
    counts.recent = Math.min(recent, settings.recentLimit);
    return counts;
  }

  function scanResult(force) {
    var visible = visibleItems();
    status.itemCount = visible.length;
    return {
      scannedAt: Date.now(),
      items: sortItems(visible, settings.sortMode),
      counts: countsOf(visible),
      roots: [
        { path: DESKTOP, label: '桌面' },
        { path: PUBLIC, label: '公共桌面' }
      ],
      errors: []
    };
  }

  /* ---------------- 事件订阅（供真实接入时同构使用） ---------------- */
  var listeners = {
    show: [], settings: [], progress: [], restored: [], toast: [], openView: [], icons: []
  };
  function on(name, cb) {
    if (typeof cb !== 'function') return function () {};
    listeners[name].push(cb);
    return function () {
      var i = listeners[name].indexOf(cb);
      if (i >= 0) listeners[name].splice(i, 1);
    };
  }

  var modalOpen = false;

  function create() {
    var api = {
      /* ---------- 只读 ---------- */
      status: function () {
        status.lastSnapshot = snapshots[0] || null;
        return Promise.resolve(JSON.parse(JSON.stringify(status)));
      },
      scan: function (force) {
        var result = scanResult(!!force);
        return Promise.resolve(JSON.parse(JSON.stringify(result)));
      },
      getSettings: function () {
        return Promise.resolve(JSON.parse(JSON.stringify(settings)));
      },
      getWallpaper: function () {
        /* null → app 自动回落到 ../../assets/wallpaper.jpg（同时覆盖失败降级路径） */
        return Promise.resolve(null);
      },
      listSnapshots: function () {
        return Promise.resolve(JSON.parse(JSON.stringify(snapshots)));
      },

      /* ---------- 条目 ---------- */
      openItem: function (path) {
        console.log('[mock] openItem:', path);
        settings.lastOpened[path] = Date.now();
        var item = items.filter(function (it) { return it.path === path; })[0];
        return Promise.resolve({ ok: true, name: item ? item.name : path });
      },
      revealItem: function (path) {
        console.log('[mock] revealItem:', path);
        return Promise.resolve({ ok: true });
      },

      /* ---------- 设置 ---------- */
      updateSettings: function (patch) {
        var next = Object.assign({}, settings, patch || {});
        ['favorites', 'hidden'].forEach(function (key) {
          if (Array.isArray(next[key])) next[key] = Array.from(new Set(next[key]));
        });
        if (Array.isArray(next.groups)) {
          next.groups = next.groups.map(function (g) {
            return {
              id: String(g.id || ('g-' + Date.now())),
              name: String(g.name || '未命名分组'),
              icon: String(g.icon || '📁'),
              paths: Array.isArray(g.paths) ? Array.from(new Set(g.paths)) : []
            };
          });
        }
        if (next.gridSize !== 's' && next.gridSize !== 'm' && next.gridSize !== 'l') next.gridSize = 'm';
        if (next.themeMode !== 'wallpaper' && next.themeMode !== 'pure') next.themeMode = 'wallpaper';
        if (!['name', 'mtime', 'kind', 'size'].includes(next.sortMode)) next.sortMode = 'name';
        next.panelOpacity = Math.min(1, Math.max(0.6, Number(next.panelOpacity) || 0.94));
        next.updatedAt = Date.now();
        settings = next;
        status.hotkey = settings.hotkey;
        status.autoLaunch = settings.autoLaunch;
        return Promise.resolve(JSON.parse(JSON.stringify(settings)));
      },
      setHotkey: function (accel) {
        if (!accel || typeof accel !== 'string' || accel.indexOf('+') < 0) {
          return Promise.resolve({ ok: false, hotkey: settings.hotkey, error: '热键格式无效' });
        }
        settings.hotkey = accel;
        status.hotkey = accel;
        return Promise.resolve({ ok: true, hotkey: accel });
      },
      setAutoLaunch: function (onValue) {
        settings.autoLaunch = !!onValue;
        status.autoLaunch = !!onValue;
        return Promise.resolve({ ok: true, autoLaunch: !!onValue });
      },

      /* ---------- 5.1 桌面图标 ---------- */
      setDesktopIconsHidden: function (hidden) {
        var value = !!hidden;
        status.desktopIconsHidden = value;
        settings.hideDesktopIcons = value;
        console.log('[mock] setDesktopIconsHidden:', value);
        return Promise.resolve({ ok: true, hidden: value });
      },

      /* ---------- 回档 ---------- */
      createSnapshot: function (label) {
        var snap = {
          id: makeId(),
          createdAt: Date.now(),
          label: label || '手动快照',
          kind: 'manual',
          itemCount: visibleItems().length,
          sizeBytes: 180000 + Math.floor(Math.random() * 20000),
          hasDesktopLayout: true
        };
        snapshots.unshift(snap);
        status.lastSnapshot = snap;
        console.log('[mock] createSnapshot:', snap.id);
        return Promise.resolve(JSON.parse(JSON.stringify(snap)));
      },
      restoreSnapshot: function (id, opts) {
        var snap = snapshots.filter(function (s) { return s.id === id; })[0];
        if (!snap) return Promise.resolve({ ok: false, error: '快照不存在' });
        var pre = {
          id: makeId(),
          createdAt: Date.now(),
          label: '回档前自动备份',
          kind: 'pre-restore',
          itemCount: visibleItems().length,
          sizeBytes: 180000,
          hasDesktopLayout: true
        };
        snapshots.unshift(pre);
        status.lastSnapshot = pre;
        settings.updatedAt = Date.now();
        console.log('[mock] restoreSnapshot:', id, opts);
        return Promise.resolve({ ok: true, warning: opts && opts.restoreDesktopLayout ? '已同时导入桌面布局（演示）' : undefined });
      },
      deleteSnapshot: function (id) {
        var before = snapshots.length;
        snapshots = snapshots.filter(function (s) { return s.id !== id; });
        if (snapshots.length === before) return Promise.resolve({ ok: false });
        status.lastSnapshot = snapshots[0] || null;
        return Promise.resolve({ ok: true });
      },
      exportSnapshot: function (id) {
        return Promise.resolve({ ok: true, path: APP_DIR + '\\backups\\export-' + id + '.zip' });
      },
      importSnapshot: function () {
        var snap = {
          id: makeId(),
          createdAt: Date.now(),
          label: '导入的快照',
          kind: 'manual',
          itemCount: visibleItems().length,
          sizeBytes: 172032,
          hasDesktopLayout: false
        };
        snapshots.unshift(snap);
        status.lastSnapshot = snap;
        return Promise.resolve({ ok: true, snapshot: snap });
      },
      openBackupsFolder: function () {
        console.log('[mock] openBackupsFolder:', status.backupsDir);
        return Promise.resolve();
      },
      restoreDesktopLayout: function (id) {
        console.log('[mock] restoreDesktopLayout:', id);
        return Promise.resolve({ ok: true });
      },

      /* ---------- 窗口 ---------- */
      hidePanel: function () {
        console.log('[mock] hidePanel');
        return Promise.resolve();
      },
      quitApp: function () {
        console.log('[mock] quitApp');
        return Promise.resolve();
      },
      openExternal: function (url) {
        console.log('[mock] openExternal:', url);
        return Promise.resolve();
      },
      setModalOpen: function (open) {
        modalOpen = !!open;
        console.log('[mock] setModalOpen:', modalOpen);
      },

      /* ---------- 事件 ---------- */
      onShow: function (cb) { return on('show', cb); },
      onSettingsChanged: function (cb) { return on('settings', cb); },
      onScanProgress: function (cb) { return on('progress', cb); },
      onRestored: function (cb) { return on('restored', cb); },
      onToast: function (cb) { return on('toast', cb); },
      onOpenView: function (cb) { return on('openView', cb); },
      onIconsChanged: function (cb) { return on('icons', cb); },

      /* 调试用：手动触发事件 */
      __emit: function (name, payload) {
        (listeners[name] || []).forEach(function (cb) {
          try { cb(payload); } catch (e) { console.error(e); }
        });
      },
      __items: items,
      __settings: function () { return settings; }
    };

    return api;
  }

  window.VaultMock = { create: create, items: items };
})();
