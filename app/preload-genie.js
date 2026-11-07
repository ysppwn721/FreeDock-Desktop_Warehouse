'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('genie', {
  onPrepare: fn => ipcRenderer.on('genie:prepare', (_event, value) => fn(value)),
  onStart: fn => ipcRenderer.on('genie:start', (_event, id) => fn(id)),
  onPresent: fn => ipcRenderer.on('genie:present', (_event, id) => fn(id)),
  onTarget: fn => ipcRenderer.on('genie:target', (_event, value) => fn(value)),
  onRelease: fn => ipcRenderer.on('genie:release', (_event, id) => fn(id)),
  onClear: fn => ipcRenderer.on('genie:clear', () => fn()),
  painted: id => ipcRenderer.send('genie:painted', id), done: id => ipcRenderer.send('genie:done', id),
  presented: id => ipcRenderer.send('genie:presented', id), motion: reduced => ipcRenderer.send('genie:motion', !!reduced),
  expanded: id => ipcRenderer.send('genie:expanded', id)
});
