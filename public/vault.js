// End-to-end encryption for data kept on the backend. The server stores only ciphertext and a
// keyring; keys are derived and used in the client, so the password never leaves the device.
//
//   password ──PBKDF2──▶ wrapping key + auth proof
//   recovery key ──HKDF──▶ wrapping key + auth proof
//   wrapping key ──AES-GCM──▶ data key (random, wraps nothing else; re-wrapped on password change)
//   data key ──AES-GCM, id as associated data──▶ each stored item
//
// The auth proof lets the server tell that a keyring change comes from someone who could open
// it, without learning the password or the data key.
const subtle = globalThis.crypto.subtle;
// Errors carry a key the app translates.
const fail = (key) => {
  throw Object.assign(Error(key), { key });
};
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const iterations = 600000;

export const toBase64 = (bytes) => {
  let text = '';
  for (const byte of new Uint8Array(bytes)) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
export const fromBase64 = (text) =>
  Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
const sha256 = async (bytes) => toBase64(await subtle.digest('SHA-256', bytes));

// Crockford Base32 without the confusable letters, in groups of four for writing down.
const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export function formatRecoveryKey(bytes) {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  const chars = (bits.match(/.{1,5}/g) || []).map((b) => alphabet[parseInt(b.padEnd(5, '0'), 2)]);
  return chars
    .join('')
    .match(/.{1,4}/g)
    .join('-');
}
export function parseRecoveryKey(text) {
  const clean = text
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/[OIL]/g, (c) => (c === 'O' ? '0' : '1'));
  if (!/^[0-9A-HJKMNP-TV-Z]{52}$/.test(clean)) fail('invalidRecoveryKey');
  const bits = [...clean].map((c) => alphabet.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Uint8Array.from(bits.slice(0, 256).match(/.{8}/g), (b) => parseInt(b, 2));
}

// 512 bits: the first half wraps the data key, the second half proves knowledge to the server.
async function fromPassword(password, kdf) {
  const base = await subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = new Uint8Array(
    await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: fromBase64(kdf.salt), iterations: kdf.iterations },
      base,
      512,
    ),
  );
  return split(bits);
}
async function fromRecovery(recoveryBytes, salt) {
  const base = await subtle.importKey('raw', recoveryBytes, 'HKDF', false, ['deriveBits']);
  const bits = new Uint8Array(
    await subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: fromBase64(salt), info: encoder.encode('recovery') },
      base,
      512,
    ),
  );
  return split(bits);
}
async function split(bits) {
  return {
    wrapKey: await subtle.importKey('raw', bits.slice(0, 32), 'AES-GCM', false, [
      'wrapKey',
      'unwrapKey',
    ]),
    auth: toBase64(bits.slice(32)),
  };
}
async function wrap(dataKey, wrapKey) {
  const iv = random(12);
  const data = await subtle.wrapKey('raw', dataKey, wrapKey, { name: 'AES-GCM', iv });
  return { iv: toBase64(iv), data: toBase64(data) };
}
async function unwrap(wrapped, wrapKey, extractable) {
  try {
    return await subtle.unwrapKey(
      'raw',
      fromBase64(wrapped.data),
      wrapKey,
      { name: 'AES-GCM', iv: fromBase64(wrapped.iv) },
      'AES-GCM',
      extractable,
      ['encrypt', 'decrypt'],
    );
  } catch {
    fail('wrongSecret');
  }
}
const newKdf = () => ({ name: 'PBKDF2', hash: 'SHA-256', iterations, salt: toBase64(random(16)) });

// The server keeps keyring as given and the two hashes to check proofs against.
async function sealed(dataKey, password, recoveryBytes) {
  const kdf = newKdf();
  const recoverySalt = toBase64(random(16));
  const fromPass = await fromPassword(password, kdf);
  const fromKey = await fromRecovery(recoveryBytes, recoverySalt);
  return {
    keyring: {
      v: 1,
      kdf,
      password: await wrap(dataKey, fromPass.wrapKey),
      recovery: { salt: recoverySalt, ...(await wrap(dataKey, fromKey.wrapKey)) },
    },
    passwordCheck: await sha256(fromBase64(fromPass.auth)),
    recoveryCheck: await sha256(fromBase64(fromKey.auth)),
  };
}

// First setup: a fresh data key, and a recovery key the person must keep.
export async function createVault(password) {
  const dataKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
    'encrypt',
    'decrypt',
  ]);
  const recoveryBytes = random(32);
  return {
    ...(await sealed(dataKey, password, recoveryBytes)),
    recoveryKey: formatRecoveryKey(recoveryBytes),
    key: dataKey,
  };
}
export async function unlockVault(keyring, password) {
  const { wrapKey, auth } = await fromPassword(password, keyring.kdf);
  return { key: await unwrap(keyring.password, wrapKey, false), auth };
}
export async function unlockWithRecovery(keyring, recoveryKey) {
  const { wrapKey, auth } = await fromRecovery(
    parseRecoveryKey(recoveryKey),
    keyring.recovery.salt,
  );
  return { key: await unwrap(keyring.recovery, wrapKey, false), auth };
}
// A new password keeps the data key, so nothing stored needs encrypting again. Proving the old
// password or the recovery key is required; a new recovery key is issued either way.
export async function changeSecret(keyring, current, newPassword, { recovery = false } = {}) {
  const { wrapKey, auth } = recovery
    ? await fromRecovery(parseRecoveryKey(current), keyring.recovery.salt)
    : await fromPassword(current, keyring.kdf);
  const dataKey = await unwrap(recovery ? keyring.recovery : keyring.password, wrapKey, true);
  const recoveryBytes = random(32);
  return {
    ...(await sealed(dataKey, newPassword, recoveryBytes)),
    recoveryKey: formatRecoveryKey(recoveryBytes),
    auth,
    key: dataKey,
  };
}

// The item's id is bound as associated data, so ciphertext cannot be moved to another item.
export async function encryptItem(key, id, value) {
  const iv = random(12);
  const data = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(id) },
    key,
    encoder.encode(JSON.stringify(value)),
  );
  return toBase64(iv) + '.' + toBase64(data);
}
export async function decryptItem(key, id, sealedText) {
  const [iv, data] = sealedText.split('.');
  const plain = await subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(iv), additionalData: encoder.encode(id) },
    key,
    fromBase64(data),
  );
  return JSON.parse(decoder.decode(plain));
}
