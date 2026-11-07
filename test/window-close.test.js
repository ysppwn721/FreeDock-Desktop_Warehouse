'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { closeActionForExecutable } = require('../app/lib/window-close');

test('WeChat close buttons keep supported executable families running', () => {
  for (const exe of [
    'C:\\Program Files\\Tencent\\Weixin\\Weixin.exe',
    'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe',
    'C:\\Users\\User\\AppData\\Tencent\\WeChatAppEx.exe'
  ]) assert.equal(closeActionForExecutable(exe), 'minimize');
});

test('ordinary applications still receive a close action', () => {
  assert.equal(closeActionForExecutable('C:\\Program Files\\Browser\\browser.exe'), 'close');
  assert.equal(closeActionForExecutable(''), 'close');
});
