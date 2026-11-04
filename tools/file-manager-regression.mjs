import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const state = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-explorer-'));
fs.mkdirSync(path.join(state, 'data'));
fs.writeFileSync(path.join(state, 'data', 'settings.json'), JSON.stringify({ firstRunDone: true, autoLaunch: false,
  hideDesktopIcons: false, dockPinsInitialized: true, dockPins: [], dockAutoHide: false }));
const helper = path.join(root, 'app', 'bin', 'DesktopIcons-next.exe');
const native = (mode, args = []) => execFileSync(helper, [mode, ...args], { encoding: 'utf8', windowsHide: true }).trim();
const taskWindows = () => JSON.parse(native('task-windows'));
const before = new Set(taskWindows().map((w) => w.h));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const port = 9359;
const child = spawn(path.join(root, 'runtime', 'electron', 'electron.exe'),
  [path.join(root, 'app'), '--integration-test', `--test-state=${state}`, `--remote-debugging-port=${port}`],
  { cwd: root, env, stdio: 'ignore' });
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clients = [];
const results = [];
function check(name, value) { results.push({ name, pass: !!value }); console.log(`${value ? 'PASS' : 'FAIL'} ${name}`); assert.ok(value, name); }
async function until(fn, label) {
  for (let n = 0; n < 75; n++) { const value = await fn(); if (value) return value; await delay(200); }
  throw new Error('Timed out: ' + label);
}
async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (event) => { const m = JSON.parse(event.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++seq;
    const timeout = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout')); }, 15000);
    pending.set(id, (m) => { clearTimeout(timeout); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'Evaluation failed');
    return r.result?.value;
  };
  const client = { ws, call, evaluate };
  clients.push(client);
  return client;
}
try {
  const targets = await until(async () => { try { const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); return list.length >= 2 && list; } catch { return false; } }, 'startup');
  const dock = await connect(targets.find((t) => /dock\.html/.test(t.url)));
  const panel = await connect(targets.find((t) => /index\.html/.test(t.url)));
  await until(() => dock.evaluate('window.dock && typeof window.dock.fileManager === "function"'), 'preload');
  await until(() => dock.evaluate('window.dock.testState().then(s=>s.visible)'), 'Dock visible');
  await dock.evaluate('window.dock.openPanel(); true');
  await delay(300);
  const opened = await dock.evaluate('window.dock.fileManager()');
  console.log('Launch result:', opened);
  check('File manager IPC returns a successful result', opened?.ok);
  const explorer = await until(() => taskWindows().find((w) => w.h === opened.hwnd && /[\\/]explorer\.exe$/i.test(w.exe) && w.v && !w.m && /此电脑|This PC/i.test(w.t)), 'visible This PC window');
  check('This PC is a real visible native Explorer window', !!explorer);
  await until(() => taskWindows().some((w) => w.h === explorer.h && w.a), 'Explorer foreground');
  check('Opened Explorer receives foreground focus', true);
  check('Full-screen desktop panel is hidden after launch', await panel.evaluate('document.hidden'));
  await dock.evaluate('window.dock.openPanel(); true');
  await delay(300);
  await dock.evaluate('document.getElementById("btnFiles").click(); true');
  await until(() => taskWindows().some((w) => /[\\/]explorer\.exe$/i.test(w.exe) && w.v && !w.m && w.a && /此电脑|This PC/i.test(w.t)), 'button opens Explorer');
  check('Dock folder button opens or activates This PC', true);
  check('Dock button releases the full-screen panel', await panel.evaluate('document.hidden'));
  check('Folder button has an accessible label', await dock.evaluate('!!document.getElementById("btnFiles").getAttribute("aria-label")'));
  const log = await until(() => {
    const value = fs.readFileSync(path.join(state, 'logs', 'main.log'), 'utf8');
    return (value.match(/file manager opened: This PC/g) || []).length === 2 && value;
  }, 'second button launch completed');
  check('Both launches are recorded without suppressed failures', (log.match(/file manager opened: This PC/g) || []).length === 2);
  await panel.evaluate('window.vault.quitApp(); true').catch(() => {});
} catch (error) {
  results.push({ name: 'Unexpected regression', pass: false, detail: error.message });
  console.error(error.stack);
  process.exitCode = 1;
} finally {
  for (const client of clients) client.ws.close();
  for (const w of taskWindows()) {
    if (!before.has(w.h) && /[\\/]explorer\.exe$/i.test(w.exe) && /此电脑|This PC/i.test(w.t)) native('close-window', [String(w.h)]);
  }
  try { child.kill(); } catch {}
  const out = path.join(root, 'screenshots', 'file-manager-regression');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
  console.log('Results:', out, '\nIsolated state:', state);
}
