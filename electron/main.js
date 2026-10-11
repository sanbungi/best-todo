import { app, BrowserWindow, dialog, Menu, session } from 'electron';
import { watch } from 'node:fs';
import { createFrontendServer } from '../src/frontend-server.js';

// A stable origin keeps browser storage and the backend CORS allowlist predictable.
const origin = 'http://127.0.0.1:17880';
const development = !app.isPackaged && process.argv.includes('--dev');
// Native menus and dialogs follow the OS language; the page has its own language setting.
const nativeText = {
  ja: {
    file: 'ファイル',
    quit: '終了',
    edit: '編集',
    view: '表示',
    reload: '再読み込み',
    startFailed: 'Best ToDoを起動できません',
    portInUse: 'ポート17880が使用されています。使用中のアプリを終了して再起動してください。',
  },
  en: {
    file: 'File',
    quit: 'Quit',
    edit: 'Edit',
    view: 'View',
    reload: 'Reload',
    startFailed: 'Best ToDo could not start',
    portInUse: 'Port 17880 is in use. Quit the app using it and start Best ToDo again.',
  },
};
let server;
let window;
let watcher;
let reloadTimer;

function createWindow() {
  window = new BrowserWindow({
    title: 'Best ToDo',
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 540,
    backgroundColor: '#f5f5f5',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    window = null;
  });
  return window.loadURL(origin);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    clearTimeout(reloadTimer);
    watcher?.close();
    server?.close();
    server?.closeAllConnections();
  });

  app.whenReady().then(async () => {
    const text = nativeText[app.getLocale().startsWith('ja') ? 'ja' : 'en'];
    try {
      session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
        callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      session.defaultSession.on('will-download', (event) => event.preventDefault());
      Menu.setApplicationMenu(
        Menu.buildFromTemplate([
          { label: text.file, submenu: [{ role: 'quit', label: text.quit }] },
          {
            label: text.edit,
            submenu: [
              { role: 'undo' },
              { role: 'redo' },
              { type: 'separator' },
              { role: 'cut' },
              { role: 'copy' },
              { role: 'paste' },
              { role: 'selectAll' },
            ],
          },
          {
            label: text.view,
            submenu: [
              { role: 'reload', label: text.reload },
              { role: 'resetZoom' },
              { role: 'zoomIn' },
              { role: 'zoomOut' },
              { role: 'togglefullscreen' },
              ...(development ? [{ role: 'toggleDevTools' }] : []),
            ],
          },
        ]),
      );
      server = createFrontendServer();
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(17880, '127.0.0.1', resolve);
      });
      await createWindow();
      if (development) {
        watcher = watch(new URL('../public/', import.meta.url), { recursive: true }, () => {
          clearTimeout(reloadTimer);
          reloadTimer = setTimeout(() => {
            if (window && !window.isDestroyed()) window.webContents.reloadIgnoringCache();
          }, 200);
        });
      }
    } catch (error) {
      dialog.showErrorBox(
        text.startFailed,
        error.code === 'EADDRINUSE' ? text.portInUse : error.message,
      );
      app.quit();
    }
  });
}
