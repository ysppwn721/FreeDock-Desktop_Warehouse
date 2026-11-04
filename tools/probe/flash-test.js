'use strict';

// 任务栏"需要你注意"实验用窗口：起一个标题固定的窗口，然后反复调用
// flashFrame(true) —— 这正是 QQ/微信来消息时任务栏按钮闪红用的同一套机制。
// 用来验证「任务栏按钮的 attention 状态能不能从 UIA 里读出来」。
//
// 用法（先清 ELECTRON_RUN_AS_NODE）：
//   Remove-Item Env:ELECTRON_RUN_AS_NODE
//   runtime\electron\electron.exe tools\probe\flash-test.js
const { app, BrowserWindow } = require('electron');

const TITLE = 'FLASH_PROBE_WINDOW';

app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const win = new BrowserWindow({
    width: 420,
    height: 260,
    x: 240,
    y: 240,
    title: TITLE,
    show: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true },
  });
  win.loadURL('data:text/html,<body style="background:%23111;color:%23eee;font:14px system-ui;display:grid;place-items:center">FLASH PROBE</body>');
  win.on('page-title-updated', (event) => { event.preventDefault(); });

  const started = Date.now();
  const timer = setInterval(() => {
    if (win.isDestroyed()) return;
    if (!win.isFocused()) win.flashFrame(true);
    if (Date.now() - started > Number(process.env.FLASH_MS || 120000)) {
      clearInterval(timer);
      app.quit();
    }
  }, 1200);

  setTimeout(() => { if (!win.isDestroyed()) win.flashFrame(true); }, 2500);
});
