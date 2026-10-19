// The page stays sandboxed; this exposes only version info, the manual update check and the
// result of a passkey sign-in finished in the system browser.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('bestTodoDesktop', {
  info: () => ipcRenderer.invoke('desktop:info'),
  checkForUpdates: () => ipcRenderer.invoke('desktop:check-updates'),
  onPasskeyResult: (callback) =>
    ipcRenderer.on('desktop:passkey', (_event, result) => callback(result)),
});
