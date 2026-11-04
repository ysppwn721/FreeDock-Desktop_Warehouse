/**
 * Dock v2 集成验收脚本。
 *
 * 目的：不碰正在运行的实例，用 app 自带的隔离回归模式起一个临时实例：
 *   --integration-test + --test-state=<临时目录>
 * 这两个开关会把 STATE_ROOT（data/logs/electron-profile）整体搬到临时目录，
 * 因此既能绕开单实例锁，也不会覆盖正在运行的实例的数据和日志。
 * 临时实例会使用 app/bin/DesktopIcons-next.exe，也不隐藏任务栏/桌面图标。
 *
 * 通过 CDP 直接调 Dock 渲染层暴露的 window.dock API，端到端量：
 *   1) 托盘清单（tray-list）→ 条目数、图标非空数、首次耗时、缓存耗时
 *   2) 托盘面板渲染后的 DOM 计数（图标数、img 数、破图数）
 *   3) Dock 条几何（有没有被改坏）
 *   4) 临时实例日志里的关键行（有没有走常驻助手、托盘拉取耗时）
 *
 * 收尾：taskkill 临时实例 + 恢复桌面图标与任务栏。
 *
 * 用法：node tools/verify-dock-v2.mjs [--port=9354] [--clicks] [--keep]
 *   --clicks  额外真点一次托盘里第 0 个图标（默认不点，避免误开窗口）
 *   --keep    跑完不删临时目录（排错用）
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const args = process.argv.slice(2);
const PORT = Number((args.find((a) => a.startsWith('--port=')) || '').split('=')[1] || 9354);
const DO_CLICK = args.includes('--clicks');
const KEEP = args.includes('--keep');
const STATE = path.join(ROOT, 'data', 'tmp', 'verify-state');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

fs.rmSync(STATE, { recursive: true, force: true });
fs.mkdirSync(path.join(STATE, 'data'), { recursive: true });
fs.writeFileSync(
  path.join(STATE, 'data', 'settings.json'),
  JSON.stringify(
    {
      dockAutoHide: false,
      dockReplaceTaskbar: false,
      dockMagnify: true,
      dockIconSize: 48,
      trayPanel: 'custom',
      hideDesktopIcons: false,
      dockDisplay: 'primary',
      dockFollowCursor: false,
    },
    null,
    2,
  ),
);

const exe = path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  path.join(ROOT, 'runtime', 'electron', 'electron.exe'),
  [path.join(ROOT, 'app'), '--integration-test', `--test-state=${STATE}`, `--remote-debugging-port=${PORT}`],
  { cwd: ROOT, env, stdio: 'ignore' },
);
child.unref();

async function targets() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      if (list.some((t) => /dock\.html/.test(t.url))) return list;
    } catch { /* wait */ }
    await sleep(300);
  }
  return [];
}

function finish(code) {
  try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
  try { execFileSync(exe, ['show'], { windowsHide: true, stdio: 'ignore' }); } catch { /* ignore */ }
  try { execFileSync(exe, ['taskbar-show'], { windowsHide: true, stdio: 'ignore' }); } catch { /* ignore */ }
  if (!KEEP) {
    try { fs.rmSync(STATE, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  process.exit(code);
}

const list = await targets();
const dockTarget = list.find((t) => /dock\.html/.test(t.url));
if (!dockTarget) {
  console.log(JSON.stringify({ ok: false, error: '临时实例没有起来（检查 --test-state 与端口占用）' }));
  finish(2);
}

const ws = new WebSocket(dockTarget.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const call = (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
async function ev(expr) {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) {
    return { __error: (r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description) || 'exception' };
  }
  return r.result && r.result.result ? r.result.result.value : undefined;
}

await call('Runtime.enable');
await sleep(1500);

const report = { ok: true, port: PORT };

// 1) Dock 几何
report.geometry = await ev(`(function(){
  var bar = document.getElementById('dock');
  if (!bar) return { error: 'no #dock' };
  var r = bar.getBoundingClientRect();
  return { items: document.querySelectorAll('.dock-item').length,
           bar: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
           viewport: [window.innerWidth, window.innerHeight] };
})()`);

// 2) 托盘清单：首次（走系统弹层）与缓存
report.tray = await ev(`(async function(){
  var out = {};
  var t0 = performance.now();
  var first = await window.dock.trayList(true);
  out.firstMs = Math.round(performance.now() - t0);
  out.ok = !!(first && first.ok);
  out.count = first && first.items ? first.items.length : 0;
  out.withIcon = first && first.items ? first.items.filter(function(i){ return i.icon && i.icon.indexOf('data:image') === 0; }).length : 0;
  out.src = first && first.src;
  out.names = first && first.items ? first.items.map(function(i){ return i.n; }) : [];
  out.sample = first && first.items ? first.items.slice(0, 3).map(function(i){ return { i: i.i, n: i.n, label: i.label, iconLen: (i.icon || '').length }; }) : [];
  var t1 = performance.now();
  var cached = await window.dock.trayList(false);
  out.cachedMs = Math.round(performance.now() - t1);
  out.cachedOk = !!(cached && cached.ok);
  out.cachedCount = cached && cached.items ? cached.items.length : 0;
  return out;
})()`);

// 3) 弹层撑高：popover 开关必须让窗口长高，否则面板会被收起态窗口裁掉
report.popover = await ev(`(async function(){
  var out = { before: window.innerHeight };
  if (!window.dock || typeof window.dock.setPopover !== 'function') { out.error = 'no setPopover'; return out; }
  await window.dock.setPopover(true, true);
  await new Promise(function(r){ setTimeout(r, 320); });
  out.open = window.innerHeight;
  await window.dock.setPopover(false);
  await new Promise(function(r){ setTimeout(r, 320); });
  out.closed = window.innerHeight;
  return out;
})()`);

// 4) 面板渲染后的 DOM 计数
report.panel = await ev(`(async function(){
  var btn = document.getElementById('btnTray');
  if (!btn) return { error: 'no #btnTray' };
  btn.click();
  await new Promise(function(r){ setTimeout(r, 300); });
  var openHeight = window.innerHeight;
  var openPanel = document.getElementById('trayPanel') || document.querySelector('.tray-panel');
  var out = { openHeight: openHeight, windowHeight: 0 };
  if (openPanel) {
    var or = openPanel.getBoundingClientRect();
    out.openRect = [Math.round(or.left), Math.round(or.top), Math.round(or.width), Math.round(or.height)];
    out.clippedAtOpen = or.top < 0;
    out.openItems = document.querySelectorAll('.tray-item').length;
  }
  await new Promise(function(r){ setTimeout(r, 1200); });
  var items = document.querySelectorAll('.tray-item');
  var imgs = document.querySelectorAll('.tray-item img.tray-icon');
  var badges = document.querySelectorAll('.tray-item .tray-badge');
  var panel = document.getElementById('trayPanel') || document.querySelector('.tray-panel');
  out.items = items.length;
  out.imgs = imgs.length;
  out.initialBadges = badges.length - imgs.length;
  out.brokenImgs = 0;
  out.panelOpen = !!panel && /(^|\s)open(\s|$)/.test(panel.className || '');
  out.windowHeight = window.innerHeight;
  for (var i = 0; i < imgs.length; i += 1) {
    if (!imgs[i].complete || !imgs[i].naturalWidth) out.brokenImgs += 1;
  }
  out.titles = Array.prototype.slice.call(items, 0, 4).map(function (n) { return n.title; });
  if (panel) {
    var pr = panel.getBoundingClientRect();
    out.panelRect = [Math.round(pr.left), Math.round(pr.top), Math.round(pr.width), Math.round(pr.height)];
    out.clipped = pr.top < 0;
  }
  return out;
})()`);

if (DO_CLICK && report.tray && report.tray.ok && report.tray.count) {
  report.click = await ev(`(async function(){
    var t0 = performance.now();
    var res = await window.dock.trayClick(0, '');
    return { ms: Math.round(performance.now() - t0), res: res };
  })()`);
}

// 4) 主进程日志里的关键行
try {
  const logPath = path.join(STATE, 'logs', 'main.log');
  const tail = fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean);
  report.logLines = tail.length;
  report.log = tail.filter((line) => /tray list:|native helper|tray callback|dock open:|tray cache warmed|perf 10s/.test(line)).slice(-14);
  report.errors = tail.filter((line) => /error|throw|ETIMEDOUT|timeout/i.test(line)).slice(-8);
} catch { /* ignore */ }

console.log(JSON.stringify(report, null, 2));
try { ws.close(); } catch { /* ignore */ }
finish(report.ok ? 0 : 1);
