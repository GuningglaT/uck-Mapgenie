'use strict';
// Bridge between the sandboxed page and the main process. Only these functions are exposed.
const { contextBridge, ipcRenderer } = require('electron');

const listen = (channel, callback) => {
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('api', {
  appInfo: () => ipcRenderer.invoke('app:info'),
  listGames: () => ipcRenderer.invoke('library:list'),
  wipeGame: (slug) => ipcRenderer.invoke('library:wipe-game', slug),
  wipeAll: () => ipcRenderer.invoke('library:wipe-all'),
  exportFull: (progressJson, slug) => ipcRenderer.invoke('backup:export', progressJson, slug),
  importFull: () => ipcRenderer.invoke('backup:import'),
  pickHar: () => ipcRenderer.invoke('library:pick'),
  addGame: (target, opts) => ipcRenderer.invoke('library:add', target, opts),
  listCollections: () => ipcRenderer.invoke('collections:list'),
  pickCover: () => ipcRenderer.invoke('collections:pick-cover'),
  saveCollection: (input) => ipcRenderer.invoke('collections:save', input),
  deleteCollection: (id, name) => ipcRenderer.invoke('collections:delete', id, name),
  cancelJob: () => ipcRenderer.invoke('library:cancel'),
  stopTiles: () => ipcRenderer.invoke('library:stop-tiles'),
  removeGame: (slug) => ipcRenderer.invoke('library:remove', slug),
  cleanGame: (slug, what) => ipcRenderer.invoke('library:clean', slug, what),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  chooseFolder: (kind) => ipcRenderer.invoke('settings:choose-folder', kind),
  applySettings: (change) => ipcRenderer.invoke('settings:apply', change),
  onJobProgress: (callback) => listen('library:progress', callback),
  onMenu: (callback) => listen('menu', callback),
  loadMap: (source, gameSlug, mapSlug) => ipcRenderer.invoke('map:load', source, gameSlug, mapSlug),
  writeBackup: (gameSlug, mapSlug, json) => ipcRenderer.invoke('backup:write', gameSlug, mapSlug, json),
  readBackup: (gameSlug, mapSlug) => ipcRenderer.invoke('backup:read', gameSlug, mapSlug),
  exportProgress: (json, suggestedName, kind) => ipcRenderer.invoke('progress:export', json, suggestedName, kind),
  importProgress: () => ipcRenderer.invoke('progress:import'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
});
