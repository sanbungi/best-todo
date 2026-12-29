import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
// DESKTOP_EXECUTABLE を指定するとパッケージ済みアプリ（electron-builder --dir の出力）を検証する
const executablePath = process.env.DESKTOP_EXECUTABLE;

test(
  'Electron loads the shared UI in a sandbox and releases its server on exit',
  { timeout: 30000 },
  async () => {
    const userData = await mkdtemp(path.join(os.tmpdir(), 'todo-desktop-'));
    let desktop;
    try {
      desktop = await electron.launch(
        executablePath
          ? { executablePath, args: [`--user-data-dir=${userData}`] }
          : { args: [root, `--user-data-dir=${userData}`] },
      );
      const page = await desktop.firstWindow();
      await page.getByRole('button', { name: /^(ログイン|Sign in)$/ }).waitFor();
      assert.equal(new URL(page.url()).origin, 'http://127.0.0.1:17880');
      assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
      // The preload exposes version info, update settings and status, and passkey results.
      assert.deepEqual(await page.evaluate(() => Object.keys(window.bestTodoDesktop).sort()), [
        'checkForUpdates',
        'info',
        'onPasskeyResult',
        'onUpdateStatus',
        'setBetaUpdates',
      ]);
      const info = await page.evaluate(() => window.bestTodoDesktop.info());
      assert.match(info.version, /^\d+\.\d+\.\d+/);
      if (!executablePath || process.env.BEST_TODO_DISABLE_UPDATES) {
        assert.equal(info.updates, false);
        assert.deepEqual(await page.evaluate(() => window.bestTodoDesktop.checkForUpdates()), {
          status: 'unsupported',
        });
      }
      const preferences = await desktop.evaluate(({ BrowserWindow }) => {
        const prefs = BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences();
        return {
          sandbox: prefs.sandbox,
          contextIsolation: prefs.contextIsolation,
          nodeIntegration: prefs.nodeIntegration,
        };
      });
      assert.deepEqual(preferences, {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      });
      // Files made by the page (CSV, recovery key) are saved; other downloads are refused.
      const saved = path.join(userData, 'saved.txt');
      await desktop.evaluate(({ session }, file) => {
        globalThis.downloads = [];
        session.defaultSession.on('will-download', (event, item) => {
          const entry = { prevented: event.defaultPrevented };
          globalThis.downloads.push(entry);
          if (event.defaultPrevented) return;
          item.setSavePath(file);
          item.once('done', (_event, state) => (entry.state = state));
        });
      }, saved);
      const download = (data) =>
        page.evaluate((data) => {
          const link = document.createElement('a');
          link.href = data ?? URL.createObjectURL(new Blob(['hello']));
          link.download = 'file.txt';
          link.click();
        }, data);
      const outcome = async (index) => {
        for (let i = 0; i < 50; i++) {
          const entry = (await desktop.evaluate(() => globalThis.downloads))[index];
          if (entry?.prevented || entry?.state) return entry;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw Error('download did not finish');
      };
      await download();
      assert.deepEqual(await outcome(0), { prevented: false, state: 'completed' });
      assert.equal(await readFile(saved, 'utf8'), 'hello');
      await download('data:text/plain,other');
      assert.deepEqual(await outcome(1), { prevented: true });
      await page.reload();
      await page.getByLabel('Backend URL').waitFor();
      await desktop.close();
      desktop = null;
      await assert.rejects(fetch('http://127.0.0.1:17880'));
    } finally {
      await desktop?.close();
      await rm(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
