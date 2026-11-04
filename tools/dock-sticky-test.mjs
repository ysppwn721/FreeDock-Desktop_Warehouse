import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9349;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function ps(script) {
  try { return execFileSync(PS, ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).trim(); } catch (e) { return 'ERR ' + e.message; }
}
function moveTo(x, y) {
  ps(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${x},${y})`);
}
function clickAt(x, y) {
  const script = `
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class C { [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y); [DllImport("user32.dll")] public static extern void mouse_event(uint f,uint dx,uint dy,uint d,System.UIntPtr e); }'
[C]::SetCursorPos(${x},${y}) | Out-Null
Start-Sleep -Milliseconds 120
[C]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
[C]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
`;
  return ps(script);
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

moveTo(850, 1000);
await sleep(1200);
console.log('move to dock:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden'), h: window.innerHeight})")));

console.log('hover:', JSON.stringify(await ev(`(function(){
  var items=[].slice.call(document.querySelectorAll('.dock-item'));
  var el=items.filter(function(x){return /edge/i.test(x.title)})[0];
  if(!el) return {ok:false};
  el.dispatchEvent(new MouseEvent('mouseenter'));
  return {ok:true};
})()`)));
await sleep(1400);
console.log('popover:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden'), h: window.innerHeight, open: document.getElementById('windowList').classList.contains('open')})")));

clickAt(800, 400);
await sleep(1000);
console.log('after outside click:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden'), h: window.innerHeight, open: document.getElementById('windowList').classList.contains('open')})")));

moveTo(850, 300);
await sleep(1400);
console.log('after move away:', JSON.stringify(await ev("({hidden: document.body.classList.contains('hidden')})")));

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
ps(`& '${path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1')}' show`);
ps(`& '${path.join(ROOT, 'app', 'bin', 'DesktopIcons.exe')}' taskbar-show`);
process.exit(0);
