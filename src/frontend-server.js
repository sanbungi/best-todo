import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildInfo } from './build-info.js';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const passkeyDone = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Best ToDo</title><body style="font:16px/1.6 system-ui,sans-serif;background:#1c1c1c;color:#f2f2f2;display:grid;place-items:center;min-height:90vh;margin:0;padding:16px;text-align:center"><p>✓ Best ToDo に戻りました。このタブは閉じてかまいません。<br>Back in Best ToDo. You can close this tab.</p>`;

// Both the browser server and Electron serve the same public/ tree. Electron also passes
// onPasskey: the system browser lands on /passkey-callback after a passkey sign-in, and the
// result goes to the app window instead of this tab.
export function createFrontendServer({ onPasskey } = {}) {
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (onPasskey && url.pathname === '/passkey-callback' && req.method === 'GET') {
        const keys = ['passkey_state', 'passkey_code', 'passkey_result', 'passkey_error'];
        onPasskey(Object.fromEntries(keys.map((key) => [key, url.searchParams.get(key) || ''])));
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
          'Referrer-Policy': 'no-referrer',
        });
        return res.end(passkeyDone);
      }
      const pathname = decodeURIComponent(url.pathname);
      const name = pathname === '/' ? 'index.html' : pathname.slice(1);
      const filename = path.resolve(publicDir, name);
      const relative = path.relative(publicDir, filename);
      if (
        !['GET', 'HEAD'].includes(req.method) ||
        relative.startsWith('..') ||
        path.isAbsolute(relative) ||
        name.split(/[\\/]/).some((part) => part.startsWith('.')) ||
        !types[path.extname(filename)]
      ) {
        res.writeHead(404);
        return res.end();
      }
      // Packaged builds ship build-info.json; a source checkout reports what git says.
      const content =
        name === 'build-info.json'
          ? await readFile(filename).catch(() => JSON.stringify(buildInfo()))
          : await readFile(filename);
      res.writeHead(200, {
        'Content-Type': types[path.extname(filename)],
        'Cache-Control': 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data: blob: https: http:; connect-src https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        'Referrer-Policy': 'no-referrer',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
}
