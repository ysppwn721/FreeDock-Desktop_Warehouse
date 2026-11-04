import path from 'node:path';

/**
 * 在真实应用里模拟“点 Dock 图标”：window.dock.open(<匹配到的条目>)。
 * 用法：node tools/dock-open-once.mjs qq [port]
 */
const PORT = Number(process.argv[3] || process.env.PORT || 9223);
const KEY = (process.argv[2] || '').toLowerCase();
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
const items = await ev('window.dock.getItems()');
const hit = (items || []).find((it) => `${it.title} ${path.basename(it.path || '')}`.toLowerCase().includes(KEY));
if (!hit) { console.log('NO_ITEM', KEY); process.exit(3); }
console.log('item:', hit.title, hit.path);
console.log('open:', JSON.stringify(await ev(`window.dock.open(${JSON.stringify(hit.path)})`)));
try { ws.close(); } catch { /* ignore */ }
