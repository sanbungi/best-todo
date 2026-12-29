import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import updater from 'electron-updater';
import { accessSync, constants, readFileSync, statSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrontendServer } from '../src/frontend-server.js';
import { updateKind } from './update-kind.js';

// A stable origin keeps browser storage and the backend CORS allowlist predictable.
const origin = 'http://127.0.0.1:17880';
const development = !app.isPackaged && process.argv.includes('--dev');
const releasesUrl = 'https://github.com/sanbungi/best-todo/releases';
const updateInterval = 24 * 60 * 60 * 1000;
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
    updateReady: 'Best ToDo {version} の準備ができました。',
    updateReadyDetail: '今すぐ再起動して更新するか、次回の終了時に更新します。',
    updateReadyDebDetail: '再起動して更新すると、管理者のパスワードを求められます。',
    releaseNotes: 'リリースノート',
    updateFailed: 'Best ToDo {version} をインストールできませんでした。',
    restartNow: '再起動して更新',
    updateAvailable: 'Best ToDo {version} が公開されています。',
    updateAvailableDetail:
      'このパッケージは自動更新に対応していません。ダウンロードページから更新してください。',
    openDownloadPage: 'ダウンロードページを開く',
    later: '後で',
  },
  en: {
    file: 'File',
    quit: 'Quit',
    edit: 'Edit',
    view: 'View',
    reload: 'Reload',
    startFailed: 'Best ToDo could not start',
    portInUse: 'Port 17880 is in use. Quit the app using it and start Best ToDo again.',
    updateReady: 'Best ToDo {version} is ready to install.',
    updateReadyDetail: 'Restart now to update, or it will be installed the next time you quit.',
    updateReadyDebDetail:
      'You will be asked for your administrator password to install the update.',
    releaseNotes: 'Release notes',
    updateFailed: 'Best ToDo {version} could not be installed.',
    restartNow: 'Restart and update',
    updateAvailable: 'Best ToDo {version} is available.',
    updateAvailableDetail:
      'This package cannot update itself. Download the new version from the release page.',
    openDownloadPage: 'Open download page',
    later: 'Later',
  },
};
let server;
let window;
let watcher;
let reloadTimer;
let updateTimer;

function createWindow() {
  window = new BrowserWindow({
    title: 'Best ToDo',
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 540,
    backgroundColor: '#f5f5f5',
    // Windows はexeに埋め込まれたアイコンを使うが、Linux はウィンドウに明示しないと既定アイコンになる
    icon: fileURLToPath(new URL('icon.png', import.meta.url)),
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      preload: fileURLToPath(new URL('preload.cjs', import.meta.url)),
    },
  });
  // Links in documents open in the system browser, never inside the app window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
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

function isWritableDirectory(directory) {
  try {
    accessSync(directory, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function hasGraphicalSudo() {
  const directories = (process.env.PATH ?? '').split(path.delimiter);
  return directories.some((directory) =>
    ['pkexec', 'gksudo', 'kdesudo'].some((command) => {
      try {
        accessSync(path.join(directory, command), constants.X_OK);
        return statSync(path.join(directory, command)).isFile();
      } catch {
        return false;
      }
    }),
  );
}

function readPackageType() {
  try {
    return readFileSync(path.join(process.resourcesPath, 'package-type'), 'utf8').trim() || null;
  } catch {
    return null;
  }
}

const appImage = process.env.APPIMAGE;
const updateType = updateKind({
  platform: process.platform,
  appImage,
  appImageWritable: appImage ? isWritableDirectory(path.dirname(appImage)) : false,
  packageType: readPackageType(),
  hasGraphicalSudo: hasGraphicalSudo(),
});
const canInstall = updateType !== null;
const updatesEnabled = app.isPackaged && !process.env.BEST_TODO_DISABLE_UPDATES;
const updateSettingsPath = path.join(app.getPath('userData'), 'update-settings.json');
function readBetaSetting() {
  try {
    const settings = JSON.parse(readFileSync(updateSettingsPath, 'utf8'));
    return typeof settings.beta === 'boolean' ? settings.beta : false;
  } catch {
    return false;
  }
}
let betaUpdates = readBetaSetting();
let downloadedVersion = null;
let availableVersion = null;
// Automatic checks prompt once per version; a manual check clears this so it prompts again.
let promptedVersion = null;
let prompting = false;
let installAttemptPending = false;

async function prompt(version, message, detail, buttons) {
  if (prompting || promptedVersion === version) return false;
  prompting = true;
  promptedVersion = version;
  try {
    const options = { type: 'info', buttons, defaultId: 0, cancelId: 1, message, detail };
    const { response } = await (window
      ? dialog.showMessageBox(window, options)
      : dialog.showMessageBox(options));
    return response;
  } finally {
    prompting = false;
  }
}

async function offerRestart(text, version) {
  const detail = updateType === 'deb' ? text.updateReadyDebDetail : text.updateReadyDetail;
  const response = await prompt(version, text.updateReady.replace('{version}', version), detail, [
    text.restartNow,
    text.later,
    text.releaseNotes,
  ]);
  if (response === 2) shell.openExternal(`${releasesUrl}/tag/v${version}`);
  if (response === 0) {
    installAttemptPending = true;
    updater.autoUpdater.quitAndInstall();
  }
}

function setupUpdates(text) {
  const { autoUpdater } = updater;
  autoUpdater.allowPrerelease = betaUpdates;
  autoUpdater.autoDownload = canInstall;
  if (updateType === 'deb') autoUpdater.autoInstallOnAppQuit = false;
  let lastProgress = null;
  autoUpdater.on('update-available', async ({ version }) => {
    availableVersion = version;
    lastProgress = null;
    if (canInstall) return;
    const open = await prompt(
      version,
      text.updateAvailable.replace('{version}', version),
      text.updateAvailableDetail,
      [text.openDownloadPage, text.later],
    );
    if (open === 0) shell.openExternal(`${releasesUrl}/tag/v${version}`);
  });
  autoUpdater.on('download-progress', ({ percent }) => {
    const rounded = Math.round(percent);
    if (rounded === lastProgress) return;
    lastProgress = rounded;
    sendUpdateStatus({ status: 'downloading', version: availableVersion, percent: rounded });
  });
  autoUpdater.on('update-downloaded', ({ version }) => {
    downloadedVersion = version;
    sendUpdateStatus({ status: 'downloaded', version });
    offerRestart(text, version);
  });
  // Offline or unreachable GitHub must never get in the way of using the app.
  autoUpdater.on('error', async (error) => {
    if (installAttemptPending) {
      installAttemptPending = false;
      console.error('Update installation failed:', error.message);
      sendUpdateStatus({ status: 'error', version: downloadedVersion });
      promptedVersion = null;
      const open = await prompt(
        downloadedVersion,
        text.updateFailed.replace('{version}', downloadedVersion),
        text.updateAvailableDetail,
        [text.openDownloadPage, text.later],
      );
      if (open === 0) shell.openExternal(`${releasesUrl}/tag/v${downloadedVersion}`);
      return;
    }
    console.error('Update check failed:', error.message);
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  updateTimer = setInterval(check, updateInterval);
}

function sendUpdateStatus(status) {
  if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return;
  window.webContents.send('desktop:update-status', status);
}

// Backs the "check for updates" button in the page's settings; the result drives its message.
async function checkForUpdatesManually(text) {
  if (!updatesEnabled) return { status: 'unsupported' };
  promptedVersion = null;
  if (downloadedVersion) {
    offerRestart(text, downloadedVersion);
    return { status: 'downloaded', version: downloadedVersion };
  }
  try {
    const result = await updater.autoUpdater.checkForUpdates();
    if (!result?.isUpdateAvailable) return { status: 'latest', version: app.getVersion() };
    const { version } = result.updateInfo;
    return { status: canInstall ? 'downloading' : 'available', version };
  } catch (error) {
    console.error('Update check failed:', error.message);
    return { status: 'error' };
  }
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
    clearInterval(updateTimer);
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
      // Files the page itself makes (CSV export, recovery key) may be saved; nothing else may.
      session.defaultSession.on('will-download', (event, item) => {
        if (!item.getURL().startsWith(`blob:${origin}/`)) event.preventDefault();
      });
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
      // Only our own page may read or change the update settings.
      const fromApp = (event) => new URL(event.senderFrame?.url ?? 'about:blank').origin === origin;
      ipcMain.handle('desktop:info', (event) =>
        fromApp(event)
          ? { version: app.getVersion(), updates: updatesEnabled, beta: betaUpdates }
          : null,
      );
      ipcMain.handle('desktop:set-beta', (event, beta) => {
        if (!fromApp(event) || typeof beta !== 'boolean') return false;
        betaUpdates = beta;
        try {
          writeFileSync(updateSettingsPath, JSON.stringify({ beta }), 'utf8');
        } catch {
          betaUpdates = readBetaSetting();
          return false;
        }
        updater.autoUpdater.allowPrerelease = betaUpdates;
        promptedVersion = null;
        return true;
      });
      ipcMain.handle('desktop:check-updates', (event) =>
        fromApp(event) ? checkForUpdatesManually(text) : { status: 'unsupported' },
      );
      server = createFrontendServer({
        onPasskey: (result) => {
          if (!window || window.isDestroyed()) return;
          window.webContents.send('desktop:passkey', result);
          if (window.isMinimized()) window.restore();
          window.show();
          window.focus();
        },
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(17880, '127.0.0.1', resolve);
      });
      await createWindow();
      if (updatesEnabled) setupUpdates(text);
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
