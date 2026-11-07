// Verify composed pixels, not only renderer callbacks. Uses disposable forms.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2]) || 9222;
const helper = process.argv.includes('--next-helper') ? 'DesktopIcons-next.exe' : 'DesktopIcons.exe';
const native = (mode, ...args) => execFileSync(path.join(root, 'app/bin', helper), [mode, ...args.map(String)], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
const original = JSON.parse(native('shell-context'));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
let page;
for (let i = 0; i < 100 && !page; i++) {
  page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.url.endsWith('/topbar.html'));
  if (!page) await pause(100);
}
assert.ok(page, 'Enable the top bar and the temporary debug port');
const ws = new WebSocket(page.webSocketDebuggerUrl), pending = new Map(); let sequence = 0;
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
ws.onmessage = e => { const m = JSON.parse(e.data), callback = pending.get(m.id); if (callback) { pending.delete(m.id); callback(m); } };
const evaluate = (socket, expression) => new Promise((resolve, reject) => {
  const id = ++sequence;
  pending.set(id, m => m.error || m.result?.exceptionDetails ? reject(new Error(JSON.stringify(m))) : resolve(m.result.result.value));
  socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
});
const ev = expression => evaluate(ws, expression);
const dockPage = (await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()).find(p => p.url.endsWith('/dock.html'));
const dockSocket = new WebSocket(dockPage.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { dockSocket.onopen = resolve; dockSocket.onerror = reject; });
dockSocket.onmessage = ws.onmessage;
const results = [];
async function waitTiming(hwnd, source) {
  for (let i = 0; i < 100; i++) {
    const s = await ev('window.topbar.animationState()');
    if (s.stats.last?.h === hwnd && (!source || s.stats.last.source === source)) return s.stats.last;
    await pause(20);
  }
  return null;
}
try {
  let state;
  for (let i = 0; i < 100; i++) {
    state = await ev('window.topbar.animationState()');
    if (state.eventsReady && !state.motionReduced) break;
    await pause(100);
  }
  assert.ok(state.eventsReady && !state.motionReduced, 'Animation enabled and native watcher ready');
  const exe = path.join(root, 'data/tmp/GenieTimingProbe.exe');
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', '/target:exe', `/out:${exe}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', `/win32manifest:${path.join(root, 'app/tools/app.manifest')}`, path.join(root, 'tools/genie-timing-probe.cs')], { windowsHide: true });
  for (const mode of ['system', 'menu', 'restore']) {
    const sheet = path.join(root, `data/tmp/genie-${mode}-timing.png`);
    let buffer = '', report, action, timingPromise;
    const child = spawn(exe, [sheet, mode], { cwd: root, windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      buffer += chunk; const lines = buffer.split('\n'); buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const value = JSON.parse(line.trim());
        if (value.event === 'request-minimize') {
          timingPromise = waitTiming(value.h);
          if (mode === 'menu' || mode === 'restore') action = ev(`window.topbar.action('minimize',${value.h},false)`);
        }
        else if (value.event === 'request-restore') {
          timingPromise = waitTiming(value.h, 'dock-restore');
          action = evaluate(dockSocket, 'window.dock.open(' + JSON.stringify(exe) + ',false,false)');
        }
        else report = value;
      }
    });
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error('Timing probe timeout')); }, 15000);
      child.once('error', reject); child.once('exit', code => { clearTimeout(timer); resolve(code); });
    });
    assert.equal(code, 0, JSON.stringify(report)); assert.ok(report?.frames);
    fs.writeFileSync(path.join(root, `data/tmp/genie-${mode}-probe.json`), JSON.stringify(report, null, 2));
    if (action) { const r = await action; assert.ok(r.ok && r.animated, JSON.stringify(r)); }
    const { frames } = report;
    if (mode === 'restore') {
      const first = frames.findIndex(f => !f.iconic), final = frames.at(-1).palePixels;
      assert.ok(first > 0 && first < frames.length - 2 && final > 5000, 'Minimized target expands and restores');
      assert.ok(frames[0].palePixels < final * .1, 'Restore begins at the Dock');
      assert.ok(frames[first].palePixels > final * .8, 'Complete proxy covers the native restore handoff');
      assert.ok(frames.some(f => f.iconic && f.palePixels > final * .25), 'Visible expansion precedes native restore');
      for (let i = 1; i < frames.length; i++) assert.ok(frames[i - 1].palePixels - frames[i].palePixels < final * .12, 'Restore must not disappear midway');
    } else {
      const first = frames.findIndex(f => f.iconic);
      const initial = Math.max(...frames.slice(0, first).map(f => f.palePixels));
      assert.ok(first > 0 && first < frames.length - 3 && initial > 5000, 'Target visible and actually minimized');
      assert.ok(frames[first].palePixels > initial * .5, 'No empty frame when the native window disappears');
      for (let i = first + 1; i < frames.length; i++)
        assert.ok(frames[i].palePixels - frames[i - 1].palePixels < initial * .12, 'No late replay or duplicate shrink: ' + JSON.stringify(frames.slice(i - 1, i + 1)));
      assert.ok(frames.at(-1).palePixels < initial * .05, 'Animation fully leaves the screen');
    }
    const timing = await timingPromise;
    assert.ok(timing, 'Prepared animation actually triggered for this window');
    assert.equal(timing.h, report.h); assert.equal(timing.source, mode === 'restore' ? 'dock-restore' : mode === 'system' ? 'system-minimize' : 'dock-menu');
    results.push({ mode, sheet, timing, frames });
    console.log(`[pass] ${mode}: continuous pixels, no late replay, overlay released`);
  }
  fs.writeFileSync(path.join(root, 'data/tmp/genie-timing-regression.json'), JSON.stringify({ ok: true, results }, null, 2));
} finally {
  ws.close();
  dockSocket.close();
  if (original.h && !original.own && !original.desktop) native('focus', original.h);
}
