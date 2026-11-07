'use strict';

/**
 * 测试总入口（兼容 `node --test test`）
 *
 * 背景：Node 24.15 的 test runner **不再把位置参数里的目录展开成用例文件**
 * （`node --test test` 会把 "test" 当成模块去 require，报 Cannot find module）。
 * 但 Node 解析入口时会把目录解析到 index.js —— 于是这里按顺序加载四组用例，
 * 既保证 `node --test test` 全绿，也保证 `node test/index.js` 可以直接跑。
 *
 * 当本文件被默认 glob（`**\/test/**\/*.js`）当作普通测试文件执行时，跳过聚合，
 * 避免同一批用例在 `node --test`（不带参数）下跑两遍。
 */

const path = require('node:path');

const entry = process.argv[1] || '';
const isAggregateEntry = path.basename(entry) !== path.basename(__filename);
const isManualRun = !process.env.NODE_TEST_CONTEXT; // 直接 `node test/index.js` 时没有这个变量

if (isAggregateEntry || isManualRun) {
  require('./scanner.test');
  require('./settings.test');
  require('./backup.test');
  require('./theme.test');
  require('./dock.test');
  require('./app-target.test');
  require('./dock-actions.test');
  require('./window-close.test');
  require('./folder-stack.test');
  require('./window-events.test');
  require('./genie-cache.test');
}

module.exports = {};
