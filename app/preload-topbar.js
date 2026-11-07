'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const subscribe = (channel, fn) => { const listener = (_event, value) => fn(value); ipcRenderer.on(channel, listener); return () => ipcRenderer.off(channel, listener); };
contextBridge.exposeInMainWorld('topbar', {
  getState: () => ipcRenderer.invoke('topbar:state'),
  animationState: () => ipcRenderer.invoke('topbar:animation-state'),
  setMenu: value => ipcRenderer.invoke('topbar:menu', !!value),
  setRegions: value => ipcRenderer.invoke('topbar:regions', value),
  action: (name, handle, reducedMotion) => ipcRenderer.invoke('topbar:action', name, handle, !!reducedMotion),
  onState: fn => subscribe('topbar:state', fn), onClose: fn => subscribe('topbar:close', fn),
  quickState: () => ipcRenderer.invoke('dock:quick-state'),
  quickOpen: target => ipcRenderer.invoke('dock:quick-open', target),
  volumeGet: () => ipcRenderer.invoke('dock:volume-get'),
  volumeSet: value => ipcRenderer.invoke('dock:volume-set', value),
  volumeMute: () => ipcRenderer.invoke('dock:volume-mute'),
  battery: () => ipcRenderer.invoke('dock:battery'),
  media: action => ipcRenderer.invoke('dock:media', action)
});
