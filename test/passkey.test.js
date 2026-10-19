import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const b64url = (value) => Buffer.from(value).toString('base64url');
const sha256 = (value) => createHash('sha256').update(value).digest();

// A software authenticator: enough of WebAuthn to register a key and sign assertions.
function authenticator(rpId, { algorithm = 'ec' } = {}) {
  const { publicKey, privateKey } =
    algorithm === 'ec'
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
      : generateKeyPairSync('ed25519');
  const id = randomBytes(16);
  let counter = 0;
  const authData = (flags, extra = Buffer.alloc(0), rp = rpId) => {
    const count = Buffer.alloc(4);
    count.writeUInt32BE(counter);
    return Buffer.concat([sha256(rp), Buffer.from([flags]), count, extra]);
  };
  return {
    id: b64url(id),
    create(options, origin, overrides = {}) {
      const length = Buffer.alloc(2);
      length.writeUInt16BE(id.length);
      return {
        id: b64url(id),
        clientDataJSON: b64url(
          JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin }),
        ),
        authenticatorData: b64url(
          authData(0x45, Buffer.concat([Buffer.alloc(16), length, id]), overrides.rpId),
        ),
        publicKey: b64url(publicKey.export({ format: 'der', type: 'spki' })),
        publicKeyAlgorithm: algorithm === 'ec' ? -7 : -8,
      };
    },
    get(options, origin, { flags = 0x05, rp = rpId, tamper = false, counterStep = 1 } = {}) {
      counter += counterStep;
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin }),
      );
      const data = authData(flags, undefined, rp);
      const signed = Buffer.concat([data, sha256(clientDataJSON)]);
      const signature = sign(algorithm === 'ec' ? 'sha256' : null, signed, privateKey);
      if (tamper) signature[signature.length - 1] ^= 1;
      return {
        id: b64url(id),
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(data),
        signature: b64url(signature),
      };
    },
  };
}

test('passkeys: register, sign in through a PKCE code, and reject forgeries', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-passkey-'));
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
      CORS_ORIGINS: 'https://frontend.example,http://127.0.0.1:17880',
      PASSKEY_ORIGIN: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(Error('startup timeout')), 10000);
      child.stdout.on('data', (d) => {
        output += d;
        const match = output.match(/http:\/\/127\.0\.0\.1:(\d+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.on('error', reject);
    });
    // Passkeys need a domain name; localhost is the one browsers allow over plain HTTP.
    const site = `http://localhost:${port}`;
    const api = async (p, method = 'GET', data, token, status = 200) => {
      const r = await fetch(site + '/api' + p, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: data ? JSON.stringify(data) : undefined,
      });
      assert.equal(r.status, status, `${method} ${p}`);
      return r.json();
    };
    const ceremony = async (p, data, status = 200, origin = site) => {
      const r = await fetch(site + '/passkey/' + p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(data),
      });
      const result = await r.json();
      assert.equal(r.status, status, `${p}: ${JSON.stringify(result)}`);
      return result;
    };
    const state = b64url(randomBytes(16));
    const back = 'https://frontend.example/';

    assert.ok((await api('/health')).features.includes('passkey'));
    const page = await fetch(site + '/passkey?mode=login');
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await fetch(site + '/passkey/page.js')).status, 200);
    assert.equal((await fetch(site + '/passkey/missing.js')).status, 404);

    const { token } = await api('/auth/login', 'POST', {
      username: 'tester',
      password: 'test-password-123',
    });
    assert.deepEqual(await api('/auth/passkeys', 'GET', undefined, token), []);
    await api('/auth/passkeys/ticket', 'POST', {}, undefined, 401);

    // Register
    const key = authenticator('localhost');
    const register = async (ticket, overrides) => {
      const { publicKey } = await ceremony('options', {
        mode: 'register',
        ticket,
        redirectUri: back,
        state,
      });
      return { publicKey, credential: key.create(publicKey, site, overrides) };
    };
    let { ticket } = await api('/auth/passkeys/ticket', 'POST', {}, token);
    await ceremony('options', { mode: 'register', ticket: 'nope', redirectUri: back, state }, 400);
    // Return addresses outside CORS_ORIGINS (and a missing state) are refused.
    for (const redirectUri of ['https://evil.example/', 'javascript:alert(1)', 'besttodo://x'])
      await ceremony('options', { mode: 'register', ticket, redirectUri, state }, 400);
    await ceremony('options', { mode: 'register', ticket, redirectUri: back, state: '' }, 400);
    // A page on another origin cannot drive the ceremony.
    await ceremony(
      'options',
      { mode: 'register', ticket, redirectUri: back, state },
      403,
      'https://evil.example',
    );
    let attempt = await register(ticket, { rpId: 'evil.example' });
    assert.equal(attempt.publicKey.rp.id, 'localhost');
    assert.equal(attempt.publicKey.user.name, 'tester');
    // Credentials for another site fail; the ticket is still usable for a retry.
    await ceremony(
      'verify',
      { mode: 'register', ticket, redirectUri: back, state, credential: attempt.credential },
      400,
    );
    attempt = await register(ticket);
    const registered = await ceremony('verify', {
      mode: 'register',
      ticket,
      redirectUri: back,
      state,
      name: 'Test key',
      credential: attempt.credential,
    });
    assert.equal(registered.redirect, `${back}?passkey_result=registered&passkey_state=${state}`);
    // The ticket is spent.
    await ceremony('options', { mode: 'register', ticket, redirectUri: back, state }, 400);
    const [stored] = await api('/auth/passkeys', 'GET', undefined, token);
    assert.equal(stored.id, key.id);
    assert.equal(stored.name, 'Test key');
    assert.equal(stored.rpId, 'localhost');
    assert.equal(stored.lastUsedAt, '');

    // Sign in
    const verifier = b64url(randomBytes(32));
    const codeChallenge = b64url(sha256(verifier));
    const login = async (options = {}, status = 200, redirectUri = back) => {
      const { publicKey, cancelUrl } = await ceremony('options', {
        mode: 'login',
        redirectUri,
        state,
      });
      assert.equal(publicKey.rpId, 'localhost');
      assert.equal(publicKey.userVerification, 'required');
      assert.match(cancelUrl, /passkey_error=cancelled/);
      return ceremony(
        'verify',
        {
          mode: 'login',
          redirectUri,
          state,
          codeChallenge,
          credential: key.get(publicKey, options.origin ?? site, options),
        },
        status,
      );
    };
    await login({ tamper: true }, 400);
    await login({ flags: 0x01 }, 400); // no user verification
    await login({ rp: 'evil.example' }, 400);
    await login({ origin: 'https://evil.example' }, 400);
    const { redirect } = await login();
    const returned = new URL(redirect);
    assert.equal(returned.origin + returned.pathname, back);
    assert.equal(returned.searchParams.get('passkey_state'), state);
    const code = returned.searchParams.get('passkey_code');
    await api('/auth/passkey/exchange', 'POST', { code, verifier: 'wrong' }, undefined, 400);
    // A failed exchange burns the code, so a stolen one cannot be retried.
    await api('/auth/passkey/exchange', 'POST', { code, verifier }, undefined, 400);
    const second = new URL((await login()).redirect).searchParams.get('passkey_code');
    const session = await api('/auth/passkey/exchange', 'POST', { code: second, verifier });
    assert.equal(session.username, 'tester');
    assert.deepEqual(await api('/tasks', 'GET', undefined, session.token), []);
    await api('/auth/passkey/exchange', 'POST', { code: second, verifier }, undefined, 400);
    // The Electron loopback page and the Android scheme are valid return addresses.
    for (const target of [
      'http://127.0.0.1:17880/passkey-callback',
      'com.besttodo.android://passkey',
    ])
      assert.ok((await login({}, 200, target)).redirect.startsWith(target + '?passkey_code='));
    // A replayed (non-increasing) signature counter is refused.
    await login({ counterStep: 0 }, 400);
    assert.notEqual((await api('/auth/passkeys', 'GET', undefined, token))[0].lastUsedAt, '');

    // An unknown key cannot sign in, and a deleted one stops working.
    const stranger = authenticator('localhost', { algorithm: 'ed25519' });
    const { publicKey } = await ceremony('options', { mode: 'login', redirectUri: back, state });
    await ceremony(
      'verify',
      {
        mode: 'login',
        redirectUri: back,
        state,
        codeChallenge,
        credential: stranger.get(publicKey, site),
      },
      400,
    );
    await api('/auth/passkeys/' + key.id, 'DELETE', undefined, token);
    await api('/auth/passkeys/' + key.id, 'DELETE', undefined, token, 404);
    await login({}, 400);

    // Ed25519 keys work too.
    ({ ticket } = await api('/auth/passkeys/ticket', 'POST', {}, token));
    const { publicKey: options } = await ceremony('options', {
      mode: 'register',
      ticket,
      redirectUri: back,
      state,
    });
    await ceremony('verify', {
      mode: 'register',
      ticket,
      redirectUri: back,
      state,
      credential: stranger.create(options, site),
    });
    const { publicKey: again } = await ceremony('options', {
      mode: 'login',
      redirectUri: back,
      state,
    });
    await ceremony('verify', {
      mode: 'login',
      redirectUri: back,
      state,
      codeChallenge,
      credential: stranger.get(again, site),
    });
  } finally {
    await new Promise((resolve) => {
      child.once('exit', resolve);
      child.kill();
    });
    await rm(dir, { recursive: true, force: true });
  }
});
