'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scan, classify, sortItems, formatBytes } = require('../app/lib/scanner');

function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  try {
    return fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

// 建一个带中文/空格的桌面样例
function makeDesktopFixture(dir) {
  const root = path.join(dir, '桌面 目录');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, '项目 文件夹'), { recursive: true });
  fs.writeFileSync(path.join(root, '报告 2026.txt'), 'hello', 'utf8');
  fs.writeFileSync(path.join(root, '图片.png'), Buffer.alloc(10, 1));
  fs.writeFileSync(path.join(root, 'desktop.ini'), '[.ShellClassInfo]', 'utf8');
  fs.writeFileSync(path.join(root, '.隐藏文件.txt'), 'x', 'utf8');
  fs.writeFileSync(path.join(root, '我的 快捷方式.lnk'), 'x', 'utf8');
  fs.writeFileSync(path.join(root, '网页.url'), 'x', 'utf8');
  return root;
}

test('classify: kind / subtype / name / ext 映射', () => {
  assert.deepStrictEqual(classify({ name: '项目 文件夹', isDirectory: true }), {
    kind: 'folder',
    subtype: 'folder',
    name: '项目 文件夹',
    ext: '',
  });

  // .lnk / .url 归 shortcut，显示名去扩展名
  assert.deepStrictEqual(classify({ name: '我的 快捷方式.lnk', isDirectory: false }), {
    kind: 'shortcut',
    subtype: 'link',
    name: '我的 快捷方式',
    ext: '.lnk',
  });
  assert.deepStrictEqual(classify({ name: '官网.url', isDirectory: false }), {
    kind: 'shortcut',
    subtype: 'link',
    name: '官网',
    ext: '.url',
  });

  const cases = [
    ['setup.exe', 'exe'],
    ['photo.JPG', 'image'],
    ['电影.mp4', 'video'],
    ['歌.mp3', 'audio'],
    ['论文.docx', 'doc'],
    ['表格.xlsx', 'sheet'],
    ['讲稿.pptx', 'slide'],
    ['说明书.pdf', 'pdf'],
    ['包.zip', 'archive'],
    ['script.ts', 'code'],
    ['部署.ps1', 'code'],
    ['readme.md', 'text'],
    ['数据.csv', 'sheet'],
    ['镜像.iso', 'disk'],
    ['神秘.xyz', 'other'],
    ['无扩展名', 'other'],
  ];
  for (const [name, subtype] of cases) {
    const info = classify({ name, isDirectory: false });
    assert.strictEqual(info.kind, 'file', `${name} 应为 file`);
    assert.strictEqual(info.subtype, subtype, `${name} 的 subtype 应为 ${subtype}`);
  }

  // 扩展名统一小写
  assert.strictEqual(classify({ name: 'A.TXT', isDirectory: false }).ext, '.txt');
  // 无扩展名时 ext 为空
  assert.strictEqual(classify({ name: '无扩展名', isDirectory: false }).ext, '');
});

test('scan: 中文/空格路径、过滤 desktop.ini 与 . 开头、kind/subtype/counts 正确', () =>
  withTemp((dir) => {
    const root = makeDesktopFixture(dir);
    const result = scan([{ path: root, root: 'desktop' }], { sortMode: 'name' });

    const names = result.items.map((item) => item.name).sort();
    assert.deepStrictEqual(names, ['图片.png', '我的 快捷方式', '报告 2026.txt', '网页', '项目 文件夹'].sort());

    const folder = result.items.find((item) => item.name === '项目 文件夹');
    assert.strictEqual(folder.kind, 'folder');
    assert.strictEqual(folder.subtype, 'folder');
    assert.strictEqual(folder.ext, '');
    assert.strictEqual(folder.size, 0); // 目录不递归、按 0 计
    assert.strictEqual(folder.root, 'desktop');

    const txt = result.items.find((item) => item.name === '报告 2026.txt');
    assert.strictEqual(txt.kind, 'file');
    assert.strictEqual(txt.subtype, 'text');
    assert.strictEqual(txt.ext, '.txt');
    assert.strictEqual(txt.size, 5);
    assert.ok(Number.isFinite(txt.mtime) && txt.mtime > 0);

    const png = result.items.find((item) => item.name === '图片.png');
    assert.strictEqual(png.subtype, 'image');
    assert.strictEqual(png.size, 10);

    const lnk = result.items.find((item) => item.name === '我的 快捷方式');
    assert.strictEqual(lnk.kind, 'shortcut');
    assert.strictEqual(lnk.subtype, 'link');
    assert.strictEqual(lnk.fileName, '我的 快捷方式.lnk');

    // 所有 path 都是绝对路径
    for (const item of result.items) assert.ok(path.isAbsolute(item.path), `${item.path} 不是绝对路径`);

    // items 不含 icon 字段（由主进程补）
    for (const item of result.items) assert.strictEqual(Object.prototype.hasOwnProperty.call(item, 'icon'), false);

    assert.deepStrictEqual(result.counts, {
      all: 5,
      shortcut: 2,
      folder: 1,
      file: 2,
      favorite: 0,
      recent: 0,
    });
    assert.deepStrictEqual(result.errors, []);
    assert.strictEqual(result.roots.length, 1);
    assert.strictEqual(result.roots[0].path, path.resolve(root));
    assert.strictEqual(result.roots[0].label, '桌面');
    assert.ok(Number.isFinite(result.scannedAt) && result.scannedAt > 0);
  }));

test('scan: showHidden 只影响 . 开头条目，desktop.ini 永远排除', () =>
  withTemp((dir) => {
    const root = makeDesktopFixture(dir);

    const hiddenOff = scan([{ path: root, root: 'desktop' }], {});
    assert.strictEqual(hiddenOff.items.some((item) => item.fileName.startsWith('.')), false);
    assert.strictEqual(hiddenOff.items.some((item) => item.fileName.toLowerCase() === 'desktop.ini'), false);

    const hiddenOn = scan([{ path: root, root: 'desktop' }], { showHidden: true });
    assert.strictEqual(hiddenOn.items.some((item) => item.fileName === '.隐藏文件.txt'), true);
    // 即使 showHidden=true，desktop.ini 依然排除
    assert.strictEqual(hiddenOn.items.some((item) => item.fileName.toLowerCase() === 'desktop.ini'), false);
    assert.strictEqual(hiddenOn.counts.all, 6);
  }));

test('scan: hiddenPaths 归一化后排除（Windows 大小写不敏感）', () =>
  withTemp((dir) => {
    const root = makeDesktopFixture(dir);
    const target = path.join(root, '报告 2026.txt');

    const result = scan([{ path: root, root: 'desktop' }], {
      hiddenPaths: [target.toUpperCase()], // 故意用大写，验证大小写不敏感
    });
    assert.strictEqual(result.items.some((item) => item.name === '报告 2026.txt'), false);
    assert.strictEqual(result.counts.all, 4);
    assert.strictEqual(result.counts.file, 1);
  }));

test('scan: 单个根不可读只记 errors，不中断其它根', () =>
  withTemp((dir) => {
    const goodRoot = makeDesktopFixture(dir);
    const missing = path.join(dir, '不存在的桌面');
    const result = scan(
      [
        { path: missing, root: 'public' },
        { path: goodRoot, root: 'custom' },
      ],
      {},
    );

    assert.strictEqual(result.errors.length, 1);
    assert.match(result.errors[0], /无法读取目录/);
    assert.strictEqual(result.items.length, 5);
    assert.strictEqual(result.roots.length, 2);
    assert.strictEqual(result.roots[0].label, '公共桌面');
    assert.strictEqual(result.roots[1].label, '自定义');
    for (const item of result.items) assert.strictEqual(item.root, 'custom');
  }));

test('scan: favorite / recent 计数与扫描结果取交集，recent 取 lastOpened 前 N', () =>
  withTemp((dir) => {
    const root = makeDesktopFixture(dir);
    const txt = path.join(root, '报告 2026.txt');
    const png = path.join(root, '图片.png');
    const url = path.join(root, '网页.url');

    const result = scan([{ path: root, root: 'desktop' }], {
      favorites: [txt, png, path.join(dir, '已删除的东西.txt')],
      recent: { [txt]: 1000, [png]: 2000, [url]: 3000, [path.join(dir, '不存在.txt')]: 9999 },
      recentLimit: 2,
    });

    // 收藏：3 个里只有 2 个真实存在
    assert.strictEqual(result.counts.favorite, 2);
    // 最近：前 2 是 不存在(9999) 和 网页(3000)，交集里只有 网页
    assert.strictEqual(result.counts.recent, 1);
  }));

test('sortItems: 目录优先 + 四种 sortMode + 不修改入参', () => {
  const items = [
    { name: 'b.txt', path: 'p3', kind: 'file', size: 10, mtime: 300 },
    { name: 'A.txt', path: 'p1', kind: 'file', size: 30, mtime: 100 },
    { name: '文件夹', path: 'p2', kind: 'folder', size: 0, mtime: 200 },
    { name: '快捷方式', path: 'p4', kind: 'shortcut', size: 5, mtime: 400 },
  ];
  const originalOrder = items.map((item) => item.name);

  const byName = sortItems(items, 'name');
  assert.strictEqual(byName[0].name, '文件夹'); // 永远目录优先
  const tailNames = byName.slice(1).map((item) => item.name);
  assert.strictEqual(tailNames.length, 3);
  assert.deepStrictEqual(new Set(tailNames), new Set(['A.txt', 'b.txt', '快捷方式']));
  // sensitivity: 'base' -> A 在 b 之前（跨中英文的先后由 ICU 决定，这里不做断言）
  assert.ok(tailNames.indexOf('A.txt') < tailNames.indexOf('b.txt'));

  const byMtime = sortItems(items, 'mtime');
  assert.strictEqual(byMtime[0].name, '文件夹');
  assert.deepStrictEqual(
    byMtime.slice(1).map((item) => item.name),
    ['快捷方式', 'b.txt', 'A.txt'], // 新的在前
  );

  const bySize = sortItems(items, 'size');
  assert.strictEqual(bySize[0].name, '文件夹');
  assert.deepStrictEqual(
    bySize.slice(1).map((item) => item.name),
    ['A.txt', 'b.txt', '快捷方式'], // 大的在前
  );

  const byKind = sortItems(items, 'kind');
  assert.deepStrictEqual(
    byKind.map((item) => item.name),
    ['文件夹', '快捷方式', 'A.txt', 'b.txt'], // folder -> shortcut -> file
  );

  // 未知 mode 退化为 name
  assert.deepStrictEqual(sortItems(items, 'nonsense').map((item) => item.name), byName.map((item) => item.name));
  // 不修改入参
  assert.deepStrictEqual(items.map((item) => item.name), originalOrder);
});

test('sortItems: 中文 Collator 自然序（文件2 在 文件10 之前）', () => {
  const items = [
    { name: '文件10.txt', path: 'a10', kind: 'file' },
    { name: '文件2.txt', path: 'a2', kind: 'file' },
    { name: '文件1.txt', path: 'a1', kind: 'file' },
  ];
  assert.deepStrictEqual(
    sortItems(items, 'name').map((item) => item.name),
    ['文件1.txt', '文件2.txt', '文件10.txt'],
  );
});

test('sortItems: 非数组输入安全返回空数组', () => {
  assert.deepStrictEqual(sortItems(undefined, 'name'), []);
  assert.deepStrictEqual(sortItems(null, 'size'), []);
});

test('formatBytes: 1024 进制且最多一位小数', () => {
  assert.strictEqual(formatBytes(0), '0 B');
  assert.strictEqual(formatBytes(-5), '0 B');
  assert.strictEqual(formatBytes(512), '512 B');
  assert.strictEqual(formatBytes(1024), '1 KB');
  assert.strictEqual(formatBytes(1536), '1.5 KB');
  assert.strictEqual(formatBytes(1024 * 1024), '1 MB');
  assert.strictEqual(formatBytes(1258291), '1.2 MB');
  assert.strictEqual(formatBytes(1024 ** 3), '1 GB');
  assert.strictEqual(formatBytes(1024 ** 4), '1 TB');
  assert.strictEqual(formatBytes(Number.NaN), '0 B');
  assert.strictEqual(formatBytes('123'), '0 B');
});
