import { mealPhoto, mealTitle, mealDocument } from './meal-estimate.js';
import { exportCsv, importCsv } from './csv.js';
import { exportList, exportFileName, exportFormats, kindLabels } from './list-export.js';
import { bindReordering } from './reorder.js';
import {
  escapeHtml as esc,
  today,
  tasksForView,
  visibleTasks,
  orderedLists,
  formatDue,
} from './task-utils.js';
import { createVault, unlockVault, unlockWithRecovery, changeSecret } from './vault.js';
import { createPrivateStore } from './private-store.js';
import { t as tr, languages, language, setLanguage, initLanguage, dateLocale } from './i18n.js';
import {
  renderLines,
  linePrefix,
  lineMarker,
  excerpt,
  parseImageAlt,
  imageAlt,
} from './markdown.js';
import { voiceSupport, startVoice } from './voice.js';
const $ = (s) => document.querySelector(s);
// Checked once: on Android it asks the OS for a recognizer through the bridge.
const voiceMode = voiceSupport();
initLanguage();
const sorts = { manual: 'sortManual', created: 'sortCreated', due: 'sortDue', title: 'sortTitle' };
const prefsKey = 'viewPrefs';
const prefs = (() => {
  try {
    return JSON.parse(localStorage.getItem(prefsKey) || '{}');
  } catch {
    return {};
  }
})();
function savePrefs() {
  try {
    localStorage.setItem(prefsKey, JSON.stringify({ sort: state.sort, showDone: state.showDone }));
  } catch {}
}
const state = {
  lists: [],
  tasks: [],
  view: 'inbox',
  query: '',
  selected: null,
  sort: prefs.sort in sorts ? prefs.sort : 'manual',
  showDone: prefs.showDone ?? true,
  menu: false,
  mobile: false,
  mode: 'task',
  mealAi: true,
  drafts: { task: '', memo: '', cells: ['', ''], doc: '' },
  // The running voice session ({ stop }), null when idle.
  voice: null,
  // The open document page (#doc/<id>) and its unsaved edits.
  doc: null,
  docDraft: null,
  docRaw: false,
  // Unsaved detail-panel edits, kept across re-renders until they are saved.
  draft: null,
  saving: false,
  sessionSettings: null,
  loadingSessionSettings: false,
  // Passkeys registered on the server; null until the settings page loads them.
  passkeys: null,
  loadingPasskeys: false,
  // The encrypted keyring for private lists: undefined until fetched, null when never set up.
  vault: undefined,
  loadingVault: false,
  // Version info from the desktop or Android app shell; null in a plain browser.
  appInfo: null,
  checkingUpdates: false,
  updateStatus: null,
  // The server's change marker when the lists were last loaded; see sync().
  revision: null,
  // This client's build ({version, commit}, or null when unknown); undefined while loading.
  clientBuild: undefined,
  checkedServerInfo: false,
};
// Private lists: decrypted only in this tab, and locked again after a while without input.
const privateStore = createPrivateStore(remoteApi);
const privateIdleMinutes = 5;
let privateTimer = null;
function touchPrivate() {
  if (!privateStore.unlocked) return;
  clearTimeout(privateTimer);
  const timer = setTimeout(async () => {
    await flushPrivate();
    // Input during the save starts a new timer.
    if (privateTimer !== timer) return;
    lockPrivate();
    toast(tr('privateAutoLocked'));
  }, privateIdleMinutes * 60000);
  privateTimer = timer;
}
// Saves what is still being edited before the key goes away. Locking never waits long for it.
function flushPrivate() {
  const pending = [];
  if (privateStore.ownsTask(state.draft?.id)) {
    flushDraft();
    pending.push(detailSaves);
  }
  if (privateStore.ownsTask(state.docDraft?.id)) pending.push(saveDoc());
  if (privateStore.ownsTask(pendingDelete?.task.id)) pending.push(commitDelete());
  return Promise.race([Promise.all(pending), new Promise((resolve) => setTimeout(resolve, 5000))]);
}
for (const type of ['pointerdown', 'keydown'])
  addEventListener(type, touchPrivate, { capture: true, passive: true });
function lockPrivate(redraw = true) {
  clearTimeout(privateTimer);
  if (!privateStore.unlocked) return;
  privateStore.lock();
  // Its preview shows the decrypted text.
  $('#export-dialog[data-private]')?.close();
  state.lists = state.lists.filter((l) => !l.private);
  const listIds = new Set(state.lists.map((l) => l.id));
  state.tasks = state.tasks.filter((t) => listIds.has(t.listId));
  const kept = (id) => state.tasks.some((t) => t.id === id);
  if (state.selected && !kept(state.selected)) {
    state.selected = null;
    state.draft = null;
  }
  if (state.doc && !kept(state.doc)) {
    state.doc = null;
    state.docDraft = null;
  }
  if (state.view !== 'server' && !listIds.has(state.view))
    state.view = state.lists[0]?.id || 'server';
  if (redraw) render();
}
async function openPrivate(key) {
  await privateStore.unlock(key);
  touchPrivate();
  await refresh();
}
// Errors from the crypto code carry a key to translate.
const translated = (promise) =>
  promise.catch((error) => {
    throw error.key ? Error(tr(error.key)) : error;
  });
function downloadText(name, text, type = 'text/plain') {
  // Android's WebView cannot save blob: URLs, so the app shell writes the file.
  if (window.AndroidApp?.saveFile) return window.AndroidApp.saveFile(name, type, text);
  const url = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// The recovery key is shown once; the file is offered right away and from the dialog.
function showRecoveryKey(recoveryKey) {
  const save = () =>
    downloadText(
      'best-todo-recovery-key.txt',
      tr('recoveryFile', {
        key: recoveryKey,
        backend: backendOrigin(),
        date: new Date().toLocaleString(dateLocale()),
      }),
    );
  save();
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'recovery-dialog';
    d.innerHTML = `<form method="dialog" class="stack-form"><h2>${tr('recoveryKeyTitle')}</h2><p>${tr('recoveryKeyDescription')}</p><code class="recovery-key">${esc(recoveryKey)}</code><div class="field-actions"><button type="button" class="btn" data-save-recovery>${tr('downloadRecoveryKey')}</button><button class="save" type="submit">${tr('recoveryKeySaved')}</button></div></form>`;
    document.body.append(d);
    d.querySelector('[data-save-recovery]').onclick = save;
    d.onclose = () => {
      d.remove();
      resolve();
    };
    d.showModal();
  });
}
// Only the keyring and proofs go to the server, never the recovery key or the data key.
async function vaultPut({ keyring, passwordCheck, recoveryCheck, auth }) {
  state.vault = await api('/vault', 'PUT', {
    keyring,
    passwordCheck,
    recoveryCheck,
    auth,
    version: state.vault?.version ?? 0,
  });
}
const authStorageKey = 'backendLogin';
function savedLogin() {
  try {
    const saved = JSON.parse(localStorage.getItem(authStorageKey) || '{}');
    if (
      saved.backend &&
      saved.token &&
      (!saved.expiresAt || Date.parse(saved.expiresAt) > Date.now())
    )
      return saved;
    localStorage.removeItem(authStorageKey);
  } catch {
    localStorage.removeItem(authStorageKey);
  }
  return {
    backend: sessionStorage.getItem('backend') || '',
    token: sessionStorage.getItem('token') || '',
  };
}
const initialLogin = savedLogin();
// A shared link like ?backend=https://api.example.com pre-fills the login form.
const linkBackend = new URLSearchParams(location.search).get('backend') || '';
let backend = initialLogin.backend || linkBackend;
const originOf = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
};
// Anyone can share a link naming their own server, so until this browser has signed in there
// the login form warns, and asks before sending any password but a demo's published one.
const unfamiliarLink = (origin) =>
  !!origin &&
  origin === originOf(linkBackend) &&
  !savedBackends().some((item) => item.origin === origin);
let token = initialLogin.token || '';
// Public demo backends (DEMO_MODE) publish their credentials and next reset time.
let demo = null;
let demoChecked = false;
let demoTimer = 0;
async function fetchDemo(origin) {
  try {
    const r = await fetch(new URL('/api/demo', origin), { credentials: 'omit', redirect: 'error' });
    return r.ok ? await r.json() : null;
  } catch {
    return null;
  }
}
// /api/health reports the server's build and features. Servers older than documents report
// neither, and the doc tab stays hidden for them.
let serverInfo = null;
async function fetchServerInfo(origin) {
  try {
    const r = await fetch(new URL('/api/health', origin), {
      credentials: 'omit',
      redirect: 'error',
    });
    return r.ok ? await r.json() : {};
  } catch {
    return {};
  }
}
const serverSupports = (feature) => !!serverInfo?.features?.includes(feature);
const currentList = () => state.lists.find((l) => l.id === state.view);
const modeAvailable = (mode) =>
  mode === 'meal'
    ? !!currentList()?.meal && serverSupports('images') && serverSupports('doc')
    : mode !== 'doc' || serverSupports('doc');
// Written at packaging time (src/write-build-info.js); a source checkout gets it from git.
const clientBuild = fetch('build-info.json', { cache: 'no-store' })
  .then((r) => (r.ok ? r.json() : null))
  .catch(() => null);
// The server hides documents from clients that do not ask for them, since older ones crash on them.
const tasksPath = '/tasks?include=doc';
function scheduleDemoReset() {
  clearTimeout(demoTimer);
  if (!demo) return;
  // Reload just after the server reseeds so visitors never edit wiped items.
  const wait = Math.max(Date.parse(demo.nextResetAt) - Date.now(), 0) + 3000;
  demoTimer = setTimeout(
    () =>
      run(async () => {
        if (!token) return;
        demo = await fetchDemo(backend);
        closeDetail(false);
        await refresh();
        scheduleDemoReset();
        toast(tr('demoDataReset'));
      }),
    Math.min(wait, 2 ** 31 - 1),
  );
}
function saveLogin(expiresAt) {
  localStorage.setItem(authStorageKey, JSON.stringify({ backend, token, expiresAt }));
  sessionStorage.setItem('backend', backend);
  sessionStorage.setItem('token', token);
}
function clearLogin() {
  localStorage.removeItem(authStorageKey);
  sessionStorage.removeItem('token');
}
const serverProfileKey = (origin = backend) => 'serverProfile:' + origin;
function backendOrigin() {
  try {
    return new URL(backend).origin;
  } catch {
    return backend;
  }
}
function defaultServerName(origin = backend) {
  try {
    return new URL(origin).hostname.replace(/^www\./, '') || tr('defaultWorkspace');
  } catch {
    return tr('defaultWorkspace');
  }
}
function defaultServerLogo(origin = backend) {
  const name = defaultServerName(origin);
  const parts = name.split(/[^a-zA-Z0-9一-龠ぁ-んァ-ヶ]+/).filter(Boolean);
  const logo = (
    parts.length > 1 ? parts.map((p) => p[0]).join('') : name.slice(0, 2)
  ).toUpperCase();
  return logo.slice(0, 2) || 'ME';
}
function serverProfile(origin = backend) {
  try {
    return {
      name: defaultServerName(origin),
      logo: defaultServerLogo(origin),
      ...JSON.parse(
        localStorage.getItem(serverProfileKey(origin)) ||
          sessionStorage.getItem(serverProfileKey(origin)) ||
          '{}',
      ),
    };
  } catch {
    return { name: defaultServerName(origin), logo: defaultServerLogo(origin) };
  }
}
// Backends signed in to from this device, newest first, so switching needs no typing.
// passkey marks the ones this device has used a passkey with, which get a one-tap button.
const savedBackendsKey = 'savedBackends';
function savedBackends() {
  try {
    const list = JSON.parse(localStorage.getItem(savedBackendsKey) || '[]');
    return Array.isArray(list) ? list.filter((item) => typeof item?.origin === 'string') : [];
  } catch {
    return [];
  }
}
function rememberBackend(origin, changes = {}) {
  const list = savedBackends();
  const previous = list.find((item) => item.origin === origin);
  const next = [
    { ...previous, origin, ...changes, lastUsedAt: new Date().toISOString() },
    ...list.filter((item) => item.origin !== origin),
  ].slice(0, 10);
  try {
    localStorage.setItem(savedBackendsKey, JSON.stringify(next));
  } catch {}
}
function forgetBackend(origin) {
  try {
    localStorage.setItem(
      savedBackendsKey,
      JSON.stringify(savedBackends().filter((item) => item.origin !== origin)),
    );
  } catch {}
}
function savedBackendList() {
  const list = savedBackends();
  if (!list.length) return '';
  return `<section class="saved-backends" aria-labelledby="saved-backends-title"><h2 id="saved-backends-title">${tr('savedBackends')}</h2><ul>${list
    .map((item) => {
      const profile = serverProfile(item.origin);
      return `<li><button type="button" class="saved-backend" data-saved-backend="${esc(item.origin)}"><span class="avatar">${esc(profile.logo)}</span><span><strong>${esc(profile.name)}</strong><small>${esc(item.origin)}</small></span></button>${item.passkey && passkeysAvailable() ? `<button type="button" class="icon-button" data-saved-passkey="${esc(item.origin)}" title="${esc(tr('passkeyLoginTo', { name: profile.name }))}" aria-label="${esc(tr('passkeyLoginTo', { name: profile.name }))}">🔑</button>` : ''}<button type="button" class="icon-button" data-forget-backend="${esc(item.origin)}" title="${tr('forgetBackend')}" aria-label="${esc(tr('forgetBackendNamed', { name: profile.name }))}">×</button></li>`;
    })
    .join('')}</ul></section>`;
}
// Passkeys belong to the backend's domain, so the backend's own page runs the ceremony and
// sends back a one-time code that only this app can redeem, like OAuth with PKCE. The desktop
// app and Android open that page in the system browser, where passkey managers live.
const passkeyPendingKey = 'passkeyPending';
const passkeyPendingMs = 10 * 60 * 1000;
const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const randomCode = (size) => base64url(crypto.getRandomValues(new Uint8Array(size)));
const passkeysAvailable = () => !!globalThis.crypto?.subtle;
function passkeyReturnUrl() {
  if (window.bestTodoDesktop) return location.origin + '/passkey-callback';
  if (window.AndroidApp?.openPasskey) return 'com.besttodo.android://passkey';
  return location.origin + location.pathname;
}
async function startPasskey(origin, mode, ticket) {
  const verifier = randomCode(32);
  const returnState = randomCode(16);
  const challenge = base64url(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  );
  localStorage.setItem(
    passkeyPendingKey,
    JSON.stringify({ backend: origin, mode, verifier, state: returnState, createdAt: Date.now() }),
  );
  const url = new URL('/passkey', origin);
  url.search = new URLSearchParams({
    mode,
    redirect_uri: passkeyReturnUrl(),
    state: returnState,
    lang: language(),
    ...(mode === 'login' ? { code_challenge: challenge } : { ticket }),
  });
  if (window.AndroidApp?.openPasskey) window.AndroidApp.openPasskey(url.href);
  // The desktop window hands http(s) pages to the system browser.
  else if (window.bestTodoDesktop) window.open(url.href);
  else location.assign(url.href);
  if (window.AndroidApp?.openPasskey || window.bestTodoDesktop) toast(tr('passkeyContinue'));
}
// What the passkey page sent back: a login code, a registration notice, or a cancellation.
async function finishPasskey(result) {
  let pending = null;
  try {
    pending = JSON.parse(localStorage.getItem(passkeyPendingKey) || 'null');
  } catch {}
  if (!pending || pending.state !== result.passkey_state) return;
  localStorage.removeItem(passkeyPendingKey);
  if (Date.now() - pending.createdAt > passkeyPendingMs) throw Error(tr('passkeyExpired'));
  if (result.passkey_error) return toast(tr('passkeyCancelled'));
  if (pending.mode === 'register') {
    if (result.passkey_result !== 'registered') return;
    rememberBackend(pending.backend, { passkey: true });
    state.passkeys = null;
    if (token && backend === pending.backend) {
      state.view = 'server';
      // On the web the page has just reloaded, and refresh() renders once the data is in.
      if ($('.sidebar')) render();
    }
    return toast(tr('passkeyAdded'));
  }
  if (!result.passkey_code) return;
  backend = pending.backend;
  token = '';
  const session = await api('/auth/passkey/exchange', 'POST', {
    code: result.passkey_code,
    verifier: pending.verifier,
  });
  token = session.token;
  saveLogin(session.expiresAt);
  rememberBackend(backend, { passkey: true });
  state.doc = docHash();
  await refresh();
}
const passkeyParams = ['passkey_state', 'passkey_code', 'passkey_result', 'passkey_error'];
// The web app gets the result as query parameters on its own URL; drop them from history.
function takePasskeyReturn() {
  const params = new URLSearchParams(location.search);
  if (!params.has('passkey_state')) return null;
  const result = Object.fromEntries(passkeyParams.map((key) => [key, params.get(key) || '']));
  for (const key of passkeyParams) params.delete(key);
  const query = params.toString();
  history.replaceState(null, '', location.pathname + (query ? '?' + query : '') + location.hash);
  return result;
}
function languagePicker(id) {
  return `<label class="language-picker" for="${id}"><span>${tr('language')}</span><select id="${id}" class="control" data-language>${Object.entries(
    languages,
  )
    .map(
      ([value, name]) =>
        `<option value="${value}" ${value === language() ? 'selected' : ''}>${name}</option>`,
    )
    .join('')}</select></label>`;
}
// Finishes what still needs the session: open edits and a delete waiting for its undo.
async function leaveServer() {
  closeDetail();
  await Promise.all([detailSaves, saveDoc(), commitDelete()]);
}
function showLogin() {
  commitDelete();
  token = '';
  clearLogin();
  state.lists = [];
  state.tasks = [];
  state.selected = null;
  state.draft = null;
  state.view = 'inbox';
  state.query = '';
  state.drafts = { task: '', memo: '', cells: ['', ''], doc: '' };
  state.doc = null;
  state.docDraft = null;
  // Its photo and list belong to the server being left.
  state.mealDraft = null;
  state.revision = null;
  serverInfo = null;
  clearMediaCache();
  state.sessionSettings = null;
  state.passkeys = null;
  lockPrivate(false);
  state.vault = undefined;
  demo = null;
  demoChecked = false;
  clearTimeout(demoTimer);
  $('#app').innerHTML =
    `<form id="login-form" class="login-form stack-form">${languagePicker('login-language')}<h1>${tr('loginTitle')}</h1>${savedBackendList()}<label>${tr('backendUrl')}<input class="control" name="backend" type="url" inputmode="url" placeholder="https://api.example.com" value="${esc(backend)}" required autocomplete="url"></label><p class="backend-warning" role="alert" hidden></p><label>${tr('username')}<input class="control" name="username" autocomplete="username" required></label><label>${tr('password')}<input class="control" name="password" type="password" autocomplete="current-password" required></label><button class="save" type="submit">${tr('login')}</button>${passkeysAvailable() ? `<div class="login-divider"><span>${tr('or')}</span></div><button type="button" class="btn passkey-login" data-passkey-login>🔑 ${tr('passkeyLogin')}</button>` : ''}<p class="field-hint">${tr('loginHint')}</p><p class="demo-hint" hidden></p></form>`;
  // The demo password filled in for the current server, which is safe to send anywhere.
  let demoPassword = null;
  const fillDemo = async () => {
    const form = $('#login-form');
    let origin;
    try {
      origin = new URL(form.backend.value).origin;
    } catch {
      return;
    }
    const info = await fetchDemo(origin);
    if (!info || form !== $('#login-form') || new URL(form.backend.value).origin !== origin) return;
    form.username.value ||= info.username;
    form.password.value ||= info.password;
    demoPassword = { origin, password: info.password };
    const hint = form.querySelector('.demo-hint');
    hint.textContent = tr('demoHint', info);
    hint.hidden = false;
  };
  const warnLinked = () => {
    const form = $('#login-form');
    const origin = originOf(form.backend.value);
    const warning = form.querySelector('.backend-warning');
    warning.hidden = !unfamiliarLink(origin);
    warning.textContent = warning.hidden ? '' : tr('linkedBackendWarning', { host: origin });
  };
  $('#login-form').backend.onchange = fillDemo;
  $('#login-form').backend.oninput = warnLinked;
  warnLinked();
  $('#login-form [data-language]').onchange = (event) => {
    // Re-render in the new language without losing what was typed.
    const { backend: url, username, password } = $('#login-form').elements;
    const typed = [url.value, username.value, password.value];
    setLanguage(event.target.value);
    showLogin();
    const fields = $('#login-form').elements;
    [fields.backend.value, fields.username.value, fields.password.value] = typed;
    fields.backend.oninput();
    $('#login-language').focus();
  };
  if (backend) fillDemo();
  const passkeyLogin = (origin) =>
    run(async () => {
      const info = await fetchServerInfo(origin);
      if (!info.features?.includes('passkey')) throw Error(tr('passkeyUnsupportedServer'));
      backend = origin;
      await startPasskey(origin, 'login');
    });
  const form = $('#login-form');
  form.querySelectorAll('[data-saved-backend]').forEach(
    (button) =>
      (button.onclick = () => {
        form.backend.value = button.dataset.savedBackend;
        form.backend.oninput();
        fillDemo();
        form.username.focus();
      }),
  );
  form
    .querySelectorAll('[data-saved-passkey]')
    .forEach((button) => (button.onclick = () => passkeyLogin(button.dataset.savedPasskey)));
  form.querySelectorAll('[data-forget-backend]').forEach(
    (button) =>
      (button.onclick = () => {
        const origin = button.dataset.forgetBackend;
        if (!confirm(tr('confirmForgetBackend', { name: serverProfile(origin).name }))) return;
        forgetBackend(origin);
        const typed = form.backend.value;
        showLogin();
        $('#login-form').backend.value = typed;
        $('#login-form').backend.oninput();
      }),
  );
  if ($('[data-passkey-login]'))
    $('[data-passkey-login]').onclick = () => {
      if (!form.backend.reportValidity()) return;
      let origin;
      try {
        origin = backendFromInput(form.backend.value);
      } catch (error) {
        return toast(error.message);
      }
      passkeyLogin(origin);
    };
  form.onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      const values = new FormData(form);
      const origin = backendFromInput(values.get('backend'));
      const isDemoPassword =
        demoPassword?.origin === origin && demoPassword.password === values.get('password');
      if (
        unfamiliarLink(origin) &&
        !isDemoPassword &&
        !confirm(tr('confirmLinkedBackend', { host: origin }))
      )
        return;
      backend = origin;
      const result = await api('/auth/login', 'POST', {
        username: values.get('username'),
        password: values.get('password'),
      });
      token = result.token;
      saveLogin(result.expiresAt);
      rememberBackend(backend);
      form.reset();
      // A shared #doc/<id> link opens that document once signed in.
      state.doc = docHash();
      await refresh();
    });
  };
}
// The login form takes a bare origin, and an HTTPS page may only talk to an HTTPS backend.
function backendFromInput(value) {
  const url = new URL(value);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw Error(tr('originRequired'));
  if (
    location.protocol === 'https:' &&
    url.protocol !== 'https:' &&
    !window.AndroidDev?.allowInsecureBackend()
  )
    throw Error(tr('httpsRequired'));
  return url.origin;
}
// Private lists are answered by the encrypted store; everything else goes to the backend.
// Writes in flight and finished, so a background sync can tell that its answer is out of date.
let writing = 0;
let writes = 0;
async function api(path, method = 'GET', data) {
  if (method === 'GET') return request(path, method, data);
  writing++;
  try {
    return await request(path, method, data);
  } finally {
    writing--;
    writes++;
  }
}
async function request(path, method, data) {
  try {
    if (path === '/images' && [state.doc, state.selected].some(privateStore.ownsTask))
      throw Object.assign(Error(), { key: 'privateImage' });
    // An address being typed is not saved yet, so the store cannot recognize it.
    if (path.startsWith('/ogp') && privateStore.ownsTask(state.doc))
      throw Object.assign(Error(), { key: 'privateLink' });
    const local = privateStore.route(path, method, data);
    if (local) return await local;
    return privateStore.merge(path, method, await remoteApi(path, method, data));
  } catch (error) {
    throw error.key ? Error(tr(error.key)) : error;
  }
}
let leaving = false;
addEventListener('pageshow', () => (leaving = false));
async function remoteApi(path, method = 'GET', data) {
  const r = await fetch(backend + '/api' + path, {
    method,
    credentials: 'omit',
    redirect: 'error',
    headers: {
      'Accept-Language': language(),
      ...(data ? { 'Content-Type': data instanceof Blob ? data.type : 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: data instanceof Blob ? data : data ? JSON.stringify(data) : undefined,
    // Lets the last saves finish after the page is gone.
    keepalive: leaving,
  });
  // A proxy in front of the backend may answer with a non-JSON page.
  const result = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && token) showLogin();
    throw Error(result.error || `HTTP ${r.status}`);
  }
  return result;
}
function toast(message, action) {
  const box = $('#toast');
  box.textContent = message;
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = action.label;
    button.onclick = () => {
      box.classList.remove('visible');
      action.run();
    };
    box.append(button);
  }
  box.classList.add('visible');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => box.classList.remove('visible'), action ? 5000 : 3500);
}
async function run(fn) {
  try {
    await fn();
  } catch (e) {
    toast(e.message);
  }
}
async function refresh() {
  if (!demoChecked) {
    demoChecked = true;
    demo = await fetchDemo(backend);
    scheduleDemoReset();
  }
  serverInfo ??= await fetchServerInfo(backend);
  // Read first: a change made while the lists load is then picked up by the next sync.
  state.revision = await fetchRevision();
  [state.lists, state.tasks] = await Promise.all([api('/lists'), api(tasksPath)]);
  if (!modeAvailable(state.mode)) state.mode = 'task';
  state.tasks = withoutPendingDelete(state.tasks);
  if (state.view !== 'server' && !state.lists.some((l) => l.id === state.view))
    state.view = state.lists[0]?.id || 'server';
  render();
}
const fetchRevision = async () =>
  serverSupports('revision') ? (await api('/revision')).revision : null;
// Shows edits made on other devices. It never redraws under someone's hands: while something is
// open or being typed it waits for a later round.
let lastInput = 0;
for (const type of ['input', 'keydown', 'pointerdown'])
  addEventListener(type, () => (lastInput = Date.now()), { capture: true, passive: true });
function syncBlocked() {
  const active = document.activeElement;
  const typing =
    active?.matches('input, textarea, select, [contenteditable="true"]') &&
    // Everything in these survives a redraw.
    !active.closest('#add-form, .search, .toolbar-sort');
  return (
    !token ||
    !$('.sidebar') ||
    document.visibilityState === 'hidden' ||
    writing > 0 ||
    state.saving ||
    state.mealBusy ||
    state.menu ||
    !!state.voice ||
    !!imageMenu ||
    composing ||
    !!docChanges() ||
    !!$('#step-form input')?.value ||
    !!document.querySelector('dialog[open], .list-context-menu, .is-reordering') ||
    (typing && (active.closest('.doc-main') || Date.now() - lastInput < 60000))
  );
}
let syncing = false;
let lastFullSync = Date.now();
async function sync() {
  if (syncing || syncBlocked()) return;
  // Servers without /revision are asked for everything, so less often.
  if (!serverSupports('revision') && Date.now() - lastFullSync < 5 * 60000) return;
  syncing = true;
  const started = { backend, token, writes, unlocked: privateStore.unlocked };
  const current = () =>
    started.backend === backend &&
    started.token === token &&
    started.writes === writes &&
    // Unlocking meanwhile adds private lists that this answer may lack.
    started.unlocked === privateStore.unlocked &&
    !syncBlocked();
  try {
    const revision = await fetchRevision();
    if (revision && revision === state.revision) return;
    if (privateStore.unlocked && !(await privateStore.reload(current))) return;
    const [lists, tasks] = await Promise.all([api('/lists'), api(tasksPath)]);
    if (!current()) return;
    state.revision = revision;
    lastFullSync = Date.now();
    applySync(lists, withoutPendingDelete(tasks));
  } catch {
    // Offline or restarting: the next round tries again.
  } finally {
    syncing = false;
  }
}
function applySync(lists, tasks) {
  const byId = (items) => JSON.stringify([...items].sort((a, b) => (a.id < b.id ? -1 : 1)));
  if (byId(lists) === byId(state.lists) && byId(tasks) === byId(state.tasks)) return;
  const before = new Map(state.tasks.map((t) => [t.id, t]));
  const after = new Map(tasks.map((t) => [t.id, t]));
  // An open item takes the new text, except in fields edited here and not saved yet.
  rebaseDraft(state.draft, before.get(state.draft?.id), after.get(state.draft?.id));
  if (state.selected && !after.has(state.selected)) closeDetail(false);
  // syncBlocked() has already ruled out unsaved document edits.
  state.docDraft = null;
  state.lists = lists;
  state.tasks = tasks;
  if (state.view !== 'server' && !lists.some((l) => l.id === state.view))
    state.view = lists[0]?.id || 'server';
  // The settings page has forms with nothing from the lists; it catches up on the next visit.
  if (state.view !== 'server') render();
}
// Text being edited follows a newer saved version, except in fields changed here.
function rebaseDraft(draft, before, after) {
  if (!before || !after || draft?.id !== after.id) return;
  for (const field of ['title', 'note', 'cells'])
    if (field in draft && sameValue(draft[field], before[field]))
      draft[field] = structuredClone(after[field]);
}
async function patch(id, data) {
  const task = await api('/tasks/' + id, 'PATCH', data);
  // The answer may also hold another device's edits, which the drafts must not undo.
  const before = state.tasks.find((t) => t.id === id);
  rebaseDraft(state.draft, before, task);
  rebaseDraft(state.docDraft, before, task);
  state.tasks = state.tasks.map((t) => (t.id === id ? task : t));
  render();
}
function filter(view) {
  return tasksForView(state.tasks, view);
}
// Deletion waits for the undo window to pass, so the item can come back untouched.
let pendingDelete = null;
const withoutPendingDelete = (tasks) => tasks.filter((t) => t.id !== pendingDelete?.task.id);
function commitDelete() {
  if (!pendingDelete) return;
  const { task, timer } = pendingDelete;
  clearTimeout(timer);
  pendingDelete = null;
  return run(() => api('/tasks/' + task.id, 'DELETE'));
}
function deleteTask(task) {
  commitDelete();
  state.tasks = state.tasks.filter((t) => t.id !== task.id);
  if (state.selected === task.id) closeDetail(false);
  render();
  pendingDelete = { task, timer: setTimeout(commitDelete, 5000) };
  toast(tr('entryDeleted', { kind: kindName(task.kind) }), {
    label: tr('undo'),
    run: () => {
      if (pendingDelete?.task !== task) return;
      clearTimeout(pendingDelete.timer);
      pendingDelete = null;
      state.tasks.push(task);
      render();
    },
  });
}
function draftFor(t) {
  if (state.draft?.id !== t.id)
    state.draft = { id: t.id, title: t.title, note: t.note, cells: [...t.cells] };
  return state.draft;
}
const draftFields = (t) =>
  t.kind === 'table' ? ['cells', 'note'] : t.kind === 'memo' ? ['note'] : ['title', 'note'];
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Detail edits save on blur. Saves run one at a time so a later edit always wins.
let detailSaves = Promise.resolve();
function saveDraft(field) {
  const draft = state.draft;
  if (!draft) return detailSaves;
  detailSaves = detailSaves.then(() =>
    run(async () => {
      const t = state.tasks.find((x) => x.id === draft.id);
      // Read now: an earlier save in the queue may have brought in a newer version.
      const value = field === 'cells' ? [...draft.cells] : draft[field];
      if (!t || sameValue(t[field], value)) return;
      if (
        field === 'title'
          ? !value.trim()
          : field === 'cells'
            ? !value.some((c) => c.trim())
            : t.kind === 'memo' && !value.trim()
      )
        throw Error(tr('contentRequired'));
      await patch(t.id, { [field]: value });
      // patch() no longer sees this draft once the details are closed.
      const saved = state.tasks.find((x) => x.id === t.id);
      rebaseDraft(draft, t, saved);
    }),
  );
  return detailSaves;
}
// Private edits cannot count on a save while the page closes, as encrypting takes a moment, so
// they are also saved during a pause in typing.
let draftTimer = 0;
function autosaveDraft(field) {
  clearTimeout(draftTimer);
  const draft = state.draft;
  if (!privateStore.ownsTask(draft?.id)) return;
  draftTimer = setTimeout(() => {
    // An emptied field is left alone until the user leaves it.
    if (state.draft === draft && [draft[field]].flat().some((v) => v.trim())) saveDraft(field);
  }, 700);
}
function flushDraft() {
  const t = state.tasks.find((x) => x.id === state.draft?.id);
  if (t) draftFields(t).forEach(saveDraft);
}
function closeDetail(flush = true) {
  if (flush) flushDraft();
  state.selected = null;
  state.draft = null;
}
function openDetail(id) {
  if (state.selected !== id) closeDetail();
  state.selected = id;
}
// Goes through api() so private entries are encrypted here too, never sent as they are.
addEventListener('pagehide', () => {
  if (!token) return;
  leaving = true;
  const send = (path, method, data) => api(path, method, data).catch(() => {});
  if (pendingDelete) send('/tasks/' + pendingDelete.task.id, 'DELETE');
  pendingDelete = null;
  const docChangeSet = docChanges();
  if (docChangeSet) send('/tasks/' + state.docDraft.id, 'PATCH', docChangeSet);
  const t = state.tasks.find((x) => x.id === state.draft?.id);
  if (!t) return;
  const changes = Object.fromEntries(
    draftFields(t)
      .filter((f) => !sameValue(t[f], state.draft[f]))
      .map((f) => [f, state.draft[f]]),
  );
  if (Object.keys(changes).length) send('/tasks/' + t.id, 'PATCH', changes);
});
function nav(list) {
  const { id, name, icon } = list;
  const n = filter(id).filter((t) => !t.completed).length;
  return `<div class="list-nav"><button class="nav ${state.view === id && !state.query ? 'active' : ''}" data-view="${id}" data-list-id="${id}" aria-haspopup="menu"><span class="nav-icon">${esc(icon)}</span><span>${esc(name)}</span>${n ? `<small>${n}</small>` : ''}</button><button class="list-options" data-list-options="${id}" aria-label="${esc(tr('listOptions', { name }))}" aria-haspopup="menu">•••</button></div>`;
}
const modes = {
  meal: { name: 'kindMeal', icon: '🍽' },
  task: { name: 'kindTask', icon: '✓' },
  memo: { name: 'kindMemo', icon: '≡' },
  table: { name: 'kindTable', icon: '▤' },
  doc: { name: 'kindDoc', icon: '¶' },
};
// A list may have no icon (an empty string).
const listLabel = (list) => [list.icon, list.name].filter(Boolean).join(' ');
const kindName = (kind) => tr(modes[kind || 'task'].name);
const mealAiAvailable = () => serverSupports('meal-ai');
function meta(t) {
  const list = state.query && state.lists.find((l) => l.id === t.listId);
  const parts = [
    list ? `<span class="list-badge">${esc(listLabel(list))}</span>` : '',
    t.dueDate
      ? `<span class="${t.dueDate < today() && !t.completed ? 'overdue' : ''}" title="${esc(t.dueDate)}">${esc(tr('dueBy', { date: formatDue(t.dueDate) }))}</span>`
      : '',
    t.steps.length
      ? `<span>${tr('stepProgress', { done: t.steps.filter((s) => s.completed).length, total: t.steps.length })}</span>`
      : '',
  ].filter(Boolean);
  return parts.length ? `<small class="meta">${parts.join('')}</small>` : '';
}
const checkButton = (t, attr) =>
  `<button class="check ${t.completed ? 'checked' : ''}" ${attr} aria-label="${t.completed ? tr('markIncomplete') : tr('markComplete')}">${t.completed ? '✓' : ''}</button>`;
function row(t) {
  const kind = t.kind || 'task';
  const content =
    kind === 'table'
      ? `<span class="table-cells">${t.cells.map((cell, i) => `<span class="table-cell"><span>${esc(cell) || '—'}</span></span>`).join('')}</span>`
      : kind === 'memo'
        ? `<span class="memo-body">${esc(t.note)}</span>`
        : kind === 'doc'
          ? `<span><span class="doc-mark" aria-hidden="true">¶</span>${esc(t.title)}</span>${excerpt(t.note) ? `<span class="inline-note">${esc(excerpt(t.note))}</span>` : ''}`
          : `<span>${esc(t.title)}</span>${t.note ? `<span class="inline-note">${esc(t.note)}</span>` : ''}`;
  return `<article data-item-id="${t.id}" data-completed="${t.completed}" class="task entry-${kind} ${t.completed ? 'done' : ''} ${state.selected === t.id ? 'selected' : ''}">${kind === 'task' || kind === 'doc' ? checkButton(t, `data-check="${t.id}"`) : `<span class="entry-symbol" aria-label="${kindName(kind)}">${modes[kind].icon}</span>`}<button class="task-content" data-open="${t.id}" ${kind === 'table' ? `aria-label="${tr('editTableRow')}"` : kind === 'doc' ? `aria-label="${esc(tr('openDoc', { name: t.title }))}"` : ''}>${content}${meta(t)}</button></article>`;
}

function cellInputs(cells, target, labeled = false) {
  const row = tr(target === 'new' ? 'newRow' : 'editRow');
  return (
    cells
      .map((value, i) => {
        const id = `${target}-cell-${i}`;
        const n = i + 1;
        const remove = `<button type="button" class="icon-button remove-column" data-remove-column="${i}" aria-label="${tr('removeColumnLabel', { row, n })}" title="${tr('removeColumn')}" ${cells.length === 1 ? 'disabled' : ''}>×</button>`;
        const input = `<input class="${labeled ? 'control' : ''}" id="${id}" name="cell-${i}" data-cell-index="${i}" aria-label="${tr('columnLabel', { row, n })}" placeholder="${tr('columnN', { n })}" maxlength="500" autocomplete="off" enterkeyhint="done" value="${esc(value)}">`;
        return labeled
          ? `<div class="cell-input"><div class="cell-heading"><label for="${id}">${tr('columnN', { n })}</label>${remove}</div>${input}</div>`
          : `<div class="cell-input">${input}${remove}</div>`;
      })
      .join('') +
    `<button type="button" class="add-column" data-add-column aria-label="${tr('addColumnTo', { row })}" title="${tr('addColumn')}" ${cells.length >= 20 ? 'disabled' : ''}>${labeled ? tr('addColumn') : '＋'}</button>`
  );
}
function composer() {
  if (!modeAvailable(state.mode)) state.mode = 'task';
  const mode = state.mode;
  const field =
    mode === 'task'
      ? `<input id="new-task" name="title" placeholder="${tr('addTask')}" autocomplete="off" maxlength="500" required aria-label="${tr('newTask')}" enterkeyhint="done" value="${esc(state.drafts.task)}">`
      : mode === 'meal'
        ? `<label class="meal-ai"><input type="checkbox" data-meal-ai ${state.mealAi && mealAiAvailable() ? 'checked' : ''} ${mealAiAvailable() ? '' : 'disabled'}> ${tr('mealAi')}${mealAiAvailable() ? '' : ` <small>${tr('mealAiOff')}</small>`}</label><button type="button" data-meal-photo-button>${tr('mealRecord')}</button><input type="file" accept="image/jpeg,image/png,image/webp" hidden data-meal-photo>${state.mealDraft ? `<button type="button" data-meal-draft>${tr('mealDraft')}</button>` : ''}`
        : mode === 'memo'
          ? `<textarea id="new-memo" name="note" placeholder="${tr('addMemo')}" maxlength="10000" required aria-label="${tr('newMemo')}" rows="1">${esc(state.drafts.memo)}</textarea>`
          : mode === 'doc'
            ? `<input id="new-doc" name="title" placeholder="${tr('addDoc')}" autocomplete="off" maxlength="500" required aria-label="${tr('newDoc')}" enterkeyhint="done" value="${esc(state.drafts.doc)}">`
            : `<div class="cell-inputs">${cellInputs(state.drafts.cells, 'new')}</div>`;
  const available = Object.entries(modes).filter(([key]) => modeAvailable(key));
  // The mic appends spoken words to the draft; only single-field modes get one.
  const voice =
    (mode === 'task' || mode === 'memo' || mode === 'doc') && voiceMode
      ? `<button type="button" class="voice-button" data-voice aria-pressed="${!!state.voice}" aria-label="${tr('voiceInput')}" title="${tr('voiceInput')}">🎤</button>`
      : '';
  return `<footer class="composer mode-${mode}"><div class="mode-switch modes-${available.length}" role="group" aria-label="${tr('inputMode')}">${available
    .map(
      ([key, m]) =>
        `<button type="button" data-mode="${key}" class="mode-${key}" aria-pressed="${mode === key}"><span aria-hidden="true">${m.icon}</span>${tr(m.name)}</button>`,
    )
    .join(
      '<span class="mode-divider" aria-hidden="true"></span>',
    )}</div><form id="add-form" class="add-${mode}" aria-busy="${state.saving}">${field}${voice}</form></footer>`;
}
function tableEditor(cells) {
  return `<form id="cells-form" class="stack-form"><div id="edit-cells" class="edit-cells">${cellInputs(cells, 'edit', true)}</div></form>`;
}
const stepsEditor = (t) =>
  `<div class="steps"><p class="field-label">${tr('steps')}</p>${t.steps.map((s) => `<div class="step"><input type="checkbox" aria-label="${esc(s.title)}" data-step="${esc(s.id)}" ${s.completed ? 'checked' : ''}><span class="${s.completed ? 'strike' : ''}">${esc(s.title)}</span><button type="button" class="icon-button" data-remove-step="${esc(s.id)}" aria-label="${tr('removeStep')}">×</button></div>`).join('')}<form id="step-form" class="inline-add"><input class="control" name="step" placeholder="${tr('addStep')}" maxlength="500" required aria-label="${tr('newStep')}" autocomplete="off" enterkeyhint="done"><button class="save" type="submit">${tr('add')}</button></form></div>`;
function bindSteps(t) {
  $('#step-form').onsubmit = (e) => {
    e.preventDefault();
    const title = new FormData(e.target).get('step').trim();
    if (title)
      run(() =>
        patch(t.id, {
          steps: [...t.steps, { id: crypto.randomUUID(), title, completed: false }],
        }),
      );
  };
  document.querySelectorAll('[data-step]').forEach(
    (b) =>
      (b.onchange = () =>
        run(() =>
          patch(t.id, {
            steps: t.steps.map((s) =>
              s.id === b.dataset.step ? { ...s, completed: b.checked } : s,
            ),
          }),
        )),
  );
  document
    .querySelectorAll('[data-remove-step]')
    .forEach(
      (b) =>
        (b.onclick = () =>
          run(() => patch(t.id, { steps: t.steps.filter((s) => s.id !== b.dataset.removeStep) }))),
    );
}
// Items cannot move between private and regular lists, so only the possible ones are offered.
const moveTargets = (t) => {
  const isPrivate = !!state.lists.find((l) => l.id === t.listId)?.private;
  return state.lists.filter((l) => !!l.private === isPrivate);
};
// A select keeps the refused choice when the save fails, so draw the saved one again.
const moveTo = async (id, listId) => {
  try {
    await patch(id, { listId });
  } catch (error) {
    render();
    throw error;
  }
};
function detail(t) {
  const kind = t.kind || 'task';
  const draft = draftFor(t);
  const titleField =
    kind === 'task'
      ? `<form id="title-form" class="stack-form"><label for="title">${tr('taskName')}</label><input id="title" class="control" name="title" maxlength="500" required autocomplete="off" enterkeyhint="done" value="${esc(draft.title)}"></form>`
      : '';
  const steps = kind === 'task' ? stepsEditor(t) : '';
  // A task's note can grow into a document; the note becomes its Markdown body.
  const docify =
    kind === 'task' && serverSupports('doc')
      ? `<button type="button" class="btn docify" data-docify><span aria-hidden="true">¶</span>${tr('docify')}</button>`
      : '';
  return `<aside class="detail entry-${kind}"><div class="detail-top"><span>${tr('entryDetails', { kind: kindName(kind) })}</span><button type="button" class="icon-button" data-close aria-label="${tr('closeDetails')}">✕</button></div>${kind === 'table' ? tableEditor(draft.cells) : titleField}${steps}<label class="field">${tr('dueDate')}<input class="control" type="date" id="due" value="${esc(t.dueDate)}"></label><label class="field">${tr('list')}<select class="control" id="move">${moveTargets(
    t,
  )
    .map(
      (l) =>
        `<option value="${l.id}" ${l.id === t.listId ? 'selected' : ''}>${esc(l.name)}</option>`,
    )
    .join(
      '',
    )}</select></label><form id="note-form" class="stack-form"><label for="note">${tr('note')}</label><textarea id="note" class="control" name="note" placeholder="${tr('notePlaceholder')}" maxlength="10000" ${kind === 'memo' ? 'required' : ''}>${esc(draft.note)}</textarea>${docify}</form><div class="detail-bottom"><small>${tr('createdAt', { date: new Date(t.createdAt).toLocaleDateString(dateLocale()) })}</small><button type="button" class="btn btn-danger" data-delete-task>${tr('deleteEntry', { kind: kindName(kind) })}</button></div></aside>`;
}
// Documents open as their own page (#doc/<id>) so the browser and Android back buttons return
// to the list. The body is a live-preview editor (see markdown.js) that never re-renders the page.
const docHash = () => {
  const m = location.hash.match(/^#doc\/(.+)$/);
  try {
    return m ? decodeURIComponent(m[1]) : null;
  } catch {
    return null;
  }
};
state.doc = docHash();
function docDraftFor(t) {
  if (state.docDraft?.id !== t.id)
    state.docDraft = { id: t.id, title: t.title, note: t.note, status: 'saved', sel: null };
  return state.docDraft;
}
// Fields that differ from the saved document, or null when there is nothing to save.
function docChanges(d = state.docDraft) {
  const t = d && state.tasks.find((x) => x.id === d.id);
  if (!t) return null;
  const changes = {};
  if (d.note !== t.note) changes.note = d.note;
  if (d.title.trim() && d.title.trim() !== t.title) changes.title = d.title.trim();
  return Object.keys(changes).length ? changes : null;
}
const docStatusText = { saved: 'docSaved', saving: 'docSaving', unsaved: 'docUnsaved' };
function setDocStatus(d, status) {
  d.status = status;
  if (state.docDraft !== d) return;
  const el = $('[data-doc-status]');
  if (el) {
    el.textContent = tr(docStatusText[status]);
    el.dataset.state = status;
  }
}
const pick = (from, keys) => Object.fromEntries(Object.keys(keys).map((k) => [k, from[k]]));
let docSaves = Promise.resolve();
let docTimer = 0;
function scheduleDocSave() {
  const d = state.docDraft;
  if (!d) return;
  setDocStatus(d, 'unsaved');
  clearTimeout(docTimer);
  docTimer = setTimeout(saveDoc, 700);
}
// Saves run one at a time, and never re-render: the editor keeps its own DOM while typing.
function saveDoc() {
  clearTimeout(docTimer);
  const d = state.docDraft;
  if (!d) return docSaves;
  docSaves = docSaves.then(() =>
    run(async () => {
      // The page may be closed by now, but its text still has to be saved.
      const changes = token && docChanges(d);
      if (!changes) return setDocStatus(d, 'saved');
      setDocStatus(d, 'saving');
      try {
        const saved = await api('/tasks/' + d.id, 'PATCH', changes);
        // The editor is not redrawn here. Fields that were not sent keep the text it shows, so
        // another device's edit is not undone by the next save; sync() brings it in.
        state.tasks = state.tasks.map((x) =>
          x.id === d.id ? { ...saved, title: x.title, note: x.note, ...pick(saved, changes) } : x,
        );
      } finally {
        setDocStatus(d, docChanges(d) ? 'unsaved' : 'saved');
      }
    }),
  );
  return docSaves;
}
addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.docDraft) saveDoc();
});
// From popstate the URL already names the next page, so it must not be touched.
function leaveDoc(clearHash = true) {
  if (!state.doc) return;
  if (state.docDraft) saveDoc();
  state.doc = null;
  state.docDraft = null;
  liveEditor = null;
  if (clearHash && docHash()) history.replaceState(null, '', location.pathname + location.search);
}
function openDoc(id) {
  closeDetail();
  state.doc = id;
  state.docDraft = null;
  state.mobile = false;
  history.pushState({ doc: id }, '', '#doc/' + encodeURIComponent(id));
  render();
  if ($('.doc-scroll')) $('.doc-scroll').scrollTop = 0;
  // A new, empty document starts with the cursor in its body.
  if (!state.tasks.find((x) => x.id === id)?.note) liveEditor?.focus();
}
function docBack() {
  if (history.state?.doc && history.state.doc === state.doc) return history.back();
  leaveDoc();
  render();
}
addEventListener('popstate', () => {
  const id = docHash();
  if (id === state.doc) return;
  leaveDoc(false);
  state.doc = id;
  if (token) render();
});
function docPage(t) {
  const d = docDraftFor(t);
  const list = state.lists.find((l) => l.id === t.listId);
  const body = state.docRaw
    ? `<textarea id="doc-raw" class="doc-raw" aria-label="${tr('docSource')}" spellcheck="false"></textarea>`
    : `<div id="doc-editor" class="doc-editor" contenteditable="true" role="textbox" aria-multiline="true" aria-label="${tr('docBody')}" data-placeholder="${tr('docPlaceholder')}" spellcheck="false"></div>`;
  return `<main class="doc-main entry-doc"><header class="doc-bar"><div class="heading"><button class="mobile-toggle" data-mobile aria-label="${tr('showLists')}">☰</button><button type="button" class="doc-back" data-doc-back aria-label="${esc(tr('docBack', { name: list?.name ?? '' }))}"><span aria-hidden="true">‹</span><span class="doc-back-name">${esc(state.query ? tr('searchResults') : (list?.name ?? ''))}</span></button></div><div class="toolbar"><span class="doc-status" data-doc-status data-state="${d.status}" role="status">${tr(docStatusText[d.status])}</span>${serverSupports('images') ? `<button type="button" class="btn doc-image" data-doc-image title="${tr('insertImage')}" aria-label="${tr('insertImage')}"><span aria-hidden="true">🖼</span><span class="doc-image-label">${tr('image')}</span></button><input type="file" accept="image/*" multiple hidden data-image-input>` : ''}<button type="button" class="btn doc-mode" data-doc-raw aria-pressed="${state.docRaw}" title="${tr('docMarkdownMode')}">${tr('docMarkdown')}</button><button type="button" class="icon-button doc-delete" data-doc-delete aria-label="${tr('deleteEntry', { kind: kindName('doc') })}" title="${tr('deleteEntry', { kind: kindName('doc') })}">🗑</button></div></header><div class="doc-scroll"><article class="doc-page ${t.completed ? 'done' : ''}"><div class="doc-heading">${checkButton(t, 'data-doc-check')}<textarea id="doc-title" class="doc-title" rows="1" maxlength="500" placeholder="${tr('docUntitled')}" aria-label="${tr('docTitle')}"></textarea></div><div class="doc-props"><label>${tr('dueDate')}<input class="control" type="date" id="doc-due" value="${esc(t.dueDate)}"></label><label>${tr('list')}<select id="doc-list" class="control">${moveTargets(
    t,
  )
    .map(
      (l) =>
        `<option value="${l.id}" ${l.id === t.listId ? 'selected' : ''}>${esc(listLabel(l))}</option>`,
    )
    .join(
      '',
    )}</select></label><small>${tr('createdAt', { date: new Date(t.createdAt).toLocaleDateString(dateLocale()) })}</small></div><details class="doc-steps" ${t.steps.length ? 'open' : ''}><summary>${tr('steps')}${t.steps.length ? ` <small>${tr('stepProgress', { done: t.steps.filter((s) => s.completed).length, total: t.steps.length })}</small>` : ''}</summary>${stepsEditor(t)}</details>${body}</article></div></main>`;
}
const autosize = (el) => {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
};
// Uploaded images need the session token, so they are fetched here and shown as blob: URLs.
const imageUrls = new Map();
const cards = new Map();
function clearMediaCache() {
  for (const url of imageUrls.values()) url.then(URL.revokeObjectURL, () => {});
  imageUrls.clear();
  cards.clear();
}
function imageUrl(src) {
  if (!src.startsWith('/api/')) return Promise.resolve(src);
  if (!imageUrls.has(src))
    imageUrls.set(
      src,
      fetch(backend + src, {
        credentials: 'omit',
        redirect: 'error',
        headers: { Authorization: 'Bearer ' + token },
      })
        .then((r) => {
          if (!r.ok) throw Error(r.status);
          return r.blob();
        })
        .then((blob) => URL.createObjectURL(blob))
        .catch((error) => {
          imageUrls.delete(src);
          throw error;
        }),
    );
  return imageUrls.get(src);
}
function cardInfo(url) {
  if (!cards.has(url))
    cards.set(
      url,
      api('/ogp?url=' + encodeURIComponent(url)).catch(() => {
        cards.delete(url);
        return null;
      }),
    );
  return cards.get(url);
}
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
};
// Card markup uses spans only: the editor treats a <div> inside a line as a new line.
function cardHtml(url, info) {
  const site = esc(info?.siteName || hostOf(url));
  if (!info) return `<span class="card-body"><span class="card-site">${site}</span></span>`;
  return `<span class="card-body"><span class="card-title">${esc(info.title || url)}</span>${info.description ? `<span class="card-desc">${esc(info.description)}</span>` : ''}<span class="card-site">${site}</span></span>${info.image ? `<img class="card-image" alt="" referrerpolicy="no-referrer" loading="lazy" src="${esc(info.image)}">` : ''}`;
}
const ratioValue = (ratio) => (ratio ? ratio.split(':').reduce((a, b) => a / b) : 0);
// The size lives in data attributes: the page's CSP blocks inline style="" in markup.
function sizeImage(img) {
  const { w, h, ratio, pos } = img.dataset;
  const r = ratioValue(ratio);
  const s = img.style;
  s.width = s.height = s.aspectRatio = '';
  if (w && h) {
    s.width = w + 'px';
    s.aspectRatio = `${w} / ${h}`;
  } else if (r) {
    s.aspectRatio = String(r);
    // Height first still sets a width, so a narrow screen shrinks it without breaking the ratio.
    if (w || h) s.width = (w || h * r) + 'px';
  } else if (w) s.width = w + 'px';
  else if (h) s.height = h + 'px';
  s.objectPosition = pos || 'center';
  img.classList.toggle('sized', !!(w || h || r));
}
function hydrateMedia(root) {
  root.querySelectorAll('img.md-img:not([data-state])').forEach((img) => {
    sizeImage(img);
    img.dataset.state = 'loading';
    img.referrerPolicy = 'no-referrer';
    imageUrl(img.dataset.src).then(
      (url) => {
        img.src = url;
        img.dataset.state = 'ready';
      },
      () => (img.dataset.state = 'broken'),
    );
  });
  root.querySelectorAll('.md-card:not([data-state])').forEach((card) => {
    const url = card.dataset.card;
    card.dataset.state = 'loading';
    card.innerHTML = `<span class="card-body"><span class="card-site">${esc(hostOf(url))}</span><span class="card-desc">${tr('cardLoading')}</span></span>`;
    const load = () => {
      if (!card.isConnected) return;
      cardInfo(url).then((info) => {
        card.innerHTML = cardHtml(url, info);
        card.dataset.state = info?.title ? 'ready' : 'bare';
        card.querySelector('.card-image')?.addEventListener('error', (e) => e.target.remove());
      });
    };
    // Each keystroke makes a new card; only an address that stays for a moment is looked up.
    if (cards.has(url)) load();
    else setTimeout(load, 500);
  });
}
// Image toolbar: a ratio button, a size-basis button and a px field. The two buttons open
// their choices below them; the ratio menu also picks which part of a cropped image to keep.
const imageRatios = ['', '1:1', '4:3', '3:2', '16:9', '3:4', '9:16'];
const imagePositionNames = {
  top: 'posTop',
  bottom: 'posBottom',
  left: 'posLeft',
  right: 'posRight',
  center: 'posCenter',
};
const svgIcon = (body) =>
  `<svg class="im-icon" viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">${body}</svg>`;
// The shape of the ratio itself; the original ratio is drawn as a picture.
function ratioIcon(ratio) {
  const r = ratioValue(ratio);
  if (!r)
    return svgIcon(
      '<rect x="2.5" y="4" width="15" height="12" rx="2"/><path d="M4.5 14l4-4.5 3 3 2-2 2.5 3.5"/><circle cx="13" cy="8" r="1.2"/>',
    );
  const [w, h] = r >= 1 ? [15, 15 / r] : [15 * r, 15];
  return svgIcon(
    `<rect x="${(20 - w) / 2}" y="${(20 - h) / 2}" width="${w}" height="${h}" rx="1.5"/>`,
  );
}
const fitIcons = {
  width: svgIcon('<path d="M2.5 10h15M6 6.5L2.5 10 6 13.5M14 6.5l3.5 3.5-3.5 3.5"/>'),
  height: svgIcon('<path d="M10 2.5v15M6.5 6L10 2.5 13.5 6M6.5 14l3.5 3.5 3.5-3.5"/>'),
};
const caret = svgIcon('<path d="M6 8l4 4 4-4"/>').replace('im-icon', 'im-caret');
let imageMenu = null;
function closeImageMenu() {
  imageMenu?.close();
}
// Hovering an image shows its toolbar inside its top edge; clicking (or tapping) the image or
// using the toolbar pins it until a click elsewhere.
function openImageMenu(handle, pinned = true) {
  closeImageMenu();
  const menu = document.createElement('div');
  menu.className = 'image-menu';
  menu.setAttribute('role', 'toolbar');
  menu.setAttribute('aria-label', tr('imageSettings'));
  document.body.append(menu);
  let spec = { ...handle.spec };
  let fit = spec.height && !spec.width ? 'height' : 'width';
  // Which choice list is open: 'ratio', 'fit' or none.
  let open = null;
  const img = () => handle.figure?.querySelector('img');
  const rendered = () => img()?.getBoundingClientRect() ?? { width: 0, height: 0 };
  const currentRatio = () => (spec.width && spec.height ? '' : spec.ratio);
  const item = (value, checked, icon, label) =>
    `<button type="button" role="menuitemradio" aria-checked="${checked}" data-value="${value}">${icon}<span>${label}</span><span class="im-check" aria-hidden="true">${checked ? '✓' : ''}</span></button>`;
  function choices() {
    if (open === 'fit')
      return `<div class="im-drop" role="menu" data-menu="fit">${['width', 'height']
        .map((f) => item(f, f === fit, fitIcons[f], tr(f === 'height' ? 'fitHeight' : 'fitWidth')))
        .join('')}</div>`;
    if (open !== 'ratio') return '';
    const cropped = spec.ratio || (spec.width && spec.height);
    return `<div class="im-drop" role="menu" data-menu="ratio">${imageRatios
      .map((r) => item(r, r === currentRatio(), ratioIcon(r), r || tr('ratioOriginal')))
      .join('')}${
      cropped
        ? `<div class="im-sep" role="separator"></div><div class="im-sub">${tr('cropPosition')}</div><div class="im-pos" role="group" aria-label="${tr('cropPosition')}">${Object.entries(
            imagePositionNames,
          )
            .map(
              ([v, k]) =>
                `<button type="button" data-pos="${v}" aria-pressed="${(spec.pos || 'center') === v}">${tr(k)}</button>`,
            )
            .join('')}</div>`
        : ''
    }</div>`;
  }
  function draw(focus) {
    const size = fit === 'height' ? spec.height : spec.width;
    const shown = Math.round(fit === 'height' ? rendered().height : rendered().width);
    const sizeLabel = tr(fit === 'height' ? 'imageHeight' : 'imageWidth');
    menu.innerHTML = `<div class="im-item"><button type="button" class="im-tool" data-open="ratio" aria-haspopup="menu" aria-expanded="${open === 'ratio'}" aria-label="${tr('aspectRatio')}: ${currentRatio() || tr('ratioOriginal')}" title="${tr('aspectRatio')}">${ratioIcon(currentRatio())}<span class="im-tool-label">${currentRatio() || tr('ratioOriginal')}</span>${caret}</button>${open === 'ratio' ? choices() : ''}</div><div class="im-item"><button type="button" class="im-tool" data-open="fit" aria-haspopup="menu" aria-expanded="${open === 'fit'}" aria-label="${tr('sizeBasis')}: ${tr(fit === 'height' ? 'fitHeight' : 'fitWidth')}" title="${tr('sizeBasis')}">${fitIcons[fit]}${caret}</button>${open === 'fit' ? choices() : ''}</div><label class="im-size" title="${sizeLabel}"><input type="number" min="40" max="9999" step="10" value="${size || ''}" placeholder="${shown || ''}" aria-label="${sizeLabel} (px)"><span aria-hidden="true">px</span></label>`;
    bindMenu();
    place();
    if (focus) menu.querySelector(focus)?.focus({ preventScroll: true });
  }
  const markSelected = () => handle.figure?.classList.toggle('selected', pinned);
  function pin() {
    if (pinned) return;
    pinned = true;
    clearTimeout(hideTimer);
    markSelected();
  }
  function apply(next, focus) {
    spec = next;
    handle.update(spec);
    markSelected();
    draw(focus);
  }
  function setSize(value, focus) {
    const n = Math.max(40, Math.min(9999, Math.round(Number(value) || 0)));
    if (!value || !Number(value)) return apply({ ...spec, width: 0, height: 0 }, focus);
    apply(
      fit === 'height' ? { ...spec, width: 0, height: n } : { ...spec, width: n, height: 0 },
      focus,
    );
  }
  function bindMenu() {
    menu.querySelectorAll('[data-open]').forEach((b) => {
      b.onclick = () => {
        open = open === b.dataset.open ? null : b.dataset.open;
        draw(open ? '.im-drop [aria-checked="true"]' : `[data-open="${b.dataset.open}"]`);
      };
    });
    menu.querySelectorAll('[data-menu] [role="menuitemradio"]').forEach((b) => {
      b.onclick = () => {
        const kind = b.parentElement.dataset.menu;
        const value = b.dataset.value;
        open = null;
        // A ratio replaces an explicit box (400x300); its width stays.
        if (kind === 'ratio')
          return apply(
            { ...spec, ratio: value, height: spec.width ? 0 : spec.height },
            '[data-open="ratio"]',
          );
        if (value === fit) return draw('[data-open="fit"]');
        fit = value;
        // Switching keeps the picture the same size, now measured the other way.
        if (!spec.width && !spec.height) return draw('[data-open="fit"]');
        const box = rendered();
        setSize(Math.round(fit === 'height' ? box.height : box.width), '[data-open="fit"]');
      };
    });
    menu.querySelectorAll('[data-pos]').forEach((b) => {
      b.onclick = () =>
        apply(
          { ...spec, pos: b.dataset.pos === 'center' ? '' : b.dataset.pos },
          `[data-pos="${b.dataset.pos}"]`,
        );
    });
    // Empty means automatic size. Typing does not resize until Enter or leaving the field.
    const number = menu.querySelector('input');
    number.onchange = () => setSize(number.value, '.im-size input');
    number.onfocus = () => {
      if (!open) return;
      open = null;
      draw('.im-size input');
    };
  }
  function place() {
    if (!handle.figure?.isConnected) return close();
    const rect = handle.figure.getBoundingClientRect();
    // The choice list is absolutely positioned, so this is the bar's own height.
    const h = menu.offsetHeight;
    const view = scroller?.getBoundingClientRect() ?? { top: 0, bottom: innerHeight };
    // Inside the image along its top edge. When that edge scrolls away the bar stays at the top
    // of the view, but never leaves the image.
    const top = Math.max(
      rect.top + 8,
      Math.min(Math.max(rect.top, view.top) + 8, rect.bottom - h - 8),
    );
    menu.style.top = top + 'px';
    menu.style.left =
      Math.max(8, Math.min(rect.left + 8, innerWidth - menu.offsetWidth - 8)) + 'px';
    menu.hidden = rect.bottom < view.top || rect.top > view.bottom;
    // A choice list opens downward if it fits, else toward the roomier side, and scrolls when
    // even that is too short: the bar is fixed, so the page cannot scroll it into view.
    const drop = menu.querySelector('.im-drop');
    if (!drop) return;
    drop.style.maxHeight = '';
    const below = innerHeight - (top + h) - 18;
    const above = top - 18;
    const up = drop.offsetHeight > below && above > below;
    drop.classList.toggle('up', up);
    if (drop.offsetHeight > (up ? above : below))
      drop.style.maxHeight = (up ? above : below) + 'px';
  }
  const outside = (e) => {
    if (menu.contains(e.target) || handle.figure?.contains(e.target)) return;
    close();
  };
  // An unpinned bar goes away shortly after the pointer leaves both the image and the bar.
  let hideTimer = 0;
  const hover = (e) => {
    if (pinned) return;
    clearTimeout(hideTimer);
    if (menu.contains(e.target) || handle.figure?.contains(e.target)) return;
    hideTimer = setTimeout(close, 250);
  };
  const keydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (!open) return close();
      const was = open;
      open = null;
      return draw(`[data-open="${was}"]`);
    }
    // Arrow keys move through an open choice list.
    if (open && ['ArrowDown', 'ArrowUp'].includes(e.key) && menu.contains(document.activeElement)) {
      e.preventDefault();
      const items = [...menu.querySelectorAll('.im-drop button')];
      const i = items.indexOf(document.activeElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }
  };
  const scroller = handle.figure.closest('.doc-scroll');
  function close() {
    if (imageMenu?.menu !== menu) return;
    imageMenu = null;
    clearTimeout(hideTimer);
    menu.remove();
    handle.figure?.classList.remove('selected');
    document.removeEventListener('pointerover', hover);
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', keydown, true);
    scroller?.removeEventListener('scroll', place);
    window.removeEventListener('resize', place);
  }
  document.addEventListener('pointerover', hover);
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', keydown, true);
  menu.addEventListener('pointerdown', pin);
  menu.addEventListener('focusin', pin);
  scroller?.addEventListener('scroll', place);
  window.addEventListener('resize', place);
  imageMenu = {
    menu,
    handle,
    close,
    pin,
    get pinned() {
      return pinned;
    },
    // After a drag on the handle, show the new size.
    refresh(next) {
      spec = { ...next.spec };
      handle.figure = next.figure;
      handle.md = next.md;
      handle.spec = spec;
      markSelected();
      draw();
    },
  };
  markSelected();
  // Only a deliberate click moves focus into the bar; hovering must not steal the caret.
  draw(pinned ? '[data-open="ratio"]' : undefined);
}
function openExternal(href) {
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.click();
}
const imageFiles = (transfer) =>
  [...(transfer?.files ?? [])].filter((file) => file.type.startsWith('image/'));
// Phone photos are large; scale them down before they leave the device.
async function shrinkImage(file) {
  if (file.type === 'image/gif' || file.size <= 1500000) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.9));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}
// Saves the photo and a meal document in the current list. The estimate is optional: if it
// fails, the document is still created with a blank table.
async function createMealDoc(file, listId, result) {
  const image = await api('/images', 'POST', await shrinkImage(file));
  const task = await api('/tasks', 'POST', {
    kind: 'doc',
    title: mealTitle(),
    note: mealDocument(image.url, result),
    listId,
  });
  state.tasks.unshift(task);
}
// The estimate is kept as an editable draft; nothing is saved (or billed again) until the
// user confirms, and a failed save keeps the draft.
function recordMeal(file, useAi) {
  if (state.mealBusy) return;
  const listId = state.view;
  state.mealBusy = true;
  return run(async () => {
    try {
      if (!useAi) {
        await createMealDoc(file, listId, null);
        render();
        toast(tr('mealRecordedManual'));
        return;
      }
      toast(tr('mealEstimating'));
      let result;
      try {
        result = await api('/meals/estimate', 'POST', await mealPhoto(file));
      } catch (error) {
        // Signed out meanwhile: there is nowhere to record it.
        if (!token) throw error;
        await createMealDoc(file, listId, null);
        render();
        toast(tr('mealEstimateFailed', { error: error.message }));
        return;
      }
      state.mealDraft = { file, listId, result };
      openMealDraft();
    } finally {
      state.mealBusy = false;
    }
  });
}
function openMealDraft() {
  const draft = state.mealDraft;
  if (!draft) return;
  document.querySelector('#meal-dialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'meal-dialog';
  const list = state.lists.find((l) => l.id === draft.listId);
  const cols = [
    ['weight_g', tr('mealWeight')],
    ['kcal', 'kcal'],
    ['protein_g', tr('mealProtein')],
    ['fat_g', tr('mealFat')],
    ['carbs_g', tr('mealCarbs')],
  ];
  const rows = draft.result.foods
    .map(
      (f, i) =>
        `<tr><td><input class="control" data-f="${i}:name" value="${esc(f.name)}" maxlength="100" aria-label="${tr('mealFood')}"></td>${cols.map(([k, label]) => `<td><input class="control" type="number" min="0" max="10000" step="any" data-f="${i}:${k}" value="${f[k]}" aria-label="${label}"></td>`).join('')}</tr>`,
    )
    .join('');
  dialog.innerHTML = `<form method="dialog" class="stack-form"><h2>${tr('kindMeal')}</h2><p class="field-hint">${tr('mealDestination', { name: list?.name ?? '' })}</p><div class="meal-table-wrap"><table class="meal-table"><thead><tr><th>${tr('mealFood')}</th>${cols.map(([, l]) => `<th>${l}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table></div><p class="meal-total" data-meal-total></p><label>${tr('mealAssumptions')}<textarea class="control" data-meal-assumptions maxlength="1000" rows="2">${esc(draft.result.assumptions)}</textarea></label><div class="field-actions"><button type="button" class="btn" data-meal-cancel>${tr('cancel')}</button><button type="button" class="save" data-meal-save>${tr('mealSave')}</button></div></form>`;
  document.body.append(dialog);
  const total = () => {
    dialog.querySelector('[data-meal-total]').textContent = tr('mealTotal', {
      kcal: Math.round(draft.result.foods.reduce((s, f) => s + f.kcal, 0)),
    });
  };
  total();
  dialog.oninput = (e) => {
    const key = e.target.dataset.f;
    if (!key) return;
    const [i, k] = key.split(':');
    const food = draft.result.foods[i];
    if (k === 'name') food.name = e.target.value;
    else food[k] = Math.min(10000, Math.max(0, Number(e.target.value) || 0));
    total();
  };
  // Esc / backdrop close keeps the draft; the composer offers to reopen it.
  dialog.onclose = () => {
    dialog.remove();
    if (state.mode === 'meal') render();
  };
  dialog.querySelector('[data-meal-cancel]').onclick = () => {
    state.mealDraft = null;
    dialog.close();
  };
  dialog.querySelector('[data-meal-save]').onclick = (e) => {
    if (state.mealBusy) return;
    if (draft.result.foods.some((f) => !f.name.trim())) return toast(tr('contentRequired'));
    draft.result.assumptions = dialog.querySelector('[data-meal-assumptions]').value;
    state.mealBusy = true;
    e.target.disabled = true;
    run(async () => {
      try {
        await createMealDoc(draft.file, draft.listId, draft.result);
        state.mealDraft = null;
        dialog.close();
        render();
        toast(tr('mealRecorded'));
      } finally {
        state.mealBusy = false;
        e.target.disabled = false;
      }
    });
  };
  dialog.showModal();
}
let uploading = Promise.resolve();
// Uploads run one at a time, so several pasted images land in order.
function uploadImages(files, insert) {
  uploading = uploading.then(() =>
    run(async () => {
      for (const file of files) {
        toast(tr('imageUploading'));
        const image = await api('/images', 'POST', await shrinkImage(file));
        const alt =
          file.name && !/^image\.\w+$/.test(file.name) ? file.name.replace(/\.\w+$/, '') : '';
        insert(`![${alt.replace(/[[\]]/g, '')}](${image.url})`);
      }
      toast(tr('imageInserted'));
    }),
  );
  return uploading;
}
let liveEditor = null;
document.addEventListener('selectionchange', () => liveEditor?.updateActive());
// A contenteditable editor whose model is the Markdown text, one <div class="ln"> per line.
// Typing is left to the browser and read back from the DOM; Enter, paste and undo are handled
// here so the DOM never drifts from the one-line-per-div shape.
function createLiveEditor(el, text, onChange) {
  let lines = text.split('\n');
  let composing = false;
  const undoStack = [];
  let redoStack = [];
  let lastUndo = { at: 0, kind: '' };
  const lineStart = (i) => lines.slice(0, i).reduce((n, l) => n + l.length + 1, 0);
  const lineAt = (pos) => {
    let i = 0;
    while (i < lines.length - 1 && pos > lineStart(i) + lines[i].length) i++;
    return i;
  };
  const inCode = (i) => lines.slice(0, i).filter((l) => /^\s*```/.test(l)).length % 2 === 1;
  function paint() {
    const out = renderLines(lines.join('\n'), {
      cards: serverSupports('ogp') && !privateStore.ownsTask(state.doc),
    });
    while (el.childNodes.length > out.length || (el.lastChild && el.lastChild.nodeName !== 'DIV'))
      el.lastChild.remove();
    [...el.childNodes].forEach((node, i) => node.nodeName !== 'DIV' && node.remove());
    out.forEach((line, i) => {
      let div = el.children[i];
      if (!div) div = el.appendChild(document.createElement('div'));
      if (div.dataset.src !== lines[i] || div.dataset.kind !== line.cls) {
        div.innerHTML = line.html;
        div.dataset.src = lines[i];
        div.dataset.kind = line.cls;
      }
      div.className = 'ln ' + line.cls + (div.classList.contains('active') ? ' active' : '');
    });
    el.classList.toggle('is-empty', lines.length === 1 && !lines[0]);
    hydrateMedia(el);
  }
  // Reads the lines back from the DOM, tolerating whatever shape a native edit left behind.
  function readNodes(root) {
    const out = [];
    let current = null;
    const visit = (node) => {
      for (const child of node.childNodes) {
        // Link cards are decoration around the source text, not part of it.
        if (child.classList?.contains('md-widget')) continue;
        if (child.nodeType === Node.TEXT_NODE) current = (current ?? '') + child.data;
        else if (child.nodeName === 'DIV' || child.nodeName === 'P') {
          if (current !== null) out.push(current);
          current = '';
          visit(child);
          out.push(current);
          current = null;
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          current ??= '';
          visit(child);
        }
      }
    };
    visit(root);
    if (current !== null) out.push(current);
    return out;
  }
  const wellFormed = () =>
    [...el.childNodes].every((n) => n.nodeName === 'DIV' && !n.querySelector('div, p'));
  function offsetOf(node, offset) {
    if (wellFormed() && node !== el) {
      let line = node;
      while (line.parentNode !== el) line = line.parentNode;
      const range = document.createRange();
      range.setStart(line, 0);
      range.setEnd(node, offset);
      return (
        lineStart([...el.children].indexOf(line)) + readNodes(range.cloneContents()).join('').length
      );
    }
    const range = document.createRange();
    range.setStart(el, 0);
    range.setEnd(node, offset);
    return readNodes(range.cloneContents()).join('\n').length;
  }
  function getSel() {
    const sel = getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode)) return null;
    const a = offsetOf(sel.anchorNode, sel.anchorOffset);
    const f = offsetOf(sel.focusNode, sel.focusOffset);
    return { start: Math.min(a, f), end: Math.max(a, f) };
  }
  function domPoint(pos) {
    const i = lineAt(pos);
    let off = pos - lineStart(i);
    const div = el.children[i];
    const walker = document.createTreeWalker(div, NodeFilter.SHOW_TEXT, (n) =>
      n.parentNode.closest('.md-widget') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    );
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      // At the end of a hidden syntax mark, prefer the start of the visible text after it.
      if (off < n.length || (off === n.length && !n.parentNode.closest('.md-mark')))
        return [n, off];
      off -= n.length;
    }
    return [
      div,
      div.lastChild?.nodeName === 'BR' ? div.childNodes.length - 1 : div.childNodes.length,
    ];
  }
  function setSel(start, end = start) {
    const sel = getSelection();
    const range = document.createRange();
    range.setStart(...domPoint(start));
    range.setEnd(...domPoint(end));
    sel.removeAllRanges();
    sel.addRange(range);
    updateActive();
    const rect = range.getBoundingClientRect();
    const scroller = el.closest('.doc-scroll');
    if (scroller && rect.height) {
      const box = scroller.getBoundingClientRect();
      if (rect.bottom > box.bottom - 40) scroller.scrollTop += rect.bottom - box.bottom + 80;
      else if (rect.top < box.top) scroller.scrollTop -= box.top - rect.top + 40;
    }
  }
  // Lines under the caret or selection show their raw Markdown; the rest stay rendered.
  function updateActive() {
    const sel = getSelection();
    const focused = document.activeElement === el && sel.rangeCount && el.contains(sel.anchorNode);
    let from = -1,
      to = -1;
    if (focused) {
      const top = (node) => {
        if (node === el) return Math.min(sel.anchorOffset, el.children.length - 1);
        while (node.parentNode !== el) node = node.parentNode;
        return [...el.children].indexOf(node);
      };
      [from, to] = [top(sel.anchorNode), top(sel.focusNode)].sort((a, b) => a - b);
    }
    [...el.children].forEach((div, i) => div.classList.toggle('active', i >= from && i <= to));
  }
  const snapshot = () => ({ text: lines.join('\n'), ...(getSel() ?? { start: 0, end: 0 }) });
  function pushUndo(kind) {
    const now = Date.now();
    if (kind === 'force' || kind !== lastUndo.kind || now - lastUndo.at > 1000) {
      undoStack.push(snapshot());
      if (undoStack.length > 200) undoStack.shift();
    }
    redoStack = [];
    lastUndo = { at: now, kind };
  }
  function restore(from, to) {
    if (!from.length) return;
    to.push(snapshot());
    const s = from.pop();
    lines = s.text.split('\n');
    paint();
    setSel(s.start, s.end);
    lastUndo = { at: 0, kind: '' };
    onChange(lines.join('\n'));
  }
  function apply(next, start, end = start) {
    pushUndo('force');
    lines = next.split('\n');
    paint();
    setSel(start, end);
    onChange(next);
  }
  function sync() {
    lines = readNodes(el);
    if (!lines.length) lines = [''];
    const sel = getSel();
    paint();
    if (sel) setSel(sel.start, sel.end);
    onChange(lines.join('\n'));
  }
  function insertText(insert) {
    const sel = getSel();
    if (!sel) return;
    const value = lines.join('\n');
    apply(value.slice(0, sel.start) + insert + value.slice(sel.end), sel.start + insert.length);
  }
  function enter(soft) {
    const sel = getSel();
    if (!sel) return;
    const value = lines.join('\n');
    const i = lineAt(sel.start);
    const line = lines[i];
    const col = sel.start - lineStart(i);
    let insert = '\n';
    if (!soft && !inCode(i) && sel.start === sel.end) {
      const marker = lineMarker(line);
      // Enter on an empty list item steps out one level, then out of the list.
      if (marker && line === marker) {
        const next = /^\s{2}/.test(line) ? line.slice(2) : '';
        lines[i] = next;
        return apply(lines.join('\n'), lineStart(i) + next.length);
      }
      if (marker && col >= marker.length) insert += linePrefix(line);
      // Opening a code fence adds its closing fence.
      if (
        /^\s*```[\w+-]*$/.test(line) &&
        col === line.length &&
        !lines.slice(i + 1).some((l) => /^\s*```/.test(l))
      )
        return apply(value.slice(0, sel.start) + '\n\n```' + value.slice(sel.end), sel.start + 1);
    }
    apply(value.slice(0, sel.start) + insert + value.slice(sel.end), sel.start + insert.length);
  }
  function indent(outdent) {
    const sel = getSel();
    if (!sel) return false;
    const first = lineAt(sel.start);
    const last = lineAt(sel.end);
    if (!lines.slice(first, last + 1).every((l) => lineMarker(l) && !l.startsWith('>')))
      return false;
    let { start, end } = sel;
    for (let i = first; i <= last; i++) {
      const n = outdent ? lines[i].match(/^ {0,2}/)[0].length : -2;
      lines[i] = outdent ? lines[i].slice(n) : '  ' + lines[i];
      if (i === first) start = Math.max(lineStart(i), start - n);
      end -= n;
    }
    apply(lines.join('\n'), start, end);
    return true;
  }
  // Puts text on lines of its own at the caret (or at the end), e.g. an uploaded image.
  function insertBlock(block) {
    const value = lines.join('\n');
    const sel = getSel() ?? lastSel ?? { start: value.length, end: value.length };
    const before = value.slice(0, sel.start);
    const after = value.slice(sel.end);
    const head = before && !before.endsWith('\n') ? '\n' : '';
    const tail = after.startsWith('\n') ? '' : '\n';
    el.focus({ preventScroll: true });
    apply(before + head + block + tail + after, (before + head + block).length + 1);
  }
  function wrap(markText) {
    const sel = getSel();
    if (!sel) return;
    const value = lines.join('\n');
    const inner = value.slice(sel.start, sel.end);
    apply(
      value.slice(0, sel.start) + markText + inner + markText + value.slice(sel.end),
      sel.start + markText.length,
      sel.end + markText.length,
    );
  }
  el.addEventListener('beforeinput', (e) => {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      e.preventDefault();
      return e.inputType === 'historyUndo'
        ? restore(undoStack, redoStack)
        : restore(redoStack, undoStack);
    }
    if (e.isComposing || composing) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      return enter(e.inputType === 'insertLineBreak');
    }
    if (e.inputType.startsWith('insertFrom')) {
      e.preventDefault();
      const pasted = e.dataTransfer?.getData('text/plain');
      if (pasted != null && e.inputType !== 'insertFromDrop')
        insertText(pasted.replace(/\r\n?/g, '\n'));
      return;
    }
    pushUndo(e.inputType);
  });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const images = serverSupports('images') ? imageFiles(e.clipboardData) : [];
    if (images.length) return uploadImages(images, insertBlock);
    insertText((e.clipboardData?.getData('text/plain') ?? '').replace(/\r\n?/g, '\n'));
  });
  el.addEventListener('dragover', (e) => {
    if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) e.preventDefault();
  });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    const images = serverSupports('images') ? imageFiles(e.dataTransfer) : [];
    if (!images.length) return;
    // Drop where the pointer is, not where the caret was.
    let range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const point = !range && document.caretPositionFromPoint?.(e.clientX, e.clientY);
    if (point) {
      range = document.createRange();
      range.setStart(point.offsetNode, point.offset);
    }
    if (range && el.contains(range.startContainer)) {
      el.focus({ preventScroll: true });
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
    }
    uploadImages(images, insertBlock);
  });
  el.addEventListener('input', (e) => {
    if (!e.isComposing && !composing) sync();
  });
  el.addEventListener('compositionstart', () => {
    composing = true;
    pushUndo('compose');
  });
  el.addEventListener('compositionend', () => {
    composing = false;
    sync();
  });
  el.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (mod && (key === 'z' || key === 'y')) {
      e.preventDefault();
      return key === 'z' && !e.shiftKey
        ? restore(undoStack, redoStack)
        : restore(redoStack, undoStack);
    }
    if (mod && (key === 'b' || key === 'i')) {
      e.preventDefault();
      return wrap(key === 'b' ? '**' : '*');
    }
    if (e.key === 'Tab') {
      const sel = getSel();
      if (indent(e.shiftKey)) e.preventDefault();
      else if (sel && inCode(lineAt(sel.start)) && !e.shiftKey) {
        e.preventDefault();
        insertText('  ');
      }
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      el.blur();
    }
  });
  // Checkboxes toggle in place and links open on click; neither moves the caret.
  el.addEventListener('mousedown', (e) => {
    const box = e.target.closest('.md-check');
    const link = e.target.closest('.md-link');
    const card = e.target.closest('.md-card');
    if (card) {
      e.preventDefault();
      return openExternal(card.dataset.card);
    }
    const figure = e.target.closest('.md-figure');
    if (figure) {
      e.preventDefault();
      if (imageMenu?.handle.figure === figure) return imageMenu.pin();
      return openImageMenu(imageHandle(figure));
    }
    if (!box && !link) return;
    let line = e.target;
    while (line.parentNode !== el) line = line.parentNode;
    const i = [...el.children].indexOf(line);
    if (link) {
      if (line.classList.contains('active') && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      return openExternal(link.dataset.href);
    }
    e.preventDefault();
    const sel = document.activeElement === el ? getSel() : null;
    lines[i] = lines[i].replace(/\[[ xX]\]/, (m) => (m === '[ ]' ? '[x]' : '[ ]'));
    pushUndo('force');
    paint();
    if (sel) setSel(sel.start, sel.end);
    onChange(lines.join('\n'));
  });
  // An image is addressed by its line and which copy of the same Markdown it is on that line.
  function imageHandle(figure) {
    let line = figure;
    while (line.parentNode !== el) line = line.parentNode;
    const md = figure.dataset.md;
    const nth = [...line.querySelectorAll('.md-figure')]
      .filter((f) => f.dataset.md === md)
      .indexOf(figure);
    const handle = {
      i: [...el.children].indexOf(line),
      md,
      nth,
      figure,
      spec: parseImageAlt(md.match(/^!\[([^\]]*)\]/)[1]),
      // Each change is its own undo step, except a slider drag ('live'), which is one step.
      update(spec, live = false) {
        const at = (() => {
          let from = -1;
          for (let k = 0; k <= handle.nth; k++) {
            from = lines[handle.i].indexOf(handle.md, from + 1);
            if (from < 0) return -1;
          }
          return from;
        })();
        if (at < 0) return;
        const next = handle.md.replace(/^!\[[^\]]*\]/, `![${imageAlt(spec)}]`);
        if (next === handle.md) return;
        pushUndo(live ? 'image' : 'force');
        const sel = document.activeElement === el ? getSel() : null;
        const start = lineStart(handle.i) + at;
        const delta = next.length - handle.md.length;
        const line = lines[handle.i];
        lines[handle.i] = line.slice(0, at) + next + line.slice(at + handle.md.length);
        paint();
        if (sel) {
          const shift = (pos) => (pos > start ? pos + delta : pos);
          setSel(shift(sel.start), shift(sel.end));
        }
        onChange(lines.join('\n'));
        // The line re-rendered: find this image's new element.
        const nth = handle.nth;
        handle.md = next;
        handle.spec = spec;
        handle.figure =
          [...el.children[handle.i].querySelectorAll('.md-figure')].filter(
            (f) => f.dataset.md === next,
          )[nth] ?? null;
        return handle.figure;
      },
    };
    return handle;
  }
  el.addEventListener('pointerover', (e) => {
    const figure = e.pointerType === 'mouse' && e.target.closest('.md-figure');
    if (!figure || imageMenu?.handle.figure === figure || imageMenu?.pinned) return;
    openImageMenu(imageHandle(figure), false);
  });
  // Dragging the corner handle resizes; width-first images keep a width, height-first a height.
  el.addEventListener('pointerdown', (e) => {
    const grip = e.target.closest('.md-resize');
    if (!grip || e.button > 0) return;
    e.preventDefault();
    const handle = imageHandle(grip.closest('.md-figure'));
    const img = handle.figure.querySelector('img');
    const box = img.getBoundingClientRect();
    const startX = e.clientX;
    const maxWidth = el.clientWidth;
    const heightFirst = handle.spec.height && !handle.spec.width;
    let width = box.width;
    grip.setPointerCapture(e.pointerId);
    handle.figure.classList.add('resizing');
    const move = (ev) => {
      width = Math.round(Math.max(40, Math.min(maxWidth, box.width + ev.clientX - startX)));
      img.style.width = width + 'px';
      img.style.height = Math.round((width * box.height) / box.width) + 'px';
    };
    const end = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', end);
      grip.removeEventListener('pointercancel', end);
      handle.figure.classList.remove('resizing');
      const before = handle.md;
      const spec = { ...handle.spec };
      if (heightFirst) spec.height = Math.round((width * box.height) / box.width);
      else {
        spec.width = width;
        // An explicit box (400x300) keeps its shape as it scales.
        if (spec.height) spec.height = Math.round((width * box.height) / box.width);
      }
      if (!handle.update(spec)) sizeImage(img);
      if (imageMenu?.handle.md === before) imageMenu.refresh(handle);
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  });
  // Remembered so the image button can insert where the caret was before it took focus.
  let lastSel = null;
  el.addEventListener('blur', () => updateActive());
  el.addEventListener('focusout', () => (lastSel = getSel() ?? lastSel));
  paint();
  return {
    updateActive() {
      if (document.activeElement === el) updateActive();
    },
    selection: getSel,
    insertBlock,
    focus(pos = 0, end = pos) {
      el.focus({ preventScroll: true });
      setSel(Math.min(pos, lines.join('\n').length), Math.min(end, lines.join('\n').length));
    },
  };
}
function bindDoc() {
  const t = state.tasks.find((x) => x.id === state.doc);
  const d = docDraftFor(t);
  $('[data-mobile]').onclick = () => {
    state.mobile = !state.mobile;
    render();
  };
  $('[data-doc-back]').onclick = docBack;
  $('[data-doc-raw]').onclick = () => {
    state.docRaw = !state.docRaw;
    render();
    if (state.docRaw) $('#doc-raw').focus();
    else liveEditor?.focus(0);
  };
  $('[data-doc-delete]').onclick = () =>
    run(async () => {
      await saveDoc();
      const task = state.tasks.find((x) => x.id === d.id);
      if (!task) return;
      docBack();
      deleteTask(task);
    });
  $('#doc-list').onchange = (e) =>
    run(async () => {
      await saveDoc();
      await moveTo(d.id, e.target.value);
    });
  $('#doc-due').onchange = (e) =>
    run(async () => {
      await saveDoc();
      await patch(d.id, { dueDate: e.target.value });
    });
  $('[data-doc-check]').onclick = () =>
    run(async () => {
      await saveDoc();
      await patch(d.id, { completed: !t.completed });
    });
  bindSteps(t);
  const title = $('#doc-title');
  title.value = d.title;
  autosize(title);
  title.oninput = () => {
    if (title.value.includes('\n')) title.value = title.value.replaceAll('\n', ' ');
    d.title = title.value;
    autosize(title);
    scheduleDocSave();
  };
  title.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (e.isComposing || e.keyCode === 229) return;
    if (state.docRaw) $('#doc-raw').focus();
    else liveEditor?.focus(0);
  };
  title.onblur = () => {
    if (d.title.trim()) return;
    d.title = state.tasks.find((x) => x.id === d.id)?.title ?? d.title;
    title.value = d.title;
    autosize(title);
    toast(tr('contentRequired'));
  };
  const raw = $('#doc-raw');
  // The raw textarea gets images on lines of their own, like the live editor.
  const insertRaw = (block) => {
    // Looked up again: the page may have re-rendered while the image uploaded.
    const raw = $('#doc-raw');
    if (!raw) return;
    const value = raw.value;
    const before = value.slice(0, raw.selectionStart);
    const after = value.slice(raw.selectionEnd);
    const head = before && !before.endsWith('\n') ? '\n' : '';
    const tail = after.startsWith('\n') ? '' : '\n';
    raw.value = before + head + block + tail + after;
    raw.selectionStart = raw.selectionEnd = (before + head + block).length + 1;
    raw.oninput();
  };
  if ($('[data-doc-image]')) {
    const input = $('[data-image-input]');
    $('[data-doc-image]').onclick = () => input.click();
    input.onchange = () => {
      const files = [...input.files];
      input.value = '';
      uploadImages(files, (block) =>
        state.docRaw ? insertRaw(block) : liveEditor?.insertBlock(block),
      );
    };
  }
  if (raw) {
    liveEditor = null;
    raw.value = d.note;
    autosize(raw);
    raw.oninput = () => {
      d.note = raw.value;
      autosize(raw);
      scheduleDocSave();
    };
    raw.onpaste = (e) => {
      const images = serverSupports('images') ? imageFiles(e.clipboardData) : [];
      if (!images.length) return;
      e.preventDefault();
      uploadImages(images, insertRaw);
    };
    return;
  }
  // A page re-render rebuilds the editor; put the caret back where it was.
  const editor = $('#doc-editor');
  const hadFocus = document.activeElement === editor;
  liveEditor = createLiveEditor(editor, d.note, (note) => {
    d.note = note;
    scheduleDocSave();
  });
  if (hadFocus && d.sel) liveEditor.focus(d.sel.start, d.sel.end);
  editor.addEventListener('keyup', () => (d.sel = liveEditor.selection()));
  editor.addEventListener('mouseup', () => (d.sel = liveEditor.selection()));
}
// The desktop preload and Android bridge expose the same update settings calls to the page.
const appShell =
  window.bestTodoDesktop ??
  (window.AndroidApp && {
    info: async () => JSON.parse(window.AndroidApp.info()),
    setBetaUpdates: async (beta) => window.AndroidApp.setBetaUpdates(beta),
    checkForUpdates: () =>
      new Promise((resolve) => {
        window.bestTodoAndroidUpdateResult = resolve;
        window.AndroidApp.checkForUpdates();
      }),
    onUpdateStatus: (callback) => {
      window.bestTodoAndroidUpdateStatus = callback;
    },
  });
appShell?.onUpdateStatus?.((status) => {
  state.updateStatus = status;
  updateAppStatus();
});
function updateAppStatus() {
  const status = state.updateStatus;
  const container = $('[data-update-status]');
  if (!container || !status) return;
  if (!['downloading', 'downloaded', 'error'].includes(status.status)) return;
  container.innerHTML = renderUpdateStatus();
  const button = $('[data-check-updates]');
  if (button)
    button.textContent = status.status === 'downloaded' ? tr('installUpdate') : tr('checkUpdates');
}
function renderUpdateStatus() {
  const status = state.updateStatus;
  if (status?.status === 'downloading') {
    const value = Number.isInteger(status.percent)
      ? ` value="${Math.max(0, Math.min(100, status.percent))}"`
      : '';
    return `<span>${tr('updateDownloading', { version: esc(status.version || '') })}</span><progress max="100"${value} aria-label="${tr('updateProgress')}"></progress>`;
  }
  if (status?.status === 'downloaded')
    return tr('updateDownloaded', { version: esc(status.version || '') });
  if (status?.status === 'error') return tr('updateInstallFailed');
  return '';
}
const updateMessages = {
  latest: 'upToDate',
  downloading: 'updateDownloading',
  downloaded: 'updateDownloaded',
  available: 'updatePublished',
  unsupported: 'updatesUnavailable',
  error: 'updateFailed',
};
const panel = (title, description, body) =>
  `<section class="server-panel"><div class="panel-head"><h2>${title}</h2><p>${description}</p></div>${body}</section>`;
const passwordField = (name, label, autocomplete) =>
  `<label>${label}<input class="control" type="password" name="${name}" minlength="8" maxlength="200" autocomplete="${autocomplete}" required></label>`;
function privateBody() {
  if (demo) return `<p class="field-hint">${tr('vaultDemo')}</p>`;
  if (state.vault === undefined) return `<p class="field-hint">${tr('fetching')}</p>`;
  if (!state.vault)
    return `<form id="vault-setup" class="panel-form">${passwordField('password', tr('newPassword'), 'new-password')}${passwordField('confirm', tr('confirmPassword'), 'new-password')}<p class="field-hint">${tr('recoveryKeyNotice')}</p><div class="panel-actions"><button class="save" type="submit">${tr('setPrivatePassword')}</button></div></form>`;
  const change = (recovery) =>
    `<form id="${recovery ? 'vault-recover' : 'vault-change'}" class="panel-form">${recovery ? `<label>${tr('recoveryKey')}<input class="control" name="current" autocomplete="off" autocapitalize="characters" spellcheck="false" required></label>` : passwordField('current', tr('currentPassword'), 'current-password')}${passwordField('password', tr('newPassword'), 'new-password')}${passwordField('confirm', tr('confirmPassword'), 'new-password')}<div class="panel-actions"><button class="save" type="submit">${tr('changePassword')}</button></div></form>`;
  if (!privateStore.unlocked)
    return `<form id="vault-unlock" class="panel-form">${passwordField('password', tr('privatePassword'), 'current-password')}<div class="panel-actions"><button class="save" type="submit">${tr('showPrivateLists')}</button></div></form><details class="format-help"><summary>${tr('forgotPrivatePassword')}</summary><p>${tr('recoverDescription')}</p>${change(true)}</details>`;
  return `<div class="panel-actions"><button type="button" class="btn" disabled>${tr('privateListsShown')}</button><button type="button" class="btn" data-lock-private>🔒 ${tr('lockPrivate')}</button><button type="button" class="btn" data-new-private-list>＋ ${tr('newPrivateList')}</button></div><p class="field-hint">${tr('privateAutoLock', { n: privateIdleMinutes })}</p><details class="format-help"><summary>${tr('changePrivatePassword')}</summary>${change(false)}</details>`;
}
function serverSettings() {
  const profile = serverProfile();
  const session = state.sessionSettings;
  const expires = session?.currentSessionExpiresAt
    ? new Date(session.currentSessionExpiresAt).toLocaleString(dateLocale())
    : tr('fetching');
  const workspace = panel(
    tr('workspace'),
    tr('workspaceDescription'),
    `<div class="server-preview"><div class="avatar">${esc(profile.logo)}</div><div><strong>${esc(profile.name)}</strong><small>${esc(backendOrigin())}</small></div></div><form id="server-form" class="panel-form"><div class="field-row"><label>${tr('workspaceName')}<input class="control" name="name" maxlength="80" value="${esc(profile.name)}" required autocomplete="organization"></label><label class="field-narrow">${tr('logoText')}<input class="control" name="logo" maxlength="2" value="${esc(profile.logo)}" required autocapitalize="characters"></label></div><div class="panel-actions"><button class="save" type="submit">${tr('save')}</button><button type="button" class="btn" data-reset-server>${tr('resetDefault')}</button></div></form>`,
  );
  const privatePanel = serverSupports('vault')
    ? panel(tr('privateLists'), tr('privateListsDescription'), privateBody())
    : '';
  const connection = panel(
    tr('connection'),
    tr('connectionDescription'),
    `<dl class="info-list"><div><dt>${tr('backend')}</dt><dd data-backend-origin>${esc(backendOrigin())}</dd></div></dl><div class="panel-actions"><button type="button" class="btn" data-logout>${tr('logout')}</button><button type="button" class="btn" data-change-server>${tr('changeBackend')}</button></div>`,
  );
  const sessions = panel(
    tr('sessions'),
    demo ? tr('demoSessionsDescription') : tr('sessionsDescription'),
    `<dl class="info-list"><div><dt>${tr('activeSessions')}</dt><dd>${session ? tr('sessionCount', { n: session.activeSessions }) : tr('fetching')}</dd></div><div><dt>${tr('sessionExpires')}</dt><dd>${esc(expires)}</dd></div></dl><form id="session-form" class="panel-form"><label class="field-narrow">${tr('sessionTtl')}<span class="input-unit"><input class="control" name="sessionTtlHours" type="number" min="1" max="8760" step="1" value="${esc(String(session?.sessionTtlHours ?? 24))}" required ${demo ? 'disabled' : ''}><span>${tr('hours')}</span></span></label><div class="panel-actions"><button class="save" type="submit" ${demo ? 'disabled' : ''}>${tr('save')}</button><button type="button" class="btn btn-danger" data-revoke-sessions ${demo ? 'disabled' : ''}>${tr('revokeSessions')}</button></div></form>`,
  );
  const formatDate = (value) => new Date(value).toLocaleString(dateLocale());
  const passkeyPanel = serverSupports('passkey')
    ? panel(
        tr('passkeys'),
        demo ? tr('demoPasskeysDescription') : tr('passkeysDescription'),
        `${
          !state.passkeys
            ? `<p class="field-hint">${tr('fetching')}</p>`
            : state.passkeys.length
              ? `<ul class="passkey-list">${state.passkeys
                  .map(
                    (key) =>
                      `<li><div><strong>🔑 ${esc(key.name)}</strong><small>${esc(tr('passkeyCreated', { date: formatDate(key.createdAt) }))} · ${esc(key.lastUsedAt ? tr('passkeyLastUsed', { date: formatDate(key.lastUsedAt) }) : tr('passkeyNeverUsed'))}${key.rpId !== new URL(backend).hostname ? ` · ${esc(key.rpId)}` : ''}</small></div><button type="button" class="btn btn-danger" data-delete-passkey="${esc(key.id)}" aria-label="${esc(tr('deletePasskeyNamed', { name: key.name }))}" ${demo ? 'disabled' : ''}>${tr('delete')}</button></li>`,
                  )
                  .join('')}</ul>`
              : `<p class="field-hint">${tr('noPasskeys')}</p>`
        }${passkeysAvailable() ? '' : `<p class="panel-warning" role="note">${tr('passkeysNeedSecurePage')}</p>`}<div class="panel-actions"><button type="button" class="btn" data-add-passkey ${demo || !passkeysAvailable() ? 'disabled' : ''}>${tr('addPasskey')}</button></div>`,
      )
    : '';
  const data = panel(
    tr('data'),
    tr('dataDescription'),
    `<div class="data-row"><div><strong>${tr('export')}</strong><small>${tr('exportDescription')}</small></div><button type="button" class="btn" data-export-csv>${tr('export')}</button></div><form id="csv-form" class="data-row"><div><strong>${tr('import')}</strong><small>${tr('importDescription')}</small><label class="file-picker"><input type="file" name="csv" accept=".csv,text/csv" aria-label="${tr('csvFile')}"><span class="btn" aria-hidden="true">${tr('chooseFile')}</span><span class="file-name" data-file-name>${tr('noFileChosen')}</span></label></div><button class="save" type="submit">${tr('import')}</button></form><details class="format-help"><summary>${tr('csvFormat')}</summary><p>${tr('csvFormatHelp')}</p></details>`,
  );
  const display = panel(
    tr('display'),
    tr('displayDescription'),
    languagePicker('settings-language'),
  );
  const build = (info) =>
    info?.version
      ? `<span title="${esc(info.commit || '')}">${esc(info.version)}${info.commit ? ` <code>${esc(info.commit.slice(0, 7))}</code>` : ''}</span>`
      : esc(tr('versionUnknown'));
  const versions = panel(
    tr('versions'),
    tr('versionsDescription'),
    `<dl class="info-list"><div><dt>${tr('clientVersion')}</dt><dd data-client-version>${state.clientBuild === undefined ? tr('fetching') : build(state.clientBuild)}</dd></div><div><dt>${tr('serverVersion')}</dt><dd data-server-version>${serverInfo ? build(serverInfo) : tr('fetching')}</dd></div></dl>${serverInfo && !serverSupports('doc') ? `<p class="panel-warning" role="note">${tr('serverOutdated')}</p>` : ''}`,
  );
  const appPanel = state.appInfo
    ? panel(
        tr('appPanel'),
        state.appInfo.updates ? tr('appDescription') : tr('updatesUnavailable'),
        `<dl class="info-list"><div><dt>${tr('appVersion')}</dt><dd>${esc(state.appInfo.version)} <a href="https://github.com/sanbungi/best-todo/releases/tag/v${esc(encodeURIComponent(state.appInfo.version))}" target="_blank" rel="noopener">${tr('releaseNotes')}</a></dd></div></dl><div class="update-status" data-update-status>${renderUpdateStatus()}</div><label class="check-option"><input type="checkbox" data-beta-updates ${state.appInfo.beta ? 'checked' : ''} ${state.appInfo.updates ? '' : 'disabled'}> ${tr('betaUpdates')} <small>${tr('betaUpdatesDescription')}</small></label><div class="panel-actions"><button type="button" class="btn" data-check-updates ${state.appInfo.updates && !state.checkingUpdates ? '' : 'disabled'}>${state.checkingUpdates ? tr('checkingUpdates') : state.updateStatus?.status === 'downloaded' ? tr('installUpdate') : tr('checkUpdates')}</button></div>`,
      )
    : '';
  return `<main class="server-main"><header><div class="heading"><button class="mobile-toggle" data-mobile aria-label="${tr('showLists')}">☰</button><div><h1>${tr('serverSettings')}</h1><p>${tr('serverSettingsDescription')}</p></div></div></header><div class="server-panels">${workspace}${privatePanel}${display}${appPanel}${versions}${connection}${passkeyPanel}${sessions}${data}</div></main>`;
}
// The server forgets the session at expiresAt; go to the login form then instead of failing later.
function sessionExpired() {
  try {
    const { expiresAt } = JSON.parse(localStorage.getItem(authStorageKey) || '{}');
    return !!expiresAt && Date.parse(expiresAt) <= Date.now();
  } catch {
    return false;
  }
}
function checkSession() {
  if (!token || !sessionExpired()) return;
  showLogin();
  toast(tr('sessionExpired'));
}
addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  checkSession();
  sync();
});
addEventListener('focus', () => sync());
let renderedDay = today();
setInterval(() => {
  checkSession();
  sync();
  if (
    today() !== renderedDay &&
    token &&
    $('.sidebar') &&
    !document.querySelector('dialog[open]') &&
    !document.activeElement?.matches('input, textarea, select, [contenteditable="true"]')
  )
    render();
}, 30000);
// A re-render replaces every element, so keep the caret and scroll positions the user had.
function focusSelector(el) {
  if (!el || el === document.body || !$('#app').contains(el)) return null;
  if (el.id) return '#' + CSS.escape(el.id);
  const attr = [...el.attributes].find((a) => a.name.startsWith('data-'));
  if (!attr) return null;
  const scope = el.parentElement?.closest('[id]');
  return `${scope ? '#' + CSS.escape(scope.id) + ' ' : ''}[${attr.name}="${CSS.escape(attr.value)}"]`;
}
const scrollAreas = ['.task-list', '.detail', '.sidebar nav', '.server-main', '.doc-scroll'];
let composing = false;
let renderPending = false;
document.addEventListener('compositionstart', () => (composing = true), true);
const endComposition = () => {
  composing = false;
  if (renderPending) {
    renderPending = false;
    setTimeout(render);
  }
};
document.addEventListener('compositionend', endComposition, true);
document.addEventListener('focusout', () => composing && endComposition(), true);
function render() {
  // The page is rebuilt, so the image the panel points at goes away.
  closeImageMenu();
  // Signed out (e.g. the session expired mid-request): keep the login form on screen.
  if (!token) return;
  // Replacing an input mid-IME loses the pre-edit text; wait for the commit.
  if (composing) {
    renderPending = true;
    return;
  }
  const active = document.activeElement;
  const focused = focusSelector(active);
  let caret = null;
  try {
    caret = [active.selectionStart, active.selectionEnd];
  } catch {}
  const scrolls = scrollAreas.map((s) => $(s)?.scrollTop);
  // Settings load in the background; a password typed meanwhile must survive the redraw.
  const typed = [...document.querySelectorAll('#app form[id^="vault-"] input')]
    .filter((input) => input.value)
    .map((input) => [input.form.id, input.name, input.value]);
  // Help the user opened stays open too.
  const helps = () => [...document.querySelectorAll('#app details.format-help')];
  const opened = helps()
    .filter((help) => help.open)
    .map((help) => help.querySelector('summary').textContent);
  renderAll();
  helps().forEach((help) => {
    if (opened.includes(help.querySelector('summary').textContent)) help.open = true;
  });
  typed.forEach(([form, name, value]) => {
    const input = document.querySelector(`#${form} [name="${name}"]`);
    if (input) input.value = value;
  });
  scrollAreas.forEach((s, i) => {
    if ($(s) && scrolls[i]) $(s).scrollTop = scrolls[i];
  });
  const target = focused && document.querySelector(focused);
  if (target && target.offsetParent !== null) {
    target.focus({ preventScroll: true });
    try {
      if (caret?.[0] != null) target.setSelectionRange(...caret);
    } catch {}
  }
}
function renderAll() {
  renderedDay = today();
  const sidebarLists = orderedLists(state.lists, renderedDay);
  const isServer = state.view === 'server';
  const title = state.query
    ? tr('searchResults')
    : state.lists.find((l) => l.id === state.view)?.name || tr('tasks');
  const { active, done } = isServer
    ? { active: [], done: [] }
    : visibleTasks(state.tasks, {
        view: state.view,
        query: state.query,
        sort: state.sort,
      });
  const docTask =
    !isServer && state.doc ? state.tasks.find((t) => t.id === state.doc && t.kind === 'doc') : null;
  // The document may have been deleted or moved out of reach; fall back to the list.
  if (state.doc && !docTask) {
    state.doc = null;
    state.docDraft = null;
  }
  const selected = isServer || docTask ? null : state.tasks.find((t) => t.id === state.selected);
  const mainHtml = isServer
    ? serverSettings()
    : docTask
      ? docPage(docTask)
      : `<main><header><div class="heading"><button class="mobile-toggle" data-mobile aria-label="${tr('showLists')}">☰</button><div><h1>${esc(title)}</h1><p>${state.query ? tr('resultsFor', { query: esc(state.query) }) : tr('itemCount', { n: active.length })}</p></div></div><div class="toolbar"><label class="toolbar-sort"><span class="sr-only">${tr('sort')}</span><select id="sort" class="control">${Object.entries(
          sorts,
        )
          .map(([value, name]) => `<option value="${value}">${tr(name)}</option>`)
          .join(
            '',
          )}</select></label><button type="button" class="icon-button" data-menu aria-label="${tr('listMenu')}">•••</button>${state.menu ? `<div class="menu"><button type="button" data-toggle-done>${state.showDone ? tr('hideCompleted') : tr('showCompleted')}</button>${!state.query && state.lists.some((l) => l.id === state.view) ? `<button type="button" data-rename>${tr('renameList')}</button>` : ''}${!state.query && state.lists.some((l) => l.id === state.view) ? `<button type="button" class="danger" data-delete-list>${tr('deleteList')}</button>` : ''}</div>` : ''}</div></header><section class="task-list" aria-label="${tr('taskList')}">${active.map(row).join('')}${!active.length && !done.length ? (state.query ? `<div class="empty"><p>${tr('noMatches')}</p></div>` : `<div class="empty"><p>${tr('noItems')}</p><small>${tr('noItemsHint')}</small></div>`) : ''}${done.length ? `<button class="completed-toggle" data-toggle-done>${state.showDone ? '⌄' : '›'} ${tr('completed')} <small>${done.length}</small></button>${state.showDone ? done.map(row).join('') : ''}` : ''}</section>${composer()}</main>`;
  $('#app').innerHTML =
    `<aside class="sidebar ${state.mobile ? 'mobile-open' : ''}"><div class="brand"><span>✓</span> BEST TODO</div>${demo ? `<div class="demo-banner">${tr('demoBanner', { time: esc(new Date(demo.nextResetAt).toLocaleTimeString(dateLocale(), { hour: '2-digit', minute: '2-digit' })) })}</div>` : ''}<div class="search"><span class="search-icon" aria-hidden="true">⌕</span><input id="search" aria-label="${tr('searchTasks')}" placeholder="${tr('search')}" value="${esc(state.query)}" autocomplete="off" enterkeyhint="search">${state.query ? `<button type="button" class="icon-button" data-clear-search aria-label="${tr('clearSearch')}">×</button>` : ''}</div><nav>${
      state.lists.some((l) => l.pinned)
        ? `<div class="list-caption">${tr('pinned')}</div>${sidebarLists
            .filter((l) => l.pinned)
            .map(nav)
            .join('')}<div class="divider"></div>`
        : ''
    }<div class="list-caption">${tr('myLists')} <span>${state.lists.filter((l) => !l.pinned && !l.private).length}</span></div>${sidebarLists
      .filter((l) => !l.pinned && !l.private)
      .map(nav)
      .join('')}${
      privateStore.unlocked
        ? `<div class="divider"></div><div class="list-caption private-caption">${tr('privateLists')} <button type="button" class="icon-button" data-lock-private title="${tr('lockPrivate')}" aria-label="${tr('lockPrivate')}">🔒</button></div>${sidebarLists
            .filter((l) => !l.pinned && l.private)
            .map(nav)
            .join(
              '',
            )}<button class="new-list" data-new-private-list>＋ <span>${tr('newPrivateList')}</span></button>`
        : ''
    }</nav><button class="new-list" data-new-list>＋ <span>${tr('newList')}</span></button><button class="server-tab ${isServer ? 'active' : ''}" data-view="server"><span class="nav-icon server">⚙</span><span>${tr('serverSettings')}</span></button></aside>${state.mobile || selected ? `<div class="scrim ${state.mobile ? 'for-sidebar' : 'for-detail'}" data-scrim></div>` : ''}${mainHtml}${selected ? detail(selected) : ''}<dialog id="list-dialog"><form id="list-form" class="stack-form"><h2 id="dialog-title"></h2><label for="list-name">${tr('listName')}</label><input id="list-name" class="control" name="name" maxlength="100" required autocomplete="off"><div class="field-actions"><button type="button" class="btn" data-cancel>${tr('cancel')}</button><button class="save" type="submit">${tr('save')}</button></div></form></dialog>`;
  if ($('#sort')) $('#sort').value = state.sort;
  bind();
}
// Hands one list to another app: choose a format and kinds, then copy it or save a file.
function exportDialog(list) {
  const { active, done } = visibleTasks(state.tasks, { view: list.id, sort: state.sort });
  const items = [...active, ...done];
  const count = (kind) => items.filter((item) => (item.kind || 'task') === kind).length;
  const d = document.createElement('dialog');
  d.id = 'export-dialog';
  if (list.private) d.dataset.private = '';
  const option = (type, name, value, label, attributes = '') =>
    `<label class="check-option"><input type="${type}" name="${name}" value="${value}" ${attributes}> ${label}</label>`;
  d.innerHTML = `<form class="stack-form"><h2>${esc(tr('exportListTitle', { name: list.name }))}</h2>${list.private ? `<p class="field-hint">${tr('exportPrivateHint')}</p>` : ''}<fieldset><legend>${tr('exportFormat')}</legend>${option('radio', 'format', 'txt', tr('exportTxt'), 'checked')}${option('radio', 'format', 'csv', 'CSV')}${option('radio', 'format', 'tsv', 'TSV')}</fieldset><fieldset><legend>${tr('exportKinds')}</legend>${Object.entries(
    kindLabels,
  )
    .map(([kind, label]) =>
      option(
        'checkbox',
        'kind',
        kind,
        `${tr(label)} <small>${count(kind)}</small>`,
        count(kind) ? 'checked' : 'disabled',
      ),
    )
    .join(
      '',
    )}</fieldset>${option('checkbox', 'withKind', '1', tr('exportWithKind'))}<label>${tr('exportPreview')}<textarea class="control" data-export-text readonly wrap="off" rows="6" placeholder="${tr('exportNothing')}"></textarea></label><p class="field-hint" data-export-hint></p><div class="field-actions"><button type="button" class="btn" data-export-cancel>${tr('cancel')}</button><button type="button" class="btn" data-export-copy>${tr('exportCopy')}</button><button type="submit" class="save">${tr('exportSave')}</button></div></form>`;
  document.body.append(d);
  const form = d.querySelector('form');
  const preview = d.querySelector('[data-export-text]');
  const copy = d.querySelector('[data-export-copy]');
  let text = '';
  const update = () => {
    const format = form.elements.format.value;
    text = exportList(items, {
      format,
      kinds: new FormData(form).getAll('kind'),
      withKind: form.elements.withKind.checked,
    });
    preview.value = text;
    d.querySelector('[data-export-hint]').textContent = tr(
      { txt: 'exportTxtHint', csv: 'exportCsvHint', tsv: 'exportTsvHint' }[format],
    );
    copy.disabled = form.querySelector('.save').disabled = !text;
  };
  form.onchange = update;
  update();
  copy.onclick = () => {
    // The desktop app refuses the clipboard API, but not copying a selection.
    preview.select();
    const copied = document.execCommand('copy');
    if (copied) d.close();
    toast(tr(copied ? 'exportCopied' : 'exportCopyFailed'));
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    const format = form.elements.format.value;
    // Excel needs the mark to read CSV as UTF-8.
    downloadText(
      exportFileName(list.name, format),
      (format === 'csv' ? '\uFEFF' : '') + text,
      exportFormats[format].type,
    );
    d.close();
  };
  d.querySelector('[data-export-cancel]').onclick = () => d.close();
  d.onclose = () => d.remove();
  d.showModal();
}
function listDialog(list = null, appearance = false, secret = false) {
  const d = $('#list-dialog');
  const form = $('#list-form');
  $('#dialog-title').textContent = tr(
    appearance ? 'iconAndColor' : list ? 'renameList' : secret ? 'newPrivateList' : 'newList',
  );
  $('#list-name').value = list?.name || '';
  form.querySelector('.appearance-fields')?.remove();
  form.querySelector('.today-list-option')?.remove();
  form.querySelector('.meal-list-option')?.remove();
  $('#list-name').readOnly = false;
  if (!list && !secret) {
    const meal = document.createElement('label');
    meal.className = 'meal-list-option';
    meal.innerHTML = `<input type="checkbox" name="mealList"> ${tr('mealList')}`;
    form.insertBefore(meal, form.querySelector('.field-actions'));
  }
  if (!list) {
    const option = document.createElement('label');
    option.className = 'today-list-option';
    option.innerHTML = `<input type="checkbox" name="todayList"> ${tr('todayList')}`;
    form.insertBefore(option, form.querySelector('.field-actions'));
    let manualName = '';
    option.querySelector('input').onchange = (event) => {
      const input = $('#list-name');
      if (event.target.checked) {
        manualName = input.value;
        input.value = today().replaceAll('-', '/');
      } else input.value = manualName;
      input.readOnly = event.target.checked;
    };
  }
  if (appearance) {
    const fields = document.createElement('div');
    fields.className = 'appearance-fields';
    fields.innerHTML = `<label>${tr('icon')}<input class="control" name="icon" maxlength="8" value="${esc(list.icon)}" placeholder="${tr('noIcon')}" aria-label="${tr('iconHint')}"></label><div class="icon-presets"><button type="button" class="btn no-icon" data-icon="" aria-label="${tr('noIcon')}" title="${tr('noIcon')}">${tr('none')}</button>${['☰', '★', '♥', '●', '☀', '✓', '🏠', '💼', '🛒', '📚', '🎯'].map((icon) => `<button type="button" class="btn" data-icon="${icon}" aria-label="${icon}">${icon}</button>`).join('')}</div><label>${tr('color')}<input type="color" name="color" value="${esc(list.color)}"></label>`;
    form.insertBefore(fields, form.querySelector('.field-actions'));
    fields.querySelectorAll('[data-icon]').forEach(
      (b) =>
        (b.onclick = () => {
          form.elements.icon.value = b.dataset.icon;
        }),
    );
  }
  d.showModal();
  $('#list-name').focus();
  $('[data-cancel]').onclick = () => d.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    const data = { name: $('#list-name').value, ...(secret ? { private: true } : {}) };
    if (!list && form.elements.mealList?.checked) data.meal = true;
    if (!list && form.elements.todayList.checked) {
      data.listDate = today();
      data.name = data.listDate.replaceAll('-', '/');
    }
    if (appearance)
      Object.assign(data, { icon: form.elements.icon.value, color: form.elements.color.value });
    const save = form.querySelector('[type="submit"]');
    save.disabled = true;
    run(async () => {
      try {
        const result = await api(
          '/lists' + (list ? '/' + list.id : ''),
          list ? 'PATCH' : 'POST',
          data,
        );
        if (!list) {
          state.view = result.id;
          if (result.meal) state.mode = 'meal';
          state.query = '';
        }
        state.menu = false;
        d.close();
        await refresh();
      } finally {
        save.disabled = false;
      }
    });
  };
}
function deleteList(list) {
  if (!confirm(tr('confirmDeleteList', { name: list.name }))) return;
  run(async () => {
    await api('/lists/' + list.id, 'DELETE');
    state.selected = null;
    state.menu = false;
    await refresh();
  });
}
let closeListMenu = () => {};
function openListMenu(event, id) {
  event.preventDefault();
  closeListMenu();
  const list = state.lists.find((l) => l.id === id);
  const trigger = event.currentTarget;
  const menu = document.createElement('div');
  menu.className = 'menu list-context-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `<button role="menuitem" data-action="pin">${list.pinned ? tr('unpin') : tr('pin')}</button><button role="menuitem" data-action="appearance">${tr('setIconAndColor')}</button><button role="menuitem" data-action="rename">${tr('rename')}</button>${!list.private && serverSupports('meal-list') ? `<button role="menuitem" data-action="meal">${tr(list.meal ? 'unmakeMealList' : 'makeMealList')}</button>` : ''}<button role="menuitem" data-action="export">${tr('exportList')}</button><button role="menuitem" class="danger" data-action="delete">${tr('delete')}</button>`;
  document.body.append(menu);
  const rect = trigger.getBoundingClientRect();
  menu.style.left =
    Math.max(8, Math.min(event.clientX || rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top =
    Math.max(8, Math.min(event.clientY || rect.bottom, innerHeight - menu.offsetHeight - 8)) + 'px';
  const outside = (e) => {
    if (!menu.contains(e.target)) closeListMenu();
  };
  const keydown = (e) => {
    if (e.key === 'Escape' || e.key === 'Tab') {
      closeListMenu();
      trigger.focus();
    }
    if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      e.preventDefault();
      const buttons = [...menu.querySelectorAll('button')];
      const index = buttons.indexOf(document.activeElement);
      buttons[
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? buttons.length - 1
            : (index + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
      ].focus();
    }
  };
  closeListMenu = () => {
    menu.remove();
    document.removeEventListener('pointerdown', outside);
    document.removeEventListener('keydown', keydown);
    window.removeEventListener('resize', closeListMenu);
  };
  document.addEventListener('pointerdown', outside);
  document.addEventListener('keydown', keydown);
  window.addEventListener('resize', closeListMenu);
  menu.onclick = (e) => {
    const action = e.target.closest('[data-action]')?.dataset.action;
    if (!action) return;
    closeListMenu();
    trigger.focus();
    if (action === 'pin')
      run(async () => {
        await api('/lists/' + id, 'PATCH', { pinned: !list.pinned });
        await refresh();
      });
    if (action === 'export') exportDialog(list);
    if (action === 'meal')
      run(async () => {
        await api('/lists/' + id, 'PATCH', { meal: !list.meal });
        await refresh();
      });
    if (action === 'appearance' || action === 'rename') listDialog(list, action === 'appearance');
    if (action === 'delete') deleteList(list);
  };
  menu.querySelector('button').focus();
}
function bindListMenus() {
  closeListMenu();
  $('[data-new-list]').onclick = () => listDialog();
  document
    .querySelectorAll('[data-new-private-list]')
    .forEach((b) => (b.onclick = () => listDialog(null, false, true)));
  document.querySelectorAll('[data-lock-private]').forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          await flushPrivate();
          lockPrivate();
          toast(tr('privateLocked'));
        })),
  );
  if ($('[data-rename]'))
    $('[data-rename]').onclick = () => listDialog(state.lists.find((l) => l.id === state.view));
  if ($('[data-delete-list]'))
    $('[data-delete-list]').onclick = () =>
      deleteList(state.lists.find((l) => l.id === state.view));
  document.querySelectorAll('[data-list-id]').forEach((b) => {
    b.querySelector('.nav-icon').style.color = state.lists.find(
      (l) => l.id === b.dataset.listId,
    ).color;
    b.oncontextmenu = (e) => openListMenu(e, b.dataset.listId);
    b.onkeydown = (e) => {
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10'))
        openListMenu(e, b.dataset.listId);
    };
  });
  document
    .querySelectorAll('[data-list-options]')
    .forEach((b) => (b.onclick = (e) => openListMenu(e, b.dataset.listOptions)));
}
function bindVaultForms() {
  const submit = (selector, action) => {
    const form = $(selector);
    if (!form) return;
    form.onsubmit = (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      if ('confirm' in values && values.confirm !== values.password)
        return toast(tr('passwordMismatch'));
      // Sent passwords are not kept for the next redraw to put back.
      form.reset();
      const button = form.querySelector('[type="submit"]');
      button.disabled = true;
      run(async () => {
        try {
          await action(values);
        } catch (error) {
          // Someone else changed the keyring: read it again before the next try.
          if (error.message === tr('vaultChanged')) state.vault = undefined;
          throw error;
        } finally {
          button.disabled = false;
        }
      });
    };
  };
  submit('#vault-setup', async ({ password }) => {
    const created = await createVault(password);
    await vaultPut(created);
    await showRecoveryKey(created.recoveryKey);
    await openPrivate(created.key);
    toast(tr('privatePasswordSet'));
  });
  submit('#vault-unlock', async ({ password }) => {
    const { key } = await translated(unlockVault(state.vault.keyring, password));
    await openPrivate(key);
  });
  const change =
    (recovery) =>
    async ({ current, password }) => {
      const changed = await translated(
        changeSecret(state.vault.keyring, current, password, { recovery }),
      );
      await vaultPut(changed);
      await showRecoveryKey(changed.recoveryKey);
      if (!privateStore.unlocked) await openPrivate(changed.key);
      else render();
      toast(tr('privatePasswordChanged'));
    };
  submit('#vault-change', change(false));
  submit('#vault-recover', change(true));
}
// Stop a running voice session; the composer may be rebuilt underneath it. Words still
// on their way land in the draft unless discarded (the draft was just saved).
function stopVoice(discard = false) {
  if (!state.voice) return;
  const session = state.voice;
  state.voice = null;
  session.discarded = discard;
  session.stop();
}
function bind() {
  bindListMenus();
  if ($('#csv-form')) {
    $('[data-export-csv]').onclick = () =>
      run(async () => {
        // Private lists stay encrypted; the export holds only what the server can read.
        const [lists, tasks] = await Promise.all([remoteApi('/lists'), remoteApi(tasksPath)]);
        downloadText(`todo-${today()}.csv`, exportCsv(lists, tasks), 'text/csv');
      });
    $('#csv-form').elements.csv.onchange = (event) => {
      $('[data-file-name]').textContent = event.target.files[0]?.name || tr('noFileChosen');
    };
    $('#csv-form').onsubmit = (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('[type="submit"]');
      if (button.disabled) return;
      button.disabled = true;
      run(async () => {
        try {
          const file = form.elements.csv.files[0];
          if (!file) throw Error(tr('chooseCsv'));
          if (file.size > 5000000) throw Error(tr('csvTooLarge'));
          const items = importCsv(await file.text());
          if (!items.length) throw Error(tr('nothingToImport'));
          if (!confirm(tr('confirmImport', { n: items.length }))) return;
          const result = await api('/import', 'POST', { items });
          await refresh();
          toast(tr('imported', { n: result.imported }));
        } finally {
          button.disabled = false;
        }
      });
    };
  }
  if ($('[data-logout]'))
    $('[data-logout]').onclick = () =>
      run(async () => {
        try {
          await leaveServer();
          await api('/auth/logout', 'POST', {});
        } finally {
          showLogin();
        }
      });
  if ($('.task-list'))
    bindReordering($('.task-list'), state.sort === 'manual', async (id, targetId, position) => {
      await run(async () => {
        state.tasks = withoutPendingDelete(
          await api('/tasks/reorder?include=doc', 'POST', { id, targetId, position }),
        );
        render();
        document
          .querySelector('[data-item-id="' + id + '"] .task-content')
          ?.focus({ preventScroll: true });
        toast(tr('orderSaved'));
      });
    });
  document.querySelectorAll('[data-view]').forEach(
    (b) =>
      (b.onclick = () => {
        stopVoice();
        closeDetail();
        leaveDoc();
        if (b.dataset.view === 'server') state.checkedServerInfo = false;
        state.view = b.dataset.view;
        state.query = '';
        state.menu = false;
        state.mobile = false;
        render();
      }),
  );
  const search = $('#search');
  let composingSearch = false;
  const updateSearch = () => {
    if (state.query === search.value) return;
    const start = search.selectionStart;
    const end = search.selectionEnd;
    leaveDoc();
    state.query = search.value;
    render();
    $('#search').focus();
    $('#search').setSelectionRange(start, end);
  };
  search.addEventListener('compositionstart', () => {
    composingSearch = true;
  });
  search.addEventListener('compositionend', () => {
    composingSearch = false;
    updateSearch();
  });
  search.oninput = (e) => {
    if (!composingSearch && !e.isComposing) updateSearch();
  };
  if ($('[data-scrim]'))
    $('[data-scrim]').onclick = () => {
      if (state.mobile) state.mobile = false;
      else closeDetail();
      render();
    };
  if ($('[data-clear-search]'))
    $('[data-clear-search]').onclick = () => {
      state.query = '';
      render();
      $('#search')?.focus();
    };
  if (state.view === 'server') {
    // Re-read the server's build on each visit: it may have been updated while the app was open.
    if (!state.checkedServerInfo) {
      state.checkedServerInfo = true;
      run(async () => {
        serverInfo = await fetchServerInfo(backend);
        if (state.view === 'server') render();
      });
    }
    if (!state.sessionSettings && !state.loadingSessionSettings) {
      state.loadingSessionSettings = true;
      run(async () => {
        try {
          state.sessionSettings = await api('/auth/session');
        } finally {
          state.loadingSessionSettings = false;
          if (state.view === 'server') render();
        }
      });
    }
    if (serverSupports('passkey') && !state.passkeys && !state.loadingPasskeys) {
      state.loadingPasskeys = true;
      run(async () => {
        try {
          state.passkeys = await api('/auth/passkeys');
        } catch (error) {
          // Show an empty list rather than asking again on every render.
          state.passkeys = [];
          throw error;
        } finally {
          state.loadingPasskeys = false;
          if (state.view === 'server') render();
        }
      });
    }
    if (serverSupports('vault') && !demo && state.vault === undefined && !state.loadingVault) {
      state.loadingVault = true;
      run(async () => {
        try {
          const result = await api('/vault');
          state.vault = result.keyring ? result : null;
        } finally {
          state.loadingVault = false;
          if (state.view === 'server') render();
        }
      });
    }
    bindVaultForms();
    if ($('[data-add-passkey]'))
      $('[data-add-passkey]').onclick = () =>
        run(async () => {
          const { ticket } = await api('/auth/passkeys/ticket', 'POST', {});
          await startPasskey(backend, 'register', ticket);
        });
    document.querySelectorAll('[data-delete-passkey]').forEach(
      (button) =>
        (button.onclick = () =>
          run(async () => {
            const key = state.passkeys.find((item) => item.id === button.dataset.deletePasskey);
            if (!key || !confirm(tr('confirmDeletePasskey', { name: key.name }))) return;
            await api('/auth/passkeys/' + encodeURIComponent(key.id), 'DELETE');
            state.passkeys = await api('/auth/passkeys');
            render();
            toast(tr('passkeyDeleted'));
          })),
    );
    $('[data-mobile]').onclick = () => {
      state.mobile = !state.mobile;
      render();
    };
    $('#session-form').onsubmit = (e) => {
      e.preventDefault();
      run(async () => {
        state.sessionSettings = await api('/auth/session', 'PATCH', {
          sessionTtlHours: Number(new FormData(e.currentTarget).get('sessionTtlHours')),
        });
        render();
        toast(tr('sessionSaved'));
      });
    };
    $('[data-revoke-sessions]').onclick = () =>
      run(async () => {
        if (!confirm(tr('confirmRevoke'))) return;
        state.sessionSettings = await api('/auth/sessions/revoke', 'POST', {});
        render();
        toast(tr('revoked'));
      });
    $('#server-form').onsubmit = (e) => {
      e.preventDefault();
      const values = new FormData(e.currentTarget);
      sessionStorage.removeItem(serverProfileKey());
      localStorage.setItem(
        serverProfileKey(),
        JSON.stringify({
          name: values.get('name').trim(),
          logo: values.get('logo').trim().slice(0, 2).toUpperCase(),
        }),
      );
      render();
      toast(tr('workspaceSaved'));
    };
    $('[data-reset-server]').onclick = () => {
      localStorage.removeItem(serverProfileKey());
      sessionStorage.removeItem(serverProfileKey());
      render();
    };
    $('[data-change-server]').onclick = () =>
      run(async () => {
        await leaveServer();
        showLogin();
      });
    if ($('[data-check-updates]'))
      $('[data-check-updates]').onclick = () =>
        run(async () => {
          state.checkingUpdates = true;
          render();
          try {
            const { status, version } = await appShell.checkForUpdates();
            toast(tr(updateMessages[status] ?? 'updateFailed', { version }));
          } finally {
            state.checkingUpdates = false;
            if (state.view === 'server') render();
          }
        });
    if ($('[data-beta-updates]'))
      $('[data-beta-updates]').onchange = (event) =>
        run(async () => {
          const beta = event.target.checked;
          const saved = await appShell.setBetaUpdates(beta);
          state.appInfo.beta = saved === false ? !beta : beta;
          render();
        });
    $('#settings-language').onchange = (event) => {
      setLanguage(event.target.value);
      render();
    };
    return;
  }
  if ($('.doc-main')) return bindDoc();
  $('#sort').onchange = (e) => {
    state.sort = e.target.value;
    savePrefs();
    render();
  };
  document.querySelectorAll('[data-check]').forEach(
    (b) =>
      (b.onclick = () =>
        run(async () => {
          const id = b.dataset.check;
          const completed = !state.tasks.find((t) => t.id === id).completed;
          await patch(id, { completed });
          if (completed)
            toast(tr('markedComplete'), {
              label: tr('undo'),
              run: () => run(() => patch(id, { completed: false })),
            });
        })),
  );
  document.querySelectorAll('[data-open]').forEach(
    (b) =>
      (b.onclick = () => {
        if (state.tasks.find((t) => t.id === b.dataset.open)?.kind === 'doc')
          return openDoc(b.dataset.open);
        openDetail(b.dataset.open);
        render();
      }),
  );
  $('[data-menu]').onclick = () => {
    state.menu = !state.menu;
    render();
  };
  $('[data-mobile]').onclick = () => {
    state.mobile = !state.mobile;
    render();
  };
  document.querySelectorAll('[data-toggle-done]').forEach(
    (b) =>
      (b.onclick = () => {
        state.showDone = !state.showDone;
        state.menu = false;
        savePrefs();
        render();
      }),
  );
  document.querySelectorAll('[data-mode]').forEach(
    (b) =>
      (b.onclick = () => {
        stopVoice();
        state.mode = b.dataset.mode;
        render();
        document.querySelector('#add-form input, #add-form textarea')?.focus();
      }),
  );
  if ($('#new-task')) {
    $('#new-task').oninput = (e) => {
      state.drafts.task = e.target.value;
    };
    $('#new-task').onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!state.saving && !e.isComposing && e.keyCode !== 229) $('#add-form').requestSubmit();
      }
    };
  }
  if ($('#new-doc')) {
    $('#new-doc').oninput = (e) => {
      state.drafts.doc = e.target.value;
    };
    $('#new-doc').onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (!state.saving && !e.isComposing && e.keyCode !== 229) $('#add-form').requestSubmit();
      }
    };
  }
  if ($('#new-memo')) {
    $('#new-memo').oninput = (e) => {
      state.drafts.memo = e.target.value;
    };
    // Enter saves like the other modes; Shift + Enter inserts a line break.
    $('#new-memo').onkeydown = (e) => {
      if (
        e.key === 'Enter' &&
        !state.saving &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        !e.shiftKey
      ) {
        e.preventDefault();
        $('#add-form').requestSubmit();
      }
    };
  }
  // Voice input appends the spoken words to the matching draft; Enter confirms.
  if ($('[data-voice]')) {
    const voiceButton = $('[data-voice]');
    const voiceInput = $('#new-task') || $('#new-memo') || $('#new-doc');
    voiceButton.onclick = () => {
      if (state.voice) {
        stopVoice();
        voiceButton.setAttribute('aria-pressed', 'false');
        return;
      }
      const key =
        voiceInput.id === 'new-memo' ? 'memo' : voiceInput.id === 'new-doc' ? 'doc' : 'task';
      const lang = language() === 'ja' ? 'ja-JP' : 'en-US';
      const base = voiceInput.value;
      const separator = base && !/\s$/.test(base) && lang !== 'ja-JP' ? ' ' : '';
      // A stopped session may still deliver its last words, but never over a newer one.
      const session = {};
      const current = () => !state.voice || state.voice === session;
      session.stop = startVoice({
        lang,
        onText: (text) => {
          if (!current() || session.discarded) return;
          state.drafts[key] = base + separator + text;
          // Look the field up again in case a sync re-rendered the composer.
          const input = document.getElementById(voiceInput.id);
          if (input) input.value = state.drafts[key];
        },
        onEnd: (error) => {
          session.ended = true;
          if (!current()) return;
          state.voice = null;
          $('[data-voice]')?.setAttribute('aria-pressed', 'false');
          if (error === 'not-allowed' || error === 'service-not-allowed') toast(tr('voiceDenied'));
          else if (error) toast(tr('voiceFailed'));
          document.getElementById(voiceInput.id)?.focus();
        },
      });
      // The composer must not be re-rendered while the mic runs.
      if (!session.ended) {
        state.voice = session;
        voiceButton.setAttribute('aria-pressed', 'true');
      }
    };
  }
  if ($('#add-form [data-add-column]'))
    $('#add-form [data-add-column]').onclick = () => {
      if (state.drafts.cells.length >= 20) return;
      state.drafts.cells.push('');
      render();
      $('#add-form .cell-input:last-of-type input')?.focus();
    };
  document.querySelectorAll('#add-form [data-remove-column]').forEach(
    (button) =>
      (button.onclick = () => {
        if (state.drafts.cells.length <= 1) return;
        const index = Number(button.dataset.removeColumn);
        state.drafts.cells.splice(index, 1);
        render();
        document
          .querySelectorAll('#add-form input')
          [Math.min(index, state.drafts.cells.length - 1)]?.focus();
      }),
  );
  document.querySelectorAll('#add-form [data-cell-index]').forEach((input) => {
    input.oninput = () => {
      state.drafts.cells[Number(input.dataset.cellIndex)] = input.value;
    };
    input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        if (state.saving) return;
        if (e.altKey) {
          if (state.drafts.cells.length >= 20) return;
          state.drafts.cells.push('');
          render();
          $('#add-form .cell-input:last-of-type input')?.focus();
        } else $('#add-form').requestSubmit();
      }
    };
  });
  if ($('[data-meal-photo]')) {
    const input = $('[data-meal-photo]');
    if ($('[data-meal-draft]')) $('[data-meal-draft]').onclick = openMealDraft;
    $('[data-meal-ai]').onchange = (e) => (state.mealAi = e.target.checked);
    $('[data-meal-photo-button]').onclick = () => {
      if (!mealAiAvailable() || !state.mealAi || confirm(tr('mealConfirm'))) input.click();
    };
    input.onchange = () => {
      const file = input.files[0];
      input.value = '';
      if (file) recordMeal(file, state.mealAi && mealAiAvailable());
    };
  }
  $('#add-form').onsubmit = (e) => {
    e.preventDefault();
    if (state.saving || state.mode === 'meal') return;
    stopVoice(true);
    const mode = state.mode;
    const payload =
      mode === 'task' || mode === 'doc'
        ? { title: state.drafts[mode].trim() }
        : mode === 'memo'
          ? { note: state.drafts.memo.trim() }
          : { cells: [...state.drafts.cells] };
    if (
      ((mode === 'task' || mode === 'doc') && !payload.title) ||
      (mode === 'memo' && !payload.note) ||
      (mode === 'table' && !payload.cells.some((c) => c.trim()))
    ) {
      toast(tr('contentRequired'));
      return;
    }
    state.saving = true;
    $('#add-form')?.setAttribute('aria-busy', 'true');
    run(async () => {
      try {
        const smartView = !state.lists.some((l) => l.id === state.view);
        const task = await api('/tasks', 'POST', {
          ...payload,
          kind: mode,
          listId: smartView ? 'inbox' : state.view,
        });
        state.tasks.unshift(task);
        state.query = '';
        if (mode === 'table') state.drafts.cells = state.drafts.cells.map(() => '');
        else state.drafts[mode] = '';
      } finally {
        state.saving = false;
        render();
        document.querySelector('#add-form input, #add-form textarea')?.focus();
      }
    });
  };
  const t = state.tasks.find((t) => t.id === state.selected);
  if (!t) return;
  $('[data-close]').onclick = () => {
    closeDetail();
    render();
  };
  const draft = draftFor(t);
  for (const field of ['title', 'note']) {
    const input = $('#' + field);
    if (!input) continue;
    input.oninput = () => {
      draft[field] = input.value;
      autosaveDraft(field);
    };
    input.onchange = () => saveDraft(field);
  }
  if ($('#title-form'))
    $('#title-form').onsubmit = (e) => {
      e.preventDefault();
      saveDraft('title');
    };
  $('#note-form').onsubmit = (e) => e.preventDefault();
  $('#due').onchange = (e) => run(() => patch(t.id, { dueDate: e.target.value }));
  $('#move').onchange = (e) => run(() => moveTo(t.id, e.target.value));
  if ($('#step-form')) bindSteps(t);
  if ($('[data-docify]'))
    $('[data-docify]').onclick = () =>
      run(async () => {
        // Save pending title and note edits first so the document starts from them.
        await Promise.all(draftFields(t).map(saveDraft));
        await patch(t.id, { kind: 'doc' });
        closeDetail(false);
        openDoc(t.id);
      });
  if ($('#cells-form')) {
    const addColumn = () => {
      if (draft.cells.length >= 20) return;
      draft.cells.push('');
      render();
      $('#edit-cells .cell-input:last-of-type input')?.focus();
    };
    $('#cells-form').onsubmit = (e) => {
      e.preventDefault();
      saveDraft('cells');
    };
    $('#edit-cells [data-add-column]').onclick = addColumn;
    document.querySelectorAll('#edit-cells [data-cell-index]').forEach((input) => {
      input.oninput = () => {
        draft.cells[Number(input.dataset.cellIndex)] = input.value;
        autosaveDraft('cells');
      };
      input.onchange = () => saveDraft('cells');
      input.onkeydown = (e) => {
        if (e.key === 'Enter' && e.altKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          addColumn();
        }
      };
    });
    document.querySelectorAll('#edit-cells [data-remove-column]').forEach(
      (button) =>
        (button.onclick = () => {
          if (draft.cells.length <= 1) return;
          const index = Number(button.dataset.removeColumn);
          draft.cells.splice(index, 1);
          saveDraft('cells');
          render();
          document
            .querySelectorAll('#edit-cells input')
            [Math.min(index, draft.cells.length - 1)]?.focus();
        }),
    );
  }
  $('[data-delete-task]').onclick = () => deleteTask(t);
}
// Escape closes the innermost open layer; dialogs and the list menu handle their own.
document.addEventListener('keydown', (e) => {
  if (
    e.key !== 'Escape' ||
    e.defaultPrevented ||
    e.isComposing ||
    document.querySelector('dialog[open], .list-context-menu')
  )
    return;
  if (state.menu) state.menu = false;
  else if (state.mobile) state.mobile = false;
  else if (state.selected) closeDetail();
  else if (state.doc) return docBack();
  else return;
  render();
});
document.addEventListener('pointerdown', (e) => {
  if (state.menu && !e.target.closest('.toolbar')) {
    state.menu = false;
    render();
  }
});
$('#app').innerHTML = `<div class="loading">${tr('loading')}</div>`;
clientBuild.then((info) => {
  state.clientBuild = info;
  if (state.view === 'server' && token) render();
});
appShell
  ?.info()
  .then((info) => {
    state.appInfo = info;
    if (state.view === 'server') render();
  })
  .catch(() => {});
if (token && backend) {
  rememberBackend(backend);
  refresh().catch((error) => {
    showLogin();
    toast(error.message);
  });
} else showLogin();
// The passkey page answers through the web app's URL, the desktop app's loopback page or the
// Android app's link, depending on where it was opened from.
const passkeyReturn = takePasskeyReturn();
if (passkeyReturn) run(() => finishPasskey(passkeyReturn));
window.bestTodoDesktop?.onPasskeyResult?.((result) => run(() => finishPasskey(result)));
window.bestTodoPasskeyResult = (result) => run(() => finishPasskey(result));
const androidPasskey = window.AndroidApp?.takePasskeyResult?.();
if (androidPasskey) run(() => finishPasskey(JSON.parse(androidPasskey)));
