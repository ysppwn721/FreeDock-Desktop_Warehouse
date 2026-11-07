// Real transparent Electron rendering, with no native hooks or user apps.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'genie-render-'));
const label = process.argv.find(a => a.startsWith('--label='))?.slice(8) || 'after';
const renderer = process.argv.find(a => a.startsWith('--renderer='))?.slice(11) || path.join(root, 'app/renderer/genie.js');
const server = net.createServer();
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
await new Promise(resolve => server.close(resolve));
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const events = [];
let child, ws, features;
async function until(fn, label, timeout = 12000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch {} await pause(20); }
  throw new Error('Timeout: ' + label);
}
const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))] || 0;
function fixtureMain(options) {
  const { app, BrowserWindow, ipcMain, screen } = require('electron');
  app.setPath('userData', options.profile);
  app.commandLine.appendSwitch('remote-debugging-port', String(options.port));
  let win;
  for (const name of ['painted', 'presented', 'expanded', 'done']) ipcMain.on('genie:' + name, (_, id) => console.log(JSON.stringify({ event: name, id })));
  ipcMain.on('bench:command', (_, channel, payload) => {
    if (win) win.webContents.send('genie:' + channel, payload);
  });
  app.whenReady().then(() => {
    const b = screen.getPrimaryDisplay().bounds;
    win = new BrowserWindow({ x: b.x, y: b.y, width: b.width, height: b.height, transparent: true, frame: false,
      show: false, focusable: false, skipTaskbar: true, hasShadow: false,
      webPreferences: { preload: options.preload, contextIsolation: true, sandbox: true } });
    win.setAlwaysOnTop(true, 'screen-saver'); win.setIgnoreMouseEvents(true);
    win.loadFile(options.html);
    win.webContents.once('did-finish-load', () => { win.showInactive(); console.log(JSON.stringify({ event: 'ready', features: app.getGPUFeatureStatus() })); });
  });
}
function fixtureImage() {
  const c = document.createElement('canvas'); c.width = 1440; c.height = 900;
  const x = c.getContext('2d');
  x.fillStyle = '#dff2fb'; x.fillRect(0, 0, c.width, c.height); x.fillStyle = '#87bce0'; x.fillRect(0, 0, c.width, 64);
  x.font = '28px Segoe UI'; x.fillStyle = '#24406b'; x.fillText('Window → Dock · animation performance', 30, 43);
  for (let y = 100; y < 900; y += 70) for (let i = 30; i < 1440; i += 180) {
    x.fillStyle = (i / 180 + y / 70) % 2 > 1 ? '#bedff0' : '#f5fcff'; x.fillRect(i, y, 156, 50);
    x.fillStyle = '#547997'; x.font = '16px Segoe UI'; x.fillText('Desktop Vault', i + 8, y + 30);
  }
  return c.toDataURL('image/png');
}
try {
  // Use identical callback-time measurement for the older renderer, whose
  // original drawMs also included time spent waiting for the callback to run.
  const source = fs.readFileSync(renderer, 'utf8')
    .replace('const progress = clamp((now - start) / duration); draw(progress);', 'const drawingAt = performance.now(); const progress = clamp((now - start) / duration); draw(progress);')
    .replace('frameStats.drawMs = performance.now() - now;', 'frameStats.drawMs = performance.now() - drawingAt;');
  fs.writeFileSync(path.join(temp, 'genie.js'), source);
  fs.copyFileSync(path.join(root, 'app/renderer/genie.html'), path.join(temp, 'genie.html'));
  fs.writeFileSync(path.join(temp, 'preload.cjs'), fs.readFileSync(path.join(root, 'app/preload-genie.js'), 'utf8') +
    '\ncontextBridge.exposeInMainWorld("genieBench",{send:(channel,payload)=>ipcRenderer.send("bench:command",channel,payload)});');
  fs.writeFileSync(path.join(temp, 'main.cjs'), '(' + fixtureMain.toString() + ')(' + JSON.stringify({
    profile: path.join(temp, 'profile'), port, preload: path.join(temp, 'preload.cjs'), html: path.join(temp, 'genie.html')
  }) + ')');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(path.join(root, 'runtime/electron/electron.exe'), [path.join(temp, 'main.cjs')], { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stderr.on('data', text => { if (/Error|error|failed/i.test(String(text))) process.stderr.write(text); });
  let lines = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', text => {
    lines += text; const rows = lines.split('\n'); lines = rows.pop();
    for (const row of rows) { try { const e = JSON.parse(row); events.push(e); if (e.features) features = e.features; } catch {} }
  });
  await until(() => events.some(e => e.event === 'ready'), 'overlay loaded', 25000);
  const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
  ws = new WebSocket(targets.find(t => t.url.endsWith('/genie.html')).webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  ws.onmessage = event => { const m = JSON.parse(event.data); if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++sequence; pending.set(id, m => m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result));
    ws.send(JSON.stringify({ id, method, params }));
  });
  const ev = async expression => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const dimensions = await ev('({width:innerWidth,height:innerHeight})');
  const image = await ev('(' + fixtureImage.toString() + ')()');
  await ev('(()=>{const original=requestAnimationFrame;window.requestAnimationFrame=callback=>original(now=>{const n=window.__genieFrame?.frames;callback(now);if(window.__bench?.active&&window.__genieFrame?.frames!==n)__bench.drawTimes.push(now);});})()');
  const send = (channel, payload) => ev('window.genieBench.send(' + JSON.stringify(channel) + ',' + JSON.stringify(payload) + ')');
  const samples = [];
  for (let id = 1; id <= 4; id++) {
    await send('prepare', { id, image, from: { x: 0, y: 0, width: dimensions.width, height: dimensions.height - 90 },
      target: { x: dimensions.width / 2 - 24, y: dimensions.height - 60, width: 48, height: 48 }, duration: 540 });
    await until(() => events.some(e => e.event === 'painted' && e.id === id), 'prepared frame');
    await ev('window.__bench={active:true,drawTimes:[]};');
    await send('start', id);
    if (id === 4) {
      await until(() => ev('window.__genieFrame?.progress>.3 && window.__genieFrame?.progress<.8 && window.__genieFrame?.id===4'), 'midframe');
      const capture = await call('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(root, 'data/tmp/genie-render-' + label + '.png'), Buffer.from(capture.data, 'base64'));
    }
    await until(() => events.some(e => e.event === 'done' && e.id === id), 'finished animation');
    const result = await ev('(()=>{__bench.active=false;return {times:__bench.drawTimes,stats:window.__genieFrame,canvas:{width:canvas.width,height:canvas.height,opacity:canvas.style.opacity}};})()');
    assert.deepEqual(result.canvas, { width: 1, height: 1, opacity: '0' });
    assert.ok(result.stats.frames > 5, 'Animation produces more than a few jumps');
    const intervals = result.times.slice(1).map((t, i) => t - result.times[i]);
    if (id < 4) samples.push({ frames: result.stats.frames, renderer: result.stats.renderer || 'canvas2d',
      averageDrawMs: result.stats.totalDrawMs / result.stats.frames, maxDrawMs: result.stats.maxDrawMs,
      totalDrawMs: result.stats.totalDrawMs, pixels: result.stats.pixelCount,
      medianIntervalMs: percentile(intervals, .5), p95IntervalMs: percentile(intervals, .95),
      over25ms: intervals.filter(t => t > 25).length, over50ms: intervals.filter(t => t > 50).length });
  }
  let reverse = false;
  if (!process.argv.some(a => a.startsWith('--renderer='))) {
    await send('prepare', { id: 5, image, from: { x: 20, y: 20, width: dimensions.width - 40, height: dimensions.height - 100 },
      target: { x: dimensions.width / 2, y: dimensions.height - 60, width: 48, height: 48 }, direction: 'restore', duration: 420 });
    await until(() => events.some(e => e.event === 'painted' && e.id === 5), 'reverse prepared');
    await send('start', 5);
    await until(() => events.some(e => e.event === 'expanded' && e.id === 5), 'reverse expanded');
    assert.equal(events.some(e => e.event === 'done' && e.id === 5), false, 'Expanded proxy stays until the native restore acknowledges');
    assert.equal(await ev('window.__genieFrame.direction'), 'restore');
    assert.equal(await ev('canvas.getContext("2d").getImageData(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1).data[3]'), 255);
    await send('release', 5);
    await until(() => events.some(e => e.event === 'done' && e.id === 5), 'reverse released');
    assert.equal(await ev('canvas.width*canvas.height'), 1);
    reverse = true;
  }
  const report = { ok: true, label, dimensions, features, samples, reverse };
  fs.writeFileSync(path.join(root, 'data/tmp/genie-render-' + label + '.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  ws?.close();
  if (child?.pid) { try { execFileSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch {} }
  await pause(250);
  // Only the mkdtemp directory owned by this fixture.
  fs.rmSync(temp, { recursive: true, force: true });
}
