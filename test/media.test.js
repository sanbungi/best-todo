import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function startServer(dir, env = {}) {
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
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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
    child.on('error', reject);
  });
  const login = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tester', password: 'test-password-123' }),
  });
  const { token } = await login.json();
  const stop = () =>
    new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill();
    });
  return { base, auth: { Authorization: 'Bearer ' + token }, stop };
}

// A 1x1 PNG.
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

test('images upload, are served back only with a session, and survive a restart', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-media-'));
  let server = await startServer(dir);
  try {
    const { base, auth } = server;
    const health = await (await fetch(base + '/api/health')).json();
    assert.deepEqual(health.features, [
      'doc',
      'images',
      'ogp',
      'passkey',
      'vault',
      'revision',
      'meal-list',
    ]);
    const upload = (body, type = 'image/png') =>
      fetch(base + '/api/images', {
        method: 'POST',
        headers: { ...auth, 'Content-Type': type },
        body,
      });
    const r = await upload(png);
    assert.equal(r.status, 201);
    const image = await r.json();
    assert.match(image.url, /^\/api\/images\/[\w-]+$/);
    assert.equal(image.type, 'image/png');
    // The type comes from the bytes: HTML labelled as an image is refused.
    assert.equal((await upload('<script>alert(1)</script>', 'image/png')).status, 415);
    assert.equal((await upload(Buffer.alloc(10000001), 'image/png')).status, 413);
    assert.equal((await fetch(base + image.url)).status, 401);
    const served = await fetch(base + image.url, { headers: auth });
    assert.equal(served.status, 200);
    assert.equal(served.headers.get('content-type'), 'image/png');
    assert.equal(served.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);
    assert.equal((await fetch(base + '/api/images/nope', { headers: auth })).status, 404);
    await server.stop();
    server = await startServer(dir);
    const again = await fetch(server.base + image.url, { headers: server.auth });
    assert.deepEqual(Buffer.from(await again.arrayBuffer()), png);
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test('link previews read OGP tags but never reach private addresses by default', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-ogp-'));
  let hits = 0;
  const site = http.createServer((req, res) => {
    hits++;
    if (req.url === '/moved') {
      res.writeHead(302, { Location: '/page' });
      return res.end();
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(
      '<html><head><meta property="og:title" content="テストページ"><meta property="og:image" content="/cover.png"></head></html>',
    );
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const page = `http://127.0.0.1:${site.address().port}`;
  const ogp = (server, url) =>
    fetch(server.base + '/api/ogp?url=' + encodeURIComponent(url), { headers: server.auth });
  let server = await startServer(dir);
  try {
    const blocked = await (await ogp(server, page + '/page')).json();
    assert.equal(blocked.title, '');
    assert.equal(blocked.siteName, '127.0.0.1');
    assert.equal(hits, 0);
    assert.equal((await ogp(server, 'file:///etc/passwd')).status, 400);
    assert.equal((await ogp(server, 'not a url')).status, 400);
    await server.stop();

    server = await startServer(dir, { OGP_ALLOW_PRIVATE: 'true' });
    const card = await (await ogp(server, page + '/moved')).json();
    assert.equal(card.title, 'テストページ');
    assert.equal(card.url, page + '/page');
    assert.equal(card.image, page + '/cover.png');
    assert.equal(hits, 2);
    // Repeated previews come from the cache.
    await ogp(server, page + '/moved');
    assert.equal(hits, 2);
  } finally {
    await server.stop();
    site.close();
    await rm(dir, { recursive: true, force: true });
  }
});
