import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-taskbar-'));
const out = path.join(root, 'screenshots', 'taskbar-regression');
fs.mkdirSync(out, { recursive: true });
fs.mkdirSync(path.join(state, 'data'));
fs.writeFileSync(path.join(state, 'data', 'settings.json'), JSON.stringify({ firstRunDone: true, autoLaunch: false,
  hideDesktopIcons: false, dockPinsInitialized: true, dockPins: [], dockAutoHide: false }));
const port = 9358;
const fixture = path.join(state, 'TaskWindow.exe');
execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  ['/nologo', '/target:winexe', `/out:${fixture}`, '/r:System.Windows.Forms.dll', path.join(root, 'tools', 'fixtures', 'TaskWindow.cs')], { windowsHide: true });
const fixtures = [spawn(fixture, ['one']), spawn(fixture, ['two'])];
for (const [index, process] of fixtures.entries()) {
  process.on('exit', (code, signal) => console.log('Fixture exit', index, code, signal));
  process.stderr.on('data', (data) => console.log('Fixture stderr', index, String(data)));
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(path.join(root, 'runtime', 'electron', 'electron.exe'),
  [path.join(root, 'app'), '--safe', '--integration-test', `--test-state=${state}`, `--remote-debugging-port=${port}`],
  { cwd: root, env, stdio: 'ignore' });
const clients = [];
const results = [];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function check(name, value, detail) { results.push({ name, pass: !!value, detail }); console.log(`${value ? 'PASS' : 'FAIL'} ${name}`, detail ?? ''); assert.ok(value, name); }
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 15000);
    pending.set(id, (message) => { clearTimeout(timer); message.error ? reject(new Error(JSON.stringify(message.error))) : resolve(message.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
    return result.result?.value;
  };
  const client = { call, evaluate, ws };
  clients.push(client);
  return client;
}
async function until(fn, label) {
  for (let n = 0; n < 50; n++) { const value = await fn(); if (value) return value; await delay(200); }
  throw new Error('Timed out: ' + label);
}
let panel, dock;
try {
  const targets = await until(async () => { try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); return list.length >= 2 && list; } catch { return false; } }, 'Electron startup');
  panel = await connect(targets.find((t) => /index\.html/.test(t.url)));
  dock = await connect(targets.find((t) => /dock\.html/.test(t.url)));
  await until(() => dock.evaluate('window.dock && typeof window.dock.testState === "function"'), 'preload');
  const shortcutExe = path.join(state, 'ShortcutTarget.exe');
  execFileSync(path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    ['/nologo', '/target:winexe', `/out:${shortcutExe}`, '/r:System.Windows.Forms.dll', path.join(root, 'tools', 'fixtures', 'TaskWindow.cs')], { windowsHide: true });
  const shortcutPath = path.join(state, 'Test application.lnk');
  const shortcutScript = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${shortcutPath.replace(/'/g,"''")}');$s.TargetPath='${shortcutExe.replace(/'/g,"''")}';$s.Arguments='shortcut';$s.Save()`;
  execFileSync(path.join(process.env.WINDIR, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', shortcutScript], { windowsHide: true });
  const openedShortcut = await panel.evaluate(`window.vault.openItem(${JSON.stringify(shortcutPath)})`);
  check('Opening a desktop shortcut reports success', openedShortcut && openedShortcut.ok, openedShortcut);
  const shortcutWindows = await until(() => {
    try {
      const windows = JSON.parse(execFileSync(path.join(root,'app','bin','DesktopIcons-next.exe'), ['windows',shortcutExe], {encoding:'utf8',windowsHide:true}));
      return windows.some((w) => w.v && /Vault taskbar regression shortcut/.test(w.t)) ? windows : false;
    }
    catch { return false; }
  }, 'shortcut target launch');
  check('Clicking a shortcut launches its target application', shortcutWindows.some((w) => w.v && /Vault taskbar regression shortcut/.test(w.t)));
  for (const w of shortcutWindows) execFileSync(path.join(root,'app','bin','DesktopIcons-next.exe'), ['close-window',String(w.h)], {windowsHide:true});
  const fixtureJson = JSON.stringify(fixture);
  await until(() => dock.evaluate(`window.dock.getItems().then(items => items.some(i => i.path === ${fixtureJson} && i.windows.length === 2))`), 'fixture grouping');
  const initial = await dock.evaluate('window.dock.getItems()');
  check('Non-desktop running applications are included', initial.some((i) => i.path === fixture));
  check('Two native windows are grouped into one running app', initial.find((i) => i.path === fixture).windows.length === 2);
  const nativeWindows = JSON.parse(execFileSync(path.join(root, 'app', 'bin', 'DesktopIcons-next.exe'), ['task-windows'], { encoding: 'utf8', windowsHide: true }));
  const nativeApps = new Set(nativeWindows.map((w) => w.exe.toLowerCase()));
  check('Every native application is included without a desktop-shortcut requirement', [...nativeApps].every((exe) => initial.some((i) => i.path.toLowerCase() === exe)), initial.length);
  const original = await dock.evaluate('window.dock.testState()');
  // Electron rounds physical coordinates back to integer DIP at fractional DPI.
  check('Dock bottom matches selected monitor work area within one DIP rounding', Math.abs(original.bounds.y + original.bounds.height - original.display.workArea.y - original.display.workArea.height) <= 1, original);
  const before = original.bounds;
  for (let i = 0; i < 12; i++) await dock.evaluate('window.dock.setPopover(true); window.dock.setPopover(false); true');
  await delay(500);
  const after = await dock.evaluate('window.dock.testState()');
  check('Repeated popovers do not change native bounds', JSON.stringify(before) === JSON.stringify(after.bounds), after.bounds);
  await dock.evaluate('document.getElementById("btnVolume").click(); true');
  await delay(300);
  check('Volume popover is visible within the stable window', await dock.evaluate('document.getElementById("volumePanel").classList.contains("open") && document.getElementById("volumePanel").getBoundingClientRect().top >= 0'));
  await until(() => dock.evaluate('document.getElementById("wifiState").textContent !== "读取中…"'), 'live quick settings');
  check('System control integrates six quick-setting tiles', await dock.evaluate('document.querySelectorAll("#volumePanel .quick-tile").length === 6'));
  const quickState = await dock.evaluate('window.dock.quickState()');
  check('Quick settings read real radio and display state', quickState.ok && typeof quickState.radios.wifi.on === 'boolean' && typeof quickState.brightness.available === 'boolean');
  if (quickState.radios.bluetooth.available) check('Radio control accepts the current Bluetooth state', (await dock.evaluate(`window.dock.quickSet('bluetooth', ${quickState.radios.bluetooth.on ? 1 : 0})`)).ok);
  check('Unsupported setting changes are rejected', !(await dock.evaluate('window.dock.quickSet("invalid", 1)')).ok && !(await dock.evaluate('window.dock.quickSet("brightness", 101)')).ok);
  if (quickState.brightness.available) check('Brightness applies to the real display', (await dock.evaluate(`window.dock.quickSet('brightness', ${quickState.brightness.level})`)).ok);
  check('Quick settings remain fully within the Dock surface', await dock.evaluate('(() => { const r=document.getElementById("volumePanel").getBoundingClientRect(); return r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth; })()'));
  check('Quick settings fit without a scrollbar on this display', await dock.evaluate('document.getElementById("volumePanel").scrollHeight <= document.getElementById("volumePanel").clientHeight'));
  const quickShot = await dock.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(out, 'system-control.png'), Buffer.from(quickShot.data, 'base64'));
  await dock.evaluate('document.getElementById("closeControl").click(); true');
  await delay(350);
  await dock.evaluate('document.getElementById("btnSys").click(); true');
  await until(() => dock.evaluate('document.hasFocus()'), 'reopened system control focus');
  check('System control button opens the themed panel', await dock.evaluate('document.getElementById("volumePanel").classList.contains("open") && document.getElementById("btnSys").getAttribute("aria-expanded") === "true"'));
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:20 });
  await delay(500);
  check('System control stays open when the pointer leaves it', await dock.evaluate('document.getElementById("volumePanel").classList.contains("open")'));
  await dock.evaluate('document.getElementById("btnSys").click(); true');
  check('Clicking system control again closes its panel', await dock.evaluate('!document.getElementById("volumePanel").classList.contains("open")'));
  await delay(350);
  await dock.evaluate('document.getElementById("btnSys").click(); true');
  await until(() => dock.evaluate('document.hasFocus()'), 'system control keyboard focus');
  await dock.call('Input.dispatchKeyEvent', {type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await until(() => dock.evaluate('!document.getElementById("volumePanel").classList.contains("open")'), 'keyboard dismissal');
  check('Escape dismisses the focused system panel', true);
  await dock.evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"})); true');
  const hoverPoint = await dock.evaluate(`(() => { const node = [...document.querySelectorAll('.dock-item')].find(n => n.dataset.path === ${fixtureJson}); node.scrollIntoView({block:'nearest',inline:'center'}); const r=node.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await dock.call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint });
  await until(() => dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 2'), 'window hover list');
  check('Hover displays both native windows without moving Dock', true);
  check('Native window thumbnail previews are available', await dock.evaluate('document.querySelectorAll("#windowList .dock-preview").length === 2'));
  const windowShot = await dock.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(out, 'window-previews.png'), Buffer.from(windowShot.data, 'base64'));
  const chooserWindows = await dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true)`);
  const chooserTarget = chooserWindows.find((w) => /two/.test(w.t));
  await dock.call('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...hoverPoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...hoverPoint });
  await until(() => dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 2'), 'click opens multi-window chooser');
  check('Clicking a multi-window app opens its account/window chooser', await dock.evaluate('document.getElementById("windowList").classList.contains("open")'));
  const chooserRowPoint = await dock.evaluate(`(() => { const r=document.querySelector('.dock-win[data-hwnd="${chooserTarget.h}"]').getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...chooserRowPoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...chooserRowPoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...chooserRowPoint });
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true).then(list=>list.some(w=>w.h===${chooserTarget.h}&&w.a))`), 'choose specific window');
  check('Chooser activates the exact selected window', true);
  await dock.call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 10, y: 20 });
  await delay(600);
  check('Moving away closes the hover list', await dock.evaluate('!document.getElementById("windowList").classList.contains("open")'));
  await dock.evaluate(`window.dock.pin(${fixtureJson}, true)`);
  check('Pinning persists independently of favorites', JSON.parse(fs.readFileSync(path.join(state, 'data', 'settings.json'))).dockPins.includes(fixture));
  const current = await dock.evaluate('window.dock.getItems()');
  const other = current.find((i) => i.path !== fixture && !/TaskWindow.exe/i.test(i.path));
  const pinResult = await dock.evaluate(`window.dock.pin(${JSON.stringify(other.path)}, true)`);
  check('Second app can be pinned', pinResult.ok, { path: other.path, result: pinResult });
  const reorderResult = await dock.evaluate(`window.dock.reorder(${JSON.stringify(other.path)}, ${fixtureJson})`);
  check('Pinned reorder operation succeeds', reorderResult.ok, reorderResult);
  check('Pinned order persists', JSON.parse(fs.readFileSync(path.join(state, 'data', 'settings.json'))).dockPins[0] === other.path);
  await dock.evaluate(`window.dock.pin(${fixtureJson}, false)`);
  check('Unpinning a running app keeps it available', await dock.evaluate(`window.dock.getItems().then(items => items.some(i => i.path === ${fixtureJson} && !i.pinned && i.running))`));
  const wins = await dock.evaluate(`window.dock.getWindows(${fixtureJson})`);
  check('Native window titles and handles are available', wins.length === 2 && wins.every((w) => w.h && /Vault taskbar regression/.test(w.t)));
  await panel.evaluate('window.vault.hidePanel()');
  const target = wins.find((w) => /one/.test(w.t));
  const focused = await dock.evaluate(`window.dock.focusWindow(${target.h})`);
  check('Native foreground operation succeeds', focused.ok, focused);
  try {
    await until(() => dock.evaluate(`window.dock.getItems().then(items => items.find(i => i.path === ${fixtureJson})?.windows.some(w => w.h === ${target.h} && w.a))`), 'fixture focus');
  } catch (error) {
    console.log('Fixture status', fixtures.map(p => ({pid:p.pid,code:p.exitCode,signal:p.signalCode})));
    for (const name of ['one','two']) { try { console.log(name,fs.readFileSync(fixture+'-'+name+'.log','utf8')); } catch {} }
    console.log('Fixture native windows', execFileSync(path.join(root,'app','bin','DesktopIcons-next.exe'), ['windows',fixture], {encoding:'utf8',windowsHide:true}));
    console.log('Focus diagnostics', await dock.evaluate(`window.dock.getItems().then(items => items.filter(i=>i.path === ${fixtureJson} || i.active).map(i=>({name:i.name,windows:i.windows})))`));
    throw error;
  }
  check('Selecting a window makes it the foreground task', true);
  check('Switching windows preserves maximized state', await dock.evaluate(`window.dock.getWindows(${fixtureJson}).then(wins => wins.find(w => w.h === ${target.h})?.z)`));
  const activate = execFileSync(path.join(root,'app','bin','DesktopIcons-next.exe'), ['activate',fixture], {encoding:'utf8',windowsHide:true}).trim();
  const activatedWindows = await dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true)`);
  check('Activation preserves the current frontmost window rather than picking by size', activate === 'ACTIVATED' && activatedWindows.some(w=>w.h===target.h&&w.a), {activate, target:target.h, active:activatedWindows.filter(w=>w.a).map(w=>w.h)});
  await dock.evaluate(`window.dock.focusWindow(${target.h})`);
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true).then(list=>list.some(w=>w.h===${target.h}&&w.a))`), 'restore native toggle target');
  execFileSync(path.join(root,'app','bin','DesktopIcons-next.exe'), ['toggle-window',String(target.h)], {encoding:'utf8',windowsHide:true});
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson}).then(wins => wins.find(w => w.h === ${target.h})?.m)`), 'minimize');
  check('Native task toggle minimizes the selected window', true);
  await dock.evaluate(`window.dock.focusWindow(${target.h})`);
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson}).then(wins => wins.some(w => w.h === ${target.h} && !w.m && w.a))`), 'restore');
  check('Minimized windows restore and regain foreground', true);
  await panel.evaluate('window.vault.updateSettings({ dockIconSize: 60, dockMagnify: false })');
  await delay(250);
  check('Dock size settings reach the renderer', await dock.evaluate('getComputedStyle(document.documentElement).getPropertyValue("--icon-size").trim() === "60px"'));
  check('All application buttons fit within the scroll region', await dock.evaluate('document.getElementById("dock").getBoundingClientRect().width <= innerWidth && document.getElementById("dockItems").scrollWidth > document.getElementById("dockItems").clientWidth'));
  await dock.evaluate('window.dock.onVisibility(() => {}); true');
  const screenshot = await dock.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(out, 'dock.png'), Buffer.from(screenshot.data, 'base64'));
  fixtures.push(spawn(fixture, ['hold']));
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true).then(wins => wins.length === 3)`), 'third fixture');
  const freshWins = await dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true)`);
  const held = freshWins.find(w => /hold/.test(w.t));
  const immediate = freshWins.find(w => /two/.test(w.t));
  await until(() => dock.evaluate(`window.dock.getItems().then(items => items.find(i=>i.path===${fixtureJson})?.windows.length === 3)`), 'task cache catches up');
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:20 });
  await delay(350);
  const point = await dock.evaluate(`(() => { const n=[...document.querySelectorAll('.dock-item')].find(n=>n.dataset.path===${fixtureJson}); n.scrollIntoView({block:'nearest',inline:'center'}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...point });
  await until(async () => {
    if (await dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 3')) return true;
    await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:20 });
    const current = await dock.evaluate(`(() => { const n=[...document.querySelectorAll('.dock-item')].find(n=>n.dataset.path===${fixtureJson}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...current });
    await delay(600);
    return false;
  }, 'three live previews');
  const closePreview = async (hwnd) => {
    const p = await dock.evaluate(`(() => { const n=document.querySelector('.dock-win[data-hwnd="${hwnd}"] .dock-win-close'); n.scrollIntoView({block:'nearest'}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...p });
    await dock.call('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...p });
    await dock.call('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...p });
    // Stay in the bottom row, which remains in place when upper rows disappear.
    const anchor = await dock.evaluate(`(() => { const r=document.getElementById('windowList').getBoundingClientRect(); return {x:r.left+20,y:r.bottom-12}; })()`);
    await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...anchor });
  };
  await closePreview(immediate.h);
  await until(() => dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 2'), 'live removal without rehover');
  check('Preview close removes the row and updates count without reopening Dock', await dock.evaluate('document.querySelector(".dock-popover-head").textContent.includes("2 个窗口")'));
  check('Closing one preview preserves both remaining native windows', (await dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true)`)).length === 2);
  await closePreview(held.h);
  await until(() => dock.evaluate(`document.querySelector('.dock-win[data-hwnd="${held.h}"]')?.dataset.closeNotice`), 'deferred close notice');
  check('An application deferring close stays listed and can be retried', await dock.evaluate(`!document.querySelector('.dock-win[data-hwnd="${held.h}"] .dock-win-close').disabled && document.getElementById('windowList').classList.contains('open')`));
  check('Preview titles refresh while the list remains open', await dock.evaluate(`document.querySelector('.dock-win[data-hwnd="${held.h}"] .dock-win-title').textContent.includes('close deferred')`));
  await closePreview(target.h);
  await until(() => dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 1'), 'second live close');
  check('Multiple preview windows can be closed consecutively without rehover', true);
  await dock.evaluate(`window.dock.focusWindow(${held.h})`);
  await delay(250);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:20 });
  await delay(350);
  const singlePoint = await dock.evaluate(`(() => { const n=[...document.querySelectorAll('.dock-item')].find(n=>n.dataset.path===${fixtureJson}); n.scrollIntoView({block:'nearest',inline:'center'}); const r=n.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...singlePoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...singlePoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...singlePoint });
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true).then(list=>list.some(w=>w.h===${held.h}&&w.m))`), 'single-window icon minimizes');
  check('Single-window app click still minimizes its foreground window', true);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...singlePoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mousePressed', button:'left', clickCount:1, ...singlePoint });
  await dock.call('Input.dispatchMouseEvent', { type:'mouseReleased', button:'left', clickCount:1, ...singlePoint });
  await until(() => dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true).then(list=>list.some(w=>w.h===${held.h}&&!w.m))`), 'single-window icon restores');
  check('Single-window app click restores its minimized window', true);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', x:10, y:20 });
  await delay(350);
  await dock.call('Input.dispatchMouseEvent', { type:'mouseMoved', ...singlePoint });
  await until(() => dock.evaluate('document.querySelectorAll("#windowList.open .dock-win").length === 1'), 'last window preview returns');
  check('Closing an already closed window is safe', (await dock.evaluate(`window.dock.closeWindow(${target.h})`)).ok);
  await closePreview(held.h);
  await until(() => dock.evaluate('!document.getElementById("windowList").classList.contains("open")'), 'last preview closes');
  check('Preview closes after the last native window actually exits', (await dock.evaluate(`window.dock.getWindows(${fixtureJson},false,true)`)).length === 0);
  await until(() => dock.evaluate(`window.dock.getItems().then(items => !items.some(i => i.path === ${fixtureJson}))`), 'app exit');
  check('An unpinned application disappears after its last window closes', true);
  await panel.evaluate('window.vault.updateSettings({ dockAutoHide: true })');
  await panel.evaluate('window.vault.hidePanel()');
  await delay(1000);
  check('Auto-hide mode releases the desktop', !(await dock.evaluate('window.dock.testState()')).visible);
  await dock.evaluate('document.getElementById("btnSys").click(); true');
  await until(() => dock.evaluate('document.hasFocus()'), 'auto-hide system control focus');
  check('Focused system control remains visible in auto-hide mode', await dock.evaluate('document.getElementById("volumePanel").classList.contains("open") && window.dock.testState().then(s=>s.visible)'));
  await dock.evaluate('document.getElementById("closeControl").click(); true');
  await panel.evaluate('window.vault.updateSettings({ dockAutoHide: false })');
  await delay(300);
  check('Always-visible mode shows Dock without opening the panel', (await dock.evaluate('window.dock.testState()')).visible);
  await dock.evaluate('window.dock.openPanel(); true');
  await panel.evaluate('document.getElementById("btnSettings").click(); true');
  await delay(500);
  check('Dock settings and monitor selection render in the main panel', await panel.evaluate(`document.body.textContent.includes('Dock 与任务栏') && document.querySelector('select[aria-label="Dock 所在显示器"]').options.length >= 2`));
  const settingsShot = await panel.call('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(out, 'settings.png'), Buffer.from(settingsShot.data, 'base64'));
  await panel.evaluate('window.vault.quitApp(); true').catch(() => {});
} catch (error) {
  console.error(error.stack);
  results.push({ name: 'Unexpected regression', pass: false, detail: error.message });
  process.exitCode = 1;
  if (dock) { try {
    console.log('Failure state', await dock.evaluate(`({hover:[...document.querySelectorAll(':hover')].map(n=>n.id||n.dataset.path||n.className),list:document.getElementById('windowList').outerHTML,body:document.body.className,focused:document.hasFocus(),items:[...document.querySelectorAll('.dock-item')].map(n=>({p:n.dataset.path,r:JSON.stringify(n.getBoundingClientRect())}))})`));
    const shot = await dock.call('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(out, 'failure.png'), Buffer.from(shot.data, 'base64'));
  } catch {} }
} finally {
  for (const client of clients) client.ws.close();
  for (const process of fixtures) { try { process.kill(); } catch {} }
  try { child.kill(); } catch {}
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log('Artifacts:', out, '\nIsolated test state:', state);
}
