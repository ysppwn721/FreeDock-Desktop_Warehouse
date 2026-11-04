// 临时调试工具：对正在运行的实例发一条 Runtime.evaluate，打印结果。
// 用法：node tools/probe/out/cdp-call.mjs <port> <page-substr> '<expression>'
//       node tools/probe/out/cdp-call.mjs <port> <page-substr> --file=<js 文件>
import fs from 'node:fs';

const [port, pageSub, ...rest] = process.argv.slice(2);
const fileArg = rest.find((a) => a.startsWith('--file='));
const expression = fileArg ? fs.readFileSync(fileArg.slice('--file='.length), 'utf8') : rest.join(' ');

const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const page = list.find((p) => p.type === 'page' && p.url.includes(pageSub || ''));
if (!page) {
  console.error('no page matching', pageSub, 'have:', list.map((p) => p.url).join(', '));
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve } = pending.get(msg.id);
    pending.delete(msg.id);
    resolve(msg);
  }
};
function send(method, params) {
  const id = ++seq;
  return new Promise((resolve) => {
    pending.set(id, { resolve });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

await new Promise((resolve) => { ws.onopen = resolve; });
const res = await send('Runtime.evaluate', {
  expression,
  awaitPromise: true,
  returnByValue: true,
  timeout: 30000,
});
const out = res.result && res.result.result;
console.log(JSON.stringify(out && out.value !== undefined ? out.value : res, null, 2));
ws.close();
