import path from 'node:path';

/**
 * 在真实应用里呼出主面板：window.dock.openPanel()
 * 用法：node tools/dock-panel-open.mjs [port]
 */
const PORT = Number(process.argv[2] || process.env.PORT || 9223);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function list() {
  for (let i = 0; i < 30; i += 1) {
    try { return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); } catch { await sleep(300); }
  }
  return [];
}
const list_ = await list();
const target = list_.find((t) => /dock\.html/.test(t.url));
if (!target) { console.log('NO_DOCK'); process.exit(2); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
const call = await new Promise((resolve, reject) => {
  ws.onopen = () => {
    let seq = 0;
    const pend = new Map();
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
    resolve((method, params = {}) => new Promise((res) => { const id = ++seq; pend.set(id, res); ws.send(JSON.stringify({ id, method, params })); }));
  };
  ws.onerror = reject;
});
await call('Runtime.enable');
const ev = async (expr) => {
  const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  return r.result && r.result.result ? r.result.result.value : (r.result && r.result.exceptionDetails);
};
console.log('openPanel:', JSON.stringify(await ev('window.dock.openPanel()')));
try { ws.close(); } catch { /* ignore */ }
