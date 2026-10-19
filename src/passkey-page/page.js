// Runs on the backend's own origin, the only place a passkey for this backend can be used.
// The app opens this page and gets back a one-time code (login) or a confirmation (register).
const text = {
  ja: {
    loginTitle: 'パスキーでログイン',
    registerTitle: 'パスキーを登録',
    server: '接続先',
    loginLead: '端末の画面ロックや指紋・顔認証、スマートフォン、セキュリティキーで本人確認します。',
    registerLead:
      'この接続先にパスキーを追加します。次回から、パスワードの代わりにパスキーでログインできます。',
    nameLabel: 'パスキーの名前（あとで見分けるため）',
    defaultName: 'パスキー',
    login: 'パスキーでログイン',
    register: 'パスキーを作成',
    working: '本人確認をしています…',
    loggedIn: 'ログインしました。アプリに戻ります…',
    registered: 'パスキーを登録しました。アプリに戻ります…',
    backToApp: 'アプリに戻る',
    cancel: 'キャンセルしてアプリに戻る',
    returnsTo: '完了後の戻り先: {target}',
    androidApp: 'Best ToDo（Android アプリ）',
    desktopApp: 'Best ToDo（デスクトップアプリ）',
    cancelled: 'キャンセルされたか、時間切れになりました。もう一度お試しください。',
    insecure:
      'このアドレスではパスキーを使えません。HTTPS のドメイン名（開発時は http://localhost）で接続してください。',
    unsupported: 'このブラウザはパスキーに対応していません。',
    exists: 'この端末のパスキーはすでに登録されています。',
    badLink: 'リンクが正しくありません。アプリからもう一度開いてください。',
    failed: 'パスキーを確認できませんでした',
  },
  en: {
    loginTitle: 'Sign in with a passkey',
    registerTitle: 'Add a passkey',
    server: 'Server',
    loginLead:
      'Confirm it’s you with your screen lock, fingerprint or face, a phone, or a security key.',
    registerLead:
      'Adds a passkey for this server. From now on you can sign in with it instead of your password.',
    nameLabel: 'Passkey name (to tell them apart later)',
    defaultName: 'Passkey',
    login: 'Sign in with a passkey',
    register: 'Create passkey',
    working: 'Waiting for verification…',
    loggedIn: 'Signed in. Returning to the app…',
    registered: 'Passkey added. Returning to the app…',
    backToApp: 'Return to the app',
    cancel: 'Cancel and return to the app',
    returnsTo: 'Returns to: {target}',
    androidApp: 'Best ToDo (Android app)',
    desktopApp: 'Best ToDo (desktop app)',
    cancelled: 'The request was cancelled or timed out. Please try again.',
    insecure:
      'Passkeys can’t be used at this address. Connect with an HTTPS domain name (or http://localhost while developing).',
    unsupported: 'This browser does not support passkeys.',
    exists: 'A passkey from this device is already registered.',
    badLink: 'This link is not valid. Open it again from the app.',
    failed: 'The passkey could not be verified',
  },
};
const params = new URLSearchParams(location.search);
const lang = (params.get('lang') || navigator.language || '').startsWith('ja') ? 'ja' : 'en';
const t = (key, values = {}) =>
  text[lang][key].replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
const mode = params.get('mode') === 'register' ? 'register' : 'login';
const $ = (selector) => document.querySelector(selector);
const start = $('[data-start]');
const status = $('.status');
const back = $('[data-back]');
document.documentElement.lang = lang;
document.title = `${t(mode + 'Title')} – Best ToDo`;
for (const el of document.querySelectorAll('[data-text]')) {
  const key = el.dataset.text;
  el.textContent = t(
    key === 'title' || key === 'lead' ? mode + key[0].toUpperCase() + key.slice(1) : key,
  );
}
$('[data-site]').textContent = location.host;
start.textContent = t(mode);
const nameField = $('.name');
nameField.hidden = mode !== 'register';
nameField.querySelector('input').value = defaultName();

function defaultName() {
  const platform = navigator.userAgentData?.platform || '';
  const ua = navigator.userAgent;
  const device =
    platform ||
    [
      ['Android', /Android/],
      ['iPhone', /iPhone/],
      ['iPad', /iPad/],
      ['Windows', /Windows/],
      ['macOS', /Mac OS X/],
      ['Linux', /Linux/],
    ].find(([, pattern]) => pattern.test(ua))?.[0] ||
    '';
  return device ? `${t('defaultName')} (${device})` : t('defaultName');
}
function describeTarget(url) {
  if (url.startsWith('com.besttodo.android:')) return t('androidApp');
  try {
    const { host, pathname } = new URL(url);
    return pathname === '/passkey-callback' && host === '127.0.0.1:17880' ? t('desktopApp') : host;
  } catch {
    return url;
  }
}

const decode = (value) =>
  Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const encode = (buffer) =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

async function post(path, data) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept-Language': lang },
    body: JSON.stringify(data),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(Error(result.error || t('failed')), { server: true });
  return result;
}
function show(message, error = false) {
  status.textContent = message;
  status.classList.toggle('error', error);
}
function goBack(url, label) {
  back.href = url;
  back.textContent = label;
  back.hidden = false;
}

const request = {
  mode,
  ticket: params.get('ticket') || undefined,
  redirectUri: params.get('redirect_uri') || '',
  state: params.get('state') || '',
};
let ready;
async function prepare() {
  ready ??= post('/passkey/options', request).then((result) => {
    // The server only answers for return addresses it trusts, so it is safe to show and follow.
    goBack(result.cancelUrl, t('cancel'));
    const target = $('[data-return]');
    target.textContent = t('returnsTo', { target: describeTarget(result.cancelUrl) });
    target.hidden = false;
    return result;
  });
  return ready;
}

async function run() {
  start.disabled = true;
  show(t('working'));
  try {
    if (!window.PublicKeyCredential || !navigator.credentials) throw Error(t('unsupported'));
    const { publicKey } = await prepare();
    // A challenge is single-use, so a retry after a cancelled prompt asks for a fresh one.
    ready = null;
    let credential;
    let payload;
    if (mode === 'register') {
      credential = await navigator.credentials.create({
        publicKey: {
          ...publicKey,
          challenge: decode(publicKey.challenge),
          user: { ...publicKey.user, id: decode(publicKey.user.id) },
          excludeCredentials: publicKey.excludeCredentials.map((c) => ({ ...c, id: decode(c.id) })),
        },
      });
      const key = credential.response.getPublicKey?.();
      if (!key) throw Error(t('unsupported'));
      payload = {
        id: credential.id,
        clientDataJSON: encode(credential.response.clientDataJSON),
        authenticatorData: encode(credential.response.getAuthenticatorData()),
        publicKey: encode(key),
        publicKeyAlgorithm: credential.response.getPublicKeyAlgorithm(),
      };
    } else {
      credential = await navigator.credentials.get({
        publicKey: { ...publicKey, challenge: decode(publicKey.challenge) },
      });
      payload = {
        id: credential.id,
        clientDataJSON: encode(credential.response.clientDataJSON),
        authenticatorData: encode(credential.response.authenticatorData),
        signature: encode(credential.response.signature),
      };
    }
    const { redirect } = await post('/passkey/verify', {
      ...request,
      codeChallenge: params.get('code_challenge') || undefined,
      name: nameField.querySelector('input').value,
      credential: payload,
    });
    show(t(mode === 'register' ? 'registered' : 'loggedIn'));
    start.hidden = true;
    // Browsers may block a scripted jump into an app, so the link stays as a fallback.
    goBack(redirect, t('backToApp'));
    location.href = redirect;
  } catch (error) {
    ready = null;
    const message =
      error.name === 'NotAllowedError' || error.name === 'AbortError'
        ? t('cancelled')
        : error.name === 'SecurityError'
          ? t('insecure')
          : error.name === 'InvalidStateError'
            ? t('exists')
            : error.server || error.message
              ? error.message
              : t('failed');
    show(message, true);
  } finally {
    start.disabled = false;
  }
}

start.onclick = run;
if (!request.redirectUri || !request.state) {
  start.hidden = true;
  show(t('badLink'), true);
} else if (!window.isSecureContext) {
  start.hidden = true;
  show(t('insecure'), true);
} else {
  prepare().catch((error) => {
    start.hidden = true;
    show(error.message, true);
  });
  // Signing in needs nothing typed, so offer the prompt right away.
  if (mode === 'login') run();
}
