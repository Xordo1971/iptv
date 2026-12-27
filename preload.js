const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  version: () => ipcRenderer.invoke('app:version'),
  loadData: () => ipcRenderer.invoke('data:load'),
  saveData: data => ipcRenderer.invoke('data:save', data),
  fetchText: target => ipcRenderer.invoke('net:text', target),
  loadEpg: target => ipcRenderer.invoke('epg:load', target),
  openPlaylistDialog: () => ipcRenderer.invoke('dialog:openPlaylist'),
  compatPrepare: (url, opts) => ipcRenderer.invoke('compat:prepare', url, opts),
  compatStop: () => ipcRenderer.invoke('compat:stop'),
  compatLastError: token => ipcRenderer.invoke('compat:lastError', token),
  vlcAvailable: () => ipcRenderer.invoke('vlc:available'),
  openInVlc: (url, title) => ipcRenderer.invoke('vlc:open', url, title),
  about: () => ipcRenderer.invoke('app:about'),
  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateRestart: () => ipcRenderer.invoke('update:restart'),
  onUpdate: fn => ipcRenderer.on('update:state', (_e, st) => fn(st)),
  // Pantalla de arranque
  splashClose: () => ipcRenderer.invoke('splash:close'),
  onSplash: (event, fn) => ipcRenderer.on('splash:' + event, (_e, v) => fn(v)),
});
