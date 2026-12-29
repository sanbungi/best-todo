import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (s) => createHash('sha256').update(s).digest('base64url');
const hidden = (text) =>
  Object.fromEntries(
    [...text.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)">/g)].map((m) => [
      m[1],
      m[2],
    ]),
  );

async function startBackend(t) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'best-todo-mcp-live-'));
  const probe = http.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const origin = `http://127.0.0.1:${port}`;
  const client = {
    client_id: 'test-client',
    client_name: 'Test MCP client',
    redirect_uris: ['http://127.0.0.1:18765/callback'],
    token_endpoint_auth_method: 'client_secret_post',
    client_secret: 'mcp-test-client-secret-0123456789-ABCDEF',
  };
  const basicClient = {
    client_id: 'basic-client',
    client_name: 'Basic MCP client',
    redirect_uris: ['http://127.0.0.1:18765/callback'],
    token_endpoint_auth_method: 'client_secret_basic',
    client_secret: 'mcp-basic-client-secret-0123456789-ABCDEF',
  };
  const child = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      AUTH_USERNAME: 'tester',
      AUTH_PASSWORD: 'test-password-123',
      SEED_DATA: 'false',
      MCP_ENABLED: 'true',
      MCP_PUBLIC_URL: `${origin}/mcp`,
      MCP_CLIENTS_JSON: JSON.stringify([client, basicClient]),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(Error(`startup timeout ${stderr}`)), 10000);
    child.stdout.on('data', (d) => {
      out += d;
      if (out.includes(`${origin}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(Error(`server exited ${code}: ${stderr}`));
    });
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await new Promise((resolve) => child.once('exit', resolve));
    }
    await rm(dataDir, { recursive: true, force: true });
  });
  return { origin, child };
}
async function loginAndApprove(
  origin,
  scope = 'read create update',
  clientId = 'test-client',
  clientSecret = 'mcp-test-client-secret-0123456789-ABCDEF',
  authMethod = 'client_secret_post',
) {
  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'http://127.0.0.1:18765/callback',
    state: 'opaque.~state:ChatGPT',
    scope,
    resource: `${origin}/mcp`,
    code_challenge: sha(verifier),
    code_challenge_method: 'S256',
  });
  let response = await fetch(`${origin}/mcp/authorize?${params}`);
  assert.equal(response.status, 200);
  // Under "no-referrer" browsers send `Origin: null` on the consent form's POST.
  assert.equal(response.headers.get('referrer-policy'), 'same-origin');
  let cookie = response.headers.get('set-cookie').split(';')[0];
  let form = hidden(await response.text());
  response = await fetch(`${origin}/mcp/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Cookie: cookie,
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ ...form, username: 'tester', password: 'test-password-123' }),
  });
  assert.equal(response.status, 302, await response.clone().text());
  cookie = response.headers.get('set-cookie').split(';')[0];
  response = await fetch(new URL(response.headers.get('location'), origin), {
    headers: { Cookie: cookie },
  });
  assert.equal(response.status, 200);
  const consent = await response.text();
  assert.match(consent, /許可する範囲/);
  const consentHidden = hidden(consent);
  const requested = [...consent.matchAll(/name="requested_scope" value="([^"]+)"/g)].map(
    (m) => m[1],
  );
  const post = new URLSearchParams({ ...consentHidden, decision: 'approve' });
  post.delete('requested_scope');
  for (const s of requested) {
    post.append('requested_scope', s);
    post.append('scope', s);
  }
  response = await fetch(`${origin}/mcp/authorize`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Cookie: cookie,
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: post,
  });
  assert.equal(response.status, 302, await response.clone().text());
  const callback = new URL(response.headers.get('location'));
  assert.equal(callback.searchParams.get('error'), null, callback.href);
  assert.equal(callback.searchParams.get('state'), 'opaque.~state:ChatGPT');
  assert.equal(callback.searchParams.get('iss'), origin);
  const tokenHeaders = { 'Content-Type': 'application/x-www-form-urlencoded' };
  const tokenFields = {
    grant_type: 'authorization_code',
    code: callback.searchParams.get('code'),
    redirect_uri: 'http://127.0.0.1:18765/callback',
    code_verifier: verifier,
    resource: `${origin}/mcp`,
  };
  if (authMethod === 'client_secret_basic')
    tokenHeaders.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  else Object.assign(tokenFields, { client_id: clientId, client_secret: clientSecret });
  const tokenResponse = await fetch(`${origin}/mcp/token`, {
    method: 'POST',
    headers: tokenHeaders,
    body: new URLSearchParams(tokenFields),
  });
  assert.equal(tokenResponse.status, 200, await tokenResponse.clone().text());
  return { tokens: await tokenResponse.json(), cookie };
}

test('authenticated MCP tools share REST data and refresh replay revokes the grant', async (t) => {
  const { origin } = await startBackend(t);
  const resourceMetadata = await fetch(`${origin}/.well-known/oauth-protected-resource`).then((r) =>
    r.json(),
  );
  const authMetadata = await fetch(`${origin}/.well-known/oauth-authorization-server`).then((r) =>
    r.json(),
  );
  assert.deepEqual(resourceMetadata.authorization_servers, [authMetadata.issuer]);
  assert.equal(authMetadata.authorization_response_iss_parameter_supported, true);
  const restLogin = await fetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'tester', password: 'test-password-123' }),
  }).then((r) => r.json());
  const restHeaders = {
    Authorization: `Bearer ${restLogin.token}`,
    'Content-Type': 'application/json',
  };
  const { id: listId } = await fetch(`${origin}/api/lists`, {
    method: 'POST',
    headers: restHeaders,
    body: JSON.stringify({ name: 'Shared list' }),
  }).then((r) => r.json());
  const { tokens, cookie: browserCookie } = await loginAndApprove(origin);
  assert.equal(tokens.scope, 'read create update');
  assert.equal(
    (
      await fetch(`${origin}/api/tasks`, {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      })
    ).status,
    401,
    'MCP token cannot authenticate to REST',
  );
  const client = new Client({ name: 'test client', version: '1.0.0' });
  const restTokenAtMcp = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${restLogin.token}`,
      Origin: origin,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(restTokenAtMcp.status, 401, 'REST token cannot authenticate to MCP');
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
  });
  await client.connect(transport);
  const listed = await client.listTools();
  assert.deepEqual(
    new Set(listed.tools.map((x) => x.name)),
    new Set([
      'list_lists',
      'get_list',
      'create_list',
      'update_list',
      'list_entries',
      'get_entry',
      'create_entry',
      'update_entry',
      'set_entry_completed',
      'reorder_entry',
    ]),
  );
  assert.equal(
    listed.tools.find((tool) => tool.name === 'list_entries').annotations.readOnlyHint,
    true,
  );
  const wrongOrigin = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      Origin: 'https://untrusted.example',
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(wrongOrigin.status, 403, 'browser origins are checked');
  const response = await client.callTool({
    name: 'create_entry',
    arguments: { list_id: listId, kind: 'task', title: 'Created from MCP' },
  });
  assert.notEqual(response.isError, true);
  const entryId = JSON.parse(response.content[0].text).entry_id;
  const restTasks = await fetch(`${origin}/api/tasks`, {
    headers: { Authorization: `Bearer ${restLogin.token}` },
  }).then((r) => r.json());
  assert.ok(restTasks.some((task) => task.id === entryId && task.title === 'Created from MCP'));
  const getList = await client.callTool({ name: 'get_list', arguments: { list_id: listId } });
  assert.equal(JSON.parse(getList.content[0].text).id, listId);
  const renamed = await client.callTool({
    name: 'update_list',
    arguments: { list_id: listId, name: 'Renamed through MCP' },
  });
  assert.equal(JSON.parse(renamed.content[0].text).updated, true);
  const createdList = await client.callTool({
    name: 'create_list',
    arguments: { name: 'MCP list' },
  });
  const secondListId = JSON.parse(createdList.content[0].text).list_id;
  const lists = await client.callTool({ name: 'list_lists', arguments: {} });
  assert.ok(JSON.parse(lists.content[0].text).some((list) => list.id === secondListId));
  const entries = await client.callTool({ name: 'list_entries', arguments: { list_id: listId } });
  assert.ok(JSON.parse(entries.content[0].text).entries.some((entry) => entry.id === entryId));
  const fullEntry = await client.callTool({ name: 'get_entry', arguments: { entry_id: entryId } });
  assert.equal(JSON.parse(fullEntry.content[0].text).id, entryId);
  const updatedEntry = await client.callTool({
    name: 'update_entry',
    arguments: { entry_id: entryId, title: 'Updated through MCP' },
  });
  assert.equal(JSON.parse(updatedEntry.content[0].text).updated, true);
  const completed = await client.callTool({
    name: 'set_entry_completed',
    arguments: { entry_id: entryId, completed: true },
  });
  assert.equal(JSON.parse(completed.content[0].text).completed, true);
  const secondEntry = await client.callTool({
    name: 'create_entry',
    arguments: { list_id: listId, title: 'Second entry' },
  });
  const secondEntryId = JSON.parse(secondEntry.content[0].text).entry_id;
  await client.callTool({
    name: 'set_entry_completed',
    arguments: { entry_id: secondEntryId, completed: true },
  });
  const reordered = await client.callTool({
    name: 'reorder_entry',
    arguments: { entry_id: secondEntryId, target_id: entryId, position: 'before' },
  });
  assert.equal(JSON.parse(reordered.content[0].text).reordered, true);
  await client.close();
  const narrowedResponse = await fetch(`${origin}/mcp/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: 'test-client',
      client_secret: 'mcp-test-client-secret-0123456789-ABCDEF',
      refresh_token: tokens.refresh_token,
      scope: 'read',
      resource: `${origin}/mcp`,
    }),
  });
  assert.equal(narrowedResponse.status, 200, await narrowedResponse.clone().text());
  const narrowed = await narrowedResponse.json();
  assert.equal(narrowed.scope, 'read');
  const readClient = new Client({ name: 'read-only client', version: '1.0.0' });
  const readTransport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${narrowed.access_token}` } },
  });
  await readClient.connect(readTransport);
  const denied = await readClient.callTool({
    name: 'create_entry',
    arguments: { list_id: listId, title: 'should not be written' },
  });
  assert.equal(denied.isError, true);
  await readClient.close();
  const replay = await fetch(`${origin}/mcp/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: 'test-client',
      client_secret: 'mcp-test-client-secret-0123456789-ABCDEF',
      refresh_token: tokens.refresh_token,
      resource: `${origin}/mcp`,
    }),
  });
  assert.equal(replay.status, 400);
  assert.equal(
    (
      await fetch(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${narrowed.access_token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'after-replay', version: '1' },
          },
        }),
      })
    ).status,
    401,
    'refresh token replay revokes every token in its grant',
  );
  const connections = await fetch(`${origin}/mcp/connections`, {
    headers: { Cookie: 'mcp_sid=invalid' },
  });
  assert.equal(connections.status, 200);
  assert.match(await connections.text(), /接続管理にログイン/);
  const english = await fetch(`${origin}/mcp/connections`, {
    headers: { 'Accept-Language': 'en-US,en;q=0.9' },
  });
  const englishPage = await english.text();
  assert.match(englishPage, /<html lang="en">/);
  assert.match(englishPage, /Sign in to manage connections/);
  assert.doesNotMatch(englishPage, /[ぁ-んァ-ヶ]/);
  const { tokens: secondGrant, cookie: manageCookie } = await loginAndApprove(origin, 'read');
  const manage = await fetch(`${origin}/mcp/connections`, { headers: { Cookie: manageCookie } });
  assert.equal(manage.status, 200);
  const manageHtml = await manage.text();
  assert.match(manageHtml, /Test MCP client/);
  const revokeFields = hidden(manageHtml);
  const revokeResponse = await fetch(`${origin}/mcp/connections/revoke`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Cookie: manageCookie,
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ csrf: revokeFields.csrf, grant_id: revokeFields.grant_id }),
  });
  assert.equal(revokeResponse.status, 302);
  assert.equal(
    (
      await fetch(`${origin}/mcp`, {
        headers: { Authorization: `Bearer ${secondGrant.access_token}` },
      })
    ).status,
    401,
    'connection management revokes the grant without requiring its token',
  );
});

test('read-only consent returns a step-up OAuth challenge for create tools', async (t) => {
  const { origin } = await startBackend(t);
  const { tokens } = await loginAndApprove(origin, 'read');
  const client = new Client({ name: 'read-only client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${tokens.access_token}` } },
  });
  await client.connect(transport);
  const denied = await client.callTool({
    name: 'create_list',
    arguments: { name: 'Should be denied' },
  });
  assert.equal(denied.isError, true);
  assert.match(denied._meta['mcp/www_authenticate'][0], /scope="create"/);
  await client.close();
});

test('client_secret_basic authenticates and the connection manager revokes with CSRF', async (t) => {
  const { origin } = await startBackend(t);
  const { tokens, cookie } = await loginAndApprove(
    origin,
    'read',
    'basic-client',
    'mcp-basic-client-secret-0123456789-ABCDEF',
    'client_secret_basic',
  );
  const page = await fetch(`${origin}/mcp/connections`, { headers: { Cookie: cookie } });
  assert.equal(page.status, 200);
  const markup = await page.text();
  const csrf = markup.match(/name="csrf" value="([^"]+)"/)[1];
  const grantId = markup.match(/name="grant_id" value="([^"]+)"/)[1];
  const form = new URLSearchParams({ csrf, grant_id: grantId });
  const rejected = await fetch(`${origin}/mcp/connections/revoke`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Cookie: cookie,
      Origin: 'https://untrusted.example',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  assert.equal(rejected.status, 403);
  const revoked = await fetch(`${origin}/mcp/connections/revoke`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Cookie: cookie,
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  });
  assert.equal(revoked.status, 302);
  const denied = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokens.access_token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  });
  assert.equal(denied.status, 401);
});
