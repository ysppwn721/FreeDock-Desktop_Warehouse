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
  var volSlider = document.getElementById('volSlider');
  var volValue = document.getElementById('volValue');
  var volMute = document.getElementById('volMute');
  var batteryEl = document.getElementById('dockBattery');
  var popTimer = null;
  var popHideTimer = null;
  var popoverOpen = false;
  var volumeOpen = false;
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

  function reportRegions() {
    if (!api || !api.setRegions) return;
    var nodes = [dock];
    if (popoverOpen) nodes.push(popover);
    if (volumeOpen) nodes.push(volumePanel);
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
    var wasOpen = popoverOpen || volumeOpen;
    popoverOpen = false;
    volumeOpen = false;
    if (popover) popover.classList.remove('open');
    if (volumePanel) volumePanel.classList.remove('open');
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
  document.addEventListener('mousemove', function (event) {
    if (!popoverOpen) return;
    var target = event.target;
    var onBarOrPopover = !!(target && target.closest && target.closest('#dock'));
    if (onBarOrPopover) { clearTimeout(popHideTimer); return; }
    clearTimeout(popHideTimer);
    popHideTimer = setTimeout(hideWindowList, 420);
  }, { passive: true });
  if (volumePanel) {
    volumePanel.addEventListener('mouseenter', function () { clearTimeout(popHideTimer); });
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
        if (api && typeof api.trayPopup === 'function') Promise.resolve(api.trayPopup()).then(notifyError);
      });
    }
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

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', load);
  } else {
    load();
  }
})();
