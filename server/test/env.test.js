import { readFile } from 'node:fs/promises';
import { expect, test } from 'vitest';
import { parseEnv } from '../src/config/env.js';

test('TC-NF-09 the API refuses to start when a required variable is missing or invalid, naming it but not leaking values', () => {
  const source = {
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: 'short',
    TELEGRAM_WEBHOOK_SECRET: 'not allowed: hunter2', // optional, but checked when set
  };

  let message = '';
  try {
    parseEnv(source);
  } catch (err) {
    message = err.message;
  }

  expect(message).toMatch(/MONGODB_URI/);
  expect(message).toMatch(/JWT_ACCESS_SECRET/);
  expect(message).toMatch(/TELEGRAM_WEBHOOK_SECRET/);
  expect(message).not.toMatch(/hunter2|short/);
});

test('TC-NF-09 production needs only MONGODB_URI and JWT_ACCESS_SECRET; bot, KIE and seed variables are optional', () => {
  const env = parseEnv({
    NODE_ENV: 'production',
    MONGODB_URI: 'mongodb+srv://PASTE_USER:PASTE_PASSWORD@PASTE_HOST/finance',
    JWT_ACCESS_SECRET: 'a'.repeat(64),
    KIE_URL: '', // an empty value, as copied from .env.example, counts as not set
    TELEGRAM_BOT_TOKEN: 'PASTE_TELEGRAM_BOT_TOKEN',
  });

  expect(env.KIE_URL).toBeUndefined();
  expect(env.ZALO_BOT_TOKEN).toBeUndefined();
  expect(env.TELEGRAM_WEBHOOK_SECRET).toBeUndefined();
  expect(env.APP_URL).toBeUndefined();
  expect(env.TELEGRAM_BOT_TOKEN).toBe('PASTE_TELEGRAM_BOT_TOKEN');
});

test('TC-NF-09 test mode fills every variable with a default and coerces numbers', () => {
  const env = parseEnv({ NODE_ENV: 'test', PORT: '4110' });

  expect(env.PORT).toBe(4110);
  expect(env.REFRESH_TOKEN_TTL_DAYS).toBe(7);
  expect(env.JWT_ACCESS_SECRET.length).toBeGreaterThanOrEqual(32);
  expect(env.TELEGRAM_WEBHOOK_SECRET).toBe('test-telegram-secret');
});

test('TC-F7-11 WHATSAPP_NUMBER must be international digits and ZALO_BOT_URL an https URL that fits the card QR; both are optional', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  const unset = parseEnv(base);
  expect(unset.WHATSAPP_NUMBER).toBeUndefined();
  expect(unset.ZALO_BOT_URL).toBeUndefined();
  expect(parseEnv({ ...base, WHATSAPP_NUMBER: '84901234567', ZALO_BOT_URL: 'https://zalo.me/123' })).toMatchObject({
    WHATSAPP_NUMBER: '84901234567',
    ZALO_BOT_URL: 'https://zalo.me/123',
  });
  // The link card's QR encoder holds at most 106 bytes (client qrCode.ts).
  const zaloUrl = (bytes) => `https://zalo.me/${'a'.repeat(bytes - 'https://zalo.me/'.length)}`;
  expect(parseEnv({ ...base, ZALO_BOT_URL: zaloUrl(106) }).ZALO_BOT_URL).toHaveLength(106);
  // wa.me wants the international number without "+", spaces, dashes or a leading 0; a plain http link is refused.
  for (const bad of [
    { WHATSAPP_NUMBER: '+84 901 234 567' },
    { WHATSAPP_NUMBER: '0901-234-567' },
    { WHATSAPP_NUMBER: '0901234567' },
    { ZALO_BOT_URL: 'http://zalo.me/123' },
    { ZALO_BOT_URL: 'zalo.me/123' },
    { ZALO_BOT_URL: 'https:zalo.me/123' }, // as an href this opens our own site's /zalo.me/123
    { ZALO_BOT_URL: 'https:/zalo.me/123' },
    { ZALO_BOT_URL: zaloUrl(107) },
    { ZALO_BOT_URL: `https://zalo.me/${'ạ'.repeat(31)}` }, // 47 characters, 109 bytes
  ]) {
    expect(() => parseEnv({ ...base, ...bad }), JSON.stringify(bad)).toThrow(Object.keys(bad)[0]);
  }
});

test('TC-F8-41 the four WhatsApp settings are optional; when set, the phone number ID must be digits (it goes into a Graph API URL)', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  const unset = parseEnv({ ...base, WHATSAPP_ACCESS_TOKEN: '' }); // an empty value counts as not set
  for (const key of ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN']) expect(unset[key]).toBeUndefined();

  const set = { WHATSAPP_ACCESS_TOKEN: 'EAAJB123', WHATSAPP_PHONE_NUMBER_ID: '106540352242922', WHATSAPP_APP_SECRET: 'a1b2c3', WHATSAPP_VERIFY_TOKEN: 'verify me' };
  expect(parseEnv({ ...base, ...set })).toMatchObject(set);
  for (const bad of ['106540352242922/messages', '../me', '12 3', 'abc', `${'1'.repeat(31)}`]) {
    expect(() => parseEnv({ ...base, ...set, WHATSAPP_PHONE_NUMBER_ID: bad }), bad).toThrow('WHATSAPP_PHONE_NUMBER_ID');
  }
  // Under NODE_ENV=test the suites get harmless defaults, so they need no server/.env.
  expect(parseEnv({ NODE_ENV: 'test' })).toMatchObject({ WHATSAPP_ACCESS_TOKEN: 'test-whatsapp-token', WHATSAPP_PHONE_NUMBER_ID: '1234567890' });
});

const gmail = (e) => [e.GMAIL_USER, e.GMAIL_APP_PASSWORD];

test('TC-NF-21 GMAIL_USER and GMAIL_APP_PASSWORD are optional, alone or together, and an empty value counts as not set', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  expect(gmail(parseEnv(base))).toEqual([undefined, undefined]);
  expect(gmail(parseEnv({ ...base, GMAIL_USER: '', GMAIL_APP_PASSWORD: '' }))).toEqual([undefined, undefined]);
  expect(gmail(parseEnv({ ...base, GMAIL_USER: 'sender@gmail.com' }))).toEqual(['sender@gmail.com', undefined]);
  expect(gmail(parseEnv({ ...base, GMAIL_APP_PASSWORD: 'abcdefghijklmnop' }))).toEqual([undefined, 'abcdefghijklmnop']);
  // The same in development, where the sender is also optional.
  expect(gmail(parseEnv({ ...base, NODE_ENV: 'development' }))).toEqual([undefined, undefined]);
});

test('TC-NF-21 the app password loses every whitespace character, so the four groups Google shows can be pasted as shown', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64), GMAIL_USER: 'sender@gmail.com' };
  expect(parseEnv({ ...base, GMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' }).GMAIL_APP_PASSWORD).toBe('abcdefghijklmnop');
  expect(parseEnv({ ...base, GMAIL_APP_PASSWORD: ' abcd\tefgh\u00a0ijkl\r\nmnop \n' }).GMAIL_APP_PASSWORD).toBe('abcdefghijklmnop');
  // Only spaces is not a password: the same as unset, so a stray space cannot stop the API from booting.
  expect(parseEnv({ ...base, GMAIL_APP_PASSWORD: '   ' }).GMAIL_APP_PASSWORD).toBeUndefined();
});

test('TC-NF-21 a space or newline pasted around GMAIL_USER is dropped, so it cannot stop the API from booting', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  for (const pasted of [' sender@gmail.com', 'sender@gmail.com\n', 'sender@gmail.com ', '\tsender@gmail.com\r\n']) {
    expect(parseEnv({ ...base, GMAIL_USER: pasted }).GMAIL_USER, JSON.stringify(pasted)).toBe('sender@gmail.com');
  }
  // Only whitespace is not an address: the same as unset.
  expect(parseEnv({ ...base, GMAIL_USER: ' \n' }).GMAIL_USER).toBeUndefined();
});

test('TC-NF-21 GMAIL_USER must be an e-mail address; the startup error names it but not its value', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  let message = '';
  try {
    parseEnv({ ...base, GMAIL_USER: 'not an address hunter2' });
  } catch (err) {
    message = err.message;
  }
  expect(message).toMatch(/GMAIL_USER/);
  expect(message).not.toMatch(/hunter2/);
});

test('TC-NF-21 under NODE_ENV=test neither Gmail variable has a default: a default would turn mail on in every suite', () => {
  expect(gmail(parseEnv({ NODE_ENV: 'test' }))).toEqual([undefined, undefined]);
  expect(gmail(parseEnv({ NODE_ENV: 'test', GMAIL_USER: 'sender@gmail.com' }))).toEqual(['sender@gmail.com', undefined]);
});

const agent = (e) => [e.AGENT_URL, e.AGENT_SECRET];

test('TC-F14-90 AGENT_URL and AGENT_SECRET are optional, alone or together, and an empty value counts as not set; AGENT_PUBLIC_URL is not read by the server', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  expect(agent(parseEnv(base))).toEqual([undefined, undefined]);
  expect(agent(parseEnv({ ...base, AGENT_URL: '', AGENT_SECRET: '' }))).toEqual([undefined, undefined]); // as copied from .env.example
  expect(agent(parseEnv({ ...base, AGENT_URL: 'https://agent.example.com' }))).toEqual(['https://agent.example.com', undefined]);
  expect(agent(parseEnv({ ...base, AGENT_SECRET: 'a'.repeat(64) }))).toEqual([undefined, 'a'.repeat(64)]);
  // The tunnel address kept on the developer's machine is only an input of tools/vercel-env-push.sh.
  expect(parseEnv({ ...base, AGENT_PUBLIC_URL: 'https://x.trycloudflare.com' })).not.toHaveProperty('AGENT_PUBLIC_URL');
});

test('TC-F14-90 AGENT_URL must be an http(s) URL; the startup error names it but not its value', () => {
  const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };
  for (const bad of ['not a url hunter2', 'agent.example.com', 'ftp://agent.example.com']) {
    let message = '';
    try {
      parseEnv({ ...base, AGENT_URL: bad });
    } catch (err) {
      message = err.message;
    }
    expect(message, bad).toMatch(/AGENT_URL/);
    expect(message, bad).not.toMatch(/hunter2/);
  }
  expect(parseEnv({ ...base, AGENT_URL: 'http://127.0.0.1:8310' }).AGENT_URL).toBe('http://127.0.0.1:8310'); // the local address of a developer on the GPU host
});

test('TC-F14-90 under NODE_ENV=test both get a dummy value on a host that is not this machine, so an unstubbed call to the agent cannot reach anything', () => {
  const [url, secret] = agent(parseEnv({ NODE_ENV: 'test' }));
  expect(new URL(url).hostname).not.toMatch(/^(localhost|127\.|0\.0\.0\.0|\[?::1)/);
  expect(secret).toBeTruthy();
  expect(agent(parseEnv({ NODE_ENV: 'test', AGENT_URL: 'http://other.test' }))[0]).toBe('http://other.test');
});

// T64 (docs/04 §4.2): the model gate's two variables.
const ALL_CHANNELS = ['web', 'telegram', 'zalo', 'whatsapp'];
const prod = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/db', JWT_ACCESS_SECRET: 'a'.repeat(64) };

test('TC-F14-220 ASSISTANT_ENABLED is false and ASSISTANT_CHANNELS lists the four channels when unset or empty, also under NODE_ENV=test: the model is off by default', async () => {
  for (const source of [prod, { ...prod, ASSISTANT_ENABLED: '', ASSISTANT_CHANNELS: '' }, { NODE_ENV: 'test' }]) {
    const env = parseEnv(source);
    expect([env.ASSISTANT_ENABLED, env.ASSISTANT_CHANNELS]).toEqual([false, ALL_CHANNELS]);
  }
  // .env.example names both, empty like the other optional settings, so copying it leaves the model off.
  const example = await readFile(new URL('../../.env.example', import.meta.url), 'utf8');
  expect(example).toMatch(/^ASSISTANT_ENABLED=$/m);
  expect(example).toMatch(/^ASSISTANT_CHANNELS=$/m);
});

test('TC-F14-220 ASSISTANT_ENABLED takes true or false and ASSISTANT_CHANNELS a comma list read without case or spaces; a bad value names the variable but not its value', () => {
  expect(parseEnv({ ...prod, ASSISTANT_ENABLED: 'true' }).ASSISTANT_ENABLED).toBe(true);
  expect(parseEnv({ ...prod, ASSISTANT_ENABLED: 'false' }).ASSISTANT_ENABLED).toBe(false);
  expect(parseEnv({ ...prod, ASSISTANT_CHANNELS: 'web' }).ASSISTANT_CHANNELS).toEqual(['web']);
  expect(parseEnv({ ...prod, ASSISTANT_CHANNELS: ' Web , telegram,' }).ASSISTANT_CHANNELS).toEqual(['web', 'telegram']);

  for (const [name, bad] of [['ASSISTANT_ENABLED', 'yes hunter2'], ['ASSISTANT_CHANNELS', 'web,sms hunter2'], ['ASSISTANT_CHANNELS', ' , ']]) {
    let message = '';
    try {
      parseEnv({ ...prod, [name]: bad });
    } catch (err) {
      message = err.message;
    }
    expect(message, `${name}=${bad}`).toMatch(new RegExp(name));
    expect(message, `${name}=${bad}`).not.toMatch(/hunter2/);
  }
});
