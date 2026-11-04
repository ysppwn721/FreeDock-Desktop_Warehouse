import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = 9354;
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

console.log('volume before:', run('volume-get'));
run('move', '850', '1000');
await sleep(1000);
console.log('click volume:', JSON.stringify(await ev("(function(){var b=document.getElementById('btnVolume'); if(!b) return 'no button'; b.click(); return 'clicked';})()")));
await sleep(1200);
console.log('state:', JSON.stringify(await ev("({h: window.innerHeight, open: document.getElementById('volumePanel').classList.contains('open'), slider: document.getElementById('volSlider').value, label: document.getElementById('volValue').textContent, mute: document.getElementById('volMute').textContent, battery: document.getElementById('dockBattery').textContent})")));
console.log('set slider 35:', JSON.stringify(await ev("(function(){var s=document.getElementById('volSlider'); s.value='35'; s.dispatchEvent(new Event('input',{bubbles:true})); return s.value;})()")));
await sleep(700);
console.log('volume after set:', run('volume-get'));
console.log('click mute:', JSON.stringify(await ev("(function(){document.getElementById('volMute').click(); return 'clicked';})()")));
await sleep(700);
console.log('volume after mute:', run('volume-get'), 'label:', JSON.stringify(await ev("document.getElementById('volMute').textContent")));
const shot = await call('Page.captureScreenshot', { format: 'png' });
if (shot.result && shot.result.data) {
  fs.writeFileSync(path.join(ROOT, 'screenshots', '预览-音量面板.png'), Buffer.from(shot.result.data, 'base64'));
  console.log('saved 预览-音量面板.png');
}
// 恢复原状态：0% + 静音
run('volume-set', '0');
if (run('volume-mute', 'toggle').startsWith('OK,0')) run('volume-mute', 'toggle');
console.log('restored:', run('volume-get'));

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
run('show');
run('taskbar-hide');
process.exit(0);
