import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAAIAAgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCeiiivkD6o/9k=',
  'base64',
);
async function withApp(env, run) {
  process.env.MEAL_KEY = env;
  try {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-e2e-'));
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
        OPENROUTER_API_KEY: process.env.MEAL_KEY ?? '',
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
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(frontendUrl);
      await page.getByLabel('Backend URL').fill(base);
      await page.getByLabel('ユーザー名').fill('tester');
      await page.getByLabel('パスワード').fill('test-password-123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await page.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      await page.locator('[data-new-list]').click();
      await page.locator('#list-name').fill('ごはん');
      await page.locator('input[name="mealList"]').check();
      await page.locator('#list-form button[type="submit"]').click();
      await page.getByRole('heading', { name: 'ごはん', exact: true }).waitFor();
      await run(page, errors);
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      child.kill();
      frontend.kill();
      if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
      await rm(dataDir, { recursive: true, force: true });
    }
  } finally {
    delete process.env.MEAL_KEY;
  }
}
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': '*',
};
const photo = { name: 'meal.jpg', mimeType: 'image/jpeg', buffer: jpeg };
test('browser: meal list order and manual record without a key', { timeout: 60000 }, async () => {
  await withApp('', async (page) => {
    const labels = await page.locator('.composer .mode-switch button').allTextContents();
    assert.match(labels.join(','), /^🍽?食事記録,/);
    assert.equal(labels.length, 5);
    assert.equal(await page.locator('[data-meal-ai]').isDisabled(), true);
    await page.locator('[data-meal-photo]').setInputFiles(photo);
    await page.locator('.task.entry-doc').waitFor();
    assert.match(await page.locator('.task.entry-doc').textContent(), /\d+月\d+日-\d+時の食事/);
    await page.locator('.task-content').click();
    await page.locator('.doc-page img').waitFor();
    await page
      .getByRole('button', { name: /Markdown|マークダウン/ })
      .first()
      .click();
    const md = await page.locator('textarea.doc-raw, .doc-raw').first().inputValue();
    assert.match(md, /^!\[食事の写真\]\(\/api\/images\//);
    assert.match(md, /\| 食品 \| 量\(g\) \| kcal \| たんぱく質\(g\)/);
  });
});
test(
  'browser: AI estimate is editable, recorded once, and kept on save failure',
  { timeout: 60000 },
  async () => {
    await withApp('dummy-key', async (page) => {
      let estimates = 0;
      await page.route('**/api/meals/estimate', (route) => {
        estimates++;
        route.fulfill({
          headers: cors,
          json: {
            foods: [
              { name: 'ご飯', weight_g: 150, kcal: 234, protein_g: 3, fat_g: 0.5, carbs_g: 55 },
            ],
            assumptions: '量は概算',
            model: 'openai/gpt-6-luna',
            cost: 0.001,
          },
        });
      });
      page.on('dialog', (d) => d.accept());
      assert.equal(await page.locator('[data-meal-ai]').isChecked(), true);
      await page.locator('[data-meal-photo]').setInputFiles(photo);
      await page.locator('#meal-dialog').waitFor();
      await page.locator('[data-f="0:kcal"]').fill('300');
      assert.match(await page.locator('[data-meal-total]').textContent(), /300 kcal/);
      // A failed save keeps the draft and does not re-bill.
      await page.route('**/api/tasks', (route) =>
        route.request().method() === 'POST'
          ? route.fulfill({ status: 500, headers: cors, json: { error: 'x' } })
          : route.fallback(),
      );
      await page.locator('[data-meal-save]').click();
      await page.waitForFunction(() => !document.querySelector('[data-meal-save]')?.disabled);
      assert.equal(await page.locator('#meal-dialog').count(), 1);
      await page.unroute('**/api/tasks');
      await page.locator('[data-meal-save]').click();
      await page.locator('.task.entry-doc').waitFor();
      assert.equal(await page.locator('.task.entry-doc').count(), 1);
      assert.equal(estimates, 1);
      await page.locator('.task-content').click();
      await page
        .getByRole('button', { name: /Markdown|マークダウン/ })
        .first()
        .click();
      assert.match(
        await page.locator('textarea.doc-raw, .doc-raw').first().inputValue(),
        /\| ご飯 \| 150 \| 300 \|/,
      );
    });
  },
);
