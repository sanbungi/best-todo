import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function listen(child, name) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(Error(`${name} startup timed out`)), 10000);
    child.stdout.on('data', (part) => {
      output += part;
      const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
      if (match) {
        clearTimeout(timer);
        resolve(match);
      }
    });
    child.once('error', reject);
  });
}

test(
  'browser: add a passkey, then sign in with it from the saved server list',
  { timeout: 60000 },
  async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-passkey-e2e-'));
    const frontend = spawn(process.execPath, ['src/frontend.js'], {
      cwd: root,
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let backend;
    let browser;
    try {
      const [frontendUrl] = await listen(frontend, 'frontend');
      backend = spawn(process.execPath, ['server.js'], {
        cwd: root,
        env: {
          ...process.env,
          HOST: '127.0.0.1',
          PORT: '0',
          DATA_DIR: dataDir,
          AUTH_USERNAME: 'tester',
          AUTH_PASSWORD: 'test-password-123',
          SEED_DATA: 'false',
          CORS_ORIGINS: frontendUrl,
          PASSKEY_ORIGIN: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      // Passkeys need a domain name; localhost is the one browsers allow over plain HTTP.
      const site = `http://localhost:${(await listen(backend, 'backend'))[1]}`;
      browser = await chromium.launch({ channel: 'chrome', headless: true });
      const page = await browser.newPage({ locale: 'ja-JP' });
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      // A virtual platform authenticator that always passes user verification.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('WebAuthn.enable');
      const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });

      await page.goto(frontendUrl);
      assert.equal(await page.locator('.saved-backends').count(), 0);
      await page.getByLabel('Backend URL').fill(site);
      await page.getByLabel('ユーザー名').fill('tester');
      await page.getByLabel('パスワード').fill('test-password-123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await page.getByRole('button', { name: 'サーバー管理' }).click();
      await page.getByText('まだパスキーは登録されていません。').waitFor();

      // The backend's own page creates the passkey and sends the browser back to the app.
      await page.getByRole('button', { name: 'パスキーを追加' }).click();
      await page.waitForURL(`${site}/passkey?**`);
      assert.match(await page.getByLabel('パスキーの名前').inputValue(), /パスキー/);
      await page.getByLabel('パスキーの名前').fill('E2E キー');
      await page.getByRole('button', { name: 'パスキーを作成' }).click();
      await page.waitForURL(`${frontendUrl}/`);
      await page.getByText('🔑 E2E キー').waitFor();
      await page.getByText('パスキーを登録しました').waitFor();
      assert.equal(new URL(page.url()).search, '');
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
      assert.equal(credentials.length, 1);
      assert.equal(credentials[0].rpId, 'localhost');

      // Signed out, the saved server offers a one-tap passkey sign-in.
      await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
      const saved = page.locator('.saved-backends');
      await saved.getByText(site).waitFor();
      await saved.getByRole('button', { name: 'localhostにパスキーでログイン' }).click();
      await page.waitForURL(`${frontendUrl}/`);
      await page.getByRole('button', { name: 'サーバー管理' }).waitFor();
      assert.equal(new URL(page.url()).search, '');
      await page.getByRole('button', { name: 'サーバー管理' }).click();
      await page.getByText(/最終使用/).waitFor();

      // The saved server only fills the form; forgetting it needs a confirmation.
      await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
      await saved
        .getByRole('button', { name: /localhost/ })
        .first()
        .click();
      assert.equal(await page.getByLabel('Backend URL').inputValue(), site);
      page.once('dialog', (dialog) => dialog.accept());
      await saved.getByRole('button', { name: 'localhostを保存した接続先から削除' }).click();
      await page.getByLabel('Backend URL').waitFor();
      assert.equal(await page.locator('.saved-backends').count(), 0);
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      for (const child of [frontend, backend].filter(Boolean))
        await new Promise((resolve) => {
          if (child.exitCode !== null) return resolve();
          child.once('exit', resolve);
          child.kill();
        });
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
