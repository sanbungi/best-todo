import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function start(script, env) {
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0', ...env },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(`${script} startup timed out`)), 10000);
    child.stdout.on('data', (part) => {
      const match = String(part).match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.once('error', reject);
  });
  return { child, url };
}
async function stop({ child }) {
  child.kill();
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
}

// run gets a signed-in page, an authorized fetch, and every request body and URL the page sent.
async function withApp(run, { locale = 'ja-JP', env = {} } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-consistency-'));
  const frontend = start('src/frontend.js');
  const frontendUrl = await frontend.url;
  const server = start('server.js', {
    DATA_DIR: dataDir,
    AUTH_USERNAME: 'tester',
    AUTH_PASSWORD: 'test-password-123',
    SEED_DATA: 'false',
    OPENROUTER_API_KEY: '',
    CORS_ORIGINS: frontendUrl,
    ...env,
  });
  let browser;
  try {
    const base = await server.url;
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale });
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    const errors = [];
    const sent = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (r) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
    await page.clock.install();
    const signIn = async () => {
      await page.locator('input[name="username"]').fill('tester');
      await page.locator('input[name="password"]').fill('test-password-123');
      await page.locator('form button[type="submit"], form .save').first().click();
      await page.locator('.sidebar').waitFor();
    };
    await page.goto(frontendUrl);
    await page.getByLabel('Backend URL').fill(base);
    await signIn();
    const { token } = await (
      await fetch(base + '/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'tester', password: 'test-password-123' }),
      })
    ).json();
    const call = async (p, method = 'GET', body) =>
      (
        await fetch(base + '/api' + p, {
          method,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
          body: body && JSON.stringify(body),
        })
      ).json();
    await run({ page, call, sent, signIn });
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await stop(server);
    await stop(frontend);
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

// A round is skipped while a save is under way. The fake clock can run through several rounds
// during one real save, so keep it going as real time would.
async function syncUntilVisible(page, text) {
  const item = page.locator('.task-list').getByText(text);
  for (let i = 0; i < 20 && !(await item.isVisible()); i++) {
    await page.clock.runFor(31000);
    await page.waitForTimeout(200);
  }
  await item.waitFor();
}

const password = 'private-pass-1';
async function createPrivateList(page) {
  await page.locator('[data-view="server"]').click();
  await page.getByLabel('新しいパスワード（8文字以上）').fill(password);
  await page.getByLabel('もう一度入力').fill(password);
  await page.getByRole('button', { name: 'パスワードを設定' }).click();
  await page.getByRole('button', { name: '保管しました' }).click();
  await page.locator('.new-list[data-new-private-list]').click();
  await page.getByLabel('リスト名', { exact: true }).fill('秘密の計画');
  await page.locator('#list-form button[type="submit"]').click();
  await page.getByRole('heading', { name: '秘密の計画', exact: true }).waitFor();
}
async function unlock(page) {
  await page.locator('[data-view="server"]').click();
  await page.locator('#vault-unlock').getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: 'プライベートリストを表示' }).click();
  await page.locator('.nav').getByText('秘密の計画').click();
}

test(
  'browser: private text never leaves unencrypted, and locking keeps open edits',
  { timeout: 90000 },
  async () => {
    await withApp(async ({ page, sent }) => {
      await createPrivateList(page);

      // A link typed in a private document is not looked up through the server.
      await page.locator('.composer .mode-switch button').last().click();
      await page.locator('#add-form textarea, #add-form input').first().fill('秘密の文書');
      await page.locator('#add-form textarea, #add-form input').first().press('Enter');
      await page.locator('.task-list').getByText('秘密の文書').click();
      await page.locator('#doc-editor').click();
      await page.keyboard.type('https://secret.example/TOP-SECRET-LINK');
      await page.keyboard.press('Enter');
      await page.clock.runFor(2000);
      // Leaving with unsaved text must not send it as it is.
      await page.keyboard.type('TOP-SECRET-BODY');
      await page.reload();
      await page.locator('.sidebar').waitFor();
      assert.deepEqual(
        sent.filter((r) => /TOP-SECRET|\/api\/ogp/.test(r)),
        [],
      );

      // A note still being typed survives the automatic lock.
      await unlock(page);
      await page.locator('.composer .mode-switch button').first().click();
      await page.getByRole('textbox', { name: '新しいタスク' }).fill('準備');
      await page.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
      await page.locator('.task-list').getByText('準備').click();
      await page.locator('#note').fill('TOP-SECRET-NOTE');
      await page.clock.fastForward('05:01');
      await page.locator('#toast').getByText('しばらく操作がなかったので').waitFor();
      await unlock(page);
      await page.locator('.task-list').getByText('準備', { exact: true }).click();
      assert.equal(await page.locator('#note').inputValue(), 'TOP-SECRET-NOTE');

      // Only private lists are offered as destinations.
      assert.deepEqual(await page.locator('#move option').allTextContents(), ['秘密の計画']);

      // The export preview shows decrypted text, so it closes with the lock.
      await page.locator('[data-close]').click();
      await page
        .locator('.nav[data-list-id]', { hasText: '秘密の計画' })
        .first()
        .click({ button: 'right' });
      await page.getByRole('menuitem', { name: '書き出し' }).click();
      await page.locator('#export-dialog[data-private]').waitFor();
      await page.clock.fastForward('05:01');
      await page.locator('.private-caption').waitFor({ state: 'detached' });
      await page.locator('#export-dialog').waitFor({ state: 'detached' });
      assert.deepEqual(
        sent.filter((r) => r.includes('TOP-SECRET')),
        [],
      );
    });
  },
);

test('browser: a delete is kept when signing out right after it', { timeout: 60000 }, async () => {
  await withApp(async ({ page, call }) => {
    await page.getByRole('textbox', { name: '新しいタスク' }).fill('消す項目');
    await page.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
    await page.locator('.task-list').getByText('消す項目').click();
    await page.locator('[data-delete-task]').click();
    await page.locator('[data-view="server"]').click();
    await page.locator('[data-logout]').click();
    await page.getByLabel('Backend URL').waitFor();
    assert.deepEqual(await call('/tasks'), []);
  });
});

test(
  'browser: edits from another device appear without disturbing what is being typed',
  { timeout: 60000 },
  async () => {
    await withApp(async ({ page, call }) => {
      const [list] = await call('/lists');
      const task = await call('/tasks', 'POST', { title: '別の端末から', listId: list.id });
      await syncUntilVisible(page, '別の端末から');

      await page.locator('.task-list').getByText('別の端末から').click();
      await page.locator('#note').fill('入力中のメモ');
      await call('/tasks/' + task.id, 'PATCH', { title: '別の端末で改名' });
      await page.clock.runFor(31000);
      assert.equal(await page.locator('#note').inputValue(), '入力中のメモ');
      await page.locator('[data-close]').click();
      await syncUntilVisible(page, '別の端末で改名');
      const saved = (await call('/tasks')).find((t) => t.id === task.id);
      assert.equal(saved.note, '入力中のメモ');
      assert.equal(saved.title, '別の端末で改名');
    });
  },
);

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
test(
  'browser: an existing list becomes a meal list, recorded in the UI language after a failed estimate',
  { timeout: 60000 },
  async () => {
    await withApp(
      async ({ page, call }) => {
        await page.route('**/api/meals/estimate', (route) =>
          route.fulfill({
            status: 502,
            headers: { 'access-control-allow-origin': '*' },
            json: { error: 'Estimate failed' },
          }),
        );
        const [list] = await call('/lists');
        await page.locator('.sidebar [data-list-options]').first().click();
        await page.getByRole('menuitem', { name: 'Make it a meal list' }).click();
        await page.locator('.composer .mode-switch [data-mode="meal"]').click();
        await page.locator('[data-meal-ai]').waitFor();
        page.on('dialog', (d) => d.accept());
        await page
          .locator('[data-meal-photo]')
          .setInputFiles({ name: 'meal.png', mimeType: 'image/png', buffer: png });
        await page.locator('.task.entry-doc').waitFor();
        await page.locator('#toast').getByText('Estimate failed').waitFor();
        const [doc] = await call('/tasks?include=doc');
        assert.equal(doc.listId, list.id);
        assert.match(doc.title, /^Meal \d+\/\d+ \d+:00$/);
        assert.match(doc.note, /\| Food \| Weight \(g\) \| kcal \|/);
        assert.doesNotMatch(doc.title + doc.note, /[ぁ-んァ-ヶ一-龠]/);
      },
      { locale: 'en-US', env: { OPENROUTER_API_KEY: 'dummy-key' } },
    );
  },
);

test(
  'browser: a document left right after typing is saved, without reverting other edits',
  { timeout: 60000 },
  async () => {
    await withApp(async ({ page, call }) => {
      const [list] = await call('/lists');
      const doc = await call('/tasks', 'POST', { kind: 'doc', title: '議事録', listId: list.id });
      await page.reload();
      await page.locator('.task-list').getByText('議事録').click();
      await page.locator('#doc-editor').click();
      await page.keyboard.type('最後の一文');
      await call('/tasks/' + doc.id, 'PATCH', { title: '別の端末で改名' });
      await page.locator('[data-doc-back]').click();
      await syncUntilVisible(page, '別の端末で改名');
      const [saved] = await call('/tasks?include=doc');
      assert.equal(saved.note, '最後の一文');
      assert.equal(saved.title, '別の端末で改名');
    });
  },
);

test(
  'browser: a background sync that started before unlocking does not hide private lists',
  { timeout: 60000 },
  async () => {
    await withApp(async ({ page, call }) => {
      await createPrivateList(page);
      await page.locator('.private-caption [data-lock-private]').click();
      await page.locator('[data-view="server"]').click();
      await page.locator('#vault-unlock').waitFor();
      // Hold the sync's answer until the private lists are open.
      let release;
      const held = new Promise((resolve) => (release = resolve));
      let caught;
      const started = new Promise((resolve) => (caught = resolve));
      let first = true;
      await page.route('**/api/tasks?include=doc', async (route) => {
        if (first) {
          first = false;
          caught();
          await held;
        }
        await route.continue();
      });
      const [list] = await call('/lists');
      await call('/tasks', 'POST', { title: '別の端末から', listId: list.id });
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await started;
      await page.locator('#vault-unlock').getByLabel('パスワード').fill(password);
      await page.getByRole('button', { name: 'プライベートリストを表示' }).click();
      await page.locator('.nav').getByText('秘密の計画').waitFor();
      const answered = page.waitForResponse((r) => r.url().includes('/api/tasks?include=doc'));
      release();
      await answered;
      await page.waitForTimeout(300);
      await page.locator('.nav').getByText('秘密の計画').click();
      await page.getByRole('heading', { name: '秘密の計画', exact: true }).waitFor();
    });
  },
);

test(
  'browser: a list is exported from its menu as text, CSV or TSV',
  { timeout: 60000 },
  async () => {
    await withApp(async ({ page, call }) => {
      const [list] = await call('/lists');
      const add = (item) => call('/tasks', 'POST', { listId: list.id, ...item });
      await add({ kind: 'task', title: '牛乳' });
      await add({ kind: 'memo', note: '合言葉' });
      await page.reload();
      await page.locator('.task-list').getByText('牛乳').waitFor();
      const open = async () => {
        await page.locator('.sidebar [data-list-options]').first().click();
        await page.getByRole('menuitem', { name: '書き出し' }).click();
      };
      const text = page.locator('[data-export-text]');
      await open();
      assert.equal(await text.inputValue(), '合言葉\n牛乳');
      assert.equal(await page.getByRole('checkbox', { name: 'ドキュメント' }).isDisabled(), true);
      await page.getByRole('checkbox', { name: 'メモ 1', exact: true }).uncheck();
      assert.equal(await text.inputValue(), '牛乳');
      await page.getByRole('radio', { name: 'TSV' }).check();
      await page.getByRole('checkbox', { name: /^種類/ }).check();
      assert.equal(await text.inputValue(), '種類\t内容\nタスク\t牛乳');
      await page.getByRole('button', { name: 'コピー' }).click();
      await page.locator('#toast').getByText('コピーしました').waitFor();
      await page.locator('#export-dialog').waitFor({ state: 'detached' });

      await open();
      await page.getByRole('radio', { name: 'CSV' }).check();
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: 'ファイルに保存' }).click();
      const file = await download;
      assert.equal(file.suggestedFilename(), 'マイタスク.csv');
      assert.equal(await readFile(await file.path(), 'utf8'), '\uFEFF内容\r\n合言葉\r\n牛乳');
    });
  },
);

test(
  'browser: help opened in the settings stays open while the rest of the page loads',
  { timeout: 60000 },
  async () => {
    await withApp(async ({ page }) => {
      await createPrivateList(page);
      await page.locator('.private-caption [data-lock-private]').click();
      await page.reload();
      await page.locator('.sidebar').waitFor();
      let release;
      const held = new Promise((resolve) => (release = resolve));
      await page.route('**/api/auth/passkeys', async (route) => {
        await held;
        await route.continue();
      });
      await page.locator('[data-view="server"]').click();
      await page.getByText('パスワードを忘れたとき').click();
      await page.getByLabel('リカバリーキー').waitFor();
      const answered = page.waitForResponse('**/api/auth/passkeys');
      release();
      await answered;
      await page.getByText('まだパスキーは登録されていません').waitFor();
      assert.equal(await page.getByLabel('リカバリーキー').isVisible(), true);
    });
  },
);
