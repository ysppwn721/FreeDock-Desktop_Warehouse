import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9356;
const EXE = path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = (mode, ...args) => {
  try { return execFileSync(EXE, [mode, ...args], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim(); }
  catch (e) { return 'ERR ' + e.message; }
};

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(path.join(ROOT, 'runtime', 'electron', 'electron.exe'),
  [path.join(ROOT, 'app'), '--safe', `--remote-debugging-port=${PORT}`],
  { cwd: ROOT, env, stdio: 'ignore' });
child.unref();

async function getList() {
  for (let i = 0; i < 60; i += 1) { try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { await sleep(400); } }
  return [];
}
const list = await getList();
const dockTarget = list.find((t) => /dock\.html/.test(t.url));
if (!dockTarget) { console.log('no dock target'); process.exit(2); }
const ws = new WebSocket(dockTarget.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let seq = 0; const pend = new Map();
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const call = (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};
const dockHidden = async () => JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden')})"));
await call('Runtime.enable'); await sleep(1500);

run('move', '850', '300'); await sleep(1200);
console.log('start (away):', await dockHidden());
run('move', '850', '967'); await sleep(1200);
console.log('lower area (y=967):', await dockHidden());
run('move', '850', '1000'); await sleep(1200);
console.log('mid dock area (y=1000):', await dockHidden());
run('move', '850', '1066'); await sleep(1200);
console.log('very bottom (y=1066):', await dockHidden());
run('move', '850', '700'); await sleep(1200);
console.log('away again:', await dockHidden());

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
run('show'); run('taskbar-hide');
process.exit(0);
