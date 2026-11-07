'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { packagedAppId, createAppTargetResolver } = require('../app/lib/app-target');
const { mergeDockItems } = require('../app/lib/dock');

test('AppsFolder identities are exact and reject executable/argument/title guesses', () => {
  assert.equal(packagedAppId('shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App'), 'OpenAI.Codex_2p2nqsd0c76g0!App');
  for (const value of ['ChatGPT', 'C:\\ChatGPT.exe', 'App!App', 'Pkg_family!App --other', '']) assert.equal(packagedAppId(value), '');
});

test('PIDL shortcut resolves once, invalidates on edits, and ignores stale async reads', async t => {
  let now = 1;
  t.mock.method(Date, 'now', () => now);
  let revision = 1, reads = 0, changes = 0;
  const pending = [];
  const resolver = createAppTargetResolver({ fs: { existsSync: () => true, statSync: () => ({ mtimeMs: revision, size: 10 }) },
    readShortcut: () => { throw new Error('PIDL only'); }, readIdentity: () => { reads++; return new Promise(resolve => pending.push(resolve)); }, changed: () => changes++ });
  const link = 'C:\\ChatGPT.lnk';
  for (let i = 0; i < 30; i++) assert.equal(resolver.resolve(link).exe, '');
  await Promise.resolve(); assert.equal(reads, 1);
  revision++;
  resolver.resolve(link); await Promise.resolve(); assert.equal(reads, 2);
  pending[0]({ parsing: 'Wrong_family!App' });
  pending[1]({ parsing: 'OpenAI.Codex_2p2nqsd0c76g0!App' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(changes, 1);
  assert.equal(resolver.resolve(link).appId, 'OpenAI.Codex_2p2nqsd0c76g0!App');
  now += 120000;
  assert.equal(resolver.resolve(link).appId, 'OpenAI.Codex_2p2nqsd0c76g0!App', 'Successful identity cannot expire and briefly detach a running pin');
  assert.equal(reads, 2);
});

test('Store pins keep their path/order and follow package updates without duplicate running icons', () => {
  const pin = 'C:\\Desktop\\ChatGPT.lnk', appId = 'OpenAI.Codex_family!App';
  let previous = [];
  for (const version of ['1.0', '2.0']) {
    const exe = `C:\\WindowsApps\\OpenAI.Codex_${version}_x64__family\\app\\ChatGPT.exe`;
    const windows = [{ h: 101, t: 'ChatGPT', exe, appId: appId.toUpperCase(), v: true, a: true }];
    const items = mergeDockItems([pin, 'C:\\Folder'], [], windows, p => p === pin ? { appId } : {}, previous);
    assert.equal(items.length, 2); assert.equal(items[0].path, pin); assert.equal(items[0].exe, exe);
    assert.equal(items[0].active, true); assert.equal(items[0].windows[0].h, 101);
    assert.equal(items[1].path, 'C:\\Folder'); previous = items;
  }
});

test('Package matching keeps unrelated apps apart even when exe paths or titles are shared', () => {
  const windows = ['One_family!App', 'Two_family!App'].map((appId, i) => ({ appId, h: i + 1, exe: 'C:\\host.exe', t: 'Same title', v: true }));
  const items = mergeDockItems(['C:\\One.lnk'], [], windows, () => ({ appId: windows[0].appId }));
  assert.equal(items.length, 2); assert.deepEqual(items[0].windows.map(w => w.h), [1]);
  assert.deepEqual(items[1].windows.map(w => w.h), [2]);
});

test('Ordinary profile shortcuts keep executable matching and never call the Store resolver', async () => {
  let reads = 0;
  const resolver = createAppTargetResolver({ fs: { existsSync: () => true, statSync: () => ({ mtimeMs: 1, size: 10 }) },
    readShortcut: () => ({ target: 'C:\\browser.exe', args: '--profile-directory=Other' }), readIdentity: () => { reads++; }, changed: () => {} });
  const pins = ['C:\\Profile1.lnk', 'C:\\Profile2.lnk'];
  const items = mergeDockItems(pins, [], [{ exe: 'C:\\browser.exe', t: 'Browser', h: 1, v: true }], resolver.resolve);
  await Promise.resolve(); assert.equal(reads, 0);
  assert.deepEqual(items.map(i => i.path), pins); assert.ok(items.every(i => i.running));
});
