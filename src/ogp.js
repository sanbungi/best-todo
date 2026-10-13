import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

// Link cards: the server fetches the page, since browsers cannot read other origins.
// Only public addresses are fetched, so a document cannot be used to probe the server's network.
const allowPrivate = process.env.OGP_ALLOW_PRIVATE === 'true';
// Separate lists: a BlockList also matches IPv4 addresses against IPv4-mapped IPv6 rules.
const blocked = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
])
  blocked.addSubnet(address, prefix, 'ipv4');
for (const [address, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
])
  blocked6.addSubnet(address, prefix, 'ipv6');
export function publicAddress(ip) {
  const family = net.isIP(ip);
  if (!family) return false;
  if (allowPrivate) return true;
  if (family === 4) return !blocked.check(ip, 'ipv4');
  // IPv4-mapped IPv6 addresses are checked as the IPv4 address they carry.
  const dotted = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (dotted) return !blocked.check(dotted[1], 'ipv4');
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex) {
    const [a, b] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
    return !blocked.check(`${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`, 'ipv4');
  }
  return !blocked6.check(ip, 'ipv6');
}
// Checked at connect time, so a DNS answer cannot change between the check and the request.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    const allowed = addresses.filter((a) => publicAddress(a.address));
    if (!allowed.length || allowed.length !== addresses.length)
      return callback(Object.assign(Error('blocked address'), { code: 'EBLOCKED' }));
    if (options.all) return callback(null, allowed);
    callback(null, allowed[0].address, allowed[0].family);
  });
}

const maxBytes = 1000000;
const timeoutMs = 6000;
function get(url, lang) {
  return new Promise((resolve, reject) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && !publicAddress(host)) return reject(Error('blocked address'));
    const req = (url.protocol === 'https:' ? https : http).get(
      url,
      {
        lookup: safeLookup,
        timeout: timeoutMs,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (compatible; BestTodo/1.0; +https://github.com/sanbungi/best-todo)',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': lang === 'en' ? 'en,ja;q=0.5' : 'ja,en;q=0.5',
        },
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve({ redirect: new URL(res.headers.location, url) });
        }
        const type = String(res.headers['content-type'] || '');
        if (res.statusCode !== 200 || !/text\/html|application\/xhtml/i.test(type)) {
          res.resume();
          return reject(Error('not html'));
        }
        const parts = [];
        let size = 0;
        res.on('data', (part) => {
          size += part.length;
          parts.push(part);
          // The <head> is near the top; there is no need to read a huge page to the end.
          if (size >= maxBytes) res.destroy();
        });
        res.on('close', () => resolve({ body: Buffer.concat(parts), type }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(Error('timeout')));
    req.on('error', reject);
  });
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decodeEntities = (text) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name) => {
    if (name[0] === '#') {
      const code =
        name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return entities[name.toLowerCase()] ?? whole;
  });
const clean = (text, max) => {
  const value = decodeEntities(String(text ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
  return value.length > max ? value.slice(0, max - 1) + '…' : value;
};
function attributes(tag) {
  const out = {};
  for (const m of tag.matchAll(/([\w:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g))
    out[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5];
  return out;
}
function decodeHtml(body, type) {
  const head = body.subarray(0, 4096).toString('latin1');
  const charset =
    type.match(/charset=([\w-]+)/i)?.[1] ??
    head.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1] ??
    'utf-8';
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}
export function parseOgp(html, pageUrl) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributes(tag);
    const key = (a.property || a.name || '').toLowerCase();
    if (key && a.content != null && !(key in meta)) meta[key] = a.content;
  }
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  let image = meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || '';
  try {
    image = image ? new URL(decodeEntities(image), pageUrl).href : '';
    if (!/^https?:$/.test(new URL(image).protocol)) image = '';
  } catch {
    image = '';
  }
  return {
    url: pageUrl.href,
    title: clean(meta['og:title'] || meta['twitter:title'] || title, 300),
    description: clean(
      meta['og:description'] || meta['twitter:description'] || meta.description,
      500,
    ),
    image,
    siteName: clean(meta['og:site_name'], 100) || pageUrl.hostname.replace(/^www\./, ''),
  };
}

// A few fetches at a time; more wait their turn rather than piling up open connections.
const maxActive = 4;
let active = 0;
const waiting = [];
async function limited(task) {
  while (active >= maxActive) await new Promise((resolve) => waiting.push(resolve));
  active++;
  try {
    return await task();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const cache = new Map();
const cacheMs = 6 * 60 * 60 * 1000;
async function load(url, lang) {
  let current = url;
  for (let hops = 0; hops < 5; hops++) {
    const result = await get(current, lang);
    if (!result.redirect) return parseOgp(decodeHtml(result.body, result.type), current);
    if (!/^https?:$/.test(result.redirect.protocol)) throw Error('bad redirect');
    current = result.redirect;
  }
  throw Error('too many redirects');
}
// Never fails: a page that cannot be read still gets a card with its host name.
export async function fetchOgp(raw, lang) {
  const url = new URL(raw);
  const key = url.href;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < cacheMs) return hit.value;
  const value = limited(() => load(url, lang)).catch(() => ({
    url: key,
    title: '',
    description: '',
    image: '',
    siteName: url.hostname.replace(/^www\./, ''),
  }));
  cache.delete(key);
  cache.set(key, { at: Date.now(), value });
  while (cache.size > 500) cache.delete(cache.keys().next().value);
  return value;
}
