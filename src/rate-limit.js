import net from 'node:net';

// Behind a reverse proxy every request comes from the proxy, so the client is read from the
// X-Forwarded-For entry the proxy appended. Only trusted when TRUST_PROXY=true: a direct client
// could otherwise claim any address.
const trustProxy = process.env.TRUST_PROXY === 'true';

// IPv6 clients usually own a whole /64, so they are counted per /64 rather than per address.
function addressKey(ip) {
  const v4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  if (net.isIP(ip) !== 6) return ip;
  const [head, tail] = ip.split('%')[0].split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right];
  return groups.slice(0, 4).join(':') + '::/64';
}
export function clientKey(req) {
  const forwarded = trustProxy && String(req.headers['x-forwarded-for'] ?? '').split(',');
  const ip = (forwarded && forwarded.at(-1).trim()) || req.socket.remoteAddress || '';
  return addressKey(ip);
}

// Counts events per client in a fixed window; reaching the limit blocks that client only.
export function rateLimiter({ limit, windowMs, blockMs = windowMs, maxClients = 10000 }) {
  const clients = new Map();
  const entry = (key, now) => {
    const e = clients.get(key);
    if (e && now < Math.max(e.resetAt, e.blockedUntil)) return e;
    clients.delete(key);
    return null;
  };
  return {
    blocked(key, now = Date.now()) {
      return now < (entry(key, now)?.blockedUntil ?? 0);
    },
    // Records one event; the event that reaches the limit starts the block.
    hit(key, now = Date.now()) {
      let e = entry(key, now);
      if (!e) {
        // Oldest first: a flood of new addresses drops stale counters, not the newest ones.
        if (clients.size >= maxClients) clients.delete(clients.keys().next().value);
        e = { count: 0, resetAt: now + windowMs, blockedUntil: 0 };
        clients.set(key, e);
      }
      if (++e.count >= limit) {
        e.blockedUntil = now + blockMs;
        e.count = 0;
        e.resetAt = now + windowMs;
      }
    },
    reset(key) {
      clients.delete(key);
    },
  };
}
