/** Dock 悬停放大验证：node tools/dock-test.mjs */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9342;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const child = spawn(path.join(ROOT, 'runtime', 'electron', 'electron.exe'),
  [path.join(ROOT, 'app'), '--safe', `--remote-debugging-port=${PORT}`],
  { cwd: ROOT, env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined }, stdio: 'ignore' });
child.unref();

let target;
for (let i = 0; i < 60; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
    target = list.find((t) => t.type === 'page' && /index/.test(t.url));
    if (target) break;
  } catch { /* wait */ }
  await sleep(400);
}
if (!target) { console.error('no target'); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pending = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
const call = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  return r.result && r.result.result ? r.result.result.value : undefined;
};
await call('Runtime.enable');
await call('Page.enable');
await sleep(2800);

const info = await ev(`(function(){
  var t=document.querySelectorAll('.tile')[2];
  var r=t.getBoundingClientRect();
  return {x:r.left+r.width/2, y:r.top+r.height/2, count:document.querySelectorAll('.tile').length};
})()`);
console.log('target tile center', JSON.stringify(info));

await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: Math.round(info.x), y: Math.round(info.y), button: 'none', buttons: 0, pointerType: 'mouse' });
await sleep(400);
const scales = await ev(`[].slice.call(document.querySelectorAll('.tile')).slice(0,7).map(function(t){return {s:t.style.getPropertyValue('--dock-scale')||'1', lift:t.style.getPropertyValue('--dock-lift')||'0'}})`);
console.log('dock scales:', JSON.stringify(scales));
const hit = await ev(`(function(){var t=document.querySelectorAll('.tile')[2];return getComputedStyle(t).transform})()`);
console.log('transform on hovered tile:', hit);

const shot = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(ROOT, 'screenshots', '预览-Dock.png'), Buffer.from(shot.result.data, 'base64'));
console.log('saved 预览-Dock.png');

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
for (const mode of ['show', 'taskbar-show']) {
  try {
    execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1'), mode],
      { windowsHide: true, timeout: 25000 });
  } catch { /* ignore */ }
}
process.exit(0);
