# Finance Copilot: Zalo-Tele Integrated Financial App

Text the bot what you spent. It becomes a transaction. No app to open, no form to fill.

A personal finance web app (topic #16, *Quản lý chi tiêu cá nhân*; called *Sổ chi tiêu* before its redesign) with **Telegram, Zalo and WhatsApp bots**, in Vietnamese and English, with light, dark and system themes. Final-term web class project (BTL), done by one student.

> Status: **live** since 2026-11-21, last release 2026-11-30. 83 task cards filed (T01–T83): 78 built and merged on main (the first build, the UI redesigns, the real-chat bot e2e, the bug-fix rounds, one-tap linking and WhatsApp, email sign-up codes and password reset, the assistant with its agent service, Qwen reading receipts, and the e2e and test-speed fixes), 3 still open or held (T30 paused, T70 and T75 held) and 2 dropped by the owner (T73, T76). About 3,100 automated tests, counted on the release head: 1,163 server and 329 client (Vitest), 58 end-to-end (Playwright), 1,184 for the agent service and 365 for the receipt service (pytest), plus the tools' own small self-tests. The release review ran every suite green, with 3 skips: the real-receipt tests TC-F10-01 (Vitest) and TC-F10-03 (Playwright), which need the live receipt service, and one agent test that depends on the pinned model. CI runs the Vitest suites and both pytest suites. 472 test cases and 25 test runs are logged (the last run, RUN-025, is from 2026-11-26). 40 bugs are logged: 36 closed and 4 fixed and waiting for a retest.

| | |
|---|---|
| Web app (production) | https://sochitieu-btl.vercel.app (live, database up) |
| Test site (staging) | https://sochitieu-btl-staging.vercel.app (live, separate database `finance_staging` with test users) |
| Telegram bot | [@sochitieu_btl_bot](https://t.me/sochitieu_btl_bot) (webhook points at production) |
| Zalo bot | created in the Zalo phone app; webhook points at production ([docs/06 §6.5](docs/06-deployment.md)) |
| WhatsApp bot | built on Meta's Cloud API; the Meta-side setup steps are in [docs/06 §6.12](docs/06-deployment.md) |
| Test & bug report | [docs/testing/test-report.xlsx](docs/testing/test-report.xlsx) |

## The problem

You buy a bowl of phở, a Grab ride, a coffee. Each one is small, so you tell yourself you'll write it down later. You don't, and at the end of the month the money is gone and you can't say where.

Most budgeting apps lose at that exact moment: unlock the phone, open the app, pick a category, pick a wallet, type the amount, save. Finance Copilot meets you where you already are, in the chat app. Type `phở 45k` to the bot, or send a photo of the receipt, confirm, and it's in your books. The website is where you review, budget and see the month.

## How it works

1. **On the web app**, register. You get a Cash wallet and a set of default categories (Ăn uống, Đi lại, Lương, …) with bot keywords already filled in. Add your other wallets: bank, MoMo, credit card.
2. **Link a chat app** in Cài đặt › Kết nối chat (Settings › Linked chats): one button each for Telegram, WhatsApp and Zalo, plus a QR code for your phone. You can also start in the chat: an unlinked chat gets a one-tap link that opens the website and asks you to confirm.
3. **Message the bot.** One line per transaction, up to 10 per message:
   - `phở 45k` → expense · 45,000 · Ăn uống · default wallet · now
   - `grab 32k hôm qua mm` → expense · 32,000 · Đi lại · the wallet you gave the alias `mm` · yesterday
   - `+lương 15tr` → income · 15,000,000 · Lương
   - or a **receipt photo**: it's read for the merchant, total, date and line items
4. **Confirm the draft.** Telegram and WhatsApp show **✅ Lưu / ❌ Huỷ** buttons; on Zalo reply `ok` or `huy` (Zalo bots have no buttons). Nothing is saved until you confirm. Drafts also wait on the web's **Hôm nay** (Today) page under *Chờ bạn xác nhận*, with OK, Sửa (edit) and Bỏ (discard).
5. **Watch the month.** **Hôm nay** shows what is left to spend this month and per day, and today's entries; **Tháng** (Month) shows the running total against last month with a projection, the biggest week, and spending and limits by category. When a confirmed expense leaves a budget at or above 80 % or 100 %, the bot tells you.

**The web app works without the bots.** The composer on Hôm nay takes the same `phở 45k` syntax, shows a live preview and saves on Enter; its camera button reads a receipt photo. The full form is one click away. **Copilot**, the assistant, sits in the bottom-right corner of every page (or press `/`).

**Getting around:** a left rail on a desktop and four bottom tabs on a phone: **Hôm nay** (`/`), **Giao dịch** (`/transactions`), **Tháng** (`/month`) and **Ví** (`/wallets`). **Cài đặt** (`/settings`: profile, linked chats, categories, reminders, Copilot, appearance, security), language, theme and **Đăng xuất** are in the account menu; admins also get a **Quản trị** group. The old `/bot`, `/budgets` and `/categories` addresses redirect to their new places.

## Data & privacy

Your data leaves your device. Here's what's actually stored and where:

- **Your account** (name, email, password hashed with bcrypt) and everything you record (wallets, categories, transactions, budgets) live in a MongoDB Atlas database. Every query is filtered by your user ID, so guessing another user's IDs returns 404. Whoever operates the database can read everything in it.
- **Admins can't read your transactions in the app.** They can list users, lock or unlock them, change their role, manage the default categories and see system-wide counts (users, linked chats, transactions by source). A locked account's chats stop recording anything.
- **Sign-in sessions:** the refresh token sits in an `HttpOnly` cookie and the server keeps only its SHA-256 hash, plus the IP address and browser (user agent) of each session. The Settings page lists your sessions and can log out the others.
- **Chat linking** stores your chat ID so the bot knows where to reply, and your display name in that app (on WhatsApp, your profile name). On WhatsApp that's Meta's business-scoped user ID, never your phone number. Unlink any time from Cài đặt › Kết nối chat. Telegram, Zalo and Meta themselves see your messages, as with any chat.
- **Typed messages are read by fixed rules on our server.** No third-party AI or LLM is used, and the text isn't sent anywhere else.
- **Receipt photos** go to the receipt service (PaddleOCR + KIE), which runs in Docker on our own machine behind a Cloudflare Tunnel and needs an API key. **The image isn't stored.** The transaction keeps the chat's file reference and what was read: merchant, address, printed date, total, line items, whether the items add up, and how long the read took.
- **Deleting is soft.** A deleted transaction is flagged, not erased, so you can undo it. It still sits in the database.
- There's no email verification or password-reset email on main yet (see the roadmap).

## Features

- **Bot capture on Telegram, Zalo and WhatsApp:** text → draft → confirm; receipt photo → draft → confirm; `/today` and `/month` (month total plus every budget, fullest first); `/lang vi|en`
- **One-tap linking** from the website (a button per app and a QR code) or from the chat (a tap-to-link screen with Confirm / Cancel)
- **Rule-based text parser:** `45k`, `45 nghìn`, `1tr2`, `1.5tr`, `150.000đ`; `+` or words like `lương`, `thưởng`, `salary` make it income; `hôm qua`, `dd/mm` set the date; wallet aliases pick the wallet; diacritics are ignored for matching (`phở` = `pho`); `năm 2026` or `tháng 10` is never read as the amount
- **Receipt reading** from the chat or the composer's camera button on the web (JPEG/PNG, resized in the browser): merchant, total, date, line items, and whether the items add up to the total
- **Drafts on Hôm nay (web):** every pending draft from any source; edit, confirm (OK) or discard; expand a receipt's line items
- **Ví (wallets):** cash, bank, e-wallet and credit card (which may start below zero), with a computed current balance; archive
- **Categories** (in Cài đặt) for expenses and income, with icon, colour and the keywords the bot matches on
- **Giao dịch (transactions):** a month switcher, search and filter chips (type, wallet, category, source, date range, drafts), a list grouped by day, pagination, and delete from the edit dialog with undo
- **Monthly limits** overall or per category, set and edited inline on Tháng, with bars and a pace tick; warnings on the web and in the chat; copy last month
- **Hôm nay and Tháng:** money left this month and per day, a day strip, today's entries; the month's running total against the same days last month with the "at this pace" projection, the biggest week, and spending and limits by category. Money out is red and money in green
- **Admin:** users (lock, unlock, role), default categories for new users, system stats
- **Preferences:** Vietnamese or English; light, dark or system theme (the account menu or Cài đặt › Giao diện); saved per user and in the browser
- **Zalo quota guard:** every message Zalo accepts is counted per month, and the bot cuts back before the monthly quota runs out
- Responsive down to phone width, with axe accessibility checks in the end-to-end tests

## Roadmap

**On staging, coming to main**
- Questions never become drafts: `/hoi` and question detection in the bots and quick add
- Split the bill with `chia N`, and short check hints inside each draft
- Verified sign-up and password reset by emailed 6-digit code ([docs/02 §2.12](docs/02-features.md))
- The assistant core in `agent/`; Claude Haiku 5.5 (the only chat model; bge-m3 runs on the GPU) answers questions and reads receipt photos

**Planned** ([docs/02 §2.11](docs/02-features.md), [docs/09](docs/09-agent-features.md))
- An assistant that answers questions about your own money in chat and in the web's Copilot dock, rules first, then Claude Haiku 5.5. It may propose a change; you confirm it
- Opt-in notices: an evening digest, early budget warnings, weekly and monthly reports, recurring bills prepared as drafts
- Receipts are read by Claude Haiku 5.5 through the agent service (KIE is kept in the code, unused)

**Kept out on purpose**
- Transfers between wallets, multiple currencies (VND only), tags, automatically posted recurring transactions, import/export
- Any third-party AI, and any model reading typed amounts (the rule parser does that)
- Storing receipt images
- Unofficial WhatsApp libraries, messages the WhatsApp bot sends first, bots in group chats

## Project layout

```
api/       Vercel Function entry: exports the Express app from server/
client/    React + Vite single-page app (TypeScript): screens, RTK Query store, i18n, theme; e2e/ holds Playwright
server/    Express API: auth, wallets, categories, transactions, budgets, stats, receipts (KIE client),
           bot core + Telegram/Zalo/WhatsApp adapters + parser, Mongoose models, seed data
agent/     Python 3.12 + FastAPI agent service (in progress): health check, bearer auth, database role
shared/    Test fixtures shared by the suites
docs/      Spec, design and test plan (see Documentation below)
tools/     set-secret.sh, deploy.sh, bot-e2e, the Excel test-report builder
```

## Try it locally

Needs Node.js 22 and npm.

```bash
npm ci
cp .env.example server/.env   # fill it in; never commit it
npm run dev                    # API on :4100, web on :5300 (Vite proxies /api)
npm run seed                   # default categories + the admin from SEED_ADMIN_EMAIL/PASSWORD
```

Then open http://localhost:5300, register and type `phở 45k` in the quick-add box. The bots need a public webhook URL, so try them on staging or production ([docs/06](docs/06-deployment.md)).

Secrets go in with `tools/set-secret.sh KEY…`, which asks for each value without showing it, saves it in `server/.env` and pushes it to both Vercel projects. Deploys go through `tools/deploy.sh staging|production`, staging first. See [docs/06](docs/06-deployment.md) for Atlas, Vercel, the bots and the receipt service.

## Tests

Tests need no database or secrets: they start an in-memory MongoDB and stub the bot APIs. Once per clone, the end-to-end tests need a browser (`npx playwright install chromium`) and the report tool needs its own package (`npm install --prefix tools/test-report`).

```bash
npm run typecheck && npm run lint
npm test                 # Vitest: API, webhooks, parser, components (writes test-results/*.xml)
npm run test:agent       # pytest for the agent service in agent/ (see below; writes test-results/agent-pytest.xml)
npm run test:e2e         # Playwright: journeys, responsive, axe accessibility, security (with video)
npm run report -- --junit test-results/server-vitest.xml --junit test-results/client-vitest.xml --junit test-results/e2e.xml
```

The agent service needs Python 3.12. Once per clone: `python3.12 -m venv agent/.venv && agent/.venv/bin/pip install -r agent/requirements-dev.txt`, then `PATH="$PWD/agent/.venv/bin:$PATH" npm run test:agent`. Its database tests start the `mongod` that `npm test` downloads for mongodb-memory-server (no GPU, model or network service is used).

The last command rebuilds the Excel report: test cases with what each one proves, the bug log with root cause and fix, and the run history. The test plan and the fix-and-retest loop are in [docs/07](docs/07-testing.md).

## FAQ

**Do I have to use the bots?** No. Everything can be done on the website, with the quick-add box or the full form.

**Does it use AI to read my messages?** No third-party AI. Typed text goes through fixed rules. Receipts are read by self-hosted OCR and key-information models (PaddleOCR + KIE) on our own machine.

**The bot guessed the wrong category.** It picks the longest keyword match among your categories, else Khác / Other (Thu khác / Other income for income). Add the word to a category's keywords and it'll match next time, or fix the draft before confirming.

**I typed `phở 45` without the k.** A bare number below 1,000 is read as thousands (45,000). The draft shows the value, so you'll catch a wrong guess before saving.

**Why is a receipt slow, or why did it fail?** The receipt service handles one image at a time, about 20 s each. If it's down, times out or finds no total, the bot says so and asks you to type the amount.

**Why do I reply `ok` on Zalo instead of tapping a button?** Zalo's bot API has no buttons. After a message with several lines, each `ok` or `huy` acts on the newest waiting draft, and the reply names the next one.

**Can I track other currencies?** No, VND only.

**Can the admin see my spending?** Not in the app. Admins manage users and default categories and see only system-wide counts.

## Team (Phân công)

One member did every part: requirements and design, frontend, backend, database, the bots, receipt reading, testing and deployment. The build is split into task cards: 83 filed (T01–T83), 78 built and merged on main (see the status line at the top), each implemented, reviewed and merged as its own pull request; T20–T29, T31, T77 and T78 are bug-fix cards ([docs/08](docs/08-agent-workflow.md)).

## Documentation

| Doc | What it covers |
|---|---|
| [Architecture & tech stack](docs/01-architecture.md) | System diagram, components, request flows, tech stack with versions, repo layout, key decisions |
| [Features](docs/02-features.md) | Roles, screens, bot behaviour, text parser rules, i18n/themes, slide requirement checklist, build order |
| [Database](docs/03-database.md) | MongoDB collections, fields, relations, indexes, seed data |
| [Backend](docs/04-backend.md) | Express structure, JWT auth, REST API reference, webhooks, KIE client, errors |
| [Frontend](docs/05-frontend.md) | React routes, layouts, state (AuthContext + Redux Toolkit), i18n, theming |
| [Deployment](docs/06-deployment.md) | Vercel + MongoDB Atlas free setup, bot webhooks, hosting the KIE service, env vars |
| [Testing](docs/07-testing.md) | Test levels, per-feature test cases, manual browser sessions with recordings and logs, fix-and-retest loop, Excel bug report |
| [Agent workflow](docs/08-agent-workflow.md) | Coder / reviewer / merger agents on treehouse worktrees: roles, scope, procedures, task cards, merge queue |
| [Agent features](docs/09-agent-features.md) | Design of the planned assistant, notices and local model |

## Stack at a glance

- **Frontend:** React 19 + **TypeScript**, Vite, React Router, Redux Toolkit (RTK Query), MUI, Recharts, Lucide icons, Be Vietnam Pro, react-i18next
- **Backend:** Node.js 22, Express 5 (one Vercel Function), Mongoose, JWT + bcrypt
- **Database:** MongoDB Atlas (free cluster)
- **Agent service (in progress):** `agent/`, Python 3.12 + FastAPI, on a host with Docker and an NVIDIA GPU (for bge-m3 only), calling Claude Haiku 5.5. The question engine, receipts and categories are built; the agent has a bearer-token auth, a least-privilege database role and a setup command ([docs/01 §1.9](docs/01-architecture.md), [docs/06 §6.13](docs/06-deployment.md)).
- **Bots:** Telegram Bot API, Zalo Bot Platform and the WhatsApp Cloud API, all through webhooks
- **Receipt reading:** [Document-Intelligence-KIE](https://github.com/NguyenVanVuongDev/Document-Intelligence-KIE), used with the author's permission. It runs as a separate Docker service (PaddleOCR + spatial KIE).
- **Hosting:** Vercel (Hobby) for web and API, Atlas for data, KIE on a machine reached through a Cloudflare Tunnel

## Credits

- Data model and parsing ideas are adapted from [ezBookkeeping](https://github.com/mayswind/ezbookkeeping) (MIT). No code is copied.
- Receipt extraction comes from [Document-Intelligence-KIE](https://github.com/NguyenVanVuongDev/Document-Intelligence-KIE) by NguyenVanVuongDev, used with permission.
