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

  function reportRegions() {
    if (!api || !api.setRegions) return;
    // 隐藏态下 #dock 还带着下移的 transform，量出来的是错位矩形；
    // 主进程会拿它判断“光标是否在 Dock 上”，错位数据会让窗口一直点透。
    if (document.body.classList.contains('hidden')) {
      api.setRegions([]);
      return;
    }
    var nodes = [dock];
    if (popoverOpen) nodes.push(popover);
    if (volumeOpen) nodes.push(volumePanel);
    if (trayOpen) nodes.push(trayPanel);
    api.setRegions(nodes.filter(Boolean).map(function (node) {
      var r = node.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }));
  }

  function notifyError(result) {
    if (result && result.ok !== false) return;
    var status = document.getElementById('dockStatus');
    if (!status) return;
    status.textContent = (result && result.error) || '操作未完成，请重试';
    status.classList.add('open');
    clearTimeout(status.__timer);
    status.__timer = setTimeout(function () { status.classList.remove('open'); }, 3500);
  }

  function applySettings(value) {
    dockSettings = value || dockSettings;
    document.documentElement.style.setProperty('--icon-size', (dockSettings.dockIconSize || 48) + 'px');
    if (dockSettings.dockAccent) document.documentElement.style.setProperty('--dock-accent', dockSettings.dockAccent);
    if (dockSettings.dockTint != null) {
      document.documentElement.style.setProperty('--dock-tint', String(Math.max(0.2, Math.min(0.92, Number(dockSettings.dockTint) / 100))));
    }
    if (!dockSettings.dockMagnify) resetAll();
    requestAnimationFrame(reportRegions);
  }

  function hideWindowList() {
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
    var wasOpen = popoverOpen || volumeOpen || trayOpen;
    popoverOpen = false;
    volumeOpen = false;
    trayOpen = false;
    if (typeof api.setBusy === 'function') api.setBusy(false);
    if (popover) popover.classList.remove('open');
    if (volumePanel) volumePanel.classList.remove('open');
    if (trayPanel) trayPanel.classList.remove('open');
    document.getElementById('btnSys').setAttribute('aria-expanded', 'false');
    if (wasOpen && api && typeof api.setPopover === 'function') api.setPopover(false);
    requestAnimationFrame(reportRegions);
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

  function renderTrayItems(list) {
    if (!trayGrid) return;
    trayGrid.textContent = '';
    if (!Array.isArray(list) || !list.length) {
      var empty = document.createElement('span');
      empty.className = 'tray-hint';
      empty.textContent = '没有读到托盘图标，试试刷新或打开原生弹层。';
      trayGrid.appendChild(empty);
      return;
    }
    list.forEach(function (item, index) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tray-item';
      btn.title = item.name || item.label || '托盘图标';
      btn.setAttribute('aria-label', item.name || item.label || '托盘图标');
      var badge = document.createElement('span');
      badge.className = 'tray-badge';
      if (item.icon && item.icon.indexOf('data:image/') === 0) {
        badge.className = 'tray-badge has-icon';
        var img = document.createElement('img');
        img.className = 'tray-icon';
        img.src = item.icon;
        img.alt = '';
        img.draggable = false;
        badge.appendChild(img);
      } else {
        badge.style.background = 'linear-gradient(150deg, hsl(' + ((index * 47) % 360) + ',62%,66%), hsl(' + ((index * 47 + 28) % 360) + ',58%,48%))';
        badge.textContent = trayInitial(item.label);
      }
      var label = document.createElement('span');
      label.className = 'tray-label';
      label.textContent = item.label || item.name || '托盘';
      btn.appendChild(badge);
      btn.appendChild(label);
      btn.addEventListener('click', function () {
        if (!api || typeof api.trayClick !== 'function' || btn.getAttribute('aria-busy') === 'true') return;
        btn.setAttribute('aria-busy', 'true');
        Promise.resolve(api.trayClick(item.name, item.exe)).then(function (result) {
          if (result && result.ok) {
            hideWindowList();
            return;
          }
          btn.removeAttribute('aria-busy');
          notifyError(result || { ok: false, error: '这个托盘图标没能打开' });
        }).catch(function (error) {
          btn.removeAttribute('aria-busy');
          notifyError({ ok: false, error: error.message });
        });
      });
      trayGrid.appendChild(btn);
    });
  }

  function loadTrayList(force) {
    if (!api || typeof api.trayList !== 'function' || !trayGrid) return Promise.resolve(null);
    if (typeof api.setBusy === 'function') api.setBusy(true);
    trayGrid.textContent = '';
    var hint = document.createElement('span');
    hint.className = 'tray-hint';
    hint.textContent = '正在读取托盘图标…';
    trayGrid.appendChild(hint);
    return Promise.resolve(api.trayList(!!force)).then(function (result) {
      if (typeof api.setBusy === 'function') api.setBusy(false);
      if (!trayOpen) return result;
      if (!result || !result.ok) {
        trayGrid.textContent = '';
        var fail = document.createElement('span');
        fail.className = 'tray-fail';
        fail.textContent = '读取失败：' + ((result && result.error) || '托盘不可用');
        trayGrid.appendChild(fail);
        return result;
      }
      renderTrayItems(result.items);
      return result;
    }).catch(function (error) {
      if (typeof api.setBusy === 'function') api.setBusy(false);
      if (trayOpen) {
        trayGrid.textContent = '';
        var fail = document.createElement('span');
        fail.className = 'tray-fail';
        fail.textContent = '读取失败：' + error.message;
        trayGrid.appendChild(fail);
      }
      return { ok: false, error: error.message };
    });
  }

  // 先开面板（加载态）再取列表。正常读取来自缓存/注册表，不会唤起
  // Windows 原生托盘；只有用户明确点击“原生弹层”时才走系统弹层。
  function openTrayPanel() {
    if (!api || !trayPanel) return;
    if (trayOpen) { hideWindowList(); return; }
    hideWindowList();
    trayPanel.classList.add('open');
    trayOpen = true;
    requestAnimationFrame(reportRegions);
    loadTrayList().then(function (result) {
      if (!trayOpen) return;
      if (!result || !result.ok) return;
      if (typeof api.setPopover === 'function') api.setPopover(true, true);
      requestAnimationFrame(reportRegions);
    });
  }

  function refreshTrayPanel() {
    if (!trayOpen) { openTrayPanel(); return; }
    loadTrayList(true);
  }

  function openVolumePanel() {
    if (!api || !volumePanel) return;
    if (volumeOpen) { hideWindowList(); return; }
    hideWindowList();
    refreshVolume();
    volumePanel.classList.add('open');
    volumeOpen = true;
    document.getElementById('btnSys').setAttribute('aria-expanded', 'true');
    refreshControl();
    if (typeof api.setPopover === 'function') api.setPopover(true, true);
    requestAnimationFrame(reportRegions);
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
        close.title = '关闭这个窗口';
        close.setAttribute('aria-label', '关闭 ' + win.t);
        close.addEventListener('mousedown', function (event) { event.preventDefault(); event.stopPropagation(); });
        close.addEventListener('click', function (event) {
          event.stopPropagation();
          if (closingWindows.has(id)) return;
          clearTimeout(popHideTimer);
          closingWindows.set(id, Date.now());
          delete row.dataset.closeNotice;
          close.disabled = true;
          state.textContent = '正在关闭…';
          row.setAttribute('aria-busy', 'true');
          Promise.resolve(api.closeWindow(win.h)).then(function (result) {
            if (!result || !result.ok) {
              closingWindows.delete(id);
              close.disabled = false;
              state.textContent = win.m ? '最小化' : '';
              row.removeAttribute('aria-busy');
              notifyError(result);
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
      row.querySelector('.dock-win-close').setAttribute('aria-label', '关闭 ' + win.t);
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
      if (win.preview && !row.querySelector('.dock-preview')) {
        var preview = document.createElement('img');
        preview.className = 'dock-preview';
        preview.alt = '';
        preview.src = win.preview;
        row.insertBefore(preview, row.firstChild);
      }
    });
    requestAnimationFrame(reportRegions);
    if (!list.length) hideWindowList();
  }

  function refreshWindowList() {
    clearTimeout(previewRefreshTimer);
    if (!popoverOpen || !previewItem) return;
    var itemPath = previewItem.path;
    var request = ++previewRequest;
    Promise.resolve(api.getWindows(itemPath, false, true)).then(function (list) {
      if (request !== previewRequest || !previewItem || previewItem.path !== itemPath) return;
      syncWindowList(list);
      if (popoverOpen) previewRefreshTimer = setTimeout(refreshWindowList, 500);
    }).catch(function () {
      if (request === previewRequest && popoverOpen) previewRefreshTimer = setTimeout(refreshWindowList, 1000);
    });
  }

  function openWindowList(btn, item, list) {
    if (!Array.isArray(list) || !list.length || volumeOpen) return;
    clearTimeout(previewRefreshTimer);
    previewRequest += 1;
    previewItem = item;
    popover.innerHTML = '<div class="dock-popover-head"></div>';
    var rect = btn.getBoundingClientRect();
    var left = Math.max(8, Math.min(rect.left + rect.width / 2 - 160, window.innerWidth - 328));
    popover.style.left = left + 'px';
    popover.classList.add('open');
    popoverOpen = true;
    syncWindowList(list);
    previewRefreshTimer = setTimeout(refreshWindowList, 500);
    if (typeof api.setPopover === 'function') api.setPopover(true);
    requestAnimationFrame(reportRegions);
  }

  function showWindowListFor(btn, item, immediate, prefetched) {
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
          else Promise.resolve(api.open(item.path, false)).then(notifyError);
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
    var nodes = dock.querySelectorAll('.dock-item');
    var RADIUS = 150;
    var MAX = 0.36;
    var LIFT = 12;
    for (var i = 0; i < nodes.length; i += 1) {
      var node = nodes[i];
      // Use untransformed layout coordinates; transformed bounds fed back into
      // magnification made icons oscillate and drift upward.
      var base = itemsEl.getBoundingClientRect();
      var cx = base.left + node.offsetLeft - itemsEl.scrollLeft + node.offsetWidth / 2;
      var cy = base.top + node.offsetTop + node.offsetHeight / 2;
      var dx = cx - pointer.x;
      var dy = cy - pointer.y;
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

  function render() {
    var key = JSON.stringify(items.map(function (item) { return [item.path, item.icon, item.pinned]; }));
    if (key === renderKey) {
      items.forEach(function (item, index) {
        var node = itemsEl.children[index];
        if (!node) return;
        node.classList.toggle('is-running', !!item.running);
        node.classList.toggle('is-active', !!item.active);
        node.querySelector('.dock-count').textContent = item.windows && item.windows.length > 1 ? item.windows.length : '';
      });
      return;
    }
    renderKey = key;
    if (popoverOpen && (!previewItem || !items.some(function (item) { return item.path === previewItem.path; }))) hideWindowList();
    itemsEl.innerHTML = '';
    if (!items.length) {
      var empty = document.createElement('div');
      empty.className = 'dock-empty';
      empty.textContent = '右键应用固定到 Dock';
      itemsEl.appendChild(empty);
      return;
    }
    items.forEach(function (item) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dock-item' + (item.pinned ? ' is-pinned' : '') + (item.running ? ' is-running' : '') + (item.active ? ' is-active' : '');
      btn.dataset.path = item.path;
      btn.title = item.name;
      btn.setAttribute('aria-label', item.name);

      var icon = document.createElement('span');
      icon.className = 'dock-icon';
      var img = document.createElement('img');
      img.src = item.icon;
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
      label.textContent = item.name;

      var dot = document.createElement('span');
      dot.className = 'dock-dot';
      var count = document.createElement('span');
      count.className = 'dock-count';
      count.textContent = item.windows && item.windows.length > 1 ? item.windows.length : '';

      btn.appendChild(icon);
      btn.appendChild(label);
      btn.appendChild(dot);
      btn.appendChild(count);
      btn.addEventListener('click', function (event) {
        if (!api || typeof api.open !== 'function') return;
        Promise.resolve(api.open(item.path, event.shiftKey)).then(function (result) {
          if (result && result.chooseWindow) showWindowListFor(btn, item, true, result.windows);
          else { hideWindowList(); notifyError(result); }
        }).catch(function (error) { hideWindowList(); notifyError({ error: error.message }); });
      });
      btn.addEventListener('auxclick', function (event) { if (event.button === 1 && api) { event.preventDefault(); Promise.resolve(api.open(item.path, true)).then(notifyError); } });
      btn.addEventListener('contextmenu', function (event) { event.preventDefault(); event.stopPropagation(); hideWindowList(); if (api) api.itemMenu(item.path); });
      btn.draggable = !!item.pinned;
      btn.addEventListener('dragstart', function (event) { draggedPath = item.path; event.dataTransfer.setData('text/plain', item.path); event.dataTransfer.effectAllowed = 'move'; hideWindowList(); });
      btn.addEventListener('dragover', function (event) { if (draggedPath && item.pinned) { event.preventDefault(); event.dataTransfer.dropEffect = 'move'; } });
      btn.addEventListener('drop', function (event) { event.preventDefault(); if (draggedPath && item.pinned && draggedPath !== item.path && api) api.reorder(draggedPath, item.path).then(notifyError); draggedPath = ''; });
      btn.addEventListener('dragend', function () { draggedPath = ''; });
      btn.addEventListener('mouseenter', function () { hoveredItem = item; showWindowListFor(btn, item); });
      btn.addEventListener('mouseleave', function () {
        if (hoveredItem === item) hoveredItem = null;
        hoverToken += 1;
        clearTimeout(popTimer);
        popTimer = null;
        // 弹层已打开时，鼠标从图标移向弹层要经过空白区，这里不能关。
        // 关闭交给“移出 Dock 全部区域 / Escape / 点别处”判断。
        if (popoverOpen) return;
        clearTimeout(popHideTimer);
        popHideTimer = setTimeout(hideWindowList, 220);
      });
      itemsEl.appendChild(btn);
    });
    resetAll();
    // 条目刷新会重建 DOM，键盘模式下把选中态补回来。
    if (keyboardMode) markKbd(kbdIndex);
    requestAnimationFrame(reportRegions);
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
      interactive = false;
      pointer = null;
      resetAll();
      hideWindowList();
      if (keyboardMode) setKeyboardMode(false);
    }
    requestAnimationFrame(reportRegions);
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
    var nodes = [dock, popover, volumePanel, trayPanel];
    var inside = nodes.some(function (node) {
      if (!node) return false;
      var r = node.getBoundingClientRect();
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
    document.querySelectorAll('[data-action]').forEach(function (button) {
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
        if (dockSettings && dockSettings.trayPanel === 'native') {
          if (api && typeof api.trayPopup === 'function') Promise.resolve(api.trayPopup()).then(notifyError);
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
      if (api && typeof api.trayPopup === 'function') Promise.resolve(api.trayPopup()).then(notifyError);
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
    if (typeof api.onClosePopover === 'function') {
      api.onClosePopover(function () { hideWindowList(); });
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
  window.addEventListener('keydown', function (event) { if (event.key === 'Escape') hideWindowList(); });
  window.addEventListener('resize', reportRegions);
  dock.addEventListener('transitionend', reportRegions);
  new ResizeObserver(reportRegions).observe(dock);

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
    var base = itemsEl.getBoundingClientRect();
    var cx = base.left + el.offsetLeft - itemsEl.scrollLeft + el.offsetWidth / 2;
    var cy = base.top + el.offsetTop + el.offsetHeight / 2;
    pointer = { x: cx, y: cy };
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
    if (!keyboardMode) return;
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
