/**
 * tray-host 端到端探针：确认「别人 PostMessage 过来的托盘点击」能不能到达应用。
 *
 * 做法：起常驻助手 serve -> tray-host start -> 起一个自带日志的测试托盘图标
 * -> 在 tray-host list 里找到它 -> 分别发左键/右键/double -> 读日志。
 *
 * 用法：node tools/tray-host-probe.mjs [--exe=app/bin/DesktopIcons-next.exe]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const argv = process.argv.slice(2);
const exeArg = (argv.find((a) => a.startsWith('--exe=')) || '').split('=')[1];
const exe = path.isAbsolute(exeArg || '') ? exeArg : path.join(ROOT, exeArg || 'app\\bin\\DesktopIcons-next.exe');
const ICON_JS = path.join(ROOT, 'tools\\tray-test-icon.js');
const LOG = path.join(ROOT, 'data\\tmp\\tray-host-click.log');
const END = '__DSH_END__';

if (!fs.existsSync(exe)) {
  console.log(JSON.stringify({ ok: false, error: `missing ${exe}` }));
  process.exit(1);
}
fs.mkdirSync(path.dirname(LOG), { recursive: true });
try { fs.unlinkSync(LOG); } catch { /* ignore */ }

const report = { steps: [] };
function step(name, detail) {
  report.steps.push({ name, ...detail });
  console.log(`- ${name}: ${JSON.stringify(detail)}`);
}

const helper = spawn(exe, ['serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
let stderr = '';
const waiters = [];
let current = null;

helper.stdout.setEncoding('utf8');
helper.stdout.on('data', (chunk) => {
  buf += chunk;
  for (;;) {
    const at = buf.indexOf(END);
    if (at < 0) break;
    const payload = buf.slice(0, at).replace(/\r?\n$/, '');
    buf = buf.slice(at + END.length).replace(/^\r?\n/, '');
    const waiter = waiters.shift();
    if (waiter) waiter(payload);
  }
});
helper.stderr.setEncoding('utf8');
helper.stderr.on('data', (chunk) => { stderr += chunk; });

function send(line) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setTimeout(() => reject(new Error(`timeout: ${line}`)), 20000);
    waiters.push((payload) => {
      clearTimeout(timer);
      let json = null;
      try { json = JSON.parse(payload); } catch { /* 文本输出 */ }
      resolve({ line, ms: Date.now() - startedAt, json, text: json ? undefined : payload.slice(0, 200) });
    });
    helper.stdin.write(line + '\n');
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const start = await send('tray-host start');
  step('tray-host start', { ms: start.ms, json: start.json });
  if (!start.json || start.json.ok !== true) throw new Error('tray-host start failed');

  // 注意：ELECTRON_RUN_AS_NODE 必须真的删掉，置空字符串 Electron 仍会当纯 Node 跑
  const iconEnv = { ...process.env, TRAY_TEST_MS: '240000', TRAY_LOG: LOG };
  delete iconEnv.ELECTRON_RUN_AS_NODE;
  const icon = spawn(path.join(ROOT, 'runtime\\electron\\electron.exe'), [ICON_JS], {
    cwd: ROOT,
    env: iconEnv,
    stdio: 'ignore',
    windowsHide: true,
  });
  await sleep(2500);

  let found = null;
  for (let attempt = 0; attempt < 12 && !found; attempt += 1) {
    const list = await send('tray-host list');
    const items = (list.json && list.json.items) || [];
    found = items.find((item) => /托盘刷新测试/.test(`${item.n || ''} ${item.label || ''} ${item.t || ''}`)) || null;
    if (!found) {
      step(`list #${attempt + 1}`, { count: items.length, names: items.map((i) => i.label || i.n).slice(0, 8) });
      await sleep(1000);
    }
  }
  if (!found) throw new Error('test icon never showed up in tray-host list');
  step('found', { i: found.i, n: found.n, label: found.label, iconChars: (found.icon || '').length });

  const left = await send(`tray-host click ${found.i}`);
  step('click left', { ms: left.ms, json: left.json && { ok: left.json.ok, how: left.json.how, pmOk: left.json.pmOk, pmFail: left.json.pmFail } });
  await sleep(1200);

  const right = await send(`tray-host click ${found.i} --button=right`);
  step('click right', { ms: right.ms, json: right.json && { ok: right.json.ok, how: right.json.how, pmOk: right.json.pmOk, pmFail: right.json.pmFail } });
  await sleep(1200);

  const lines = fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split(/\r?\n/).filter(Boolean) : [];
  step('app log', { lines });

  const stop = await send('tray-host stop');
  step('tray-host stop', { ms: stop.ms, json: stop.json });
  try { icon.kill(); } catch { /* ignore */ }
  report.ok = lines.length > 0;
  report.note = lines.length ? '点击消息到达了应用 WndProc' : '应用没有收到任何回调（投递未生效）';
}

main()
  .catch((error) => {
    report.ok = false;
    report.error = error.message;
    if (stderr) report.stderr = stderr.slice(0, 400);
  })
  .finally(() => {
    try { helper.kill(); } catch { /* ignore */ }
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  });
