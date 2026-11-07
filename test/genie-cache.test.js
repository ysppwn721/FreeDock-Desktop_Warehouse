'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createGenieCache } = require('../app/lib/genie-cache');
test('restore cache enforces count, compressed memory budget and expiration', () => {
  let at = 0;
  const cache = createGenieCache({ now: () => at, maxEntries: 2, maxBytes: 40, ttl: 100 });
  const w = h => ({ h, exe: 'C:\\App.exe' });
  for (const h of [1, 2, 3]) cache.remember(w(h), { image: '12345678' });
  assert.equal(cache.size(), 2);
  assert.equal(cache.get(w(1)), null);
  cache.remember(w(4), { image: '1234567890123456' });
  assert.equal(cache.size(), 1);
  assert.ok(cache.get(w(4)));
  at = 101; assert.equal(cache.get(w(4)), null); assert.equal(cache.size(), 0);
});
test('restore cache rejects reused window handles and matches executable identity across context shapes', () => {
  const cache = createGenieCache();
  const window = { h: 1, exe: 'C:\\APP.exe' };
  const source = { image: 'data:image/png;base64,fixture' };
  cache.remember(window, source);
  assert.equal(cache.get({ ...window, exe: 'c:\\app.EXE', appId: 'StoreApp' }).source, source);
  assert.equal(cache.get({ ...window, exe: 'C:\\Other.exe' }), null);
  cache.remember({ ...window, appId: 'AppA' }, source);
  assert.equal(cache.get({ ...window, appId: 'AppB' }), null);
  cache.remember(window, source); cache.clear(); assert.equal(cache.size(), 0);
});
