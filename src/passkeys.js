import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { apiError } from './messages.js';

// Passkeys belong to the backend's own domain: the app pages run on other origins (127.0.0.1,
// todo.local), where a browser refuses to create one. So the backend serves the ceremony page
// itself and hands the app a one-time code, which only the holder of the PKCE verifier can
// exchange for a session, as OAuth does for native apps (RFC 7636 / RFC 8252).

const ceremonyMs = 5 * 60 * 1000;
const codeMs = 2 * 60 * 1000;
const maxPending = 200;
const maxPasskeys = 20;
// EdDSA, ES256 and RS256: what every current platform authenticator and security key offers.
const algorithms = [-8, -7, -257];
// The page sends this scheme back to the Android app; PKCE keeps a hijacked redirect useless.
export const androidRedirect = 'com.besttodo.android://passkey';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
const sha256 = (value) => createHash('sha256').update(value).digest();
const fail = (status, key) => {
  throw apiError(status, key);
};
function bytes(value) {
  if (typeof value !== 'string' || value.length > 20000 || !/^[\w-]*$/.test(value))
    fail(400, 'passkeyFailed');
  return Buffer.from(value, 'base64url');
}
const equal = (a, b) => a.length === b.length && timingSafeEqual(a, b);

// Short-lived single-use values: ceremony challenges, registration tickets and login codes.
function pending() {
  const items = new Map();
  return {
    add(key, value, ttl) {
      const now = Date.now();
      for (const [k, v] of items) if (v.expiresAt <= now) items.delete(k);
      if (items.size >= maxPending) items.delete(items.keys().next().value);
      items.set(key, { ...value, expiresAt: now + ttl });
    },
    take(key) {
      const value = typeof key === 'string' ? items.get(key) : undefined;
      items.delete(key);
      return value && value.expiresAt > Date.now() ? value : null;
    },
    peek(key) {
      const value = typeof key === 'string' ? items.get(key) : undefined;
      return value && value.expiresAt > Date.now() ? value : null;
    },
  };
}

// Authenticator data: rpIdHash(32) flags(1) signCount(4) [aaguid(16) idLength(2) id ...].
export function parseAuthenticatorData(data) {
  if (data.length < 37) fail(400, 'passkeyFailed');
  const flags = data[32];
  const result = {
    rpIdHash: data.subarray(0, 32),
    userPresent: !!(flags & 0x01),
    userVerified: !!(flags & 0x04),
    signCount: data.readUInt32BE(33),
    credentialId: null,
  };
  if (flags & 0x40) {
    if (data.length < 55) fail(400, 'passkeyFailed');
    const length = data.readUInt16BE(53);
    if (data.length < 55 + length) fail(400, 'passkeyFailed');
    result.credentialId = data.subarray(55, 55 + length);
  }
  return result;
}

function checkClientData(raw, type, origin) {
  let client;
  try {
    client = JSON.parse(raw.toString('utf8'));
  } catch {
    fail(400, 'passkeyFailed');
  }
  if (client?.type !== type || client.origin !== origin || client.crossOrigin === true)
    fail(400, 'passkeyFailed');
  return client;
}

function checkAuthenticatorData(data, rpId) {
  const parsed = parseAuthenticatorData(data);
  if (!equal(parsed.rpIdHash, sha256(rpId)) || !parsed.userPresent || !parsed.userVerified)
    fail(400, 'passkeyFailed');
  return parsed;
}

export function verifySignature(algorithm, publicKey, data, signature) {
  const key = createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
  // ES256 signatures arrive DER-encoded, which is node's default for EC keys.
  return verify(algorithm === -8 ? null : 'sha256', data, key, signature);
}

export function createPasskeys(db, { username, userHandle, issueSession }) {
  db.exec(`CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, publicKey TEXT NOT NULL,
algorithm INTEGER NOT NULL, signCount INTEGER NOT NULL DEFAULT 0, rpId TEXT NOT NULL,
name TEXT NOT NULL, createdAt TEXT NOT NULL, lastUsedAt TEXT NOT NULL DEFAULT '')`);
  const challenges = pending();
  const tickets = pending();
  const codes = pending();

  function ticket() {
    const value = b64url(randomBytes(32));
    tickets.add(value, {}, ceremonyMs);
    return { ticket: value, expiresInSeconds: ceremonyMs / 1000 };
  }

  function options({ mode, ticket: registration }, site) {
    const challenge = b64url(randomBytes(32));
    if (mode === 'register') {
      // The ticket stays valid until verify, so a cancelled prompt can be retried.
      if (!tickets.peek(registration)) fail(400, 'passkeyExpired');
      challenges.add(challenge, { mode, ...site, ticket: registration }, ceremonyMs);
      return {
        challenge,
        rp: { id: site.rpId, name: 'Best ToDo' },
        user: { id: userHandle, name: username, displayName: username },
        pubKeyCredParams: algorithms.map((alg) => ({ type: 'public-key', alg })),
        authenticatorSelection: {
          residentKey: 'required',
          requireResidentKey: true,
          userVerification: 'required',
        },
        excludeCredentials: db
          .prepare('SELECT id FROM passkeys WHERE rpId=?')
          .all(site.rpId)
          .map((row) => ({ type: 'public-key', id: row.id })),
        attestation: 'none',
        timeout: ceremonyMs,
      };
    }
    if (mode !== 'login') fail(400, 'passkeyFailed');
    challenges.add(challenge, { mode, ...site }, ceremonyMs);
    // An empty allow list lets the platform offer the passkeys it has for this site.
    return { challenge, rpId: site.rpId, userVerification: 'required', timeout: ceremonyMs };
  }

  function takeChallenge(clientDataJSON, mode, site) {
    let challenge;
    try {
      challenge = JSON.parse(clientDataJSON.toString('utf8'))?.challenge;
    } catch {
      fail(400, 'passkeyFailed');
    }
    const entry = challenges.take(challenge);
    if (!entry) fail(400, 'passkeyExpired');
    if (entry.mode !== mode || entry.origin !== site.origin) fail(400, 'passkeyFailed');
    return entry;
  }

  function register(input, site) {
    const credential = input?.credential;
    const clientDataJSON = bytes(credential?.clientDataJSON);
    const entry = takeChallenge(clientDataJSON, 'register', site);
    if (!tickets.peek(entry.ticket)) fail(400, 'passkeyExpired');
    checkClientData(clientDataJSON, 'webauthn.create', site.origin);
    const data = checkAuthenticatorData(bytes(credential.authenticatorData), site.rpId);
    const id = bytes(credential.id);
    if (!id.length || !data.credentialId || !equal(data.credentialId, id))
      fail(400, 'passkeyFailed');
    const algorithm = credential.publicKeyAlgorithm;
    if (!algorithms.includes(algorithm)) fail(400, 'passkeyUnsupported');
    const publicKey = bytes(credential.publicKey);
    try {
      createPublicKey({ key: publicKey, format: 'der', type: 'spki' });
    } catch {
      fail(400, 'passkeyUnsupported');
    }
    if (db.prepare('SELECT COUNT(*) AS n FROM passkeys').get().n >= maxPasskeys)
      fail(400, 'passkeyLimit');
    // Spent only now, so a failed attempt can be retried from the same page.
    if (!tickets.take(entry.ticket)) fail(400, 'passkeyExpired');
    const name =
      typeof input.name === 'string' && input.name.trim()
        ? input.name.trim().slice(0, 80)
        : 'Passkey';
    try {
      db.prepare(
        'INSERT INTO passkeys (id,publicKey,algorithm,signCount,rpId,name,createdAt) VALUES (?,?,?,?,?,?,?)',
      ).run(
        b64url(id),
        b64url(publicKey),
        algorithm,
        data.signCount,
        site.rpId,
        name,
        new Date().toISOString(),
      );
    } catch {
      fail(409, 'passkeyExists');
    }
    return { registered: true };
  }

  function authenticate(input, site) {
    const credential = input?.credential;
    const codeChallenge = input?.codeChallenge;
    if (typeof codeChallenge !== 'string' || !/^[\w-]{43}$/.test(codeChallenge))
      fail(400, 'passkeyFailed');
    const clientDataJSON = bytes(credential?.clientDataJSON);
    takeChallenge(clientDataJSON, 'login', site);
    checkClientData(clientDataJSON, 'webauthn.get', site.origin);
    const authenticatorData = bytes(credential.authenticatorData);
    const data = checkAuthenticatorData(authenticatorData, site.rpId);
    const stored = db
      .prepare('SELECT * FROM passkeys WHERE id=? AND rpId=?')
      .get(b64url(bytes(credential.id)), site.rpId);
    if (!stored) fail(400, 'passkeyNotFound');
    let valid = false;
    try {
      valid = verifySignature(
        stored.algorithm,
        Buffer.from(stored.publicKey, 'base64url'),
        Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
        bytes(credential.signature),
      );
    } catch {}
    if (!valid) fail(400, 'passkeyFailed');
    // Synced passkeys always report 0; a counter that goes backwards means a cloned key.
    if ((data.signCount || stored.signCount) && data.signCount <= stored.signCount)
      fail(400, 'passkeyFailed');
    db.prepare('UPDATE passkeys SET signCount=?, lastUsedAt=? WHERE id=?').run(
      data.signCount,
      new Date().toISOString(),
      stored.id,
    );
    const code = b64url(randomBytes(32));
    codes.add(code, { codeChallenge }, codeMs);
    return code;
  }

  function exchange({ code, verifier }) {
    const entry = codes.take(code);
    if (!entry || typeof verifier !== 'string' || verifier.length > 200)
      fail(400, 'passkeyExpired');
    if (!equal(Buffer.from(b64url(sha256(verifier))), Buffer.from(entry.codeChallenge)))
      fail(400, 'passkeyExpired');
    return issueSession();
  }

  const list = () =>
    db
      .prepare('SELECT id,name,rpId,createdAt,lastUsedAt FROM passkeys ORDER BY createdAt')
      .all()
      .map((row) => ({ ...row }));
  function remove(id) {
    if (!db.prepare('DELETE FROM passkeys WHERE id=?').run(id).changes)
      fail(404, 'passkeyNotFound');
  }
  return { ticket, options, register, authenticate, exchange, list, remove };
}
