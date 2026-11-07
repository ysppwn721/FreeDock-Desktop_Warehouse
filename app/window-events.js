'use strict';
const { spawn } = require('node:child_process');

module.exports = function watchWindowEvents(executable, onEvent, log, spawnProcess = spawn) {
  const child = spawnProcess(executable, ['window-events', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => {});
  const requests = new Map();
  let nextRequest = 0, fastMinimize = false, fastRestore = false;
  function failPending() {
    for (const request of requests.values()) { clearTimeout(request.timeout); request.resolve(null); }
    requests.clear(); fastMinimize = false; fastRestore = false;
  }
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    buffer += chunk;
    const lines = buffer.split('\n'); buffer = lines.pop();
    if (buffer.length > 16000) buffer = '';
    for (const line of lines) {
      try {
        const event = JSON.parse(line.replace(/^\uFEFF/, '').trim());
        if (event.event === 'ready') { fastMinimize = !!event.fastMinimize; fastRestore = !!event.fastRestore; }
        if (event.event === 'minimize-result' || event.event === 'restore-result') {
          const request = requests.get(event.id);
          if (request) { clearTimeout(request.timeout); requests.delete(event.id); request.resolve({ ok: event.ok, out: event.out }); }
        } else onEvent(event);
      } catch (_) { /* ignore incomplete native output */ }
    }
  });
  child.on('error', error => log('window events failed:', error.message));
  child.on('exit', failPending);
  const stop = () => { failPending(); child.stdin.end(); };
  stop.prepare = hwnd => { if (!child.stdin.destroyed) child.stdin.write(String(hwnd || 0) + '\n'); };
  const command = (action, available, hwnd) => {
    if (!available || child.stdin.destroyed || child.exitCode !== null) return Promise.resolve(null);
    return new Promise(resolve => {
      const id = ++nextRequest;
      const timeout = setTimeout(() => { requests.delete(id); resolve(null); }, action === 'restore' ? 400 : 240);
      requests.set(id, { resolve, timeout });
      child.stdin.write(action + ' ' + id + ' ' + hwnd + '\n', error => {
        if (!error) return;
        const request = requests.get(id);
        if (request) { clearTimeout(timeout); requests.delete(id); resolve(null); }
      });
    });
  };
  stop.minimize = hwnd => command('minimize', fastMinimize, hwnd);
  stop.restore = hwnd => command('restore', fastRestore, hwnd);
  return stop;
};
