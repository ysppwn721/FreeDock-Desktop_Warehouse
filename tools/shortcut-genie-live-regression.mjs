// Real Store shortcut -> running app -> rendered animation. Restores window/focus;
// does not change user settings. Run against the app's temporary debug port.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2]) || 9222, name = process.argv[3] || 'ChatGPT';
const native = (mode, ...args) => execFileSync(path.join(root, 'app/bin/DesktopIcons.exe'), [mode, ...args.map(String)], { encoding: 'utf8', windowsHide: true, timeout: 5000 }).trim();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const sessions = [], checks = [];
let dock, target, original, panel, saved, area;
async function until(fn, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const r = await fn(); if (r) return r; await pause(30); }
  throw new Error('Timeout: ' + label);
}
async function connect(name) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  const page = list.find(t => t.url.endsWith('/' + name));
  assert.ok(page, 'Missing page ' + name);
  const ws = new WebSocket(page.webSocketDebuggerUrl), pending = new Map(); let sequence = 0;
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = event => { const m = JSON.parse(event.data), p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } };
  const ev = expression => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => reject(new Error('CDP timeout')), 10000);
    pending.set(id, { timer, reject, resolve: r => r.exceptionDetails ? reject(new Error(r.exceptionDetails.text)) : resolve(r.result.value) });
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
  });
  const session = { ws, ev }; sessions.push(session); return session;
}
try {
  original = JSON.parse(native('shell-context'));
  area = JSON.parse(native('workarea-query'));
  dock = await connect('dock.html'); panel = await connect('index.html');
  const bar = await connect('topbar.html'), genie = await connect('genie.html');
  saved = await panel.ev('window.vault.getSettings()');
  assert.equal(saved.dockGenie, true);
  const items = await dock.ev('window.dock.getItems()');
  const item = items.find(i => i.pinned && i.name.toLowerCase() === name.toLowerCase());
  assert.ok(item && item.appId && item.windows.length === 1, 'Need a pinned Store app with one running window');
  target = item.windows[0];
  assert.equal(items.filter(i => i.windows.some(w => w.h === target.h)).length, 1, 'No duplicate unpinned app');
  checks.push({ name: 'Store shortcut matches running window', appId: item.appId, h: target.h });
  await panel.ev('window.vault.hidePanel()');
  const activate = async () => {
    await pause(500);
    if (JSON.parse(native('shell-context')).h !== target.h) {
      // Set up the foreground through an isolated native call. CDP has no OS
      // mouse gesture and cannot grant the persistent helper foreground rights.
      assert.equal(native('focus', target.h), 'OK');
      await pause(500);
    }
    await until(async () => (await bar.ev('window.topbar.getState()')).h === target.h, 'topbar app');
  };
  await activate();
  await dock.ev('window.dock.setPopover(true,false)');
  await pause(500);
  assert.equal(await dock.ev("matchMedia('(prefers-reduced-motion: reduce)').matches"), false, 'System currently requests reduced motion');
  const oldId = await genie.ev('window.__genieFrame?.id || 0');
  await dock.ev(`(()=>{const b=[...document.querySelectorAll('.dock-item')].find(b=>b.dataset.path===${JSON.stringify(item.path)});if(!b)throw Error('Missing pinned button');b.click();return true})()`);
  const frame = await until(() => genie.ev(`(()=>{const f=window.__genieFrame;if(!f||f.id<=${oldId}||f.progress<=0||f.progress>=.9)return null;const c=document.querySelector('canvas'),ctx=c.getContext('2d');let alpha=0;for(let y=0;y<c.height;y+=40)for(let x=0;x<c.width;x+=40)alpha+=ctx.getImageData(x,y,1,1).data[3]>0;return {...f,alpha}})()`), 'real Dock button animation');
  assert.ok(frame.alpha > 0, 'Animation must contain visible captured pixels');
  assert.equal(JSON.parse(native('windows', item.exe)).find(w => w.h === target.h).m, true);
  await pause(700);
  checks.push({ name: 'Actual pinned button renders genie and minimizes', frame });
  assert.equal((await dock.ev(`window.dock.open(${JSON.stringify(item.path)},false,false)`)).ok, true);
  await until(() => !JSON.parse(native('windows', item.exe)).find(w => w.h === target.h).m, 'next click restores');
  checks.push({ name: 'Same shortcut restores existing window' });
  await activate();
  const r = await bar.ev(`window.topbar.action('minimize',${target.h},false)`);
  assert.equal(r.ok, true); assert.equal(r.animated, true);
  checks.push({ name: 'Topbar also animates the same Store app', result: r });
  assert.equal(JSON.parse(native('workarea-query')).top, area.top);
  assert.equal(JSON.parse(native('workarea-query')).bottom, area.bottom);
  const after = await panel.ev('window.vault.getSettings()');
  for (const field of ['dockPins', 'favorites', 'groups', 'dockGenie', 'topbarEnabled', 'dockReplaceTaskbar', 'trayPanel']) assert.deepEqual(after[field], saved[field]);
  checks.push({ name: 'Work area and user settings preserved' });
  const report = { ok: true, checks };
  fs.writeFileSync(path.join(root, 'data/tmp/shortcut-genie-live.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  if (dock) {
    await dock.ev('window.dock.setPopover(false,false)').catch(() => {});
    if (target) {
      if (target.m) native('minimize-window', target.h);
      else native('focus', target.h);
    }
    if (original?.h && original.h !== target?.h && !original.own) { await pause(500); native('focus', original.h); }
  }
  for (const s of sessions) s.ws.close();
}
