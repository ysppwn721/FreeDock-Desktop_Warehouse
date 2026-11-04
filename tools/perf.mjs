/**
 * 桌面仓库 · 性能与状态验证（CDP）
 * 用法：node tools/perf.mjs
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 9337;
const OUT = path.join(ROOT, 'screenshots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const ICON_PS = path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1');
const q = (m) => execFileSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ICON_PS, m], { encoding: 'utf8', windowsHide: true }).trim();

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
const call = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};

await call('Runtime.enable');
await call('Page.enable');
await sleep(2600);

const click = (label) => `(function(){var n=[].slice.call(document.querySelectorAll('#navBase .nav-item')).filter(function(x){var t=x.querySelector('.nav-label');return t&&t.textContent.trim()==='${label}'})[0]; if(n) n.click();})()`;

async function measure(label, action) {
  const r = await ev(`(async function(){
    var t0=performance.now();
    ${action}
    var t1=performance.now();
    await new Promise(function(res){requestAnimationFrame(function(){requestAnimationFrame(res)})});
    var t2=performance.now();
    return {sync:Math.round((t1-t0)*10)/10, frame:Math.round((t2-t0)*10)/10, tiles:document.querySelectorAll('.tile').length};
  })()`);
  console.log(label, JSON.stringify(r));
  return r;
}

// 复用验证：给一个 tile 打标记，切走再切回，标记还在说明 DOM 复用了
const marker = await ev(`(function(){
  var t=document.querySelector('.tile'); if(!t) return false;
  t.dataset.__marker='keep';
  return true
})()`);
await measure('切到 快捷方式', click('快捷方式'));
await measure('切到 文件夹', click('文件夹'));
await measure('切到 文件', click('文件'));
await measure('切回 全部', click('全部'));
const reused = await ev("!!document.querySelector('.tile[data-__marker=keep]')");
console.log('DOM 复用:', marker && reused);

console.log('--- 第二轮回切（热态）---');
await measure('热切 快捷方式', click('快捷方式'));
await measure('热切 文件夹', click('文件夹'));
await measure('热切 文件', click('文件'));
await measure('热切 全部', click('全部'));

// 搜索性能
await measure('搜索 pwn', `(function(){var i=document.querySelector('#searchInput');i.value='pwn';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
await measure('清空搜索', `(function(){var i=document.querySelector('#searchInput');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);

// 透明度检查
const tint = await ev("getComputedStyle(document.documentElement).getPropertyValue('--tint-op')");
console.log('--tint-op:', tint);

// 截图前把鼠标移出面板，避免原生 tooltip 入镜
try { execFileSync(PS, ['-NoProfile','-NonInteractive','-Command','Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(8,8)'], { windowsHide: true, timeout: 10000 }); } catch {}
await sleep(600);
const shot = await call('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync(path.join(OUT, '预览-主面板.png'), Buffer.from(shot.result.data, 'base64'));
console.log('screenshot updated');

try { ws.close(); } catch { /* ignore */ }
try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
await sleep(500);
try { q('show'); } catch { /* ignore */ }
process.exit(0);
