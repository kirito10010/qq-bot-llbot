'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('qqbot', {
  getStatus: () => ipcRenderer.invoke('bot:status'),
  start: () => ipcRenderer.invoke('bot:start'),
  stop: () => ipcRenderer.invoke('bot:stop'),
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (patch) => ipcRenderer.invoke('config:save', patch),
  getGroups: () => ipcRenderer.invoke('groups:list'),
  updateGroup: (openid, patch) => ipcRenderer.invoke('groups:update', { openid, patch }),
  getLogs: (lines) => ipcRenderer.invoke('logs:tail', lines),
  openDataDir: () => ipcRenderer.invoke('app:openDataDir'),
  setAutoLaunch: (enabled) => ipcRenderer.invoke('app:setAutoLaunch', enabled),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  onStatus: (callback) => {
    const handler = (_event, status) => callback(status);
    ipcRenderer.on('bot:status', handler);
    return () => ipcRenderer.removeListener('bot:status', handler);
  }
});
