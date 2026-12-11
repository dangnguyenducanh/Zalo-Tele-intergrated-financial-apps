# 3. Database (MongoDB Atlas + Mongoose)

## 3.1 Rules that apply to every collection

- **Ownership:** every user-owned document has `userId` (ref `User`). Every query filters by the `userId` from the JWT.
- **Money:** integer **VND** (`Number`, validated `Number.isSafeInteger`, `> 0` for amounts). One value (amount, opening balance, budget limit) is at most **10^13 ₫** (±10^13 for an opening balance), so sums of them stay below 2^53 and exact. The models check the ceiling for `transactions.amount` and `wallets.initialBalance`; for `budgets.limit` only the route (zod) checks it. No floats, no currency field.
- **Soft delete:** `wallets`, `categories` and `transactions` have `deletedAt: Date | null`. Normal queries add `deletedAt: null`, and "delete" sets the date (as in ezBookkeeping). `budgets` and `chatLinks` are deleted for real; `sessions` and `linkCodes` are removed by their TTL index.
- **Timestamps:** `timestamps: true` on all schemas (`createdAt`, `updatedAt`).
- **IDs:** MongoDB `ObjectId`.
- **Time zone:** dates are stored in UTC. Day and month boundaries are computed in `Asia/Ho_Chi_Minh` (UTC+7) for statistics and budgets.

## 3.2 Relationships

```mermaid
erDiagram
    USER ||--o{ SESSION : "logs in with"
    USER ||--o{ WALLET : owns
    USER ||--o{ CATEGORY : owns
    USER ||--o{ TRANSACTION : records
    USER ||--o{ BUDGET : plans
    USER ||--o{ CHAT_LINK : "links chats"
    USER |o--o{ LINK_CODE : "requests codes"
    WALLET ||--o{ TRANSACTION : "paid from"
    CATEGORY ||--o{ TRANSACTION : classifies
    CATEGORY ||--o{ BUDGET : "limited by"
    CHAT_LINK |o--o| TRANSACTION : "pending draft"
    USER |o--o| WALLET : "default wallet"
```

8 collections in the diagram, plus `channelUsage` (T49, §3.7), which has no relation. The slides require at least 3 with relations.

A `linkCodes` row belongs to one user (a code made on the website) or to none (a claim link made by the bot for a chat that is not linked yet).

*Planned (§2.11, see §3.7):* nine new collections (`channelUsage`, the tenth of the plan, is built: §3.7). `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads`, `pendingActions` and `notices` belong to a user (`USER ||--o{ AGENT_TURN`, `USER ||--o{ AGENT_MEMORY`, `USER ||--o{ AGENT_CATEGORY_VECTOR`, `USER ||--o{ RECEIPT_READ`, `USER ||--o{ PENDING_ACTION`, `USER ||--o{ NOTICE`), and each category has at most one vector (`CATEGORY ||--o| AGENT_CATEGORY_VECTOR`). An `agentSkills` row belongs to one user or, for a system skill, to none (`USER |o--o{ AGENT_SKILL`). `agentTools` and `appSettings` belong to no user. `chatLinks.lastConfirmedId` adds `CHAT_LINK |o--o| TRANSACTION : "last confirmed"`.

*Planned (§2.12, see §3.8):* one new collection, `emailCodes`, with no relation: a sign-up row is for an email that has no user yet, and a reset row finds its user by email.

*Built (T88–T90, §2.14, see §3.7):* one new collection, `modelUsage`, with no relation: one row per month and provider, the agent's count of the Haiku spend. *T91, [§2.15.3](02-features.md#2153-data-settings-and-setup):* the fields `users.assistantModel` and `users.haikuConsentAt` that T89 added are gone (no migration: a stored value is ignored and never returned).

## 3.3 Collections

### `users`

| Field | Type | Notes |
|---|---|---|
| `email` | String | required, lower-cased, **unique** |
| `passwordHash` | String | bcrypt hash (cost 10); `select: false` |
| `name` | String | 1–60 chars |
| `role` | String | `user` \| `admin`, default `user` |
| `status` | String | `active` \| `locked`, default `active` |
| `language` | String | `vi` \| `en`, default `vi` |
| `theme` | String | `light` \| `dark` \| `system`, default `system` |
| `defaultWalletId` | ObjectId → Wallet \| null | used by the bot parser and for receipt drafts; cleared when that wallet is archived or deleted. `PATCH /users/me` accepts any of the user's own non-deleted wallets, archived ones included. |
| `notify` | String | `off` \| `daily` \| `weekly`, default `off`; the B1 reminder choice (built, T53, §3.7) |
| `assistantOn` | Boolean | default `true`; the "Trợ lý" switch in Settings (built, T64). Off: the local model never runs for this user's questions; pipeline skills and templates still answer. A row saved before the field existed has none and counts as on. It covers questions only (§3.7) |
| `sessionsRevokedAt` | Date \| null | set by "revoke every session" (theft, admin lock) and by "log out other devices" / a password change (BUG-010) **before** they revoke sessions; a refresh that was already rotating re-reads it after opening its new session and revokes that session too if the stamp is not older than the chain's login (`sessions.chainStartedAt`) (BUG-006). Never sent to the client. |

Indexes: `{ email: 1 }` unique.

*Built (§2.11, see §3.7):* `notify` (T53) and `assistantOn` (T64). *Planned (§2.12, see §3.8):* no change. *Built (T88–T90, §2.14) and removed (T91, §2.15.3):* `assistantModel` and `haikuConsentAt`: Haiku 5.5 is the only model, so there is nothing to choose or consent to per user.

### `sessions` (refresh tokens)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `tokenHash` | String | SHA-256 of the refresh token; **unique** |
| `userAgent`, `ip` | String | shown on the Settings → Sessions list |
| `expiresAt` | Date | now + 7 days |
| `lastUsedAt` | Date | updated on refresh |
| `revokedAt` | Date \| null | set by logout, "log out others", admin lock, reuse detection |
| `replacedBy` | ObjectId → Session | rotation chain, used to detect a stolen token being reused |
| `chainStartedAt` | Date | when the login that began this rotation chain happened; set at login/register and copied forward by every rotation. A revoke-all kills every chain whose login is not newer than `users.sessionsRevokedAt` (BUG-006); "log out others" first moves the kept session's value just past its stamp (BUG-010). Rows from before T22 lack it and fall back to `createdAt`. |
| `chainEndedAt` | Date \| null | set on **every** row of a chain when that one device is logged out (logout, Settings → log out this device), before its live row is revoked; a refresh that was already rotating re-reads it on the rows it claimed and revokes its new session too (BUG-010). |

Indexes: `{ tokenHash: 1 }` unique; `{ userId: 1, revokedAt: 1 }`; **TTL** `{ expiresAt: 1 }, expireAfterSeconds: 0` (Atlas deletes expired sessions automatically).

### `wallets`

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `name` | String | 1–40 chars, unique per user among non-deleted, ignoring case (duplicate → 409 `NAME_TAKEN`); an archived wallet keeps its name |
| `type` | String | `cash` \| `bank` \| `ewallet` \| `credit` |
| `initialBalance` | Number (int) | ±10^13; below 0 only when `type` is `credit` (a model `pre('validate')` hook checks it when the wallet is created or its `type` or `initialBalance` changes, so older rows can still be renamed or archived, and then saves both fields together, so two edits at once cannot mix their halves; BUG-038) |
| `aliases` | [String] | bot shortcuts, e.g. `["mm","momo"]` |
| `color`, `icon` | String | UI only |
| `archived` | Boolean | hidden from pickers, kept in stats; archiving the user's default wallet clears `users.defaultWalletId` |
| `deletedAt` | Date \| null | soft delete; blocked (409) while confirmed transactions use it; deleting the user's default wallet also clears `users.defaultWalletId` |

Current balance is computed, not stored: `initialBalance + Σincome − Σexpense` over confirmed, non-deleted transactions (one aggregation).

Indexes: `{ userId: 1, deletedAt: 1 }`; `{ userId: 1, name: 1 }` **unique, partial** (only `deletedAt: null`), collation `vi` strength 2 (case-insensitive).

### `categories`

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User \| **null** | `null` = **system default template** (managed by admin) |
| `type` | String | `expense` \| `income` |
| `name` | String | ≤ 40 chars; display name for user-created categories and renamed copies. Unique per user and type among non-deleted, ignoring case, also against both `names.vi`/`names.en` of unrenamed default copies (duplicate → 409 `NAME_TAKEN`). Checked in the service, not by an index. |
| `names` | `{ vi: String, en: String }` | for defaults; shown in the current UI language |
| `keywords` | [String] | stored lower-case without diacritics; used by the bot parser |
| `icon`, `color` | String | |
| `isFallback` | Boolean | marks the "Khác / Other" category per type |
| `deletedAt` | Date \| null | soft delete; its transactions move to the fallback of the same type. The fallback cannot be deleted (409). |

On **register**, every template (`userId: null`) is copied to the new user. Admin edits to templates affect only users who register afterwards.

Indexes: `{ userId: 1, type: 1, deletedAt: 1 }`.

*Planned (§2.11.2 A7, see §3.7):* the bot also adds words to `keywords`.

### `transactions`

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `walletId` | ObjectId → Wallet | required |
| `categoryId` | ObjectId → Category | required |
| `type` | String | `expense` \| `income` |
| `amount` | Number (int) | > 0, VND |
| `note` | String | ≤ 200 chars |
| `occurredAt` | Date | when the money moved |
| `status` | String | `draft` \| `confirmed` (web entries are created `confirmed`) |
| `source` | String | `web` \| `telegram` \| `zalo` \| `whatsapp` \| `receipt` (a bot photo takes its platform as `source`; `receipt` stays for web uploads) |
| `chatRef` | `{ platform, chatId, messageId }` | for bot drafts; used to edit/answer the bot message and for idempotency |
| `undelivered` | Boolean, absent unless `true` | **built, T62.** Only a recurring-bill draft the daily cron made (B3) carries it, until its text was sent to its chat. While it is `true` no chat message can reach the draft (`ok`, `huy`, a Zalo amount correction, `/sua`, `chia N`, a typed category name; the digest does not send it again); the web Bot inbox lists it as any draft. Cleared (`$unset`) after a successful send, and never part of the API's JSON |
| `receipt` | `{ merchant, address, date, total, items:[{name, quantity, unitPrice, amount}], reconciled: Boolean, kieMs: Number, fileRef: String }` | only for receipt drafts |
| `deletedAt` | Date \| null | |

Indexes:
- `{ userId: 1, status: 1, occurredAt: -1 }`: lists, dashboard
- `{ userId: 1, categoryId: 1, occurredAt: -1 }`: budgets, stats by category
- `{ userId: 1, walletId: 1 }`: wallet balance
- `{ "chatRef.platform": 1, "chatRef.chatId": 1, "chatRef.messageId": 1 }` **unique, partial** (only when `chatRef` exists). `messageId` is `"<platform message id>:<line>"` (a receipt uses line 1). If Telegram, Zalo or WhatsApp retries the same webhook, no second draft is created. `chatRef.platform` is `telegram` \| `zalo` \| `whatsapp` (without `whatsapp` every WhatsApp draft would fail validation); for WhatsApp, `chatId` is the BSUID and `messageId` is `"<wamid>:<line>"` (§3.6).

*Built (T58, §2.11.2 A3, see §3.7):* `note` and `receipt.merchant` are saved NFC-normalized, by a setter on each path (create, edit and the confirm's update all pass through it).

*Built (T62, §2.11.2 B3):* a recurring-bill draft made by the daily cron uses `chatRef.messageId = rec:<due date>:<key>` (`rec:2026-12-01:tien-nha`: the day the bill is due, then the note's first 2 words without accents, joined with `-`), has `source` equal to the chat's platform, is made flagged `undelivered`, and is made in one chat only. The unique `chatRef` index stops a second run in that chat; the cron also looks for any row of the same user with that `messageId` (any chat, any status, soft-deleted too) before it makes one, so a changed chat, or a bill the user saved or discarded, gets no second draft.

### `budgets`

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `categoryId` | ObjectId → Category \| null | `null` = overall monthly budget; otherwise one of the user's non-deleted **expense** categories (not found → 404, income → 400) |
| `month` | String | `YYYY-MM` (Vietnam time) |
| `limit` | Number (int) | > 0 VND, ≤ 10^13 (ceiling checked by the route) |

Indexes: `{ userId: 1, month: 1, categoryId: 1 }` **unique** (one budget per category per month; duplicates → 409).
Budget usage = Σ confirmed expenses in that category and month (aggregation).
A budget whose category was deleted is hidden from the list and skipped by "copy last month".

### `chatLinks`

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `platform` | String | `telegram` \| `zalo` \| `whatsapp` |
| `platformUserId` | String | Telegram `from.id` / Zalo `from.id` / WhatsApp: the user's business-scoped user ID (BSUID), never the phone number (§3.6) |
| `chatId` | String | where to send replies (WhatsApp: the same BSUID) |
| `displayName` | String | shown on the Bot inbox (WhatsApp: the profile name) |
| `pendingTransactionId` | ObjectId → Transaction \| null | the draft a typed `ok`/`huy` (Telegram and Zalo) or a Zalo amount-only correction acts on; set by text and receipt drafts, and by a recurring-bill draft once it was shown (unless a draft the user had seen already waits). If it is no longer a waiting draft, the newest waiting draft from that chat is used. **A draft with `transactions.undelivered` set is never picked, by the pointer or by the fallback** (§3.3 `transactions`, decision D25, built T62). |
| `viaClaim` | Boolean | default `false`; `true` for a link made by a claim link (§2.10.5). Older rows read as `false` through the default, so no migration |
| `claimNoticeDismissedAt` | Date \| null | when the user dismissed the "Not you? [Unlink]" notice; the Bot inbox shows it while `viaClaim && !claimNoticeDismissedAt` |

Indexes: `{ platform: 1, platformUserId: 1 }` **unique** (one web account per chat account, and the backstop when a chat was linked between its claim link and Confirm); `{ userId: 1 }`.

Rows are created two ways: by `/start CODE` / `/link CODE` in the chat (from the message plus the code's `userId`) and by `POST /api/chat-links/claim` (from the claim link's `chat` plus the logged-in user, with `viaClaim: true`).

*Planned (§2.11, see §3.7):* one field, `lastConfirmedId`, for fixing or undoing from chat.

### `linkCodes`

A one-time secret that links a chat to a web account. Two kinds of row:

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | set only on a **code**, made on the website |
| `chat` | `{ platform, platformUserId, chatId, displayName }` | set only on a **claim link**, made by the bot; the four fields mean the same as in `chatLinks` (whose model checks the platform) |
| `codeHash` | String | SHA-256 of the 6-char code (A–Z, 2–9, no look-alikes), or of the claim link's token |
| `expiresAt` | Date | now + 10 minutes |
| `usedAt` | Date \| null | one-time use |

| | Code (F7) | Claim link (§2.10.3) |
|---|---|---|
| Created by | `POST /api/chat-links/code` on the website | the bot, when a chat that is not linked sends anything except a valid `/start CODE` or `/link CODE` (a wrong or expired code counts as anything) |
| Secret | 6 characters | 24 random bytes as a 32-character base64url token |
| Used by | the chat: `/start CODE` (Telegram deep link) or `/link CODE` | the website: `POST /api/chat-links/claim { token }`, after `/link?t=<token>` and Confirm |
| Matches only rows with | `userId` | `chat` |
| How many | at most 5 new codes per user per 10 minutes (rate limit) | at most one live claim link per chat |

- **Exactly one of `userId` and `chat` is set**, checked by a model validator on `create`/`save`. The bot's upsert of a claim link is an `updateOne`, which does not run that validator; there the rule holds because the update never writes `userId`.
- **Neither kind works in the other's place.** Each lookup is one atomic update (`codeHash`, `usedAt: null`, `expiresAt` in the future → set `usedAt`) that also requires `userId` (redeeming in the chat) or `chat` (claiming on the website). `POST /api/chat-links/claim/preview` matches the same way and changes nothing, so Cancel leaves the token to expire. No match (unknown, used, expired, or the other kind) → 404 `LINK_TOKEN_INVALID` on the website.
- **Hashing.** Both kinds are stored as a SHA-256 (hex). A code is trimmed and upper-cased before hashing; base64url is case-sensitive, so a token is hashed exactly as received.
- **One claim link per chat.** The bot writes it with one atomic upsert on (`chat.platform`, `chat.platformUserId`), which replaces the chat's older row, so the older link stops working.
- **Unlinking deletes the chat's claim row** (`DELETE /api/chat-links/:id`). A claim link made before the chat was linked (say with a website code) therefore never works again; while the chat is linked it answers 409. The claim row is deleted before the `chatLinks` row, and a claim reads its row again after creating its link, so an unlink running at the same moment as Confirm wins: the new link is removed and the claim answers 404.

Indexes: `{ codeHash: 1 }` unique; **TTL** `{ expiresAt: 1 }`; `{ 'chat.platform': 1, 'chat.platformUserId': 1 }` **unique, partial** (only rows with `chat.platformUserId`), which keeps "one claim link per chat" true when two messages of a chat are handled at the same moment (MongoDB retries the losing upsert).

**Privacy.** The only thing stored for a chat that is not linked is its one claim-link row (the chat's ids and display name; no message text), which the TTL index removes. MongoDB's TTL sweep runs about once a minute, so a row can outlive `expiresAt` briefly; every lookup checks `expiresAt` itself. Only the SHA-256 of a token is stored. The token travels in the bot's reply, in `/link?t=…` (which the page removes from the address bar) and in request bodies.

### `rateLimits` (built, T111)

The shared counts of the API's rate limits (docs/04 §4.10, docs/02 §2.12.7). Every server instance reads the same rows, so a limit holds across warm Vercel instances. Only Express uses it; the agent service's role has no access.

| Field | Type | Notes |
|---|---|---|
| `_id` | String | `<limiter>:<key>`, e.g. `loginIp:203.0.113.7`, `loginAccount:lan@example.com`, `api:<userId>` |
| `count` | Number | hits in the current window |
| `resetAt` | Date | end of the window |

One atomic `findOneAndUpdate` (an update pipeline, upsert) per hit: inside the window `count + 1`, after it a new window at 1, so a row the TTL monitor has not removed yet never carries old hits. Index: **TTL** `{ resetAt: 1 }`.

## 3.4 Key aggregations

| Purpose | Pipeline sketch |
|---|---|
| Month summary | `$match {userId, status:'confirmed', deletedAt:null, occurredAt in month}` → `$group {_id:'$type', total:{$sum:'$amount'}}` |
| By category | same `$match` + `type` (query param, `expense` by default, `income` allowed) → `$group {_id:'$categoryId', total}` → names from the user's categories (deleted ones too) |
| Daily trend | same `$match` → `$group {_id:{$dateToString:{format:'%Y-%m-%d', date:'$occurredAt', timezone:'Asia/Ho_Chi_Minh'}}, total}` |
| Wallet balances | `$match {userId, status:'confirmed', deletedAt:null}` → `$group {_id:'$walletId', net:{$sum: income ? amount : -amount}}`; no join: the code adds `initialBalance + net` to each wallet in JS, on every read |
| Budget usage | by-category result joined with `budgets` for the month |

## 3.5 Seed data

**Admin user:** created by `npm run seed` from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` (env only, never committed). `npm run seed:test` also creates userA and userB from `TEST_USER_A_EMAIL` / `TEST_USER_A_PASSWORD` and `TEST_USER_B_EMAIL` / `TEST_USER_B_PASSWORD`. Accounts are only created when missing.

**Older accounts:** every seed run gives the default wallet and categories to any account that has no wallets / no categories yet.

**Default categories (templates):**

| Type | vi | en | Keywords (examples) |
|---|---|---|---|
| expense | Ăn uống | Food & drinks | pho, bun, com, banh mi, cafe, ca phe, tra sua, an sang, an trua, coffee, lunch, dinner |
| expense | Đi lại | Transport | grab, be, xanh sm, taxi, xang, gui xe, bus, ve xe, parking, fuel |
| expense | Mua sắm | Shopping | shopee, lazada, tiki, quan ao, giay, sieu thi, circle k, winmart, shopping |
| expense | Hoá đơn | Bills | dien, nuoc, internet, wifi, dien thoai, 4g, electricity, water |
| expense | Nhà ở | Housing | tien nha, tien tro, thue nha, rent |
| expense | Giải trí | Entertainment | phim, cgv, netflix, spotify, game, movie |
| expense | Sức khoẻ | Health | thuoc, kham, benh vien, nha khoa, pharmacy |
| expense | Giáo dục | Education | sach, hoc phi, khoa hoc, book, course |
| expense | Khác *(fallback)* | Other | — |
| income | Lương | Salary | luong, salary |
| income | Thưởng | Bonus | thuong, bonus |
| income | Được tặng | Gifts | li xi, mung tuoi, gift |
| income | Thu khác *(fallback)* | Other income | nhan, received |

**Default wallets on register:** "Tiền mặt / Cash" (`cash`, aliases `tm`, `cash`) set as the default wallet.

## 3.6 WhatsApp (§2.10, built by card T34 #74)

What WhatsApp changes in §3.3. It adds no collection and no index. The enums above already list `whatsapp` (adding values needs no data migration), and nothing else in the data model differs from Telegram and Zalo except what the key is.

### `chatLinks`

- `platformUserId` and `chatId` are the user's **business-scoped user ID** (BSUID): `from_user_id` on the message (the contact's `user_id` is the same value). Meta omits `from` (the phone number) for users who adopted a WhatsApp username, so the phone number is never the key. A BSUID is scoped to one Meta business portfolio and Meta may regenerate it when the user changes their phone number; the chat then looks like a new, unlinked one and links again.
- Replies are sent with `recipient_type: "individual"` and `recipient: <BSUID>`, never `to` (§2.10.4). `displayName` is the profile name of the contact whose `user_id` equals the BSUID.
- WhatsApp rows are created the same two ways as the others (§3.3). `{ platform: 1, platformUserId: 1 }` unique means one web account per WhatsApp user.

### `transactions`

- `source` is `whatsapp` for drafts from the WhatsApp bot, text and receipt photos alike.
- `chatRef = { platform: 'whatsapp', chatId: <BSUID>, messageId: '<wamid>:<line>' }`, from the message `id`. The unique partial `chatRef` index is what turns a second delivery of the same `wamid` into no second draft (§2.10.4).

### Privacy

- **WhatsApp: no phone number is stored.** `chatLinks`, `linkCodes.chat` and `transactions.chatRef` hold the BSUID, never a phone number: the adapter does not read `from` or `contacts[].wa_id`. The web shows `displayName` (the WhatsApp profile name), and admin stats count chats per platform without identifiers. Transaction responses still carry `chatRef` as before (the model's `toJSON` keeps it), so a WhatsApp draft's response carries the BSUID, not a phone number (test *BSUID only*, TC-F8-37).

## 3.7 Assistant and agent features (planned, §2.11)

Mostly not built yet. It lists what docs/02 §2.11 adds to §3.3; as each part is built, its change moves into §3.3 and is removed here. **Built by T44 (the agent service scaffold):** the command that creates the agent's collections, their indexes and the `usersForAgent` view (`python -m agent.setup`, below), and the agent's MongoDB role (`agent/role.json`); the rows themselves are written by the cards that follow. The questions, receipt reading and category suggestions run in the **agent service** (Python, FastAPI + LangGraph) on the GPU host, next to vLLM serving Qwen3.5-2B (§2.11.4); the backend side is in [04-backend.md §4.11](04-backend.md). Where a shape is not named in §2.11, this section says so or leaves it to the builder.

Two rules shape every row below:
- **Writes stay in Express.** The agent service writes only its own collections (`agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads`) and inserts proposals into `pendingActions`. *(Built, T83: also the shared `turnTraces`; built, T85 and T86: `agentConfigVersions` and `agentHealthChecks`; built, T88–T90, §2.14: `modelUsage`; none of them holds money.)* Every money write (a confirmed action card, a receipt draft, a category move, an A7 keyword) is done by Express through the same services as the web.
- **Every agent query starts with `{ userId }`** from the request context. Express sends the `userId`; the model never sees or sets it.

### New collections (planned)

| Collection | One row per | Written by | Indexes | Removed by |
|---|---|---|---|---|
| `agentSkills` | skill; system skills have `userId: null` | agent service: synced from `agent/skills/*.yaml` on start | `{ code: 1, userId: 1 }` **unique** | never (the sync updates rows; what happens to a skill removed from the YAML is left to the builder) |
| `agentTools` | tool in `agent/tools/` | agent service: synced from the tool registry on start | `{ name: 1 }` **unique** | never |
| `agentTurns` (replaces `askTurns`) | question, scheduled message, confirm reply, A7 tap event or category suggestion | agent service (Express sets only `clearedAt`) | `{ userId: 1, requestId: 1 }` **unique**; `{ userId: 1, createdAt: -1 }` | **TTL** 30 days on `createdAt` |
| `agentMemory` | short fact the user confirmed | agent service (`remember`) | `{ userId: 1, text: 1 }` **unique** | at most 200 per user; the oldest unused (`lastUsedAt`) is dropped first |
| `agentCategoryVectors` | user category | agent service (`categorize_graph`) | `{ userId: 1, categoryId: 1 }` **unique** | never; a stale row is re-embedded, a deleted category's row is skipped |
| `receiptReads` | receipt photo read, by either reader | agent service (`receipt_graph`, and the receipt eval for KIE rows) | `{ userId: 1, createdAt: -1 }` | **TTL** 90 days on `createdAt` |
| `pendingActions` | action card the agent proposed (C3, §2.11.4) | agent service inserts; Express flips the status | not named in §2.11 | **TTL** 10 minutes after `expiresAt` |
| `notices` | proactive message sent (B tier, §2.11.2) | Express | `{ userId: 1, kind: 1, key: 1 }` **unique** | not stated |
| `channelUsage` (built, T49) | platform and month | Express | `{ platform: 1, month: 1 }` **unique** | never (one row per platform per month) |
| `appSettings` | — (a single row) | Express (admin) | `_id` only | never |
| `modelUsage` *(built, T88–T90, §2.14)* | month and provider (`anthropic`) | agent service (one `$inc` upsert per Haiku call); read by Express for `/admin/health` | `{ month: 1, provider: 1 }` **unique** | never (one row per month) |

**Who creates them.** Not the agent service: its role has no index, collection or drop right (decision D14, default taken 2026-11-25), and it creates nothing when it starts. `python -m agent.setup`, run with the **app user's** `MONGODB_URI` (§6.13 of [06-deployment.md](06-deployment.md)), creates the seven collections of this table that the agent writes (`agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads`, `pendingActions`), every index above, the TTL indexes (`agentTurns` and `receiptReads` on their own `{ createdAt: 1 }`, since a TTL index covers one field; `pendingActions` on `{ expiresAt: 1 }`) and the `usersForAgent` view below. Running it again is safe. After any card that changes an agent index or that view, run setup again with the app user. `notices`, `channelUsage` and `appSettings` are Express's and not part of it. *(Built, T88–T90, §2.14: `modelUsage` is the agent's and is created by setup too, with its unique index; the count of collections it prints goes up by one.)*

#### `usersForAgent` (view, built by T44)

A MongoDB **view** on `users` whose pipeline is `[{ $project: { _id: 1, language: 1, assistantOn: 1 } }]` (decision D15, default taken 2026-11-25). A role cannot limit the fields of a collection, so a role with `find` on `users` could read every password hash. The agent's role therefore has **no right on `users`** and `find` on this view only, and agent code reads users through it. It shows the user's `_id`, `language` and the "Trợ lý" switch `assistantOn` (absent until a user has one) and nothing else: no e-mail, no name, no hash. `setup` drops and creates it again when its definition differs, so a wider view cannot stay behind.

#### `agentTurns` (planned)

One row per turn of the graph. It replaces the `askTurns` collection of the earlier plan.

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required; every read filters by it |
| `channel` | String | `telegram` \| `zalo` \| `whatsapp` \| `web` |
| `threadKey` | String | the conversation: the chat's `chatId`, or `"web"` for the drawer |
| `requestId` | String | **unique per user**. In chat, Express sends the chatRef `<platform>:<chatId>:<messageId>`; on the web, the drawer's `requestId`. What the cron sends is `cron:<run>…`; an A7 tap event sends its own (T74: Express's choice, unique per user); a category suggestion (T74) has no request of its own, so the agent writes `categorize:<random id>`. `ingress` inserts the row before anything else runs, and `save_turn` completes it, so a redelivered message answers once and runs the model at most once |
| `trigger` | String | `chat` \| `confirm` \| `schedule` \| `event` (built, T74: an A7 tap, `skill: ghi_nho`, `question: null`, and every category suggestion, which is written in the thread `categorize` of channel `web`: neither is `chat`, so neither counts against the question cap or shows in the drawer) |
| `question` | String \| null | NFC-normalized, at most 500 characters; `null` for a scheduled message |
| `standalone` | String \| null | the question after `rewrite_question` (a follow-up turned into a full question) |
| `skill` | String \| null | the code of the skill that ran |
| `retrieval` | String | `direct` \| `choose` \| `none` (`find_skills`) |
| `toolCalls` | `[{ tool, args, ok, ms, ids?, error? }]` | `args` after presets and validation; never a `userId`. `ids` (built, T68) are the transaction ids a read tool returned in this call (`list_transactions`, `search_transactions`): a `delete_transaction` proposal may name only one of them, and Express checks a delete card against them (built, T69: Express reads `toolCalls` and `actionId`, and `question` for the card's words, in `server/src/models/AgentTurn.js`; it never writes them) |
| `actionId` | ObjectId → pendingActions \| null | the card this turn made (a proposal, T68) or answers (a `confirm` turn); `null` otherwise |
| `facts` | [Object] | the figures the tools returned, each with the id that the answer's `[[factId]]` placeholders point to |
| `answer` | String | the reply that was sent |
| `route` | String | `rules` (pipeline skill, no model) \| `agent` (the model chose or worded) |
| `guard` | String | `pass` \| `fail` (`guard_output`; a fail sent the template answer) |
| `model` | String \| null | `claude-haiku-5-5` when the model ran (`qwen3.5-2b` on a row written before T91); null for a template |
| `provider` *(built, T88–T90, §2.14)* | String \| null | `anthropic` (Haiku; `local` on a row written before T91 by Qwen): the provider of the model that answered; `null` when no model ran, and on a row written before the field. Express maps it to the `model` field of the chat and thread answers (`haiku` for `anthropic`, `null` for the others: the drawer shows a plain "AI") |
| `lang` *(built, T88–T90, §2.14)* | String \| null | `vi` \| `en`: the reply language of the turn (`detect_language`, else the request's `language`); `null` on a row written before the field. A `confirm` turn takes it from the card's `pendingActions` row |
| `promptTokens`, `completionTokens` | Number (int) | Anthropic's `usage` for the turn; 0 for a `rules` turn |
| `steps` | [String] | the nodes the turn passed, in order |
| `timingsMs` | [Object] | time per node |
| `clearedAt` | Date \| null | set by "Xoá" in the drawer; the thread hides the row, it is never deleted |
| `createdAt` | Date | |

- **Short-term memory.** `load_context` reads the last 6 turns of `(userId, channel, threadKey)` with `clearedAt: null`. §2.11 lists no separate thread collection.
- **Daily caps come from these rows** (§2.11.4): per user and channel, today's (Vietnam day) questions, the rows with `trigger: 'chat'`: 30 on the web, 20 on Telegram, 10 on Zalo, 5 on WhatsApp. Over the cap, `ingress` answers one line saying so, plus the plain commands. "Xoá" only sets `clearedAt`, so it does not reset the count.
- **Ask-back.** With the model off, `choose` asks back with numbered options (10 minutes, §2.11.3). §2.11.6's field list has no place for the open options (the earlier plan kept them in `pendingAsk`); where they live is left to the builder.
- It holds questions about money and their answers, so **admins never see it**, the same rule as for transactions. (Planned, §2.13: admins read the text of a turn only in `turnTraces`, below.)

#### `agentSkills` (planned)

| Field | Type | Notes |
|---|---|---|
| `code` | String | e.g. `thu_chi_ky`; **unique with `userId`** |
| `userId` | ObjectId → User \| null | `null` = system skill from the YAML |
| `labelVi`, `labelEn`, `description` | String | shown in help and embedded |
| `examples`, `triggers` | [String] | sample questions; lexical triggers (accent-folded) |
| `mode` | String | `pipeline` (tools in a fixed order, no model) \| `agent` (the model picks tools, at most `maxSteps` rounds) |
| `schedule` | String \| null | for B-tier skills, e.g. Sunday or day 1; format left to the builder |
| `tools` | `[{ name, ord, preset }]` | the tools in order; `preset` holds fixed arguments that win over the model's |
| `followups` | [String] | 2–3 chips after the answer |
| `maxSteps` | Number (int) | default 4 |
| `enabled` | Boolean | `find_skills` searches only enabled skills |
| `version` | Number (int) | bumped by the YAML |
| `embedding`, `embedHash` | [Number] (1024), String | see **Embedding space** |

#### `agentTools` (planned)

| Field | Type | Notes |
|---|---|---|
| `name` | String | **unique**, e.g. `get_period_summary` |
| `description` | String | shown to the model and embedded |
| `parameters` | Object | JSON Schema from the tool's pydantic model, without the forbidden arguments (`userId`, `token`, `query`) |
| `sideEffect` | String | `read` \| `proposal` (`propose_action`) \| `write_agent` (`remember`) |
| `timeoutMs` | Number (int) | per call |
| `collections` | [String] | the collections the tool reads or writes (the tool matrix below) |
| `enabled`, `version` | Boolean, Number | |
| `embedding`, `embedHash` | [Number] (1024), String | |

#### `agentMemory` (planned)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `text` | String | a short fact, e.g. "cafe → Ăn uống", "ví chính là MoMo"; **unique per user**, so a repeated fact updates the row |
| `kind` | String | `alias` \| `category_hint` \| `preference` |
| `source` | String | `a7_tap` \| `settings`: written only after the user confirmed it |
| `categoryId` | ObjectId → Category \| absent | built, T74: the category a `category_hint` points at (its text is "word → the category's name when it was written", so a renamed category keeps its hint). A hint whose category is gone, is the fallback or is an income one is never used |
| `embedding`, `embedHash` | [Number] (1024), String | the text's vector and its SHA-256 |
| `createdAt`, `lastUsedAt` | Date | `lastUsedAt` is set when `recall_memory` or `suggest_category` uses the row, and when `remember` writes it (so the row just written is the last to go when a user has more than 200: the rows never used go first, oldest first, then the one used longest ago) |

#### `agentCategoryVectors` (planned)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `categoryId` | ObjectId → Category | **unique with `userId`** |
| `embedding`, `embedHash` | [Number] (1024), String | from the category's text: its name as the user sees it, the same without accents and its keywords, `Ăn uống (an uong): pho, cafe` (built, T74: `agent/tools/suggest_category.py`, `category_text`). The row is made on the first suggestion for the user and embedded again, in the same call as the note, when the hash of the text no longer matches |

The candidate list always comes from the user's live `categories` of type expense that are not the fallback (built, T74), so a row of a deleted, income or fallback category is never suggested.

#### `receiptReads` (built, T71: the agent's `receipt_graph` writes it)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `platform` | String | `web` \| `telegram` \| `zalo` \| `whatsapp` |
| `fileRef` | String | the same reference as `transactions.receipt.fileRef`; **never the image** |
| `reader` | String | `haiku` for a read made since T91 (§2.15); `qwen` on a row written before it; `kie` for the KIE client that is kept but never called |
| `total`, `merchant`, `date`, `itemsCount` | Number, String, String, Number | what was read: `total` an integer in VND (null when there is none), `merchant` as printed (cut to 100 characters), `date` as `dd/mm/yyyy` or `""`, `itemsCount` the items left after the foot lines are dropped |
| `reconciliation`, `confidence` | Object, Number | `{isConsistent: Boolean}`: whether the items add up to the total within 1.000 ₫ (false when there is no total); the model's confidence from 0 to 1 (null when the reply was not readable) |
| `ms` | Number (int) | read time |
| `error` | String \| null | `NO_TOTAL` \| `UNREADABLE` |
| `createdAt` | Date | |

- Kept for debugging. Since T91 every row has `reader: 'haiku'` (rows from before have `qwen`); KIE is never called.
- The receipt cap counts today's rows per user: 30 a day (Vietnam days, `createdAt`). Built (T71): one row is written when a read ends, never before. A read that is refused (429, or 503 with the global gate closed or the model not answering) leaves no row and does not count; a read with `NO_TOTAL` or `UNREADABLE` does. An `UNREADABLE` row has `total`, `merchant`, `date` and `confidence` null and `itemsCount` 0. The row holds no image, no item names and no prompt, and neither does any log line.

#### `pendingActions` (built, T68: the agent inserts a proposal and reads a card on a confirm; built, T69: Express checks, shows and answers it, `server/src/models/PendingAction.js`)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required; the confirm and cancel queries filter by it |
| `channel`, `threadKey` | String | where the card was shown |
| `kind` | String | `set_budget` \| `copy_budgets` \| `delete_transaction` |
| `args` | Object | by kind: `set_budget {categoryId \| null, month, limit}` (`null`: the overall budget), `copy_budgets {from, to}` (adjacent months), `delete_transaction {id}`; ids as text. **The agent checks the ids and the months, Express checks the words and the amount (decision D27, default taken 2026-11-25; the owner may change it).** The agent's `propose_action` checks before it inserts the row: a category is a live expense category of this user, a transaction is a confirmed row of this user that a tool of this turn returned (`agentTurns.toolCalls[].ids`), the months are this month or the next (a copy is from the month before its target), the limit is a whole number of dong from 1 to 10^13. It checks **no change verb and no amount** and keeps no second money parser, so `limit` may be a number the model chose. Express alone checks the change verb in the user's own message and that a budget limit is the one amount its parser (`findAmount()`) finds in that message, when it shows the card and again before the write, and refuses a mismatch; it also checks the ids again by the usual `userId` query |
| `summary` | String | the card text, rendered by our code in the language of the request, never by the model |
| `status` | String | `pending` → `done` (the user confirmed; Express flips it) or `cancelled` (built, T69: the user said no, or Express would not show the card, which then also has `refused: true`). T68's word `declined` for "the user said no" is not written by Express: Thôi is `cancelled`, its reply is a fixed line from our templates, and the agent's confirm turn is not asked, so the agent's `declined` branch is never reached (it reads anything but `done` as expired; a card Express would not show is never answered by a confirm turn). Express reads an old `declined` as `cancelled` |
| `refused` | Boolean | built, T69; Express writes it, absent otherwise. `true`: the proposal did not match the user's own words (docs/02 §2.11.4), so no card was shown and the row can never be confirmed (404). Closed with `status: cancelled` in the same write |
| `lang` *(built, T88–T90, §2.14)* | String | `vi` \| `en`: the reply language of the turn that made the card, so the confirm turn answers in it. A card with no `lang` (made before the field) uses the request's `language` |
| `expiresAt` | Date | now + 10 minutes |
| `createdAt` | Date | when the card was proposed |

- **TTL** `{ expiresAt: 1 }` with `expireAfterSeconds: 600` ("TTL 10 minutes after expiry", §2.11.6).
- The tap flips the row in one atomic update in Express, `{ _id, userId, status: 'pending', expiresAt: { $gt: now } }` → `status: 'done'` (or `'cancelled'` for Thôi), and only then runs the money service (built, T69, `confirmAction()` and `cancelAction()` in `services/pendingActions.js`; a write that cannot be made closes the card as `cancelled`, a failure of the server puts it back to `pending`). So no money data is written until the user confirms, and a double tap runs it once.
- One pending action per thread is the intent; §2.11 names no index for it, and the agent does not enforce it: each proposal inserts its own row, and a tap acts on the one it names.
- **The agent reads a card only on a `confirm` turn**, by `_id` **and** `userId` (`load_context`), so another user's id or an unknown one finds nothing and gets the expired line. It never changes a card's status after it inserts it.

#### `notices` (built, T53: the evening digest; the other kinds follow with their cards; `seenAt` built, T55)

| Field | Type | Notes |
|---|---|---|
| `userId` | ObjectId → User | required |
| `kind` | String | which proactive message, required: `digest` (T53); the early warning, the weekly and monthly reports add their own |
| `key` | String | required; what makes it unique within its kind: the Vietnam date `YYYY-MM-DD` for the digest; the week, or the budget and week for B2 (at most one warning per budget per week) |
| `text` | String | what was sent, or will be: the whole text the agent wrote, before any cut to 1,500 characters (decision D22). The web banner shows it (built, T55) |
| `seenAt` | Date | default `null` (built, T55). Set when the user dismisses the Dashboard banner: the dismissed notice and every older unseen one of the same user get it. The banner shows only a notice with `seenAt: null`, created in the last 7 days |
| `pending` | Boolean | default `false`. Zalo only: the app cannot message first, so the row waits (`true`) until the user's next text reply carries it; the flip to `false` is one atomic update, so two replies at once cannot both carry it |
| `createdAt` | Date | set on insert (no `updatedAt`) |

- Indexes: `{ userId: 1, kind: 1, key: 1 }` **unique**. The cron inserts the row **before** it sends, so a second run of the same day hits E11000 and sends nothing twice (the unique index is built by the app, like `channelUsage`: the agent's role has no index right and does not touch this collection).
- §2.11 names no TTL, so rows build up (one per user per message sent); adding one is left to the builder (not added).

#### `channelUsage` (built, T49: Zalo is counted; WhatsApp follows with T70)

| Field | Type | Notes |
|---|---|---|
| `platform` | String | `zalo` \| `whatsapp` (only `zalo` is counted until T70) |
| `month` | String | `YYYY-MM` in Vietnam time (Asia/Ho_Chi_Minh), the format of `budgets.month`: a message sent at 23:59 on the last day belongs to that month, one at 00:00 on the 1st to the next |
| `sent` | Number (int) ≥ 0 | messages the platform accepted this month, raised by 1 on **every** Zalo `sendMessage` (replies, drafts, the claim message and, later, proactive messages). No row means 0 |

- Index: `{ platform: 1, month: 1 }` **unique**. The first send of a month creates the row: every count is one atomic `$inc` upsert (`recordSend` in `services/channelUsage.js`), so two sends at once never make a second row and never lose a count. No TTL: one row per platform per month.
- Thresholds read from it (§2.11.2, §2.11.6), Zalo: `proactive` messages stop at 2,000, **every assistant answer** (template or model, not only the model) at 2,400, and from 2,850 only capture and linking replies are sent (decision D20: linking replies stay on so a user can finish linking). WhatsApp (T70): assistant answers off at 800, and at 950 every reply stops (captures still land in the Bot inbox).
- `maySend(platform, kind)` reads the row. When it cannot be read the message is sent and the failure is logged; a counting failure is logged and never fails a send.

#### `appSettings` (built, T64)

One document, `{ _id: 'global', assistantEnabled: Boolean }`: the admin's runtime switch for the local model (`models/AppSetting.js`; `PATCH /api/admin/assistant` creates it on the first change). Express reads it on every turn that could use the model (only when `ASSISTANT_ENABLED` is true: with it false the collection is not read), so turning the model off needs no redeploy. A missing document means the value of `ASSISTANT_ENABLED` ([04-backend.md §4.2](04-backend.md)); the switch can only close the gate below `ASSISTANT_ENABLED`, never open it. The agent service never reads it: Express sends the result of the gate with each turn.

*Built (T88–T90, §2.14), removed (T91, §2.15.3):* the document had a second flag, `haikuEnabled`, the switch "Cho phép Haiku 5.5". It is gone: the one switch `assistantEnabled` decides whether the model answers, and a stored `haikuEnabled` is neither read nor written (`PATCH /api/admin/assistant` accepts `assistantEnabled` only).

#### `modelUsage` (built, T88–T90, §2.14)

One row per month and provider: the agent's count of what Haiku 5.5 has cost this month.

| Field | Type | Notes |
|---|---|---|
| `month` | String | `YYYY-MM` in Vietnam time (Asia/Ho_Chi_Minh), the format of `budgets.month` and `channelUsage.month` |
| `provider` | String | `anthropic` (the only value written) |
| `calls` *(T91, §2.15.3)* | Number (int) | how many calls answered this month (`$inc` 1 per call that returned `usage`); a row written before the field has none. The skill eval reads it in place of a model server's request counter |
| `inputTokens`, `outputTokens` | Number (int) ≥ 0 | the `usage` tokens of every Haiku call this month that returned one (a call that fails before Anthropic answers has none and adds nothing; a reply that is a refusal, a cut text or not the asked JSON was billed, so it is counted) |
| `usd` | Number ≥ 0 | tokens × the price table of §2.14.6 (its place in the code is the builder's); dollars as a float: Anthropic's cost, not the app's money, so the integer-VND rule of §3.1 does not apply |

- **Index:** `{ month: 1, provider: 1 }` **unique**. Every count is one atomic `$inc` upsert per call, so two calls at once never make a second row and never lose a count (as `channelUsage`). The first call of a month creates the row; no TTL.
- **Who:** the **agent service** writes it (after each Haiku call; a count that cannot be written is logged by class and never costs the answer) and **nothing reads it to refuse a call**: since T91 there is no monthly limit (`HAIKU_MONTHLY_USD` is gone; the backstop is a spend limit in the Anthropic Console). **Express** only reads it, for the Haiku line of `/admin/health`. The `sochitieu_agent` role gets `find`, `insert` and `update` on it (`agent/role.json` and the Atlas custom role, docs/06 §6.13); `python -m agent.setup`, run with the app user, creates the collection and its unique index (run it again after the card that adds it).
- It holds counts and dollars only: no user id, no question, no text. ⚑ A month's spend that cannot be read (the role not widened yet, a database error) counts as the limit reached, like a model gate that cannot be checked: Haiku is unavailable, the failure is logged by class and nothing crashes.

### Embedding space (planned)

One model, `BAAI/bge-m3`, loaded in the agent service on the GPU: **1024 dimensions**, multilingual (Vietnamese included), vectors normalized, so cosine similarity is a dot product.

| What is embedded | Text | Stored in | Searched by |
|---|---|---|---|
| Skills | `labelVi`, `labelEn`, `description`, `examples`, `triggers` | `agentSkills.embedding` | `find_skills` |
| Tool descriptions | name + description | `agentTools.embedding` | `decide` (agent mode: the 6 closest tools are offered) |
| User categories | the name, the name without accents and the `keywords` (built, T74) | `agentCategoryVectors.embedding` | `suggest_category`, `categorize_graph` |
| Long-term memory | the facts the user confirmed | `agentMemory.embedding` | `recall_memory` (cosine ≥ 0.6), `suggest_category` |

- **`embedHash`** is the SHA-256 of the embedded text. A row whose text changed (a renamed category, new keywords, an edited skill) is re-embedded on the next start or the next read; nothing else is. The hash covers the text only, so changing the embedding model means clearing every `embedding`.
- **Search is in memory**, in the agent service: skills and tools are loaded on start; a user's category vectors and memory rows (at most about 200 + 20) are read per request. Ranking is hybrid: a lexical score (accent-folded keyword and trigger match) and the vector cosine are fused with reciprocal-rank fusion (RRF, k = 60).
- **Size.** A 1024-number array stored as BSON doubles takes about 14 KB, so a user with 200 memory rows and 20 categories holds about 3 MB of vectors. Storing them as a binary float32 vector (about 4 KB) is the cheap fix if space runs short.
- **Upgrade path, not used now:** Atlas Vector Search (`$vectorSearch` with an index on `embedding`, 1024 dimensions, cosine, filtered by `userId`), once a collection grows past what fits in memory.

### Who reaches which collection (planned)

Every turn passes the same graph, so every skill also reads `users` (through the `usersForAgent` view), `categories` and `wallets` (`load_context`), `agentTurns` (the last 6 turns), `agentMemory` and `agentSkills`, and writes one `agentTurns` row. The matrices below show only what differs. R = read, W = write, P = insert a proposal.

**By skill** (the app's collections the skill's tools reach):

| Skill | `transactions` | `categories` | `wallets` | `budgets` | `pendingActions` |
|---|---|---|---|---|---|
| `thu_chi_ky` | R | | | | |
| `tong_ket_tuan` | R | R | | R | |
| `tong_ket_thang` | R | R | | R | |
| `chi_theo_danh_muc` | R | R | | | |
| `so_sanh_ky` | R | R | | | |
| `top_khoan_chi` | R | R | R | | |
| `so_du_vi` | R | | R | | |
| `ngan_sach_con_lai` | R | R | | R | |
| `du_bao_cuoi_thang` | R | | | R | |
| `giai_thich_tang_chi` | R | R | | R | |
| `tim_giao_dich` | R | | | | |
| `hoi_tu_do` | R | R | R | R | |
| `de_xuat_thao_tac` | R | R | R | R | P |
| `ban_tin_toi` | R | | | R | |
| `ghi_nho` (built, T74) | | R | | | |
| `tro_chuyen` *(built, T88–T90, §2.14)* | R | R | | R | |

**By tool:**

| Tool | Side effect | `transactions` | `categories` | `wallets` | `budgets` | `pendingActions` | `agentCategoryVectors` | `agentMemory` |
|---|---|---|---|---|---|---|---|---|
| `get_period_summary` | read | R | | | | | | |
| `get_category_totals` | read | R | R | | | | | |
| `compare_periods` | read | R | R | | | | | |
| `list_transactions` | read | R | R | R | | | | |
| `search_transactions` | read | R | | | | | | |
| `query_transactions` | read | R | R | R | | | | |
| `get_wallet_balances` | read | R | | R | | | | |
| `get_budgets` | read | R | R | | R | | | |
| `get_budget_pace` | read | R | | | R | | | |
| `suggest_budgets` | read | R | | | R | | | |
| `find_unusual` | read | R | | | | | | |
| `pick_tip` | read | R | | | R | | | |
| `list_drafts` | read | R (drafts) | | | | | | |
| `get_streak` | read | R | | | | | | |
| `propose_action` | proposal | R (a delete's row) | R (a budget's category) | | | P | | |
| `read_receipt` (built, T71) | read | | | | | | | |
| `suggest_category` (built, T74) | read | | R | | | | R (W: re-embeds a stale vector) | R (W: `lastUsedAt` of the hint that set a top score) |
| `remember` (built, T74) | write (agent) | | R (the category the tap names) | | | | | W |

`propose_action` reads only to check what it proposes (the user's own category, the transaction a delete names) and writes nothing but its `pendingActions` row. `read_receipt` reaches no collection: it sends the image to Haiku. Every read of `transactions` keeps `status: 'confirmed'` and `deletedAt: null`, except `list_drafts`, which reads the user's drafts.

**By agent component:**

| Component | Reads | Writes |
|---|---|---|
| start-up sync | `agentSkills`, `agentTools` | `agentSkills`, `agentTools` (rows and embeddings). It creates no index (`python -m agent.setup` does, D14) |
| `ingress` | `agentTurns` (cap count) | `agentTurns` (inserts the turn's row) |
| `load_context` | `usersForAgent`, `categories`, `wallets`, `agentTurns`, `pendingActions` (the action a confirm points at) | — |
| `rewrite_question` | — (uses the context already loaded) | — |
| `recall_memory` | `agentMemory` | `agentMemory.lastUsedAt` |
| `find_skills` | `agentSkills` (in memory) | — |
| `decide` | `agentTools` (in memory) | — |
| `act` | what its tools read (above) | what its tools write: `pendingActions` (`propose_action`), `agentMemory` (`remember`) |
| `generate_answer`, `guard_output`, `suggest_followups` | — (the turn's state) | — |
| `detect_language` *(built, T88–T90, §2.14)* | — (the request and the state) | — |
| every model call *(built, T88–T90, §2.14)* | `modelUsage` (this month's spend, before Haiku is tried) | `modelUsage` (`$inc` after a Haiku call) |
| `save_turn` | — | `agentTurns` (completes the row) |
| `receipt_graph` | `receiptReads` (cap count) | `receiptReads` |
| `categorize_graph` (built, T74) | `usersForAgent` (the user's switch, only when the model may be asked), `categories`, `agentCategoryVectors`, `agentMemory` | `agentCategoryVectors` (re-embeds), `agentMemory.lastUsedAt`, `agentTurns` (one `trigger: event` row, written last) |
| Express (app user) | everything | everything except the agent collections; the one exception is `agentTurns.clearedAt` ("Xoá"). It also reads `agentTurns` for the drawer's thread and the "còn N câu hỏi" count |

**By collection, and the MongoDB user `sochitieu_agent`.** The agent service connects as its own database user (`MONGODB_URI_AGENT`) with one custom role. Express keeps its user with `readWrite` on the database (§4.10 of docs/04).

| Collection | Actions in the `sochitieu_agent` role | Used by |
|---|---|---|
| `usersForAgent` (a view on `users`, D15) | `find` | `load_context`: the view keeps only `_id`, `language` and `assistantOn` |
| `categories`, `wallets`, `transactions`, `budgets` | `find` | `load_context` and the read tools |
| `pendingActions` | `find`, `insert`, `update` | `propose_action` inserts; `load_context` reads; Express flips the status |
| `agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads` | `find`, `insert`, `update`, `remove` | the agent service only. No `createIndex`: `python -m agent.setup` makes the indexes (D14) |
| `modelUsage` *(built, T88–T90, §2.14)* | `find`, `insert`, `update` | the agent counts the Haiku spend; Express reads it |
| anything else (`users` itself, `sessions`, `chatLinks`, `linkCodes`, `emailCodes`, `notices`, `channelUsage`, `appSettings`) | none | Express only |

The role is created in Atlas (Database Access → Custom Roles); the steps are in [06-deployment.md](06-deployment.md), and **`agent/role.json` is the one committed definition** of it: the pytest suite builds the role from that file on a `mongod` with authentication and checks every row of this table (TC-F14-13 … TC-F14-15). With the role scoped like this, a bug or a prompt injection in the agent service cannot change money data, read password hashes, sessions or tokens, or write outside its own collections, and it cannot create or drop an index or a collection.

### Changed collections (planned)

| Collection | Field | Today | Planned |
|---|---|---|---|
| `users` | `assistantOn` | — | **new, built (T64)** Boolean, default `true`; the user's "Trợ lý" switch in Settings (`PATCH /users/me { assistantOn }`). Off: the local model never runs for this user's questions; pipeline skills and templates still answer. It covers questions only; a receipt photo follows `RECEIPT_READER`. It replaces the opt-in and admin-grant fields of the earlier plan |
| `users` | `notify` | — | **new, built (T53)** `off` \| `daily` \| `weekly`, default `off`; the B1 reminder choice (`/nhac toi\|tuan\|tat` in chat, `PATCH /users/me` on the web). The cron loops over active users whose `notify` is `daily` or `weekly` (a user saved before the field existed has none in the database and counts as `off`: the query names the two values instead of excluding `off`); `daily` gets the evening digest, `weekly` the weekly and monthly reports only (D21) |
| `users` | `assistantModel` | — | **removed (T91, §2.15.3)**: it was `qwen` \| `auto` \| `haiku` (T89, the user's model choice, 409 `MODEL_UNAVAILABLE`). The model has no field in the user model, the zod schema of `PATCH /users/me`, the agent's request bodies or the traces; a value stored by T89 stays in old documents and is hidden from every response |
| `users` | `haikuConsentAt` | — | **removed (T91, §2.15.3)**: the consent dialog is gone, and so is the field; a stored value is ignored and never returned |
| `chatLinks` | `lastConfirmedId` | — | **new** ObjectId → Transaction \| null; the last transaction this chat confirmed. `/sua` edits it within 15 minutes of the confirm (when no draft waits), and `hoàn tác` deletes it |
| `categories` | `keywords` | edited on the Categories page | also grows from chat (A7): when a draft fell back to Khác/Other and the user taps a category, `$addToSet` adds the note's first word, stored the same way as today (lower-case, no diacritics). Skipped if another of the user's categories already has that word. Express writes it; the agent service then re-embeds that category (its `embedHash` changed) and `remember` stores the fact in `agentMemory` |
| `transactions` | `note`, `receipt.merchant` | saved as typed | saved **NFC-normalized** |
| `transactions` | `chatRef.messageId` | `"<platform message id>:<line>"` | **built, T62** (§3.3): a recurring-bill draft made by the cron (B3) uses `rec:<due date>:<key>`, so the unique partial `chatRef` index makes a rerun create no second draft. The draft is made in one chat only |
| `transactions` | `undelivered` | — | **new, built (T62)** Boolean, absent unless `true`: a cron draft the user has not been shown (§3.3). No migration: older rows simply lack it |
| `transactions` | `receipt.kieMs` | how long KIE took | with `RECEIPT_READER=qwen`, the agent's read time (`ms`). §2.11 does not rename the field; which reader made a draft is in `receiptReads.reader` |

- New fields get their defaults through the schema, so existing rows need no migration. Existing `note` values are not re-saved in NFC (T58 adds no migration): only what is saved from now on is.
- `budgets` is unchanged: `pace()` (A2) is computed on every read, never stored.
- **No new index on `transactions`.** Questions go through the agent's tools, which always match `userId`, `status: 'confirmed'` and `deletedAt: null` (the existing `{ userId: 1, status: 1, occurredAt: -1 }` index) and run with `maxTimeMS(5000)`. `tim_giao_dich` searches `note` and `receipt.merchant` accent-folded inside that match; §2.11 names no text index.

### Queries (planned)

| Purpose | Sketch |
|---|---|
| Any range | `confirmedInRange(start, end)` generalizes today's `confirmedInMonth` (§3.4) to any `occurredAt` range (Express); the agent's tools run the same `$match` |
| Compare with before | `compareRange()` in `utils/vnTime` (Express) and `period.py` (agent) shift the period by one calendar unit of the period (§2.11.3): Mon 23–Wed 25/11 → Mon 16–Wed 18/11; 01–25/11 → 01–25/10 |
| Category median | per category, the median of the last 90 days of confirmed expenses (A3 unusual rows, A6 draft check, which needs ≥ 5 samples) |
| Recurring bills | 180 days of confirmed expenses grouped by the note's first 2 words (B3, `detectRecurring()` in `services/recurring.js`, built, T62) |
| Typed query | `query_transactions` compiles a validated typed query (§2.11.3) to the pipeline in our code, never raw MongoDB from the model; `$limit` comes after totals and shares are computed |

### Admin monitoring collections (planned, §2.13)

Three new collections: `turnTraces` is built (T83, with its indexes in `python -m agent.setup` and its rights in `agent/role.json`); `agentConfigVersions` (T86) and `agentHealthChecks` (T85) are built too (B-MON-2), with their indexes in `python -m agent.setup` (it now reports ten agent collections) and their rights in `agent/role.json`. Design: [§2.13](02-features.md#213-admin-monitoring-traces-errors-health-and-versioned-agent-config-planned), architecture: [01-architecture.md §1.9 "Admin monitoring"](01-architecture.md#admin-monitoring-planned-213). None of them holds password hashes, sessions or tokens.

| Collection | One row per | Written by | Read by | Indexes | Removed by |
|---|---|---|---|---|---|
| `turnTraces` | agent request: every `/v1/turn`, `/v1/receipt` and category suggestion; or a **stub** when Express got no answer from the agent | the agent service when the request ends; Express inserts the stubs | Express (`/api/admin/traces`, `errors`), admins only | `createdAt`; `{ status: 1, createdAt: -1 }`; `{ userId: 1, createdAt: -1 }`; `{ channel: 1, threadKey: 1, createdAt: 1 }`; `requestId`; `turnId` | **no TTL**; the size cap `TRACE_MAX_MB` deletes the oldest rows |
| `agentConfigVersions` | saved version of a prompt, a skill or a tool | the agent service only, through `POST /v1/config` (save) and `POST /v1/config/activate` (roll back, reset to 0); on start it also writes (or replaces) the `version: 0` row of each prompt file, skill and tool whose text changed | Express (history, compare, and the agent's own 60 s reload) | `{ kind: 1, key: 1 }` **unique, partial** on `active: true` (one active version per key); `{ kind: 1, key: 1, version: 1 }` **unique** | never (a roll back only moves `active`) |
| `agentHealthChecks` | check of `monitor`, every 60 s | the `monitor` service, with the agent's MongoDB user | Express (`/api/admin/health`) | TTL on `at` | **TTL** 30 days |

**`turnTraces`** (shared like `pendingActions`: the agent inserts, Express inserts stubs and reads; Express writes no `agent*` collection beyond the `clearedAt` it already sets on `agentTurns`, and `turnTraces` has no `agent` prefix). The `sochitieu_agent` role has `find`, `insert` and `remove` on it plus `collStats`; the app user inserts stubs and reads.

| Field | Type | Notes |
|---|---|---|
| `turnId` | String \| null | the agent's own uuid, the id its log lines print; null in a stub trace (Express never saw it) |
| `requestId` | String \| null | the id Express sends on every agent call: a turn's idempotency id, the one `agentTurns` stores (unique per user), or, for `/v1/receipt` and a category suggestion, a uuid Express makes (an optional field of those requests; null only if a caller sent none). A stub trace carries it too |
| `kind` | String | `turn` \| `receipt` \| `categorize` |
| `trigger`, `channel`, `threadKey`, `language` | String \| null | as in `agentTurns`; null for a receipt or a category suggestion, whose requests have none of them. `language` is the request's value |
| `lang` *(built, T88–T90, §2.14)* | String \| null | `vi` \| `en`: the reply language the turn used (the same as on its `agentTurns` row); null for a receipt, a category suggestion and a stub |
| `userId` | ObjectId → User | the admin's session view lists only this user's turns in a thread |
| `route` | String \| null | `rules` \| `model`; null on a stub |
| `skillCode` | String \| null | null on a stub |
| `retrieval` | String \| null | `direct` \| `choose` \| `none`; null on a stub |
| `model` | String \| null | the served name of the model that answered (`claude-haiku-5-5`; `qwen3.5-2b` on a trace written before T91) |
| `provider` *(built, T88–T90, §2.14)* | String \| null | `local` \| `anthropic`: the provider of that model; null when no model answered and on a stub |
| `assistantModel` *(built, T88–T90, §2.14; removed, T91)* | String \| null | the user's choice at that time as the request carried it (`qwen` \| `auto` \| `haiku`). No longer written; a row from before T91 keeps it and the admin pages ignore it |
| `promptTokens`, `completionTokens`, `ms` | Number (int) | `ms` is the total |
| `status` | String | `ok`, or the error code the request ended with (`AGENT_UNAVAILABLE`, `AGENT_BUSY`, `DUPLICATE`, `RATE_LIMITED`, `INTERNAL`, …; never `VALIDATION_ERROR`: a 422 leaves no agent row and the stub carries `AGENT_UNAVAILABLE`) |
| `reason` | String \| null | the error class or a short word (`TypeError`, `TimeoutError`, `status 502`) |
| `degraded` | `[{ node, reason }]` | a span failed while the request still answered (a Haiku failure is `{node, reason: "ModelFailed: timeout"}`; no second model covers it since T91; the model span's `prompt` keeps what was sent) |
| `configVersions` | Object | `{ "prompt:generate_answer.vi": 3, "skill:so_du_vi": 0, … }` (*built, T88–T90, §2.14: prompt keys have no language: `"prompt:generate_answer": 3`; traces written before keep their old keys*); 0 = from code. Prompts and skills only: a tool's `enabled` and `timeoutMs` are versioned too but act on the whole service, and `toolCalls` already shows which tools ran |
| `request`, `response` | Object | the body Express sent (never the bearer secret; a receipt's base64 image is replaced by the same `[image, … KB]` placeholder as in `prompt`) and the body the agent sent back, or the error |
| `actionId` | ObjectId → pendingActions \| null | the card the turn made or answered |
| `spans` | `[{ node, startMs, ms, status, error?, input, output, prompt?, retrieval?, toolCalls? }]` | one per graph node, in order (§2.13.1). `prompt` is the messages exactly as sent, the schema name, the raw answer, tokens and ms; `retrieval` is the scores of §2.13.2; `toolCalls` is `[{ tool, args, ok, ms, resultSummary, ids?, error? }]` |
| `bytes` | Number (int) | size of the row, for the cap |
| `createdAt` | Date | |

- **Full text, admins only.** Unlike `agentTurns`, a trace keeps each node's input, output and prompt as they were. Images are never stored: a receipt image is replaced by `"[image, 412 KB, image/jpeg]"`. A text field over 20 KB is cut there and marked `truncated: true`.
- **Size rule.** `TRACE_MAX_MB` (agent setting, default 150: the free cluster has 512 MB for everything) is checked **by the agent** after an insert, at most once a minute (it reads the size with `collStats`). While `turnTraces` is bigger, the oldest rows are deleted in batches of 500. The admin list answers with `storage: {usedMb, maxMb, oldestAt}` for the size line.
- **Stub traces** (Express) are written when Express got **no answer from the agent** (refused, timeout, a body that is not the agent's JSON, such as the tunnel's error page) **or the agent refused the call before handling it** (401 for a wrong secret, 422 for a failed body validation: the agent writes no row then); an error from a request the agent did handle (`AGENT_BUSY`, a 5xx it raised) has the agent's row, so no stub. A stub carries the header with `status` and `reason`, `request` and the error as `response`, and no spans. A failed stub insert is logged (error class only) and never changes the user's answer.

**`agentConfigVersions`** *(built, T86)*: `{ kind, key, version, body, active, note, authorId, createdAt }`.
- `kind` is `prompt` \| `skill` \| `tool`; `key` is the prompt file (`generate_answer.vi`; *built, T88–T90, §2.14: `generate_answer`, one English prompt per node*), the skill `code` or the tool name; `version` counts up per `(kind, key)`; `body` is the full text or object; `note` is the admin's note; `authorId` → User.
- The files in the repo are **version 0, "from code"**, used whenever no saved version is active, so an empty collection behaves as today. So that Express can show it (Express reads Mongo only), the agent writes on start, or replaces when the text changed (`(kind, key, version)` is unique, so the row is replaced, not added), the `version: 0` row of each prompt file (its text), each skill (its editable fields from the YAML: `enabled`, `description`, `examples`, `triggers`, `pairs`, `followups`, the vi and en templates, `maxSteps`) and each tool (`enabled`, `timeoutMs`, from the registry); a version-0 row is never `active`, so the API computes `activeVersion` per key (0 when no saved version is active). `agentSkills` does not hold templates, so this row is where the page reads them from. `agentSkills.version` and `agentTools.version` (existing fields) are unrelated to this version number. Each save inserts a row and makes it the active one; roll back or reset to 0 only changes `active` (through `POST /v1/config/activate`). Nothing is deleted.
- Every 60 s the agent reads the active rows (`find({active: true}, {kind, key, version})`, a few dozen) and reloads when that set of `(kind, key, version)` differs from the one it loaded: a save, a roll back and a reset all change it, so none needs a new row or a timestamp.
- *Built (T88, §2.14.1): the prompt keys lose their language.* On the first start of the new code the agent writes `version: 0` rows for the new keys (`decide`, `decide_agent`, `decide_propose`, `generate_answer`, `rewrite_question`, `detect_language`, `tro_chuyen`; `llm_choose` and the four `read_receipt*` keys are unchanged). The rows of the old keys (`decide.vi`, `decide.en`, `generate_answer.vi`, …) stay as history: ⚑ the agent sets `active: false` and `retired: true` on every row of an old key (it has `update` on this collection), no longer loads them, and Express's prompt list skips a key whose rows are retired. An admin who wants an old edit copies its text into the new key. A trace written before keeps its old keys in `configVersions`.

**`agentHealthChecks`** *(built, T85)*: `{ at, parts, ms, healed? }`, with `parts: { agentPublic, agentLocal, express, mongo, embedder }` (rows written before T91 may also hold `vllm`: they age out with the TTL and the page ignores that part)``, each `ok` \| `down` \| `unknown`: `down` when the check answered with an error, was refused or timed out (2 s); `unknown` when it could not be checked because a part it depends on is down (the embedder when the agent is down), or when `/api/health/agent` answers `not_configured` (`agentPublic`). The TTL index is on `at`, 30 days. `healed` is the time the tunnel heal ran: the heal script appends it to a state file, `monitor` (state dir bind-mounted read-only) copies the newest time it has not recorded yet into its next row (§6.13 of [06-deployment.md](06-deployment.md)). No user data.

**Role and setup.**
- The `sochitieu_agent` role gains rights on the three collections, in `agent/role.json` and in the Atlas steps of §6.13. As §2.13.6 fixes them: `find`, `insert`, `remove` and `collStats` on `turnTraces` (the size cap reads the size and deletes the oldest rows), `find`, `insert` and `update` (flipping `active`) on `agentConfigVersions`, and `insert` on `agentHealthChecks` for `monitor` (the agent's MongoDB user). *Built (T88–T90, §2.14):* `find`, `insert` and `update` on `modelUsage`, which is not one of the three.
- `python -m agent.setup` (run with the app user, as above) creates the three collections and their indexes, the TTL index of `agentHealthChecks` included. Run it again after the card that adds them; it then reports ten agent collections instead of seven (*built, T88–T90, §2.14: eleven, with `modelUsage`*).
- Express (the app user) reads all three and inserts the stubs into `turnTraces`; it never writes `agentConfigVersions` or `agentHealthChecks` (and no other `agent*` collection beyond the `clearedAt` it sets on `agentTurns`).

## 3.8 Email codes (planned, §2.12)

None of this is built yet. It lists what docs/02 §2.12 adds to §3.3; when it is built, it moves into §3.3 and is removed here. `users` does not change: no account exists until its code is entered, so every account made after this ships has a checked email.

### `emailCodes` (planned)

| Field | Type | Notes |
|---|---|---|
| `purpose` | String | `signup` \| `reset` |
| `email` | String | lower-cased |
| `codeHash` | String | SHA-256 of the 6-digit code; compared in constant time (`timingSafeEqual`), like refresh tokens and link codes |
| `codeExpiresAt` | Date | now + 10 minutes; set again by each send |
| `attempts` | Number (int) | 0–5; a new code starts again at 0 (5 codes × 5 tries is the hourly worst case, §2.12.1) |
| `sends` | [Date] | the times of the last sends, at most 5; used for the 60 s wait and the 5-per-hour limit |
| `signup` | `{ name, language, passwordHash }` | only for `purpose: 'signup'`. `passwordHash` is the bcrypt hash, never the password |
| `expiresAt` | Date | last send + 1 hour |

Indexes: `{ purpose: 1, email: 1 }` **unique**; **TTL** `{ expiresAt: 1 }, expireAfterSeconds: 0`.

- **One row per purpose and address.** Register and `password/forgot` upsert it, and a resend replaces the code in the same row. A sign-up row and a reset row for the same email are separate, so a `signup` code never works for `reset` and the other way round.
- **A live code** is one whose `codeExpiresAt` is in the future and whose `attempts` is below 5. Each check is one atomic `$inc` of `attempts` on a live row, then the hash comparison. The right code removes the row with `findOneAndDelete` on its `_id` **and** `codeHash`, so when two requests send the same code, only one wins.
- MongoDB's TTL sweep runs about once a minute, so a row can outlive `expiresAt` briefly. The limits read `sends` and the check reads `codeExpiresAt`, so that delay changes nothing.
- A sign-up row is for an address that has no user yet; the unique `users.email` index is still the backstop (409 when the address was registered meanwhile, §2.12.2).
- The database holds no code and no password in plain text. **Admins never see this collection.**
- Existing accounts are untouched; no migration.
