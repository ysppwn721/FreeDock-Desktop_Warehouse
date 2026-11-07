(() => {
  'use strict';
  const api = window.topbar, $ = id => document.getElementById(id);
  let state = {}, current = '', menuHandle = 0, battery = {}, volume = {}, quick = {}, queryBusy = false;
  let month = new Date(), toastTimer, controlGeneration = 0;
  const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const icons = {
    wifi: '<path d="M3 8a14 14 0 0 1 18 0M6 12a9 9 0 0 1 12 0M9 16a4 4 0 0 1 6 0"/><circle cx="12" cy="20" r=".7" fill="currentColor"/>',
    sound: '<path d="M4 9h4l5-4v14l-5-4H4zM17 8a6 6 0 0 1 0 8M20 5a10 10 0 0 1 0 14"/>',
    mute: '<path d="M4 9h4l5-4v14l-5-4H4zM17 9l5 6m0-6-5 6"/>',
    control: '<rect x="3" y="4" width="18" height="6" rx="3"/><rect x="3" y="14" width="18" height="6" rx="3"/><circle cx="8" cy="7" r="1"/><circle cx="16" cy="17" r="1"/>',
    battery: '<rect x="2" y="6" width="18" height="12" rx="3"/><path d="M22 10v4M5 9h10v6H5z"/>',
    bluetooth: '<path d="m8 6 10 12-6 4V2l6 4L8 18"/>',
    display: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
    moon: '<path d="M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11z"/>',
    prev: '<path d="M5 5v14m14-14L8 12l11 7z"/>', play: '<path d="m8 4 12 8-12 8z"/>', next: '<path d="M19 5v14M5 5l11 7-11 7z"/>'
  };
  const svg = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`;
  $('network').innerHTML = svg('wifi'); $('sound').innerHTML = svg('sound'); $('control').innerHTML = svg('control');
  function regions() {
    const rects = [$('popover'), $('toast')].filter(e => !e.hidden).map(e => {
      const r = e.getBoundingClientRect(); return { x: r.x - 4, y: r.y - 5, width: r.width + 8, height: r.height + 10 };
    });
    api.setRegions(rects);
  }
  function close(notify = true) {
    current = ''; $('popover').hidden = true;
    document.querySelectorAll('[data-menu]').forEach(b => b.setAttribute('aria-expanded', 'false'));
    if (notify) api.setMenu(false); regions();
  }
  function toast(message) {
    $('toast').textContent = message; $('toast').hidden = false;
    api.setMenu(true); regions(); clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; if (!current) api.setMenu(false); regions(); }, 3200);
  }
  async function command(name) {
    const handle = menuHandle; close();
    const result = await api.action(name, handle, reducedMotion());
    if (result && !result.ok) toast(result.error || '操作未完成，请重试');
  }
  function row(label, action, shortcut, enabled = true) {
    const button = document.createElement('button'); button.className = 'menu-row'; button.type = 'button';
    button.setAttribute('role', 'menuitem'); button.disabled = !enabled;
    const text = document.createElement('span'); text.textContent = label; button.appendChild(text);
    if (shortcut) { const kbd = document.createElement('kbd'); kbd.textContent = shortcut; button.appendChild(kbd); }
    button.addEventListener('click', () => command(action)); return button;
  }
  function separator() { const e = document.createElement('div'); e.className = 'separator'; e.setAttribute('role', 'separator'); return e; }
  function caption(text) { const e = document.createElement('div'); e.className = 'caption'; e.textContent = text; e.title = text; return e; }
  function buildMenu(name) {
    const p = $('popover'), available = !!state.h;
    p.setAttribute('role', 'menu'); p.setAttribute('aria-label', name === 'window' ? '窗口管理' : '应用操作');
    const add = (label, action, shortcut, enabled = true) => p.appendChild(row(label, action, shortcut, enabled));
    if (name === 'desktop') {
      p.appendChild(caption('桌面仓库'));
      add('应用与桌面文件', 'panel', 'Ctrl Alt Space'); add('文件资源管理器', 'explorer');
      p.appendChild(separator()); add('桌面仓库设置…', 'settings'); add('Windows 设置…', 'system-settings');
      p.appendChild(separator()); add('显示桌面', 'desktop', 'Win D'); add('任务视图', 'task-view', 'Win Tab');
      p.appendChild(separator()); add('任务管理器', 'task-manager', 'Ctrl Shift Esc');
    } else if (name === 'app') {
      p.appendChild(caption(state.title || state.app));
      if (available) {
        add('最小化到 Dock', 'minimize'); add('关闭当前窗口', 'close', 'Alt F4');
        p.appendChild(separator()); add('任务视图', 'task-view', 'Win Tab');
      } else { add('打开文件资源管理器', 'explorer'); add('应用与桌面文件', 'panel'); }
    } else if (name === 'file') {
      add('新建', 'new', 'Ctrl N', available); add('打开…', 'open', 'Ctrl O', available);
      add('保存', 'save', 'Ctrl S', available); p.appendChild(separator());
      add('关闭窗口', 'close', 'Alt F4', available); p.appendChild(separator());
      p.appendChild(caption('快捷键由当前应用处理'));
    } else if (name === 'edit') {
      [['撤销','undo','Ctrl Z'],['重做','redo','Ctrl Y'],null,['剪切','cut','Ctrl X'],['复制','copy','Ctrl C'],['粘贴','paste','Ctrl V'],['全选','select-all','Ctrl A']]
        .forEach(item => item ? add(...item, available) : p.appendChild(separator()));
      p.appendChild(separator()); p.appendChild(caption('快捷键由当前应用处理'));
    } else if (name === 'window') {
      const traffic = document.createElement('div'); traffic.className = 'traffic';
      [['red','close','关闭窗口','×'],['yellow','minimize','最小化到 Dock','−'],['green',state.maximized?'restore':'maximize',state.maximized?'还原窗口':'最大化窗口','+']].forEach(([color,action,label,text]) => {
        const b = document.createElement('button'); b.className = color; b.title = label; b.setAttribute('aria-label', label); b.textContent = text; b.disabled = !available; b.onclick = () => command(action); traffic.appendChild(b);
      });
      const hint = document.createElement('span'); hint.textContent = '窗口管理'; traffic.appendChild(hint); p.appendChild(traffic);
      add('最小化到 Dock', 'minimize', '', available); add(state.maximized ? '还原窗口' : '最大化窗口', state.maximized ? 'restore' : 'maximize', '', available);
      p.appendChild(separator()); add('移到屏幕左半边', 'left', '', available); add('移到屏幕右半边', 'right', '', available);
      p.appendChild(separator()); add('任务视图', 'task-view', 'Win Tab');
    }
  }
  async function refreshStatus() {
    if (queryBusy) return;
    queryBusy = true;
    try {
      const result = await Promise.allSettled([api.battery(), api.volumeGet(), api.quickState()]);
      if (result[0].status === 'fulfilled') battery = result[0].value || {};
      if (result[1].status === 'fulfilled') volume = result[1].value || {};
      if (result[2].status === 'fulfilled') quick = result[2].value || {};
      $('sound').innerHTML = svg(volume.muted ? 'mute' : 'sound'); $('sound').title = volume.ok ? `音量 ${volume.level}%${volume.muted ? ' · 已静音' : ''}` : '声音设置';
      $('battery').hidden = !battery.ok || !battery.present;
      $('battery').innerHTML = svg('battery') + (battery.percent >= 0 ? `${battery.percent}%` : '');
      $('battery').title = battery.charging ? '正在充电' : battery.ac ? '已接通电源' : '使用电池';
      $('network').title = quick.network || '网络与控制中心';
    } finally { queryBusy = false; }
  }
  function controls() {
    const p = $('popover'); p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', '控制中心'); p.classList.add('controls');
    p.innerHTML = `<div class="heading"><strong>控制中心</strong><button class="subtle" data-open="settings">系统设置 ↗</button></div>
      <div class="tiles"><button class="tile" data-open="wifi">${svg('wifi')}<span>无线网络<small id="wifiState">打开网络设置</small></span></button>
      <button class="tile" data-open="bluetooth">${svg('bluetooth')}<span>蓝牙<small id="btState">打开蓝牙设置</small></span></button>
      <button class="tile" data-open="display">${svg('display')}<span>显示器<small>分辨率与亮度</small></span></button>
      <button class="tile" data-open="nightlight">${svg('moon')}<span>夜间模式<small>夜间灯光设置</small></span></button></div>
      <div class="sound-card"><div class="sound-row"><label for="volume">声音</label><button id="mute">静音</button></div><input id="volume" type="range" min="0" max="100" aria-label="系统音量"><div id="audioState" class="caption" hidden></div></div>
      <div class="media-card"><span>媒体控制</span><div class="media-buttons"><button data-media="prev" aria-label="上一首">${svg('prev')}</button><button data-media="play" aria-label="播放或暂停">${svg('play')}</button><button data-media="next" aria-label="下一首">${svg('next')}</button></div></div>
      <div class="control-foot"><button class="subtle" data-open="sound">声音设置…</button><button class="subtle" data-open="native">更多控制…</button></div>`;
    p.querySelectorAll('[data-open]').forEach(b => b.onclick = async () => { close(); const r = await api.quickOpen(b.dataset.open); if (r && !r.ok) toast(r.error || '无法打开设置'); });
    p.querySelectorAll('[data-media]').forEach(b => b.onclick = async () => { const r = await api.media(b.dataset.media); if (r && !r.ok) toast(r.error || '媒体操作失败'); });
    const setAudio = () => {
      if (!$('volume')) return;
      $('volume').value = volume.level || 0; $('volume').disabled = !volume.ok;
      $('mute').textContent = volume.muted ? '取消静音' : '静音'; $('mute').disabled = !volume.ok;
      if (!volume.ok) { $('audioState').textContent = '音频设备暂不可用'; $('audioState').hidden = false; }
    };
    setAudio();
    $('volume').onchange = async e => { const r = await api.volumeSet(Number(e.target.value)); if (!r.ok) toast('音量设置失败'); else volume.level = r.level; };
    $('mute').onclick = async () => { const r = await api.volumeMute(); if (!r.ok) toast('静音设置失败'); else { volume.muted = r.muted; setAudio(); $('sound').innerHTML = svg(volume.muted ? 'mute' : 'sound'); } };
    const token = ++controlGeneration;
    refreshStatus().then(() => {
      if (token !== controlGeneration || current !== 'controls') return;
      setAudio();
      const radios = quick.radios || {};
      if (radios.wifi) $('wifiState').textContent = quick.network || (!radios.wifi.available ? '未检测到无线设备' : radios.wifi.on ? '已开启' : '已关闭');
      if (radios.bluetooth) $('btState').textContent = !radios.bluetooth.available ? '未检测到蓝牙设备' : radios.bluetooth.on ? '已开启' : '已关闭';
    });
  }
  function calendar() {
    const p = $('popover'), now = new Date(); p.classList.add('calendar'); p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', '日期与时间');
    p.innerHTML = '<div class="today"></div><div class="large-time"></div><div class="month-nav"><button id="prevMonth" aria-label="上个月">‹</button><strong id="monthLabel"></strong><button id="nextMonth" aria-label="下个月">›</button></div><div class="days"></div><button class="subtle" id="today">回到今天</button>';
    p.querySelector('.today').textContent = now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
    p.querySelector('.large-time').textContent = now.toLocaleTimeString('zh-CN', { hour12: false });
    $('monthLabel').textContent = month.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long' });
    const days = p.querySelector('.days');
    ['一','二','三','四','五','六','日'].forEach(d => { const s = document.createElement('span'); s.className = 'weekday'; s.textContent = d; days.appendChild(s); });
    const start = new Date(month.getFullYear(), month.getMonth(), 1), count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    for (let i = 0; i < (start.getDay() + 6) % 7; i++) { const s = document.createElement('span'); s.className = 'empty'; days.appendChild(s); }
    for (let i = 1; i <= count; i++) { const s = document.createElement('span'); s.textContent = i;
      if (now.getFullYear() === month.getFullYear() && now.getMonth() === month.getMonth() && now.getDate() === i) { s.className = 'today-dot'; s.setAttribute('aria-current', 'date'); } days.appendChild(s); }
    $('prevMonth').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); calendar(); regions(); };
    $('nextMonth').onclick = () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); calendar(); regions(); };
    $('today').onclick = () => { month = new Date(); calendar(); regions(); };
  }
  function open(name, button, keyboard = false) {
    if (current === name) { close(); return; }
    current = name; menuHandle = state.h || 0;
    const p = $('popover'); p.replaceChildren(); p.className = 'popover'; p.hidden = false;
    document.querySelectorAll('[data-menu]').forEach(b => b.setAttribute('aria-expanded', String(b === button)));
    if (name === 'controls') controls(); else if (name === 'clock') { month = new Date(); calendar(); } else buildMenu(name);
    p.style.left = Math.max(8, Math.min(button.getBoundingClientRect().left, innerWidth - p.offsetWidth - 8)) + 'px';
    api.setMenu(true).then(() => { regions(); if (keyboard) p.querySelector('button:enabled')?.focus(); });
    requestAnimationFrame(regions);
  }
  document.querySelectorAll('[data-menu]').forEach(button => {
    button.addEventListener('click', e => open(button.dataset.menu, button, e.detail === 0));
    button.addEventListener('mouseenter', () => { if (current && current !== button.dataset.menu) open(button.dataset.menu, button); });
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { const b = document.querySelector(`[data-menu="${current}"]`); close(); b?.focus(); e.preventDefault(); return; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && current) {
      const buttons = [...$('popover').querySelectorAll('button:enabled')], index = buttons.indexOf(document.activeElement);
      if (buttons.length) buttons[(index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length].focus(); e.preventDefault();
    }
    if (['ArrowLeft','ArrowRight'].includes(e.key)) {
      const buttons = [...document.querySelectorAll('#menus [data-menu]')], index = buttons.findIndex(b => b.dataset.menu === current || b === document.activeElement);
      const next = buttons[(index + (e.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length];
      if (current) open(next.dataset.menu, next, true); else next.focus(); e.preventDefault();
    }
  });
  function apply(next) {
    state = next || {}; $('app').textContent = state.app || '访达'; $('windowTitle').textContent = state.title || '';
    $('windowTitle').title = state.title || '';
    if (state.settings) { document.documentElement.style.setProperty('--accent', state.settings.dockAccent); document.documentElement.style.setProperty('--glass', String(.78 + (state.settings.dockTint || 46) / 500)); }
  }
  function clock() {
    const now = new Date(); $('clock').textContent = now.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric', weekday: 'short' }) + '  ' + now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
    if (current === 'clock' && $('popover').querySelector('.large-time')) $('popover').querySelector('.large-time').textContent = now.toLocaleTimeString('zh-CN', { hour12: false });
  }
  api.onState(apply); api.onClose(() => close(false)); api.getState().then(apply);
  clock(); refreshStatus(); setInterval(clock, 1000); setInterval(refreshStatus, 30000);
  window.addEventListener('resize', regions);
})();
