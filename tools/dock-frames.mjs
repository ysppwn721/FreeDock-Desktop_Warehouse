// Dock 渲染性能测量：在隔离的 Electron 实例里量真实渲染进程的帧时间。
//
//   node tools/dock-frames.mjs --label baseline
//   node tools/dock-frames.mjs --label after --check-ui --shots=C:\temp\dock-shots
//
// 做四件事：
//   1. 用 --integration-test --test-state=<临时目录> 起一个隔离实例（不改用户正在跑的实例，
//      也不会触发 requestSingleInstanceLock 的 second-instance 侧效）；
//   2. CDP 连 dock.html，先注入错误收集脚本再 reload，抓加载期 + 测量期的异常/console.error；
//   3. 空闲 10s + 鼠标在 Dock 上扫动 10s 两段，统计 rAF 帧间隔 p50/p95/max、>50ms 长任务；
//   4. 调 dock.js 暴露的 __dockPerf.benchMagnify(1000) 量单次 applyMagnify 平均耗时。
//
// 输出（stdout）：一段 JSON，供报告引用。日志/失败原因走 stderr。
// 收尾：只关闭自己 spawn 的隔离进程，不改变真实桌面图标或任务栏。
// 失败（端口占用 / 没连上 / 目标缺失）都会打印原因并重试，绝不静默吞掉。

import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = path.join(ROOT, 'runtime', 'electron', 'electron.exe');
const APP_DIR = path.join(ROOT, 'app');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const eq = argv.find((value) => value.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const at = argv.indexOf(`--${name}`);
  if (at >= 0 && argv[at + 1] && !argv[at + 1].startsWith('--')) return argv[at + 1];
  return fallback;
}

const LABEL = String(arg('label', 'run'));
const PORT = Number(arg('port', 9353));
const IDLE_MS = Number(arg('idle', 10000));
const MOVE_MS = Number(arg('move', 10000));
const BENCH_TIMES = Number(arg('bench', 1000));
const SHOT_DIR = arg('shots', '');
const CHECK_UI = argv.includes('--check-ui');
const ATTEMPTS = Math.max(1, Number(arg('attempts', 3)));

const log = (...values) => console.error('[dock-frames]', ...values);

function cleanEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function tailPush(buffer, chunk, limit = 40) {
  const text = String(chunk || '');
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) buffer.push(line.trim());
  }
  while (buffer.length > limit) buffer.shift();
}

// 托盘夹具（18 项：2 项 n 为空 → 展示名回退到 t 的首行；3 项 icon 为空 → 首字母/渐变兜底）。
// 主进程在 --integration-test 下会直接读 <state>/data/tray-fixture.json，不碰真实系统弹层。
const TRAY_NAMES = ['微信', 'QQ', '钉钉', '企业微信', '网易云音乐', 'Spotify', 'Steam', 'Discord', 'Telegram', '飞书',
  '百度网盘', '金山文档', 'OneDrive', '迅雷', 'WPS', '微信输入法', '截图工具', '录音机'];

function trayIconSvg(index) {
  const hue = (index * 47) % 360;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32">' +
    '<rect width="32" height="32" rx="8" fill="hsl(' + hue + ' 70% 52%)"/>' +
    '<text x="16" y="22" font-family="Segoe UI, sans-serif" font-size="16" font-weight="600" ' +
    'text-anchor="middle" fill="#ffffff">' + (index + 1) + '</text></svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function makeTrayFixture() {
  const items = TRAY_NAMES.map((name, index) => {
    const item = { i: index, n: name, t: name, icon: trayIconSvg(index) };
    if (index === 3) { item.n = ''; item.t = '企业微信\nWeCom'; }
    if (index === 9) { item.n = ''; item.t = '飞书\nFeishu'; }
    if (index === 5 || index === 11 || index === 17) item.icon = '';
    return item;
  });
  return { items };
}

function prepareState(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const settingsFile = path.join(ROOT, 'data', 'settings.json');
  const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
  // 隔离实例里让 Dock 常驻，rAF 才不会被“隐藏窗口”节流；关掉跟随光标，
  // 避免真实光标位置影响窗口位置。其它设置照抄用户配置，保证条目数量/尺寸一致。
  settings.dockAutoHide = false;
  settings.dockFollowCursor = false;
  settings.dockMagnify = true;
  // The fixture validates our rendered tray panel, regardless of the user's
  // native/host preference. Do not open the real Windows tray during a test.
  settings.schemaVersion = 2;
  settings.trayPanel = 'custom';
  fs.writeFileSync(path.join(dir, 'data', 'settings.json'), JSON.stringify(settings, null, 2), 'utf8');
  const cache = path.join(ROOT, 'data', 'icon-cache.json');
  if (fs.existsSync(cache)) fs.copyFileSync(cache, path.join(dir, 'data', 'icon-cache.json'));
  const fixture = makeTrayFixture();
  fs.writeFileSync(path.join(dir, 'data', 'tray-fixture.json'), JSON.stringify(fixture), 'utf8');
  log(`isolated state: ${dir} (dockAutoHide=false, dockFollowCursor=false, pins=${(settings.dockPins || []).length}, ` +
    `trayFixture=${fixture.items.length} 项/2 项空名/3 项空图标)`);
}

async function getTargets(port, childState) {
  let lastError = '';
  for (let i = 0; i < 80; i += 1) {
    if (childState.exited) {
      throw new Error(`Electron 提前退出（code=${childState.exited.code}, signal=${childState.exited.signal}）：` +
        (childState.tail.slice(-8).join(' | ') || '无 stderr 输出'));
    }
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const list = await response.json();
      if (Array.isArray(list) && list.length) return list;
      lastError = '目标列表为空';
    } catch (error) {
      lastError = error.message;
    }
    await sleep(300);
  }
  throw new Error(`CDP 端口 ${port} 未就绪（轮询 24s 失败，最后原因：${lastError}）。` +
    (childState.tail.slice(-8).join(' | ') || ''));
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket 连接超时')), 10000);
    ws.onopen = () => { clearTimeout(timer); resolve(); };
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`WebSocket 连接失败：${url}`)); };
  });
  let seq = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (event) => {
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
    if (message.method) events.push(message);
  };
  ws.onclose = () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('CDP 连接已断开'));
    }
    pending.clear();
  };
  const call = (method, params = {}, timeoutMs = 20000) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (result && result.exceptionDetails) {
      const exception = result.exceptionDetails.exception || {};
      throw new Error('页面执行出错：' + (exception.description || result.exceptionDetails.text));
    }
    return result && result.result ? result.result.value : undefined;
  };
  return { ws, call, evaluate, events };
}

const PAGE_ERROR_COLLECTOR = `(function () {
  window.__dockErrors = [];
  window.addEventListener('error', function (event) {
    try {
      window.__dockErrors.push({ type: 'error', message: String(event.message), source: String(event.filename) + ':' + event.lineno + ':' + event.colno });
    } catch (_) { /* ignore */ }
  }, true);
  window.addEventListener('unhandledrejection', function (event) {
    try {
      var reason = event.reason;
      window.__dockErrors.push({ type: 'rejection', message: String(reason && (reason.stack || reason.message) || reason) });
    } catch (_) { /* ignore */ }
  });
})();`;

const FRAME_SAMPLER = `(function () {
  if (window.__dockFrames) return true;
  var state = { deltas: [], longtasks: [], over50: 0, max: 0, longTaskSupported: false };
  window.__dockFrames = state;
  var last = performance.now();
  function loop(timestamp) {
    var delta = timestamp - last;
    last = timestamp;
    if (delta > 0 && delta < 2000) {
      state.deltas.push(delta);
      if (delta > state.max) state.max = delta;
      if (delta > 50) state.over50 += 1;
    }
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
  try {
    var observer = new PerformanceObserver(function (entries) {
      entries.getEntries().forEach(function (entry) { state.longtasks.push(entry.duration); });
    });
    observer.observe({ type: 'longtask', buffered: false });
    state.longTaskSupported = true;
  } catch (error) {
    state.longTaskError = String((error && error.message) || error);
  }
  return true;
})();`;

const RESET_SAMPLER = `(function () {
  var state = window.__dockFrames;
  state.deltas.length = 0;
  state.longtasks.length = 0;
  state.over50 = 0;
  state.max = 0;
  return true;
})();`;

const READ_SAMPLER = `(function () {
  var state = window.__dockFrames;
  return {
    deltas: state.deltas.slice(),
    longtasks: state.longtasks.slice(),
    over50: state.over50,
    max: state.max,
    longTaskSupported: !!state.longTaskSupported,
    longTaskError: state.longTaskError || ''
  };
})();`;

const DOCK_GEOMETRY = `(function () {
  var bar = document.getElementById('dock');
  var list = document.getElementById('dockItems');
  var nodes = document.querySelectorAll('.dock-item');
  if (!bar || !list || !nodes.length) return null;
  var barRect = bar.getBoundingClientRect();
  var first = nodes[0].getBoundingClientRect();
  var last = nodes[nodes.length - 1].getBoundingClientRect();
  return {
    count: nodes.length,
    bar: { x: barRect.x, y: barRect.y, width: barRect.width, height: barRect.height },
    firstLeft: first.left,
    lastRight: last.right,
    itemHeight: first.height,
    rowCenterY: first.top + first.height / 2,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scrollLeft: list.scrollLeft,
    scrollWidth: list.scrollWidth,
    clientWidth: list.clientWidth
  };
})();`;

function round(value, digits = 2) {
  const factor = 10 ** digits;
  return Math.round(Number(value || 0) * factor) / factor;
}

function frameStats(raw) {
  const deltas = Array.isArray(raw.deltas) ? raw.deltas.filter((value) => value > 0) : [];
  const sorted = deltas.slice().sort((a, b) => a - b);
  const pick = (q) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] : 0);
  const longtasks = Array.isArray(raw.longtasks) ? raw.longtasks : [];
  return {
    frames: sorted.length,
    p50: round(pick(0.5)),
    p95: round(pick(0.95)),
    max: round(sorted.length ? sorted[sorted.length - 1] : 0),
    mean: round(sorted.length ? sorted.reduce((sum, value) => sum + value, 0) / sorted.length : 0),
    framesOver50: raw.over50 || 0,
    longTasks: longtasks.length,
    longTasksTotalMs: round(longtasks.reduce((sum, value) => sum + value, 0)),
    longTaskError: raw.longTaskError || ''
  };
}

async function dispatchMove(cdp, x, y) {
  await cdp.call('Input.dispatchMouseEvent', {
    type: 'mouseMoved', x, y, button: 'none', buttons: 0, clickCount: 0, pointerType: 'mouse'
  });
}

async function movePointerOut(cdp, geometry) {
  const viewport = geometry.viewport;
  const x = Math.max(4, Math.round(viewport.width / 2));
  const y = Math.max(4, Math.round(Math.min(geometry.rowCenterY - 160, viewport.height / 2)));
  await dispatchMove(cdp, x, y);
}

async function sweepDock(cdp, geometry, durationMs) {
  const y = Math.round(geometry.rowCenterY);
  const left = Math.round(Math.max(4, geometry.firstLeft + 6));
  const right = Math.round(Math.min(geometry.lastRight - 6, geometry.viewport.width - 4));
  const span = Math.max(8, right - left);
  const step = Math.max(6, Math.min(28, Math.round(span / 24)));
  let x = left;
  let direction = 1;
  let sent = 0;
  const startedAt = Date.now();
  while (Date.now() - startedAt < durationMs) {
    await dispatchMove(cdp, x, y);
    sent += 1;
    x += direction * step;
    if (x >= right) { x = right; direction = -1; }
    else if (x <= left) { x = left; direction = 1; }
    await sleep(10);
  }
  await movePointerOut(cdp, geometry);
  return { sent, elapsedMs: Date.now() - startedAt, from: left, to: right, y };
}

async function capture(cdp, clip, file) {
  const result = await cdp.call('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
    clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: 1 }
  });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(result.data, 'base64'));
  return file;
}

function classifyErrors(events, pageErrors) {
  const exceptions = [];
  const consoleErrors = [];
  const logErrors = [];
  for (const event of events) {
    if (event.method === 'Runtime.exceptionThrown') {
      const details = (event.params && event.params.exceptionDetails) || {};
      const exception = details.exception || {};
      exceptions.push({
        text: details.text || '',
        message: exception.description || exception.value || '',
        url: details.url || '',
        line: details.lineNumber != null ? details.lineNumber + 1 : null
      });
    } else if (event.method === 'Runtime.consoleAPICalled') {
      const type = event.params && event.params.type;
      if (type !== 'error' && type !== 'assert') continue;
      const args = (event.params.args || []).map((item) => item.value != null ? item.value : (item.description || item.type));
      consoleErrors.push({ type, text: args.join(' ') });
    } else if (event.method === 'Log.entryAdded') {
      const entry = (event.params && event.params.entry) || {};
      if (entry.level !== 'error') continue;
      logErrors.push({ source: entry.source || '', text: entry.text || '', url: entry.url || '' });
    }
  }
  return {
    exceptions,
    consoleErrors,
    logErrors,
    pageErrors: Array.isArray(pageErrors) ? pageErrors : [],
    total: exceptions.length + consoleErrors.length + logErrors.length + (Array.isArray(pageErrors) ? pageErrors.length : 0)
  };
}

async function measure(attempt) {
  const stateDir = path.join(os.tmpdir(), `dock-frames-${LABEL}-${process.pid}-${attempt}`);
  prepareState(stateDir);
  const childState = { exited: null, tail: [] };
  let child = null;
  let cdp = null;
  let trayResult = null;
  try {
    child = spawn(ELECTRON, [
      APP_DIR,
      '--safe',
      '--integration-test',
      `--test-state=${stateDir}`,
      `--remote-debugging-port=${PORT}`,
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding'
    ], { cwd: ROOT, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.stdout.on('data', (chunk) => tailPush(childState.tail, chunk));
    child.stderr.on('data', (chunk) => tailPush(childState.tail, chunk));
    child.on('exit', (code, signal) => { childState.exited = { code, signal }; });
    log(`spawned electron pid=${child.pid}, port=${PORT}, label=${LABEL}`);

    const targets = await getTargets(PORT, childState);
    const target = targets.find((item) => /dock\.html/i.test(item.url || ''));
    if (!target) {
      throw new Error('CDP 目标里没有 dock.html（端口可能被别的进程占用）：' + JSON.stringify(targets.map((item) => item.url)));
    }
    cdp = await connect(target.webSocketDebuggerUrl);
    log(`connected dock target: ${target.url}`);

    await cdp.call('Runtime.enable');
    await cdp.call('Log.enable');
    await cdp.call('Page.enable');
    await cdp.call('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_ERROR_COLLECTOR });
    await sleep(1200);
    // 重新加载一次，让错误收集脚本覆盖完整加载链路（CSS/JS 初始化错误都能抓到）。
    await cdp.call('Page.reload', { ignoreCache: false });

    // 等 renderer 渲染出条目 + 窗口真正可见（隐藏窗口的 rAF 会被节流到 1Hz）。
    let itemCount = 0;
    for (let i = 0; i < 80; i += 1) {
      itemCount = Number(await cdp.evaluate(`document.querySelectorAll('.dock-item').length`)) || 0;
      if (itemCount > 0) break;
      await sleep(300);
    }
    if (!itemCount) throw new Error('dock-item 未渲染（items 为空或 render 抛错），无法测量');

    let visibility = '';
    for (let i = 0; i < 60; i += 1) {
      visibility = String(await cdp.evaluate('document.visibilityState'));
      if (visibility === 'visible') break;
      await sleep(300);
    }
    if (visibility !== 'visible') {
      throw new Error(`dock 窗口不可见（visibilityState=${visibility}），rAF 会被节流，测量无效`);
    }

    // reload 后主进程不会再发 dock:visibility（只发一次），这里手动恢复可见态。
    await cdp.evaluate(`document.body.classList.remove('hidden'); true`);
    await sleep(500);
    itemCount = Number(await cdp.evaluate(`document.querySelectorAll('.dock-item').length`)) || itemCount;

    const geometry = await cdp.evaluate(DOCK_GEOMETRY);
    if (!geometry) throw new Error('无法读取 Dock 几何信息（#dock / .dock-item 缺失）');
    log(`dock items=${geometry.count}, bar=${JSON.stringify(geometry.bar)}, rowY=${round(geometry.rowCenterY, 1)}`);

    await cdp.evaluate(FRAME_SAMPLER);

    // 1) 空闲段
    await cdp.evaluate(RESET_SAMPLER);
    await sleep(IDLE_MS);
    const idleRaw = await cdp.evaluate(READ_SAMPLER);
    const idle = frameStats(idleRaw);
    log(`idle: frames=${idle.frames} p50=${idle.p50} p95=${idle.p95} max=${idle.max} longtasks=${idle.longTasks}`);

    // 2) 鼠标在 Dock 上扫动段（每次 move 都会触发放大镜重算）
    await cdp.evaluate(RESET_SAMPLER);
    await cdp.evaluate(`(window.__dockPerf && window.__dockPerf.resetCounters) ? window.__dockPerf.resetCounters() : null`);
    const sweep = await sweepDock(cdp, geometry, MOVE_MS);
    await sleep(200);
    const moveRaw = await cdp.evaluate(READ_SAMPLER);
    const move = frameStats(moveRaw);
    const counters = await cdp.evaluate(`(window.__dockPerf && window.__dockPerf.counters) ? window.__dockPerf.counters() : null`);
    const regionsIpc = counters
      ? Object.assign({ windowMs: sweep.elapsedMs, dispatchedMoves: sweep.sent }, counters)
      : null;
    log(`move: frames=${move.frames} p50=${move.p50} p95=${move.p95} max=${move.max} longtasks=${move.longTasks} moves=${sweep.sent}`);
    if (regionsIpc) {
      log(`move counters: regionsSent=${regionsIpc.regionsSent} renderCalls=${regionsIpc.renderCalls} ` +
        `createdNodes=${regionsIpc.createdNodes} iconSrcWrites=${regionsIpc.iconSrcWrites}`);
    }

    // 3) applyMagnify 单次耗时（1000 次，页面内 performance.now 包住）
    const bench = await cdp.evaluate(`(function () {
      if (!window.__dockPerf || typeof window.__dockPerf.benchMagnify !== 'function') return null;
      return window.__dockPerf.benchMagnify(${Math.max(1, Math.floor(BENCH_TIMES))});
    })()`);
    if (!bench) throw new Error('dock.js 没有暴露 window.__dockPerf.benchMagnify，单次 applyMagnify 耗时无法测量');
    log(`magnify bench: ${JSON.stringify(bench)}`);

    // 3b) render 复用探针：同 key 状态变化 / 顺序重排 / 还原，各记一次节点创建与 img.src 写入。
    const renderProbe = await cdp.evaluate(`(function () {
      if (!window.__dockPerf || typeof window.__dockPerf.renderProbe !== 'function') return null;
      return window.__dockPerf.renderProbe();
    })()`);
    if (renderProbe) log(`render probe: ${JSON.stringify(renderProbe)}`);
    else log('render probe: 不可用（dock.js 没有 __dockPerf.renderProbe）');

    // 4) 可选：键盘模式冒烟（走真实的 setKeyboardMode → markKbd → kbdMagnify）
    let keyboard = null;
    if (CHECK_UI) {
      keyboard = await cdp.evaluate(`(function () {
        if (!window.__dockPerf || typeof window.__dockPerf.kbdProbe !== 'function') return null;
        return window.__dockPerf.kbdProbe();
      })()`);
      log(`keyboard probe: ${JSON.stringify(keyboard)}`);

      // 托盘面板：真实点开 #btnTray，等渲染，读条目数/失败文案（不点击具体条目，避免操作真实托盘图标）。
      // trayList(true) 在真实应用里约 500ms，隔离实例首调可能更慢；轮询最多 8s，别用固定 1.5s 误判为“空”。
      await cdp.evaluate(`(function () { var btn = document.getElementById('btnTray'); if (btn) btn.click(); return true; })()`);
      const trayStartedAt = Date.now();
      let tray = null;
      for (let i = 0; i < 40; i += 1) {
        tray = await cdp.evaluate(`(function () {
          var grid = document.getElementById('trayGrid');
          var fail = document.querySelector('#trayGrid .tray-fail');
          var hint = document.querySelector('#trayGrid .tray-hint');
          return {
            items: document.querySelectorAll('#trayGrid .tray-item').length,
            badges: document.querySelectorAll('#trayGrid .tray-badge').length,
            fail: fail ? fail.textContent : '',
            hint: hint ? hint.textContent : '',
            open: !!(document.getElementById('trayPanel') || {}).classList && document.getElementById('trayPanel').classList.contains('open')
          };
        })()`);
        if (tray && (tray.items > 0 || tray.fail)) break;
        await sleep(200);
      }
      const trayElapsedMs = Date.now() - trayStartedAt;
      await cdp.evaluate(`(function () { var btn = document.getElementById('closeTray'); if (btn) btn.click(); return true; })()`);
      await sleep(300);
      // 二次打开：面板必须直接用缓存的 trayCache 立即渲染出条目（不能先清空/回到“正在读取托盘图标…”）。
      const trayReopen = await cdp.evaluate(`(function () {
        var btn = document.getElementById('btnTray');
        if (btn) btn.click();
        var grid = document.getElementById('trayGrid');
        var hint = grid.querySelector('.tray-hint');
        return {
          items: grid.querySelectorAll('.tray-item').length,
          badges: grid.querySelectorAll('.tray-badge').length,
          hint: hint ? hint.textContent : '',
          open: document.getElementById('trayPanel').classList.contains('open')
        };
      })()`);
      await sleep(500);
      await cdp.evaluate(`(function () { var btn = document.getElementById('closeTray'); if (btn) btn.click(); return true; })()`);
      await sleep(200);
      log(`tray probe (${trayElapsedMs}ms): ${JSON.stringify(tray)}`);
      log(`tray reopen (sync after click): ${JSON.stringify(trayReopen)}`);
      const expectedItems = makeTrayFixture().items.length;
      if (!tray || !tray.open || tray.items !== expectedItems || tray.fail || !trayReopen.open || trayReopen.items !== expectedItems) {
        throw new Error('托盘面板验收失败：' + JSON.stringify({ tray, trayReopen, expectedItems }));
      }
      trayResult = Object.assign({}, tray, { elapsedMs: trayElapsedMs, reopen: trayReopen });
    }

    // 5) 截图（可选，只截 Dock 条本身，用来对比改前/改后视觉）
    const shots = [];
    if (SHOT_DIR) {
      const bar = geometry.bar;
      const clip = {
        x: Math.max(0, Math.round(bar.x)),
        y: Math.max(0, Math.round(bar.y)),
        width: Math.max(1, Math.round(Math.min(bar.width, geometry.viewport.width - Math.max(0, bar.x)))),
        height: Math.max(1, Math.round(Math.min(bar.height, geometry.viewport.height - Math.max(0, bar.y))))
      };
      await movePointerOut(cdp, geometry);
      await sleep(350);
      shots.push(await capture(cdp, clip, path.join(SHOT_DIR, `${LABEL}-rest.png`)));
      const hoverX = Math.round((geometry.firstLeft + geometry.lastRight) / 2);
      await dispatchMove(cdp, hoverX, Math.round(geometry.rowCenterY));
      await sleep(400);
      shots.push(await capture(cdp, clip, path.join(SHOT_DIR, `${LABEL}-hover.png`)));
      await movePointerOut(cdp, geometry);
      await sleep(250);
      log(`screenshots: ${shots.join(', ')}`);
    }

    const pageErrors = await cdp.evaluate('window.__dockErrors || []');
    // 让收集到的运行时事件收尾（异步异常/日志可能在最后一帧才到）。
    await sleep(300);
    const errors = classifyErrors(cdp.events, pageErrors);
    log(`console errors: total=${errors.total} (exceptions=${errors.exceptions.length}, console=${errors.consoleErrors.length}, log=${errors.logErrors.length}, page=${errors.pageErrors.length})`);

    const result = {
      label: LABEL,
      attempt,
      ok: true,
      generatedAt: new Date().toISOString(),
      port: PORT,
      electronPid: child.pid,
      isolatedState: stateDir,
      dockItemCount: geometry.count,
      viewport: geometry.viewport,
      idle,
      move: Object.assign({}, move, {
        dispatchedMoves: sweep.sent,
        sweepElapsedMs: sweep.elapsedMs,
        sweepFrom: sweep.from,
        sweepTo: sweep.to,
        sweepY: sweep.y
      }),
      magnify: bench,
      render: renderProbe,
      regionsIpc,
      keyboard,
      tray: CHECK_UI ? trayResult : null,
      trayFixture: CHECK_UI ? makeTrayFixture().items.length : null,
      errors,
      screenshots: shots
    };
    return result;
  } finally {
    if (cdp) {
      try { cdp.ws.close(); } catch { /* ignore */ }
      await sleep(150);
    }
    if (child && child.pid) {
      try {
        execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        log(`taskkill pid ${child.pid} done`);
      } catch (error) {
        log(`taskkill pid ${child.pid} failed: ${error.message}`);
      }
    }
    await sleep(700);
    if (childState.exited == null && child && child.pid) {
      // 等待进程真正退出，避免端口被残留进程占住导致下一次尝试失败。
      for (let i = 0; i < 20; i += 1) {
        if (childState.exited) break;
        await sleep(100);
      }
    }
    if (childState.exited == null) log('warning: electron 可能仍在退出中');
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
}

let lastError = null;
for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
  log(`attempt ${attempt}/${ATTEMPTS} (label=${LABEL}, port=${PORT})`);
  try {
    const result = await measure(attempt);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (error) {
    lastError = error;
    log(`attempt ${attempt} failed: ${error && error.stack ? error.stack : error}`);
    await sleep(1500);
  }
}
console.error(`[dock-frames] 全部 ${ATTEMPTS} 次尝试失败：${lastError && lastError.message}`);
process.exit(1);
