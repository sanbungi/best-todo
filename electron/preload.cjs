// The page stays sandboxed; this exposes update settings and passkey results from the system browser.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bestTodoDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  setBetaUpdates: (beta) => ipcRenderer.invoke('desktop:set-beta', beta),
  onUpdateStatus: (callback) =>
    ipcRenderer.on('desktop:update-status', (_event, status) => callback(status)),
  onPasskeyResult: (callback) =>
    ipcRenderer.on('desktop:passkey', (_event, result) => callback(result)),
});
