'use strict';

const path = require('node:path');
const RESIDENT_MESSENGERS = new Set(['weixin.exe', 'wechat.exe', 'wechatappex.exe']);

function closeActionForExecutable(exe) {
  const name = path.win32.basename(String(exe || '')).toLowerCase();
  return RESIDENT_MESSENGERS.has(name) ? 'minimize' : 'close';
}

module.exports = { closeActionForExecutable };
