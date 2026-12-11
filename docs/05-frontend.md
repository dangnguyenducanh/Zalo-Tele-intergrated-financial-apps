# 5. Frontend (React + Vite + TypeScript)

## 5.1 Structure

Created from Vite's `react-ts` template. All source files are `.ts` / `.tsx`.

```text
client/src/
├── main.tsx               # fonts, i18n, createBrowserRouter(routes) → <App>
├── App.tsx                # <Provider store> <AuthProvider> <AppThemeProvider> <RouterProvider>; <Splash> while the session restores
├── router.tsx             # route table (below); one line per feature
├── app/
│   ├── store.ts           # makeStore(): configureStore({ api.reducer, ui }); exports RootState, AppDispatch
│   ├── hooks.ts           # typed useAppDispatch / useAppSelector
│   ├── api.ts             # base RTK Query createApi + baseQueryWithRefresh, tag types, no endpoints
│   └── uiSlice.ts         # themeMode, language, month, snackbar
├── auth/
│   ├── AuthContext.tsx    # AuthProvider: user, accessToken, status, login(), register(), logout(), refresh()
│   ├── useAuth.ts         # AuthContext + useAuth()
│   ├── session.ts         # in-memory access token, shared refresh, postAuth()
│   ├── usersApi.ts        # PATCH /users/me (theme, language, profile)
│   ├── claimToken.ts      # keeps a chat claim token (/link?t=…) out of the address bar until it is used (§5.9.2)
│   ├── ProtectedRoute.tsx # redirect to /login (remembering the requested URL) if not authenticated
│   └── AdminRoute.tsx     # 403 message if role !== 'admin'
├── components/            # AppLayout, NavDrawer (desktop rail), NavList, navItems, BottomNav (phone tabs), UserMenu (account
│                          # menu), BrandMark, ChatLogo, Splash, RouteError, AppSnackbar, QuickAdd (the Hôm nay composer), MoneyText,
│                          # MonthPicker, ConfirmDialog, EmptyState, ThemeToggle, LanguageSwitch, icons.ts (Lucide), initials.ts
├── features/<x>/          # each feature: routes.tsx, pages and dialogs; one with server data also has an *Api.ts
│                          # (api.injectEndpoints + its types; dashboard: statsApi.ts). auth/ and notFound/ have none
│   ├── auth/       # LoginPage, RegisterPage, VerifyEmailPage, ForgotPasswordPage, LoggedOutPage, AuthLayout, PasswordField, useAuthForm, validation.ts
│   ├── dashboard/  # DashboardPage = Hôm nay ("/"), DayStrip, NoticeBanner, today.ts, statsApi.ts, noticesApi.ts
│   ├── month/      # MonthPage = Tháng ("/month"), MonthChart, BudgetTable, monthMath.ts
│   ├── transactions/  wallets/
│   ├── categories/ # CategoryDialog, KeywordInput, categoriesApi.ts (the list is in settings/CategoriesSection); routes.tsx redirects /categories
│   ├── budgets/    # BudgetDialog, budgetsApi.ts; routes.tsx redirects /budgets to /month
│   ├── bot/        # LinkCard (Cài đặt › Kết nối chat), LinkedAccounts (claim notices), DraftList, DraftCard, ReceiptUpload.ts, resizeImage.ts, qrCode.ts; routes.tsx redirects /bot to /
│   ├── assistant/  # AssistantDrawer (the Copilot dock), Mascot, CaptureCard, ActionCard, assistantApi.ts
│   ├── link/       # LinkPage: confirm a link that started in the chat (/link)
│   ├── settings/   # SettingsPage, Section, ProfileForm, CategoriesSection, ReminderForm, AssistantForm, PreferencesForm, PasswordForm, SessionsList, useLogOut
│   ├── admin/      # AdminUsersPage, AdminCategoriesPage, TemplateDialog; TracesPage and its parts (*built, T83 and T84, §5.12*); ErrorsPage and HealthPage (*built, T85*); PromptsPage, SkillsPage, ConfigPage, ConfigEditor, SkillForm, VersionList, VersionCompare, SaveConfigDialog (*built, T86*)
│   └── notFound/   # NotFoundPage
├── types/api.ts           # shared types: User, Language, ThemeMode, AuthResponse, RegisterInput, UpdateMeInput, ClaimPreview, ApiError + isApiError()
├── i18n/                  # index.ts, errors.ts, format.ts, {vi,en}/<namespace>.json
└── theme/                 # theme.ts (getTheme for light and dark), AppThemeProvider.tsx
```

### TypeScript rules

- `tsconfig.json`: `"strict": true`, `"noUncheckedIndexedAccess": true`, `"jsx": "react-jsx"`, path alias `@/* → src/*`.
- **API types** mirror the response shapes in [04-backend.md](04-backend.md). Shared ones live in `types/api.ts`; each feature's own types sit in its `*Api.ts` (e.g. `transactionsApi.ts`: `type Transaction = { id: string; type: 'expense' | 'income'; amount: number; status: 'draft' | 'confirmed'; source: 'web' | 'telegram' | 'zalo' | 'receipt'; … }`). Every RTK Query endpoint is typed `builder.query<ResultType, ArgType>`.
- `ApiError = { error: { code: string; message: string; details?: unknown } }`, with a type guard `isApiError()` used by forms and the error toast.
- Money is `number` (integer VND). A branded type `type Vnd = number & { __brand: 'VND' }` is optional polish.
- Scripts: `npm run typecheck` (`tsc --noEmit` for the app, and for `vite.config.ts` and the e2e tests) runs in `npm run build` and in CI. There is no pre-commit hook. The Vercel build fails on type errors.
- The backend stays plain JavaScript (ES modules), as required by the slides (Express). Only the frontend is TypeScript.

## 5.2 Routes

```jsx
/login, /register                      → public (logged in: /login goes to the remembered URL or /, /register to /)
/verify-email, /forgot-password        → public, beside /login: enter the emailed code (§5.11.2, §5.11.4)
/logged-out                            → public: where Đăng xuất lands (a logged-in visitor goes to /)
/link                                  → Link a chat: outside <ProtectedRoute>, logs in by itself (§5.9.2)
<ProtectedRoute> + <AppLayout>
  /                → DashboardPage     ("Hôm nay")
  /transactions    → TransactionsPage  ("Giao dịch")
  /month           → MonthPage         ("Tháng")
  /wallets         → WalletsPage       ("Ví")
  /settings        → SettingsPage      ("Cài đặt"; sections #profile #chats #categories #reminders #copilot #appearance #security)
  /bot             → <Navigate to="/">                      (the old Bot inbox)
  /budgets         → <Navigate to="/month">                 (the old Budgets page)
  /categories      → <Navigate to="/settings#categories">   (the old Categories page)
  <AdminRoute>
    /admin/users       → AdminUsersPage
    /admin/categories  → AdminCategoriesPage
    /admin/traces      → TracesPage        (built, T83 and T84, §2.13, §5.12.2)
    /admin/errors      → ErrorsPage        (built, T85, §2.13, §5.12.3)
    /admin/health      → HealthPage        (built, T85, §2.13, §5.12.4)
    /admin/prompts     → PromptsPage       (built, T86, §2.13, §5.12.5)
    /admin/skills      → SkillsPage        (built, T86, §2.13, §5.12.5; "Skills & tools")
*                → NotFoundPage
```

Pages are lazy-loaded with the route `lazy` option (each feature's `routes.tsx`), so the first load stays small. While the first page's code downloads the router shows `<Splash />` (`hydrateFallbackElement`); a page that fails to load or crashes shows `<RouteError />` with a Reload button.

- `ProtectedRoute` sends a logged-out visitor to `/login` and remembers the requested URL (path, query string and hash, so transaction filters survive). After login the user lands back there.
- An explicit logout (the account menu, the Settings sub-nav or "Đăng xuất thiết bị này") goes to `/logged-out` with the e-mail in the navigation state only (never the URL); its links lead to a `/login` with no remembered page, so the next person on that browser starts at `/` (BUG-013).
- If the session ended because an admin locked the account (the refresh answered `ACCOUNT_LOCKED`), the login page shows that message.
- `/register` sends an already logged-in user to `/`.
- `/link` sends a logged-out visitor to `/login` with `state.from: '/link'` (no query string: the claim token waits in `sessionStorage`, §5.9.2). An explicit logout forgets a waiting token.
- *Planned (§2.12):* `/register` lands on `/` after a 201 (as today) or on `/verify-email` after a 202 (§5.11.1). `/verify-email` and `/forgot-password` send a logged-in user to `/`, as `/register` does. The Copilot dock (§5.10.1) adds no route.

## 5.3 State management (slide requirement 2)

| State | Where | Why |
|---|---|---|
| Logged-in user, access token, auth status | **`AuthContext`** | Required "Context for login". The token lives only in memory (`auth/session.ts`), never in localStorage |
| Server data (wallets, categories, transactions, budgets, stats, drafts, sessions, admin lists) | **Redux Toolkit – RTK Query** (base `app/api.ts`; each feature with server data adds its endpoints in its own `*Api.ts` with `api.injectEndpoints`, e.g. `features/dashboard/statsApi.ts`; `PATCH /users/me` is in `auth/usersApi.ts`) | Caching, loading/error flags, automatic refetch after mutations via tags |
| UI state (theme mode, language, selected month, snackbar) | **Redux Toolkit – `uiSlice`** | Shared across pages; theme and language are mirrored to localStorage. The month is shared by Giao dịch and Tháng. `assistant.open` (and a question handed over by the composer) is here too, so the Copilot dock keeps its state across route changes |
| Transaction filters and page | URL query string (`useSearchParams`) | Shareable, survive reload and the login redirect |
| Form input | Local `useState` in the form component | Keeps forms simple |
| Claim token from `/link?t=` | `sessionStorage`, with a copy in memory in case storage is blocked (`auth/claimToken.ts`); never the URL or `state.from` | It is a one-time credential: it leaves the address bar as the app starts. It survives a reload of the login page, in this tab only; it is forgotten once used, cancelled or dead, and on logout (§5.9.2) |
| *(planned, §2.12)* Email of a pending sign-up (plus the masked address and the name, for "Change it") | `sessionStorage`, **never the password** | `/verify-email` survives a reload in this tab; the password lives only on the server, as a bcrypt hash (§2.12.2 step 4) |
| The text being typed in Copilot, minimized or closed | Local state of `AssistantDrawer`, mounted once in `AppLayout` (minimize keeps it, Đóng drops it) | The thread itself is server data: RTK Query, tag `AssistantThread` (§5.10.6) |

**RTK Query tags:** `Wallet`, `Category`, `Transaction`, `Budget`, `Stats`, `Draft`, `Session`, `ChatLink`, `AdminUser`, `AdminCategory`. Example: creating a transaction invalidates `Transaction`, `Stats`, `Budget` and `Wallet`, so Hôm nay, Tháng and the wallet balances update automatically. One more tag, `AssistantThread` (built, §5.10.6), and `Trace` (built, T83: the traces list, a trace and its session). *Built (T85 and T86, §5.12.6):* `AdminError`, `AdminHealth`, `AgentConfig`, `ConfigVersion`.

**Token handling (`baseQueryWithRefresh`):**

1. Add `Authorization: Bearer <accessToken>` (read through the `getAccessToken()` getter in `auth/session.ts`).
2. On a 401 `TOKEN_EXPIRED`, call `POST /api/auth/refresh` once (shared promise, so parallel requests wait for one refresh; a Web Lock makes other tabs take turns). Then retry the original request.
3. If the refresh fails, the session is cleared: `AuthContext` turns anonymous, the RTK Query cache is reset, and `ProtectedRoute` redirects to `/login`.
4. On app start, `AuthProvider` calls `/auth/refresh` to restore the session from the httpOnly cookie; `App` shows a splash screen while it runs.

## 5.4 Responsive layout

- **Desktop (≥ md):** a left rail (`NavDrawer`, 236 px, no top app bar): the brand, the four places **Hôm nay** (`/`), **Giao dịch** (`/transactions`), **Tháng** (`/month`) and **Ví** (`/wallets`), for admins a **Quản trị** group with the seven admin pages, then **Cài đặt** and the account block at the foot. Content sits in a max-width container. The month picker is in the page header of Giao dịch and Tháng.
- **Mobile (< md):** a slim top bar (brand and the account avatar) and the same four places as **bottom tabs** (icon above a label). There is no More tab: Cài đặt and the admin pages are in the account sheet. The `Hôm nay` link carries the count of drafts waiting (a yellow badge; the name says it in words).
- **Account menu** (`UserMenu`; a popover from the rail block, a bottom sheet from the phone avatar): name and e-mail, Cài đặt, appearance (Sáng / Tối / Theo máy), language (Tiếng Việt / English), the admin links on a phone, and Đăng xuất.
- **Copilot** floats in the bottom-right corner of every signed-in page (§5.10.1). There is no floating **+** button: adding happens through the composer on Hôm nay or each page's Add button.
- The transaction list is grouped by day and drops to two lines per row below `sm`. Admin tables switch to one card per row when their wrapper is narrower than 600 px (a container query, so it follows the space beside the drawer). Dialogs go full-screen below `sm` (`fullScreen`).
- MUI `Grid` and `useMediaQuery(theme.breakpoints.up('md'))` / `down('sm')` handle the switches.
- **Money never wraps:** `MoneyText` is `white-space: nowrap`, since a break inside "-1.234.567.890 ₫" reads as another number. The figure rows of Giao dịch and Tháng stack below `sm`, and the big figure of Hôm nay shrinks to fit its column on one line (a font size in `cqi` inside an inline-size container). Money out is red and money in green (`MoneyText flow`, `SignedMoney`), always with its sign.

## 5.5 Theming (light / dark / system)

- `theme/theme.ts` exports `getTheme(mode)` for the **Highlighter ledger** design (docs/design/highlighter-ledger, the Finance Copilot redesign): a notebook in bottle-green ink (`INK` `#0d2a1c`) marked up with one yellow highlighter (`MARK` `#f6e016`). Light: off-white page `#f7f7f7`, white sheets; dark: green-black page `#161c1a`, `#1d2523` sheets, bone ink. Spending is red (`spend`), income green (`income`). Every text colour keeps 4.5:1 on its ground (TC-NF-03 runs axe in both modes). `system` follows the OS live (Cài đặt › Giao diện › Theo máy).
- **Design system (Highlighter ledger):** three self-hosted fonts with a Vietnamese subset: Bricolage Grotesque (titles and big figures), Hanken Grotesk (text) and JetBrains Mono with tabular digits for every money amount (`moneySx`). Ruled rows instead of cards, a 1.5 px ink rule under section headings, small radii (6 px controls, 10 px sheets; pills only for filter chips). The current page and section wear the highlighter (`markSx`) behind their label as well as ink and weight; a row that needs the user (a draft, the row being edited) has a 4 px yellow marker on its left edge (`needsYouSx`). Line icons from Lucide (`components/icons.ts`). Hover and press moves only for a fine pointer without `prefers-reduced-motion`.
- `themeMode` in `uiSlice`: `light | dark | system`. `system` follows `prefers-color-scheme` via `useMediaQuery`.
- Theme choice: the account menu and Cài đặt › Giao diện both offer **Sáng / Tối / Theo máy** and apply at once (no Save button); the sign-in pages and `/link` have a two-state theme button that flips to the opposite of what is on screen (picking the scheme the OS already uses stores `system`). Every choice writes localStorage (`system` = no key) and, when logged in, `PATCH /users/me {theme}`. The user's saved theme is applied at login and when the session is restored at start-up, but not on later token refreshes of the same session. Another tab's change is followed through the `storage` event.
- `<CssBaseline enableColorScheme />` so scrollbars and form controls follow the mode. The Tháng chart is a hand-drawn SVG whose colours come from `theme.palette`.

## 5.6 Internationalisation (vi / en)

- `i18next` + `react-i18next` + language detector. Detector order: localStorage → browser; the user's profile language is applied at login and when the session is restored at start-up (`AuthContext`), not on later token refreshes. Fallback `vi`.
- Files: `i18n/<lang>/<namespace>.json`, one namespace per feature, picked up automatically by `import.meta.glob`. 16 namespaces: `common` (the default), `auth`, `dashboard`, `month`, `transactions`, `wallets`, `categories`, `budgets`, `bot`, `link`, `settings`, `admin`, `notFound`, `errors`, `assistant`, `monitoring`. The app's name is `common:appName`, **Finance Copilot**, and every page title ends with it. Counts use i18next plurals (`key_one` / `key_other`). `monitoring` holds the admin monitoring pages' text (§5.12.7; *built, T83 and T84, for the traces page; the other pages add theirs*); the email-code screens use `auth` (§5.11.5).
- **API errors:** `errorMessage(code)` in `i18n/errors.ts` looks up `errors:<CODE>`, falling back to `errors:GENERIC`.
- **Money:** `formatMoney()` in `i18n/format.ts` (used by `MoneyText`) uses `new Intl.NumberFormat(lang === 'vi' ? 'vi-VN' : 'en-US', { style: 'currency', currency: 'VND', maximumFractionDigits: 0 })`.
- **Dates:** `Intl.DateTimeFormat` with `timeZone: 'Asia/Ho_Chi_Minh'`.
- **Default categories** show `names[lang]`; user categories show `name`.
- The language choice (account menu, Cài đặt › Giao diện, the sign-in pages' Tiếng Việt | English group; `useSetLanguage` in `LanguageSwitch.tsx`) updates i18next, `uiSlice`, localStorage, and `PATCH /users/me {language}` (which also changes the bot's reply language). A saved language change invalidates `Stats`, because `GET /stats/by-category` names categories in the profile's language.
- If the `PATCH` for a theme or language change fails, the change still applies on this device and a warning snackbar says it only lasts until the page is reloaded.

## 5.7 Screen details

| Screen | Components and behaviour |
|---|---|
| **Login / Register** | `AuthLayout` (shared by every sign-in page and `/logged-out`): the form on the page ground between a header (brand, a `Tiếng Việt \| English` toggle group, `VI \| EN` on phones) and a quiet footer ("Finance Copilot · dữ liệu của bạn chỉ bạn xem được" and the theme button); from `md` up an ink panel on the right with a Copilot chat on Telegram, hidden from screen readers because the form says everything they need. Hand-written checks before sending (no zod on the client): email with the same pattern as the server, name 1–60 characters, password ≥ 8 characters and ≤ 72 bytes (a Vietnamese letter takes 2–3), confirm matches; focus moves to the first wrong field; a `VALIDATION_ERROR` from the API marks the fields named in its `details`; show/hide password; server errors shown with translated codes. Register handles a 201 (logged in) or a 202 (go to `/verify-email`); Login has a "Quên mật khẩu? / Forgot password?" link on the password row (§5.11) |
| **Composer (`QuickAdd`, on Hôm nay only)** | One text field "Ghi một khoản" (placeholder "Ghi một khoản… phở 45k", "gõ như nhắn cho Copilot trên Zalo") with a receipt-camera button at its end (§5.9, receipts). After a 300 ms pause it calls `POST /api/transactions/parse` and shows "Sẽ lưu:" with one preview line per entry (Chi/Thu and amount · category · wallet · day); each part is a text button that opens that line in the form. **Enter** saves via `POST /api/transactions` (phones also get a **Lưu** button); **Shift+Enter** or **Mở form đầy đủ** opens the full form pre-filled. Several lines save several transactions, at most 10: with more, nothing is saved and the box says so. Lines the parser cannot read (no amount, or above 10¹³ ₫) are named by line number and nothing is saved until they are fixed. A preview line with no wallet or category blocks saving too. Errors show inline in the user's language. A question shows the chip "Đây là câu hỏi · Hỏi Copilot ›" instead of the preview, and Enter, Save, Shift+Enter and **Mở form đầy đủ** do nothing (§5.10.2). The server's double-check lines (A6) show under a preview line |
| **Hôm nay** (`/`, was the Dashboard) | A visually hidden h1; the hero: **Còn được tiêu** and the big figure (or **Đã vượt hạn mức** in red, or **Đã chi tháng này** with a link to set a monthly limit), the per-day allowance until the month's end, a strip of the month's days against an even plan (an `aria-hidden` picture with the same in words) and the spent / over-or-under-plan line; the composer; **Chờ bạn xác nhận** (the drafts from the chats and receipts, each a slip with OK / Sửa / Bỏ; Sửa opens the fields inline, Bỏ asks first; refetched whenever the page opens, BUG-004); today's confirmed entries (time · note · category · wallet · source · amount; a link to Giao dịch when there are more than 100); Copilot's latest note (§5.10.4); from `md` up a side column with the month's four fullest category limits ("Xem cả tháng" → `/month`) and the wallets ("Trong ví"). Every query refetches when the page opens and on focus (BUG-046); one error banner with Retry covers every query whose figures it shows, so a failed request never shows as 0 ₫ |
| **Giao dịch** (`/transactions`) | h1, `MonthPicker` (sets the list's range) and **Thêm**; a ruled figures row (Chi in red, Thu in green, Khoản; only Khoản with a filter); a search box and filter chips (Chi và thu, Ví, Danh mục, Nguồn, Khoảng ngày, Nháp (n), Xoá bộ lọc) synced to the URL query string; the list grouped by day with each day's net, rows that open the edit dialog (a yellow "Nháp" tag on drafts), paginated by 20. The add/edit dialog has the amount input with `k`/`tr` shortcuts like the bot (at most `MAX_MONEY` = 10¹³ ₫); the edit dialog holds **Xoá**, which deletes at once with an **Undo** snackbar (`/restore`). No composer here any more |
| **Ví** (`/wallets`) | The total of the active wallets (after credit-card debt); one ruled row per wallet (name, "Mặc định" tag, the server's balance, type) that opens the edit dialog; archived wallets folded under "Đã lưu trữ (n)". The dialog (type cash / bank / e-wallet / credit card, opening balance from −10¹³ to 10¹³ ₫ with only a credit card below zero, aliases for the bot) also holds archive and delete; delete is blocked with an explanation when in use. Archiving or deleting the default wallet clears it (server), and the signed-in user is updated so forms stop offering it |
| **Tháng** (`/month`, replaces Budgets and the dashboard charts) | h1 "Tháng {m}, {y}" with the month arrows, "Chép hạn mức tháng {m}" and "Thêm hạn mức" (the `BudgetDialog`); a lead sentence that compares the same days of the month before (§5.10.3); the figures Thu / Chi / Còn lại; a hand-drawn SVG of the month's running total against the month before, with the "Theo đà này" projection (the server's `pace()` rule, `monthMath.ts`) and the overall limit, `aria-hidden` with a figcaption in words; callouts "Theo đà này" and "Tuần chi nhiều nhất"; and "Hạn mức theo danh mục", an ARIA table of the overall limit and each expense category (spent, limit, left or over, a bar with a tick at the expected pace) whose limit is edited inline in the row (set, change, delete with a confirm). One error banner with Retry for every query |
| **Cài đặt** (`/settings`) | One page of anchored sections with a sub-nav (sticky with a scroll-spy from `lg`, a sideways row on phones) and a Đăng xuất button: **Hồ sơ** (name, default wallet); **Kết nối chat** (below); **Danh mục** (Chi \| Thu, ruled rows with colour, name, keyword chips; the dialog adds, edits and deletes; was `/categories`); **Nhắc nhở** (`ReminderForm`, T54); **Copilot** (`AssistantForm`, T64, on by default, with the Claude line); **Giao diện** (language and theme, applied and saved at once); **Bảo mật** (password change; logged-in devices with "Đăng xuất thiết bị này", revoke and "Log out other devices"). **Kết nối chat** (docs/02 §2.10.2; was the Bot inbox link card and linked accounts): one row per app (Telegram, Zalo, WhatsApp; one per linked chat when an app has several), linked ones with "Đã liên kết với {name} từ {date}" and Unlink (asks first), the others with "Liên kết {app}". That makes a one-time code (`POST /chat-links/code`; after 5 codes in 10 minutes the 429 message shows) and opens a slip under the row: the code (8 characters shown as `XXXX-XXXX`, as the server sends it; T112), its 10-minute countdown, "Mở {app}" (Telegram and WhatsApp links carry the code; "Chép mã & mở Zalo" copies `/link CODE` with `navigator.clipboard.writeText` and opens `ZALO_BOT_URL`, a real link no pop-up blocker stops), "Chép mã", the QR of the same link (`qrCode.ts`) and `/link CODE` to send by hand. One live code serves every app: another app's button moves the slip. Every 5 s while the code is live it reloads the chat links; a link made while the code was valid (its `createdAt` between the code's `expiresAt` minus the 10-minute lifetime and `expiresAt` plus 5 s; both server times) shows "Đã liên kết ✓ <app> · <name>" in a `role="status"` region and stops the checks; one last check runs when the code expires. The list is reloaded every time the section mounts, since chats are also linked outside this page. A link made from a chat's claim link also has the notice "Chat mới được liên kết từ đường link chat: … Không phải bạn? [Huỷ liên kết]" until it is dismissed (§5.9.3) |
| **Link a chat** | `/link`, opened from the bot's "tap to link" message: a page of its own (brand, language and theme switches, no app navigation) that shows which chat would be linked to which account, a warning, and Confirm / Cancel; error screens for a dead link and a chat already linked (§5.9.2) |
| **Verify email** *(planned, §2.12)* | `/verify-email` after a 202 from Register: one 6-digit code box, Resend with a 60 s countdown, "Wrong email? Change it" (§5.11.2) |
| **Forgot password** *(planned, §2.12)* | `/forgot-password` from the Login link: email, then code + new password on the same screen; ends on `/login` (§5.11.4) |
| **Đã đăng xuất** (`/logged-out`) | Where every log out lands: "Bạn đã đăng xuất.", the account the device no longer keeps anything of (the e-mail from the navigation state only; without it a general sentence), a line that Copilot on Telegram and Zalo keeps recording drafts, and **Đăng nhập lại** (login with that e-mail filled in) or **Dùng tài khoản khác** (an empty login). A logged-in visitor goes to `/` |
| **Admin · Users** | System stats cards (users, active in 7 days, chat links, transactions by source; not shown if that request fails); search and filter, applied on submit (the same search again refetches); role and status chips; lock/unlock as a row button and promote/demote in the row's "…" menu, each with a confirm dialog; a range line and previous / next page buttons; a failed list load shows an error with Retry. *Built (T54, §5.10.5):* "Chạy nhắc nhở hằng ngày" (was "Chạy ngay"). *Built (T64, §5.10.5):* the runtime assistant switch ("Mô hình AI của trợ lý") under it |
| **Admin · Default categories** | Tabs by type; vi/en names, keywords, icon, colour; CRUD in `TemplateDialog`. A failed load shows an error message without a Retry button |

A failed load of a page's main data (Hôm nay, Giao dịch, Tháng, Ví, Cài đặt's categories, linked chats and sessions, Admin users) shows an error banner with **Retry** instead of empty or zero data; Hôm nay and Tháng use one banner for every query whose figures they show (Hôm nay's drafts are in it too). Exceptions: Admin · Default categories has no Retry, and the admin stats cards are hidden on failure. Secondary lookups (e.g. category names, the navigation's draft count, the wallet list in Settings) do not show their own error.

## 5.8 Dev setup notes

- `vite.config.ts`: `server.proxy` forwards `/api` to `http://localhost:<PORT>` (default 4100; Vite itself on `VITE_PORT`, default 5300; `tools/wt-env.sh` gives each worktree its own ports), so local dev is also same-origin and cookies behave as in production. The same file holds the Vitest config.
- Build: `npm run build -w client` → `client/dist` (served by Vercel).
- Accessibility basics: every icon button has an `aria-label` (translated); charts have a text summary and add no Tab stops of their own; colour is never the only signal (labels on budget bars).

## 5.9 One-tap linking and WhatsApp (planned, §2.10)

> **Built.** The link card (§5.9.1, card T32 #72), the `/link` screen and the claim notice (§5.9.2–§5.9.3, card T33 #73) and the WhatsApp source icon, admin stats and texts (§5.9.5–§5.9.6, card T34 #74) are built. §5.1–§5.8 describe the client as it is today. This section lists what changes on the client when [02-features.md §2.10](02-features.md#210-one-tap-linking-and-whatsapp-planned) is built; the endpoints and error codes are in [04-backend.md](04-backend.md). As each part is built it moves into §5.2–§5.7 (§2.10.5). Each build PR updates the planned sections in the docs its card's Scope lists; where a card's Scope doesn't list them (T32), the orchestrator opens a docs-only follow-up PR after the merge. Left to the builder throughout: component and file layout, i18n keys and the exact wording (vi + en).

> **Finance Copilot redesign (PR #196).** The Bot inbox is gone: `/bot` redirects to `/`. The link card and the linked accounts are now **Cài đặt › Kết nối chat** (`/settings#chats`, §5.7), with one row per app and a slip under the row instead of an app picker; the claim notice sits at the top of that section; after Confirm or Cancel the `/link` screen goes to `/settings#chats`, and its dead-end screens link there with **Xem các chat đã liên kết** / **See your linked chats**. The drafts and the receipt upload moved to Hôm nay (the composer's camera). The subsections below keep the names of the time they were built.

<a id="591-link-card-on-bot-planned-2102"></a>

### 5.9.1 Link card (built, §2.10.2; on `/bot` then, now Cài đặt › Kết nối chat)

Built by card T32 (#72): the **Cài đặt** row of §5.7 describes it as it is now, and §5.9.8 items 1–3 record the choices it made.

<a id="592-link-screen-planned-2103"></a>

### 5.9.2 `/link` screen (built, §2.10.3)

Built by card T33 (#73): `features/link/` (`LinkPage.tsx`, `linkApi.ts`, `routes.tsx`) and `auth/claimToken.ts`. The bot's "tap to link" message opens `<APP_URL>/link?t=<token>`, a 32-character claim token.

**Route.** `ProtectedRoute` copies the query string into `state.from` and redirects before the page's code runs, so behind it `?t=` would ride through the login page and back into the address bar. `/link` therefore sits outside `<ProtectedRoute>`, beside `/login` (§5.2), and sends a logged-out visitor to log in itself. It is not wrapped in `AppLayout`: one decision on a page of its own.

**Flow.**

1. As the app starts, before the first request (`takeClaimTokenFromAddressBar`, called by `features/link/routes.tsx`), `/link?t=…` is moved into `sessionStorage` and `history.replaceState` rewrites the address to `/link`. Doing it this early keeps the token out of the `Referer` of the session-restoring request. A `?t=` reached by navigating inside the app is handled by the page itself, with a `replace` navigation.
2. The router mounts only after the session is restored, so the page knows at once whether the user is logged in. Logged out: `<Navigate to="/login" replace state={{ from: '/link' }} />`; `LoginPage` returns to `state.from`.
3. Logged in: `POST /api/chat-links/claim/preview { token }` answers with the chat's `platform`, `displayName` and `madeAt` (when the chat asked for the link). The result is not cached (`keepUnusedDataFor: 0`), since a token can die at any moment.
4. **Confirm:** `POST /api/chat-links/claim { token }`. On 201 the page goes to `/settings#chats`, the app snackbar says `Linked ✓ <App> · <displayName>`, and Kết nối chat shows the claim notice (§5.9.3). The success message in the chat is sent by the server.
5. **Cancel:** goes to `/settings#chats` with no request; the token expires by itself. Cancel is disabled while a claim is running, because it could no longer be called off.
6. The token is forgotten after Confirm or Cancel, when the server says it is dead (404 or 409), and on an explicit logout.

| State | When | Shows | Buttons |
|---|---|---|---|
| Loading | The preview request is running | A progress indicator | – |
| Confirm | Preview 200 `{ platform, displayName, madeAt }` | "Link **`<App> · <displayName>`** to **`<user.name> (<user.email>)`**?", then "Link requested 2 minutes ago." (`formatMinutesAgo` in `i18n/format.ts`, `Intl.RelativeTimeFormat`, at least 1 minute, translated at render; it counts from the device clock, so a phone set wrong shows a wrong age, and the line is left out when `madeAt` is missing). Above the buttons, a warning (*T112*): "Only confirm if you just tapped this link in your own `<App>` chat. If someone sent you this link, do not confirm: they would see and change your money data." It is Confirm's accessible description; the question heading takes focus, never Confirm (the display name comes from the chat app and is not proof, §2.10.3) | **Confirm** (shows loading while the claim runs), **Cancel** |
| Done | Claim 201 `{ id, platform, displayName, createdAt, viaClaim: true }` | Redirect to `/settings#chats` with `Linked ✓ <App> · <displayName>`; the claim notice (§5.9.3) shows there | – |
| Expired or used | Preview or claim 404 `LINK_TOKEN_INVALID`, or no token (opened bare) | "This link has expired or was already used. Send any message to the bot to get a new one." | **Xem các chat đã liên kết** (See your linked chats) |
| Already linked | Claim 409 `CHAT_ALREADY_LINKED` (the token is spent anyway) | "This chat is already linked to an account." | **Xem các chat đã liên kết** (See your linked chats) |
| Preview failed | Network or 5xx error on preview | The translated error | **Retry** (`refetch()`) |
| Claim failed | Network or 5xx error on claim | The confirm screen with the translated error above the buttons; the token is kept | **Confirm** again, **Cancel** |

`<App> · <displayName>` is the same format as Linked accounts (`nameOf()` in `features/bot/botApi.ts`). The chat and account names are rendered as elements inside the translated sentence (`<Trans>`), so a chat name is never read as markup, and long names wrap.

<a id="593-not-you-unlink-notice-in-the-bot-inbox-planned-2103-2105"></a>

### 5.9.3 "Not you? [Unlink]" notice (built, §2.10.3, §2.10.5; now at the top of Cài đặt › Kết nối chat)

The phishing guard after a link made from a chat (§2.10.3): someone may have confirmed a claim link that an attacker sent them, so the inbox says so until the user dismisses it. Built by card T33 (#73) in `features/bot/LinkedAccounts.tsx`.

- **When:** for every item of `GET /api/chat-links` with `viaClaim && !claimNoticeDismissedAt`. A link made with a code from the website has `viaClaim: false` and never shows it. The list is reloaded every time the inbox opens, so a chat linked on another device shows up.
- **What:** one warning per such link at the top of the Linked accounts section: "New chat linked from a chat link: **`<App> · <displayName>`**. Not you? [Unlink]", with a dismiss button. The list below keeps its own unlink button.
- **Unlink:** the existing unlink of Linked accounts (its `ConfirmDialog`, then `DELETE /api/chat-links/:id`); the link goes, and its notice with it.
- **Dismiss:** `PATCH /api/chat-links/:id/claim-notice` (no body) → 204; the `ChatLink` tag is invalidated, the list refetches with `claimNoticeDismissedAt` set, and the notice is gone for good, on every device. A 404 (the link was unlinked meanwhile) also just refetches; any other failure is shown in the snackbar and the notice stays.

### 5.9.4 API types and RTK Query endpoints

The link card's endpoints are in `features/bot/botApi.ts`; the claim ones are in `features/link/linkApi.ts`.

| Endpoint | RTK Query | Types | Tags |
|---|---|---|---|
| `POST /api/chat-links/code` (existing `createLinkCode`), *built (T32)* | mutation, unchanged | Result `LinkCode = { code: string; expiresAt: string; links: { telegram: string \| null; whatsapp: string \| null; zalo: string \| null } }`; `telegramDeepLink` goes. Client and server change in the same PR (§2.10.2) | None, as today |
| `POST /api/chat-links/claim/preview`, *built (T33)* | query with `method: 'POST'` and `body`, not cached | Arg the token → `ClaimPreview = { platform: ChatLink['platform']; displayName: string }` (`types/api.ts`) | None |
| `POST /api/chat-links/claim`, *built (T33)* | mutation | Arg the token → 201 `{ id, platform, displayName, createdAt, viaClaim: true }` (a `ChatLink` without `claimNoticeDismissedAt`) | Invalidates `ChatLink`, so Linked accounts, the link card and the claim notice refetch |
| `GET /api/chat-links` (existing `getChatLinks`), *fields built (T33)* | query, unchanged | `ChatLink` has `viaClaim` and `claimNoticeDismissedAt` | Provides `ChatLink`, as today |
| `PATCH /api/chat-links/:id/claim-notice`, *built (T33)* | mutation | Arg the link `id` → `void` (204) | Invalidates `ChatLink`, also after an error, so the notice of a link unlinked meanwhile leaves |

- The token goes in the request body only, never in `params` (§2.10.3: tokens never travel in a URL).
- Type unions gain `'whatsapp'`: `ChatLink['platform']` in `botApi.ts` (`chatLinks.platform`), `Transaction['source']` in `transactionsApi.ts` (`transactions.source`, the §5.1 example), and the admin stats' `chatLinks` and `transactionsBySource` in `adminApi.ts` (§2.10.5; both gain `whatsapp` in [04-backend.md](04-backend.md)).
- No new RTK Query tag.

### 5.9.5 WhatsApp source icon (built, §2.10.5)

Built by card T34 (#74).

- `sourceIcon()` in `features/bot/sourceIcon.tsx` has `whatsapp` → `WhatsAppIcon` from `@mui/icons-material/WhatsApp` (already a dependency; unlike Zalo, Material has this mark). The Bot inbox's draft chips and Linked accounts pick it up with no other change; the label beside it is `sources.whatsapp`, and the icon stays decorative (TC-F9-07).
- **Transactions:** the table and cards show no source for any platform (`TransactionList.tsx`), so no source icon appears there for Telegram or Zalo either; the Bot inbox is where "the WhatsApp icon shows where Telegram's and Zalo's do". Showing a source in Transactions (for all sources, with `sourceIcon()`) is a separate change to `TransactionList.tsx`, outside card T34's Scope; the `?source=whatsapp` filter works on the API (TC-F4-14).
- **Admin · Users:** both cards sum every key of their counts (`chatLinks`, `transactionsBySource`), so WhatsApp joins the totals; their detail lines (`stats.chatLinksDetail`, `stats.transactionsDetail`) name WhatsApp (TC-F11-08).

### 5.9.6 Translations (built)

Keys and wording are left to the builder (§2.10), in vi and en. What needs text:

| Where | Strings |
|---|---|
| `bot`, link card (*built, T32*, except the page `intro`: it says what the bots record, so it changes with the WhatsApp bot, T34) | Card title and description naming all three apps; the picker's group label; `sources.whatsapp`; **Open WhatsApp** and **Copy & open Zalo** (**Open Telegram** exists); one instruction line per app (replacing `link.telegram` and `link.zalo`); one QR label per app; "Copy it yourself"; `Linked ✓ <App> · <name>`; the page `intro`, which names Telegram, WhatsApp and Zalo (T34) |
| `link` namespace, the `/link` screen (*built, T33*) | Page `<title>`; loading; the confirm question (app · chat name, user name, email, with bold parts); the warning (vi + en of "Only confirm if you just messaged the bot yourself. The chat you link can see your spending and record money in this account."); **Confirm**; **Cancel**; the done message (may reuse the card's); the expired-or-used text; the already-linked text; **Go to Bot inbox** |
| `link`, claim notice (*built, T33*) | "New chat linked from a chat link: **`<App> · <name>`**. Not you?" (with the bold part); **Unlink** (the dialog's texts exist in `accounts`); the dismiss button's label |
| `admin` | `stats.chatLinksDetail` and `stats.transactionsDetail` with WhatsApp (*built, T34*) |

### 5.9.7 Accessibility

*Built: the link card's three button names, the picker, its focus and announcement rules, its QR label and the `/link CODE` text (T32); the `/link` screen and the claim notice (T33).*

- **Button names** are their visible text: "Open Telegram", "Open WhatsApp", "Copy & open Zalo", "Confirm", "Cancel", "See your linked chats". App icons are decorative (MUI icons are `aria-hidden`).
- **Picker:** one labelled single-choice group (e.g. MUI `ToggleButtonGroup exclusive` with an `aria-label`, which marks the selected app with `aria-pressed`); each option is named by its app.
- **Focus:** after "Create link code", focus moves to the code (unchanged). Switching apps keeps focus on the picker. "Copy it yourself" and "Linked ✓ …" are announced without moving focus (`role="status"`). On `/link`, each state's heading takes focus when the state changes (a `tabIndex={-1}` heading, as in Linked accounts), so a screen reader reads the question or the error.
- **Confirm warning:** real text between the question and the buttons, read right after the question; **Confirm** points at it with `aria-describedby`, so it is read again on the button. It is not a live region (it is there when the state's heading takes focus) and colour is not its only sign (a warning icon plus the words).
- **Claim notice:** shown when the inbox loads, so it is page content, not a live region. Its buttons are named with the chat: "Unlink `<App> · <name>`" (as Linked accounts' `accounts.unlink`) and "Dismiss notice for `<App> · <name>`", so several notices are told apart. The buttons leave with the notice, so after Unlink or Dismiss focus moves to a heading (as Linked accounts does after its unlink), not to `<body>`.
- **QR alt text:** the SVG keeps `role="img"`, with an `aria-label` that names the selected app and what scanning does.
- The `/link CODE` text stays real text, so it can be selected, copied by hand and read aloud.

### 5.9.8 Open questions

1. **Zalo, copy fails:** does the tab still open? A real link always opens it and no pop-up blocker can stop it; opening only after a successful copy needs `window.open` after an `await`, which some browsers block. *T32: yes, the button is a real link; the card says that copying failed.*
2. **Link card after "Linked ✓":** does the code stay (and polling go on) until it expires, or does the card reset? The code is single use either way. *T32: it resets. "Linked ✓" replaces the code, the checks stop and "Create a new code" is offered.*
3. **Picker edge case:** what the card shows when all three links are `null`. *T32: no picker, button or QR; the code and `/link CODE` stay.*
4. **`/link` gaps:** no token (opened bare, or `sessionStorage` empty) and network or 5xx errors on preview or claim have no state in §2.10.3. The §5.7 rule (error banner with **Retry**) is the obvious candidate for the second. *T33: yes. No token shows the expired-or-used screen; a failed preview has **Retry**; a failed claim keeps **Confirm** and the token.*
5. **New users:** `/login` links to `/register`, and `RegisterPage` always lands on `/`, so someone who registers on the way loses the return to `/link`. Should `RegisterPage` honour `state.from` too? *T33: not changed (`features/auth/` is outside that card's scope). Someone who registers on the way lands on `/`; the link in the chat works until it expires, so they tap it again.*
6. **Clearing the token:** after Confirm, Cancel or an error, so a spent token does not stay in `sessionStorage`. *T33: after Confirm, Cancel, a 404 or 409, and on logout; kept after a network or 5xx error.*
7. **Transactions:** a source icon for WhatsApp only, or for every source (§5.9.5)? *T34: neither: the list shows no source today and `TransactionList.tsx` is outside its Scope, so it is left for a follow-up that gives every source its icon.*

## 5.10 Assistant and agent features (planned, §2.11)

> **Built in part.** Built (T51): the drawer in rules-only mode, the Dashboard button and the QuickAdd chip (§5.10.1, §5.10.2). Built (T69): the action card with Đồng ý and Thôi and the undo after a delete (§5.10.1, §5.10.6). The rest is not built yet. This section lists what changes on the client when [02-features.md §2.11](02-features.md#211-assistant-and-agent-features) is built. The endpoints are in [04-backend.md](04-backend.md). Questions, receipt reading and category suggestions are answered by the team's own **agent service** (FastAPI + LangGraph on the GPU host, with Qwen3.5-2B served by vLLM; §2.11.4). The browser never calls it: Express stays the only API the client sees. Parts arrive in §2.11.7's order. As each part is built it moves into §5.2–§5.7, in the PR that builds it. Left to the builder throughout: file layout inside `features/assistant/`, i18n keys and the exact wording (vi + en).

> **Finance Copilot redesign (PR #196).** The assistant is called **Copilot** and the drawer became the **Copilot dock** (§5.10.1): a mascot button in the bottom-right corner of every signed-in page instead of the Dashboard button, and a panel titled **Finance Copilot**. Where the text below says "drawer", read the dock; "Hỏi Sổ chi tiêu" is now "Hỏi Copilot"; the budget tip links to Tháng (`/month`); the model-off link opens `/settings#copilot`.

> **T91 ([§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** Claude Haiku 5.5 is the only model, so the next two paragraphs are history: there is no choice of model, no picker, no consent dialog and no second admin switch. The line under the "Trợ lý" switch and a line under the drawer's title say that the answers are made by Claude (Anthropic) and what is sent to it (§5.10.4, §5.10.1). The daily question cap stays; the monthly spend is the admin's to read (§5.12.4) and to limit in the Anthropic Console.

**No opt-in, no grant, no cost.** The model runs on our own machine, so no data leaves it and there is no bill per question. The client therefore has no disclosure of a third party, no per-user AI grant and no spend display. What stays: the user's **"Trợ lý"** switch in Settings (`users.assistantOn`, on by default), the admin's runtime switch, and a daily question cap per user that protects the one GPU (30 a day on the web). The two switches close the **model gate** only ([§2.11.4](02-features.md#2114-local-model-layer-qwen35-2b-on-vllm)): with either off, questions are still answered by the pipeline skills and templates ("Theo mẫu"), exactly as in Stage R; only the model's parts (picking between close skills, free questions, the "AI" wording) stop.

**Built (T88–T90, §2.14): a choice of model, and a third party for those who choose it.** The paragraph above holds for a user on **Qwen**, the default. A user can now pick **Tự động / Auto** or **Haiku 5.5** in the chat bar of the drawer (§5.10.12); then Anthropic may answer instead of our server, and the client says so in a dialog before the first switch and in one more sentence under the "Trợ lý" switch (§5.10.4). There is still no per-user grant and no spend display for users: the limit and its meter are the admin's (§5.10.5, §5.12.4). The drawer's answers follow the language of the question (§2.14.1): the answer, its facts, its sources line and its chips come from the server in that language, so an English answer can sit in a Vietnamese app; the client's own text (title, badges, buttons) still follows the app language.

**When the agent service is down**, the web endpoints answer 503 `AGENT_UNAVAILABLE`. Typed capture never needs it: the QuickAdd chip, the capture card in the drawer and every other screen keep working. Receipt upload needs it too, because Qwen reads every receipt through the agent service (there is no other reader): the upload then answers 503 `AGENT_UNAVAILABLE` (or `AGENT_BUSY`) and the draft is not made, and the user types the amount in QuickAdd instead. Answers to questions, category suggestions and receipt reads are what is missing.

### 5.10.1 The Copilot dock (built: the drawer in T51, the dock in the Finance Copilot redesign; §2.11.5)

No new route. `AssistantDrawer` (in `features/assistant/`) is mounted once in `AppLayout`, so it stays while the user moves between pages; whether it is open is `ui.assistant.open`. `AssistantButton` is no longer rendered.

| | Phone (< `md`) | Desktop (≥ `md`) |
|---|---|---|
| Button | The mascot (`Mascot.tsx`, a notebook with eyes that blink unless the user asked for less motion), named "Hỏi Copilot" / "Ask Copilot", bottom-right above the tabs; a yellow "1" when a Copilot note is unread; until the first open, a teaser "Hỏi Copilot về chi tiêu" with a close button | Same, bottom-right corner |
| Panel | A modal sheet from under the top bar to the bottom edge, over a scrim; focus is trapped; a tap on the scrim minimizes | A 408 px panel in the corner, not modal: the page stays usable beside it |
| Also opened by | The `/` key (not while typing or while another modal has focus) and the composer's question chip (§5.10.2), with its text already sent | Same |
| Minimize / close | **Thu nhỏ** or Escape hides the panel and keeps the chat (the text typed, a pending answer, the scroll); **Đóng** unmounts it, so the next open loads the thread again. Focus goes back to what opened it, else the mascot. Logging out closes it | Same |

**Inside, top to bottom:**
- The title "Finance Copilot" with the line "trả lời từ số liệu của bạn", **Xoá cuộc trò chuyện** (`DELETE /api/assistant/thread`), **Thu nhỏ** and **Đóng**. Xoá hides the thread; it does not give questions back, because the daily cap counts every question asked (§2.11.6).
- An empty thread shows 4 starter chips. Pressing one sends its text. Suggested: "Tháng này ăn uống hết bao nhiêu?", "Còn tiêu được bao nhiêu mỗi ngày?", "Vì sao tháng này chi nhiều hơn?" and "Ví MoMo còn bao nhiêu?". Each must be the example of a skill that ships in the same step (§2.11.3).
- The thread. Each answer shows, in order:
  - a badge: **"Theo mẫu"** (route `rules`: a template answer, which every pipeline skill gives) or, for route `agent`, **"AI · Haiku"** (the answer's `model` is `haiku`: Anthropic's Claude Haiku 5.5 worded it; its description for screen readers says so, §5.10.8) or a plain **"AI"** when the answer carries no `model` (an older server, or a row Qwen answered before T91). *T91:* there is no "AI · Qwen" badge any more. Under the drawer's title one line says "Câu trả lời do Claude (Anthropic) tạo ra." / "Answers are made by Claude (Anthropic)."; it is not shown while the model is off (`ai.on` false), because those answers are templates.
  - the answer text, as the server wrote it. The client formats no money inside an answer: our code filled every number (§2.11.4, the guard).
  - the **facts** behind it, as a short "Số liệu" list of `label: display` lines (e.g. "Ăn uống 10/2026: 2.150.000 ₫"), folded by default on phones.
  - its sources line ("Nguồn: …").
  - under the newest answer only, the skill's **follow-up chips** (2–3, from `followups`). Pressing one sends its text as the next message.
- **Budget tip link** (built, T58; decision D24), when the answer's card is `budget_tip`: a link "Đặt hạn mức ở trang Tháng" to `/month` under the answer (on every such answer, not only the newest). On a phone it minimizes the sheet; on a desktop the panel stays; nothing is written from here, because one tap on a tip never writes.
- **Action card** (C3), when the answer has `action`: its summary, **Đồng ý** and **Thôi**. Đồng ý calls the confirm endpoint; on success the card shows it is done and the money data refetches (§5.10.6). A delete also shows the existing undo snackbar. Thôi calls the cancel endpoint. A 404 (expired, or not this user's) or a 409 (already done) shows that on the card. Every outcome removes the buttons. *Built (T69, `ActionCard.tsx`):* the card is a group named "Đề xuất của trợ lý" under the answer's text, with the agent's summary and, only while `state` is `pending`, two buttons whose accessible names say the action in full ("Đồng ý: Đặt ngân sách Ăn uống tháng 11/2026: 600.000 ₫", "Thôi, không thay đổi: …"; the visible text "Đồng ý" and "Thôi" starts each name). A press sends one request (a second press while it is on its way is ignored). On success the card shows "Đã xong." (or "Đã huỷ, không có gì thay đổi."), the buttons go, and the thread, budgets, stats, transactions, drafts and wallets refetch (success only: an error changes nothing, so nothing is refetched). 404 shows "Thao tác này đã hết hạn hoặc không còn hiệu lực.", 409 "Thao tác này đã được xử lý rồi.", any other failure the server's own message (422 `ACTION_FAILED`: "Chưa thực hiện được: danh mục hoặc giao dịch trong thao tác này không còn nữa."); a failure is kept as an error and translated when drawn, so a language switch changes it. A reloaded thread draws the same card from `action.state`: `pending` has the buttons, `done`, `cancelled` and `expired` have their line and none. After a confirmed delete the drawer (not the card, which gets a new key when the thread loads again) shows the Transactions page's undo snackbar, "Đã xoá giao dịch" with **Hoàn tác** (8 seconds), which calls `POST /transactions/:id/restore` and then says "Đã khôi phục giao dịch".
- **Capture card**, when the answer has `capture` (e.g. `phở 45k` typed here): the quick-add preview chips with a save button that uses QuickAdd's save path (`POST /api/transactions`). Nothing is saved until it is pressed. A Khác/Other line in it gets the category chip of §5.10.10.
- The input: multi-line, 1–500 characters. Enter sends, Shift+Enter adds a line. *T91: the chat bar holds only the input and the send button; the model picker T89 put to the left of the input is gone.*
- While waiting: a pending bubble and a **Dừng** button that aborts the request (the RTK Query mutation's `abort()`).
- "Còn N câu hỏi hôm nay" from `remainingToday`: the web cap (30) minus today's questions. Shown whenever the drawer is open: the cap counts every question, with or without the model.

**Each send** is `POST /api/assistant/chat { message, month, requestId }`: `month` is the month on screen (`uiSlice.month`), and `requestId` is a new `crypto.randomUUID()` per message. The agent service adds the last 6 turns of the thread as context, so the client sends only the new message. On open, the drawer loads `GET /api/assistant/thread`, so the thread survives a reload.

**States that are not an answer:**

| State | When | The drawer shows |
|---|---|---|
| Model off for this user *(built, T64)* | `ai.on` false and the signed-in user's `assistantOn` is off | A quiet line under the title: "Trợ lý AI đang tắt, chỉ trả lời theo mẫu" with a link "Bật lại trong Cài đặt" to `/settings#copilot` (on a phone it minimizes the sheet). Questions are still sent; a question only the model could answer gets the help text |
| Model off for everyone *(built, T64)* | `ai.on` false and the user's own switch is on: `ASSISTANT_ENABLED` false (the default), the admin's runtime switch off, `web` not in `ASSISTANT_CHANNELS`, no agent service, or vLLM down. With no way to tell which, a user whose own switch is also off sees the first line | The same line without the Settings link: "Trợ lý AI đang tạm tắt, chỉ trả lời theo mẫu". Questions as above |
| Cap reached | `remainingToday` is 0, or an answer with route `capped` | "Hôm nay bạn đã hỏi đủ 30 câu, mai hỏi tiếp nhé" in place of the input hint, plus the plain commands (`/today`, `/month`) that still work; captures still get their card |
| Service down | 503 `AGENT_UNAVAILABLE` | An error bubble: "Trợ lý đang bận bảo trì, thử lại sau" with **Thử lại**, plus the line "Trang Hôm nay và Giao dịch vẫn hiện số liệu của bạn." (Hôm nay and Giao dịch still show the numbers). The question stays in the input |
| Service busy | 503 `AGENT_BUSY` (more than 16 requests waiting on the GPU) | An error bubble: "Trợ lý đang trả lời nhiều người, thử lại sau vài giây" with **Thử lại** |
| Timeout or network error | No answer within the web budget (40 s) | The same bubble as service down |

**Thử lại** resends with the **same** `requestId`, so a question the server already answered is not answered (or counted) twice (§5.10.9).

### 5.10.2 QuickAdd question notice (built, T41) and chip (built, T51; §2.11.1)

- `POST /api/transactions/parse` runs the same `classify` as the bots (`followUp: false`), in Express, with no call to the agent service. For a question it answers `{ question: true, drafts: [], noAmountLines: [], truncated: false }`. `ParseResult` in `transactionsApi.ts` gains `question?: true`.
- **Built (T41):** QuickAdd then shows a non-clickable notice, **"Đây là câu hỏi"** (en "This is a question"), in a polite live region instead of the preview chips, and its hint line reads "Câu hỏi không được lưu thành giao dịch: Enter và Lưu không lưu gì." The notice is plain text: it is not a button and not a tab stop.
- **Enter and Save save nothing**: the save path returns early on `question`, so the box is not cleared and no "saved" snackbar is shown (an empty drafts list would otherwise count as a save). **Shift+Enter and the "Open full form" button do nothing either** (decision D12, the default of 2026-11-25; the owner may change it): `openFullForm` returns early on `question`, so no form opens with the question as its note. Typing on turns the text into a capture again and the preview comes back.
- **Built (T51):** the notice is the chip **"Đây là câu hỏi · Hỏi Copilot ›"** (it said "Hỏi Sổ chi tiêu" before the redesign). Pressing it opens the drawer and sends the QuickAdd text as its first message. **With the drawer shipped, Shift+Enter on a question still does nothing (decision D12, confirmed in T51):** the chip is the one way QuickAdd opens the drawer, so Enter, Save, Shift+Enter and "Open full form" stay as T41 made them.
- QuickAdd (the composer) is on Hôm nay only since the redesign; the chip opens the Copilot dock, which is mounted once in `AppLayout`.
- *Built (T90, §2.14.3):* `classify` rule 7b makes a single-line text with letters and **no number** a question, so "xin chào", "cảm ơn" and "phở" alone now get the chip too, where today a line with no amount shows the inline "không có số tiền" error. The client changes nothing: it already shows the chip for `question: true`, and Enter, Save, Shift+Enter and "Open full form" still save nothing. While the user types "phở" and has not typed the amount yet, the chip shows for the moment after the 300 ms pause; typing "phở 4" turns it back into a capture. The several-line rules are unchanged (a line with no amount is still named inline, rule 2).

### 5.10.3 Dashboard compare sentence (built, T43) and Budgets pace chip (planned) (§2.11.2, §2.11.3)

- *Redesign:* the dashboard charts (`Charts.tsx`) are gone; the same-days rule now writes the lead sentence of **Tháng** (`features/month/MonthPage.tsx`, "Đến hôm nay bạn đã chi …, nhiều hơn cùng kỳ tháng trước …"), and the pace below is drawn there as "Theo đà này" (`projection()` in `monthMath.ts`, tested against the server's fixture, TC-F14-33). History: **MonthCompare** (`features/dashboard/Charts.tsx`, built in T43) compares the same days, as the agent's `compare_periods` tool does. `sameDays(month, today)` in `features/dashboard/sameDays.ts` returns the two ranges and `sumDays()` adds the selected flow over each: for the current month, days 1..N in both months, N = today's day (Vietnam time) capped at the last day of the month before (28/02 meets 01–28/01, 30/04 meets 01–30/03, 30/11 meets 01–30/10, 31/03 stops at 28/02 on both sides); for any other month, past or still to come, the whole month against the whole month before (so a past February meets all of January). The figure and the sentence follow these ranges and say "cùng kỳ tháng trước" ("the same days last month"); the weekly columns still show both whole months, and a bill dated after today is in the columns but not in the sentence. The "no transactions in these two months" text is shown only when both whole months have nothing for the chosen flow; when just the same days add up to 0 the sentence says 0 ₫. `sameDays()` is the browser's side of the rule that `compareRange()` has in Express (docs/02 §2.11.3) and builds the previous range itself, because `compareRange()` sees only dates and takes 01–28/02 for a whole February; the two agree on every fixture row except the last day of the current month when the month before is longer (marked `compareRangeAgrees: false`). Both are tested on `shared/fixtures/compare-range.json` (TC-F14-02), and the component on the same file (TC-F14-03). The component takes `month` and `today` as props, so a test fixes the day; "today in Vietnam" comes from `utils/vnToday.ts`, the same function that picks the month the app opens on.
- **Budgets:** A2's `pace()` is added to every budget by `listBudgets()` in Express, so `GET /api/budgets` items carry it. From day 5 of the month the Budgets page shows it as a chip (e.g. "tối đa 150.000 ₫/ngày"). The client shows the server's numbers and computes none, so the chip, `/month`, the bot's confirm warning and the agent's `get_budget_pace` answer say the same thing. The field's shape is in docs/04.

### 5.10.4 Settings (planned, §2.11.5)

- **"Trợ lý"** switch = `assistantOn`, on by default *(built, T64, `AssistantForm`: a section of its own between Preferences and Reminders; like the reminder choice it saves at once with a success snackbar, shows the choice being saved, goes back to the saved value with the translated error when the save fails, and shows on when the server sends no value)*. Under it, the line "Câu hỏi được trả lời trên máy chủ của Sổ chi tiêu, không gửi cho bên thứ ba." Off closes the model gate for this user's questions only: the drawer and the bots still answer with the pipeline skills and templates, and the drawer shows "Trợ lý AI đang tắt" (§5.10.1). Receipts are read by Qwen whatever this switch says (the owner's choice of 2026-11-30), and the category chip (no model unless there is a near tie) is still offered. Saved with `PATCH /users/me { assistantOn }`. *Built (T83, §2.13.6, §5.12.7):* the line under the switch is the text of §5.12.7, because admins may now review questions and answers.
- **Reminders** (B1) = `notify`: three radios, **Tắt** (off), **Mỗi tối** (daily) and **Hằng tuần** (weekly), default off. *Built (T54, `ReminderForm`):* a choice saves at once with `PATCH /users/me { notify }` (the body is `{ notify }` only), with a success snackbar; a failed save shows the error and the radios go back to the saved choice. The endpoint and `/nhac toi|tuan|tat` are built (T53); the web and the chat set the same field. **Decision D21** (default taken 2026-11-25; the owner may change it): `daily` = the digest each evening (T61 adds the early over-budget warning to it) plus the later weekly and monthly reports; `weekly` = the weekly and monthly reports but no evening digest and so no early warning; recurring-bill drafts (D25, built, T62) go to daily and weekly users alike. Each option's line says what it sends: Mỗi tối names the evening digest, the reports and the drafts for recurring bills (like rent) the evening before they are due; Hằng tuần names the reports, says there is no evening digest and no early over-budget warning, and says the recurring-bill drafts still come; Tắt says nothing about them. The `/nhac toi` and `/nhac tuan` replies say the same. One line under the title says where it arrives: Telegram directly; Zalo with the next bot reply. The line also says that on the web the message appears as a banner on the Dashboard at the next visit (built, T55). *Not in the text yet:* WhatsApp only within 24 h of the user's last message (T70): each card adds its line.
- **Proactive banner** *(redesign: now Copilot's note on Hôm nay, `role="status"` labelled "Copilot nhắn lúc {time} {day}" with **Đã xem**, and the mascot's unread badge; built, T55, `features/dashboard/NoticeBanner.tsx`; decision D23, the default of 2026-11-25; the owner may change it)*: on the Dashboard, under the quick add and above the drafts banner. `GET /api/notices/latest` (RTK Query `getLatestNotice`) gives the text; the banner is an `Alert` with `role="status"` named "Tin nhắn từ bot" / "Message from the bot", the text in `white-space: pre-line` with long words wrapping (readable at 375 px), a link "Mở hộp thư Bot" / "Open Bot inbox" to `/bot`, and a button "Đã xem, ẩn tin nhắn" / "Seen, dismiss the message". The button sends `POST /api/notices/:id/seen`; only when the server answers does the banner leave (the cache becomes `null`), and the next visit asks again, so the next unseen notice, if any, shows then (the server marked the older ones seen, so a week of digests is not shown one a day). A failed dismiss keeps the banner and shows the translated error in a snackbar. A failed lookup shows nothing and no error (a secondary lookup, §5.7). The text is shown to its owner only: the endpoints read the signed-in user's rows and no admin screen shows it.
- Built (T54): the reminder choice saves at once, like `ThemeToggle`, with no Save button. The "Trợ lý" switch's choice is still the builder's.
- *Built (T89, §2.14.2; replaced by T91, [§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):* the line under the "Trợ lý" switch (`settings:assistant.privacy`) is now the Claude line: "Câu trả lời của trợ lý do Claude (Anthropic) tạo ra. Câu hỏi, các con số cần để trả lời và ảnh hoá đơn của bạn được gửi tới Anthropic; tên, email và số điện thoại thì không bao giờ. Quản trị viên có thể xem lại câu hỏi và câu trả lời để sửa lỗi." / "The assistant's answers are made by Claude (Anthropic). Your question, the figures needed to answer it and your receipt photos are sent to Anthropic; your name, email and phone number never are. Admins may review questions and answers to fix problems." It stays tied to the switch with `aria-describedby`.

### 5.10.5 Admin · Users (planned, §2.11.5)

- **Runtime switch** *(built, T64, `ModelSwitch`, labelled "Mô hình AI của trợ lý")* (`appSettings.assistantEnabled`): turns the assistant's AI model on or off for everyone, without a redeploy; it sits under "Chạy nhắc nhở hằng ngày" (was "Chạy ngay"). Its help line says the assistant still answers from templates when it is off, and when `GET /admin/assistant` says `envEnabled` false it adds that `ASSISTANT_ENABLED` is false on the server, so the model stays off whatever the switch says (the switch is still shown, and can still be set). It saves at once with a snackbar, goes back to the saved value with the error when the save fails, and is not shown when its read fails. It is the only assistant control on the admin page; there is no per-user toggle. It does not stop Qwen reading receipts (§2.6). Its endpoints are in docs/04.
- **Haiku switch** *(built, T89; removed, T91)*: the second switch "Cho phép Haiku 5.5" and `HaikuSwitch.tsx` are gone. The one switch above decides whether the model answers; `GET`/`PATCH /admin/assistant` carry `assistantEnabled` only.
- **"Chạy ngay"** *(built, T54, `AdminUsersPage`)*: `POST /api/admin/cron/daily` runs the daily cron now, for the demo (crons don't fire locally). The button sits beside the page heading with a line saying what it sends, and waits while the run lasts. A snackbar shows the counts the server answers (users, sent, waiting for Zalo, stored only, skipped, failed; a warning when `failed` is above 0, an error with the translated code when the request fails). Pressing it twice sends nothing twice, because `notices` has a row before each send (§2.11.2).

### 5.10.6 API types and RTK Query endpoints (planned)

In `features/assistant/assistantApi.ts`, except where noted; hook names are the builder's.

| Endpoint | RTK Query | Types | Tags |
|---|---|---|---|
| `POST /api/assistant/chat` (new) | mutation | Arg `{ message: string; month?: string; requestId: string }` → `{ route; text; facts: { id; label; display }[]; sources: string[]; followups: string[]; action?: Action; capture?: ParseResult; remainingToday }`, where `Action` (built, T69) is `{ id; kind: 'set_budget' | 'copy_budgets' | 'delete_transaction'; args; summary; state: 'pending' | 'done' | 'cancelled' | 'expired' }`. The same `requestId` twice → 409 `DUPLICATE`; 503 `AGENT_UNAVAILABLE` or `AGENT_BUSY` (§2.11.5 lists `route`, `text`, `sources`, `action`, `capture` and `remainingToday`; `facts` and `followups` are passed through from `/v1/turn`, and docs/04 adds them to the response) | Invalidates `AssistantThread` (or updates its cache with `updateQueryData`; builder's choice) |
| `GET /api/assistant/thread` (new) | query | → `{ turns, ai: { on?, remainingToday } }`; each turn carries the chat answer's fields. Built (T48, T51): `remainingToday`; built (T64): `on` (an older server sends none, and the drawer then shows no model-off line) | Provides `AssistantThread` |
| `DELETE /api/assistant/thread` (new) | mutation | → `void` | Invalidates `AssistantThread` |
| `POST /api/assistant/actions/:id/confirm` (built, T69) | mutation `confirmAction` | Arg the action `id` → `{ id, kind, status: 'done', text }`. 404 `NOT_FOUND` not this user's or over, 409 `ACTION_DONE` answered already, 422 `ACTION_FAILED` the write cannot be made | Invalidates `Budget`, `Stats`, `Transaction`, `Draft` and `Wallet` (a deleted transaction changes a balance), plus `AssistantThread`, **on success only** (the tags are a function of the result, because a plain list is invalidated by an error answer too) |
| `POST /api/assistant/actions/:id/cancel` (built, T69) | mutation `cancelAction` | Arg the action `id` → `{ id, kind, status: 'cancelled', text }`. Same errors | Invalidates `AssistantThread`, on success only |
| Categorize (new; e.g. `POST /api/assistant/categorize`, path and body in docs/04) | query (read-only, cached by its argument) | Arg `{ note: string; merchant?: string }` → `{ categoryId; score; method: 'embedding' \| 'llm'; alternatives: string[] }`. 503 `AGENT_UNAVAILABLE` or `AGENT_BUSY` → no chip | Provides `Category`, so a category edit (or an A7 keyword) refetches open suggestions |
| `POST /api/transactions/parse` (existing) | mutation, unchanged | `ParseResult` gains `question?: true` (built, T41) | None, as today |
| `PATCH /users/me` (existing, `usersApi.ts`) | mutation, unchanged | `UpdateMeInput` gains `assistantOn?: boolean` and `notify?: 'off' \| 'daily' \| 'weekly'` (`notify` built, T54)  (T89's `assistantModel` and its error `MODEL_UNAVAILABLE` are gone, T91) | As today |
| `GET /api/assistant/models` *(built, T89; removed, T91)* | — | The query `getModels`, the tag `AssistantModels` and the picker they fed are gone | — |
| `GET /api/budgets` (existing) | query, unchanged | Each budget gains its pace (shape in docs/04) | As today |
| Runtime switch and `POST /api/admin/cron/daily` (`adminApi.ts`; "Chạy ngay" built, T54: mutation `runDailyCron`, → `{ users, sent, pending, stored, skipped, failed }`; the switch built, T64: query `getAssistantSwitch` and mutation `setAssistantSwitch`, → `{ assistantEnabled, envEnabled }`, which writes the answer into the query's cache) | mutations (and a query for the switch's state) | Paths and bodies in docs/04 | Their own; no `AdminUser` change |

- `route` is `'rules' | 'agent' | 'fallback' | 'capped' | 'off'`: `rules` and `agent` come from `/v1/turn`; `fallback` is the template answer after the guard rejected the model's wording; `capped` means the daily cap was reached; `off` means no agent service is configured (`AGENT_URL` unset: the help text). docs/04 has the final list. It decides the badge: `agent` shows "AI", every other route "Theo mẫu".
- *Built (T89, §2.14.2; changed by T91):* `ChatAnswer` and `ThreadTurn` have `model?: 'haiku' | null` and `lang?: 'vi' | 'en' | null`; `AssistantSwitch` in `adminApi.ts` is `{ assistantEnabled, envEnabled }`, and the health result has `haiku: { state: 'ok' | 'not_configured', month, usd, inputTokens, outputTokens }` (§5.12.6). `User` no longer has `assistantModel` or `haikuConsentAt`, and the tag `AssistantModels` is gone.
- `User` in `types/api.ts` gains `assistantOn: boolean` (default `true`) and `notify: 'off' | 'daily' | 'weekly'` (§2.11.6). *Built (T54):* `notify` (the type `Reminder`, in `User` and `UpdateMeInput`, and in the shared fake API's `LAN` user); *built (T64):* `assistantOn`, the same way. No AI grant, opt-in or cost field.
- `errors.ts` maps `AGENT_UNAVAILABLE` and `AGENT_BUSY` like the other codes.
- One new tag, `AssistantThread`.

### 5.10.7 Translations (planned)

Keys and wording are left to the builder, in vi and en. Answers, facts, sources and follow-up chips are written by the server in `user.language`, so they need no client keys. What needs text:

| Where | Strings |
|---|---|
| `assistant` (new namespace; `import.meta.glob` picks it up) | The button's text and its `aria-label`; the drawer title; the 4 starter chips; the input's label and placeholder ("Hỏi về chi tiêu của bạn…"); Send; **Dừng**; **Xoá**; **Thử lại**; the badges "Theo mẫu" and "AI" and the badge's description ("Trả lời bởi mô hình chạy trên máy chủ của Sổ chi tiêu"); the "Số liệu" heading; "Còn N câu hỏi hôm nay" (plural); the model-off, cap, unavailable and busy texts of §5.10.1; the action card's **Đồng ý** / **Thôi** with full labels, and its done, expired and already-done texts (built, T69: `assistant.action.*`, and `errors.ACTION_DONE`, `errors.ACTION_FAILED`); the capture card's save button |
| QuickAdd (`common` or `transactions`, where QuickAdd's texts are) | "Đây là câu hỏi · Hỏi Copilot ›" (`transactions:quickAdd.question`); "Gợi ý: {{category}} ›" and its full label |
| `dashboard` | The compare sentence with "cùng kỳ tháng trước" (built, T43: `compare.versus`, `compare.more`, `compare.less`, `compare.same`) |
| `budgets` | The pace chip ("tối đa … ₫/ngày") |
| `bot` | The engine-neutral receipt status text, if it changes (§5.10.11) |
| `settings` | "Trợ lý", its line ("Câu hỏi được trả lời trên máy chủ của Sổ chi tiêu, không gửi cho bên thứ ba."; *built, T83, §2.13.6: it gains "Quản trị viên có thể xem lại câu hỏi và câu trả lời để sửa lỗi.", §5.12.7*), the reminder choice and its three options, and where reminders arrive |
| `admin` | The runtime switch, "Chạy ngay" and its result |
| `assistant` (T91) | The Claude line under the drawer's title; the badges "AI · Haiku" (with its description for screen readers: Claude Haiku 5.5 answered), "AI" and "Theo mẫu"; the message of a failed switch. The picker, the consent dialog and "AI · Qwen" of T89 are gone |
| `settings` (built, T89, §2.14.2) | The extra sentence of `assistant.privacy` (§5.10.4) |
| `admin` and `monitoring` (T91) | The Haiku block of `/admin/health` (a chip `ok` / `not_configured` and this month's spend, §5.12.4); no Haiku switch, no vLLM row, "agent host" in place of "GPU host" |
| `errors` | `DUPLICATE`, `AGENT_UNAVAILABLE`, `AGENT_BUSY` (T89's `MODEL_UNAVAILABLE` is gone, T91) |

### 5.10.8 Accessibility (planned, §2.11.5)

- **Drawer:** `aria-labelledby` its title. On open, focus goes to the input; Esc closes it; on close, focus goes back to what opened it (the header button or the QuickAdd chip).
- **Thread:** the list is `role="log"`. While waiting, the pending bubble is `aria-busy="true"`. A visually hidden polite live region announces each finished answer once, and each error bubble once.
- **Buttons with full labels** (built, T69 for the action card): chips and card buttons are real buttons whose names say what they do ("Đồng ý đặt ngân sách Đi lại 600.000 ₫", not "Đồng ý"; "Dùng gợi ý danh mục Ăn uống", not "Gợi ý"). Follow-up chips are buttons named by their text. The icon-only button on phones has an `aria-label`.
- **Badge:** "Theo mẫu" or "AI" is text, not colour only; "AI" carries its description for screen readers.
- **Facts:** a real list; when folded, a button with `aria-expanded`.
- **Motion:** no spinner animation under `prefers-reduced-motion`.
- **Keys:** Enter sends, Shift+Enter adds a line.
- **Settings switch:** its line is tied to the switch with `aria-describedby`, so it is read with it.
- *T91:* the picker and the consent dialog of T89 are gone, so their accessibility rules go with them. The **badge** "AI · Haiku" carries a description that says Anthropic's Claude Haiku 5.5 answered, so the third party is stated in text, never by colour or an icon only; the Claude line under the drawer's title is plain text in the page's reading order.

### 5.10.9 Open questions

1. ~~**Drawer on Transactions:** QuickAdd's chip appears there too, but the drawer's button is on Dashboard.~~ **Answered (T51): the drawer is mounted in `AppLayout`**, so the chip works on Transactions too.
2. ~~**Retry:** **Thử lại** reuses the `requestId`. If the server had answered, it gets 409 `DUPLICATE`.~~ **Answered (T51): on 409 `DUPLICATE` the drawer refetches the thread** and shows the row the server stored.
3. **Dừng:** the agent service may finish the turn anyway, and the turn counts against the cap. Does the answer then appear the next time the thread loads?
4. ~~**Proactive banner on the web** (§2.11.6): no endpoint, no design and no dismiss rule yet.~~ **Answered (D23, T55): `GET /api/notices/latest` and `POST /api/notices/:id/seen`, a Dashboard banner, and dismissing marks that notice and the older ones seen** (§5.10.4).
5. **"Vì sao? ›" under the compare sentence:** §2.11 does not list it, so it is left out here.
6. **Runtime switch with `ASSISTANT_ENABLED` false or `AGENT_URL` unset:** ~~should the admin switch show as disabled, with the reason?~~ **Answered (T64): with `ASSISTANT_ENABLED` false the switch stays usable and its help line gives the reason** (`envEnabled`, §5.10.5); an unset `AGENT_URL` is not reported on the page. ~~Should the admin page show the agent service's `/health` (model up, GPU free) too?~~ **Answered (§2.13.3, planned): yes, on its own page, `/admin/health` (vLLM and the embedder, §5.12.4).**
7. ~~**Shift+Enter or "Open full form" on a question:** open an empty form, or do nothing?~~ **Answered (D12, T41; closed with the drawer, T51): do nothing**, also now that the drawer exists. The chip is how QuickAdd opens it (§5.10.2).
8. **`compare_periods` and MonthCompare:** the agent (Python) and the client (TypeScript) each implement the same-days rule. The shared JSON fixture `shared/fixtures/compare-range.json` is read by the client and Express tests (T43); the agent's pytest joins it when that service exists (docs/07 §7.9).
9. **Category chip and A7:** how the save tells the server that the category came from the suggestion (a field on the request, or a separate call), so A7 learns the keyword only then. Also: should the suggestion be stored on a bot draft, so the Transactions row and the Bot inbox show it without a second call?
10. **Facts list:** always shown, or only behind "Số liệu" on every screen size?

### 5.10.10 Category suggestion chip (planned, A7, §2.11.4)

When the keyword rules fall back to **Khác / Other**, the agent service can suggest a category: the nearest of the user's own categories by embedding, and the model only to break a near tie, choosing from the user's category ids only (§2.11.4).

- **Where:** a line of the QuickAdd preview whose category is Khác/Other; the capture card in the drawer; and a **draft** row in Transactions whose category is Khác/Other. The Bot inbox's `DraftCard` can reuse the same chip (builder's choice).
- **What:** an outlined chip **"Gợi ý: Ăn uống ›"** after the category chip. The client calls the categorize endpoint (§5.10.6) with the line's note (and the receipt merchant, if any), only for Khác/Other lines, after the same 300 ms pause as the preview.
- **Tap:** sets the line's or the draft's category to the suggestion. Nothing is saved by the tap alone: in QuickAdd the user still presses Enter or Save; on a draft the change goes with the existing edit or confirm request. Keyword learning follows A7 on the server (the note's first word joins the category's `keywords`, and the agent's memory gets the hint); how the server learns that the category came from the chip is docs/04's (§5.10.9).
- **No chip** when the endpoint answers 503 (`AGENT_UNAVAILABLE` or `AGENT_BUSY`), or takes longer than 3 s. The line stays Khác/Other and can be changed by hand as today. A failed suggestion never blocks saving.
- **Not for income:** the fallback "Thu khác / Other income" gets no chip unless §2.11.4 says otherwise.

### 5.10.11 Receipt upload (built, T72; §2.11.4)

The Bot inbox's **Upload receipt** stays as it is: resize, `POST /api/receipts`, the progress spinner and the draft it makes. The server always reads the photo with Qwen through the agent service (§2.6; no switch, no second reader). The only client change: any status or error text that names KIE names no engine ("Đang đọc hóa đơn…"). A "no total found" error keeps today's text asking the user to type the amount; `AGENT_UNAVAILABLE`, `AGENT_BUSY` and `RATE_LIMITED` show their translated text.

### 5.10.12 Model picker, consent dialog and badges (built, T89; picker and dialog removed, T91)

> **Removed by T91 ([§2.15](02-features.md#215-claude-haiku-55-only-qwen-vllm-the-model-picker-and-the-monthly-cap-leave-built-t91)):** `ModelPicker.tsx`, `HaikuConsentDialog.tsx` and `HaikuSwitch.tsx` are deleted, with `GET /api/assistant/models`, the tag `AssistantModels` and the user fields `assistantModel` and `haikuConsentAt`. Claude Haiku 5.5 is the only model: the chat bar has the input and the send button, the user sees the Claude line (§5.10.1, §5.10.4) and the badges name the model ("AI · Haiku", or "AI" for an older row; "Theo mẫu" for a template). The text of this subsection described T89 and is kept in git history.
- **Left to the builder:** the select's look on phones, the dialog's title, the English button words (⚑ above) and the exact accessible names.

## 5.11 Email codes: verified sign-up and password reset (planned, §2.12)

> **Not built yet.** This section lists what changes on the client when [02-features.md §2.12](02-features.md#212-email-codes-verified-sign-up-and-password-reset) is built. The endpoints and error codes are in [04-backend.md](04-backend.md). As each part is built it moves into §5.2–§5.7, in the PR that builds it (§2.12.5). Left to the builder (§2.12.6): i18n keys and the exact wording (vi + en), and how the code box shows its countdown.

All the new calls are public auth calls. Like login and register today, they go through `postAuth()` in `auth/session.ts`, not RTK Query, so they have no tags. `postAuth` already throws `AuthError` with the API code and `details`, which carry `attemptsLeft` and `retryAfter`.

### 5.11.1 Register page (planned, §2.12.2, §2.12.4)

The form and its checks are unchanged. `register()` in `AuthContext` gets one of two answers:

| Answer | When | Client does |
|---|---|---|
| **201** `{ accessToken, user }` + `rt` cookie | Production without `GMAIL_*` (§2.12.4) | As today: `setSession`, then `/` |
| **202** `{ email: "a***@gmail.com", resendAfter: 60, signupToken }` | Mail is on (or development/test, where the code goes to the server log) | No session. Keep the typed email, the masked one, the name and the `signupToken` in `sessionStorage` (never the password); go to `/verify-email` |
| 409 `EMAIL_TAKEN`, 400, 429 | As today | As today |
| 503 `EMAIL_SEND_FAILED` | Gmail refused the mail | "We couldn't send the email. Try again in a few minutes." on the form |

- `register()` in `AuthContext` tells the two apart by `accessToken` in the body: it sets the session and resolves `null` for a 201, and resolves the 202 body for the page to keep (`features/auth/pendingSignup.ts`: `sessionStorage` key `pendingSignup`, with the time Resend opens so a reload keeps the countdown).
- Coming back from "Wrong email? Change it", the form has the name and email filled in (passed in router state); both password fields are empty.

### 5.11.2 `/verify-email` screen (planned, §2.12.2)

Sketch in §2.12.2. A public route beside `/login`, in `features/auth/routes.tsx`. A logged-in user goes to `/`. With no pending entry in `sessionStorage` (opened bare, or in another tab or device) it goes to `/register`: only the tab that registered holds the `signupToken`, so no other tab can finish the sign-up (decision D1). The entry is read once when the page opens, so removing it after a success does not trigger that redirect.

- Heading "Kiểm tra email của bạn / Check your email", then "We sent a 6-digit code to a***@gmail.com" (the masked address from the 202).
- **One** input, not six boxes, so paste and screen readers work: `inputmode="numeric"`, `autocomplete="one-time-code"`, `maxLength={6}`. It is the reusable `CodeInput` (`features/auth/CodeInput.tsx`): digits only, a paste handler strips spaces and other characters from pasted text (`maxLength` alone would cut a pasted `123 456` before `onChange`), and its auto-submit on the 6th digit can be turned off (`autoSubmit={false}`, for `/forgot-password`, which also needs the new password). The page submits on the 6th digit or on **Confirm**: `POST /api/auth/register/verify { email, code, signupToken }`. One verify request runs at a time, so auto-submit followed by Enter sends one. Confirm with fewer than 6 digits shows "Enter all 6 digits" on the box and sends nothing.
- Under it: "Didn't get it? Check spam/junk" · **Resend** (with the countdown) · **Wrong email? Change it** (back to `/register`, name and email filled in, both passwords empty; the old row expires on its own).
- **Resend:** `POST /api/auth/register/resend { email }` → 202 `{ resendAfter: 60 }`, and the countdown starts again. The old code stops working (§2.12.1), so the screen says a new code was sent. A failed mail still answers 202 (decision D6), so there is no "send failed" state here.

| State | When | Shows | Actions |
|---|---|---|---|
| Waiting | Page open | The masked address and the code box | Confirm; Resend once the countdown ends; Change it |
| Wrong code | 400 `CODE_INVALID` with `details.attemptsLeft` | "Wrong code" with the tries left (plural), tied to the box; the box is cleared and focused | As above |
| Expired, out of tries, or another tab registered the address again | 400 `CODE_EXPIRED` | "This code has expired. Send a new one." | Resend, or a link to register again (the way out when nothing is pending any more: a resend then still answers 202) |
| Too soon or too many | Resend 429 `RATE_LIMITED` | With `details.retryAfter`: the countdown runs from that many seconds and a line asks to wait. Without it: the plain rate-limit text | Resend once the countdown ends |
| Mail not configured | Resend 503 `FEATURE_NOT_CONFIGURED` | The "not set up on the server" text | A link to register again |
| Taken meanwhile | 409 `EMAIL_TAKEN` | The existing `EMAIL_TAKEN` text; the entry is removed | A link to login |
| Network or other error | Any other failure | The translated message; the typed code stays | Confirm again |
| Done | 201 `{ accessToken, user }` + `rt` cookie | `setSession` as after today's register, then `/` (Hôm nay). The `sessionStorage` entry is removed | – |

### 5.11.3 Login: "Forgot password?" link (planned, §2.12.3)

- "Quên mật khẩu? / Forgot password?" under the password field, a link to `/forgot-password`. Passing along the email already typed is the builder's choice.
- Arriving from a reset, the login page shows "Mật khẩu đã được đổi, hãy đăng nhập lại / Password changed, please log in" (passed in router state, like the `ACCOUNT_LOCKED` message in §5.2).

### 5.11.4 `/forgot-password` screen (planned, §2.12.3, §2.12.4)

A public route beside `/login`. One screen, two steps:

1. **Email.** `POST /api/auth/password/forgot { email }` → always 202 `{ resendAfter: 60 }`, then step 2. The wording must not say whether the account exists (e.g. "If this email has an account, we sent a code to it").
2. **Code and new password.** The same code box as §5.11.2, a new password and its confirmation (same checks as Register: ≥ 8 characters, ≤ 72 bytes, confirm matches; `PasswordField` with show/hide), and Resend (it calls `forgot` again; the same countdown). `POST /api/auth/password/reset { email, code, newPassword }` → **204** → `/login` with the "password changed" message. No auto-login.

| Answer | Shows |
|---|---|
| 503 `FEATURE_NOT_CONFIGURED` (step 1) | "Password reset by email isn't set up; ask the admin" (a screen-specific text: today's `errors:FEATURE_NOT_CONFIGURED` is generic) |
| 400 `CODE_INVALID`, 400 `CODE_EXPIRED`, 429 `RATE_LIMITED` | As on `/verify-email` |
| 403 `ACCOUNT_LOCKED` | The existing locked text; the code is spent |
| 400 `VALIDATION_ERROR` | Marks the password fields named in `details`, as Register does |

### 5.11.5 Translations (planned)

Keys and wording are left to the builder (§2.12.6), in vi and en. The email itself is written by the server.

| Where | Strings |
|---|---|
| `auth`, `/verify-email` | Page `<title>`; "Kiểm tra email của bạn"; "We sent a 6-digit code to …"; the code box's label; Confirm; "Didn't get it? Check spam/junk"; Resend and "Resend (in N s)"; "A new code was sent"; "Wrong email? Change it"; "Wrong code" with the tries left (plural) |
| `auth`, `/forgot-password` | Page `<title>`; both steps' headings and help lines (step 1 neutral about whether the account exists); new password and confirm labels; the send and save buttons; "Password reset by email isn't set up; ask the admin" |
| `auth`, Login | "Quên mật khẩu?"; "Mật khẩu đã được đổi, hãy đăng nhập lại" |
| `errors` | `CODE_INVALID`, `CODE_EXPIRED`, `EMAIL_SEND_FAILED` |

### 5.11.6 Accessibility (planned)

- **Code box:** one labelled input. `autocomplete="one-time-code"` lets phones offer the code from the mail. Errors are tied to it with `aria-describedby`, and focus goes back to it after an error (the §5.7 rule: focus moves to the first wrong field).
- **Auto-submit on the 6th digit:** a `role="status"` line says the code is being checked, so a screen reader user knows something happened.
- **Countdown:** the seconds show in the Resend button's text, but they are not a live region (no announcement every second). "A new code was sent" is announced once (`role="status"`).
- **Steps:** when `/forgot-password` moves to step 2, its heading takes focus (a `tabIndex={-1}` heading, as in §5.9.7).
- **Login message:** "Password changed, please log in" is announced once (`role="status"`).

### 5.11.7 Open questions

1. **Other tab or device:** *decided (D1):* `/verify-email` opened without the `sessionStorage` entry goes to `/register`, because only the tab that registered holds the `signupToken`. A code read on a phone cannot be typed on a computer; the owner may change D1.
2. **Pasted codes with spaces** ("123 456") or a leading space: *decided:* the paste handler strips everything but digits before counting to 6.
3. **Resend on step 2 of `/forgot-password`:** §2.12 has no reset-resend endpoint, so it calls `forgot` again. Confirm that this is meant.
4. **Sign-up on the way to `/link`:** §5.9.8 item 5 asks whether `RegisterPage` honours `state.from`; the same applies after `/verify-email`.

## 5.12 Admin monitoring: traces, errors, health, prompts and skills (built, §2.13)

Five admin pages for the agent service: `/admin/traces`, `/admin/errors`, `/admin/health`, `/admin/prompts`, `/admin/skills` ("Skills & tools"). Behaviour is in [02-features.md §2.13.3 and §2.13.4](02-features.md); endpoints in [04-backend.md §4.4](04-backend.md) ("Admin monitoring"). Component, hook and key names below are proposals; wording not given by §2.13 is the builder's, in vi and en. Built as two bundles, one PR each (§2.13.7; docs/08 §8.7.3): B-MON-1 (traces, then the message panel and routing scores: **built**) and B-MON-2 (errors and health, then prompts and skills: planned). All five pages are built: `/admin/traces` (B-MON-1), `/admin/errors` and `/admin/health` (T85) and `/admin/prompts` and `/admin/skills` (T86); "As built" below says what the builder chose.

### 5.12.1 Routes, menu and files

**Built (B-MON-1, T83 and T84): `/admin/traces`** with its list, detail, Routing view and message panel, the `Trace` tag, the nav entry (`nav.adminTraces`, an `Activity` icon) and the `monitoring` namespace. What the builder chose: the files are `TracesPage`, `TraceFilters`, `TraceList`, `TraceDetail` (the header and "config used" are inside it), `TraceTimeline`, `SpanCard`, `JsonBox`, `RoutingView`, `MessagePanel` (its four tabs are inside it) and `traceParts` (the status chip, the ms) and `traceUtils` (the date, the JSON text); the types are in `adminApi.ts` with the other admin types; the tab names Input · Output · Prompt · Retrieval · Tools and Chat · Request · Actions · Session are the same in Vietnamese and English; the Chat tab has its own read-only bubble and does **not** reuse the drawer's, because the drawer's confirm card has Đồng ý / Thôi buttons that an admin must never be able to press; a trace's detail sits under the filters next to the list from `md` up and replaces it below (a Back button); the message panel is under the header and above the timeline; a card's JSON shows a `đã cắt` chip when the agent cut a text. Everything else in this section is planned.

**As built (B-MON-2, T85 and T86).**
- **Errors and Health (T85).** `ErrorsPage` has a range select (24 hours, 7 or 30 days; 24 hours sends nothing and takes the API's default, the others send `from` worked out when picked or refreshed), the three cards, one table per kind inside a region named by its caption, and the "Xem trace / See traces" link of each group, whose accessible name starts with its text (`Xem trace: <cause>`); the link carries `status` + `reason` or `node` + `reason` and the range as Vietnam days. `HealthPage` asks again every time it opens (`refetchOnMountOrArgChange`) and has a Refresh button; the strip is `aria-hidden` and each part has its text summary below it ("Express, 24 giờ qua: 287 ổn, 1 một phần, 0 lỗi, 0 không có dữ liệu"), every box has the time and its word as a `title`, the `agentLocal` strip is shown too, and the heal line (the API's `healed`) shows when the tunnel was last healed.
- **Prompts and Skills & tools (T86).** One shared `ConfigPage` (the two pages are thin wrappers) lists the keys and opens `ConfigEditor` for the chosen one, side by side from `md` up and one at a time below it (a Back button); the keys of a skill and a tool list sit in two regions and `?kind=tool` picks the tool list. `enabled` is a switch in the list: turning it saves a version at once (a partial body `{enabled}` that the agent lays over the version in use), with no dialog. `ConfigEditor` shows what cannot be edited (a skill's mode and tools, a tool's description, parameters, sideEffect and the skills that use it) above the form; `SkillForm` has the editable fields only (lists are one item a line); a prompt over 20,000 characters, a timeout outside 100 to 60,000 ms and `maxSteps` outside 1 to 8 are stopped before the call, everything else is the agent's `CONFIG_INVALID`. Save opens `SaveConfigDialog` (the note, the eval warning tied by `aria-describedby`) for a change of text; a draft that changes only `enabled` saves at once. `VersionList` (a list, newest first, version 0 `v0, từ code` last) has View, Roll back (`aria-label` "Roll back v2") and, on version 0, "Đặt lại theo code / Reset to code"; `VersionCompare` is line by line with a sign and a hidden word for a screen reader on each changed line. The line "có hiệu lực trong vòng 60 giây" is always on the page. The template fields say which placeholders are filled in (`{period}`, `{facts}`, `{filter}` in an answer, `{facts}` required; `{range}` in a sources line). If the list does not load, a phone that opened `?key=` (no list on screen) shows the error with Retry, not a skeleton. The "See traces" link of a failed group whose `reason` is null filters by status only (a failed trace always carries a reason; only a hand-made row has none), so its list can be longer than the group's count.

- **Routes** (§5.2): five more entries in `adminRoutes` of `client/src/features/admin/routes.tsx`, each `lazy: async () => ({ Component: (await import('./TracesPage')).default })` like the two today, inside `<AdminRoute>` (403 screen for a non-admin; the API answers 403 as well). A page's code loads only when opened.
- **Menu:** `navItems.tsx` gets five `adminOnly` entries after the two admin ones: Trace · Lỗi · Tình trạng · Prompt · Kỹ năng & công cụ in vi, Traces · Errors · Health · Prompts · Skills & tools in en (`nav.adminTraces`, `nav.adminErrors`, `nav.adminHealth`, `nav.adminPrompts`, `nav.adminSkills` in `common`; Lucide icons from `components/icons.ts`, the builder's choice). Below `md` they appear in the `Thêm` / `More` sheet with the other pages.
- **Files** in `features/admin/`: `TracesPage`, `TraceFilters`, `TraceList`, `TraceDetail` (with `TraceHeader`, `TraceTimeline`, `ConfigUsed`, `SpanCard`, `JsonBox`, `RoutingView`), `MessagePanel` (`ChatTab`, `RequestTab`, `ActionsTab`, `SessionTab`), `ErrorsPage`, `HealthPage` (`HealthStrip`), `PromptsPage`, `SkillsPage`, shared `ConfigEditor`, `VersionList`, `VersionCompare`, `SaveConfigDialog`. Requests go in `adminApi.ts` (§5.12.6).
- **Shared with the other admin pages:** `tableSx.ts` (tables become cards when their wrapper is under 600 px, §5.4), `ConfirmDialog`, `AppSnackbar`, the Retry banner on a failed load (§5.7), light and dark themes, vi and en.
- **URL state:** like the Transactions filters, the traces filters and the open trace are in the query string (`/admin/traces?from=&to=&channel=&email=&kind=&route=&skill=&status=&reason=&node=&q=&page=`, the open trace as `id`; names mirror the API), so "Xem trace / See traces" on `/admin/errors` is a plain link, and a page can be shared with another admin.

### 5.12.2 `/admin/traces`

**List.** Heading level 1 "Traces". A filter bar (a `search` landmark): time range (from, to), channel, user email, kind, route, skill, status (ok or an error code), reason, degraded node and a text box for the question; applied on submit, as the Users page does. Newest first, 20 a page, with MUI Pagination. A row: the question (or "Ảnh hoá đơn" / "Receipt photo" for a photo), user, channel, skill, a status chip (text, not colour alone: `ok`, `partial` when the status is `ok` but `degradedCount` is above 0, or the error code), total ms (red and bold over 10 s, and the text "chậm / slow" for screen readers) and tokens. Above the list one line: "Traces use 63 / 150 MB, oldest 14/10/2026" (`storage` of the API: `{usedMb, maxMb, oldestAt}`; vi wording the builder's). A click or Enter on a row opens its detail beside the list from `md` up; below `md` the detail replaces the list with a Back link.

**Detail** (`GET /admin/traces/:id`), top to bottom:
- **Header:** time, user, channel, language, kind, route, skill, model, latency, tokens (*built, T109*: with the row's `costUsd` after them, "120 + 18 · $0.00002"; a trace without the field shows tokens only), status and reason. *Built (T88–T90, §2.14): also `lang` (the reply language used, next to the request's `language`), `provider` (`local` or `anthropic`) and `assistantModel` (the user's choice at that time), so "which model answered, and was it a fallback" is on the page; a fallback is a degraded entry `ModelFailed: … → haiku` in the span cards and on `/admin/errors`.* A stub trace (Express got no answer from the agent, or the agent refused the call before handling it) shows its error code and reason here and has no spans.
- **Timeline bar:** one block per span in run order, its width its ms (a tiny span keeps a minimum width), the node name and ms under it. Colours are the builder's; a failed span is also marked with an icon and text. Each block is a button named "`<node>`, `<ms>` ms, `<status>`" that opens and scrolls to that span's card.
- **Config used:** each `configVersions` entry (`prompt:generate_answer.vi` → "v3"; *built, T88, §2.14.1: `prompt:generate_answer`, with no language*; `skill:so_du_vi` → "v0, từ code / from code") as a link to that version on `/admin/prompts?key=…&version=…` or `/admin/skills?…` (§5.12.5).
- **Spans:** one collapsible card per node (MUI Accordion: its header is a button with `aria-expanded`) showing the node, ms and status (*built, T109*: and, for a span that asked the model, a quiet "1.234 + 56 token · 0,00015 US$" / "1,234 + 56 tok · $0.00015" beside the ms, numbers in the user's locale, dollars with up to 5 decimals and "< $0.00001" below that; the header wraps at 360/390 px; a span with a call that was billed but failed shows nothing, as the trace does not know its tokens), with the tabs **Input · Output · Prompt · Retrieval · Tools**. A tab exists only when the span has that part. JSON is pretty-printed in `JsonBox`, every box has **Copy** (`navigator.clipboard`; snackbar "Đã sao chép / Copied"); a field the agent cut at 20 KB shows "đã cắt / truncated". `Prompt` shows the system and user messages as sent, the schema name, the raw answer, tokens and ms; `Tools` the tool calls (name, arguments, ok or error, ms, result summary).
- **Routing view:** the Retrieval tab of `find_skills` (also summed up in Actions): a table of every scored skill (§2.13.2: code and label, cosine and its rank, matched words and whether decisive, word rank, fused score and final rank, selected ✓ or the reason) with the chosen skill highlighted (a ✓ and bold, not colour alone), then the decision: retrieval and its reason, what followed, `embedMs`, `rankMs`. For `recall_memory` it lists each matched memory with its cosine; for a model-choice node (`decide`, `decide_agent`, `decide_propose`, `llm_choose`) the options offered with their cosine, what it picked and the arguments it filled.

**Message panel** (right of the detail; a tab list **Chat · Request · Actions · Session**):
- **Chat:** the turn as the user saw it: their question, then the reply bubble with facts, sources line, follow-up chips and card (ask-back options, confirm card), reusing the drawer's bubble components (§5.10.1) read-only, marked "Lượt này / This turn".
- **Request:** `request` and `response`, pretty-printed, each with Copy; for a stub trace, Response shows the error code and reason.
- **Actions:** the model's decision (skill or tool, with arguments, or "chosen by rules"), every tool call (name, arguments, ok or error, ms, result summary), the action results handed to `generate_answer`, and the confirm card if any (kind, `proposed` → `confirmed` | `cancelled` | `expired`, its result) with a link to the confirm turn's trace.
- **Session:** `GET /admin/traces/:id/session`: that user's other turns in the same channel and thread, oldest first, this one highlighted (`aria-current="true"`); a click sets `id` in the URL. Only that user's turns appear.

Loading shows a skeleton per area; a failed load shows the Retry banner; an unknown `id` shows "Không tìm thấy trace / Trace not found". Responsive layout of the two panes, the JSON viewer and the colours are the builder's.

### 5.12.3 `/admin/errors`

Heading "Errors". A time range (default last 24 h). Three cards on top: errors in range, error rate (failed ÷ all traces), most frequent group. Two tables: **failed requests** grouped by `status` + `reason`, and **degraded spans** (the request answered but a part failed, such as the model timing out) grouped by `node` + `reason`: count, first and last seen, channels, and a link "Xem trace / See traces" to `/admin/traces` with that group's filter in the URL (a failed group sends `status` and `reason`, a degraded group `node` and `reason`, with the range; the traces list filters by `reason` and degraded `node` too, §2.13.3). Tables turn into cards under 600 px like the other admin tables. An empty range says there are no errors (not an error state).

### 5.12.4 `/admin/health`

Heading "Health". `GET /admin/health` runs a live check each time the page opens (the query refetches on mount); there is no polling in §2.13, and a Refresh button is the builder's.
- **Now:** four parts, Express, MongoDB, the agent (through its public URL) and the embedder, each a chip with text and its "last good check" time: green `ok`, red `down` (its check answered with an error, was refused or timed out), amber `unknown` (it could not be checked because a part it depends on is down, the embedder when the agent is down, or the agent when `AGENT_URL` is unset). "Ổn / OK", "Lỗi / Down", "Không rõ / Unknown" are the builder's wording; the amber "some checks failed" exists only in the History strip. Under the agent chip, a small line "trên máy chủ riêng / on the agent host: ok|down" from `agentLocal` (the newest `agentHealthChecks` row; Express cannot see the GPU host live), so the admin sees whether the tunnel or the agent itself is down.
- **History:** a 24-hour strip per part, one box per 5 minutes (green, amber = some checks failed, red = all failed, grey = no data), and uptime % for 24 h and 7 days.
- **Banner** (MUI `Alert`, `role="alert"`) at the top when the agent has been unreachable for 5 minutes or more, or no check has arrived for 5 minutes: "Không có dữ liệu từ máy GPU từ 09:12 / No data from the GPU host since 09:12" (and an agent-unreachable text, the builder's).
- This page answers §5.10.9 item 6 (the admin page showing the agent's `/health`): §2.13.3 decides it.
- *Built (T89, §2.14.2; changed by T91):* **Haiku 5.5** is a line under "Now", with a chip ("Bật" / "On" for `ok`, "Chưa cấu hình" / "Not set up" for `not_configured`: the builder's words, never colour alone) and one line of text: this month's spend in dollars and the token counts ("Tháng 12: $0,42 · 31.000 vào / 8.000 ra"; the date format and the number format follow the app language), from `haiku` of `GET /admin/health`. There is no limit and no `off` state; with no key the line adds a hint to set a spend limit in the Anthropic Console. It has no history strip (it is not one of the parts `monitor` checks) and a Haiku that is not set up is **not** an error and not a banner.

### 5.12.5 `/admin/prompts` and `/admin/skills`

One editor, two pages. `PromptsPage` lists the prompt files (per node and language: `decide.vi`, `generate_answer.en`, `read_receipt`, …; *built, T88, §2.14.1: per node only, `decide`, `generate_answer`, `detect_language`, `tro_chuyen`, …, one English text each; the old `.vi` and `.en` keys are retired and no longer listed*); `SkillsPage` ("Skills & tools") has a Skills list and a Tools list. Pick a key to open `ConfigEditor`; `?key=` and `?version=` in the URL select one (the links of "Config used").
- **Prompts:** the full text in a monospace multi-line field (label "Nội dung / Text"). **Skills:** a form for `enabled`, `description`, `examples`, `triggers`, `pairs`, `followups`, the vi and en templates and `maxSteps`; `code`, `mode` and the tool list are shown read-only. **Tools:** `enabled` and `timeoutMs`; the handler, its parameters, `sideEffect` and the skills that use the tool are read-only. Fields that §2.13.4 does not make editable are never inputs.
- **Versions** (`VersionList`, newest first, version 0 "từ code / from code" last): version number, note, author, date, and an "Đang dùng / In use" chip on the version that `activeVersion` names (version 0 when no saved version is active). Per version: **View**, **Roll back** (makes that one active, **one click** with no confirm, then a snackbar saying which version is live; the change reaches the agent within 60 s, a line on the page says so) and, for version 0, **Đặt lại theo code / Reset to code** (also one click, no confirm: history keeps every version, so either is undone the same way). Roll back and reset send `POST /admin/config/:kind/:key/activate`. Nothing is ever deleted.
- **Compare:** pick any two versions and see them side by side (`VersionCompare`; how the diff is drawn is the builder's).
- **Save** opens `SaveConfigDialog` with an optional note (200 characters) and the warning "Prompt và kỹ năng thường được kiểm tra bằng bộ eval trước khi đổi (docs/07 §7.9.6); lưu ở đây bỏ qua bước đó. / Prompts and skills are normally checked with the skill eval before a change; saving here skips it." (tied to the dialog with `aria-describedby`). Save sends `POST /admin/config/:kind/:key`; while it runs the button shows its loading state. **422 `CONFIG_INVALID`:** the reason is shown in a `role="alert"` Alert in the dialog, the draft stays and nothing is saved. **503 `AGENT_UNAVAILABLE`:** the translated error, nothing changes. On success the dialog closes, the new version is active and a snackbar says so.
- Turning a skill or tool `enabled` on or off in the list saves a version at once: it asks for no note and shows no eval warning (editing text does).

### 5.12.6 API types and RTK Query endpoints

All in `features/admin/adminApi.ts` (`api.injectEndpoints`); hook names are the builder's. Paths, queries and errors are in docs/04 §4.4 "Admin monitoring". All are admin-only (403 shows the 403 screen).

| Endpoint | RTK Query | Types | Tags |
|---|---|---|---|
| `GET /admin/traces` | query `getTraces`, Arg the filters + `page` | → `{ items: TraceRow[]; total; page; storage: { usedMb; maxMb; oldestAt } }` (a `TraceRow` carries `degradedCount`, for the `partial` chip) | Provides `Trace` (`LIST`) |
| `GET /admin/traces/:id` | query `getTrace` | → `Trace`: `{ id; turnId: string \| null; requestId: string \| null; kind: 'turn' \| 'receipt' \| 'categorize'; trigger; userId; userEmail; channel; threadKey; language; route: 'rules' \| 'model' \| null; skillCode: string \| null; retrieval: 'direct' \| 'choose' \| 'none' \| null; model; promptTokens; completionTokens; costUsd?; ms; status: string; reason; degraded: { node; reason }[]; configVersions: Record<string, number>; request; response; actionId; bytes; createdAt; spans: Span[] }`, `Span = { node; startMs; ms; status; error?; input; output; prompt?; tokens?: { prompt; completion }; costUsd?; retrieval?; toolCalls?: { tool; args; ok; ms; resultSummary; ids?; error? }[] }` | Provides `Trace` (id) |
| `GET /admin/traces/:id/session` | query `getTraceSession` | → `{ items: { id; createdAt; question; status; ms }[] }` | Provides `Trace` (`SESSION`, id) |
| `GET /admin/errors` | query `getErrors`, Arg `{ from?; to? }` | → `{ summary; failed: ErrorGroup[]; degraded: ErrorGroup[] }` | Provides `AdminError` |
| `GET /admin/health` | query `getHealth` (`refetchOnMountOrArgChange`, so opening the page runs the live check) | → `{ now; history; uptime; banner }` (*also `haiku: { state: 'ok' \| 'not_configured'; month: string; usd: number; inputTokens: number; outputTokens: number }`, T89 and T91*) | Provides `AdminHealth` |
| `GET /admin/config/:kind` | query `getConfigList`, Arg `kind` | → `{ items: ConfigItem[] }` | Provides `AgentConfig` |
| `GET /admin/config/:kind/:key/versions` | query `getConfigVersions` | → `{ activeVersion: number; items: ConfigVersion[] }` (`version: number`, version 0 from code; `activeVersion` is 0 when no saved version is active) | Provides `ConfigVersion` (`kind:key`) |
| `POST /admin/config/:kind/:key` | mutation `saveConfig`, Arg `{ kind; key; body; note? }` | → the new `ConfigVersion`. 422 `CONFIG_INVALID`, 503 `AGENT_UNAVAILABLE` | Invalidates `ConfigVersion` (`kind:key`) and `AgentConfig`, **on success only** |
| `POST /admin/config/:kind/:key/activate` | mutation `activateConfig`, Arg `{ kind; key; version }` | → `{ activeVersion: number }` | Invalidates the same, on success only |

- New tags in `app/api.ts`: `Trace`, `AdminError`, `AdminHealth`, `AgentConfig`, `ConfigVersion`. Traces never change after they are written, so only the config mutations invalidate anything.
- `errors.ts` maps `CONFIG_INVALID` (and the existing `AGENT_UNAVAILABLE`) like the other codes. The server's `reason` for `CONFIG_INVALID` is shown as the server sent it.
- The pages show the error banner with **Retry** when their main data fails to load (§5.7).

### 5.12.7 Translations

A new `monitoring` namespace (`import.meta.glob` picks it up; the builder may split it) holds the five pages' text: titles, filter labels, column names, the tab names (Input, Output, Prompt, Retrieval, Tools; Chat, Request, Actions, Session), status and health state words, the storage line, "Lượt này / This turn", "Xem trace / See traces", "Ảnh hoá đơn / Receipt photo", the banner texts, the version-list texts, **Roll back**, "Đặt lại theo code / Reset to code", the save dialog and its warning. `common` gets the five `nav.admin*` labels; `errors` gets `CONFIG_INVALID`. Texts that §2.13 gives in both languages are used as written; the rest are the builder's, in vi and en.

**Settings line (§2.13.6).** `settings:assistant.privacy`, the line under the "Trợ lý" switch, is the Claude line of §5.10.4 since T91 (before it, it said that questions were answered on our own server and never sent to a third party, and T89 added a sentence about Auto and Haiku). It stays tied to the switch with `aria-describedby`.

### 5.12.8 Accessibility

- **Headings and landmarks:** each page has one level-1 heading; the filter bar is a `search` landmark; tables are regions named by a caption, as on `/admin/users`.
- **Status is never colour alone:** every chip, health box, slow total, failed span and highlighted skill has a text, icon or ✓ as well.
- **Span cards and tabs:** an Accordion header is a button with `aria-expanded`; tabs are `role="tablist"` with arrow keys, and a tab that has nothing is absent, not disabled. The Message panel's tabs the same.
- **Timeline:** its blocks are buttons with names ("generate_answer, 1.240 ms, ok"); the bar adds nothing a screen reader cannot get from the span cards.
- **JSON boxes:** a focusable region named by its content ("Input của generate_answer"); **Copy** has a full label ("Sao chép Input của generate_answer / Copy the input of generate_answer") and announces "Đã sao chép / Copied" once (`role="status"`).
- **Health strip:** each part has a text summary ("Express, 24 giờ qua: 287 ổn, 1 một phần, 0 lỗi, 0 không có dữ liệu"); the boxes are decorative for screen readers or come with the same data as a visually hidden table, and each box shows its time on hover and on focus if it is focusable. The banner is `role="alert"`.
- **Dialogs and editors:** the save dialog is labelled by its title, its warning tied with `aria-describedby`, focus returns to the **Save** button on close; the `CONFIG_INVALID` reason is announced (`role="alert"`) and focus goes back to the field with the problem when the reason names one. Fields have visible labels.
- **Keys:** Enter on a list row opens it; Esc closes a dialog. No spinner animation under `prefers-reduced-motion`.

### 5.12.9 Open questions

1. ~~Which filter does "See traces" use for a degraded group?~~ **Answered (§2.13.3): the list filters by `reason` and by degraded `node`.**
2. ~~Does `enabled` on a skill or tool save at once, and does it show the eval warning?~~ **Answered (§2.13.4): it saves a version at once, with no note and no warning; editing text asks and warns.**
3. ~~Does Reset to code ask for confirmation?~~ **Answered (§2.13.4): no, roll back and reset are one click.**
4. ~~Does the health page refresh by itself, or only on open and on a button?~~ **Answered (T85): only when it opens and on its Refresh button; there is no polling.**
5. ~~Where does the page get the version-0 text of a prompt?~~ **Answered (§2.13.4): from `agentConfigVersions`, where the agent writes it on start (docs/04 §4.4).**
