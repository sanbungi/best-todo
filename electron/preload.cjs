// The page stays sandboxed; this exposes only version info and the manual update check.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bestTodoDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
});
