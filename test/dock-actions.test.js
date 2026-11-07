'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDockActionGate } = require('../app/lib/dock-actions');

test('Overlapping Dock clicks share one action and cannot flip activation into minimization', async () => {
  const run = createDockActionGate(); let calls = 0, finish;
  const first = run('C:\\App.lnk', () => { calls++; return new Promise(resolve => { finish = resolve; }); });
  const second = run('c:\\app.LNK', () => { calls++; return { minimized: true }; });
  assert.equal(first, second);
  await Promise.resolve(); finish({ activated: true });
  assert.deepEqual(await second, { activated: true }); assert.equal(calls, 1);
});

test('Quick second click coalesces; a later intentional click is accepted', async t => {
  let time = 1000, calls = 0; t.mock.method(Date, 'now', () => time);
  const run = createDockActionGate(); const job = async () => ++calls;
  assert.equal(await run('app', job), 1);
  time += 120; assert.equal(await run('app', job), 1);
  time += 200; assert.equal(await run('app', job), 2);
});
