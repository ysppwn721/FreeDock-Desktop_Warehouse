import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9351;
const EXE = path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function run(mode, ...args) {
  try { return execFileSync(EXE, [mode, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim(); }
  catch (e) { return 'ERR ' + e.message; }
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(path.join(ROOT, 'runtime', 'electron', 'electron.exe'),
  [path.join(ROOT, 'app'), '--safe', `--remote-debugging-port=${PORT}`],
  { cwd: ROOT, env, stdio: 'ignore' });
child.unref();

async function getList() {
  for (let i = 0; i < 60; i += 1) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { /* wait */ }
    await sleep(400);
  }
  return [];
}
const list = await getList();
const dockTarget = list.find((t) => /dock\.html/.test(t.url));
if (!dockTarget) { console.log('no dock target'); process.exit(2); }
const ws = new WebSocket(dockTarget.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0;
const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const call = (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};
await call('Runtime.enable');
await sleep(1500);

console.log('move ->', run('move', '850', '1000'));
await sleep(1000);
console.log('dock:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden')})")));
console.log('click tray:', await ev("(function(){var b=document.getElementById('btnTray'); if(!b) return 'no button'; b.click(); return 'clicked';})()"));
await sleep(2200);
const state = run('tray-state');
console.log('flyout:', state);
const m = /VISIBLE,(-?\d+),(-?\d+),(\d+),(\d+)/.exec(state);
if (m) {
  const cx = Math.round(Number(m[1]) + Number(m[3]) / 2);
  const cy = Math.round(Number(m[2]) + Number(m[4]) / 2);
  console.log('move into flyout', cx, cy, run('move', String(cx), String(cy)));
  await sleep(1200);
  console.log('dock over flyout:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden')})")));
  console.log('click outside:', run('click', '800', '400'));
  await sleep(1200);
  console.log('flyout after outside:', run('tray-state'));
  console.log('dock after outside:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden')})")));
}

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
run('show');
run('taskbar-show');
process.exit(0);
