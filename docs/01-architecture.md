# 1. Architecture & Tech Stack

## 1.1 Overview

The system has **three runtime pieces**:

1. **Vercel: one project per environment.** Production (`sochitieu-btl`) and staging (`sochitieu-btl-staging`, database `finance_staging`) are built from the same repo. Each serves the React SPA as static files and the Express API as a single Vercel Function under `/api/*`, so the web app and the API share one origin and the refresh-token cookie works without CORS or third-party cookies. The projects are not Git-connected: `tools/deploy.sh staging|production` deploys the current checkout with the Vercel CLI.
2. **MongoDB Atlas free cluster.** It holds all application data.
3. **KIE service (Python, Docker).** It reads receipt photos. It cannot run on Vercel (PaddleOCR needs a large bundle and about 20 s of CPU per image), so it runs on a machine with Docker and is exposed over HTTPS with a Cloudflare Tunnel.

Telegram and Zalo push messages to **webhooks** on the same Vercel API.

**Built ([§2.10](02-features.md#210-one-tap-linking-and-whatsapp-planned), card T34 #74):** WhatsApp is a third chat app through **Meta's WhatsApp Cloud API**, with the same webhook pattern and bot core as Telegram and Zalo. It stays off until the four WhatsApp settings are set (the owner's Meta setup is in [06-deployment.md §6.12](06-deployment.md#612-whatsapp-cloud-api-meta-setup-210)). Dashed lines in the diagram are planned. Every part of this document marked "planned" describes a change against today's code, not something that exists. Each build PR updates the planned sections in the docs its card's Scope lists; where a card's Scope doesn't list them (T32), the orchestrator opens a docs-only follow-up PR after the merge.

**Planned ([§2.11](02-features.md#211-assistant-and-agent-features), not built yet):** the bots and the web answer questions about the user's own money, read receipt photos with a local model, and suggest a category when the rules fall back to Khác/Other. A fourth runtime piece does this: an **agent service** (Python 3.12, FastAPI + LangGraph) next to a **vLLM** server that serves **Qwen3.5-2B**, both on the team's GPU host and reached server-to-server through a Cloudflare tunnel, like KIE. Express stays the only public API. It keeps capture (text parser, drafts, ok/huy, buttons), `classify`, the plain commands, auth, **every write** and the cron entry point. A **daily Vercel cron** asks the agent service for the opted-in digests and reports. The rules from §2.11 hold everywhere: nothing goes to a third-party model *(built, T88–T90, §2.14: this holds for users on Qwen, the default; users who pick Auto or Haiku 5.5 send the same minimized input to Anthropic)*; a typed amount is parsed only by the rule parser; the bot never saves or changes money data without the user's confirmation; every number in a reply comes from our code and MongoDB. KIE is retired once the local model passes the receipt eval ([§2.11.4 "Local model layer (Qwen3.5-2B on vLLM)"](02-features.md#2114-local-model-layer-qwen35-2b-on-vllm)). The agent design is in §1.9.

**Built (T88, T89 and T90, [§2.14](02-features.md#214-english-prompts-with-the-reply-language-from-the-model-haiku-55-as-a-second-model-and-small-talk-built)):** three changes inside the agent service, with a small one in Express. **(1) One English prompt per model node;** a new node `detect_language` makes the model name the language of each question (`vi` or `en`), and the answer, the chips and the confirm card follow it, not the app setting. **(2) A second model, Claude Haiku 5.5**, called by the agent service over HTTPS through Anthropic's Messages API. Qwen stays on `127.0.0.1` and stays the default. Each user's `assistantModel` is `qwen` (Qwen only), `auto` (Qwen first, Haiku when Qwen fails) or `haiku` (Haiku first, Qwen when Haiku fails); the user picks it in the chat bar of the assistant drawer or with `/model` in a chat, and Express sends it with every agent request that may use a model. Haiku also reads receipt photos for a user who chose it. It is off unless the key is in `agent/.env` (never on Vercel), an admin switch is on (default off) and this month's spend is under `HAIKU_MONTHLY_USD` (default 5). **(3) Small talk:** a skill `tro_chuyen` answers greetings, thanks, questions about the assistant and spending advice from the user's own figures (the assistant is "Chi Tiêu Bot" in Vietnamese and "Financial Bot" in English), and `classify` gets a rule 7b so a text with no number reaches the agent instead of the help text. What stays: every figure comes from our code and MongoDB, the guard checks every model's text, and a write needs the user's confirmation. The design is in §1.9 ("Second model and reply language").

**Changed (T91, [§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91), 2026-12-03):** the second model became the **only** one. Every model call of the agent service (questions, the language of each question, small talk, the category tie and **receipt photos**) goes to **Claude Haiku 5.5** through Anthropic's Messages API; Qwen, vLLM, the model picker, `/model`, `users.assistantModel`, the admin Haiku switch and the monthly cap are gone, and `agent/receipts/` with them. bge-m3 stays on the GPU (the owner's decision of 2026-12-03): the GPU serves the embedder only, a few GB, and with no CUDA the embedder falls back to the CPU by itself. What the two paragraphs above say about Qwen, vLLM, the GPU host, "nothing goes to a third-party model" and the per-user choice is history: where they disagree, this paragraph and §2.15 win. The privacy rule is now: the minimized input of §2.11.4 (and receipt photos) goes to Anthropic for every model call of a user whose assistant is on; the key is read only by the agent service; Settings and the drawer say so.

**Planned ([§2.12](02-features.md#212-email-codes-verified-sign-up-and-password-reset); only the mailer is built, T35, and nothing calls it yet):** the API sends 6-digit email codes for sign-up and password reset through **Gmail SMTP**.

```mermaid
flowchart LR
    subgraph Users
        B[Browser<br/>React SPA]
        TG[Telegram app]
        ZL[Zalo app]
        WA["WhatsApp app"]
    end

    subgraph Vercel["Vercel project (Hobby): production or staging"]
        CDN[Static SPA<br/>client/dist]
        API["Express 5 app<br/>(single Vercel Function /api/*)"]
        CRON["Vercel Cron, daily 0 13 * * *<br/>(built, T53; §2.11.2)"]
    end

    subgraph External
        TGAPI[Telegram Bot API]
        ZAPI[Zalo Bot API<br/>bot-api.zaloplatforms.com]
        WAAPI["WhatsApp Cloud API<br/>graph.facebook.com"]
        KIE["KIE service (FastAPI + PaddleOCR)<br/>Docker on own machine"]
        CF[Cloudflare Tunnel]
        DB[(MongoDB Atlas<br/>free cluster)]
        GM["Gmail SMTP<br/>smtp.gmail.com:465 (planned, §2.12)"]
        ANT["Anthropic Messages API<br/>api.anthropic.com (built, T88–T90, §2.14)"]
    end

    subgraph GPU["GPU host (planned, §2.11)"]
        CF2["Cloudflare Tunnel<br/>(agent only)"]
        AGT["Agent service (FastAPI + LangGraph)<br/>calls Claude Haiku 5.5, see §1.9"]
    end

    B -- HTTPS --> CDN
    B -- "/api/* (JWT + refresh cookie)" --> API
    TG --> TGAPI -- "webhook POST /api/webhooks/telegram" --> API
    ZL --> ZAPI -- "webhook POST /api/webhooks/zalo" --> API
    API -- "sendMessage / getFile / editMessageText / answerCallbackQuery" --> TGAPI
    API -- "sendMessage" --> ZAPI
    WA --> WAAPI -->|"webhook GET + POST /api/webhooks/whatsapp"| API
    API -->|"POST …/messages · GET media by image.id"| WAAPI
    API -- "POST /analyze (image)" --> CF --> KIE
    API -- Mongoose --> DB
    CRON -.->|"GET /api/cron/daily (Bearer CRON_SECRET)"| API
    API -.->|"/v1/turn, /v1/receipt, /v1/categorize (Bearer AGENT_SECRET)"| CF2 -.-> AGT
    AGT -.->|"pymongo: read app data, write agent* + pendingActions"| DB
    API -.->|"nodemailer: 6-digit codes"| GM
    AGT -.->|"HTTPS, only for a user on Auto or Haiku 5.5 (§2.14)"| ANT
```

## 1.2 Components

| Component | Responsibility | Notes |
|---|---|---|
| **SPA (client/)** | All screens in **TypeScript**: quick-add box and full forms for typing transactions on the web, Bot inbox (link code + QR, drafts from the bots, receipt photo upload via `POST /api/receipts`), i18n (vi/en), light/dark theme, charts | Built by Vite into static files and served from Vercel's CDN |
| **API (server/)** | REST API, auth, validation, statistics, bot logic, KIE client | One Express app exported for Vercel; also runs locally with `node` |
| **Bot core (server/src/bot/)** | Platform-independent: parse text → draft → confirm, plus commands | Telegram and Zalo are thin **adapters** that send and receive messages |
| **WhatsApp adapter (§2.10.4)** | Maps WhatsApp Cloud API webhook payloads to bot core messages and button presses; sends text and reply-button messages through the Graph API | `server/src/bot/whatsapp.js`, a third adapter beside Telegram and Zalo, same bot core. The signature check and the setup `GET` are in `routes/webhooks.js` |
| **Chat linking (§2.10.2–2.10.3)** | Website side: the link card has one button per app from `links: { telegram, whatsapp, zalo }`. Chat side: the bot hands an unlinked chat a claim link, confirmed on the `/link` screen, and the Bot inbox then shows a "Not you? [Unlink]" notice for that link until dismissed | `services/chatLinks.js`. Website codes and claim links share the `linkCodes` collection (exactly one of `userId` or `chat` per row) |
| **Question path (planned, §2.11.1–2.11.3)** | `classify(text, { followUp })` (pure, in `bot/ask.js`, rules of §2.11.1 unchanged) splits a message into **question** or **capture** before `createDrafts`. A question goes to the agent service's `POST /v1/turn`, which answers with text, facts, sources and an optional confirm card | One entry point for the bots, the web drawer (`POST /api/assistant/chat`) and the QuickAdd chip. No database or model in `classify`. Agent service down → the help text and the plain commands |
| **Agent client (built in part, T48, §2.11)** | `services/agent.js`: one client for the agent service (`AGENT_URL`, `AGENT_SECRET`, timeouts 25 s in chat and 40 s on the web built; 60 s for receipts and 3 s for a category come with those calls; `requestId` passthrough). Maps a 503 or a timeout to the help text, `AGENT_UNAVAILABLE` or `AGENT_BUSY` | Replaces the KIE client when `RECEIPT_READER=qwen`. Performs no model call itself. *Built (T88–T90, §2.14): also sends the user's `assistantModel` (`qwen`, `auto` or `haiku`) on `/v1/turn`, `/v1/receipt` and `/v1/categorize`, always `qwen` while the admin switch `haikuEnabled` is off; and works out `GET /api/assistant/models` from the switch and the agent's `/health` (asked at most once a minute, like the vLLM check)* |
| **Agent service (planned, §2.11, `agent/`)** | Python 3.12, FastAPI + LangGraph on the GPU host. One compiled graph for turns (chat, confirm, schedule, event) and two small graphs for receipts and categories. Skills and tools are registries in MongoDB; the bge-m3 embedder runs in the same process. Details in §1.9 | Its MongoDB user reads app data and writes only `agent*` collections and `pendingActions` proposals *(planned, §2.13: also the shared `turnTraces`)*. Every endpoint except `GET /health` needs `Bearer AGENT_SECRET` |
| **vLLM (removed, T91, §2.15)** | Served `Qwen/Qwen3.5-2B` on `127.0.0.1:8300`. Gone: no model server runs on the agent host any more | History only (§2.11.4's serving table). `agent/docker-compose.yml` has the services `agent`, `tunnel` and `monitor` |
| **Claude Haiku 5.5 (the only model, T91, §2.15)** | `claude-haiku-5-5` (`HAIKU_MODEL`), called by the agent service through Anthropic's Messages API with the official `anthropic` SDK: `HaikuModel` in `agent/llm.py`, asked by every node (`ask()` with the node's JSON schema), plus `HaikuTurn`, the one small object a request holds (is there a key, and a record of every call for the trace). Reads receipt photos as a base64 `image` block | The only part of the system that calls a third party. It is reached from the agent host over HTTPS (`api.anthropic.com`), never from Vercel: Express does not call it and never holds the key (`ANTHROPIC_API_KEY` is only in `agent/.env`). Without the key the rules and templates answer and a receipt photo gets the bot's "type the amount". There is no limit in the app: `modelUsage` counts the month's spend for the admin Health page, and the backstop is a spend limit in the Anthropic Console |
| **Daily cron and notices (partly built, T53; §2.11.2)** | One Vercel cron calls `GET /api/cron/daily` once a day. It loops over opted-in users, asks the agent service for each message due today (`/v1/turn`, `trigger: schedule`, §1.3), and sends it. Recurring-bill drafts (B3, built, T62) are made by Express itself after the digest and the reports, with no agent call, for users who turned reminders on (D25); a draft the user has not been shown cannot be reached from chat until it was sent (§2.11.2). A `notices` row (unique `(userId, kind, key)`) is inserted before each send, and `channelUsage` counts Zalo and WhatsApp sends (Zalo built in T49, WhatsApp with T70) | Checked with `CRON_SECRET` through the existing `sameSecret()`. Admins can run it by hand with `POST /api/admin/cron/daily`, because crons don't fire locally |
| **Mailer (built, T35) and email codes (planned, §2.12)** | `services/mail.js` (built; nothing calls it yet) sends one plain-text + simple-HTML mail, `sendCode({ to, purpose, code, language })`, through Gmail SMTP with `nodemailer`. `emailCodes` holds a pending sign-up or a reset: the code's SHA-256 hash, tries, send times, and for sign-up the bcrypt hash of the password | No account exists until the code is right (§2.12.2). Without the Gmail settings, development logs the code and production registers as today (§2.12.4) |
| **Text parser** | Rule-based Vietnamese/English parsing of `phở 45k`, `+lương 15tr`, `grab 32k hôm qua` | **No AI fallback**: if nothing parses, the bot replies with usage help |
| **KIE client** | Sends an image to the KIE service and maps its result to a draft transaction | 120 s timeout. When it fails, the bot asks the user to type the amount. Planned: used only while `RECEIPT_READER=kie`, removed when KIE is retired (§2.11) |
| **KIE service** | OpenCV preprocessing → PaddleOCR → spatial KIE → line items → total reconciliation | We only call `POST /analyze`, which saves nothing. Its own SQLite and UI are unused. Planned: retired after the receipt eval passes (§2.11) |
| **MongoDB Atlas** | Users, sessions, wallets, categories, transactions, budgets, chat links, link codes, `channelUsage` (the Zalo send counter, T49). Planned: `pendingActions`, `notices`, `appSettings`, the agent's `agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads` (§2.11.6), and `emailCodes` (§2.12.5). Built (T89): `modelUsage` (§2.14.4: the month's Haiku spend) | See [03-database.md](03-database.md) |

## 1.3 Request flows

### Web login and silent refresh

```mermaid
sequenceDiagram
    participant U as Browser (AuthContext)
    participant A as API
    participant D as MongoDB
    U->>A: POST /api/auth/login {email, password}
    A->>D: find user, bcrypt.compare
    A->>D: insert session {tokenHash (SHA-256), chainStartedAt, expiresAt}
    A-->>U: 200 {accessToken (JWT, 15 min), user} + Set-Cookie rt=... (httpOnly, SameSite=Strict, path /api/auth)
    Note over U: accessToken kept in memory only
    U->>A: GET /api/transactions (Authorization: Bearer JWT)
    A-->>U: 200 data
    Note over U: page reload → token lost
    U->>A: POST /api/auth/refresh (cookie rt)
    A->>D: claim + revoke session by hash (atomic), insert next one (same chainStartedAt), old.replacedBy = next
    A-->>U: 200 {accessToken, user} + new rt cookie
```

- **Reuse of a rotated token:** within 30 s of its rotation (`REUSE_GRACE_MS`), when the replacement was never used, the API revokes the replacement and rotates again (the browser most likely lost the answer). Otherwise it revokes every session of that user and answers 401. Two cases come first and revoke nothing: a locked account gets 403 `ACCOUNT_LOCKED`, and a token that was never rotated (expired, or revoked by a logout) just gets 401.
- **Logout** revokes this device's whole rotation chain (`chainEndedAt`), so a refresh running in another tab at the same moment cannot keep it logged in.
- **Tabs:** in `client/src/auth/session.ts`, calls in one tab share one running refresh, and a Web Lock (`auth-refresh`) makes tabs take turns, so the second tab sends the already-rotated cookie.

### Telegram text message → draft → confirm

```mermaid
sequenceDiagram
    participant T as Telegram
    participant A as API (webhook)
    participant D as MongoDB
    T->>A: POST /api/webhooks/telegram (secret header) {message: "phở 45k"}
    A-->>T: 200 (immediately)
    Note over A: waitUntil(process update)
    A->>D: chatLink by telegram user id → userId
    A->>A: parse → {expense, 45000, Ăn uống, Tiền mặt, now}
    A->>D: insert one transaction per line {status: draft, source: telegram}
    A->>T: sendMessage "📝 Chi 45.000 ₫ · Ăn uống · Tiền mặt · 22/11/2026 · phở" + buttons [✅ Lưu][❌ Huỷ][✏️ Sửa]
    T->>A: callback_query "c:{txId}"
    A->>D: status → confirmed, then check budget
    A->>T: editMessageText "✅ Đã lưu: …" (+ "⚠️ Ngân sách … 85%" line) + answerCallbackQuery
```

The ✏️ button is a URL button to `<APP_URL>/bot` and is only added when `APP_URL` is `https://`. The budget line is only added when the category or overall budget for that month is at least 80 % used (🚨 at 100 %). Reply texts are in `server/src/bot/messages.vi.js` / `messages.en.js`.

### Zalo receipt photo → KIE → draft

```mermaid
sequenceDiagram
    participant Z as Zalo
    participant A as API (webhook)
    participant K as KIE service
    participant D as MongoDB
    Z->>A: POST /api/webhooks/zalo (X-Bot-Api-Secret-Token) {event_name: message.image.received, message.photo_url}
    A-->>Z: 200 (immediately)
    A->>Z: sendMessage "🧾 Đang đọc hoá đơn…"
    A->>A: download photo_url
    A->>K: POST /analyze (multipart image) ~20 s
    K-->>A: {fields: {merchant, date, total}, line_items, reconciliation}
    A->>D: insert draft {amount: total, note: merchant, receipt: {...}}, chatLink.pendingTransactionId = draft
    A->>Z: sendMessage "📝 Chi 124.000 ₫ · Mua sắm · … · Circle K" + items line + hint "Trả lời ok để lưu, huy để huỷ, …"
    Z->>A: "ok"
    A->>D: confirm the pending draft (or the newest draft from this chat still waiting)
```

Zalo has no buttons: a typed `ok` / `huy` acts on `chatLink.pendingTransactionId` while it is still a draft, else on the newest waiting draft from that chat. A reply that is only an amount (`55k`) corrects that draft's amount and sends it again.

Planned (§2.11): with `RECEIPT_READER=qwen` the photo goes to the agent service instead of KIE (see "Receipt photo → local model" below). The draft and the `ok` / `huy` steps stay as above.

### WhatsApp message → draft → confirm (§2.10.4)

The flow is the Telegram one above with Meta's payloads, and a signature check in place of the shared secret (built by card T34, #74).

```mermaid
sequenceDiagram
    participant W as WhatsApp Cloud API (Meta)
    participant A as API (webhook)
    participant D as MongoDB
    Note over W,A: Setup check, once, when the owner subscribes the webhook to the messages field
    W->>A: GET /api/webhooks/whatsapp with hub.mode=subscribe, hub.verify_token, hub.challenge
    A-->>W: 200 hub.challenge as plain text if hub.verify_token equals WHATSAPP_VERIFY_TOKEN, else 403
    W->>A: POST /api/webhooks/whatsapp (X-Hub-Signature-256: sha256=…) {entry[].changes[].value.messages[]: text "phở 45k", id wamid…}
    Note over A: HMAC-SHA256 of the raw body with WHATSAPP_APP_SECRET, constant-time compare. Mismatch → 401, nothing processed
    A-->>W: 200 (immediately, also for statuses[], which are ignored)
    Note over A: waitUntil(process messages[])
    A->>D: chatLink by platform whatsapp + BSUID (from_user_id) → userId
    A->>A: parse → draft
    A->>D: insert draft {status: draft, source: whatsapp, chatRef.messageId: "wamid…:1"} (the same wamid again → no second draft)
    A->>W: POST graph.facebook.com/…/WHATSAPP_PHONE_NUMBER_ID/messages {recipient_type: individual, recipient: BSUID, type: interactive, interactive.type: button} [✅ Lưu][❌ Huỷ][✏️ Sửa]
    W->>A: POST /api/webhooks/whatsapp {messages[]: type interactive, button_reply.id}
    A->>D: status → confirmed, then check budget (the core's existing confirm path)
    A->>W: the result as a new text message (WhatsApp cannot edit a sent message)
```

How it differs from the Telegram and Zalo webhooks (`server/src/routes/webhooks.js`, `server/src/bot/whatsapp.js`):

- **A signature instead of a shared secret.** `/telegram` and `/zalo` compare a header with a secret the API chose (`sameSecret`, constant time). Meta signs each delivery instead: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body with WHATSAPP_APP_SECRET>`, also compared in constant time. A mismatch answers 401 and nothing is processed.
- **The raw body, kept by the global parser.** `server/src/app.js` runs `express.json({ limit: '1mb', verify })` for every route ahead of `/api`; re-serialising `req.body` does not give back the bytes Meta signed (Meta writes non-ASCII characters as `\uXXXX`, so a Vietnamese profile name changes the bytes). `verify` keeps the bytes as `req.rawBody` when `req.originalUrl` starts with `/api/webhooks/whatsapp`, and the route computes the HMAC over `req.rawBody`. Every other route parses as before.
- **A `GET` setup check.** Telegram and Zalo are registered by `server/src/scripts/setWebhooks.js` and have no `GET` route. WhatsApp's `GET` answers Meta's verify-token check shown above. Meta takes the callback URL in its app dashboard, so for WhatsApp `setWebhooks.js` only prints what to enter there (or `skipped` when the settings are missing).
- **Off without its settings.** With any of `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` unset, both routes answer 503 `FEATURE_NOT_CONFIGURED` and process nothing, and the link card gets no WhatsApp link (`whatsappConfigured()` in `config/env.js`).
- **200 first, work in `waitUntil`.** Unchanged pattern. `entry[].changes[].value.messages[]` are handled; `statuses[]` (sent/delivered/read) are ignored; both get 200 so Meta doesn't retry.
- **No second draft for a second delivery.** The message `id` (`wamid…`) goes into `chatRef.messageId`, like Telegram's and Zalo's `message_id`, so the unique `chatRef` index on `transactions` (`platform`, `chatId`, `messageId`) stops the copy. Only drafts are deduplicated: as on the other platforms, a redelivered command may be answered twice.
- **Every closed list of platforms gains `whatsapp` (§2.10.5).** The Mongoose enums `chatLinks.platform`, `transactions.source` and `transactions.chatRef.platform` (without the last, every WhatsApp draft fails validation, so the dedup above never runs), the zod `source` filter in `server/src/routes/transactions.js`, and the platform/source lists of the admin stats in `server/src/services/admin.js`.
- **Mapping into the core.** `platformUserId` and `chatId` are the user's **business-scoped user ID** (BSUID: `from_user_id` on the message, `user_id` on the contact). Meta omits `from` (the phone number) for users who adopted a WhatsApp username, so the phone number is never the key and is never stored. The contact with that BSUID gives `profile.name` as `displayName`; `text.body` is the text; an `image.id` is the photo; a `button_reply.id` is a button press into the core's `handleButton`, carrying the same action and draft id as Telegram's `c:<id>` / `x:<id>` callback data (`e:<id>` for ✏️ Sửa). Other message types get the help text. A message with no `from_user_id` (no safe key: the phone number is never one), a message from a group (`group_id`: other people would see the money), an emoji reaction and a `system` message (Meta's note that a user's ID changed) are ignored; the first is logged without the number.
- **Buttons.** ✅ Lưu, ❌ Huỷ and ✏️ Sửa use all three reply buttons WhatsApp allows (titles ≤ 20 characters, body ≤ 1024, ids `c:`/`x:`/`e:` + the 24-character draft id). ✏️ Sửa is a reply button, not a URL button as in Telegram, so pressing it makes the bot reply with `<APP_URL>/bot`; without `APP_URL` the button is left out. The result of ✅ / ❌ is a new text message, because WhatsApp cannot edit a sent one, so the buttons stay on the old draft message and pressing ✅ twice answers "already saved".
- **Receipts.** `GET /<image.id>` with `WHATSAPP_ACCESS_TOKEN` returns a `url` valid for 5 minutes; the adapter downloads it with the same token (the URL must be `https`) and passes it to KIE as for the other platforms.
- **Sending.** `POST https://graph.facebook.com/<version>/<WHATSAPP_PHONE_NUMBER_ID>/messages` with `messaging_product: "whatsapp"`, `recipient_type: "individual"` and `recipient: <BSUID>` (no `to`: Meta reserves `to` for phone numbers, and BSUIDs go in `recipient`). The Graph API version is one constant in the adapter (`GRAPH_VERSION`, `v26.0`). Replies longer than 4096 characters are split at the last line break that fits.

### Linking from the website: link card (planned, §2.10.2)

Not built yet. Today `POST /api/chat-links/code` returns `{ code, expiresAt, telegramDeepLink }` (`createLinkCode` in `server/src/services/chatLinks.js`), and Zalo users type `/link CODE` by hand. Planned: it returns `{ code, expiresAt, links: { telegram, whatsapp, zalo } }`, each a URL or `null`, and the client changes in the same PR.

| App | Link | How the code reaches the bot |
|---|---|---|
| Telegram | `https://t.me/<bot>?start=<CODE>` (as today) | The bot receives `/start <CODE>` after the user taps Start |
| WhatsApp | `https://wa.me/<WHATSAPP_NUMBER>?text=%2Flink%20<CODE>` | The chat opens with `/link CODE` typed; the user taps Send |
| Zalo | `ZALO_BOT_URL` (Zalo bot links carry no payload) | The card copies `/link CODE` to the clipboard first; the user pastes and sends |

The bot side does not change: every app delivers an ordinary `/start CODE` or `/link CODE` message, which `redeemLinkCode` already handles. An app whose settings are missing gets `null` and is hidden in the card.

### Linking from the chat: claim link → `/link` → Confirm (§2.10.3)

A chat that found the bot first links without typing: the bot sends it a one-time link, and the user confirms it on the website.

```mermaid
sequenceDiagram
    participant C as Chat (Telegram or Zalo)
    participant A as API
    participant D as MongoDB
    participant B as Browser (/link screen)
    C->>A: webhook: any message from a chat with no chatLink (a wrong or expired code counts)
    A->>D: one atomic upsert per chat: linkCodes {SHA-256 of a 32-char token, chat: {platform, platformUserId, chatId, displayName}, expiresAt: now + 10 min}, no userId
    A->>C: "please link" text (vi + en) + "Or tap to link: APP_URL/link?t=TOKEN (valid 10 minutes)"
    C->>B: the user taps the link → /link?t=…
    Note over B: as the app starts, t moves into sessionStorage and history.replaceState removes it from the address bar; log in first if needed
    B->>A: POST /api/chat-links/claim/preview {token} (JWT)
    A->>D: find a live claim link by hash
    A-->>B: 200 {platform, displayName}, or 404 LINK_TOKEN_INVALID
    Note over B: "Link Zalo · Anh to your name (your email)?" + warning "Only confirm if you just messaged the bot yourself. The chat you link can see your spending and record money in this account." [Confirm] [Cancel]
    B->>A: POST /api/chat-links/claim {token} (JWT)
    A->>D: one atomic update: unused, unexpired and has chat → mark used
    A->>D: insert chatLinks {userId: the logged-in user, platform, platformUserId, chatId, displayName, viaClaim: true}
    A-->>B: 201 {id, platform, displayName, createdAt, viaClaim: true}, or 404 LINK_TOKEN_INVALID, or 409 CHAT_ALREADY_LINKED
    A->>C: "Đã liên kết với tài khoản …" in the user's language (in waitUntil, after the 201)
    Note over B: /bot shows "Linked ✓ Zalo · Anh" and the notice "New chat linked from a chat link: Zalo · Anh. Not you? [Unlink]"
```

How it works:

- **The only thing stored for an unlinked chat is its claim link.** It is a random 32-character base64url token (24 bytes), valid 10 minutes, single use, kept only as its SHA-256 in `linkCodes` with the `chat` sub-document; no message text. Each new message replaces it (one atomic upsert, backed by a partial unique index on `chat.platform` + `chat.platformUserId`), so a chat has at most one, even when two messages arrive at once. The TTL index on `expiresAt` removes the row.
- **`linkCodes` holds two kinds of row.** Exactly one of `userId` (a code made on the website) or `chat` (a claim link made by the bot) is set. Redeeming in the chat (`/link CODE`, `redeemLinkCode`) only matches rows with `userId`; claiming on the website only matches rows with `chat`, so neither works in the other's place.
- **Same claim pattern as codes.** Checking unused + unexpired and marking used is one atomic update, as in `redeemLinkCode`. If the chat was linked meanwhile, the unique `chatLinks` index on (`platform`, `platformUserId`) refuses the new row: 409 `CHAT_ALREADY_LINKED`, and the token stays spent.
- **The token stays out of URLs the API logs.** Both endpoints need login and take the token in the body. `ProtectedRoute` redirects to `/login` before a page's code runs and keeps `pathname + search` as the return path, so `/link` sits outside it, and `t` leaves the address bar as the app starts, before its first request ([05-frontend.md §5.9.2](05-frontend.md#592-link-screen-built-2103)). The first page load itself still has the token in its address, because that is the link the chat taps.
- **The bot speaks from a web request.** After a claim, the API sends the success text to the chat through the adapter for `chat.platform`. It runs in `waitUntil`, like the webhook work; a failed send is only logged and the link stays.
- **Confirm, not auto-link, and a notice afterwards.** See §1.6 for the threat. `chatLinks.viaClaim` marks a link made this way; the Bot inbox shows "New chat linked from a chat link: **Zalo · Anh**. Not you? [Unlink]" while `viaClaim && !claimNoticeDismissedAt`. Unlink uses `DELETE /api/chat-links/:id`; dismissing calls `PATCH /api/chat-links/:id/claim-notice` (own links only, no body → 204; 404 for another user's or an unknown id).

### Question → agent service (planned, §2.11.1–2.11.4)

> **T91 ([§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** the model in this diagram is Claude Haiku 5.5 at Anthropic, not vLLM on the agent host; the health check of the gate is "is there a key", not vLLM's `/models`. The rest of the flow stands.

Not built yet. Today every text that isn't a command becomes a draft, so "tháng 10 thu bao nhiêu" can turn into a 10.000 ₫ draft. Planned: `handleMessage` asks `classify` first (the order is in §2.11.1), and the web asks the same function. A question goes to the agent service; the graph's nodes are described in §1.9.

```mermaid
sequenceDiagram
    participant C as Chat webhook or web drawer
    participant A as Express (services/agent.js)
    participant G as Agent service (graph)
    participant D as MongoDB
    participant L as Anthropic (Claude Haiku 5.5)
    C->>A: "tháng này ăn uống hết bao nhiêu?" (or /hoi …, or POST /api/assistant/chat {message, requestId})
    A->>A: classify → question (pure, no database, no model)
    A->>A: the model gate (built, T64): ASSISTANT_ENABLED, admin runtime switch, the user's "Trợ lý", channel in ASSISTANT_CHANNELS, Zalo quota → allowLlm true or false (a shut gate does not stop the question)
    A->>G: POST /v1/turn {trigger: chat, userId, channel, threadKey, requestId, text, language, today, allowLlm} (Bearer AGENT_SECRET, through the tunnel)
    G->>D: ingress: the user's "Trợ lý" switch (users.assistantOn), today's agentTurns count under the channel cap
    G->>D: load_context: categories, wallets, the last 6 turns of this thread
    G->>G: rewrite_question (rules, the LLM only for a follow-up), recall_memory, find_skills (lexical + vector, RRF)
    alt retrieval direct, pipeline skill
        G->>D: act: the skill's tools in order, every query starts with {userId}
    else retrieval choose, or an agent-mode skill
        G->>L: decide: guided JSON (skill and tool arguments, enums = this user's ids)
        G->>D: act: validate the arguments, run the tools (at most 4 rounds of decide ⇄ act)
    else retrieval none
        G->>G: the help template with 3 example questions
    end
    opt agent-mode skill
        G->>L: generate_answer: phrase the facts, numbers only as [[factId]]
    end
    G->>G: fill [[factId]] from the facts, guard_output (a failure → the template answer), suggest_followups
    G->>D: save_turn: one agentTurns row
    G-->>A: {route, text, facts, sources, action?, followups, card?, steps, timingsMs}
    A-->>C: reply + sources line + follow-up chips (an action comes as a confirm card)
```

What changes against today:

- **A question never becomes money data.** `classify` runs before `createDrafts`, and `POST /api/transactions/parse` returns `question: true` for a question, so QuickAdd's Enter saves nothing (§2.11.1).
- **Express decides whether the model may be used; the graph decides how to answer.** Built (T64): Express works out the model gate once per turn and sends it as `allowLlm` (`services/agent.js`, [04-backend.md §4.11](04-backend.md)): `ASSISTANT_ENABLED`, the admin runtime switch, the user's "Trợ lý" switch, the channel in `ASSISTANT_CHANNELS` and Zalo's quota guard. The gate closes **only the model** (decision D26): the question still goes to the agent service and the pipeline skills and templates answer, so `ASSISTANT_ENABLED=false` means "templates only", never "the help text". To switch the assistant off completely, unset `AGENT_URL` and redeploy. The agent service checks the user's own "Trợ lý" switch (`users.assistantOn`, on by default) and the daily cap: 30 questions a day on the web, 20 on Telegram, 10 on Zalo, 5 on WhatsApp, counted from `agentTurns`. Built (T63): its model gate also needs the turn to have time left (at least 2 s) and vLLM to answer its health check; every check runs before the model is touched, so a closed gate makes no request to it, and a gate that opens and then fails (a timeout, a 503, a reply that is not the asked JSON) leaves the rules' answer.
- **The badge.** A pipeline skill's answer is a template ("Theo mẫu"). An answer phrased by the model keeps the "AI" badge, which now means the local model.
- **When the agent service is down or busy**, the chat gets the help text plus the plain commands (`/today`, `/month` …), and the web gets 503 `AGENT_UNAVAILABLE` or `AGENT_BUSY`. Capture never waits on the agent service.
- **Logs** carry only the request id, the node and the error class, never the question, notes, figures or tool arguments.

### Reply language, the model choice and small talk (built, T88–T90, §2.14)

> **Superseded in part (T91, [§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** there is one model, Claude Haiku 5.5. Read the diagram below with **no Qwen branch and no `assistantModel`**: `detect_language` and every other model call go to Haiku once; when it fails the turn answers with the model off (no second model is tried). "The model order" and the badge bullets below are history; the badge says `AI · Haiku`, or a plain `AI` on an answer a model no longer in use gave. The deploy order stands, with one change: the new agent also accepts the production Express, which sends no `assistantModel`.

Built (T88 to T90). Before it, a Vietnamese app setting got a Vietnamese answer even to an English question, there was one model, and a text with no number got the help text. Now it is the same `/v1/turn` path as above, with three differences. The first node after `load_context` on a chat turn is `detect_language`, every model call goes through the user's `assistantModel` order, and a text with no number now reaches the agent.

```mermaid
sequenceDiagram
    participant C as Chat webhook or web drawer
    participant A as Express (services/agent.js)
    participant G as Agent service (graph)
    participant L as Anthropic (Claude Haiku 5.5)
    participant H as Anthropic (Claude Haiku 5.5)
    participant D as MongoDB
    C->>A: "how much did I spend on food this month?" (the user's app is in Vietnamese)
    A->>A: classify → question; the model gate (allowLlm); assistantModel = the user's choice, or qwen while appSettings.haikuEnabled is off
    A->>G: POST /v1/turn {…, language: vi, allowLlm, assistantModel: auto} (Bearer AGENT_SECRET)
    G->>D: ingress, load_context
    G->>L: detect_language: guided JSON {lang}, max_tokens 16 (Qwen first on auto)
    alt Qwen answers
        L-->>G: {lang: en}
    else ModelFailed (vLLM down, a timeout, JSON that fails the schema), Haiku available, 3 s left
        G->>H: the same prompt and the same JSON schema (Messages API, output_config.format)
        H-->>G: {lang: en}
        G->>D: modelUsage: one $inc upsert (tokens, usd) for the Vietnam month
    end
    G->>G: lang = en for the rest of the turn: templates, sources line, chips, ask-back, wording
    G->>G: rewrite_question, find_skills, decide, act, generate_answer: each model call tries the same order
    G->>D: save_turn: agentTurns {lang, model, provider}
    G-->>A: {text in English, sources, followups in English, …}
    A-->>C: the answer, badge "AI · Haiku" when Haiku worded it
```

What changes against the question flow above:

- **The reply follows the question, not the setting.** `lang` (`vi` or `en`) comes from `detect_language`, which reads the message as typed (Vietnamese without accents is `vi`); when the model gate is closed, the call fails, the answer is neither or the text is too short to tell, `lang` is the user's app language, as today. A `schedule` or `event` turn uses the request's `language`; a `confirm` turn uses the `lang` of the turn that made the card. Express's own replies (`/today`, `/month`, the help text, quota lines) keep the user's `language`; `lang` never changes that setting.
- **The model order** (§2.14.2): `qwen` asks Qwen only; `auto` asks Qwen, then Haiku with the same prompt and schema when Qwen raised `ModelFailed` and at least 3 s of the turn's time are left; `haiku` asks Haiku, then Qwen. A text the guard refuses is **not** a failure: it gets the template answer and no second model is asked. When both fail the turn answers as today with the model off. "Haiku is available" means the key is set, the admin switch is on (Express then sends the user's choice, else `qwen`) and the month's spend is under the limit (the agent applies this one); otherwise every choice behaves as `qwen`.
- **Small talk.** `classify` rule 7b sends a single-line text with letters and no number to the agent. `find_skills` can hit `tro_chuyen`; for `none` with the model gate open, `decide` chooses between `hoi_tu_do` and `tro_chuyen`. With the gate closed a hit answers from the skill's templates and `none` still gives the help text.
- **The badge** says which model worded an answer (`AI · Qwen`, `AI · Haiku`); a template answer keeps `Theo mẫu`.
- **Deploy order.** The agent's request schemas refuse unknown fields (`extra='forbid'`), so the agent that accepts `assistantModel` goes first and Express second; a rollback goes the other way (docs/06 §6.13).

### Receipt photo → local model (agent side built, T71; Express's switch planned, T72, §2.11, after the receipt eval)

> **T91 ([§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** the model that reads the photo is Claude Haiku 5.5 (a base64 `image` block, the same four asks); there is no second reader and no re-read by another model. A failed call is 503 and the bot asks for the amount. The standalone service `agent/receipts/` is deleted; its picker is `agent/receipt_picker.py`.

Built in the agent service (T71): `POST /v1/receipt` and the `receipt_graph` below, tested against a fake vision model. Express does not call it yet, so today every photo goes to KIE (above). Planned (T72): `RECEIPT_READER=qwen|kie` picks the reader. It stays `kie` until the receipt eval passes (Qwen reads at least as many true payable totals as KIE on the eval set, [§2.11.4 "Local model layer (Qwen3.5-2B on vLLM)"](02-features.md#2114-local-model-layer-qwen35-2b-on-vllm)); then the default flips to `qwen` and KIE is retired.

```mermaid
sequenceDiagram
    participant P as Telegram, Zalo, WhatsApp or the web upload
    participant A as Express
    participant G as Agent service (receipt_graph)
    participant L as Anthropic (Claude Haiku 5.5)
    participant D as MongoDB
    P->>A: photo
    A-->>P: 200 (webhook), then "🧾 Đang đọc hoá đơn…"
    A->>A: download the photo from the platform (as today)
    A->>A: the global model gate (globalGateOpen): closed, no call: KIE, or the bot asks for the amount
    A->>G: POST /v1/receipt {userId, image (base64), mime, platform, fileRef, allowLlm, requestId?} (60 s)
    G->>D: ingress: this user's receipts today under 30 (receiptReads)
    G->>L: read_receipt: four asks at once with the image: the direct read {merchant, address, date, items, total_payable, currency, confidence}, the copied lines, a transcript, the printed numbers
    G->>G: check_total: payable total only (§2.6 rules in code), else NO_TOTAL
    G->>G: reconcile: line items against the total
    G->>D: save_turn: one receiptReads row (never the image)
    G-->>A: {total, merchant, date, items, currency, confidence, reconciliation, model, ms} or {error: NO_TOTAL or UNREADABLE}
    A->>D: insert the draft (same mapping as §2.6: total → amount, merchant → note, date, items)
    A->>P: the draft + items line + buttons, or the "ok / huy" hint on Zalo
```

- **`check_total` is code, not the model** (built, T71). It applies §2.6's "payable total only" rules to what the model read: the model's `total_payable` must be the amount of a copied line whose label names a total or an amount to pay (TỔNG CỘNG, THANH TOÁN, "cần thanh toán", a total after VAT), with no other total line disputing it and nothing printed below it that changes it; with no `total` from the model, the one printed line that passes the same rules. A year, a date, a phone number, a number with a leading zero, a tax code or an invoice number is never such a line, and neither are change, cash, a goods subtotal, VAT, points or another currency. Otherwise `NO_TOTAL`, and the bot asks the user to type the amount, as today. It reuses the picker of the Qwen receipt service (`agent/receipts/picker.py`), so the two readers share the rules. It also does the picker's check against the verbatim re-reads: the read is four asks like the Qwen receipt service's (the direct read, the line copy, a transcript and the printed numbers), the transcript can take a total away or show it only as the goods subtotal, and an amount that neither the transcript nor the numbers print is blank.
- **The gate (decision D29, the default taken 2026-11-25).** The same off switch covers receipts: `allowLlm` in the call is the global part of the gate only (`ASSISTANT_ENABLED` and the admin runtime switch; Express's `globalGateOpen()`), not the user's "Trợ lý" switch, the channel list or the question caps. With the global gate closed Express makes no call and uses KIE or asks for the amount; the agent's refusal of `allowLlm: false` (503 `AGENT_UNAVAILABLE`, no model call, no row) is the safety net.
- **The user still confirms.** The model only fills a draft; nothing is saved until ✅ or `ok`.
- **Agent service down:** KIE reads the photo when `KIE_URL` is set, else the bot asks for the amount.
- **Haiku reads receipts too (built, T89, §2.14.2).** `POST /v1/receipt` gains `assistantModel`. For a user on `auto` a read that raises `ModelFailed`, or ends `NO_TOTAL`, is read once more by Haiku with the same four asks (the photo as a base64 `image` block); for `haiku` Haiku reads first and Qwen second. `check_total` is code and judges Haiku's read by the same rules, so a wrong total is as unlikely as with Qwen. The photo goes to Anthropic only for these two choices; the trace keeps the placeholder `[image, … KB]`, never the bytes.

### Category suggestion on a Khác/Other draft (planned, §2.11, A7)

Not built yet. Today a draft whose note matches no keyword lands in Khác/Other, and A7 offers the top 3 expense categories. Planned: the agent service suggests one first. The rules still run first, and the draft is never held back.

```mermaid
sequenceDiagram
    participant C as Chat or Bot inbox
    participant A as Express
    participant G as Agent service (categorize_graph)
    participant L as Anthropic (Claude Haiku 5.5)
    participant D as MongoDB
    A->>A: rule parser: no keyword matches → Khác/Other
    A->>C: the draft, sent first (as today)
    A->>G: POST /v1/categorize {userId, note, merchant?, items?, requestId?} (3 s, else skipped)
    G->>G: embed_note (bge-m3)
    G->>D: nearest_category: this user's agentCategoryVectors and agentMemory hints, cosine
    opt the top-2 scores are within 0.05
        G->>L: llm_choose: guided JSON, enum = this user's category ids only
    end
    G->>D: save_turn
    G-->>A: {categoryId, score, method: embedding or llm, alternatives}
    A->>C: "Gợi ý: Ăn uống" on the A7 category buttons, the suggestion first
    C->>A: the user taps a category (on Zalo: types its name)
    A->>D: move the draft, $addToSet the note's first word to that category's keywords (A7, as planned)
    A->>G: POST /v1/turn {trigger: event, ...} → remember stores the fact in agentMemory
```

The suggestion is only a suggestion: the draft stays in Khác/Other until the user taps.

### Daily cron → agent service → notices (partly built, T53 and T61; §2.11.2)

**Built (T53, T61):** the cron entry, `GET /api/cron/daily`, the admin `POST /api/admin/cron/daily`, the `notices` row and the evening digest `ban_tin_toi` (B1) with its delivery (Telegram directly, Zalo on the next reply); the early over-budget warning (B2, inside the digest, by Express), the weekly report and the monthly report with its two budget buttons (B4, T61); the last row of the table below follows with its card. One entry in `vercel.json` `crons`, `0 13 * * *` (20:00–20:59 Vietnam time). On Vercel Hobby it runs once a day, on production deployments only, with no retry. That one run decides what is due for each user:

| Due when | Skill (`trigger: schedule`) | Feature |
|---|---|---|
| Every day, `daily` users | `ban_tin_toi` | B1 evening digest (opt-in, `/nhac toi`) |
| Every day from day 5, when the B2 rule fires (`daily` users) | none: Express's `pace()` (the agent's role cannot read `notices`, which holds "warned this week") | B2 early over-budget warning, added to the top of the digest; it counts as digest content on an otherwise quiet day |
| Sunday, `daily` and `weekly` users | `tong_ket_tuan` | B4 weekly report |
| Day 1 of the month, `daily` and `weekly` users | `tong_ket_thang` with `month` = the month that just ended | B4 monthly report with the new month's suggested budgets, and on Telegram [Chép T11] [Dùng gợi ý] under it |
| The day before a recurring bill is due | none: Express rules (`detectRecurring()`, built, T62) | B3 recurring draft |

```mermaid
sequenceDiagram
    participant V as Vercel Cron
    participant A as Express
    participant G as Agent service
    participant D as MongoDB
    participant P as Telegram / Zalo / WhatsApp
    V->>A: GET /api/cron/daily (Authorization: Bearer CRON_SECRET)
    Note over A: sameSecret() against CRON_SECRET: a mismatch or an unset secret → 401, nothing runs
    loop each opted-in user, one at a time
        A->>A: the skills due today (table above), and B3 drafts by Express rules
        A->>G: POST /v1/turn {trigger: schedule, skill, userId, channel, language, today}
        G->>D: the skill's pipeline tools (no LLM)
        G-->>A: {text, card?}
        A->>D: insert notices {userId, kind, key, text, pending} (unique, so a second fire stops here)
        A->>P: send (Telegram directly, Zalo only on the user's next reply, WhatsApp only within 24 h of their last message)
        A->>D: channelUsage {platform, month} sent += 1 (Zalo and WhatsApp)
    end
```

A day 1 that is a Sunday is all of them, each its own turn (its own request id), notice and message. The two buttons under the monthly report are `bc:<month>` and `bs:<month>` (10 bytes), for the month that began: "Chép" copies the month before it with `copyBudgets()`, "Dùng gợi ý" creates the suggestions for it with `createBudget()` and skips a 409; the same as the commands `/chep` and `/dunggoiy`, which Zalo users type. A recurring bill becomes a **draft** the user confirms, never a confirmed transaction. A user linked on several apps gets proactive messages on Telegram only. If the agent service does not answer, that user's message is skipped for the night and no `notices` row is written. The admin "Chạy ngay" button (`POST /api/admin/cron/daily`) runs the same loop for the demo.

### Confirm a proposed action (planned, §2.11.4, C3)

The model may propose a write (set a budget, copy budgets, delete a transaction). It never makes one: the agent service only inserts a `pendingActions` row, and Express performs the write after the user confirms.

```mermaid
sequenceDiagram
    participant U as Chat or web drawer
    participant A as Express
    participant G as Agent service
    participant D as MongoDB
    U->>A: "đặt ngân sách ăn uống 3 triệu"
    A->>G: POST /v1/turn {trigger: chat, ...}
    G->>G: find_skills → de_xuat_thao_tac, decide → propose_action {kind: set_budget, args}
    G->>D: insert pendingActions (pending, this user)
    G-->>A: {text, card: {actionId, summary}}
    A->>U: confirm card [Xác nhận] [Huỷ]
    U->>A: tap Xác nhận (a button press, or POST /api/assistant/actions/:id/confirm)
    A->>D: claim the row atomically: this user, pending, not expired → confirmed
    A->>D: run the same service as the web (createBudget, copyBudgets or deleteTransaction)
    A->>G: POST /v1/turn {trigger: confirm, actionId}
    G->>D: load_context reads the action, act reads the new state (get_budgets)
    G-->>A: the confirm template
    A->>U: "✅ Đã đặt ngân sách …"
```

A declined or expired action goes straight to `generate_answer` with its template; nothing is written.

### Sign-up with an email code (planned, §2.12.2)

Not built yet. Today `POST /api/auth/register` creates the user at once and logs them in.

```mermaid
sequenceDiagram
    participant U as Browser (/register → /verify-email)
    participant A as API
    participant D as MongoDB
    participant G as Gmail SMTP
    U->>A: POST /api/auth/register (body as today)
    A->>D: upsert emailCodes {purpose: signup, email, codeHash (SHA-256), signup: {name, language, passwordHash (bcrypt)}}
    A->>G: nodemailer, port 465: "Mã xác nhận Sổ chi tiêu: 123456" (awaited)
    A-->>U: 202 {email: "a***@gmail.com", resendAfter: 60}, no cookie (Gmail refused → row deleted, 503 EMAIL_SEND_FAILED)
    U->>A: POST /api/auth/register/verify {email, code}
    A->>D: atomic $inc attempts (live row, attempts < 5), then constant-time hash compare
    A->>D: findOneAndDelete the row, create the user, seed wallet and categories
    A-->>U: 201 {accessToken, user} + rt cookie (as today's register)
```

What changes against today:

- **No unverified user ever exists.** The account is created only by the right code, so login, refresh, sessions, `requireAuth` and the bots don't change (§2.12, option B).
- **Forgot password** uses the same codes: `POST /api/auth/password/forgot` always answers 202, writes a code row for every address and mails only an active user, inside `waitUntil()` (so a known and an unknown address answer equally fast and a wrong code on reset reads the same for both); `POST /api/auth/password/reset` sets the new hash, revokes every session of that user and unlinks every chat (§2.12.3).
- **Limits** (§2.12.1): 10 minutes per code, 5 tries, a resend after 60 s and at most 5 sends per address per hour, and 10 code emails per IP per 15 minutes (`mailRateLimit`), which protects the Gmail account from being stopped.
- **Without the Gmail settings** (§2.12.4): development writes the code to the server log; production registers as today (201) and `forgot` answers 503 `FEATURE_NOT_CONFIGURED`.

## 1.4 Tech stack

Versions are pinned exactly in the `package.json` files (root, `client/`, `server/`); this table follows them.

### Frontend (`client/`)

| Concern | Choice | Version | Why |
|---|---|---|---|
| Language | **TypeScript** (`strict: true`) | 6.0.3 | Typed components, store and API responses; `tsc --noEmit` runs on every build |
| UI library | React (+ `@types/react`, `@types/react-dom`) | 19.3.1 (types 19.3.0) | Required by the slides |
| Build tool | Vite | 8.3.8 | Required; fast dev server with `/api` proxy |
| Routing | React Router | 8.5.2 | Required |
| Global state + data fetching | Redux Toolkit (RTK Query) + react-redux | 2.15.0 / 9.3.1 | Required (Redux Toolkit); RTK Query gives caching and refetch-on-change for free |
| Auth state | React Context (`AuthContext`) | — | Required ("Context cho đăng nhập") |
| Components & theming | MUI (Material UI) + icons | 9.5.0 | Responsive grid and drawer, built-in light/dark palettes |
| Icons | lucide-react | 1.66.0 | Line icons, imported one file each (`components/icons.ts`) |
| Font | @fontsource/be-vietnam-pro | 5.3.0 | Self-hosted Be Vietnam Pro (Vietnamese glyphs), no font CDN |
| i18n | i18next + react-i18next + browser language detector | 27.2.2 / 18.0.3 / 8.3.1 | vi/en UI strings, plus number and date formatting |
| Charts | Recharts | 3.11.0 | Bar chart (this month vs last month, weekly columns); the category breakdown is a ranked list |

### Backend (`server/`)

| Concern | Choice | Version | Why |
|---|---|---|---|
| Runtime | Node.js | 22 LTS | Vercel default family; built-in `fetch`, `FormData`, `Blob` |
| Web framework | Express | 5.3.0 | Required; zero-config on Vercel; async errors reach the error middleware |
| ODM | Mongoose | 9.12.2 | Required |
| JWT | jsonwebtoken | 9.0.3 | Access tokens (HS256) |
| Password hashing | bcryptjs | 3.0.3 | Pure JS, so there is no native build step on Vercel |
| Validation | zod | 4.6.7 | One schema per request body or query |
| Cookies | cookie-parser | 1.4.7 | Reads the refresh-token cookie |
| Security headers | helmet | 8.3.0 | Sensible defaults |
| Rate limiting | express-rate-limit | 8.7.5 | Login and register brute-force guard (per instance, see backend doc) |
| Vercel helpers | @vercel/functions | 3.11.3 | `waitUntil` (finish bot work after replying 200), `attachDatabasePool` |
| Telegram / Zalo | plain `fetch` (no SDK) | — | Both are small HTTP APIs (Telegram: `sendMessage`, `getFile`, `editMessageText`, `answerCallbackQuery`; Zalo: `sendMessage`); about 50 to 70 lines each, so nothing extra to explain at the defense |
| WhatsApp (§2.10) | Meta's WhatsApp Cloud API, called directly | Graph API `v26.0`, pinned in `bot/whatsapp.js` | One more adapter behind the same bot core and webhook pattern; no provider such as Twilio, no unofficial library. Calls: `POST /<WHATSAPP_PHONE_NUMBER_ID>/messages` (text and reply buttons), `GET /<image.id>` then the media download |
| Agent client (planned, §2.11) | plain `fetch` (no SDK) | — | `services/agent.js` calls the agent service's four endpoints (§1.9). Express loads no model and no AI SDK |
| Email (§2.12.5; the mailer is built, T35) | nodemailer | 10.6.1, exact | Gmail SMTP on port 465 with an app password; one module, `services/mail.js` |

### Agent service (`agent/`, §2.11)

Built so far (T44 the scaffold, T63 the model layer: `agent/llm.py` is the one user of the `openai` pin below), with these pins in `agent/requirements.txt`. `sentence-transformers` (and the torch it brings) is in `agent/requirements-model.txt`, which only the Dockerfile installs: CI and the tests never download it or a model. The rest of the service comes with the cards that follow.

| Concern | Choice | Version | Why |
|---|---|---|---|
| Runtime | Python | 3.12 | The embedder and the model client are Python; the reference repo (Energy Copilot) is Python |
| HTTP | FastAPI + uvicorn | 0.162.5 / 0.54.0 | Four small JSON endpoints with pydantic validation |
| Agent graph | LangGraph | 1.2.24 | One compiled `StateGraph` with explicit nodes, as in the reference repo's `copilot_graph` |
| Database | pymongo | 4.18.3 | Reads app data with the read-only `sochitieu_agent` user |
| Model client | anthropic (Python) | exact pin in `agent/requirements.txt` | The official SDK for Claude Haiku 5.5 through the Messages API (§2.15): `output_config.format` for guided JSON, a base64 `image` block for receipts, `max_retries` 0. The `openai` client of the earlier design is gone with vLLM |
| Embeddings | sentence-transformers + `BAAI/bge-m3` | 6.3.0 | 1024 dimensions, multilingual (Vietnamese too), normalised for cosine; runs on the GPU in the agent process |

### Data and infra

| Concern | Choice |
|---|---|
| Database | MongoDB Atlas free cluster (512 MB) |
| Hosting (web + API) | Vercel Hobby (free): two projects, production and staging, deployed by `tools/deploy.sh` |
| Receipt service | Document-Intelligence-KIE: Python 3.10, FastAPI, PaddleOCR 3.x, OpenCV, in Docker. Planned (§2.11): Qwen3.5-2B in the agent service once the receipt eval passes, then KIE is retired |
| Public URL for KIE | Cloudflare Tunnel (`cloudflared`; already installed on the dev server) |
| WhatsApp number (planned, §2.10.1) | A Meta app with the WhatsApp use case, a Meta business portfolio, a phone number not already on WhatsApp, an approved display name, a permanent (system user) access token, and a payment method once past the free replies |
| Scheduler (planned, §2.11.2) | Vercel Cron Jobs: one daily entry in `vercel.json`, secured with `CRON_SECRET` |
| Agent host (built, T91, §2.15) | A machine with Docker and an NVIDIA GPU, **for bge-m3 only** (a few GB): one `docker compose` project `sochitieu-agent` with `agent`, `tunnel` and `monitor` (bge-m3 runs on the GPU; the image installs torch the normal way). The chat model is Claude Haiku 5.5 at Anthropic: the key lives in `agent/.env`, the team sets a spend limit in the Anthropic Console ([06-deployment.md §6.13](06-deployment.md#613-agent-service-and-local-model-planned-211)) |
| Mail (planned, §2.12) | A Gmail account with 2-Step Verification and an app password, sending through `smtp.gmail.com:465` (about 500 mails a day, no domain needed) |

## 1.5 Repository layout

```text
Zalo-Tele-intergrated-financial-apps/
├── api/
│   └── index.js            # Vercel Function entry: export default app from server/src/app.js
├── client/                 # React + Vite SPA, TypeScript
│   ├── src/
│   │   ├── app/            # store.ts, hooks.ts (typed useAppDispatch/useAppSelector), api.ts (RTK Query), uiSlice.ts
│   │   ├── auth/           # AuthContext.tsx, session.ts (token + shared refresh), useAuth.ts, usersApi.ts, claimToken.ts, ProtectedRoute.tsx, AdminRoute.tsx
│   │   ├── components/     # AppLayout, QuickAdd, MoneyText, ThemeToggle, LanguageSwitch, ... (.tsx)
│   │   ├── features/       # auth/, dashboard/, transactions/, wallets/, categories/, budgets/, bot/, link/, settings/, admin/, notFound/
│   │   ├── types/          # api.ts: request/response types matching docs/04-backend.md
│   │   ├── i18n/           # index.ts, format.ts, errors.ts; vi/ and en/ with one JSON file per namespace
│   │   ├── theme/          # theme.ts (light/dark palettes), AppThemeProvider.tsx
│   │   └── main.tsx
│   ├── e2e/                # Playwright tests (TypeScript; run from the root playwright.config.ts)
│   ├── tsconfig.json       # strict
│   └── vite.config.ts      # dev server on VITE_PORT (default 5300), proxy /api → localhost:PORT (default 4100); Vitest config
├── server/
│   ├── src/
│   │   ├── app.js          # builds the Express app (no listen)
│   │   ├── local.js        # app.listen(env.PORT) for local dev (default 4100)
│   │   ├── config/         # env.js (validated with zod), db.js (cached Mongoose connection)
│   │   ├── models/         # User, Session, Wallet, Category, Transaction, Budget, ChatLink, LinkCode
│   │   ├── middleware/     # auth.js, requireRole.js, connectDb.js, rateLimit.js, requestId.js, error.js, notFound.js
│   │   ├── routes/         # one router per resource; request bodies are parsed with zod inline (no controllers/)
│   │   ├── services/       # admin, auth, budgets, categories, chatLinks, mail (sendCode, not called yet), receipts (KIE client), sessions, stats, transactions, users, wallets
│   │   ├── bot/            # core.js, parser.js, messages.{vi,en}.js, telegram.js, zalo.js
│   │   ├── utils/          # AppError.js, normalize.js, vnTime.js
│   │   ├── scripts/        # setWebhooks.js: points both bots at a deployed URL
│   │   └── seed/           # default categories, first admin
│   ├── test/               # Vitest + supertest + mongodb-memory-server; fixtures/, helpers/
│   └── vitest.config.js
├── docs/                   # this specification
│   └── testing/            # test-cases.json, bugs.json, runs.json, results.json, bot-e2e.md, test-report.xlsx
├── tools/
│   ├── deploy.sh           # deploy the checkout to staging or production (pinned Vercel CLI)
│   ├── vercel-env-push.sh  # copy server/.env into a Vercel project's env vars (values never printed)
│   ├── set-secret.sh       # paste a secret into server/.env without showing it, then push it; --remove KEY... switches one off
│   ├── wt-env.sh           # per-worktree ports and dev database
│   ├── bot-e2e/            # real-chat bot checker: bot-e2e.mjs, scenarios.json
│   └── test-report/        # build-report.mjs: JSON + test results → Excel
├── .github/workflows/ci.yml # npm ci, typecheck, lint, test, then the agent's pytest, on every PR and on pushes to main and staging
├── .claude/agents/         # orchestrator, coder, reviewer, merger agent definitions
├── playwright.config.ts    # e2e: client/e2e against a test API + Vite
├── eslint.config.js
├── treehouse.toml          # worktree pool settings
├── .worktreeinclude        # git-ignored files copied into each worktree (server/.env)
├── .env.example            # the app's variables, no values; tool-only keys (VERCEL_*, PROD_URL, KIE_PUBLIC_URL, ...) are listed in 06-deployment.md §6.3
├── vercel.json             # npm ci, build client, output client/dist, maxDuration 300; rewrites /api/* → api/index.js, SPA fallback
└── package.json            # npm workspaces: client, server
```

Built (§2.10, card T34): the WhatsApp adapter `server/src/bot/whatsapp.js` beside the Telegram and Zalo ones, and the route `/api/webhooks/whatsapp` in `routes/webhooks.js`. The new variables are `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_NUMBER` (international format, digits only, for `wa.me`) and `ZALO_BOT_URL` (the bot's share link from Zalo Bot Creator). A platform with missing settings is skipped by the webhook-registration script and hidden in the link card.

Planned (§2.11), in Express: `server/src/bot/ask.js` (`classify`), `services/agent.js` (the agent client), `routes/assistant.js` (the drawer's endpoints), the cron route `GET /api/cron/daily` and the admin `POST /api/admin/cron/daily`, a `crons` entry in `vercel.json`, and the drawer in `client/src/features/assistant/`. The question engine (skills, router, typed query, templates) is not in Express: it lives in the agent service. New Vercel variables: `AGENT_URL`, `AGENT_SECRET`, `RECEIPT_READER`, `ASSISTANT_ENABLED`, `ASSISTANT_CHANNELS` and `CRON_SECRET`, all optional: a missing one turns its feature off (§2.11.6); a missing `ASSISTANT_ENABLED` keeps the model off, a missing `ASSISTANT_CHANNELS` lists all four channels. `AGENT_URL` comes from `AGENT_PUBLIC_URL`, as `KIE_URL` comes from `KIE_PUBLIC_URL`.

A top-level `agent/` folder (Python, runs on the GPU host, not on Vercel; `.vercelignore` keeps it out of Vercel uploads). **Built (T44, the scaffold):** `app.py` (FastAPI: `/health`, the bearer check, Express's error shape, the log line), `config.py` (settings; the service refuses to start without `AGENT_SECRET`, which must be at least 32 characters, or `MONGODB_URI_AGENT`), `embedder.py` (the `Embedder` interface, a fake for tests, and the bge-m3 loader that imports sentence-transformers lazily at the `models.lock` revision), `setup.py` (`python -m agent.setup`: collections, indexes and the `usersForAgent` view), `role.json` (the one definition of the `sochitieu_agent` role), `models.lock`, `requirements*.txt`, `Dockerfile`, `docker-compose.yml` (`agent` and `tunnel`), `.env.example` and `tests/` (pytest, run by `npm run test:agent` and by CI). **Built (T63, the model layer):** `llm.py` (the client of vLLM's OpenAI-compatible API: guided JSON in non-thinking mode, the answer validated again with pydantic, one `ModelFailed` for every way a call can fail, and the health check), `model_nodes.py` (the model gate, the two schemas and what is checked about an answer), `model_input.py` (the one serializer of what the model is shown), `followup.py` (what a follow-up may carry from the previous turn), `prompts/` (one system prompt per node and language: `decide` and `rewrite_question`, vi and en) and the `vllm` service in `docker-compose.yml`. **Planned (§2.11), later cards:** the other graphs and `eval/` (skill, receipt and categorizer evals). File names of the planned parts are left to the builder.

Built (T35, not called yet): `services/mail.js`, the two optional variables `GMAIL_USER` and `GMAIL_APP_PASSWORD` (both needed for mail, §2.12.4), and `tools/set-secret.sh --remove`. Planned (§2.12): the `emailCodes` model, the auth routes `register/verify`, `register/resend`, `password/forgot` and `password/reset`, and the `/verify-email` and `/forgot-password` screens.

Built (T88–T90, §2.14): in `agent/`: `llm.py` gets a second class for Haiku next to `ChatModel`, `graph.py` the node `detect_language`, `model_nodes.py` the model order, `prompts/` loses every `.vi` and `.en` file (one English `<node>.txt` each) and gains `detect_language.txt` and `tro_chuyen.txt`, `skills/tro_chuyen.yaml` is the new skill, `config.py` reads `ANTHROPIC_API_KEY`, `HAIKU_MODEL` and `HAIKU_MONTHLY_USD`, `setup.py` and `role.json` add `modelUsage`, and `requirements.txt` gains the `anthropic` pin. In Express: `bot/ask.js` (rule 7b), `bot/core.js` (the `/model` command), `services/agent.js` (`assistantModel` on the three agent calls and the model state), `routes/assistant.js` (`GET /api/assistant/models`), `routes/users.js` and `services/users.js` (`assistantModel` in `PATCH /users/me`), `routes/admin.js` and `services/admin.js` (`haikuEnabled`, the Haiku line of `/admin/health`) and the models `User`, `AppSetting`, `AgentTurn`, `PendingAction`, `TurnTrace` and a new `ModelUsage` (read only). In the client: `features/assistant/` (the picker in the chat bar, the consent dialog, the badges), `features/settings/AssistantForm.tsx` (the extra sentence), `features/admin/` (the switch and the health line) and `components/QuickAdd.tsx` (the chip for a text with no number). `tools/set-agent-secret.sh` (built with the spec) pastes the key. **No new Vercel variable:** the key and the limit live only in `agent/.env` on the GPU host.

File layout inside these folders is left to the builder. **Where the new secrets live:** like the bot tokens, only in `server/.env` (git-ignored) and in the environment variables of the two Vercel projects, put there by `tools/set-secret.sh` ([06-deployment.md §6.13](06-deployment.md#613-agent-service-and-local-model-planned-211)). **The Gmail pair is the exception:** `GMAIL_USER` and `GMAIL_APP_PASSWORD` live only in the Vercel dashboard of the two projects and never in `server/.env`, because every worktree gets a copy of that file and would send real mail (decision D8, [06-deployment.md §6.14](06-deployment.md#614-gmail-smtp-for-email-codes-212)). They are read only by the server; none of them reaches the client bundle, and none is logged. The agent service's own secrets (`AGENT_SECRET` again, `MONGODB_URI_AGENT`) live only in `agent/.env` on the GPU host.

## 1.6 Key decisions

| Decision | Chosen | Rejected | Reason |
|---|---|---|---|
| Hosting shape | One Vercel project per environment (SPA + `/api` function); production and staging are two such projects, deployed by `tools/deploy.sh` | Separate client and API projects | Same origin, so the refresh cookie works with `SameSite=Strict`, no CORS, one deploy per environment |
| Bot updates | Webhooks + `waitUntil` | Long polling | Polling needs an always-on process, which Vercel does not have. Webhooks reply 200 at once and finish the work (KIE ~20 s) inside the 300 s function limit |
| Text understanding | Rule-based parser only | LLM fallback | Your decision: deterministic, free, and fully explainable at the defense |
| Receipt understanding | External KIE service | Running OCR inside the API | PaddleOCR is too heavy for a Vercel Function (250 MB bundle limit, ~20 s CPU per image) |
| Bot SDKs | Plain `fetch` | grammY / Zalo SDKs | A few methods each (four for Telegram, one for Zalo); fewer dependencies to justify |
| Drafts | `transactions.status = 'draft'` | Separate drafts collection | One model and one list UI; confirming a draft is just a status change |
| Money | Integer VND | Float | No rounding errors (same idea as ezBookkeeping's int64 amounts) |
| Deleting | Soft delete (`deletedAt`) | Hard delete | Statistics stay consistent and deletes can be undone (ezBookkeeping uses the same pattern) |
| WhatsApp (§2.10) | Meta's WhatsApp Cloud API directly: one more adapter behind the bot core and the webhook pattern, on Vercel | A provider such as Twilio; unofficial WhatsApp libraries | §2.10 decides this without giving reasons. Ours: webhooks fit the existing `waitUntil` design on Vercel (see "Bot updates"), so the adapter is built the same way as the Telegram and Zalo ones |
| Linking from the chat (§2.10.3) | Claim link + **Confirm** on the website, with a warning, and a "Not you? [Unlink]" notice afterwards | Auto-link: the chat is linked to whoever opens the link | A claim link links the chat that asked for it to whoever opens it, so it can be used for phishing: an attacker messages the bot from their own unlinked chat and sends the claim link to a victim; if the victim confirms, the attacker's chat is linked to the victim's account and can read `/today` and `/month` and create and confirm transactions there. The display name on the confirm screen comes from the chat app and can be faked, so it is not proof. It can't take over the web login. Mitigations: the warning on the confirm screen ("Only confirm if you just messaged the bot yourself…"), the 10-minute single-use token, and the Bot inbox notice "New chat linked from a chat link: … Not you? [Unlink]" until dismissed (`chatLinks.viaClaim`, `claimNoticeDismissedAt`). Linking from the website has no such risk, because the code starts in the logged-in account |
| Claim link storage (§2.10.5) | The existing `linkCodes` collection: a row has exactly one of `userId` (website code) or `chat` (claim link) | A new collection | Keeps the TTL index and hash-only storage; each lookup only matches its own kind, so neither works in the other's place |
| Questions (planned, §2.11) | Skills first (pipeline skills with templates, no LLM); the local model only to pick among close skills, fill tool arguments as guided JSON, or phrase an agent-mode answer, always through our own read-only tools | An LLM parsing typed amounts; an LLM writing the numbers | Every number shown comes from our code and MongoDB (the guard rejects any other digit), and typed capture stays rule-based, so the "Text understanding" row above stays true for typed text. That row's wording, and §1.7's "AI/receipts" row, change in the first Stage AI PR (§2.11.6–2.11.7) |
| Model (planned, §2.11) | ⚑ Qwen3.5-2B on our own GPU with vLLM, one model for questions, receipts and categories | Claude through the Anthropic API (the earlier §2.11 design); a larger local model | Data never leaves our machines, so no AI opt-in, admin grant or spend caps are needed; no per-question cost *(§2.14: this holds for users on Qwen; Haiku 5.5 is a separate, per-user opt-in with its own cap)*. The 2B model fits beside the services already on the GPU (about 12 GB with KV cache). Its weaker reasoning is why skills, templates, guided JSON and the output guard do the work, and the model fills gaps. Non-thinking mode only: the model card warns the 2B model loops in thinking mode |
| Second model (built, T88–T90, §2.14) | Claude Haiku 5.5 (`claude-haiku-5-5`) called by the agent service, per user: `qwen` (default), `auto` (Qwen first, Haiku when Qwen fails) or `haiku`; also reads receipts for those users; off unless the key, the admin switch and the monthly limit all allow it | Replacing Qwen; calling Haiku from Express or from the browser; one global switch for every user | Qwen stays the free default and the only model for users who do not opt in, so §2.11's privacy rule keeps holding for them. Haiku is a plan B for what a 2B model gets wrong or cannot do (vLLM down, bad JSON, a photo that gives `NO_TOTAL`) and is the owner's choice per user. The agent is the one place that holds the key and the spend counter, so Express never has a secret that costs money and a stolen Vercel project cannot spend it. The price is the first third-party call of the system: the user is asked once before the first switch, the cap is $5 a month by default, and an admin can turn it off at once |
| Reply language (built, T88–T90, §2.14) | One English prompt per model node; the model names the language of each question (`detect_language`) and the reply follows it | Two prompts per node picked by the app setting (today); translating the question first | Half the prompts to keep and version, and an English question from a Vietnamese app is answered in English. The question is sent as typed, so nothing is lost in a translation; the fallback is the app language, as today |
| Small talk (built, T88–T90, §2.14) | A skill `tro_chuyen` for greetings, thanks, questions about the assistant and spending advice from the user's figures; `classify` rule 7b | Answering every topic; an LLM deciding capture against question | Money and greetings only, so the model cannot be used as a free chatbot at the owner's cost. Advice is built on `[[factId]]` figures like every answer, with one change in the guard (verdict words allowed) |
| Agent backend (planned, §2.11) | ⚑ Python: FastAPI + LangGraph on the GPU host, called by Express through the tunnel | LangGraph.js inside the Express function, calling vLLM through the tunnel | The embedder and the model are Python and GPU-bound anyway, and the reference repo's graph, skill search and evals are Python and can be copied. Cost: a second service to run and a second language. The alternative stays possible: the graph and the tool contracts are the same in both |
| Vector search (planned, §2.11) | ⚑ In memory in the agent service: vectors stored in MongoDB documents, hybrid ranking (lexical + cosine, RRF k = 60) | Atlas Vector Search | A few dozen skills and a few hundred categories and memory rows per user fit in memory; the same ranking as the reference repo's `find_skills`; no search index to manage. Atlas Vector Search is the upgrade path if the counts grow |
| Writes (planned, §2.11) | ⚑ Only Express writes app data; the agent service returns proposals | Giving the agent service write access to `transactions` and `budgets` | One place for validation, confirm rules and audit. A model mistake can at worst create a `pendingActions` row the user declines |
| Scheduled messages (planned, §2.11.2) | One daily Vercel cron + a `notices` row inserted before each send | An always-on worker; one schedule per user | Vercel has no always-on process, and Hobby crons run once a day. The unique `notices` index makes a double fire send nothing twice |
| Mail (planned, §2.12) | Gmail SMTP with `nodemailer` and an app password | Resend's free plan | Free, about 500 a day, no domain needed. Resend sends to other people only from a domain verified with DNS records, and the app lives on `*.vercel.app` |
| Sign-up check (planned, §2.12) | A 6-digit code; no account until it is entered (pending sign-up in `emailCodes`) | A link; an unverified user plus checks in every route and bot | Mail scanners "click" links and use them up. With no unverified user, login, refresh, sessions and the bots don't change, and nobody can squat another person's address |

## 1.7 What we take from ezBookkeeping

We take ideas only. ezBookkeeping is Go/Vue/SQL; we rebuild in MERN.

| Area | Take | Adapt | Skip |
|---|---|---|---|
| Data model | Wallet (account) / category / transaction split; integer amounts; soft delete | Categories get per-language default names and **keywords** for the bot parser | Tags, templates, transfers, multi-currency, sub-accounts |
| Auth | Sessions stored in the DB (from its `token_record`), so logout and "log out other devices" are real | Implemented as JWT access token + rotating refresh token | Its custom encrypted token format, 2FA, OAuth |
| AI/receipts | The *idea* of "message or photo → draft → user confirms" | Text: rule-based parser. Photo: KIE service | LLM prompts (no AI fallback in this project) |
| Statistics | Monthly totals and by-category breakdown | Done with MongoDB aggregation | Insights explorer |

Built (T88–T90, §2.14): a second model, Claude Haiku 5.5, is optional and per user, and also reads receipts for a user who chose it. Planned (§2.11): the "AI/receipts" row changes when Stage AI ships. Typed capture stays rule-based. A local model (Qwen3.5-2B on our own GPU) answers questions through our own read-only functions, suggests a category when the rules fall back to Khác/Other, and reads receipt photos once it passes the receipt eval (replacing KIE). The user confirms every draft.

## 1.8 Chat platform limits (planned, §2.10)

The limits that shape the planned design are listed once, in [§2.10.1](02-features.md#2101-platform-facts-this-design-rests-on) and [06-deployment.md §6.1](06-deployment.md#61-free-tier-facts-checked-2026-11-20): Zalo's free Basic plan (50 users per bot, 3,000 messages a month, which applies today too) and WhatsApp's free replies (1,000 a month per business number) and 24-hour reply window. Two consequences: the bot never writes first, since every reply answers a message that came in by webhook (the claim success message goes out within the claim link's 10 minutes, which start with the user's own message); and a claim link costs no extra message, because it goes in the same reply as the "please link" text (§2.10.3 step 3).

**With §2.11 (planned), the bot writes first on Telegram only.** The daily cron sends opt-in messages directly on Telegram. On Zalo a proactive message rides on the user's next reply, and on WhatsApp it goes out only within 24 h of the user's last message, so the limits above still hold there. Every Zalo and WhatsApp send is counted in `channelUsage` (Zalo built in T49: the adapter counts each message Zalo accepts, once, and the bot core asks `maySend` before each reply): on Zalo proactive sends stop at 2,000 messages a month, agent answers turn off at 2,400, and from 2,850 only capture replies and linking replies go out (commands and help stop, so a user can still link, D20); on WhatsApp agent answers turn off at 800 and all replies stop at 950 (§2.11.2, §2.11.6). These limits count messages, not model cost: the local model costs nothing per answer.

## 1.9 Agent service and local model (planned, §2.11)

> **T91 ([§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** the "local model" of this section is now Claude Haiku 5.5 through Anthropic's API; vLLM and the second-model order are gone (the agent keeps its GPU reservation, for bge-m3). The graph, the skills, the tools, the guard and the trust boundaries stand; the privacy line changes (the minimized input goes to Anthropic).

Not built yet. This section is the architecture of [§2.11](02-features.md#211-assistant-and-agent-features) (its [§2.11.4 "Local model layer (Qwen3.5-2B on vLLM)"](02-features.md#2114-local-model-layer-qwen35-2b-on-vllm)). The graph, skills and tools follow the Energy Copilot in `github.com/dangnguyenducanh/environmental-text2sql-`. Choices marked ⚑ are recommendations the owner may change.

### Components and what each arrow carries

```mermaid
flowchart LR
    subgraph Vercel["Vercel: Express API"]
        API["Express<br/>classify, capture, commands, writes, cron entry"]
        AC["services/agent.js<br/>(agent client)"]
    end

    subgraph GPU["GPU host: docker compose project sochitieu-agent"]
        TUN["tunnel<br/>cloudflared quick tunnel"]
        AG["agent<br/>FastAPI + LangGraph, 127.0.0.1:8310"]
        EMB["bge-m3 embedder<br/>(in the agent process)"]
        VL["vllm<br/>Qwen3.5-2B as qwen3.5-2b, 127.0.0.1:8300"]
    end

    DB[(MongoDB Atlas)]
    ANT["Anthropic Messages API<br/>api.anthropic.com (built, T88–T90, §2.14)"]

    API --> AC
    AC -->|"HTTPS, Bearer AGENT_SECRET: /v1/turn, /v1/receipt, /v1/categorize"| TUN
    TUN -->|"http://127.0.0.1:8310"| AG
    AG -->|"encode text (skills, questions, notes)"| EMB
    AG -->|"OpenAI-compatible /v1/chat/completions: guided JSON, wording, receipt image"| VL
    AG -->|"sochitieu_agent: find on app data, read/write agent* and pendingActions"| DB
    API -->|"Mongoose: every write to app data"| DB
    AG -.->|"HTTPS: Haiku 5.5, only for a user on Auto or Haiku 5.5"| ANT
```

- **Only the agent service is on the tunnel.** vLLM listens on the host's loopback only and has no route from outside the GPU host.
- **Express never talks to vLLM**, and the agent service never talks to the chat platforms. Express downloads photos and sends every reply.
- **Built (T88–T90, §2.14): the agent service is the only caller of Anthropic.** The key is in `agent/.env` on the GPU host, the call goes out from the `agent` container over HTTPS, and Express, the browser and the tunnel never see it. vLLM stays on the host's loopback, and the service still refuses to start with a `VLLM_BASE_URL` that is not on this machine.

### Endpoints

All `POST` with JSON and `Authorization: Bearer ${AGENT_SECRET}`, except `/health`. Time budgets: 25 s in chat, 40 s on the web, 60 s for receipts, 3 s for a category.

| Endpoint | Request | Response |
|---|---|---|
| `/v1/turn` | `{trigger: chat\|confirm\|schedule\|event, userId, channel, threadKey, requestId, text?, actionId?, skill?, language, today}` *(T91: `assistantModel` is accepted and ignored, so a staging build of T89 still works; the production Express sends none)* | `{route: rules\|agent, text, facts[], sources[], action?, followups[], card?, steps[], timingsMs}` |
| `/v1/receipt` (built, T71) | `{userId, image (base64 of the bytes Express holds, up to 10 MiB), mime (image/jpeg\|image/png), platform, fileRef, allowLlm, requestId?}`; `allowLlm` is required, and `false` is a 503 with no model call; T91: `assistantModel` is accepted and ignored | **200** `{total (integer VND), merchant, date (dd/mm/yyyy, or ""), items[{name, quantity, unitPrice, amount}], currency (VND), confidence (0 to 1), reconciliation {isConsistent}, model, ms}`, or **200** `{error: NO_TOTAL\|UNREADABLE}` |
| `/v1/categorize` | `{userId, note, merchant?, items?, requestId?}` *(T91: `assistantModel` is accepted and ignored)* | `{categoryId, score, method: embedding\|llm, alternatives[2]}` |
| `GET /health` | none (no auth, no data) | `{embedder: ok, model, haiku: ok\|not_configured}` *(T91, §2.15: `vllm`, `gpuFreeMb` and `haiku: off` are gone; `haiku` says whether there is a key and makes no call to Anthropic)* |

`today` is the local date in Asia/Ho_Chi_Minh. *(Built, T83, §2.13.1)* Express sends a `requestId` on every agent call: the optional field of `/v1/receipt` and `/v1/categorize` is a uuid it makes, and the agent stores it on the request's trace. Beyond 8 requests in vLLM (`--max-num-seqs 8`) the agent service queues at most 16; the next one gets 503 `AGENT_BUSY`. *(Built, T88–T90, §2.14: the agent's request schemas refuse unknown fields, so `assistantModel` is accepted only by an agent built with it: deploy the agent before Express.)*

### The graph

One compiled LangGraph `StateGraph`, after the reference repo's `copilot_graph`. The trigger picks the path after `load_context`.

```mermaid
flowchart LR
    IN[ingress] --> LC[load_context]
    LC -->|chat| DL["detect_language (built, T88–T90, §2.14)"] --> RQ[rewrite_question] --> RM[recall_memory] --> FS[find_skills] --> DE[decide]
    LC -->|"schedule or event"| DE
    LC -->|confirm| ACT[act]
    LC -->|"declined or expired"| GA[generate_answer]
    DE <-->|"at most 4 rounds"| ACT
    DE --> GA
    ACT --> GA
    GA --> GO[guard_output] --> SF[suggest_followups] --> ST[save_turn]
```

| Node | LLM? | What it does |
|---|---|---|
| `ingress` | no | Input guard: length ≤ 500, strips control characters, checks the daily cap and the user's own switch (the runtime switch is Express's: it arrives as `allowLlm`) |
| `load_context` | no | User, language, categories, wallets; the last 6 turns of this thread (`agentTurns`, short-term memory); a pending action when the message confirms or declines one |
| `detect_language` *(built, T88–T90, §2.14)* | yes, when the model gate is open | Chat turns only: one small guided-JSON call `{lang: vi\|en}` (`max_tokens` 16; temperature 0 on Qwen) on the message as typed, through the user's model order. `lang` is used by every later node; the fallback is the app language (`language` of the request) when the gate is closed, the call fails, the answer is neither `vi` nor `en` or the message is too short to tell |
| `rewrite_question` | rules first, LLM only for a follow-up | Links words to the user's categories and wallets (accent-folded lexicon), resolves dates with `period.py` (same rules as §2.11.3: "hôm qua", "tuần trước" Mon–Sun, "tháng 10", "20/11"), and turns a follow-up ("còn tháng trước?") into a standalone question |
| `recall_memory` | no | Embeds the standalone question once; reads the user's long-term memory rows (`agentMemory`) by cosine ≥ 0.6 |
| `find_skills` | no | Hybrid search (lexical triggers + vector, RRF) over enabled skills; returns the top 3 with scores; `retrieval: direct` (one clear winner: score gap ≥ 0.15 or an exact trigger), `choose`, or `none` |
| `decide` | only for `choose` and for agent-mode skills | Picks the skill among the top 3 and fills the tool arguments as **guided JSON** (vLLM structured outputs; enums = the user's category and wallet ids, the skill's allowed periods). A pipeline skill needs no LLM |
| `act` | no (the LLM only inside `read_receipt`) | Runs the tool calls: preset arguments over LLM arguments → pydantic validation → handler with a timeout; at most `max_steps` (4) rounds of decide ⇄ act. A write tool only creates a `pendingActions` proposal |
| `generate_answer` | template, or LLM wording | Templates for cards, no data, failures and every pipeline skill; the LLM only phrases agent-mode answers, writing `[[factId]]` placeholders that our code fills |
| `guard_output` | no | Every digit, number word and verdict word must come from the facts; no ids, JSON, URLs or emails; no claim of a change that did not happen. A failure → the template answer |
| `suggest_followups` | no | The skill's `followups` (2–3 chips) |
| `save_turn` | no | One `agentTurns` row with the steps, timings and tool calls |

**Two small graphs** in the same service, with no chat state:

- `receipt_graph` (built, T71): `ingress → read_receipt (VLM, four guided-JSON asks) → check_total → reconcile → save_turn`. `ingress` counts today's `receiptReads` (30 a user a Vietnam day, else 429 `RATE_LIMITED`); `check_total` applies §2.6's "payable total only" rules in code (§1.3); `reconcile` cleans the items and says whether they add up to the total (within 1.000 ₫); `save_turn` writes the one `receiptReads` row, never the image. It runs behind the same queue as the turns; a model that gives no answer (down, too slow, an error status) is 503 `AGENT_UNAVAILABLE` and no row, a reply that is not the asked JSON is `UNREADABLE`.
- `categorize_graph`: `embed_note → nearest_category → (tie) llm_choose → save_turn`. A tie is a top-2 gap within 0.05; `llm_choose` picks from the user's own category ids only.

**Built (T63): the two nodes that may use the model.**
- **`rewrite_question`** asks the model only for a follow-up: the text starts with *còn*, *thế còn*, *vậy còn*, *and*, *also*, *what about* or *how about*, the thread's last answer can be followed, and the gate is open. "The thread's last answer" is the newest answered `agentTurns` row of this user, channel and thread, at most 10 minutes old, whose skill is enabled and takes no text of the user's (a search is never followed up) and whose categories and wallets still exist and are not deleted (read again, so a deleted one means nothing is carried and the model is not called). The model gets that turn's question, skill, category and wallet names and period, and writes one question that stands alone as guided JSON `{question}`; our rules then read that question like any other (period, linked rows, skill). A question with a number the user never wrote is refused, and a rewrite is never the text of a search.
- **`decide`** asks the model only for a `choose`: guided JSON `{skill, categoryIds, walletIds, period}` whose enums are the top 3 skills, this user's own category and wallet ids (60 of each at most) and `unspecified`, `today`, `yesterday`, `this_week`, `last_week`, `this_month`, `last_month`. What the words named always wins: the model's period is used only when the question named none, and its ids are added to the rows the words linked. A pick outside the enums fails the pydantic check and counts as no answer. With the gate closed, or any failure, the turn asks back with numbered options as before.
- **The row** (`agentTurns`) says what happened: `route: agent`, `model` and the token counts when the model's words were used or at least ran; `retrieval` stays what `find_skills` said.

**Prompts:** one system prompt per node in `agent/prompts/` (vi and en; *built, T88–T90, §2.14: one English prompt per node, the reply language given in the input as `replyLanguage`*), non-thinking mode. Temperature 0.2 for `decide` and `llm_choose`; 0.7 with top_p 0.8 for the wording (the model card's settings); 0 for `read_receipt`; `max_tokens` 512 (3000, 3000, 2000 and 1500 for the four receipt asks, built, T71: `read_receipt.txt`, `read_receipt_lines.txt`, `read_receipt_transcript.txt` and `read_receipt_numbers.txt`, one file each for both languages because the request carries none, with the instructions as text next to the image: the 2B model garbles a photo read whose instructions are in the system role).

### Skills

Skill registry: the `agentSkills` collection, seeded from `agent/skills/*.yaml` and synced when the service starts. System skills have `userId: null`. A **pipeline** skill runs fixed tools and a template, with no LLM. An **agent** skill lets `decide` choose tools.

| Skill | Mode | Triggers | Tools (in order) | Example |
|---|---|---|---|---|
| `thu_chi_ky` | pipeline | chat | `get_period_summary` | "hôm nay tiêu bao nhiêu?" |
| `tong_ket_tuan` | pipeline | chat, schedule (Sun) | `get_period_summary`, `get_category_totals`, `get_budget_pace` | "tổng kết tuần trước", `/tuan` |
| `tong_ket_thang` | pipeline | chat, schedule (day 1) | `get_period_summary`, `get_category_totals`, `get_budgets`, `suggest_budgets` | "tổng kết tháng 10", `/thang` |
| `chi_theo_danh_muc` | pipeline | chat | `get_category_totals` | "tháng này ăn uống hết bao nhiêu?" |
| `so_sanh_ky` | pipeline | chat | `compare_periods` | "tháng này so với tháng trước?" |
| `top_khoan_chi` | pipeline | chat | `list_transactions` | "5 khoản chi lớn nhất tuần trước" |
| `so_du_vi` | pipeline | chat | `get_wallet_balances` | "momo còn bao nhiêu?" |
| `ngan_sach_con_lai` | pipeline | chat | `get_budgets`, `get_budget_pace` | "ngân sách ăn uống còn bao nhiêu" |
| `du_bao_cuoi_thang` | pipeline | chat (free text and the web drawer) | `get_budget_pace` | "cuối tháng tiêu hết bao nhiêu nếu cứ thế này"; the chat command `/dubao` stays Express's own reply (D13), and both are tested on `shared/fixtures/pace.json` |
| `giai_thich_tang_chi` | pipeline | chat | `compare_periods`, `find_unusual`, `pick_tip` | "sao tháng này tiêu nhiều vậy?", `/visao` |
| `tim_giao_dich` | pipeline | chat | `search_transactions` | "tìm phở", "đã mua gì ở Circle K tháng này" |
| `hoi_tu_do` | agent | chat | any read tool + `query_transactions`, ≤ 4 steps | a question no pipeline skill fits |
| `de_xuat_thao_tac` | agent | chat | read tools + `propose_action` | "đặt ngân sách ăn uống 3 triệu" |
| `ban_tin_toi` | pipeline | schedule (20:00) | `get_period_summary`, `list_drafts`, `get_budget_pace`, `get_streak` | B1 digest |
| `tro_chuyen` *(built, T88–T90, §2.14)* | agent (searchable) | chat | `get_period_summary`, `get_category_totals`, `get_budgets`, `get_budget_pace`, ≤ 2 steps | "xin chào", "cảm ơn", "bạn làm được gì?", "làm sao để tiết kiệm?"; anything else gets one line that it only helps with the user's money |

### Tools

Tool registry: the `agentTools` collection, from the handlers in `agent/tools/`. Every tool is read-only unless marked. Every query a tool runs starts with `{userId}` from the request context.

| Tool | Side effect | Arguments (LLM-visible) | Reads collections |
|---|---|---|---|
| `get_period_summary` | read | `start`, `end` (local days) | `transactions` (confirmed, not deleted) |
| `get_category_totals` | read | `start`, `end`, `type`, `categoryIds?`, `top?` | `transactions`, `categories` |
| `compare_periods` | read | `start`, `end`, `categoryIds?` (previous period = the same days one unit back, §2.11.3). The skill that needs them also fills `type` and `top`, the 3 categories that changed most; the model never sees those | `transactions`, `categories` |
| `list_transactions` | read | `start`, `end`, `type?`, `categoryIds?`, `walletIds?`, `order`, `limit ≤ 20` | `transactions`, `categories`, `wallets` |
| `search_transactions` | read | `text`, `start`, `end`, `limit ≤ 20` (accent-folded on `note`, `receipt.merchant`) | `transactions` |
| `query_transactions` | read | the typed query (IR) of §2.11.3: `measure`, `filters`, `groupBy`, `period`, `order`, `limit`; compiled by our code to a MongoDB aggregation (never raw MongoDB from the model) | `transactions`, `categories`, `wallets` |
| `get_wallet_balances` | read | `walletIds?` | `wallets`, `transactions` |
| `get_budgets` | read | `month`, `categoryIds?` | `budgets`, `transactions`, `categories` |
| `get_budget_pace` | read | `month`, `categoryIds?` | `budgets`, `transactions` |
| `suggest_budgets` | read | `month` (median of the last 3 months, rounded up to 50.000 ₫) | `transactions`, `budgets` |
| `find_unusual` | read | `start`, `end`, `categoryIds?` (> 3× the category's median over the 90 days before the period, at least 5 rows) | `transactions` |
| `pick_tip` | read | none for the model: the skill fills the period and the categories the question names (numbered rules R2, R3, R5) | `transactions`, `budgets` |
| `list_drafts` | read | none | `transactions` (status draft) |
| `get_streak` | read | none | `transactions` |
| `propose_action` | **write-proposal** | `kind` ∈ set_budget, copy_budgets, delete_transaction; `args` | writes `pendingActions` only |
| `read_receipt` (built, T71) | read | (the image comes from the request, not the LLM) | none (vLLM) |
| `suggest_category` | read | `note`, `merchant?` | `categories`, `agentCategoryVectors`, `agentMemory` |
| `remember` | write (agent*) | `fact` (e.g. "cafe → Ăn uống"), only after a confirmed A7 tap | `agentMemory` |

### Embedding space

One model, `BAAI/bge-m3` (1024 dimensions, normalised, cosine). Vectors live in MongoDB documents and are searched in memory in the agent service. Ranking is hybrid: lexical (accent-folded keyword and trigger match) plus vector cosine, fused with reciprocal-rank fusion (RRF, k = 60).

| What is embedded | Text | Stored in | Searched by |
|---|---|---|---|
| Skills | `labelVi`, `labelEn`, description, examples, triggers | `agentSkills.embedding` (1024 floats) + `embedHash` | `find_skills` |
| Tool descriptions | name + description | `agentTools.embedding` | `decide` (agent mode: offer the 6 closest tools) |
| User categories | name + keywords (vi, accent-folded) | `agentCategoryVectors` `{userId, categoryId, embedding, embedHash}` | `suggest_category` |
| Long-term memory | short facts the user confirmed ("cafe → Ăn uống", "ví chính là MoMo") | `agentMemory.embedding` | `recall_memory`, `suggest_category` |

Re-embedding: a row whose `embedHash` (SHA-256 of its text) changed is re-embedded on the next start or the next read; nothing else. Collection fields are in [03-database.md](03-database.md).

### Trust boundaries

- **What reaches the model.** The standalone question, the names and ids of this user's categories and wallets (as enums), the facts the tools returned (for agent-mode wording), a receipt image, and a draft's note for a category tie. Never the user's id, name, email, phone, chat names or chat ids, and never a token. All of it stays on the GPU host: nothing goes to a third-party model, and the service refuses to start with a `VLLM_BASE_URL` that is not on this machine. *(Built, T88–T90, §2.14: this holds for a user on Qwen. For a user on Auto or Haiku 5.5, what the serializer builds below, and for a receipt the photo, goes to Anthropic when that model answers; still never a name, email, phone, chat name or chat id. See "Second model and reply language".)* Built (T63): **one serializer** (`agent/model_input.py`) builds every prompt from a short list of named parts (the question, the previous turn, the skills on offer, the user's categories and wallets, facts), so there is no way to hand it an identity; a number, date or period is a fact `{id, label, display}`, free text and names lose e-mails and runs of 8 or more digits (also with spaces or dots between them) to `•••`, and a note or a name is cut to 60 characters after that.
- **The model cannot choose whose data it reads.** `FORBIDDEN_ARGS` in the tool registry (`userId`, `token`, `query`) are never in a tool's LLM-visible schema and are dropped if the model sends them. Every tool closes over `userId` from the request context, and preset arguments win over LLM arguments.
- **The model cannot write numbers.** `generate_answer` writes `[[factId]]` placeholders that our code fills; `guard_output` rejects any digit, number word or verdict word not in the facts and falls back to the template.
- **The agent service cannot change money data or read password hashes.** Its MongoDB user `sochitieu_agent` has a custom role (`agent/role.json`): `find` on `usersForAgent`, a view on `users` that projects only `_id`, `language` and `assistantOn`, and on `categories`, `wallets`, `transactions`, `budgets`; `find`/`insert`/`update` on `pendingActions`; `find`/`insert`/`update`/`remove` on `agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads`. It has **no right on `users`** (a role cannot limit fields, so `find` on `users` would expose every hash; decision D15) and no index or collection right (D14): `python -m agent.setup`, run with the app user, creates them. *(Built, T83: also `find`/`insert`/`remove` and `collStats` on `turnTraces`. Planned, §2.13: `find`/`insert`/`update` on `agentConfigVersions` and `insert` on `agentHealthChecks` for `monitor`; built, T88–T90, §2.14: `find`/`insert`/`update` on `modelUsage`; none of them holds money.)* Writes to app data happen only in Express, through the same services as the web, after the user's confirm where §2.11 requires one.
- **Express ↔ agent service.** Server-to-server only, `Authorization: Bearer ${AGENT_SECRET}` compared in constant time; the browser and the chat apps never call the agent service. The tunnel exposes the agent's port only; `GET /health` answers without auth and returns no user data.
- **Logs** on both sides carry the request id, node, timing and error class, never the question, notes, figures, tool arguments or the image. `agentTurns` keeps the turn for 30 days (TTL) for caps and debugging; admins never see it (admins read the text of a turn only in the assistant traces of §2.13, planned, below).

### Second model and reply language (built, T88–T90, §2.14)

> **Superseded in part (T91, [§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** the reply language (`lang`, `detect_language`, one English prompt per node) and `modelUsage` stand. "The Haiku client" below still describes the client; "The model order", the picker, `GET /api/assistant/models`, the consent table, `haikuEnabled`, `HAIKU_MONTHLY_USD` and the `off` state of `/health` are gone: one model, no switch of its own, no limit (a spend limit in the Anthropic Console is the backstop), `/health` has `haiku: ok | not_configured`.

Built (T88 to T90). The architecture of [§2.14](02-features.md#214-english-prompts-with-the-reply-language-from-the-model-haiku-55-as-a-second-model-and-small-talk-built); the sequence is in §1.3 ("Reply language, the model choice and small talk"). Built as one bundle of three cards (docs/08 §8.7.4): English prompts and `lang` (T88), then Haiku 5.5 and the picker (T89), then small talk (T90).

**Components.**
- **The Haiku client** is a second class in `agent/llm.py`, next to `ChatModel`, with the same `ask(task, schema, system, user, deadline, …)` and the same `ModelFailed`, so `model_nodes.py` and the graph do not change. It calls the Messages API with the official `anthropic` SDK: model `claude-haiku-5-5` (`HAIKU_MODEL`), `output_config.format` with the node's JSON schema (the enums of the user's category and wallet ids stay, so Haiku cannot name another user's data either), the node's own `max_tokens`, `output_config.effort: "low"`, **no `temperature`** (Haiku 5.5 refuses a non-default one), `max_retries` 0 and a timeout of the time left (at most the call's limit), like the Qwen client. A receipt photo is a base64 `image` block with the same four asks as §2.6. A `refusal` stop reason, a 4xx or 5xx, a timeout and JSON that fails the pydantic check are all `ModelFailed`. The client's base URL is fixed in code (⚑ `https://api.anthropic.com`, not read from the environment), so a stray `ANTHROPIC_BASE_URL` cannot send prompts anywhere else.
- **The model order** is chosen once per request from `assistantModel`: `qwen` → [Qwen]; `auto` → [Qwen, Haiku]; `haiku` → [Haiku, Qwen]. Haiku is in the list only when it is **available**: the key is set, the month's spend is under `HAIKU_MONTHLY_USD`, and the request's `assistantModel` was not forced to `qwen` by Express (the admin switch `appSettings.haikuEnabled` is Express's: the agent's role cannot read `appSettings`). A node asks the first model; on `ModelFailed` it asks the next with the same prompt and schema when at least 3 s of the turn's time are left; a guard failure is not a failure and asks no second model; both failing leaves the rules' answer. `allowLlm: false` closes **both** models (⚑: §2.14 does not say, and one gate for every model is the smallest reading). The model gate (`model_open`) is open when `allowLlm` and the user's own switch allow it, the turn has time, and at least one model of the order is up (vLLM's health check, or Haiku available).
- **`modelUsage`** counts Haiku's spend: after each Haiku call the agent adds the call's `usage` tokens and their price to one row `{month, provider: "anthropic", inputTokens, outputTokens, usd}` with one `$inc` upsert (Vietnam month). From the limit on, Haiku is unavailable until the month ends. Qwen calls write nothing there (their tokens stay on `agentTurns`). Express reads the row for `/admin/health`; the `sochitieu_agent` role gets `find`, `insert` and `update` on it.
- **`GET /health`** gains `haiku: ok | off | not_configured` (`not_configured`: no key; `off`: the month's limit is reached; the agent cannot see the admin switch). Express adds the switch itself and answers the picker with `GET /api/assistant/models` `{assistantModel, haiku}` (`off`: the switch or the limit; `not_configured`: no key, or the agent unset or not answering), asking `/health` at most once a minute like the vLLM check. `ai.on` of `GET /assistant/thread` stays on for a user on `auto` or `haiku` while Haiku is available, even with vLLM down.

**The reply language.** `detect_language` runs right after `load_context` on a chat turn. Its input holds the message as typed and `fallbackLanguage` (⚑ the user's app language, which the prompt names as the answer for a message too short to tell), and its schema is `{lang: vi|en}`. `lang` goes into the state and into every later node's input as `replyLanguage`; the templates, the sources line, the chips, the ask-back options and the confirm card are chosen by `lang`, not by the request's `language`. A confirm turn reads the `lang` stored on its `pendingActions` row. `agentTurns` and `turnTraces` store `lang`; a trace's `language` keeps the request's value.

**Small talk.** `tro_chuyen` is an agent-mode skill that **can be found**. Today `find_skills` ranks pipeline skills only (`pipeline_skills()` in `graph.py` filters `mode == 'pipeline'`, and `hoi_tu_do` is `searchable: false`), so §2.14 widens it to every `searchable` skill: a hit on `tro_chuyen` is `direct` for greetings and thanks, and runs agent mode with this skill (at most 2 rounds; a greeting runs no tool). For `none` with the gate open, `decide` no longer goes straight to `hoi_tu_do`: a guided JSON over the two codes picks `hoi_tu_do` (a question about the user's data) or `tro_chuyen` (anything else). With the gate closed, a `direct` hit answers from the skill's templates in `lang` and `none` keeps the help text. The guard has one exception, for this skill only: verdict words are allowed; digits, number words, ids, JSON, URLs, @names, emails and claims of a change are still refused. Express's part is `classify` rule 7b (§2.11.1).

**Privacy boundary, on purpose.**

| | Qwen (default) | Auto or Haiku 5.5 |
|---|---|---|
| Where the model runs | the GPU host, `127.0.0.1:8300` | Anthropic's API, over HTTPS |
| What it receives | the minimized input of `model_input.py`: facts, notes cut to 60 characters, long digit runs and emails masked | the same input; for a receipt the photo |
| Never sent | name, email, phone, chat name, chat id, token, user id | the same |
| The user agreed | not needed | once, in the dialog of §2.14.2 (`users.haikuConsentAt`); `/model` in a chat says it too |
| Stored by us | the traces (admins only) | the same; the trace says which model answered |

Everything else of §2.11 stays: every figure in a reply comes from our code and MongoDB, the guard checks every model's text, and writes still need the user's confirmation. Admins see the text of a turn only in `turnTraces`, whichever model wrote it.

**Failure, deploy and switching off.**
- **Deploy order:** the agent first (its request schemas refuse unknown fields), then Express, then the admin switch. Rollback the other way round: switch off, Express, agent.
- **Turn it off fast:** the admin switch (next request, no redeploy); or `tools/set-agent-secret.sh --restart --remove ANTHROPIC_API_KEY` on the GPU host; the monthly limit also stops it by itself. A user already on `auto` or `haiku` is then answered as on `qwen`.
- **Nothing on Vercel:** no new variable. A stolen Vercel project cannot spend the Anthropic key.

### Admin monitoring (planned, §2.13)

Built: the traces, the stub traces, the size cap, `/admin/traces` with its detail and the message panel, and the routing scores (B-MON-1, T83 and T84); errors, health, the `monitor` service, the heal script and versioned config (B-MON-2, T85 and T86). What is left is on the GPU host: the cron line, starting `monitor` and the drills (docs/06 §6.13). The architecture of [§2.13](02-features.md#213-admin-monitoring-traces-errors-health-and-versioned-agent-config-planned): admins see every agent turn, the failures, the health of each part and can edit prompts, skills and tools with versions. Our own pages and our own collections; no third-party tracing service.

```mermaid
flowchart LR
    ADM["Admin (browser)<br/>/admin/traces, errors, health, prompts, skills"]
    subgraph Vercel["Vercel: Express API"]
        AR["admin routes<br/>/api/admin/* (requireRole admin)"]
        HR["GET /api/health/agent (public, no detail)"]
        AC["services/agent.js<br/>(writes a stub trace on failure)"]
    end
    subgraph GPU["GPU host: compose project sochitieu-agent"]
        AG["agent<br/>traced() per node, POST /v1/config"]
        MON["monitor<br/>python -m agent.monitor, every 60 s"]
        TUN["tunnel"]
    end
    HEAL["host cron: tools/heal-agent-tunnel.sh"]
    DB[("Atlas: turnTraces, agentConfigVersions, agentHealthChecks")]

    ADM --> AR
    AR -->|"find"| DB
    AC -->|"stub trace"| DB
    AR -->|"POST /v1/config, /v1/config/activate (Bearer)"| AC
    AC --> TUN --> AG
    AG -->|"one turnTraces row per request; agentConfigVersions"| DB
    MON -->|"PROD_URL/api/health, /api/health/agent"| HR
    HR -->|"GET AGENT_URL/health, 2 s"| AC
    MON -->|"local /health"| AG
    MON -->|"agentHealthChecks"| DB
    HEAL -.->|"restart tunnel, push AGENT_URL, redeploy"| TUN
```

**Components**
- **Agent `traced()`** (`agent/graph.py`, which already times every node) records one span per node, with its input, output, prompt and tool calls, and writes one **`turnTraces`** row when the request ends: every `/v1/turn`, `/v1/receipt` and category suggestion. After an insert, at most once a minute, it also checks the size of `turnTraces` against `TRACE_MAX_MB` and deletes the oldest rows while it is over.
- **Express stub traces.** When a call got **no answer from the agent** (refused, timed out, a body that is not the agent's JSON such as the tunnel's error page), **or the agent refused it before handling it** (401 for a wrong `AGENT_SECRET`, 422 for a body that fails validation: no row is written then), `services/agent.js` inserts a stub trace with the error code instead, so outages and a wrong secret are traces too. An error from a request the agent did handle (`AGENT_BUSY`, a 5xx it raised) has the agent's row, so no stub; a failed stub insert is logged (error class only) and never changes the user's answer. `turnTraces` is shared like `pendingActions` (agent and Express both insert; only admins read, through Express).
- **Express admin routes** (`requireRole('admin')`): traces, session, errors, health, config list, save and activate (§2.13.6). Errors are one aggregation on `turnTraces`; nothing else stores them.
- **`agentConfigVersions`** is written **only by the agent**, through `POST /v1/config` (check and save a draft) and `POST /v1/config/activate` (roll back, or reset to version 0): Express writes no `agent*` collection beyond the `clearedAt` it already sets on `agentTurns`, so a save or a roll back goes browser → Express → agent. Express reads it for the history pages. Version 0 is written by the agent on start (it replaces its row when the text changed, and a version-0 row is never `active`): one `version: 0` row for each prompt file, each skill (its editable fields from the YAML, templates included) and each tool (`enabled`, `timeoutMs`), so Express reads Mongo only.
- **`monitor`** is a new compose service built from the agent image (`python -m agent.monitor`; no GPU, read-only, `cap_drop: ALL`, no Docker socket; the heal script's state dir is mounted read-only). It writes `agentHealthChecks` with the agent's MongoDB user.
- **`GET /api/health/agent`** is a new public Express route: it calls `<AGENT_URL>/health` with a 2 s timeout and answers only `{agent: ok|down}` (`{agent: "not_configured"}` with `AGENT_URL` unset; T91: no `vllm` field), with its own rate limit of 120 calls a minute per IP (not `authRateLimit`). It is the way `monitor` sees the agent **as Express does**, so `monitor` never holds the tunnel URL.
- **`tools/heal-agent-tunnel.sh`** is a host cron job that restarts the tunnel and moves production to the new URL (it appends the heal time to a state file that `monitor` copies into the next health row's `healed`; limits in [06-deployment.md §6.13](06-deployment.md#613-agent-service-and-local-model-planned-211)).

**Data flows**
1. **A turn becomes a trace.** Express → agent (`/v1/turn`) → the graph runs; `traced()` collects the spans → the agent inserts the `turnTraces` row (with `configVersions`, the prompt and skill versions it used). If Express got no answer from the agent, it inserts the stub. Admins read it through `/api/admin/traces`.
2. **An admin save becomes a version.** `POST /api/admin/config/:kind/:key` → Express → agent `POST /v1/config` (Bearer) → the agent checks the draft with the code that loads the files → inserts the version and makes it active (a bad draft, including a skill draft that changes `code`, `mode` or the tool list, is 422 `CONFIG_INVALID`; agent down is `AGENT_UNAVAILABLE`, nothing changes). A roll back or reset goes `POST /api/admin/config/:kind/:key/activate` → agent `POST /v1/config/activate`, which only flips `active` (a reset leaves no active row for the key). Every 60 s the agent reads the active rows of `agentConfigVersions` (`kind`, `key`, `version`) and, when that set differs from the one it loaded (a save, a roll back or a reset all change it), reloads the active versions over the files.
3. **Health every 60 s.** `monitor` calls `PROD_URL/api/health/agent` (the public path), `PROD_URL/api/health` (Express and MongoDB) and the agent's own `/health` on loopback (agent, embedder), and inserts one `agentHealthChecks` row. A part is `down` when its check answered with an error, was refused or timed out (2 s), and `unknown` when it could not be checked because a part it depends on is down (the embedder when the agent is down); the agent counts as `ok` when its `/health` answers 200. `/admin/health` reads the history and also runs one live check from Express. No row for 5 minutes is shown as "no data from the agent host".
4. **Tunnel heal.** The host cron job reads no database: it makes the public and the local check itself each minute and acts only when the public one failed and the local one passed on 2 runs in a row; it restarts `tunnel`, checks the new URL, writes `AGENT_PUBLIC_URL`, pushes `AGENT_URL` and redeploys the **current production build**. Production only; staging is never touched (D19). It runs on the GPU host and needs a checkout of the repo, `server/.env` with `AGENT_PUBLIC_URL` and the Vercel ids, and a logged-in Vercel CLI; it reads the compose files and the agent's local port from `agent/.env`.

**Privacy change (on purpose, §2.13).** Admins can now read the **assistant text** (questions, answers, prompts, tool arguments) in `turnTraces`, and only there, with no time limit; the size cap deletes the oldest rows. Everything else stays: admins still do not read other users' transactions through the app's pages, and `agentTurns` stays unseen by admins. **Logs** (stdout) keep the rule above: no question, figure or argument. Images are never stored in a trace.
