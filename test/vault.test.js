import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createVault,
  unlockVault,
  unlockWithRecovery,
  changeSecret,
  encryptItem,
  decryptItem,
  formatRecoveryKey,
  parseRecoveryKey,
} from '../public/vault.js';
import { createPrivateStore } from '../public/private-store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('recovery keys survive formatting, case and confusable letters', () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const text = formatRecoveryKey(bytes);
  assert.match(text, /^([0-9A-Z]{4}-){12}[0-9A-Z]{4}$/);
  assert.deepEqual(parseRecoveryKey(text), bytes);
  assert.deepEqual(parseRecoveryKey(text.toLowerCase().replaceAll('-', ' ')), bytes);
  assert.throws(() => parseRecoveryKey('ABCD'), { key: 'invalidRecoveryKey' });
});

test('keyring opens with the password or recovery key and survives a password change', async () => {
  const created = await createVault('correct horse');
  const sealed = await encryptItem(created.key, 'item-1', { secret: 'ひみつ' });
  assert.ok(!sealed.includes('ひみつ'));
  const { key } = await unlockVault(created.keyring, 'correct horse');
  assert.deepEqual(await decryptItem(key, 'item-1', sealed), { secret: 'ひみつ' });
  // Ciphertext is bound to its id.
  await assert.rejects(decryptItem(key, 'item-2', sealed));
  await assert.rejects(unlockVault(created.keyring, 'wrong'), { key: 'wrongSecret' });
  const viaRecovery = await unlockWithRecovery(created.keyring, created.recoveryKey);
  assert.deepEqual(await decryptItem(viaRecovery.key, 'item-1', sealed), { secret: 'ひみつ' });

  await assert.rejects(changeSecret(created.keyring, 'wrong', 'new password'), {
    key: 'wrongSecret',
  });
  const changed = await changeSecret(created.keyring, 'correct horse', 'new password');
  assert.notEqual(changed.recoveryKey, created.recoveryKey);
  await assert.rejects(unlockVault(changed.keyring, 'correct horse'), { key: 'wrongSecret' });
  const reopened = await unlockVault(changed.keyring, 'new password');
  assert.deepEqual(await decryptItem(reopened.key, 'item-1', sealed), { secret: 'ひみつ' });
  await assert.rejects(unlockWithRecovery(changed.keyring, created.recoveryKey));
  const reset = await changeSecret(changed.keyring, changed.recoveryKey, 'third', {
    recovery: true,
  });
  assert.deepEqual(
    await decryptItem((await unlockVault(reset.keyring, 'third')).key, 'item-1', sealed),
    { secret: 'ひみつ' },
  );
});

test('server keeps only ciphertext and needs proof to replace the keyring', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-vault-'));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dir,
      AUTH_USERNAME: 'tester',
      AUTH_PASSWORD: 'test-password-123',
      SEED_DATA: 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const base = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(Error('startup timeout')), 10000);
      child.stdout.on('data', (d) => {
        output += d;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
    });
    let token = '';
    let lastStatus = 0;
    const remote = async (p, method = 'GET', body) => {
      const r = await fetch(base + '/api' + p, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: body ? JSON.stringify(body) : undefined,
      });
      lastStatus = r.status;
      return r.json();
    };
    token = (
      await remote('/auth/login', 'POST', { username: 'tester', password: 'test-password-123' })
    ).token;
    assert.deepEqual(await remote('/vault'), { keyring: null });
    await remote('/vault/items/x', 'PUT', { data: 'a.b' });
    assert.equal(lastStatus, 404);

    const created = await createVault('pass-word-1');
    const put = (v, extra = {}) =>
      remote('/vault', 'PUT', {
        keyring: v.keyring,
        passwordCheck: v.passwordCheck,
        recoveryCheck: v.recoveryCheck,
        ...extra,
      });
    assert.equal((await put(created, { version: 0 })).version, 1);
    // A second setup cannot silently replace the first.
    await put(await createVault('other'), { version: 0 });
    assert.equal(lastStatus, 409);

    const store = createPrivateStore(remote);
    await store.unlock(created.key);
    const list = await store.route('/lists', 'POST', { name: '秘密のリスト', private: true });
    const task = await store.route('/tasks', 'POST', { listId: list.id, title: '誰にも言えない' });
    await store.route('/tasks/' + task.id, 'PATCH', { completed: true });
    await assert.rejects(store.route('/tasks/' + task.id, 'PATCH', { listId: 'inbox' }), {
      key: 'privateMove',
    });
    // Public entries cannot be moved into a private list either.
    assert.throws(() => store.route('/tasks/abc', 'PATCH', { listId: list.id }), {
      key: 'privateMove',
    });
    const stored = JSON.stringify(await remote('/vault/items'));
    assert.ok(!stored.includes('秘密') && !stored.includes('誰にも'));
    assert.equal(JSON.stringify(await remote('/tasks')), '[]');
    const merged = store.merge('/lists', 'GET', await remote('/lists'));
    assert.deepEqual(
      merged.map((l) => l.name),
      ['マイタスク', '秘密のリスト'],
    );

    // Change the password: wrong proof is refused, the right one keeps the data readable.
    const changed = await changeSecret(created.keyring, 'pass-word-1', 'pass-word-2');
    await put(changed, { version: 1, auth: 'A'.repeat(43) });
    assert.equal(lastStatus, 403);
    assert.equal((await put(changed, { version: 1, auth: changed.auth })).version, 2);
    const { keyring } = await remote('/vault');
    const reopened = createPrivateStore(remote);
    await reopened.unlock((await unlockVault(keyring, 'pass-word-2')).key);
    const tasks = reopened.merge('/tasks', 'GET', []);
    assert.equal(tasks[0].title, '誰にも言えない');
    assert.equal(tasks[0].completed, true);

    await reopened.route('/lists/' + list.id, 'DELETE');
    assert.deepEqual(await remote('/vault/items'), []);
    reopened.lock();
    assert.equal(reopened.route('/lists/' + list.id, 'DELETE'), undefined);
  } finally {
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    await rm(dir, { recursive: true, force: true });
  }
});
