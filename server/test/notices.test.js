import request from 'supertest';
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'vitest';
import app from '../src/app.js';
import { Notice } from '../src/models/Notice.js';
import { User } from '../src/models/User.js';
import { registerUser, resetLoginLimit } from './helpers/auth.js';
import { clearTestDb, startTestDb, stopTestDb } from './helpers/db.js';

// The web side of the proactive messages (T55; docs/02 §2.11.6, docs/03 §3.7 `notices.seenAt`, docs/04 §4.4 Notices).
beforeAll(async () => {
  await startTestDb();
  await Promise.all([User.init(), Notice.init()]);
});
afterEach(async () => {
  vi.useRealTimers();
  await clearTestDb();
  await resetLoginLimit();
});
afterAll(stopTestDb);

const DAY = 24 * 60 * 60 * 1000;
const call = (method, accessToken, path) => request(app)[method](`/api${path}`).set('Authorization', `Bearer ${accessToken}`);

// A notice row as the cron writes it, created `daysAgo` days ago.
let keys = 0;
const notice = (userId, daysAgo, fields = {}) => {
  keys += 1;
  return Notice.collection
    .insertOne({ userId, kind: 'digest', key: `k${keys}`, text: `bản tin ${daysAgo}`, pending: false, createdAt: new Date(Date.now() - daysAgo * DAY), seenAt: null, ...fields })
    .then((r) => r.insertedId);
};
const id = (x) => String(x);

test('TC-F14-160 GET /notices/latest answers the newest unseen notice of the last 7 days, or null', async () => {
  const { accessToken, user } = await registerUser();
  const userId = (await User.findOne({ email: user.email }))._id;

  expect((await call('get', accessToken, '/notices/latest')).body).toBeNull(); // nothing at all

  await notice(userId, 9); // older than 7 days
  await notice(userId, 2, { text: '' }); // nothing to show
  await notice(userId, 1, { seenAt: new Date() }); // already seen
  expect((await call('get', accessToken, '/notices/latest')).body).toBeNull();

  await notice(userId, 5, { text: 'cũ hơn' });
  const newest = await notice(userId, 3, { text: 'dòng 1\ndòng 2' });
  const res = await call('get', accessToken, '/notices/latest');
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ id: id(newest), kind: 'digest', text: 'dòng 1\ndòng 2', createdAt: expect.any(String) });
  expect(res.body).not.toHaveProperty('userId'); // only what the banner needs

  await Notice.deleteOne({ _id: newest });
  expect((await call('get', accessToken, '/notices/latest')).body.text).toBe('cũ hơn'); // next newest unseen
});

test('TC-F14-161 POST /notices/:id/seen answers 204, marks that notice and every older one seen, and leaves newer ones', async () => {
  const { accessToken, user } = await registerUser();
  const userId = (await User.findOne({ email: user.email }))._id;
  const oldest = await notice(userId, 4);
  const middle = await notice(userId, 3);
  const newest = await notice(userId, 1);

  const res = await call('post', accessToken, `/notices/${id(middle)}/seen`);
  expect(res.status).toBe(204);
  expect((await Notice.findById(middle)).seenAt).toBeInstanceOf(Date);
  expect((await Notice.findById(oldest)).seenAt).toBeInstanceOf(Date);
  expect((await Notice.findById(newest)).seenAt).toBeNull();
  expect(id((await call('get', accessToken, '/notices/latest')).body.id)).toBe(id(newest)); // the newer one still shows

  expect((await call('post', accessToken, `/notices/${id(newest)}/seen`)).status).toBe(204);
  expect((await call('get', accessToken, '/notices/latest')).body).toBeNull();
  expect((await call('post', accessToken, `/notices/${id(newest)}/seen`)).status).toBe(204); // again: still 204
});

test("TC-F14-162 a notice is its owner's: another user's or unknown id is 404 and changes nothing, a stranger and an admin see null, no token is 401", async () => {
  const a = await registerUser();
  const b = await registerUser();
  const admin = await registerUser();
  await User.updateOne({ email: admin.user.email }, { role: 'admin' });
  const aId = (await User.findOne({ email: a.user.email }))._id;
  const mine = await notice(aId, 1);

  for (const other of [b, admin]) {
    expect((await call('get', other.accessToken, '/notices/latest')).body).toBeNull();
    const res = await call('post', other.accessToken, `/notices/${id(mine)}/seen`);
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  }
  expect((await call('post', a.accessToken, '/notices/000000000000000000000000/seen')).status).toBe(404);
  expect((await call('post', a.accessToken, '/notices/nope/seen')).status).toBe(400); // a malformed id, like every :id route
  expect((await Notice.findById(mine)).seenAt).toBeNull(); // untouched

  expect((await request(app).get('/api/notices/latest')).status).toBe(401);
  expect((await request(app).post(`/api/notices/${id(mine)}/seen`)).status).toBe(401);
});
