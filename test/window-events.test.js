'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const watch = require('../app/window-events');
function fixture() {
  const child = new EventEmitter();
  child.stdout = new PassThrough(); child.stdin = new PassThrough(); child.exitCode = null;
  const events = [], writes = [];
  child.stdin.on('data', chunk => writes.push(String(chunk)));
  const stop = watch('fixture.exe', event => events.push(event), () => {}, () => child);
  const send = event => child.stdout.write(JSON.stringify(event) + '\n');
  return { child, events, writes, stop, send };
}
test('window-event priority minimize preserves correlation while foreground events interleave', async () => {
  const f = fixture();
  f.send({ event: 'ready', fastMinimize: true });
  const result = f.stop.minimize(123);
  assert.equal(f.writes[0], 'minimize 1 123\n');
  f.send({ event: 'foreground', h: 99 });
  f.send({ event: 'minimize-result', id: 88, ok: true, out: 'MINIMIZED' });
  f.send({ event: 'minimize-result', id: 1, ok: true, out: 'MINIMIZED' });
  assert.deepEqual(await result, { ok: true, out: 'MINIMIZED' });
  assert.deepEqual(f.events.map(e => e.event), ['ready', 'foreground']);
  f.stop();
});
test('old helpers, helper exits and explicit stops fall back without leaving pending actions', async () => {
  const f = fixture();
  f.send({ event: 'ready' });
  assert.equal(await f.stop.minimize(123), null);
  f.send({ event: 'ready', fastMinimize: true });
  const result = f.stop.minimize(123);
  f.child.exitCode = 1; f.child.emit('exit', 1);
  assert.equal(await result, null);
  assert.equal(await f.stop.minimize(123), null);
  f.stop();
  const g = fixture(); g.send({ event: 'ready', fastMinimize: true });
  const stopped = g.stop.minimize(123); g.stop();
  assert.equal(await stopped, null);
});
test('priority minimize reports a refused window without pretending it minimized', async () => {
  const f = fixture(); f.send({ event: 'ready', fastMinimize: true });
  const result = f.stop.minimize(123);
  f.send({ event: 'minimize-result', id: 1, ok: false, out: 'HIDDEN' });
  assert.deepEqual(await result, { ok: false, out: 'HIDDEN' });
  f.stop();
});
test('priority restore is capability gated and receives its own acknowledgement', async () => {
  const f = fixture(); f.send({ event: 'ready', fastMinimize: true });
  assert.equal(await f.stop.restore(123), null);
  f.send({ event: 'ready', fastRestore: true });
  const result = f.stop.restore(123);
  assert.equal(f.writes[0], 'restore 1 123\n');
  f.send({ event: 'restore-result', id: 1, ok: true, out: 'OK' });
  assert.deepEqual(await result, { ok: true, out: 'OK' }); f.stop();
});
