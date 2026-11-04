import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 真实应用的托盘恢复端到端测试：
 * 先像“隐藏到托盘”那样把 QQ 藏起来，再走 Dock 的打开逻辑（window.dock.open），
 * 期望 main 检测到“有窗口但全隐藏”后调用 tray-click，让 QQ 自己恢复窗口。
 *
 * 用法：先用 --remote-debugging-port=9223 启动真实应用，再 node tools/dock-tray-e2e.mjs
 */
const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const PORT = Number(process.env.PORT || 9223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

function psFile(script, args) {
  return execFileSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'app', 'tools', script), ...args],
    { windowsHide: true, timeout: 20000 }).toString().trim();
}

async function getList() {
  for (let i = 0; i < 40; i += 1) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { /* wait */ }
    await sleep(400);
  }
  return [];
}

function connect(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      let seq = 0;
      const pend = new Map();
      ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
      resolve({
        call: (method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); }),
        ws,
      });
    };
    ws.onerror = reject;
  });
}

const list = await getList();
const dockTarget = list.find((t) => /dock\.html/.test(t.url));
if (!dockTarget) { console.log('NO_DOCK_TARGET', list.map((t) => t.url)); process.exit(2); }

const dock = await connect(dockTarget.webSocketDebuggerUrl);
await dock.call('Runtime.enable');
await sleep(800);
const ev = async (expr) => {
  const r = await dock.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) return { error: r.result.exceptionDetails.exception && r.result.exceptionDetails.exception.description };
  return r.result && r.result.result ? r.result.result.value : undefined;
};

const items = await ev('window.dock.getItems()');
const qq = (items || []).find((it) => /qq|腾讯/i.test(`${it.title} ${it.path}`));
if (!qq) { console.log('NO_QQ_ITEM', JSON.stringify(items)); process.exit(3); }
console.log('QQ item:', JSON.stringify({ title: qq.title, path: qq.path }));

const hwnd = 592880;
console.log('hide  =>', psFile('hide-window.ps1', ['-Hwnd', String(hwnd), '-Cmd', '0']));
const opened = await ev(`window.dock.open(${JSON.stringify(qq.path)})`);
console.log('open  =>', JSON.stringify(opened));
await sleep(1500);
console.log('after =>', psFile('hide-window.ps1', ['-Hwnd', String(hwnd), '-Query']));

// 截图确认是真正的 QQ 窗口（输入框有光标、联系人列表是最新的）
execFileSync(PS, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
  `Add-Type -AssemblyName System.Windows.Forms,System.Drawing;` +
  `$b=[System.Windows.Forms.SystemInformation]::VirtualScreen;` +
  `$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height;` +
  `$g=[System.Drawing.Graphics]::FromImage($bmp);` +
  `$g.CopyFromScreen($b.Left,$b.Top,0,0,$bmp.Size);` +
  `$bmp.Save('${path.join(ROOT, 'screenshots', '_tray-e2e.png').replace(/\\/g, '\\\\')}',[System.Drawing.Imaging.ImageFormat]::Png);` +
  `$g.Dispose();$bmp.Dispose()`], { windowsHide: true, timeout: 20000 });

try { dock.ws.close(); } catch { /* ignore */ }
console.log('saved screenshots/_tray-e2e.png');
