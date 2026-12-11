import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { env } from '../src/config/env.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';
import { claimsOf, loginAs, registerUser, resetLoginLimit } from './helpers/auth.js';
import { MongoStore } from '../src/middleware/rateLimitStore.js';

// Durable throttling (docs/04 §4.10, card T111): the counts live in MongoDB's `rateLimits`, so every server instance sees them.
beforeAll(startTestDb);
afterEach(async () => {
  vi.restoreAllMocks();
  env.NODE_ENV = 'test';
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(stopTestDb);

const login = (ip, body) => request(app).post('/api/auth/login').set('X-Forwarded-For', ip).send(body);
const rateLimits = () => mongoose.connection.collection('rateLimits');

describe('shared store', () => {
  let other;
  afterAll(() => other?.kill());

  // A second server process on the same database: its own memory, like a second warm Vercel instance.
  async function startOtherInstance() {
    const probe = createServer().listen(0);
    await once(probe, 'listening');
    const { port } = probe.address();
    probe.close();
    const uri = mongoose.connection.getClient().options.hosts.map((h) => `mongodb://${h.host}:${h.port}/`)[0];
    other = spawn(process.execPath, ['src/local.js'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: { ...process.env, NODE_ENV: 'test', PORT: String(port), MONGODB_URI: `${uri}${mongoose.connection.name}` },
    });
    let output = '';
    other.stdout.on('data', (chunk) => (output += chunk));
    other.stderr.on('data', (chunk) => (output += chunk));
    await vi.waitFor(() => expect(output).toMatch(/API listening/), { timeout: 30_000, interval: 100 });
    return (ip, body) =>
      fetch(`http://127.0.0.1:${port}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
        body: JSON.stringify(body),
      });
  }

  test('TC-F1-68 two server instances on one database share the per-IP login count: 5 failures on each, the 11th on either is 429', async () => {
    const loginOther = await startOtherInstance();
    const ip = '203.0.113.50';
    // A different unknown address each time, so only the per-IP count can block.
    for (let i = 0; i < 5; i += 1) expect((await login(ip, { email: `a${i}@example.com`, password: 'x' })).status).toBe(401);
    for (let i = 0; i < 5; i += 1) expect((await loginOther(ip, { email: `b${i}@example.com`, password: 'x' })).status).toBe(401);

    const here = await login(ip, { email: 'c@example.com', password: 'x' });
    const there = await loginOther(ip, { email: 'd@example.com', password: 'x' });

    expect([here.status, here.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(there.status).toBe(429);
  }, 60_000);
});

test('TC-F1-76 a row whose window has ended starts a new window at 1, even before the TTL monitor deletes it', async () => {
  const store = new MongoStore('probe');
  store.init({ windowMs: 60_000 });
  await rateLimits().insertOne({ _id: 'probe:old', count: 50, resetAt: new Date(Date.now() - 1000) });

  const { totalHits, resetTime } = await store.increment('old');

  expect(totalHits).toBe(1);
  expect(resetTime.getTime()).toBeGreaterThan(Date.now() + 55_000);
});

describe('login per account', () => {
  test('TC-F1-69 10 failures for one account from 10 IPs block it for every IP, with Retry-After; another account still logs in', async () => {
    const { email, password } = await registerUser({ email: 'lan@example.com' });
    const other = await registerUser({ email: 'minh@example.com' });
    for (let i = 0; i < 10; i += 1) expect((await login(`198.51.100.${i}`, { email: 'LAN@example.com ', password: `guess-${i}` })).status).toBe(401);

    const blocked = await login('198.51.100.200', { email, password });

    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(blocked.headers['retry-after'])).toBeLessThanOrEqual(60 * 60);
    expect(blocked.body.error.details.retryAfter).toBe(Number(blocked.headers['retry-after']));
    expect((await login('198.51.100.200', other)).status).toBe(200);
  });

  test('TC-F1-69 an unknown address gets the same 429 after 10 failures, so the limit tells nothing about which accounts exist', async () => {
    await registerUser({ email: 'lan@example.com' });
    for (let i = 0; i < 10; i += 1) {
      await login(`198.51.100.${i}`, { email: 'lan@example.com', password: 'wrong' });
      await login(`192.0.2.${i}`, { email: 'ghost@example.com', password: 'wrong' });
    }

    const known = await login('198.51.100.201', { email: 'lan@example.com', password: 'wrong' });
    const unknown = await login('192.0.2.201', { email: 'ghost@example.com', password: 'wrong' });

    expect(known.status).toBe(429);
    expect(unknown.status).toBe(429);
    expect(unknown.body.error.code).toBe(known.body.error.code);
    expect(unknown.body.error.message).toBe(known.body.error.message);
  });

  test('TC-F1-70 a successful login resets that account\'s count of failures', async () => {
    const { email, password } = await registerUser({ email: 'lan@example.com' });
    for (let i = 0; i < 9; i += 1) await login(`198.51.100.${i}`, { email, password: 'wrong' });
    expect((await login('198.51.100.100', { email, password })).status).toBe(200);

    for (let i = 0; i < 9; i += 1) expect((await login(`198.51.100.${i + 20}`, { email, password: 'wrong' })).status).toBe(401);
    expect((await login('198.51.100.101', { email, password })).status).toBe(200);
  });
});

describe('store failure', () => {
  test('TC-F1-71 a database error in the limiter lets the request through and logs only the error class', async () => {
    const { email, password } = await registerUser({ email: 'lan@example.com' });
    const failure = Object.assign(new Error('connection to mongodb://secret-host:27017 closed'), { name: 'MongoNetworkError' });
    vi.spyOn(rateLimits(), 'findOneAndUpdate').mockRejectedValue(failure);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const wrong = await login('203.0.113.60', { email, password: 'wrong' });
    const right = await login('203.0.113.60', { email, password });

    expect([wrong.status, right.status]).toEqual([401, 200]);
    const lines = logged.mock.calls.map((call) => call.join(' '));
    expect(lines.some((line) => line.startsWith('[rateLimit]') && line.includes('MongoNetworkError'))).toBe(true);
    expect(lines.join('\n')).not.toContain('secret-host');
  });
});

describe('change password', () => {
  const change = (accessToken, body) => request(app).patch('/api/users/me/password').set('Authorization', `Bearer ${accessToken}`).send(body);

  test('TC-F1-72 5 wrong current passwords in 15 minutes block the change for that user (429), even with the right one; a 400 does not count; another user is not affected', async () => {
    const lan = await registerUser({ email: 'lan@example.com' });
    const minh = await registerUser({ email: 'minh@example.com' });
    expect((await change(lan.accessToken, { currentPassword: lan.password, newPassword: 'short' })).status).toBe(400);
    for (let i = 0; i < 5; i += 1) expect((await change(lan.accessToken, { currentPassword: `guess-${i}`, newPassword: 'new-password-1' })).status).toBe(401);

    const blocked = await change(lan.accessToken, { currentPassword: lan.password, newPassword: 'new-password-1' });

    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await change(minh.accessToken, { currentPassword: minh.password, newPassword: 'new-password-1' })).status).toBe(204);
  });
});

describe('authenticated API', () => {
  test('TC-F1-73 one user gets 300 API requests per 5 minutes, then 429; the assistant is not counted; another user is not affected', async () => {
    const lan = await registerUser({ email: 'lan@example.com' });
    const minh = await registerUser({ email: 'minh@example.com' });
    const get = (user, path) => request(app).get(path).set('Authorization', `Bearer ${user.accessToken}`);
    for (let batch = 0; batch < 6; batch += 1) {
      const answers = await Promise.all(Array.from({ length: 50 }, () => get(lan, '/api/auth/me')));
      expect(answers.every((res) => res.status === 200)).toBe(true);
    }

    const blocked = await get(lan, '/api/wallets');

    expect([blocked.status, blocked.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect((await get(lan, '/api/assistant/thread')).status).not.toBe(429);
    expect((await get(minh, '/api/wallets')).status).toBe(200);
  }, 60_000);

  test('TC-F1-75 a second session that spends the user\'s quota cannot stop the owner revoking it or changing the password', async () => {
    const owner = await registerUser({ email: 'lan@example.com' });
    const thief = await loginAs(owner, 'thief-device');
    for (let batch = 0; batch < 6; batch += 1) {
      await Promise.all(Array.from({ length: 50 }, () => request(app).get('/api/auth/me').set('Authorization', `Bearer ${thief.accessToken}`)));
    }
    const asOwner = (req) => req.set('Authorization', `Bearer ${owner.accessToken}`);
    expect((await asOwner(request(app).get('/api/wallets'))).status).toBe(429); // the quota is really spent

    const list = await asOwner(request(app).get('/api/sessions'));
    const revoke = await asOwner(request(app).delete(`/api/sessions/${claimsOf(thief.accessToken).sid}`));
    const others = await asOwner(request(app).delete('/api/sessions?others=true'));
    const password = await asOwner(request(app).patch('/api/users/me/password')).send({ currentPassword: owner.password, newPassword: 'new-password-9' });

    expect([list.status, revoke.status, others.status, password.status]).toEqual([200, 204, 204, 204]);
  }, 60_000);

  test('TC-F1-73 a request with no or a forged token is not counted against anyone', async () => {
    const res = await request(app).get('/api/wallets').set('Authorization', 'Bearer forged');

    expect(res.status).toBe(401);
    expect(await rateLimits().countDocuments()).toBe(0);
  });
});

describe('registration with mail off', () => {
  test('TC-F1-74 with mail off, register counts every attempt per IP: 10 an hour (successes too), then 429; another IP is not limited', async () => {
    env.NODE_ENV = 'production'; // production without GMAIL_*: codes are off, register makes the account at once
    const register = (i, ip) => request(app).post('/api/auth/register').set('X-Forwarded-For', ip).send({ name: 'Lan', email: `n${i}@example.com`, password: 'correct-horse-1' });
    for (let i = 0; i < 10; i += 1) expect((await register(i, '203.0.113.70')).status).toBe(201);

    const eleventh = await register(10, '203.0.113.70');

    expect([eleventh.status, eleventh.body.error.code]).toEqual([429, 'RATE_LIMITED']);
    expect(eleventh.body.error.details.retryAfter).toBeGreaterThan(15 * 60); // the hour's window, not the 15-minute login one
    expect((await register(11, '203.0.113.71')).status).toBe(201);
  });
});
