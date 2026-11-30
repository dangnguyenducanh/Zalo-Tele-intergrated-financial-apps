import { z } from 'zod';

// Validates process.env once at startup and fails fast with the names of missing or invalid variables
// (never their values). Only MONGODB_URI and JWT_ACCESS_SECRET are required. The bot, KIE, agent, APP_URL and
// seed variables are optional and checked only when set, so the API still boots without them; a
// feature that needs a missing one answers 503 FEATURE_NOT_CONFIGURED. Under NODE_ENV=test every
// variable has a harmless default (except GMAIL_USER and GMAIL_APP_PASSWORD, which stay unset), so the
// automated suites run without server/.env.
export function parseEnv(source) {
  const isTest = source.NODE_ENV === 'test';
  const required = (schema, testDefault) => (isTest ? schema.default(testDefault) : schema);
  const optional = (schema, testDefault) => (isTest ? schema.default(testDefault) : schema.optional());

  const schema = z.object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4100),
    MONGODB_URI: required(z.string(), 'mongodb://127.0.0.1:27017/finance_test'),
    MONGODB_DB: z.string().optional(), // unset = use the database name from the URI
    JWT_ACCESS_SECRET: required(z.string().min(32), 'test-only-secret-test-only-secret-0000'),
    ACCESS_TOKEN_TTL: z.string().default('15m'),
    REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
    APP_URL: optional(z.url(), 'http://localhost:5300'),
    TELEGRAM_BOT_TOKEN: optional(z.string(), 'test-telegram-token'),
    TELEGRAM_BOT_USERNAME: optional(z.string(), 'test_bot'),
    TELEGRAM_WEBHOOK_SECRET: optional(z.string().regex(/^[A-Za-z0-9_-]{1,256}$/), 'test-telegram-secret'),
    ZALO_BOT_TOKEN: optional(z.string(), 'test-zalo-token'),
    ZALO_WEBHOOK_SECRET: optional(z.string().min(8).max(256), 'test-zalo-secret'),
    // The bot's share link (Zalo Bot Creator). The link card's QR code holds 106 bytes at most (client qrCode.ts).
    // The "//" is checked too: zod also takes "https:zalo.me/1", which as an href is a path on our own site.
    ZALO_BOT_URL: optional(
      z
        .url({ protocol: /^https$/ })
        .regex(/^https:\/\//i, 'must start with https://')
        .refine((url) => Buffer.byteLength(url) <= 106, 'at most 106 bytes, so it fits the QR code'),
      'https://zalo.me/test-bot',
    ),
    WHATSAPP_NUMBER: optional(z.string().regex(/^[1-9]\d{5,14}$/), '84900000000'), // international (no leading 0), digits only, for wa.me links
    // The WhatsApp bot (docs/04 §4.2): all four are needed, see whatsappConfigured(). The phone number ID is a path
    // segment of the Graph API URL, so only digits are accepted.
    WHATSAPP_ACCESS_TOKEN: optional(z.string(), 'test-whatsapp-token'),
    WHATSAPP_PHONE_NUMBER_ID: optional(z.string().regex(/^\d{1,30}$/), '1234567890'),
    WHATSAPP_APP_SECRET: optional(z.string(), 'test-whatsapp-secret'),
    WHATSAPP_VERIFY_TOKEN: optional(z.string(), 'test-whatsapp-verify-token'),
    // Email codes (docs/02 §2.12.4): mail is on only when both are set. Unlike the other optional variables they have NO
    // NODE_ENV=test default, because a default would turn mail on in every suite. Set only in the Vercel dashboard, never in server/.env (D8).
    // Whitespace around the pasted address is dropped, and only whitespace counts as not set (as for the password).
    GMAIL_USER: z
      .string()
      .trim()
      .transform((user) => user || undefined)
      .pipe(z.email().optional())
      .optional(),
    // Google shows the app password in four groups; whatever whitespace came with the paste is dropped, and spaces alone count as not set.
    GMAIL_APP_PASSWORD: z
      .string()
      .transform((password) => password.replace(/\s/g, '') || undefined)
      .optional(),
    // The KIE reader's settings (docs/04 §4.8): kept, but since T72 a receipt photo is read through the agent service, so nothing calls KIE.
    KIE_URL: optional(z.url(), 'http://127.0.0.1:9'),
    KIE_API_KEY: optional(z.string(), 'test-kie-key'),
    // The agent service (docs/02 §2.11.6): it is called only when both are set, so unset the API still boots and a question gets
    // the help text. The test default is a made-up host that is not this machine, so a call nobody stubbed reaches nothing.
    // AGENT_PUBLIC_URL is only an input of tools/vercel-env-push.sh and is not read here.
    AGENT_URL: optional(z.url({ protocol: /^https?$/ }), 'http://agent.test'),
    AGENT_SECRET: optional(z.string(), 'test-agent-secret'),
    // The daily cron (docs/02 §2.11.2): Vercel sends it as "Authorization: Bearer <CRON_SECRET>". Unset, the cron route answers 401 to everyone,
    // so deploying without it is safe and sends nothing.
    CRON_SECRET: optional(z.string(), 'test-cron-secret'),
    // The model gate (docs/02 §2.11.4, docs/04 §4.11). ASSISTANT_ENABLED is the ceiling the admin's runtime switch cannot lift (default false: the model is
    // off); ASSISTANT_CHANNELS lists where the model may answer (templates answer on every channel). Only the model: pipeline skills answer either way.
    ASSISTANT_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
    ASSISTANT_CHANNELS: z
      .string()
      .default('web,telegram,zalo,whatsapp')
      .transform((list) => list.split(',').map((channel) => channel.trim().toLowerCase()).filter(Boolean))
      .pipe(z.array(z.enum(['web', 'telegram', 'zalo', 'whatsapp'])).min(1)),
    SEED_ADMIN_EMAIL: z.string().optional(), // used by `npm run seed` only
    SEED_ADMIN_PASSWORD: z.string().optional(),
  });

  // An empty value (`KIE_URL=` as in .env.example) counts as not set.
  const values = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== ''));
  const result = schema.safeParse(values);
  if (!result.success) {
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export const env = parseEnv(process.env);

// The WhatsApp webhook and the replies need all four settings. With one unset the bot is off: the webhook answers
// 503 FEATURE_NOT_CONFIGURED and the link card has no WhatsApp button. Read at call time, so tests can unset one.
export const whatsappConfigured = () =>
  ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_APP_SECRET', 'WHATSAPP_VERIFY_TOKEN'].every((key) => env[key]);
