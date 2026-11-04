'use strict';

/**
 * 桌面仓库 · 壁纸主题模块（纯 Node，无 Electron 依赖）
 *
 * 契约：CONTRACT.md 第 4.4 节 / 第 5 节
 *  - paletteFromRgba(rgba, width, height) -> Palette
 *  - paletteFallback() -> 与默认水蓝壁纸协调的配色
 *  - toHex(r, g, b) -> '#rrggbb'（小写）
 *
 * 亮度约定：
 *  - 分桶 / accent 判定用「简单亮度」 luma = (0.2126R + 0.7152G + 0.0722B) / 255（0–1），
 *    对色相分布直观、6 等分桶边界稳定。
 *  - navy 的「亮度 ≤ 0.22」与「对比度 ≥ 4.5」用 WCAG 相对亮度（与 contrastRatio 一致）。
 */

const NAVY_MAX_LUMA = 0.22; // 契约 4.4 / 任务书硬约束
const NAVY_TARGET_LUMA = 0.17; // 留余量，保证与白字对比度 >= 4.5
const WHITE = '#ffffff';

// ---------------------------------------------------------------------------
// 颜色基础工具
// ---------------------------------------------------------------------------

function clampByte(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return 0;
  if (n < 0) return 0;
  if (n > 255) return 255;
  return n;
}

/** '#rrggbb' 小写；输入越界自动 clamp */
function toHex(r, g, b) {
  return `#${[r, g, b]
    .map((channel) => clampByte(channel).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** '#rrggbb' / '#rgb' / 'rrggbb' -> { r, g, b }；非法返回 null */
function hexToRgb(hex) {
  if (typeof hex !== 'string') return null;
  let text = hex.trim().replace(/^#/, '');
  if (text.length === 3) {
    text = text
      .split('')
      .map((ch) => ch + ch)
      .join('');
  }
  if (!/^[0-9a-fA-F]{6}$/.test(text)) return null;
  return {
    r: parseInt(text.slice(0, 2), 16),
    g: parseInt(text.slice(2, 4), 16),
    b: parseInt(text.slice(4, 6), 16),
  };
}

function channelRelativeLuminance(channel) {
  const s = clampByte(channel) / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** WCAG 相对亮度（0–1） */
function relativeLuminance(rgb) {
  const color = typeof rgb === 'string' ? hexToRgb(rgb) : rgb;
  if (!color) return 0;
  return (
    0.2126 * channelRelativeLuminance(color.r) +
    0.7152 * channelRelativeLuminance(color.g) +
    0.0722 * channelRelativeLuminance(color.b)
  );
}

/** WCAG 对比度（1–21），与顺序无关 */
function contrastRatio(a, b) {
  const ca = typeof a === 'string' ? hexToRgb(a) : a;
  const cb = typeof b === 'string' ? hexToRgb(b) : b;
  if (!ca || !cb) return 1;
  const la = relativeLuminance(ca);
  const lb = relativeLuminance(cb);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** 简单亮度（0–1），用于分桶与 accent 的中间亮度判定 */
function luma(r, g, b) {
  return (0.2126 * clampByte(r) + 0.7152 * clampByte(g) + 0.0722 * clampByte(b)) / 255;
}

/** HSL 饱和度（0–1） */
function hslSaturation(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  if (max <= 0) return 0;
  const lightness = (max + min) / 2;
  const delta = max - min;
  if (delta <= 0) return 0;
  const denominator = lightness > 0.5 ? 2 - max - min : max + min;
  if (denominator <= 0) return 0;
  return Math.min(1, delta / denominator);
}

// ---------------------------------------------------------------------------
// 默认配色（与默认水蓝壁纸协调）
// ---------------------------------------------------------------------------

function paletteFallback() {
  return {
    average: '#b4cfe8',
    light: '#e6f7ff',
    deep: '#a8d8f0',
    accent: '#4878c0',
    navy: '#24406b',
    stops: ['#eaf8ff', '#c0f0f0', '#a8d8f0', '#4878c0', '#303060'],
  };
}

// ---------------------------------------------------------------------------
// 调色板
// ---------------------------------------------------------------------------

const BUCKET_COUNT = 6;
const QUANT_STEP = 16;
/** 量化为 16 级，避免照片噪声把频次统计打散；代表色取桶内真实均值 */
function quantizeChannel(channel) {
  return Math.min(255, Math.round(clampByte(channel) / QUANT_STEP) * QUANT_STEP);
}

function quantKey(r, g, b) {
  return `${quantizeChannel(r)},${quantizeChannel(g)},${quantizeChannel(b)}`;
}

function bucketOf(luminance) {
  const index = Math.floor(luminance * BUCKET_COUNT);
  if (index < 0) return 0;
  if (index >= BUCKET_COUNT) return BUCKET_COUNT - 1;
  return index;
}

function createAgg() {
  return { count: 0, r: 0, g: 0, b: 0 };
}

function addTo(map, key, r, g, b) {
  let agg = map.get(key);
  if (!agg) {
    agg = createAgg();
    map.set(key, agg);
  }
  agg.count += 1;
  agg.r += r;
  agg.g += g;
  agg.b += b;
  return agg;
}

function aggColor(agg) {
  if (!agg || agg.count <= 0) return { r: 0, g: 0, b: 0 };
  return { r: agg.r / agg.count, g: agg.g / agg.count, b: agg.b / agg.count };
}

function aggHex(agg) {
  const color = aggColor(agg);
  return toHex(color.r, color.g, color.b);
}

function topEntry(map) {
  let best = null;
  for (const entry of map.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  return best;
}

/** 把颜色压暗到 WCAG 相对亮度 <= target */
function darkenToRelativeLuminance(color, target) {
  let { r, g, b } = color;
  let guard = 0;
  while (relativeLuminance({ r, g, b }) > target && guard < 96) {
    r *= 0.86;
    g *= 0.86;
    b *= 0.86;
    guard += 1;
    if (r + g + b < 0.6) break;
  }
  return { r, g, b };
}

/**
 * navy：把 deep 压暗 / 压蓝，保证
 *  - WCAG 相对亮度 <= 0.22（契约硬约束）
 *  - 与白色对比度 >= 4.5（白字可读）
 */
function deriveNavy(deepRgb) {
  const base = deepRgb || hexToRgb(paletteFallback().deep);
  let r = base.r * 0.72;
  let g = base.g * 0.86;
  let b = base.b * 1.18 + 14; // 往蓝色偏一点
  let guard = 0;
  while (
    guard < 96 &&
    (relativeLuminance({ r, g, b }) > NAVY_TARGET_LUMA || contrastRatio({ r, g, b }, WHITE) < 4.6)
  ) {
    r *= 0.85;
    g *= 0.85;
    b *= 0.85;
    guard += 1;
    if (r + g + b < 0.6) break;
  }
  return toHex(r, g, b);
}

function emptyPaletteOrNull(rgba, width, height) {
  // 必须是字节序列（Buffer / Uint8Array / 普通的数字数组），字符串和 {} 一律拒绝
  if (!rgba || typeof rgba !== 'object' || typeof rgba.length !== 'number') return paletteFallback();
  if (!Number.isInteger(rgba.length)) return paletteFallback();
  if (!Number.isInteger(width) || !Number.isInteger(height)) return paletteFallback();
  if (width <= 0 || height <= 0) return paletteFallback();
  const pixels = width * height;
  if (!Number.isFinite(pixels) || rgba.length < pixels * 4) return paletteFallback();
  return null;
}

/**
 * paletteFromRgba(rgba, width, height) -> { average, light, deep, accent, navy, stops }
 * rgba 为 RGBA buffer（长度 >= width*height*4）。空/非法输入返回 paletteFallback()。
 */
function paletteFromRgba(rgba, width, height) {
  const invalid = emptyPaletteOrNull(rgba, width, height);
  if (invalid) return invalid;

  const totalPixels = width * height;
  const step = totalPixels > 40000 ? Math.ceil(totalPixels / 40000) : 1;

  const globalMap = new Map();
  const bucketMaps = Array.from({ length: BUCKET_COUNT }, () => new Map());
  const midMap = new Map();

  let included = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;

  for (let index = 0; index < totalPixels; index += step) {
    const offset = index * 4;
    const alpha = rgba[offset + 3];
    if (typeof alpha === 'number' && alpha < 8) continue; // 全透明像素不参与

    const r = clampByte(rgba[offset]);
    const g = clampByte(rgba[offset + 1]);
    const b = clampByte(rgba[offset + 2]);

    included += 1;
    sumR += r;
    sumG += g;
    sumB += b;

    const key = quantKey(r, g, b);
    const luminance = luma(r, g, b);
    addTo(globalMap, key, r, g, b);
    addTo(bucketMaps[bucketOf(luminance)], key, r, g, b);
    // accent 只看「中间亮度」：太暗会糊进 navy，太亮会糊进 light
    if (luminance > 0.18 && luminance < 0.85) addTo(midMap, key, r, g, b);
  }

  if (included === 0) return paletteFallback();

  const average = toHex(sumR / included, sumG / included, sumB / included);

  // light：最亮（非空）桶中出现最多的颜色
  let lightHex = paletteFallback().light;
  for (let bucket = BUCKET_COUNT - 1; bucket >= 0; bucket -= 1) {
    const entry = topEntry(bucketMaps[bucket]);
    if (entry) {
      lightHex = aggHex(entry);
      break;
    }
  }

  // deep：最暗（非空）桶中出现最多的颜色
  let deepHex = paletteFallback().deep;
  for (let bucket = 0; bucket < BUCKET_COUNT; bucket += 1) {
    const entry = topEntry(bucketMaps[bucket]);
    if (entry) {
      deepHex = aggHex(entry);
      break;
    }
  }

  // accent：中间亮度里 HSL 饱和度最高的代表色
  const minCount = Math.max(2, Math.floor(included * 0.002));
  let accentHex = '';
  let bestSaturation = -1;
  let bestCount = -1;
  for (const entry of midMap.values()) {
    if (entry.count < minCount) continue;
    const color = aggColor(entry);
    const saturation = hslSaturation(color.r, color.g, color.b);
    if (saturation > bestSaturation + 1e-6 || (Math.abs(saturation - bestSaturation) <= 1e-6 && entry.count > bestCount)) {
      bestSaturation = saturation;
      bestCount = entry.count;
      accentHex = toHex(color.r, color.g, color.b);
    }
  }
  if (!accentHex || bestSaturation < 0.12) accentHex = paletteFallback().accent;

  // navy：deep 压暗 / 压蓝
  const deepRgb = hexToRgb(deepHex) || hexToRgb(paletteFallback().deep);
  const navyHex = deriveNavy(deepRgb);

  // stops：全局按频次取 3–5 个代表色，去重 + 亮度错开
  const candidates = [];
  for (const entry of globalMap.values()) {
    const color = aggColor(entry);
    candidates.push({
      hex: toHex(color.r, color.g, color.b),
      luma: luma(color.r, color.g, color.b),
      count: entry.count,
    });
  }
  candidates.sort((a, b) => b.count - a.count || b.luma - a.luma);

  const picked = [];
  const LUMA_GAP = 0.1;
  for (const candidate of candidates) {
    if (picked.length >= 5) break;
    if (picked.some((item) => item.hex === candidate.hex)) continue;
    if (picked.some((item) => Math.abs(item.luma - candidate.luma) < LUMA_GAP)) continue;
    picked.push(candidate);
  }

  const fillers = [
    { hex: lightHex },
    { hex: accentHex },
    { hex: deepHex },
    { hex: navyHex },
  ];
  for (const filler of fillers) {
    if (picked.length >= 3) break;
    if (picked.some((item) => item.hex === filler.hex)) continue;
    const rgb = hexToRgb(filler.hex);
    if (!rgb) continue;
    picked.push({ hex: filler.hex, luma: luma(rgb.r, rgb.g, rgb.b), count: 0 });
  }
  if (picked.length < 3) {
    for (const hex of paletteFallback().stops) {
      if (picked.length >= 3) break;
      if (picked.some((item) => item.hex === hex)) continue;
      const rgb = hexToRgb(hex);
      if (!rgb) continue;
      picked.push({ hex, luma: luma(rgb.r, rgb.g, rgb.b), count: 0 });
    }
  }

  // 渐变从亮到暗，更像玻璃高光 -> 深水
  picked.sort((a, b) => b.luma - a.luma);
  const stops = picked.slice(0, 5).map((item) => item.hex);

  return {
    average,
    light: lightHex,
    deep: deepHex,
    accent: accentHex,
    navy: navyHex,
    stops,
  };
}

module.exports = {
  // 契约要求的导出
  paletteFromRgba,
  paletteFallback,
  toHex,
  // 追加导出（测试 / 主进程可选使用）
  hexToRgb,
  contrastRatio,
  relativeLuminance,
  NAVY_MAX_LUMA,
};
