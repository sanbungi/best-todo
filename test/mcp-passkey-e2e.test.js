import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test(
  'browser: MCP passkey login rotates the browser session and reaches consent',
  { timeout: 60000 },
  async (t) => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-mcp-passkey-'));
    const probe = http.createServer();
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const port = probe.address().port;
    await new Promise((resolve) => probe.close(resolve));
    const site = `http://localhost:${port}`;
    const backend = spawn(process.execPath, ['server.js'], {
      cwd: root,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        AUTH_USERNAME: 'tester',
        AUTH_PASSWORD: 'test-password-123',
        SEED_DATA: 'false',
        CORS_ORIGINS: site,
        PASSKEY_ORIGIN: '',
        MCP_ENABLED: 'true',
        MCP_PUBLIC_URL: `${site}/mcp`,
        MCP_CLIENTS_JSON: JSON.stringify([
          {
            client_id: 'passkey-e2e',
            client_name: 'Passkey test',
            // The second URI is on another origin, like claude.ai's callback is in production.
            redirect_uris: [`${site}/callback`, `http://127.0.0.1:${port}/callback`],
            token_endpoint_auth_method: 'none',
          },
        ]),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let browser;
    let stderr = '';
    backend.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    try {
      await new Promise((resolve, reject) => {
        let output = '';
        const timer = setTimeout(() => reject(Error(`backend startup timeout: ${stderr}`)), 10000);
        backend.stdout.on('data', (chunk) => {
          output += chunk;
          if (output.includes(`127.0.0.1:${port}`)) {
            clearTimeout(timer);
            resolve();
          }
        });
        backend.once('exit', (code) => {
          clearTimeout(timer);
          reject(Error(`backend exited ${code}: ${stderr}`));
        });
      });
      const auth = await fetch(`${site}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'tester', password: 'test-password-123' }),
      }).then((r) => r.json());
      const { ticket } = await fetch(`${site}/api/auth/passkeys/ticket`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${auth.token}` },
      }).then((r) => r.json());
      browser = await chromium.launch({ channel: 'chrome', headless: true });
      const page = await browser.newPage({ locale: 'ja-JP' });
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('WebAuthn.enable');
      await cdp.send('WebAuthn.addVirtualAuthenticator', {
        options: {
          protocol: 'ctap2',
          transport: 'internal',
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          automaticPresenceSimulation: true,
        },
      });
      const callback = `${site}/callback`;
      await page.goto(
        `${site}/passkey?mode=register&ticket=${encodeURIComponent(ticket)}&redirect_uri=${encodeURIComponent(callback)}&state=register-state-1234`,
      );
      await page.waitForTimeout(500);
      assert.equal(
        await page.locator('[data-start]').isVisible(),
        true,
        `passkey page hidden: ${await page.locator('.status').textContent()} ${errors.join('; ')}`,
      );
      await page.getByRole('textbox').fill('MCP E2E key');
      await page.locator('[data-start]').click();
      await page.waitForURL(`${site}/callback?**`);
      const clientCallback = `http://127.0.0.1:${port}/callback`;
      await page.goto(
        `${site}/mcp/authorize?${new URLSearchParams({
          response_type: 'code',
          client_id: 'passkey-e2e',
          redirect_uri: clientCallback,
          state: 'browser-passkey-state',
          scope: 'read create update',
          resource: `${site}/mcp`,
          code_challenge: 'A'.repeat(43),
          code_challenge_method: 'S256',
        })}`,
      );
      await page.getByRole('button', { name: 'パスキーでログイン' }).click();
      await page.getByText('許可する範囲').waitFor();
      // A real browser submits the consent form; its Origin must pass the server's checks.
      await page.getByRole('button', { name: '許可する', exact: true }).click();
      await page.waitForURL(`${clientCallback}?**`);
      const approved = new URL(page.url());
      assert.equal(approved.searchParams.get('state'), 'browser-passkey-state');
      assert.ok(approved.searchParams.get('code'), 'consent returns an authorization code');
      assert.deepEqual(errors, []);
    } finally {
      await browser?.close();
      if (backend.exitCode === null) {
        backend.kill();
        await new Promise((resolve) => backend.once('exit', resolve));
      }
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
