(() => {
  'use strict';
  const canvas = document.getElementById('canvas'), ctx = canvas.getContext('2d', { alpha: true });
  const api = window.genie;
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  api.motion(motion.matches);
  motion.addEventListener('change', () => api.motion(motion.matches));
  const slices = 64, edgeY = new Float32Array(slices + 1), edgeCenter = new Float32Array(slices + 1);
  const edgeWidth = new Float32Array(slices + 1), slideExponent = new Float32Array(slices + 1);
  const bendFactor = new Float32Array(slices + 1);
  for (let i = 0; i <= slices; i++) {
    const v = i / slices;
    slideExponent[i] = 1.65 - v * .95;
    bendFactor[i] = Math.pow(v, 2.3);
  }
  let prepared = null, raf = 0, generation = 0, dirty = null;
  const clamp = value => Math.max(0, Math.min(1, value));
  const smooth = t => t * t * (3 - 2 * t);
  const lerp = (a, b, t) => a + (b - a) * t;
  function clear() {
    generation++;
    cancelAnimationFrame(raf);
    prepared = null;
    dirty = null;
    canvas.style.opacity = '0';
    canvas.width = canvas.height = 1;
  }
  function draw(progress) {
    if (!prepared) return;
    const { payload: p, image } = prepared, f = p.from, t = p.target;
    // Only pixels occupied by the preceding frame can need clearing.
    if (dirty) ctx.clearRect(dirty.x, dirty.y, dirty.width, dirty.height);
    const neck = smooth(clamp(progress / .42)), travel = smooth(clamp((progress - .18) / .82));
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i <= slices; i++) {
      const v = i / slices, slide = Math.pow(travel, slideExponent[i]);
      const bend = neck * bendFactor[i];
      const mix = bend + (1 - bend) * slide;
      edgeY[i] = lerp(f.y + v * f.height, t.y + v * t.height, slide);
      edgeCenter[i] = lerp(f.x + f.width / 2, t.x + t.width / 2, mix);
      edgeWidth[i] = lerp(f.width, t.width, mix);
      minX = Math.min(minX, edgeCenter[i] - edgeWidth[i] / 2);
      maxX = Math.max(maxX, edgeCenter[i] + edgeWidth[i] / 2);
      minY = Math.min(minY, edgeY[i]); maxY = Math.max(maxY, edgeY[i]);
    }
    dirty = { x: Math.floor(minX) - 2, y: Math.floor(minY) - 2,
      width: Math.ceil(maxX) - Math.floor(minX) + 4, height: Math.ceil(maxY) - Math.floor(minY) + 4 };
    ctx.globalAlpha = 1 - smooth(clamp((progress - .88) / .12));
    ctx.save(); ctx.beginPath();
    for (let i = 0; i <= slices; i++) {
      const x = edgeCenter[i] - edgeWidth[i] / 2;
      if (i) ctx.lineTo(x, edgeY[i]); else ctx.moveTo(x, edgeY[i]);
    }
    for (let i = slices; i >= 0; i--) ctx.lineTo(edgeCenter[i] + edgeWidth[i] / 2, edgeY[i]);
    ctx.closePath(); ctx.clip();
    for (let i = 0; i < slices; i++) {
      const leftA = edgeCenter[i] - edgeWidth[i] / 2, leftB = edgeCenter[i + 1] - edgeWidth[i + 1] / 2;
      const rightA = edgeCenter[i] + edgeWidth[i] / 2, rightB = edgeCenter[i + 1] + edgeWidth[i + 1] / 2;
      const left = Math.min(leftA, leftB) - 1, right = Math.max(rightA, rightB) + 1;
      ctx.drawImage(image, 0, image.height * i / slices, image.width, image.height / slices,
        left, edgeY[i], right - left, Math.max(.2, edgeY[i + 1] - edgeY[i]) + .6);
    }
    ctx.restore();
    ctx.globalAlpha = 1;
  }
  api.onPrepare(async payload => {
    const cached = prepared && prepared.payload.image === payload.image ? prepared.image : null;
    clear(); const token = generation;
    const image = cached || new Image();
    if (!cached) {
      image.src = payload.image;
      try { await image.decode(); } catch (_) { api.done(payload.id); return; }
    }
    if (token !== generation) return;
    // Bound both raster work and backing-store memory on high-DPI displays.
    const scale = Math.min(devicePixelRatio || 1, 1.25, Math.sqrt(1400000 / Math.max(1, innerWidth * innerHeight)));
    canvas.width = Math.round(innerWidth * scale); canvas.height = Math.round(innerHeight * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    prepared = { payload, image }; draw(payload.direction === 'restore' ? 1 : 0);
    // The host keeps this mouse-transparent surface composed. Prepare at zero
    // opacity and acknowledge two frames before it can replace a real window.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (token === generation) api.painted(payload.id);
    }));
  });
  api.onPresent(id => {
    if (prepared && id === prepared.payload.id) canvas.style.opacity = '1';
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (prepared && id === prepared.payload.id) api.presented(id);
    }));
  });
  api.onTarget(payload => {
    if (prepared && payload.id === prepared.payload.id) prepared.payload.target = payload.target;
  });
  api.onStart(id => {
    if (!prepared || id !== prepared.payload.id) return;
    canvas.style.opacity = '1';
    cancelAnimationFrame(raf);
    const token = generation, start = performance.now(), duration = prepared.payload.duration;
    const restoring = prepared.payload.direction === 'restore';
    const interval = 1000 / 60;
    let previous = -Infinity;
    window.__genieFrame = { progress: 0, id, renderer: 'canvas2d', drawMs: 0, maxDrawMs: 0, totalDrawMs: 0, frames: 0,
      slices, direction: restoring ? 'restore' : 'minimize', pixelCount: canvas.width * canvas.height, maxIntervalMs: 0, over25ms: 0 };
    const frame = now => {
      if (!prepared || token !== generation) return;
      const elapsed = now - start, progress = clamp(elapsed / duration);
      // rAF may run at 144–240 Hz even with software rasterization. Keep a
      // steady 60 Hz timeline without paying for a redraw on every callback.
      if (progress < 1 && elapsed - previous < interval - .5) { raf = requestAnimationFrame(frame); return; }
      const drawingAt = performance.now(); draw(restoring ? 1 - progress : progress);
      const frameStats = window.__genieFrame;
      const gap = Number.isFinite(previous) ? elapsed - previous : 0;
      frameStats.maxIntervalMs = Math.max(frameStats.maxIntervalMs, gap);
      if (gap > 25) frameStats.over25ms++;
      previous = elapsed;
      frameStats.progress = progress;
      frameStats.drawMs = performance.now() - drawingAt;
      frameStats.maxDrawMs = Math.max(frameStats.maxDrawMs, frameStats.drawMs);
      frameStats.totalDrawMs += frameStats.drawMs;
      frameStats.frames++;
      if (progress < 1) raf = requestAnimationFrame(frame);
      else if (restoring) api.expanded(id);
      else { clear(); api.done(id); }
    };
    raf = requestAnimationFrame(frame);
  });
  api.onRelease(id => {
    const token = generation;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (token === generation && prepared && id === prepared.payload.id) { clear(); api.done(id); }
    }));
  });
  api.onClear(clear);
})();
