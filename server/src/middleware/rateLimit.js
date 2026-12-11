import { rateLimit } from 'express-rate-limit';
import { canSendCodes } from '../services/mail.js';
import { AppError } from '../utils/AppError.js';
import { requireAuth } from './auth.js';
import { MongoStore } from './rateLimitStore.js';

const MINUTE = 60 * 1000;

// Every limit of the API in one place (docs/04 §4.10). Each counts in MongoDB (`rateLimits`), so all Vercel instances share it.
export const LIMITS = {
  loginIp: { windowMs: 15 * MINUTE, limit: 10 }, // failed login/register attempts per IP
  loginAccount: { windowMs: 60 * MINUTE, limit: 10 }, // failed logins per e-mail, known or not
  mail: { windowMs: 15 * MINUTE, limit: 10 }, // code e-mails per IP, successes included
  registerNoMail: { windowMs: 60 * MINUTE, limit: 10 }, // sign-ups per IP when codes are off, successes included
  password: { windowMs: 15 * MINUTE, limit: 5 }, // wrong current passwords per user
  api: { windowMs: 5 * MINUTE, limit: 300 }, // authenticated requests per user, the assistant excepted
};

// A store error lets the request through (passOnStoreError): a database hiccup must never block a login.
// Only the error's class is logged, because a driver message can name the database host.
const logger = {
  warn: (...args) => console.warn('[rateLimit]', ...args),
  error: (err, message) => console.error(`[rateLimit] ${message ?? ''} ${err?.name ?? 'Error'}`),
};

// The one way to build a limiter: shared store, 429 RATE_LIMITED with Retry-After and details.retryAfter (seconds).
function durableLimit(name, message, options = {}) {
  return rateLimit({
    ...LIMITS[name],
    store: new MongoStore(name),
    passOnStoreError: true,
    logger,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res, next) => next(new AppError(429, 'RATE_LIMITED', message, { retryAfter: Number(res.getHeader('Retry-After')) })),
    ...options,
  });
}

// Brute-force guard on /auth/login and /auth/register (docs/04 §4.3): 10 failed attempts per IP in 15 minutes. Successful
// calls do not count, so people sharing one IP (a family, a class, the demo) are never blocked by normal logins.
export const authRateLimit = durableLimit('loginIp', 'Too many attempts, please try again later', { skipSuccessfulRequests: true });

// The same guard per account: 10 failed logins per e-mail in an hour, from any IP. The key is the typed address, whether
// an account has it or not, so the answer says nothing about which accounts exist. A successful login resets it (routes/auth.js).
export const accountKey = (req) => String(req.body?.email ?? '').trim().toLowerCase();
export const loginAccountRateLimit = durableLimit('loginAccount', 'Too many attempts, please try again later', {
  skipSuccessfulRequests: true,
  keyGenerator: accountKey,
});

// Gmail stops an account that sends too many mails to fake or mistyped addresses, and then nobody can sign up, so the
// code mails have their own per-IP guard (docs/02 §2.12.1): 10 requests per IP per 15 minutes on register, resend and
// password/forgot, successful ones included. Off when codes are off, because then nothing is mailed.
export const mailRateLimit = durableLimit('mail', 'Too many code emails, please try again later', { skip: () => !canSendCodes() });

// With codes off, register makes the account at once, so every attempt counts: 10 sign-ups per IP an hour.
export const registerNoMailRateLimit = durableLimit('registerNoMail', 'Too many sign-ups, please try again later', { skip: () => canSendCodes() });

// PATCH /users/me/password: 5 wrong current passwords per user in 15 minutes. Only the 401 counts, not a bad new password.
export const passwordRateLimit = durableLimit('password', 'Too many attempts, please try again later', {
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode !== 401,
  keyGenerator: (req) => req.user.id,
});

// The user of a valid access token, checked the way requireAuth checks it; undefined without one (requireAuth answers those).
function verifiedUserId(req) {
  const probe = { get: (name) => req.get(name) };
  try {
    requireAuth(probe, null, () => {});
    return probe.user.id;
  } catch {
    return undefined;
  }
}

// Not counted by the API limit: the assistant (it has its own daily cap), and the routes an owner needs to throw out a stolen
// session, which shares the user's count: /sessions (list, revoke) and /users/me/password (it has passwordRateLimit).
const NOT_API_LIMITED = /^\/(assistant|sessions)(\/|$)|^\/users\/me\/password\/?$/i;

// Every other authenticated /api request: 300 per user in 5 minutes.
export const apiUserRateLimit = durableLimit('api', 'Too many requests, please try again later', {
  skip: (req) => NOT_API_LIMITED.test(req.path) || !verifiedUserId(req),
  keyGenerator: verifiedUserId,
});

// GET /api/health/agent is public (docs/04 §4.4): `monitor` on the GPU host calls it once a minute, and each call makes Express call the agent. Its own limit, not authRateLimit
// (a spent login limit must not blind the monitor, and the other way round): 120 calls a minute per IP, so monitor's one call a minute and any burst of a person always pass.
// It runs before the database is connected (the route needs none), so it counts in memory, per instance.
export const agentHealthRateLimit = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (req, res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many requests, please try again later')),
});
