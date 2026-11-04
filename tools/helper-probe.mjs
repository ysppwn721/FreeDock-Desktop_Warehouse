/**
 * 手测 DesktopIcons 的 serve 协议：只验证常驻助手本身，不启动整个 app。
 * 用法：node tools/helper-probe.mjs [--exe=app/bin/DesktopIcons-next.exe] [--cmd=tray-list --cmd="tray-list --diag"]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = 'C:\\Users\\Administrator\\Desktop\\桌面整理大师';
const argv = process.argv.slice(2);
const exeArg = (argv.find((a) => a.startsWith('--exe=')) || '').split('=')[1];
const exe = path.isAbsolute(exeArg || '') ? exeArg : path.join(ROOT, exeArg || 'app\\bin\\DesktopIcons-next.exe');
const cmds = argv.filter((a) => a.startsWith('--cmd=')).map((a) => a.slice(6));
if (!cmds.length) cmds.push('tray-state', 'tray-list --diag', 'tray-list');
if (!fs.existsSync(exe)) {
  console.log(JSON.stringify({ ok: false, error: `missing ${exe}` }));
  process.exit(1);
}

const END = '__DSH_END__';
const startedAt = Date.now();
const proc = spawn(exe, ['serve'], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
let stderr = '';
let sentAt = 0;
const queue = [...cmds];
const results = [];

function sendNext() {
  if (!queue.length) return;
  sentAt = Date.now();
  proc.stdin.write(queue[0] + '\n');
}

function done(code) {
  console.log(JSON.stringify({
    ok: code === 0,
    exe: path.relative(ROOT, exe),
    totalMs: Date.now() - startedAt,
    results,
    pending: queue,
    rest: buf.slice(0, 300) || undefined,
    stderr: stderr.slice(0, 500) || undefined,
  }, null, 2));
  try { proc.kill(); } catch { /* ignore */ }
  process.exit(code);
}

function pump() {
  for (;;) {
    const at = buf.indexOf(END);
    if (at < 0) break;
    const payload = buf.slice(0, at).replace(/\r?\n$/, '');
    buf = buf.slice(at + END.length).replace(/^\r?\n/, '');
    const cmd = queue.shift();
    const ms = Date.now() - sentAt;
    let parsed = null;
    try { parsed = JSON.parse(payload); } catch { /* 文本模式 */ }
    results.push({
      cmd,
      ms,
      bytes: payload.length,
      json: parsed ? {
        ok: parsed.ok,
        src: parsed.src,
        count: parsed.items ? parsed.items.length : undefined,
        withIcon: parsed.items ? parsed.items.filter((i) => /^data:image/.test(i.icon || '')).length : undefined,
        names: parsed.items ? parsed.items.map((i) => i.n) : undefined,
        labels: parsed.items ? parsed.items.map((i) => i.label) : undefined,
        diag: parsed.diag || undefined,
        how: parsed.how,
      } : null,
      text: parsed ? undefined : payload.slice(0, 200),
    });
    if (!queue.length) return done(0);
    sendNext();
  }
}

proc.stdout.setEncoding('utf8');
proc.stdout.on('data', (chunk) => { buf += chunk; pump(); });
proc.stderr.setEncoding('utf8');
proc.stderr.on('data', (chunk) => { stderr += chunk; });
proc.on('exit', (code) => {
  if (queue.length) done(1);
});
proc.on('error', (error) => {
  console.log(JSON.stringify({ ok: false, error: error.message, results }, null, 2));
  process.exit(1);
});

sendNext();
setTimeout(() => done(1), 90000);
