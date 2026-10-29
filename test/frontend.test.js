import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createFrontendServer } from '../src/frontend-server.js';

test('shared frontend serves source files with security headers and rejects private paths', async (t) => {
  const server = createFrontendServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (const name of [
    'index.html',
    'app.js',
    'style.css',
    'task-utils.js',
    'reorder.js',
    'i18n.js',
    'markdown.js',
    'voice.js',
  ]) {
    const response = await fetch(`${origin}/${name}`);
    assert.equal(response.status, 200);
    assert.equal(
      await response.text(),
      await readFile(new URL(`../public/${name}`, import.meta.url), 'utf8'),
    );
    assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  }
  for (const name of [
    '.env',
    'package.json',
    'src/auth.js',
    '..%5cpackage.json',
    '%ZZ',
    'missing.js',
  ]) {
    assert.equal((await fetch(`${origin}/${name}`)).status, 404);
  }
  assert.equal((await fetch(origin, { method: 'POST' })).status, 404);
  // A source checkout has no generated build-info.json, so the server describes the build.
  const build = await (await fetch(`${origin}/build-info.json`)).json();
  assert.match(build.version, /\S/);
  assert.match(build.commit, /^[0-9a-f]{40}$/);
  assert.equal(await (await fetch(origin, { method: 'HEAD' })).text(), '');
});

test('desktop frontend hands the passkey callback to the app and keeps it off the web build', async (t) => {
  const received = [];
  const desktop = createFrontendServer({ onPasskey: (result) => received.push(result) });
  const web = createFrontendServer();
  for (const server of [desktop, web]) {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
  }
  t.after(() => {
    for (const server of [desktop, web]) {
      server.close();
      server.closeAllConnections();
    }
  });
  const callback = '/passkey-callback?passkey_code=abc&passkey_state=xyz&extra=1';
  const response = await fetch(`http://127.0.0.1:${desktop.address().port}${callback}`);
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Best ToDo/);
  assert.deepEqual(received, [
    { passkey_state: 'xyz', passkey_code: 'abc', passkey_result: '', passkey_error: '' },
  ]);
  assert.equal((await fetch(`http://127.0.0.1:${web.address().port}${callback}`)).status, 404);
});
