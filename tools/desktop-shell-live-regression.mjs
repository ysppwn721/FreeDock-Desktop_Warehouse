// Requires the running app with --debug-port=9222. Checks real AppBar/tray-host
// interoperability and restores all tested settings in finally.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2]) || 9222;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sessions = [], checks = [];
const native = mode => execFileSync(path.join(root, 'app/bin/DesktopIcons.exe'), [mode], { encoding: 'utf8', windowsHide: true, timeout: 8000 }).trim();
const area = () => JSON.parse(native('workarea-query'));
async function connect(name) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const target = list.find(t => t.url.endsWith('/' + name)); if (!target) throw new Error('Missing ' + name);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0; const pending = new Map();
  ws.onmessage = event => { const m = JSON.parse(event.data); const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
  const call = (method, params) => new Promise((resolve, reject) => { const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')); }, 30000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params })); });
  const ev = async expression => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const session = { ws, ev, call }; sessions.push(session); return session;
}
let panel, original;
try {
  panel = await connect('index.html');
  original = await panel.ev('window.vault.getSettings()');
  assert.equal(original.dockReplaceTaskbar, true, 'Run in replacement mode');
  assert.equal(original.topbarEnabled, true, 'Enable topbar before this check');
  const bar = await connect('topbar.html');
  await panel.ev('window.vault.hidePanel()');
  const patch = value => panel.ev(`window.vault.updateSettings(${JSON.stringify(value)}).then(s=>({topbarEnabled:s.topbarEnabled,dockReplaceTaskbar:s.dockReplaceTaskbar,trayPanel:s.trayPanel}))`);
  for (let i = 0; i < 2; i++) {
    for (const enabled of [false, true]) {
      await patch({ topbarEnabled: enabled }); await pause(600);
      const samples = [];
      for (let j = 0; j < 5; j++) {
        const s = area(); samples.push(s.top);
        assert.equal(s.topbarInset > 0, enabled); assert.equal(s.top, s.topbarInset);
        assert.equal(s.bottom, s.height); assert.equal(native('taskbar-query'), 'HIDDEN');
        await pause(120);
      }
      assert.equal(new Set(samples).size, 1); checks.push({ enabled, samples });
    }
  }
  await patch({ dockReplaceTaskbar: false }); await pause(600);
  const normal = area(); assert.ok(normal.topbarInset > 0); assert.equal(normal.top, normal.topbarInset);
  assert.ok(normal.bottom < normal.height); assert.equal(native('taskbar-query'), 'SHOWN');
  checks.push({ normalTaskbar: normal });
  await patch({ dockReplaceTaskbar: true }); await pause(600);
  const replacement = area(); assert.equal(replacement.top, replacement.topbarInset); assert.ok(replacement.top > 0);
  assert.equal(replacement.bottom, replacement.height); assert.equal(native('taskbar-query'), 'HIDDEN');
  checks.push({ replacementTaskbar: replacement });
  await bar.ev('window.topbar.action("settings",0)');
  const until = Date.now() + 6000;
  while (!await panel.ev('!!document.getElementById("setTrayPanel")')) { if (Date.now() > until) throw new Error('Settings menu failed'); await pause(80); }
  await panel.ev('window.vault.hidePanel()');
  const saved = await panel.ev('window.vault.getSettings()');
  for (const field of ['dockPins', 'favorites', 'groups', 'hidden', 'trayPanel']) assert.deepEqual(saved[field], original[field]);
  const report = { ok: true, trayPanel: original.trayPanel, checks };
  fs.writeFileSync(path.join(root, 'data/tmp/desktop-shell-live.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (panel && original) await panel.ev(`window.vault.updateSettings(${JSON.stringify({ topbarEnabled: original.topbarEnabled, dockReplaceTaskbar: original.dockReplaceTaskbar, dockGenie: original.dockGenie, trayPanel: original.trayPanel })}).then(()=>true)`).catch(() => {});
  for (const s of sessions) s.ws.close();
}
