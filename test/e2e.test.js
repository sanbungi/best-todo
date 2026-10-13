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
  'browser: tasks, memo and table modes persist, remain searchable and fit mobile',
  { timeout: 60000 },
  async () => {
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
      // A stuck step fails on its own with the locator it waited for, well before the test
      // timeout, which reports nothing about where it stopped.
      page.setDefaultTimeout(10000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(frontendUrl);
      await page.getByLabel('Backend URL').fill(base);
      await page.getByLabel('ユーザー名').fill('tester');
      await page.getByLabel('パスワード').fill('test-password-123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();
      await page.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      assert.equal(
        await page
          .locator('[data-view="today"], [data-view="important"], [data-view="planned"]')
          .count(),
        0,
      );
      await page.locator('[data-list-id="inbox"]').click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'ピン留め', exact: true }).click();
      await page.waitForFunction(
        () => document.querySelector('.list-caption')?.textContent === 'ピン留め',
      );
      await page.locator('[data-list-id="inbox"]').first().click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'アイコンと色を設定' }).click();
      await page.locator('[data-icon="💼"]').click();
      await page.locator('input[name="color"]').fill('#ff8800');
      await page.locator('#list-form button[type="submit"]').click();
      await page.waitForFunction(
        () => document.querySelector('[data-list-id="inbox"] .nav-icon')?.textContent === '💼',
      );
      await page.reload();
      await page.locator('[data-list-id="inbox"]').first().waitFor();
      assert.equal(await page.locator('[data-list-id="inbox"]').count(), 1);
      assert.equal(await page.locator('.list-caption').last().textContent(), 'マイリスト 0');
      assert.equal(
        await page
          .locator('[data-list-id="inbox"] .nav-icon')
          .first()
          .evaluate((el) => el.style.color),
        'rgb(255, 136, 0)',
      );
      await page.locator('[data-list-options="inbox"]').first().click();
      await page.getByRole('menuitem', { name: 'ピン留めを解除' }).click();
      await page.waitForFunction(
        () => document.querySelector('.list-caption')?.textContent === 'マイリスト 1',
      );
      assert.equal(await page.locator('[data-list-id="inbox"]').count(), 1);
      // The icon can be removed again.
      await page.locator('[data-list-options="inbox"]').click();
      await page.getByRole('menuitem', { name: 'アイコンと色を設定' }).click();
      await page.getByRole('button', { name: 'アイコンなし' }).click();
      await page.locator('#list-form button[type="submit"]').click();
      await page.waitForFunction(
        () => document.querySelector('[data-list-id="inbox"] .nav-icon')?.textContent === '',
      );
      await page.locator('[data-list-options="inbox"]').click();
      await page.getByRole('menuitem', { name: 'アイコンと色を設定' }).click();
      await page.locator('[data-icon="💼"]').click();
      await page.locator('#list-form button[type="submit"]').click();
      await page.waitForFunction(
        () => document.querySelector('[data-list-id="inbox"] .nav-icon')?.textContent === '💼',
      );
      await page.locator('[data-new-list]').click();
      await page.getByLabel('リスト名', { exact: true }).fill('自由な名前');
      const todayList = page.getByRole('checkbox', { name: '今日のリストを作る' });
      await todayList.check();
      const dateName = await page.evaluate(() => {
        const d = new Date();
        return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
      });
      assert.equal(await page.locator('#list-name').inputValue(), dateName);
      await todayList.uncheck();
      assert.equal(await page.locator('#list-name').inputValue(), '自由な名前');
      await todayList.check();
      await page.locator('#list-form button[type="submit"]').click();
      await page.getByRole('heading', { name: dateName, exact: true }).waitFor();
      assert.ok((await page.locator('[data-list-id]').first().textContent()).includes(dateName));
      await page.reload();
      await page.locator('[data-list-id]').first().waitFor();
      assert.ok((await page.locator('[data-list-id]').first().textContent()).includes(dateName));
      await page.locator('[data-list-id="inbox"]').click();
      await page.getByRole('textbox', { name: '新しいタスク' }).fill('E2E テストのタスク');
      await page.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
      const task = page.locator('article.task').filter({ hasText: 'E2E テストのタスク' });
      await task.waitFor();
      await task.getByRole('button', { name: 'E2E テストのタスク' }).click();
      // Detail edits save without a button once the field loses focus or the panel closes.
      await page.getByRole('textbox', { name: 'メモ' }).fill('再読み込みしても残る');
      const noteSaved = page.waitForResponse(
        (response) => response.request().method() === 'PATCH' && response.ok(),
      );
      await page.keyboard.press('Escape');
      await noteSaved;
      assert.equal(await page.locator('.detail').count(), 0);
      assert.equal(await page.locator('[data-star], [data-day]').count(), 0);
      await page.reload();
      await page.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      await task.getByRole('button', { name: 'E2E テストのタスク' }).click();
      assert.equal(
        await page.getByRole('textbox', { name: 'メモ' }).inputValue(),
        '再読み込みしても残る',
      );
      await page.getByRole('button', { name: '詳細を閉じる' }).click();
      // IME pre-edit must keep the same focused input until composition is committed.
      const search = page.getByRole('textbox', { name: 'タスクを検索' });
      await search.focus();
      await search.evaluate((input) => {
        window.imeSearchInput = input;
        input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        input.value = 'こんにち';
        input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
      });
      assert.equal(
        await search.evaluate(
          (input) => input === window.imeSearchInput && document.activeElement === input,
        ),
        true,
      );
      assert.equal(await page.getByRole('heading', { name: '検索結果', exact: true }).count(), 0);
      // Some browsers omit isComposing on an input event during composition.
      await search.evaluate((input) => {
        input.value = 'こんにちは';
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      });
      assert.equal(await search.evaluate((input) => input === window.imeSearchInput), true);
      await search.dispatchEvent('compositionend', { data: 'こんにちは' });
      await page.getByRole('heading', { name: '検索結果', exact: true }).waitFor();
      assert.equal(await search.inputValue(), 'こんにちは');
      assert.equal(await search.evaluate((input) => document.activeElement === input), true);
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('再読み込みしても残る');
      await page.getByRole('heading', { name: '検索結果' }).waitFor();
      await page.getByRole('button', { name: 'E2E テストのタスク' }).waitFor();
      await task.getByRole('button', { name: '完了にする' }).click();
      await task.getByRole('button', { name: '未完了に戻す' }).waitFor();
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('');
      const modes = page.getByRole('group', { name: '入力モード' });
      await modes.getByRole('button', { name: 'メモ' }).click();
      await page.getByRole('textbox', { name: '新しいメモ' }).fill('買い物メモ');
      await page.getByRole('textbox', { name: '新しいメモ' }).press('Shift+Enter');
      await page.getByRole('textbox', { name: '新しいメモ' }).pressSequentially('袋を持っていく');
      await modes.getByRole('button', { name: '表' }).click();
      await modes.getByRole('button', { name: 'メモ' }).click();
      assert.equal(
        await page.getByRole('textbox', { name: '新しいメモ' }).inputValue(),
        '買い物メモ\n袋を持っていく',
      );
      assert.equal(await page.locator('#add-form button[type="submit"]').count(), 0);
      await page.getByRole('textbox', { name: '新しいメモ' }).press('Enter');
      const memo = page.locator('article.entry-memo').filter({ hasText: '袋を持っていく' });
      await memo.waitFor();
      assert.equal(await memo.getByRole('button', { name: '完了にする' }).count(), 0);
      await modes.getByRole('button', { name: '表' }).click();
      assert.equal(await page.locator('#add-form .cell-input').count(), 2);
      await page.getByRole('textbox', { name: '新しい行 1列目', exact: true }).fill('バナナ');
      await page.getByRole('textbox', { name: '新しい行 2列目', exact: true }).fill('削除する列');
      await page.getByRole('button', { name: '新しい行に列を追加', exact: true }).click();
      await page.getByRole('textbox', { name: '新しい行 3列目', exact: true }).fill('スーパー');
      await page.getByRole('button', { name: '新しい行 2列目を削除', exact: true }).click();
      assert.equal(
        await page.getByRole('textbox', { name: '新しい行 1列目', exact: true }).inputValue(),
        'バナナ',
      );
      assert.equal(
        await page.getByRole('textbox', { name: '新しい行 2列目', exact: true }).inputValue(),
        'スーパー',
      );
      await page.getByRole('textbox', { name: '新しい行 2列目', exact: true }).press('Alt+Enter');
      await page.getByRole('textbox', { name: '新しい行 3列目', exact: true }).press('Alt+Enter');
      for (const [i, value] of ['バナナ', '200円', 'スーパー', '2本'].entries())
        await page.getByRole('textbox', { name: `新しい行 ${i + 1}列目`, exact: true }).fill(value);
      assert.equal(await page.getByRole('button', { name: '行を追加', exact: true }).count(), 0);
      await page
        .getByRole('textbox', { name: '新しい行 4列目', exact: true })
        .dispatchEvent('keydown', { key: 'Enter', isComposing: true });
      assert.equal(await page.locator('article.entry-table').count(), 0);
      await page.getByRole('textbox', { name: '新しい行 4列目', exact: true }).press('Enter');
      const table = page.locator('article.entry-table').filter({ hasText: 'バナナ' });
      await table.waitFor();
      assert.equal(await table.locator('.table-cell').count(), 4);
      await table.getByRole('button', { name: '表の行を編集' }).click();
      await page.getByRole('textbox', { name: '編集する行 2列目', exact: true }).fill('250円');
      await page.getByRole('button', { name: '編集する行 4列目を削除', exact: true }).click();
      await table.getByText('250円', { exact: true }).waitFor();
      await page.waitForFunction(
        () => document.querySelectorAll('article.entry-table .table-cell').length === 3,
      );
      await page.reload();
      await memo.waitFor();
      await table.getByText('250円', { exact: true }).waitFor();
      assert.equal(await table.locator('.table-cell').count(), 3);
      // New entries start at the top, so the table sits above the memo. Drag the memo before it, then verify the saved order after reload.
      const transfer = await page.evaluateHandle(() => new DataTransfer());
      await table.dispatchEvent('dragstart', { dataTransfer: transfer });
      assert.equal(await table.evaluate((row) => getComputedStyle(row).opacity), '1');
      assert.equal(await memo.evaluate((row) => getComputedStyle(row).filter), 'brightness(0.4)');
      await table.dispatchEvent('dragend');
      assert.equal(await page.locator('.is-reordering').count(), 0);
      assert.equal(await page.locator('.empty-drag-image').count(), 0);
      await transfer.dispose();
      const moved = page.waitForResponse(
        (response) => response.url().includes('/api/tasks/reorder') && response.status() === 200,
      );
      await memo.locator('.task-content').dragTo(table, { targetPosition: { x: 40, y: 5 } });
      await moved;
      await page.reload();
      await table.waitFor();
      const tableId = await table.getAttribute('data-item-id'),
        memoId = await memo.getAttribute('data-item-id');
      const order = await page
        .locator('article[data-item-id]')
        .evaluateAll((rows) => rows.map((row) => row.dataset.itemId));
      assert.ok(order.indexOf(memoId) < order.indexOf(tableId));
      await page.getByRole('combobox', { name: '並び替え', exact: true }).selectOption('title');
      assert.equal(await table.getAttribute('draggable'), 'false');
      await page.getByRole('combobox', { name: '並び替え', exact: true }).selectOption('manual');
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('スーパー');
      await table.waitFor();
      assert.equal(await page.locator('article.task').count(), 1);
      assert.equal(await table.locator('.list-badge').textContent(), '💼 マイタスク');
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('');
      // Deleting waits for the undo window, so undo restores the row without a server call.
      await memo.getByRole('button').first().click();
      await page.getByRole('button', { name: 'メモを削除' }).click();
      await page.getByRole('button', { name: '元に戻す' }).click();
      await memo.waitFor();
      await page.reload();
      await memo.waitFor();
      // Documents are named in the composer and written in a live-preview editor.
      await modes.getByRole('button', { name: 'ドキュメント' }).click();
      await page.getByRole('textbox', { name: '新しいドキュメント' }).fill('議事録');
      await page.getByRole('textbox', { name: '新しいドキュメント' }).press('Enter');
      await page.getByRole('button', { name: '議事録を開く' }).click();
      assert.match(page.url(), /#doc\//);
      // An empty document starts with the cursor in its body.
      const editor = page.getByRole('textbox', { name: '本文', exact: true });
      await page.keyboard.type('# 決定事項');
      await page.keyboard.press('Enter');
      await page.keyboard.type('- [ ] 資料を送る');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await page.keyboard.type('**来週**に続き');
      const lines = () => editor.locator('.ln').evaluateAll((ls) => ls.map((l) => l.textContent));
      assert.deepEqual(await lines(), ['# 決定事項', '- [ ] 資料を送る', '**来週**に続き']);
      await page.keyboard.press('Control+z');
      assert.deepEqual(await lines(), ['# 決定事項', '- [ ] 資料を送る', '']);
      await page.keyboard.press('Control+Shift+z');
      // Only the line with the caret shows its syntax; the others render.
      assert.equal(await editor.locator('.ln.active').textContent(), '**来週**に続き');
      assert.equal(await editor.locator('.md-h1 .md-mark').isVisible(), false);
      await editor.locator('.md-check').click();
      assert.equal(await editor.locator('.ln').nth(1).textContent(), '- [x] 資料を送る');
      await page.locator('[data-doc-status][data-state="saved"]').waitFor();
      await page.reload();
      await editor.locator('strong').waitFor();
      assert.deepEqual(await lines(), ['# 決定事項', '- [x] 資料を送る', '**来週**に続き']);
      assert.equal(await editor.locator('strong').textContent(), '来週');
      assert.equal(
        await page.getByRole('textbox', { name: 'ドキュメント名' }).inputValue(),
        '議事録',
      );
      // Images go in from the image button; a URL alone on a line shows a link card.
      await editor.locator('.ln').nth(2).click();
      await page.keyboard.press('End');
      await page.locator('[data-image-input]').setInputFiles({
        name: 'photo.png',
        mimeType: 'image/png',
        buffer: Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
          'base64',
        ),
      });
      await editor.locator('img.md-img[data-state="ready"]').waitFor();
      await page.keyboard.type('http://127.0.0.1/');
      await page.keyboard.press('Enter');
      await page.keyboard.type('以上');
      // Private addresses are never fetched, so the card shows just the host.
      await editor.locator('.md-card[data-state="bare"]').waitFor();
      // A card's text is decoration; each line's source is what gets saved.
      const sources = () => editor.locator('.ln').evaluateAll((ls) => ls.map((l) => l.dataset.src));
      const withMedia = await sources();
      assert.match(withMedia[3], /^!\[photo\]\(\/api\/images\/[\w-]+\)$/);
      assert.deepEqual(withMedia.slice(4), ['http://127.0.0.1/', '以上']);
      await page.locator('[data-doc-status][data-state="saved"]').waitFor();
      // Clicking an image opens its settings: crop to a ratio, then size it by height.
      // (The 1px test image sits under its resize grip, so press it directly.)
      await editor.locator('.md-figure img').dispatchEvent('mousedown');
      const imageMenu = page.getByRole('toolbar', { name: '画像の設定' });
      await imageMenu.getByRole('button', { name: /^比率/ }).click();
      await imageMenu.getByRole('menuitemradio', { name: '1:1' }).click();
      await imageMenu.getByRole('button', { name: /^基準/ }).click();
      await imageMenu.getByRole('menuitemradio', { name: '高さ優先' }).click();
      await imageMenu.getByRole('spinbutton', { name: '高さ (px)' }).fill('120');
      await imageMenu.getByRole('spinbutton', { name: '高さ (px)' }).press('Enter');
      await imageMenu.getByRole('button', { name: /^比率/ }).click();
      await imageMenu.getByRole('button', { name: '上', exact: true }).click();
      withMedia[3] = withMedia[3].replace('![photo]', '![photo|h120|1:1|top]');
      assert.deepEqual(await sources(), withMedia);
      const box = await editor.locator('.md-img').boundingBox();
      assert.deepEqual([Math.round(box.width), Math.round(box.height)], [120, 120]);
      // Escape closes the open choices first, then the toolbar.
      await page.keyboard.press('Escape');
      assert.equal(await imageMenu.getByRole('menu').count(), 0);
      await page.keyboard.press('Escape');
      assert.equal(await imageMenu.count(), 0);
      await page.locator('[data-doc-status][data-state="saved"]').waitFor();
      await page.reload();
      await editor.locator('img.md-img[data-state="ready"]').waitFor();
      assert.deepEqual(await sources(), withMedia);
      await page.getByRole('button', { name: 'マイタスクに戻る' }).click();
      const doc = page.locator('article.entry-doc').filter({ hasText: '議事録' });
      await doc.getByText('決定事項', { exact: true }).waitFor();
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('来週');
      await doc.waitFor();
      await page.getByRole('textbox', { name: 'タスクを検索' }).fill('');
      // A task's note grows into a document, which then completes like a task.
      await modes.getByRole('button', { name: 'タスク' }).click();
      await page.getByRole('textbox', { name: '新しいタスク' }).fill('旅行の計画');
      await page.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
      await page
        .locator('article.task')
        .filter({ hasText: '旅行の計画' })
        .locator('[data-open]')
        .click();
      await page.locator('#note').fill('1日目は京都');
      await page.getByRole('button', { name: 'ドキュメント化する' }).click();
      await page.waitForURL(/#doc\//);
      assert.deepEqual(await lines(), ['1日目は京都']);
      assert.equal(
        await page.getByRole('textbox', { name: 'ドキュメント名' }).inputValue(),
        '旅行の計画',
      );
      await page.locator('[data-doc-check]').click();
      await page.locator('.doc-page.done').waitFor();
      await page.getByRole('button', { name: 'マイタスクに戻る' }).click();
      const planned = page.locator('article.entry-doc.done').filter({ hasText: '旅行の計画' });
      if (!(await planned.count())) await page.locator('.completed-toggle').click();
      await planned.waitFor();
      // Narrow screens keep mode buttons and column inputs reachable.
      await page.setViewportSize({ width: 390, height: 844 });
      await modes.getByRole('button', { name: '表' }).click();
      assert.equal(await page.getByRole('button', { name: '行を追加', exact: true }).count(), 0);
      await page.getByRole('textbox', { name: '新しい行 1列目', exact: true }).fill('りんご');
      await page.getByRole('textbox', { name: '新しい行 1列目', exact: true }).press('Enter');
      await page.locator('article.entry-table').filter({ hasText: 'りんご' }).waitFor();
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        true,
      );
      assert.equal(
        await page
          .locator(
            '.sidebar .avatar, .sidebar .profile, .sidebar .local-status, .sidebar [data-logout]',
          )
          .count(),
        0,
      );
      await page.locator('[data-mobile]').click();
      await page.locator('[data-view="server"]').click();
      await page.getByRole('heading', { name: 'サーバー管理', exact: true }).waitFor();
      assert.equal(await page.locator('.server-preview .avatar').count(), 1);
      assert.equal(await page.locator('[data-backend-origin]').textContent(), base);
      await page.getByRole('button', { name: 'ログアウト', exact: true }).click();
      await page.getByRole('heading', { name: 'バックエンドにログイン', exact: true }).waitFor();
      assert.deepEqual(errors, []);

      // A link naming a backend this browser has never used warns, and asks before the password
      // goes there; one it has signed in to before does not.
      const linked = await browser.newPage({
        viewport: { width: 1280, height: 800 },
        locale: 'ja-JP',
      });
      linked.setDefaultTimeout(10000);
      linked.on('pageerror', (error) => errors.push(error.message));
      await linked.goto(frontendUrl + '/?backend=' + encodeURIComponent(base));
      await linked.getByRole('alert').filter({ hasText: base }).waitFor();
      await linked.getByLabel('ユーザー名').fill('tester');
      await linked.getByLabel('パスワード').fill('test-password-123');
      const dialogs = [];
      linked.on('dialog', (dialog) => {
        dialogs.push(dialog.message());
        return dialogs.length === 1 ? dialog.dismiss() : dialog.accept();
      });
      await linked.getByRole('button', { name: 'ログイン', exact: true }).click();
      await linked.waitForTimeout(300);
      assert.equal(await linked.locator('.sidebar').count(), 0);
      await linked.getByRole('button', { name: 'ログイン', exact: true }).click();
      await linked.getByRole('heading', { name: 'マイタスク', exact: true }).waitFor();
      assert.equal(dialogs.length, 2);
      assert.match(dialogs[0], new RegExp(base.replace(/\./g, '\\.')));
      await linked.close();
      await page.goto(frontendUrl + '/?backend=' + encodeURIComponent(base));
      await page.getByRole('heading', { name: 'バックエンドにログイン', exact: true }).waitFor();
      assert.equal(await page.locator('.backend-warning').isHidden(), true);
      assert.deepEqual(errors, []);

      // An English browser starts in English; the choice can be changed and is remembered.
      const en = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'en-US' });
      en.setDefaultTimeout(10000);
      en.on('pageerror', (error) => errors.push(error.message));
      await en.goto(frontendUrl);
      await en.getByRole('heading', { name: 'Sign in to your backend', exact: true }).waitFor();
      assert.equal(await en.locator('html').getAttribute('lang'), 'en');
      await en.getByLabel('Backend URL').fill(base);
      await en.getByLabel('Language').selectOption('ja');
      await en.getByRole('button', { name: 'ログイン', exact: true }).waitFor();
      assert.equal(await en.getByLabel('Backend URL').inputValue(), base);
      await en.getByLabel('言語').selectOption('en');
      await en.getByLabel('Username').fill('tester');
      await en.getByLabel('Password').fill('wrong-password');
      await en.getByRole('button', { name: 'Sign in', exact: true }).click();
      await en.locator('#toast', { hasText: 'Incorrect username or password' }).waitFor();
      await en.getByLabel('Password').fill('test-password-123');
      await en.getByRole('button', { name: 'Sign in', exact: true }).click();
      await en.getByRole('textbox', { name: 'New task' }).waitFor();
      await en.locator('[data-view="server"]').click();
      await en.getByRole('heading', { name: 'Server settings', exact: true }).waitFor();
      await en.getByLabel('Language').selectOption('ja');
      await en.getByRole('heading', { name: 'サーバー管理', exact: true }).waitFor();
      await en.reload();
      await en.getByRole('textbox', { name: '新しいタスク' }).waitFor();
      assert.equal(await en.locator('html').getAttribute('lang'), 'ja');
      // A session that ends on the server sends the next request back to the login form.
      const { token } = await en.evaluate(() => JSON.parse(localStorage.getItem('backendLogin')));
      await fetch(base + '/api/auth/logout', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
      });
      await en.getByRole('textbox', { name: '新しいタスク' }).fill('期限切れ後');
      await en.getByRole('textbox', { name: '新しいタスク' }).press('Enter');
      await en.getByRole('heading', { name: 'バックエンドにログイン', exact: true }).waitFor();
      await en.waitForTimeout(300);
      assert.equal(await en.locator('.sidebar').count(), 0);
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
