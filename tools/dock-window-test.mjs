import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9346;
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
if (!dockTarget) { console.log('no dock target', list.map((t) => t.url)); process.exit(2); }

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
const ev = async (expr) => {
  const r = await dock.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};

const found = await ev(`(function(){
  var items=[].slice.call(document.querySelectorAll('.dock-item'));
  var el=items.filter(function(x){return /edge/i.test(x.title)})[0];
  if(!el) return {ok:false, titles: items.map(function(x){return x.title})};
  el.dispatchEvent(new MouseEvent('mouseenter', {bubbles:false}));
  return {ok:true, title: el.title};
})()`);
console.log('hover:', JSON.stringify(found));
await sleep(1500);
const state = await ev(`(function(){
  var pop=document.getElementById('windowList');
  return { innerHeight: window.innerHeight, open: !!(pop&&pop.classList.contains('open')), rows: pop?pop.querySelectorAll('.dock-win').length:0, head: pop&&pop.querySelector('.dock-popover-head')?pop.querySelector('.dock-popover-head').textContent:'' };
})()`);
console.log('popover state:', JSON.stringify(state));

const shot = await dock.call('Page.captureScreenshot', { format: 'png' });
if (shot.result && shot.result.data) { (await import('node:fs')).writeFileSync('C:\\Users\\Administrator\\Desktop\\桌面整理大师\\screenshots\\预览-Dock窗口.png', Buffer.from(shot.result.data, 'base64')); console.log('saved 预览-Dock窗口.png'); }
const click = await ev(`(function(){
  var row=document.querySelector('.dock-win');
  if(!row) return {ok:false};
  var title=row.querySelector('.dock-win-title').textContent;
  row.dispatchEvent(new MouseEvent('click',{bubbles:true}));
  return {ok:true, title:title};
})()`);
console.log('click row:', JSON.stringify(click));
await sleep(1000);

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
