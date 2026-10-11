import { exportCsv, importCsv } from './csv.js';
import { bindReordering } from './reorder.js';
import {
  escapeHtml as esc,
  today,
  tasksForView,
  visibleTasks,
  orderedLists,
  formatDue,
} from './task-utils.js';
import { t as tr, languages, language, setLanguage, initLanguage, dateLocale } from './i18n.js';
const $ = (s) => document.querySelector(s);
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
  drafts: { task: '', memo: '', cells: ['', ''] },
  // Unsaved detail-panel edits, kept across re-renders until they are saved.
  draft: null,
  saving: false,
  sessionSettings: null,
  loadingSessionSettings: false,
  // Version info from the desktop or Android app shell; null in a plain browser.
  appInfo: null,
  checkingUpdates: false,
};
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
let backend = initialLogin.backend || new URLSearchParams(location.search).get('backend') || '';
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
const serverProfileKey = () => 'serverProfile:' + backend;
function backendOrigin() {
  try {
    return new URL(backend).origin;
  } catch {
    return backend;
  }
}
function defaultServerName() {
  try {
    return new URL(backend).hostname.replace(/^www\./, '') || tr('defaultWorkspace');
  } catch {
    return tr('defaultWorkspace');
  }
}
function defaultServerLogo() {
  const name = defaultServerName();
  const parts = name.split(/[^a-zA-Z0-9一-龠ぁ-んァ-ヶ]+/).filter(Boolean);
  const logo = (
    parts.length > 1 ? parts.map((p) => p[0]).join('') : name.slice(0, 2)
  ).toUpperCase();
  return logo.slice(0, 2) || 'ME';
}
function serverProfile() {
  try {
    return {
      name: defaultServerName(),
      logo: defaultServerLogo(),
      ...JSON.parse(
        localStorage.getItem(serverProfileKey()) ||
          sessionStorage.getItem(serverProfileKey()) ||
          '{}',
      ),
    };
  } catch {
    return { name: defaultServerName(), logo: defaultServerLogo() };
  }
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
  state.drafts = { task: '', memo: '', cells: ['', ''] };
  state.sessionSettings = null;
  demo = null;
  demoChecked = false;
  clearTimeout(demoTimer);
  $('#app').innerHTML =
    `<form id="login-form" class="login-form stack-form">${languagePicker('login-language')}<h1>${tr('loginTitle')}</h1><label>${tr('backendUrl')}<input class="control" name="backend" type="url" inputmode="url" placeholder="https://api.example.com" value="${esc(backend)}" required autocomplete="url"></label><label>${tr('username')}<input class="control" name="username" autocomplete="username" required></label><label>${tr('password')}<input class="control" name="password" type="password" autocomplete="current-password" required></label><button class="save" type="submit">${tr('login')}</button><p class="field-hint">${tr('loginHint')}</p><p class="demo-hint" hidden></p></form>`;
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
    const hint = form.querySelector('.demo-hint');
    hint.textContent = tr('demoHint', info);
    hint.hidden = false;
  };
  $('#login-form').backend.onchange = fillDemo;
  $('#login-form [data-language]').onchange = (event) => {
    // Re-render in the new language without losing what was typed.
    const { backend: url, username, password } = $('#login-form').elements;
    const typed = [url.value, username.value, password.value];
    setLanguage(event.target.value);
    showLogin();
    const fields = $('#login-form').elements;
    [fields.backend.value, fields.username.value, fields.password.value] = typed;
    $('#login-language').focus();
  };
  if (backend) fillDemo();
  $('#login-form').onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    run(async () => {
      const values = new FormData(form);
      const url = new URL(values.get('backend'));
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
      backend = url.origin;
      const result = await api('/auth/login', 'POST', {
        username: values.get('username'),
        password: values.get('password'),
      });
      token = result.token;
      saveLogin(result.expiresAt);
      form.reset();
      await refresh();
    });
  };
}
async function api(path, method = 'GET', data) {
  const r = await fetch(backend + '/api' + path, {
    method,
    credentials: 'omit',
    redirect: 'error',
    headers: {
      'Accept-Language': language(),
      ...(data ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  const result = await r.json();
  if (!r.ok) {
    if (r.status === 401 && token) showLogin();
    throw Error(result.error);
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
  [state.lists, state.tasks] = await Promise.all([api('/lists'), api('/tasks')]);
  state.tasks = withoutPendingDelete(state.tasks);
  if (state.view !== 'server' && !state.lists.some((l) => l.id === state.view))
    state.view = state.lists[0]?.id || 'server';
  render();
}
async function patch(id, data) {
  const task = await api('/tasks/' + id, 'PATCH', data);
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
  run(() => api('/tasks/' + task.id, 'DELETE'));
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
  const value = field === 'cells' ? [...draft.cells] : draft[field];
  detailSaves = detailSaves.then(() =>
    run(async () => {
      const t = state.tasks.find((x) => x.id === draft.id);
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
    }),
  );
  return detailSaves;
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
addEventListener('pagehide', () => {
  const send = (path, method, data) =>
    fetch(backend + '/api' + path, {
      method,
      keepalive: true,
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: data ? JSON.stringify(data) : undefined,
    }).catch(() => {});
  if (!token) return;
  if (pendingDelete) send('/tasks/' + pendingDelete.task.id, 'DELETE');
  pendingDelete = null;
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
  task: { name: 'kindTask', icon: '✓' },
  memo: { name: 'kindMemo', icon: '≡' },
  table: { name: 'kindTable', icon: '▤' },
};
const kindName = (kind) => tr(modes[kind || 'task'].name);
function meta(t) {
  const list = state.query && state.lists.find((l) => l.id === t.listId);
  const parts = [
    list ? `<span class="list-badge">${esc(list.icon)} ${esc(list.name)}</span>` : '',
    t.dueDate
      ? `<span class="${t.dueDate < today() && !t.completed ? 'overdue' : ''}" title="${esc(t.dueDate)}">${esc(tr('dueBy', { date: formatDue(t.dueDate) }))}</span>`
      : '',
    t.steps.length
      ? `<span>${tr('stepProgress', { done: t.steps.filter((s) => s.completed).length, total: t.steps.length })}</span>`
      : '',
  ].filter(Boolean);
  return parts.length ? `<small class="meta">${parts.join('')}</small>` : '';
}
function row(t) {
  const kind = t.kind || 'task';
  const content =
    kind === 'table'
      ? `<span class="table-cells">${t.cells.map((cell, i) => `<span class="table-cell"><span>${esc(cell) || '—'}</span></span>`).join('')}</span>`
      : kind === 'memo'
        ? `<span class="memo-body">${esc(t.note)}</span>`
        : `<span>${esc(t.title)}</span>${t.note ? `<span class="inline-note">${esc(t.note)}</span>` : ''}`;
  return `<article data-item-id="${t.id}" data-completed="${t.completed}" class="task entry-${kind} ${t.completed ? 'done' : ''} ${state.selected === t.id ? 'selected' : ''}">${kind === 'task' ? `<button class="check ${t.completed ? 'checked' : ''}" data-check="${t.id}" aria-label="${t.completed ? tr('markIncomplete') : tr('markComplete')}">${t.completed ? '✓' : ''}</button>` : `<span class="entry-symbol" aria-label="${kindName(kind)}">${modes[kind].icon}</span>`}<button class="task-content" data-open="${t.id}" ${kind === 'table' ? `aria-label="${tr('editTableRow')}"` : ''}>${content}${meta(t)}</button></article>`;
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
  const mode = state.mode;
  const field =
    mode === 'task'
      ? `<input id="new-task" name="title" placeholder="${tr('addTask')}" autocomplete="off" maxlength="500" required aria-label="${tr('newTask')}" enterkeyhint="done" value="${esc(state.drafts.task)}">`
      : mode === 'memo'
        ? `<textarea id="new-memo" name="note" placeholder="${tr('addMemo')}" maxlength="10000" required aria-label="${tr('newMemo')}" rows="1">${esc(state.drafts.memo)}</textarea>`
        : `<div class="cell-inputs">${cellInputs(state.drafts.cells, 'new')}</div>`;
  return `<footer class="composer mode-${mode}"><div class="mode-switch" role="group" aria-label="${tr('inputMode')}">${Object.entries(
    modes,
  )
    .map(
      ([key, m]) =>
        `<button type="button" data-mode="${key}" class="mode-${key}" aria-pressed="${mode === key}"><span aria-hidden="true">${m.icon}</span>${tr(m.name)}</button>`,
    )
    .join(
      '<span class="mode-divider" aria-hidden="true"></span>',
    )}</div><form id="add-form" class="add-${mode}" aria-busy="${state.saving}">${field}</form></footer>`;
}
function tableEditor(cells) {
  return `<form id="cells-form" class="stack-form"><div id="edit-cells" class="edit-cells">${cellInputs(cells, 'edit', true)}</div></form>`;
}
function detail(t) {
  const kind = t.kind || 'task';
  const draft = draftFor(t);
  const titleField =
    kind === 'task'
      ? `<form id="title-form" class="stack-form"><label for="title">${tr('taskName')}</label><input id="title" class="control" name="title" maxlength="500" required autocomplete="off" enterkeyhint="done" value="${esc(draft.title)}"></form>`
      : '';
  const steps =
    kind === 'task'
      ? `<div class="steps"><p class="field-label">${tr('steps')}</p>${t.steps.map((s) => `<div class="step"><input type="checkbox" aria-label="${esc(s.title)}" data-step="${esc(s.id)}" ${s.completed ? 'checked' : ''}><span class="${s.completed ? 'strike' : ''}">${esc(s.title)}</span><button type="button" class="icon-button" data-remove-step="${esc(s.id)}" aria-label="${tr('removeStep')}">×</button></div>`).join('')}<form id="step-form" class="inline-add"><input class="control" name="step" placeholder="${tr('addStep')}" maxlength="500" required aria-label="${tr('newStep')}" autocomplete="off" enterkeyhint="done"><button class="save" type="submit">${tr('add')}</button></form></div>`
      : '';
  return `<aside class="detail entry-${kind}"><div class="detail-top"><span>${tr('entryDetails', { kind: kindName(kind) })}</span><button type="button" class="icon-button" data-close aria-label="${tr('closeDetails')}">✕</button></div>${kind === 'table' ? tableEditor(draft.cells) : titleField}${steps}<label class="field">${tr('dueDate')}<input class="control" type="date" id="due" value="${esc(t.dueDate)}"></label><label class="field">${tr('list')}<select class="control" id="move">${state.lists.map((l) => `<option value="${l.id}" ${l.id === t.listId ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></label><form id="note-form" class="stack-form"><label for="note">${tr('note')}</label><textarea id="note" class="control" name="note" placeholder="${tr('notePlaceholder')}" maxlength="10000" ${kind === 'memo' ? 'required' : ''}>${esc(draft.note)}</textarea></form><div class="detail-bottom"><small>${tr('createdAt', { date: new Date(t.createdAt).toLocaleDateString(dateLocale()) })}</small><button type="button" class="btn btn-danger" data-delete-task>${tr('deleteEntry', { kind: kindName(kind) })}</button></div></aside>`;
}
// The desktop preload and the Android WebView bridge expose the same two calls to the settings page.
const appShell =
  window.bestTodoDesktop ??
  (window.AndroidApp && {
    info: async () => JSON.parse(window.AndroidApp.info()),
    checkForUpdates: () =>
      new Promise((resolve) => {
        window.bestTodoAndroidUpdateResult = resolve;
        window.AndroidApp.checkForUpdates();
      }),
  });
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
  const appPanel = state.appInfo
    ? panel(
        tr('appPanel'),
        state.appInfo.updates ? tr('appDescription') : tr('updatesUnavailable'),
        `<dl class="info-list"><div><dt>${tr('appVersion')}</dt><dd>${esc(state.appInfo.version)}</dd></div></dl><div class="panel-actions"><button type="button" class="btn" data-check-updates ${state.appInfo.updates && !state.checkingUpdates ? '' : 'disabled'}>${state.checkingUpdates ? tr('checkingUpdates') : tr('checkUpdates')}</button></div>`,
      )
    : '';
  return `<main class="server-main"><header><div class="heading"><button class="mobile-toggle" data-mobile aria-label="${tr('showLists')}">☰</button><div><h1>${tr('serverSettings')}</h1><p>${tr('serverSettingsDescription')}</p></div></div></header><div class="server-panels">${workspace}${display}${appPanel}${connection}${sessions}${data}</div></main>`;
}
let renderedDay = today();
setInterval(() => {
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
const scrollAreas = ['.task-list', '.detail', '.sidebar nav', '.server-main'];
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
  renderAll();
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
  const selected = isServer ? null : state.tasks.find((t) => t.id === state.selected);
  const mainHtml = isServer
    ? serverSettings()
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
    }<div class="list-caption">${tr('myLists')} <span>${state.lists.filter((l) => !l.pinned).length}</span></div>${sidebarLists
      .filter((l) => !l.pinned)
      .map(nav)
      .join(
        '',
      )}</nav><button class="new-list" data-new-list>＋ <span>${tr('newList')}</span></button><button class="server-tab ${isServer ? 'active' : ''}" data-view="server"><span class="nav-icon server">⚙</span><span>${tr('serverSettings')}</span></button></aside>${state.mobile || selected ? `<div class="scrim ${state.mobile ? 'for-sidebar' : 'for-detail'}" data-scrim></div>` : ''}${mainHtml}${selected ? detail(selected) : ''}<dialog id="list-dialog"><form id="list-form" class="stack-form"><h2 id="dialog-title"></h2><label for="list-name">${tr('listName')}</label><input id="list-name" class="control" name="name" maxlength="100" required autocomplete="off"><div class="field-actions"><button type="button" class="btn" data-cancel>${tr('cancel')}</button><button class="save" type="submit">${tr('save')}</button></div></form></dialog>`;
  if ($('#sort')) $('#sort').value = state.sort;
  bind();
}
function listDialog(list = null, appearance = false) {
  const d = $('#list-dialog');
  const form = $('#list-form');
  $('#dialog-title').textContent = tr(
    appearance ? 'iconAndColor' : list ? 'renameList' : 'newList',
  );
  $('#list-name').value = list?.name || '';
  form.querySelector('.appearance-fields')?.remove();
  form.querySelector('.today-list-option')?.remove();
  $('#list-name').readOnly = false;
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
    fields.innerHTML = `<label>${tr('icon')}<input class="control" name="icon" maxlength="8" required value="${esc(list.icon)}" aria-label="${tr('iconHint')}"></label><div class="icon-presets">${['☰', '★', '♥', '●', '☀', '✓', '🏠', '💼', '🛒', '📚', '🎯', '✈️'].map((icon) => `<button type="button" class="btn" data-icon="${icon}" aria-label="${icon}">${icon}</button>`).join('')}</div><label>${tr('color')}<input type="color" name="color" value="${esc(list.color)}"></label>`;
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
    const data = { name: $('#list-name').value };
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
  menu.innerHTML = `<button role="menuitem" data-action="pin">${list.pinned ? tr('unpin') : tr('pin')}</button><button role="menuitem" data-action="appearance">${tr('setIconAndColor')}</button><button role="menuitem" data-action="rename">${tr('rename')}</button><button role="menuitem" class="danger" data-action="delete">${tr('delete')}</button>`;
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
    if (action === 'appearance' || action === 'rename') listDialog(list, action === 'appearance');
    if (action === 'delete') deleteList(list);
  };
  menu.querySelector('button').focus();
}
function bindListMenus() {
  closeListMenu();
  $('[data-new-list]').onclick = () => listDialog();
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
function bind() {
  bindListMenus();
  if ($('#csv-form')) {
    $('[data-export-csv]').onclick = () =>
      run(async () => {
        const [lists, tasks] = await Promise.all([api('/lists'), api('/tasks')]);
        const url = URL.createObjectURL(
          new Blob([exportCsv(lists, tasks)], { type: 'text/csv;charset=utf-8' }),
        );
        const link = document.createElement('a');
        link.href = url;
        link.download = `todo-${today()}.csv`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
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
          await api('/auth/logout', 'POST', {});
        } finally {
          showLogin();
        }
      });
  if ($('.task-list'))
    bindReordering($('.task-list'), state.sort === 'manual', async (id, targetId, position) => {
      await run(async () => {
        state.tasks = withoutPendingDelete(
          await api('/tasks/reorder', 'POST', { id, targetId, position }),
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
        closeDetail();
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
    $('[data-change-server]').onclick = () => showLogin();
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
    $('#settings-language').onchange = (event) => {
      setLanguage(event.target.value);
      render();
    };
    return;
  }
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
  $('#add-form').onsubmit = (e) => {
    e.preventDefault();
    if (state.saving) return;
    const mode = state.mode;
    const payload =
      mode === 'task'
        ? { title: state.drafts.task.trim() }
        : mode === 'memo'
          ? { note: state.drafts.memo.trim() }
          : { cells: [...state.drafts.cells] };
    if (
      (mode === 'task' && !payload.title) ||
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
  $('#move').onchange = (e) => run(() => patch(t.id, { listId: e.target.value }));
  if ($('#step-form'))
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
appShell
  ?.info()
  .then((info) => {
    state.appInfo = info;
    if (state.view === 'server') render();
  })
  .catch(() => {});
if (token && backend) {
  refresh().catch((error) => {
    showLogin();
    toast(error.message);
  });
} else showLogin();
