// Isolated app + disposable native windows. No taskbar/work-area mutations.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'desktop-shell-regression-'));
const data = path.join(state, 'data'), evidence = path.join(root, 'data/tmp');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const processes = [], sessions = [], checks = [];
let stderr = '';
const native = (command, ...args) => execFileSync(path.join(root, 'app/bin/DesktopIcons-next.exe'), [command, ...args.map(String)], { encoding: 'utf8', windowsHide: true, timeout: 6000 }).trim();
const fixture = path.join(state, 'ShellFixture.exe');
const server = net.createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout; let last;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await pause(60); }
  throw new Error(`Timeout: ${label}${last ? ': ' + last.message : ''}`);
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0; const pending = new Map(), errors = [];
  ws.onmessage = event => {
    const m = JSON.parse(event.data);
    if (m.id) { const p = pending.get(m.id); if (p) { pending.delete(m.id); clearTimeout(p.timer); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); } }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 15000);
    pending.set(id, { resolve, reject, timer }); ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => { const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const session = { ws, call, ev, errors }; sessions.push(session); await call('Runtime.enable'); return session;
}
async function check(name, fn) { const detail = await fn(); checks.push({ name, ...(detail ? { detail } : {}) }); console.error('[pass] ' + name); }
function startFixture(mode) {
    const child = spawn(fixture, [mode, path.join(state, `${mode}.log`)], { windowsHide: false }); processes.push(child); return child;
}
async function screenshot(session, filename) {
  const capture = await session.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(evidence, filename), Buffer.from(capture.data, 'base64'));
}
try {
  fs.mkdirSync(data); fs.mkdirSync(evidence, { recursive: true });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ schemaVersion: 2, topbarEnabled: true, dockGenie: true,
    dockAutoHide: false, dockReplaceTaskbar: false, dockFollowCursor: false, dockPinsInitialized: true, dockPins: [],
    trayPanel: 'custom', hideDesktopIcons: false, firstRunDone: true }));
  const originalWork = JSON.parse(native('workarea-query'));
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', '/target:winexe', `/out:${fixture}`,
    '/r:System.Windows.Forms.dll', '/r:System.Drawing.dll', `/win32manifest:${path.join(root, 'app/tools/app.manifest')}`,
    path.join(root, 'tools/fixtures/ShellWindow.cs')], { windowsHide: true });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = spawn(path.join(root, 'runtime/electron/electron.exe'), [path.join(root, 'app'), '--integration-test', `--test-state=${state}`, `--debug-port=${port}`],
    { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  processes.push(app); app.stderr.on('data', b => { stderr = (stderr + b).slice(-7000); });
  const targets = await until(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return ['topbar.html', 'genie.html', 'dock.html', 'index.html'].every(name => list.some(t => t.url.endsWith('/' + name))) ? list : null;
  }, 'desktop shell targets', 30000);
  const get = name => connect(targets.find(t => t.url.endsWith('/' + name)));
  const bar = await get('topbar.html'), genie = await get('genie.html'), dock = await get('dock.html'), panel = await get('index.html');
  await until(() => panel.ev('document.documentElement.dataset.booted === "1"'), 'panel ready');
  await panel.ev('window.vault.hidePanel()');
  await until(() => dock.ev('window.dock.testState().then(s => !!s.desktopShell)'), 'shell ready');
  await check('topbar and animation settings preserve pins and support live toggling', async () => {
    const before = await panel.ev('window.vault.getSettings()');
    const saved = await panel.ev('window.vault.updateSettings({topbarEnabled:false,dockGenie:false})');
    assert.equal(saved.topbarEnabled, false); assert.equal(saved.dockGenie, false); assert.deepEqual(saved.dockPins, before.dockPins);
    await until(() => dock.ev('window.dock.testState().then(s => !s.desktopShell.barVisible)'), 'hidden disabled bar');
    await panel.ev('window.vault.updateSettings({topbarEnabled:true,dockGenie:true})');
    await until(() => dock.ev('window.dock.testState().then(s => s.desktopShell.barVisible)'), 're-enabled bar');
  });
  const child = startFixture('hold');
  const window = await until(() => JSON.parse(native('task-windows')).find(w => w.exe.toLowerCase() === fixture.toLowerCase()), 'native fixture');
  const activate = async () => {
    assert.equal((await dock.ev(`window.dock.focusWindow(${window.h})`)).ok, true);
    await until(() => bar.ev(`window.topbar.getState().then(s => s.h === ${window.h})`), 'foreground context');
  };
  await activate();
  await check('frontmost app and common menus track a real native window', async () => {
    assert.equal((await bar.ev('window.topbar.getState()')).h, window.h);
    await bar.ev('document.querySelector("[data-menu=window]").click()');
    await until(() => bar.ev('!document.getElementById("popover").hidden && innerHeight > 200'), 'expanded menu');
    assert.ok((await bar.ev('document.getElementById("popover").innerText')).includes('最小化到 Dock'));
    await screenshot(bar, 'topbar-window-menu.png');
    await bar.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}))');
    assert.equal(await bar.ev('document.getElementById("popover").contains(document.activeElement)'), true);
    await bar.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
    await until(() => bar.ev('innerHeight <= 32 && document.getElementById("popover").hidden'), 'collapsed bar');
  });
  await check('desktop menu exposes Task Manager', async () => {
    await bar.ev('document.querySelector("[data-menu=desktop]").click()');
    await until(() => bar.ev('!document.getElementById("popover").hidden && document.getElementById("popover").innerText.includes("任务管理器")'), 'Task Manager menu item');
    assert.ok(await bar.ev('Array.from(document.querySelectorAll(".menu-row")).some(b => b.textContent.includes("任务管理器"))'));
    await bar.ev('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
    await until(() => bar.ev('innerHeight <= 32 && document.getElementById("popover").hidden'), 'desktop menu closed');
  });
  await check('window commands maximize, restore and tile the disposable window', async () => {
    for (const name of ['maximize', 'restore', 'left', 'right', 'restore']) {
      assert.equal((await bar.ev(`window.topbar.action(${JSON.stringify(name)},${window.h})`)).ok, true);
      await pause(150);
    }
    await activate();
  });
  await check('genie uses a real capture, reaches the Dock and releases its overlay', async () => {
    await dock.ev(`window.dock.setIconTargets([{path:${JSON.stringify(fixture)},x:450,y:120,width:48,height:48}])`);
    await until(() => dock.ev(`window.dock.getItems().then(a => a.some(i=>i.exe.toLowerCase()===${JSON.stringify(fixture.toLowerCase())}))`), 'fixture Dock item');
    const windowList = await dock.ev(`window.dock.getWindows(${JSON.stringify(fixture)},false,true)`);
    const expectedExe = fixture.toLowerCase();
    assert.ok(windowList.length && windowList.every(w => w.exe.toLowerCase() === expectedExe), 'Window list carries its executable for safe close behavior');
    await activate();
    await bar.ev(`window.__minimized = window.topbar.action('minimize', ${window.h}, false); true`);
    try { await until(() => genie.ev('window.__genieFrame && window.__genieFrame.progress > .25 && window.__genieFrame.progress < .85'), 'animated canvas', 10000); }
    catch (error) { console.error('animation diagnostic', await bar.ev('window.__minimized'), await dock.ev('window.dock.testState().then(s=>s.desktopShell)'), genie.errors, fs.readFileSync(path.join(state, 'logs/main.log'), 'utf8').slice(-5000)); throw error; }
    await screenshot(genie, 'genie-midframe.png');
    const result = await bar.ev('window.__minimized');
    assert.equal(result.ok, true); assert.equal(result.animated, true);
    assert.equal(JSON.parse(native('windows', fixture)).find(w => w.h === window.h).m, true);
    const diagnostic = await dock.ev('window.dock.testState()');
    assert.equal(diagnostic.desktopShell.overlayVisible, false); assert.equal(diagnostic.desktopShell.animationBusy, false);
    assert.deepEqual(await genie.ev('(()=>{const c=document.querySelector("canvas");return {width:c.width,height:c.height,opacity:c.style.opacity}})()'),
      { width: 1, height: 1, opacity: '0' });
    assert.equal(diagnostic.desktopShell.stats.animations, 1);
    assert.ok(diagnostic.desktopShell.stats.last.target.width > 0);
    return { ...diagnostic.desktopShell.stats, frameDrawMs: await genie.ev('window.__genieFrame && ({frames:window.__genieFrame.frames,average:window.__genieFrame.totalDrawMs/window.__genieFrame.frames,max:window.__genieFrame.maxDrawMs})') };
  });
  await check('reduced motion and disabled animation still minimize correctly', async () => {
    await activate();
    assert.deepEqual(await bar.ev(`window.topbar.action('minimize',${window.h},true).then(r=>({ok:r.ok,animated:r.animated}))`), { ok: true, animated: false });
    await activate();
    await panel.ev('window.vault.updateSettings({dockGenie:false})');
    const r = await bar.ev(`window.topbar.action('minimize',${window.h},false)`);
    assert.equal(r.ok, true); assert.equal(r.animated, false);
    await panel.ev('window.vault.updateSettings({dockGenie:true})');
    await activate();
  });
  await check('warm animation reuses the prepared capture and minimizes through the priority channel', async () => {
    await activate();
    await until(() => dock.ev('window.dock.testState().then(s=>s.desktopShell.preparedHandle===' + window.h + '&&Date.now()-s.desktopShell.cachedAt<900)'), 'fresh prepared image');
    const result = await bar.ev('window.topbar.action("minimize",' + window.h + ',false)');
    assert.equal(result.ok, true); assert.equal(result.animated, true);
    const attempt = await dock.ev('window.dock.testState().then(s=>s.desktopShell.stats.lastAttempt)');
    assert.equal(attempt.cacheHit, true, JSON.stringify(attempt));
    assert.equal(attempt.captureMs, 0, JSON.stringify(attempt));
    assert.equal(attempt.fastMinimize, true, JSON.stringify(attempt));
    assert.ok(attempt.nativeMs < 180, JSON.stringify(attempt));
    await activate();
    return attempt;
  });
  await check('Dock click shares the genie minimize action and restores on the next click', async () => {
    await dock.ev(`window.__dockMin = window.dock.open(${JSON.stringify(fixture)},false,false);true`);
    const r = await dock.ev('window.__dockMin'); assert.equal(r.ok, true); assert.equal(r.animated, true);
    await dock.ev(`window.__dockRestore=window.dock.open(${JSON.stringify(fixture)},false,false);true`);
    await until(() => genie.ev('window.__genieFrame?.direction==="restore"&&window.__genieFrame.progress>.1&&window.__genieFrame.progress<.9'), 'reverse Dock animation');
    const restored = await dock.ev('window.__dockRestore');
    assert.equal(restored.ok, true); assert.equal(restored.animated, true);
    assert.equal((await dock.ev('window.dock.testState()')).desktopShell.stats.last.source, 'dock-restore');
    await until(() => !JSON.parse(native('windows', fixture)).find(w => w.h === window.h).m, 'restored Dock window');
    await activate();
  });
  await check('native titlebar minimization uses a cached visible frame and releases the animation', async () => {
    await activate();
    await until(() => dock.ev(`window.dock.testState().then(s=>s.desktopShell.preparedHandle===${window.h} && s.desktopShell.eventsReady && !s.desktopShell.motionReduced)`), 'prepared visible window after restore', 2500);
    const before = await dock.ev('window.dock.testState().then(s=>s.desktopShell.stats.animations)');
    assert.equal(native('minimize-window', window.h), 'MINIMIZED');
    await until(() => dock.ev(`window.dock.testState().then(s=>s.desktopShell.stats.animations>${before})`), 'external minimize animation');
    await until(() => dock.ev('window.dock.testState().then(s=>!s.desktopShell.animationBusy && !s.desktopShell.overlayVisible)'), 'external overlay cleaned');
    const timing = await dock.ev('window.dock.testState().then(s=>s.desktopShell.stats.last)');
    assert.equal(timing.source, 'system-minimize');
    assert.ok(timing.dispatchDelayMs < 100, 'Minimize event dispatch must not wait for polling/capture: ' + timing.dispatchDelayMs);
    assert.equal(JSON.parse(native('windows', fixture)).find(w=>w.h===window.h).m, true);
    await activate();
    await until(() => dock.ev(`window.dock.testState().then(s=>s.desktopShell.preparedHandle===${window.h})`), 'fresh frame after restore');
    return { dispatchDelayMs: timing.dispatchDelayMs };
  });
  await check('simultaneous Dock clicks never toggle a restored window twice', async () => {
    await activate();
    assert.equal(native('minimize-window', window.h), 'MINIMIZED');
    await until(() => dock.ev('window.dock.testState().then(s=>!s.desktopShell.animationBusy)'), 'idle animation');
    const results = await dock.ev(`Promise.all([window.dock.open(${JSON.stringify(fixture)},false,false),window.dock.open(${JSON.stringify(fixture)},false,false)])`);
    assert.ok(results.every(r=>r.ok));
    await pause(600);
    assert.equal(JSON.parse(native('windows', fixture)).find(w=>w.h===window.h).m, false);
  });
  await check('close requests respect the application unsaved-work handler', async () => {
    assert.equal((await bar.ev(`window.topbar.action('close',${window.h})`)).ok, true);
    await until(() => fs.readFileSync(path.join(state, 'hold.log'), 'utf8').includes('close-request'), 'native close event');
    assert.ok(JSON.parse(native('windows', fixture)).some(w => w.h === window.h));
    assert.equal((await bar.ev(`window.topbar.action('copy',${window.h + 100})`)).ok, false);
    assert.equal((await bar.ev(`window.topbar.action('invalid',${window.h})`)).ok, false);
  });
  await check('control center and calendar render actionable controls within the display', async () => {
    await bar.ev('document.getElementById("control").click()');
    await until(() => bar.ev('!!document.getElementById("volume") && innerHeight > 200'), 'control center');
    await screenshot(bar, 'topbar-control-center.png');
    assert.equal(await bar.ev('document.querySelectorAll("[data-open]").length'), 7);
    await bar.ev('document.getElementById("clock").click()');
    await until(() => bar.ev('!!document.getElementById("monthLabel")'), 'calendar');
    const month = await bar.ev('document.getElementById("monthLabel").textContent');
    await bar.ev('document.getElementById("nextMonth").click()');
    assert.notEqual(await bar.ev('document.getElementById("monthLabel").textContent'), month);
    await bar.ev('document.getElementById("today").click()');
    assert.equal(await bar.ev('document.getElementById("monthLabel").textContent'), month);
    assert.equal(await bar.ev('document.querySelectorAll("[aria-current=date]").length'), 1);
    const r = await bar.ev('(()=>{const r=document.getElementById("popover").getBoundingClientRect();return {left:r.left,right:r.right,bottom:r.bottom,w:innerWidth,h:innerHeight}})()');
    assert.ok(r.left >= 0 && r.right <= r.w && r.bottom <= r.h, JSON.stringify(r));
    await bar.ev('window.topbar.setMenu(false)');
  });
  await check('composed system and menu animations hand off without blank frames or late replay', async () => {
    const result = execFileSync(process.execPath, [path.join(root, 'tools/genie-timing-regression.mjs'), String(port), '--next-helper'],
      { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 40000 });
    assert.ok(result.includes('[pass] system:') && result.includes('[pass] menu:') && result.includes('[pass] restore:'), result);
    return JSON.parse(fs.readFileSync(path.join(evidence, 'genie-timing-regression.json'), 'utf8')).results.map(r => ({ mode: r.mode, timing: r.timing }));
  });
  // Stop only the disposable fixture, which intentionally vetoes WM_CLOSE.
  execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  await pause(300);
  const full = startFixture('fullscreen');
  const fullscreenWindow = await until(() => JSON.parse(native('task-windows')).find(w => w.exe.toLowerCase() === fixture.toLowerCase()), 'fullscreen fixture');
  // A real fullscreen app positions itself outside the reserved work area.
  // WinForms' first Show may constrain even a borderless form to that area.
  assert.equal(native('anchor-topbar', fullscreenWindow.h, 0, 0, originalWork.width, originalWork.height), 'OK');
  await dock.ev(`window.dock.focusWindow(${fullscreenWindow.h})`);
  await check('fullscreen hides the bar without changing the work area', async () => {
    // A user's pointer resting at the top edge correctly reveals the bar.
    // Inject a neutral point in this isolated instance, leaving the real mouse alone.
    await dock.ev('window.dock.testOcclusion({windows:[],pointer:{x:100,y:150}})');
    await until(() => dock.ev('window.dock.testState().then(s => s.desktopShell.fullscreen && !s.desktopShell.barVisible)'), 'fullscreen bar hide');
    const after = JSON.parse(native('workarea-query'));
    assert.deepEqual([after.left, after.top, after.right, after.bottom], [originalWork.left, originalWork.top, originalWork.right, originalWork.bottom]);
    assert.equal(native('close-window', fullscreenWindow.h), 'OK');
    try { await until(() => dock.ev('window.dock.testState().then(s => !s.desktopShell.fullscreen && s.desktopShell.barVisible)'), 'bar after fullscreen'); }
    catch(error) { console.error('fullscreen diagnostic', native('shell-context'), native('windows', fixture), await dock.ev('window.dock.testState().then(s=>s.desktopShell)')); throw error; }
    await dock.ev('window.dock.testOcclusion(null)');
  });
  await check('all shell renderers complete without uncaught errors', async () => { assert.deepEqual(sessions.flatMap(s => s.errors), []); });
  await check('closing to background never forces a hidden native window visible', async () => {
    const tray = startFixture('tray');
    const hidden = await until(() => JSON.parse(native('task-windows')).find(w=>w.exe.toLowerCase()===fixture.toLowerCase()), 'background fixture');
    assert.equal(native('close-window', hidden.h), 'OK');
    await until(() => JSON.parse(native('windows', fixture)).some(w=>w.h===hidden.h && !w.v && !w.m), 'app hides its window');
    assert.equal(native('focus', hidden.h), 'HIDDEN');
    assert.equal(native('activate', fixture), 'NOWINDOW');
    await until(() => dock.ev(`window.dock.getItems().then(a=>!a.some(i=>i.exe.toLowerCase()===${JSON.stringify(fixture.toLowerCase())}))`), 'hidden task removed');
    const r = await dock.ev(`window.dock.open(${JSON.stringify(fixture)},false,false)`);
    assert.equal(r.ok, true);
    await until(() => fs.readFileSync(path.join(state, 'tray.log'), 'utf8').includes('reopened-by-app'), 'app reopens through its own startup');
    assert.ok(JSON.parse(native('windows', fixture)).some(w=>w.h===hidden.h && w.v && !w.m));
  });
  const report = { ok: true, checks: checks.length, results: checks };
  fs.writeFileSync(path.join(evidence, 'desktop-shell-regression.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(error.stack); console.error(stderr);
  console.log(JSON.stringify({ ok: false, checks: checks.length, results: checks, error: error.message }, null, 2)); process.exitCode = 1;
} finally {
  for (const session of sessions) session.ws.close();
  for (const child of processes.reverse()) if (child?.pid) { try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {} }
  for (const child of processes) if (child?.pid) native('genie-release', child.pid);
  await pause(250); fs.rmSync(state, { recursive: true, force: true });
}
