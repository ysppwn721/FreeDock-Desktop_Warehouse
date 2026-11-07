'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createFolderStack, PAGE_SIZE, ENTRY_LIMIT } = require('../app/lib/folder-stack');

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'dock-stack-')));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const root = path.join(dir, '中文 目录');
  await fs.mkdir(root);
  const pins = [root];
  const opened = [];
  const stack = createFolderStack({ pins: () => pins, readShortcut: () => ({ target: root }),
    openPath: async target => { opened.push(target); return ''; } });
  return { dir, root, pins, opened, stack };
}

test('stack sorts folders first, naturally orders names and escapes no file names into markup', async t => {
  const { root, stack } = await fixture(t);
  await fs.mkdir(path.join(root, '子目录'));
  for (const name of ['文件10.txt', '文件2.txt', 'a&b.txt']) await fs.writeFile(path.join(root, name), '');
  const result = await stack.list(root);
  assert.equal(result.parent, null);
  assert.equal(result.total, 4);
  assert.equal(result.entries[0].name, '子目录');
  assert.ok(result.entries.some(e => e.name === 'a&b.txt'));
  assert.ok(result.entries.findIndex(e => e.name === '文件2.txt') < result.entries.findIndex(e => e.name === '文件10.txt'));
  const child = await stack.list(root, result.entries[0].path);
  assert.equal(child.parent, root);
  assert.equal(child.total, 0);
});

test('stack pages clamp invalid indices and see new content on the next read', async t => {
  const { root, stack } = await fixture(t);
  await Promise.all(Array.from({ length: PAGE_SIZE + 3 }, (_, i) => fs.writeFile(path.join(root, '文件' + i + '.txt'), '')));
  const first = await stack.list(root, root, -3);
  assert.equal(first.entries.length, PAGE_SIZE);
  assert.equal(first.page, 0);
  assert.equal(first.pages, 2);
  const last = await stack.list(root, root, 999);
  assert.equal(last.entries.length, 3);
  assert.equal(last.page, 1);
  await fs.writeFile(path.join(root, '新文件.txt'), '');
  assert.equal((await stack.list(root)).total, PAGE_SIZE + 4);
});

test('stack restricts reads and opens to the current pin and its real descendants', async t => {
  const { dir, root, pins, stack, opened } = await fixture(t);
  const sibling = path.join(dir, '中文 目录-other');
  await fs.mkdir(sibling);
  await assert.rejects(stack.list(root, sibling), /堆栈以外/);
  await assert.rejects(stack.open(root, dir, true), /堆栈以外/);
  await assert.rejects(stack.list(root, '..'), /无效/);
  pins.length = 0;
  await assert.rejects(stack.list(root), /取消固定/);
  assert.deepEqual(opened, []);
});

test('stack rejects directory junction escapes but permits a pinned junction root', async t => {
  const { dir, root, pins, stack } = await fixture(t);
  const outside = path.join(dir, 'outside');
  await fs.mkdir(outside);
  const link = path.join(root, '链接');
  await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(stack.list(root, link), /堆栈以外/);
  await assert.rejects(stack.open(root, link), /堆栈以外/);
  pins.push(link);
  assert.equal((await stack.list(link)).root, await fs.realpath(outside));
});

test('folder shortcuts open stacks; files open only on explicit action; vanished entries fail', async t => {
  const { root, dir, pins, stack, opened } = await fixture(t);
  const shortcut = path.join(dir, '目录快捷方式.lnk');
  const file = path.join(root, '文本.txt');
  pins.push(shortcut, file);
  await fs.writeFile(file, '');
  assert.equal(await stack.rootFor(shortcut), root);
  assert.equal(await stack.rootFor(file), null);
  assert.equal((await stack.open(root, root)).directory, root);
  assert.deepEqual(opened, []);
  await stack.open(root, file);
  await stack.open(root, root, true);
  assert.deepEqual(opened, [file, root]);
  await fs.unlink(file);
  await assert.rejects(stack.open(root, file), { code: 'ENOENT' });
  await assert.rejects(stack.list(root, path.join(root, '消失目录')), { code: 'ENOENT' });
});

test('large directories are bounded and report truncation', async t => {
  const { root, stack } = await fixture(t);
  for (let start = 0; start < ENTRY_LIMIT + 1; start += 64) {
    await Promise.all(Array.from({ length: Math.min(64, ENTRY_LIMIT + 1 - start) }, (_, i) => fs.writeFile(path.join(root, String(start + i)), '')));
  }
  const result = await stack.list(root);
  assert.equal(result.total, ENTRY_LIMIT);
  assert.equal(result.truncated, true);
  assert.equal(result.entries.length, PAGE_SIZE);
});
