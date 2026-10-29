import http from 'node:http';
import { createMealEstimator } from './meal-estimate.js';
const estimateMeal = createMealEstimator();
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import {
  accountName,
  issueSession,
  login,
  authorize,
  logout,
  sessionSettings,
  setSessionTtlHours,
  revokeSessions,
  demoCredentials,
} from './auth.js';
import { seed } from './seed.js';
import { demoMode, demoLimits, startDemo } from './demo.js';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { entryKind, entryCells, noteLimit, completable } from './entry-validation.js';
import { apiError, describe, requestLanguage, serverError } from './messages.js';
import { buildInfo } from './build-info.js';
import { fetchOgp } from './ogp.js';
import { androidRedirect, createPasskeys } from './passkeys.js';
import { clientKey, rateLimiter } from './rate-limit.js';
import { createVault } from './vault.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR || path.join(root, 'data');
mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'todo.sqlite'));
db.exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, listId TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
title TEXT NOT NULL, completed INTEGER NOT NULL DEFAULT 0, important INTEGER NOT NULL DEFAULT 0,
myDay TEXT NOT NULL DEFAULT '', dueDate TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
steps TEXT NOT NULL DEFAULT '[]', createdAt TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS images (id TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL,
createdAt TEXT NOT NULL);
`);
const envSessionHours = process.env.AUTH_SESSION_TTL_HOURS || '24';
db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)').run('sessionTtlHours', envSessionHours);
setSessionTtlHours(
  db.prepare('SELECT value FROM settings WHERE key=?').get('sessionTtlHours').value,
);
// Additive migration keeps all existing tasks and notes intact.
const columns = db
  .prepare('PRAGMA table_info(tasks)')
  .all()
  .map((column) => column.name);
if (!columns.includes('kind'))
  db.exec("ALTER TABLE tasks ADD COLUMN kind TEXT NOT NULL DEFAULT 'task'");
if (!columns.includes('cells'))
  db.exec("ALTER TABLE tasks ADD COLUMN cells TEXT NOT NULL DEFAULT '[]'");
if (!columns.includes('sortOrder')) {
  db.exec('ALTER TABLE tasks ADD COLUMN sortOrder INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE tasks SET sortOrder=rowid');
}
const listColumns = db
  .prepare('PRAGMA table_info(lists)')
  .all()
  .map((c) => c.name);
for (const [name, definition] of Object.entries({
  pinned: 'INTEGER NOT NULL DEFAULT 0',
  listDate: "TEXT NOT NULL DEFAULT ''",
  icon: "TEXT NOT NULL DEFAULT '☰'",
  color: "TEXT NOT NULL DEFAULT '#6488d8'",
  meal: 'INTEGER NOT NULL DEFAULT 0',
})) {
  if (!listColumns.includes(name)) db.exec(`ALTER TABLE lists ADD COLUMN ${name} ${definition}`);
}
if (!db.prepare('SELECT id FROM lists LIMIT 1').get())
  db.prepare('INSERT INTO lists (id,name) VALUES (?, ?)').run('inbox', 'マイタスク');
if (process.env.SEED_DATA === 'true' && !demoMode) {
  if (process.env.NODE_ENV === 'production') throw new Error('Production seed is disabled');
  seed(db);
}
const nextDemoResetAt = demoMode ? startDemo(db) : null;
const build = buildInfo();
const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((v) => v.trim())
  .filter(Boolean)
  .map((v) => {
    try {
      return new URL(v).origin;
    } catch {
      return v.replace(/\/$/, '');
    }
  });
db.exec('UPDATE tasks SET sortOrder=rowid WHERE sortOrder=0');
// The WebAuthn user handle is random and kept, so passkeys survive a username change.
db.prepare('INSERT OR IGNORE INTO settings VALUES (?, ?)').run(
  'passkeyUserHandle',
  randomBytes(16).toString('base64url'),
);
const passkeys = createPasskeys(db, {
  username: accountName,
  userHandle: db.prepare('SELECT value FROM settings WHERE key=?').get('passkeyUserHandle').value,
  issueSession,
});
const vaultRoute = createVault(db, { fail, body, demoMode });
const passkeyPage = Object.fromEntries(
  ['index.html', 'page.js', 'page.css'].map((name) => [
    name,
    readFileSync(path.join(root, 'src', 'passkey-page', name)),
  ]),
);
const passkeyPageTypes = {
  'index.html': 'text/html; charset=utf-8',
  'page.js': 'text/javascript; charset=utf-8',
  'page.css': 'text/css; charset=utf-8',
};
// Passkeys are bound to the address people reach the backend at. Behind a proxy that is
// taken from X-Forwarded-Proto and Host unless PASSKEY_ORIGIN pins it.
function passkeySite(req) {
  let origin;
  try {
    if (process.env.PASSKEY_ORIGIN) origin = new URL(process.env.PASSKEY_ORIGIN).origin;
    else {
      const proto =
        String(req.headers['x-forwarded-proto'] || '')
          .split(',')[0]
          .trim() || (req.socket.encrypted ? 'https' : 'http');
      origin = new URL(`${proto}://${req.headers.host}`).origin;
    }
  } catch {
    fail(400, 'passkeyFailed');
  }
  return { origin, rpId: new URL(origin).hostname };
}
// Only the app's own pages may receive a login code: the configured frontend origins, and the
// Android app's scheme.
function passkeyReturn(redirectUri, state) {
  if (typeof state !== 'string' || !/^[\w-]{16,100}$/.test(state)) fail(400, 'passkeyRedirect');
  let url;
  try {
    url = new URL(redirectUri);
  } catch {
    fail(400, 'passkeyRedirect');
  }
  const web =
    ['http:', 'https:'].includes(url.protocol) &&
    allowedOrigins.includes(url.origin) &&
    !url.username &&
    !url.password;
  if ((!web && url.href !== androidRedirect) || url.hash) fail(400, 'passkeyRedirect');
  return (params) => {
    const target = new URL(url);
    for (const [key, value] of Object.entries({ ...params, passkey_state: state }))
      target.searchParams.set(key, value);
    return target.href;
  };
}
const decode = (row) =>
  row && {
    ...row,
    completed: !!row.completed,
    important: !!row.important,
    steps: JSON.parse(row.steps),
    cells: JSON.parse(row.cells),
  };
function fail(status, key, params) {
  throw apiError(status, key, params);
}
function cleanText(value, name, max = 500, empty = false) {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim()))
    fail(400, 'invalidField', { field: name });
  return value.trim();
}
// Markdown keeps leading indentation and blank lines, so a document body is stored as typed.
const cleanNote = (value, kind) =>
  kind === 'doc'
    ? (cleanText(value, 'note', noteLimit(kind), true), value)
    : cleanText(value, 'note', noteLimit(kind), kind !== 'memo');
function date(value) {
  if (value === '') return value;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    fail(400, 'invalidDate');
  return value;
}
async function body(req, maxBytes = 100000) {
  // Decode once at the end: a multi-byte character can be split across chunks.
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > maxBytes) fail(413, 'payloadTooLarge');
    parts.push(part);
  }
  try {
    const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!v || Array.isArray(v) || typeof v !== 'object') throw Error();
    return v;
  } catch {
    fail(400, 'invalidJson');
  }
}
// Images pasted into documents. The type comes from the file's own bytes, never the header,
// so nothing but these formats is ever served back.
const imageBytes = 10000000;
const imageTypes = [
  ['image/png', (b) => b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))],
  ['image/jpeg', (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['image/gif', (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1'))],
  [
    'image/webp',
    (b) =>
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP',
  ],
];
async function rawBody(req, maxBytes) {
  if (Number(req.headers['content-length']) > maxBytes) fail(413, 'payloadTooLarge');
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > maxBytes) fail(413, 'payloadTooLarge');
    parts.push(part);
  }
  return Buffer.concat(parts);
}
// Clients released before documents existed crash on unknown kinds, so they only see
// documents when they ask for them with ?include=doc.
const forClient = (url, rows) =>
  url.searchParams.get('include')?.split(',').includes('doc')
    ? rows
    : rows.filter((row) => row.kind !== 'doc');
// Document bodies can be long; other requests keep the small default limit.
const entryBodyBytes = 1000000;
function demoQuota(table, adding = 1) {
  if (!demoMode || !adding) return;
  if (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n + adding > demoLimits[table])
    fail(403, 'demoLimit');
}
// The demo's password is public, so link cards would let anyone make this server fetch pages.
const demoOgp = rateLimiter({ limit: 30, windowMs: 60000 });
function listExists(id) {
  if (!db.prepare('SELECT id FROM lists WHERE id=?').get(id)) fail(404, 'listNotFound');
}
export const server = http.createServer(async (req, res) => {
  const send = (status, data) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(data));
  };
  try {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const method = req.method;
    if (p.startsWith('/api/')) {
      res.setHeader('Vary', 'Origin');
      if (req.headers.origin) {
        if (!allowedOrigins.includes(req.headers.origin)) fail(403, 'originNotAllowed');
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader(
          'Access-Control-Allow-Headers',
          'Authorization, Content-Type, Accept-Language',
        );
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      }
      if (method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      if (p === '/api/health' && method === 'GET')
        return send(200, {
          status: 'ok',
          features: [
            'doc',
            'images',
            'ogp',
            'passkey',
            'vault',
            ...(process.env.OPENROUTER_API_KEY && !demoMode ? ['meal-ai'] : []),
          ],
          ...build,
        });
      if (p === '/api/demo' && method === 'GET') {
        if (!demoMode) fail(404, 'apiNotFound');
        return send(200, { ...demoCredentials, nextResetAt: nextDemoResetAt() });
      }
      if (p === '/api/auth/login' && method === 'POST') {
        const b = await body(req);
        return send(200, login(b.username, b.password, clientKey(req)));
      }
      if (p === '/api/auth/passkey/exchange' && method === 'POST')
        return send(200, passkeys.exchange(await body(req)));
      const token = authorize(req);
      if (p === '/api/auth/logout' && method === 'POST') {
        logout(token);
        return send(200, { loggedOut: true });
      }
      if (await vaultRoute(req, p, method, send)) return;
      if (p === '/api/auth/session' && method === 'GET') return send(200, sessionSettings(token));
      if (
        demoMode &&
        ((p === '/api/auth/session' && method === 'PATCH') ||
          (p === '/api/auth/sessions/revoke' && method === 'POST'))
      )
        fail(403, 'demoSessionLocked');
      if (p === '/api/auth/session' && method === 'PATCH') {
        const b = await body(req);
        const hours = Number(b.sessionTtlHours);
        if (!Number.isFinite(hours) || hours < 1 || hours > 24 * 365) fail(400, 'sessionTtlRange');
        db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(
          'sessionTtlHours',
          String(hours),
        );
        return send(200, setSessionTtlHours(hours));
      }
      if (p === '/api/auth/sessions/revoke' && method === 'POST')
        return send(200, revokeSessions(token));
      if (p === '/api/auth/passkeys' && method === 'GET') return send(200, passkeys.list());
      if (p === '/api/auth/passkeys/ticket' && method === 'POST') {
        if (demoMode) fail(403, 'passkeyDemo');
        return send(200, passkeys.ticket());
      }
      const pk = p.match(/^\/api\/auth\/passkeys\/([\w-]+)$/);
      if (pk && method === 'DELETE') {
        if (demoMode) fail(403, 'passkeyDemo');
        passkeys.remove(pk[1]);
        return send(200, { deleted: true });
      }
      if (p === '/api/meals/estimate' && method === 'POST') {
        if (demoMode) fail(403, 'demoSessionLocked');
        const image = await rawBody(req, 1500000);
        const type = imageTypes.find(([, matches]) => matches(image))?.[0];
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(type))
          fail(415, 'unsupportedImage');
        return send(200, await estimateMeal(image, type));
      }
      if (p === '/api/images' && method === 'POST') {
        const data = await rawBody(req, imageBytes);
        const type = imageTypes.find(([, matches]) => matches(data))?.[0];
        if (!type) fail(415, 'unsupportedImage');
        demoQuota('images');
        const id = randomUUID();
        db.prepare('INSERT INTO images (id,type,data,createdAt) VALUES (?,?,?,?)').run(
          id,
          type,
          data,
          new Date().toISOString(),
        );
        return send(201, { id, url: '/api/images/' + id, type, size: data.length });
      }
      const im = p.match(/^\/api\/images\/([\w-]+)$/);
      if (im && method === 'GET') {
        const image = db.prepare('SELECT type,data FROM images WHERE id=?').get(im[1]);
        if (!image) fail(404, 'imageNotFound');
        res.writeHead(200, {
          'Content-Type': image.type,
          'Content-Length': image.data.length,
          // Ids are never reused, so the bytes behind one never change.
          'Cache-Control': 'private, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'",
        });
        return res.end(image.data);
      }
      if (p === '/api/ogp' && method === 'GET') {
        if (demoMode) {
          const client = clientKey(req);
          if (demoOgp.blocked(client)) fail(429, 'tooManyAttempts');
          demoOgp.hit(client);
        }
        let target;
        try {
          target = new URL(url.searchParams.get('url'));
        } catch {
          fail(400, 'invalidUrl');
        }
        if (!/^https?:$/.test(target.protocol) || target.username || target.password)
          fail(400, 'invalidUrl');
        return send(
          200,
          await fetchOgp(target.href, requestLanguage(req.headers['accept-language'])),
        );
      }
      if (p === '/api/import' && method === 'POST') {
        const b = await body(req, 10000000);
        if (!Array.isArray(b.items) || !b.items.length || b.items.length > 10000)
          fail(400, 'importCount');
        const items = b.items.map((item, i) => {
          try {
            if (!item || typeof item !== 'object') fail(400, 'invalidItem');
            const list = cleanText(item.list, 'listName', 100);
            const kind = entryKind(item.kind);
            const cells = entryCells(item.cells, kind);
            const note = cleanNote(item.note, kind);
            const title =
              kind === 'memo'
                ? note.slice(0, 500)
                : kind === 'table'
                  ? cells.filter(Boolean).join(' | ').slice(0, 500)
                  : cleanText(item.title, 'title');
            if (
              typeof item.completed !== 'boolean' ||
              typeof item.important !== 'boolean' ||
              (!completable(kind) && item.completed)
            )
              fail(400, 'invalidFlags');
            if (!Array.isArray(item.steps) || item.steps.length > 100) fail(400, 'invalidSteps');
            const steps = item.steps.map((s) => {
              if (!s || typeof s.completed !== 'boolean') fail(400, 'invalidSteps');
              return {
                id: randomUUID(),
                title: cleanText(s.title, 'step'),
                completed: s.completed,
              };
            });
            return {
              ...item,
              list,
              kind,
              cells,
              note,
              title,
              steps,
              myDay: date(item.myDay),
              dueDate: date(item.dueDate),
            };
          } catch (e) {
            fail(400, 'importRow', { row: i + 2, cause: e });
          }
        });
        if (demoMode) {
          const names = new Set(
            db
              .prepare('SELECT name FROM lists')
              .all()
              .map((l) => l.name),
          );
          demoQuota('tasks', items.length);
          demoQuota('lists', new Set(items.map((i) => i.list).filter((n) => !names.has(n))).size);
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          const lists = new Map(
            db
              .prepare('SELECT * FROM lists ORDER BY rowid')
              .all()
              .map((l) => [l.name, l.id]),
          );
          let order = db.prepare('SELECT COALESCE(MAX(sortOrder),0) AS n FROM tasks').get().n;
          const insert = db.prepare(
            'INSERT INTO tasks (id,listId,title,note,kind,cells,steps,completed,important,myDay,dueDate,createdAt,sortOrder) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
          );
          for (const item of items) {
            if (!lists.has(item.list)) {
              const id = randomUUID();
              db.prepare('INSERT INTO lists (id,name) VALUES (?,?)').run(id, item.list);
              lists.set(item.list, id);
            }
            insert.run(
              randomUUID(),
              lists.get(item.list),
              item.title,
              item.note,
              item.kind,
              JSON.stringify(item.cells),
              JSON.stringify(item.steps),
              +item.completed,
              +item.important,
              item.myDay,
              item.dueDate,
              new Date().toISOString(),
              ++order,
            );
          }
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
        return send(201, { imported: items.length });
      }
      if (p === '/api/lists' && method === 'GET')
        return send(200, db.prepare('SELECT * FROM lists ORDER BY rowid').all());
      if (p === '/api/lists' && method === 'POST') {
        const b = await body(req);
        const listDate = 'listDate' in b ? date(b.listDate) : '';
        demoQuota('lists');
        const item = {
          id: randomUUID(),
          name: listDate ? listDate.replaceAll('-', '/') : cleanText(b.name, 'listName', 100),
        };
        db.prepare('INSERT INTO lists (id,name,listDate,meal) VALUES (?,?,?,?)').run(
          item.id,
          item.name,
          listDate,
          b.meal === true ? 1 : 0,
        );
        return send(201, db.prepare('SELECT * FROM lists WHERE id=?').get(item.id));
      }
      const lm = p.match(/^\/api\/lists\/([^/]+)$/);
      if (lm) {
        const id = lm[1];
        listExists(id);
        if (method === 'PATCH') {
          const b = await body(req);
          const next = { ...db.prepare('SELECT * FROM lists WHERE id=?').get(id) };
          if ('name' in b) next.name = cleanText(b.name, 'listName', 100);
          if ('icon' in b) next.icon = cleanText(b.icon, 'icon', 8, true);
          if ('color' in b) {
            if (typeof b.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(b.color))
              fail(400, 'invalidColor');
            next.color = b.color;
          }
          if ('pinned' in b) {
            if (typeof b.pinned !== 'boolean') fail(400, 'invalidPinned');
            next.pinned = Number(b.pinned);
          }
          db.prepare('UPDATE lists SET name=?,icon=?,color=?,pinned=? WHERE id=?').run(
            next.name,
            next.icon,
            next.color,
            next.pinned,
            id,
          );
          return send(200, next);
        }
        if (method === 'DELETE') {
          db.prepare('DELETE FROM lists WHERE id=?').run(id);
          return send(200, { deleted: true });
        }
      }
      if (p === '/api/tasks' && method === 'GET')
        return send(
          200,
          forClient(
            url,
            db.prepare('SELECT * FROM tasks ORDER BY sortOrder, rowid').all().map(decode),
          ),
        );
      if (p === '/api/tasks/reorder' && method === 'POST') {
        const b = await body(req);
        const id = cleanText(b.id, 'sourceId'),
          targetId = cleanText(b.targetId, 'targetId');
        if (!['before', 'after'].includes(b.position) || id === targetId)
          fail(400, 'invalidMoveTarget');
        const rows = db.prepare('SELECT * FROM tasks ORDER BY sortOrder, rowid').all();
        const source = rows.find((row) => row.id === id),
          target = rows.find((row) => row.id === targetId);
        if (!source || !target) fail(404, 'itemNotFound');
        if (source.completed !== target.completed) fail(400, 'reorderMixedCompletion');
        const ordered = rows.filter((row) => row.id !== id);
        ordered.splice(
          ordered.findIndex((row) => row.id === targetId) + (b.position === 'after' ? 1 : 0),
          0,
          source,
        );
        db.exec('BEGIN IMMEDIATE');
        try {
          const update = db.prepare('UPDATE tasks SET sortOrder=? WHERE id=?');
          ordered.forEach((row, i) => {
            row.sortOrder = i + 1;
            update.run(row.sortOrder, row.id);
          });
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        return send(200, forClient(url, ordered.map(decode)));
      }
      if (p === '/api/tasks' && method === 'POST') {
        const b = await body(req, entryBodyBytes);
        const listId = cleanText(b.listId, 'listId');
        listExists(listId);
        demoQuota('tasks');
        const kind = entryKind(b.kind),
          cells = entryCells(b.cells ?? [], kind);
        const note = cleanNote(b.note ?? '', kind);
        const title =
          kind === 'memo'
            ? note.slice(0, 500)
            : kind === 'table'
              ? cells.filter(Boolean).join(' | ').slice(0, 500)
              : cleanText(b.title, 'title');
        const id = randomUUID();
        db.prepare(
          'INSERT INTO tasks (id,listId,title,important,myDay,dueDate,createdAt,kind,cells,note) VALUES (?,?,?,?,?,?,?,?,?,?)',
        ).run(
          id,
          listId,
          title,
          b.important === true ? 1 : 0,
          date(b.myDay ?? ''),
          date(b.dueDate ?? ''),
          new Date().toISOString(),
          kind,
          JSON.stringify(cells),
          note,
        );
        // New entries go to the top. Stay below zero: sortOrder=0 is renumbered to rowid at startup.
        db.prepare(
          'UPDATE tasks SET sortOrder=(SELECT MIN(COALESCE(MIN(sortOrder),0),0)-1 FROM tasks) WHERE id=?',
        ).run(id);
        return send(201, decode(db.prepare('SELECT * FROM tasks WHERE id=?').get(id)));
      }
      const tm = p.match(/^\/api\/tasks\/([^/]+)$/);
      if (tm) {
        const id = tm[1];
        const old = decode(db.prepare('SELECT * FROM tasks WHERE id=?').get(id));
        if (!old) fail(404, 'taskNotFound');
        if (method === 'DELETE') {
          db.prepare('DELETE FROM tasks WHERE id=?').run(id);
          return send(200, { deleted: true });
        }
        if (method === 'PATCH') {
          const b = await body(req, entryBodyBytes);
          const next = { ...old };
          // A task becomes a document in place, keeping its note as the Markdown body.
          if ('kind' in b && b.kind !== old.kind) {
            if (old.kind !== 'task' || b.kind !== 'doc') fail(400, 'kindChange');
            next.kind = 'doc';
          }
          for (const key of Object.keys(b)) {
            if (key === 'kind') continue;
            else if (key === 'note') next.note = cleanNote(b.note, next.kind);
            else if (['title', 'listId'].includes(key)) next[key] = cleanText(b[key], key);
            else if (['completed', 'important'].includes(key)) {
              if (typeof b[key] !== 'boolean') fail(400, 'booleanRequired');
              next[key] = b[key];
            } else if (['dueDate', 'myDay'].includes(key)) next[key] = date(b[key]);
            else if (key === 'cells') next.cells = entryCells(b.cells, old.kind);
            else if (key === 'steps') {
              if (!Array.isArray(b.steps) || b.steps.length > 100) fail(400, 'invalidSteps');
              next.steps = b.steps.map((s) => {
                if (!s || typeof s.completed !== 'boolean') fail(400, 'invalidSteps');
                return {
                  id: cleanText(s.id, 'id', 100),
                  title: cleanText(s.title, 'step'),
                  completed: s.completed,
                };
              });
            } else fail(400, 'unsupportedField');
          }
          listExists(next.listId);
          if (next.kind === 'memo') {
            next.note = cleanText(next.note, 'note', 10000);
            next.title = next.note.slice(0, 500);
          }
          if (next.kind === 'table')
            next.title = next.cells.filter(Boolean).join(' | ').slice(0, 500);
          if (!completable(next.kind) && next.completed) fail(400, 'onlyTasksComplete');
          db.prepare(
            'UPDATE tasks SET kind=?,listId=?,title=?,completed=?,important=?,myDay=?,dueDate=?,note=?,steps=?,cells=? WHERE id=?',
          ).run(
            next.kind,
            next.listId,
            next.title,
            +next.completed,
            +next.important,
            next.myDay,
            next.dueDate,
            next.note,
            JSON.stringify(next.steps),
            JSON.stringify(next.cells),
            id,
          );
          return send(200, next);
        }
      }
      fail(404, 'apiNotFound');
    }
    if (p.startsWith('/passkey')) return await passkeyRoute(req, res, url, send);
    fail(404, 'apiNotFound');
  } catch (error) {
    if (!error.status) console.error(error);
    const lang = requestLanguage(req.headers['accept-language']);
    send(error.status || 500, {
      error: error.status ? describe(error, lang) : serverError(lang),
    });
  }
});
// The sign-in page for passkeys lives on the backend's origin; see src/passkeys.js.
async function passkeyRoute(req, res, url, send) {
  const p = url.pathname;
  const file = p === '/passkey' ? 'index.html' : p.match(/^\/passkey\/(page\.(?:js|css))$/)?.[1];
  if (file && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': passkeyPageTypes[file],
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy':
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'Referrer-Policy': 'no-referrer',
    });
    return res.end(passkeyPage[file]);
  }
  if (req.method !== 'POST' || !['/passkey/options', '/passkey/verify'].includes(p))
    fail(404, 'apiNotFound');
  const site = passkeySite(req);
  // Only the page above may run a ceremony; browsers always send Origin on a POST.
  if (req.headers.origin !== site.origin) fail(403, 'originNotAllowed');
  const b = await body(req, 50000);
  if (b.mode === 'register' && demoMode) fail(403, 'passkeyDemo');
  const back = passkeyReturn(b.redirectUri, b.state);
  if (p === '/passkey/options')
    return send(200, {
      publicKey: passkeys.options(b, site),
      cancelUrl: back({ passkey_error: 'cancelled' }),
    });
  if (b.mode === 'register') {
    passkeys.register(b, site);
    return send(200, { redirect: back({ passkey_result: 'registered' }) });
  }
  if (b.mode !== 'login') fail(400, 'passkeyFailed');
  return send(200, { redirect: back({ passkey_code: passkeys.authenticate(b, site) }) });
}
server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () =>
  console.log(`To Do: http://${process.env.HOST || '127.0.0.1'}:${server.address().port}`),
);
