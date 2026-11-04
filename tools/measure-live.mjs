#!/usr/bin/env node
// tools/measure-live.mjs —— 连接“已经在运行”的真实实例 CDP 端口做在线测量。
//
// 铁律（这个脚本跑在用户正在使用的实例上）：
//   - 不 spawn 任何 Electron/子进程；
//   - 不 taskkill、不调用 DesktopIcons.exe、不 show/hide 窗口、不改任何桌面状态；
//   - 不 Page.reload、不关闭浏览器；
//   - 只有两种“主动操作”：
//       a) Input.dispatchMouseEvent：CDP 合成事件只进渲染进程，不会点真实桌面；
//       b) 页面内 DOM click：#btnTray / #trayRefresh / #closeTray（应用自身弹层行为）。
//
// 用法：
//   node tools/measure-live.mjs --port=9222
//   node tools/measure-live.mjs --port 9222 --idle 8000 --move 8000 --log logs/main.log
//
// 输出：stdout 先打印 JSON 结果，再打印一段人话摘要。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);

function arg(name, fallback) {
  const eq = argv.find((value) => value.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const index = argv.indexOf(`--${name}`);
  if (index >= 0 && argv[index + 1] && !argv[index + 1].startsWith('--')) return argv[index + 1];
  return fallback;
}

const hasFlag = (name) => argv.includes(`--${name}`);
const PORT = Math.max(1, Math.floor(Number(arg('port', 9222)) || 9222));
const IDLE_MS = Math.max(1000, Math.floor(Number(arg('idle', 8000)) || 8000));
const MOVE_MS = Math.max(1000, Math.floor(Number(arg('move', 8000)) || 8000));
const ATTEMPTS = Math.max(1, Math.floor(Number(arg('attempts', 3)) || 3));
// Dock 平时隐藏（dockAutoHide=true）。--wait-visible 只“等”用户把 Dock 唤出来，
// 不主动 show/hide：轮询 body.hidden，等到可见后立刻接着测 idle/move。
const WAIT_VISIBLE_MS = Math.max(0, Math.floor(Number(arg('wait-visible', 0)) || 0));
const LOG_FILE = path.resolve(ROOT, arg('log', path.join('logs', 'main.log')));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value, digits = 2) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const p = 10 ** digits;
  return Math.round(n * p) / p;
};

function log(message) {
  console.error(`[measure-live] ${message}`);
}

// ---------- CDP ----------

async function listTargets(port) {
  let lastError = '';
  for (let i = 0; i < 25; i += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const list = await response.json();
      if (Array.isArray(list) && list.length) return list;
      lastError = '目标列表为空（实例可能还没起来，或调试端口没开）';
    } catch (error) {
      lastError = error.message;
    }
    await sleep(400);
  }
  throw new Error(
    `连不上 CDP 端口 ${port}（轮询 10s 失败，最后原因：${lastError}）。` +
    '这个脚本只连接已有实例，不会自己 spawn。'
  );
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket 连接超时（10s）')), 10000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener('error', (event) => {
      clearTimeout(timer);
      reject(new Error(`WebSocket 连接失败：${event && event.message ? event.message : '未知错误'}`));
    }, { once: true });
  });

  let seq = 0;
  const pending = new Map();
  const events = [];
  const listeners = new Set();

  ws.addEventListener('message', (event) => {
    let message = null;
    try { message = JSON.parse(event.data); } catch { return; }
    if (message.id && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(`CDP 错误：${message.error.message}`));
      else entry.resolve(message.result);
      return;
    }
    if (message.method) {
      events.push(message);
      listeners.forEach((fn) => {
        try { fn(message); } catch { /* ignore listener errors */ }
      });
    }
  });

  function call(method, params = {}, timeoutMs = 20000) {
    const id = (seq += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP 调用超时：${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression, awaitPromise = false) {
    const result = await call('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: false
    });
    if (result && result.exceptionDetails) {
      const detail = result.exceptionDetails;
      const text = detail.exception && (detail.exception.description || detail.exception.value) || detail.text || '未知异常';
      throw new Error(`页面执行出错：${text}`);
    }
    return result ? result.result && result.result.value : undefined;
  }

  return { ws, call, evaluate, events, onEvent: (fn) => listeners.add(fn) };
}

function frameStats(raw) {
  const deltas = (raw && raw.deltas) || [];
  const sorted = deltas.slice().sort((a, b) => a - b);
  const pick = (q) => {
    if (!sorted.length) return 0;
    const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
    return sorted[index];
  };
  const sum = deltas.reduce((acc, value) => acc + value, 0);
  const longtasks = (raw && raw.longtasks) || [];
  return {
    frames: deltas.length,
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(sorted.length ? sorted[sorted.length - 1] : 0),
    mean: round(deltas.length ? sum / deltas.length : 0),
    framesOver50: raw && raw.over50 ? raw.over50 : 0,
    longTasks: longtasks.length,
    longTasksTotalMs: round(longtasks.reduce((acc, value) => acc + value, 0)),
    longTaskSupported: !!(raw && raw.support)
  };
}

// ---------- 页面内采样器（只读；最后会 cancel） ----------

const FRAME_SAMPLER = `(function () {
  if (window.__liveMeasure) return { reused: true };
  var state = { deltas: [], longtasks: [], over50: 0, max: 0, support: false, po: null, raf: 0 };
  var last = 0;
  function tick(ts) {
    if (last) {
      var delta = ts - last;
      if (delta > 0 && delta < 5000) {
        state.deltas.push(delta);
        if (delta > 50) state.over50 += 1;
        if (delta > state.max) state.max = delta;
      }
    }
    last = ts;
    state.raf = requestAnimationFrame(tick);
  }
  state.raf = requestAnimationFrame(tick);
  try {
    state.po = new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) { state.longtasks.push(entry.duration); });
    });
    state.po.observe({ type: 'longtask', buffered: false });
    state.support = true;
  } catch (error) {
    state.support = false;
  }
  window.__liveMeasure = state;
  return { reused: false };
})()`;

const RESET_SAMPLER = `(function () {
  var s = window.__liveMeasure;
  if (!s) return false;
  s.deltas.length = 0;
  s.longtasks.length = 0;
  s.over50 = 0;
  s.max = 0;
  return true;
})()`;

const READ_SAMPLER = `(function () {
  var s = window.__liveMeasure || { deltas: [], longtasks: [], over50: 0, max: 0, support: false };
  return {
    deltas: s.deltas.slice(),
    longtasks: s.longtasks.slice(),
    over50: s.over50,
    max: s.max,
    support: !!s.support
  };
})()`;

const STOP_SAMPLER = `(function () {
  var s = window.__liveMeasure;
  if (!s) return false;
  try { cancelAnimationFrame(s.raf); } catch (error) {}
  try { if (s.po) s.po.disconnect(); } catch (error) {}
  window.__liveMeasure = null;
  return true;
})()`;

// ---------- Dock 几何 & 鼠标扫动 ----------

const DOCK_GEOMETRY = `(function () {
  var dock = document.getElementById('dock');
  var items = document.querySelectorAll('.dock-item');
  if (!dock || !items.length) return null;
  var bar = dock.getBoundingClientRect();
  var first = items[0].getBoundingClientRect();
  var last = items[items.length - 1].getBoundingClientRect();
  return {
    count: items.length,
    hidden: document.body.classList.contains('hidden'),
    viewport: { width: window.innerWidth, height: window.innerHeight },
    bar: { x: bar.x, y: bar.y, width: bar.width, height: bar.height },
    firstLeft: first.left,
    lastRight: last.right,
    rowCenterY: first.top + first.height / 2
  };
})()`;

async function dispatchMove(cdp, x, y) {
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved',
    x,
    y,
    button: 'none',
    buttons: 0,
    clickCount: 0,
    pointerType: 'mouse'
  });
}

async function sweepDock(cdp, geometry, durationMs) {
  const y = Math.round(geometry.rowCenterY);
  const left = Math.max(4, Math.round(geometry.firstLeft) + 6);
  const right = Math.min(Math.round(geometry.lastRight) - 6, geometry.viewport.width - 4);
  const span = Math.max(1, right - left);
  const step = Math.max(6, Math.min(28, Math.round(span / 24)));
  const startedAt = Date.now();
  let sent = 0;
  let x = left;
  let direction = 1;
  while (Date.now() - startedAt < durationMs) {
    await dispatchMove(cdp, x, y);
    sent += 1;
    x += direction * step;
    if (x >= right) { x = right; direction = -1; }
    else if (x <= left) { x = left; direction = 1; }
    await sleep(10);
  }
  // 移出 Dock 条，触发 mouseleave，避免残留悬停/弹层。
  await dispatchMove(cdp, Math.round(geometry.viewport.width / 2), Math.max(6, Math.round(geometry.bar.y) - 40));
  return { sent, elapsedMs: Date.now() - startedAt, from: left, to: right, y };
}

// ---------- 托盘面板（只点 #btnTray / #trayRefresh / #closeTray） ----------

const TRAY_FLOW = `(async function () {
  var sleep = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  var grid = document.getElementById('trayGrid');
  var panel = document.getElementById('trayPanel');
  var btn = document.getElementById('btnTray');
  var refresh = document.getElementById('trayRefresh');
  var close = document.getElementById('closeTray');
  var out = {
    clicked: false,
    firstItemMs: null,
    stableMs: null,
    items: 0,
    icons: 0,
    broken: 0,
    tallHeightMax: null,
    tallAtMs: null,
    autoClosedMs: null,
    openAtFirstItem: null,
    at300: null,
    refreshSkipped: '',
    hint: '',
    fail: '',
    refreshMs: null,
    refreshItems: 0,
    refreshIcons: 0,
    refreshBroken: 0,
    closed: false,
    error: ''
  };
  function snapshot() {
    var imgs = grid ? grid.querySelectorAll('img.tray-icon') : [];
    var broken = 0;
    for (var i = 0; i < imgs.length; i += 1) {
      var img = imgs[i];
      if (!img.complete || img.naturalWidth === 0) broken += 1;
    }
    return {
      t: Math.round(performance.now() - t0),
      items: grid ? grid.querySelectorAll('.tray-item').length : 0,
      icons: imgs.length,
      broken: broken,
      h: window.innerHeight,
      open: !!(panel && panel.classList.contains('open')),
      hint: grid && grid.querySelector('.tray-hint') ? grid.querySelector('.tray-hint').textContent : '',
      fail: grid && grid.querySelector('.tray-fail') ? grid.querySelector('.tray-fail').textContent : ''
    };
  }
  try {
    if (!btn) { out.error = '没有 #btnTray'; return out; }
    out.clicked = true;
    var t0 = performance.now();
    btn.click();
    var last = -1;
    var stable = 0;
    var stableAt = null;
    var firstItemMs = null;
    var gotAt300 = false;
    var opened = false;
    // 第一段：从点开到条目数稳定。50ms 采样，记录最大撑高、300ms 快照、自动收起时间。
    while (performance.now() - t0 < 3200) {
      var snap = snapshot();
      if (snap.h > (out.tallHeightMax || 0)) out.tallHeightMax = snap.h;
      if (out.tallAtMs === null && snap.h > 250) out.tallAtMs = snap.t;
      if (snap.t >= 300 && !gotAt300) { gotAt300 = true; out.at300 = snap; }
      if (snap.items > 0 && firstItemMs === null) { firstItemMs = snap.t; out.openAtFirstItem = snap.open; }
      if (snap.open) opened = true;
      else if (opened && out.autoClosedMs === null) out.autoClosedMs = snap.t;
      if (snap.items === last) stable += 1;
      else { stable = 0; last = snap.items; }
      if (snap.items > 0 && stable >= 4) { stableAt = snap.t; break; }
      await sleep(50);
    }
    out.firstItemMs = firstItemMs;
    out.stableMs = stableAt;
    var firstSnap = snapshot();
    out.items = firstSnap.items;
    out.icons = firstSnap.icons;
    out.broken = firstSnap.broken;
    out.hint = firstSnap.hint;
    out.fail = firstSnap.fail;
    // 第二段：按要求首开 800ms 后再点一次 #trayRefresh（force 刷新），量刷新到条数稳定的耗时。
    // 只有面板还开着时刷新才有意义；被主进程 blur 逻辑自动收起就跳过并说明原因。
    var waitMore = 800 - (performance.now() - t0);
    if (waitMore > 0) await sleep(waitMore);
    if (refresh && firstSnap.open) {
      var tr = performance.now();
      refresh.click();
      var rlast = -1;
      var rstable = 0;
      while (performance.now() - tr < 6000) {
        var rs = snapshot();
        if (rs.items === rlast) rstable += 1;
        else { rstable = 0; rlast = rs.items; }
        if (rs.items > 0 && rstable >= 4) break;
        await sleep(50);
      }
      var rsnap = snapshot();
      out.refreshMs = Math.round(performance.now() - tr);
      out.refreshItems = rsnap.items;
      out.refreshIcons = rsnap.icons;
      out.refreshBroken = rsnap.broken;
    } else {
      out.refreshSkipped = firstSnap.open ? 'no #trayRefresh' : 'panel auto-closed before 800ms';
    }
    await sleep(120);
    var after = snapshot();
    out.items = Math.max(out.items, after.items);
    out.icons = Math.max(out.icons, after.icons);
    out.broken = after.broken;
    out.hint = after.hint || out.hint;
    out.fail = after.fail || out.fail;
    if (close) close.click();
    await sleep(200);
    out.closed = !(panel && panel.classList.contains('open'));
  } catch (error) {
    out.error = String(error && error.message || error);
    try { if (close) close.click(); } catch (ignored) {}
  }
  return out;
})()`;

// ---------- 主进程日志（只读） ----------

const LOG_PATTERN = /\[perf 10s\]|tray list:|native helper|tray callback|dock open:/i;

function readLogTail(file, maxLines = 400) {
  try {
    const stat = fs.statSync(file);
    const readSize = Math.min(stat.size, 480 * 1024);
    const fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(readSize);
    fs.readSync(fd, buffer, 0, readSize, stat.size - readSize);
    fs.closeSync(fd);
    const lines = buffer.toString('utf8').split(/\r?\n/);
    const tail = lines.slice(-maxLines);
    const matched = [];
    const counts = { perf10s: 0, trayList: 0, nativeHelper: 0, trayCallback: 0, dockOpen: 0 };
    for (const line of tail) {
      if (!LOG_PATTERN.test(line)) continue;
      if (/\[perf 10s\]/i.test(line)) counts.perf10s += 1;
      if (/tray list:/i.test(line)) counts.trayList += 1;
      if (/native helper/i.test(line)) counts.nativeHelper += 1;
      if (/tray callback/i.test(line)) counts.trayCallback += 1;
      if (/dock open:/i.test(line)) counts.dockOpen += 1;
      matched.push(line.trim().slice(0, 400));
    }
    return {
      ok: true,
      file,
      fileSize: stat.size,
      tailLines: tail.length,
      matchedCount: matched.length,
      counts,
      lines: matched.slice(-120),
      truncated: Math.max(0, matched.length - 120)
    };
  } catch (error) {
    return { ok: false, file, error: error.message };
  }
}

// ---------- 错误收集 ----------

function classifyErrors(events) {
  const exceptions = [];
  const consoleErrors = [];
  const logErrors = [];
  for (const event of events) {
    if (event.method === 'Runtime.exceptionThrown') {
      const detail = event.params.exceptionDetails || {};
      exceptions.push({
        text: detail.text || '',
        message: detail.exception ? (detail.exception.description || detail.exception.value || '') : '',
        url: detail.url || '',
        line: (detail.lineNumber || 0) + 1
      });
    } else if (event.method === 'Runtime.consoleAPICalled' && (event.params.type === 'error' || event.params.type === 'assert')) {
      const args = (event.params.args || []).map((item) => item.value !== undefined ? item.value : item.description).join(' ');
      consoleErrors.push({ type: event.params.type, text: String(args).slice(0, 500) });
    } else if (event.method === 'Log.entryAdded' && event.params.entry && event.params.entry.level === 'error') {
      const entry = event.params.entry;
      logErrors.push({ source: entry.source || '', text: String(entry.text || '').slice(0, 500), url: entry.url || '' });
    }
  }
  return {
    exceptions,
    consoleErrors,
    logErrors,
    total: exceptions.length + consoleErrors.length + logErrors.length
  };
}

// ---------- 单轮测量 ----------

async function measure() {
  const targets = await listTargets(PORT);
  const dockTarget = targets.find((target) => /dock\.html/i.test(target.url || ''));
  const indexTarget = targets.find((target) => /index\.html/i.test(target.url || ''));
  const overview = targets.map((target) => ({
    type: target.type || '',
    title: target.title || '',
    url: String(target.url || '').slice(0, 200)
  }));
  log(`目标 ${targets.length} 个：` + overview.map((item) => item.url).join(' | '));
  if (!dockTarget) {
    throw new Error(`CDP 目标里没有 dock.html（端口 ${PORT} 可能是别的程序）。现有目标：` +
      overview.map((item) => item.url).join(' | '));
  }

  const cdp = await connect(dockTarget.webSocketDebuggerUrl);
  try {
    await cdp.call('Runtime.enable');
    try { await cdp.call('Log.enable'); } catch { /* Log 可能不可用，忽略 */ }

    const pageErrors = [];
    cdp.onEvent((event) => {
      if (event.method === 'Runtime.exceptionThrown' || event.method === 'Runtime.consoleAPICalled' || event.method === 'Log.entryAdded') {
        pageErrors.push(event);
      }
    });

    // 1) 注入采样器
    const sampler = await cdp.evaluate(FRAME_SAMPLER);
    if (!sampler) throw new Error('帧采样器注入失败');

    // 2) 几何 & 初始状态
    let geometry = await cdp.evaluate(DOCK_GEOMETRY);
    if (!geometry) throw new Error('读不到 Dock 几何（#dock 或 .dock-item 缺失）');
    log(`dock items=${geometry.count}, viewport=${geometry.viewport.width}x${geometry.viewport.height}, ` +
      `bar=${JSON.stringify(geometry.bar)}, hidden=${geometry.hidden}`);

    // dockAutoHide=true 时 Dock 平时是隐藏的：不主动 show/hide（铁律），
    // 只在页面自带了 __dockTestShow 钩子时借用一下；否则跳过 idle/move，托盘点击本身会经
    // dock:popover → showDock() 把 Dock 带出来，那一段照常测。
    const hiddenAtStart = !!geometry.hidden;
    let dockShownBy = '';
    if (hiddenAtStart) {
      const hookType = await cdp.evaluate('typeof window.__dockTestShow');
      if (hookType === 'function') {
        try {
          await cdp.evaluate('window.__dockTestShow()');
          dockShownBy = '__dockTestShow';
          await sleep(700);
          const afterShow = await cdp.evaluate(DOCK_GEOMETRY);
          if (afterShow) geometry = afterShow;
          log(`调用 __dockTestShow 后：hidden=${geometry.hidden}, viewport=${geometry.viewport.width}x${geometry.viewport.height}`);
        } catch (error) {
          log(`__dockTestShow 调用失败：${error.message}`);
        }
      } else {
        log('Dock 当前是隐藏的，页面没有 __dockTestShow 钩子；不主动 show/hide，idle/move 段将跳过。');
      }
    }
    // 可选：只等待（不主动唤起）用户/真实鼠标把 Dock 唤出来，再开始 idle/move。
    let waitedVisibleMs = 0;
    if (geometry.hidden && WAIT_VISIBLE_MS > 0) {
      const waitStart = Date.now();
      log(`Dock 隐藏，开始等待可见（最多 ${WAIT_VISIBLE_MS}ms，只轮询不主动 show）…`);
      while (Date.now() - waitStart < WAIT_VISIBLE_MS) {
        await sleep(200);
        const state = await cdp.evaluate(`({ hidden: document.body.classList.contains('hidden'), ih: innerHeight, vis: document.visibilityState })`);
        if (!state.hidden) {
          waitedVisibleMs = Date.now() - waitStart;
          await sleep(250);
          const shown = await cdp.evaluate(DOCK_GEOMETRY);
          if (shown) geometry = shown;
          dockShownBy = 'waited-for-user-visible';
          log(`等待 ${waitedVisibleMs}ms 后 Dock 可见：innerHeight=${state.ih}, viewport=${geometry.viewport.width}x${geometry.viewport.height}`);
          break;
        }
      }
      if (geometry.hidden) log(`等待 ${WAIT_VISIBLE_MS}ms 超时，Dock 仍隐藏；idle/move 段将跳过。`);
    }
    const dockHidden = !!geometry.hidden;

    const perfHook = await cdp.evaluate(`(function () {
      var hook = window.__dockPerf;
      return hook ? {
        bench: typeof hook.benchMagnify === 'function',
        counters: typeof hook.counters === 'function',
        reset: typeof hook.resetCounters === 'function'
      } : null;
    })()`);

    // 3) idle 8s（Dock 隐藏时不测，避免 rAF 被节流得到假数据）
    let idle = null;
    let idleCounters = null;
    if (!dockHidden) {
      if (perfHook && perfHook.reset) await cdp.evaluate('window.__dockPerf.resetCounters()');
      await cdp.evaluate(RESET_SAMPLER);
      await sleep(IDLE_MS);
      const idleRaw = await cdp.evaluate(READ_SAMPLER);
      idle = frameStats(idleRaw);
      idleCounters = perfHook && perfHook.counters ? await cdp.evaluate('window.__dockPerf.counters()') : null;
      log(`idle: frames=${idle.frames} p50=${idle.p50} p95=${idle.p95} max=${idle.max} over50=${idle.framesOver50} longtasks=${idle.longTasks}`);
    } else {
      log('idle 段跳过：Dock 隐藏，rAF 会被节流，数字无意义。');
    }

    // 4) 鼠标在 Dock 条上来回扫 8s（CDP 合成事件只进渲染进程）
    let sweep = null;
    if (!dockHidden) {
      if (perfHook && perfHook.reset) await cdp.evaluate('window.__dockPerf.resetCounters()');
      await cdp.evaluate(RESET_SAMPLER);
      sweep = await sweepDock(cdp, geometry, MOVE_MS);
      await sleep(250);
      const moveRaw = await cdp.evaluate(READ_SAMPLER);
      const move = frameStats(moveRaw);
      const moveCounters = perfHook && perfHook.counters ? await cdp.evaluate('window.__dockPerf.counters()') : null;
      log(`move: frames=${move.frames} p50=${move.p50} p95=${move.p95} max=${move.max} over50=${move.framesOver50} longtasks=${move.longTasks}`);
      var moveResult = { stats: move, counters: moveCounters, sweep };
    } else {
      log('dock 处于 hidden（body.hidden），跳过鼠标扫动段；不主动改变可见性。');
    }

    // 5) 放大镜 & DOM 计数
    let magnify = null;
    if (perfHook && perfHook.bench) {
      magnify = await cdp.evaluate(`window.__dockPerf.benchMagnify(1000)`);
      log(`magnify bench: ${JSON.stringify(magnify)}`);
    } else {
      log('window.__dockPerf.benchMagnify 不可用（实例可能跑的是旧 dock.js）');
    }
    const counters = perfHook && perfHook.counters ? await cdp.evaluate('window.__dockPerf.counters()') : null;
    const afterBench = await cdp.evaluate(`({
      dockItems: document.querySelectorAll('.dock-item').length,
      innerHeight: window.innerHeight,
      innerWidth: window.innerWidth,
      dockRect: (function () {
        var dock = document.getElementById('dock');
        if (!dock) return null;
        var rect = dock.getBoundingClientRect();
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
      })()
    })`);

    // 6) 托盘面板
    const tray = await cdp.evaluate(TRAY_FLOW, true);
    log(`tray: ${JSON.stringify(tray)}`);

    // 7) 主进程日志（只读）
    const mainLog = readLogTail(LOG_FILE, 400);
    log(`main.log: ${mainLog.ok ? `${mainLog.tailLines} 行尾部 / 命中 ${mainLog.matchedCount}` : mainLog.error}`);

    // 8) 收尾：停采样器；不 reload、不 close
    await cdp.evaluate(STOP_SAMPLER).catch(() => {});
    await sleep(120);

    const errors = classifyErrors(pageErrors);
    const result = {
      ok: true,
      generatedAt: new Date().toISOString(),
      port: PORT,
      targets: overview,
      dockTarget: String(dockTarget.url || '').slice(0, 200),
      indexTarget: indexTarget ? String(indexTarget.url || '').slice(0, 200) : null,
      dockItemCount: afterBench ? afterBench.dockItems : geometry.count,
      viewport: afterBench ? { width: afterBench.innerWidth, height: afterBench.innerHeight } : geometry.viewport,
      dockRect: afterBench ? afterBench.dockRect : geometry.bar,
      initialGeometry: geometry,
      dockHiddenAtStart: hiddenAtStart,
      dockHidden,
      dockShownBy,
      waitedVisibleMs,
      idle: idle ? { stats: idle, counters: idleCounters } : null,
      move: dockHidden ? null : { stats: moveResult.stats, counters: moveResult.counters, sweep: moveResult.sweep },
      magnify,
      countersAfterBench: counters,
      tray,
      mainLog,
      errors
    };
    result.summary = buildSummary(result);
    return result;
  } finally {
    try { cdp.ws.close(); } catch { /* ignore */ }
  }
}

// ---------- 人话摘要 ----------

function buildSummary(result) {
  const lines = [];
  lines.push('真实实例在线测量（只读 CDP，不 spawn / 不 taskkill / 不动桌面）');
  lines.push(`时间：${result.generatedAt}  端口：${result.port}`);
  lines.push(`dock.html：${result.dockTarget}`);
  lines.push(`index.html：${result.indexTarget || '（目标列表里没有）'}`);
  lines.push(`dock 条目：${result.dockItemCount} 个；视口 ${result.viewport.width}×${result.viewport.height}；` +
    `Dock 条 ${JSON.stringify(result.dockRect)}`);
  const idle = result.idle ? result.idle.stats : null;
  if (idle) {
    lines.push(`idle ${IDLE_MS / 1000}s：帧数 ${idle.frames}，p50 ${idle.p50}ms，p95 ${idle.p95}ms，max ${idle.max}ms，` +
      `>50ms 帧 ${idle.framesOver50}，longtask ${idle.longTasks}`);
  } else {
    lines.push(`idle：跳过（连接时 Dock ${result.dockHiddenAtStart ? '处于隐藏状态' : '不可见'}；` +
      `dockAutoHide=true 时脚本不主动 show/hide${result.dockShownBy ? `，已尝试 ${result.dockShownBy}` : ''}）`);
  }
  if (result.waitedVisibleMs) lines.push(`  等待可见：${result.waitedVisibleMs}ms（只轮询，未主动 show）`);
  if (result.idle && result.idle.counters) {
    lines.push(`  idle 期间：regionsSent=${result.idle.counters.regionsSent}，renderCalls=${result.idle.counters.renderCalls}，` +
      `createdNodes=${result.idle.counters.createdNodes}，iconSrcWrites=${result.idle.counters.iconSrcWrites}`);
  }
  if (result.move) {
    const move = result.move.stats;
    lines.push(`鼠标扫动 ${MOVE_MS / 1000}s：帧数 ${move.frames}，p50 ${move.p50}ms，p95 ${move.p95}ms，max ${move.max}ms，` +
      `>50ms 帧 ${move.framesOver50}，longtask ${move.longTasks}，合成 move ${result.move.sweep.sent} 次`);
    if (result.move.counters) {
      lines.push(`  move 期间：regionsSent=${result.move.counters.regionsSent}，renderCalls=${result.move.counters.renderCalls}，` +
        `createdNodes=${result.move.counters.createdNodes}，iconSrcWrites=${result.move.counters.iconSrcWrites}`);
    }
  } else {
    lines.push('鼠标扫动：跳过了（Dock 当时是 hidden，脚本不主动改可见性）');
  }
  if (result.magnify) {
    lines.push(`applyMagnify：${result.magnify.count} 项 × ${result.magnify.times} 次，平均 ${round(result.magnify.avgMs, 4)}ms/次，` +
      `总计 ${round(result.magnify.totalMs, 2)}ms`);
  } else {
    lines.push('applyMagnify：不可用（页面没有 __dockPerf.benchMagnify）');
  }
  if (result.countersAfterBench) {
    lines.push(`累计计数：renderCalls=${result.countersAfterBench.renderCalls}，createdNodes=${result.countersAfterBench.createdNodes}，` +
      `iconSrcWrites=${result.countersAfterBench.iconSrcWrites}，renderedItems=${result.countersAfterBench.renderedItems}，` +
      `regionsSent=${result.countersAfterBench.regionsSent}`);
  }
  const tray = result.tray || {};
  const at300 = tray.at300 || null;
  lines.push(`托盘面板：首开点开→首项 ${tray.firstItemMs === null ? '未出现' : round(tray.firstItemMs) + 'ms'}` +
    `，→条数稳定 ${tray.stableMs === null ? '未稳定' : round(tray.stableMs) + 'ms'}` +
    `，共 ${tray.items} 项 / ${tray.icons} 图标 / 破图 ${tray.broken}`);
  if (at300) {
    lines.push(`  300ms 快照：${at300.items} 项 / ${at300.icons} 图标 / 破图 ${at300.broken}，视口 ${at300.h}px，open=${at300.open}`);
  }
  lines.push(`  面板最大撑高：${tray.tallHeightMax === null ? '未测到' : tray.tallHeightMax + 'px'}` +
    (tray.tallAtMs === null ? '' : `（${round(tray.tallAtMs)}ms 时已达）`) +
    (tray.autoClosedMs === null ? '' : `；${round(tray.autoClosedMs)}ms 时面板被自动收起（主进程 blur 判定，合成鼠标不动真实光标）`) +
    `；首项出现时面板 open=${tray.openAtFirstItem}`);
  lines.push(`  force 刷新：${tray.refreshSkipped ? '跳过（' + tray.refreshSkipped + '）' : (tray.refreshMs === null ? '未测到' : round(tray.refreshMs) + 'ms（' + tray.refreshItems + ' 项 / 破图 ' + tray.refreshBroken + '）')}`);
  if (tray.hint) lines.push(`  托盘提示文案：${tray.hint}`);
  if (tray.fail) lines.push(`  托盘失败文案：${tray.fail}`);
  if (tray.error) lines.push(`  托盘测量错误：${tray.error}`);
  const logInfo = result.mainLog || {};
  if (logInfo.ok) {
    const c = logInfo.counts || {};
    lines.push(`main.log：尾部 ${logInfo.tailLines} 行，命中 perf10s=${c.perf10s}，trayList=${c.trayList}，` +
      `nativeHelper=${c.nativeHelper}，trayCallback=${c.trayCallback}，dockOpen=${c.dockOpen}` +
      (logInfo.truncated ? `（另有 ${logInfo.truncated} 行未展示）` : ''));
    const latestPerf = (logInfo.lines || []).filter((line) => /\[perf 10s\]/i.test(line)).slice(-1)[0];
    if (latestPerf) lines.push(`  最近一条 perf：${latestPerf}`);
  } else {
    lines.push(`main.log：读取失败（${logInfo.error}）`);
  }
  const errors = result.errors || {};
  lines.push(`页面错误：${errors.total || 0}（exception ${((errors.exceptions) || []).length}，` +
    `console ${((errors.consoleErrors) || []).length}，log ${((errors.logErrors) || []).length}）`);
  lines.push('注意：真实实例测量会受到用户当前操作/系统负载干扰；帧数按实际刷新率统计。');
  return lines;
}

// ---------- 入口（只连接，不 spawn） ----------

let lastError = null;
for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
  log(`attempt ${attempt}/${ATTEMPTS}，连接 127.0.0.1:${PORT}`);
  try {
    const result = await measure();
    console.log(JSON.stringify(result, null, 2));
    console.log('\n===== 人话摘要 =====');
    result.summary.forEach((line) => console.log(line));
    process.exit(0);
  } catch (error) {
    lastError = error;
    log(`第 ${attempt} 次失败：${error && error.message ? error.message : error}`);
    if (error && error.stack) log(error.stack.split('\n').slice(1, 4).join(' | '));
    if (attempt < ATTEMPTS) await sleep(1500);
  }
}

console.error(`[measure-live] 全部 ${ATTEMPTS} 次尝试失败：${lastError && lastError.message ? lastError.message : lastError}`);
console.error('[measure-live] 本脚本不会自己启动实例；请确认 DOCK_DEBUG_PORT 已设置、实例在运行、端口号正确。');
process.exit(1);
