'use strict';

/** 桌面仓库 Dock 的 preload：只暴露 Dock 需要的几个方法 */
const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, cb) {
  const handler = (_event, payload) => {
    try { cb(payload); } catch (err) { console.error('[dock] listener error', channel, err); }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

contextBridge.exposeInMainWorld('dock', {
  getItems: () => ipcRenderer.invoke('dock:items'),
  ...(process.argv.includes('--vault-integration-test') ? {
    testState: () => ipcRenderer.invoke('dock:test-state'),
    testOcclusion: (snapshot) => ipcRenderer.invoke('dock:test-occlusion', snapshot),
    testDisplace: () => ipcRenderer.invoke('dock:test-displace')
  } : {}),
  open: (path, newInstance, reducedMotion) => ipcRenderer.invoke('dock:open', path, !!newInstance, !!reducedMotion),
  folderList: (pin, directory, page) => ipcRenderer.invoke('dock:folder-list', pin, directory, page),
  folderOpen: (pin, target, explorer) => ipcRenderer.invoke('dock:folder-open', pin, target, !!explorer),
  setIconTargets: (targets) => ipcRenderer.send('dock:icon-targets', targets),
  getSettings: () => ipcRenderer.invoke('dock:settings'),
  getDisplays: () => ipcRenderer.invoke('dock:displays'),
  systemAction: (action) => ipcRenderer.invoke('dock:system-action', action),
  itemMenu: (path) => ipcRenderer.send('dock:item-menu', path),
  reorder: (from, to) => ipcRenderer.invoke('dock:reorder', from, to),
  pin: (path, pinned) => ipcRenderer.invoke('dock:pin', path, !!pinned),
  pinPaths: (paths, before) => ipcRenderer.invoke('dock:pin-paths', paths, before),
  pathForFile: (file) => webUtils.getPathForFile(file),
  setDragging: (value) => ipcRenderer.send('dock:dragging', !!value),
  setInteractive: (value) => ipcRenderer.send('dock:interactive', !!value),
  setRegions: (regions) => ipcRenderer.send('dock:regions', regions),
  onSettings: (cb) => subscribe('dock:settings', cb),
  hide: () => ipcRenderer.send('dock:hide'),
  openPanel: () => ipcRenderer.send('dock:open-panel'),
  toggleTaskbar: () => ipcRenderer.invoke('dock:toggle-taskbar'),
  contextMenu: () => ipcRenderer.send('dock:context-menu'),
  startMenu: () => ipcRenderer.send('dock:start-menu'),
  fileManager: () => ipcRenderer.invoke('dock:file-manager'),
  clockMenu: () => ipcRenderer.send('dock:clock-menu'),
  getWindows: (path, preview, fresh) => ipcRenderer.invoke('dock:windows', path, !!preview, !!fresh),
  focusWindow: (hwnd) => ipcRenderer.invoke('dock:focus', hwnd),
  closeWindow: (hwnd, reducedMotion) => ipcRenderer.invoke('dock:close-window', hwnd, !!reducedMotion),
  setPopover: (open, focus) => ipcRenderer.send('dock:popover', open, !!focus),
  trayPopup: () => ipcRenderer.invoke('dock:tray-popup'),
  // 原生托盘：主进程把真任务栏临时请回屏幕底部，再用真实鼠标点击打开系统自己的弹层。
  // 失败时返回 {ok:false, fallback:true}，渲染层据此回退到自绘面板。
  trayNative: () => ipcRenderer.invoke('dock:tray-native'),
  onAttention: (cb) => subscribe('dock:attention', cb),
  systemControl: () => ipcRenderer.send('dock:system-control'),
  quickState: () => ipcRenderer.invoke('dock:quick-state'),
  quickSet: (kind, value) => ipcRenderer.invoke('dock:quick-set', kind, value),
  quickOpen: (target) => ipcRenderer.invoke('dock:quick-open', target),
  volumeMixer: () => ipcRenderer.invoke('dock:volume-mixer'),
  volumeGet: () => ipcRenderer.invoke('dock:volume-get'),
  volumeSet: (value) => ipcRenderer.invoke('dock:volume-set', value),
  volumeMute: () => ipcRenderer.invoke('dock:volume-mute'),
  battery: () => ipcRenderer.invoke('dock:battery'),
  trayList: (force) => ipcRenderer.invoke('dock:tray-list', !!force),
  // 新协议 trayClick(序号, 名字)：序号直接对应系统弹层里的图标位置，
  // 名字用于同名图标与“序号失效”时的兜底；老调用 trayClick(名字, exe) 继续兼容。
  trayClick: (a, b, c) => ipcRenderer.invoke('dock:tray-click', a == null ? '' : String(a), b == null ? '' : String(b), c == null ? '' : String(c)),
  media: (action) => ipcRenderer.invoke('dock:media', String(action || '')),
  displaySwitch: () => ipcRenderer.invoke('dock:display-switch'),
  screenClip: () => ipcRenderer.invoke('dock:screen-clip'),
  lockPc: () => ipcRenderer.invoke('dock:lock'),
  onOpenVolume: (cb) => subscribe('dock:open-volume', cb),
  onKeyboardMode: (cb) => subscribe('dock:keyboard-mode', cb),
  keyboardExit: () => ipcRenderer.invoke('dock:keyboard-exit'),
  setBusy: (on) => ipcRenderer.invoke('dock:busy', !!on),
  quit: () => ipcRenderer.send('dock:quit'),
  onItems: (cb) => subscribe('dock:items-changed', cb),
  // 后台刷新回来的新托盘清单（主进程先给缓存、0.7s 后再推真值）
  onTrayUpdated: (cb) => subscribe('dock:tray-updated', cb),
  onVisibility: (cb) => subscribe('dock:visibility', cb),
  onClosePopover: (cb) => subscribe('dock:close-popover', cb)
});
