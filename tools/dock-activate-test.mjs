import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9345;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
console.log('targets:', list.map((t) => t.url).join(' | '));
const dockTarget = list.find((t) => /dock\.html/.test(t.url));
if (!dockTarget) { console.log('no dock target'); process.exit(2); }

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      let seq = 0;
      const pend = new Map();
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
      resolve({
        call: (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); }),
        ws
      });
    };
    ws.onerror = reject;
  });
}

const dock = await connect(dockTarget.webSocketDebuggerUrl);
await dock.call('Runtime.enable');
await sleep(1500);
const evalIn = async (conn, expr) => {
  const r = await conn.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};
const items = await evalIn(dock, `[].slice.call(document.querySelectorAll('.dock-item')).map(function(el){return {title:el.title, path:el.dataset.path}})`) || [];
console.log('dock items:', JSON.stringify(items, null, 2));

const edge = items.find((it) => /edge|chrome|浏览器/i.test(it.title));
if (edge) {
  const res = await evalIn(dock, `window.dock.open(${JSON.stringify(edge.path)})`);
  console.log('open result:', JSON.stringify(res));
  await sleep(1200);
} else {
  console.log('no browser item found');
}

try { dock.ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
try {
  execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1'), 'show'],
    { windowsHide: true, timeout: 20000 });
} catch { /* ignore */ }
try {
  execFileSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1'), 'taskbar-show'],
    { windowsHide: true, timeout: 20000 });
} catch { /* ignore */ }
process.exit(0);
