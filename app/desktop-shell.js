'use strict';

// Top bar and transient window animation. System mutations stay in the native
// helper; safe/integration instances never register an AppBar or change work areas.
const { BrowserWindow, ipcMain, screen } = require('electron');
const path = require('node:path');
const { createGenieCache } = require('./lib/genie-cache');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const HEIGHT = 30;
const CALLBACK = 0xB120;
const key = value => String(value || '').toLowerCase();

module.exports = function createDesktopShell(deps) {
  let bar, overlay, timer, layoutTimer, context = {}, active = {}, fullscreen = false;
  let menuOpen = false, regions = [], barTop = 0, stopped = false, polling = false;
  let layoutQueue = Promise.resolve(), animationBusy = false, sequence = 0, flight = null;
  let dockTargets = new Map(), barShown = true, contextKey = '';
  let barBoundsKey = '';
  let reservationKey = '';
  let barInteractive = null;
  let motionReduced = true, snapshotBusy = false, snapshot = null;
  let preparedFrame = null, stopWatching = null, eventsReady = false;
  let foregroundAt = 0, foregroundHandle = 0, snapshotTimer;
  let contextGeneration = 0, snapshotAttempt = { h: 0, at: 0 };
  let occlusionContext = {};
  const minimizedFrames = createGenieCache();
  const stats = { animations: 0, fallbacks: 0, last: null, lastAttempt: null };
  const settings = () => deps.settings();
  const pointerPoint = () => deps.pointerPoint ? deps.pointerPoint() : screen.getCursorScreenPoint();
  const handle = win => win.getNativeWindowHandle().readBigUInt64LE().toString();
  const send = (channel, payload) => { if (bar && !bar.isDestroyed()) bar.webContents.send(channel, payload); };
  const state = () => ({ app: active.desktop || !active.exe ? '访达' : deps.appName(active.exe),
    title: active.t || '桌面与文件', h: active.desktop ? 0 : active.h || 0, maximized: !!active.z,
    fullscreen, settings: { topbarEnabled: settings().topbarEnabled, dockGenie: settings().dockGenie,
      dockAccent: settings().dockAccent, dockTint: settings().dockTint } });

  function publish(force = false) {
    const next = state(), serialized = JSON.stringify(next);
    if (force || serialized !== contextKey) { contextKey = serialized; send('topbar:state', next); }
  }
  function resizeBar() {
    if (!bar || bar.isDestroyed()) return;
    const bounds = screen.getPrimaryDisplay().bounds;
    const requested = { x: bounds.x, y: bounds.y + barTop, width: bounds.width,
      height: menuOpen ? Math.min(570, bounds.height) : HEIGHT };
    const nextKey = JSON.stringify(requested);
    const actual = bar.getBounds();
    if (barBoundsKey === nextKey && Math.abs(actual.height - requested.height) <= 1 && Math.abs(actual.y - requested.y) <= 1) return;
    barBoundsKey = nextKey;
    bar.setBounds(requested, false);
    // Windows applies a 38 DIP minimum track height even to some frameless
    // tool windows. SetWindowPos preserves the actual 30 DIP bar reservation.
    const physical = screen.dipToScreenRect(bar, requested);
    deps.native('anchor-topbar', [handle(bar), physical.x, physical.y, physical.width, physical.height].map(String), 2500).catch(() => {});
  }
  async function layout() {
    if (stopped || !bar || bar.isDestroyed() || !settings().topbarEnabled) return;
    if (!deps.safe) {
      const physical = screen.dipToScreenRect(bar, { ...screen.getPrimaryDisplay().bounds, height: HEIGHT });
      const requestedKey = JSON.stringify({ physical, handle: handle(bar) });
      if (reservationKey !== requestedKey) await deps.withAppBar(async () => {
        // Allocate with Explorer directly; the experimental tray proxy does
        // not preserve the complete AppBar allocation handshake.
        await deps.native('topbar-release', [], 4000);
        if (stopped || !settings().topbarEnabled || !bar || bar.isDestroyed()) return;
        const result = await deps.native('topbar-reserve', [handle(bar), String(physical.height)], 4000);
        try {
          const rect = JSON.parse(result.out);
          if (!rect.ok) throw new Error(result.out);
          const dip = screen.screenToDipRect(bar, { x: rect.left, y: rect.top,
            width: rect.right - rect.left, height: rect.bottom - rect.top });
          barTop = dip.y - screen.getPrimaryDisplay().bounds.y;
          reservationKey = requestedKey;
          if (settings().dockReplaceTaskbar) await deps.native('workarea-full', [], 6000);
        } catch (_) { deps.log('topbar reservation failed:', result.out || result.error); }
      });
    }
    resizeBar();
  }
  function scheduleLayout() {
    clearTimeout(layoutTimer);
    layoutTimer = setTimeout(() => { layoutQueue = layoutQueue.catch(() => {}).then(layout).catch(error => deps.log('topbar layout:', error.message)); }, 180);
  }
  function closeMenu() {
    menuOpen = false; regions = [];
    if (bar && !bar.isDestroyed()) { bar.setFocusable(false); resizeBar(); send('topbar:close'); }
  }
  function createBar() {
    if (bar && !bar.isDestroyed()) return;
    const bounds = screen.getPrimaryDisplay().bounds;
    bar = new BrowserWindow({ x: bounds.x, y: bounds.y, width: bounds.width, height: HEIGHT,
      transparent: true, frame: false, show: false, resizable: false, movable: false,
      skipTaskbar: true, focusable: false, hasShadow: false, type: 'toolbar',
      webPreferences: { preload: path.join(__dirname, 'preload-topbar.js'), contextIsolation: true,
        nodeIntegration: false, sandbox: true, backgroundThrottling: true } });
    bar.setAlwaysOnTop(true, 'screen-saver');
    bar.setMenu(null);
    bar.hookWindowMessage(CALLBACK, wParam => {
      const event = wParam.readUInt32LE();
      if (event === 1) scheduleLayout(); // ABN_POSCHANGED, idempotent native reservation
      if (event === 2) tick(); // ABN_FULLSCREENAPP; confirm foreground on the next read
    });
    bar.on('blur', closeMenu);
    bar.webContents.on('did-finish-load', () => { publish(true); if (settings().topbarEnabled) bar.showInactive(); });
    bar.webContents.on('will-navigate', event => event.preventDefault());
    bar.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    bar.webContents.on('render-process-gone', () => { closeMenu(); bar.reload(); });
    bar.loadFile(path.join(__dirname, 'renderer', 'topbar.html'));
    barShown = true;
  }
  function createOverlay() {
    if (overlay && !overlay.isDestroyed()) return;
    overlay = new BrowserWindow({ width: 800, height: 600, transparent: true, frame: false,
      show: false, focusable: false, skipTaskbar: true, hasShadow: false, type: 'toolbar',
      webPreferences: { preload: path.join(__dirname, 'preload-genie.js'), contextIsolation: true,
        nodeIntegration: false, sandbox: true, backgroundThrottling: true } });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true);
    overlay.setMenu(null);
    overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    overlay.webContents.on('render-process-gone', () => { finishAnimation(); });
    overlay.loadFile(path.join(__dirname, 'renderer', 'genie.html'));
  }
  function finishAnimation() {
    const current = flight;
    if (current) clearTimeout(current.timeout);
    flight = null;
    preparedFrame = null;
    if (stopWatching) stopWatching.prepare(0);
    if (overlay && !overlay.isDestroyed()) { overlay.hide(); overlay.webContents.send('genie:clear'); }
    if (current) { current.expandResolve(false); current.resolve(); }
  }
  function cacheVisibleWindow(current) {
    if (snapshotBusy || animationBusy || !settings().dockGenie || motionReduced || current.own || current.desktop || current.m
      || !current.h || current.width < 80 || current.height < 60) return;
    const now = Date.now(), pointer = pointerPoint(), p = screen.dipToScreenPoint(pointer);
    if (foregroundHandle !== current.h) { foregroundHandle = current.h; foregroundAt = now; return; }
    // A foreground event can precede the application's first composed frame.
    if (now - foregroundAt < 140) return;
    const inTitlebar = p.x >= current.x + current.width - 340 && p.x < current.x + current.width
      && p.y >= current.y && p.y < current.y + 90;
    const dock = deps.dockWindow(), bounds = dock && !dock.isDestroyed() ? dock.getBounds() : null;
    const nearDock = bounds && pointer.x >= bounds.x - 30 && pointer.x < bounds.x + bounds.width + 30 &&
      pointer.y >= bounds.y + bounds.height - 150 && pointer.y <= bounds.y + bounds.height;
    const changed = !snapshot || !preparedFrame?.ready || snapshot.window.h !== current.h || snapshot.window.x !== current.x || snapshot.window.y !== current.y
      || snapshot.window.width !== current.width || snapshot.window.height !== current.height;
    if (!changed && now - snapshot.at < (inTitlebar || nearDock ? 700 : 10000)) return;
    if (snapshotAttempt.h === current.h && now - snapshotAttempt.at < 700) return;
    snapshotAttempt = { h: current.h, at: now };
    snapshotBusy = true;
    const captured = { ...current };
    deps.capture(captured.h).then(async source => {
      if (source && !stopped && !animationBusy && settings().dockGenie && !motionReduced && foregroundHandle === captured.h) {
        snapshot = { window: captured, source, at: Date.now() };
        await prepareAnimation(captured, source, '');
      }
    }).catch(() => {}).finally(() => { snapshotBusy = false; });
  }
  async function tick() {
    if (stopped || polling || (!settings().topbarEnabled && !settings().dockGenie && !settings().dockSmartHide)) return;
    polling = true;
    try {
      const generation = contextGeneration;
      const result = await deps.native('shell-context', [String(active.h || 0)], 1800);
      if (stopped || generation !== contextGeneration) return;
      if (!result.ok) return;
      context = JSON.parse(result.out);
      if (!context.own) occlusionContext = context;
      else if (!context.previousValid) occlusionContext = { desktop: true };
      if (flight?.external && context.h === flight.h && !context.m) finishAnimation();
      if (!context.own && context.exe) active = context;
      cacheVisibleWindow(context);
      if (!settings().topbarEnabled || !bar || bar.isDestroyed()) return;
      if (context.own && !context.previousValid) { active = { desktop: true }; fullscreen = false; }
      else fullscreen = context.own ? fullscreen : !!context.fullscreen && screen.getDisplayMatching(
        screen.screenToDipRect(null, { x: context.x, y: context.y, width: context.width, height: context.height })).id === screen.getPrimaryDisplay().id;
      const pointer = pointerPoint(), bounds = screen.getPrimaryDisplay().bounds;
      const atTop = pointer.x >= bounds.x && pointer.x < bounds.x + bounds.width && pointer.y <= bounds.y + 2 && pointer.y >= bounds.y;
      const overBar = pointer.x >= bounds.x && pointer.x < bounds.x + bounds.width && pointer.y >= bounds.y && pointer.y < bounds.y + HEIGHT;
      const visible = !fullscreen || menuOpen || atTop || barShown && overBar;
      if (visible !== barShown) {
        barShown = visible;
        if (visible) { bar.showInactive(); resizeBar(); } else { closeMenu(); bar.hide(); }
      }
      publish();
    } catch (_) { /* a restarting helper must not take down the bar */ }
    finally { polling = false; }
  }
  function pointerTick() {
    if (!bar || bar.isDestroyed() || !barShown) return;
    const p = pointerPoint(), b = bar.getBounds();
    const x = p.x - b.x, y = p.y - b.y;
    const hit = y >= 0 && y < HEIGHT || regions.some(r => x >= r.x && x <= r.x + r.width && y >= r.y && y <= r.y + r.height);
    if (barInteractive !== hit) {
      barInteractive = hit;
      bar.setIgnoreMouseEvents(!hit, { forward: true });
    }
  }
  function updateTargets(entries) {
    const dock = deps.dockWindow();
    if (!dock || dock.isDestroyed() || !Array.isArray(entries)) return;
    const bounds = dock.getBounds();
    dockTargets = new Map(entries.slice(0, 150).filter(e => e && typeof e.path === 'string'
      && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(e[k])) && e.width > 0 && e.height > 0)
      .map(e => [key(e.path), { xOffset: e.x - (Number(e.viewportWidth) || bounds.width) / 2,
        bottomOffset: (Number(e.viewportHeight) || bounds.height) - e.y, width: e.width, height: e.height }]));
  }
  function targetFor(window, itemPath) {
    const item = deps.items().find(i => key(i.path) === key(itemPath) || key(i.exe) === key(window.exe));
    const local = item && dockTargets.get(key(item.path));
    const dock = deps.dockWindow(), display = dock && !dock.isDestroyed() ? screen.getDisplayMatching(dock.getBounds()) : screen.getPrimaryDisplay();
    const dockBounds = dock && !dock.isDestroyed() ? dock.getBounds() : null;
    const found = local && dockBounds ? { width: local.width, height: local.height,
      x: dockBounds.x + dockBounds.width / 2 + local.xOffset, y: dockBounds.y + dockBounds.height - local.bottomOffset } : null;
    if (found && screen.getDisplayMatching(found).id === display.id) return { ...found, width: Math.min(found.width, 72), height: Math.min(found.height, 72) };
    const b = display.bounds;
    return { x: b.x + b.width / 2 - 20, y: b.y + b.height - 50, width: 40, height: 40 };
  }
  async function prepareAnimation(window, source, itemPath, direction = 'minimize') {
    createOverlay();
    if (overlay.webContents.isLoading()) return null;
    const from = screen.screenToDipRect(null, { x: source.x, y: source.y, width: source.width, height: source.height });
    const target = targetFor(window, itemPath);
    const x = Math.floor(Math.min(from.x, target.x)), y = Math.floor(Math.min(from.y, target.y));
    const bounds = { x, y, width: Math.ceil(Math.max(from.x + from.width, target.x + target.width) - x),
      height: Math.ceil(Math.max(from.y + from.height, target.y + target.height) - y) };
    if (bounds.width > 6000 || bounds.height > 4000) return null;
    const frame = { id: ++sequence, h: window.h, from, target, bounds, direction, ready: false };
    frame.painted = new Promise(resolve => { frame.resolve = resolve; });
    preparedFrame = frame;
    overlay.setBounds(bounds, false);
    // Keep an empty, mouse-transparent surface composed while the image is
    // prepared. Showing a previously hidden window at minimize-start can take
    // several compositor frames even when its canvas has already been drawn.
    overlay.showInactive();
    overlay.webContents.send('genie:prepare', { id: frame.id, image: source.image,
      from: { ...from, x: from.x - x, y: from.y - y }, target: { ...target, x: target.x - x, y: target.y - y },
      direction, duration: direction === 'restore' ? 420 : 460 });
    const ready = await Promise.race([frame.painted, delay(500).then(() => false)]);
    if (ready && preparedFrame === frame) {
      if (stopWatching) stopWatching.prepare(direction === 'restore' ? 0 : frame.h);
      return frame;
    }
    return null;
  }
  function showAnimation(frame, external, eventTime = Date.now()) {
    let resolve, presentResolve, expandResolve;
    const completed = new Promise(done => { resolve = done; });
    const presented = new Promise(done => { presentResolve = done; });
    const expanded = new Promise(done => { expandResolve = done; });
    flight = { id: frame.id, h: frame.h, external, direction: frame.direction, resolve, presentResolve, expandResolve, timeout: setTimeout(finishAnimation, 1600) };
    overlay.showInactive(); overlay.moveTop();
    if (external) overlay.webContents.send('genie:start', frame.id);
    else overlay.webContents.send('genie:present', frame.id);
    stats.last = { h: frame.h, from: frame.from, target: frame.target, id: frame.id,
      source: frame.direction === 'restore' ? 'dock-restore' : external ? 'system-minimize' : 'dock-menu', dispatchDelayMs: Date.now() - eventTime };
    return { completed, presented, expanded };
  }
  function onWindowEvent(event) {
    if (event.event === 'ready') { eventsReady = true; return; }
    if (event.event === 'foreground') {
      contextGeneration++;
      if (event.context && !event.context.own) occlusionContext = event.context;
      if (flight?.external && event.h === flight.h) finishAnimation();
      if (event.context && !event.context.own && event.context.exe && !event.context.m) {
        active = event.context;
        cacheVisibleWindow(event.context);
        clearTimeout(snapshotTimer);
        snapshotTimer = setTimeout(() => cacheVisibleWindow(event.context), 200);
        publish();
      }
      tick(); return;
    }
    if (event.event === 'minimize-end') {
      if (flight?.external && flight.h === event.h) finishAnimation();
      else if (snapshot?.window.h === event.h) {
        snapshot = null; preparedFrame = null;
        if (stopWatching) stopWatching.prepare(0);
      }
      return;
    }
    if (event.event !== 'minimize-start') return;
    // If no frame is ready, preserve the system transition. Playing a late
    // cached image would resurrect a window that has already disappeared.
    const frame = preparedFrame;
    if (stopped || animationBusy || !settings().dockGenie || motionReduced || !frame?.ready
        || frame.h !== event.h || !overlay || overlay.isDestroyed() || Date.now() - event.time > 90) {
      if (frame?.h === event.h && !flight) {
        snapshot = null; preparedFrame = null;
        if (stopWatching) stopWatching.prepare(0);
      }
      return;
    }
    animationBusy = true; deps.beforeMinimize();
    if (snapshot?.window.h === event.h) minimizedFrames.remember(snapshot.window, snapshot.source);
    const { completed } = showAnimation(frame, true, event.time);
    stats.animations++;
    stats.lastAttempt = { h: frame.h, at: Date.now(), animated: true, reason: 'system-minimize-start' };
    deps.log('genie synchronized:', frame.h, 'delay', stats.last.dispatchDelayMs);
    completed.finally(() => { animationBusy = false; snapshot = null; deps.refresh(); });
  }
  async function minimize(window, itemPath, reducedMotion) {
    if (!window || !Number.isSafeInteger(Number(window.h)) || Number(window.h) <= 0) return { ok: false, error: '窗口已失效' };
    if (animationBusy) return { ok: false, error: '窗口动画正在进行，请稍后重试' };
    animationBusy = true;
    deps.beforeMinimize();
    let animated = false;
    let reason = !settings().dockGenie ? 'disabled' : reducedMotion ? 'reduced-motion' : window.m ? 'already-minimized'
      : !(window.width > 0 && window.height > 0) ? 'invalid-bounds' : 'capture-unavailable';
    const attempt = stats.lastAttempt = { h: window.h, at: Date.now(), animated: false, reason, cacheHit: false };
    try {
      if (settings().dockGenie && !reducedMotion && !window.m && window.width > 0 && window.height > 0) {
        try {
          createOverlay();
          const cached = snapshot && snapshot.window.h === window.h && Date.now() - snapshot.at <= 1000 &&
            ['x', 'y', 'width', 'height'].every(axis => snapshot.window[axis] === window[axis]) ? snapshot : null;
          const captureAt = Date.now();
          const source = cached ? cached.source : await deps.capture(window.h);
          attempt.captureMs = Date.now() - captureAt;
          attempt.cacheHit = !!cached;
          if (source && overlay && !overlay.isDestroyed() && overlay.webContents.isLoading()) {
            await new Promise(resolve => {
              const contents = overlay.webContents;
              const done = () => { clearTimeout(timeout); contents.removeListener('did-finish-load', done); resolve(); };
              const timeout = setTimeout(done, 700);
              contents.once('did-finish-load', done);
            });
          }
          if (source) reason = 'overlay-not-ready';
          if (source && source.image && overlay && !overlay.isDestroyed() && !overlay.webContents.isLoading()) {
            const prepareAt = Date.now();
            let frame = cached && preparedFrame?.h === window.h ? preparedFrame : null;
            if (frame && !frame.ready) await Promise.race([frame.painted, delay(80)]);
            const target = targetFor(window, itemPath);
            const fits = frame?.ready && target.x >= frame.bounds.x && target.y >= frame.bounds.y &&
              target.x + target.width <= frame.bounds.x + frame.bounds.width && target.y + target.height <= frame.bounds.y + frame.bounds.height;
            if (fits) {
              frame.target = target;
              overlay.webContents.send('genie:target', { id: frame.id, target: { ...target, x: target.x - frame.bounds.x, y: target.y - frame.bounds.y } });
            } else frame = await prepareAnimation(window, source, itemPath);
            attempt.prepareMs = Date.now() - prepareAt;
            reason = 'paint-timeout';
            if (frame) {
              const { completed, presented } = showAnimation(frame, false);
              const visible = await Promise.race([presented, delay(200).then(() => false)]);
              if (!flight) return { ok: false, error: '窗口动画已取消' };
              if (!visible) { reason = 'present-timeout'; finishAnimation(); }
              else {
                // The full painted frame covers the handoff. Use a separate
                // native request so a slow tray/UIA queue cannot separate the
                // real window's disappearance from the visible deformation.
                const nativeAt = Date.now();
                let native = stopWatching && eventsReady ? await stopWatching.minimize(window.h) : null;
                attempt.fastMinimize = !!native;
                if (!native) native = await deps.minimizeNative(window.h, true);
                attempt.nativeMs = Date.now() - nativeAt;
                if (native.ok && native.out === 'MINIMIZED' && flight) {
                  minimizedFrames.remember(window, source);
                  // The full proxy is already visible. Deform only after the
                  // real window is minimized, avoiding two moving copies.
                  overlay.webContents.send('genie:start', frame.id);
                  attempt.startDelayMs = Date.now() - attempt.at;
                  animated = true; stats.animations++;
                  Object.assign(attempt, { animated: true, reason: 'animated' });
                  deps.log('genie animated:', window.h, itemPath || window.exe, 'id', frame.id);
                  await completed;
                  return { ok: true, animated: true };
                }
                finishAnimation();
                attempt.reason = 'minimize-denied';
                return { ok: false, error: native.out || native.error || '窗口无法最小化' };
              }
            }
          }
        } catch (error) { reason = 'exception: ' + error.message; finishAnimation(); }
      }
      stats.fallbacks++;
      attempt.reason = reason;
      deps.log('genie fallback:', window.h, reason);
      const result = await deps.minimizeNative(window.h, false);
      return { ok: result.ok && result.out === 'MINIMIZED', animated, error: result.out === 'MINIMIZED' ? undefined : result.error || result.out };
    } finally { animationBusy = false; snapshot = null; deps.refresh(); }
  }
  async function restore(window, itemPath, reducedMotion) {
    if (animationBusy) return { ok: false, error: '窗口动画正在进行，请稍后重试' };
    const cached = minimizedFrames.get(window);
    const fallback = async () => {
      const result = await deps.restoreNative(window.h);
      return { ok: result.ok && result.out === 'OK', animated: false, error: result.out === 'OK' ? undefined : result.error || result.out };
    };
    if (!window.m || !cached || !settings().dockGenie || reducedMotion || motionReduced) return fallback();
    animationBusy = true; deps.beforeMinimize();
    const attempt = stats.lastAttempt = { h: window.h, at: Date.now(), direction: 'restore', cacheHit: true, animated: false };
    let restored = false;
    try {
      const shot = cached.source;
      const from = screen.screenToDipRect(null, { x: shot.x, y: shot.y, width: shot.width, height: shot.height });
      const display = screen.getDisplayMatching(from).bounds;
      if (from.x + from.width <= display.x || from.x >= display.x + display.width || from.y + from.height <= display.y || from.y >= display.y + display.height) return await fallback();
      const frame = await prepareAnimation(cached.window, cached.source, itemPath, 'restore');
      if (!frame) return await fallback();
      const { expanded, completed } = showAnimation(frame, false);
      overlay.webContents.send('genie:start', frame.id);
      attempt.startDelayMs = Date.now() - attempt.at;
      if (!await expanded || !flight) return await fallback();
      // Keep the complete proxy on-screen until Windows restores the real
      // surface, then release it after two composition frames.
      const nativeAt = Date.now();
      let result = stopWatching && eventsReady ? await stopWatching.restore(window.h) : null;
      if (!result) result = await deps.restoreNative(window.h);
      attempt.nativeMs = Date.now() - nativeAt;
      restored = result.ok && result.out === 'OK';
      if (!restored) return { ok: false, error: result.error || result.out || '窗口无法恢复' };
      if (flight?.id === frame.id) { overlay.webContents.send('genie:release', frame.id); await completed; }
      attempt.animated = true; stats.animations++;
      deps.log('genie restored:', window.h, 'start', attempt.startDelayMs, 'native', attempt.nativeMs);
      return { ok: true, animated: true };
    } catch (error) {
      deps.log('genie restore fallback:', window.h, error.message);
      if (!restored) return await fallback();
      return { ok: true, animated: false };
    } finally {
      finishAnimation(); animationBusy = false; minimizedFrames.remove(window); deps.refresh();
    }
  }
  async function action(name, expectedHandle, reducedMotion) {
    const system = { panel: () => deps.showPanel(), settings: () => deps.showSettings(),
      desktop: () => deps.native('system-action', ['desktop']), search: () => deps.native('system-action', ['search']),
      'task-view': () => deps.native('system-action', ['task-view']), explorer: () => deps.openExplorer(),
      'system-settings': () => deps.systemSettings(), 'task-manager': () => deps.openTaskManager() };
    if (Object.hasOwn(system, name)) {
      closeMenu();
      const result = await system[name]();
      return result && result.ok === false ? result : { ok: true };
    }
    const target = { ...active };
    closeMenu();
    if (target.desktop || !target.h || Number(expectedHandle) !== Number(target.h)) return { ok: false, error: '前台窗口已改变，请重新打开菜单' };
    if (name === 'minimize') return minimize(target, '', reducedMotion);
    let result;
    if (name === 'close' && deps.closeWindow) {
      const result = await deps.closeWindow(target, reducedMotion);
      setTimeout(() => { tick(); deps.refresh(); }, 150);
      return result;
    }
    if (name === 'close') result = await deps.native('close-window', [String(target.h)], 2500);
    else if (['maximize', 'restore', 'left', 'right', 'new', 'open', 'save', 'undo', 'redo', 'cut', 'copy', 'paste', 'select-all'].includes(name)) {
      result = await deps.native('shell-window-action', [String(target.h), name], 2500);
    } else return { ok: false, error: '未知的菜单操作' };
    setTimeout(() => { tick(); deps.refresh(); }, 150);
    return { ok: result.ok && result.out === 'OK', error: result.out === 'OK' ? undefined : result.error || result.out };
  }
  // Sender checks keep the renderer bridge limited to its own local window.
  const on = (name, fn) => ipcMain.handle(name, async (event, ...args) => {
    if (!bar || bar.isDestroyed() || event.sender !== bar.webContents) return { ok: false };
    try { return await fn(...args); } catch (error) { return { ok: false, error: error.message }; }
  });
  on('topbar:state', state);
  on('topbar:animation-state', () => ({ eventsReady, motionReduced, animationBusy, preparedHandle: preparedFrame?.ready ? preparedFrame.h : 0, stats }));
  on('topbar:menu', open => {
    menuOpen = !!open; resizeBar();
    bar.setFocusable(menuOpen);
    if (menuOpen) { bar.show(); bar.focus(); }
    return { ok: true };
  });
  on('topbar:regions', value => { regions = Array.isArray(value) ? value.filter(r => r && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(r[k]))).slice(0, 3) : []; return { ok: true }; });
  on('topbar:action', action);
  ipcMain.on('genie:painted', (event, id) => {
    if (preparedFrame && preparedFrame.id === id && overlay && event.sender === overlay.webContents) {
      preparedFrame.ready = true; preparedFrame.resolve(true);
    }
  });
  ipcMain.on('genie:done', (event, id) => {
    if (flight && flight.id === id && overlay && event.sender === overlay.webContents) finishAnimation();
  });
  ipcMain.on('genie:presented', (event, id) => {
    if (flight && flight.id === id && overlay && event.sender === overlay.webContents) flight.presentResolve(true);
  });
  ipcMain.on('genie:expanded', (event, id) => {
    if (flight && flight.id === id && flight.direction === 'restore' && overlay && event.sender === overlay.webContents) flight.expandResolve(true);
  });
  ipcMain.on('genie:motion', (event, reduced) => {
    if (overlay && !overlay.isDestroyed() && event.sender === overlay.webContents) motionReduced = !!reduced;
  });
  const pointerTimer = setInterval(pointerTick, 90);
  timer = setInterval(tick, 150);
  async function sync() {
    if (stopped) return;
    if (settings().topbarEnabled) {
      createBar();
      if (bar.webContents.isLoading()) await new Promise(resolve => bar.webContents.once('did-finish-load', resolve));
      if (stopped || !settings().topbarEnabled) return;
      tick(); publish(true);
      layoutQueue = layoutQueue.catch(() => {}).then(layout);
    }
    else if (bar && !bar.isDestroyed()) {
      clearTimeout(layoutTimer);
      reservationKey = '';
      closeMenu(); bar.hide(); barShown = false;
      layoutQueue = layoutQueue.catch(() => {}).then(async () => {
        if (!deps.safe) await deps.withAppBar(async () => {
          await deps.native('topbar-release', [], 4000);
          if (settings().dockReplaceTaskbar) await deps.native('workarea-full', [], 6000);
        });
      });
    }
    if (settings().dockGenie) {
      createOverlay();
      if (!stopWatching) stopWatching = deps.watchWindows(onWindowEvent);
    } else {
      if (stopWatching) stopWatching();
      stopWatching = null; eventsReady = false; snapshot = null; minimizedFrames.clear();
      finishAnimation();
    }
    await layoutQueue;
  }
  function dispose() {
    stopped = true;
    clearTimeout(snapshotTimer);
    snapshot = null;
    minimizedFrames.clear();
    if (stopWatching) stopWatching();
    clearInterval(timer); clearInterval(pointerTimer); clearTimeout(layoutTimer);
    finishAnimation();
    if (!deps.safe) deps.releaseSync();
    if (bar && !bar.isDestroyed()) bar.destroy();
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
  }
  return { sync, layout: scheduleLayout, minimize, restore, updateTargets, dispose, occlusionContext: () => occlusionContext,
    diagnostic: () => ({ ...state(), barVisible: !!bar && !bar.isDestroyed() && bar.isVisible(),
      bounds: bar && !bar.isDestroyed() ? bar.getBounds() : null, animationBusy, overlayVisible: !!flight && !!overlay && !overlay.isDestroyed() && overlay.isVisible(),
      cachedHandle: snapshot?.window.h || 0, cachedAt: snapshot?.at || 0, motionReduced, eventsReady,
      restoreFrames: minimizedFrames.size(),
      preparedHandle: preparedFrame?.ready ? preparedFrame.h : 0, stats }) };
};
