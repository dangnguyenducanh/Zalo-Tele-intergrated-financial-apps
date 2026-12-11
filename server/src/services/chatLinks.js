import { createHash, randomBytes, randomInt } from 'node:crypto';
import mongoose from 'mongoose';
import { env, whatsappConfigured } from '../config/env.js';
import { ChatLink } from '../models/ChatLink.js';
import { LinkCode } from '../models/LinkCode.js';
import { blockedUntil, countHit, undoHit } from '../models/RateLimit.js';
import { AppError } from '../utils/AppError.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // A–Z and 2–9 without I and O, which look like 1 and 0
const CODE_LENGTH = 8; // 32^8 ≈ 1.1e12; codes of 6 made before the change still work until they expire (the lookup is by hash)
const CODE_TTL_MS = 10 * 60 * 1000;
const WRONG_CODES = 5; // wrong codes per sender and per chat within one window …
const WRONG_CODE_WINDOW_MS = 10 * 60 * 1000; // … before the bot stops checking codes from them until the window ends

// The one rule for how a code is written: shown as "ABCD-EFGH", typed with or without the dash, spaces, in any case.
const formatCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;
const normalizeCode = (typed) => typed.replace(/[\s-]/g, '').toUpperCase();

const hashSecret = (secret) => createHash('sha256').update(secret).digest('hex');

// POST /chat-links/code: a random 8-character code for 10 minutes, shown as XXXX-XXXX, plus one link per chat app (null when that
// app's setting is missing; WhatsApp also needs its four webhook settings, or the bot could not answer). Telegram
// sends "/start CODE" after one tap on Start; WhatsApp opens the chat with "/link CODE" already typed; a Zalo bot
// link carries no data, so the user pastes "/link CODE" there.
export async function createLinkCode(userId) {
  const raw = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
  const code = formatCode(raw);
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await LinkCode.create({ userId, codeHash: hashSecret(raw), expiresAt });
  const { TELEGRAM_BOT_USERNAME: telegram, WHATSAPP_NUMBER: whatsapp, ZALO_BOT_URL: zalo } = env;
  const links = {
    telegram: telegram ? `https://t.me/${telegram}?start=${code}` : null,
    whatsapp: whatsapp && whatsappConfigured() ? `https://wa.me/${whatsapp}?text=${encodeURIComponent(`/link ${code}`)}` : null,
    zalo: zalo ?? null,
  };
  return { code, expiresAt, links };
}

// GET /chat-links: the user's linked chat accounts, oldest first.
export async function listChatLinks(userId) {
  const links = await ChatLink.find({ userId }).sort({ createdAt: 1, _id: 1 });
  return links.map(({ id, platform, displayName, createdAt, viaClaim, claimNoticeDismissedAt }) => ({
    id,
    platform,
    displayName,
    createdAt,
    viaClaim,
    claimNoticeDismissedAt,
  }));
}

// DELETE /chat-links/:id: unlink. The chat can then be linked again, to any account, with a new code or claim link:
// a claim link it got before it was linked (say with a website code) must not work again.
export async function deleteChatLink(userId, linkId) {
  const link = await ChatLink.findOne({ _id: linkId, userId });
  if (!link) throw new AppError(404, 'NOT_FOUND', 'Chat link not found');
  // The claim link goes first: a Confirm running right now looks for its row after linking (claimChat).
  await LinkCode.deleteOne({ 'chat.platform': link.platform, 'chat.platformUserId': link.platformUserId });
  await link.deleteOne();
}

// Password reset (docs/02 §2.12.3, decision D3): every chat of the user is unlinked, on every platform, and the user's
// link codes go with them, so a code made before the reset cannot link a chat after it. Claim links of those chats go too,
// as in deleteChatLink. Transactions and drafts stay. The bot needs no change: an unlinked chat gets the please-link reply.
export async function unlinkAllChats(userId) {
  await LinkCode.deleteMany({ userId });
  const chats = (await ChatLink.find({ userId }).select('platform platformUserId').lean()).map((link) => ({
    'chat.platform': link.platform,
    'chat.platformUserId': link.platformUserId,
  }));
  if (chats.length) await LinkCode.deleteMany({ $or: chats });
  await ChatLink.deleteMany({ userId });
}

// PATCH /chat-links/:id/claim-notice: the user has seen the "Not you? [Unlink]" notice of a claim-made link.
export async function dismissClaimNotice(userId, linkId) {
  const { matchedCount } = await ChatLink.updateOne({ _id: linkId, userId }, { claimNoticeDismissedAt: new Date() });
  if (matchedCount === 0) throw new AppError(404, 'NOT_FOUND', 'Chat link not found');
}

// The bot redeems a code for a chat ({ platform, platformUserId, chatId, displayName }).
// Marking the code used and checking it is unused and unexpired is one atomic update, so a code
// works once even if two chats send it at the same moment. Only rows with a userId are codes: a claim
// link never works here. Returns the new link, or null for a bad code.
export async function redeemLinkCode(code, chat) {
  const now = new Date();
  const linkCode = await LinkCode.findOneAndUpdate(
    {
      codeHash: hashSecret(normalizeCode(code)),
      userId: mongoose.trusted({ $exists: true }),
      usedAt: null,
      expiresAt: mongoose.trusted({ $gt: now }),
    },
    { usedAt: now },
  );
  if (!linkCode) return null;
  return ChatLink.create({ ...chat, userId: linkCode.userId });
}

// Tries at a code are counted per sender and per chat (docs/02 §2.10.2), so guessing needs a new account and a new chat
// every 5 tries. While either count is at the limit the bot checks no code and makes no claim link for that chat.
const triesKeys = ({ platform, platformUserId, chatId }) => [`link:${platform}:user:${platformUserId}`, `link:${platform}:chat:${chatId}`];

// The end of the lockout of this sender or chat, or null when it may send codes.
export const linkLockedUntil = (chat) => blockedUntil(triesKeys(chat), WRONG_CODES);

// Takes one try at a code for this sender and chat, before the code is checked: one atomic count per key, so codes sent
// at the same moment cannot all pass a read of the count first (bug-prevention §4). `allowed` while both counts, this
// try included, are at most 5; `lockedUntil` is the end of the window once either count reached 5, else null. If one of
// the two counts fails (a database error), the other is taken back, so the try counts on both keys or on neither.
export async function takeLinkTry(chat) {
  const keys = triesKeys(chat);
  const results = await Promise.allSettled(keys.map((key) => countHit(key, WRONG_CODE_WINDOW_MS)));
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) {
    const counted = keys.filter((_, i) => results[i].status === 'fulfilled');
    if (counted.length) await undoHit(counted).catch(() => {}); // the database error below is the one to report
    throw failed.reason;
  }
  const rows = results.map((result) => result.value);
  const ends = rows.filter((row) => row.count >= WRONG_CODES).map((row) => row.windowEnd);
  return { allowed: rows.every((row) => row.count <= WRONG_CODES), lockedUntil: ends.length ? new Date(Math.max(...ends)) : null };
}

// A right code gives its try back, so only wrong codes stay counted: a chat that links, is unlinked and links again is
// not locked out. Only that one try: a guesser who links a code of their own still has 5 wrong codes per window.
export const giveLinkTryBack = (chat) => undoHit(triesKeys(chat));

// A claim link for a chat that is not linked (docs/02 §2.10.3): 24 random bytes as 32 base64url characters,
// 10 minutes, single use, stored as a hash with the chat. One atomic upsert replaces the chat's older link, so
// a chat has at most one live link. Returns the token; it exists nowhere else.
export async function createClaimToken({ platform, platformUserId, chatId, displayName }) {
  const token = randomBytes(24).toString('base64url');
  await LinkCode.updateOne(
    { 'chat.platform': platform, 'chat.platformUserId': platformUserId },
    {
      'chat.chatId': chatId,
      'chat.displayName': displayName,
      codeHash: hashSecret(token),
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
      usedAt: null,
    },
    { upsert: true },
  );
  return token;
}

// The row a token opens while it can still be claimed. Only rows with a chat: a website code never matches.
// A token is hashed as received (base64url is case-sensitive).
const liveClaim = (token) => ({
  codeHash: hashSecret(token),
  'chat.platformUserId': mongoose.trusted({ $exists: true }),
  usedAt: null,
  expiresAt: mongoose.trusted({ $gt: new Date() }),
});
const invalidToken = () => new AppError(404, 'LINK_TOKEN_INVALID', 'This link has expired or was already used');

// POST /chat-links/claim/preview: which chat the token would link. Spends nothing, so Cancel leaves it to expire.
export async function previewClaim(token) {
  const claim = await LinkCode.findOne(liveClaim(token)).lean();
  if (!claim) throw invalidToken();
  // madeAt: when the chat asked for the link, so the screen can say "2 minutes ago" (an old link is a warning sign).
  return { platform: claim.chat.platform, displayName: claim.chat.displayName, madeAt: new Date(claim.expiresAt.getTime() - CODE_TTL_MS) };
}

// POST /chat-links/claim: one atomic update spends the token (so it works once), then the chat is linked to
// this user. A chat that got linked meanwhile is refused by the unique chatLinks index; the token stays spent.
// A chat that was linked and unlinked meanwhile has no claim row any more, so the new link is taken back.
export async function claimChat(userId, token) {
  const claim = await LinkCode.findOneAndUpdate(liveClaim(token), { usedAt: new Date() }).lean();
  if (!claim) throw invalidToken();
  let link;
  try {
    link = await ChatLink.create({ ...claim.chat, userId, viaClaim: true });
  } catch (err) {
    if (err.code === 11000) throw new AppError(409, 'CHAT_ALREADY_LINKED', 'This chat is already linked to an account');
    throw err;
  }
  if (await LinkCode.exists({ _id: claim._id })) return link;
  await link.deleteOne();
  throw invalidToken();
}
