/**
 * 桌面仓库 · 真实 Electron 端到端测试（CDP 驱动）
 * 用法：node tools/e2e.mjs
 * 依赖：Node 22+ 内置 fetch / WebSocket；Electron 以 --remote-debugging-port 启动
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ELECTRON = path.join(ROOT, 'runtime', 'electron', 'electron.exe');
const APP = path.join(ROOT, 'app');
const OUT = path.join(ROOT, 'screenshots', 'e2e');
const PORT = 9333;

fs.mkdirSync(OUT, { recursive: true });

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : '  ' + JSON.stringify(detail)}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

const PS_EXE = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const ICON_PS = path.join(ROOT, 'app', 'ps', 'desktop-icons.ps1');

function runIcons(mode) {
  try {
    return execFileSync(PS_EXE, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ICON_PS, mode],
      { encoding: 'utf8', windowsHide: true, timeout: 25000 }).trim();
  } catch (err) {
    return 'ERR:' + (err && err.message ? err.message : String(err));
  }
}

function queryDesktopIcons() { return runIcons('query'); }

async function waitForTarget(timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch { /* not ready */ }
    await sleep(400);
  }
  throw new Error('CDP target not found');
}

async function main() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(ELECTRON, [APP, '--safe', `--remote-debugging-port=${PORT}`], {
    cwd: ROOT,
    env,
    detached: false,
    stdio: 'ignore'
  });
  child.unref();

  const target = await waitForTarget();
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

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

  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (pending.has(id)) { pending.delete(id); reject(new Error(`timeout ${method}`)); }
      }, 30000);
    });
  }

  async function evaluate(expression) {
    const resp = await call('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true
    });
    const r = resp.result || {};
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result ? r.result.value : undefined;
  }

  async function shot(name) {
    const resp = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(resp.result.data, 'base64'));
    return file;
  }

  await call('Runtime.enable');
  await call('Page.enable');
  await sleep(2500);

  // ---------- 1. 基础渲染 ----------
  const status = await evaluate('window.vault.status()');
  check('vault.status 可用', !!status && /^\d+\.\d+\.\d+$/.test(String(status.version || '')), { version: status && status.version, hotkey: status && status.hotkey, itemCount: status && status.itemCount });
  const tileCount = await evaluate("document.querySelectorAll('.tile').length");
  check('全部条目渲染', tileCount > 100, { tileCount });
  const navLabels = await evaluate("[...document.querySelectorAll('#navBase .nav-item')].map(function(n){return n.textContent.trim()})");
  check('分栏导航 6 项', Array.isArray(navLabels) && navLabels.length === 6, navLabels);
  await shot('01-all');

  // ---------- 2. 分栏切换 ----------
  async function clickNav(label) {
    await evaluate(`(function(){
      var items=[].slice.call(document.querySelectorAll('#navBase .nav-item'));
      var hit=items.filter(function(n){
        var t=n.querySelector('.nav-label');
        return t && t.textContent.trim()==='${label}'
      })[0];
      if(hit){hit.click();return true} return false
    })()`);
    await sleep(450);
    return evaluate("document.querySelectorAll('.tile').length");
  }
  const scanCounts = await evaluate('window.vault.scan(false).then(function(r){return r.counts})');
  const shortcuts = await clickNav('快捷方式');
  check('快捷方式分栏', shortcuts === scanCounts.shortcut, { shortcuts, expect: scanCounts.shortcut });
  const folders = await clickNav('文件夹');
  check('文件夹分栏', folders === scanCounts.folder, { folders, expect: scanCounts.folder });
  const files = await clickNav('文件');
  check('文件分栏', files === scanCounts.file, { files, expect: scanCounts.file });
  await shot('02-files');

  // ---------- 3. 搜索 ----------
  await clickNav('全部');
  const searchResult = await evaluate(`(function(){
    var input=document.querySelector('#searchInput');
    input.value='pwn'; input.dispatchEvent(new Event('input',{bubbles:true}));
    return true
  })()`);
  await sleep(500);
  const searchCount = await evaluate("document.querySelectorAll('.tile').length");
  check('搜索过滤生效', searchCount > 0 && searchCount < 118, { searchCount, searchResult });
  await shot('03-search');
  await evaluate(`(function(){var i=document.querySelector('#searchInput');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await sleep(400);

  // ---------- 4. 设置弹窗 + 隐藏桌面图标 ----------
  await evaluate("document.querySelector('#btnSettings').click()");
  await sleep(700);
  const modalOpen = await evaluate("!!document.querySelector('.modal-layer .modal')");
  check('设置弹窗打开', modalOpen, { modalOpen });
  const settingsRows = await evaluate("document.querySelectorAll('.modal-layer .setting-row').length");
  check('设置项渲染', settingsRows >= 8, { settingsRows });
  await shot('04-settings');

  // 先把状态归零：确保 "显示图标 + 设置为 false"，避免历史设置干扰判断
  await evaluate("window.vault.setDesktopIconsHidden(false)");
  await sleep(1800);
  const startHidden = await evaluate('window.vault.status().then(function(s){return s.desktopIconsHidden})');
  const startSys = queryDesktopIcons();
  check('初始状态为显示', startHidden === false && startSys === 'SHOWN', { startHidden, startSys });

  const toggleExists = await evaluate("!!document.querySelector('#setHideDesktopIcons')");
  check('隐藏桌面图标开关存在', toggleExists === true, { toggleExists });
  const checkedStart = await evaluate("document.querySelector('#setHideDesktopIcons').checked");
  check('开关初始未勾选', checkedStart === false, { checkedStart });

  await evaluate("var i=document.querySelector('#setHideDesktopIcons'); if(i) i.click();");
  await sleep(3200);
  const afterHidden = await evaluate('window.vault.status().then(function(s){return s.desktopIconsHidden})');
  const checkedAfter = await evaluate("document.querySelector('#setHideDesktopIcons').checked");
  const sysHidden = queryDesktopIcons();
  check('切换隐藏桌面图标（面板状态）', afterHidden === true && checkedAfter === true, { afterHidden, checkedAfter });
  check('切换隐藏桌面图标（系统真实状态）', sysHidden === 'HIDDEN', { sysHidden });
  await shot('05-icons-hidden');

  await evaluate("var i=document.querySelector('#setHideDesktopIcons'); if(i) i.click();");
  await sleep(3200);
  const restoredHidden = await evaluate('window.vault.status().then(function(s){return s.desktopIconsHidden})');
  const checkedRestored = await evaluate("document.querySelector('#setHideDesktopIcons').checked");
  const sysShown = queryDesktopIcons();
  check('恢复桌面图标开关', restoredHidden === false && checkedRestored === false && sysShown === 'SHOWN', { restoredHidden, checkedRestored, sysShown });

  await evaluate("var c=document.querySelector('.modal-layer .modal-close'); if(c) c.click();");
  await sleep(500);

  // ---------- 5. 回档：改设置 → 快照 → 再改 → 回档 ----------
  const rollback = await evaluate(`(async function(){
    var api=window.vault;
    await api.updateSettings({sortMode:'name'});
    var snap=await api.createSnapshot('E2E-回档测试');
    await api.updateSettings({sortMode:'size'});
    var before=(await api.getSettings()).sortMode;
    var r=await api.restoreSnapshot(snap.id,{});
    var after=(await api.getSettings()).sortMode;
    return {snapId:snap.id, before:before, after:after, ok:r.ok, error:r.error||null};
  })()`);
  check('改设置→快照→再改→回档', rollback && rollback.ok && rollback.after === 'name' && rollback.before === 'size', rollback);

  const snapshots = await evaluate('window.vault.listSnapshots()');
  check('回档中心快照列表', Array.isArray(snapshots) && snapshots.length >= 2, { count: snapshots && snapshots.length });
  const preRestore = (snapshots || []).filter((s) => s.kind === 'pre-restore').length;
  check('回档前自动生成 pre-restore 快照', preRestore >= 1, { preRestore });

  // 回档中心 UI
  await evaluate("document.querySelector('#btnRollback').click()");
  await sleep(800);
  const rollbackRows = await evaluate("document.querySelectorAll('.modal-layer .snap-row').length");
  check('回档中心列表渲染', rollbackRows >= 2, { rollbackRows });
  const preRestoreBadge = await evaluate("[...document.querySelectorAll('.modal-layer .snap-row')].some(function(r){return r.textContent.indexOf('回档前')>=0})");
  check('回档中心显示 pre-restore 快照', preRestoreBadge === true, { preRestoreBadge });
  await shot('06-rollback');
  await evaluate("var c=document.querySelector('.modal-layer .modal-close'); if(c) c.click();");
  await sleep(400);

  // ---------- 6. 关闭面板 ----------
  await evaluate("window.vault.hidePanel()");
  await sleep(700);
  check('hidePanel 无异常', true, {});

  // ---------- 7. 汇总 ----------
  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2), 'utf8');
  console.log(`\n==== ${results.length - failed.length}/${results.length} passed ====`);
  if (failed.length) {
    console.log('FAILED:', failed.map((f) => f.name).join(' | '));
  }

  try { ws.close(); } catch { /* ignore */ }
  try { process.kill(child.pid, 'SIGTERM'); } catch { /* ignore */ }
  await sleep(500);
  try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
  await sleep(400);
  runIcons('show');
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error('E2E FATAL:', err);
  try { runIcons('show'); } catch { /* ignore */ }
  process.exit(2);
});
