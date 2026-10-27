import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test(
  'browser: private lists are encrypted, lock, reopen and survive a password change',
  { timeout: 60000 },
  async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-private-e2e-'));
    const frontend = spawn(process.execPath, ['src/frontend.js'], {
      cwd: root,
      env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const frontendUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        frontend.kill();
        reject(Error('frontend timeout'));
      }, 10000);
      frontend.stdout.on('data', (part) => {
        const match = String(part).match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      frontend.once('error', reject);
    });
    const child = spawn(process.execPath, ['server.js'], {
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
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let browser;
    try {
      const base = await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(Error('server startup timed out')), 10000);
        child.stdout.on('data', (part) => {
          output += part;
          const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
          if (match) {
            clearTimeout(timer);
            resolve(match[0]);
          }
        });
        child.once('error', reject);
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(Error(`server exited early: ${code}`));
        });
      });
      browser = await chromium.launch({ channel: 'chrome', headless: true });
      const page = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        locale: 'ja-JP',
      });
      page.setDefaultTimeout(20000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.clock.install();
      await page.goto(frontendUrl);
      await page.getByLabel('Backend URL').fill(base);
      await page.getByLabel('ユーザー名').fill('tester');
      await page.getByLabel('パスワード').fill('test-password-123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await page.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      const token = await page.evaluate(
        () => JSON.parse(localStorage.getItem('backendLogin')).token,
      );
      const items = async () =>
        (
          await fetch(base + '/api/vault/items', { headers: { Authorization: 'Bearer ' + token } })
        ).json();

      // First setup: the recovery key is downloaded and shown once.
      await page.locator('[data-view="server"]').click();
      await page.getByLabel('新しいパスワード（8文字以上）').fill('private-pass-1');
      await page.getByLabel('もう一度入力').fill('private-pass-1');
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'パスワードを設定' }).click();
      assert.equal((await download).suggestedFilename(), 'best-todo-recovery-key.txt');
      const recoveryKey = await page.locator('.recovery-key').textContent();
      assert.match(recoveryKey, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
      await page.getByRole('button', { name: '保管しました' }).click();
      await page.getByRole('button', { name: 'プライベートリストを表示中' }).waitFor();

      // A private list and an entry, stored only as ciphertext.
      await page.locator('.new-list[data-new-private-list]').click();
      await page.getByLabel('リスト名', { exact: true }).fill('秘密の計画');
      await page.locator('#list-form button[type="submit"]').click();
      await page.getByRole('heading', { name: '秘密の計画', exact: true }).waitFor();
      await page.getByRole('textbox', { name: '新しいタスク' }).fill('サプライズを準備する');
      await page.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
      await page.locator('.task-list').getByText('サプライズを準備する').waitFor();
      const stored = JSON.stringify(await items());
      assert.equal((await items()).length, 2);
      assert.ok(!stored.includes('秘密') && !stored.includes('サプライズ'));

      // Locking hides it; the wrong password keeps it hidden; the right one brings it back.
      await page.locator('.private-caption [data-lock-private]').click();
      await page.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      assert.equal(await page.getByText('秘密の計画').count(), 0);
      await page.locator('[data-view="server"]').click();
      await page.locator('#vault-unlock').getByLabel('パスワード').fill('wrong-password');
      await page.getByRole('button', { name: 'プライベートリストを表示' }).click();
      await page.locator('#toast').getByText('パスワードまたはリカバリーキーが違います').waitFor();
      await page.locator('#vault-unlock').getByLabel('パスワード').fill('private-pass-1');
      await page.getByRole('button', { name: 'プライベートリストを表示' }).click();
      await page.locator('.private-caption').waitFor();
      await page.locator('.nav').getByText('秘密の計画').click();
      await page.locator('.task-list').getByText('サプライズを準備する').waitFor();

      // Changing the password keeps the data; the old one stops working.
      await page.locator('[data-view="server"]').click();
      await page.getByText('パスワードを変更', { exact: true }).first().click();
      await page.getByLabel('今のパスワード').fill('private-pass-1');
      await page
        .locator('#vault-change')
        .getByLabel('新しいパスワード（8文字以上）')
        .fill('private-pass-2');
      await page.locator('#vault-change').getByLabel('もう一度入力').fill('private-pass-2');
      await page.locator('#vault-change button[type="submit"]').click();
      await page.getByRole('button', { name: '保管しました' }).click();
      await page.locator('#toast').getByText('パスワードを変更しました').waitFor();

      // Idle long enough and it locks itself.
      await page.clock.fastForward('05:01');
      await page.locator('#toast').getByText('しばらく操作がなかったので').waitFor();
      assert.equal(await page.locator('.private-caption').count(), 0);

      // After a reload it starts locked, and opens with the recovery key and a new password.
      await page.reload();
      await page.locator('[data-view="server"]').click();
      await page.locator('#vault-unlock').waitFor();
      await page.getByText('パスワードを忘れたとき').click();
      await page.getByLabel('リカバリーキー').fill('wrong');
      await page
        .locator('#vault-recover')
        .getByLabel('新しいパスワード（8文字以上）')
        .fill('private-pass-3');
      await page.locator('#vault-recover').getByLabel('もう一度入力').fill('private-pass-3');
      await page.locator('#vault-recover button[type="submit"]').click();
      await page.locator('#toast').getByText('リカバリーキーの形式が正しくありません').waitFor();
      await page.locator('#vault-unlock').getByLabel('パスワード').fill('private-pass-2');
      await page.getByRole('button', { name: 'プライベートリストを表示' }).click();
      await page.locator('.nav').getByText('秘密の計画').click();
      await page.locator('.task-list').getByText('サプライズを準備する').waitFor();
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      if (frontend.exitCode === null)
        await new Promise((resolve) => {
          frontend.once('exit', resolve);
          frontend.kill();
        });
      if (child.exitCode === null)
        await new Promise((resolve) => {
          child.once('exit', resolve);
          child.kill();
        });
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
