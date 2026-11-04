'use strict';

/**
 * 桌面仓库 · preload 桥
 * 渲染层唯一入口：window.vault（契约见 CONTRACT.md 第 3 节）
 * 额外附加钩子：setModalOpen / onRestored / onToast / onOpenView
 */

const { contextBridge, ipcRenderer } = require('electron');

function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args);
}

function subscribe(channel, cb) {
  const handler = (_event, payload) => {
    try {
      cb(payload);
    } catch (err) {
      console.error('[vault] listener error on', channel, err);
    }
  };
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.off(channel, handler);
}

const api = {
  // ---------- 只读 ----------
  status: () => invoke('vault:status'),
  scan: (force) => invoke('vault:scan', !!force),
  getSettings: () => invoke('vault:settings:get'),
  getWallpaper: () => invoke('vault:wallpaper'),
  listSnapshots: () => invoke('vault:snap:list'),

  // ---------- 条目 ----------
  openItem: (path) => invoke('vault:item:open', path),
  revealItem: (path) => invoke('vault:item:reveal', path),

  // ---------- 设置 ----------
  updateSettings: (patch) => invoke('vault:settings:update', patch),
  getDockDisplays: () => invoke('dock:displays'),
  setHotkey: (accel) => invoke('vault:hotkey:set', accel),
  setAutoLaunch: (on) => invoke('vault:autolaunch:set', !!on),
  setDesktopIconsHidden: (hidden) => invoke('vault:icons:set', !!hidden),

  // ---------- 回档 ----------
  createSnapshot: (label) => invoke('vault:snap:create', label),
  restoreSnapshot: (id, opts) => invoke('vault:snap:restore', id, opts || {}),
  deleteSnapshot: (id) => invoke('vault:snap:delete', id),
  exportSnapshot: (id) => invoke('vault:snap:export', id),
  importSnapshot: () => invoke('vault:snap:import'),
  openBackupsFolder: () => invoke('vault:snap:open-dir'),
  restoreDesktopLayout: (id) => invoke('vault:desktop-layout:restore', id),

  // ---------- 窗口 ----------
  hidePanel: () => invoke('vault:panel:hide'),
  readLog: (lines) => invoke('vault:log:tail', lines || 240),
  openLogFolder: () => invoke('vault:log:open-dir'),
  quitApp: () => invoke('vault:app:quit'),
  openExternal: (url) => invoke('vault:open-external', url),

  // ---------- 附加钩子（向后兼容，缺失时调用方需自行保护） ----------
  setModalOpen: (open) => ipcRenderer.send('vault:panel:modal', !!open),

  // ---------- 事件 ----------
  onShow: (cb) => subscribe('vault:show', cb),
  onSettingsChanged: (cb) => subscribe('vault:settings-changed', cb),
  onScanProgress: (cb) => subscribe('vault:scan-progress', cb),
  onRestored: (cb) => subscribe('vault:restored', cb),
  onToast: (cb) => subscribe('vault:toast', cb),
  onOpenView: (cb) => subscribe('vault:open-view', cb),
  onHidden: (cb) => subscribe('vault:hidden', cb),
  onIconsChanged: (cb) => subscribe('vault:icons-changed', cb)
};

contextBridge.exposeInMainWorld('vault', api);
