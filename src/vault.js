// Storage for end-to-end encrypted data; see public/vault.js for the client side. The server
// never sees a password or key: it keeps the keyring as an opaque record, ciphertext per item,
// and hashes of the auth proofs so only someone who can open the keyring may replace it.
import { createHash, timingSafeEqual } from 'node:crypto';

const itemLimit = 10000;
const itemBytes = 1500000;
const proof = /^[\w-]{20,100}$/;

export function createVault(db, { fail, body, demoMode }) {
  db.exec(`CREATE TABLE IF NOT EXISTS vaultItems (id TEXT PRIMARY KEY, data TEXT NOT NULL,
updatedAt TEXT NOT NULL)`);
  const read = () => {
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get('vault');
    return row ? JSON.parse(row.value) : null;
  };
  const matches = (auth, check) => {
    const hash = createHash('sha256').update(Buffer.from(auth, 'base64url')).digest();
    const expected = Buffer.from(check, 'base64url');
    return hash.length === expected.length && timingSafeEqual(hash, expected);
  };
  function keyring(b) {
    const k = b.keyring;
    const wrapped = (w) =>
      w && typeof w.iv === 'string' && typeof w.data === 'string' && w.data.length < 200;
    if (
      !k ||
      k.v !== 1 ||
      k.kdf?.name !== 'PBKDF2' ||
      !Number.isInteger(k.kdf.iterations) ||
      k.kdf.iterations < 100000 ||
      typeof k.kdf.salt !== 'string' ||
      !wrapped(k.password) ||
      !wrapped(k.recovery) ||
      typeof k.recovery.salt !== 'string' ||
      !proof.test(b.passwordCheck ?? '') ||
      !proof.test(b.recoveryCheck ?? '') ||
      JSON.stringify(k).length > 2000
    )
      fail(400, 'invalidKeyring');
    return k;
  }
  function vaultRequired() {
    if (!read()) fail(404, 'vaultNotSet');
  }

  return async function route(req, p, method, send) {
    if (!p.startsWith('/api/vault')) return false;
    if (p === '/api/vault' && method === 'GET') {
      const vault = read();
      send(200, vault ? { keyring: vault.keyring, version: vault.version } : { keyring: null });
      return true;
    }
    if (p === '/api/vault' && method === 'PUT') {
      if (demoMode) fail(403, 'vaultDemo');
      const b = await body(req);
      const current = read();
      // Setting up needs nothing; replacing needs proof of the old password or recovery key.
      if (current) {
        if (b.version !== current.version) fail(409, 'vaultChanged');
        if (
          typeof b.auth !== 'string' ||
          !proof.test(b.auth) ||
          !(matches(b.auth, current.passwordCheck) || matches(b.auth, current.recoveryCheck))
        )
          fail(403, 'wrongSecret');
      } else if (b.version !== 0) fail(409, 'vaultChanged');
      const next = {
        keyring: keyring(b),
        passwordCheck: b.passwordCheck,
        recoveryCheck: b.recoveryCheck,
        version: (current?.version ?? 0) + 1,
      };
      db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(
        'vault',
        JSON.stringify(next),
      );
      send(200, { keyring: next.keyring, version: next.version });
      return true;
    }
    if (p === '/api/vault/items' && method === 'GET') {
      send(200, db.prepare('SELECT id,data,updatedAt FROM vaultItems ORDER BY rowid').all());
      return true;
    }
    const m = p.match(/^\/api\/vault\/items\/([\w-]{1,100})$/);
    if (m && method === 'PUT') {
      vaultRequired();
      const b = await body(req, itemBytes + 1000);
      if (
        typeof b.data !== 'string' ||
        !/^[\w-]+\.[\w-]+$/.test(b.data) ||
        b.data.length > itemBytes
      )
        fail(400, 'invalidField', { field: 'data' });
      const exists = db.prepare('SELECT id FROM vaultItems WHERE id=?').get(m[1]);
      if (!exists && db.prepare('SELECT COUNT(*) AS n FROM vaultItems').get().n >= itemLimit)
        fail(403, 'vaultFull');
      const updatedAt = new Date().toISOString();
      db.prepare('INSERT OR REPLACE INTO vaultItems (id,data,updatedAt) VALUES (?,?,?)').run(
        m[1],
        b.data,
        updatedAt,
      );
      send(200, { id: m[1], updatedAt });
      return true;
    }
    if (m && method === 'DELETE') {
      db.prepare('DELETE FROM vaultItems WHERE id=?').run(m[1]);
      send(200, { deleted: true });
      return true;
    }
    fail(404, 'apiNotFound');
  };
}
