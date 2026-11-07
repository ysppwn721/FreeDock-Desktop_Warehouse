// Windows / Node 22+: real isolated Electron IPC + renderer interaction checks.
// Never restores or changes the user's taskbar, desktop icons or settings.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'dock-regression-'));
const data = path.join(state, 'data');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
let child;
const sessions = [];
let stderr = '';
const portServer = net.createServer();
await new Promise(resolve => portServer.listen(0, '127.0.0.1', resolve));
const port = portServer.address().port;
await new Promise(resolve => portServer.close(resolve));

async function until(fn, label, timeout = 15000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const value = await fn(); if (value) return value; } catch (error) { last = error; }
    await pause(100);
  }
  throw new Error(`Timeout: ${label}${last ? ': ' + last.message : ''}`);
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) entry.reject(new Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    } else if (message.method === 'Runtime.exceptionThrown') errors.push(message.params);
    else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params);
  };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
    pending.set(id, { resolve, reject, timer });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const session = { ws, call, ev, errors };
  sessions.push(session);
  await call('Runtime.enable');
  return session;
}

async function check(name, action) {
  const detail = await action();
  checks.push({ name, ...(detail ? { detail } : {}) });
  console.error(`[pass] ${name}`);
}

// Runs the actual dock.js in a same-origin iframe with a recorded API. This
// exercises DOM listeners without invoking Win+P, screen clipping or real apps.
function rendererFixture() {
  window.__events = {};
  window.__calls = [];
  window.__errors = [];
  window.addEventListener('error', e => window.__errors.push(e.message));
  window.addEventListener('unhandledrejection', e => window.__errors.push(String(e.reason)));
  window.__settings = { dockMagnify: true, dockIconSize: 48, trayPanel: 'custom' };
  window.__items = [0, 1, 2].map(i => ({ path: `C:\\test\\app${i}.exe`, name: `应用${i}`, pinned: i < 2, running: true,
    windows: [{ h: i + 10, t: '窗口一', v: true }, { h: i + 20, t: '窗口二', v: true }] }));
  window.__image = color => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="58"><rect width="96" height="58" fill="${color}"/></svg>`);
  window.__windows = [{ h: 1, t: '窗口一', v: true, preview: __image('red') }, { h: 2, t: '窗口二', v: true }];
  window.__folderMode = false;
  window.__folderError = '';
  window.__folderDeferred = false;
  window.__folderRoot = 'C:\\stack';
  window.dock = new Proxy({}, {
    get(_target, name) {
      if (String(name).startsWith('on')) return cb => { __events[name] = cb; };
      return (...args) => {
        __calls.push({ name, args });
        if (name === 'getItems') return Promise.resolve(__items);
        if (name === 'getSettings') return Promise.resolve(__settings);
        if (name === 'getWindows') return Promise.resolve(__windows);
        if (name === 'pathForFile') return 'C:\\drop\\' + args[0].name;
        if (name === 'trayList') return Promise.resolve({ ok: true, items: [{ i: 0, n: '测试托盘', label: '测试托盘', icon: __image('blue') }] });
        if (name === 'battery') return Promise.resolve({ ok: true, present: false });
        if (name === 'volumeGet') return Promise.resolve({ ok: true, value: 50, mute: false });
        if (name === 'quickState') return Promise.resolve({ ok: true });
        if (name === 'open') return Promise.resolve(__folderMode ? { ok: true, chooseFolder: true, directory: __folderRoot } : { ok: true, chooseWindow: true, windows: __windows });
        if (name === 'folderList') {
          const directory = args[1] || __folderRoot, page = args[2] || 0;
          const result = { ok: true, root: __folderRoot, directory, name: directory === __folderRoot ? '测试堆栈' : '子目录',
            parent: directory === __folderRoot ? null : __folderRoot, page, pages: 2, total: 49,
            entries: page ? [{ name: '下一页.txt', path: directory + '\\下一页.txt', directory: false, extension: 'txt' }] :
              [{ name: '子目录', path: directory + '\\子目录', directory: true, extension: '' },
                { name: '文件 & <标签>.txt', path: directory + '\\文件.txt', directory: false, extension: 'txt' }] };
          if (__folderDeferred) return new Promise(resolve => { window.__resolveFolder = () => resolve(result); });
          return Promise.resolve(__folderError ? { ok: false, error: __folderError } : result);
        }
        if (name === 'folderOpen') return Promise.resolve(__folderError ? { ok: false, error: __folderError } : { ok: true });
        return Promise.resolve({ ok: true });
      };
    }
  });
  window.__drag = (node, type, transfer, relatedTarget) => node.dispatchEvent(new DragEvent(type,
    { bubbles: true, cancelable: true, dataTransfer: transfer, relatedTarget, clientX: node.getBoundingClientRect().x + 15 }));
}

try {
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ schemaVersion: 2, dockAutoHide: false,
    dockReplaceTaskbar: false, dockMagnify: true, dockFollowCursor: false, dockPinsInitialized: true,
    dockPins: [], trayPanel: 'custom', hideDesktopIcons: false, autoLaunch: false, topbarEnabled: false, dockGenie: false }));
  fs.writeFileSync(path.join(data, 'tray-fixture.json'), JSON.stringify({ items: [{ i: 0, n: '回归托盘', t: '回归托盘', icon: '' }] }));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(path.join(root, 'runtime/electron/electron.exe'), [path.join(root, 'app'), '--integration-test',
    `--test-state=${state}`, `--debug-port=${port}`], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-6000); });
  const targets = await until(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return list.some(t => /dock\.html$/.test(t.url)) && list.some(t => /index\.html$/.test(t.url)) ? list : null;
  }, 'Electron targets', 30000);
  const dock = await connect(targets.find(t => /dock\.html$/.test(t.url)));
  const panel = await connect(targets.find(t => /index\.html$/.test(t.url)));
  await until(() => dock.ev('window.dock && window.dock.testState().then(s => s.visible)'), 'visible dock');
  await until(() => panel.ev('!!window.vault && !!document.getElementById("btnSettings")'), 'panel API');
  await pause(1000);
  await panel.ev('window.vault.hidePanel()');

  await check('null/array settings updates preserve saved configuration', async () => {
    const before = await panel.ev('window.vault.getSettings()');
    delete before.updatedAt;
    for (const invalid of ['null', 'undefined', '[]']) {
      const after = await panel.ev(`window.vault.updateSettings(${invalid})`);
      delete after.updatedAt;
      assert.deepEqual(after, before);
    }
  });

  const fileA = path.join(state, '拖入文件 A.txt');
  const folderB = path.join(state, '拖入目录 B');
  const fileC = path.join(state, '拖入文件 C.txt');
  fs.writeFileSync(fileA, 'A'); fs.mkdirSync(folderB); fs.writeFileSync(fileC, 'C');
  await check('pin external files/folders, deduplicate case and insert in order', async () => {
    assert.equal((await dock.ev(`window.dock.pinPaths(${JSON.stringify([fileA, folderB, fileA.toUpperCase()])})`)).ok, true);
    assert.equal((await dock.ev(`window.dock.pinPaths(${JSON.stringify([fileC])}, ${JSON.stringify(folderB)})`)).ok, true);
    const settings = await dock.ev('window.dock.getSettings()');
    assert.deepEqual(settings.dockPins, [fileA, fileC, folderB]);
    const items = await dock.ev('window.dock.getItems()');
    assert.ok(items.filter(i => i.pinned).every(i => i.icon.startsWith('data:image/')));
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'))).dockPins, settings.dockPins);
  });
  await check('self drop keeps order; duplicate pin moves without duplication; missing path rejected', async () => {
    await dock.ev(`window.dock.pinPaths(${JSON.stringify([fileC])}, ${JSON.stringify(fileC)})`);
    assert.deepEqual((await dock.ev('window.dock.getSettings()')).dockPins, [fileA, fileC, folderB]);
    await dock.ev(`window.dock.pinPaths(${JSON.stringify([folderB.toUpperCase()])}, ${JSON.stringify(fileA)})`);
    assert.deepEqual((await dock.ev('window.dock.getSettings()')).dockPins.map(p => p.toLowerCase()), [folderB, fileA, fileC].map(p => p.toLowerCase()));
    assert.equal((await dock.ev('window.dock.pinPaths(["relative.txt"])')).ok, false);
    assert.equal((await dock.ev(`window.dock.pinPaths(${JSON.stringify([path.join(state, 'missing')])})`)).ok, false);
  });

  await check('folder IPC resolves current pins, browses children and rejects paths outside the stack', async () => {
    fs.mkdirSync(path.join(folderB, '子目录'));
    fs.writeFileSync(path.join(folderB, '文件.txt'), '');
    const pin = (await dock.ev('window.dock.getSettings()')).dockPins.find(p => p.toLowerCase() === folderB.toLowerCase());
    const opened = await dock.ev('window.dock.open(' + JSON.stringify(pin) + ',false)');
    assert.equal(opened.chooseFolder, true);
    const listed = await dock.ev('window.dock.folderList(' + JSON.stringify(pin) + ')');
    assert.equal(listed.ok, true);
    assert.equal(listed.entries[0].directory, true);
    const child = await dock.ev('window.dock.folderList(' + JSON.stringify(pin) + ',' + JSON.stringify(path.join(folderB, '子目录')) + ')');
    assert.equal(child.total, 0);
    assert.ok(child.parent);
    assert.equal((await dock.ev('window.dock.folderList(' + JSON.stringify(pin) + ',' + JSON.stringify(state) + ')')).ok, false);
    const before = await dock.ev('window.dock.testState()');
    await dock.ev('Array.from(document.querySelectorAll(".dock-item")).find(n=>n.dataset.path.toLowerCase()===' + JSON.stringify(pin.toLowerCase()) + ').click()');
    await until(() => dock.ev('document.querySelectorAll("#stackEntries .stack-entry").length===2'), 'real stack');
    await pause(200);
    const after = await dock.ev('window.dock.testState()');
    assert.equal(before.bounds.y + before.bounds.height, after.bounds.y + after.bounds.height);
    const geometry = await dock.ev('(()=>{const r=document.getElementById("folderStack").getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,bottom:r.bottom,w:innerWidth,h:innerHeight};})()');
    assert.ok(geometry.x >= 7 && geometry.y >= 7 && geometry.right <= geometry.w - 7 && geometry.bottom < geometry.h, JSON.stringify(geometry));
    await dock.ev('document.getElementById("stackClose").click()');
    await pause(250);
    assert.equal(await dock.ev('document.getElementById("stackEntries").childElementCount'), 0);
    return geometry;
  });
  await check('repeated tray popovers retain native bottom and restore collapsed height', async () => {
    // Pinning changes row width/scrollbar layout; wait for ResizeObserver and
    // the native anchor debounce before taking the baseline.
    await pause(650);
    const initial = await dock.ev('window.dock.testState()');
    const bottom = initial.bounds.y + initial.bounds.height;
    const heights = [];
    for (let i = 0; i < 5; i++) {
      await dock.ev('document.getElementById("btnTray").click()');
      await until(() => dock.ev('document.querySelectorAll("#trayGrid .tray-item").length === 1'), 'tray item');
      await pause(180);
      const open = await dock.ev('window.dock.testState()');
      assert.equal(await dock.ev('document.getElementById("trayPanel").classList.contains("open")'), true);
      assert.equal(open.bounds.y + open.bounds.height, bottom);
      assert.ok(open.bounds.height > initial.bounds.height);
      heights.push(open.bounds.height);
      await dock.ev('document.getElementById("closeTray").click()');
      await pause(220);
      const closed = await dock.ev('window.dock.testState()');
      assert.equal(closed.bounds.y + closed.bounds.height, bottom);
      // A running app may arrive during the poll and add a horizontal
      // scrollbar. The collapsed height should track the current bar.
      const expectedHeight = await dock.ev('Math.max(190, Math.min(460, Math.ceil(document.getElementById("dock").getBoundingClientRect().height) + 100))');
      assert.ok(Math.abs(closed.bounds.height - expectedHeight) <= 2);
      assert.equal(closed.visible, true);
    }
    return { bottom, collapsedHeight: initial.bounds.height, expandedHeights: heights };
  });

  await check('tray selector persists mode and invalidates the old list cache', async () => {
    await panel.ev('document.getElementById("btnSettings").click()');
    await until(() => panel.ev('!!document.getElementById("setTrayPanel")'), 'tray mode selector');
    assert.deepEqual(await panel.ev('Array.from(document.getElementById("setTrayPanel").options).map(o => o.value)'), ['native', 'custom', 'host']);
    await panel.ev('document.getElementById("setTrayPanel").value = "host"; document.getElementById("setTrayPanel").dispatchEvent(new Event("change"))');
    await until(() => dock.ev('window.dock.getSettings().then(s => s.trayPanel === "host")'), 'saved host mode');
    fs.writeFileSync(path.join(data, 'tray-fixture.json'), JSON.stringify({ items: [{ i: 3, n: '更新托盘', t: '更新托盘', icon: '' }] }));
    const list = await dock.ev('window.dock.trayList(false)');
    assert.equal(list.items[0].label, '更新托盘');
    await panel.ev('window.vault.updateSettings({trayPanel:"custom"})');
  });

  await check('smart hide selector persists all three modes without losing existing pins', async () => {
    assert.deepEqual(await panel.ev('Array.from(document.getElementById("setDockVisibility").options).map(o=>o.value)'), ['always', 'auto', 'smart']);
    const pins = (await dock.ev('window.dock.getSettings()')).dockPins;
    for (const mode of ['smart', 'always', 'auto', 'always']) {
      await panel.ev('document.getElementById("setDockVisibility").value=' + JSON.stringify(mode) + ';document.getElementById("setDockVisibility").dispatchEvent(new Event("change"))');
      await until(() => dock.ev('window.dock.getSettings().then(s=>s.dockSmartHide===' + (mode === 'smart') + '&&s.dockAutoHide===' + (mode !== 'always') + ')'), 'visibility mode ' + mode);
    }
    assert.deepEqual((await dock.ev('window.dock.getSettings()')).dockPins, pins);
  });
  await check('external native move recovers the requested bottom without a layout change', async () => {
    const initial = await dock.ev('window.dock.testState()');
    const result = await dock.ev('window.dock.testDisplace()');
    assert.equal(result.out, 'OK');
    await until(async () => {
      const current = await dock.ev('window.dock.testState()');
      return Math.abs(current.bounds.y - initial.bounds.y) <= 2;
    }, 'native move correction', 4000);
    await pause(200);
    const corrected = await dock.ev('window.dock.testState()');
    assert.ok(Math.abs(corrected.bounds.y + corrected.bounds.height - initial.bounds.y - initial.bounds.height) <= 2);
  });

  await check('dragging keeps auto-hide dock interactive until drag ends', async () => {
    await dock.ev('window.dock.setDragging(true)');
    await panel.ev('window.vault.updateSettings({dockAutoHide:true})');
    await pause(1100);
    const held = await dock.ev('window.dock.testState()');
    assert.equal(held.visible, true);
    assert.equal(held.interactive, true);
    await dock.ev('window.dock.setDragging(false)');
    await panel.ev('window.vault.updateSettings({dockAutoHide:false})');
  });

  await check('smart hide watcher hides only for overlap, reveals at edge and holds open popovers', async () => {
    const initial = await dock.ev('window.dock.testState()');
    const b = initial.bounds, display = initial.display.bounds;
    const overlapping = { h: 900001, v: true, x: b.x, y: display.y + 40, width: b.width, height: b.y + b.height - display.y - 40 };
    const scene = async (windows, foreground = {}, pointer) => dock.ev('window.dock.testOcclusion(' + JSON.stringify({ windows, foreground, pointer }) + ')');
    await panel.ev('window.vault.hidePanel();window.vault.updateSettings({dockAutoHide:true,dockSmartHide:true})');
    await scene([]);
    await until(() => dock.ev('window.dock.testState().then(s=>s.visible&&!s.smartHide.occluded)'), 'smart desktop shown');
    await scene([overlapping]);
    await until(() => dock.ev('window.dock.testState().then(s=>!s.visible&&s.smartHide.occluded)'), 'overlap hides');
    const physicalBottom = initial.display.workArea.y + initial.display.workArea.height;
    await scene([overlapping], {}, { x: b.x + b.width / 2, y: physicalBottom - 1 });
    await until(() => dock.ev('window.dock.testState().then(s=>s.visible)'), 'bottom edge reveal');
    await dock.ev('window.dock.setPopover(true,true)');
    await scene([overlapping]);
    await pause(450);
    assert.equal((await dock.ev('window.dock.testState()')).visible, true);
    await dock.ev('window.dock.setPopover(false)');
    await scene([overlapping], { desktop: true });
    await until(() => dock.ev('window.dock.testState().then(s=>s.visible&&!s.smartHide.occluded)'), 'foreground desktop stays shown');
    await scene([{ ...overlapping, m: true }]);
    assert.equal((await dock.ev('window.dock.testState()')).smartHide.occluded, false);
    await scene([{ ...overlapping, overlay: true }]);
    assert.equal((await dock.ev('window.dock.testState()')).smartHide.occluded, false);
    await scene([overlapping], { ...overlapping, height: 100 });
    assert.equal((await dock.ev('window.dock.testState()')).smartHide.occluded, false);
    await dock.ev('window.dock.testOcclusion(null)');
    await panel.ev('window.vault.updateSettings({dockAutoHide:false,dockSmartHide:false})');
  });
  const html = fs.readFileSync(path.join(root, 'app/renderer/dock.html'), 'utf8');
  const script = fs.readFileSync(path.join(root, 'app/renderer/dock.js'), 'utf8');
  const folderScript = fs.readFileSync(path.join(root, 'app/renderer/folder-stack.js'), 'utf8');
  const fixtureHtml = html.replace('class="hidden"', '').replace('<script src="folder-stack.js"></script>', '<script>' + folderScript + '</script>').replace('<script src="dock.js"></script>',
    `<script>(${rendererFixture.toString()})();</script><script>${script.replace(/<\/script/gi, '<\\/script')}</script>`);
  await dock.ev(`(() => { const frame=document.createElement('iframe');frame.id='regressionFixture';frame.style='position:fixed;inset:0;width:100%;height:100%;border:0;z-index:9999'; document.body.appendChild(frame);frame.srcdoc=${JSON.stringify(fixtureHtml)};return true; })()`);
  const frameEv = expression => dock.ev(`document.getElementById('regressionFixture').contentWindow.eval(${JSON.stringify(expression)})`);
  await until(() => frameEv('document.querySelectorAll(".dock-item").length === 3'), 'mock renderer ready');
  await check('window chooser stays within viewport on short dock; refreshed preview replaces image', async () => {
    await frameEv('document.querySelector(".dock-item").click()');
    await until(() => frameEv('document.getElementById("windowList").classList.contains("open")'), 'window chooser');
    const geometry = await frameEv('(() => {var r=document.getElementById("windowList").getBoundingClientRect();var b=document.querySelector(".dock-item").getBoundingClientRect();return {left:r.left,right:r.right,width:r.width,viewport:innerWidth,expected:Math.max(8,Math.min(b.left+b.width/2-r.width/2,innerWidth-r.width-8))};})()');
    assert.ok(geometry.left >= 7 && geometry.right <= geometry.viewport - 7, JSON.stringify(geometry));
    assert.ok(Math.abs(geometry.left - geometry.expected) < 2, JSON.stringify(geometry));
    const src = await frameEv('document.querySelector(".dock-preview").src');
    await frameEv('__windows[0].preview=__image("green")');
    await until(() => frameEv(`document.querySelector(".dock-preview").src !== ${JSON.stringify(src)}`), 'preview changes', 4000);
    return geometry;
  });
  await check('Esc closes one popover before leaving keyboard mode', async () => {
    await frameEv('__events.onKeyboardMode(true); document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
    assert.equal(await frameEv('document.body.classList.contains("kbd-mode")'), true);
    assert.equal(await frameEv('document.getElementById("windowList").classList.contains("open")'), false);
    await frameEv('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');
    assert.equal(await frameEv('document.body.classList.contains("kbd-mode")'), false);
    assert.equal(await frameEv('__calls.filter(c=>c.name==="keyboardExit").length'), 1);
  });
  await check('folder stack supports views, keyboard navigation, paging and explicit Explorer open', async () => {
    await dock.ev('window.dock.setPopover(true,true)');
    await pause(220);
    await frameEv('__folderMode=true;__calls.length=0;document.querySelector(".dock-item").click()');
    await until(() => frameEv('document.querySelectorAll("#stackEntries .stack-entry").length===2'), 'fixture stack');
    assert.equal(await frameEv('document.getElementById("stackBack").disabled'), true);
    assert.equal(await frameEv('document.querySelectorAll("#stackEntries .stack-name")[1].textContent'), '文件 & <标签>.txt');
    assert.equal(await frameEv('document.querySelectorAll("#stackEntries .stack-name label").length'), 0);
    await frameEv('document.querySelector("[data-stack-view=list]").click()');
    assert.equal(await frameEv('document.getElementById("folderStack").classList.contains("stack-list")'), true);
    await frameEv('document.querySelector(".stack-entry").focus();document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true,cancelable:true}))');
    assert.equal(await frameEv('document.activeElement.querySelector(".stack-name").textContent'), '文件 & <标签>.txt');
    await frameEv('document.querySelector(".stack-entry").click()');
    await until(() => frameEv('document.getElementById("stackTitle").textContent==="子目录"'), 'subdirectory');
    await frameEv('document.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowUp",altKey:true,bubbles:true,cancelable:true}))');
    await until(() => frameEv('document.getElementById("stackTitle").textContent==="测试堆栈"'), 'parent directory');
    await frameEv('document.getElementById("stackNext").click()');
    await until(() => frameEv('document.querySelectorAll(".stack-entry").length===1'), 'second stack page');
    await frameEv('document.getElementById("stackExplorer").click()');
    await until(() => frameEv('!document.getElementById("folderStack").classList.contains("open")'), 'Explorer dismiss');
    const open = await frameEv('__calls.filter(c=>c.name==="folderOpen").at(-1)');
    assert.equal(open.args[2], true);
    assert.equal(await frameEv('document.getElementById("stackEntries").childElementCount'), 0);
  });
  await check('folder errors remain visible and stale replies cannot reopen a dismissed stack', async () => {
    await frameEv('__folderDeferred=true;document.querySelector(".dock-item").click()');
    await until(() => frameEv('typeof __resolveFolder==="function"'), 'pending folder list');
    await frameEv('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}));__resolveFolder();__folderDeferred=false');
    await pause(100);
    assert.equal(await frameEv('document.getElementById("folderStack").classList.contains("open")'), false);
    assert.equal(await frameEv('document.getElementById("stackEntries").childElementCount'), 0);
    await frameEv('__folderError="没有权限读取此文件夹";document.querySelector(".dock-item").click()');
    await until(() => frameEv('document.getElementById("stackStatus").textContent==="没有权限读取此文件夹"'), 'folder read error');
    await frameEv('__folderError="";document.getElementById("stackRetry").click()');
    await until(() => frameEv('document.querySelectorAll(".stack-entry").length===2'), 'folder retry');
    await frameEv('__folderError="文件已删除";document.querySelectorAll(".stack-entry")[1].click()');
    await until(() => frameEv('document.getElementById("stackStatus").textContent==="文件已删除"'), 'file open failure');
    assert.equal(await frameEv('document.getElementById("folderStack").classList.contains("open")'), true);
    await frameEv('__events.onClosePopover();__folderError="";__folderMode=false');
    assert.equal(await frameEv('document.getElementById("stackEntries").childElementCount'), 0);
    await dock.ev('window.dock.setPopover(false)');
  });
  await check('projection and screenshot controls dispatch exactly once', async () => {
    await frameEv('__calls.length=0; document.getElementById("btnSys").click(); document.querySelector("#volumePanel [data-action=display-switch]").click(); document.getElementById("btnSys").click(); document.querySelector("#volumePanel [data-action=screen-clip]").click()');
    assert.deepEqual(await frameEv('__calls.filter(c=>["displaySwitch","screenClip","systemAction"].includes(c.name)).map(c=>c.name)'), ['displaySwitch', 'screenClip']);
  });
  await check('internal drag can leave and return; running app pins before target', async () => {
    await frameEv(`(() => { __calls.length=0; var nodes=document.querySelectorAll('.dock-item');var dt=new DataTransfer();
      __drag(nodes[2],'dragstart',dt);__drag(document.getElementById('dock'),'dragleave',dt);
      __drag(nodes[0],'dragover',dt);__drag(nodes[0],'drop',dt); })()`);
    const calls = await frameEv('__calls.filter(c=>c.name==="pinPaths")');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].args, [['C:\\test\\app2.exe'], 'C:\\test\\app0.exe']);
    assert.equal(await frameEv('__calls.filter(c=>c.name==="setDragging").at(-1).args[0]'), false);
  });
  await check('external Explorer-style file drop resolves paths through preload API', async () => {
    await frameEv(`(() => { __calls.length=0;var dt=new DataTransfer();dt.items.add(new File(['x'],'测试.txt'));var bar=document.getElementById('dock');__drag(bar,'dragover',dt);__drag(bar,'drop',dt); })()`);
    assert.deepEqual(await frameEv('__calls.find(c=>c.name==="pinPaths").args[0]'), ['C:\\drop\\测试.txt']);
  });
  await check('hide cancels drag state and long dock accepts vertical wheel scrolling', async () => {
    await frameEv(`(() => {var dt=new DataTransfer();__drag(document.querySelector('.dock-item'),'dragstart',dt);__events.onVisibility(false);__events.onVisibility(true);
      __items=Array.from({length:50},(_,i)=>({path:'C:\\long'+i+'.exe',name:'应用'+i,pinned:true}));__events.onItems(__items);})()`);
    assert.equal(await frameEv('__calls.filter(c=>c.name==="setDragging").at(-1).args[0]'), false);
    await pause(250);
    const scroll = await frameEv(`(() => {var list=document.getElementById('dockItems');list.scrollLeft=0;list.dispatchEvent(new WheelEvent('wheel',{deltaY:160,bubbles:true,cancelable:true}));return {left:list.scrollLeft,width:list.clientWidth,total:list.scrollWidth};})()`);
    assert.ok(scroll.total > scroll.width && scroll.left > 0, JSON.stringify(scroll));
    return scroll;
  });
  await check('renderer and IPC sessions have no uncaught errors', async () => {
    assert.deepEqual(await frameEv('__errors'), []);
    assert.deepEqual(sessions.flatMap(s => s.errors), []);
  });
  console.log(JSON.stringify({ ok: true, checks: checks.length, results: checks }, null, 2));
} catch (error) {
  console.error(error.stack);
  console.error(stderr);
  console.log(JSON.stringify({ ok: false, checks: checks.length, results: checks, error: error.message }, null, 2));
  process.exitCode = 1;
} finally {
  for (const session of sessions) session.ws.close();
  if (child?.pid) {
    try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch { /* already quit */ }
    await pause(400);
  }
  fs.rmSync(state, { recursive: true, force: true });
}
