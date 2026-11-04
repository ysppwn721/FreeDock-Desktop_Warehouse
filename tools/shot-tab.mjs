/** 截取指定分栏：node tools/shot-tab.mjs <标签> <输出png> */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9341;
const label = process.argv[2] || '快捷方式';
const out = process.argv[3] || path.join(ROOT, 'screenshots', '预览-快捷方式.png');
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

await ev(`(function(){var n=[].slice.call(document.querySelectorAll('#navBase .nav-item')).filter(function(x){var t=x.querySelector('.nav-label');return t&&t.textContent.trim()==='${label}'})[0]; if(n)n.click();})()`);
await sleep(1000);
try {
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(8,8)'],
    { windowsHide: true, timeout: 10000 });
} catch { /* ignore */ }
await sleep(500);
const shot = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
console.log('saved', out);
try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(400);
try {
  execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1'), 'show'],
    { windowsHide: true, timeout: 25000 });
} catch { /* ignore */ }
process.exit(0);
