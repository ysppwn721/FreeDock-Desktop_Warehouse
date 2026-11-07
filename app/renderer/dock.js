'use strict';

(function () {
  var api = window.dock;
  var dock = document.getElementById('dock');
  var itemsEl = document.getElementById('dockItems');
  var clockEl = document.getElementById('dockClock');
  var items = [];
  var rafId = 0;
  var pointer = null;
  var popover = document.getElementById('windowList');
  var volumePanel = document.getElementById('volumePanel');
  var trayPanel = document.getElementById('trayPanel');
  var trayGrid = document.getElementById('trayGrid');
  var volSlider = document.getElementById('volSlider');
  var volValue = document.getElementById('volValue');
  var volMute = document.getElementById('volMute');
  var batteryEl = document.getElementById('dockBattery');
  var popTimer = null;
  var popHideTimer = null;
  var popoverOpen = false;
  var volumeOpen = false;
  var trayOpen = false;
  var volSendTimer = null;
  var dockSettings = { dockMagnify: true, dockIconSize: 48 };
  var hoverToken = 0;
  // 用 mouseenter/mouseleave 显式记录“当前悬停条目”。之前用 btn.matches(':hover')
  // 判断，光标瞬移/弹层重绘时会误判为未悬停，窗口列表就永远不出现。
  var hoveredItem = null;
  var renderKey = '';
  var draggedPath = '';
  var dragging = false;
  var dropTarget = null;
  var interactive = false;
  var previewItem = null;
  var previewRefreshTimer = null;
  var previewRequest = 0;
  var closingWindows = new Map();
  var controlRefreshTimer = null;
  var controlRequest = 0;
  var brightnessTimer = null;
  var brightnessSlider = document.getElementById('brightnessSlider');
  var brightnessValue = document.getElementById('brightnessValue');
  var radioState = {};
  var radioBusy = new Set();
  var switchState = { airplane: false, darkmode: false, notifications: true };
  var switchBusy = new Set();
  // 图标几何缓存：视口坐标下的“未变换中心点”。applyMagnify 不再每帧读布局。
  var geoCache = null;
  // reportRegions 合帧 + 结果去重，避免 transitionend / resize 风暴把 IPC 打爆。
  var regionsRaf = 0;
  var regionsKey = '';
  var hitRects = [];
  // 托盘：缓存上次结果（首屏直接渲染），并按 i 原位更新；trayBusy 供面板外 mousemove 判断。
  var trayCache = [];
  var trayBusy = false;
  var trayRequest = 0;
  // 「来消息」提醒：主进程从任务栏按钮的「已请求注意」状态推断，按 path 下发。
  var alertPaths = new Set();
  // 收起弹层时等窗口先缩回高度再 setPopover(false)，否则面板会在缩窗过程里被裁掉。
  var popoverShrinkTimer = 0;
  // 性能计数（tools/dock-frames.mjs 读取，只在隔离实例里用）：
  // render 的节点创建数、图标 src 赋值次数、真实发出的 dock:regions IPC 次数。
  var perfCounters = { renderCalls: 0, createdNodes: 0, iconSrcWrites: 0, renderedItems: 0, regionsSent: 0 };
  var itemOpenRequest = 0;
  var folderUI = window.createFolderStackUI(api, dock, scheduleRegions, hideWindowList, function () {
    hideWindowList(); resetAll(); setPopoverOpen(true, true);
  });

  // 打开/收起弹层统一走这里：打开时先撑高窗口再显示面板，收起时延后缩窗。
  function setPopoverOpen(open, tall) {
    clearTimeout(popoverShrinkTimer);
    popoverShrinkTimer = 0;
    if (api && typeof api.setPopover === 'function') api.setPopover(!!open, !!tall);
  }

  // 布局/滚动/窗口尺寸一旦变化就作废缓存；applyMagnify 会按需重建一次。
  function invalidateGeometry() {
    geoCache = null;
  }

  function ensureGeometry() {
    if (geoCache) return geoCache;
    var itemsRect = itemsEl.getBoundingClientRect();
    var scrollLeft = itemsEl.scrollLeft;
    var nodes = itemsEl.querySelectorAll('.dock-item');
    var list = [];
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      // 缓存未经过 transform 的布局位置（offset* 不受放大影响，避免反馈振荡）。
      list.push({
        node: node,
        x: itemsRect.left + node.offsetLeft - scrollLeft + node.offsetWidth / 2,
        y: itemsRect.top + node.offsetTop + node.offsetHeight / 2
      });
    }
    geoCache = { items: list };
    return geoCache;
  }

  function scheduleRegions() {
    if (regionsRaf) return;
    regionsRaf = requestAnimationFrame(function () {
      regionsRaf = 0;
      reportRegions();
    });
  }

  function reportRegions() {
    if (!api || !api.setRegions) return;
    // 隐藏态下 #dock 还带着下移的 transform，量出来的是错位矩形；
    // 主进程会拿它判断“光标是否在 Dock 上”，错位数据会让窗口一直点透。
    if (document.body.classList.contains('hidden')) {
      if (regionsKey !== '[]') {
        regionsKey = '[]';
        hitRects = [];
        perfCounters.regionsSent += 1;
        api.setRegions([]);
      }
      return;
    }
    reportIconTargets();
    var nodes = [dock];
    if (popoverOpen) nodes.push(popover);
    if (volumeOpen) nodes.push(volumePanel);
    if (trayOpen) nodes.push(trayPanel);
    if (folderUI.isOpen()) nodes.push(folderUI.panel);
    var rects = nodes.filter(Boolean).map(function (node) {
      var r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });
    // 面板内 mousemove 直接用这份缓存做命中判断，不再每次移动都量 4 个矩形。
    hitRects = rects;
    var key = JSON.stringify(rects);
    if (key === regionsKey) return;
    regionsKey = key;
    perfCounters.regionsSent += 1;
    api.setRegions(rects);
  }

  function reportIconTargets() {
    if (!api || !api.setIconTargets) return;
    var targets = Array.from(itemsEl.querySelectorAll('.dock-item')).map(function (node) {
      var r = node.querySelector('.dock-icon').getBoundingClientRect();
      return { path: node.dataset.path, x: r.x, y: r.y, width: r.width, height: r.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
    }).filter(function (r) { return r.x + r.width > 0 && r.x < innerWidth; });
    api.setIconTargets(targets);
  }

  function notifyError(result) {
    if (result && (result.ok === true || (result.ok !== false && !result.error))) return;
    var status = document.getElementById('dockStatus');
    if (!status) return;
    status.textContent = (result && result.error) || '操作未完成，请重试';
    status.classList.add('open');
    clearTimeout(status.__timer);
    status.__timer = setTimeout(function () { status.classList.remove('open'); }, 3500);
  }

  function applySettings(value) {
    if (value && value.trayPanel !== dockSettings.trayPanel) {
      trayRequest += 1;
      trayCache = [];
      hideWindowList();
      trayGrid.textContent = '';
    }
    dockSettings = value || dockSettings;
    document.documentElement.style.setProperty('--icon-size', (dockSettings.dockIconSize || 48) + 'px');
    if (dockSettings.dockAccent) document.documentElement.style.setProperty('--dock-accent', dockSettings.dockAccent);
    if (dockSettings.dockTint != null) {
      document.documentElement.style.setProperty('--dock-tint', String(Math.max(0.2, Math.min(0.92, Number(dockSettings.dockTint) / 100))));
    }
    if (!dockSettings.dockMagnify) resetAll();
    // 图标尺寸/间距可能变了，几何缓存必须重建。
    invalidateGeometry();
    scheduleRegions();
  }

  function hideWindowList() {
    itemOpenRequest += 1;
    hoverToken += 1;
    previewRequest += 1;
    clearTimeout(previewRefreshTimer);
    previewRefreshTimer = null;
    previewItem = null;
    controlRequest += 1;
    clearTimeout(controlRefreshTimer);
    clearTimeout(popHideTimer);
    popHideTimer = null;
    clearTimeout(popTimer);
    popTimer = null;
    var wasOpen = popoverOpen || volumeOpen || trayOpen || folderUI.isOpen();
    folderUI.close();
    popoverOpen = false;
    volumeOpen = false;
    trayOpen = false;
    if (typeof api.setBusy === 'function') api.setBusy(false);
    if (popover) popover.classList.remove('open');
    if (volumePanel) volumePanel.classList.remove('open');
    if (trayPanel) trayPanel.classList.remove('open');
    document.getElementById('btnSys').setAttribute('aria-expanded', 'false');
    // 先撤面板，再让主进程把窗口缩回 Dock 条高度（延后 50ms，避免收缩动画裁到面板）。
    if (wasOpen && api && typeof api.setPopover === 'function') {
      clearTimeout(popoverShrinkTimer);
      popoverShrinkTimer = setTimeout(function () {
        popoverShrinkTimer = 0;
        if (api && typeof api.setPopover === 'function') api.setPopover(false);
      }, 50);
    }
    scheduleRegions();
  }

  function refreshVolume() {
    if (!api || typeof api.volumeGet !== 'function') return;
    Promise.resolve(api.volumeGet()).then(function (v) {
      if (!v || !v.ok) return;
      var level = Math.max(0, Math.min(100, Number(v.level) || 0));
      if (volSlider) volSlider.value = String(level);
      if (volValue) volValue.textContent = level + '%';
      if (volMute) setVolumeIcon(v.muted);
      if (volMute) volMute.setAttribute('aria-pressed', String(v.muted));
    }).catch(function () {});
  }

  function setVolumeIcon(muted) {
    volMute.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9h4l5-4v14l-5-4H3z"/>' +
      (muted ? '<path d="m16 9 5 6m-5 0 5-6"/>' : '<path d="M16 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>') + '</svg>';
    volMute.setAttribute('aria-pressed', String(!!muted));
  }

  /* ---------------- 自绘托盘面板 ---------------- */

  function trayInitial(label) {
    var text = String(label || '').replace(/^[\s·•\-]+/, '');
    return (text[0] || '?').toUpperCase();
  }

  // 托盘条目的新形状是 { i, n, t, icon }：i=序号（稳定 key），n=展示名（可能为空串），
  // t=原始名，icon=data URI。旧形状（name/label/exe）也兼容，方便与主进程并行改。
  // label 是主进程压好的短标签：空 tooltip 的条目（QQ 第二个号就是一个）只有 label
  // 有信息量，所以名字是「图标 N」这种占位时就优先显示 label。
  function normalizeTrayItem(raw, index) {
    if (!raw || typeof raw !== 'object') return null;
    var i = typeof raw.i === 'number' && isFinite(raw.i) ? raw.i : index;
    var t = typeof raw.t === 'string' ? raw.t : String(raw.name || raw.label || '');
    var n = typeof raw.n === 'string' ? raw.n : String(raw.label || raw.name || '');
    var label = typeof raw.label === 'string' ? raw.label : '';
    if (!n && t) n = t.split(/\r?\n/)[0].trim();
    var icon = typeof raw.icon === 'string' ? raw.icon : '';
    var placeholder = !n || /^图标\s*\d+$/.test(n);
    // 面板格子很窄：优先用主进程压好的短标签（label），没有就用名字占位；
    // 完整名字放进 title，鼠标停上去能看到「QQ: 3886370148」这种细节。
    var display = label || n || ('图标 ' + (i + 1));
    var full = (placeholder ? '' : n) || t || label || display;
    return { i: i, n: n, t: t, icon: icon, label: label, display: display, full: full };
  }

  function paintTrayBadge(badge, entry, index) {
    var img = badge.querySelector('.tray-icon');
    if (entry.icon && entry.icon.indexOf('data:image/') === 0) {
      badge.classList.add('has-icon');
      badge.style.background = '';
      if (!img) {
        img = document.createElement('img');
        img.className = 'tray-icon';
        img.alt = '';
        img.draggable = false;
        badge.appendChild(img);
      } else if (img.parentNode !== badge) {
        badge.appendChild(img);
      }
      if (img.getAttribute('src') !== entry.icon) img.src = entry.icon;
      badge.__initial = '';
      return;
    }
    badge.classList.remove('has-icon');
    if (img) img.remove();
    var gradient = 'linear-gradient(150deg, hsl(' + ((index * 47) % 360) + ',62%,66%), hsl(' + ((index * 47 + 28) % 360) + ',58%,48%))';
    if (badge.style.background !== gradient) badge.style.background = gradient;
    var initial = trayInitial(entry.display || entry.t);
    if (badge.__initial !== initial) {
      badge.__initial = initial;
      badge.textContent = initial;
    }
  }

  function createTrayNode(entry) {
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tray-item';
    btn.dataset.trayIndex = String(entry.i);
    var badge = document.createElement('span');
    badge.className = 'tray-badge';
    var label = document.createElement('span');
    label.className = 'tray-label';
    btn.appendChild(badge);
    btn.appendChild(label);
    btn.__tray = entry;
    btn.addEventListener('click', function () {
      if (!api || typeof api.trayClick !== 'function' || btn.getAttribute('aria-busy') === 'true') return;
      var current = btn.__tray;
      if (!current) return;
      btn.setAttribute('aria-busy', 'true');
      trayBusy = true;
      Promise.resolve(api.trayClick(current.i, current.n)).then(function (result) {
        trayBusy = false;
        if (result && result.ok) {
          hideWindowList();
          return;
        }
        btn.removeAttribute('aria-busy');
        notifyError(result || { ok: false, error: '这个托盘图标没能打开' });
      }).catch(function (error) {
        trayBusy = false;
        btn.removeAttribute('aria-busy');
        notifyError({ ok: false, error: error.message });
      });
    });
    btn.addEventListener('contextmenu', function (event) {
      // host 模式下托盘图标是应用自己的，右键要发给应用自己弹菜单（同一套 SHELL 消息，
      // 只是键位不同）。native 模式没有这个能力，别让浏览器默认菜单出来。
      event.preventDefault();
      if (!api || typeof api.trayClick !== 'function') return;
      var current = btn.__tray;
      if (!current) return;
      Promise.resolve(api.trayClick(current.i, current.n, 'right')).then(function (result) {
        if (result && result.ok) return;
        notifyError(result || { ok: false, error: '这个托盘图标没有右键菜单' });
      }).catch(function (error) {
        notifyError({ ok: false, error: error.message });
      });
    });
    return btn;
  }

  function updateTrayNode(btn, entry, index) {
    btn.dataset.trayIndex = String(entry.i);
    btn.__tray = entry;
    // title 放完整名字（QQ 带号码、火绒带版本号），格子里只显示短标签。
    var title = entry.full || entry.n || entry.t || '托盘图标';
    if (btn.title !== title) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
    var badge = btn.querySelector('.tray-badge');
    if (badge) paintTrayBadge(badge, entry, index);
    var label = btn.querySelector('.tray-label');
    if (label && label.textContent !== entry.display) label.textContent = entry.display;
  }

  function renderTrayItems(list) {
    if (!trayGrid) return;
    var normalized = (Array.isArray(list) ? list : []).map(normalizeTrayItem).filter(Boolean);
    trayCache = normalized;
    var existing = new Map();
    trayGrid.querySelectorAll('.tray-item').forEach(function (node) {
      existing.set(Number(node.dataset.trayIndex), node);
    });
    var nodes = [];
    normalized.forEach(function (entry, index) {
      var node = existing.get(entry.i);
      if (!node) node = createTrayNode(entry);
      updateTrayNode(node, entry, index);
      nodes.push(node);
    });
    existing.forEach(function (node, key) {
      var alive = normalized.some(function (entry) { return entry.i === key; });
      if (!alive) node.remove();
    });
    trayGrid.querySelectorAll('.tray-hint, .tray-fail').forEach(function (node) { node.remove(); });
    if (!normalized.length) {
      var empty = document.createElement('span');
      empty.className = 'tray-hint';
      empty.textContent = '没有读到托盘图标，试试刷新或打开原生弹层。';
      trayGrid.appendChild(empty);
      return;
    }
    var current = Array.prototype.slice.call(trayGrid.querySelectorAll('.tray-item'));
    var orderChanged = current.length !== nodes.length || current.some(function (node, index) { return node !== nodes[index]; });
    if (orderChanged) nodes.forEach(function (node) { trayGrid.appendChild(node); });
  }

  function loadTrayList(force) {
    if (!api || typeof api.trayList !== 'function' || !trayGrid) return Promise.resolve(null);
    var request = ++trayRequest;
    if (typeof api.setBusy === 'function') api.setBusy(true);
    // 有缓存时保持面板内容不动，只在真正空白时显示加载态，避免整块闪白。
    if (!trayCache.length && !trayGrid.querySelector('.tray-item')) {
      trayGrid.textContent = '';
      var hint = document.createElement('span');
      hint.className = 'tray-hint';
      hint.textContent = '正在读取托盘图标…';
      trayGrid.appendChild(hint);
    }
    return Promise.resolve(api.trayList(!!force)).then(function (result) {
      if (request !== trayRequest) return result;
      if (typeof api.setBusy === 'function') api.setBusy(false);
      if (result && result.ok) trayCache = (result.items || []).map(normalizeTrayItem).filter(Boolean);
      if (!trayOpen) return result;
      if (!result || !result.ok) {
        if (!trayCache.length) {
          trayGrid.textContent = '';
          var fail = document.createElement('span');
          fail.className = 'tray-fail';
          fail.textContent = '读取失败：' + ((result && result.error) || '托盘不可用');
          trayGrid.appendChild(fail);
        }
        return result;
      }
      renderTrayItems(trayCache);
      return result;
    }).catch(function (error) {
      if (request !== trayRequest) return { ok: false, error: error.message };
      if (typeof api.setBusy === 'function') api.setBusy(false);
      if (trayOpen && !trayCache.length) {
        trayGrid.textContent = '';
        var fail = document.createElement('span');
        fail.className = 'tray-fail';
        fail.textContent = '读取失败：' + error.message;
        trayGrid.appendChild(fail);
      }
      return { ok: false, error: error.message };
    });
  }

  // 先开面板（加载态）再取列表。60 秒内的缓存直接出；缓存过期时主进程会去读一次
  // 系统弹层（约 0.7 秒，任务栏隐身打开，用户看不到），回来再原位更新。
  function openTrayPanel() {
    if (!api || !trayPanel) return;
    if (trayOpen) { hideWindowList(); return; }
    hideWindowList();
    // 先让主进程把窗口撑高，再显示面板：否则第一帧会被收起态窗口裁掉。
    setPopoverOpen(true, true);
    trayPanel.classList.add('open');
    trayOpen = true;
    // 首屏直接用上次的列表，先给用户一个完整面板；后台刷新回来原位更新。
    if (trayCache.length) {
      renderTrayItems(trayCache);
      setPopoverOpen(true, true);
    }
    scheduleRegions();
    loadTrayList().then(function (result) {
      if (!trayOpen) return;
      if (!result || !result.ok) return;
      setPopoverOpen(true, true);
      scheduleRegions();
    });
  }

  function refreshTrayPanel() {
    if (!trayOpen) { openTrayPanel(); return; }
    loadTrayList(true);
  }

  // 叫出 Windows 自己的托盘弹层。
  // 主进程那边要做三件事：把真任务栏临时请回屏幕底部、点一下「显示隐藏的图标」、
  // 弹层关掉后再把任务栏收回去。失败就退回自绘面板（force=true 时除外——那是用户在
  // 自绘面板里主动点「原生弹层」，失败时报个错就够）。
  function openNativeTray(force) {
    if (!api || typeof api.trayNative !== 'function') {
      if (!force) openTrayPanel();
      return;
    }
    Promise.resolve(api.trayNative()).then(function (result) {
      if (result && result.ok) { hideWindowList(); return; }
      if (force) { notifyError({ ok: false, error: (result && result.error) || '打不开系统托盘' }); return; }
      // 系统不让（例如换了任务栏实现）时，退回到我们自己的面板，至少还能点图标。
      openTrayPanel();
    }).catch(function (error) {
      if (force) { notifyError({ ok: false, error: error.message }); return; }
      openTrayPanel();
    });
  }

  function openVolumePanel() {
    if (!api || !volumePanel) return;
    if (volumeOpen) { hideWindowList(); return; }
    hideWindowList();
    // 先撑高窗口再显示，避免第一帧被收起态高度裁掉。
    setPopoverOpen(true, true);
    refreshVolume();
    volumePanel.classList.add('open');
    volumeOpen = true;
    document.getElementById('btnSys').setAttribute('aria-expanded', 'true');
    refreshControl();
    scheduleRegions();
  }

  function refreshControl() {
    clearTimeout(controlRefreshTimer);
    if (!volumeOpen || !api.quickState) return;
    var request = ++controlRequest;
    Promise.resolve(api.quickState()).then(function (value) {
      if (!volumeOpen || request !== controlRequest) return;
      if (!value || !value.ok) {
        document.getElementById('controlNotice').textContent = (value && value.error) || '读取失败，可通过设置入口操作';
        return;
      }
      document.querySelectorAll('[data-radio]').forEach(function (button) {
        var kind = button.dataset.radio;
        var state = value.radios[kind] || {};
        radioState[kind] = state;
        if (radioBusy.has(kind)) return;
        button.disabled = !state.available;
        button.setAttribute('aria-pressed', String(!!state.on));
        var status = !state.available ? '设备不可用' : state.on ? '已开启' : '已关闭';
        if (kind === 'wifi' && state.on && value.network) status = value.network;
        document.getElementById(kind + 'State').textContent = status;
        button.title = status;
      });
      document.querySelectorAll('[data-toggle]').forEach(function (button) {
        var kind = button.dataset.toggle;
        var on = !!value[kind];
        switchState[kind] = on;
        if (switchBusy.has(kind)) return;
        button.disabled = false;
        button.setAttribute('aria-pressed', String(on));
        var status = document.getElementById(kind + 'State');
        if (status) status.textContent = on ? '已开启' : '已关闭';
        button.title = (button.querySelector('span').textContent || kind) + (on ? '：已开启' : '：已关闭');
      });
      var brightness = value.brightness || {};
      brightnessSlider.disabled = !brightness.available;
      if (document.activeElement !== brightnessSlider) {
        brightnessSlider.value = brightness.level || 0;
        brightnessValue.textContent = brightness.available ? brightness.level + '%' : '—';
      }
      document.getElementById('controlNotice').textContent = !brightness.available ? '此显示器不支持亮度调节，可打开显示设置。' : value.radioError ? '无线状态读取失败，可通过设置入口操作。' : '';
    }).catch(function () {
      if (volumeOpen && request === controlRequest) document.getElementById('controlNotice').textContent = '系统状态读取失败，请重试。';
    }).finally(function () {
      if (volumeOpen && request === controlRequest) controlRefreshTimer = setTimeout(function () { refreshVolume(); refreshControl(); }, 5000);
    });
    Promise.resolve(api.battery()).then(function (value) {
      if (volumeOpen && value && value.ok) document.getElementById('controlBattery').textContent = value.present ? value.percent + '% · ' + (value.charging ? '正在充电' : value.ac ? '已接通电源' : '电池供电') : '电源设置 ↗';
    }).catch(function () {});
  }

  function syncWindowList(list) {
    if (!popoverOpen || !previewItem || !Array.isArray(list)) return;
    var handles = new Set(list.map(function (win) { return String(win.h); }));
    popover.querySelectorAll('.dock-win').forEach(function (row) {
      if (!handles.has(row.dataset.hwnd)) { closingWindows.delete(row.dataset.hwnd); row.remove(); }
    });
    popover.querySelector('.dock-popover-head').textContent = previewItem.name + ' · ' + list.length + ' 个窗口';
    list.forEach(function (win) {
      var id = String(win.h);
      var row = Array.from(popover.querySelectorAll('.dock-win')).find(function (node) { return node.dataset.hwnd === id; });
      if (!row) {
        row = document.createElement('div');
        row.className = 'dock-win';
        row.dataset.hwnd = id;
        row.tabIndex = 0;
        row.setAttribute('role', 'menuitem');
        var title = document.createElement('span');
        title.className = 'dock-win-title';
        var state = document.createElement('span');
        state.className = 'dock-win-min';
        var close = document.createElement('button');
        close.type = 'button';
        close.className = 'dock-win-close';
        close.textContent = '×';
        var keepMessenger = /(?:^|[\\/])(?:weixin|wechat|wechatappex)\.exe$/i.test(String(win.exe || ''));
        close.title = keepMessenger ? '最小化微信窗口，微信进程继续运行' : '关闭这个窗口';
        close.setAttribute('aria-label', (keepMessenger ? '最小化 ' : '关闭 ') + win.t);
        close.addEventListener('mousedown', function (event) { event.preventDefault(); event.stopPropagation(); });
        close.addEventListener('click', function (event) {
          event.stopPropagation();
          if (closingWindows.has(id)) return;
          clearTimeout(popHideTimer);
          closingWindows.set(id, Date.now());
          delete row.dataset.closeNotice;
          close.disabled = true;
          state.textContent = keepMessenger ? '正在最小化…' : '正在关闭…';
          row.setAttribute('aria-busy', 'true');
          var reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
          Promise.resolve(api.closeWindow(win.h, reducedMotion)).then(function (result) {
            if (!result || !result.ok) {
              closingWindows.delete(id);
              close.disabled = false;
              state.textContent = win.m ? '最小化' : '';
              row.removeAttribute('aria-busy');
              notifyError(result);
            } else if (result.keptRunning) {
              closingWindows.delete(id);
              close.disabled = false;
              row.removeAttribute('aria-busy');
              state.textContent = '微信已最小化，仍在运行';
            }
            refreshWindowList();
          }).catch(function (error) {
            closingWindows.delete(id);
            close.disabled = false;
            state.textContent = '关闭失败';
            row.removeAttribute('aria-busy');
            notifyError({ ok: false, error: error.message });
          });
        });
        row.appendChild(title);
        row.appendChild(state);
        row.appendChild(close);
        row.addEventListener('click', function () {
          var handle = row.dataset.hwnd;
          Promise.resolve(api.focusWindow(handle)).then(function (result) {
            notifyError(result);
            hideWindowList();
          }).catch(function (error) {
            notifyError({ ok: false, error: error.message });
            hideWindowList();
          });
        });
        row.addEventListener('keydown', function (event) {
          if (event.target === row && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); row.click(); }
        });
        popover.appendChild(row);
      }
      row.querySelector('.dock-win-title').textContent = win.t;
      var keepMessenger = /(?:^|[\\/])(?:weixin|wechat|wechatappex)\.exe$/i.test(String(win.exe || ''));
      row.querySelector('.dock-win-close').title = keepMessenger ? '最小化微信窗口，微信进程继续运行' : '关闭这个窗口';
      row.querySelector('.dock-win-close').setAttribute('aria-label', (keepMessenger ? '最小化 ' : '关闭 ') + win.t);
      row.classList.toggle('is-current', !!win.a);
      row.classList.toggle('is-maximized', !!win.z);
      var pendingAt = closingWindows.get(id);
      if (pendingAt && Date.now() - pendingAt > 3000) {
        closingWindows.delete(id);
        row.querySelector('.dock-win-close').disabled = false;
        row.removeAttribute('aria-busy');
        row.dataset.closeNotice = '窗口仍打开，请检查应用提示';
        row.querySelector('.dock-win-min').textContent = row.dataset.closeNotice;
      } else if (pendingAt) {
        row.querySelector('.dock-win-close').disabled = true;
        row.setAttribute('aria-busy', 'true');
        row.querySelector('.dock-win-min').textContent = '正在关闭…';
      } else row.querySelector('.dock-win-min').textContent = row.dataset.closeNotice ||
        (win.m ? '最小化' : [win.a ? '当前窗口' : '', win.z ? '全屏' : ''].filter(Boolean).join(' · '));
      if (win.preview) {
        var preview = row.querySelector('.dock-preview');
        if (!preview) {
          preview = document.createElement('img');
          preview.className = 'dock-preview';
          preview.alt = '';
          row.insertBefore(preview, row.firstChild);
        }
        if (preview.getAttribute('src') !== win.preview) preview.src = win.preview;
      }
    });
    scheduleRegions();
    if (!list.length) hideWindowList();
  }

  function refreshWindowList() {
    clearTimeout(previewRefreshTimer);
    if (!popoverOpen || !previewItem) return;
    var itemPath = previewItem.path;
    var request = ++previewRequest;
    Promise.resolve(api.getWindows(itemPath, true, true)).then(function (list) {
      if (request !== previewRequest || !previewItem || previewItem.path !== itemPath) return;
      syncWindowList(list);
      if (popoverOpen) previewRefreshTimer = setTimeout(refreshWindowList, 500);
    }).catch(function () {
      if (request === previewRequest && popoverOpen) previewRefreshTimer = setTimeout(refreshWindowList, 1000);
    });
  }

  function openWindowList(btn, item, list) {
    if (!Array.isArray(list) || !list.length || volumeOpen || trayOpen || folderUI.isOpen() || dragging) return;
    clearTimeout(previewRefreshTimer);
    previewRequest += 1;
    previewItem = item;
    popover.innerHTML = '<div class="dock-popover-head"></div>';
    var rect = btn.getBoundingClientRect();
    var width = Math.min(338, window.innerWidth - 16);
    var left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    // #dock's transform makes it the fixed-position containing block.
    // Convert viewport coordinates to that block, including its border.
    popover.style.left = (left - dock.getBoundingClientRect().left - dock.clientLeft) + 'px';
    popover.style.width = width + 'px';
    popover.style.boxSizing = 'border-box';
    // 先撑高窗口再显示列表，避免第一帧被收起态高度裁掉。
    setPopoverOpen(true, false);
    popover.classList.add('open');
    popoverOpen = true;
    syncWindowList(list);
    previewRefreshTimer = setTimeout(refreshWindowList, 500);
    scheduleRegions();
  }

  function showWindowListFor(btn, item, immediate, prefetched) {
    if (folderUI.isOpen()) return;
    if (!api || typeof api.getWindows !== 'function' || !popover) return;
    clearTimeout(popTimer);
    clearTimeout(popHideTimer);
    if (immediate && prefetched && prefetched.length > 1) {
      // 点击时主进程已经查过窗口，直接渲染，省掉一次 2 秒的探测
      openWindowList(btn, item, prefetched);
      return;
    }
    var token = ++hoverToken;
    popTimer = setTimeout(function () {
      Promise.resolve(api.getWindows(item.path, true, !!immediate)).then(function (list) {
        if (token !== hoverToken || !btn.isConnected || (!immediate && hoveredItem !== item)) return;
        if (immediate && (!Array.isArray(list) || list.length < 2)) {
          hideWindowList();
          if (list && list.length === 1) Promise.resolve(api.focusWindow(list[0].h)).then(notifyError);
          else Promise.resolve(api.open(item.path, false, matchMedia('(prefers-reduced-motion: reduce)').matches)).then(notifyError);
          return;
        }
        openWindowList(btn, item, list);
      }).catch(function () {});
    }, immediate ? 0 : 260);
  }

  function resetNode(node) {
    if (!node.__s || node.__s === 1) return;
    node.__s = 1;
    node.style.setProperty('--dock-scale', '1');
    node.style.setProperty('--dock-lift', '0px');
    node.style.zIndex = '';
  }

  function resetAll() {
    var nodes = dock.querySelectorAll('.dock-item');
    for (var i = 0; i < nodes.length; i += 1) resetNode(nodes[i]);
  }

  function applyMagnify() {
    rafId = 0;
    if (!pointer || !dockSettings.dockMagnify) return;
    // 纯算术：几何只在缓存失效时量一次，之后每帧只读数字，不再触发强制同步布局。
    var list = ensureGeometry().items;
    var RADIUS = 150;
    var MAX = 0.36;
    var LIFT = 12;
    var px = pointer.x;
    var py = pointer.y;
    for (var i = 0; i < list.length; i += 1) {
      var entry = list[i];
      var node = entry.node;
      // Use untransformed layout coordinates; transformed bounds fed back into
      // magnification made icons oscillate and drift upward.
      var dx = entry.x - px;
      var dy = entry.y - py;
      var dist = Math.sqrt(dx * dx + dy * dy);
      var scale = 1;
      var lift = 0;
      if (dist < RADIUS) {
        var f = 1 - dist / RADIUS;
        f = f * f;
        scale = 1 + MAX * f;
        lift = LIFT * f;
      }
      if (Math.abs(scale - (node.__s || 1)) > 0.004) {
        node.__s = scale;
        node.style.setProperty('--dock-scale', scale.toFixed(3));
        node.style.setProperty('--dock-lift', lift.toFixed(1) + 'px');
        node.style.zIndex = scale > 1.02 ? '3' : '';
      }
    }
  }

  // 性能测量钩子（tools/dock-frames.mjs 使用）：在真实渲染进程里给 applyMagnify
  // 计时，指针位置与鼠标悬停时一致（带轻微抖动，保证每帧都有真实的样式写入）。
  // 测量结束会还原指针与所有条目样式，不参与正常渲染路径。
  window.__dockPerf = {
    version: 1,
    benchMagnify: function (times) {
      times = Math.max(1, Math.floor(Number(times) || 0));
      var nodes = dock.querySelectorAll('.dock-item');
      if (!nodes.length) return { count: 0, times: 0, avgMs: 0, totalMs: 0 };
      if (typeof invalidateGeometry === 'function') invalidateGeometry();
      var base = itemsEl.getBoundingClientRect();
      var mid = nodes[Math.floor(nodes.length / 2)];
      var cx = base.left + mid.offsetLeft - itemsEl.scrollLeft + mid.offsetWidth / 2;
      var cy = base.top + mid.offsetTop + mid.offsetHeight / 2;
      var saved = pointer;
      var i = 0;
      var t0 = performance.now();
      for (i = 0; i < times; i += 1) {
        pointer = { x: cx + ((i % 5) - 2) * 4, y: cy + ((i % 3) - 1) * 2 };
        applyMagnify();
      }
      var total = performance.now() - t0;
      pointer = saved;
      resetAll();
      if (typeof invalidateGeometry === 'function') invalidateGeometry();
      return { count: nodes.length, times: times, avgMs: total / times, totalMs: total };
    },
    // 键盘模式的冒烟探针：真实走一遍 setKeyboardMode → markKbd → kbdMagnify，
    // 返回选中态与放大值后立即退出，不留下状态。
    kbdProbe: function () {
      setKeyboardMode(true);
      var selected = itemsEl.querySelector('.dock-item.kbd-sel');
      var result = {
        mode: keyboardMode,
        count: itemsEl.querySelectorAll('.dock-item').length,
        selected: !!selected,
        scale: selected ? selected.style.getPropertyValue('--dock-scale') : ''
      };
      setKeyboardMode(false);
      return result;
    },
    // IPC/render 计数：测量窗口内重置，再读回。
    counters: function () {
      return {
        renderCalls: perfCounters.renderCalls,
        createdNodes: perfCounters.createdNodes,
        iconSrcWrites: perfCounters.iconSrcWrites,
        renderedItems: perfCounters.renderedItems,
        regionsSent: perfCounters.regionsSent
      };
    },
    resetCounters: function () {
      perfCounters.renderCalls = 0;
      perfCounters.createdNodes = 0;
      perfCounters.iconSrcWrites = 0;
      perfCounters.renderedItems = 0;
      perfCounters.regionsSent = 0;
      return true;
    },
    // render() 复用探针：分别模拟“状态变化/顺序重排/还原”，返回每次的创建节点与写图标次数。
    // 改前版本任何 key 变化都会 innerHTML='' 全量重建，改后应稳定为 0 创建 / 0 写 src。
    renderProbe: function () {
      var snapshot = function () {
        return {
          renderCalls: perfCounters.renderCalls,
          createdNodes: perfCounters.createdNodes,
          iconSrcWrites: perfCounters.iconSrcWrites,
          renderedItems: perfCounters.renderedItems
        };
      };
      var step = function (a, b) {
        return {
          renderCalls: b.renderCalls - a.renderCalls,
          createdNodes: b.createdNodes - a.createdNodes,
          iconSrcWrites: b.iconSrcWrites - a.iconSrcWrites,
          renderedItems: b.renderedItems - a.renderedItems
        };
      };
      var original = items;
      var base = snapshot();
      // 1) 同 key、状态变化（最常见的 items-changed：运行/激活/窗口数）
      items = original.map(function (item) {
        var copy = {};
        Object.keys(item).forEach(function (k) { copy[k] = item[k]; });
        copy.running = !copy.running;
        return copy;
      });
      render();
      var out = { stateToggle: step(base, snapshot()) };
      // 2) 顺序变化（拖拽重排，等价于一次真实的顺序更新）
      var toggled = items;
      items = toggled.slice().reverse();
      var beforeOrder = snapshot();
      render();
      out.reorder = step(beforeOrder, snapshot());
      // 3) 还原
      items = original;
      render();
      out.restore = step(beforeOrder, snapshot());
      out.itemCount = original.length;
      return out;
    }
  };

  function createDockItem(item) {
    perfCounters.createdNodes += 6; // button + icon + img + label + dot + count
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'dock-item';
    var icon = document.createElement('span');
    icon.className = 'dock-icon';
    var img = document.createElement('img');
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.addEventListener('error', function onErr() {
      img.removeEventListener('error', onErr);
      img.style.visibility = 'hidden';
    });
    icon.appendChild(img);
    var label = document.createElement('span');
    label.className = 'dock-label';
    var dot = document.createElement('span');
    dot.className = 'dock-dot';
    var count = document.createElement('span');
    count.className = 'dock-count';
    // 「来消息」提醒点：任务栏按钮上了「已请求注意」才会亮（主进程轮询任务栏 UIA 得到）。
    var alert = document.createElement('span');
    alert.className = 'dock-alert';
    btn.appendChild(icon);
    btn.appendChild(label);
    btn.appendChild(dot);
    btn.appendChild(count);
    btn.appendChild(alert);
    btn.__item = null;
    btn.__icon = null;
    // 按钮会被复用，处理函数一律从 btn.__item 取当前数据，不能闭包住旧 item。
    btn.addEventListener('click', function (event) {
      var item = btn.__item;
      if (!item || !api || typeof api.open !== 'function') return;
      if (folderUI.isOpen() && folderUI.pin() === item.path && !event.shiftKey) { hideWindowList(); return; }
      hideWindowList();
      var request = ++itemOpenRequest;
      reportIconTargets();
      Promise.resolve(api.open(item.path, event.shiftKey, matchMedia('(prefers-reduced-motion: reduce)').matches)).then(function (result) {
        if (request !== itemOpenRequest || !btn.isConnected || document.body.classList.contains('hidden')) return;
        if (result && result.chooseFolder) folderUI.open(btn, item, result.directory);
        else if (result && result.chooseWindow) showWindowListFor(btn, item, true, result.windows);
        else { hideWindowList(); notifyError(result); }
      }).catch(function (error) { if (request === itemOpenRequest) { hideWindowList(); notifyError({ error: error.message }); } });
    });
    btn.addEventListener('auxclick', function (event) {
      var item = btn.__item;
      if (event.button === 1 && item && api && typeof api.open === 'function') {
        event.preventDefault();
        Promise.resolve(api.open(item.path, true)).then(notifyError);
      }
    });
    btn.addEventListener('contextmenu', function (event) {
      event.preventDefault();
      event.stopPropagation();
      hideWindowList();
      if (api && btn.__item) api.itemMenu(btn.__item.path);
    });
    btn.addEventListener('dragstart', function (event) {
      var item = btn.__item;
      if (!item) return;
      draggedPath = item.path;
      event.dataTransfer.setData('text/plain', item.path);
      event.dataTransfer.effectAllowed = 'move';
      hideWindowList();
      setDragging(true);
    });
    btn.addEventListener('dragend', finishDrag);
    btn.addEventListener('mouseenter', function () {
      var item = btn.__item;
      if (!item) return;
      hoveredItem = item;
      showWindowListFor(btn, item);
    });
    btn.addEventListener('mouseleave', function () {
      var item = btn.__item;
      if (hoveredItem === item) hoveredItem = null;
      hoverToken += 1;
      clearTimeout(popTimer);
      popTimer = null;
      // 弹层已打开时，鼠标从图标移向弹层要经过空白区，这里不能关。
      // 关闭交给“移出 Dock 全部区域 / Escape / 点别处”判断。
      if (popoverOpen || folderUI.isOpen()) return;
      clearTimeout(popHideTimer);
      popHideTimer = setTimeout(hideWindowList, 220);
    });
    return btn;
  }

  function updateDockItem(btn, item) {
    perfCounters.renderedItems += 1;
    btn.__item = item;
    if (btn.dataset.path !== item.path) btn.dataset.path = item.path;
    btn.classList.toggle('is-pinned', !!item.pinned);
    btn.classList.toggle('is-running', !!item.running);
    btn.classList.toggle('is-active', !!item.active);
    var title = item.name || '应用';
    if (btn.title !== title) {
      btn.title = title;
      btn.setAttribute('aria-label', title);
    }
    // 图标是 base64 data URI，内容没变就绝不重新赋值（避免重复解码 + 重绘）。
    var img = btn.querySelector('.dock-icon img');
    if (img) {
      if (item.icon) {
        if (btn.__icon !== item.icon) {
          btn.__icon = item.icon;
          perfCounters.iconSrcWrites += 1;
          img.src = item.icon;
          img.style.visibility = '';
        }
      } else if (btn.__icon !== '') {
        btn.__icon = '';
        img.removeAttribute('src');
        img.style.visibility = 'hidden';
      }
    }
    var label = btn.querySelector('.dock-label');
    if (label && label.textContent !== title) label.textContent = title;
    var count = btn.querySelector('.dock-count');
    var countText = item.windows && item.windows.length > 1 ? String(item.windows.length) : '';
    if (count && count.textContent !== countText) count.textContent = countText;
    // Running apps can be dragged into the pinned section as well.
    if (!btn.draggable) btn.draggable = true;
    if (btn.classList.contains('has-alert') !== alertPaths.has(item.path)) btn.classList.toggle('has-alert', alertPaths.has(item.path));
  }

  // 便宜的变更键：顺序/path + 图标长度与尾部 + 固定/运行/激活态 + 窗口数 + 名字。
  // 不用 JSON.stringify 整个 base64 图标，避免每次 items-changed 都拼几百 KB 字符串。
  function dockItemsKey() {
    return items.map(function (item) {
      var iconKey = item.icon ? item.icon.length + ':' + item.icon.slice(-24) : '';
      return [item.path, iconKey, item.pinned ? 1 : 0, item.running ? 1 : 0, item.active ? 1 : 0, item.windows ? item.windows.length : 0, item.name].join('\u0001');
    }).join('\u0002');
  }

  function render() {
    perfCounters.renderCalls += 1;
    var key = dockItemsKey();
    var dockNodes = itemsEl.querySelectorAll('.dock-item');
    if (key === renderKey) {
      if (dockNodes.length === items.length) {
        items.forEach(function (item, index) { updateDockItem(dockNodes[index], item); });
        return;
      }
      if (!items.length && dockNodes.length === 0) return;
    }
    renderKey = key;
    if (popoverOpen && (!previewItem || !items.some(function (item) { return item.path === previewItem.path; }))) hideWindowList();
    if (!items.length) {
      itemsEl.textContent = '';
      var empty = document.createElement('div');
      empty.className = 'dock-empty';
      empty.textContent = '右键应用固定到 Dock';
      itemsEl.appendChild(empty);
      invalidateGeometry();
      resetAll();
      scheduleRegions();
      return;
    }
    var emptyNode = itemsEl.querySelector('.dock-empty');
    if (emptyNode) emptyNode.remove();
    // keyed diff：按 path 复用按钮；顺序没变时一个节点都不动。
    var existing = new Map();
    var i;
    for (i = 0; i < dockNodes.length; i += 1) existing.set(dockNodes[i].dataset.path, dockNodes[i]);
    var nodes = [];
    items.forEach(function (item) {
      var node = existing.get(item.path);
      if (node) existing.delete(item.path);
      else node = createDockItem(item);
      updateDockItem(node, item);
      nodes.push(node);
    });
    existing.forEach(function (node) { node.remove(); });
    var orderChanged = dockNodes.length !== nodes.length;
    if (!orderChanged) {
      for (i = 0; i < nodes.length; i += 1) {
        if (dockNodes[i] !== nodes[i]) { orderChanged = true; break; }
      }
    }
    if (orderChanged) {
      for (i = 0; i < nodes.length; i += 1) itemsEl.appendChild(nodes[i]);
    }
    // 图标换位/尺寸变化后几何缓存必须重建。
    invalidateGeometry();
    resetAll();
    // 条目刷新会重建/复用 DOM，键盘模式下把选中态补回来。
    if (keyboardMode) markKbd(kbdIndex);
    scheduleRegions();
  }

  function updateClock() {
    if (!clockEl) return;
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0');
    var mm = String(now.getMinutes()).padStart(2, '0');
    var date = (now.getMonth() + 1) + '/' + now.getDate();
    clockEl.innerHTML = '<b>' + hh + ':' + mm + '</b><span>' + date + '</span>';
  }

  function setVisible(visible) {
    document.body.classList.toggle('hidden', !visible);
    if (!visible) {
      finishDrag();
      interactive = false;
      pointer = null;
      resetAll();
      hideWindowList();
      if (keyboardMode) setKeyboardMode(false);
    }
    scheduleRegions();
  }

  if (popover) {
    popover.addEventListener('mouseenter', function () { clearTimeout(popHideTimer); });
    popover.addEventListener('mouseleave', function () {
      clearTimeout(popHideTimer);
      popHideTimer = setTimeout(hideWindowList, 320);
    });
  }
  // 弹层打开后，只有“鼠标离开 Dock 条和弹层”才自动关闭，避免从图标移到弹层途中被关掉。
  // 用坐标判断而不是 event.target：原生托盘弹层抢焦点时，页面收到的 mousemove
  // 目标可能是 document，按 target 判断会把面板误关。
  document.addEventListener('mousemove', function (event) {
    if (!popoverOpen || trayBusy) return;
    var x = event.clientX;
    var y = event.clientY;
    // 直接用 reportRegions 缓存下来的矩形做命中判断；只有缓存为空（面板刚开、还没合帧）才补量一次。
    if (!hitRects.length) reportRegions();
    var inside = hitRects.some(function (r) {
      return r.width > 0 && r.height > 0 && x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height;
    });
    if (inside) { clearTimeout(popHideTimer); return; }
    clearTimeout(popHideTimer);
    popHideTimer = setTimeout(hideWindowList, 420);
  }, { passive: true });
  if (volumePanel) {
    volumePanel.addEventListener('mouseenter', function () { clearTimeout(popHideTimer); });
  }
  if (trayPanel) {
    trayPanel.addEventListener('mouseenter', function () { clearTimeout(popHideTimer); });
  }

  function refreshBattery() {
    if (!api || typeof api.battery !== 'function' || !batteryEl) return;
    Promise.resolve(api.battery()).then(function (b) {
      if (!b || !b.ok || !b.present || b.percent < 0) {
        batteryEl.style.display = 'none';
        return;
      }
      var p = Math.max(0, Math.min(100, Number(b.percent) || 0));
      var color = p <= 20 ? '#c94f5f' : (b.charging ? '#3f9d6a' : '#24406b');
      var fill = Math.max(2, Math.round(15 * p / 100));
      batteryEl.style.display = 'flex';
      batteryEl.innerHTML = '<svg width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">' +
        '<rect x="0.5" y="0.5" width="18" height="11" rx="2.6" fill="none" stroke="#24406b" stroke-width="1.4"/>' +
        '<rect x="2" y="2" width="' + fill + '" height="8" rx="1.6" fill="' + color + '"/>' +
        '<rect x="19.2" y="3.6" width="2.2" height="4.8" rx="1" fill="#24406b"/></svg>' +
        '<span>' + p + '%' + (b.charging ? ' ⚡' : '') + '</span>';
      batteryEl.title = '电池 ' + p + '%' + (b.ac ? '（已接通电源）' : '') + (b.charging ? ' · 充电中' : '');
    }).catch(function () {});
  }

  function bindSystemButtons() {
    document.querySelectorAll('.dock-sys [data-action]').forEach(function (button) {
      button.addEventListener('click', function () { hideWindowList(); if (api) api.systemAction(button.dataset.action).then(notifyError); });
    });
    var panelButton = document.getElementById('btnPanel');
    if (panelButton) panelButton.addEventListener('click', function () { if (api) api.openPanel(); });
    var start = document.getElementById('btnStart');
    var files = document.getElementById('btnFiles');
    var menu = document.getElementById('btnMenu');
    var tray = document.getElementById('btnTray');
    var sys = document.getElementById('btnSys');
    var volume = document.getElementById('btnVolume');
    if (start) start.addEventListener('click', function () { if (api) api.startMenu(); });
    if (files) files.addEventListener('click', function () {
      hideWindowList();
      if (api) Promise.resolve(api.fileManager()).then(notifyError).catch(function (error) { notifyError({ ok: false, error: error.message }); });
    });
    if (menu) menu.addEventListener('click', function () { if (api) api.contextMenu(); });
    if (volume) {
      volume.addEventListener('click', function () { openVolumePanel(); });
    }
    if (volMute) {
      volMute.addEventListener('click', function () {
        if (!api || typeof api.volumeMute !== 'function') return;
        Promise.resolve(api.volumeMute()).then(function (v) {
          if (volMute && v && v.ok) setVolumeIcon(v.muted);
          notifyError(v);
          refreshVolume();
        }).catch(function () {});
      });
    }
    if (volSlider) {
      volSlider.addEventListener('input', function () {
        var level = Number(volSlider.value) || 0;
        if (volValue) volValue.textContent = level + '%';
        clearTimeout(volSendTimer);
        volSendTimer = setTimeout(function () {
          if (api && typeof api.volumeSet === 'function') api.volumeSet(level);
        }, 60);
      });
    }
    if (sys) {
      sys.setAttribute('aria-expanded', 'false');
      sys.setAttribute('aria-controls', 'volumePanel');
      sys.addEventListener('click', openVolumePanel);
    }
    document.getElementById('closeControl').addEventListener('click', hideWindowList);
    volumePanel.querySelectorAll('[data-action]').forEach(function (button) {
      button.addEventListener('click', function () {
        var action = button.dataset.action;
        var call = action === 'display-switch' ? api.displaySwitch()
          : action === 'screen-clip' ? api.screenClip()
            : null;
        if (!call) return;
        hideWindowList();
        Promise.resolve(call).then(notifyError).catch(function (error) { notifyError({ ok: false, error: error.message }); });
      });
    });
    volumePanel.querySelectorAll('[data-media]').forEach(function (button) {
      button.addEventListener('click', function () {
        var call = api.media(button.dataset.media);
        Promise.resolve(call).then(notifyError).catch(function (error) { notifyError({ ok: false, error: error.message }); });
      });
    });
    var lockPc = document.getElementById('lockPc');
    if (lockPc) {
      lockPc.addEventListener('click', function () {
        hideWindowList();
        Promise.resolve(api.lockPc()).then(notifyError).catch(function (error) { notifyError({ ok: false, error: error.message }); });
      });
    }
    volumePanel.querySelectorAll('[data-setting]').forEach(function (button) {
      button.addEventListener('click', function () {
        hideWindowList();
        Promise.resolve(api.quickOpen(button.dataset.setting)).then(notifyError).catch(function (error) { notifyError({ok:false,error:error.message}); });
      });
    });
    volumePanel.querySelectorAll('[data-radio]').forEach(function (button) {
      button.addEventListener('click', function () {
        var kind = button.dataset.radio;
        if (radioBusy.has(kind)) return;
        radioBusy.add(kind);
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        document.getElementById(kind + 'State').textContent = '正在切换…';
        Promise.resolve(api.quickSet(kind, radioState[kind] && radioState[kind].on ? 0 : 1)).then(notifyError).catch(function (error) {
          notifyError({ok:false,error:error.message});
        }).finally(function () {
          radioBusy.delete(kind);
          button.removeAttribute('aria-busy');
          if (volumeOpen) refreshControl();
        });
      });
    });
    volumePanel.querySelectorAll('[data-toggle]').forEach(function (button) {
      button.addEventListener('click', function () {
        var kind = button.dataset.toggle;
        if (switchBusy.has(kind)) return;
        switchBusy.add(kind);
        button.disabled = true;
        button.setAttribute('aria-busy', 'true');
        var status = document.getElementById(kind + 'State');
        if (status) status.textContent = '正在切换…';
        Promise.resolve(api.quickSet(kind, switchState[kind] ? 0 : 1)).then(notifyError).catch(function (error) {
          notifyError({ ok: false, error: error.message });
        }).finally(function () {
          switchBusy.delete(kind);
          button.removeAttribute('aria-busy');
          if (volumeOpen) refreshControl();
        });
      });
    });
    var volumeMixer = document.getElementById('volumeMixer');
    if (volumeMixer) {
      volumeMixer.addEventListener('click', function () {
        hideWindowList();
        Promise.resolve(api.volumeMixer()).then(notifyError).catch(function (error) { notifyError({ ok: false, error: error.message }); });
      });
    }
    brightnessSlider.addEventListener('input', function () {
      var level = Number(brightnessSlider.value);
      brightnessValue.textContent = level + '%';
      clearTimeout(brightnessTimer);
      brightnessTimer = setTimeout(function () {
        Promise.resolve(api.quickSet('brightness', level)).then(notifyError).catch(function (error) { notifyError({ok:false,error:error.message}); });
      }, 180);
    });
    if (tray) {
      tray.addEventListener('click', function () {
        hideWindowList();
        // native 模式：直接把系统自己的托盘弹层叫出来（右键菜单、设置入口都在，功能最全）。
        // 主进程要做到这一点得把真任务栏临时请回来（细节见 docs/tray-api-v2.md），
        // 失败（比如系统改版）就退回自绘面板，不让用户点了没反应。
        if (dockSettings && dockSettings.trayPanel === 'native') {
          openNativeTray();
          return;
        }
        openTrayPanel();
      });
    }
    var trayRefresh = document.getElementById('trayRefresh');
    if (trayRefresh) trayRefresh.addEventListener('click', refreshTrayPanel);
    var trayNative = document.getElementById('trayNative');
    if (trayNative) trayNative.addEventListener('click', function () {
      hideWindowList();
      openNativeTray(true);
    });
    var closeTray = document.getElementById('closeTray');
    if (closeTray) closeTray.addEventListener('click', hideWindowList);
    if (clockEl) {
      clockEl.addEventListener('click', function () {
        if (api) api.systemAction('notifications').then(notifyError);
      });
      clockEl.addEventListener('contextmenu', function (event) { event.preventDefault(); event.stopPropagation(); if (api) api.clockMenu(); });
    }
  }

  function load() {
    bindSystemButtons();
    updateClock();
    setInterval(updateClock, 15000);
    refreshBattery();
    setInterval(refreshBattery, 60000);
    if (!api) return;
    api.getSettings().then(applySettings);
    api.onSettings(applySettings);
    if (typeof api.onOpenVolume === 'function') {
      api.onOpenVolume(function () { openVolumePanel(); });
    }
    Promise.resolve(api.getItems()).then(function (list) {
      items = Array.isArray(list) ? list : [];
      render();
    }).catch(function () {});
    if (typeof api.onItems === 'function') {
      api.onItems(function (list) {
        items = Array.isArray(list) ? list : [];
        render();
      });
    }
    if (typeof api.onVisibility === 'function') {
      api.onVisibility(function (visible) { setVisible(!!visible); });
    }
    // 有应用在“请求注意”（QQ/微信来消息时任务栏图标闪烁的那个状态）：图标挂红点。
    // 主进程只推变化的集合，这里照样整批替换，避免落单的红点留在界面上。
    if (typeof api.onAttention === 'function') {
      api.onAttention(function (paths) {
        alertPaths = new Set(Array.isArray(paths) ? paths : []);
        render();
      });
    }
    if (typeof api.onClosePopover === 'function') {
      api.onClosePopover(function () { hideWindowList(); });
    }
    // 后台刷新回来的托盘清单：面板开着就原位更新（比如刚启动的应用补进来），
    // 关着就只更新缓存，下次打开直接是最新的一份。
    if (typeof api.onTrayUpdated === 'function') {
      api.onTrayUpdated(function (payload) {
        var list = payload && Array.isArray(payload.items) ? payload.items : payload;
        if (!Array.isArray(list) || !list.length) return;
        trayCache = list.map(normalizeTrayItem).filter(Boolean);
        if (!trayOpen) return;
        renderTrayItems(trayCache);
        setPopoverOpen(true, true);
        scheduleRegions();
      });
    }
    if (typeof api.onKeyboardMode === 'function') {
      api.onKeyboardMode(function (on) { setKeyboardMode(!!on); });
    }
  }

  dock.addEventListener('mousemove', function (event) {
    pointer = { x: event.clientX, y: event.clientY };
    if (!rafId) rafId = requestAnimationFrame(applyMagnify);
  }, { passive: true });

  dock.addEventListener('mouseleave', function () {
    pointer = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    resetAll();
    if (popoverOpen) { clearTimeout(popHideTimer); popHideTimer = setTimeout(hideWindowList, 300); }
  });

  dock.addEventListener('contextmenu', function (event) {
    event.preventDefault();
    if (api && typeof api.contextMenu === 'function') api.contextMenu();
  });

  window.addEventListener('mousemove', function (event) {
    var target = event.target;
    var next = !document.body.classList.contains('hidden') && !!(target && target.closest && target.closest('#dock'));
    if (next !== interactive) { interactive = next; if (api) api.setInteractive(next); }
  }, { passive: true });
  // 弹层不随窗口丢焦关闭：点图标激活应用时焦点本来就会离开 Dock。
  // 关闭交给“点 Dock 外 / Escape / 再次点图标”这些明确动作。
  window.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !event.defaultPrevented) hideWindowList(); });
  window.addEventListener('resize', function () {
    invalidateGeometry();
    scheduleRegions();
  });
  dock.addEventListener('transitionend', function (event) {
    // 只关心 Dock 自身的开合动画；17 个条目的放大动画也会冒泡到这里，没必要跟着重报区域。
    if (event.target !== dock) return;
    scheduleRegions();
  });
  // Dock 或条目容器尺寸变化（图标尺寸/条目增减/窗口宽度）时缓存作废；
  // 真实布局变化才重建，而不是每次事件都同步量一遍。
  var dockResizeObserver = new ResizeObserver(function () {
    invalidateGeometry();
    if (folderUI.isOpen()) folderUI.layout();
    scheduleRegions();
  });
  dockResizeObserver.observe(dock);
  if (itemsEl) {
    dockResizeObserver.observe(itemsEl);
    itemsEl.addEventListener('scroll', function () { invalidateGeometry(); }, { passive: true });
    itemsEl.addEventListener('wheel', function (event) {
      if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || itemsEl.scrollWidth <= itemsEl.clientWidth) return;
      event.preventDefault();
      var delta = event.deltaY * (event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? itemsEl.clientWidth : 1);
      itemsEl.scrollLeft += delta;
      invalidateGeometry();
    }, { passive: false });
  }

  function setDragging(on) {
    if (dragging === on) return;
    dragging = on;
    if (api && api.setDragging) api.setDragging(on);
  }

  function finishDrag() {
    draggedPath = '';
    setDragging(false);
    dock.classList.remove('is-dropping');
    if (dropTarget) dropTarget.classList.remove('is-drop-target');
    dropTarget = null;
  }

  function acceptsDrop(event) {
    return !!draggedPath || Array.from(event.dataTransfer.types || []).indexOf('Files') >= 0;
  }

  dock.addEventListener('dragover', function (event) {
    if (!acceptsDrop(event)) return;
    event.preventDefault();
    setDragging(true);
    event.dataTransfer.dropEffect = draggedPath ? 'move' : 'copy';
    dock.classList.add('is-dropping');
    var target = event.target.closest('.dock-item.is-pinned');
    if (target !== dropTarget) {
      if (dropTarget) dropTarget.classList.remove('is-drop-target');
      dropTarget = target;
      if (dropTarget) dropTarget.classList.add('is-drop-target');
    }
    // Keep the ends of a long Dock reachable during a drag.
    var rect = itemsEl.getBoundingClientRect();
    if (event.clientX < rect.left + 30) itemsEl.scrollLeft -= 20;
    else if (event.clientX > rect.right - 30) itemsEl.scrollLeft += 20;
  });
  dock.addEventListener('dragleave', function (event) {
    if (event.relatedTarget && dock.contains(event.relatedTarget)) return;
    var source = draggedPath;
    finishDrag();
    // An internal drag may leave the bar and then return before dragend.
    draggedPath = source;
  });
  dock.addEventListener('drop', function (event) {
    if (!acceptsDrop(event)) return;
    event.preventDefault();
    event.stopPropagation();
    var before = dropTarget && dropTarget.dataset.path;
    if (draggedPath && before === draggedPath) { finishDrag(); return; }
    var paths = draggedPath ? [draggedPath] : Array.from(event.dataTransfer.files).map(function (file) {
      try { return api.pathForFile(file); } catch (_) { return ''; }
    }).filter(Boolean);
    finishDrag();
    if (!paths.length || !api || !api.pinPaths) return;
    Promise.resolve(api.pinPaths(paths, before)).then(notifyError).catch(function (error) {
      notifyError({ ok: false, error: error.message });
    });
  });
  window.addEventListener('dragend', finishDrag);

  // ------------------------------------------------ 键盘模式
  var keyboardMode = false;
  var kbdIndex = 0;

  function dockButtonList() {
    return itemsEl ? Array.prototype.slice.call(itemsEl.querySelectorAll('.dock-item')) : [];
  }

  // 键盘选中时把“虚拟鼠标”放到图标中心，复用鼠标悬停的放大场（含邻位过渡），
  // 而不是直接把某个图标放大 —— 这样移动选中项是平滑滑过去的。
  function kbdMagnify() {
    var btns = dockButtonList();
    var el = btns[kbdIndex];
    if (!el) return;
    if (!dockSettings.dockMagnify) {
      el.__s = 1.32;
      el.style.setProperty('--dock-scale', '1.32');
      el.style.setProperty('--dock-lift', '12px');
      el.style.zIndex = '3';
      return;
    }
    // 滚动/换位后缓存可能已过期，这里重建一次（每次按键一次读取，不在逐帧路径上）。
    invalidateGeometry();
    var entry = ensureGeometry().items[kbdIndex];
    if (!entry) return;
    pointer = { x: entry.x, y: entry.y };
    applyMagnify();
  }

  function markKbd(index) {
    var btns = dockButtonList();
    if (!btns.length) return;
    if (index < 0) index = btns.length - 1;
    if (index >= btns.length) index = 0;
    kbdIndex = index;
    btns.forEach(function (btn, i) {
      var on = i === kbdIndex;
      btn.classList.toggle('kbd-sel', on);
      if (!on && btn.__kbdSel) resetNode(btn);
      btn.__kbdSel = on;
    });
    try { btns[kbdIndex].scrollIntoView({ block: 'nearest', inline: 'center' }); } catch (_) { /* ignore */ }
    // scrollIntoView 会同步改变 scrollLeft/滚动位置，缓存里的 x 已不成立。
    invalidateGeometry();
    kbdMagnify();
  }

  function setKeyboardMode(on) {
    keyboardMode = !!on;
    document.body.classList.toggle('kbd-mode', keyboardMode);
    var hint = document.getElementById('kbdHint');
    if (hint) hint.hidden = !keyboardMode;
    if (keyboardMode) {
      markKbd(kbdIndex);
    } else {
      dockButtonList().forEach(function (btn) {
        btn.classList.remove('kbd-sel');
        if (btn.__kbdSel) { btn.__kbdSel = false; resetNode(btn); }
      });
    }
  }

  function leaveKeyboard() {
    if (!keyboardMode) return;
    setKeyboardMode(false);
    if (api && typeof api.keyboardExit === 'function') api.keyboardExit();
  }

  function windowRowList() {
    return popover ? Array.prototype.slice.call(popover.querySelectorAll('.dock-win')) : [];
  }

  document.addEventListener('keydown', function (event) {
    if (!keyboardMode || event.defaultPrevented || folderUI.isOpen()) return;
    var key = event.key;
    if (key === 'Escape') {
      event.preventDefault();
      if (popoverOpen || volumeOpen || trayOpen) hideWindowList();
      else leaveKeyboard();
      return;
    }
    if (key === 'ArrowRight' || key === 'ArrowDown') { event.preventDefault(); markKbd(kbdIndex + 1); return; }
    if (key === 'ArrowLeft') { event.preventDefault(); markKbd(kbdIndex - 1); return; }
    if (key === 'Home') { event.preventDefault(); markKbd(0); return; }
    if (key === 'End') { event.preventDefault(); markKbd(dockButtonList().length - 1); return; }
    if (key === 'ArrowUp') {
      event.preventDefault();
      var btns = dockButtonList();
      var picked = items[kbdIndex];
      if (btns[kbdIndex] && picked) showWindowListFor(btns[kbdIndex], picked, true);
      return;
    }
    if (key === 'Enter') {
      event.preventDefault();
      var rows = windowRowList();
      if (popoverOpen && rows.length) { rows[0].click(); return; }
      var list = dockButtonList();
      if (list[kbdIndex]) list[kbdIndex].click();
      return;
    }
    if (popoverOpen && /^[1-9]$/.test(key)) {
      var target = windowRowList()[Number(key) - 1];
      if (target) { event.preventDefault(); target.click(); }
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
