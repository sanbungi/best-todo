import { createHash, randomBytes, timingSafeEqual, randomUUID } from 'node:crypto';
import OAuth2Server from '@node-oauth/oauth2-server';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { entryKind, entryCells, noteLimit, completable } from './entry-validation.js';
import { clientKey, rateLimiter } from './rate-limit.js';
import { pageText } from './mcp-text.js';

const scopeSet = new Set(['read', 'create', 'update']);
const hash = (s) => createHash('sha256').update(s).digest('hex');
const randomToken = () => randomBytes(32).toString('base64url');
const safeEqual = (a, b) =>
  Buffer.byteLength(String(a)) === Buffer.byteLength(String(b)) &&
  timingSafeEqual(Buffer.from(String(a)), Buffer.from(String(b)));
const json = (res, status, value, headers = {}) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(JSON.stringify(value));
};
// formAction: extra CSP form-action sources. Browsers apply form-action to the redirect that
// follows a form POST, so the consent page must also allow the client's redirect URI.
const html = (res, status, value, formAction = []) => {
  const nonce = /<script nonce="([^"]+)"/.exec(value)?.[1];
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; ${nonce ? `script-src 'nonce-${nonce}';` : ''} connect-src 'self'; style-src 'unsafe-inline'; form-action ${["'self'", ...formAction].join(' ')}; base-uri 'none'; frame-ancestors 'none'`,
    // Not "no-referrer": under it browsers send `Origin: null` on the pages' form POSTs, which the
    // Origin checks reject. "same-origin" still keeps the query string from leaving this origin.
    'Referrer-Policy': 'same-origin',
  });
  res.end(value);
};
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const cookie = (req, name) =>
  String(req.headers.cookie || '')
    .split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${name}=`))
    ?.slice(name.length + 1) || '';
const readForm = async (req) => {
  const parts = [];
  let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > 16000) throw Error('too large');
    parts.push(p);
  }
  return new URLSearchParams(Buffer.concat(parts).toString('utf8'));
};
const readJson = async (req) => {
  const parts = [];
  let size = 0;
  for await (const p of req) {
    size += p.length;
    if (size > 12000) throw Error('too large');
    parts.push(p);
  }
  const v = JSON.parse(Buffer.concat(parts).toString('utf8'));
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Error('invalid json');
  return v;
};

/** MCP authorization, token service, and tools over the application's SQLite store. */
export function createMcp({
  db,
  login,
  logout,
  passkeys,
  cleanText,
  cleanNote,
  date,
  listExists,
  todoService,
  demoMode,
}) {
  db.exec(`CREATE TABLE IF NOT EXISTS mcp_codes (codeHash TEXT PRIMARY KEY, clientId TEXT NOT NULL, redirectUri TEXT NOT NULL, challenge TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL, username TEXT NOT NULL, grantId TEXT NOT NULL DEFAULT '', expiresAt INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mcp_grants (id TEXT PRIMARY KEY, clientId TEXT NOT NULL, username TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL, expiresAt INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mcp_tokens (tokenHash TEXT PRIMARY KEY, grantId TEXT NOT NULL REFERENCES mcp_grants(id), kind TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', expiresAt INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS mcp_browser_sessions (sidHash TEXT PRIMARY KEY, username TEXT NOT NULL, csrf TEXT NOT NULL, expiresAt INTEGER NOT NULL);`);
  const codeCols = db
    .prepare('PRAGMA table_info(mcp_codes)')
    .all()
    .map((r) => r.name);
  if (!codeCols.includes('grantId'))
    db.exec("ALTER TABLE mcp_codes ADD COLUMN grantId TEXT NOT NULL DEFAULT ''");
  const tokenCols = db
    .prepare('PRAGMA table_info(mcp_tokens)')
    .all()
    .map((r) => r.name);
  if (!tokenCols.includes('scope'))
    db.exec("ALTER TABLE mcp_tokens ADD COLUMN scope TEXT NOT NULL DEFAULT ''");
  const enabled = process.env.MCP_ENABLED === 'true' && !demoMode;
  if (process.env.MCP_ENABLED === 'true' && demoMode) console.warn('MCP is disabled in demo mode');
  const publicUrl = process.env.MCP_PUBLIC_URL || '';
  let canonical;
  if (enabled) {
    try {
      canonical = new URL(publicUrl);
    } catch {
      throw new Error('MCP_PUBLIC_URL must be an absolute public MCP endpoint URL');
    }
    if (
      !['https:', 'http:'].includes(canonical.protocol) ||
      canonical.username ||
      canonical.password ||
      canonical.search ||
      canonical.hash ||
      canonical.pathname !== '/mcp'
    )
      throw new Error('MCP_PUBLIC_URL must be the canonical /mcp endpoint URL');
    if (
      canonical.protocol === 'http:' &&
      !['localhost', '127.0.0.1', '[::1]'].includes(canonical.hostname)
    )
      throw new Error('MCP_PUBLIC_URL must use HTTPS except on loopback');
  }
  let clients = [];
  if (enabled) {
    try {
      clients = JSON.parse(process.env.MCP_CLIENTS_JSON || '[]');
    } catch {
      throw new Error('MCP_CLIENTS_JSON must be valid JSON');
    }
    if (!Array.isArray(clients) || !clients.length)
      throw new Error('MCP_CLIENTS_JSON must configure at least one preregistered client');
    const ids = new Set();
    for (const c of clients) {
      if (
        !c ||
        typeof c.client_id !== 'string' ||
        !/^[\w.-]{1,100}$/.test(c.client_id) ||
        ids.has(c.client_id) ||
        typeof c.client_name !== 'string' ||
        !Array.isArray(c.redirect_uris) ||
        !c.redirect_uris.length ||
        c.redirect_uris.some((u) => typeof u !== 'string' || u.length > 2048)
      )
        throw new Error('Invalid MCP client registration');
      c.token_endpoint_auth_method ||= 'none';
      if (
        !['none', 'client_secret_post', 'client_secret_basic'].includes(
          c.token_endpoint_auth_method,
        ) ||
        (c.token_endpoint_auth_method !== 'none' &&
          (typeof c.client_secret !== 'string' || c.client_secret.length < 32))
      )
        throw new Error(`Invalid token authentication method for MCP client ${c.client_id}`);
      ids.add(c.client_id);
      for (const uri of c.redirect_uris) {
        let u;
        try {
          u = new URL(uri);
        } catch {
          throw new Error(`Invalid redirect URI for MCP client ${c.client_id}`);
        }
        const loopback =
          u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
        if (u.username || u.password || u.hash || !(u.protocol === 'https:' || loopback))
          throw new Error(`Unsafe redirect URI for MCP client ${c.client_id}`);
      }
    }
  }
  const clientById = (id) => clients.find((c) => c.client_id === id);
  const exactRedirect = (client, uri) =>
    typeof uri === 'string' && client?.redirect_uris.includes(uri);
  const mcpRequests = rateLimiter({
    limit: 120,
    windowMs: 60_000,
    blockMs: 60_000,
    maxClients: 10_000,
  });
  const mcpAuthFlows = rateLimiter({
    limit: 20,
    windowMs: 60_000,
    blockMs: 60_000,
    maxClients: 10_000,
  });
  const mcpConnectionVisits = rateLimiter({
    limit: 15,
    windowMs: 60_000,
    blockMs: 60_000,
    maxClients: 10_000,
  });
  let lastCleanup = 0;
  function cleanup(now = Date.now()) {
    if (now - lastCleanup < 300_000) return;
    db.prepare('DELETE FROM mcp_browser_sessions WHERE expiresAt<=?').run(now);
    db.prepare('DELETE FROM mcp_codes WHERE expiresAt<=?').run(now);
    db.prepare(
      'DELETE FROM mcp_tokens WHERE expiresAt<=? AND grantId IN (SELECT id FROM mcp_grants WHERE expiresAt<=?)',
    ).run(now, now);
    db.prepare(
      'DELETE FROM mcp_grants WHERE expiresAt<=? AND NOT EXISTS (SELECT 1 FROM mcp_tokens WHERE grantId=mcp_grants.id)',
    ).run(now);
    lastCleanup = now;
  }
  function allowRequest(req, res) {
    cleanup();
    const key = clientKey(req);
    if (mcpRequests.blocked(key)) {
      json(res, 429, { error: 'too_many_requests' });
      return false;
    }
    mcpRequests.hit(key);
    return true;
  }
  function audit(event, details = {}) {
    console.info(
      JSON.stringify({ component: 'mcp', event, at: new Date().toISOString(), ...details }),
    );
  }
  function rotateBrowserSession(res, oldSid, username) {
    const sid = randomToken();
    const csrf = randomToken();
    db.prepare('DELETE FROM mcp_browser_sessions WHERE sidHash=?').run(hash(oldSid));
    db.prepare(
      'INSERT INTO mcp_browser_sessions(sidHash,username,csrf,expiresAt) VALUES(?,?,?,?)',
    ).run(hash(sid), username, csrf, Date.now() + 86400000);
    res.setHeader(
      'Set-Cookie',
      `mcp_sid=${sid}; HttpOnly; SameSite=Lax; Path=/mcp; Max-Age=86400${canonical.protocol === 'https:' ? '; Secure' : ''}`,
    );
    return { sid, csrf };
  }

  function oauthFor(resource) {
    const model = {
      async getClient(id, secret) {
        const c = clientById(id);
        if (!c) return false;
        if (
          secret != null &&
          (c.token_endpoint_auth_method === 'client_secret_basic' ||
            c.token_endpoint_auth_method === 'client_secret_post')
        ) {
          if (
            typeof secret !== 'string' ||
            !c.client_secret ||
            Buffer.byteLength(secret) !== Buffer.byteLength(c.client_secret) ||
            !timingSafeEqual(Buffer.from(secret), Buffer.from(c.client_secret))
          )
            return false;
        }
        return {
          id,
          redirectUris: c.redirect_uris,
          grants: ['authorization_code', 'refresh_token'],
          accessTokenLifetime: 900,
          refreshTokenLifetime: 30 * 86400,
        };
      },
      async validateRedirectUri(uri, c) {
        return exactRedirect(clientById(c.id), uri);
      },
      async validateScope(user, c, requested) {
        const list = requested?.length ? requested : ['read'];
        return list.every((s) => scopeSet.has(s)) ? [...new Set(list)] : false;
      },
      async generateAccessToken() {
        return randomToken();
      },
      async generateRefreshToken() {
        return randomToken();
      },
      async saveAuthorizationCode(code, client, user) {
        const grantId = randomUUID();
        db.prepare(
          'INSERT INTO mcp_grants(id,clientId,username,scope,resource,expiresAt) VALUES(?,?,?,?,?,?)',
        ).run(
          grantId,
          client.id,
          user.username,
          code.scope.join(' '),
          resource,
          Date.now() + 365 * 86400000,
        );
        db.prepare(
          'INSERT INTO mcp_codes(codeHash,clientId,redirectUri,challenge,scope,resource,username,grantId,expiresAt) VALUES(?,?,?,?,?,?,?,?,?)',
        ).run(
          hash(code.authorizationCode),
          client.id,
          code.redirectUri,
          code.codeChallenge,
          code.scope.join(' '),
          resource,
          user.username,
          grantId,
          +code.expiresAt,
        );
        audit('authorization_code_issued', { clientId: client.id, grantId, scope: code.scope });
        return { ...code, client, user: { ...user, grantId } };
      },
      async getAuthorizationCode(code) {
        const r = db.prepare('SELECT * FROM mcp_codes WHERE codeHash=?').get(hash(code));
        if (!r || r.used || r.expiresAt <= Date.now()) return false;
        return {
          authorizationCode: code,
          expiresAt: new Date(r.expiresAt),
          redirectUri: r.redirectUri,
          scope: r.scope.split(' '),
          codeChallenge: r.challenge,
          codeChallengeMethod: 'S256',
          client: { id: r.clientId },
          user: { username: r.username, grantId: r.grantId },
        };
      },
      async revokeAuthorizationCode(code) {
        const r = db
          .prepare('UPDATE mcp_codes SET used=1 WHERE codeHash=? AND used=0')
          .run(hash(code.authorizationCode));
        return r.changes === 1;
      },
      async saveToken(token, client, user) {
        if (!user?.grantId) return false;
        const grant = db
          .prepare('SELECT * FROM mcp_grants WHERE id=? AND revoked=0 AND expiresAt>?')
          .get(user.grantId, Date.now());
        if (
          !grant ||
          grant.clientId !== client.id ||
          grant.resource !== resource ||
          grant.username !== user.username
        )
          return false;
        const tokenScope = (token.scope || grant.scope.split(' ')).join(' ');
        db.prepare(
          'INSERT INTO mcp_tokens(tokenHash,grantId,kind,scope,expiresAt) VALUES(?,?,?,?,?)',
        ).run(hash(token.accessToken), grant.id, 'access', tokenScope, +token.accessTokenExpiresAt);
        if (token.refreshToken)
          db.prepare(
            'INSERT INTO mcp_tokens(tokenHash,grantId,kind,scope,expiresAt) VALUES(?,?,?,?,?)',
          ).run(
            hash(token.refreshToken),
            grant.id,
            'refresh',
            tokenScope,
            +token.refreshTokenExpiresAt,
          );
        audit('token_issued', {
          clientId: client.id,
          grantId: grant.id,
          scope: tokenScope,
          refreshToken: !!token.refreshToken,
        });
        return { ...token, client, user };
      },
      async getAccessToken(value) {
        const row = db
          .prepare(
            `SELECT t.*,g.clientId,g.username,g.resource,g.expiresAt AS grantExpiresAt,g.revoked AS grantRevoked FROM mcp_tokens t JOIN mcp_grants g ON g.id=t.grantId WHERE t.tokenHash=?`,
          )
          .get(hash(value));
        if (
          !row ||
          row.kind !== 'access' ||
          row.revoked ||
          row.grantRevoked ||
          row.expiresAt <= Date.now() ||
          row.grantExpiresAt <= Date.now() ||
          row.resource !== resource
        )
          return false;
        return {
          accessToken: value,
          accessTokenExpiresAt: new Date(row.expiresAt),
          scope: row.scope.split(' '),
          client: { id: row.clientId },
          user: { username: row.username, grantId: row.grantId },
        };
      },
      async getRefreshToken(value) {
        const row = db
          .prepare(
            `SELECT t.*,g.clientId,g.username,g.resource,g.expiresAt AS grantExpiresAt,g.revoked AS grantRevoked FROM mcp_tokens t JOIN mcp_grants g ON g.id=t.grantId WHERE t.tokenHash=?`,
          )
          .get(hash(value));
        if (!row || row.kind !== 'refresh') return false;
        if (
          row.revoked ||
          row.grantRevoked ||
          row.expiresAt <= Date.now() ||
          row.grantExpiresAt <= Date.now() ||
          row.resource !== resource
        ) {
          if (row.revoked && !row.grantRevoked) revokeGrant(row.grantId);
          return false;
        }
        return {
          refreshToken: value,
          refreshTokenExpiresAt: new Date(row.expiresAt),
          scope: row.scope.split(' '),
          client: { id: row.clientId },
          user: { username: row.username, grantId: row.grantId },
        };
      },
      async revokeToken(token) {
        const tokenHash = hash(token.refreshToken);
        const result = db
          .prepare(
            "UPDATE mcp_tokens SET revoked=1 WHERE tokenHash=? AND kind='refresh' AND revoked=0",
          )
          .run(tokenHash);
        if (result.changes !== 1) {
          const row = db.prepare('SELECT grantId FROM mcp_tokens WHERE tokenHash=?').get(tokenHash);
          if (row) {
            audit('refresh_token_reuse_detected', { grantId: row.grantId });
            revokeGrant(row.grantId);
          }
          return false;
        }
        return true;
      },
      async verifyScope(token, requested) {
        return requested.every((s) => token.scope.includes(s));
      },
    };
    return new OAuth2Server({
      model,
      requirePKCE: true,
      alwaysIssueNewRefreshToken: true,
      requireClientAuthentication: { authorization_code: false, refresh_token: false },
    });
  }
  function revokeGrant(id) {
    const grant = db.prepare('SELECT clientId FROM mcp_grants WHERE id=?').get(id);
    db.prepare('UPDATE mcp_grants SET revoked=1 WHERE id=?').run(id);
    db.prepare('UPDATE mcp_tokens SET revoked=1 WHERE grantId=?').run(id);
    if (grant) audit('grant_revoked', { clientId: grant.clientId, grantId: id });
  }

  function metadata(req, res, path) {
    const base = new URL(canonical.href);
    base.pathname = '/';
    if (path === '/.well-known/oauth-protected-resource') {
      json(res, 200, {
        resource: canonical.href,
        authorization_servers: [base.origin],
        bearer_methods_supported: ['header'],
        scopes_supported: ['read', 'create', 'update'],
      });
      return true;
    }
    json(res, 200, {
      issuer: base.origin,
      authorization_endpoint: new URL('/mcp/authorize', base).href,
      token_endpoint: new URL('/mcp/token', base).href,
      revocation_endpoint: new URL('/mcp/revoke', base).href,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      authorization_response_iss_parameter_supported: true,
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
      scopes_supported: ['read', 'create', 'update'],
    });
    return true;
  }
  function oauthError(res, status, error, description = undefined) {
    json(res, status, { error, ...(description ? { error_description: description } : {}) });
  }
  function invalidRedirect(res, redirect, state = '') {
    let u;
    try {
      u = new URL(redirect);
    } catch {
      return oauthError(res, 400, 'invalid_request');
    }
    u.searchParams.set('error', 'invalid_request');
    if (state) u.searchParams.set('state', state);
    u.searchParams.set('iss', new URL(canonical.href).origin);
    return redirectTo(res, u.href);
  }
  function redirectTo(res, location) {
    res.writeHead(302, {
      Location: location,
      'Cache-Control': 'no-store',
      'Referrer-Policy': 'no-referrer',
    });
    res.end();
  }

  async function authorizeRoute(req, res, url) {
    const text = pageText(req);
    let posted;
    if (req.method === 'POST') {
      try {
        posted = await readForm(req);
      } catch {
        return oauthError(res, 400, 'invalid_request');
      }
    }
    const p = req.method === 'POST' ? posted : url.searchParams;
    const client = clientById(p.get('client_id'));
    const redirect = p.get('redirect_uri');
    if (!client || !exactRedirect(client, redirect))
      return oauthError(res, 400, 'invalid_request', 'Unknown client or redirect URI');
    const state = p.get('state') || '';
    if (
      p.get('response_type') !== 'code' ||
      !state ||
      Buffer.byteLength(state) > 1024 ||
      !/^[\x21-\x7e]{1,1024}$/.test(state) ||
      p.get('resource') !== canonical.href ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(p.get('code_challenge') || '') ||
      p.get('code_challenge_method') !== 'S256'
    )
      return invalidRedirect(res, redirect, state);
    const requested =
      req.method === 'POST'
        ? [...new Set(p.getAll('requested_scope'))]
        : (p.get('scope') || 'read').split(/\s+/).filter(Boolean);
    if (!requested.length || requested.some((s) => !scopeSet.has(s)))
      return invalidRedirect(res, redirect, state);
    const sid = cookie(req, 'mcp_sid');
    const browser =
      sid &&
      db
        .prepare('SELECT * FROM mcp_browser_sessions WHERE sidHash=? AND expiresAt>?')
        .get(hash(sid), Date.now());
    const allFields = [...p]
      .filter(([k]) => k !== 'csrf' && k !== 'decision')
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
      .join('');
    const fields = [...p]
      .filter(([k]) => !['csrf', 'decision', 'scope'].includes(k))
      .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
      .join('');
    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin !== new URL(canonical.href).origin)
        return oauthError(res, 403, 'access_denied', 'Origin check failed');
      const csrf = p.get('csrf') || '';
      if (!browser || !browser.username || !safeEqual(browser.csrf, csrf))
        return oauthError(res, 403, 'access_denied');
      if (p.get('decision') === 'deny') {
        const target = new URL(redirect);
        target.searchParams.set('error', 'access_denied');
        target.searchParams.set('state', state);
        target.searchParams.set('iss', new URL(canonical.href).origin);
        return redirectTo(res, target.href);
      }
      if (p.get('decision') !== 'approve') return oauthError(res, 403, 'access_denied');
      const granted = requestedScopes(p);
      if (!granted.length || granted.some((s) => !requested.includes(s)))
        return oauthError(res, 400, 'invalid_scope');
      const query = Object.fromEntries(
        [...p].filter(([k]) => !['csrf', 'decision', 'scope'].includes(k)),
      );
      query.scope = granted.join(' ');
      const request = new OAuth2Server.Request({ headers: {}, method: 'GET', query });
      const oauth = oauthFor(canonical.href);
      try {
        const code = await oauth.authorize(request, new OAuth2Server.Response(), {
          requirePKCE: true,
          authenticateHandler: { handle: async () => ({ username: browser.username }) },
        });
        const target = new URL(redirect);
        target.searchParams.set('code', code.authorizationCode);
        target.searchParams.set('state', state);
        target.searchParams.set('iss', new URL(canonical.href).origin);
        return redirectTo(res, target.href);
      } catch (error) {
        return invalidRedirect(res, redirect, state);
      }
    }
    if (!browser) {
      const csrf = randomToken();
      const sidNew = randomToken();
      db.prepare(
        'INSERT INTO mcp_browser_sessions(sidHash,username,csrf,expiresAt) VALUES(?,?,?,?)',
      ).run(hash(sidNew), '', csrf, Date.now() + 10 * 60 * 1000);
      const secure = canonical.protocol === 'https:' ? '; Secure' : '';
      res.setHeader(
        'Set-Cookie',
        `mcp_sid=${sidNew}; HttpOnly; SameSite=Lax; Path=/mcp; Max-Age=600${secure}`,
      );
      const returnTo = `/mcp/authorize?${new URLSearchParams(p)}`;
      return html(
        res,
        200,
        page(
          `<h1>${text.loginTitle}</h1><p>${text.loginLead}</p><form data-browser-login data-return-to="${esc(returnTo)}" method="post" action="/mcp/login"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="sid" value="${esc(sidNew)}">${allFields}<label>${text.username}<input name="username" autocomplete="username" required></label><label>${text.password}<input type="password" name="password" autocomplete="current-password" required></label><button>${text.loginAndReview}</button></form><button type="button" id="passkey-login">${text.passkeyLogin}</button><p id="passkey-status" role="status"></p><script nonce="{{NONCE}}">{{PASSKEY_SCRIPT}}</script>`,
          text,
        ),
      );
    }
    if (!browser.username) {
      const returnTo = `/mcp/authorize?${new URLSearchParams(p)}`;
      return html(
        res,
        200,
        page(
          `<h1>${text.loginTitle}</h1><p>${text.loginLead}</p><form data-browser-login data-return-to="${esc(returnTo)}" method="post" action="/mcp/login"><input type="hidden" name="csrf" value="${esc(browser.csrf)}"><input type="hidden" name="sid" value="${esc(sid)}">${allFields}<label>${text.username}<input name="username" autocomplete="username" required></label><label>${text.password}<input type="password" name="password" autocomplete="current-password" required></label><button>${text.loginAndReview}</button></form><button type="button" id="passkey-login">${text.passkeyLogin}</button><p id="passkey-status" role="status"></p><script nonce="{{NONCE}}">{{PASSKEY_SCRIPT}}</script>`,
          text,
        ),
      );
    }
    return html(res, 200, consentPage(client.client_name, requested, fields, browser.csrf, text), [
      formActionSource(redirect),
    ]);
  }
  // The redirect URI is already an exact registered match; non-web schemes are allowed by scheme.
  function formActionSource(uri) {
    const u = new URL(uri);
    return ['http:', 'https:'].includes(u.protocol) ? u.origin : u.protocol;
  }
  function page(content, text) {
    const nonce = randomToken();
    return `<!doctype html><html lang="${text.lang}"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Best ToDo MCP</title><style>body{font:16px system-ui,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1rem;color:#172033}label{display:block;margin:1rem 0}input:not([type=hidden]){display:block;width:100%;box-sizing:border-box;padding:.7rem;margin-top:.3rem}button{padding:.7rem 1rem}li{margin:.5rem 0}</style><main>${content.replace('{{NONCE}}', nonce).replace('{{PASSKEY_SCRIPT}}', () => passkeyScript(text))}</main></html>`;
  }
  const passkeyScript = (text) =>
    `const text=${JSON.stringify(text.passkeyErrors)};const $=s=>document.querySelector(s), encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');const decode=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));$('#passkey-login').onclick=async()=>{const status=$('#passkey-status');try{if(!window.isSecureContext||!navigator.credentials)throw Error(text.unavailable);const form=$('form[data-browser-login]'),csrf=form.querySelector('[name=csrf]').value;const options=await fetch('/mcp/passkey/options',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf})}).then(r=>{if(!r.ok)throw Error(text.start);return r.json()});const verifier=encode(crypto.getRandomValues(new Uint8Array(32)));const challenge=encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));const credential=await navigator.credentials.get({publicKey:{...options.publicKey,challenge:decode(options.publicKey.challenge)}});const data={id:credential.id,clientDataJSON:encode(credential.response.clientDataJSON),authenticatorData:encode(credential.response.authenticatorData),signature:encode(credential.response.signature)};const result=await fetch('/mcp/passkey/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf,codeChallenge:challenge,credential:data})}).then(r=>{if(!r.ok)throw Error(text.verify);return r.json()});const session=await fetch('/mcp/passkey/exchange',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf,code:result.code,verifier})}).then(r=>{if(!r.ok)throw Error(text.finish);return r.json()});form.querySelector('[name=sid]').value=session.sid;form.querySelector('[name=csrf]').value=session.csrf;location.href=form.dataset.returnTo;}catch(e){status.textContent=e.message||text.verify;}};`;
  const requestedScopes = (p) =>
    p
      .getAll('scope')
      .flatMap((s) => String(s).split(/\s+/))
      .filter(Boolean);
  function consentPage(client, scopes, fields, csrf, text) {
    return page(
      `<h1>${text.consentTitle}</h1><p>${text.consentLead.replace('{client}', () => `<strong>${esc(client)}</strong>`)}</p><form method="post" action="/mcp/authorize">${fields}<input type="hidden" name="csrf" value="${esc(csrf)}">${scopes.map((s) => `<input type="hidden" name="requested_scope" value="${esc(s)}">`).join('')}<fieldset><legend>${text.consentScopes}</legend>${scopes.map((s) => `<label><input type="checkbox" name="scope" value="${esc(s)}" checked> ${s === 'read' ? text.scopeRead : s === 'create' ? text.scopeCreate : text.scopeUpdate}</label>`).join('')}</fieldset><button name="decision" value="approve">${text.approve}</button><button name="decision" value="deny">${text.deny}</button></form><p><a href="/mcp/connections">${text.manageConnections}</a></p>`,
      text,
    );
  }

  async function loginRoute(req, res) {
    const text = pageText(req);
    if (req.method !== 'POST' || req.headers.origin !== new URL(canonical.href).origin)
      return oauthError(res, 403, 'access_denied');
    let f;
    try {
      f = await readForm(req);
    } catch {
      return oauthError(res, 400, 'invalid_request');
    }
    const sid = f.get('sid') || '';
    const row = db
      .prepare('SELECT * FROM mcp_browser_sessions WHERE sidHash=? AND expiresAt>?')
      .get(hash(sid), Date.now());
    if (!row || !safeEqual(row.csrf, f.get('csrf') || ''))
      return oauthError(res, 403, 'access_denied');
    try {
      if (!safeEqual(cookie(req, 'mcp_sid'), sid)) return oauthError(res, 403, 'access_denied');
      const auth = login(f.get('username'), f.get('password'), clientKey(req));
      logout(auth.token);
      rotateBrowserSession(res, sid, auth.username);
      // Do not retain the REST bearer token. The short-lived browser state stores only the account name.
      const q = new URLSearchParams();
      for (const [k, v] of f)
        if (!['csrf', 'sid', 'username', 'password'].includes(k)) q.append(k, v);
      return redirectTo(
        res,
        req.url.startsWith('/mcp/connections/login') ? '/mcp/connections' : `/mcp/authorize?${q}`,
      );
    } catch {
      const formFields = [...f]
        .filter(([k]) => !['csrf', 'sid', 'username', 'password'].includes(k))
        .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
        .join('');
      const destination = req.url.startsWith('/mcp/connections/login')
        ? '/mcp/connections'
        : `/mcp/authorize?${new URLSearchParams([...f].filter(([k]) => !['csrf', 'sid', 'username', 'password'].includes(k)))}`;
      const action = req.url.startsWith('/mcp/connections/login')
        ? '/mcp/connections/login'
        : '/mcp/login';
      return html(
        res,
        401,
        page(
          `<h1>${text.loginFailed}</h1><p role="alert">${text.loginFailedLead}</p><form data-browser-login data-return-to="${esc(destination)}" method="post" action="${action}"><input type="hidden" name="csrf" value="${esc(row.csrf)}"><input type="hidden" name="sid" value="${esc(sid)}">${formFields}<label>${text.username}<input name="username" autocomplete="username" value="${esc(f.get('username') || '')}" required></label><label>${text.password}<input type="password" name="password" autocomplete="current-password" required></label><button>${text.loginAgain}</button></form><button type="button" id="passkey-login">${text.passkeyLogin}</button><p id="passkey-status" role="status"></p><script nonce="{{NONCE}}">{{PASSKEY_SCRIPT}}</script>`,
          text,
        ),
      );
    }
  }

  async function passkeyRoute(req, res, path) {
    if (
      req.method !== 'POST' ||
      req.headers.origin !== new URL(canonical.href).origin ||
      !String(req.headers['content-type'] || '')
        .toLowerCase()
        .startsWith('application/json')
    )
      return json(res, 403, { error: 'access_denied' });
    let b;
    try {
      b = await readJson(req);
    } catch {
      return json(res, 400, { error: 'invalid_request' });
    }
    const sid = cookie(req, 'mcp_sid');
    const row =
      sid &&
      db
        .prepare('SELECT * FROM mcp_browser_sessions WHERE sidHash=? AND expiresAt>?')
        .get(hash(sid), Date.now());
    if (!row || !safeEqual(row.csrf, b.csrf || ''))
      return json(res, 403, { error: 'access_denied' });
    const site = { origin: new URL(canonical.href).origin, rpId: new URL(canonical.href).hostname };
    try {
      if (path === '/mcp/passkey/options')
        return json(res, 200, { publicKey: passkeys.options({ mode: 'login' }, site) });
      if (path === '/mcp/passkey/verify')
        return json(res, 200, {
          code: passkeys.authenticate(
            { credential: b.credential, codeChallenge: b.codeChallenge },
            site,
          ),
        });
      if (path === '/mcp/passkey/exchange') {
        const auth = passkeys.exchange({ code: b.code, verifier: b.verifier });
        logout(auth.token);
        const rotated = rotateBrowserSession(res, sid, auth.username);
        return json(res, 200, { authenticated: true, sid: rotated.sid, csrf: rotated.csrf });
      }
    } catch {
      return json(res, 401, { error: 'authentication_failed' });
    }
    return json(res, 404, { error: 'not_found' });
  }

  async function tokenRoute(req, res) {
    if (
      req.method !== 'POST' ||
      !String(req.headers['content-type'] || '')
        .toLowerCase()
        .startsWith('application/x-www-form-urlencoded')
    )
      return oauthError(res, 400, 'invalid_request');
    let f;
    try {
      f = await readForm(req);
    } catch {
      return oauthError(res, 400, 'invalid_request');
    }
    const resource = f.get('resource');
    if (resource !== canonical.href) return oauthError(res, 400, 'invalid_target');
    const authorization = String(req.headers.authorization || '');
    let basicId, basicSecret;
    if (authorization) {
      const m = /^Basic ([A-Za-z0-9+/]+=*)$/.exec(authorization);
      if (!m) return oauthError(res, 401, 'invalid_client');
      try {
        const raw = Buffer.from(m[1], 'base64').toString();
        const i = raw.indexOf(':');
        basicId = decodeURIComponent(raw.slice(0, i).replace(/\+/g, '%20'));
        basicSecret = decodeURIComponent(raw.slice(i + 1).replace(/\+/g, '%20'));
      } catch {
        return oauthError(res, 401, 'invalid_client');
      }
    }
    if (basicId && f.has('client_id') && f.get('client_id') !== basicId)
      return oauthError(res, 401, 'invalid_client');
    const client = clientById(f.get('client_id') || basicId);
    if (!client) return oauthError(res, 400, 'invalid_client');
    let supplied;
    if (client.token_endpoint_auth_method === 'client_secret_post') {
      if (authorization) return oauthError(res, 401, 'invalid_client');
      supplied = f.get('client_secret');
    } else if (client.token_endpoint_auth_method === 'client_secret_basic') {
      if (!basicId || f.has('client_secret') || basicId !== client.client_id)
        return oauthError(res, 401, 'invalid_client');
      supplied = basicSecret;
    } else if (authorization || f.has('client_secret'))
      return oauthError(res, 401, 'invalid_client');
    if (
      client.token_endpoint_auth_method !== 'none' &&
      (typeof supplied !== 'string' ||
        Buffer.byteLength(supplied) !== Buffer.byteLength(client.client_secret) ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(client.client_secret)))
    )
      return oauthError(res, 401, 'invalid_client');
    const oauth = oauthFor(resource);
    try {
      const token = await oauth.token(
        new OAuth2Server.Request({
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            'content-length': String(Buffer.byteLength(f.toString())),
            ...(client.token_endpoint_auth_method === 'client_secret_basic'
              ? { authorization }
              : {}),
          },
          method: 'POST',
          query: {},
          body: {
            ...Object.fromEntries(f.entries()),
            client_id: client.client_id,
            ...(client.token_endpoint_auth_method === 'client_secret_basic'
              ? {}
              : client.token_endpoint_auth_method === 'client_secret_post'
                ? { client_secret: supplied }
                : {}),
          },
        }),
        new OAuth2Server.Response(),
      );
      return json(res, 200, {
        access_token: token.accessToken,
        token_type: 'Bearer',
        expires_in: Math.floor((+token.accessTokenExpiresAt - Date.now()) / 1000),
        refresh_token: token.refreshToken,
        scope: token.scope.join(' '),
      });
    } catch (error) {
      return oauthError(res, 400, 'invalid_grant');
    }
  }
  async function revokeRoute(req, res) {
    if (
      !String(req.headers['content-type'] || '')
        .toLowerCase()
        .startsWith('application/x-www-form-urlencoded')
    )
      return oauthError(res, 400, 'invalid_request');
    let f;
    try {
      f = await readForm(req);
    } catch {
      return oauthError(res, 400, 'invalid_request');
    }
    const auth = String(req.headers.authorization || '');
    let basicId, basicSecret;
    if (auth) {
      const m = /^Basic ([A-Za-z0-9+/]+=*)$/.exec(auth);
      if (!m) return oauthError(res, 401, 'invalid_client');
      try {
        const raw = Buffer.from(m[1], 'base64').toString(),
          i = raw.indexOf(':');
        basicId = decodeURIComponent(raw.slice(0, i).replace(/\+/g, '%20'));
        basicSecret = decodeURIComponent(raw.slice(i + 1).replace(/\+/g, '%20'));
      } catch {
        return oauthError(res, 401, 'invalid_client');
      }
    }
    if (basicId && f.has('client_id') && f.get('client_id') !== basicId)
      return oauthError(res, 401, 'invalid_client');
    const client = clientById(f.get('client_id') || basicId);
    if (!client) return oauthError(res, 401, 'invalid_client');
    let secret;
    if (client.token_endpoint_auth_method === 'client_secret_post') secret = f.get('client_secret');
    else if (client.token_endpoint_auth_method === 'client_secret_basic') {
      if (basicId !== client.client_id) return oauthError(res, 401, 'invalid_client');
      secret = basicSecret;
    } else if (auth || f.has('client_secret')) return oauthError(res, 401, 'invalid_client');
    if (
      client.token_endpoint_auth_method !== 'none' &&
      (typeof secret !== 'string' ||
        Buffer.byteLength(secret) !== Buffer.byteLength(client.client_secret) ||
        !timingSafeEqual(Buffer.from(secret), Buffer.from(client.client_secret)))
    )
      return oauthError(res, 401, 'invalid_client');
    const value = f.get('token');
    if (typeof value === 'string' && value.length < 300) {
      const row = db
        .prepare(
          'SELECT t.grantId,g.clientId FROM mcp_tokens t JOIN mcp_grants g ON g.id=t.grantId WHERE t.tokenHash=?',
        )
        .get(hash(value));
      if (row && row.clientId === client.client_id) revokeGrant(row.grantId);
    }
    res.writeHead(200, { 'Cache-Control': 'no-store' });
    res.end();
  }
  async function connectionsRoute(req, res, path) {
    const text = pageText(req);
    const sid = cookie(req, 'mcp_sid');
    const browser =
      sid &&
      db
        .prepare(
          "SELECT * FROM mcp_browser_sessions WHERE sidHash=? AND expiresAt>? AND username<>''",
        )
        .get(hash(sid), Date.now());
    if (!browser && req.method === 'GET') {
      const csrf = randomToken(),
        sidNew = randomToken();
      db.prepare(
        'INSERT INTO mcp_browser_sessions(sidHash,username,csrf,expiresAt) VALUES(?,?,?,?)',
      ).run(hash(sidNew), '', csrf, Date.now() + 10 * 60 * 1000);
      res.setHeader(
        'Set-Cookie',
        `mcp_sid=${sidNew}; HttpOnly; SameSite=Lax; Path=/mcp; Max-Age=600${canonical.protocol === 'https:' ? '; Secure' : ''}`,
      );
      return html(
        res,
        200,
        page(
          `<h1>${text.connectionsLogin}</h1><form data-browser-login data-return-to="/mcp/connections" method="post" action="/mcp/connections/login"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="sid" value="${esc(sidNew)}"><label>${text.username}<input name="username" autocomplete="username" required></label><label>${text.password}<input type="password" name="password" autocomplete="current-password" required></label><button>${text.login}</button></form><button type="button" id="passkey-login">${text.passkeyLogin}</button><p id="passkey-status" role="status"></p><script nonce="{{NONCE}}">{{PASSKEY_SCRIPT}}</script>`,
          text,
        ),
      );
    }
    if (!browser)
      return html(
        res,
        401,
        page(`<h1>${text.connectionsDenied}</h1><p>${text.loginRequired}</p>`, text),
      );
    if (req.method === 'POST') {
      if (req.headers.origin !== new URL(canonical.href).origin)
        return oauthError(res, 403, 'access_denied');
      let f;
      try {
        f = await readForm(req);
      } catch {
        return oauthError(res, 400, 'invalid_request');
      }
      if (!safeEqual(browser.csrf, f.get('csrf') || ''))
        return oauthError(res, 403, 'access_denied');
      const grant = db
        .prepare('SELECT id FROM mcp_grants WHERE id=? AND username=?')
        .get(f.get('grant_id'), browser.username);
      if (grant) revokeGrant(grant.id);
      return redirectTo(res, '/mcp/connections');
    }
    const rows = db
      .prepare(
        'SELECT id,clientId,scope,expiresAt FROM mcp_grants WHERE username=? AND revoked=0 AND expiresAt>? ORDER BY rowid DESC',
      )
      .all(browser.username, Date.now());
    const content = rows.length
      ? rows
          .map((g) => {
            const c = clientById(g.clientId);
            return `<li><strong>${esc(c?.client_name || text.unknownClient)}</strong><p>${text.scopes}: ${esc(g.scope)}</p><form method="post" action="/mcp/connections/revoke"><input type="hidden" name="csrf" value="${esc(browser.csrf)}"><input type="hidden" name="grant_id" value="${esc(g.id)}"><button>${text.revoke}</button></form></li>`;
          })
          .join('')
      : `<li>${text.noConnections}</li>`;
    return html(
      res,
      200,
      page(`<h1>${text.connections}</h1><p>${text.connectionsLead}</p><ul>${content}</ul>`, text),
    );
  }

  function authenticate(req, res) {
    const value = /^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization || '')?.[1];
    const row =
      value &&
      db
        .prepare(
          `SELECT t.*,g.clientId,g.resource,g.expiresAt AS grantExpiresAt,g.revoked AS grantRevoked FROM mcp_tokens t JOIN mcp_grants g ON g.id=t.grantId WHERE t.tokenHash=?`,
        )
        .get(hash(value));
    if (
      !row ||
      row.kind !== 'access' ||
      row.revoked ||
      row.grantRevoked ||
      row.expiresAt <= Date.now() ||
      row.grantExpiresAt <= Date.now() ||
      row.resource !== canonical.href ||
      !clientById(row.clientId)
    ) {
      res.writeHead(401, {
        'WWW-Authenticate': `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource', canonical).href}", scope="read create update"`,
        'Cache-Control': 'no-store',
      });
      res.end();
      return null;
    }
    return { scopes: new Set(row.scope.split(' ')), grantId: row.grantId };
  }
  const need = (auth, scope) => {
    if (!auth.scopes.has(scope)) throw Error('insufficient_scope');
  };

  function makeServer(auth) {
    const mcp = new McpServer({ name: 'best-todo', version: '1.0.0' });
    const register = (name, description, schema, required, annotations, handler) =>
      mcp.registerTool(
        name,
        { description, inputSchema: z.object(schema).strict(), annotations },
        async (args) => {
          try {
            need(auth, required);
            return { content: [{ type: 'text', text: JSON.stringify(await handler(args)) }] };
          } catch (e) {
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text:
                    e.message === 'insufficient_scope'
                      ? 'Required OAuth scope is missing.'
                      : e.message,
                },
              ],
              ...(e.message === 'insufficient_scope'
                ? {
                    _meta: {
                      'mcp/www_authenticate': [
                        `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource', canonical).href}", scope="${required}"`,
                      ],
                    },
                  }
                : {}),
            };
          }
        },
      );
    const readOnly = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
    const createHint = {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    };
    const updateHint = { ...createHint, destructiveHint: true };
    register('list_lists', 'List all task lists.', {}, 'read', readOnly, () =>
      db
        .prepare(
          'SELECT id,name,pinned,listDate,icon,color,meal,(SELECT COUNT(*) FROM tasks WHERE listId=lists.id) AS entry_count FROM lists ORDER BY rowid',
        )
        .all(),
    );
    register(
      'get_list',
      'Get list details and entry count. Use list_entries to browse items.',
      { list_id: z.string() },
      'read',
      readOnly,
      ({ list_id }) => {
        listExists(list_id);
        return {
          ...db
            .prepare(
              'SELECT id,name,pinned,listDate,icon,color,meal,(SELECT COUNT(*) FROM tasks WHERE listId=lists.id) AS entry_count FROM lists WHERE id=?',
            )
            .get(list_id),
        };
      },
    );
    register(
      'create_list',
      'Create a task list.',
      {
        name: z.string().min(1).max(100),
        meal: z.boolean().optional().describe('Make it a meal list, for recording meals.'),
      },
      'create',
      createHint,
      ({ name, meal }) => {
        const item = todoService.createList({ name, meal });
        return { list_id: item.id, created: true };
      },
    );
    register(
      'update_list',
      'Rename or update a list.',
      {
        list_id: z.string(),
        name: z.string().min(1).max(100).optional(),
        icon: z.string().max(8).optional(),
        color: z
          .string()
          .regex(/^#[0-9a-f]{6}$/i)
          .optional(),
        pinned: z.boolean().optional(),
        meal: z.boolean().optional(),
      },
      'update',
      updateHint,
      ({ list_id, ...patch }) => {
        if (!Object.keys(patch).length) throw Error('Provide at least one field to update.');
        todoService.updateList(list_id, patch);
        return { list_id, updated: true };
      },
    );
    const entrySchema = {
      list_id: z.string(),
      kind: z.enum(['task', 'memo', 'table', 'doc']).default('task'),
      title: z.string().max(500).optional(),
      note: z.string().max(noteLimit('doc')).optional(),
      cells: z.array(z.string()).max(20).optional(),
      my_day: z.string().optional(),
      due_date: z.string().optional(),
      important: z.boolean().optional(),
    };
    register(
      'list_entries',
      'Search and summarize entries with optional filters and pagination. Use get_entry for full content.',
      {
        list_id: z.string().optional(),
        kind: z.enum(['task', 'memo', 'table', 'doc']).optional(),
        completed: z.boolean().optional(),
        my_day: z.string().optional(),
        due_date: z.string().optional(),
        search: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
      },
      'read',
      readOnly,
      (a) => {
        const where = [],
          values = [];
        if (a.list_id) {
          listExists(a.list_id);
          where.push('listId=?');
          values.push(a.list_id);
        }
        if (a.kind) {
          where.push('kind=?');
          values.push(a.kind);
        }
        if (a.completed !== undefined) {
          where.push('completed=?');
          values.push(+a.completed);
        }
        if (a.my_day !== undefined) {
          where.push('myDay=?');
          values.push(date(a.my_day));
        }
        if (a.due_date !== undefined) {
          where.push('dueDate=?');
          values.push(date(a.due_date));
        }
        if (a.search) {
          where.push('(title LIKE ? OR note LIKE ?)');
          values.push(`%${a.search}%`, `%${a.search}%`);
        }
        const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const total = db.prepare(`SELECT COUNT(*) n FROM tasks ${clause}`).get(...values).n;
        const rows = db
          .prepare(
            `SELECT id,listId,kind,title,completed,important,myDay,dueDate,createdAt,substr(note,1,240) AS summary,cells FROM tasks ${clause} ORDER BY sortOrder,rowid LIMIT ? OFFSET ?`,
          )
          .all(...values, a.limit, a.offset)
          .map((r) => ({
            ...r,
            completed: !!r.completed,
            important: !!r.important,
            cells: JSON.parse(r.cells),
          }));
        return { total, limit: a.limit, offset: a.offset, entries: rows };
      },
    );
    register(
      'get_entry',
      'Get an entry with full content.',
      { entry_id: z.string() },
      'read',
      readOnly,
      ({ entry_id }) => {
        const r = db.prepare('SELECT * FROM tasks WHERE id=?').get(entry_id);
        if (!r) throw Error('Entry not found.');
        return {
          ...r,
          completed: !!r.completed,
          important: !!r.important,
          steps: JSON.parse(r.steps),
          cells: JSON.parse(r.cells),
        };
      },
    );
    register(
      'create_entry',
      'Create a task, memo, table, or document.',
      entrySchema,
      'create',
      createHint,
      (a) => {
        const item = todoService.createEntry({
          listId: a.list_id,
          kind: a.kind,
          title: a.title,
          note: a.note,
          cells: a.cells,
          myDay: a.my_day || '',
          important: a.important,
          dueDate: a.due_date || '',
        });
        return { entry_id: item.id, created: true };
      },
    );
    register(
      'update_entry',
      'Update entry content and metadata.',
      {
        entry_id: z.string(),
        title: z.string().max(500).optional(),
        note: z.string().max(noteLimit('doc')).optional(),
        list_id: z.string().optional(),
        my_day: z.string().optional(),
        due_date: z.string().optional(),
        important: z.boolean().optional(),
        cells: z.array(z.string()).max(20).optional(),
        steps: z
          .array(
            z
              .object({ id: z.string().max(100), title: z.string().min(1), completed: z.boolean() })
              .strict(),
          )
          .max(100)
          .optional(),
        kind: z.enum(['task', 'memo', 'table', 'doc']).optional(),
      },
      'update',
      updateHint,
      (a) => {
        const patch = {};
        for (const [source, target] of [
          ['title', 'title'],
          ['note', 'note'],
          ['list_id', 'listId'],
          ['my_day', 'myDay'],
          ['due_date', 'dueDate'],
          ['important', 'important'],
          ['cells', 'cells'],
          ['steps', 'steps'],
          ['kind', 'kind'],
        ])
          if (a[source] !== undefined) patch[target] = a[source];
        todoService.updateEntry(a.entry_id, patch);
        return { entry_id: a.entry_id, updated: true };
      },
    );
    register(
      'set_entry_completed',
      'Set an entry completed or incomplete.',
      { entry_id: z.string(), completed: z.boolean() },
      'update',
      updateHint,
      ({ entry_id, completed }) => {
        todoService.updateEntry(entry_id, { completed });
        return { entry_id, completed };
      },
    );
    register(
      'reorder_entry',
      'Move an entry before or after another entry.',
      { entry_id: z.string(), target_id: z.string(), position: z.enum(['before', 'after']) },
      'update',
      updateHint,
      ({ entry_id, target_id, position }) => {
        todoService.reorderEntry(entry_id, target_id, position);
        return { reordered: true };
      },
    );
    return mcp;
  }

  return async function mcpRoute(req, res, url) {
    if (!enabled) return false;
    const p = url.pathname;
    if (p.startsWith('/mcp')) {
      if (!allowRequest(req, res)) return true;
      // Browsers may attach an Origin (e.g. "null") to the GET that follows a POST->302 redirect
      // (login -> /mcp/authorize). Safe methods change no state, so only enforce Origin on the rest;
      // each state-changing handler also verifies Origin itself.
      if (
        !['GET', 'HEAD'].includes(req.method) &&
        req.headers.origin &&
        req.headers.origin !== new URL(canonical.href).origin
      ) {
        json(res, 403, { error: 'origin not allowed' });
        return true;
      }
      if (
        [
          '/mcp/authorize',
          '/mcp/login',
          '/mcp/connections/login',
          '/mcp/token',
          '/mcp/revoke',
        ].includes(p) ||
        p.startsWith('/mcp/passkey/')
      ) {
        const key = clientKey(req);
        if (mcpAuthFlows.blocked(key)) {
          json(res, 429, { error: 'too_many_requests' });
          return true;
        }
        mcpAuthFlows.hit(key);
      }
      if (p.startsWith('/mcp/connections')) {
        const key = clientKey(req);
        if (mcpConnectionVisits.blocked(key)) {
          json(res, 429, { error: 'too_many_requests' });
          return true;
        }
        mcpConnectionVisits.hit(key);
      }
    }
    if (p === '/mcp' && req.method === 'POST') {
      const auth = authenticate(req, res);
      if (!auth) return true;
      try {
        const mcp = makeServer(auth);
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        await mcp.connect(transport);
        try {
          await transport.handleRequest(req, res);
        } finally {
          await Promise.allSettled([transport.close(), mcp.close()]);
        }
      } catch {
        if (!res.headersSent) json(res, 400, { error: 'invalid MCP request' });
      }
      return true;
    }
    if (p === '/mcp' && req.method === 'GET') {
      const auth = authenticate(req, res);
      if (!auth) return true;
      res.writeHead(405, { Allow: 'POST' });
      res.end();
      return true;
    }
    if (p === '/mcp' && req.method === 'DELETE') {
      res.writeHead(405, { Allow: 'POST, GET' });
      res.end();
      return true;
    }
    if (
      p === '/.well-known/oauth-protected-resource' ||
      p === '/.well-known/oauth-authorization-server'
    ) {
      if (!enabled) return false;
      await metadata(req, res, p);
      return true;
    }
    if (p === '/mcp/authorize' && ['GET', 'POST'].includes(req.method)) {
      try {
        await authorizeRoute(req, res, url);
      } catch {
        oauthError(res, 400, 'invalid_request');
      }
      return true;
    }
    if ((p === '/mcp/login' || p === '/mcp/connections/login') && req.method === 'POST') {
      await loginRoute(req, res);
      return true;
    }
    if (p.startsWith('/mcp/passkey/')) {
      await passkeyRoute(req, res, p);
      return true;
    }
    if (p === '/mcp/token' && req.method === 'POST') {
      await tokenRoute(req, res);
      return true;
    }
    if (p === '/mcp/revoke' && req.method === 'POST') {
      await revokeRoute(req, res);
      return true;
    }
    if (p === '/mcp/connections' && ['GET', 'POST'].includes(req.method)) {
      await connectionsRoute(req, res, p);
      return true;
    }
    if (p === '/mcp/connections/revoke' && req.method === 'POST') {
      await connectionsRoute(req, res, p);
      return true;
    }
    return false;
  };
}
