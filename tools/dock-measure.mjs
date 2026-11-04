import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9352;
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
console.log(JSON.stringify(await ev(`(function(){
  var bar=document.getElementById('dock');
  var br=bar.getBoundingClientRect();
  var sys=document.getElementById('btnMenu');
  var sr=sys.getBoundingClientRect();
  return {innerWidth: window.innerWidth, barW: Math.round(br.width), barLeft: Math.round(br.left), barRight: Math.round(br.right), sysRight: Math.round(sr.right), scrollW: bar.scrollWidth};
})()`), null, 2));

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
execFileSync(path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe'), ['show'], { windowsHide: true });
execFileSync(path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe'), ['taskbar-show'], { windowsHide: true });
process.exit(0);
