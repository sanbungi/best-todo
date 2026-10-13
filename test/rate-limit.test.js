import test from 'node:test';
import assert from 'node:assert/strict';
import { rateLimiter } from '../src/rate-limit.js';

process.env.TRUST_PROXY = 'true';
const { clientKey } = await import('../src/rate-limit.js?trusted');
const request = (remoteAddress, forwarded) => ({
  socket: { remoteAddress },
  headers: forwarded ? { 'x-forwarded-for': forwarded } : {},
});

test('rate limiter blocks only the client that reaches the limit, until the block ends', () => {
  const limiter = rateLimiter({ limit: 3, windowMs: 1000, blockMs: 500 });
  for (let i = 0; i < 3; i++) limiter.hit('a', 0);
  assert.equal(limiter.blocked('a', 10), true);
  assert.equal(limiter.blocked('b', 10), false);
  assert.equal(limiter.blocked('a', 500), false);
  // Events from an earlier window do not count toward the next one.
  limiter.hit('c', 0);
  limiter.hit('c', 0);
  limiter.hit('c', 1000);
  assert.equal(limiter.blocked('c', 1000), false);
  limiter.hit('a', 0);
  limiter.reset('a');
  assert.equal(limiter.blocked('a', 0), false);
});

test('rate limiter forgets the oldest clients when full', () => {
  const limiter = rateLimiter({ limit: 1, windowMs: 1000, maxClients: 2 });
  for (const key of ['a', 'b', 'c']) limiter.hit(key, 0);
  assert.deepEqual(
    ['a', 'b', 'c'].map((key) => limiter.blocked(key, 1)),
    [false, true, true],
  );
});

test('client key uses the address the trusted proxy appended and groups IPv6 by /64', () => {
  assert.equal(clientKey(request('10.0.0.2', '1.2.3.4, 203.0.113.9')), '203.0.113.9');
  assert.equal(clientKey(request('::ffff:192.0.2.1')), '192.0.2.1');
  assert.equal(clientKey(request('2001:db8:1:2:3:4:5:6')), '2001:db8:1:2::/64');
  assert.equal(clientKey(request('2001:db8::1')), '2001:db8:0:0::/64');
  assert.equal(clientKey(request('2001:db8::1')), clientKey(request('2001:db8::ffff')));
});
