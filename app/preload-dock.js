'use strict';

/** 桌面仓库 Dock 的 preload：只暴露 Dock 需要的几个方法 */
const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const handler = (_event, payload) => {
    try { cb(payload); } catch (err) { console.error('[dock] listener error', channel, err); }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

contextBridge.exposeInMainWorld('dock', {
  getItems: () => ipcRenderer.invoke('dock:items'),
  ...(process.argv.includes('--vault-integration-test') ? { testState: () => ipcRenderer.invoke('dock:test-state') } : {}),
  open: (path, newInstance) => ipcRenderer.invoke('dock:open', path, !!newInstance),
  getSettings: () => ipcRenderer.invoke('dock:settings'),
  getDisplays: () => ipcRenderer.invoke('dock:displays'),
  systemAction: (action) => ipcRenderer.invoke('dock:system-action', action),
  itemMenu: (path) => ipcRenderer.send('dock:item-menu', path),
  reorder: (from, to) => ipcRenderer.invoke('dock:reorder', from, to),
  pin: (path, pinned) => ipcRenderer.invoke('dock:pin', path, !!pinned),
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
  closeWindow: (hwnd) => ipcRenderer.invoke('dock:close-window', hwnd),
  setPopover: (open, focus) => ipcRenderer.send('dock:popover', open, !!focus),
  trayPopup: () => ipcRenderer.invoke('dock:tray-popup'),
  systemControl: () => ipcRenderer.send('dock:system-control'),
  quickState: () => ipcRenderer.invoke('dock:quick-state'),
  quickSet: (kind, value) => ipcRenderer.invoke('dock:quick-set', kind, value),
  quickOpen: (target) => ipcRenderer.invoke('dock:quick-open', target),
  volumeGet: () => ipcRenderer.invoke('dock:volume-get'),
  volumeSet: (value) => ipcRenderer.invoke('dock:volume-set', value),
  volumeMute: () => ipcRenderer.invoke('dock:volume-mute'),
  battery: () => ipcRenderer.invoke('dock:battery'),
  onOpenVolume: (cb) => subscribe('dock:open-volume', cb),
  quit: () => ipcRenderer.send('dock:quit'),
  onItems: (cb) => subscribe('dock:items-changed', cb),
  onVisibility: (cb) => subscribe('dock:visibility', cb),
  onClosePopover: (cb) => subscribe('dock:close-popover', cb)
});
