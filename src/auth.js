import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { demoMode } from './demo.js';
import { apiError } from './messages.js';
import { rateLimiter } from './rate-limit.js';

// The demo publishes its credentials, so they may be short and default to demo / demo.
const username = process.env.AUTH_USERNAME || (demoMode ? 'demo' : '');
const password = process.env.AUTH_PASSWORD || (demoMode ? 'demo' : '');
if (!username || !password || (!demoMode && password.length < 12))
  throw new Error('AUTH_USERNAME and AUTH_PASSWORD (at least 12 characters) are required');
export const accountName = username;
export const demoCredentials = demoMode ? { username, password } : null;
const salt = randomBytes(16);
const passwordHash = scryptSync(password, salt, 64);
const sessions = new Map();
const DEFAULT_SESSION_TTL_HOURS = 24;
const MAX_SESSION_TTL_HOURS = 24 * 365;
let sessionTtlMs = sessionHoursToMs(
  process.env.AUTH_SESSION_TTL_HOURS ?? DEFAULT_SESSION_TTL_HOURS,
);
const digest = (value) => createHash('sha256').update(value).digest();
function sessionHoursToMs(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours < 1 || hours > MAX_SESSION_TTL_HOURS)
    throw new Error('ログイン維持時間は1〜8760時間で指定してください');
  return Math.round(hours * 60 * 60 * 1000);
}
function prune(now = Date.now()) {
  for (const [key, expiry] of sessions) if (expiry <= now) sessions.delete(key);
}
// Failures are counted per client, so one client's wrong guesses do not lock out everyone else.
const failures = rateLimiter({ limit: 10, windowMs: 15 * 60000, blockMs: 60000 });
export function login(name, secret, client) {
  const now = Date.now();
  if (failures.blocked(client, now)) throw apiError(429, 'tooManyAttempts');
  const valid =
    typeof name === 'string' &&
    typeof secret === 'string' &&
    secret.length <= 1024 &&
    timingSafeEqual(digest(name), digest(username)) &&
    timingSafeEqual(scryptSync(secret, salt, 64), passwordHash);
  if (!valid) {
    // The demo publishes its password, so there is nothing to guess.
    if (!demoMode) failures.hit(client, now);
    throw apiError(401, 'badCredentials');
  }
  failures.reset(client);
  return issueSession();
}
// Password and passkey sign-ins end in the same kind of session.
export function issueSession() {
  const now = Date.now();
  prune(now);
  if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
  const token = randomBytes(32).toString('hex');
  const expiresAt = now + sessionTtlMs;
  sessions.set(token, expiresAt);
  return { token, username, expiresAt: new Date(expiresAt).toISOString() };
}
export function authorize(req) {
  const token = req.headers.authorization?.replace(/^Bearer /, '');
  if (!token || (sessions.get(token) || 0) <= Date.now()) throw apiError(401, 'loginRequired');
  return token;
}
export function logout(token) {
  sessions.delete(token);
}
export function sessionSettings(token) {
  prune();
  return {
    sessionTtlHours: sessionTtlMs / 60 / 60 / 1000,
    activeSessions: sessions.size,
    currentSessionExpiresAt:
      token && sessions.has(token) ? new Date(sessions.get(token)).toISOString() : null,
  };
}
export function setSessionTtlHours(hours) {
  sessionTtlMs = sessionHoursToMs(hours);
  return sessionSettings();
}
export function revokeSessions(exceptToken) {
  for (const key of sessions.keys()) if (key !== exceptToken) sessions.delete(key);
  return sessionSettings(exceptToken);
}
