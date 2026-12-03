# 2. Features

## 2.1 Roles and permissions

| Action | Guest | User | Admin |
|---|:-:|:-:|:-:|
| Register, log in | ✅ | — | — |
| Confirm sign-up with an emailed code; reset a forgotten password by email (§2.12) | ✅ | — | — |
| Manage own wallets, categories, transactions, budgets | — | ✅ | ✅ (own data only) |
| Link Telegram/Zalo/WhatsApp, use the bots | — | ✅ | ✅ |
| See own statistics, sessions; change language/theme/password | — | ✅ | ✅ |
| List users, lock/unlock, change role | — | — | ✅ |
| Manage **default categories** (templates copied to new users) | — | — | ✅ |
| See system stats (users, linked chats, transactions by source) | — | — | ✅ |
| Read other users' transactions | — | — | ❌ (privacy by design; the one exception is the assistant traces of §2.13, built, T83: questions and answers, for fixing problems) |
| See assistant traces, errors and health; edit agent prompts, skills and tools with versions (§2.13; built: the traces, T83 and T84, and errors, health and versioned config, T85 and T86) | — | — | ✅ |
| Ask the assistant; turn the assistant and reminders on or off (§2.11) | — | ✅ | ✅ |
| Switch the local model on/off at runtime, run the daily cron now (§2.11) | — | — | ✅ |

Enforced by `requireAuth` on all private routes and `requireRole('admin')` on `/api/admin/*`. Every query for user data filters by `userId` from the JWT, so a user can never load someone else's documents by guessing IDs (the API returns 404).

## 2.2 Feature list

Each feature is a complete slice (screen → API → collection), and most have full create/edit/delete as the slides require.

| # | Feature | Create / Read / Update / Delete | Screen(s) |
|---|---|---|---|
| F1 | **Account & auth**: register, login, logout, silent refresh, change password, sessions list, log out other devices. With email codes on (§2.12), the account is created only after a 6-digit emailed code is entered; "Forgot password?" by emailed code | C R U D (sessions) | Login, Register, Settings, Verify email, Forgot password |
| F2 | **Wallets**: cash, bank, e-wallet, credit card; opening balance (may be negative for a credit card); computed current balance; archive | C R U D | Wallets |
| F3 | **Categories**: expense/income, icon, colour, **bot keywords**; seeded from defaults on register | C R U D | Categories |
| F4 | **Transactions**: add/edit/delete; filter by date range, type, wallet, category, status, text; pagination | C R U D | Transactions |
| F5 | **Monthly budgets**: limit per category (or overall) per month; progress bars; over-budget warnings (web + bot) | C R U D | Budgets, Dashboard |
| F6 | **Statistics**: total balance of active wallets; month figures (income, expense, net, budget left); this month vs last month in weekly columns (spending or income); spending by category as a ranked list; category budgets to watch | R | Dashboard |
| F7 | **Bot linking**: one-time code / Telegram deep link; list and unlink chat accounts. *Planned (§2.10):* one button per app (Telegram, WhatsApp, Zalo) and linking that starts in the chat | C R D | Bot inbox, *Link (planned)* |
| F8 | **Bot capture (Telegram + Zalo, *WhatsApp planned in §2.10*)**: text → draft → confirm; receipt photo → local Qwen (§2.6) → draft → confirm; `/today`, `/month` | C U D (drafts) | (chat) + Bot inbox |
| F9 | **Bot inbox (web)**: review drafts from any source; edit, confirm or discard; see receipt line items | R U D | Bot inbox |
| F10 | **Receipt upload (web)**: upload a photo on the web; local Qwen (§2.6) → draft | C | Bot inbox |
| F11 | **Admin**: users (lock/unlock, role), default categories, system stats | C R U D | Admin users, Admin categories |
| F12 | **Preferences**: language vi/en, theme light/dark/system; saved per user and in localStorage | U | Settings, app bar |
| F13 | **Web quick add**: a text box on the Dashboard and Transactions pages. You type `phở 45k` (same syntax as the bot), see a live preview (amount, category, wallet, date), and press Enter to save. A line with no amount, or past the 10th, is named inline and nothing is saved until it is fixed. The full form is one click away | C | Dashboard, Transactions |
| F14 | **Assistant** (§2.11; held: the assistant on WhatsApp, T70, and the category suggestion in chat and web, T75): questions about your own money in chat and in the Dashboard drawer (rules first, then a local model on our own GPU), budget pace, why-did-I-spend-more, fix/undo/split from chat; the model may propose a change that you confirm | R (C U D only through confirm) | Dashboard drawer, (chat) |
| F16 | **Admin monitoring** (§2.13; built, T83 to T86: the traces of every agent request, the message panel and the routing scores, errors, health with the tunnel self-heal, and prompts, skills and tools with versions): an admin opens one agent turn and sees what each node read, wrote and asked the model, how the skills scored and which tools ran | C (traces, by the agent and Express) R | Admin traces (`/admin/traces`) |
| F17 | **Assistant languages, models and small talk** (§2.14; built, T88 to T90): the answer follows the language of the question, not the app setting; a user picks Qwen, Tự động (Qwen first) or Haiku 5.5 in the chat bar or with `/model`, behind an admin switch and a monthly limit *(superseded by F18: Haiku is the only model)*; the assistant also answers greetings, thanks, questions about itself and spending advice from the user's own figures | U (the user's model choice and consent; the admin switch) R | Dashboard drawer, Settings, Admin users and health, (chat) |
| F18 | **Claude Haiku 5.5 only** (§2.15; built, T91): one model for every answer, language check, small talk, category tie and receipt photo; Qwen, vLLM, the model picker, `/model`, the per-user model setting, the second admin switch and the monthly cap are gone; the GPU serves bge-m3 only; Settings and the drawer say the answers are made by Claude (Anthropic); the admin Health page shows the month's spend | R (the month's spend) | Dashboard drawer, Settings, Admin health |
| F19 | **Calm notebook redesign and the name Finance Copilot** (§2.16; T92 built, T93 to T96 planned): one look for the whole web app (numbers first, colour only where it means something, the violet-ink accent for the main action and the current choice), a new shell (side drawer, top bar with the page title and the month, bottom nav with the draft count), shared pieces for the pages (`BudgetBar`, the month pace, `MoneyText`), and the name **Finance Copilot** on the web ("Hỏi Copilot" for the assistant); no new data and no API change | R | every page; Dashboard, Transactions, Bot inbox and Budgets are redesigned one card each (T93 to T96) |
| F15 | **Proactive notices** (§2.11): opt-in evening digest, early budget warning, weekly/monthly report, recurring bills prepared as drafts | C (drafts, notices) | (chat), Settings |

> **The web app works without the bots.** Customers who don't use Telegram or Zalo record everything on the website, with the quick-add box (F13) or the full add/edit form (F4). The bots are an extra way in, not the only one.

### Non-goals (kept out on purpose)
- Transfers between wallets, multiple currencies (VND only), tags, *automatically posted* recurring transactions, data import/export. (§2.11 B3, built in T62, only prepares recurring bills as drafts the user confirms.)
- Any third-party AI/LLM, and any model parsing typed text: a typed amount is read only by the rule parser (§2.5). Since §2.11 a local model (Qwen3.5-2B on our own GPU host, off until the server's `ASSISTANT_ENABLED` is set and an admin turns it on) may answer questions through the app's own read-only tools, read a receipt photo into a draft the user confirms (§2.6), and suggest a category. No data goes to a third party.
- Storing receipt images. The bot keeps the chat platform's file reference; only the reader's result is stored on the transaction.
- Unofficial WhatsApp libraries (Baileys, whatsapp-web.js): they break WhatsApp's terms, get numbers banned and need an always-on server. WhatsApp goes through Meta's Cloud API only (§2.10).
- Messages the WhatsApp bot sends first (reminders, alerts outside a reply): they need paid, pre-approved Meta templates. The bot only replies.
- Bots in group chats, on every platform.

## 2.3 Screens (18 routes; the slides require at least 6)

| Route | Screen | Main content |
|---|---|---|
| `/login` | Login | Email + password, language and theme switch, and the link "Quên mật khẩu? / Forgot password?" (§2.12) |
| `/register` | Register | Name, email, password (+confirm; at least 8 characters, at most 72 bytes); the language picked in the corner switch becomes the profile language. With email codes on (§2.12), submitting sends a code and goes to `/verify-email` instead of logging in |
| `/verify-email` | Verify email | "Check your email": the 6-digit code box, Resend (after 60 s), "Wrong email? Change it", "Check spam/junk" (§2.12.2) |
| `/forgot-password` | Forgot password | Email → code + new password + confirm → back to Login (§2.12.3) |
| `/` | Dashboard | **Quick-add box** at the top; the month switcher in the shell's top bar (§2.16); "Drafts waiting" banner linking to Bot inbox; "Budgets to watch" banner (category budgets past 80 % / 100 %); total-balance card beside four figure cards (income, expense, net, budget left); this month vs last month in weekly columns with a Chi tiêu / Thu nhập switch, and a figure and sentence that compare the same days ("cùng kỳ tháng trước", §2.11.3); ranked category list; latest 5 transactions; one error banner with Retry for every query whose numbers the page shows. The shell's "✨ Hỏi Copilot" button (the foot of the side drawer; an icon in the phone's top bar) and the `/` key open the assistant drawer from this page and every other (§2.11.5, §2.16), and a "Tin nhắn từ bot" banner shows the bot's proactive message (§2.11.6) |
| `/transactions` | Transactions | **Quick-add box**, filter bar, paginated table (cards on mobile), add/edit dialog, delete with undo snackbar |
| `/wallets` | Wallets | Wallet cards with balance; add/edit/archive/delete |
| `/categories` | Categories | Tabs expense/income; list with icon/colour/keywords; add/edit/delete |
| `/budgets` | Budgets | Month picker; overall and per-category limits with progress bar; add/edit/delete; copy last month |
| `/bot` | Bot inbox | Link Telegram/Zalo (code, deep link, QR), linked accounts, drafts list (source icon, receipt items), upload receipt; the link card of §2.10.2 with WhatsApp |
| `/link` | Link a chat | Opened from the bot's "tap to link" message: "Link **Zalo · Anh** to your account?" with Confirm / Cancel (§2.10.3). Logs in first if needed |
| `/settings` | Settings | Profile, password, language, theme, sessions (current + others, revoke). "Trợ lý" switch (on by default) and reminder choice (§2.11) |
| `/admin/users` | Admin · Users | System stats (F11), search, role/status chips, lock/unlock, change role. runtime assistant switch, "Chạy ngay" cron button (§2.11) |
| `/admin/categories` | Admin · Default categories | Template list (vi/en names, keywords), add/edit/delete |
| `/admin/errors` | Admin · Errors *(built, T85, §2.13.3)* | Range (24 hours, 7 or 30 days), three cards (errors, error rate, most frequent group), failed requests grouped by status and reason and failed steps by node and reason, each with "Xem trace / See traces" |
| `/admin/health` | Admin · Health *(built, T85, §2.13.3)* | The parts now with their last good check and the GPU host's own line, a 24-hour strip per part with uptime, the heal line and the banner |
| `/admin/prompts` | Admin · Prompts *(built, T86, §2.13.4)* | The prompt files, the text in use, versions with one-click Roll back and "Đặt lại theo code / Reset to code", compare, save with a note and the eval warning |
| `/admin/skills` | Admin · Skills & tools *(built, T86, §2.13.4)* | Skills and tools with their on/off switch (saved at once) and editors for the editable fields, the same versions and compare |
| `/admin/traces` | Admin · Traces *(built, T83 and T84, §2.13.3)* | Filters, the list of agent requests (newest first, 20 a page), and a trace's detail: header, timeline, spans with Input · Output · Prompt · Retrieval · Tools, the Routing view, and the message panel Chat · Request · Actions · Session |
| `*` | 404 | Link home |

## 2.4 Bot behaviour (Telegram, Zalo, and WhatsApp planned)

The same **bot core** serves every platform. Only sending/receiving and confirm UI differ. The WhatsApp column is planned (§2.10).

| | Telegram | Zalo | WhatsApp *(planned)* |
|---|---|---|---|
| Link account | Deep link `https://t.me/<bot>?start=<CODE>` (one tap) or `/link CODE` | Send `/link CODE` (*planned:* "Copy & open Zalo" button) | `https://wa.me/<number>?text=%2Flink%20<CODE>` opens the chat with `/link CODE` typed; the user taps Send |
| Confirm a draft | Inline buttons **✅ Lưu / ❌ Huỷ** (callback query) | Reply **`ok`** to save or **`huy`** to discard (Zalo Bot API has no buttons). After a message with several lines, each `ok`/`huy` acts on the newest draft still waiting, and the reply names the next one | Reply buttons **✅ Lưu / ❌ Huỷ / ✏️ Sửa** (interactive `button` message); the tap arrives as `interactive.button_reply.id` |
| Edit a draft | Button **✏️ Sửa** opens the web Bot inbox | Reply with just the right amount (e.g. `55k`): it replaces the waiting draft's amount and keeps its note and category. Anything else is edited on the web | Button **✏️ Sửa** makes the bot reply with the Bot inbox URL (reply buttons can't open a URL) |
| Receive photo | `message.photo` → `getFile` → download | `message.photo_url` → download | `message.image.id` → `GET /<media-id>` → `url` → download with the access token (the URL lives 5 minutes) |
| Message limit | 4096 chars | 2000 chars | 4096 chars for text; 1024 for the body of a button message; button titles ≤ 20 chars |

**Commands:** `/start` (welcome or link), `/link CODE`, `/help`, `/today` (today's spending), `/month` (month total, the overall budget and each category budget with its usage, fullest first), `/lang vi|en`, and `/hoi <question>` (built, T41). A command name is read like capture text: case and accents are ignored, and so is the decomposed Unicode form (`/Today`, `/tôday` and `/Lang vi` run `/today` and `/lang vi`; `/Hỏi` is `/hoi`). A question never becomes a draft: `/hoi …` and any text `classify` reads as a question (§2.11.1) goes to the agent service on Telegram and Zalo (§2.11.3); on WhatsApp, or when the agent is off, down or busy, it gets the help text, which lists `/hoi`, and nothing is stored. `/tuan`, `/thang` (the weekly and monthly report), `/chep` (copy last month's budgets) and `/dunggoiy` (use the suggested budgets) are built (T61, §2.11.6). `/dinhky` (the recurring bills the bot has found) is built (T62, §2.11.2 B3). `/visao` (why spending rose, with a budget tip) and `/ngansach <category> <amount>` (set this month's budget) are built (T58, §2.11.2 A3). `/dongy` and `/thoi` (answer a confirm card of the assistant by typing, T69, §2.11.4) are built. `/dubao` (T42, §2.11.2 A2), `/nhac` and `/tongket` (T53), `/sua` and the words `hoàn tác` / `khôi phục` (T59, A4) and `chia N` (T56, A5) are built too (§2.11.6).

**Unlinked chats** get: "Please link your account: open `<app>/bot` and send `/link CODE`" (in both languages). *Planned:* the reply also carries a one-tap link to the website (§2.10.3).

**Locked accounts:** when an admin locks the web account, its linked chats get "account locked" for every other message and button press (only `/start CODE` and `/link CODE` still answer "already linked"), and nothing is recorded.

**Budget alert:** after an expense draft is confirmed, the category's budget or the overall budget for that month, whichever is fuller, is checked. At ≥ 80 % or ≥ 100 % used, the bot adds a warning line, and on the web the Bot inbox shows a warning snackbar. The Dashboard lists category budgets past 80 % in its "Budgets to watch" banner (the overall budget has its own card).

## 2.5 Text parser rules (rule-based, no AI)

Input is one line per transaction (up to 10 lines per message). Text is lower-cased and **diacritics are stripped for matching only** (`phở` → `pho`), while the original text is kept as the note.

**Amount (required):**

| Written | Value (VND) |
|---|---|
| `45k`, `45 k`, `45 nghìn`, `45 ngàn`, `45ng` | 45,000 |
| `1tr`, `1 triệu`, `1m` | 1,000,000 |
| `1tr2`, `1tr25`, `1.5tr`, `1,5tr` | 1,200,000 / 1,250,000 / 1,500,000 / 1,500,000 |
| `150.000`, `150,000`, `150000`, `150000đ`, `150000 vnd` | 150,000 |
| bare number below 1,000, e.g. `phở 45` | 45,000 *(proposed: treated as thousands; the confirm message shows the value, so a wrong guess is caught)* |

**A year or month is not the amount.** A number written right after `năm` / `nam` that is a 4-digit year (1900–2099), or right after `tháng` / `thang` that is 1–12, is a date and never the amount: `thuê nhà năm 2026 36tr` → 36,000,000 and `ăn tối tháng 10 50` → 50,000 (the bare `50` is read as thousands). The words stay in the note. The number is still money when it carries a money unit (`tháng 10k`, `tháng 10 nghìn`) or thousands separators (`năm 2.026`). A line whose only number is such a date (`tiền nhà tháng 10`, `năm 2025`) has no amount: it is answered like any line with no number and nothing is saved. Every other number after `nam` / `tháng` is read as before, so `cắt tóc nam 50k`, `cắt tóc nam 50000` (`nam` also means "male"), `áo nam 2000k` and `gửi xe tháng 100k` keep their amounts. The flip side: a bare 1900–2099 after `nam` / `năm`, such as `cắt tóc nam 2000`, is read as a year, so that line has no amount; write `2000k` for money.

**More numbers are never the amount** (decision D9, the default of 2026-11-25; the owner may change it). A question about a period or a list carries numbers that are not money (`chi tiêu 7 ngày qua`), so these bare numbers are never the amount either, in the parser (bots, quick add, the Zalo correction) and in `classify` (§2.11.1), through one shared rule in `bot/period.js` (cases: `shared/fixtures/period.json`):
- right after `tháng` / `thang`, a 4-digit 2000–2099, a year (the 1–12 above is a month, and `năm` keeps its 1900–2099);
- right before `ngày`, 1–366, only when `ngày` is written with its accent (the NFC form of the typed word is compared, so a combining accent counts) or `qua` / `trước` / `nay` follows it: `chi tiêu 7 ngày qua` has no amount, while `trả 500 ngay` stays 500,000 ₫ (500 is no day count, and "ngay" alone means "at once");
- right before `khoản`, 1–50: `5 khoản chi lớn nhất`;
- right after `top`, 1–999 (up to three digits), only when `top` is the first word: `top 3 cafe`, while `crop top 120` stays 120,000 ₫.

As for the year and month above, only a bare number qualifies: a money unit, joined or apart (`7k ngày`, `7 k ngày`), or thousands separators make it money, and the words stay in the note. A line whose only numbers are these has no amount: it is answered like any line with no number and nothing is saved (`chi tiêu 7 ngày qua`, `đã chi gì tháng 9`, `chi tiêu năm 2025`). A line like `ăn 3 ngày 150k` keeps its amount, 150,000 ₫.

The amount is rounded to whole đồng and must be from 1 ₫ to 10^13 ₫. A line whose amount is 0 or above that ceiling counts as having no amount. If no line in the message has an amount, the bot replies with help text and examples. Otherwise it saves the lines it can read and names the line numbers it did not record. Lines after the 10th are ignored without a message (the web quick add says so).

**Type:** **income** if the line starts with `+`, or contains an income keyword (`lương`, `thưởng`, `nhận`, `salary`, `bonus`, `received`) or a keyword of an income category. Otherwise it's an **expense**.

**Category:** the longest keyword match across the user's categories of that type (e.g. `grab` → Đi lại, `phở` → Ăn uống). Otherwise the fallback category of that type: **Khác / Other** for expenses, **Thu khác / Other income** for income.

**Wallet:** matches an alias the user gave a wallet (e.g. `mm` on a MoMo wallet). After register the only wallet is **Tiền mặt / Cash**, with aliases `tm` and `cash`. Otherwise the user's default wallet if it is still active, else the oldest active wallet.

**Date:** `hôm qua`, `hqua`, `yesterday` → yesterday; `dd/mm` or `dd/mm/yyyy` → that date; otherwise now. All dates use the **Asia/Ho_Chi_Minh** time zone.

**Note:** the original line with the amount, wallet and date tokens removed.

Examples:

| Message | Draft |
|---|---|
| `phở 45k` | expense · 45,000 · Ăn uống · default wallet · now · "phở" |
| `grab 32k hôm qua mm` | expense · 32,000 · Đi lại · MoMo (if a wallet has alias `mm`) · yesterday · "grab" |
| `+lương 15tr` | income · 15,000,000 · Lương · default wallet · now · "lương" |
| `coffee 30k` | expense · 30,000 · Ăn uống (English keyword) · now · "coffee" |
| `thuê nhà năm 2026 36tr` | expense · 36,000,000 · Nhà ở · default wallet · now · "thuê nhà năm 2026" (the year is a date, not 2,026) |
| `ăn 3 ngày 150k` | expense · 150,000 · Ăn uống · default wallet · now · "ăn 3 ngày" (the 3 is a day count, not 3,000) |
| `chi tiêu 7 ngày qua` | no draft: the 7 is a day count, so the line has no amount (help text in chat, `NO_AMOUNT_FOUND` on the web quick add) |

## 2.6 Receipt photos (Qwen on our GPU host)

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** Claude Haiku 5.5 reads every receipt photo; Qwen, vLLM and the standalone service `agent/receipts/` are gone, and the photo goes to Anthropic. The picker rules below are unchanged and now live in `agent/receipt_picker.py`.

A local model, **Qwen3.5-2B** on vLLM on our own GPU host, reads receipts (no photo goes to a third party). Express sends every photo to the **agent service**, `POST /v1/receipt` ([04-backend.md §4.11](04-backend.md#411-assistant-agent-service-and-daily-cron-planned-211)), which answers the total, merchant, date and items; the model is asked once and a code step (`check_total`) shows a total only when it passes the rules below. **Qwen always reads receipts** (the owner's choice of 2026-11-30, which replaced decision D29 and the `RECEIPT_READER` switch): no setting picks the reader, the model gate of §2.11.4 does not apply to a photo, and there is no KIE fallback. The KIE reader's client code (`analyzeReceipt` and `receiptToDraft` in `services/receipts.js`, with `KIE_URL` and `KIE_API_KEY`) and the standalone Qwen service `agent/receipts/` that answers KIE's contract ([04-backend.md §4.8](04-backend.md#48-receipt-reader-client-servicesreceiptsjs-the-qwen-service-is-gone-t91), [06-deployment.md §6.6](06-deployment.md#66-receipt-service-retired-qwen-is-gone-kie-kept-as-the-rollback)) stay in the repository, but nothing calls them.

1. A photo arrives (Telegram, Zalo or web upload). The bot replies "Đang đọc hoá đơn… / Reading receipt…".
2. The API sends the image to `POST ${AGENT_URL}/v1/receipt` (JPEG/PNG, up to 10 MB, with `allowLlm: true` whatever the assistant switches say; a few seconds per photo, in the queue the assistant's questions share). It needs `AGENT_URL` and `AGENT_SECRET`.
3. **The reading method.** The rules below are the picker's. The standalone service `agent/receipts/` runs them over three reads of the photo (every call non-thinking, temperature 0, JSON-schema guided output); the agent's `/v1/receipt` makes the same four asks at once (the direct read, the line copy, the verbatim transcript and the printed numbers, each with its own prompt next to the image, temperature 0) and `check_total` applies the same picker rules and the same "is it printed" check to them (§2.11.4), so a total is shown only when a printed line names an amount to pay and a re-read prints it. One ask about everything at temperature 0.7 put the cash or the change in the total and garbled the labels (the five committed samples read 3 of 12 exactly; the four asks read 4 of 4 readable ones, the fifth blank).
   1. Three reads of the photo at once: a **direct read** (merchant, address, date, line items, `total_payable` or null), a **line copy** (every printed money line, its label copied as printed in the receipt's own language) and a **verbatim re-read** of all the text. The line-copy and direct-read prompts name no label words (no "subtotal, VAT, cash…"): a 2B model repeats the words of its prompt as labels and shifts the printed amounts onto them (once it named the cash "amount to pay"), so the copy's labels are a guess that the re-read, which holds the printed labels, is checked against.
   2. The **picker** (plain code) shows a total only when the reads agree, and leaves it blank otherwise: a blank costs the owner a few taps, a wrong amount becomes a draft. It matches labels without accents.
      - **Two reads must agree.** The direct read's `total_payable` must be the amount of a copied line whose label names a total, best first: an amount to pay ("cần/phải thanh toán", "khách cần trả", "tổng (cộng) tiền thanh toán", or a total that names what it holds: "tổng cộng sau VAT", "tổng tiền sau giảm giá", "total after discount"); a voucher's bare "số tiền"; a bare "tổng cộng", "total", "tổng tiền" (not "tiền hàng"), with or without a note that VAT is included; last, a "tổng…" or "total…" label that says more ("Tổng tiền đã thu"). No direct read, or no copied total line with that amount, means no total. A label we do not rank ("tổng", "thành tiền", "phải thu"…) names no total; the printed cash and change do not make it one. The amount in words ("số tiền bằng chữ") is the model's own conversion and never counts. The copy may put a label and its number on two lines in a row (a lone label line, then a number): they are read as one line.
      - **These lines are never a total**, whatever else the label says: change ("trả lại", "thối lại", "tiền thừa", "phải trả lại"), cash received ("khách đưa", "số tiền nhận", "khách gửi"), savings ("tiết kiệm"), debts and balances ("còn nợ", "số dư"), a figure marked as before VAT or a discount ("chưa VAT", "trước thuế"), goods subtotals, VAT, discount, points, item counts, and a total in another currency ("Total (USD)").
      - **Nothing in the copy disputes it.** Another total line of another amount, printed below it or labelled better, means the reads disagree: no total (the direct read does not pick between two total lines). The exception is the cash the figure was paid with (the figure plus a printed change).
      - **Nothing printed below it changes it.** A VAT or discount line below it that changes it gives no total, unless the paper shows it already holds them ("(đã bao gồm VAT)", "trong đó", a figure before VAT printed above that plus the VAT gives it, or it is what was paid: cash less change); so does any other money line of 1,000 VND or more that is not known to leave it alone (a delivery fee, a service charge, a surcharge, a rounding, an unknown label). Known to leave it alone: change, savings, debts, another currency, counts, the VAT or discounts just described, and cash, card or transfer that pays it in full. The direct read's total is never worked out from the figure plus VAT: it must be printed.
      - **The cash and the change can only rule out.** An amount that the re-read prints only next to cash-handed-over, cash-received or change words ("khách đưa", "tiền mặt", "trả lại", "cash", "change") takes that label, whatever the copy calls it, so it is never the total (the re-read pairs a label with an amount only on one line or two lines in a row; a block of labels followed by a block of numbers pairs nothing). A total line whose amount is also printed on a cash line gives way to a smaller total line of the same rank, unless the printed lines above the larger one add up to the difference (a service charge and a surcharge). With a change printed, the figure's cash (figure plus change) must be printed on a line that can be cash; else the figure is taken for the cash itself. The cash and the change never pick a total.
      - **The re-read can lend a total label to a label that names nothing** (the copy misread "cần" as "chờ"), only on the direct read's amount, when the re-read prints that amount next to total labels only and no copied line calls it cash.

   3. **No invented total.** On a torn receipt the model tends to make up a "Tổng cộng" equal to the item sum. So the chosen amount must be printed in a verbatim re-read: if the re-read shows it only as the goods subtotal ("Tổng tiền hàng", "Cộng tiền hàng", "Tạm tính"), there is no total; if the re-read does not show it at all, a second re-read of only the numbers must.
   4. Money is a whole number of VND from 1 to 10^13. Numbers on lines with a document number, date, phone number or tax code, dates, years and numbers with a leading zero are never the total.

   When no payable total is printed, or the reads do not settle it, `total` is `""` (the bot then asks for the amount). In the live checks that is what a sideways photo, a receipt whose total label is not in the list and a blurred photo often get; the rule is no wrong total, then as many right ones as possible. The photo is never written to disk or logged.
4. Mapping: total (the agent's integer of VND, final: not read again from the items) → amount; merchant → note; date → date (`dd/mm/yyyy`, else now); line items → `receipt.items` (rows that are really the total, the cash handed over or the change are left out); the category is guessed by matching keywords on the merchant and item names, else Khác/Other (*planned:* then the agent service may add a category suggestion, §2.11.4).
5. A draft is created and the bot shows merchant · total · category, plus the line count and whether the items add up to the total (`reconciliation`).
6. If the reader finds no total (`NO_TOTAL`), or cannot read the photo (`UNREADABLE`), the bot says so and asks the user to type the amount; the web answers 422 `RECEIPT_UNREADABLE`. If the agent service is unreachable, not configured, busy or takes longer than 60 s, the bot says the reader is not answering and asks for the amount; the web answers 503 `AGENT_UNAVAILABLE`, `AGENT_BUSY` or `FEATURE_NOT_CONFIGURED`. A user's reads are capped at 30 a day (§2.11.4): the next photo gets a line of its own in the bot and 429 `RATE_LIMITED` on the web. No other reader steps in, and a third-party AI is never used.

**Measured** on 16 receipts (tester photos and the 5 MC-OCR samples, 2026-11-25): Qwen read all 16 payable totals correctly (both torn ones as "no total"), KIE read 8. About 4–5 s per photo (all within 15 s) and about 11 GB of GPU memory.

## 2.7 Languages and themes

- **UI languages:** Vietnamese (default) and English. All UI strings live in `client/src/i18n/{vi,en}/<namespace>.json` (one namespace per feature, e.g. `dashboard`, `errors`). Numbers and dates are formatted with `Intl` (`vi-VN` / `en-US`, currency VND).
- **API errors** return a stable `code` (e.g. `WALLET_NOT_FOUND`) that the frontend translates; `message` is English for logs.
- **Bot replies** use the user's `language` (changeable with `/lang` or in Settings).
- **Default categories** have names in both languages; user-created categories have one name.
- **Themes:** light, dark, or system. The app bar button switches between light and dark (picking the OS scheme stores "system"); the full three-way choice is in Settings. The choice is stored in localStorage (instant) and in the user profile (follows the user across devices). Charts use theme colours.
- **Report language:** English.

## 2.8 Slide requirements checklist

| Slide requirement | How this project meets it |
|---|---|
| 1. React + Vite + React Router, ≥ 6 screens, responsive | 11 routes (§2.3); MUI breakpoints: drawer on desktop, bottom navigation and card lists on phones |
| 2. Context for login; Redux Toolkit or Zustand | `AuthContext` (user, access token, login/logout/refresh); Redux Toolkit store with RTK Query API slice + `uiSlice` |
| 3. Express REST, correct methods and status codes, error middleware | Resource routes in [04-backend.md](04-backend.md); 200/201/204/400/401/403/404/409/422/429/500; one `errorHandler` + `notFound` |
| 4. MongoDB + Mongoose, ≥ 3 related collections | 8 collections with `ObjectId` refs (transactions → users, wallets, categories; budgets → categories; …), see [03-database.md](03-database.md) |
| 5. Regular commits, README with run steps, no `.env` leak | One commit per feature step; README run guide; `.env` git-ignored, `.env.example` committed; GitHub push protection on |
| 6. Advanced: JWT, bcrypt, roles, deploy | JWT access + rotating refresh, bcrypt hashes, `user`/`admin` roles, live on Vercel + Atlas |
| Per-person feature with full add/edit/delete | Solo: README "Phân công" lists F1–F13 as one person's work, matching the commit history |

## 2.9 Build order for today's Vercel demo

Each step ends deployable, so there is always something to show.

1. **Skeleton live:** npm workspaces, `GET /api/health` reads from Atlas, and the SPA shows it on Vercel. This proves Vercel + Atlas + `vercel.json` first.
2. **Auth (F1):** register/login/refresh/logout, AuthContext, protected routes, seed admin.
3. **Core money (F2–F4, F13):** wallets, default categories seeded on register, transactions CRUD with filters, and the web quick-add box, so customers can track spending before any bot exists.
4. **Telegram bot (F7, F8 text):** link code, parser, draft → buttons → confirm.
5. **Zalo bot (F8 text):** same core, `ok`/`huy` confirm.
6. **Dashboard + budgets (F5, F6).**
7. **Receipts (F8 photo, F9, F10):** the bot inbox, and photos read by Qwen through the agent service (§2.6). KIE's Docker + Cloudflare Tunnel set-up was the first reader and is kept in the repository, but a photo no longer calls it.
8. **Admin (F11), i18n and theme polish (F12), sessions page.**
9. **One-tap linking and WhatsApp (§2.10, planned):** the new link card and `wa.me`/Zalo buttons first (no new platform needed to ship it), then linking from the chat with `/link`, then the WhatsApp adapter.
10. **Assistant and agent features (§2.11, built except T70 and T75):** Stage R (rules; needs the agent service but not the LLM) first, then Stage AI with the local model on vLLM (§2.11.7). Receipts are already read by Qwen (§2.6).
11. **Email codes (§2.12, built):** the mailer and verified sign-up first, then forgot password. Independent of §2.10 and §2.11, so it can ship before them.

## 2.10 One-tap linking and WhatsApp (planned)

**Why.** Linking a chat app must take as few steps as each app allows, the same way on all three, for real users, not only demo phones. D2AI Lab (`d2ai.ript.vn/ho-so`) links Telegram with a one-time deep link and "open Telegram and press Start"; F7 already does that for Telegram. The gaps: Zalo users type `/link CODE` by hand, and there is no WhatsApp bot.

**Decided.**
- WhatsApp goes through **Meta's WhatsApp Cloud API directly** (not a provider like Twilio, not an unofficial library). It is one more adapter behind the same bot core and webhook pattern as Telegram and Zalo, on Vercel.
- Linking works **from both ends**: start on the website (§2.10.2) or start in the chat (§2.10.3). Both use the existing `linkCodes` collection.

**Success looks like:** Telegram is linked in 1 tap + Start, WhatsApp in 1 tap + Send, Zalo in 1 tap + paste + send from the website, or 1 tap + Confirm when starting from any chat. No one has to read a code and type it.

### 2.10.1 Platform facts this design rests on

| | Telegram | Zalo Bot Platform | WhatsApp Cloud API |
|---|---|---|---|
| Open the bot with data in it | `t.me/<bot>?start=<payload>`: the bot receives `/start <payload>` after the user taps Start | No payload in the bot link, and the bot can't message first | `wa.me/<number>?text=<urlencoded>`: the chat opens with the text typed; the user taps Send |
| Buttons | Inline keyboard | None | Up to 3 reply buttons per message |
| Cost and limits | Free | Free Basic plan: 50 users per bot, 3,000 messages a month | Messages from users are free; the bot's replies are free up to 1,000 a month per business number (since 1 Oct 2026), then billed per message. The bot may reply only within 24 hours of the user's last message |
| Owner setup | BotFather | Zalo Bot Creator (phone app) | Meta app with the WhatsApp use case, a Meta business portfolio, a phone number not already on WhatsApp, an approved display name, a permanent (system user) access token, and a payment method once past the free replies |

### 2.10.2 Linking from the website (`/bot` link card)

Same button and code as F7 today; what changes is what the card shows once a code exists:

```
Link a chat app                                  code ABC123 · 9:41 left
( Telegram | WhatsApp | Zalo )        ← pick the app; the default is the first one not linked yet
[ ✈ Open Telegram ]   One tap, then press Start.
[ QR of the same link ]               ← for people on a computer: scan with the phone
→ "Linked ✓ Telegram · Anh" appears as soon as the bot redeems the code
```

| App | Button | What it does | Instruction line |
|---|---|---|---|
| Telegram | **Open Telegram** | Opens `https://t.me/<bot>?start=<CODE>` (as today) | One tap, then press Start |
| WhatsApp | **Open WhatsApp** | Opens `https://wa.me/<WHATSAPP_NUMBER>?text=%2Flink%20<CODE>` | `/link CODE` is already typed: tap Send |
| Zalo | **Copy & open Zalo** | Copies `/link CODE` to the clipboard (`navigator.clipboard.writeText`), then opens `ZALO_BOT_URL` in a new tab | Paste and send. If copying fails, the card says "Copy it yourself" and the `/link CODE` text stays visible and selectable |

- The QR code encodes the selected app's link. For Zalo the phone still needs the code, so the code stays large on screen.
- An app whose settings are missing on the server (its link is `null`) is left out of the picker.
- Unchanged from F7: 6-character code, 10 minutes, single use, 5 codes per user per 10 minutes, checking for the new link every 5 s while the code is live, and focus moving to the code.
- **API change:** `POST /api/chat-links/code` returns `{ code, expiresAt, links: { telegram, whatsapp, zalo } }` (each a URL or `null`) instead of `telegramDeepLink`. The client changes in the same PR.

### 2.10.3 Linking from the chat (`/link` screen)

1. A chat that is not linked sends anything except `/start CODE` or `/link CODE` (a wrong or expired code counts as "anything").
2. The bot creates a **claim link**: a random 32-character base64url token (24 bytes), 10 minutes, single use. It is stored in `linkCodes` as its SHA-256 with the chat's details (`chat: { platform, platformUserId, chatId, displayName }`) and no `userId`. Any older live claim link for the same chat is deleted first, so a chat has at most one.
3. The bot replies in both languages: the current "please link" text, plus "Or tap to link: `<APP_URL>/link?t=<token>` (valid 10 minutes)".
4. `/link?t=…` on the website: the page reads the token, removes it from the address bar (`history.replaceState`), and sends the user to log in first if needed (back to `/link` after login, token kept in memory/sessionStorage, not in the URL).
5. It calls `POST /api/chat-links/claim/preview { token }` and shows: "Link **Zalo · Anh** to **<your name> (<your email>)**? [Confirm] [Cancel]", with a warning above the buttons: "Only confirm if you just messaged the bot yourself. The chat you link can see your spending and record money in this account." Cancel goes to `/bot` and leaves the token to expire.
6. Confirm calls `POST /api/chat-links/claim { token }`. In one atomic update the token must be unused, unexpired and a claim link (has `chat`); it is marked used and a `chatLinks` row is created for the logged-in user.
7. The website goes to `/bot` with "Linked ✓ Zalo · Anh". The bot sends the chat "Đã liên kết với tài khoản <name>" in the user's language (the same text as `/link CODE` success).

**Threat and why the Confirm step:** a claim link links the chat that asked for it to whoever opens it, so it can be used for phishing. An attacker messages the bot from their own unlinked chat, sends the claim link to a victim, and if the victim confirms, the attacker's chat is linked to the victim's account: it can read `/today` and `/month` and create and confirm transactions there. The display name on the confirm screen comes from the chat app and can be faked, so it is not proof. It can't take over the web login. Mitigations: the explicit warning on the confirm screen (step 5); the 10-minute single-use token; and after a link made this way, the Bot inbox shows a notice "New chat linked from a chat link: **Zalo · Anh**. Not you? [Unlink]" until the user dismisses it, and the linked accounts list keeps the unlink button. Linking from the website (§2.10.2) has no such risk because the code starts in the logged-in account.

**API (both need login; tokens travel in the body, never in a URL the server logs):**

| Endpoint | Success | Errors |
|---|---|---|
| `POST /api/chat-links/claim/preview { token }` | 200 `{ platform, displayName }` | 404 `LINK_TOKEN_INVALID` (unknown, used or expired) |
| `POST /api/chat-links/claim { token }` | 201 `{ id, platform, displayName, createdAt, viaClaim: true }` | 404 `LINK_TOKEN_INVALID`; 409 `CHAT_ALREADY_LINKED` (that chat was linked meanwhile; the token is still spent) |

**Screen states:** loading; confirm; done (redirect); "This link has expired or was already used. Send any message to the bot to get a new one."; "This chat is already linked to an account." Both error screens have a "Go to Bot inbox" button.

### 2.10.4 The WhatsApp bot

- **Webhook:** `/api/webhooks/whatsapp`, subscribed to the `messages` field.
  - `GET` is Meta's setup check: if `hub.mode=subscribe` and `hub.verify_token` equals `WHATSAPP_VERIFY_TOKEN`, answer 200 with `hub.challenge` as plain text; otherwise 403.
  - `POST` must carry `X-Hub-Signature-256: sha256=<hex HMAC-SHA256 of the raw body with WHATSAPP_APP_SECRET>`, compared in constant time; otherwise 401 and nothing is processed. The HMAC needs the exact bytes Meta sent, but the global `express.json` in `server/src/app.js` parses every body before the routers run, and re-serialising `req.body` does not give the same bytes. So `app.js` changes the global parser to `express.json({ limit, verify: (req, res, buf) => { if (req.originalUrl.startsWith('/api/webhooks/whatsapp')) req.rawBody = buf } })` and the route signs `req.rawBody`.
  - Read `entry[].changes[].value`: `messages[]` are handled, `statuses[]` (sent/delivered/read) are ignored, and both still get 200 so Meta doesn't retry.
  - Duplicate deliveries create no second draft: the message `id` (`wamid…`) goes into `chatRef.messageId` like Telegram's and Zalo's `message_id`, and the unique chatRef index stops the copy. (As on the other platforms, a redelivered command may be answered twice.)
- **Incoming message → bot core message:** `platformUserId` and `chatId` are the user's **business-scoped user ID** (BSUID, `from_user_id` on the message / `user_id` on the contact). Meta omits `from` (the phone number) for users who adopted a WhatsApp username, so the phone number is never the key and is not stored. Replies are sent with the `recipient` field set to the BSUID; `displayName` is `value.contacts[0].profile.name`; `type: text` → `text.body`; `type: image` → photo by `image.id`; `type: interactive` with `button_reply` → a button press with `button_reply.id`. Other types (audio, sticker, location…) get the help text.
- **Sending:** `POST https://graph.facebook.com/<version>/<WHATSAPP_PHONE_NUMBER_ID>/messages` with `messaging_product: "whatsapp"`, `recipient_type: "individual"`, `recipient: <BSUID>` (no `to`: Meta reserves `to` for phone numbers, and BSUIDs must go in `recipient`), and either `type: "text"` or `type: "interactive"` with `interactive.type: "button"`. The Graph API version is one constant in the adapter. Long replies are split at 4096 characters.
- **Drafts:** each draft is sent as a button message (✅ Lưu, ❌ Huỷ, ✏️ Sửa) whose button ids carry the same action and draft id as Telegram's callback data, so the core's existing confirm/discard path is reused. ✏️ Sửa replies with `<APP_URL>/bot`.
- **Receipts:** `GET /<image.id>` with the access token gives a `url` valid for 5 minutes; download it with the same token and pass it to the receipt reader (§2.6) as with the other platforms.
- **Privacy:** the phone number is never stored (the key is the BSUID). The web shows the WhatsApp profile name, and admin stats count chats per platform without identifiers.
- Locked accounts, `/today`, `/month`, `/lang`, `/help` and budget alerts behave exactly as in §2.4.

### 2.10.5 Data, settings and setup

- Every closed list of platforms gains `whatsapp`: `chatLinks.platform`, `transactions.source` and `transactions.chatRef.platform` (Mongoose enums; without the last one every WhatsApp draft fails validation), the zod `source` filter in `server/src/routes/transactions.js`, and the platform/source lists of the admin stats in `server/src/services/admin.js`. The Bot inbox and Transactions show a WhatsApp source icon; admin stats count WhatsApp chats.
- `chatLinks` gains `viaClaim` (boolean, default `false`; `true` for a link made by a claim link) and `claimNoticeDismissedAt` (date or `null`). `GET /api/chat-links` also returns `viaClaim` and `claimNoticeDismissedAt`; the Bot inbox shows the "Not you? [Unlink]" notice for every link with `viaClaim && !claimNoticeDismissedAt`. `PATCH /api/chat-links/:id/claim-notice` (own links only, no body) sets `claimNoticeDismissedAt = now` → 204; 404 for another user's or unknown id.
- `linkCodes`: `userId` becomes optional and a `chat` sub-document is added. Exactly one of them is set: `userId` for a code made on the website, `chat` for a claim link made by the bot. Redeeming in the chat (`/link CODE`) only matches rows with `userId`; claiming on the website only matches rows with `chat`, so neither kind works in the other's place. The TTL index and the hash-only storage stay.
- New environment variables: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_NUMBER` (international format, digits only, for `wa.me`), and `ZALO_BOT_URL` (the bot's share link from Zalo Bot Creator). A platform with missing settings is skipped by the webhook-registration script and hidden in the link card.
- `docs/03` (collections), `docs/04` (endpoints and error codes), `docs/05` (link card, `/link` screen), `docs/06` (Meta setup steps and secrets) and `docs/07` (cases below) are updated in the PR that builds each part.

### 2.10.6 Acceptance checks

| Check | Proves |
|---|---|
| Link card: each app's button opens the right URL with the live code; the QR matches the selected app; an app with no settings is hidden | Website linking for all three apps |
| Zalo button: the clipboard holds `/link CODE`; with the clipboard blocked, the fallback text shows | Zalo linking never dead-ends |
| `/link CODE` from WhatsApp links the chat and the card shows "Linked ✓" within 5 s | `wa.me` prefill works end to end |
| Unlinked chat message → claim link; a second message → a new link and the first stops working | One live claim link per chat |
| `/link?t=` logged out → login → confirm screen → Confirm → linked; the chat gets the success message | Linking from the chat |
| A used, expired or code-type token at `/claim` → 404 `LINK_TOKEN_INVALID`; a chat linked meanwhile → 409 | Claim rules |
| WhatsApp webhook: bad signature → 401 and nothing stored; `GET` setup check with the right/wrong token → challenge/403; a status update → 200, nothing stored; the same `wamid` twice → one draft | Webhook security and idempotency |
| WhatsApp `phở 45k` → button message → ✅ → saved; ❌ → discarded; ✏️ → Bot inbox URL; a receipt photo → receipt draft | WhatsApp capture matches Telegram |
| A message without `from` (username user) links and captures by BSUID; no phone number is stored or returned | Identity and privacy |
| A claim link opened by someone else shows the warning; after Confirm the Bot inbox shows the "Not you? Unlink" notice | Phishing mitigation |

**Left to the builder:** component and file layout, i18n keys and the exact wording of the instruction lines (vi + en), how the button ids are encoded within WhatsApp's 256-character id limit, and the Graph API version pinned at build time.

## 2.11 Assistant and agent features

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** the model is Claude Haiku 5.5 only (not Qwen on vLLM), the model gate no longer asks vLLM, there is no monthly cap and no model picker; "nothing goes to a third-party model" no longer holds.

> **Status (2026-11-30).** Built: Stage R and Stage AI, that is the question rules, the agent service with its skills, the web drawer, the evening digest and the weekly and monthly reports, the early budget warning, recurring bills as drafts, the model layer behind `ASSISTANT_ENABLED` (default `false`) and the admin runtime switch, the typed query tool, the confirm cards (C3), and Qwen reading receipts through the agent service. Held: the assistant on WhatsApp (T70) and the category suggestion in chat and web (T75). Dropped by the owner on 2026-11-30: the receipt eval runner (T73), because Qwen always reads receipts and there is no Qwen-against-KIE comparison to run, and retiring KIE (T76), because the KIE code stays in the repository, unused. The text below is the design the cards were built from.

**Why.** Today the bots and the web only *record* money. The assistant answers questions about the user's own money ("tháng này ăn uống hết bao nhiêu?"), looks ahead (budget pace, bills due), messages first when something needs the user, and does small jobs on request (fix, undo, split a bill, set a budget). The feature ideas, alternatives and reviewer notes are in [09-agent-features.md](09-agent-features.md); its provider and backend parts (Claude, the Tool Runner, cost) are superseded by this section. The graph, skills, tools and embeddings follow the Energy Copilot of `github.com/dangnguyenducanh/environmental-text2sql-`. This section is the part to build.

**The rule everything follows.** The bot never saves or changes money data without the user's confirmation (a tap, `ok`, or a command the user types), and **every number in a reply comes from our code and MongoDB**: the guard rejects any digit that is not in the tool results. **Nothing goes to a third-party model** *(§2.14, planned: this holds for users on Qwen, the default; a user who picks Auto or Haiku 5.5 in the chat bar lets Anthropic answer)*. A typed amount is still parsed only by the rule parser (§2.5); the local model may read a receipt photo (the user confirms the draft) and may pick a category id from the user's own list.

**Decided** (design change of 2026-11-25: a local model instead of Claude). Each ⚑ is a recommendation: change it here before the build if you want otherwise.
- ⚑ **Model: `Qwen/Qwen3.5-2B`** (Apache-2.0, 2B parameters, vision-language, 262k native context) on **vLLM `0.31.0`** (pinned), served as `qwen3.5-2b`, **non-thinking mode only** (the model card warns that the 2B model loops in thinking mode). One model for questions, receipts and categories.
- ⚑ **Agent backend in Python:** FastAPI `0.162.5` + LangGraph `1.2.24`, with uvicorn `0.54.0`, pymongo `4.18.3`, the openai `3.59.0` client for vLLM's OpenAI-compatible API and sentence-transformers `6.3.0`. It copies the reference repo's graph shape. Not LangGraph.js inside Express: the model and the embedder are Python on the GPU anyway, and the reference repo is Python. Kept as the alternative: LangGraph.js in Express calling vLLM through the tunnel.
- ⚑ **The question engine moves into the agent service.** The skills, routing, typed query and templates of §2.11.3 are Python there, not `server/src/ask/`. Express keeps `classify` (§2.11.1, pure JS, rules unchanged) and forwards a question.
- ⚑ **Express stays the only public API.** It keeps capture (parser, drafts, `ok`/`huy`, buttons), `classify`, the plain commands (`/today`, `/month` …), every write, auth and the cron entry point. It calls the agent service server to server through a Cloudflare tunnel, like KIE today.
- ⚑ **Receipts:** read by Qwen through the agent service's `/v1/receipt` (§2.6: the agent's side is card T71, Express's is card T72). The owner chose on 2026-11-30 that Qwen always reads them: there is no `RECEIPT_READER` switch and no KIE fallback, so where the rest of §2.11 says `RECEIPT_READER`, "falls back to KIE" or the model gate for a receipt, read it as the older plan.
- ⚑ **Categorizer:** keyword rules first, as today. Only when they fall back to Khác/Other does the agent service suggest a category: the nearest one by embedding, and the LLM only on a near tie, choosing from the user's own category ids (§2.11.4).
- ⚑ **No AI opt-in and no admin grant.** They existed because data went to a third party; now it never leaves our machines. Kept: the Settings switch "Trợ lý" (on by default), the admin runtime switch, and per-user daily caps that protect the one GPU (§2.11.4).
- ⚑ **Embeddings: `BAAI/bge-m3`** (1024 dimensions, multilingual including Vietnamese), searched in memory in the agent service with hybrid ranking (lexical + vector, RRF), as the reference repo's `find_skills`. Atlas Vector Search is the upgrade path, not used now.
- ⚑ **Writes stay in Express.** The agent service reads the app's collections and writes only its own `agent*` collections, `receiptReads` and `pendingActions`. A write it proposes comes back in its response, and Express performs it through the same services as the web, after the user's confirm.
- ⚑ **Scope:** every call carries `userId` from Express (JWT or ChatLink). The LLM never sees or sets it (§2.11.3, tools).
- ⚑ **Hosting:** the team's GPU host (RTX 5880 Ada 48 GB), one compose project `sochitieu-agent` with `vllm`, `agent` and `tunnel`. vLLM is never exposed (§2.11.4).
- ⚑ **Channels:** web, Telegram, Zalo, and WhatsApp once §2.10 ships, each with its own daily cap, under the Zalo and WhatsApp quota guards of §2.11.6.
- ⚑ **Proactive messages are opt-in**, from one daily cron at about 20:00; Telegram gets them directly, Zalo only on the user's next reply, WhatsApp only within 24 h of the user's last message.
- ⚑ **Chat may change confirmed data only through typed commands or a confirm card** (`/sua`, `hoàn tác`, `/ngansach`, C3 cards). The bot may *prepare* a draft on its own (B3), never save one.
- ⚑ **A week is Monday–Sunday** in every reply, stated in the reply's period line.
- **Removed** with the earlier Claude design: the Anthropic key and SDK, the Tool Runner, the monthly and per-user spending caps, the AI opt-in and the admin grant.
- **Not in this spec:** savings goals (B5), Atlas Vector Search.

**Success looks like:** "tháng 10 thu bao nhiêu" typed anywhere never creates a transaction; the 8 starter questions in §2.11.3 get exact answers with vLLM stopped; the defense can flip the local model on and off without a redeploy and show the same numbers both ways; no request leaves our own machines.

### 2.11.1 Who answers what

The first match wins, in this order inside `handleMessage` (Telegram button presses are handled before all of it, as today):

| # | Incoming | Answered by |
|---|---|---|
| 1 | `/start CODE`, `/link CODE`, unlinked or locked chat | Rules, as today (§2.4, §2.10) |
| 2 | Photo | The receipt reader of §2.6 (Qwen, through the agent service's `/v1/receipt`) → draft → confirm |
| 3 | `/hoi <question>` | The agent service (§2.11.3), explicit. Built (T41, T50): on Telegram and Zalo the agent's answer; the help text when it is unset, down or busy and on any other adapter, and nothing is stored |
| 4 | Any other command (§2.11.6) | Rules / templates (B-tier reports through the agent service's pipeline skills) |
| 5 | Reserved words `ok`, `huy`, `hoàn tác`, `khôi phục` | Rules (drafts, A4 undo) |
| 6 | Everything else | `classify(text, { followUp })` → **question** → the agent service (§2.11.3) (built, T41 and T50: on Telegram and Zalo the agent answers, otherwise the help text; `followUp` is read from the chat's last answer), or **capture** → `createDrafts` as today |

**`classify` is a pure function in `bot/ask.js` (Express), no database, no model.** The first rule that fires decides:
1. Starts with `?` → question.
1b. The first word is the `/hoi` command (case, accents and the decomposed Unicode form ignored, as in §2.4: `/hoi`, `/Hỏi`, `/hoi@bot`) → question, even with an amount or on several lines. This is the explicit question command of router row 3, so the web quick add, which has no router and runs only `classify`, treats it like the bots (BUG-044, T81). `/hoiphở 45k` is one other word, not the command.
2. More than one non-empty line → capture.
3. Ends with `?` → question, even with an amount.
4. Last word `chưa`, `không` or `ko`, or `bao nhiêu` anywhere → question.
5. Time phrases, `top N`, `N khoản` and `N ngày` are taken out first (by `period.js`, with the never-amount rules of §2.5), so a year or month after `năm`/`tháng` or a day count is never an amount. Then an explicit amount in the remaining words (a money unit, joined or apart, like `45k`, `45 k`, `1tr2`; thousands separators; 5+ digits) → capture. A bare number of 1–4 digits is not explicit.
5b. A text with a `top N` (`top` is the first word) or an `N khoản`, and no other number left once rule 5 has taken the time phrases and counts out, not even a bare one → question (decision D10, the default of 2026-11-25; the owner may change it): "5 khoản chi lớn nhất tuần trước" and "top 3 cafe" are questions, not 5.000 ₫ and 3.000 ₫ drafts. "top 3 cafe 50" keeps its other number and is a capture.
6. A strong question marker (`bao giờ`, `khi nào`, `thế nào`, `tại sao`, `vì sao`, `tổng kết`, `so với`, `how much`, `why`; `sao` as the first or last word; `mấy` only with diacritics) → question. Weak cues (`top`, `tìm` with its accent, `còn lại`) count only at the start of a message that has no number left after rule 5, not even a bare one, so "tìm phở" is a question while "tim heo 50" and "crop top 120" stay captures.
7. `followUp` (an answer to a question went to this chat in the last 10 minutes, read from the chat's `agentTurns` rows with `trigger: chat`; the evening digest the cron asks for, `trigger: schedule`, is not one; always true in the web drawer) → question (decision D11, the default of 2026-11-25; the owner may change it). While `followUp` is true a bare number is not an amount, so everything that reaches this rule is a question: an explicit amount was already a capture at rule 5, and two or more lines at rule 2. "còn 3 tháng trước" and "phở 45" are questions then; with `followUp` false they are captures (a 3.000 ₫ and a 45.000 ₫ draft, as today), and "phở 45k" is a capture either way. On Zalo, "55k" alone still corrects a waiting draft inside the window, while a bare "55" there leaves the draft unchanged and is a question (TC-F14-107).
8. Anything else → capture (a bare number is still guessed as thousands; no amount → help text).

Ties lean to *question*: a capture read as a question saves nothing, while a question read as a capture creates money data. **On the web**, `POST /api/transactions/parse` runs the same `classify` (`followUp: false`) in the route, before the parser and without reading the user's categories or wallets, and returns `{ question: true, drafts: [], noAmountLines: [], truncated: false }`; QuickAdd's Enter then saves nothing. Built (T41): QuickAdd shows the non-clickable notice "Đây là câu hỏi" instead of the preview, and Enter, Save, Shift+Enter and "Open full form" do nothing (§5.10.2); built (T51): the notice is the chip "Đây là câu hỏi · Hỏi Copilot ›" that opens the drawer and sends the text.

**Agent service down, busy or not built yet:** a question gets the help text plus the plain commands (`/today`, `/month`; since T41 the help text also lists `/hoi`), and the web gets 503 `AGENT_UNAVAILABLE` or `AGENT_BUSY` (built, T48). Capture never waits on the agent service.

### 2.11.2 Rule-based features (no LLM)

None of these needs the LLM; they work with vLLM stopped. A1 and the B-tier reports run as **pipeline skills** in the agent service (§2.11.3); the rest live in Express.

| # | Feature | In chat | What it does | Built on |
|---|---|---|---|---|
| A1 | **Ask in plain Vietnamese** | any question, `/hoi` | Exact answer from the user's data, through the skills of §2.11.3. Every reply names the period and filter it used | the agent service |
| A2 | **Budget pace and month-end forecast** | `/dubao` | "Còn 900.000 ₫ cho 6 ngày → tối đa 150.000 ₫/ngày; theo nhịp này cuối tháng ≈ 8.520.000 ₫, vượt khoảng 29/11". Shown from day 5 of the month | new pure `pace({spent, limit, day, daysInMonth})` in `services/budgets.js`; `listBudgets()` adds it to every budget, so `/month`, the confirm warning line and a Budgets page chip show the same number; the agent's `get_budget_pace` tool uses the same formula |
| A3 | **Why did I spend more** | `/visao`, "sao tháng này tiêu nhiều vậy" | The 3 categories that changed most against the same days last month, unusual rows (> 3× the category's 90-day median), and one tip from a fixed numbered rule list (R2 category spike, R3 pace over budget, R5 top category without a budget) with an action button (built, T58): on Telegram `[Đặt 750.000 ₫]`, whose tap **only asks** (decision D24, below); on Zalo the text ends with the `/ngansach` line to type; in the web drawer a link to /budgets | skill `giai_thich_tang_chi` (tools `compare_periods`, `find_unusual`, `pick_tip`; built, T57); `/visao`, `/ngansach` and the tip's confirm step built in T58 (below); `compareRange()` in Express for the Dashboard |
| A4 | **Fix or undo from chat** | `/sua <changes>`, `hoàn tác`, `khôi phục` | `/sua` edits the waiting draft, or else the transaction this chat confirmed in the last 15 minutes. `hoàn tác` deletes the last one confirmed (restorable with `khôi phục`). Not "sửa …" without the slash: "sửa xe 150k" is a real expense | `updateTransaction`, `deleteTransaction`, `restoreTransaction`; new `chatLinks.lastConfirmedId` |
| A5 | **Split the bill** | `cơm 1tr2 chia 4`, or `chia 3` alone | Amount = ceil(total ÷ N ÷ 1000) × 1000, note gets "(1.200.000 ₫ ÷ 4)". `chia N` alone divides the waiting draft (receipt drafts too). N from 2 to 50 | one parser rule, applied before `findAmount()` |
| A6 | **Draft check** | (on every draft) | Up to 2 extra lines on the draft: an amount ≥ 5× the category's 90-day median (needs ≥ 5 samples; 3× when the amount was guessed), and the same amount + category drafted in the last 10 minutes | `draftHints()`; the quick-add preview gets the same `hints` |
| A7 | **Learns your words** | tap a category on a fallback draft | When the parser fell back to Khác/Other, the bot offers the top 3 expense categories; the tap moves the draft and adds the note's first word to that category's `keywords` (skipped if another category owns it). On Zalo, type the category name. When the agent service is up, its suggestion (§2.11.4) is offered first, and a tap also stores a hint in `agentMemory` (the agent's side is built, T74: `/v1/categorize` and the event that runs `remember`; Express's side is not) | `$addToSet` on `categories.keywords`; tool `remember` |
| B1 | **Evening digest** (opt-in; built, T53) | `/nhac toi\|tuan\|tat`, `/tongket` | Today's spending, drafts still waiting (sent again with working buttons; a recurring-bill draft not yet shown is not one of them, B3), the daily budget limit from A2, and the logging streak. A quiet day sends nothing; a day with nothing logged gets one line. `weekly` users get no digest but, like `daily` users, the recurring-bill drafts of B3 (D25) | skill `ban_tin_toi`, cron engine below |
| B2 | **Early over-budget warning** (built, T61) | (in the digest) | From day 5, when the projection is ≥ 110 % and usage is still < 80 %: two lines at the top of the evening digest, ‟Ngân sách "Ăn uống" mới dùng 46% sau 11 ngày, nhưng theo nhịp này cuối tháng ≈ 5.045.000 ₫ / 4.000.000 ₫ (vượt khoảng 24/11). Để vừa: tối đa 113.000 ₫/ngày trong 19 ngày còn lại.” At most one per budget per ISO week, and at most 3 an evening. `daily` users only (D21): a `weekly` user has no evening digest, so no B2. It counts as digest content on an otherwise quiet day | `earlyWarnings()` in `services/budgets.js` over `pace()`, added to the digest by the cron (not the agent: its role cannot read `notices`, which remembers the week) |
| B3 | **Recurring bills → draft on the due day** (built, T62) | `/dinhky` | Groups 180 days of confirmed expenses by the note's first 2 words (≥ 3 times, ≥ 6 days apart); confidence = 0.2 + 0.4·min(n/10, 1) + 0.4·clamp(1 − CV). The day before it is due, at confidence ≥ 0.7 (≥ 0.85 on Zalo), the cron creates a **draft** in one chat only; the user confirms it. Only `daily` and `weekly` users (D25); the draft cannot be reached from chat until it was shown | `detectRecurring()` in `services/recurring.js` (Express); `chatRef.messageId = rec:<date>:<key>` makes a rerun a no-op |
| B4 | **Weekly and monthly report** (built, T61) | `/tuan`, `/thang`, `/chep`, `/dunggoiy` | Sunday evening: `tong_ket_tuan`. Day 1: `tong_ket_thang` about the month that ended, with the new month's suggested budgets (median of the last 3 months, rounded up to 50.000 ₫) and, on Telegram, [Chép T11] [Dùng gợi ý] under it; on Zalo the user types `/chep` or `/dunggoiy`. Sent to `daily` and `weekly` users. Same skills as chat, so chat and cron say the same thing | skills; `copyBudgets()`, `createBudget()` (skip 409) and `suggestBudgets()` (same numbers as the agent's `suggest_budgets`) in Express |

**Same numbers in JS and Python.** `pace()`, `compareRange()`, the period rules and `money()` exist in Express and in the agent service. ⚑ One shared fixture file of cases is run by both vitest and pytest, so the Dashboard, `/month` and the assistant never disagree. `shared/fixtures/compare-range.json` exists (T43: vitest on the server and the client read it; the agent service's pytest reads it when that service is built). So does `shared/fixtures/suggest-budgets.json` (T61): the rounding rule and whole scenarios for the suggested budgets of B4, read by vitest for `suggestBudgets()` (`services/budgets.js`) and by pytest for the agent's `suggest_budgets` tool (the two matched with no change to the tool).

**`/visao`, `/ngansach` and the tip's confirm step (built, T58; decision D24, the default of 2026-11-25; the owner may change it).** `/visao` is a chat turn that names `giai_thich_tang_chi` (a command: it never counts against the daily question limit, D16), under the same allowlist, Zalo quota guard, agent-down and duplicate rules as `/tuan`; what follows the word (`/visao tuần này`, `/visao ăn uống`) is sent as the turn's text, so it can narrow the period or the category. The answer is one message within 1,500 characters. **One tap on a tip never writes.** The tip's card `{kind: 'budget_tip', categoryId, limit}` is checked before it is shown (one of the user's own expense categories, a whole limit from 1 ₫ to the 10¹³ ₫ ceiling; otherwise the text goes alone). Telegram: the button `[Đặt 750.000 ₫]` carries `b:<categoryId>:<limit>` (at most 41 bytes; Telegram allows 64); its tap checks that the category is the presser's own, writes nothing, and answers with a question naming the category, the month, the new limit and, if a budget exists, the old one, with `✅ Đồng ý` (`ba:<YYYY-MM>:<categoryId>:<limit>`, at most 50 bytes) and `✖️ Thôi` (`bn`). Đồng ý carries the month it was asked for (an old button never changes another month), checks the owner again and writes through `setBudget()`, the service behind `/ngansach`; Thôi writes nothing and says so. Pressed twice, Đồng ý leaves one budget with that limit and the second reply says it is already so. Zalo has no buttons: the text ends with `Để đặt ngân sách này, gõ: /ngansach Đi lại 750000`, and typing it is the confirmation. The web drawer shows a link to the Budgets page under a `budget_tip` answer and nothing that writes. **`/ngansach <category> <amount>`** (Express only, no agent) sets this month's budget for one of the user's own expense categories: the category is its name without case, accents or Unicode form (the user's own name or either default name, never an income, deleted or another user's category), the amount is read by the parser (`150k`, `1,5tr`, `2.500.000`; the last amount written, at most 10¹³ ₫). A typed command writes at once and the reply says what happened: created with the limit, changed from the old limit to the new one, or already that limit (`setBudget()`: `createBudget()`, and on `BUDGET_EXISTS` `updateBudget()`). No category, no amount or an unreadable one changes nothing and says how to use it. Notes and receipt merchants are saved in NFC (model setters; no migration, so rows saved before T58 keep their form).

**Cron engine (B tier).** `vercel.json` gets one cron `0 13 * * *` (20:00–20:59 Vietnam time; Hobby runs it once a day, production only, no retry) calling `GET /api/cron/daily` with `Authorization: Bearer ${CRON_SECRET}`, checked with the existing `sameSecret()`. One sequential loop over opted-in users: Express calls the agent service with `trigger: schedule` and the skill (`ban_tin_toi`, `tong_ket_tuan`, `tong_ket_thang`) and sends the reply. A `notices` collection, unique on `(userId, kind, key)`, gets a row *before* each send, so a double fire sends nothing twice. Every Zalo and WhatsApp send adds to `channelUsage {platform, month, sent}` (Zalo built in T49, WhatsApp with T70); proactive Zalo sends stop at 2,000 a month. A user linked on several apps gets proactive messages on Telegram only. Admins get `POST /api/admin/cron/daily` ("Chạy ngay") for the demo, because crons don't fire locally.

**Built (T53): the cron, `notices` and the evening digest.** `vercel.json` has the cron; `CRON_SECRET` is optional (unset, `GET /api/cron/daily` answers 401 to everyone, so deploying without it is safe). `GET /api/cron/daily` and the admin `POST /api/admin/cron/daily` run `services/cron.js` and answer only the counts `{ users, sent, pending, stored, skipped, failed }`, never a name, a text or a figure.
- **One sequential loop** over active (unlocked) users whose `notify` is `daily` or `weekly` (a user with no `notify` in the database, saved before the field existed, counts as `off`). A Vercel function has 300 s and a turn up to 25 s, so a night with a slow agent reaches about a dozen users; a user it did not reach has no row, and the admin button catches them up.
- **Per user:** skip an existing notice; take the text from the agent (`trigger: schedule`, skill `ban_tin_toi`, the user's own chat as channel and thread); a failed turn writes no row and the loop goes on; an empty text writes and sends nothing; otherwise insert the `notices` row (`kind: digest`, `key` the Vietnam date, `text` the whole text) and only then send. A **new `requestId` per run**: notices alone prevents double sends, and a fixed id would let an earlier quiet run block the evening digest.
- **Where it goes:** Telegram directly, then the waiting drafts the digest lists, sent again with ✅ / ❌ that work (this user's own drafts only); a user on several apps gets Telegram only. **Zalo only:** nothing is sent; the row is `pending` and the text goes out with the user's next text reply, once, while the `proactive` guard allows (under 2,000 Zalo messages a month), one pending notice per reply, oldest first. **WhatsApp only:** the row and nothing else (no send, no drafts) until T70. **No chat:** the row, which the web shows on the next visit (built, T55, §2.11.6).
- **Decision D21** (default taken 2026-11-25; the owner may change it): `daily` = the digest each evening (with the early over-budget warning, T61) plus the weekly and monthly reports (T61); `weekly` = the weekly and monthly reports but no evening digest, so no early warning; recurring-bill drafts (D25, built, T62) go to daily and weekly users alike. So a `weekly` user gets no digest on a weekday.
- **Decision D22** (default taken 2026-11-25; the owner may change it): no digest or report message is longer than 1,500 characters, and Zalo is never split. The text is cut at a line end to fit (a first line longer than the limit is cut hard). On a Zalo ride-along it is fitted into the room left after the reply, so the combined message stays within 1,500; if not even its first line fits, it stays pending for a later reply. What a cut drops is not kept (the row keeps the whole text).
- **Decision D16:** `/tongket` is a command and does not count against the daily question limit; its turn is a chat turn that names the skill (as T45 marks a command).

**Built (T61): the early warning (B2) and the weekly and monthly reports (B4).** In `services/cron.js`; the run asks the agent for each message a user is due, each with its own request id (`cron:<run>` for the digest, `cron:<run>:week`, `cron:<run>:month`), and one that fails does not stop the others.
- **B2 is added by Express, not asked of the agent** (the agent's role cannot read `notices`). For a `daily` user the cron lists this month's budgets with `pace()` and keeps those from day 5 whose projection is **at least 110 %** of the limit while the usage is **under 80 %** (exact figures, not the rounded percent: exactly 80 % is the confirm warning's), minus those already warned about this ISO week. The notice `kind: pace`, `key: pace:<budgetId>:<ISO week>` (the Vietnam week, Monday to Sunday, numbered by the year of its Thursday: 29/11/2026 is `2026-W48`, 1/1/2027 is `2026-W53`) is the memory: a text-less row, written right after the digest row and before the send, so the web banner never shows it, and the warning text is part of the digest row. At most 3 warnings an evening, the one heading furthest over first; the others stay unmarked for a later evening. The warning lines go **first** in the digest, so the 1,500-character cut (D22) never takes them. On a day the agent has nothing to say they are the whole digest (the digest row then holds only them, and the day's digest is sent). They exist only inside a digest the agent answered: with the agent down nothing is written, and the next run sends them.
- **The weekly report (Sunday, Vietnam time)** is the turn `tong_ket_tuan` for every `daily` and `weekly` user, notice `kind: week`, `key` the ISO week. **The monthly report (day 1)** is `tong_ket_thang` with `month` the month that just ended (1 January → December of the year before), notice `kind: month`, `key` that month. A day 1 that is a Sunday sends the digest, the weekly and the monthly report, in that order, each once. An empty text writes and sends nothing; a notice that exists is skipped before the agent is asked. Delivery is the digest's (Telegram directly; Zalo `pending` on the next reply, oldest first; no chat or WhatsApp a row only), cut at a line end within 1,500 characters (D22).
- **The monthly report's buttons (Telegram):** `[Chép T11]` (`bc:<month>`) and `[Dùng gợi ý]` (`bs:<month>`), `<month>` being the month that began (`bc:2026-12`). The data carries the month, so a tap acts on the report it is under. `[Chép T11]` is `copyBudgets()` from the month before into `<month>`; `[Dùng gợi ý]` is `suggestBudgets()` for `<month>` (the median of its last 3 months, rounded up to 50.000 ₫, a limit never above 10^13) and one `createBudget()` each, skipping a 409. A budget that exists is never changed, and the reply says what was created: "Đã tạo 4 ngân sách cho 12/2026 (ngân sách đã có giữ nguyên)." The result is a new message and the buttons stay: a second tap says there is nothing left to do. A double tap creates each budget once (the unique index; `copyBudgets()` inserts unordered and counts only what it made). A locked or unlinked chat's tap only stops the spinner.
- **Commands (Vietnamese only, read without case or accents).** `/tuan` and `/thang` are chat turns that name their skill (`tong_ket_tuan`, `tong_ket_thang`; the text is `/tuan` or `/thang`, what follows is ignored): commands, so decision D16 applies and they do not count against the daily question limit. They are an `other` reply for Zalo's quota (answered up to 2,850 messages a month, with no assistant guard), one message cut at a line end within 1,500 characters, and with the agent unset, down or busy the reply is the help text. They report this week or this month **so far** (compared and suggested as in §2.11.3); on Telegram `/thang` carries the same two buttons, for next month's budgets. `/chep` and `/dunggoiy` are Express's own (no agent call) and act on **this month**: `/chep` copies last month's budgets into it, `/dunggoiy` creates the suggestions for it. The four are in `/help` in both languages.
- **Built (T62): recurring bills become drafts (B3).** `detectRecurring(rows, now)` in `services/recurring.js` is a pure function over confirmed expenses; `recurringBills(userId)` reads the last 180 days and runs it. Rows are grouped by the first 2 words of the note (letters and digits, no case, no accents, so "Tiền nhà, t12" and "tien nha t9" are one group; a note with no letter is in none). A group is a bill from **3 occurrences, on average 6 or more days apart**. `confidence = 0.2 + 0.4·min(n/10, 1) + 0.4·clamp(1 − CV)`, **CV being the standard deviation of the gaps in days over their mean** (the spec does not say; the gaps decide when the next one comes, so they decide how sure it is), computed with Vietnam calendar days. The amount is the median (of an even number, the middle of the two, rounded); the wallet and the category are those of the latest row; the name is the latest note's first 2 words. **The next date** is the latest date plus the rounded average gap, except that a bill about a month apart (an average of 27 to 34 days) falls on the same day of the next month (the 31st clamps to the month's last day), so rent paid on the 1st stays on the 1st. The findings come back most confident first.
  - **The cron** (after the digest and the reports, for every user in its loop, so `daily` and `weekly` users and nobody with reminders off; **decision D25**, the default of 2026-11-25; the owner may change it) makes a draft for each bill whose next date is **tomorrow** and whose confidence is at least 0.7 (**0.85 on Zalo**, where the draft costs a message of the 3,000 and has no buttons). It needs **no agent**: with `AGENT_URL` unset the digest is skipped and these drafts are still made and sent. The draft goes to **one chat**, the user's first of Telegram, Zalo (WhatsApp-only users are skipped until T70; a user with no chat gets none): an expense of the median amount, the latest row's wallet and category, the bill's name as its note, dated the due day, `source` the chat's platform, `chatRef { platform, chatId, messageId: rec:<due date>:<key> }` (`<key>` the 2 words without accents, joined with `-`: `rec:2026-12-01:tien-nha`). **A rerun makes no second draft**: before creating, the cron looks for any row of the user with that `messageId` (in any chat, saved, discarded or still waiting), so a changed chat, a saved bill and a discarded one are all left alone; a bill whose wallet is archived or deleted, or whose category is deleted, is skipped (no fallback). No `notices` row is written; the counts of the run have one result per bill due (`sent`, `pending`, `skipped`, `failed`) and nothing for a day with no bill due. The cron never saves, and a draft has no effect on a balance until the user's tap or "ok".
  - **A draft the user has not been shown must not be reachable from chat** (decision D25). The cron makes it with `undelivered: true` (a flag of `transactions`, never part of the API) and `pendingDraft()` leaves it out, so "ok", "huy", Zalo's lone-amount correction ("55k"), `/sua`, a lone "chia N" and T60's typed category name act on nothing of it, and a digest never sends it again. The flag is cleared when its text was **sent successfully**. **Telegram:** sent at once as a draft with ✅ / ❌ under a line saying why ("🔁 Ngày mai bạn thường chi "tiền nhà". Nháp sẵn, kiểm tra rồi lưu nhé:"); a failed send keeps the flag (the run counts `failed`), the draft stays out of chat's reach, the web Bot inbox lists it as every draft, and the cron does not send it again. **Zalo:** nothing is sent first; the draft is `pending` and goes **after the reply** to the user's next text message, one per reply, oldest first, while T49's `proactive` guard allows (under 2,000 Zalo messages a month; the same message is answered first, against the drafts already shown, so its "ok" never saves the draft that follows it). Once shown, the draft is what "ok" acts on, unless a draft the user had already seen is waiting: that one stays first and its reply names this one ("⏭️ …").
  - **`/dinhky`** is Express's own (no agent) and lists the bills with confidence at least 0.7, at most 8, most confident first, one line each: "Tiền nhà ~3.500.000 ₫ · ~31 ngày/lần · lần tới ~01/12 · tin cậy 0,79 (5 lần)". With reminders off it ends by saying that drafts come only after `/nhac toi` or `/nhac tuan`; with them on it says the draft comes the evening before; with nothing found it says what a bill needs. A bill the user stopped paying is still listed, with a next date in the past, until its rows are 180 days old (no "stopped" rule yet). An `other` reply for Zalo's quota; it is in `/help` in both languages. The replies to `/nhac toi` and `/nhac tuan` and the Settings text of both choices say that recurring-bill drafts come with them.

### 2.11.3 The question engine (skills, rules first)

The engine lives in the **agent service** (Python, FastAPI + LangGraph), not in Express. Pipeline skills answer by rules; the LLM is used only where the tables below say so. Express's `services/agent.js` sends every question, confirm reply and scheduled report to one endpoint of the agent service, with `Authorization: Bearer ${AGENT_SECRET}`:

`POST /v1/turn { trigger: chat|confirm|schedule|event, userId, channel, threadKey, requestId, text?, actionId?, skill?, language, today }` → `{ route: rules|agent, text, facts[], sources[], action?, followups[], card?, steps[], timingsMs }`

The bots, the web drawer and the QuickAdd chip use the same call. Time budget: 25 s in chat, 40 s on the web. `today` is the Asia/Ho_Chi_Minh date. **Idempotency:** `requestId` is the chatRef `(platform, chatId, messageId)` or the web `requestId`, unique per user in `agentTurns`, so a redelivered webhook or a double click answers once.

**The graph** (one compiled LangGraph `StateGraph`, after the reference repo's `copilot_graph`):

```
ingress → load_context ─┬─ chat ───────→ rewrite_question → recall_memory → find_skills ─┐
                        ├─ schedule / event ──────────────────────────────→ decide ←─────┘
                        ├─ confirm ───→ act                                 decide ⇄ act
                        └─ declined / expired ─→ generate_answer
   … → generate_answer → guard_output → suggest_followups → save_turn
```

| Node | LLM? | What it does |
|---|---|---|
| `ingress` | no | Input guard: length ≤ 500, strips control characters, checks the daily cap and the runtime switch |
| `load_context` | no | User, language, categories, wallets; the last 6 turns of this thread (`agentTurns`, short-term memory); a pending action when the message confirms or declines one |
| `rewrite_question` | rules first, LLM only for a follow-up | Links words to the user's categories and wallets (accent-folded lexicon), resolves dates with `period.py` (same rules as `period.js`: "hôm qua", "tuần trước" Mon–Sun, "tháng 10", "20/11"), and turns a follow-up ("còn tháng trước?") into a standalone question: the model is asked, and the rules judge what it wrote (it must name the categories and wallets and the period the user's words named, and without a period of theirs it must keep the previous answer's); a rewrite that is the follow-up itself or that loses one of them is asked once more, sampled (temperature 0.7), and a second no-good answer leaves the words as typed |
| `recall_memory` | no | Embeds the standalone question once; reads the user's long-term memory rows (`agentMemory`) with cosine ≥ 0.6 |
| `find_skills` | no | Hybrid search over the enabled skills; returns the top 3 with scores and `retrieval: direct`, `choose` or `none` |
| `decide` | only for `choose` and agent-mode skills | Picks the skill among the top 3 and fills the tool arguments as **guided JSON** (enums = the user's category and wallet ids, the skill's allowed periods). A pipeline skill needs no LLM |
| `act` | no (LLM only inside `read_receipt`) | Runs the tool calls: preset args over LLM args → pydantic validation → handler with a timeout; at most `max_steps` (4) rounds of decide ⇄ act. A write tool only creates a `pendingActions` proposal |
| `generate_answer` | template, or LLM wording | Templates (vi/en) for cards, no data, failures and every pipeline skill, with a sources line, e.g. "Nguồn: So sánh cùng kỳ 11/2026". The LLM only phrases agent-mode answers, writing `[[factId]]` placeholders that our code fills |
| `guard_output` | no | The guard of §2.11.4. A failure → the template answer |
| `suggest_followups` | no | The skill's `followups` (2–3 chips) |
| `save_turn` | no | One `agentTurns` row with the steps, timings and tool calls |

**Routing = `find_skills` + `decide`.**
- `find_skills` ranks every enabled skill twice: lexically (accent-folded triggers and keywords; a pair of question phrase + linked entity is decisive, e.g. `bao nhiêu` + category → `chi_theo_danh_muc`, `còn bao nhiêu` + wallet → `so_du_vi`) and by vector cosine of the bge-m3 embeddings. The two lists are fused with reciprocal-rank fusion (RRF, k = 60). One clear winner (score gap ≥ 0.15, or an exact trigger) → `direct`; several close → `choose`; nothing → `none`. A `none` whose words are only a category of the user's and a period they named ("ăn uống tháng này") is `direct` for `chi_theo_danh_muc`, with no model: that is what such a question asks. A question with any other word, or with no period, is not read that way (T66 after the review of B4; `lexicon.only_names`).
- `decide`: `direct` with a pipeline skill runs it without the LLM. `choose` asks the LLM to pick among the top 3. With the LLM off, `choose` asks back with numbered options instead (buttons on Telegram and WhatsApp; reply `1`–`3` within 10 minutes on Zalo; a bare `1`–`3` after that, while the chat's last ask-back expired less than 24 h ago, gets "Câu hỏi đã hết hạn, hãy hỏi lại" and never reaches `createDrafts` or the Zalo amount correction). `none` goes to `hoi_tu_do` when the LLM is on, else the help text with 3 example questions *(§2.14.3, planned: the model then chooses between `hoi_tu_do` and the small-talk skill `tro_chuyen`)*.
- Required slots come from the linking or the skill's default. A linked filter the skill doesn't accept is not dropped silently: the reply adds "Bỏ qua điều kiện: …".

**Skills** (`agentSkills`, seeded from `agent/skills/*.yaml` and synced on start; system skills have `userId: null`). Stage R ships the first 8; the next 3 follow A2/A3; the two agent-mode skills come with Stage AI (§2.11.7).

| Skill | Mode | Triggers | Tools (in order) | Example |
|---|---|---|---|---|
| `thu_chi_ky` | pipeline | chat | `get_period_summary` | "hôm nay tiêu bao nhiêu?", "tháng 10 thu bao nhiêu" |
| `tong_ket_tuan` | pipeline | chat, schedule (Sun) | `get_period_summary`, `get_category_totals`, `get_budget_pace` | "tổng kết tuần trước", `/tuan` |
| `tong_ket_thang` | pipeline | chat, schedule (day 1) | `get_period_summary`, `get_category_totals`, `get_budgets`, `suggest_budgets` | "tổng kết tháng 10", `/thang` |
| `chi_theo_danh_muc` | pipeline | chat | `get_category_totals` | "tháng này ăn uống hết bao nhiêu?" |
| `so_sanh_ky` | pipeline | chat | `compare_periods` | "tháng này so với tháng trước?" |
| `top_khoan_chi` | pipeline | chat | `list_transactions` | "5 khoản chi lớn nhất tuần trước" |
| `so_du_vi` | pipeline | chat | `get_wallet_balances` | "momo còn bao nhiêu?" |
| `ngan_sach_con_lai` | pipeline | chat | `get_budgets`, `get_budget_pace` | "ngân sách ăn uống còn bao nhiêu" |
| `du_bao_cuoi_thang` | pipeline | chat (free text and the web drawer) | `get_budget_pace` | "cuối tháng tiêu hết bao nhiêu". The chat command `/dubao` is Express's own reply (decision D13, T42); the two agree through `shared/fixtures/pace.json` |
| `giai_thich_tang_chi` | pipeline | chat | `compare_periods`, `find_unusual`, `pick_tip` | `/visao`, "sao tháng này tiêu nhiều vậy" (built, T57) |
| `tim_giao_dich` | pipeline | chat | `search_transactions` | "tìm phở", "đã mua gì ở Circle K tháng này" (built, T57) |
| `hoi_tu_do` | agent | chat | any read tool + `query_transactions`, ≤ 4 steps | a question no pipeline skill fits |
| `de_xuat_thao_tac` | agent | chat | read tools + `propose_action` | "đặt ngân sách ăn uống 3 triệu" |
| `ban_tin_toi` | pipeline | schedule (20:00); a chat turn that names it (`/tongket`) | `get_period_summary`, `list_drafts`, `get_budget_pace`, `get_streak` | B1 digest (built, T52; not found by a question, see below) |
| `ghi_nho` | pipeline | event (an A7 tap) | `remember` | what the user confirmed by tapping a category (built, T74; never found by a question, never answers anyone, no follow-ups: see "Category suggestion" below) |

**Scheduled turns and the evening digest (built, T52).** A `trigger: schedule` turn names its skill and goes `load_context → decide`, skipping `rewrite_question`, `recall_memory` and `find_skills`; it is never capped and never counts against the question cap (§2.11.4). `tong_ket_tuan` and `tong_ket_thang` give the same text by schedule and by chat for the same day and `month`; on day 1 the cron sends the month that just ended as `month`, so the report is about it and suggests the new month's budgets. `ban_tin_toi` is run by name only, by the cron or by a chat turn that names it (`/tongket`, the same text, a command): it has `searchable: false`, so no free question lands on it and the help text never offers it. It runs its four tools (today is its period) and says one of three things:
- **The digest:** today's expense, income and net; the waiting drafts (a count, then one line each, the 20 newest); A2's daily limit and month-end line for each budget (from day 5); and the logging streak. The ids of the drafts it lists come back in `card: { kind: 'drafts', ids }`, so Express sends them again with buttons. Any skill that runs `list_drafts` returns that card.
- **One nudge line** when nothing is confirmed today and no draft waits (no facts, no card).
- **Nothing**, an empty `text`, when something is logged today but there is no expense, no waiting draft and no budget pace line. A waiting draft always counts as something to say. A turn with an empty text keeps no `answer` on its `agentTurns` row, so it is not an answer that went to the chat (T50's follow-up check reads that field).

The streak is the run of Vietnam days, each with at least one confirmed row (a draft or a deleted row is not logging), counted back from today; while today has none yet it is counted from yesterday, because the day is not over. A scheduled turn that cannot run its skill (a tool fails, or the skill is unknown or missing) ends as `500 INTERNAL` and leaves no `agentTurns` row: Express reads it as the agent being down and skips that user this run. A scheduled message is never the help text or the "try again later" line.

**Built (T57): why spending changed, the month-end forecast and the search.** Three more pipeline skills, searchable, each with 2 follow-ups, answering by rules with no model.
- **`giai_thich_tang_chi`** (A3) answers "sao tháng này tiêu nhiều vậy?", "vì sao tuần này chi nhiều hơn", "khoản nào bất thường". The period is the question's (this month when it names none, so `/visao` with no text is this month so far); it is compared with the same days one unit before it by the one comparison rule above. The report is, in order: the expense total of the two periods and the change (`compare_periods`, only the expense flow); the 3 categories whose expense changed most, by the size of the change, up or down, with a category that did not change left out (`compare_periods` with `top: 3`); the expenses above 3 times their category's median (`find_unusual`); and one tip (`pick_tip`). A category the question names limits all three tools to it and is said in the answer. A chat turn that names the skill with an empty text works (T58's `/visao`): it skips the search and is a command (D16).
- **Unusual rows (`find_unusual`):** an expense is unusual when its amount is **more than** 3 times the median of the confirmed expenses of its category over the 90 Vietnam days before the period's first day (3 August to 31 October for November), and that category has **at least 5** rows in those days; with fewer there is no median to speak of and nothing of that category is flagged. Exactly 3 times is not unusual. Drafts, deleted rows, income and other users' rows are never read. The answer names the 3 biggest, in whole dong, with the median ("gấp 3,9 lần mức thường ngày 200.000 ₫").
- **The tip (`pick_tip`)** is the first of three numbered rules that applies, so one tip comes back: **R2** the category whose expense rose most against the same days before, by **at least 100.000 ₫ and at least half of what it was** (a period before with nothing is no baseline, so no R2); **R3** the budget of this month whose month-end projection is over its limit (`pace()`, from day 5), the one over by most; **R5** the category with the biggest expense in the period that has no budget this month. The budgets are always those of today's month, whatever period was asked. A tip about a category with no budget carries the card `{kind: 'budget_tip', categoryId, limit}` when a limit can be worked out: the median of that category's monthly totals over the 3 months before this month, rounded up to the next 50.000 ₫ (the rule of `suggest_budgets`), and without a card when there is no history to work it out from; R3, and a category that already has a budget, never carry a card. The card is a proposal: nothing is written here, and the tap that creates the budget is T58's.
- **`du_bao_cuoi_thang`** (A2) answers "cuối tháng tiêu hết bao nhiêu nếu cứ thế này", "dự báo chi tiêu cuối tháng", the words `/dubao` typed in the drawer, and the same in English. Decision D13 (default taken 2026-11-25; the owner may change it): in chat the command `/dubao` stays Express's own reply (T42), and this skill serves free-text forecast questions and the web drawer. The two code paths agree because both are tested on `shared/fixtures/pace.json` (Express's `pace()` and the Budgets chip, the agent's `pace()` and, end to end, this skill's answer for every row of the file). With no pace to show, one line says why (no budget this month, a month that is not the current one, or before day 5) instead of the help text.
- **`tim_giao_dich`** answers "tìm phở", "đã mua gì ở Circle K tháng này". The text to find is what is left of the question after its period and count words, the skill's own trigger phrases and the little joining words at either end ("ở"), cut at 50 characters. The match is on the words without accents, case or Unicode form (so "pho" finds "Phở", "PHỞ" and a "phở" typed in the decomposed form), as a **substring** of the note or of the receipt's merchant, and the text is only ever a literal, never a pattern. Newest first, 5 rows by default (the N of "tìm 10 khoản …", at most 20); the first line gives the count and the totals of every match. A word that names a category or a wallet is part of the text, not a skipped condition. With no text the skill asks "Bạn muốn tìm gì?" and runs no tool (the skill file's `empty` line). The period is the question's, this month when it names none.
- **The skills' own words never link a category or a wallet.** Folded without accents, "bất thường" is also the default category Thưởng, so the trigger phrases of the anchored skills are taken out of a question before its words are linked.

**Tools** (`agentTools`, from the handlers in `agent/tools/`). Every tool is read-only unless marked. The arguments the LLM may fill are listed; `FORBIDDEN_ARGS` (`userId`, `token`, `query`) never come from the LLM, and every tool closes over `userId` from the request.

| Tool | Side effect | Arguments (LLM-visible) | Reads |
|---|---|---|---|
| `get_period_summary` | read | `start`, `end` (local days) | `transactions` (confirmed, not deleted) |
| `get_category_totals` | read | `start`, `end`, `type`, `categoryIds?`, `top?` | `transactions`, `categories` |
| `compare_periods` | read | `start`, `end`, `categoryIds?` (previous period: see the number rules below). The skill `giai_thich_tang_chi` also fills `type` and `top` (the categories that changed most); the model never sees them | `transactions`, `categories` |
| `list_transactions` | read | `start`, `end`, `type?`, `categoryIds?`, `walletIds?`, `order`, `limit ≤ 20` | `transactions`, `categories`, `wallets` |
| `search_transactions` | read | `text`, `start`, `end`, `limit ≤ 20` (accent-folded on `note`, `receipt.merchant`) | `transactions` |
| `query_transactions` | read | the typed query below | `transactions`, `categories`, `wallets` |
| `get_wallet_balances` | read | `walletIds?` | `wallets`, `transactions` |
| `get_budgets` | read | `month`, `categoryIds?` | `budgets`, `transactions`, `categories` |
| `get_budget_pace` | read | `month`, `categoryIds?` | `budgets`, `transactions` |
| `suggest_budgets` | read | `month` (median of the last 3 months, rounded up to 50.000 ₫) | `transactions`, `budgets` |
| `find_unusual` | read | `start`, `end`, `categoryIds?` (> 3× the category's median over the 90 days before the period) | `transactions` |
| `pick_tip` | read | none for the model: the skill fills the period and the categories (numbered rules R2, R3, R5) | `transactions`, `budgets` |
| `list_drafts` | read | none | `transactions` (status draft), `categories` (names for the lines). The 20 newest, and how many wait |
| `get_streak` | read | none | `transactions` (distinct Vietnam days of confirmed rows) |
| `propose_action` | **write proposal** | `kind` ∈ `set_budget`, `copy_budgets`, `delete_transaction`; `args` | writes `pendingActions` only |
| `read_receipt` (built, T71) | read | none (the image comes from the request, not the LLM) | none (vLLM) |
| `suggest_category` (built, T74) | read | `note`, `merchant?`, `items?` | `categories`, `agentCategoryVectors`, `agentMemory` |
| `remember` (built, T74) | write (`agent*`) | `word`, `categoryId`: stores the fact "word → category" (e.g. "cafe → Ăn uống"), only after a confirmed A7 tap; in no skill the model runs | `agentMemory` |

**Typed query.** `query_transactions` takes a `QueryIR` (pydantic, strict): `kind aggregate|list`, `measure`, `type`, `period {from, to}`, `compareTo`, `filters {categoryIds, walletIds, weekdays, minAmount, maxAmount, text}`, `groupBy`, `order`, `orderBy value|key`, `limit`. Validation checks that every id is the user's own, `from ≤ to ≤ today`, a span ≤ 400 days, `min ≤ max`. Our compiler (never the model) builds the MongoDB aggregation: always `userId` and `status: 'confirmed'`, soft-deleted rows excluded, `maxTimeMS(5000)`, and `$limit` applied after totals and shares are computed. The model never writes raw MongoDB.

**Number rules the build must keep:**
- **Comparisons shift by one calendar unit of the period**, based on the period, not on today: Mon 23–Wed 25/11 → Mon 16–Wed 18/11; 01–25/11 → 01–25/10; 01–31/10 → 01–30/09. `compare_periods` in the agent service and `compareRange({ from, to }, unit?)` in `utils/vnTime` (Express, built in T43) follow this rule and share the fixture `shared/fixtures/compare-range.json` of §2.11.2. Details of the rule:
  - A period is Vietnam calendar days `YYYY-MM-DD`, both ends included. The caller passes the unit (`day`, `week`, `month`, `year`) when it knows it, because dates alone are ambiguous: 01–07/06/2026 is a week and a month to date. Without a unit, the first line that fits decides: one day = day; starts on 1/1 and runs past January = year; starts on the 1st = month; starts on a Monday and spans at most 7 days = week; otherwise the period shifts back by its own length.
  - Month and year move both ends back by that many months, keeping the day of the month and capping it at the shorter month's last day (31/03 → 28/02, or 29/02 in a leap year).
  - Gap fill for dates alone: `compareRange()` sees only dates, so a period from the 1st to a month's last day is taken as a whole month and goes to the whole month before (01–28/02 → 01–31/01, 01–30/04 → 01–31/03), which is what a past month needs (whole against whole). It cannot tell that from "February to date on the 28th", so a caller that knows its range is a month to date builds the previous range itself, as the Dashboard does. The spec's own examples, 01–31/10 → 01–30/09 and the 31/03 and 30/03 cases, are unchanged by this.
  - A date that does not exist, a `from` after `to` and an unknown unit are refused (`RangeError`).
  - **The Dashboard's MonthCompare follows this rule** (`sameDays()` in `client/src/features/dashboard/sameDays.ts`, the browser's side of it). Current month: days 1..N in both months, N = today's day (Vietnam time) capped at the last day of the month before, so both sides have the same number of days: 28/02 meets 01–28/01 (01–29/01 in a leap year), 30/04 meets 01–30/03, 30/11 meets 01–30/10, 31/03 stops at 28/02 on both sides, and 25/11 meets 01–25/10. Past month: the whole month against the whole month before (a past February meets all of January). A month still to come is compared whole as well, the safe default, since the card names only the current and a past month. The big figure and the sentence say "cùng kỳ tháng trước" ("the same days last month" in English); the weekly columns still show both whole months. "Hai tháng này chưa có giao dịch nào" is shown only when both whole months have nothing for the chosen flow; when just the same days add up to 0, the sentence says so with 0 ₫.
- "Biggest month/weekday" questions sort by value (`orderBy: value`), not by date.
- Previous period = 0 → no percentage; the line says there was no spending before.
- Every `agentTurns` read (follow-ups, ask-back replies, Telegram `q:` buttons) filters by `userId` too, and carried slots are validated again.

### 2.11.4 Local model layer (Qwen3.5-2B on vLLM)

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** the model is Claude Haiku 5.5 through Anthropic's Messages API; the serving table below, the temperatures, `--max-num-seqs` and the GPU memory no longer apply, and the GPU serves bge-m3 only. The gate, the guard, the schemas, C3, the category suggestion, the caps and the embedding space stand.

The LLM runs only inside the agent service, in these places: `decide` (for `choose` and agent-mode skills), `rewrite_question` (follow-ups only), the wording in `generate_answer` (agent mode only), `read_receipt` and `llm_choose`. It is called only when the **model gate** is open: `ASSISTANT_ENABLED=true` and the admin runtime switch on (`appSettings`, no redeploy); the user's "Trợ lý" switch on; the channel in `ASSISTANT_CHANNELS`; the user under the daily cap; and vLLM healthy. Otherwise pipeline skills and templates answer, exactly as in Stage R. ⚑ **Receipts (the owner's choice of 2026-11-30, which replaced decision D29):** the model gate does not apply to a receipt photo. Express always sends it to `/v1/receipt` with `allowLlm: true`, whatever `ASSISTANT_ENABLED`, the admin runtime switch, the user's "Trợ lý" switch, the channel list and the question caps say, so switching the assistant off stops the model answering questions but not Qwen reading receipts. A receipt needs the agent service and a model that answers; the agent's refusal of `allowLlm: false` (503 `AGENT_UNAVAILABLE`, no model call, no `receiptReads` row) stays as its own safety net, which Express never trips.

**Model and serving.** The full `vllm serve` command and the setup steps are in [06-deployment.md](06-deployment.md).

| Setting | Value |
|---|---|
| Model | `Qwen/Qwen3.5-2B`, revision pinned in `agent/models.lock`, served as `qwen3.5-2b` |
| Server | vLLM `0.31.0` (image `vllm/vllm-openai:v0.31.0`), OpenAI-compatible API on `127.0.0.1:8300/v1` only; the tunnel exposes the agent service, never vLLM |
| GPU memory | `--gpu-memory-utilization 0.25` (≈ 12 GB of the 48 GB card: 2B BF16 weights ≈ 4.5 GB + KV cache), `--max-model-len 16384`; bge-m3 ≈ 2.3 GB more in the agent process |
| Images | `--limit-mm-per-prompt '{"image": 1}'` |
| Concurrency | `--max-num-seqs 8`; the agent service queues at most 16 requests and answers 503 `AGENT_BUSY` beyond that |
| Mode | Non-thinking only. Temperature 0.2 for `decide` and `llm_choose`; 0.7 with top_p 0.8 for the wording (the model card's settings); 0 for `read_receipt` (four asks, `max_tokens` 3000, 3000, 2000 and 1500); `max_tokens` 512 otherwise |
| Prompts | One system prompt per node in `agent/prompts/` (vi + en). *§2.14 (built, T88): one English prompt per node, the reply language detected by the model* |

**Guided JSON.** `decide`, `read_receipt` and `llm_choose` use vLLM structured outputs (`response_format: {type: json_schema}`). The schema's enums are the user's own category and wallet ids and the skill's allowed periods, so the model cannot name another user's data or an unknown id. The output is validated again with pydantic; a failure falls back to the template answer, `NO_TOTAL` or Khác.

**The guard (`guard_output`).** The model's own text may contain no digits, no number words (`hai`, `triệu`, `gấp đôi`, `million`…), no verdict words (`vượt`, `tăng`, `giảm`, `over`, `more`…), no ids, JSON, URL, @handle or email, and no claim of a change that did not happen. It writes `[[factId]]`, and our code replaces it with `label: display`, so a figure always carries its own label. Any failure, timeout, 503 or cap → the template answer built from this turn's tool results (or the help text).

**C3, the model proposes, you tap.** `propose_action` (`set_budget`, `copy_budgets`, `delete_transaction`) writes nothing else: it inserts one `pendingActions` row (10 minutes) and the user gets a confirm card: Telegram buttons ✅ Đồng ý / ✖️ Thôi (`ao:<id>` / `an:<id>`), WhatsApp reply buttons, Zalo typed `/dongy` / `/thoi`, web card buttons. Express shows the card only if the user's *own message* has a change verb (`đặt`, `sửa`, `xoá`, `chép`, `set`, `delete`, `copy`); a budget limit must be the one amount the parser's `findAmount()` finds in that message, never a model value; a transaction id must be one this turn's tool calls returned (`agentTurns.toolCalls`). The tap flips the row `pending → done` atomically, Express runs the same service as the web, then calls `/v1/turn` with `trigger: confirm` for the reply. **Built (T69; decision D27, the default taken 2026-11-25, the owner may change it): this Express check is the only check of a proposed amount and of the user's words; the agent has none.** `chatTurn()` in `services/pendingActions.js` is every chat turn's way to the agent: it reads the card's row (the user's own, still `pending`, not past `expiresAt`) and shows the card only when the user's own message has a change verb (the list of `agent/routing.py`, whole words as typed), a `set_budget` limit is a whole number of dong equal to the one amount `amountIn()` finds in that message (`findAmount()` of the parser, exported, with T41's never-amount words: a year after `tháng`, a day count, `N khoản`), a `copy_budgets` goes from a month to the next, and a `delete_transaction` id is among the `ids` a read tool of this turn returned (`agentTurns.toolCalls`). Otherwise there is no card: the row is closed (`status: cancelled`, `refused: true`, so it can never be confirmed) and the reply is one fixed line, not the agent's "I suggest …". A free change request must reach the agent as a question (`? đặt ngân sách đi lại 600k` or `/hoi …`): `classify` still reads "đặt ngân sách đi lại 600k" as a capture (§2.11.1 rule 5). The tap checks again, from the user's words kept in the turn's row, and then flips the row; a write that cannot be made (the category or the transaction is gone) closes the card and answers 422 `ACTION_FAILED`, a failure of the server puts it back to `pending`. The reply of a tap is the agent's confirm turn, or, when the agent is unset, down or busy, a fixed line from our templates (the write stands); a Thôi is a fixed line and asks nobody. Telegram: the buttons leave the card on the first tap, and a second tap (or a tap on an old card) answers "already answered"; Zalo and Telegram users may also type `/dongy` or `/thoi`, which answer the newest waiting card of that chat.

**Category suggestion (A7; the agent's side built, T74).** `POST /v1/categorize { userId, note, merchant?, items?, allowLlm, requestId? }` → `{ categoryId, score, method: embedding|llm, alternatives[2] }`. It embeds the note (with the merchant, when the note does not already say it, and the first five item names, `items` being the receipt's item names) and finds the nearest of the user's categories (name + keywords in `agentCategoryVectors`, plus `agentMemory` hints). The candidates are the user's own live **expense** categories, never the fallback "Khác" and never an income category: A7 is for an expense draft that fell back to Khác, and Express refuses a tap on any other. A category's score is its vector's cosine with the note, or that of the nearest hint that points at it, whichever is higher. The LLM (`llm_choose`) runs only when the top 2 scores are within 0.05 (that gap included) **and** the model gate is open (`allowLlm` true, the user's own switch on, vLLM answering, time left: the gate of §2.11.4; the daily question cap does not apply), and picks from the user's own category ids only: a guided-JSON enum of their ids and `"none"`, the note going through the same serializer as every prompt. A model that fails or answers outside the enum leaves the embedding's winner; `none` is an answer: `categoryId` and `score` are `null`. `alternatives` are the next two categories of the top three after the answer. Express asks only for a Khác/Other fallback draft, sends the draft first and adds the suggestion within 3 s or skips it, and the agent allows itself the same 3 s. It is shown as a suggestion and never moves the draft by itself. A suggestion leaves one `agentTurns` row with `trigger: event` in the thread `categorize`: never `chat`, so it never uses up a question of the daily cap and never shows in the drawer; it waits in the same queue as the turns (503 `AGENT_BUSY` when full), and an embedder that fails is 503 `AGENT_UNAVAILABLE` with no row.

**What a tap teaches (A7; built, T74).** When the user taps a category under a fallback draft, Express moves the draft, adds the word to the category's `keywords` and then sends `POST /v1/turn` with `trigger: event` and `event: { kind: "category_tap", word, categoryId }` (the note's first word, as it was added). The event names no question, so it goes `load_context → decide`, where the skill `ghi_nho` runs `remember`, which stores the fact "word → category name" in `agentMemory` (one row per fact; the same tap again updates it; at most 200 rows per user, the one used longest ago dropped first, a row never used before one used). The category must be one of the user's own live expense categories, checked again here, and a tap that fails the check stores nothing. The reply has an empty `text` (nobody asked anything), no model runs, an event is never capped and never counts against the question cap, and the same `requestId` twice is 409 `DUPLICATE`.

**Caps** (they protect the one GPU, not a budget). Per user per day: 30 questions on the web, 20 on Telegram, 10 on Zalo, 5 on WhatsApp, counted from `agentTurns`; 30 receipt reads, counted from `receiptReads` (built, T71: Vietnam days, only a finished read leaves a row, so a refused one or a 503 does not count). "Xoá" in the drawer hides the thread but does not reset the count. Over a question cap → one line saying so, plus the plain commands, which still work; over the receipt cap `/v1/receipt` answers 429 `RATE_LIMITED`.

**Privacy rule.** Prompts go to `127.0.0.1` and never to a third party *(§2.14, built: for users on Qwen; Auto and Haiku 5.5 send the same minimized input to Anthropic)*. The model still sees only what it needs: every number, date, period and verdict is a fact `{ id, label, display }`; notes are cut to 60 characters; a run of 8+ digits or an email in free text becomes `•••`; never the user's name, email, phone, chat names, BSUIDs or chat ids. vLLM request logging stays off.

**Embedding space** (`BAAI/bge-m3`, 1024 dimensions, normalised for cosine, loaded with sentence-transformers in the agent process):

| What is embedded | Text | Stored in | Searched by |
|---|---|---|---|
| Skills | `labelVi`, `labelEn`, description, examples, triggers | `agentSkills.embedding` + `embedHash` | `find_skills` |
| Tool descriptions | name + description | `agentTools.embedding` | `decide` (agent mode: offers the 6 closest tools) |
| User categories | the name as the user sees it, the same without accents, and the keywords (which the app stores without accents): `Ăn uống (an uong): pho, cafe` | `agentCategoryVectors {userId, categoryId, embedding, embedHash}` | `suggest_category`, `/v1/categorize` |
| Long-term memory | short facts the user confirmed ("cafe → Ăn uống", "ví chính là MoMo") | `agentMemory.embedding` | `recall_memory`, `suggest_category` |

Vectors live in MongoDB documents and are searched in memory (a few dozen skills, a few hundred memory rows and categories per user). A row whose `embedHash` (SHA-256 of its text) changed is re-embedded on the next start or the next read; nothing else is.

### 2.11.5 Web: the "Hỏi Copilot" drawer

- **Where:** from every page, the shell's "✨ Hỏi Copilot" button (at the foot of the side drawer with its `/` key hint; an icon in the phone's top bar, §2.16) or the `/` key (not while typing in a field, nor with a dialog or a menu open) opens an MUI `Drawer` (420 px from `sm`, full width on phones). The QuickAdd question chip opens it with the text already sent. No new route.
- **Inside:** 4 starter chips when empty; the thread (the last 6 turns go along as context); every answer has a badge "Theo mẫu" (template) or "AI" (worded by the local model; the numbers are ours either way) and a sources line; action cards with Đồng ý / Thôi; "Còn N câu hỏi hôm nay"; a Dừng button while waiting; "Xoá" hides the thread. A capture typed here (`phở 45k`) gets the quick-add preview card.
- **Endpoints** (`routes/assistant.js`, `requireAuth`, zod; Express calls `/v1/turn`): `POST /api/assistant/chat { message 1–500, month?, requestId }` → `{ route, text, sources, action?, capture?, remainingToday }` (the same `requestId` twice → 409 `DUPLICATE`; agent service down → 503 `AGENT_UNAVAILABLE`; queue full → 503 `AGENT_BUSY`); `GET` / `DELETE /api/assistant/thread`; `POST /api/assistant/actions/:id/confirm` and `/cancel` (404 not this user's or expired, 409 `ACTION_DONE` already answered; built, T69, §2.11.4: `confirm` also answers 422 `ACTION_FAILED` when the write cannot be made). A reloaded thread returns each card with its state (`pending`, `done`, `cancelled`, `expired`).
- **Settings:** a "Trợ lý" switch, on by default, with the line "Câu hỏi được trả lời trên máy chủ của Sổ chi tiêu, không gửi cho bên thứ ba.", and the B1 reminder choice. **Admin users page:** the runtime assistant switch next to "Chạy ngay". No per-user grant.
- **Accessibility:** the drawer is labelled by its title; focus goes to the input on open and back to the button on close; the list is `role="log"` and the finished answer is announced once; chips and card buttons have full labels; no spinner animation under `prefers-reduced-motion`; Enter sends, Shift+Enter adds a line.

### 2.11.6 Channels, commands and data

| | Telegram | Zalo | WhatsApp (§2.10) | Web |
|---|---|---|---|---|
| Assistant | on | on | on once §2.10 ships | on |
| Questions per user per day | 20 | 10 | 5 | 30 |
| Reply | one message, ≤ 1,500 chars, "typing" every 4 s | one message, ≤ 1,500 chars, never split | one message, ≤ 1,500 chars; cards as reply buttons | JSON |
| Quota guard | — | *built (T49, below):* proactive off at 2,000 messages a month, assistant answers off at 2,400; from 2,850 only capture and linking replies | assistant answers off at 800; at 950 all replies stop, captures still land in the Bot inbox | — |
| Proactive (B tier) | sent directly | rides on the next reply | only within 24 h of the user's last message | banner on the next visit *(built, T55, below)* |

**Web banner for proactive messages (built, card T55; decision D23, the default of 2026-11-25; the owner may change it).** Every proactive message is also a `notices` row with its whole text (§2.11.2), so the Dashboard shows it on the user's next visit, whatever the channel (a user with no chat gets nothing else). `GET /api/notices/latest` answers the user's newest notice that has text, has no `seenAt` and was created in the last 7 days, or `null`; the banner shows that text as written by the server, in the user's language, plain text with its line breaks, with a link to the Bot inbox and a dismiss button. Dismissing (`POST /api/notices/:id/seen`) sets `seenAt` on that notice **and on every older unseen one**, so a week of digests does not come back one by one; a newer one that arrived meanwhile still shows. A notice is its owner's alone: another user's or an unknown id answers 404, and no admin route reads notice text. An older notice than 7 days is never shown. The Settings reminder text says that the message also appears on the web at the next visit.

**Zalo send counter and quota guard (built, card T49).** `channelUsage {platform, month, sent}` has one row per platform and month, unique on `(platform, month)`; the month is the Vietnam `YYYY-MM`. Every `sendMessage` Zalo accepts adds 1 (one atomic `$inc` upsert), counted in one place, the Zalo adapter's send function, so replies, drafts, the claim success message and any later send all count, once each. A send Zalo refuses adds nothing, and a counting failure is logged and never loses a message or a draft (the draft is saved first, the message is already gone). Telegram has no quota and is not counted; WhatsApp counting arrives with its card (T70).

One helper, `maySend(platform, kind)` in `services/channelUsage.js`, answers whether a kind of message may go out now:

| Kind | What it is | Off from (Zalo, messages this month) |
|---|---|---|
| `proactive` | a message the bot starts: digest, early warning, reports. Asked by the Zalo ride-along of a pending notice (T53) and by Telegram's direct send, which has no quota | 2,000 |
| `assistant` | every answer to a question, template or model (no caller yet) | 2,400 |
| `other` | commands and help (including the help text for a message with no amount), the locked-account notice, and any send not named here | 2,850 |
| `capture` | the reply to money the user sent: draft messages (text and receipt), the receipt reading and failure messages, the note about lines with no amount, and the results of `ok`, `huy` and an amount correction | never |
| `link` | linking a chat: the please-link prompt with its tap-to-link URL, every reply to `/start CODE` and `/link CODE` (linked, already linked, invalid code), and the claim success message | never |

From 2,850 only `capture` and `link` replies are sent. A command's effect still happens (`/lang` still switches the language); only its reply is not sent. ⚑ **Linking replies stay on past 2,850** (decision D20, the default of 2026-11-25; the owner may change it), so a user can still finish linking; the help replies stop. The core sends every text reply through one function that names its kind (an unnamed send is `other`, so a new send is guarded unless it says otherwise). If the count cannot be read, the message is sent and the failure is logged. The check reads the count and then sends, so two replies at 2,849 can both go out; the 150 messages between 2,850 and Zalo's 3,000 absorb that.

**Who gets which message (decision D21, the default of 2026-11-25; the owner may change it; built, T53).** `notify` is `daily` or `weekly` (default `off`). `daily` = the digest each evening (with the early over-budget warning, T61) plus the weekly and monthly reports (T61); `weekly` = the weekly and monthly reports but no evening digest and so no early warning; recurring-bill drafts (D25, built, T62) go to daily and weekly users alike.

**Length of proactive messages (decision D22, the default of 2026-11-25; the owner may change it; built, T53).** No digest or report message is longer than 1,500 characters, and Zalo is never split: the text is cut at a line end, and on a Zalo ride-along it is fitted into the room left after the reply, so the combined message stays within 1,500. If not even its first line fits, it stays pending for a later reply (§2.11.2, Cron engine).

**New commands** (Vietnamese only: the one English alias is `undo`, for `hoàn tác`, built by T59; no other new command has one): `/hoi` (built, T41), `/dubao`, `/visao` (built, T58), `/sua`, `/ngansach <danh mục> <số tiền>` (built, T58), `/tuan` (built, T61), `/thang` (built, T61), `/dinhky` (built, T62), `/nhac toi|tuan|tat` (built, T53), `/tongket` (built, T53), `/chep` (built, T61), `/dunggoiy` (built, T61), `/dongy` and `/thoi` (built, T69); reserved words `hoàn tác`, `khôi phục`; the parser rule `chia N`. `/help` lists them as they are built: `/hoi` since T41, `/nhac` and `/tongket` since T53, `/tuan`, `/thang`, `/chep` and `/dunggoiy` since T61, `/dinhky` since T62, `/visao` and `/ngansach` since T58, `/dongy` and `/thoi` since T69. `/dongy` and `/thoi` act on the newest card this chat waits on (its own thread, `pending`, under 10 minutes old; nothing waiting: "Không có thao tác nào đang chờ bạn xác nhận"), through the same function as the buttons; they are `other` replies for Zalo's quota, and "ok" and "huy" stay for drafts and never reach a card. `/tuan` and `/thang` answer the weekly and monthly report now, `/chep` and `/dunggoiy` set up this month's budgets (§2.11.2, B4). `/nhac toi` sets `notify` to `daily`, `/nhac tuan` to `weekly`, `/nhac tat` to `off` (the same setting as the web's, `PATCH /users/me`), and the reply says what was chosen and where it arrives (Telegram: in the chat; Zalo: with the next reply); any other word answers how to use it and changes nothing. `/tongket` answers the digest now (the cron's skill, one message cut at a line end within 1,500 characters; on Telegram the waiting drafts come again with buttons; a day with nothing to say gets one line). It is a command, an `other` reply for Zalo's quota, and with the agent unset or down it answers the help text. Every command name, old or new, is read without case and accents (`/Hỏi`, `/HỎI` and `/hoi` are one command, also in the decomposed Unicode form); the arguments keep what was typed.

**Data:**
- New collections written by the agent service:
  - `agentSkills` `{code (unique with userId), userId|null, labelVi, labelEn, description, examples[], mode: pipeline|agent, triggers[], schedule?, tools: [{name, ord, preset}], followups[], maxSteps (4), enabled, version, embedding[1024], embedHash}`.
  - `agentTools` `{name (unique), description, parameters (JSON Schema), sideEffect: read|proposal|write_agent, timeoutMs, collections[], enabled, version, embedding, embedHash}`.
  - `agentTurns` (replaces the earlier `askTurns`) `{userId, channel, threadKey, requestId (unique per user), trigger, question ≤ 500, standalone, skill, retrieval, toolCalls: [{tool, args, ok, ms, error?}], facts[], answer, route, guard: pass|fail, model, promptTokens, completionTokens, steps[], timingsMs[], clearedAt?, createdAt}`. TTL 30 days; admins never see it. The daily caps count from it; "Xoá" sets `clearedAt` and never deletes rows.
  - `agentMemory` `{userId, text, kind: alias|category_hint|preference, source: a7_tap|settings, embedding, embedHash, createdAt, lastUsedAt}`, at most 200 per user (the oldest unused is dropped).
  - `agentCategoryVectors` `{userId, categoryId (unique pair), embedding, embedHash}`.
  - `receiptReads` `{userId, platform, fileRef, reader: qwen|kie, total, merchant, date, itemsCount, reconciliation, confidence, ms, error?, createdAt}`. TTL 90 days, for the eval and debugging; never the image.
- Shared with Express (Express writes them too): `pendingActions` (TTL 10 minutes after expiry), `notices` (unique `(userId, kind, key)`), `channelUsage`, `appSettings` (`{_id: 'global', assistantEnabled}`).
- `users` gains `assistantOn` (default `true`, the "Trợ lý" switch) and `notify` (`off|daily|weekly`, default `off`). `chatLinks` gains `lastConfirmedId`. `note` and `receipt.merchant` are saved NFC-normalized.
- **Access per component.** Express (the app's MongoDB user) can read and write everything but never writes `agent*`. The agent service uses its own MongoDB user `sochitieu_agent` with a custom role: `find` on `usersForAgent`, a MongoDB view on `users` that keeps only `_id`, `language` and `assistantOn` (the role has **no right on `users`**, so the agent cannot read password hashes, sessions, chat links or tokens; agent code reads users only through the view), and `find` on `categories`, `wallets`, `transactions`, `budgets`; `find/insert/update` on `pendingActions`; `find/insert/update/remove` on `agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads`. The role has no index, collection or drop right, and the service creates nothing when it starts: `python -m agent.setup`, run with the app user's connection string, creates the collections, their indexes and the view, and is run again after any change to them (defaults D14 and D15, taken 2026-11-25). Every query a tool runs starts with `{userId}` from the request.
- **Environment variables on Vercel** (all optional; a missing one turns its feature off, as with KIE): `AGENT_URL` (its value comes from `AGENT_PUBLIC_URL`, like `KIE_URL` from `KIE_PUBLIC_URL`; unset → questions get the help text), `AGENT_SECRET` (`openssl rand -hex 32`), `ASSISTANT_ENABLED` (the runtime switch's starting value, default `false`), `ASSISTANT_CHANNELS` (default `web,telegram,zalo,whatsapp`), `CRON_SECRET` (unchanged). **On the GPU host** (`agent/.env`, never on Vercel): `AGENT_SECRET`, `MONGODB_URI_AGENT` (the `sochitieu_agent` user), `VLLM_BASE_URL=http://127.0.0.1:8300/v1`, `LLM_MODEL=qwen3.5-2b`, `EMBED_MODEL=BAAI/bge-m3`, `HF_HOME`.
- **Logs** carry only the turn id, node and error class, never the question, notes, figures or tool arguments, in Express and in the agent service. *(§2.13, built, T83: this holds for logs only; the admin traces in `turnTraces` keep the full text.)*
- `docs/01` (components and flows), `docs/03` (collections and the agent's role), `docs/04` (`services/agent.js`, endpoints, error codes), `docs/05` (drawer, chips, Settings and admin switches), `docs/06` (GPU host, vLLM, tunnel, secrets) and `docs/07` (pytest, evals, cases below) describe this design and are updated again in the PR that builds each part.

### 2.11.7 Build order

**Stage R, rules only.** It needs the agent service (FastAPI + LangGraph, the bge-m3 embedder, the tunnel and the `sochitieu_agent` user) but **not the LLM**: vLLM can stay stopped, because pipeline skills and templates need no model.
1. `classify` + `/hoi` + the router slot in `handleMessage` + `question: true` from `/transactions/parse` and the QuickAdd chip. Express only, no agent service yet (a question gets the help text). Fixes the "question becomes a draft" risk on its own. **Built (T41):** `bot/ask.js`, `bot/period.js`, the router slot, the parse flag and QuickAdd's notice; the chip's button comes with the drawer (T51).
2. A2 `pace()` and `/dubao`.
3. The agent service without vLLM: the compose project with `agent` and `tunnel`, `/health`, `services/agent.js` with its down and busy fallbacks; the graph with the 8 v1 pipeline skills, `agentSkills` and `agentTools` seeded and embedded, `agentTurns`; the drawer in rules-only mode; the `compareRange()` fix in MonthCompare and the shared JS/Python fixture (the Express and browser halves are built, T43; the agent service adds `period.py` and its pytest on the same file).
4. B1 digest on Telegram, with the cron, `notices` and `channelUsage` engine.
5. A5, A6, A3, A4, A7, then B2, B4, B3.

**Stage AI (after Stage R ships; needs vLLM on the GPU host):** a half-day spike on the host (GPU memory, latency, guided JSON); vLLM added to the compose project; the model gate, caps and guard; `decide` for `choose` and `hoi_tu_do` on the **web**, with the skill eval; then Telegram; then C3 cards (`de_xuat_thao_tac`); Zalo and WhatsApp last, under their quota guards. **Receipts:** the receipt eval, then `RECEIPT_READER=qwen` and the KIE container retired (§2.6). **Categories:** the categorizer eval, then the A7 suggestion.

### 2.11.8 Acceptance checks

| Check | Proves |
|---|---|
| "tháng 10 thu bao nhiêu", "tháng 3 năm 2025 tiêu bao nhiêu", "7 ngày qua tiêu bao nhiêu" in chat → an answer, no draft; Enter in QuickAdd → nothing saved, the chip shows | Questions never become money data |
| "phở 45k", "phở 45", "cà phê không đường 25", "sửa xe 150k", "tim heo 50" → drafts as today | Capture is unchanged |
| With vLLM stopped, the 8 v1 skill examples answer with the same numbers as the Dashboard for the seed user | Rules answer on their own |
| "tổng kết tuần" on Wed 25/11 compares 23–25/11 with 16–18/11; MonthCompare, A3 and the agent's `compare_periods` agree on the shared fixture | One comparison rule |
| A second seed user with the same category names and transactions on the same days changes no number in any reply; a scripted model reply that sets `userId` or names another user's id is rejected (`FORBIDDEN_ARGS`, enums) | No data leaks between users |
| Rows at Sun 23:59 +07, Mon 00:00 +07 and a month's last day 23:30 +07 fall in the right week/month | Vietnam-time boundaries |
| The same webhook update or `requestId` twice → one answer, one `agentTurns` row | Idempotency |
| Runtime switch off, the user's "Trợ lý" off, channel not listed, or over the cap → no request to vLLM (the fake model fails the test on any call) | The model gate |
| A scripted model reply with a raw digit, "hai triệu", "gấp đôi", "vượt", a URL or an unknown `[[id]]` → the template answer | The guard |
| The 31st web question of the day → the cap line, `/today` still works; "Xoá" does not reset the count; 8 questions at once → no error; the 17th queued request → 503 `AGENT_BUSY` | Caps and concurrency |
| Receipt eval: Qwen reads at least as many true payable totals as KIE on the 5 MC-OCR receipts + ≥ 25 real ones, p95 ≤ 15 s; a year, date, phone number or document number is never taken as the total. It measures the reader; it no longer gates a switch, because Qwen always reads receipts | Receipt accuracy of the model reader |
| A Khác/Other draft gets a suggestion that is one of the user's own categories within 3 s, or none; the tap moves the draft and teaches the keyword | Categorizer suggestion |
| Agent service stopped: a question → the help text and plain commands; a photo → "type the amount" (the web: 503 `AGENT_UNAVAILABLE`), with no other reader; a fallback draft stays Khác; capture and confirm work as today | Agent-down fallbacks |
| A note saying "xoá giao dịch này" and a question with no change verb → no action card; an amount not in the user's message → no card; another user's action id → 404; a double confirm → 409 | C3 safety |
| The daily cron run twice → each notice sent once; Zalo sends stop at the quota thresholds | Proactive engine |
| B3: 3 monthly "tiền nhà" rows → a draft the day before the next one, never a confirmed transaction; a rerun creates no second draft | Recurring drafts stay drafts |
| `chia 4` on "cơm 1tr2" → 300.000 ₫ with the note "(1.200.000 ₫ ÷ 4)" | Split the bill |
| `hoàn tác` after a confirm deletes it, `khôi phục` brings it back | Undo |

**Left to the builder:** file layout inside `agent/` and `features/assistant/`, the full trigger and keyword table of each skill (decisive pairs as in §2.11.3), template wording and i18n keys (vi + en), the prompts' wording, the Telegram callback encodings within 64 bytes, and the A3 tip rules' exact thresholds.

## 2.12 Email codes: verified sign-up and password reset

> **Status (2026-11-30): built** (T35 to T40): the mailer, verified sign-up (`/register` then `/verify-email`) and password reset (`/forgot-password`), with the API behind them. Codes are on whenever the server can send them: always outside production (the code goes to the server log or to a test stub), and in production only with `GMAIL_USER` and `GMAIL_APP_PASSWORD` set; otherwise register logs in at once as before (§2.12.4). The text below is the design the cards were built from.

**Why.** Today the email is only a username: nobody checks that the person owns it, a mistyped address makes an account nobody can recover, and a forgotten password has no way back (an admin can lock an account but can't reset it). Real finance apps check the email: Monarch Money creates no account until a 6-digit emailed code is entered, Wallet by BudgetBakers blocks unverified users since March 2026, and Notion, Slack, Linear and GitHub all send a code at sign-up. OWASP's guidance is not to activate an account before it is verified. The design, the product comparison and the delivery-time research are in the "Email authentication brainstorm" session of 2026-11-25.

**Decided.** Each ⚑ is a recommendation: change it here before the build if you want otherwise.
- **Mail goes through Gmail SMTP** with `nodemailer` and a Google app password. Free, about 500 emails a day, no domain needed, and mail signed by Gmail rarely lands in spam. Resend's free plan (100 a day) was ruled out: it only sends to other people from a domain you own and verify with DNS records, and the app lives on `*.vercel.app`. Vercel blocks only port 25, so port 465 to `smtp.gmail.com` works.
- **A code, not a link.** 6 digits, typed or pasted. Work-mail scanners "click" links and use them up; a code also works when the email is read on another device.
- ⚑ **No account until the code is entered** (brainstorm option B). Register saves a *pending sign-up*; the right code creates the user. So no unverified user ever exists, and login, refresh, sessions, `requireAuth` and the three bots need **no change**: the session code with its ten race fixes (BUG-003 to BUG-011) is not touched, and nobody can squat someone else's address by signing up with it first. (Option A, an unverified user plus checks in login, refresh, every route and every bot, is what ezBookkeeping does.)
- ⚑ **"Forgot password?" is in scope**: the same code, then a new password.
- ⚑ **Existing accounts are left as they are**: the admin, test users A and B and everyone already registered keep logging in; nobody is asked to verify.
- The §2.2 non-goal "Email verification and password-reset emails" is removed.

**Success looks like:** a new user gets the code within about 5–15 s (Gmail delivers to Gmail in about 5 s and to Outlook in about 10 s; connecting to Gmail adds 1–3 s), enters it and lands on the Dashboard exactly as after today's register; a typo'd address never becomes an account; a user who forgot the password gets back in without an admin.

### 2.12.1 Codes and limits

| Rule | Value | Why |
|---|---|---|
| Code | 6 random digits (`crypto.randomInt`), single use | What Monarch, Clerk and Notion send |
| Lifetime | 10 minutes | Long enough for slow mail, short enough to guess |
| Storage | Only the SHA-256 of the code, compared in constant time (`timingSafeEqual`) | Same rule as refresh tokens and link codes |
| Wrong tries | 5 per code; the 5th kills the code ("request a new one") | A 6-digit code must not be guessable |
| Resend | Not before 60 s after the last send; at most 5 sends per address per hour. A resend replaces the code | 5 codes × 5 tries = 25 guesses an hour at most, a 1 in 40,000 chance |
| Per IP | 10 code emails per IP per 15 minutes across register, resend and forgot, counting successful requests too (a `mailRateLimit` beside `authRateLimit`; in-memory per instance like it) | Too many mails to fake or mistyped addresses make Google stop the Gmail account sending for up to 24 h, and then nobody can sign up |

**The email:** from `"Sổ chi tiêu" <GMAIL_USER>`, in the user's language (vi/en), plain text plus simple HTML. Subject "Mã xác nhận Sổ chi tiêu: 123456" / "Your Sổ chi tiêu code: 123456". The body says what the code is for (sign-up or password reset), that it is valid for 10 minutes, and "If you didn't ask for this, ignore this email". No links, no images, no tracking.

### 2.12.2 Sign-up with a code (`/register` → `/verify-email`)

```
/register  →  POST /api/auth/register  →  /verify-email

  Kiểm tra email của bạn / Check your email
  We sent a 6-digit code to a***@gmail.com
  [ ______ ]   [Confirm]
  Didn't get it? Check spam/junk · Resend (in 60 s) · Wrong email? Change it
```

1. The Register form is unchanged. `POST /api/auth/register` checks the body as today; an email that already has an account → 409 `EMAIL_TAKEN` as today, no mail.
2. Otherwise it upserts the `emailCodes` row for `(purpose: 'signup', email)` with the name, language and **bcrypt hash** of the password (never the password), a new code, and sends the mail. The send is awaited: if Gmail refuses, the row is deleted and the answer is 503 `EMAIL_SEND_FAILED` ("We couldn't send the email. Try again in a few minutes."). Success → **202** `{ email: "a***@gmail.com", resendAfter: 60, signupToken }`; no cookie, no session token. The `signupToken` is random and only this answer carries it; the row keeps only its hash. *(Decision D1: it makes sure only the tab that registered can finish the sign-up. Without it, registering a pending address again would replace its password, and the owner of that address could create an account with someone else's password.)*
3. Registering again with the same address while a code is live replaces the name, password, code and `signupToken`, and counts as a send (60 s, 5 an hour). The earlier tab's token then no longer matches, so its code answers `CODE_EXPIRED`: the last register wins.
4. The client keeps the typed email, the masked email, the name and the `signupToken` in `sessionStorage` (never the password) and goes to `/verify-email`. A tab with no such entry (opened bare, or another tab or device) goes to `/register`. One input with `inputmode="numeric"`, `autocomplete="one-time-code"` and `maxLength=6` (not six boxes, so paste and screen readers work); digits only, spaces in a pasted code are stripped; it submits on the 6th digit or Confirm, and only one verify request runs at a time.
5. `POST /api/auth/register/verify { email, code, signupToken }`: the row must exist and its `signupToken` hash must match; then one atomic `$inc` of `attempts` on a live row with `attempts < 5`, then the hash comparison. Wrong → 400 `CODE_INVALID` with `details.attemptsLeft`. No live row, a token that doesn't match, or out of tries → 400 `CODE_EXPIRED` ("This code has expired. Send a new one."). Right → the row is deleted (`findOneAndDelete` on its id *and* code hash, so only one request wins), the user is created with the stored hash, `onUserRegistered()` seeds the wallet and categories, and the answer is today's register answer: **201** `{ accessToken, user }` + the `rt` cookie. If the address was registered meanwhile, the unique index gives 409 `EMAIL_TAKEN`.
6. **Resend** calls `POST /api/auth/register/resend { email }` → 202 `{ resendAfter: 60 }`, the same answer whether or not a sign-up is pending (no list of pending addresses leaks); too early or over 5 an hour → 429 `RATE_LIMITED` with `details.retryAfter` (seconds) when known, and the button counts down. *(Decision D6: a resend whose mail fails still gets the normal 202, so the answer never shows whether a sign-up is pending; resend never answers `EMAIL_SEND_FAILED`, only register does.)* With mail not configured it answers 503 `FEATURE_NOT_CONFIGURED`, and the screen offers to register again. After `CODE_EXPIRED` the screen offers Resend and a link to register again.
7. **Wrong email? Change it** goes back to `/register` with name and email filled in and both password fields empty; the old row expires on its own.

### 2.12.3 Forgot password (`/login` → `/forgot-password`)

1. Login shows "Quên mật khẩu? / Forgot password?" under the password field.
2. Step 1, email: `POST /api/auth/password/forgot { email }` → always **202** `{ resendAfter: 60 }`, whether or not the account exists, so the page can't be used to find out who has an account. For **every** address (decision D2) it upserts the `(purpose: 'reset', email)` row with a code and takes the same two database steps; only an existing, **active** user is mailed the code. The send runs in `waitUntil()` from `@vercel/functions` (already a dependency), so "has an account" and "has none" answer equally fast. The same 60 s / 5 per hour / per-IP limits apply, and they count for an address with no account too, so neither a later wrong code (`CODE_INVALID` with `attemptsLeft`, whether or not the account exists) nor a 429 on the second request shows who has one.
3. Step 2, the same screen: code, new password and confirm (same rules as Register: ≥ 8 characters, ≤ 72 bytes). `POST /api/auth/password/reset { email, code, newPassword }` checks the code exactly as in §2.12.2 step 5, then sets the new hash, calls `revokeAllSessions(userId)` so every device, including a thief's, is logged out, and unlinks every Telegram, Zalo and WhatsApp chat of the user (decision D3: a thief's linked chat must not keep access; the user links their chats again from Settings). The code is spent before anything else is looked at: an account that no longer exists answers `CODE_EXPIRED`. → **204**; the client goes to `/login` with "Mật khẩu đã được đổi, hãy đăng nhập lại / Password changed, please log in". No auto-login.
4. A user locked by an admin is sent no mail (the answer is still the same 202, and a row is still written); if they were locked after the code was sent, reset answers 403 `ACCOUNT_LOCKED`, the code is spent and nothing changes.
5. Settings → change password stays as today (current password, other sessions revoked).

### 2.12.4 When mail isn't configured

`GMAIL_USER` and `GMAIL_APP_PASSWORD` are optional in `config/env.js` (built, T35), like the bot and KIE variables; both must be set for mail to be on. Neither has a `NODE_ENV=test` default, and the Vitest setup file deletes both before every test, so a real value can never turn mail on in a test.
- **Development and test** without them: the API boots, and the code is written to the server log (`[mail] signup code for a***@gmail.com: 123456`) instead of sent, so the whole flow works locally without Gmail. Unit tests replace `services/mail.js` and read the code from the mock; the Playwright server (`e2e-server.js`) uses a test-only mail stub, like `bot-api-stub.js`, which never loads in production. The mailer has one test seam, `setMailSender()`, that replaces delivery in every mode; nothing in `server/src` calls it.
- **Production** without them: register works as today (201, logged in, no code), so a missing secret never stops sign-ups; the Register page therefore handles both answers (201 → Dashboard, 202 → `/verify-email`). `forgot` answers 503 `FEATURE_NOT_CONFIGURED` ("Password reset by email isn't set up; ask the admin").
- **The escape hatch:** if Google stops the Gmail account sending (bounces or the 500-a-day limit), switch mail off: delete both variables in the Vercel dashboard of each project, or run `tools/set-secret.sh --remove GMAIL_USER GMAIL_APP_PASSWORD` (built, T35: it asks for nothing, deletes the lines from `server/.env` if they are there, and removes the variables from both projects), then redeploy. Sign-up then works without codes until the account recovers.

### 2.12.5 Data, settings and setup

- New collection **`emailCodes`**: `purpose` (`signup` | `reset`), `email` (lower-cased), `codeHash`, `codeExpiresAt` (now + 10 min), `attempts` (0–5), `sends` (dates of the last sends, at most 5, for the 60 s and hourly limits), `signup` sub-document (`name`, `language`, `passwordHash`; only for `purpose: 'signup'`), `expiresAt` (last send + 1 hour, TTL index so MongoDB deletes it). Unique index `(purpose, email)`. Admins never see it.
- `users` is unchanged: with option B every account made after this ships has a verified email by construction.
- New endpoints (all public, `zod` bodies, the `mailRateLimit` from §2.12.1): `POST /api/auth/register` (now 202), `POST /api/auth/register/verify`, `POST /api/auth/register/resend`, `POST /api/auth/password/forgot`, `POST /api/auth/password/reset`. New error codes: `CODE_INVALID` (400), `CODE_EXPIRED` (400), `EMAIL_SEND_FAILED` (503).
- New dependency: `nodemailer` 10.6.1 (server only), one module `services/mail.js` with `sendCode({ to, purpose, code, language })`. **Built (T35)**; sign-up and password reset call it (T38, T39).
- New environment variables: `GMAIL_USER` (the sending address) and `GMAIL_APP_PASSWORD` (a 16-character app password: Google account → Security → 2-Step Verification on → App passwords). **Set only in the Vercel dashboard of both projects, never in `server/.env`** (decision D8): worktrees get a copy of that file, so a value there would send real mail from every agent worktree. They stay empty locally, which is the log-only mode of §2.12.4. Never committed. Changing the Google password revokes the app password, so it must be made again.
- **Logs** never contain the code or the password in production; the email is masked (`a***@gmail.com`).
- `docs/03` (`emailCodes`), `docs/04` (endpoints, error codes, the register status change, configuration), `docs/05` (the two screens, the Login link, i18n namespace), `docs/06` (making the app password) and `docs/07` (cases below) are updated in the PR that builds each part.

### 2.12.6 Acceptance checks

| Check | Proves |
|---|---|
| Register → 202 and one mail with a 6-digit code; no user exists yet; the right code → 201, logged in, the Cash wallet and default categories exist | Verified sign-up works end to end |
| Register with a taken email → 409, no mail; a user created meanwhile → verify answers 409 | Existing accounts are safe |
| 5 wrong codes → `CODE_INVALID` with `attemptsLeft` 4…0, then even the right code → `CODE_EXPIRED`; a code after 10 minutes → `CODE_EXPIRED` | Codes can't be guessed or reused late |
| The same right code sent twice at once → one 201, one `CODE_EXPIRED`; exactly one user | Single use under a race |
| Resend within 60 s → 429 with `retryAfter`; the 6th send in an hour → 429; after a resend the old code fails | Resend limits, replaced codes |
| The 11th code email from one IP in 15 minutes → 429 | Gmail account protected from abuse |
| `forgot` for an unknown, a locked and an active email → the same 202 body, a `reset` row for each, and only the active one gets a mail; a wrong code on `reset` answers `CODE_INVALID` for all three | No account enumeration (D2) |
| Reset with the right code → 204; the old password fails; every session of that user is revoked and every linked chat is unlinked; a code for `signup` doesn't work for `reset` and the other way round | Password reset (D3) |
| The database holds no code and no password in plain text; production logs show no code | Storage and logging rules |
| No `GMAIL_*` in development → the code appears in the server log and the flow completes; in production → register logs straight in and `forgot` → 503 | Works without mail, escape hatch |
| Login, refresh, the bots and the existing test users behave exactly as before | Option B touches nothing else |

**Left to the builder:** file layout (`services/emailCodes.js` or inside `services/auth.js`), i18n keys and the exact wording (vi + en), the HTML of the email, how the code box shows its countdown, and the `nodemailer` version pinned at build time.

## 2.13 Admin monitoring: traces, errors, health and versioned agent config (planned)

> **Status (2026-12-01): built.** The traces of §2.13.1, the pages `/admin/traces` (list, detail, Routing view) and the message panel (Chat · Request · Actions · Session), and the scores of §2.13.2 are built (bundle B-MON-1, cards T83 and T84). Errors, health, tunnel self-heal and versioned config (§2.13.3 `/admin/errors` and `/admin/health`, §2.13.4, §2.13.5) are built too (bundle B-MON-2, cards T85 and T86); what stays for the person who runs the GPU host is installing the cron line, starting `monitor` and the drills (docs/06 §6.13 "Monitoring"). Designed in the "assistant monitoring" brainstorm of 2026-12-01, modelled on a typical chatbot admin console (traces, error log, prompts, skills). Decided by the owner in that session: our own traces inside `/admin` (not Langfuse or LangSmith), full text for admins with no time limit, editable prompts, skills and tools with versions, no cost or usage charts in this version.

**Why.** On 2026-12-01 the agent's quick tunnel died at 03:30 and every question got "Trợ lý đang bận bảo trì" until a person read the container logs hours later. Nobody could see it from the app, and nobody can see today why a question got the answer it got: the agent keeps only the node names and their milliseconds (`steps`, `timingsMs`), and a log line per node. An admin needs to open one turn and see what each node read, what it wrote, which prompt the model got, how the skills scored, which tools ran, and which prompt and skill versions answered; to see failures grouped by cause; to see at a glance whether the agent, its tunnel, vLLM and the database are up; and to fix a prompt or a skill without a deploy.

**Success looks like:** an admin opens `/admin/traces`, clicks a turn and, without reading any log, can say which skill was chosen and why (scores), what the model was asked and answered, which tools ran with what arguments, and which config versions were used; a dead tunnel shows red on `/admin/health` within 2 minutes; a prompt edit is live within 60 s and can be rolled back in one click.

**Decided.**
- **Our own traces in our app**, stored in our Atlas cluster, read only through `/api/admin/*` (`requireRole('admin')`). No third-party tracing service: questions and figures never leave our systems.
- **Full text, admin only, no time limit.** Each node's input, output and prompt are kept as they were. A size cap (§2.13.1) deletes the oldest traces instead of a time-to-live.
- **This changes two privacy rules on purpose:** §2.1 "Read other users' transactions" keeps Admin ❌ (privacy by design) with one stated exception, the assistant traces of §2.13, and the §2.11.6 rule "Logs carry only the turn id, node and error class" now covers *logs* (stdout) only: traces are not logs, and do hold the text. The Settings line under the "Trợ lý" switch says so (§2.13.6).
- **Prompts, skills and tools are editable with versions**; today's files stay the defaults ("version 0, from code").
- **Out of this version:** cost and usage charts, per-user analytics, an eval button, alerts by mail or chat. The health page shows problems; nobody is paged.

### 2.13.1 What a trace holds

One row per agent request in a new collection **`turnTraces`**: every `/v1/turn` (chat, confirm, schedule, event), every `/v1/receipt` and every category suggestion. It is written once, when the request ends, by the agent; for a call that got **no answer from the agent** (refused connection, timeout, a body that isn't the agent's JSON, such as the tunnel's error page) **or that the agent refused before handling it** (401 `UNAUTHENTICATED` for a wrong `AGENT_SECRET`, 422 for a body that fails validation: both are answered before any handler runs, so the agent writes no row, and Express maps both to `AGENT_UNAVAILABLE`) Express writes a **stub trace** with the error instead, so outages and a wrong secret show up as traces too. An error from a request the agent did handle (`AGENT_BUSY`, a 5xx it raised) has the agent's row, so no stub. A stub that fails to insert is logged (error class only) and never changes what the user is answered. `turnTraces` is shared like `pendingActions`, because Express writes no `agent*` collection beyond the `clearedAt` it already sets on `agentTurns` (§2.11.6): the agent's role gets `find`, `insert` and `remove` on it (the size cap of §2.13.1 deletes old rows) and `collStats` (to read its size); the app user inserts stubs and reads.

**Header:** `turnId` (the agent's own uuid, the id its log lines print; a stub trace has none), `requestId` (Express sends one on **every** agent call: for a turn, its idempotency id, the one `agentTurns` stores, unique per user; for `/v1/receipt` and a category suggestion, a uuid Express makes, an optional field of those two requests; the agent stores it on its row and a stub carries it, so a stub and a row can be matched), `kind` (`turn` | `receipt` | `categorize`), `trigger`, `userId`, `channel`, `threadKey`, `language` (`trigger`, `channel`, `threadKey` and `language` are null for a receipt or a category suggestion, whose requests have none of them), `route` (`rules` | `model`), `skillCode`, `retrieval` (`direct` | `choose` | `none`), `model` (or null; `route`, `skillCode`, `retrieval`, `model` and the tokens are also null on a stub), `promptTokens`, `completionTokens`, `ms` (total), `status` (`ok`, or the error code the request ended with, as the API already names them: `AGENT_UNAVAILABLE`, `AGENT_BUSY`, `DUPLICATE`, `RATE_LIMITED`, `INTERNAL`, …; never `VALIDATION_ERROR`: a 422 leaves no agent row and Express's stub carries `AGENT_UNAVAILABLE`), `reason` (the error class or short word: `TypeError`, `TimeoutError`, `status 502`), `degraded` (`[{node, reason}]`: a span that failed while the request still answered, e.g. `generate_answer` with `ModelFailed: timeout` when the rules answered instead, or a tool that raised), `configVersions` (`{ "prompt:generate_answer.vi": 3, "skill:so_du_vi": 0, … }`, every prompt and skill the request used; 0 = from code. Tools are versioned too but left out on purpose: a tool's `enabled` and `timeoutMs` act on the whole service, not on one turn, and a tool that was off simply did not run, which `toolCalls` shows), `request` (the body Express sent, never the bearer secret; a receipt's base64 image is replaced by the same `[image, … KB]` placeholder), `response` (the body the agent sent back, or the error), `actionId` (the `pendingActions` card it made or answered), `bytes`, `createdAt`.

**Spans:** `spans: [{ node, startMs, ms, status, error?, input, output, prompt?, retrieval?, toolCalls? }]`, one per graph node in the order they ran, recorded by the `traced()` wrapper in `agent/graph.py` that already times every node:
- `input`: the state fields the node reads; `output`: the fields it returned.
- `prompt`: for a node that asked vLLM, the messages exactly as sent (system and user), the JSON schema name, the raw text the model answered, its tokens and ms. A receipt image is replaced by `"[image, 412 KB, image/jpeg]"`: images are never stored (§2.2 non-goals).
- `retrieval`: for `recall_memory` and `find_skills`, the scores of §2.13.2.
- `toolCalls`: `[{ tool, args, ok, ms, resultSummary, ids?, error? }]` (`resultSummary`: "3 transactions", "2 wallets").
- `error`: the class and message of a node that raised.

**Size.** A text field over 20 KB is cut there and marked `truncated: true`. `TRACE_MAX_MB` (default 150; the free cluster has 512 MB for everything) is checked by the agent after an insert, at most once a minute: while `turnTraces` is bigger, the oldest rows are deleted in batches of 500. The traces page shows "Traces use 63 / 150 MB, oldest 14/10/2026". A rules-only turn is a few KB, a turn that used the model 20–40 KB.

### 2.13.2 Routing scores

`find_skills` ranks skills two ways and fuses them (`routing.rank`: word matches and bge-m3 cosine similarity, reciprocal rank fusion). Today only the fused score of the top 3 survives. The trace keeps, for **every enabled skill that scored**:

| Field | Meaning |
|---|---|
| `code`, `label` | The skill |
| `cosine`, `cosineRank` | Cosine similarity between the question's embedding and the skill's (e.g. 0.812), and its rank among skills |
| `words`, `decisive`, `wordRank` | Which trigger words and pairs matched, whether a decisive (anchor) word matched, and its rank by words |
| `score`, `rank` | The fused score (0–1, as today) and the final rank |
| `selected`, `why` | ✓ for the chosen skill; otherwise the reason: "gap to #1 below 0.15", "below the threshold". A disabled skill is not ranked, so it never appears here |

…and the **decision**: `retrieval` with its reason (`exact trigger` (the whole question is a trigger), `anchor` (an anchored skill's own words), `decisive pair` (a question phrase and an entity the question links), `gap`, `single`, `bare category + period`, `change verb → de_xuat_thao_tac`, `no match → agent mode` or `→ help text`), what followed (rules answered, the model chose, an ask-back was sent, agent mode started), and `embedMs`, `rankMs`. `recall_memory` keeps each memory row it matched with its cosine (used when ≥ 0.6, at most 5). When a model node chooses (`decide` among close skills, `decide_agent` among the 6 closest tools in agent mode, `decide_propose` for a change card, `llm_choose` for a category tie in a category suggestion), the span keeps the options it was offered with their cosine, what it picked and the arguments it filled.

### 2.13.3 Admin pages

All under `/admin`, behind `<AdminRoute>`, in vi/en and light/dark like the other admin pages. The admin menu gains **Trace · Lỗi · Tình trạng · Prompt · Kỹ năng & công cụ** (en: **Traces · Errors · Health · Prompts · Skills & tools**).

**`/admin/traces`: list.** Newest first, 20 a page. Filters: time range, channel, user email, kind, route, skill, status (ok or an error code), reason, degraded node, and text in the question. The list's answer carries `storage: {usedMb, maxMb, oldestAt}` for the size line. A row: the question (or "Ảnh hoá đơn" / "Receipt photo"), user, channel, skill, status chip (`ok`; `partial` when the status is `ok` but `degraded` is not empty, the list rows carry `degradedCount` for it; or the error code), total ms (red over 10 s) and tokens.

**Trace detail** (opens beside the list):
- **Header:** time, user, channel, language, kind, route, skill, model, latency, tokens, status and reason.
- **Timeline bar:** one coloured block per span, its width its ms, with the node names and ms under it.
- **Config used:** each prompt and skill version the turn used, as links to that version (§2.13.4).
- **Spans:** one collapsible card per node with its ms and status, and the tabs **Input · Output · Prompt · Retrieval · Tools**; a tab shows only when the span has it. JSON is pretty-printed; every box has Copy.
- **Routing view** (the Retrieval tab of `find_skills`, also summed up in Actions): the table and decision of §2.13.2, the chosen skill highlighted.

**Message panel** (right side of the detail, tabs):
- **Chat:** this turn as the user saw it: their question, then the reply bubble with its facts, sources line, follow-up chips and card (ask-back options, confirm card), marked "Lượt này / This turn".
- **Request:** `request` and `response` of the header, pretty-printed, each with Copy. For a stub trace, Response shows the error code and reason.
- **Actions:** what the turn did: the model's decision (skill or tool picked, with arguments, or "chosen by rules"), every tool call (name, arguments, ok/error, ms, result summary), the action results handed to `generate_answer`, and the confirm card if any (kind, `proposed` → `confirmed` | `cancelled` | `expired`, its result), linked to the trace of the confirm turn.
- **Session:** the user's other turns in the same `channel` + `threadKey`, oldest first, this one highlighted; a click opens that trace. Only that user's turns are listed.

**`/admin/errors`.** Failed traces grouped by `status` + `reason`, and degraded spans grouped by `node` + `reason` (a second table: the request answered, but a part failed, such as the model timing out), over a time range (default 24 h): count, first and last seen, channels, and "Xem trace / See traces" opening the list with that filter. Cards on top: errors in range, error rate (failed ÷ all traces), the most frequent group. No collection of its own: one aggregation on `turnTraces`.

**`/admin/health`.**
- **Now:** Express, MongoDB, the agent **through its public URL** (`agentPublic`: the path Express uses, so a dead tunnel is red; under it a small line "trên máy GPU / on the GPU host: ok|down" from `agentLocal`, so the admin sees at once whether the tunnel or the agent itself is down), vLLM and the embedder, each with its last good check: green `ok`, red `down`, amber `unknown` (it could not be checked because a part it depends on is down). `agentLocal` comes from the newest `agentHealthChecks` row, because Express cannot see the GPU host itself. Opening the page runs one live check from Express (its own database ping and `GET <AGENT_URL>/health`, 2 s timeout).
- **History:** a 24-hour strip, one box per 5 minutes per part (green, amber = some checks failed, red = all failed, grey = no data), and uptime % for 24 h and 7 days.
- **Heal line:** when the heal script restarted the tunnel in the last 24 hours (`monitor` copies its time into a row's `healed`), the page says when it last did, so the drill and an owner can see that the script acted.
- **Banner** when the agent has been unreachable for 5 minutes or more, or when no check has arrived for 5 minutes ("Không có dữ liệu từ máy GPU từ 09:12 / No data from the GPU host since 09:12").

### 2.13.4 Prompts, skills and tools with versions

**What can be edited:**
- **Prompts:** the full text of each file in `agent/prompts/` (per node and language: `decide.vi`, `generate_answer.en`, `read_receipt`, …).
- **Skills:** `enabled`, `description`, `examples`, `triggers`, `pairs`, `followups`, the vi/en templates, `maxSteps`. `code`, `mode` and the tool list stay in the YAML. The templates live only in the YAML (`agentSkills` does not hold them), so the skill's `version: 0` row is where the page shows them.
- **Tools** (`agentTools`): `enabled` and `timeoutMs`. The handler code, its parameters and its `sideEffect` stay in the repo; the page shows them read-only with the skills that use the tool.

**Versions.** New collection **`agentConfigVersions`**: `{kind: prompt|skill|tool, key, version, body, active, note, authorId, createdAt}`, one `active: true` per `(kind, key)` (unique partial index). The files are **version 0, "from code"**, used whenever no saved version is active (on start the agent writes, or replaces when the text changed, the one `version: 0` row of each prompt file, for each skill (its editable fields from the YAML, the vi/en templates included) and for each tool (`enabled` and `timeoutMs` from the registry), so Express, which reads Mongo only, can show them). A version-0 row is never `active`: "no active row" is what means "use the files", so resetting to code (activating 0) just clears `active` on the key's saved versions, so "Đặt lại theo code / Reset to code" always works and an empty collection behaves exactly as today. The API reports a computed **`activeVersion`** per key (0 when no saved version is active), and the pages' "Đang dùng / In use" chip sits on the version it names, version 0 included. (`agentSkills.version` and `agentTools.version`, which exist already, are unrelated to this version number.) Each save adds a version and makes it active; **Roll back** makes an older one active again (`POST /api/admin/config/:kind/:key/activate` → the agent's `POST /v1/config/activate`; the agent flips `active`, Express still writes nothing); nothing is ever deleted. Any two versions can be compared side by side. Roll back and reset are one click (history keeps every version, so either is undone the same way). Turning a skill or tool on or off asks for no note and shows no eval warning; editing text does.

**Saving goes through the agent** (the rule "Express never writes `agent*`" stays): `POST /api/admin/config/:kind/:key` → Express calls the agent's `POST /v1/config` with the bearer secret → the agent checks the draft with the same code that loads the files (a prompt must keep every placeholder its version 0 has, such as `[[f1]]`; a skill must pass the skill schema; a tool's `timeoutMs` is 100–60,000 ms, which covers `read_receipt`'s 50,000), writes the version and answers it. A skill draft that changes `code`, `mode` or the tool list is refused like any bad draft. A bad draft → 422 `CONFIG_INVALID` with the reason. With the agent down the save fails with `AGENT_UNAVAILABLE` and nothing changes.

**Going live.** Every 60 s the agent reads the active rows of `agentConfigVersions` (`find({active: true}, {kind, key, version})`, a few dozen rows) and compares the set of `(kind, key, version)` with the one it loaded; when the set differs, it reloads the active versions over the files (the `load()` cache of `agent/prompts` and the skill and tool rows `sync.py` keeps in memory) and embeds a skill again when a field `sync.skill_text` embeds changed: `labelVi`, `labelEn`, `description`, `examples` or `triggers`. A new save, a roll back and a reset (no active row left for the key) each change that set, so each goes live within 60 s. Every trace records the versions it used (`configVersions`).

**The save dialog warns:** "Prompt và kỹ năng thường được kiểm tra bằng bộ eval trước khi đổi (docs/07 §7.9.6); lưu ở đây bỏ qua bước đó. / Prompts and skills are normally checked with the skill eval before a change; saving here skips it."

### 2.13.5 Health checks and tunnel self-heal on the GPU host

Vercel's free plan runs a cron once a day, so the checks run on the GPU host, in two pieces with different rights:

**`monitor`** (a new service in `agent/docker-compose.yml`, built from the agent image: `python -m agent.monitor`; no GPU, read-only, `cap_drop: ALL`, no Docker socket; the heal script's state dir is bind-mounted read-only, for `healed` below) checks every 60 s:
- the agent **the way Express reaches it**: `GET <PROD_URL>/api/health/agent`, a new public Express route that calls `<AGENT_URL>/health` with a 2 s timeout and answers only `{agent: ok|down, vllm: ok|down|unknown}` (its own limit of 120 calls a minute per IP, so `monitor`'s one call a minute always passes; no detail, no secret; with `AGENT_URL` unset it answers `{agent: "not_configured"}`, and `monitor` stores `agentPublic: unknown` for it). So a dead tunnel, a stale `AGENT_URL` on Vercel and a stopped agent all read as `agentPublic: down`, and `monitor` never needs the tunnel URL itself;
- Express and MongoDB (`<PROD_URL>/api/health`);
- the agent, vLLM and the embedder **locally** (`http://127.0.0.1:<agent port>/health`): the agent is `ok` when `/health` answers 200, and vLLM and the embedder take the `vllm` and `embedder` fields it returns;
and writes one row to **`agentHealthChecks`** `{at, parts: {agentPublic, agentLocal, express, mongo, vllm, embedder}: ok|down|unknown, ms, healed?}` with the agent's MongoDB user (30-day TTL; no user data). A part is `down` when its check answered with an error, refused or timed out (2 s), and `unknown` when it could not be checked because a part it depends on is down (vLLM and the embedder when the agent is down). `/api/health/agent` follows the same rule: with the agent down it answers `{agent: down, vllm: unknown}`. If the host is down, rows stop arriving and the page shows grey plus the banner of §2.13.3.

**`tools/heal-agent-tunnel.sh`** (a host cron job, every minute, as the user who runs the compose project; decided by the owner on 2026-12-01). It reads no database: each run it makes the two checks itself, `<PROD_URL>/api/health/agent` and `http://127.0.0.1:<AGENT_LOCAL_PORT>/health` (2 s timeouts; the public one fails on an error, a refusal, a timeout or `agent: down`), and keeps its count of runs in a row in a small state file next to `healed`. It heals only the case a restart can fix: the public check failed and the local one passed on 2 runs in a row (the agent is fine, its tunnel or URL is not). Then: `docker compose … restart tunnel`, wait for the new `https://*.trycloudflare.com` line, check `<new URL>/health`, write it as `AGENT_PUBLIC_URL` in `server/.env`, `tools/vercel-env-push.sh production AGENT_URL`, redeploy the **current production build** (`vercel redeploy <production URL>`: same code, new variable; never a deploy of the checkout), and append the heal time to a state file in its state dir (`~/.local/state/sochitieu-agent/`); `monitor` has that dir bind-mounted read-only and copies the newest time it has not recorded yet into its next row's `healed`. At most once every 10 minutes and 6 times a day; a failed heal stops there and leaves the page red. With `agentLocal` down it does nothing: the container's `restart: unless-stopped` owns that. Its log (`~/.local/state/sochitieu-agent/heal.log`) has times and outcomes, never the URL's secret path or any token. Staging is never touched (decision D19: staging has no `AGENT_URL`).

### 2.13.6 Data, settings and setup

- New collections: `turnTraces` (shared: agent `find`/`insert`/`remove` + `collStats`, Express inserts stubs and reads; indexes `createdAt`, `(status, createdAt)`, `(userId, createdAt)`, `(channel, threadKey, createdAt)`, `requestId`, `turnId`; no TTL), `agentConfigVersions` (agent `find`/`insert`/`update`, Express reads; unique partial index `(kind, key)` where `active: true`, and `(kind, key, version)` unique), `agentHealthChecks` (`monitor`, with the agent's MongoDB user, `insert`; Express reads; TTL 30 days on `at`). `python -m agent.setup` creates them and their indexes (ten agent collections in all), and the `sochitieu_agent` role gains these rights.
- **Where the heal runs.** `tools/heal-agent-tunnel.sh` runs on the GPU host and needs, there: a checkout of the repo (for `tools/`), `server/.env` with `AGENT_PUBLIC_URL` and the Vercel project ids, and a logged-in Vercel CLI. It reads the compose project name, the compose files (including a host's own override file), the agent's local port and `PROD_URL` (for its two checks) from `agent/.env` (`AGENT_COMPOSE_PROJECT`, default `sochitieu-agent`; `AGENT_COMPOSE_FILES`; `AGENT_LOCAL_PORT`; `PROD_URL`), so no host path is in the repo.
- New endpoints, all `requireRole('admin')`: `GET /api/admin/traces` (filters, page), `GET /api/admin/traces/:id`, `GET /api/admin/traces/:id/session`, `GET /api/admin/errors`, `GET /api/admin/health`, `GET /api/admin/config/:kind` and `/:kind/:key/versions`, `POST /api/admin/config/:kind/:key` (save), `POST /api/admin/config/:kind/:key/activate` (roll back or reset to 0). New agent endpoints `POST /v1/config` (check and save a draft) and `POST /v1/config/activate` (roll back, or reset to 0), both with the bearer secret. New error code `CONFIG_INVALID` (422).
- New settings: `TRACE_MAX_MB` (agent, default 150); `PROD_URL` in `agent/.env` for `monitor`. New public route `GET /api/health/agent` (§2.13.5). New host script `tools/heal-agent-tunnel.sh` with its crontab line in docs/06.
- **Settings line** under "Trợ lý" becomes: "Câu hỏi được trả lời trên máy chủ của Sổ chi tiêu, không gửi cho bên thứ ba. Quản trị viên có thể xem lại câu hỏi và câu trả lời để sửa lỗi. / Questions are answered on Sổ chi tiêu's own server and never sent to a third party. Admins may review questions and answers to fix problems."
- **Logs** (stdout) keep the §2.11.6 rule: no question, figure or argument. Only `turnTraces` holds the text.
- `docs/03` (the three collections, the role), `docs/04` (endpoints, `/v1/config`, error code), `docs/05` (the five pages, the menu), `docs/06` (`monitor`, settings) and `docs/07` (cases below) are updated in the PR that builds each part; §2.2 gains F16 and §2.3 the five routes when they are built.

### 2.13.7 Build order

Two bundles, one branch and one PR each, through the reviewer and the merger (docs/08 §8.7.3). **B-MON-1 (built):** steps 1 and 2. **B-MON-2 (built):** steps 3 and 4.
1. **Traces:** `traced()` records spans; `turnTraces`, the size cap, Express stub traces; `/admin/traces` list and detail with the span tabs.
2. **Message panel and routing:** Chat · Request · Actions · Session; the scores of §2.13.2 in `routing.rank` and `recall_memory`, and the Routing view.
3. **Errors and health:** `/admin/errors`, `GET /api/health/agent`, the `monitor` service, `agentHealthChecks`, `/admin/health`, `tools/heal-agent-tunnel.sh`.
4. **Versioned config:** `agentConfigVersions`, `/v1/config`, the 60 s reload, `configVersions` on traces, the Prompts and Skills & tools pages.

### 2.13.8 Acceptance checks

| Check | Proves |
|---|---|
| A question on the web → one `turnTraces` row whose spans match `steps` in order, with input, output and, for a model node, the prompt and the raw answer | Traces are complete |
| A receipt photo → a `receipt` trace whose prompt shows `[image, … KB]` and no image bytes | Images are never stored |
| A normal user → 403 on every `/api/admin/traces|errors|health|config` route; the pages show the 403 screen | Admin only |
| Stop the agent and ask → a stub trace `AGENT_UNAVAILABLE · TypeError`; `/admin/errors` counts it; `/admin/health` turns the agent red within 2 minutes | Outages are visible |
| Stop the `monitor` service → grey boxes and the "no data since" banner after 5 minutes | A dead host is visible |
| Kill the tunnel's quick URL (restart `cloudflared` by hand, so production's `AGENT_URL` is stale) → within 5 minutes the heal script finds the new URL, pushes it and redeploys production; a question answers again; the health row shows `healed` | Tunnel self-heal |
| Stop the agent container → no heal is tried (`agentLocal` down); the page stays red until it is back | The heal only fixes what a restart can |
| A field over 20 KB is cut and marked; with `TRACE_MAX_MB=1` the oldest rows are deleted until under 1 MB | Size is bounded |
| `find_skills` on "momo còn bao nhiêu" → every scored skill with cosine, words, fused score; `so_du_vi` selected with its reason | Routing scores |
| The Session tab lists only that user's turns in that thread; a click opens the other trace | No other user's data leaks into a session |
| Edit `generate_answer.vi`, save → version 1 active; the next answer's trace shows `prompt:generate_answer.vi: 1` within 60 s; roll back → 0 within 60 s, and a reset to code the same | Versions go live and back |
| A prompt without its `[[f1]]` placeholder, a skill with a bad field → 422 `CONFIG_INVALID`, nothing saved | Bad config is refused |
| Turn off a skill → it no longer appears among the scored skills of new traces | Skill switches work |
| Logs (agent and Express stdout) still hold no question, figure or tool argument | The logging rule stands |

**Left to the builder:** the colours of the timeline, the JSON viewer component, page sizes, how the diff of two versions is drawn.

## 2.14 English prompts with the reply language from the model, Haiku 5.5 as a second model, and small talk (built)

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** §2.14.2 (Haiku next to Qwen, the picker, the consent dialog, the monthly limit, the admin Haiku switch, `/model`), the `assistantModel`, `haikuConsentAt` and `haikuEnabled` fields of §2.14.4 and the acceptance checks about Qwen, the picker and the limit. §2.14.1 (one English prompt, `lang`) and §2.14.3 (small talk) stand.

> **Status (2026-12-02): built (T88, T89 and T90, one bundle).** Asked by the owner on 2026-12-02. Decided in that conversation: the model detects the language of each question; the model is chosen in the chat bar; Haiku also reads receipts for a user who chose it; small talk covers greetings and money, not every topic; the assistant is Chi Tiêu Bot in Vietnamese and Financial Bot in English; the proposal's defaults were accepted (a separate `detect_language` call, the $5 monthly limit with the admin switch off by default, rule 7b, the picker in the chat bar and `/model` only). The ⚑ items are defaults taken while writing this section; change them here before the build if you want otherwise. Before it was built, §2.11 and §2.13 described what ran; they now describe it with the changes of this section.

**Why.** Three things the assistant does badly today:
- **Two copies of every prompt.** Each model node has a Vietnamese and an English prompt (`decide.vi.txt`, `decide.en.txt`, …), picked by the user's app language (`language` in `/v1/turn`), so an English question from a user whose app is in Vietnamese gets a Vietnamese answer, and every prompt fix must be made twice and versioned twice (`prompt:generate_answer.vi`, `prompt:generate_answer.en`, §2.13.4).
- **One model, no plan B.** When vLLM is down, slow or answers JSON that fails validation, the turn falls back to templates or the help text (§2.11.4), and a receipt photo gets "type the amount".
- **Only money questions.** "xin chào", "cảm ơn", "bạn làm được gì?", "how are you" or "làm sao để tiết kiệm?" have no amount, so `classify` reads them as a capture with no amount and the user gets the help text (§2.11.1 rule 8). People don't always talk in our skills' words.

**Success looks like:** "how much did I spend on food this month?" from a user whose app is in Vietnamese is answered in English, by the same English prompts that answer the Vietnamese question in Vietnamese; with vLLM stopped and the user on **Tự động / Auto**, the same question is answered by Haiku 5.5 and the trace says so; a user on **Qwen** sends nothing to Anthropic, ever; "chào bạn" gets a short friendly answer with three example questions instead of the help text, and "làm sao để tiết kiệm tiền ăn?" gets advice built on the user's own figures.

**What this changes on purpose.** §2.11's "Nothing goes to a third-party model" and the privacy rule of §2.11.4 ("Prompts go to `127.0.0.1` and never to a third party") now hold **only for users on Qwen**, which stays the default. A user who picks **Tự động** or **Haiku 5.5** sends, for the model calls of their turns, the same minimized input Qwen gets (facts, notes cut to 60 characters, long digit runs and emails masked; never a name, email, phone, chat name or chat id), and for a receipt the photo, to Anthropic's API. The picker says so before the first switch away from Qwen (§2.14.2). Everything else of §2.11 stays: every figure in a reply comes from our code and MongoDB, the guard (§2.11.4) checks every model's text, writes still need the user's confirmation.

### 2.14.1 One English prompt per node; the model names the reply language

**Prompts.** Each model node keeps **one prompt, written in English**: `decide`, `decide_agent`, `decide_propose`, `generate_answer`, `rewrite_question` (each replaces its `.vi` and `.en` files), and the new `detect_language` and `tro_chuyen` below; `llm_choose` and the four `read_receipt*` prompts are single files already. The prompt never assumes the user's language: it is told the reply language in its input (`"replyLanguage": "vi"`), and the text it writes (`generate_answer`, `tro_chuyen`, a rewrite) must be in that language. A Vietnamese question is still sent to the model as typed; nothing is translated.

**Skills and tools.** What the **model reads** about a skill or a tool is English only: a skill's `description` (today it is half Vietnamese, half English in one line: it becomes one English sentence) and its English label (`labelEn`); a tool's `description` (already English today, in `agent/tools/__init__.py`). What is **matched against the user's words** keeps both languages: `triggers`, `pairs`, `examples` (and so the bge-m3 embedding of a skill, which mixes both). What the **user reads** keeps both languages: `labelVi`/`labelEn` on chips, `followups {vi, en}`, and the templates `templates.vi` / `templates.en`, picked by the reply language.

**The reply language (`lang`).** A new node **`detect_language`** runs right after `load_context` on a `chat` turn:
- **Model gate open** (§2.11.4, and §2.14.2's model choice): one small model call with guided JSON `{"lang": "vi" | "en"}` (`max_tokens` 16; temperature 0 on Qwen) on the user's message as typed. The prompt says: Vietnamese written without accents ("thang nay an uong het bao nhieu") is `vi`; a message mixing both is the language of most of its words; a message too short to tell ("ok", "55k", "?", an emoji) is the fallback.
- **The fallback**, used when the gate is closed, the call fails, the answer is not `vi` or `en`, or the message is too short to tell: the user's app language, `language` of the request, as today.
- **Other triggers** have no text to read: a `schedule` or `event` turn uses `language`; a `confirm` turn uses the `lang` of the turn that made the card (kept on its `agentTurns` row and `pendingActions` row).

`lang` is written to the state and used by every later node: the templates, the sources line, the follow-up chips, the ask-back options, the confirm card and the text of `generate_answer` and `tro_chuyen` all come out in `lang`. ⚑ **Only the assistant's answer follows `lang`.** Express's own replies (drafts, `/today`, `/month`, the help text, quota and cap lines) keep the user's `language` setting, and `lang` never changes that setting (`/lang` and Settings still do). A turn's `lang` is stored on `agentTurns` and on its trace (the `language` field of §2.13.1 keeps the request's value; a new `lang` field holds the one used).

**Versions (§2.13.4).** Prompt keys lose their language: `prompt:generate_answer`, not `prompt:generate_answer.vi`. On the first start of the new code, `version: 0` rows are written for the new keys; saved versions of the old `.vi` and `.en` keys stay in `agentConfigVersions` as history, are made inactive, and are no longer loaded or shown in the Prompts page's list (an admin who wants an old edit copies its text into the new key). Traces made before keep their old keys.

### 2.14.2 Haiku 5.5 next to Qwen; the user picks in the chat bar

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** Haiku is the only model; there is no choice, no order, no limit and no switch of its own. "How Haiku is called" below still describes the client.

**The choice.** Each user has `assistantModel`, one of:

| Value | Label (vi / en) | Who answers a model call |
|---|---|---|
| `qwen` (default) | Qwen · máy chủ riêng / Qwen · our server | Qwen on our GPU only, as today. Nothing goes to Anthropic |
| `auto` | Tự động / Auto | Qwen first; **Claude Haiku 5.5 when Qwen fails** (below) |
| `haiku` | Haiku 5.5 | Haiku first; Qwen when Haiku fails or is not available |

It applies to every model call of the user's turns: questions, `detect_language`, `tro_chuyen`, the category tie of A7 (`llm_choose`) and **receipt photos** (decided by the owner: a user on `auto` or `haiku` has Haiku read the photo too). Scheduled turns use no model, so the choice does not touch them.

**"Qwen fails"** means the call raised `ModelFailed` (§2.11.4: vLLM unhealthy or not answering, a timeout, an error status, JSON that fails the schema or pydantic), and, for a receipt, a read that ends `NO_TOTAL`. Then, on `auto`, the **same prompt and the same JSON schema** go to Haiku, if Haiku is available (below) and at least 3 s of the turn's time budget are left. A text that fails the guard is **not** a failure: it gets the template answer, as today, and no second model is asked. On `haiku` the order is reversed. When both fail, the turn answers as today with the model off (templates, the help text, "type the amount" for a receipt).

**Haiku is available** when all of these hold, else every choice behaves as `qwen` and the picker shows the other two greyed out with "Chưa bật / Not enabled":
- `ANTHROPIC_API_KEY` is set in `agent/.env` (on the GPU host, never on Vercel; `tools/set-agent-secret.sh ANTHROPIC_API_KEY`, §2.14.4);
- the admin runtime switch **"Cho phép Haiku 5.5"** is on (`appSettings.haikuEnabled`, default `false`, on the Admin users page next to the assistant switch);
- this month's Haiku spend is under `HAIKU_MONTHLY_USD` (⚑ default 5): the agent adds every Haiku call's `usage` tokens × the price to `modelUsage {month, provider, inputTokens, outputTokens, usd}` (one `$inc` upsert per call, Vietnam month); from the limit on, Haiku is off until the month ends, and `/admin/health` says so.
The everyday caps of §2.11.4 (questions per user per day, 30 receipt reads) are unchanged and count Haiku answers like Qwen's.

**How the choice reaches the agent.** Express sends it on every agent request that may use a model: `/v1/turn`, `/v1/receipt` and the category suggestion gain **`assistantModel`** (`qwen` | `auto` | `haiku`, default `qwen` when absent, so an older Express still works). Express sends the user's choice, or `qwen` while `appSettings.haikuEnabled` is off; the agent applies the rest (the key, the monthly limit) and records what it did. The agent reads no user setting for it, so `usersForAgent` does not change. The drawer's "AI" indicator (`ai.on` of `GET /api/assistant/thread`, today off while the agent says vLLM is down) stays on for a user on `auto` or `haiku` while Haiku is available. ⚑ Deploy order as with every request change: the agent first (its request schemas refuse unknown fields), then Express.

**How Haiku is called** (in the agent service, Python, the official `anthropic` SDK; a second class next to `ChatModel` in `agent/llm.py`, with the same `ask()` so the nodes don't change):
- Model `claude-haiku-5-5` (`HAIKU_MODEL`), the Messages API, `output_config.format` with the node's JSON schema (the enums of the user's category and wallet ids stay, so Haiku cannot name another user's data either), the same `max_tokens` as the node's Qwen call, `output_config.effort: "low"` (short answers, low latency); no `temperature` (Haiku 5.5 refuses a non-default one), `max_retries` 0 and a timeout of the time left, like the Qwen client.
- A receipt photo goes as a base64 `image` block with the same four asks as Qwen (§2.6).
- A `refusal` stop reason, a 4xx/5xx, a timeout or JSON that fails validation is `ModelFailed`, exactly as for Qwen.
- The key is read only by the agent; Express never has it.

**The picker (web).** In the **chat bar** of the "Hỏi Copilot" drawer (§2.11.5), left of the input: a small select with the three labels and the current one shown ("Qwen", "Tự động", "Haiku 5.5"). Changing it saves at once (`PATCH /api/users/me { assistantModel }`; `auto` or `haiku` while Haiku is not available is 409 `MODEL_UNAVAILABLE` and changes nothing) and applies to the bots and receipts too. The picker reads **`GET /api/assistant/models`** → `{ assistantModel, haiku: "ok" | "off" | "not_configured" }` (`off`: the admin switch or the monthly limit; `not_configured`: no key, or the agent unset or not answering), which Express works out from `appSettings.haikuEnabled` and the agent's `/health` (asked at most once a minute, like the vLLM check). The **first switch away from `qwen`** opens a confirm dialog: "Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn sẽ được gửi tới Anthropic (Claude Haiku 5.5) khi mô hình này trả lời. Tên, email và số điện thoại không bao giờ được gửi. / Your question, the figures needed to answer it and your receipt photos will be sent to Anthropic (Claude Haiku 5.5) when it answers. Your name, email and phone number are never sent." with Đồng ý / Thôi; Thôi keeps `qwen`. Đồng ý stores the time in `users.haikuConsentAt` with the choice, so the dialog shows once per user; `/model tudong` or `/model haiku` in a chat stores it too (its reply carries the same sentence). Each model answer's badge names the model that worded it ("AI · Qwen", "AI · Haiku"); template answers keep "Theo mẫu". `POST /api/assistant/chat` and the thread rows gain `model` (`qwen` | `haiku` | null for a template) and `lang`.

**The picker (chats).** Telegram and Zalo have no bar, so the same choice is a command: **`/model`** shows the current one and the three values; `/model qwen`, `/model tudong` (`auto` also accepted) and `/model haiku` set it, and the reply says what was chosen and, for `tudong` or `haiku`, the same sentence about Anthropic. While Haiku is not available, `/model tudong` and `/model haiku` change nothing and say it is not enabled. Read without case or accents like every command (§2.4), an `other` reply for Zalo's quota, listed in `/help` in both languages.

**Settings line** under "Trợ lý" (§2.13.6) gains a sentence: "Nếu bạn chọn Tự động hoặc Haiku 5.5 trong ô hỏi đáp, Anthropic có thể trả lời thay máy chủ của chúng tôi. / If you choose Auto or Haiku 5.5 in the chat bar, Anthropic may answer instead of our server."

**Traces (§2.13.1).** The header's `model` names the model that answered (`qwen3.5-2b` or `claude-haiku-5-5`), a new `provider` (`local` | `anthropic`) and `assistantModel` (the user's choice at that time). A model span's `prompt` keeps what was sent to whichever model answered; a Qwen failure that Haiku covered is a `degraded` entry `{node, reason: "ModelFailed: timeout → haiku"}`. `/admin/errors` groups them like any degraded span.

### 2.14.3 Small talk and advice: the skill `tro_chuyen`

**Its name** (decided by the owner on 2026-12-02): the assistant calls itself **Chi Tiêu Bot** when it answers in Vietnamese and **Financial Bot** when it answers in English (`lang`), in greetings, in "bạn là ai?" / "who are you?" and in the prompts that word answers (`tro_chuyen`, `generate_answer`). ⚑ Screen titles stay as they are ("Hỏi Copilot" on the drawer).

**What it answers** (decided by the owner: money and greetings, not every topic):
- greetings, thanks and goodbyes ("xin chào", "chào bạn", "cảm ơn", "hello", "thanks", "bye");
- questions about the assistant ("bạn là ai?", "bạn làm được gì?", "how are you?", "what can you do?"): what it can do, with three example questions;
- spending and saving advice ("làm sao để tiết kiệm?", "tháng này nên chi ít lại khoản nào?", "how can I save on food?"), **built on the user's own figures**;
- anything else ("viết cho tôi bài thơ", the weather, the news): one friendly line that it only helps with the user's money, plus three example questions. ⚑ No investment, stock, crypto, loan or tax advice: it says it cannot help with that.

**The skill.** `tro_chuyen`, mode `agent`, trigger `chat`, searchable. Triggers and examples in both languages (the greetings and advice phrases above). Tools: `get_period_summary`, `get_category_totals`, `get_budgets`, `get_budget_pace` (read only), **at most 2 steps**: a greeting runs no tool; advice reads this month and, when it helps, last month. Two follow-ups ("Tháng này tôi chi bao nhiêu?", "Khoản nào tăng nhiều nhất?" and their English).

**Routing.**
- `find_skills` finds it by its own words, and it is not an anchored skill: a text that is one of its triggers as a whole ("xin chào", "hello", "bạn là ai") is an exact trigger, and a text whose only word hits are its words ("chào các bạn", "cảm ơn bạn nhiều") goes `direct` too. When a skill the rules answer also has words in the text, those win and small talk's words count for nothing, so a question about the figures is never taken by a greeting word: "chào bạn, tháng này tôi chi bao nhiêu?", "hello, how much did I spend this month?" and "tiền cháo tuần này bao nhiêu" ("cháo" folds to "chào") are answered by `thu_chi_ky` or `chi_theo_danh_muc`. The one exception is an advice phrase of small talk ("lời khuyên chi tiêu", "làm sao để tiết kiệm", "cách tiết kiệm", "nên chi ít lại", "how can I save", "spending advice"): it is the question itself and may hold a word a data skill owns ("chi tiêu"), so then it is the rules' words that count for nothing and "cho tôi lời khuyên chi tiêu", "làm sao để tiết kiệm chi tiêu" and "give me spending advice" are `direct` on `tro_chuyen`, not the month summary. Small talk reads "cháo" (congee) and "chảo" (pan) as typed, not as the greeting "chào", so a bare "cháo" is a text with no amount like "phở" (the line below); "chào" and "chao" stay greetings. Today `find_skills` ranks pipeline skills only, so it now also ranks every `searchable` agent-mode skill; `hoi_tu_do` and `de_xuat_thao_tac` stay `searchable: false`.
- **`none` with the model gate open** no longer goes straight to `hoi_tu_do`: `decide` chooses between `hoi_tu_do` (a question about the user's data) and `tro_chuyen` (anything else), with guided JSON over those two codes.
- **Model gate closed**: a `direct` hit on `tro_chuyen` answers from its templates in `lang` (a greeting with what the assistant can do and three example questions; advice gets one line saying advice needs the AI model, plus `/visao` and `/dubao`, which work without it). `none` keeps today's help text with three example questions.

**The answer.** The model writes the text in `lang`, at most 4 short sentences (Zalo and Telegram's 1,500-character limit is far away). The guard of §2.11.4 applies with **one change for this skill only**: the verdict words (`tăng`, `giảm`, `vượt`, `more`, `less`, …) are allowed, because advice needs them ("hãy giảm chi ăn ngoài"); digits, number words, ids, JSON, URLs, @names and emails are still refused, so every figure is a `[[factId]]` our code fills, and a claim that something was saved or changed is still refused. A guard failure gives the template answer.

**`classify` (Express, §2.11.1).** A new rule **7b**, after rule 7 and before rule 8: a single-line text with **no number at all** (not even a bare one, after rule 5 has taken time phrases and counts out) and at least one letter → **question**. So "xin chào", "cảm ơn nhé", "how are you" and "làm sao để tiết kiệm" reach the agent instead of the help text. What is handled before `classify` keeps its place (`ok`, `huy`, `hoàn tác`, `khôi phục`, an ask-back reply `1`–`3`, a category name typed on Zalo under a fallback draft, `chia N`; §2.11.1 and the bot core), so none of them turns into small talk. "phở" alone, which today gets the help text for a message with no amount, now goes to the agent too: when such a text links one of the user's categories or is a single word, the answer (template or model) ends with the line "Để ghi chi tiêu, thêm số tiền, ví dụ: phở 45k / To record it, add an amount, e.g. phở 45k". On the web, QuickAdd shows the question chip for these texts (§2.11.1).

A `tro_chuyen` answer is an assistant answer: it counts against the daily question cap, is an `assistant` reply for Zalo's quota (§2.11.6), and with the agent unset, down or busy the user gets the help text as today.

### 2.14.4 Data, settings, setup and the key script

> **Superseded by [§2.15](#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91) (2026-12-03):** `assistantModel`, `haikuConsentAt`, `haikuEnabled`, `MODEL_UNAVAILABLE`, `GET /api/assistant/models`, `HAIKU_MONTHLY_USD` and the `off` state of `/health` are gone. `modelUsage`, `ANTHROPIC_API_KEY`, `HAIKU_MODEL`, the key script and the other lines stand.

- `users` gains `assistantModel` (`qwen` | `auto` | `haiku`, default `qwen`) and `haikuConsentAt` (date, unset until the first switch away from Qwen), set by `PATCH /api/users/me` (zod enum) and by `/model`. `usersForAgent` does not change: Express sends `assistantModel` on each request (§2.14.2).
- `/v1/turn`, `/v1/receipt` and the category suggestion's request gain `assistantModel` (optional, default `qwen`). New Express routes: `GET /api/assistant/models`; `PATCH /api/admin/assistant` gains `haikuEnabled` next to `assistantEnabled`. New error code `MODEL_UNAVAILABLE` (409).
- `agentTurns` gains `lang` and `provider` (`model` is there already and now may also hold `claude-haiku-5-5`); `pendingActions` gains `lang`; `receiptReads.reader` may also be `haiku` (⚑). `turnTraces` gains `lang`, `provider`, `assistantModel` (§2.14.2).
- New collection `modelUsage` `{month, provider, inputTokens, outputTokens, usd}`, unique `(month, provider)`, written by the agent (`find`, `insert`, `update` for the `sochitieu_agent` role; `python -m agent.setup` creates it), read by Express for `/admin/health`.
- `appSettings` gains `haikuEnabled` (default `false`).
- New settings in **`agent/.env` only** (never on Vercel): `ANTHROPIC_API_KEY` (unset → Haiku is not available), `HAIKU_MODEL` (default `claude-haiku-5-5`), `HAIKU_MONTHLY_USD` (default 5). The agent's `/health` gains `haiku: ok | off | not_configured` (`not_configured`: no key; `off`: the monthly limit is reached; the agent's role cannot read `appSettings`, so the admin switch is Express's alone, and Express adds it when it answers `GET /api/assistant/models`). Express reads the field to grey out the picker and `/model`, and `/admin/health` shows it with the month's spend. `/health` makes no call to Anthropic and does not test the key.
- `requirements.txt` of the agent gains the `anthropic` SDK, pinned like the others.
- **`tools/set-agent-secret.sh KEY [KEY...]`** (built with this spec; docs/06): the agent's `tools/set-secret.sh`. For each key it asks for the value hidden, refuses a multi-line paste, a `#` or a leading quote, and saves it in `agent/.env` (mode 600), never on Vercel and never printed. For `ANTHROPIC_API_KEY` it first checks the key against Anthropic (`GET /v1/models/claude-haiku-5-5`, the key sent through curl's stdin, never on the command line) and saves nothing on a 401 or 403. `--restart` then recreates the `agent` container with the compose project and files of `agent/.env` (`AGENT_COMPOSE_PROJECT`, `AGENT_COMPOSE_FILES`, as `tools/heal-agent-tunnel.sh` reads them), so the new value is loaded; `--remove KEY…` deletes the lines. Example: `tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY`.
- `docs/01` (the second model), `docs/03` (fields, `modelUsage`, the role), `docs/04` (`/model`, `PATCH /users/me`, Haiku client, `/health`), `docs/05` (chat bar picker, dialog, badges), `docs/06` (the key script, settings), `docs/07` (§7.12: the cases TC-F17-01…99 and the charters MT-16 to MT-18) and `docs/08` (§8.7.4: the cards) carry the planned parts since this spec; the PR that builds each part moves its part from planned to built and adds the cases to `test-cases.json`.

### 2.14.5 Build order

Three cards, one bundle, **B-LANG = T88 → T89 → T90** (they share `agent/llm.py`, `agent/graph.py` and the prompts; one branch, one PR), through the reviewer and the merger (docs/08 §8.7.4). The new feature is **F17 Assistant languages, models and small talk**, its cases TC-F17-01…99 and its charters MT-16 to MT-18 are in docs/07 §7.12:
1. **T88, English prompts and `lang`:** the merged prompts, English skill descriptions, `detect_language`, `lang` through the templates, the confirm card and the traces, the version keys of §2.14.1.
2. **T89, Haiku 5.5:** the Haiku client and fallback, `assistantModel`, `modelUsage` and the monthly limit, the admin switch, `/health`, the chat bar picker with its dialog, `/model`, the badges, the trace fields, receipts on Haiku.
3. **T90, Small talk:** `tro_chuyen` with its templates and guard rule, the `none` choice in `decide`, `classify` rule 7b and the "add an amount" line.

### 2.14.6 Acceptance checks

| Check | Proves |
|---|---|
| A user whose app is in Vietnamese asks "how much did I spend on food this month?" → the answer, chips and sources line are in English; the same user asks in Vietnamese → Vietnamese; `/today` stays Vietnamese | The reply follows the question, not the setting |
| "thang nay an uong het bao nhieu" (no accents) → Vietnamese; "ok" or "55k" → the app language; with the model gate closed every answer is in the app language | Detection and its fallback |
| `agent/prompts/` has one file per node, no `.vi` / `.en`; a saved `prompt:generate_answer` version goes live within 60 s and is used for both languages | One prompt per node |
| A user on Qwen, vLLM stopped → the template answer and no request to Anthropic (the fake Anthropic client fails the test on any call) | Qwen users never reach Anthropic |
| A user on Tự động, vLLM stopped → Haiku answers; the badge says "AI · Haiku"; the trace has `provider: anthropic` and a degraded `ModelFailed → haiku` | The fallback works and is visible |
| A user on Haiku 5.5, Anthropic answering 500 → Qwen answers | The reverse fallback |
| A Haiku reply that names an id outside the enum, or a text with a digit → refused like Qwen's (template answer) | Same schema and guard for both models |
| `ANTHROPIC_API_KEY` unset, the admin switch off, or `modelUsage.usd` at the monthly limit → the picker greys Tự động and Haiku 5.5; `/model haiku` changes nothing and says so; a user already on `auto` is answered as on `qwen` | Haiku is off unless allowed |
| The first switch away from Qwen shows the Anthropic dialog; Thôi keeps Qwen; the choice made on the web is the one `/model` shows on Telegram | Consent and one setting everywhere |
| A receipt photo of a user on Tự động with vLLM stopped → Haiku reads the total; the trace's prompt shows `[image, … KB]` | Receipts follow the choice |
| "xin chào", "cảm ơn", "how are you" → a short friendly answer with three examples, no draft, counted against the daily cap; with the model off → the greeting template | Small talk reaches the agent |
| "làm sao để tiết kiệm tiền ăn?" → advice whose figures are `[[fact]]`s from this month's tools; "viết cho tôi một bài thơ" → the one-line redirect; "nên mua cổ phiếu nào?" → it cannot advise on investments | Advice stays on the user's money |
| "phở" alone → an answer ending with "add an amount, e.g. phở 45k"; "phở 45k" → a draft as today; on Zalo a category name typed under a fallback draft still moves the draft | Capture and the earlier rules are unchanged |
| `tools/set-agent-secret.sh ANTHROPIC_API_KEY` with a wrong key → "rejected by Anthropic", nothing saved; with a good key → saved in `agent/.env`, not in `server/.env`, no Vercel call; the value never appears in the output or `ps` | The key script |

**Left to the builder:** the prompts' wording, the exact trigger lists of `tro_chuyen`, the picker's look on phones, the `modelUsage` price table's place in the code (Haiku 5.5: $0.10 input and $0.50 output per million tokens for prompts up to 100K tokens).

## 2.15 Claude Haiku 5.5 only: Qwen, vLLM, the model picker and the monthly cap leave (built, T91)

> **Status (2026-12-03): built (T91, card #176, one PR).** Decided by the owner on 2026-12-03; the ⚑ items are defaults taken by the orchestrator because the owner had no preference. It **supersedes** the Qwen parts of §2.6, §2.11 (decided list, §2.11.4) and §2.14 (§2.14.2, the data of §2.14.4 and its acceptance checks about Qwen, the picker and the limit). Those sections are left as they were written (they record why the system looked the way it did); each carries a one-line pointer to this one, and where they disagree, **this section wins**.

**Why.** §2.14 built Claude Haiku 5.5 next to Qwen, with a picker, a consent dialog, an admin switch and a monthly limit. Running both is two models to keep alive (a GPU host with vLLM, a model picker, a fallback order), a model that answers worse than Haiku, and a per-user choice nobody needs to make. The owner chose one model for everything.

**Success looks like:** every model call of the assistant goes to one client, Claude Haiku 5.5 (`claude-haiku-5-5`): questions, the language of each question, small talk, the category tie and **receipt photos**; there is no Qwen, no vLLM (the GPU serves bge-m3 only), no picker, no `/model`, no per-user model setting, no second admin switch and no monthly cap; with no key or with Anthropic failing, the rules and templates answer exactly as they did with the model off, and a receipt photo makes the bot ask for the amount; the admin Health page shows the month's spend.

### 2.15.1 Decisions

Decided by the owner (2026-12-03):
- **One model.** Every model call of the assistant goes to Claude Haiku 5.5 (`claude-haiku-5-5`): the graph nodes (`classify`'s question path: `decide`, `generate_answer`, `rewrite_question`, `detect_language`, small talk `tro_chuyen`), the category tie (`llm_choose`) and receipt photos (Haiku reads them, with image input).
- **Qwen is removed:** the vLLM service, its settings (`VLLM_BASE_URL`, `LLM_MODEL`), the Qwen chat client, `fake_vllm`, the unused standalone receipt service `agent/receipts/` and its CI step.
- **The model choice goes away:** no picker in the chat bar, no `/model` command, no `assistantModel` field (the user model, `PATCH /users/me`, the agent's request bodies, the traces), no 409 `MODEL_UNAVAILABLE`.
- **No monthly spend cap.** `HAIKU_MONTHLY_USD` and the limit logic are gone. `modelUsage` keeps counting the month's tokens and dollars so the admin Health page shows the spend. The only backstops are the everyday per-user caps of §2.11.4 (30 web questions, 20 Telegram, 10 Zalo, 5 WhatsApp, 30 receipt reads a day), which stay, and **a spend limit set in the Anthropic Console** (docs/06 §6.13 says to set one: the app has no limit of its own).
- **bge-m3 runs on the GPU** (the owner decided on 2026-12-03, replacing this card's first draft, which moved the embedder to the CPU). The agent keeps its GPU reservation in `agent/docker-compose.yml` (the nvidia device, "bge-m3 runs on the GPU"), the image installs torch the normal way (no PyTorch CPU index), and the embedder is loaded with no device, so sentence-transformers uses CUDA when it is there and falls back to the CPU by itself. vLLM and Qwen stay removed: the GPU serves bge-m3 only, a few GB.
- **When Haiku cannot answer** (no key, an Anthropic error or timeout, a refusal, the agent down) the rules and templates answer as today, and a receipt photo makes the bot ask for the amount.

Defaults taken (⚑, the owner had no preference):
- ⚑ **One switch.** The admin assistant switch (`appSettings.assistantEnabled`, with `ASSISTANT_ENABLED`) decides whether the AI is on. The separate "Cho phép Haiku 5.5" switch (`appSettings.haikuEnabled`), the consent dialog and `users.haikuConsentAt` go. Where a user turns the assistant on (Settings, "Trợ lý"), one line says the answers are made by Claude (Anthropic); the drawer says it in its header.
- ⚑ **The Health page** drops the vLLM line and keeps the Haiku line, now with two states (`ok`, `not_configured`) and the month's spend.
- ⚑ **A receipt Haiku cannot read** is the same answer as before: `NO_TOTAL` or `UNREADABLE` (422 `RECEIPT_UNREADABLE` on the web, the bot asks for the amount) and, for no answer at all (Anthropic down, slow, an error status, a refusal), 503 `AGENT_UNAVAILABLE` (the bot says the reader is not answering and asks for the amount). There is no second reader and no re-read by another model.
- ⚑ **A photo of more than about 5 MB** is not read: Anthropic refuses an image that large, which is a failed call, so the user is asked for the amount (the web upload is 4.5 MB at most and Telegram compresses photos, so this is rare).

### 2.15.2 What changes

**One client.** `agent/llm.py` keeps `HaikuModel` (Messages API, `output_config.format` with the node's JSON schema, `effort: "low"`, no `temperature` or `top_p` (Haiku 5.5 refuses them), adaptive thinking left at its default (no `budget_tokens`), `max_retries=0`, `DefaultHttpxClient(trust_env=False)`, the fixed `https://api.anthropic.com` base address, a `refusal` stop reason is a failure) and the single exception `ModelFailed` (down, timeout, status, refusal, not_json, deadline). `ChatModel`, `Models`, `Ordered` and the model order are deleted. A request's model is one small object (`HaikuTurn`): the gate's last question is "is there a key?", and it records every call into the trace. Every node asks it exactly as before (`decide`, `generate_answer`, `rewrite_question`, `detect_language`, the `decide` choice of `hoi_tu_do` or `tro_chuyen`, `llm_choose`, the four asks of a receipt), with the same prompts and schemas: nothing a user sees of the question engine changes except who words the text.

**A short memory of "Anthropic is not answering".** Haiku is the only model, so a slow or unreachable Anthropic would make every question wait for its own timeout (the language detection first, then the choice: about 10 s each; a receipt up to 45 s). `HaikuModel` therefore remembers a call that **timed out or could not connect** for 10 s (`DOWN_SECONDS`): in that time its calls raise `ModelFailed('down')` at once, with no request, and the turn answers by the rules or templates as it does with no key; the first call after the 10 s goes out again. An error status, a refusal or a wrong text starts no such time (they come back at once, so nothing waits). The answers stay what they were; only the waiting goes.

**The gate.** `allowLlm` is what it was (§2.11.4: `ASSISTANT_ENABLED`, the admin switch, the user's "Trợ lý" switch, the channel list, Zalo's quota; the daily cap), and the agent adds one condition that Express cannot know: it has `ANTHROPIC_API_KEY`. The user's Haiku-specific settings are gone, so nothing else decides.

**Receipts.** `POST /v1/receipt` makes the same four asks at once (direct read, line copy, verbatim transcript, printed numbers) with the photo as a base64 `image` content block (`{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg" | "image/png", "data": …}}`) next to the prompt, and `check_total` and the picker (plain code, §2.6) decide the total exactly as before: a total is shown only when a printed line names an amount to pay and a re-read prints it. The reply shape is unchanged (`total`, `merchant`, `date`, `items`, `currency`, `confidence`, `reconciliation`, `model`, `ms`, or `{error}`), `receiptReads.reader` is `haiku`. The picker's code and tests move from `agent/receipts/` into the agent package (`agent/receipt_picker.py`, `agent/tests/test_picker*.py`); the standalone service, its Dockerfile, compose file and CI step are deleted. §2.6's "Qwen reads every photo" now reads "Haiku reads every photo", and its sentence that no photo goes to a third party is no longer true (see "Privacy" below).

**Privacy (changes §2.11 and §2.14).** The assistant is no longer local. For every model call of the user's turns the minimized input of §2.11.4 goes to Anthropic: the standalone question, facts, notes cut to 60 characters, long digit runs and emails masked, the user's own category and wallet names and ids as enums; **never** a name, email, phone, chat name or chat id, and never the user id; for a receipt, the photo. The key is read only by the agent service, never logged, never sent by Express. Anthropic's address is fixed in code (`ANTHROPIC_BASE_URL` and proxy variables are not read). The Settings line and the drawer header say so (below).

**Health.** The agent's `GET /health` is `{embedder, model, haiku}`: `haiku` is `ok` with a key and `not_configured` without one (it makes no call to Anthropic and does not test the key); `vllm`, `gpuFreeMb` and `off` are gone. `GET /api/health/agent` (Express, public) is `{agent}` or `{agent: "not_configured"}`. `monitor` checks `agentPublic`, `agentLocal`, `express`, `mongo` and `embedder` (no `vllm`); older `agentHealthChecks` rows that still have a `vllm` part age out with their 30-day TTL and the page ignores that part. `GET /api/admin/health` has the parts without `vllm`, and its `haiku` line is `{ state: "ok" | "not_configured", month, usd, inputTokens, outputTokens }`. The drawer's `ai.on` (`GET /api/assistant/thread`) is false when the gate is closed, or the agent says `haiku: "not_configured"`; an agent that does not answer its `/health` says nothing about the key and does not turn it off (a turn that then fails gives the help text, as before).

**Removed from Express and the web:** the model picker and its consent dialog (chat bar), `GET /api/assistant/models`, `assistantModel` and `haikuConsentAt` on the user (the model, `PATCH /api/users/me`, the agent bodies, the traces), `appSettings.haikuEnabled` and the second admin switch, `MODEL_UNAVAILABLE`, the `/model` bot command (and its place in `/help`), the badge "AI · Qwen" (a row answered by Qwen before this change shows the plain "AI" badge). **Kept:** the model badge "AI · Haiku", `model` and `lang` on answers and thread rows, `modelUsage`, the admin assistant switch, the "Trợ lý" setting.

**The Claude line.** One line where the assistant is turned on, in Vietnamese and English: Settings → "Trợ lý": "Câu trả lời của trợ lý do Claude (Anthropic) tạo ra. Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn được gửi tới Anthropic; tên, email và số điện thoại thì không bao giờ. / The assistant's answers are made by Claude (Anthropic). Your question, the figures needed to answer it and your receipt photos are sent to Anthropic; your name, email and phone number never are." The drawer shows the first part under its title ("Câu trả lời do Claude (Anthropic) tạo ra." / "Answers are made by Claude (Anthropic)."), and not while the model is off (those answers are templates).

**Tests that move.** The tests of the Qwen client, the order of two models, the picker, `/model`, the cap and the second switch are deleted on purpose (the new cases below cover the one-model behaviour); the other agent tests keep their assertions and run against the fake Anthropic instead of the fake vLLM (§7.13). The end-to-end waits of the Playwright config are raised (below).

### 2.15.3 Data, settings and setup

- `users` loses `assistantModel` and `haikuConsentAt`. **No migration:** stored values stay in old documents and are ignored (Mongoose reads only the fields it declares, and nothing returns the raw document).
- `appSettings` loses `haikuEnabled` (a stored value is ignored). `turnTraces` loses `assistantModel` (older rows keep theirs; the pages ignore it).
- `modelUsage {month, provider, inputTokens, outputTokens, usd, calls}`, unique `(month, provider)`: unchanged except for one new counter, `calls` (the number of calls that answered), which the skill eval reads in place of vLLM's request counter. The agent still writes it with one `$inc` upsert per call that returned `usage`; a count that cannot be written is logged by class and never costs the answer; **nothing reads it to refuse a call**. Prices (Haiku 5.5, per million tokens, prompts up to 100K tokens): $0.10 in, $0.50 out.
- **Settings.** `agent/.env` loses `VLLM_BASE_URL`, `LLM_MODEL` and `HAIKU_MONTHLY_USD` (a leftover value is ignored, the service still starts); it keeps `ANTHROPIC_API_KEY` (unset: the model is off), `HAIKU_MODEL`, `EMBED_MODEL`, `HF_HOME`, `TRACE_MAX_MB`, `AGENT_SECRET`, `MONGODB_URI_AGENT`, `PROD_URL`. `agent/models.lock` loses the Qwen line. `requirements.txt` loses `openai`. `.github/workflows/ci.yml` loses the receipts step.
- **Request bodies.** `/v1/turn`, `/v1/receipt` and `/v1/categorize` no longer carry `assistantModel`. **Deploy order:** the agent first, then Express. The new agent **accepts and ignores** an incoming `assistantModel` (a staging build of T89 sends it) and **works with the Express that is in production now** (the release before T89 sends none and gates by `allowLlm` alone). The agent's other request schemas stay strict.
- **bge-m3** is loaded with no device (CUDA when there is one, the CPU otherwise); the image installs torch the normal way; `agent/docker-compose.yml` has the services `agent`, `tunnel` and `monitor`, and only the agent keeps its GPU reservation.
- **End-to-end timeouts.** The release verification of 2026-12-02 failed only on 15 s heading waits that timed out while the shared host ran at load 40 to 550. The Playwright config raises the `expect` timeout from 15 s to 30 s and the test timeout to match; no assertion changes.

### 2.15.4 Build order

One card, one branch, one PR (T91, #176), through the reviewer and the merger (docs/08 §8.7.5). Feature **F18 Claude Haiku 5.5 only**, cases TC-F18-01…60 in docs/07 §7.13:
1. This section; the new cases written red.
2. The agent: one client, one request model object, receipts on Haiku, the picker moved, the embedder staying on the GPU, `/health`, `monitor`, `modelUsage.calls`, the compose file, CI, the eval.
3. Express: the gate, the bodies, `ai.on`, Health, the removed routes, fields, switch and `/model`.
4. The web: no picker, no dialog, no second switch, the Claude line, the Health page.
5. The docs, the feature map, `.env.example`, the Playwright timeouts, the old tests updated or deleted on purpose.

### 2.15.5 Acceptance checks

| Check | Proves |
|---|---|
| With a key, every model call of a turn (language, decide, the question-asking graph, small talk) and of a categorization tie reaches the fake Anthropic as `claude-haiku-5-5` with `output_config.format` JSON, `effort: low`, no `temperature` or `top_p`; no other host is touched | One client for everything |
| A receipt photo is read by Haiku through an `image` block with the four asks, the reply keeps its shape, the row's reader is `haiku`, the trace holds `[image, … KB]`; a photo whose total is not printed gives `NO_TOTAL`; a failed call gives 503 `AGENT_UNAVAILABLE` and no row | Receipts on Haiku |
| No key: no request at all; pipeline skills and templates answer; a receipt is 503 and the bot asks for the amount; `/health` says `haiku: not_configured`; the drawer's `ai.on` is false | Model off is the rules |
| Anthropic answering 500, 401, 429, a timeout, a refusal, text that is not JSON or JSON of another shape → the template or help answer, route `rules` or `fallback`, a 200, one degraded entry in the trace; no second model is tried | Failure never breaks a turn |
| After a call that timed out or could not connect, the next calls within 10 s make no request (a question gets its rules answer at once, a receipt is 503) and the first call after that goes out; an error status starts no such time | Anthropic down costs one timeout, not one per call |
| A month whose `modelUsage.usd` is far above the old $5 limit still gets Haiku answers; `HAIKU_MONTHLY_USD=1` in the environment changes nothing and does not stop the start; the Health page shows the spend | No cap |
| `/v1/turn`, `/v1/receipt` and `/v1/categorize` accept a body with no `assistantModel` (the production Express) and one with `assistantModel: "auto"` (a staging build), answer the same, and keep it out of the trace | Both Expresses work with the new agent |
| `git grep -i vllm` finds nothing outside the docs history; no `openai` in the requirements; no `agent/receipts/`; the CI file has no receipts step; the compose file has no `vllm` service and the agent keeps its GPU reservation; the embedder is created with no device | Qwen and vLLM are gone, the GPU serves bge-m3 only |
| The chat bar of the drawer has no model select and no consent dialog; `/model` is not a command and is not in `/help`; `GET /api/assistant/models` is 404; `PATCH /api/users/me` with `assistantModel` changes nothing; the admin page has the one assistant switch; the user model has no `assistantModel` | The choice is gone |
| Settings → "Trợ lý" and the drawer say the answers are made by Claude (Anthropic), in Vietnamese and English | The Claude line |
| The admin Health page has no vLLM row, shows the Haiku line with `ok` or `not_configured` and the month's spend in dollars and tokens, and an older row with a `vllm` part does not show it | Health |
| The PR carries screenshots of the drawer without the picker, the Claude line and the Health page with Haiku and spend | The owner can see it |

**Left to the builder:** the exact wording of the Claude line (above is the default), how the Health page lays out the spend, the file layout of the one request model object, and the number the Playwright waits are raised to (30 s is the default here).

## 2.16 Calm notebook: a new look and the name Finance Copilot (T92 built, T93 to T96 planned)

> **Status (2026-12-04): T92 built (card #180, one PR); T93 to T96 planned (cards #181 to #184).** Decided by the owner on 2026-12-04; the ⚑ items are defaults taken by the coder of T92 because the card did not say. It changes how the web app looks and what it is called. It adds no feature, no API, no data and no bot change.

**Why.** The look of 2026-11 (draft 3 of the owner's design: sky-to-pink gradients, pill buttons, a glassy app bar, a pale wash behind every page, thin weight-300 headings) read as a consumer-fintech toy. The product is a notebook for money: its users look at it for a few seconds in the evening and sit down with it once a month ([docs/PRODUCT.md](PRODUCT.md): users, principles, anti-references). The design reference is `docs/design/calm-notebook/` (`mockups.html` draws every frame; `png/` has the renders; the **Foundations** frame is the specification of T92).

**Success looks like:** every page, in light and in dark, uses the same few colours and each one means something (spend in ink with "−", income green with "+", 80 % and over amber, over budget red, and the violet-ink accent only for the main action and the current selection); the shell is the same at 1440 px and at 390 px as the frames; a 14-digit amount fits a 360 px screen; the web app calls itself **Finance Copilot** everywhere a person reads it.

### 2.16.1 Decisions

Decided by the owner (2026-12-04):
- **The web app is renamed Finance Copilot:** the browser title (`index.html` and every page's `<title>`), the brand mark and name in the sidebar, the sign-in pages, and the assistant (**"Hỏi Copilot"** / **"Ask Copilot"**, also in the QuickAdd question chip). E-mails, bot replies, URLs and the Vercel project names keep "Sổ chi tiêu".
- **The look is "calm notebook":** numbers first, colour only where it carries meaning, and the accent (OKLCH hue 285, *mực tím*) only for primary actions and selection. The tokens, type scale, shapes and states are the Foundations frame (below).
- **The redesign ships to staging only;** production waits for the owner.

Defaults taken by T92 (⚑):
- ⚑ **The page title is drawn in the top bar.** Every page still writes its own `<h1>` (through `PageTitle`), and the shell draws it into the 64 px bar (56 px on a phone), so the content starts straight with the page. The Dashboard's h1 stays the greeting ("Xin chào, Lan") until T93 designs the page.
- ⚑ **The month switcher is in the top bar of Dashboard and Budgets only,** the two pages that work on the shared month (`ui.month`). T94 and T95 add it to their pages if they need it. The page-level `MonthPicker` of those two pages and the Dashboard's "Hỏi" button are gone (the shell has both).
- ⚑ **On a phone the top bar has the title, the month and the assistant icon (the frame), so the theme, the language, the signed-in user and Log out sit in the "Thêm" sheet,** under the other pages. On a desktop the theme and language buttons are in the top bar and the signed-in user (a button that opens Settings and Log out) is at the foot of the drawer.
- ⚑ **A negative amount is written with a true minus "−" everywhere** (`formatMoney`: "−2.150.000 ₫", "−₫2,150,000"), not only in `MoneyText`, so one page never mixes two minus signs.
- ⚑ **The budget level "ok" is drawn in the accent** (the Budgets page's bar and dot, the Dashboard's bar), as `BudgetBar` does: green is for income only.
- ⚑ **Phone month control:** the compact bordered control keeps its arrows ("thg 11", with the year once it is not this year) instead of a chip that opens a menu.

### 2.16.2 What T92 builds

1. **Tokens and theme** (`client/src/theme/tokens.ts`, `theme.ts`). Twenty colour tokens in two themes (canvas, sidebar, surface, sunken, ink, ink2, ink3, rule, border, accent, accentHover, accentSoft, onAccent, income, danger, dangerSoft, warn, warnBar, warnSoft, track), mapped onto the MUI palette. Every text colour is at least 4.5:1 on canvas, surface and sidebar; `border` at least 3:1 on canvas and surface. Removed: the brand gradients, the pale wash behind pages, the blurred app bar, pill buttons and weight-300 headings. **Type:** Be Vietnam Pro 400, 500 and 600 only, on a fixed scale: lead 28/36·500, title 22/28·600, section 15/22·600, body 14/20·400, small 13/18·400, label 12/16·500; tabular figures for money. **Shape:** 6 px chips, 8 px controls and buttons, 12 px panels; a panel is the surface with a 1 px `rule` border and no shadow. **Buttons:** primary = solid accent with `onAccent` text (hover `accentHover`), secondary = surface with the `border` token, quiet = `ink2` text; focus is a 2 px accent outline offset 2, disabled is `track` with `ink3` text. **Inputs:** `border`, focus = the accent border with a 3 px `accentSoft` ring, error = `danger` with a `dangerSoft` ring. **Motion:** 160 ms ease-out-quart for a change of state only; with `prefers-reduced-motion: reduce` every transition is instant and nothing scrolls smoothly (a spinner still turns: it says that work is going on).
2. **Shell.** Desktop (≥ md): a 240 px drawer on the sidebar colour (the F mark and "Finance Copilot", 36 px nav items, the current one `accentSoft` with accent text and a heavier weight, the draft count on "Hộp thư bot", then at the foot "Hỏi Copilot" with its `/` key hint above the signed-in user) and a 64 px top bar (the page title as h1, the month switcher where the page has a month, the theme and language buttons). Phone (< md): a 56 px top bar (title, month, the assistant icon) and a 68 px bottom bar with five tabs (Tổng quan, Giao dịch, Hộp thư with the draft count, Ngân sách, Thêm); the current tab is accent text with an `accentSoft` pill behind its icon. The `/` key opens the assistant from anywhere except while the user types in a field or a dialog is open.
3. **Shared pieces for T93 to T96** (§2.16.3).
4. **Mechanical migration.** Every use of a removed token in `client/src` (the gradients, `RADIUS.pill`, `palette.spend`, `panel2`, `strongLine`, …) moves to the new tokens, so every page (sign-in, wallets, categories, settings, admin too) is calm. The layouts of Dashboard, Transactions, Bot inbox and Budgets stay as they are, except that the title, the month and the assistant entry moved into the shell.
5. **The rename, web only:** `common.appName`, the assistant name in `assistant.json` and its one QuickAdd chip string, the sign-in page's showcase title, `client/index.html` `<title>`, and the favicon (the new mark, `client/public/favicon.svg`, which follows the dark theme itself).

### 2.16.3 The pieces the next four cards build on

| Piece | File | What it gives |
|---|---|---|
| Tokens | `theme/tokens.ts` | `TOKENS.light` and `TOKENS.dark`; nothing else holds a hex. On the theme: `palette.background.default` = canvas, `.paper` = surface, `text.primary` = ink, `text.secondary` = ink2, `divider` = rule, `primary.main` = accent, `primary.dark` = accentHover, `primary.contrastText` = onAccent, `error.main` = danger, `warning.main` = warn, and `palette.sidebar`, `sunken`, `ink3`, `border`, `accentSoft`, `income`, `dangerSoft`, `warnBar`, `warnSoft`, `track` for the rest |
| `BudgetBar` | `components/BudgetBar.tsx` | `<BudgetBar label spent limit month? thin? showScale? />`: an 8 px bar (4 px thin) on the track; the fill is the accent below 80 %, `warnBar` from 80 % to the limit, `danger` above it (the one rule of `budgetLevel`); with `month` it carries a 2 px ink pace tick at the share of the month already gone; the bar is a `progressbar` named by `label` whose `aria-valuetext` says the percent and the amounts, and the tick is described in words; `showScale` writes "Đã dùng 80%", the pace label and the limit as visible text |
| Month pace | `components/monthPace.ts` | `monthPace(month, today?)` → `{ elapsedDays, daysInMonth, share }` and `expectedByToday(limit, month, today?)` = limit × elapsed days ÷ days in the month, to the nearest dong, in Vietnam time (a month in the past is all gone, one in the future not started) |
| `MoneyText` | `components/MoneyText.tsx` | `<MoneyText amount type? draft? fit? />`: `type="expense"` is ink with "−", `type="income"` is the income colour with "+", `draft` makes it `ink3` (the sign stays); never wraps; `fit` shrinks the figure to the block it sits in (a 14-digit value at 360 px) instead of clipping it |
| `PageTitle` | `components/PageTitle.tsx` | The page's h1, drawn in the top bar; outside the shell it draws where it is written |
| `usePendingDrafts` | `components/usePendingDrafts.ts` | The number of bot drafts waiting (the same cached request as the Dashboard banner; asks again when the tab returns and once a minute), for any badge |
| `useLogOut`, `UserAvatar`, `AskCopilot` | `components/` | Log out without a saved "from"; the initials in one place; the assistant's entry in its two forms |

### 2.16.4 Data, settings and setup

None. No API, model or setting changes. Be Vietnam Pro 300 is no longer loaded (400, 500 and 600 are). The dashboard's balance card is a panel, not a gradient card.

### 2.16.5 Build order

Five cards, each one PR into `staging`: **T92** (#180, this foundation) first; then T93 to T96 (#181 to #184) in any order, each redesigning one page on T92's tokens, `BudgetBar`, the pace helper and `MoneyText`: the Dashboard, Transactions, Bot inbox and Budgets, in that order (docs/08 §8.7.6). Feature **F19 Calm notebook redesign**, cases TC-F19-01…20 for T92 in docs/07 §7.14 (the cards after it add their own). T92's own screenshots of the real app (the shell at 1440 and 390 px, light and dark) are in `docs/design/calm-notebook/t92/`, for the next cards to compare with.

### 2.16.6 Acceptance checks

| Check | Proves |
|---|---|
| Every text token is at least 4.5:1 on canvas, surface and sidebar and the border at least 3:1, in both themes; the theme carries the tokens | Contrast and one source of colour |
| No gradient and no backdrop filter in the computed styles of any element at 1280 and 390 px, light and dark; no removed token left in `client/src` | The old look is gone |
| The brand name is Finance Copilot in the page title, the sidebar and the sign-in page, in vi and en; the assistant is "Hỏi Copilot" / "Ask Copilot" | The rename |
| `BudgetBar` is accent at 79 %, amber at 80 % and 100 %, red at 101 %; the pace tick sits at today's share; the pace helper is right on the first and last day of 28- to 31-day months | The shared bar and pace |
| `MoneyText` writes spend in ink with "−", income green with "+", drafts in ink3; a 14-digit negative amount on a wallet card at 360 px is one line inside the screen | Money |
| The drawer, the 64 px and 56 px top bars, the five bottom tabs at 360 and 390 px with the draft count, the `/` key, the "Thêm" sheet | The shell |
| State changes take 160 ms and are instant with reduced motion; the dark tokens are applied; the axe suite and the no-sideways-scroll check are green on every page | Motion, themes, accessibility |
| The PR carries screenshots of the shell at 1440 and 390 px, light and dark, next to the frames | The owner can compare |
