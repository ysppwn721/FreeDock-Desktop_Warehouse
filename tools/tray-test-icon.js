'use strict';

// 临时托盘图标宿主：起一个真正注册到 Windows 托盘的图标，用来验证
// 「后台刷新 -> dock:tray-updated -> 面板原位长出/去掉图标」这条链路。
//
// 用法（先清掉 ELECTRON_RUN_AS_NODE，否则 electron.exe 会当纯 Node 跑）：
//   Remove-Item Env:ELECTRON_RUN_AS_NODE
//   runtime\electron\electron.exe tools\tray-test-icon.js     # 默认 60 秒后自己退出
//   $env:TRAY_TEST_MS=20000                                   # 改存活时间
//
// 验证步骤：打开托盘面板（应当是 N 项）-> 起这个脚本 -> 面板在 1 秒内变成 N+1 项，
// 多出来的那一项叫「托盘刷新测试」。
const { app, Tray, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// TRAY_LOG 指向一个文件时，把收到的托盘回调逐条追加进去，
// 用来确认「别人 PostMessage 过来的点击」到底有没有到达应用自己的 WndProc。
const LOG = process.env.TRAY_LOG || '';
function note(kind) {
  if (!LOG) return;
  try {
    fs.appendFileSync(LOG, `${new Date().toISOString()} ${kind}\n`);
  } catch { /* ignore */ }
}

// 32x32 蓝色圆点 + 白心，避免依赖外部图片文件
const ICON_PNG = 'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAIvSURBVFhH7VchaFxBED0ZWRkZWRkZt6uiKo6oqBJRUapOVkTEtaoxUeHvbQMNp8q1BBITF2gJBEJFOag5EwgESkShIVBmyuzdpbdv/v2/e/nn+uCpm5k3Ozsz+6/V+o85YTyvGs92iqto0yiM5yVT8JbtUs86urNd5nJS3xT00nh+gjHmhgS0jq61WAUd3RpHHUkc4yVDTmEdfVXBc+hoYDyvYOxaiJN1NFQB56FUw7NFjZkYn7wZ8QlHSTxFLQW5s0eXfRYdDWubUxpHOTZK2kXNB4xPn9ztzz8yd46ZX3zSv82kozvjeRm1A8K4oUMJ354x/7rnCPd/mPcvtG056Q1qB9gunWjjmOdXsTDi+w3z+oH2i+hogNqTzq/YcMzvvqBcOQ6/aV+kmgjjaQ2NkFLmVGz0tH+UQMHtOIGC22g0TWm0HGyf6hhRAo46kEB1A6aWf4L3lzpGnADvYAKbaDRNGbccyKRgDEjgdZyAZ4tG05TOzoHsCIwRJVDQJiawjEbIzwOUKYeMKvoipemjBAR1b4BU4edvlIshC6puAmTbonaANIYyBj77wHzyA2VHkJPXigeSR+2AcA01y2hCGUuZDOn2vXPmV0faZhYrvx/ltUKHZkl91IwwrkLyi5jF0UuY8lFCa6lXkUM1elUIi6nBJNTmS0FYTo5uMVgWpew5J0eMFhT1VOAkUj/pzlMgoyPzW9ugoWLUy/oMz4U0afjX43jnH8O/oMWJLgp/AYmrrQo2MbAdAAAAAElFTkSuQmCC';

app.disableHardwareAcceleration();
app.whenReady().then(() => {
  const image = nativeImage.createFromDataURL(`data:image/png;base64,${ICON_PNG}`);
  const tray = new Tray(image);
  tray.setToolTip('托盘刷新测试');
  tray.on('click', () => note('click'));
  tray.on('right-click', () => note('right-click'));
  tray.on('double-click', () => note('double-click'));
  console.log('tray test icon registered');
  const life = Number(process.env.TRAY_TEST_MS || 60000);
  setTimeout(() => { tray.destroy(); app.quit(); }, life);
});
