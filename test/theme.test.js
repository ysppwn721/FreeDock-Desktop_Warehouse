'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  paletteFromRgba,
  paletteFallback,
  toHex,
  hexToRgb,
  contrastRatio,
  relativeLuminance,
} = require('../app/lib/theme');

const HEX_RE = /^#[0-9a-f]{6}$/;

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

/** 按颜色权重生成 RGBA 图：weights = [[[r,g,b,a], count], ...] */
function buildRgba(weights, width, height) {
  const buffer = Buffer.alloc(width * height * 4);
  let index = 0;
  for (const [color, count] of weights) {
    for (let i = 0; i < count; i += 1) {
      const offset = index * 4;
      if (offset >= buffer.length) break;
      buffer[offset] = color[0];
      buffer[offset + 1] = color[1];
      buffer[offset + 2] = color[2];
      buffer[offset + 3] = color.length > 3 ? color[3] : 255;
      index += 1;
    }
  }
  return buffer;
}

function assertPaletteShape(palette) {
  assert.strictEqual(typeof palette, 'object');
  for (const key of ['average', 'light', 'deep', 'accent', 'navy']) {
    assert.match(palette[key], HEX_RE, `${key} 必须是 '#rrggbb' 小写`);
  }
  assert.ok(Array.isArray(palette.stops));
  assert.ok(palette.stops.length >= 3 && palette.stops.length <= 5, 'stops 必须 3–5 个');
  for (const stop of palette.stops) assert.match(stop, HEX_RE);
  assert.strictEqual(new Set(palette.stops).size, palette.stops.length, 'stops 必须去重');
  // navy 硬约束：亮度 <= 0.22 且与白字对比度 >= 4.5
  assert.ok(relativeLuminance(palette.navy) <= 0.22, `navy 亮度应 <= 0.22，实际 ${relativeLuminance(palette.navy)}`);
  assert.ok(
    contrastRatio(palette.navy, '#ffffff') >= 4.5,
    `navy 与白色对比度应 >= 4.5，实际 ${contrastRatio(palette.navy, '#ffffff')}`,
  );
}

// ---------------------------------------------------------------------------
// 基础颜色工具
// ---------------------------------------------------------------------------

test('toHex: 输出小写 #rrggbb，越界自动 clamp', () => {
  assert.strictEqual(toHex(10, 20, 30), '#0a141e');
  assert.strictEqual(toHex(0, 0, 0), '#000000');
  assert.strictEqual(toHex(255, 255, 255), '#ffffff');
  assert.strictEqual(toHex(300, -5, 127.6), '#ff0080');
  assert.strictEqual(toHex(Number.NaN, 1, 2), '#000102');
});

test('hexToRgb: 支持 #rrggbb / #rgb / 无 #，非法返回 null', () => {
  assert.deepStrictEqual(hexToRgb('#4878C0'), { r: 72, g: 120, b: 192 });
  assert.deepStrictEqual(hexToRgb('#fff'), { r: 255, g: 255, b: 255 });
  assert.deepStrictEqual(hexToRgb('b4cfe8'), { r: 180, g: 207, b: 232 });
  assert.strictEqual(hexToRgb('xyz'), null);
  assert.strictEqual(hexToRgb('#12345'), null);
  assert.strictEqual(hexToRgb(null), null);
  assert.strictEqual(hexToRgb(undefined), null);
  assert.strictEqual(hexToRgb(123), null);
});

test('contrastRatio: WCAG 对比度（21:1 极值、对称、同色 1）', () => {
  const bw = contrastRatio('#000000', '#ffffff');
  assert.ok(bw > 20.9 && bw <= 21.01, `黑白对比度应约 21，实际 ${bw}`);
  assert.strictEqual(contrastRatio('#ffffff', '#000000'), bw);
  assert.strictEqual(contrastRatio('#4878c0', '#4878C0'), 1);
  assert.strictEqual(contrastRatio('not-a-color', '#ffffff'), 1);
  const navy = contrastRatio('#24406b', '#ffffff');
  assert.ok(navy >= 4.5, `默认 navy 与白字对比度应 >= 4.5，实际 ${navy}`);
});

// ---------------------------------------------------------------------------
// paletteFallback
// ---------------------------------------------------------------------------

test('paletteFallback: 与契约默认水蓝壁纸一致，且每次返回独立对象', () => {
  const expected = {
    average: '#b4cfe8',
    light: '#e6f7ff',
    deep: '#a8d8f0',
    accent: '#4878c0',
    navy: '#24406b',
    stops: ['#eaf8ff', '#c0f0f0', '#a8d8f0', '#4878c0', '#303060'],
  };
  const first = paletteFallback();
  assert.deepStrictEqual(first, expected);
  assertPaletteShape(first);

  const second = paletteFallback();
  assert.notStrictEqual(first, second);
  assert.notStrictEqual(first.stops, second.stops);
  first.stops.push('#000000');
  assert.deepStrictEqual(second, expected);
});

// ---------------------------------------------------------------------------
// paletteFromRgba
// ---------------------------------------------------------------------------

test('paletteFromRgba: 水蓝壁纸样例 -> average/light/deep/accent/stops 正确', () => {
  // 70 像素浅水蓝 + 20 像素蓝 accent + 10 像素深海军蓝
  const width = 10;
  const height = 10;
  const rgba = buildRgba(
    [
      [[230, 247, 255], 70],
      [[42, 111, 212], 20],
      [[10, 26, 51], 10],
    ],
    width,
    height,
  );

  const palette = paletteFromRgba(rgba, width, height);
  assertPaletteShape(palette);

  // 均值精确可算：r=170.4 -> 170, g=197.7 -> 198, b=226.0 -> 226
  assert.strictEqual(palette.average, '#aac6e2');
  // 最亮桶 = 浅水蓝，最暗桶 = 深海军蓝
  assert.strictEqual(palette.light, '#e6f7ff');
  assert.strictEqual(palette.deep, '#0a1a33');
  // 中间亮度里饱和度最高 = 蓝色
  assert.strictEqual(palette.accent, '#2a6fd4');
  // 频次最高且亮度错开 -> 恰好 3 个 stop，按亮度从亮到暗
  assert.deepStrictEqual(palette.stops, ['#e6f7ff', '#2a6fd4', '#0a1a33']);
  // navy 由 deep 压暗压蓝而来，不是 deep 本身
  assert.notStrictEqual(palette.navy, palette.deep);
});

test('paletteFromRgba: 接受普通 Uint8Array，且不修改输入', () => {
  const width = 4;
  const height = 1;
  const source = Buffer.from([
    180, 207, 232, 255,
    180, 207, 232, 255,
    230, 247, 255, 255,
    72, 120, 192, 255,
  ]);
  const snapshot = Buffer.from(source);
  const bytes = new Uint8Array(source);
  const palette = paletteFromRgba(bytes, width, height);
  assertPaletteShape(palette);
  assert.ok(source.equals(snapshot), '输入 buffer 不应被修改');
});

test('paletteFromRgba: 单色图也能产出 3–5 个 stops', () => {
  const rgba = Buffer.alloc(4 * 4, 0);
  for (let i = 0; i < 4; i += 1) {
    rgba[i * 4] = 128;
    rgba[i * 4 + 1] = 128;
    rgba[i * 4 + 2] = 128;
    rgba[i * 4 + 3] = 255;
  }
  const palette = paletteFromRgba(rgba, 2, 2);
  assertPaletteShape(palette);
  assert.strictEqual(palette.average, '#808080');
  // 灰度图没有饱和色，accent 回退到默认蓝
  assert.strictEqual(palette.accent, paletteFallback().accent);
  assert.ok(palette.stops.includes('#808080'));
});

test('paletteFromRgba: 透明像素被跳过，全透明 -> paletteFallback', () => {
  const width = 2;
  const height = 2;
  // 两个完全不透明红 + 两个全透明
  const rgba = Buffer.from([
    255, 0, 0, 255,
    0, 0, 0, 0,
    255, 0, 0, 255,
    0, 0, 0, 0,
  ]);
  const palette = paletteFromRgba(rgba, width, height);
  assertPaletteShape(palette);
  assert.strictEqual(palette.average, '#ff0000');

  const transparent = Buffer.alloc(width * height * 4, 0);
  assert.deepStrictEqual(paletteFromRgba(transparent, width, height), paletteFallback());
});

test('paletteFromRgba: 空/非法输入一律返回 paletteFallback', () => {
  const fallback = paletteFallback();
  assert.deepStrictEqual(paletteFromRgba(null, 1, 1), fallback);
  assert.deepStrictEqual(paletteFromRgba(undefined, 1, 1), fallback);
  assert.deepStrictEqual(paletteFromRgba(Buffer.alloc(3), 1, 1), fallback); // 长度不够 w*h*4
  assert.deepStrictEqual(paletteFromRgba(Buffer.alloc(16), 0, 0), fallback);
  assert.deepStrictEqual(paletteFromRgba(Buffer.alloc(16), -2, 2), fallback);
  assert.deepStrictEqual(paletteFromRgba(Buffer.alloc(16), 2.5, 2), fallback);
  assert.deepStrictEqual(paletteFromRgba(Buffer.alloc(16), 2, 2.5), fallback);
  assert.deepStrictEqual(paletteFromRgba('not a buffer', 1, 1), fallback);
  assert.deepStrictEqual(paletteFromRgba({}, 1, 1), fallback);
});

test('paletteFromRgba: 纯白图 navy 仍然满足亮度/对比度硬约束', () => {
  const rgba = Buffer.alloc(4 * 4, 255);
  const palette = paletteFromRgba(rgba, 2, 2);
  assertPaletteShape(palette);
  assert.strictEqual(palette.average, '#ffffff');
  assert.ok(relativeLuminance(palette.navy) <= 0.22);
  assert.ok(contrastRatio(palette.navy, '#ffffff') >= 4.5);
});

test('paletteFromRgba: 深色壁纸（深紫蓝）navy 对比度与亮度约束', () => {
  const width = 8;
  const height = 8;
  const rgba = buildRgba(
    [
      [[32, 24, 72], 48],
      [[72, 120, 192], 16],
    ],
    width,
    height,
  );
  const palette = paletteFromRgba(rgba, width, height);
  assertPaletteShape(palette);
  assert.ok(relativeLuminance(palette.navy) <= 0.22);
  assert.ok(contrastRatio(palette.navy, '#ffffff') >= 4.5);
});

// ---------------------------------------------------------------------------
// 目录写作用域自检（防止测试污染项目 data/backups）
// ---------------------------------------------------------------------------

test('测试只用临时目录：本文件不写项目 data/backups', () => withTemp((dir) => {
  assert.ok(dir.toLowerCase().startsWith(os.tmpdir().toLowerCase()), '临时目录应位于 os.tmpdir() 下');
  assert.strictEqual(path.basename(dir).startsWith('vault-'), true);
  const files = fs.readdirSync(dir);
  assert.deepStrictEqual(files, []);
}));
