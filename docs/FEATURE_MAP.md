# Feature map

Where each user-facing feature of the app lives in the code, how a user reaches it, and the exact selectors and bot commands to drive it. Read it before reproducing a bug, writing or running end-to-end tests, or probing the UI; update it in the same PR when a route, accessible name, shortcut or bot command changes. How to read, generate and update it: skill `feature-map`.

Written from `main` at `718e838` and audited against `staging` at `67a064c` (after the run of 2026-11-27) by reading the code and i18n files. It has not been checked in a running app, so entries say `unverified`. The web sections were rewritten for the Finance Copilot redesign (PR #196: the rail and bottom tabs, Hôm nay, Tháng, Cài đặt with anchored sections, the Copilot dock, `/logged-out`) from that branch's code and `client/src/i18n/{vi,en}`, also unverified in a running app.

**Selector convention:** there is no `data-testid` in this repo. Reach elements by **role + accessible name** (names in vi / en with the i18n key), then `[name=…]` for inputs, then the route. MUI adds ` *` to required field labels, so match those with a regex or `[name=…]`. Layout switches at MUI breakpoints: the left rail is shown from `md` up; below it a slim top bar (brand and account avatar) and four bottom tabs, with Cài đặt and the admin pages in the account sheet; set the viewport before selecting. Staging has no bots: their webhook points at production.

## Quick reference

| ID | Route or command | Main selector | Entry file |
|---|---|---|---|
| app-shell | all logged-in routes (layout of `/`, `/transactions`, `/month`, `/wallets`, `/settings`, `/admin/*`) | `main#main`; `nav[aria-label="Điều hướng chính"]` (desktop rail or phone bottom tabs) | `client/src/components/AppLayout.tsx` |
| account-menu | any logged-in page (rail foot on desktop, top-bar avatar on a phone) | button `<name> <email>, tài khoản` (rail) or `<initials>, tài khoản` / `<initials>, account` (phone); dialog `Tài khoản` / `Account`; button `Đăng xuất` / `Log out` | `client/src/components/UserMenu.tsx` |
| redirects | `/bot` → `/`, `/budgets` → `/month`, `/categories` → `/settings#categories` | the target page's heading | `client/src/features/bot/routes.tsx`, `client/src/features/budgets/routes.tsx`, `client/src/features/categories/routes.tsx` |
| login-page | `/login` | heading level 1 `Đăng nhập` / `Log in`; button `Đăng nhập` / `Log in`; link `Quên mật khẩu?` / `Forgot password?` | `client/src/features/auth/LoginPage.tsx` |
| register-page | `/register` | heading level 1 `Tạo tài khoản` / `Create an account`; button `Đăng ký` / `Register` | `client/src/features/auth/RegisterPage.tsx` |
| verify-email-page | `/verify-email` (reached from `/register` when a code was emailed) | heading level 1 `Kiểm tra email của bạn` / `Check your email`; textbox `Mã xác nhận` / `Confirmation code`; button `Xác nhận` / `Confirm` | `client/src/features/auth/VerifyEmailPage.tsx` |
| forgot-password-page | `/forgot-password` (link on `/login`) | heading level 1 `Quên mật khẩu` / `Forgot password`, then `Nhập mã và mật khẩu mới` / `Enter the code and a new password`; button `Gửi mã` / `Send code` | `client/src/features/auth/ForgotPasswordPage.tsx` |
| logged-out-page | `/logged-out` (where Đăng xuất lands) | heading level 1 `Bạn đã đăng xuất.` / `You are logged out.`; links `Đăng nhập lại` / `Log in again`, `Dùng tài khoản khác` / `Use another account` | `client/src/features/auth/LoggedOutPage.tsx` |
| link-page | `/link` (token is passed as `?t=…`) | heading level 1 (focused); button `Xác nhận` / `Confirm` | `client/src/features/link/LinkPage.tsx` |
| not-found-page | `*` (any unknown path) | heading level 1 `Không tìm thấy trang` / `Page not found`; link `Về trang chủ` / `Go to the home page` | `client/src/features/notFound/NotFoundPage.tsx` |
| today-page | `/` (nav link `Hôm nay` / `Today`, or `Hôm nay, {n} bản nháp chờ`) | heading level 1 `Hôm nay` / `Today` (visually hidden); region `Còn được tiêu` / `Left to spend` (or `Đã vượt hạn mức`, `Đã chi tháng này`); region `/^Hôm nay/` (today's list) | `client/src/features/dashboard/DashboardPage.tsx` |
| today-page (side column, ≥ md) | `/` | region named by the month (`Tháng 11`) with link `Xem cả tháng` / `See the month`; region `Trong ví` / `In your wallets` with link `Ví` / `Wallets` | `client/src/features/dashboard/DashboardPage.tsx` |
| today-page (Copilot note) | `/` | role `status` `Copilot nhắn lúc {time} {day}`; button `Đã xem tin nhắn` / `Seen, dismiss the message` | `client/src/features/dashboard/NoticeBanner.tsx` |
| composer | `/` | textbox `Ghi một khoản` / `Record an entry`; list `Xem trước` / `Preview`; chip `Đây là câu hỏi · Hỏi Copilot ›`; button `Mở form đầy đủ` / `Open full form` | `client/src/components/QuickAdd.tsx` |
| receipt-photo | `/` (composer camera) | button `Ảnh hoá đơn` / `Receipt photo`; hidden `input[type=file]` `Chọn ảnh hoá đơn`; status `Đọc ảnh hoá đơn` | `client/src/components/QuickAdd.tsx`, `client/src/features/bot/ReceiptUpload.ts` |
| today-drafts | `/` | region `Chờ bạn xác nhận {n}` / `Waiting for you {n}`; per draft a form named by its title with buttons `OK`, `Sửa` / `Edit`, `Bỏ` / `Discard` | `client/src/features/bot/DraftList.tsx`, `DraftCard.tsx` |
| transactions-page | `/transactions` (nav link `Giao dịch` / `Transactions`) | heading level 1 `Giao dịch` / `Transactions`; button `Thêm giao dịch` / `Add transaction`; month picker; `dl` `Tổng của danh sách` / `Totals of the list` | `client/src/features/transactions/TransactionsPage.tsx` |
| transactions-filters | `/transactions?q=&from=&to=&type=&walletId=&categoryId=&source=&status=&page=` | role `search` `Bộ lọc giao dịch` / `Transaction filters`; chips `Chi và thu`, `Ví`, `Danh mục`, `Nguồn`, `Khoảng ngày`, `Nháp ({n})` | `client/src/features/transactions/TransactionFilters.tsx` |
| transactions-list | `/transactions` | role `region` `Danh sách giao dịch` / `Transaction list`, one region per day; rows are buttons | `client/src/features/transactions/TransactionList.tsx` |
| transaction-dialog | `/transactions` (`Thêm` or a row) and the composer (`Mở form đầy đủ`, a preview part) | role `dialog` `Thêm giao dịch` / `Add transaction`, `Sửa giao dịch` / `Edit transaction`, `Sửa dòng thêm nhanh` / `Edit quick-add line` | `client/src/features/transactions/TransactionDialog.tsx` |
| transaction-delete-undo | `/transactions` (edit dialog) | button `Xoá` / `Delete` in the edit dialog; snackbar button `Hoàn tác` / `Undo` | `client/src/features/transactions/TransactionsPage.tsx` |
| month-page | `/month` (nav link `Tháng` / `Month`; old `/budgets`) | heading level 1 `Tháng {m}, {y}` / `{Month} {y}`; buttons `Chép hạn mức tháng {m}`, `Thêm hạn mức` / `Add limit`; `figure` with a hidden figcaption; table `Hạn mức theo danh mục` / `Limits by category` | `client/src/features/month/MonthPage.tsx`, `MonthChart.tsx`, `BudgetTable.tsx` |
| budget-dialog | `/month` (`Thêm hạn mức`) | dialog `Thêm hạn mức` / `Add limit`; textbox `Hạn mức (₫)` / `Limit (₫)` | `client/src/features/budgets/BudgetDialog.tsx` |
| wallets-page | `/wallets` (nav link `Ví` / `Wallets`) | heading level 1 `Ví` / `Wallets`; button `Thêm ví` / `Add wallet`; list `Ví` / `Wallets` of row buttons | `client/src/features/wallets/WalletsPage.tsx` |
| wallet-dialog | `/wallets` (`Thêm ví` or a row) | dialog `Thêm ví` / `Add wallet` or `Sửa ví` / `Edit wallet`; textbox `Tên ví` / `Wallet name`; edit: `Lưu trữ ví {name}`, `Xoá ví {name}` | `client/src/features/wallets/WalletDialog.tsx` |
| copilot-dock | every signed-in page (bottom-right corner; key `/`) | button `Hỏi Copilot` / `Ask Copilot`; dialog `Finance Copilot`; textbox `Câu hỏi của bạn` / `Your question`; buttons `Thu nhỏ` / `Minimize`, `Đóng` / `Close` | `client/src/features/assistant/AssistantDrawer.tsx` |
| settings-page | `/settings` (rail link or account menu `Cài đặt` / `Settings`) | heading level 1 `Cài đặt` / `Settings`; nav `Mục cài đặt` / `Settings sections` with anchors `#profile #chats #categories #reminders #copilot #appearance #security` | `client/src/features/settings/SettingsPage.tsx` |
| settings-profile | `/settings#profile` | region and form `Hồ sơ` / `Profile`; textbox `Họ tên` / `Name` | `client/src/features/settings/ProfileForm.tsx` |
| settings-chats | `/settings#chats` (old `/bot` link card) | region `Kết nối chat` / `Linked chats`; button `Liên kết {app}` / `Link {app}`; `Huỷ liên kết {name}` / `Unlink {name}` | `client/src/features/bot/LinkCard.tsx` |
| settings-claim-notice | `/settings#chats` | group "Không phải bạn?"; buttons `Đóng thông báo về {name}`, `Huỷ liên kết {name}` | `client/src/features/bot/LinkedAccounts.tsx` |
| settings-categories | `/settings#categories` (old `/categories`) | region `Danh mục` / `Categories`; group `Loại danh mục` / `Category type`; button `Thêm danh mục chi` / `Add expense category` | `client/src/features/settings/CategoriesSection.tsx` |
| category-dialog | `/settings#categories` (dialog) | dialog `Thêm danh mục chi` / `Add expense category` or `Sửa danh mục` / `Edit category`; textbox `Tên danh mục` / `Category name` | `client/src/features/categories/CategoryDialog.tsx` |
| settings-reminder | `/settings#reminders` | region `Nhắc nhở` / `Reminders`; radiogroup `Nhắc nhở` / `Reminders` | `client/src/features/settings/ReminderForm.tsx` |
| settings-copilot | `/settings#copilot` | region `Copilot`; switch `Copilot` | `client/src/features/settings/AssistantForm.tsx` |
| settings-appearance | `/settings#appearance` | region `Giao diện` / `Appearance`; groups `Ngôn ngữ` / `Language`, `Màu nền` / `Colours` | `client/src/features/settings/PreferencesForm.tsx` |
| settings-password | `/settings#security` | form `Đổi mật khẩu` / `Change password`; `getByLabelText(/Mật khẩu hiện tại/)` | `client/src/features/settings/PasswordForm.tsx` |
| settings-sessions | `/settings#security` | region `Thiết bị đang đăng nhập` / `Logged-in devices`; button `Đăng xuất thiết bị này` / `Log out this device` | `client/src/features/settings/SessionsList.tsx` |
| admin-users | `/admin/users` | heading level 1 `Quản trị người dùng` / `Manage users` (admin:users.title); switch `Mô hình AI của trợ lý` / `Assistant AI model` (admin:users.assistant.label) | `client/src/features/admin/AdminUsersPage.tsx` |
| admin-categories | `/admin/categories` | heading level 1 `Danh mục mặc định` / `Default categories` (admin:categories.title) | `client/src/features/admin/AdminCategoriesPage.tsx` |
| admin-template-dialog | `/admin/categories` (dialog) | dialog `Sửa danh mục mặc định` / `Edit default category` | `client/src/features/admin/TemplateDialog.tsx` |
| admin-traces | `/admin/traces` (nav link `Trace` / `Traces`; admins only) | heading level 1 `Trace` / `Traces`; role `search` `Bộ lọc trace` / `Trace filters`; table region `Số trace tìm thấy: N` / `Traces found: N`; open trace region `Chi tiết trace` / `Trace detail`; tablist per span `Nội dung của bước <node>` / `Contents of the <node> step` (`Input`, `Output`, `Prompt`, `Retrieval`, `Tools`); message panel region `Câu hỏi và câu trả lời` / `Question and answer` with tablist `Lượt hỏi đáp` / `The exchange` (`Chat`, `Request`, `Actions`, `Session`) | `client/src/features/admin/TracesPage.tsx` |
| admin-errors *(built, T85)* | `/admin/errors` (nav link `Lỗi` / `Errors`) | heading level 1 `Lỗi` / `Errors`; regions `Yêu cầu thất bại: N nhóm` / `Failed requests: N groups`; per group link `Xem trace: <cause>` / `See traces: <cause>` | `client/src/features/admin/ErrorsPage.tsx` |
| admin-health *(built, T85)* | `/admin/health` (nav link `Tình trạng` / `Health`) | heading level 1 `Tình trạng` / `Health`; regions `Bây giờ` / `Now` and `Lịch sử 24 giờ` / `Last 24 hours`; banner `role="alert"` `Không có dữ liệu từ máy chủ trợ lý từ …` / `No data from the agent host since …` | `client/src/features/admin/HealthPage.tsx` |
| admin-prompts *(built, T86)* | `/admin/prompts` (nav link `Prompt` / `Prompts`) | heading level 1 `Prompt` / `Prompts`; list `Các phiên bản` / `Versions`; buttons `Lưu` / `Save`, `Roll back v<N>`, `Đặt lại theo code` / `Reset to code` | `client/src/features/admin/PromptsPage.tsx` |
| admin-skills *(built, T86)* | `/admin/skills` (nav link `Kỹ năng` / `Skills`) | heading level 1 `Kỹ năng & công cụ` / `Skills & tools`; regions `Kỹ năng` / `Skills` and `Công cụ` / `Tools`; switch `Bật <key>` / `On <key>`; same version controls and save dialog as `admin-prompts` | `client/src/features/admin/SkillsPage.tsx` |
| admin-monitoring-api *(built: `GET /api/admin/traces`, `/traces/:id`, `/traces/:id/session`, T83 and T84; `/errors`, `/health` and the public `GET /api/health/agent`, T85; the four `config` routes, T86)* | `GET /api/admin/traces`, `/traces/:id`, `/traces/:id/session`, `/errors`, `/health`, `/config/:kind`, `/config/:kind/:key/versions`; `POST /api/admin/config/:kind/:key` and `…/activate`; public `GET /api/health/agent` | 403 `FORBIDDEN` for a non-admin on every `/api/admin/*` row; 422 `CONFIG_INVALID`; 503 `AGENT_UNAVAILABLE` on a save with the agent down | `server/src/routes/admin.js`, `server/src/services/admin.js` (`listTraces`, `getTrace`, `getTraceSession`, `getErrors`, `getHealth`, `listConfig`, `listConfigVersions`), `server/src/services/agent.js` (`writeStub`, `probeAgent`, `agentHealth`, `saveConfig`, `activateConfig`) |
| bot-telegram | Telegram bot, webhook `POST /api/webhooks/telegram`; commands `/start CODE`, `/link CODE`, then every command of `bot-reports` and `/hoi`, `/sua` | header `X-Telegram-Bot-Api-Secret-Token`; callback data `c:<id>` / `x:<id>` / `k:<id>:<categoryId>` / `q:<n>` / `ao:` / `an:` / `bc:` / `bs:` / `b:` / `ba:` / `bn` | `server/src/bot/telegram.js` |
| bot-zalo | Zalo bot, webhook `POST /api/webhooks/zalo`; same commands plus typed `ok` / `huy` / bare amount / category name / `chia N` / `hoàn tác` / `khôi phục` | header `X-Bot-Api-Secret-Token`; events `message.text.received`, `message.image.received` | `server/src/bot/zalo.js` |
| bot-whatsapp | WhatsApp bot, webhooks `GET` + `POST /api/webhooks/whatsapp`; same commands | `hub.verify_token`; header `X-Hub-Signature-256`; button ids `c:<id>` / `x:<id>` / `e:<id>` | `server/src/bot/whatsapp.js` |
| bot-capture | any text line with an amount, e.g. `phở 45k`, `+lương 15tr`; `ok` / `huy`; `/sua …`, `hoàn tác` / `undo`, `khôi phục`, `chia N`; a question (`? …`, `/hoi …`, `bao nhiêu…`) is never captured | draft reply `messages.draft` ("📝 ..."), `buttons.save/discard/edit` | `server/src/bot/core.js` (`handleMessage`, `createDrafts`), `server/src/bot/parser.js` |
| bot-reports | `/today`, `/month`, `/dubao`, `/hoi <question>`, `/lang vi\|en`, `/nhac toi\|tuan\|tat`, `/tongket`, `/tuan`, `/thang`, `/visao`, `/ngansach <danh mục> <số tiền>`, `/chep`, `/dunggoiy`, `/dinhky`, `/dongy`, `/thoi`, `/help` (and any unknown `/cmd`); Telegram buttons `bc:<YYYY-MM>`, `bs:<YYYY-MM>`, `b:<categoryId>:<limit>`, `ba:<YYYY-MM>:<categoryId>:<limit>`, `bn`, `ao:<actionId>`, `an:<actionId>` | reply keys `today`, `month`, `languageSet`, `notifyDaily`, `notifyWeekly`, `notifyOff`, `notifyUsage`, `digestQuiet`, `copyDone`, `suggestDone`, `recurringHeader`, `recurringItem`, `help` | `server/src/bot/core.js` (`runCommand`, `setNotify`, `askAgent`, `budgetOffer`, `recurringList`, `sendExplanation`, `budgetCommand`, `handleBudgetTip`, `sendCard`, `answerCard`, `handleActionTap`), `server/src/services/pendingActions.js` |
| daily-cron | `GET /api/cron/daily` (Vercel cron `0 13 * * *`), `POST /api/admin/cron/daily` (button `Chạy nhắc nhở hằng ngày` / `Run the daily reminders` on `/admin/users`); the evening digest, the Sunday weekly report, the day-1 monthly report and the recurring-bill drafts it sends | header `Authorization: Bearer <CRON_SECRET>` (cron), admin JWT (button) | `server/src/services/cron.js`, `server/src/routes/cron.js` |
| bot-linking | `/start CODE`, `/link CODE`, claim link `<APP_URL>/link?t=<token>`; API `/api/chat-links/*` | reply keys `linked`, `invalidCode`, `alreadyLinked`, `pleaseLink`, `tapToLink` | `server/src/services/chatLinks.js`, `server/src/routes/chatLinks.js` |
| bot-receipt-photos | photo sent in chat; web `POST /api/receipts` | reply keys `readingReceipt`, `receiptItems`, `receiptUnreadable`, `receiptUnavailable`, `receiptCapReached` | `server/src/services/receipts.js`, `server/src/services/receiptQwen.js`, `server/src/services/agent.js` (`readReceipt`), `server/src/bot/core.js` (`readReceipt`) |
| webhooks-api | `POST /api/webhooks/telegram`, `POST /api/webhooks/zalo`, `GET\|POST /api/webhooks/whatsapp` | secret header or HMAC, see section | `server/src/routes/webhooks.js` |

## App shell (router, layout, navigation)
- **ID:** `app-shell`
- **Source Entry Points:**
  - UI: `client/src/router.tsx`, `client/src/App.tsx`, `client/src/components/AppLayout.tsx`, `client/src/components/navItems.tsx`, `client/src/components/NavList.tsx`, `client/src/components/NavDrawer.tsx` (the desktop rail), `client/src/components/BottomNav.tsx` (the phone tabs), `client/src/components/UserMenu.tsx` (see `account-menu`), `client/src/components/BrandMark.tsx`, `client/src/components/AppSnackbar.tsx`, `client/src/components/ConfirmDialog.tsx`, `client/src/components/Splash.tsx`, `client/src/components/RouteError.tsx`, `client/src/components/EmptyState.tsx`, `client/src/features/assistant/AssistantDrawer.tsx` (mounted once here, see `copilot-dock`)
  - Route guards / state: `client/src/auth/ProtectedRoute.tsx`, `client/src/auth/AdminRoute.tsx`, `client/src/auth/AuthContext.tsx`, `client/src/auth/session.ts`, `client/src/auth/usersApi.ts`
  - API: `server/src/routes/auth.js` (`POST /api/auth/logout`, `POST /api/auth/refresh`, `GET /api/auth/me`); the draft count of `Hôm nay` reads `GET /api/transactions?status=draft` (`useDraftCount` in `navItems.tsx`)
  - Bot: none
- **Sub-features:**
  - `Route table`: `router.tsx` has public `/login`, `/register`, `/forgot-password`, `/verify-email`, `/logged-out` and `/link`. Under `ProtectedRoute` and `AppLayout` it has `/`, `/transactions`, `/month`, `/wallets`, `/settings`, and the three redirects `/bot`, `/budgets`, `/categories` (see `redirects`). Under `AdminRoute` it has `/admin/users`, `/admin/categories`, `/admin/traces`, `/admin/errors`, `/admin/health`, `/admin/prompts` and `/admin/skills`. `*` is the not-found page. `Splash` is the hydrate fallback and `RouteError` is the error element.
  - `ProtectedRoute`: a logged-out visitor is sent to `/login` with `state.from` = path + search + hash.
  - `AdminRoute`: a non-admin sees a 403 EmptyState with heading `Không có quyền truy cập` / `Access denied` and body `Trang này chỉ dành cho quản trị viên.` / `This page is for administrators only.` (common:forbidden.title, common:forbidden.body).
  - `Session restore`: `App.tsx` shows `Splash` while auth status is `loading`.
  - `Skip link`: link `Bỏ qua tới nội dung chính` / `Skip to main content` (common:skipToContent), `href="#main"`. It is only visible when focused.
  - `Desktop rail (≥ md)`: `NavDrawer`, an `aside` 236 px wide, always shown, with no top app bar. From top to bottom: the brand, the four places, for an admin the group `Quản trị` / `Admin` (common:nav.admin) with the seven admin links, then `Cài đặt` / `Settings` at the foot of the `nav` and the account block under it (see `account-menu`).
  - `Phone (< md)`: a slim top bar (`header`, role `banner`) with the brand and the account avatar, and the four places as tabs fixed at the bottom (icon above an always-visible label). There is no `More` tab: `Cài đặt` and the admin pages are in the account sheet.
  - `The four places` (path, common key, vi / en): `/` nav.today `Hôm nay` / `Today`; `/transactions` nav.transactions `Giao dịch` / `Transactions`; `/month` nav.month `Tháng` / `Month`; `/wallets` nav.wallets `Ví` / `Wallets`. `/settings` nav.settings `Cài đặt` / `Settings` is in the rail and the account menu. Admin links (rail group and phone account sheet): `/admin/users` nav.adminUsers `Người dùng` / `Users`; `/admin/categories` nav.adminCategories `Danh mục mặc định` / `Default categories`; `/admin/traces` nav.adminTraces `Trace` / `Traces`; `/admin/errors` nav.adminErrors `Lỗi` / `Errors`; `/admin/health` nav.adminHealth `Tình trạng` / `Health`; `/admin/prompts` nav.adminPrompts `Prompt` / `Prompts`; `/admin/skills` nav.adminSkills `Kỹ năng` / `Skills`.
  - `Draft count`: while drafts wait, the `Hôm nay` link shows a yellow count badge (decorative) and its accessible name becomes `Hôm nay, {n} bản nháp chờ` / `Today, {n} draft(s) waiting` (common:nav.todayDrafts, `_one` / `_other`), so the name starts with the visible text. The count refreshes on focus and every minute.
  - `Current page`: `NavLink` sets `aria-current="page"`; the label is also shown in ink, bolder, with the yellow highlighter behind it.
  - `Money colours`: money out is red and money in is green everywhere (`MoneyText flow`, `SignedMoney`); the sign is always shown too, so colour is never the only signal.
  - `Snackbar`: `AppSnackbar` is mounted in `AppLayout` and in the link page frame. It auto-hides after 6 s.
  - `ConfirmDialog` (shared, opened by feature pages): role `dialog` labelled by its title.
  - `Language, theme and log out`: in the account menu (see `account-menu`), not in a top bar.
- **User Navigation Path:**
  1. Open `/login`, sign in as userA → the app opens at `/` (or at `state.from`) with the shell visible.
  2. Desktop: click link `Giao dịch` / `Transactions` inside `nav[aria-label="Điều hướng chính"]` in the rail. The current page link has `aria-current="page"`.
  3. Phone: click link `Giao dịch` in the bottom `nav` of the same name. For Cài đặt or an admin page: click the avatar `<initials>, tài khoản` in the top bar → in the dialog `Tài khoản` / `Account`, click the link.
- **Shortcuts:** the skip link (Tab from the top). `/` opens Copilot on every signed-in page (see `copilot-dock`). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: any protected path. An unauthenticated visit redirects to `/login`.
  - Container: `main#main` (role `main`). On a phone the top bar is role `banner`; on a desktop there is no `banner`.
  - Skip link: role `link`, name `Bỏ qua tới nội dung chính` / `Skip to main content` (common:skipToContent).
  - Navigation (desktop rail and phone tabs): role `navigation`, name `Điều hướng chính` / `Main navigation` (common:nav.label). Links by the names above; current page `[aria-current="page"]`. Phone tab hrefs are exactly `/`, `/transactions`, `/month`, `/wallets`.
  - Admin group (desktop rail): role `group` named `Quản trị` / `Admin`, inside the main navigation.
  - Brand: text `Finance Copilot` (common:appName) beside the mark. It is not a heading or a link. Document titles end with ` · Finance Copilot`.
  - Splash and route loading: role `progressbar`, name `Đang tải…` / `Loading…` (common:loading).
  - Route error screen (`RouteError`): heading level 1 `Đã có lỗi xảy ra. Vui lòng thử lại.` / `Something went wrong. Please try again.` (errors:GENERIC) and button `Tải lại trang` / `Reload the page` (common:reload).
  - Snackbar: role `alert` (MUI Alert). Its close button is MUI's default name `Close`, not translated.
  - ConfirmDialog: role `dialog` named by its title; buttons `Huỷ` / `Cancel` (common:cancel, autofocused) and `Đồng ý` / `OK` (common:confirm, unless `confirmLabel` is passed).
- **Verification / Triage Notes:** the layout switches at the MUI `md` breakpoint: the rail exists only at or above it, the top bar and bottom tabs only below it, so set the viewport before selecting. The rail's admin group and the phone sheet's admin links need a user with `role === 'admin'`. Tests: `client/src/components/AppLayout.test.tsx` (TC-NAV-01 … 04). Read from code only (unverified in a running app).

## Account menu (language, theme, Cài đặt, admin, log out)
- **ID:** `account-menu`
- **Source Entry Points:**
  - UI: `client/src/components/UserMenu.tsx` (variant `rail` in `NavDrawer.tsx`, variant `avatar` in the phone top bar of `AppLayout.tsx`), `client/src/components/initials.ts`, `client/src/components/LanguageSwitch.tsx` (`useSetLanguage`), `client/src/components/ThemeToggle.tsx` (`useSetThemeMode`), `client/src/components/NavList.tsx`
  - API / state: `client/src/app/uiSlice.ts` (`applyLanguage`, `applyThemeMode`), `PATCH /api/users/me {language}` / `{theme}` (`client/src/auth/usersApi.ts`, `server/src/routes/users.js`), `POST /api/auth/logout` (`client/src/auth/AuthContext.tsx`)
  - Bot: none
- **Sub-features:**
  - `Trigger (desktop)`: the user block at the foot of the rail (avatar letters, name, e-mail), a button named by its own text plus a hidden `, tài khoản`: `<name> <email>, tài khoản` / `<name> <email>, account` (common:account.open with an empty `who`). It opens a popover above it.
  - `Trigger (phone)`: the avatar in the top bar, `aria-label` `<initials>, tài khoản` / `<initials>, account` (common:account.open), opening a bottom sheet.
  - `Content`: the name and e-mail (they wrap), a link `Cài đặt` / `Settings` (common:account.settings) to `/settings`, the row `Giao diện` / `Appearance` with three toggle buttons `Sáng` / `Light`, `Tối` / `Dark`, `Theo máy` / `System`, the row `Ngôn ngữ` / `Language` with `Tiếng Việt` and `English`, on a phone for an admin a `nav` `Quản trị` / `Admin` with the seven admin links, then the button `Đăng xuất` / `Log out` (red) and the note `Đăng xuất xoá mọi thứ app lưu trên máy này. Đăng xuất các máy khác ở Cài đặt › Bảo mật.` (common:account.logoutNote).
  - `Theme and language`: apply on this device at once; when logged in they also call `PATCH /users/me`. A failed save shows the warning snackbar `common:preferenceNotSaved`, and the choice still applies until reload.
  - `Log out`: closes the menu, calls `POST /api/auth/logout` (local logout happens even if the call fails), then navigates with replace to `/logged-out` with `state.email` (see `logged-out-page`). No `from` page or filters are kept (BUG-013).
- **User Navigation Path:**
  1. Sign in as userA → any page.
  2. Desktop: click the button `<name> <email>, tài khoản` at the foot of the rail. Phone: click the avatar `L, tài khoản` in the top bar.
  3. Wait for role `dialog` named `Tài khoản` / `Account`; pick a theme or language, follow `Cài đặt`, or click `Đăng xuất`.
- **Shortcuts:** Escape closes the popover or sheet. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: any logged-in page.
  - Trigger: role `button`, name matching `/^<name>\s?\S+@\S+\s?, tài khoản$/` (rail) or `<initials>, tài khoản` / `<initials>, account` (phone); `aria-haspopup="dialog"`, `aria-expanded`.
  - Container: role `dialog`, name `Tài khoản` / `Account` (common:account.menu); `aria-modal` on the phone sheet.
  - Items: role `link` `Cài đặt` / `Settings`; groups labelled `Giao diện` / `Appearance` and `Ngôn ngữ` / `Language` holding toggle buttons (`aria-pressed`); phone + admin: role `navigation` `Quản trị` / `Admin`; role `button` `Đăng xuất` / `Log out` (common:account.logout).
- **Verification / Triage Notes:** the desktop popover has no admin links (they are in the rail). The trigger's name includes the e-mail, so match it with a regex. Tests: `client/src/components/AppLayout.test.tsx` (TC-NAV-03, TC-NAV-04). Unverified in a running app.

## Redirects from the old pages
- **ID:** `redirects`
- **Source Entry Points:**
  - UI: `client/src/features/bot/routes.tsx` (`/bot` → `/`), `client/src/features/budgets/routes.tsx` (`/budgets` → `/month`), `client/src/features/categories/routes.tsx` (`/categories` → `/settings#categories`); all inside `ProtectedRoute` and `AppLayout`
  - API / state: none
  - Bot: the Telegram ✏️ button and the WhatsApp edit reply still open `<APP_URL>/bot` (`server/src/bot/telegram.js`, `server/src/bot/whatsapp.js`), which lands on `/` where the drafts wait
- **Sub-features:**
  - `/bot` (the old Bot inbox): drafts and the receipt photo moved to `Hôm nay`, chat linking to `Cài đặt › Kết nối chat`.
  - `/budgets` (the old Budgets page): the limits moved to `Tháng`.
  - `/categories` (the old Categories page): moved to `Cài đặt › Danh mục`.
  - Each is a `<Navigate replace>`, so Back does not return to the old address.
- **User Navigation Path:**
  1. Signed in, open `/bot` → heading level 1 `Hôm nay` / `Today`, path `/`.
  2. Open `/budgets` → heading level 1 `Tháng {m}, {y}`, path `/month`.
  3. Open `/categories` → `/settings#categories`, the `Danh mục` / `Categories` section scrolled into view.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/bot`, `/budgets`, `/categories` (signed in; a logged-out visit goes to `/login` first).
  - State indicators: `location.pathname` after the redirect.
- **Verification / Triage Notes:** TC-F9-08 (`/bot` opens Hôm nay, `client/src/features/dashboard/DashboardPage.test.tsx`). Unverified in a running app.

## Login page
- **ID:** `login-page`
- **Source Entry Points:**
  - UI: `client/src/features/auth/LoginPage.tsx`, `client/src/features/auth/AuthLayout.tsx`, `client/src/features/auth/PasswordField.tsx`, `client/src/features/auth/useAuthForm.ts`, `client/src/features/auth/validation.ts`, `client/src/features/auth/routes.tsx`
  - API / state: `client/src/auth/AuthContext.tsx` (`login`), `client/src/auth/session.ts` (`AuthError`, `getRefreshFailure`), `server/src/routes/auth.js` (`POST /api/auth/login`, rate-limited by `authRateLimit`)
  - Bot: none
- **Sub-features:**
  - `Login form`: email and password fields, validated in the browser first (`validateLogin`). On a client error focus moves to the first bad field. On submit it calls `POST /api/auth/login`.
  - `Redirect`: an already logged-in user is redirected to `location.state.from` or `/`.
  - `Error alert`: shows the server error code translated via `errors:*` (for example `INVALID_CREDENTIALS`, `RATE_LIMITED`). It also shows the reason the session ended: `ACCOUNT_LOCKED` from a failed refresh.
  - `Show/hide password` button.
  - `Forgot-password link`: a link under the password field, to `/forgot-password`.
  - `Password-changed notice`: arriving from a finished reset (`state.passwordChanged`), a success `Alert` with role `status` says `Mật khẩu đã được đổi, hãy đăng nhập lại` / `Password changed, please log in` (auth:login.passwordChanged). It is read once and the history entry is cleared, so a reload does not show it again. A successful login also clears a half-finished reset kept for the tab.
  - `Language and theme` (shared `AuthLayout`): the header holds the brand and a toggle group `Ngôn ngữ` / `Language` (auth:layout.language) with `Tiếng Việt` and `English` (`VI` and `EN` on a phone); the footer holds `Finance Copilot · dữ liệu của bạn chỉ bạn xem được` and the theme button.
  - `Showcase`: from `md` up, an ink panel on the right with a Copilot chat on Telegram (`aria-hidden`, decorative; text auth:showcase.*).
  - `Link to register`.
- **User Navigation Path:**
  1. Open `/login` → wait for heading level 1 `Đăng nhập` / `Log in`.
  2. Fill textbox `Email`, fill the password field `Mật khẩu` / `Password`.
  3. Click button `Đăng nhập` / `Log in` → redirect to `/` or `state.from`.
  4. To register instead, click link `Đăng ký` / `Register` → `/register`. To reset a password, click link `Quên mật khẩu?` / `Forgot password?` → `/forgot-password`.
- **Shortcuts:** none (the form submits on Enter; the email field is autofocused). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/login`
  - Container: `main#main`; heading level 1 `Đăng nhập` / `Log in` (auth:login.title); document title `Đăng nhập · Finance Copilot`.
  - Primary action: role `button`, name `Đăng nhập` / `Log in` (auth:login.submit), `type=submit`.
  - Inputs: role `textbox`, name `Email *` (auth:fields.email, `[name="email"]`, `type=email`, autofocus). Password: `[name="password"]`, label `Mật khẩu` / `Password` (auth:fields.password), exposed as `getByLabel`. A password input has no `textbox` role. MUI adds ` *` to the name of required fields and generates the input `id`, so prefer `[name=…]`.
  - Show/hide password: role `button`, name `Hiện mật khẩu` / `Show password` (auth:password.show), then `Ẩn mật khẩu` / `Hide password` (auth:password.hide).
  - Link to register: role `link`, name `Đăng ký` / `Register` (auth:login.toRegister), `href="/register"`. Preceding text `Chưa có tài khoản?` / `No account yet?`.
  - Forgot-password link: role `link`, name `Quên mật khẩu?` / `Forgot password?` (auth:login.forgot), `href="/forgot-password"`.
  - Password-changed notice: role `status`, text `Mật khẩu đã được đổi, hãy đăng nhập lại` / `Password changed, please log in`.
  - Header and footer switches: role `group` `Ngôn ngữ` / `Language` with toggle buttons `Tiếng Việt`, `English` (`aria-pressed`); role `button` `Chuyển sang giao diện tối` / `Switch to dark theme` (or `…sáng` / `…light`).
  - State indicators: role `alert` for a server error (text from `errors:*`). Field errors are in `helperText` (`validation.required` "Vui lòng nhập thông tin này" / "Please fill in this field"; `validation.email` "Email không hợp lệ" / "Enter a valid email address"). The submit button shows MUI `loading` while busy.
- **Verification / Triage Notes:** the form uses `noValidate`, so every error comes from `validateLogin`, not the browser. The server rate-limits login (`RATE_LIMITED`). A locked user (`ACCOUNT_LOCKED`) cannot get a session, and the alert can come from a failed refresh, not only from submit. The refresh cookie `rt` is httpOnly, path `/api/auth`. The tests are in `client/src/features/auth/AuthPages.test.tsx`. Nothing was run (unverified).

## Register page
- **ID:** `register-page`
- **Source Entry Points:**
  - UI: `client/src/features/auth/RegisterPage.tsx`, `client/src/features/auth/AuthLayout.tsx`, `client/src/features/auth/PasswordField.tsx`, `client/src/features/auth/useAuthForm.ts`, `client/src/features/auth/validation.ts`, `client/src/features/auth/routes.tsx`
  - API / state: `client/src/auth/AuthContext.tsx` (`register`), `client/src/features/auth/pendingSignup.ts`, `server/src/routes/auth.js` (`POST /api/auth/register`, rate-limited by `authRateLimit` and `mailRateLimit`), `server/src/services/auth.js` (`startSignup`)
  - Bot: none
- **Sub-features:**
  - `Register form`: fields name, email, password and confirm. `validateRegister` rules: name 1–60 characters, valid email, password ≥ 8 characters and ≤ 72 bytes, confirm must equal password. Submit sends `{name, email, password, language}`. The language is the UI language picked in the corner.
  - `Two answers`: with email codes off on the server, `POST /api/auth/register` answers 201 and the user is logged in and sent to `/`. With them on it answers 202 (no account yet, a 6-digit code was emailed): the page keeps the typed email, the masked email, the name and the `signupToken` in sessionStorage (never the password) and goes to `/verify-email`. Coming back from `/verify-email` through `Wrong email? Change it` fills the name and email again.
  - `Server errors`: shown in an alert (for example `EMAIL_TAKEN`) and `fieldErrorsFromApi` marks the field named in the API `details`.
  - `Redirect`: an already logged-in user goes to `/`.
  - `Link to login`.
  - The same language group, theme button and showcase panel as the login page (`AuthLayout`).
- **User Navigation Path:**
  1. Open `/register` (or click link `Đăng ký` on `/login`) → wait for heading level 1 `Tạo tài khoản` / `Create an account`.
  2. Fill `Họ tên` / `Full name`, `Email`, `Mật khẩu` / `Password`, `Nhập lại mật khẩu` / `Repeat password`.
  3. Click button `Đăng ký` / `Register` → logged in and redirected to `/` (codes off), or sent to `/verify-email` (codes on).
  4. To go back, click link `Đăng nhập` / `Log in` → `/login`.
- **Shortcuts:** none (Enter submits; the name field is autofocused). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/register`
  - Container: `main#main`; heading level 1 `Tạo tài khoản` / `Create an account` (auth:register.title).
  - Primary action: role `button`, name `Đăng ký` / `Register` (auth:register.submit), `type=submit`.
  - Inputs: `[name="name"]` label `Họ tên` / `Full name` (auth:fields.name, textbox `Họ tên *`); `[name="email"]` label `Email` (auth:fields.email, `type=email`); `[name="password"]` label `Mật khẩu` / `Password` (auth:fields.password); `[name="confirm"]` label `Nhập lại mật khẩu` / `Repeat password` (auth:fields.confirm). Both password inputs have a show/hide button.
  - Password hint under the password field: `Từ 8 ký tự, tối đa 72 ký tự không dấu (chữ có dấu tính 2–3 ký tự)` / `At least 8 characters, at most 72 plain letters (an accented letter counts as 2–3)` (auth:fields.passwordHint).
  - Show/hide password: role `button`, name `Hiện mật khẩu` / `Show password`, then `Ẩn mật khẩu` / `Hide password` (auth:password.show, auth:password.hide). There are two such buttons on this page.
  - Link to login: role `link`, name `Đăng nhập` / `Log in` (auth:register.toLogin), `href="/login"`. Preceding text `Đã có tài khoản?` / `Already have an account?`.
  - State indicators: role `alert` for a server error. Field error texts are auth:validation.*: `nameLength` "Họ tên từ 1 đến 60 ký tự" / "Name must be 1 to 60 characters"; `passwordLength` "Mật khẩu cần ít nhất 8 ký tự" / "Password must be at least 8 characters"; `passwordTooLong`; `confirmMismatch` "Hai mật khẩu không khớp" / "The passwords do not match". The error for an already used email is `errors:EMAIL_TAKEN`: "Email này đã được dùng cho một tài khoản khác." / "This email is already used by another account."
- **Verification / Triage Notes:** the new profile language equals the UI language at submit time. There are two password inputs with the same label base, so use `[name="password"]` and `[name="confirm"]` rather than label alone (the show/hide buttons have identical names, so scope them to the field). Whether the user lands on `/` or on `/verify-email` depends on the server having email codes on (`canSendCodes()`), so a test must know which it runs against. The end-to-end server always has the mail stub, so there it is always 202 and `registerByApi` verifies by API. Password reset is the separate `/forgot-password` page; changing a password while logged in belongs to settings. Nothing was run (unverified).

## Verify email page (sign-up code)
- **ID:** `verify-email-page`
- **Source Entry Points:**
  - UI: `client/src/features/auth/VerifyEmailPage.tsx`, `client/src/features/auth/CodeInput.tsx`, `client/src/features/auth/pendingSignup.ts`, `client/src/features/auth/useAuthForm.ts`, `client/src/features/auth/apiDetails.ts`, `client/src/features/auth/AuthLayout.tsx`, `client/src/features/auth/routes.tsx`
  - API / state: `client/src/auth/AuthContext.tsx` (`verifySignup`), `client/src/auth/session.ts` (`postAuth`, `AuthError`), `server/src/routes/auth.js` (`POST /api/auth/register/verify`, `POST /api/auth/register/resend`, rate-limited by `mailRateLimit`), `server/src/services/auth.js` (`verifySignup`, `resendSignup`), `server/src/services/emailCodes.js`, `server/src/services/mail.js`
  - Bot: none
- **Sub-features:**
  - `Guard`: the page needs the pending sign-up that `/register` saved in sessionStorage. Opened bare or in another tab it redirects to `/register`; a logged-in user goes to `/`.
  - `Code box`: one input (not six boxes), digits only, 6 of them, numeric keyboard, `autocomplete="one-time-code"`. A paste such as `123 456` is cleaned to the digits. The 6th digit submits by itself; Enter and the button `Xác nhận` / `Confirm` submit too (one request at a time).
  - `Wrong code`: the box shows `Mã không đúng. Còn {n} lần thử.` / `Wrong code. {n} tries left.` (the code box is emptied, 5 tries per code); fewer than 6 digits shows `Nhập đủ 6 chữ số` / `Enter all 6 digits`.
  - `Resend`: button `Gửi lại mã` / `Resend code`, disabled with `Gửi lại mã (sau {seconds} giây)` / `Resend code (in {seconds} s)` while the wait runs. The wait comes from the server (`resendAfter`) and survives a reload. A 429 turns into the wait notice `Vui lòng đợi một chút trước khi xin mã mới.` / `Please wait a moment before asking for a new code.`. A new code makes the old one useless (`Đã gửi mã mới. Mã cũ không còn dùng được.` / `A new code was sent. The old one no longer works.`).
  - `Wrong email`: link `Nhập sai email? Đổi email` / `Wrong email? Change it` goes back to `/register` with the name and email filled in and forgets the pending sign-up.
  - `Dead ends` (an alert, translated from the API code): `CODE_EXPIRED` and `FEATURE_NOT_CONFIGURED` add the link `Đăng ký lại` / `Register again`; `EMAIL_TAKEN` adds `Đến trang đăng nhập` / `Go to log in`.
  - `Success`: a 201 sets the session, the pending sign-up is removed and the page redirects to `/`.
- **User Navigation Path:**
  1. Open `/register`, fill the form, click `Đăng ký` / `Register` (server with email codes on) → wait for heading level 1 `Kiểm tra email của bạn` / `Check your email` at `/verify-email`.
  2. Type the 6 digits from the email into the textbox `Mã xác nhận` / `Confirmation code` → it submits at the 6th digit (or click `Xác nhận` / `Confirm`) → redirect to `/`.
  3. Or click `Gửi lại mã` / `Resend code` once its countdown ends, or `Nhập sai email? Đổi email` / `Wrong email? Change it`.
- **Shortcuts:** none (Enter submits; the box is autofocused). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/verify-email`
  - Container: `main#main`; heading level 1 `Kiểm tra email của bạn` / `Check your email` (auth:verify.title). Intro text `Chúng tôi đã gửi mã gồm 6 chữ số đến {masked email}` / `We sent a 6-digit code to {masked email}` (auth:verify.intro).
  - Primary action: role `button`, name `Xác nhận` / `Confirm` (auth:verify.confirm), `type=submit`.
  - Inputs: role `textbox`, name `Mã xác nhận` / `Confirmation code` (auth:verify.codeLabel); helper text `Chưa nhận được? Kiểm tra thư rác (spam).` / `Didn't get it? Check your spam or junk folder.` (auth:verify.spamHint) until an error replaces it.
  - Secondary: button `Gửi lại mã` / `Resend code` (auth:verify.resend), or `Gửi lại mã (sau {seconds} giây)` while disabled; link `Nhập sai email? Đổi email` / `Wrong email? Change it` (auth:verify.changeEmail), `href="/register"`; link `Đăng ký lại` / `Register again` (auth:verify.registerAgain); link `Đến trang đăng nhập` / `Go to log in` (auth:verify.toLogin).
  - State indicators: role `status` line (`Đang kiểm tra mã…` / `Checking the code…`, the new-code and wait notices); role `alert` for an API error (`CODE_EXPIRED` `Mã đã hết hạn. Hãy gửi mã mới.` / `This code has expired. Send a new one.`; `EMAIL_SEND_FAILED`; `RATE_LIMITED`); the code box in error state with the wrong-code text.
- **Verification / Triage Notes:** reached only when the server can send codes: always outside production (the code goes to the server log, or to a stub), in production only with `GMAIL_USER` and `GMAIL_APP_PASSWORD` set. Where codes are off, `/register` logs in at once and this page is never reached. The end-to-end server (`server/test/helpers/e2e-server.js`) replaces delivery with a mail stub; `mailedCode(email)` and `confirmSignup(page, email)` in `client/e2e/helpers.ts` read the newest code from it, and `registerByApi` does the whole register-and-verify through the API. The code lives 10 minutes and allows 5 tries. The page keeps only the pending sign-up in sessionStorage (key `pendingSignup`: email, masked email, name, `signupToken`, `resendAt`), and a reload keeps the countdown. Tests: `client/src/features/auth/VerifyEmail.test.tsx`; end-to-end TC-F1-52 in `client/e2e/auth.spec.ts`. Nothing was run (unverified).

## Forgot password page (reset code, two steps)
- **ID:** `forgot-password-page`
- **Source Entry Points:**
  - UI: `client/src/features/auth/ForgotPasswordPage.tsx`, `client/src/features/auth/CodeInput.tsx`, `client/src/features/auth/PasswordField.tsx`, `client/src/features/auth/pendingReset.ts`, `client/src/features/auth/useCountdown.ts`, `client/src/features/auth/useAuthForm.ts`, `client/src/features/auth/validation.ts` (`validateForgot`, `validateReset`), `client/src/features/auth/AuthLayout.tsx`, `client/src/features/auth/routes.tsx`
  - API / state: `client/src/auth/session.ts` (`postAuth`), `server/src/routes/auth.js` (`POST /api/auth/password/forgot`, rate-limited by `mailRateLimit`; `POST /api/auth/password/reset`), `server/src/services/auth.js` (`startReset`, `resetPassword`), `server/src/services/emailCodes.js`, `server/src/services/mail.js`
  - Bot: none (the reset disconnects the linked chat apps)
- **Sub-features:**
  - `Step 1, the email`: heading `Quên mật khẩu` / `Forgot password`, intro text, textbox `Email`, button `Gửi mã` / `Send code`. The answer is always 202 whether or not the email has an account, so the page never says which. A 429 keeps the address and starts the wait (button `Gửi mã (sau {seconds} giây)` / `Send code (in {seconds} s)`, disabled).
  - `Step 2, the code and the new password`: heading `Nhập mã và mật khẩu mới` / `Enter the code and a new password` (focused), the line `Nếu email {email} có tài khoản, chúng tôi đã gửi mã gồm 6 chữ số đến đó.` / `If {email} has an account, we sent a 6-digit code to it.`, the warning that saving signs the user out on every device and disconnects the linked chat apps, the code box, `Mật khẩu mới` / `New password` and `Nhập lại mật khẩu mới` / `Repeat new password`, and button `Đổi mật khẩu` / `Change password`. The code does not auto-submit here, because the new password is still to be filled in. The same password rules as register (8 characters, at most 72 bytes).
  - `Wrong code`: the code box shows `Mã không đúng. Còn {n} lần thử.` / `Wrong code. {n} tries left.` and is emptied; `CODE_EXPIRED` or `ACCOUNT_LOCKED` come as an alert and empty the code box.
  - `Resend`: button `Gửi lại mã` / `Resend code` (with the countdown text while waiting) calls `password/forgot` again; `Nhập sai email? Đổi email` / `Wrong email? Change it` goes back to step 1 and forgets the pending reset.
  - `Not set up`: `FEATURE_NOT_CONFIGURED` (503, email codes off) shows `Tính năng đặt lại mật khẩu qua email chưa được thiết lập; hãy liên hệ quản trị viên.` / `Password reset by email isn't set up; ask the admin.`
  - `Reload`: the address, the wait and the step are kept in sessionStorage (key `pendingReset`; never the code or a password), so a reload stays on the same step.
  - `Success`: `POST /api/auth/password/reset` answers 204 with no session. The page goes to `/login` (replace) with the notice `Mật khẩu đã được đổi, hãy đăng nhập lại`; every device of the user is signed out.
  - `Redirect`: a logged-in user goes to `/`.
- **User Navigation Path:**
  1. Open `/login`, click link `Quên mật khẩu?` / `Forgot password?` → `/forgot-password`, wait for heading level 1 `Quên mật khẩu` / `Forgot password`.
  2. Fill textbox `Email`, click `Gửi mã` / `Send code` → step 2, heading `Nhập mã và mật khẩu mới` / `Enter the code and a new password`.
  3. Fill the `Mã xác nhận` / `Confirmation code`, `Mật khẩu mới` / `New password` and `Nhập lại mật khẩu mới` / `Repeat new password`, click `Đổi mật khẩu` / `Change password` → `/login` with the success notice.
  4. To leave early, click link `Quay lại đăng nhập` / `Back to log in` (step 1) → `/login`.
- **Shortcuts:** none (Enter submits). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/forgot-password`
  - Container: `main#main`; heading level 1 `Quên mật khẩu` / `Forgot password` (auth:forgot.title) on step 1, `Nhập mã và mật khẩu mới` / `Enter the code and a new password` (auth:forgot.codeTitle) on step 2.
  - Primary actions: role `button` `Gửi mã` / `Send code` (auth:forgot.send, step 1); role `button` `Đổi mật khẩu` / `Change password` (auth:forgot.save, step 2), both `type=submit`.
  - Inputs: step 1 `[name="email"]`, label `Email`; step 2 `[name="code"]` role `textbox` `Mã xác nhận` / `Confirmation code`, `[name="newPassword"]` label `Mật khẩu mới` / `New password` (auth:forgot.newPassword), `[name="confirm"]` label `Nhập lại mật khẩu mới` / `Repeat new password` (auth:forgot.confirm). Both password fields have a show/hide button (`Hiện mật khẩu` / `Show password`).
  - Secondary: link `Quay lại đăng nhập` / `Back to log in` (auth:forgot.toLogin, `href="/login"`); buttons `Gửi lại mã` / `Resend code` and `Nhập sai email? Đổi email` / `Wrong email? Change it` (step 2).
  - State indicators: role `alert` for an API error; role `status` line for the new-code and wait notices; the code box in error state with the wrong-code text.
- **Verification / Triage Notes:** needs the server to be able to send codes (outside production always, in production only with the Gmail settings; otherwise step 1 ends in the `Not set up` alert). The end-to-end server's mail stub records the code: read it with `mailedCode(email, not)` in `client/e2e/helpers.ts`, passing the sign-up code as `not` to get the reset code (see `client/e2e/forgot-password.spec.ts`). The code lives 10 minutes and allows 5 tries. Tests: `client/src/features/auth/ForgotPassword.test.tsx`. Because the answer is 202 for any address, a test cannot tell a real account from an unknown one by the screen. The reset signs out all sessions and the linked chats, so a test that logs in again afterwards needs the new password. Nothing was run (unverified).

## Logged-out page
- **ID:** `logged-out-page`
- **Source Entry Points:**
  - UI: `client/src/features/auth/LoggedOutPage.tsx`, `client/src/features/auth/AuthLayout.tsx`, route in `client/src/features/auth/routes.tsx` (public)
  - API / state: none of its own; it reads `location.state.email`, set by the log out of `account-menu`, the Settings sub-nav and `Đăng xuất thiết bị này` (`client/src/features/settings/useLogOut.ts`)
  - Bot: none
- **Sub-features:**
  - `What was cleared`: `Máy này không còn lưu gì của tài khoản <b>{email}</b>.` / `This device keeps nothing from the account {email}.` (auth:loggedOut.cleared). Without an e-mail in the navigation state (a reload, a shared link): `Máy này không còn lưu gì của tài khoản của bạn.` / `This device keeps nothing from your account.` (auth:loggedOut.clearedNoEmail).
  - `The bots keep recording`: `Copilot trên Telegram và Zalo vẫn ghi khoản bạn nhắn; chúng chờ bạn xác nhận ở lần đăng nhập sau.` (auth:loggedOut.bots).
  - `Log in again`: link to `/login` with `state.email`, so the e-mail is filled in and the password field has focus.
  - `Use another account`: link to an empty `/login`.
  - A visitor who is still logged in is sent to `/`.
- **User Navigation Path:**
  1. Signed in, open the account menu and click `Đăng xuất` / `Log out` → `/logged-out`.
  2. Wait for heading level 1 `Bạn đã đăng xuất.` / `You are logged out.`
  3. Click `Đăng nhập lại` / `Log in again` or `Dùng tài khoản khác` / `Use another account`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/logged-out`
  - Container: the sign-in frame (`main#main`); heading level 1 `Bạn đã đăng xuất.` / `You are logged out.` (auth:loggedOut.title); document title `Bạn đã đăng xuất. · Finance Copilot`.
  - Primary action: role `link` `Đăng nhập lại` / `Log in again` (auth:loggedOut.again); secondary role `link` `Dùng tài khoản khác` / `Use another account` (auth:loggedOut.other).
  - State indicators: the e-mail is a `<b>` element inside the first sentence.
- **Verification / Triage Notes:** TC-F1-67 (`client/src/features/auth/AuthPages.test.tsx`) and TC-NAV-04. The e-mail lives only in the navigation state, never in the URL. Unverified in a running app.

## Link chat page
- **ID:** `link-page`
- **Source Entry Points:**
  - UI: `client/src/features/link/LinkPage.tsx`, `client/src/features/link/routes.tsx`, `client/src/auth/claimToken.ts`
  - API / state: `client/src/features/link/linkApi.ts` (`usePreviewClaimQuery`, `useClaimChatMutation`, `useDismissClaimNoticeMutation`), `server/src/routes/chatLinks.js` (`POST /api/chat-links/claim/preview`, `POST /api/chat-links/claim`, `PATCH /api/chat-links/:id/claim-notice`)
  - Bot: the "tap to link" message (`linkInstructions` with the reply key `tapToLink`, `<APP_URL>/link?t=<token>`) is sent by `server/src/bot/core.js` to any message from an unlinked chat; `sendLinked` replies in the chat after a successful claim (see `bot-linking`).
- **Sub-features:**
  - `Token intake`: `takeClaimTokenFromAddressBar()` runs when `routes.tsx` is imported. It moves `?t=…` into sessionStorage and rewrites the URL to `/link`. `LinkPage` does the same if `?t=` is reached by in-app navigation.
  - `Logged-out visitor`: redirected to `/login` with `state.from = '/link'`, and after login returns to `/link`. This page is outside `ProtectedRoute` on purpose.
  - `Preview and confirm`: shows which chat is linked to which account (`name (email)`), a warning, and the buttons Confirm and Cancel. The claim token is sent in the POST body.
  - `Confirm`: calls `POST /chat-links/claim`, shows a success snackbar `Đã liên kết ✓ {{name}}` / `Linked ✓ {{name}}` (bot:link.linked), then goes to `/settings#chats` with replace.
  - `Cancel`: forgets the token and goes to `/settings#chats`. It is disabled while the claim is in flight.
  - `Dead ends`: `LINK_TOKEN_INVALID` or a missing token shows the `expired` screen. `CHAT_ALREADY_LINKED` shows the `alreadyLinked` screen. Both have a link to the linked chats in Settings.
  - `Failed preview`: shows the API error message and a Retry button (`refetch()`).
  - `Frame`: its own page without the app navigation, with `Brand`, `LanguageSwitch`, `ThemeToggle` and `AppSnackbar`.
  - `Claim notice dismiss`: `dismissClaimNotice` and the i18n keys `link:notice.*` are used by the `settings-claim-notice` in Cài đặt › Kết nối chat, not by this page.
- **User Navigation Path:**
  1. Open `/link?t=<token>` (the address is rewritten to `/link`). If logged out, sign in on `/login` and you come back to `/link`.
  2. Wait for the heading level 1 (focused) `Liên kết <chat> với <name> (<email>)?` / `Link <chat> to <name> (<email>)?`.
  3. Click button `Xác nhận` / `Confirm` → snackbar `Đã liên kết ✓ …` and redirect to `/settings#chats`.
  4. Or click button `Huỷ` / `Cancel` → `/settings#chats`.
- **Shortcuts:** none (the heading takes focus on each state). **Bot commands:** none on this page. The link comes from the chat's "tap to link" message.
- **Programmatic Selectors:**
  - Route: `/link` (entered as `/link?t=<token>`)
  - Container: `main#main`; state heading is level 1 and focusable (`tabIndex=-1`); document title `Liên kết chat · Finance Copilot` / `Link a chat · Finance Copilot` (link:title).
  - Primary action: role `button`, name `Xác nhận` / `Confirm` (link:confirm), `aria-describedby` the warning. Secondary: role `button`, name `Huỷ` / `Cancel` (common:cancel).
  - Question heading text: `Liên kết <chat/> với <account/>?` / `Link <chat/> to <account/>?` (link:question). The chat and account names are `<strong>` elements.
  - Warning: MUI Alert with `role="none"` (not an alert). Text link:warning: `Chỉ bấm Xác nhận nếu chính bạn vừa nhắn tin cho bot. …` / `Only confirm if you just messaged the bot yourself. …`.
  - Loading: role `progressbar`, name `Đang kiểm tra đường link…` / `Checking the link…` (link:loading).
  - Failed preview: heading is the API error text, button `Thử lại` / `Retry` (link:retry).
  - Dead ends: heading `Đường link đã hết hạn hoặc đã được dùng. Gửi một tin nhắn bất kỳ cho bot để nhận link mới.` / `This link has expired or was already used. Send any message to the bot to get a new one.` (link:expired), or `Cuộc chat này đã được liên kết với một tài khoản.` / `This chat is already linked to an account.` (link:alreadyLinked). Both with role `link`, name `Xem các chat đã liên kết` / `See your linked chats` (link:toChats), `href="/settings#chats"`.
  - Claim error: role `alert` (text from `apiErrorMessage`).
  - Header switches: `LanguageSwitch` and `ThemeToggle` (this page has its own frame, outside the app shell).
- **Verification / Triage Notes:** needs a valid live claim token from the bot (a real chat message, or a token seeded in the server), otherwise the page shows the `expired` screen. Opening `/link` with no token also shows `expired` (the token is read from sessionStorage). The token must never appear in the URL after load, which is a check worth asserting. The preview is not cached (`keepUnusedDataFor: 0`). Tests exist in `client/src/features/link/LinkPage.test.tsx`. Nothing was run (unverified).

## Not-found page
- **ID:** `not-found-page`
- **Source Entry Points:**
  - UI: `client/src/features/notFound/NotFoundPage.tsx`, `client/src/features/notFound/routes.tsx`, `client/src/components/EmptyState.tsx`
  - API / state: none
  - Bot: none
- **Sub-features:**
  - `Catch-all route` (`*`): any unmatched path renders an `EmptyState` with a heading, a description and a link home. It sits outside `AppLayout`, so there is no rail, tab bar or Copilot.
  - `Back link`: a button-styled link to `/`.
- **User Navigation Path:**
  1. Open any unknown path, for example `/does-not-exist` → wait for heading level 1 `Không tìm thấy trang` / `Page not found`.
  2. Click link `Về trang chủ` / `Go to the home page` → `/` (which sends a logged-out user on to `/login`).
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `*` (for example `/does-not-exist`)
  - Container: `main#main`; heading level 1 `Không tìm thấy trang` / `Page not found` (notFound:title); document title `Không tìm thấy trang · Finance Copilot`.
  - Primary action: role `link`, name `Về trang chủ` / `Go to the home page` (notFound:home), `href="/"` (rendered with `Button component={Link}`, so it is a link, not a button).
  - Description text: `Đường dẫn này không tồn tại hoặc đã bị đổi.` / `This link does not exist or has moved.` (notFound:body).
  - State indicators: none.
- **Verification / Triage Notes:** works logged in or logged out (it is a public route). Unknown paths under `/admin/` for a non-admin hit the 403 screen of `AdminRoute` rather than this page. Unverified (not run).

## Hôm nay page (Today, `/`)
- **ID:** `today-page` (was `dashboard-page`)
- **Source Entry Points:**
  - UI: `client/src/features/dashboard/DashboardPage.tsx` (index route in `client/src/features/dashboard/routes.tsx`, lazy), `client/src/features/dashboard/DayStrip.tsx`, `client/src/features/dashboard/today.ts` (`plan`, `clock`, `dayMonth`), `client/src/features/dashboard/bits.tsx` (`SignedMoney`, `SourceMark`, `Dot`), `client/src/features/dashboard/NoticeBanner.tsx`, `client/src/components/QuickAdd.tsx` (see `composer`), `client/src/features/bot/DraftList.tsx` (see `today-drafts`), `client/src/components/MoneyText.tsx`
  - API / state: `client/src/features/dashboard/statsApi.ts` (`GET /api/stats/summary?month=`, `GET /api/stats/daily?month=`), `useGetBudgetsQuery(month)`, `useGetWalletsQuery({includeArchived:true})`, `useGetTransactionsQuery({status:'confirmed', from: today, to: today, limit: 100})`, `useGetDraftsQuery()`, `client/src/features/dashboard/noticesApi.ts` (`GET /api/notices/latest`, `POST /api/notices/:id/seen`). Every query refetches when the page opens and on window focus (BUG-046). Server: `server/src/routes/stats.js`, `server/src/services/stats.js`, `server/src/routes/notices.js`.
  - Bot: none (drafts and notices come from the bots).
- **Sub-features:**
  - `Hero`: a `section` named by its label: `Còn được tiêu` / `Left to spend` with an overall limit, `Đã vượt hạn mức` / `Over the limit by` when over (the figure in red, never a negative "còn"), or `Đã chi tháng này` / `Spent this month` without a limit (then a link `Đặt hạn mức tháng` / `Set a monthly limit` to `/month`). Above it the eyebrow `{date} · {month} còn {n} ngày` (dashboard:eyebrow). Beside the figure the per-day allowance `mỗi ngày, đến hết {end}` / `a day, until {end}` (or `cho hôm nay, ngày cuối tháng`). Under it the day strip (an `aria-hidden` picture with a sentence `Chi tiêu từng ngày: …` for screen readers, and a legend) and, with a limit, the status line `Đã chi {spent} / {limit}` and `Quá kế hoạch` / `Dưới kế hoạch` `{amount}`.
  - `Composer`: see `composer`.
  - `Drafts waiting`: see `today-drafts`.
  - `Today's list`: a `section` labelled by the h2 `Hôm nay` / `Today` (dashboard:today.title) with the day's spending in the heading (`Đã chi hôm nay` visually hidden, then the amount). One `li` per confirmed entry of today: on a desktop `time · note · category · wallet · source · amount`, on a phone two lines. Empty: `Hôm nay chưa có khoản nào.` / `Nothing recorded today yet.` More than 100: a link `Xem cả {n} khoản hôm nay` / `See all {n} entries today` to `/transactions`.
  - `Copilot note`: `NoticeBanner`, role `status` labelled by an h3 `Copilot nhắn lúc {time} {day}` / `Copilot wrote at {time} {day}`, with the server-written text and a button `Đã xem` / `Seen` (name `Đã xem tin nhắn` / `Seen, dismiss the message`) that sends `POST /api/notices/:id/seen`. Shown only when `GET /api/notices/latest` has a notice.
  - `Side column (≥ md)`: an `aside` with two sections: the month's category limits (h3 = the month's name, e.g. `Tháng 11`; link `Xem cả tháng` / `See the month` to `/month`; up to four rows, the fullest first, `Vượt` / `Over by` in red or `còn` / `left:` and a 5 px bar), or `Chưa đặt hạn mức cho danh mục nào.`; and `Trong ví` / `In your wallets` (link `Ví` / `Wallets` to `/wallets`; the total, then one row per wallet, a credit card in debt marked `dư nợ` / `balance owed`).
  - `Load error`: one `Alert` `Không tải được số liệu. Các con số chưa đúng cho đến khi tải lại được.` with `Thử lại` / `Retry` (dashboard:retry), which refetches every query; never a made-up 0 ₫ (BUG-022).
  - The old dashboard's month picker, balance and figure cards, weekly columns, category breakdown and latest transactions are gone: the month's chart and limits are on `month-page`.
- **User Navigation Path:**
  1. Open `/login`, sign in as userA → the app lands on `/`. Wait for the region `Còn được tiêu` / `Left to spend` (the h1 `Hôm nay` / `Today` is visually hidden).
  2. From elsewhere, click link `Hôm nay` / `Today` (or `Hôm nay, {n} bản nháp chờ`) in the main navigation.
- **Shortcuts:** the composer's Enter and Shift+Enter (see `composer`). **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/`
  - Container: role `main`; heading level 1 `Hôm nay` / `Today` (dashboard:title, visually hidden); document title `Hôm nay · Finance Copilot`.
  - Hero: role `region` named `Còn được tiêu` / `Left to spend`, `Đã vượt hạn mức` / `Over the limit by` or `Đã chi tháng này` / `Spent this month`; link `Đặt hạn mức tháng` / `Set a monthly limit` (no limit).
  - Today's list: role `region` named `/^Hôm nay/` (its h2), role `list`; link `Xem cả {n} khoản hôm nay` / `See all {n} entries today`.
  - Side column: role `region` named by the month name (`/^Tháng 11/`) with link `Xem cả tháng` / `See the month`; role `region` `/^Trong ví/` / `/^In your wallets/` with link `Ví` / `Wallets`.
  - Copilot note: role `status` named `Copilot nhắn lúc …`; button `Đã xem tin nhắn` / `Seen, dismiss the message`.
  - State indicators: a skeleton labelled `Đang tải…` / `Loading…` while the hero loads; role `alert` with button `Thử lại` / `Retry`.
- **Verification / Triage Notes:** needs a seeded user with at least one wallet. An overall budget for the month gives the `Còn được tiêu` hero and the per-day figure; category budgets fill the side column (desktop only). Today is the Vietnamese calendar day (`vnToday()`). Tests: `client/src/features/dashboard/DashboardPage.test.tsx` (TC-F6-10, TC-F6-11, TC-F6-07, TC-F9-08, TC-F14-56). Unverified in a running app.

## Composer (QuickAdd) on Hôm nay
- **ID:** `composer` (was `quick-add`)
- **Source Entry Points:**
  - UI: `client/src/components/QuickAdd.tsx` (mounted by `client/src/features/dashboard/DashboardPage.tsx` only; `/transactions` no longer has it), `client/src/features/bot/ReceiptUpload.ts` (`useReceiptUpload`, see `receipt-photo`), `client/src/features/assistant/drafts.ts` (`isComplete`, `toInput`), `client/src/features/transactions/TransactionDialog.tsx`, `client/src/features/transactions/useDebounced.ts`
  - API / state: `POST /api/transactions/parse` (RTK `query` `parseTransactions`, cached per text, saves nothing) and `POST /api/transactions` once per line; `client/src/features/transactions/transactionsApi.ts`; `server/src/routes/transactions.js` (`parseBody`: text 1 to 2000 characters; runs `classify` first and answers `{ question: true, drafts: [] }` for a question), `server/src/services/transactions.js` `parseTransactions`, `server/src/services/draftHints.js`
  - Bot: the parser mirrors the bot's text syntax; the question rule is shared with the bots (`server/src/bot/ask.js`, `classify`). The question chip opens Copilot through `assistantAsked` in `client/src/app/uiSlice.ts`.
- **Sub-features:**
  - `Text box`: label `Ghi một khoản` / `Record an entry` (dashboard:composer.label; visually hidden below `sm`), placeholder `Ghi một khoản… phở 45k`, a `+` icon before it and the camera button `Ảnh hoá đơn` / `Receipt photo` after it (see `receipt-photo`). Beside the label: `gõ như nhắn cho Copilot trên Zalo` / `type it like a message to Copilot on Zalo`. One transaction per line, up to 10 lines.
  - `Preview`: 300 ms after typing stops the server parser runs; `Sẽ lưu:` / `Will save:` then a list named `Xem trước` / `Preview` (quickAdd.preview), one item per line: `Chi` / `Spend` or `Thu` / `Income` + amount (red or green), category (with its colour dot, or `Chưa có danh mục` / `No category`), wallet (or `Chưa có ví` / `No wallet`) and the day (`hôm nay`, `hôm qua` or a date). Each part is a text button whose name is its visible text and whose `title` is `Đổi {value}` / `Change {value}`; a click opens the line in the dialog `Sửa dòng thêm nhanh` / `Edit quick-add line` (submit `Áp dụng` / `Apply`). Under a line the server's double-check: `Lớn gấp {times} lần khoản {category} thường ngày ({median}). Gõ nhầm?` (quickAdd.hintBig) or `Giống một khoản {category} vừa nhập trong 10 phút qua. Nhập trùng?` (quickAdd.hintDuplicate); advice only.
  - `Save`: Enter (desktop shows `Enter để lưu` / `Enter to save` as a `kbd` hint) or, on a phone, the button `Lưu` / `Save` (quickAdd.save). It creates every line in order, clears the box and shows `Đã lưu giao dịch: {n}` / `Transactions saved: {n}`.
  - `Full form`: Shift+Enter or the button `Mở form đầy đủ` / `Open full form` opens `Thêm giao dịch` / `Add transaction` pre-filled with the first line (or the text as a note).
  - `Question mode`: a text the server reads as a question shows no preview; the helper text says `Câu hỏi không được lưu thành giao dịch: Enter và Lưu không lưu gì.`, and a chip `Đây là câu hỏi · Hỏi Copilot ›` / `This is a question · Ask Copilot ›` (quickAdd.question) in a `status` region named `Câu hỏi cho Copilot` / `Question for Copilot` opens Copilot and sends the text. Enter, Save, Shift+Enter and Open full form do nothing for a question.
  - `Messages` (helper text, shown only for an error or a notice; the usual hint `Enter để lưu, Shift+Enter mở form đầy đủ. …` stays for screen readers): quickAdd.incomplete, quickAdd.noAmountLines, quickAdd.tooManyLines, or the API error.
- **User Navigation Path:**
  1. Sign in as userA → `/`.
  2. Click textbox `Ghi một khoản` / `Record an entry`, type `phở 45k`.
  3. Wait for the list `Xem trước` / `Preview`.
  4. Press Enter (or click `Lưu` / `Save` on a phone). Wait for the snackbar `Đã lưu giao dịch: 1`.
- **Shortcuts:** `onKeyDown` in `QuickAdd.tsx`: Enter saves every line (no newline; a second press while one runs is ignored; ignored while an IME composes); Shift+Enter opens the full form. **Bot commands:** none (a typed `/hoi …` counts as a question).
- **Programmatic Selectors:**
  - Route: `/`
  - Inputs: role `textbox` `Ghi một khoản` / `Record an entry` (a multiline `<textarea>`; MUI generates its id).
  - Preview: role `list` `Xem trước` / `Preview`; its parts are role `button` named by their text (for example `Chi 45.000 ₫`, `Ăn uống`, `Tiền mặt`, `hôm nay`).
  - Question chip: role `button` `Đây là câu hỏi · Hỏi Copilot ›` / `This is a question · Ask Copilot ›`, inside role `status` `Câu hỏi cho Copilot`.
  - Primary action: Enter; role `button` `Lưu` / `Save` (phone only, while there is text); role `button` `Mở form đầy đủ` / `Open full form`.
  - State indicators: the helper text; the snackbar `Đã lưu giao dịch: {n}` / `Transactions saved: {n}`.
- **Verification / Triage Notes:** needs a seeded user with a wallet and a fallback category per type. Wait for the `Xem trước` list (or the question chip) before pressing Enter. Shift+Enter is not a newline here; paste multi-line text. The `Lưu` button is hidden from `sm` up. Tests: `DashboardPage.test.tsx` (TC-F13-04, TC-F14-56) and `client/src/features/transactions/TransactionsPage.test.tsx` (the quick-add cases, which mount the component on its own route). Unverified in a running app.

## Receipt photo (the composer's camera)
- **ID:** `receipt-photo` (was `bot-receipt-upload`)
- **Source Entry Points:**
  - UI: `client/src/components/QuickAdd.tsx` (the camera button and the hidden file input), `client/src/features/bot/ReceiptUpload.ts` (`useReceiptUpload`), `client/src/features/bot/resizeImage.ts`
  - API / state: `client/src/features/bot/botApi.ts` (`uploadReceipt`), `server/src/routes/receipts.js` (`POST /api/receipts`, multipart field `image`, 4.5 MB limit), `server/src/services/receipts.js`, `server/src/services/agent.js` (`readReceipt`)
  - Bot: the same reading for a photo sent in chat (see `bot-receipt-photos`)
- **Sub-features:**
  - `Camera button`: icon button `Ảnh hoá đơn` / `Receipt photo` (dashboard:composer.photo) at the end of the composer; it opens a hidden `input[type=file][accept="image/*"]` (a phone offers its camera). The browser shrinks the photo to 1600 px or less as JPEG, then uploads it. The button shows a spinner and is disabled while busy.
  - `Status`: a `status` line named `Đọc ảnh hoá đơn` / `Receipt photo reading` says `Đang đọc hoá đơn… (khoảng 20–40 giây)` and then `Đã tạo bản nháp từ hoá đơn. Kiểm tra rồi bấm OK ở mục Chờ bạn xác nhận.` (bot:upload.reading, bot:upload.done). The draft appears in `today-drafts`.
  - `Error`: an `Alert` under the composer with the translated code (`UNSUPPORTED_MEDIA_TYPE`, `RECEIPT_UNREADABLE`, `AGENT_UNAVAILABLE`, `AGENT_BUSY`, `RATE_LIMITED`, `PAYLOAD_TOO_LARGE`, `FEATURE_NOT_CONFIGURED`, …).
- **User Navigation Path:**
  1. Open `/`.
  2. Click button `Ảnh hoá đơn` / `Receipt photo`, or set files on the hidden input.
  3. Wait for the status text `Đã tạo bản nháp từ hoá đơn…` and the draft under `Chờ bạn xác nhận`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/`
  - Primary action: role `button` `Ảnh hoá đơn` / `Receipt photo`.
  - Inputs: `input[type="file"][accept="image/*"]`, `aria-label` `Chọn ảnh hoá đơn` / `Choose receipt photo` (bot:upload.button). It is `hidden`, so use `setInputFiles` on the locator.
  - State indicators: role `status` named `Đọc ảnh hoá đơn` / `Receipt photo reading`; role `alert` on failure.
- **Verification / Triage Notes:** the e2e server needs the agent service or a stub of `/v1/receipt`; otherwise the call returns `AGENT_UNAVAILABLE` or `FEATURE_NOT_CONFIGURED`. The server reads JPEG or PNG only (the client always re-encodes to JPEG). Unverified in a running app.

## Drafts waiting (Hôm nay)
- **ID:** `today-drafts` (was `bot-drafts`)
- **Source Entry Points:**
  - UI: `client/src/features/bot/DraftList.tsx`, `client/src/features/bot/DraftCard.tsx`, `client/src/features/dashboard/bits.tsx` (`SourceMark`), `client/src/components/ConfirmDialog.tsx`; mounted by `client/src/features/dashboard/DashboardPage.tsx` under the composer
  - API / state: `client/src/features/bot/botApi.ts` (`getDrafts`, `confirmDraft`), `client/src/features/transactions/transactionsApi.ts` (`deleteTransaction`), `server/src/routes/transactions.js` (`GET /` with `status=draft`, `POST /:id/confirm`, `DELETE /:id`), `server/src/services/transactions.js`. The list refetches when the page opens and on focus (BUG-004).
  - Bot: drafts come from the chat bots and receipts and can be answered there by ✅ / `ok` / `huy`
- **Sub-features:**
  - `List`: a `section` labelled by the h2 `Chờ bạn xác nhận {n}` / `Waiting for you {n}` (bot:drafts.title plus the total). Hidden when there are none.
  - `Draft slip`: a `form` named by its title (the note, the receipt's shop, or `(không ghi chú)` / `(no note)`): where and when it came from (`SourceMark`: the chat app's mark, `Ảnh` for a receipt, `Web`), the note, `category · wallet · day`, the signed amount, and for a receipt `{n} món` / `{n} items` (a toggle button, `aria-expanded`) that shows the line items and whether they add up to the total.
  - `OK`: `OK` (bot:drafts.confirm, submit) sends `POST /transactions/:id/confirm` with any edited fields; snackbar `Đã lưu giao dịch` / `Transaction saved`, or the budget warning `Đã lưu. Bạn đã dùng {percent}% ngân sách tháng này.`
  - `Sửa`: `Sửa` / `Edit` (bot:drafts.edit, `aria-expanded`) opens the fields under the slip: `Loại` / `Type`, `Số tiền (₫)` / `Amount (₫)`, `Danh mục` / `Category`, `Ví` / `Wallet`, `Thời gian` / `Date and time`, `Ghi chú` / `Note`.
  - `Bỏ`: `Bỏ` / `Discard` asks first (dialog `Bỏ bản nháp?` / `Discard the draft?`), then `DELETE /transactions/:id`; snackbar `Đã bỏ bản nháp` / `Draft discarded`.
  - A slip that leaves takes focus to the list heading, or to the `Hôm nay` list heading when it was the last one. A 404 or 409 on OK (answered in the chat meanwhile) removes the slip.
- **User Navigation Path:**
  1. Open `/` with at least one draft (a receipt or a bot message makes one). The `Hôm nay` link reads `Hôm nay, {n} bản nháp chờ`.
  2. In the region `Chờ bạn xác nhận {n}`, find the form named by the draft title.
  3. Click `OK`, or `Sửa` to change fields first, or `Bỏ` and confirm.
- **Shortcuts:** none. **Bot commands:** none here (the bots use ✅ / `ok` / `huy`).
- **Programmatic Selectors:**
  - Route: `/`
  - Container: role `region` named `/^Chờ bạn xác nhận/` / `/^Waiting for you/`; each slip role `form` named by its title.
  - Primary action: role `button` `OK` (`type=submit`); secondary `Sửa` / `Edit`, `Bỏ` / `Discard`.
  - Inputs (after `Sửa`): `[name="type"]` (native select), `[name="amount"]`, `[name="categoryId"]`, `[name="walletId"]`, `[name="occurredAt"]` (`datetime-local`), `[name="note"]`.
  - Dialog: role `dialog` `Bỏ bản nháp?` / `Discard the draft?`, buttons `Huỷ` / `Cancel` (focused first) and `Bỏ` / `Discard`.
- **Verification / Triage Notes:** needs a seeded draft (`status: draft`) and a wallet and category of the matching type. While the discard dialog is open, the slip's own `Bỏ` is behind the modal, so `getByRole('button', { name: 'Bỏ' })` finds the dialog's button. A failed draft load shows in the page's one error with Retry. Unverified in a running app.

## Transactions page
- **ID:** `transactions-page`
- **Source Entry Points:**
  - UI: `client/src/features/transactions/TransactionsPage.tsx` (route `/transactions` in `client/src/features/transactions/routes.tsx`, lazy), `client/src/features/transactions/TransactionList.tsx`, `client/src/features/transactions/TransactionFilters.tsx`, `client/src/features/transactions/TransactionDialog.tsx`, `client/src/features/transactions/helpers.ts`, `client/src/features/transactions/useDebounced.ts`, `client/src/components/MonthPicker.tsx`
  - API / state: `client/src/features/transactions/transactionsApi.ts`; `server/src/routes/transactions.js`, `server/src/services/transactions.js`. Endpoints: `GET /api/transactions` (`from,to,type,walletId,categoryId,status,source,q,page`, limit 20, sort `-occurredAt`; a second call with `status=draft&limit=1` counts the drafts for the chip), `POST /api/transactions`, `PATCH /api/transactions/:id`, `DELETE /api/transactions/:id` (soft delete), `POST /api/transactions/:id/restore`; `GET /api/stats/summary` and `GET /api/stats/daily` for the month's figures and the day nets (only without filters). Every query refetches when the page opens (BUG-004).
  - Bot: none.
- **Sub-features:**
  - `Header`: h1 `Giao dịch` / `Transactions`, the month picker (it sets the list's date range; the month is `ui.month`, shared with `/month`) and the button `Thêm` (name `Thêm giao dịch` / `Add transaction`).
  - `Figures`: a `dl` named `Tổng của danh sách` / `Totals of the list` (transactions:figures.label): `Chi` / `Spent` (red), `Thu` / `Received` (green) and `Khoản` / `Entries`. With a filter only `Khoản` shows (the month's totals are not the list's). A failed totals request shows `Không tải được tổng chi và thu của tháng này.` with Retry.
  - `Filters`: see `transactions-filters`.
  - `List`: see `transactions-list`.
  - `Dialog and delete`: see `transaction-dialog` and `transaction-delete-undo`.
  - `Pagination`: shown when there is more than one page of 20.
  - The composer is not on this page any more (it is on `Hôm nay`).
- **User Navigation Path:**
  1. Sign in as userA.
  2. Click link `Giao dịch` / `Transactions` in the main navigation. Wait for heading level 1 `Giao dịch` / `Transactions` (focusable, tabindex -1).
  3. Or open `/transactions` directly; filters can be preset through the query string.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/transactions`, optionally `?q=…&from=YYYY-MM-DD&to=YYYY-MM-DD&type=expense|income&walletId=<id>&categoryId=<id>&source=web|telegram|zalo|whatsapp|receipt&status=draft&page=N`.
  - Container: heading level 1 `Giao dịch` / `Transactions`; document title `Giao dịch · Finance Copilot`.
  - Primary action: role `button` `Thêm giao dịch` / `Add transaction` (aria-label; visible text `Thêm` / `Add`).
  - Month picker: buttons `Tháng trước` / `Previous month`, `Tháng sau` / `Next month` (common:month.*), label in an `output`.
  - Figures: role `definition` values inside the `dl` named `Tổng của danh sách`.
  - Pagination: role `navigation` `Chọn trang` / `Choose a page` (transactions:pagination).
  - State indicators: role `progressbar` `Đang tải…`; role `alert` with `Thử lại` / `Retry`.
- **Verification / Triage Notes:** needs a seeded user with wallets and categories. More than 20 transactions show pagination. A custom date range (the date chip) wins over the month picker. Tests: `client/src/features/transactions/TransactionsPage.test.tsx`. Unverified in a running app.

## Transaction filters
- **ID:** `transactions-filters`
- **Source Entry Points:**
  - UI: `client/src/features/transactions/TransactionFilters.tsx`; filter keys in `client/src/features/transactions/helpers.ts` (`FILTER_KEYS`: `q`, `from`, `to`, `type`, `walletId`, `categoryId`, `status`, `source`).
  - API / state: the values live in the URL query string (`useSearchParams` in `TransactionsPage.tsx`) and go to `GET /api/transactions`.
  - Bot: none.
- **Sub-features:**
  - `Search`: a search box `Tìm theo ghi chú` / `Search notes`; the request goes 300 ms after typing stops.
  - `Chips`: pill buttons `Chi và thu` / `Spending and income` (type), `Ví` / `Wallet`, `Danh mục` / `Category`, `Nguồn` / `Source`; each opens a menu of `menuitemradio` options with `Tất cả` / `All` first, and once set shows the chosen value instead of its name. The category menu is grouped by `Chi` / `Thu` and follows the type. The chips scroll sideways on a phone; the page never does.
  - `Date range`: chip `Khoảng ngày` / `Date range` (`aria-haspopup="dialog"`) opens two date fields `Từ ngày` / `From` and `Đến ngày` / `To` and `Theo tháng` / `By month` to go back to the month picker; once set it shows the range.
  - `Drafts`: toggle chip `Nháp ({n})` / `Drafts ({n})` (`aria-pressed`) sets `status=draft`.
  - `Clear`: `Xoá bộ lọc` / `Clear filters` resets the whole query string.
- **User Navigation Path:**
  1. Open `/transactions`.
  2. Find role `search` `Bộ lọc giao dịch` / `Transaction filters`.
  3. Type in the search box or open a chip and pick an option; the list and the URL update.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/transactions` (URL keys above).
  - Container: role `search` `Bộ lọc giao dịch` / `Transaction filters` (transactions:filters.label).
  - Inputs: role `searchbox` (or `textbox`) `Tìm theo ghi chú` / `Search notes`; chip buttons by their name (`aria-haspopup="menu"`, `aria-expanded`); menu options role `menuitemradio` with `aria-checked`; date fields by label `Từ ngày` / `Đến ngày`.
  - Primary action: role `button` `Xoá bộ lọc` / `Clear filters`; role `button` `Nháp ({n})` (`aria-pressed`).
- **Verification / Triage Notes:** a chip's name changes to the chosen value once set (for example `Ví` becomes `MoMo`). Changing a filter drops `page`. Unverified in a running app.

## Transaction list
- **ID:** `transactions-list`
- **Source Entry Points:**
  - UI: `client/src/features/transactions/TransactionList.tsx`; `client/src/features/dashboard/bits.tsx` (`SignedMoney`).
  - API / state: data from `GET /api/transactions` via `TransactionsPage.tsx`; the day nets from `GET /api/stats/daily`.
  - Bot: none.
- **Sub-features:**
  - `Days`: the list is grouped by Vietnamese calendar day: one `section` per day labelled by its h2 (`hôm nay`, `hôm qua` or the date) with the day's net beside it.
  - `Rows`: each row is a button that opens the edit dialog. Desktop: time, note (with a yellow `Nháp` / `Draft` tag on drafts), category · wallet, source mark, amount. Phone: two lines.
  - `Amount`: `−45.000 ₫` in red for spending and `+15.000.000 ₫` in green for income; the sign carries the type.
  - `Empty states`: no transactions yet, or none matching the filters.
- **User Navigation Path:**
  1. Open `/transactions`.
  2. Find role `region` `Danh sách giao dịch` / `Transaction list`.
  3. Click a row to edit it (and delete it from the dialog).
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/transactions`
  - Container: role `region` `Danh sách giao dịch` / `Transaction list` (transactions:listLabel); inside it role `region` per day named by its h2.
  - Rows: role `button` named by the row's text (note, category, wallet, amount); there are no per-row edit or delete icon buttons any more.
  - State indicators: tag text `Nháp` / `Draft`.
- **Verification / Triage Notes:** scope a row by its day region when two rows share a note. Unverified in a running app.

## Transaction add/edit dialog
- **ID:** `transaction-dialog`
- **Source Entry Points:**
  - UI: `client/src/features/transactions/TransactionDialog.tsx`; opened from `client/src/features/transactions/TransactionsPage.tsx` (add, edit with delete) and from `client/src/components/QuickAdd.tsx` (full form, preview parts). Helpers in `client/src/features/transactions/helpers.ts` (`parseAmount`, `toDateTimeInput`, `fromDateTimeInput`).
  - API / state: `POST /api/transactions` (add), `PATCH /api/transactions/:id` (edit) through `transactionsApi.ts`; `server/src/routes/transactions.js` `createBody` and `updateBody`.
  - Bot: none.
- **Sub-features:**
  - `Add mode`: title `Thêm giao dịch` / `Add transaction`, submit `Lưu` / `Save`. Opened with `Thêm` on `/transactions`, or from the composer with `Mở form đầy đủ` / Shift+Enter.
  - `Edit mode`: title `Sửa giao dịch` / `Edit transaction`, submit `Lưu` / `Save`, and `Xoá` / `Delete` (red, left) that deletes with Undo (see `transaction-delete-undo`). Opened by clicking a row.
  - `Quick-add line mode`: title `Sửa dòng thêm nhanh` / `Edit quick-add line`, submit `Áp dụng` / `Apply`; changes one preview line, saves nothing.
  - `Fields`: `Loại` / `Type` (radios `Chi`, `Thu`; changing it clears the category), `Số tiền (₫)` / `Amount (₫)` (accepts `45000`, `45k`, `1.5tr`, `1tr5`, `150.000`; at most 10^13 ₫; focused on open), `Danh mục` / `Category` and `Ví` / `Wallet` (native selects), `Thời gian` / `Date and time` (`datetime-local`, Vietnam time), `Ghi chú` / `Note` (≤ 200). Where it came from is shown, not editable.
  - `Validation`: errors show after the first submit; focus goes to the first wrong field; a server error is an `Alert` inside the dialog.
- **User Navigation Path:**
  1. Open `/transactions`.
  2. Click `Thêm giao dịch` / `Add transaction`, or a row → wait for role `dialog` named `Thêm giao dịch` or `Sửa giao dịch`.
  3. Fill the fields, click `Lưu` / `Save`.
- **Shortcuts:** Enter submits (native form), Escape closes. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/transactions` (also over `/` from the composer).
  - Container: role `dialog` named `Thêm giao dịch` / `Add transaction`, `Sửa giao dịch` / `Edit transaction` or `Sửa dòng thêm nhanh` / `Edit quick-add line`.
  - Primary action: role `button` `Lưu` / `Save` or `Áp dụng` / `Apply`; `Huỷ` / `Cancel`; edit only: `Xoá` / `Delete` (transactions:dialog.delete).
  - Inputs: role `radiogroup` `Loại` / `Type` (`#transaction-type-label`), `[name="amount"]`, `[name="categoryId"]`, `[name="walletId"]`, `[name="occurredAt"]`, `[name="note"]`.
- **Verification / Triage Notes:** required labels carry `*`, so match with a regex or `[name=…]`. Selects are native: use `selectOption`. Unverified in a running app.

## Transaction delete and undo
- **ID:** `transaction-delete-undo`
- **Source Entry Points:**
  - UI: `client/src/features/transactions/TransactionsPage.tsx` (`remove`, `undo`, `closeUndo`, the `Snackbar`), `client/src/features/transactions/TransactionDialog.tsx` (the `Xoá` button)
  - API / state: `DELETE /api/transactions/:id` (soft delete) and `POST /api/transactions/:id/restore`; `server/src/services/transactions.js` (`deleteTransaction`, `restoreTransaction`).
  - Bot: none.
- **Sub-features:**
  - `Delete`: `Xoá` / `Delete` in the edit dialog closes it and deletes at once, with no confirm dialog.
  - `Undo snackbar`: `Đã xoá “{note}”` / `Deleted “{note}”` (or `Đã xoá giao dịch` / `Transaction deleted` without a note) with `Hoàn tác` / `Undo`; 8 s; focus moves to Undo, and back to the h1 if the snackbar closes while Undo has it.
  - `Restore`: Undo calls restore and shows `Đã khôi phục giao dịch` / `Transaction restored`.
- **User Navigation Path:**
  1. Open `/transactions`, click a row → dialog `Sửa giao dịch`.
  2. Click `Xoá` / `Delete` → the row leaves and the snackbar shows.
  3. Click `Hoàn tác` / `Undo` within 8 s → the row returns.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/transactions`
  - Primary action: role `button` `Xoá` / `Delete` inside the dialog; role `button` `Hoàn tác` / `Undo` in the page snackbar.
- **Verification / Triage Notes:** only the latest deletion can be undone. The snackbar sits above the bottom tabs on phones (`bottom: 80`). Unverified in a running app.

## Tháng page (Month, `/month`)
- **ID:** `month-page` (replaces `budgets-page` and the old dashboard charts)
- **Source Entry Points:**
  - UI: `client/src/features/month/MonthPage.tsx` (route `/month` in `client/src/features/month/routes.tsx`, lazy), `client/src/features/month/MonthChart.tsx`, `client/src/features/month/BudgetTable.tsx`, `client/src/features/month/monthMath.ts` (`cumulative`, `projection`, `overSince`, `ticks`, `shortMoney`, `daysInMonth`), `client/src/features/budgets/BudgetDialog.tsx` (see `budget-dialog`), `client/src/features/dashboard/sameDays.ts`, `client/src/components/MonthPicker.tsx`, `client/src/components/ConfirmDialog.tsx`
  - API / state: `GET /api/stats/summary?month=`, `GET /api/stats/daily?month=` (the month and the month before), `GET /api/stats/by-category?month=&type=expense`, `client/src/features/budgets/budgetsApi.ts` (`GET /api/budgets?month=`, `POST /api/budgets`, `PATCH /api/budgets/:id`, `DELETE /api/budgets/:id`, `POST /api/budgets/copy`); `server/src/routes/stats.js`, `server/src/routes/budgets.js`, `server/src/services/budgets.js`
  - Bot: `/month`, `/dubao` and `/ngansach` work on the same data (see `bot-reports`).
- **Sub-features:**
  - `Header`: h1 `Tháng {m}, {y}` / `{Month} {y}` (month:heading), the month picker's arrows (its label is visually hidden, the h1 names the month), `Chép hạn mức tháng {m}` / `Copy {Month}'s limits` (`POST /api/budgets/copy` from the month before; snackbar `budgets:copied` or `budgets:nothingToCopy`) and `Thêm hạn mức` / `Add limit` (opens `budget-dialog`).
  - `Lead sentence`: `Đến hôm nay bạn đã chi {amount}, nhiều hơn cùng kỳ tháng trước {diff} ({percent}%).` for the current month (same days, the rule of `sameDays`), whole month against whole month otherwise; `Chưa có khoản thu chi nào trong tháng {m}.` when empty.
  - `Figures`: a `dl` with `Thu` / `Income` (green), `Chi` / `Spent` (red), `Còn lại` / `Left` (red when below 0).
  - `Chart`: a `figure` with a legend (this month, the month before dashed, `Theo đà này` / `At this pace` dotted, `Hạn mức` / `Limit` dashed red), an `aria-hidden` SVG of the running total by day with gridlines and a `hôm nay` marker, and a visually hidden figcaption that says it in words (month:chart.summary, summaryLimit, summaryPace).
  - `Callouts` (beside the chart on a desktop): h3 `Theo đà này` / `At this pace` with the projection (`Nếu cứ tiêu như {n} ngày qua, … chạm hạn mức vào khoảng {date} …`, or `Bạn đã vượt hạn mức cả tháng từ ngày {date}.`), and h3 `Tuần chi nhiều nhất` / `Biggest spending week` with `Tuần {n} ({from}–{to}/{m}): {amount}`.
  - `Limits by category`: a `section` and a `table` (ARIA grid of `row`, `columnheader`, `rowheader`, `cell`) labelled `Hạn mức theo danh mục` / `Limits by category`, columns `Danh mục`, `Đã chi`, `Hạn mức`, `Còn lại`; the first row is `Cả tháng` / `Whole month` (the overall limit), then one row per expense category with its colour dot and a 5 px bar with a tick at the expected pace (`Vạch dọc = dự kiến đến hôm nay`). State: `còn {amount}`, `còn {amount} · sắp hết`, or `Vượt {amount}` in red with an icon.
  - `Inline limit edit`: a row without a limit has `Đặt hạn mức` (name `Đặt hạn mức {name}` / `Set limit {name}`); a row with one shows its amount as a button `{amount}, sửa hạn mức {name}` / `{amount}, edit limit {name}`. Either turns the row into a form with the textbox `Hạn mức {name} (₫)`, `Lưu` / `Save`, `Huỷ` / `Cancel` and the trash button `Xoá hạn mức {name}` / `Delete limit {name}` (asks first). Validation `budgets:validation.limit` / `limitMax` shows in a `role="alert"` line.
  - `Load error`: one `Alert` `Không tải được số liệu của tháng này.` with `Thử lại` / `Retry` that refetches every query (BUG-022, BUG-015).
- **User Navigation Path:**
  1. Sign in as userA → click link `Tháng` / `Month` in the main navigation (or open `/month`, or the old `/budgets`).
  2. Wait for heading level 1 `Tháng {m}, {y}` (for example `Tháng 11, 2026`).
  3. Optional: `Tháng trước` / `Previous month`, `Tháng sau` / `Next month`.
  4. In the table `Hạn mức theo danh mục`, click `Đặt hạn mức Ăn uống`, type `2tr`, click `Lưu`.
- **Shortcuts:** Enter saves an inline limit (the row is a form); Escape is not bound. **Bot commands:** none on this page.
- **Programmatic Selectors:**
  - Route: `/month`
  - Container: heading level 1 `Tháng {m}, {y}` / `{Month} {y}` (month:heading); document title `Tháng {m}, {y} · Finance Copilot`.
  - Primary actions: role `button` `Chép hạn mức tháng {m}` / `Copy {Month}'s limits` (loading state while posting); role `button` `Thêm hạn mức` / `Add limit`.
  - Chart: role `figure` (the SVG is hidden; read the figcaption); callouts by role `heading` level 3 `Theo đà này` / `At this pace`, `Tuần chi nhiều nhất` / `Biggest spending week`.
  - Limits: role `region` and role `table` named `Hạn mức theo danh mục` / `Limits by category`; rows by role `row` with a `rowheader` (category name or `Cả tháng`); buttons `Đặt hạn mức {name}`, `{amount}, sửa hạn mức {name}`, `Xoá hạn mức {name}`; input role `textbox` `Hạn mức {name} (₫)`.
  - State indicators: role `status` `Đang tải…` (skeletons) while loading; role `alert` with `Thử lại`; the delete dialog `Xoá hạn mức?` / `Delete limit?`.
- **Verification / Triage Notes:** the month is `ui.month`, shared with `/transactions`. The projection (`projection()` in `monthMath.ts`) is tested against the server's `pace()` fixture (TC-F14-33, `monthMath.test.ts`). The page must not scroll sideways at 360/390 px (the figcaption uses plain px for its hiding). Tests: `client/src/features/month/MonthPage.test.tsx`. Unverified in a running app.

## Budget dialog (add a limit)
- **ID:** `budget-dialog`
- **Source Entry Points:**
  - UI: `client/src/features/budgets/BudgetDialog.tsx` (opened by `Thêm hạn mức` on `client/src/features/month/MonthPage.tsx`), helpers `client/src/features/transactions/helpers.ts` (`parseAmount`, `formatNumber`, `isOverMax`, `MAX_MONEY`)
  - API / state: `POST /api/budgets` (`client/src/features/budgets/budgetsApi.ts`, `server/src/routes/budgets.js`)
  - Bot: none
- **Sub-features:**
  - Pick the overall limit or an expense category without a limit this month (taken ones are left out), and enter the limit; the bot's shortcuts work (`2tr`, `500k`, `2.000.000`), reformatted on blur with `= <money>` under it.
  - Editing a limit happens inline in the table on `/month`, not in this dialog.
  - Validation after the first Save: above 0 and at most MAX_MONEY; `BUDGET_EXISTS` (409) shows in an alert.
- **User Navigation Path:**
  1. Open `/month`.
  2. Click `Thêm hạn mức` / `Add limit` → dialog `Thêm hạn mức` / `Add limit` (budgets:dialog.addTitle).
  3. Pick the category, type the limit, click `Lưu` / `Save`.
- **Shortcuts:** Enter submits, Escape closes. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/month` (dialog, no own route)
  - Container: role `dialog` `Thêm hạn mức` / `Add limit`.
  - Inputs: native select `Danh mục` / `Category` (`[name="categoryId"]`; first option `Tổng chi tiêu (mọi danh mục)` / `All spending (every category)`, value `overall`); role `textbox` `Hạn mức (₫)` / `Limit (₫)` (`[name="limit"]`).
  - Primary action: role `button` `Lưu` / `Save`; `Huỷ` / `Cancel`.
  - State indicators: helper `Ví dụ: 2tr, 500k hoặc 2.000.000`; snackbar `budgets:saved`.
- **Verification / Triage Notes:** the dialog adds to the month in `ui.month`. Use `selectOption` on the native select. Unverified in a running app.

## Wallets page
- **ID:** `wallets-page`
- **Source Entry Points:**
  - UI: `client/src/features/wallets/WalletsPage.tsx` (route in `client/src/features/wallets/routes.tsx`; nav item in `client/src/components/navItems.tsx`)
  - API / state: `client/src/features/wallets/walletsApi.ts` (tag `Wallet`), `server/src/routes/wallets.js`, `server/src/services/wallets.js`
  - Bot: none here (the bot parser reads `defaultWalletId` and wallet aliases: `server/src/bot/parser.js`)
- **Sub-features:**
  - `Total`: `Tổng trong {n} ví` / `Total in {n} wallet(s)` and the big sum of the active wallets; with a credit card in debt, `Đã trừ {amount} dư nợ thẻ tín dụng.`
  - `Rows`: a list `Ví` / `Wallets`; each wallet is one button row (name, `Mặc định` / `Default` tag on the default wallet, balance in red below 0, type and `dư nợ` for a credit card in debt) that opens the edit dialog.
  - `Archived`: a toggle `Đã lưu trữ ({n})` / `Archived ({n})` (`aria-expanded`) shows the list `Đã lưu trữ` / `Archived` (`#archived-wallets`).
  - `Add / edit / archive / delete`: all in `WalletDialog` (see `wallet-dialog`). Delete asks first; `WALLET_IN_USE` (409) shows as a snackbar.
- **User Navigation Path:**
  1. Sign in as userA → click link `Ví` / `Wallets` in the main navigation (a phone tab too).
  2. Wait for heading level 1 `Ví` / `Wallets`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/wallets`
  - Container: heading level 1 `Ví` / `Wallets` (wallets:title); document title `Ví · Finance Copilot`; role `list` `Ví` / `Wallets`, rows role `button` whose name starts with the wallet name (`/^Tiền mặt/`).
  - Primary action: role `button` `Thêm ví` / `Add wallet` (wallets:add).
  - Archived: role `button` `Đã lưu trữ ({n})`; role `list` `Đã lưu trữ` / `Archived`.
  - Delete confirm dialog: role `dialog` `Xoá ví?` / `Delete wallet?`, buttons `Huỷ` / `Cancel` and `Xoá` / `Delete`.
  - State indicators: role `progressbar` `Đang tải…`; role `alert` `Không tải được danh sách ví.` with `Thử lại`; empty text `Bạn chưa có ví nào` / `You have no wallets yet`; snackbar `Đã xoá ví` / `Wallet deleted`.
- **Verification / Triage Notes:** a fresh user has one wallet (`Tiền mặt` / `Cash`). The list is fetched with `includeArchived=true`. Tests: `client/src/features/wallets/WalletsPage.test.tsx`, `client/e2e/wallets-categories.spec.ts`. Unverified in a running app.

## Wallet dialog (add / edit)
- **ID:** `wallet-dialog`
- **Source Entry Points:**
  - UI: `client/src/features/wallets/WalletDialog.tsx`, with the chip input `client/src/features/categories/KeywordInput.tsx` and helpers `client/src/features/categories/helpers.ts`
  - API / state: `POST /api/wallets`, `PATCH /api/wallets/:id` (also `{archived}`), `DELETE /api/wallets/:id` (`client/src/features/wallets/walletsApi.ts`, `server/src/routes/wallets.js`, `server/src/services/wallets.js`)
  - Bot: none
- **Sub-features:**
  - Add / edit: the same form; edit pre-fills it.
  - Validation: name 1 to 40 characters; opening balance a whole number within ±MAX_MONEY; a negative balance only for type credit (BUG-038). The first invalid field gets focus.
  - Aliases: chip input of bot short names, normalised to lower case without diacritics.
  - Edit only: `Lưu trữ` / `Archive` (or `Bỏ lưu trữ` / `Unarchive`) and `Xoá` / `Delete` (red), with the wallet name in their accessible names. Archiving or deleting the default wallet clears it on the server and in the session (`forgetIfDefault`).
- **User Navigation Path:**
  1. Open `/wallets`.
  2. Add: click `Thêm ví` / `Add wallet`. Edit: click the wallet's row.
  3. Wait for the dialog `Thêm ví` / `Add wallet` or `Sửa ví` / `Edit wallet`.
- **Shortcuts:** Enter in the alias field adds a chip; elsewhere Enter submits; Escape closes. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/wallets` (dialog, no own route)
  - Container: role `dialog`, name `Thêm ví` / `Add wallet` or `Sửa ví` / `Edit wallet`.
  - Primary action: role `button` `Lưu` / `Save` (wallets:save); `Huỷ` / `Cancel`; edit only: role `button` `Lưu trữ ví {name}` / `Archive wallet {name}` or `Bỏ lưu trữ ví {name}` / `Unarchive wallet {name}`, and `Xoá ví {name}` / `Delete wallet {name}` (wallets:actions.*; visible text `Lưu trữ`, `Bỏ lưu trữ`, `Xoá`).
  - Inputs: role `textbox` `Tên ví` / `Wallet name` (`[name="name"]`); role `radiogroup` `Loại ví` / `Wallet type` (`#wallet-type-label`) with radios `Tiền mặt`, `Ngân hàng`, `Ví điện tử`, `Thẻ tín dụng`; role `textbox` `Số dư ban đầu (₫)` / `Opening balance (₫)` (`[name="initialBalance"]`); role `combobox` `Tên gọi tắt cho bot` / `Short names for the bot` (inner `[name="keywords"]`).
  - State indicators: field errors (wallets:validation.*); server error role `alert`; snackbar `Đã lưu ví` / `Wallet saved`.
- **Verification / Triage Notes:** `[name="keywords"]` is shared with the category dialog; scope it to the open dialog. Unverified in a running app.

## Copilot dock
- **ID:** `copilot-dock` (was `assistant-drawer`)
- **Source Entry Points:**
  - UI: `client/src/features/assistant/AssistantDrawer.tsx` (mounted once in `client/src/components/AppLayout.tsx`, so it stays while the user moves between pages), `client/src/features/assistant/Mascot.tsx`, `client/src/features/assistant/CaptureCard.tsx`, `client/src/features/assistant/ActionCard.tsx` (the confirm card and the delete undo); open state in `client/src/app/uiSlice.ts` (`assistantOpened`, `assistantClosed`, `assistantAsked`). `AssistantButton.tsx` is no longer rendered.
  - API / state: `client/src/features/assistant/assistantApi.ts` (`getThread`, `chat`, `clearThread`, `confirmAction`, `cancelAction`), `client/src/features/dashboard/noticesApi.ts` (the unread badge), `server/src/routes/assistant.js` (`POST /api/assistant/chat`, `GET` and `DELETE /api/assistant/thread`, `POST /api/assistant/actions/:id/confirm` and `/cancel`), `server/src/services/agent.js`, `server/src/services/pendingActions.js`
  - Bot: the same questions in Telegram and Zalo (`/hoi`), see the bot sections.
- **Sub-features:**
  - `Mascot`: a button in the bottom-right corner of every signed-in page (above the phone tabs), named `Hỏi Copilot` / `Ask Copilot` (assistant:open); the eyes blink unless the user asked for less motion. A yellow `1` badge shows a Copilot note the user has not seen since (described by `Có 1 thông báo mới` / `1 new notice`). Until the user opens Copilot once, a teaser `Hỏi Copilot về chi tiêu` sits beside it with a close button `Ẩn lời nhắc` / `Hide the tip` (remembered in localStorage).
  - `Panel`: role `dialog` labelled by its title `Finance Copilot` (assistant:title), subtitle `trả lời từ số liệu của bạn`, and the buttons `Xoá cuộc trò chuyện` / `Clear the conversation`, `Thu nhỏ` / `Minimize`, `Đóng` / `Close`. Desktop: a 408 px panel in the corner, not modal; the page stays usable beside it. Phone: a modal sheet under the top bar over a scrim; focus is trapped; a tap on the scrim minimizes.
  - `Minimize and close`: minimize hides the panel but keeps the chat (the draft text, a pending answer, the scroll); Đóng unmounts it, so the next open loads the thread again. Focus returns to what opened Copilot, else the mascot. Logging out closes it.
  - `Thread`: role `log` `Cuộc trò chuyện` / `Conversation`; an empty chat greets (`Chào bạn. Hỏi mình bất cứ điều gì về tiền của bạn, hoặc gõ một khoản như “phở 45k” để ghi luôn.`) and offers four starters in a group `Câu hỏi gợi ý` / `Suggested questions`. Each answer has a badge `Theo mẫu` / `Template` or `AI · Haiku`, its facts behind `Số liệu` / `Figures`, a sources line, and follow-ups `Hỏi tiếp` / `Ask next` or ask-back options `Chọn một ý` / `Pick one` under the newest one. The answer is in the language of the question (T88, §2.14.1).
  - `Footer`: `Trả lời do Claude (Anthropic) tạo từ số liệu của bạn.` / `Answers are made by Claude (Anthropic) from your own figures.` (assistant:claude; not shown while the model is off) and `Còn {n} câu hỏi hôm nay` / `{n} questions left today`. There is no model picker and no consent dialog (T91).
  - `Capture card`: money typed in the chat (`phở 45k`) is answered with a group `Giao dịch từ câu này` / `Transactions from this message`: the amount, category, wallet and date chips, the double-check lines, and `Lưu` / `Save` (one transaction per line, then `Đã lưu giao dịch: {n}`). Without a wallet or category it says so and Save stays off.
  - `Confirm card (T69)`: a change the model proposed and the server checked comes as a group `Đề xuất của Copilot` / `Copilot's suggestion` with `Đồng ý` / `Yes` (name `Đồng ý: <summary>` / `Yes, do this: <summary>`) and `Không` / `No` (name `Không, giữ nguyên: <summary>` / `No, keep it as it is: <summary>`); results `Đã xong.`, `Đã huỷ, không có gì thay đổi.`, `Thao tác này đã hết hạn hoặc không còn hiệu lực.` (404), `Thao tác này đã được xử lý rồi.` (409). A confirmed delete shows `Đã xoá giao dịch` with `Hoàn tác` / `Undo` for 8 s. A free change request needs a leading `?` or `/hoi`.
  - `Links out`: a budget tip answer has `Đặt hạn mức ở trang Tháng` / `Set a limit on the Month page` to `/month`; the model-off line for a user who turned Copilot off links `Bật lại trong Cài đặt` / `Turn it on in Settings` to `/settings#copilot`. On a phone a link minimizes the sheet; on a desktop the panel stays.
  - `Model off (T64)`: `Trợ lý AI đang tắt, chỉ trả lời theo mẫu` (the user's own switch) or `Trợ lý AI đang tạm tắt, chỉ trả lời theo mẫu` (admin switch, `ASSISTANT_ENABLED`, no key). Questions are still sent.
  - `Cap, Stop and errors`: at 0 left the input says `Hôm nay bạn đã hỏi đủ 30 câu, mai hỏi tiếp nhé` and `Lệnh /today và /month trong Telegram và Zalo vẫn dùng được.`; while answering, `Dừng` / `Stop` cancels and puts the question back; `Trợ lý đang bận bảo trì, thử lại sau` or `Trợ lý đang trả lời nhiều người, thử lại sau vài giây` with `Thử lại` / `Try again` and `Trang Hôm nay và Giao dịch vẫn hiện số liệu của bạn.`
  - `Opened by`: the mascot, the `/` key, and the composer's question chip (which sends its text once the thread has loaded).
- **User Navigation Path:**
  1. Sign in as userA → any page.
  2. Click the button `Hỏi Copilot` / `Ask Copilot` in the bottom-right corner, or press `/`.
  3. Wait for role `dialog` `Finance Copilot`; type in `Câu hỏi của bạn` / `Your question`, press Enter.
  4. Press Escape (or `Thu nhỏ`) to minimize; move to another page and open it again: the chat is still there.
- **Shortcuts:** `/` opens Copilot (not while typing in a field or while another modal dialog has focus; no Ctrl/Meta/Alt). In the panel: Enter sends, Shift+Enter adds a line, Escape minimizes. **Bot commands:** none here.
- **Programmatic Selectors:**
  - Route: none (it floats over every signed-in page).
  - Mascot: role `button` `Hỏi Copilot` / `Ask Copilot`; teaser close role `button` `Ẩn lời nhắc` / `Hide the tip`.
  - Container: role `dialog` named `Finance Copilot`; thread role `log` `Cuộc trò chuyện` / `Conversation`.
  - Inputs: role `textbox` `Câu hỏi của bạn` / `Your question` (assistant:input.label); role `button` `Gửi` / `Send`; `Thu nhỏ` / `Minimize`; `Đóng` / `Close`; `Xoá cuộc trò chuyện` / `Clear the conversation`; `Dừng` / `Stop`; groups `Câu hỏi gợi ý`, `Hỏi tiếp`, `Chọn một ý`, `Giao dịch từ câu này`, `Đề xuất của Copilot`.
  - State indicators: `Còn {n} câu hỏi hôm nay`; the model-off line; the error bubbles with `Thử lại`; a hidden `status` that announces `Copilot trả lời: …` once per answer.
- **Verification / Triage Notes:** needs a logged-in user and an agent stub (the end-to-end server stubs it). With `ASSISTANT_ENABLED` unset `ai.on` is false, so the "for now" line shows and the badge is `Theo mẫu`. The panel is hidden (not removed) while minimized, so query by role, which skips hidden nodes. Tests: `client/src/features/assistant/AssistantDrawer.test.tsx`, `client/e2e/assistant.spec.ts` (TC-F17-23, TC-F18-50, TC-F17-90). Unverified in a running app.

## Settings page
- **ID:** `settings-page`
- **Source Entry Points:**
  - UI: `client/src/features/settings/SettingsPage.tsx` (route in `client/src/features/settings/routes.tsx`), `client/src/features/settings/Section.tsx`, `client/src/features/settings/useLogOut.ts`
  - API / state: `client/src/features/settings/settingsApi.ts`, `client/src/features/settings/useSaveProfile.ts`, `client/src/auth/usersApi.ts` (`PATCH /users/me`), `server/src/routes/users.js`, `server/src/routes/sessions.js`
  - Bot: none
- **Sub-features:**
  - `Sections in page order` (each a `section` with an h2 and an anchor id): `#profile` `Hồ sơ` / `Profile`, `#chats` `Kết nối chat` / `Linked chats`, `#categories` `Danh mục` / `Categories`, `#reminders` `Nhắc nhở` / `Reminders`, `#copilot` `Copilot`, `#appearance` `Giao diện` / `Appearance`, `#security` `Bảo mật` / `Security` (password and devices). Each part saves on its own.
  - `Sub-nav`: a `nav` `Mục cài đặt` / `Settings sections` with one anchor link per section and a `Đăng xuất` / `Log out` button (the same log out as the account menu). Desktop (≥ lg): sticky beside the sections, the section in view marked with `aria-current="true"` and the highlighter (scroll-spy). Phone: a row under the title that scrolls sideways.
  - `Anchors`: opening `/settings#chats` (or any id above) scrolls to that section and marks it current; a sub-nav click moves focus to the section's h2 and replaces the hash.
- **User Navigation Path:**
  1. Desktop: click link `Cài đặt` / `Settings` at the foot of the rail. Either size: open the account menu and click `Cài đặt`. Or open `/settings`.
  2. Wait for heading level 1 `Cài đặt` / `Settings`.
  3. Click a sub-nav link (for example `Kết nối chat`) or open `/settings#chats`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings`, `/settings#profile|chats|categories|reminders|copilot|appearance|security`
  - Container: heading level 1 `Cài đặt` / `Settings` (settings:title); document title `Cài đặt · Finance Copilot`; role `navigation` `Mục cài đặt` / `Settings sections`.
  - Sub-nav: role `link` per section (settings:nav.*), current one `[aria-current="true"]`; role `button` `Đăng xuất` / `Log out`.
  - Sections: role `region` named by each h2.
- **Verification / Triage Notes:** the scroll-spy needs `IntersectionObserver` (absent in jsdom, so unit tests see the hash rule only). Tests: `client/src/features/settings/SettingsPage.test.tsx`, `ChatLinks.test.tsx`, `CategoriesSection.test.tsx`, `client/e2e/settings.spec.ts`. Unverified in a running app.

## Settings: profile
- **ID:** `settings-profile`
- **Source Entry Points:**
  - UI: `client/src/features/settings/ProfileForm.tsx`, `client/src/features/settings/useSaveProfile.ts`
  - API / state: `client/src/auth/usersApi.ts` (`PATCH /users/me`), `server/src/routes/users.js`, `client/src/features/wallets/walletsApi.ts` (wallet options)
  - Bot: none (the default wallet is what the bots and the composer use when no wallet is named)
- **Sub-features:**
  - `Signed-in line` under the heading: `Đăng nhập bằng {email}` / `Signed in as {email}`.
  - `Name`: 1 to 60 characters, validated on submit.
  - `Default wallet`: a native select with `Không chọn` / `None`; help `Bot và thêm nhanh dùng ví này khi bạn không ghi tên ví`.
- **User Navigation Path:**
  1. Open `/settings#profile`.
  2. Edit `Họ tên` / `Name` and/or `Ví mặc định` / `Default wallet`.
  3. Click `Lưu hồ sơ` / `Save profile` → snackbar `Đã lưu hồ sơ` / `Profile saved`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#profile`
  - Container: role `region` `Hồ sơ` / `Profile` (`#profile`), holding role `form` `Hồ sơ` / `Profile`.
  - Primary action: role `button` `Lưu hồ sơ` / `Save profile` (`type=submit`).
  - Inputs: `[name="name"]` role `textbox` `Họ tên` / `Name`; `[name="defaultWalletId"]` role `combobox` (native select) `Ví mặc định` / `Default wallet`.
  - State indicators: `Họ tên từ 1 đến 60 ký tự`; server error `alert`; snackbar `Đã lưu hồ sơ`.
- **Verification / Triage Notes:** after save, the new name shows in the account block at once. Unverified in a running app.

## Settings: linked chats
- **ID:** `settings-chats` (was `bot-link-card` and the list of `bot-linked-accounts`)
- **Source Entry Points:**
  - UI: `client/src/features/bot/LinkCard.tsx` (`ChatLinks`, rendered by `SettingsPage.tsx`), `client/src/features/bot/qrCode.ts`, `client/src/components/ChatLogo.tsx`, `client/src/features/settings/useUnlink.tsx`, `client/src/components/ConfirmDialog.tsx`
  - API / state: `client/src/features/bot/botApi.ts` (`getChatLinks`, polled every 5 s while a code is live; `createLinkCode`; `deleteChatLink`), `server/src/routes/chatLinks.js` (`GET /api/chat-links`, `POST /api/chat-links/code`, limit 5 per 10 minutes, `DELETE /api/chat-links/:id`), `server/src/services/chatLinks.js`. The list refetches when the section mounts.
  - Bot: the bot redeems the code: `/link CODE` and the Telegram / WhatsApp deep links (see `bot-linking`). An unlinked chat is told to open `<APP_URL>/settings#chats`.
- **Sub-features:**
  - `Intro`: `Nhắn “phở 45k” hoặc gửi ảnh hoá đơn cho Finance Copilot trong app chat bạn hay dùng. …` (settings:chats.intro).
  - `One row per app`, in the order Telegram, Zalo, WhatsApp (one row per linked chat when an app has several): logo, name and status. Not linked: `Chưa liên kết` / `Not linked` and a button `Liên kết {app}` / `Link {app}`. Linked: `Đã liên kết với {name} từ {date}` / `Linked to {name} since {date}` and `Huỷ liên kết` / `Unlink` (name `Huỷ liên kết {name}` / `Unlink {name}`), which asks first (`Huỷ liên kết?` / `Unlink?`).
  - `The slip`: `Liên kết {app}` makes a one-time code (`POST /chat-links/code`) and opens a slip under the row: `Gửi mã này cho Finance Copilot trên {app}`, the code, `hết hạn sau m:ss` (role `timer`), `Mở {app}` (Telegram and WhatsApp links carry the code; Zalo's button `Chép mã & mở Zalo` also copies `/link CODE`), `Chép mã` / `Copy code`, the steps line, `Hoặc tự gửi tin nhắn: /link CODE`, and the QR of the same link. One live code serves every app: another app's button moves the slip. An expired code shows `Mã đã hết hạn. Hãy tạo mã mới.` and `Tạo mã mới` / `Create a new code`.
  - `Linked ✓`: when the 5 s check finds a chat link made while the code was valid, a `status` says `Đã liên kết ✓ {name}` / `Linked ✓ {name}`.
  - `Not you?` notices: see `settings-claim-notice`.
- **User Navigation Path:**
  1. Open `/settings#chats` (or the sub-nav link `Kết nối chat`).
  2. Click `Liên kết Telegram` / `Link Telegram` → the slip with the code and `hết hạn sau …`.
  3. Click `Mở Telegram` (or send `/link CODE` in the chat) → after the bot redeems it, `Đã liên kết ✓ …`.
- **Shortcuts:** none. **Bot commands:** `/link CODE`, `/start CODE`.
- **Programmatic Selectors:**
  - Route: `/settings#chats`
  - Container: role `region` `Kết nối chat` / `Linked chats` (`#chats`); role `list` of the same name.
  - Primary action: role `button` `Liên kết Telegram` / `Link Telegram` (settings:chats.link with `{app}`); after linking role `button` `Huỷ liên kết {name}` / `Unlink {name}` (bot:accounts.unlink).
  - Slip: role `timer` (countdown); role `link` `Mở Telegram` / `Open Telegram`, `Mở WhatsApp` / `Open WhatsApp`, `Chép mã & mở Zalo` / `Copy & open Zalo`; role `button` `Chép mã` / `Copy code`; role `img` `Mã QR mở {app} với mã liên kết` (or `Mã QR mở bot Zalo`); role `status` for the copy result (`Đã chép /link CODE`) and for `Đã liên kết ✓ …`.
  - Dialog: role `dialog` `Huỷ liên kết?` / `Unlink?`, buttons `Huỷ` / `Cancel` and `Huỷ liên kết` / `Unlink`.
  - State indicators: `Đang tải các chat đã liên kết…`; error `Không tải được danh sách tài khoản.` with `Thử lại`; `RATE_LIMITED` after 5 codes in 10 minutes.
- **Verification / Triage Notes:** the open links and QR appear only for apps the server has settings for. Redeeming needs a bot (or a test that inserts a chat link inside the code window) and takes up to 5 s to show. The Zalo copy needs the Clipboard API. The `/link?t=` claim page lands here after Confirm or Cancel. Tests: `client/src/features/settings/ChatLinks.test.tsx`. Unverified in a running app.

## Settings: "Not you?" notice
- **ID:** `settings-claim-notice` (was the notice part of `bot-linked-accounts`)
- **Source Entry Points:**
  - UI: `client/src/features/bot/LinkedAccounts.tsx` (`ClaimNotices`, rendered at the top of `settings-chats`)
  - API / state: `client/src/features/link/linkApi.ts` (`dismissClaimNotice`: `PATCH /api/chat-links/:id/claim-notice`), `client/src/features/bot/botApi.ts` (`deleteChatLink`), `server/src/routes/chatLinks.js`
  - Bot: none
- **Sub-features:**
  - For each chat linked from a claim link (`viaClaim`) and not yet dismissed: a warning `Chat mới được liên kết từ đường link chat: … Không phải bạn?` (link:notice.text) with a close button and `Huỷ liên kết` / `Unlink`.
  - After a button the notice leaves and focus goes back to the section heading.
- **User Navigation Path:**
  1. Link a chat with `/link?t=<token>` and Confirm → `/settings#chats` shows the notice.
  2. Click the close button or `Huỷ liên kết`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#chats`
  - Container: role `group` named by its sentence.
  - Buttons: `Đóng thông báo về {name}` / `Dismiss notice for {name}` (link:notice.dismiss); `Huỷ liên kết {name}` / `Unlink {name}` (the same name as the row's button, so scope by the `group`).
- **Verification / Triage Notes:** seed a chat link with `viaClaim: true` and no `claimNoticeDismissedAt`. Unverified in a running app.

## Settings: categories
- **ID:** `settings-categories` (was `categories-page`)
- **Source Entry Points:**
  - UI: `client/src/features/settings/CategoriesSection.tsx`, `client/src/features/categories/CategoryDialog.tsx` (see `category-dialog`), `client/src/features/categories/helpers.ts`
  - API / state: `client/src/features/categories/categoriesApi.ts` (tag `Category`; delete also invalidates `Transaction` and `Stats`), `server/src/routes/categories.js`, `server/src/services/categories.js`
  - Bot: none here (category names and keywords feed the bot parser)
- **Sub-features:**
  - `Type switch`: toggle buttons `Chi` / `Expense` and `Thu` / `Income` in a group `Loại danh mục` / `Category type` beside the heading; expense first.
  - `Rows`: one ruled row per category (`li` labelled by its name): colour dot, name, `Danh mục dự phòng` / `Fallback category` chip on the fallback, up to five keyword chips then `+N` (read as `và {n} từ khoá khác`), and a pencil `Sửa {name}` / `Edit {name}` that opens the dialog.
  - `Add`: `Thêm` / `Add` (name `Thêm danh mục chi` / `Add expense category` or `Thêm danh mục thu`).
  - `Delete`: in the edit dialog (not for the fallback); asks first, then the transactions move to the fallback of the same type.
  - Intro: `Copilot dùng từ khoá để đoán danh mục khi bạn nhắn.` / `Copilot uses keywords to guess the category when you text.`
- **User Navigation Path:**
  1. Open `/settings#categories` (or the old `/categories`, or the sub-nav link `Danh mục`).
  2. Optional: click `Thu` / `Income`.
  3. Click `Sửa Ăn uống` to edit, or `Thêm danh mục chi` to add.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#categories`
  - Container: role `region` `Danh mục` / `Categories` (`#categories`); role `group` `Loại danh mục` / `Category type` with toggle buttons `Chi`, `Thu` (`aria-pressed`); role `list` `Chi` / `Expense` (or `Thu` / `Income`).
  - Primary action: role `button` `Thêm danh mục chi` / `Add expense category` (categories:dialog.addTitle.<type>); row role `button` `Sửa {name}` / `Edit {name}` (categories:actions.edit).
  - Delete confirm dialog: `Xoá danh mục?` / `Delete category?`, buttons `Huỷ` and `Xoá`.
  - State indicators: role `progressbar` `Đang tải…`; role `alert` `Không tải được danh sách danh mục.` with `Thử lại`; snackbar `Đã xoá danh mục` / `Category deleted`; `FALLBACK_CATEGORY` text.
- **Verification / Triage Notes:** default categories are copied at registration. The list is fetched once and filtered by type. Tests: `client/src/features/settings/CategoriesSection.test.tsx`. Unverified in a running app.

## Category dialog (add / edit)
- **ID:** `category-dialog`
- **Source Entry Points:**
  - UI: `client/src/features/categories/CategoryDialog.tsx`, `client/src/features/categories/KeywordInput.tsx`, `client/src/features/categories/icons.ts`, `client/src/features/categories/helpers.ts`; opened by `client/src/features/settings/CategoriesSection.tsx`
  - API / state: `POST /api/categories`, `PATCH /api/categories/:id`, `DELETE /api/categories/:id` (`client/src/features/categories/categoriesApi.ts`, `server/src/routes/categories.js`)
  - Bot: none
- **Sub-features:**
  - Add: title `Thêm danh mục chi` / `Add expense category` or `Thêm danh mục thu` / `Add income category`, for the type shown in the section.
  - Edit: title `Sửa danh mục` / `Edit category`; the type is fixed; the name is sent only if changed, so an unrenamed default copy follows the UI language. Edit of a non-fallback category also has `Xoá` / `Delete` (red), which asks first.
  - Icon select, colour picker, keyword chips (lower case, no diacritics). Name 1 to 40 characters; `NAME_TAKEN` shows in an alert.
- **User Navigation Path:**
  1. Open `/settings#categories`.
  2. Click `Thêm danh mục chi` or a row's `Sửa {name}`.
  3. Wait for the dialog title.
- **Shortcuts:** Enter in the keyword field adds a chip; elsewhere Enter submits; Escape closes. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#categories` (dialog, no own route)
  - Container: role `dialog` named by its title.
  - Primary action: role `button` `Lưu` / `Save`; `Huỷ` / `Cancel`; edit only: role `button` `Xoá danh mục {name}` / `Delete category {name}` (categories:actions.delete; visible text `Xoá`).
  - Inputs: role `textbox` `Tên danh mục` / `Category name` (`[name="name"]`); role `combobox` `Biểu tượng` / `Icon` (`[name="icon"]`); colour `input[type="color"][name="color"]` labelled `Màu` / `Colour`; role `combobox` `Từ khoá cho bot` / `Keywords for the bot` (inner `[name="keywords"]`).
  - State indicators: `Tên danh mục từ 1 đến 40 ký tự`; server error `alert`; snackbar `Đã lưu danh mục` / `Category saved`.
- **Verification / Triage Notes:** a `type="color"` input is awkward to drive; set it through the DOM or leave it. Unverified in a running app.

## Settings: reminders
- **ID:** `settings-reminder`
- **Source Entry Points:**
  - UI: `client/src/features/settings/ReminderForm.tsx`, `client/src/features/settings/useSaveProfile.ts`
  - API / state: `client/src/auth/usersApi.ts` (`PATCH /users/me { notify }`), `server/src/routes/users.js` (`notify: off|daily|weekly`), `server/src/services/cron.js`
  - Bot: `/nhac toi|tuan|tat` sets the same field
- **Sub-features:**
  - `Reminder choice`: radios `Tắt` / `Off`, `Mỗi tối` / `Every evening`, `Hằng tuần` / `Weekly` (settings:reminder.choices.*), each with a line of what it sends. It saves at once; there is no Save button.
  - `Where it arrives`: the section's description (Telegram directly; Zalo with the next bot reply; on the web as the Copilot note on `Hôm nay`).
- **User Navigation Path:**
  1. Open `/settings#reminders`.
  2. Click a radio → snackbar `Đã lưu cách nhắc nhở` / `Reminder choice saved`.
- **Shortcuts:** none. **Bot commands:** `/nhac toi`, `/nhac tuan`, `/nhac tat`.
- **Programmatic Selectors:**
  - Route: `/settings#reminders`
  - Container: role `region` `Nhắc nhở` / `Reminders` (`#reminders`).
  - Inputs: role `radiogroup` `Nhắc nhở` / `Reminders` (`[name="notify"]`), described by the "where" line; radios `Tắt`, `Mỗi tối`, `Hằng tuần`.
  - State indicators: snackbar `Đã lưu cách nhắc nhở`; on failure an error snackbar and the radios go back; disabled while saving.
- **Verification / Triage Notes:** starts from the user's `notify` (default `off`). Weekly users get no evening digest (D21). Unverified in a running app.

## Settings: Copilot
- **ID:** `settings-copilot` (was `settings-assistant`)
- **Source Entry Points:**
  - UI: `client/src/features/settings/AssistantForm.tsx`, `client/src/features/settings/useSaveProfile.ts`
  - API / state: `client/src/auth/usersApi.ts` (`PATCH /users/me { assistantOn }`), `server/src/routes/users.js`, `server/src/services/agent.js` (`allowLlm`)
  - Bot: none
- **Sub-features:**
  - `Switch`: `Copilot` (settings:assistant.label), on by default. Off closes the AI model for this user's questions only; Copilot and the bots still answer from templates. It saves at once.
  - `Intro and Claude line`: `Bật để Copilot dùng mô hình AI khi trả lời câu hỏi của bạn. …` (settings:assistant.intro) and `Câu trả lời do Claude (Anthropic) tạo. Câu hỏi, các con số cần để trả lời và ảnh hoá đơn …` (settings:assistant.privacy), tied to the switch with `aria-describedby`.
- **User Navigation Path:**
  1. Open `/settings#copilot` (the model-off line in Copilot links here).
  2. Click the switch → snackbar `Đã lưu cài đặt Copilot` / `Copilot setting saved`.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#copilot`
  - Container: role `region` `Copilot` (`#copilot`).
  - Inputs: role `switch` `Copilot` (settings:assistant.label), described by the Claude line.
  - State indicators: snackbar `Đã lưu cài đặt Copilot`; on failure an error snackbar and the switch goes back; disabled while saving.
- **Verification / Triage Notes:** the region and the switch share the name `Copilot`; query by role. Unverified in a running app.

## Settings: appearance
- **ID:** `settings-appearance` (was `settings-preferences`)
- **Source Entry Points:**
  - UI: `client/src/features/settings/PreferencesForm.tsx`, `client/src/features/settings/useSaveProfile.ts`
  - API / state: `client/src/app/uiSlice.ts` (`applyLanguage`, `applyThemeMode`), `client/src/auth/usersApi.ts` (`PATCH /users/me {language, theme}`), `server/src/routes/users.js`
  - Bot: none (the bots reply in the saved language)
- **Sub-features:**
  - `Ngôn ngữ` / `Language`: toggle buttons `Tiếng Việt` and `English` (each in its own `lang`), described by `Bot Telegram và Zalo cũng trả lời bằng ngôn ngữ này`.
  - `Màu nền` / `Colours`: toggle buttons `Sáng` / `Light`, `Tối` / `Dark`, `Theo máy` / `Same as device`.
  - A choice applies at once and saves both values; there is no Save button. A failed save shows `common:preferenceNotSaved` and the choice lasts until reload. The account menu's toggles change the same values.
- **User Navigation Path:**
  1. Open `/settings#appearance`.
  2. Click `English` or `Tối` → snackbar `Đã lưu tuỳ chọn` / `Preferences saved` (in the newly chosen language).
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#appearance`
  - Container: role `region` `Giao diện` / `Appearance` (`#appearance`).
  - Inputs: role `group` labelled `Ngôn ngữ` / `Language` with role `button` `Tiếng Việt`, `English` (`aria-pressed`); role `group` labelled `Màu nền` / `Colours` with `Sáng`, `Tối`, `Theo máy`.
  - State indicators: snackbar `Đã lưu tuỳ chọn` or the warning `common:preferenceNotSaved`.
- **Verification / Triage Notes:** pressing the current value does nothing. Unverified in a running app.

## Settings: change password
- **ID:** `settings-password`
- **Source Entry Points:**
  - UI: `client/src/features/settings/PasswordForm.tsx` (inside the `Bảo mật` / `Security` section), `client/src/features/auth/PasswordField.tsx`
  - API / state: `client/src/features/settings/settingsApi.ts` (`changePassword`: `PATCH /users/me/password`), `server/src/routes/users.js`, `server/src/services/users.js`
  - Bot: none
- **Sub-features:**
  - Three password fields (current, new, repeat) with show/hide buttons; new password 8 characters to 72 bytes; the repeat must match; `INVALID_CREDENTIALS` shows `Mật khẩu hiện tại không đúng` on the current field. The server logs out every other device.
- **User Navigation Path:**
  1. Open `/settings#security`.
  2. In the form `Đổi mật khẩu` / `Change password` (h3), fill the three fields.
  3. Click `Đổi mật khẩu` / `Change password` → snackbar `Đã đổi mật khẩu. Các thiết bị khác đã bị đăng xuất.`
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#security`
  - Container: role `region` `Bảo mật` / `Security` (`#security`); role `form` `Đổi mật khẩu` / `Change password` (h3).
  - Primary action: role `button` `Đổi mật khẩu` / `Change password` (`type=submit`; the h3 has the same text, so use role `button`).
  - Inputs: `[name="currentPassword"]`, `[name="newPassword"]`, `[name="confirm"]` (labels `Mật khẩu hiện tại`, `Mật khẩu mới`, `Nhập lại mật khẩu mới`, with `*`); show/hide buttons `Hiện mật khẩu` / `Show password`.
  - State indicators: field errors, server error `alert`, the button's loading state.
- **Verification / Triage Notes:** a multi-session test must re-create the other sessions afterwards. Unverified in a running app.

## Settings: logged-in devices
- **ID:** `settings-sessions`
- **Source Entry Points:**
  - UI: `client/src/features/settings/SessionsList.tsx` (inside `Bảo mật` / `Security`), `client/src/features/settings/device.ts`, `client/src/features/settings/useLogOut.ts`, `client/src/components/ConfirmDialog.tsx`
  - API / state: `client/src/features/settings/settingsApi.ts` (`getSessions`, `revokeSession`, `revokeOtherSessions`), `server/src/routes/sessions.js` (`GET /api/sessions`, `DELETE /api/sessions/:id`, `DELETE /api/sessions?others=true`)
  - Bot: none
- **Sub-features:**
  - `Device list`: name `<browser> · <system>` (or `Thiết bị không rõ`), `<ip> · dùng lần cuối <date>`.
  - `This device`: chip `Thiết bị này` / `This device` and a button `Đăng xuất thiết bị này` / `Log out this device` (the same log out as the account menu, to `/logged-out`).
  - `Other devices`: an icon button `Đăng xuất {device}` each, and `Đăng xuất các thiết bị khác` / `Log out other devices`; both ask first.
- **User Navigation Path:**
  1. Open `/settings#security`.
  2. In the region `Thiết bị đang đăng nhập` / `Logged-in devices` (h3), click a device's log-out button or `Đăng xuất các thiết bị khác`.
  3. Confirm in the dialog → snackbar.
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/settings#security`
  - Container: role `region` `Thiết bị đang đăng nhập` / `Logged-in devices` (h3); role `list`.
  - Primary action: role `button` `Đăng xuất thiết bị này` / `Log out this device`; role `button` `Đăng xuất {device}` / `Log out {device}`; role `button` `Đăng xuất các thiết bị khác` / `Log out other devices`.
  - Dialog: `Đăng xuất thiết bị?` / `Log out device?` or `Đăng xuất các thiết bị khác?`, buttons `Huỷ` and `Đăng xuất` / `Log out`.
  - State indicators: error `Không tải được danh sách thiết bị.` with `Thử lại` / `Try again`; `Chỉ có thiết bị này đang đăng nhập.`; snackbars `Đã đăng xuất {device}`, `Đã đăng xuất các thiết bị khác`.
- **Verification / Triage Notes:** two sessions with the same browser and system share a button name; scope by list item. Unverified in a running app.

## Admin: users
- **ID:** `admin-users`
- **Source Entry Points:**
  - UI: `client/src/features/admin/AdminUsersPage.tsx`, `client/src/features/admin/ModelSwitch.tsx`, `client/src/features/admin/tableSx.ts`, `client/src/components/ConfirmDialog.tsx`; guard `client/src/auth/AdminRoute.tsx` (route in `client/src/features/admin/routes.tsx`)
  - API / state: `client/src/features/admin/adminApi.ts` (`getAdminUsers`, `updateAdminUser`, `getAdminStats`, `runDailyCron`, `getAssistantSwitch`, `setAssistantSwitch`), `server/src/routes/admin.js` (`GET /api/admin/users`, `PATCH /api/admin/users/:id`, `GET /api/admin/stats`, `POST /api/admin/cron/daily`, `GET` and `PATCH /api/admin/assistant`; `requireAuth` plus `requireRole('admin')`), `server/src/services/admin.js`
  - Bot (if any): none
- **Sub-features:**
  - `System stats`: four cards in a `dl`: users, active in 7 days, linked chats (with a Telegram/WhatsApp/Zalo breakdown), transactions (with a source breakdown).
  - `Search and filters`: search text, role filter and status filter. They apply when the form is submitted (Enter or the button), not on each keystroke.
  - `User table`: 20 per page, with role chip (`Người dùng` / `User`, `Quản trị viên` / `Administrator`), status chip (`Đang hoạt động` / `Active`, `Đã khoá` / `Locked`) and a `(bạn)` / `(you)` mark on your own row.
  - `Lock / unlock`: lock logs the user out everywhere; each action goes through a confirm dialog.
  - `Make / remove admin`: in the row's `…` menu (`Thêm thao tác cho {name}` / `More actions for {name}`); the change applies within 15 minutes (per the dialog text).
  - `Pagination`: a line `{from}–{to} trong {total} người dùng` / `{from}–{to} of {total} users`, and previous / next buttons when there is more than one page.
  - Only the actions that change something are offered per row (no `Khoá` on a locked account).
  - `Daily reminders button`: `Chạy nhắc nhở hằng ngày` / `Run the daily reminders` beside the heading (admin:users.cron.run) runs the daily cron once (`POST /api/admin/cron/daily`). The button waits while it runs; a snackbar shows the counts (`admin:users.cron.done`: users, sent, waiting for Zalo, stored only, skipped, failed; a warning when `failed` is above 0). A second press the same day sends nothing again.
  - `Assistant AI model switch`: switch `Mô hình AI của trợ lý` / `Assistant AI model` (admin:users.assistant.label) under the cron button, the runtime switch for the local model (`GET` and `PATCH /api/admin/assistant`). It saves at once; a snackbar says `Đã bật mô hình AI cho mọi người.` / `AI model turned on for everyone.` or the `tắt` / off one (admin:users.assistant.on, off). Its description (`aria-describedby`) says the assistant still answers from templates while it is off, and, when the server has `ASSISTANT_ENABLED` false, that the model stays off whatever the switch says. It is not shown when its read fails.
  - `Haiku switch (T89)`: **removed by T91**: the admin users page has the one switch `Mô hình AI của trợ lý` only, and `PATCH /api/admin/assistant` takes `{ assistantEnabled }` only.
- **User Navigation Path:**
  1. Open `/login`, sign in as an admin → wait for the app shell
  2. Click link `Người dùng` / `Users` (common:nav.adminUsers) in the rail group `Quản trị` / `Admin` (admins only; on a phone it is in the account sheet), or open `/admin/users`
  3. Wait for heading level 1 `Quản trị người dùng` / `Manage users`
  4. Click a row action, then confirm in the dialog
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/users`. A non-admin sees the forbidden page: heading `Không có quyền truy cập` / `Access denied` text from `common:forbidden.title` (en wording not read; use the key), body `common:forbidden.body`.
  - Container: heading level 1 `Quản trị người dùng` / `Manage users` (admin:users.title); search landmark role `search`; table region (role `region`, focusable) named by its caption `Số người dùng tìm thấy: {N}` / `Users found: {N}` (admin:users.caption)
  - Primary action: button `Chạy nhắc nhở hằng ngày` / `Run the daily reminders`, described by the line under it; switch `Mô hình AI của trợ lý` / `Assistant AI model`, described by its help line; row button `Khoá {name}` / `Lock {name}` or `Mở khoá {name}` / `Unlock {name}` (admin:users.lock, unlock); row menu button `Thêm thao tác cho {name}` / `More actions for {name}` (`aria-haspopup="menu"`) with role `menuitem` `Cấp quyền quản trị` / `Make admin` or `Bỏ quyền quản trị` / `Remove admin`
  - Inputs: `[name="q"]` role `searchbox`, `Tìm theo tên hoặc email` / `Search by name or email` (max 100); `[name="role"]` role `combobox` (native select), `Vai trò` / `Role`, options `Tất cả` / `All`, `Người dùng` / `User`, `Quản trị viên` / `Administrator`; `[name="status"]` role `combobox`, `Trạng thái` / `Status`, options `Tất cả` / `All`, `Đang hoạt động` / `Active`, `Đã khoá` / `Locked`; submit button `Lọc` / `Filter` (admin:users.apply)
  - Dialog: role `dialog` with the title from `admin:users.confirm.<action>.title` (for example `Khoá tài khoản này?` / `Lock this account?`) and message with name and email; buttons `Huỷ` / `Cancel` (focused first) and a confirm button named like the action (`Khoá` / `Lock`, `Mở khoá` / `Unlock`, `Cấp quyền quản trị` / `Make admin`, `Bỏ quyền quản trị` / `Remove admin`); lock and remove-admin are styled destructive
  - Pagination: role `navigation` `Trang danh sách người dùng` / `Pages of users` (admin:users.pagination.label) with buttons `Trang trước` / `Previous page` and `Trang sau` / `Next page`
  - State indicators: caption shows `Đang tải…` / `Loading…` until loaded; empty row `Không có người dùng nào khớp với bộ lọc.` / `No users match these filters.`; error Alert (`errors:GENERIC` text) with button `Thử lại` / `Retry` (admin:retry); snackbars `admin:users.done.<action>` (for example `Đã khoá {name} và đăng xuất trên mọi thiết bị.` / `{name} is locked and logged out everywhere.`); error snackbar from the API code, e.g. `LAST_ADMIN`
- **Verification / Triage Notes:** Needs a seeded admin user and at least one other user (two for pagination: more than 20 users). Locking or demoting the last admin fails with `LAST_ADMIN`. A row for your own account also offers lock and remove-admin. Role changes take effect in the target user's session within 15 minutes (token lifetime), so a test of the promoted user's access should log in again. Pressing Lọc with the same filters again refetches. The one runtime switch in the admin area is the assistant AI model switch, which writes `appSettings` (no redeploy) and only closes the model gate: with `ASSISTANT_ENABLED` unset or false on the server the model stays off whatever it says.

## Admin: default categories
- **ID:** `admin-categories`
- **Source Entry Points:**
  - UI: `client/src/features/admin/AdminCategoriesPage.tsx`, `client/src/features/admin/TemplateDialog.tsx`, `client/src/features/admin/tableSx.ts`, `client/src/components/ConfirmDialog.tsx`; guard `client/src/auth/AdminRoute.tsx`
  - API / state: `client/src/features/admin/adminApi.ts` (`getTemplates`, `createTemplate`, `updateTemplate`, `deleteTemplate`), `server/src/routes/admin.js` (`GET/POST /api/admin/categories`, `PATCH/DELETE /api/admin/categories/:id`), `server/src/services/admin.js`; keyword and text limits come from `server/src/routes/categories.js` (`keywordList`, `uiText`)
  - Bot (if any): none (the keywords are what the bots match against, per the field label)
- **Sub-features:**
  - `Type tabs`: `Chi` / `Expense` and `Thu` / `Income`.
  - `Template table`: Vietnamese name with colour dot and a `Mục dự phòng` / `Fallback` chip, English name, bot keywords as chips (`—` when none).
  - `Add category`: opens the dialog for the selected type.
  - `Edit`: opens the dialog with the template's values.
  - `Delete`: confirm dialog; not offered for the fallback category. Existing users keep their copies.
  - `Template dialog` (see `admin-template-dialog` section below).
- **User Navigation Path:**
  1. Open `/login`, sign in as an admin → wait for the app shell
  2. Click link `Danh mục mặc định` / `Default categories` (common:nav.adminCategories) in the rail group `Quản trị` / `Admin` (admins only; on a phone in the account sheet), or open `/admin/categories`
  3. Wait for heading level 1 `Danh mục mặc định` / `Default categories`
  4. Pick a tab, then click `Thêm danh mục` / `Add category`, or a row `Sửa` / `Edit` or `Xoá` / `Delete`
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/categories` (non-admins see the forbidden page)
  - Container: heading level 1 `Danh mục mặc định` / `Default categories` (admin:categories.title); intro text `admin:categories.intro`; tablist aria-label `Loại danh mục` / `Category type` (admin:categories.typeTabs); role `tabpanel` named by the selected tab; table region (role `region`, focusable) named by its caption `Số danh mục mặc định: {N}` / `Default categories: {N}` (admin:categories.caption)
  - Primary action: role `button`, name `Thêm danh mục` / `Add category` (admin:categories.add)
  - Tabs: role `tab`, `Chi` / `Expense`, `Thu` / `Income` (admin:categories.types.*)
  - Row actions: role `button`, aria-label `Sửa {Vietnamese name}` / `Edit {Vietnamese name}` (admin:categories.edit) and `Xoá {Vietnamese name}` / `Delete {Vietnamese name}` (admin:categories.delete). The label always uses the template's Vietnamese name, in both UI languages. The delete button is absent on the fallback row.
  - Delete dialog: role `dialog` named `Xoá danh mục mặc định này?` / `Delete this default category?` (admin:categories.confirmDelete.title); buttons `Huỷ` / `Cancel` (focused first) and `Xoá` / `Delete`
  - State indicators: caption `Đang tải…` / `Loading…` before load; error Alert (`errors:GENERIC` text); snackbars `Đã lưu danh mục mặc định.` / `Default category saved.` and `Đã xoá {name}. …` / `{name} deleted. …` (admin:categories.deleted); error snackbar from the API code
- **Verification / Triage Notes:** Needs a seeded admin and the seeded default categories (each type has one fallback, `Khác` / `Other`, that can't be deleted). The page's tab and dialog state is local, not in the URL. The tab content refetches when you switch type.

## Admin: default category dialog
- **ID:** `admin-template-dialog`
- **Source Entry Points:**
  - UI: `client/src/features/admin/TemplateDialog.tsx` (mounted only while open, so each opening starts fresh)
  - API / state: `client/src/features/admin/adminApi.ts` (`createTemplate`, `updateTemplate`), `server/src/routes/admin.js` (`POST /api/admin/categories`, `PATCH /api/admin/categories/:id`)
  - Bot (if any): none
- **Sub-features:**
  - `Add / edit`: the title shows `Danh mục chi mới` / `New expense category`, `Danh mục thu mới` / `New income category` or `Sửa danh mục mặc định` / `Edit default category`. A template keeps its type.
  - `Keywords`: comma-separated, at most 50 keywords of at most 40 characters; a native custom validity message blocks submit otherwise.
  - `Close`: Cancel and Escape close it; a click on the backdrop does not. Full screen on a phone (below `sm`).
- **User Navigation Path:**
  1. Open `/admin/categories` (see `admin-categories`)
  2. Click `Thêm danh mục` / `Add category`, or a row's `Sửa {name}` / `Edit {name}`
  3. Fill the fields and click `Lưu` / `Save` → dialog closes and snackbar `Đã lưu danh mục mặc định.` / `Default category saved.`
- **Shortcuts:** Escape closes the dialog. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/categories` (dialog over the page)
  - Container: role `dialog`, named by its title (admin:categories.addTitle.expense / addTitle.income / editTitle)
  - Primary action: role `button`, name `Lưu` / `Save` (admin:categories.save, `type=submit`; loading state while saving)
  - Secondary action: role `button`, name `Huỷ` / `Cancel` (common:cancel)
  - Inputs: `[name="vi"]` role `textbox`, `Tên tiếng Việt` / `Vietnamese name` (required, auto-focused, max 40); `[name="en"]` role `textbox`, `Tên tiếng Anh` / `English name` (required, max 40); `[name="keywords"]` role `textbox`, `Từ khoá cho bot` / `Bot keywords` (helper admin:categories.keywordsHelp, custom error admin:categories.keywordsTooLong); `[name="icon"]` role `textbox`, `Biểu tượng` / `Icon` (helper: Material icon name, for example `Restaurant`); `[name="color"]` `input[type=color]`, `Màu` / `Colour`, default `#9e9e9e`. Required fields get a `*` in the label, so use a regex or `[name=…]`.
  - State indicators: error Alert with role `alert` showing the `errors` text for the API code (for example `VALIDATION_ERROR`, `NAME_TAKEN`); loading state on the Save button
- **Verification / Triage Notes:** Requires an admin session. The browser's native validation runs before submit (empty required fields). Changes here don't alter existing users' categories, only new accounts' copies.

## Admin: traces (T83 and T84, §2.13.3)
- **ID:** `admin-traces`. **Status: built (bundle B-MON-1). Verified by `client/e2e/monitoring.spec.ts` against the end-to-end server (its agent stub writes a small trace for every turn and the server seeds one admin, `E2E_ADMIN` in `client/e2e/helpers.ts`).**
- **Source Entry Points:**
  - UI: `client/src/features/admin/TracesPage.tsx` (filters in `TraceFilters.tsx`, the table in `TraceList.tsx`, the detail in `TraceDetail.tsx` with `TraceTimeline.tsx`, `SpanCard.tsx`, `JsonBox.tsx` and `RoutingView.tsx`, the panel in `MessagePanel.tsx`, shared bits in `traceParts.tsx` and `traceUtils.ts`); route in `client/src/features/admin/routes.tsx` under `client/src/auth/AdminRoute.tsx`; nav entry in `client/src/components/navItems.tsx`
  - API / state: `client/src/features/admin/adminApi.ts` (`getTraces`, `getTrace`, `getTraceSession`; tag `Trace`), `server/src/routes/admin.js` (`GET /api/admin/traces`, `/traces/:id`, `/traces/:id/session`; `requireAuth` plus `requireRole('admin')`), `server/src/services/admin.js`; data `turnTraces` written by `agent/app.py` through `agent/trace.py` (`traced()` in `agent/graph.py` records the spans) and, for a call that got no answer from the agent or that the agent refused before handling it (401, 422), by `server/src/services/agent.js` (`writeStub`)
  - Bot (if any): none
- **Sub-features:**
  - `List`: newest first, 20 a page, filters from, to (days in Vietnam time), channel, user email, kind, route, skill, status, reason, degraded node, question text (all in the URL query, with `page` and the open trace as `id`); a row shows the question (a button; `Ảnh hoá đơn` / `Receipt photo` for a photo), user, channel, skill, status chip (`ok`, `partial` when the status is `ok` but `degradedCount` is above 0, or the error code), total ms (red over 10 s, with the word `chậm` / `slow` for a screen reader) and tokens; the line `Trace đang dùng 63,2 / 150 MB, cũ nhất …` / `Traces use 63.2 / 150 MB, oldest …` (from `storage`); below 600 px of room the table is cards.
  - `Detail`: header (time, user, channel, language, kind, route, skill, model, latency, tokens, status, reason, turn and request id, the degraded parts), the message panel, the timeline (one block per span, a button named `<node>, <ms> ms, <status>` that opens its card), `Cấu hình đã dùng` / `Config used` (empty until versions exist), one collapsible card per span with only the tabs it has (`Input`, `Output`, `Prompt`, `Retrieval`, `Tools`), each JSON box a focusable region with its own `Sao chép` / `Copy` button (`đã cắt` / `truncated` when the agent cut a text at 20 KB).
  - `Routing view`: the `Retrieval` tab of `find_skills` (the table `Điểm của từng kỹ năng` / `Score of every skill`, the chosen row marked `✓ Đã chọn` / `✓ Chosen` and `aria-current`, then the group `Quyết định` / `Decision`), of `recall_memory` (the list `Ghi nhớ khớp với câu hỏi` / `Memories matching the question`) and of a model choice (the table of options with the one the model picked, and its arguments).
  - `Message panel`: tabs `Chat` (the turn as the user saw it, marked `Lượt này` / `This turn`, read-only: follow-up chips and the confirm card cannot be pressed), `Request` (request and response with Copy; a stub trace says `Không có câu trả lời của trợ lý: <code> (<reason>)`), `Actions` (the decision, the tool calls, the data given to `generate_answer`, the confirm card with its state and a button to the other turn's trace), `Session` (that user's turns of the same channel and thread, oldest first, the open one marked `lượt đang xem` and `aria-current`; a click sets `id`).
  - `Stub trace`: an outage call, or one the agent refused (wrong secret, invalid body), shows its error code and reason (for example `AGENT_UNAVAILABLE`, `TypeError`) and no steps.
- **User Navigation Path:**
  1. Open `/login`, sign in as an admin → wait for the app shell
  2. Click navigation link `Trace` / `Traces` (common:nav.adminTraces; rail group `Quản trị` / `Admin`, on a phone in the account sheet), or open `/admin/traces`
  3. Wait for heading level 1 `Trace` / `Traces`; optionally set filters and press `Lọc` / `Filter`
  4. Click the question button of a row → the detail opens beside the list (below `md`, in place of it, with a `Về danh sách` / `Back to the list` button); click a span card's header or its timeline block to open it; click a tab
- **Shortcuts:** Enter on the question button of a row opens it. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/traces?…&id=<traceId>`. A non-admin sees the forbidden page and the API answers 403 `FORBIDDEN`.
  - Container: heading level 1 `Trace` / `Traces`; role `search` named `Bộ lọc trace` / `Trace filters`; the list as a region named by its caption `Số trace tìm thấy: N` / `Traces found: N`; the open trace as region `Chi tiết trace` / `Trace detail`; the panel as region `Câu hỏi và câu trả lời` / `Question and answer`
  - Primary action: the question button of a row; button `Sao chép <part> của <node>` / `Copy the <part> of <node>` (for example `Sao chép Input của decide`; for the panel `<node>` is `lượt này` / `this turn`)
  - Tabs: role `tablist` named `Nội dung của bước <node>` / `Contents of the <node> step` with `Input`, `Output`, `Prompt`, `Retrieval`, `Tools` (only those the span has); role `tablist` named `Lượt hỏi đáp` / `The exchange` with `Chat`, `Request`, `Actions`, `Session`; role `tab`, `tabpanel`
  - Span cards: Accordion header button with `aria-expanded` (name `<node> <ms> ms <status>`); timeline blocks are buttons named `<node>, <ms> ms, <status>` inside the group `Các bước theo thời gian` / `Steps over time` (so match the card with `expanded`)
  - State indicators: skeletons while loading; error Alert with button `Thử lại` / `Retry` (list, detail and session); `Không tìm thấy trace này.` / `Trace not found.` for an unknown id
- **Verification / Triage Notes:** Needs an admin (the end-to-end server seeds `e2e-admin@example.com`) and `turnTraces` rows: ask a question on the web (the agent stub writes a trace), or leave the agent without an answer for a stub: the E2E agent stub never answers the one question `tháng này chi bao nhiêu mà agent không trả lời?` (a per-question trigger, `UNREACHABLE` in `server/test/helpers/bot-api-stub.js`), and answers 500 or 503 `AGENT_BUSY` for one account whose own file `e2e-agent-<port>-<userId>.txt` in the temp folder says `down` or `busy` (per account, so specs running in parallel never disturb each other). Acceptance checks are in docs/02 §2.13.8. Never reproduce an image: the prompt shows `[image, … KB, …]` only. The stub's spans are made up (a model turn has a prompt on `decide`, every turn has scores on `find_skills`); the real agent writes the real ones. In a box under 600 px wide the header row of a table is hidden (cards), so find a row by its text.

## Admin: errors (built, T85, §2.13.3)
- **ID:** `admin-errors`. **Status: built (bundle B-MON-2). Verified by `client/e2e/monitoring.spec.ts` (TC-F16-43, TC-F16-21) and the component tests in `ErrorsHealthPages.test.tsx`.**
- **Source Entry Points:**
  - UI: `client/src/features/admin/ErrorsPage.tsx`; guard `client/src/auth/AdminRoute.tsx`
  - API / state: `client/src/features/admin/adminApi.ts` (`getErrors`; tag `AdminError`), `server/src/routes/admin.js` (`GET /api/admin/errors`), `server/src/services/admin.js` (`getErrors`): one aggregation over `turnTraces`
  - Bot (if any): none
- **Sub-features:**
  - `Range`: a select labelled `Khoảng thời gian` / `Time range` (24 giờ qua, 7 ngày qua, 30 ngày qua; the first is the default and sends nothing), and a `Làm mới` / `Refresh` button.
  - `Cards`: `Số lỗi` / `Errors`, `Tỉ lệ lỗi` / `Error rate` (failed ÷ all traces, as a percent), `Nhóm lỗi nhiều nhất` / `Most frequent group` with its count.
  - Two regions named by their captions: `Yêu cầu thất bại: N nhóm` / `Failed requests: N groups` (grouped by status + reason) and `Bước lỗi nhưng yêu cầu vẫn trả lời: N nhóm` / `Failed steps with an answer: N groups` (grouped by node + reason): count, first and last seen, channels, link `Xem trace` / `See traces` (accessible name `Xem trace: <status or node> · <reason>`) to `/admin/traces?status=&reason=&from=&to=` (a failed group) or `?node=&reason=&from=&to=` (a degraded group), the range as Vietnam days.
- **User Navigation Path:**
  1. Sign in as an admin → click navigation link `Lỗi` / `Errors` (common:nav.adminErrors; rail group `Quản trị` / `Admin`, on a phone in the account sheet), or open `/admin/errors`
  2. Wait for heading level 1 `Lỗi` / `Errors`; click `Xem trace` / `See traces` on a row → `/admin/traces` with that group's filter in the form
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/errors`
  - Container: heading level 1 `Lỗi` / `Errors`; the two table regions above
  - Primary action: link `Xem trace` / `See traces` per row (name `Xem trace: AGENT_UNAVAILABLE · TypeError`)
  - State indicators: `Không có lỗi trong khoảng thời gian này.` / `No errors in this time range.` for an empty range (a success alert, not an error); error Alert with `Thử lại` / `Retry`
- **Verification / Triage Notes:** Needs an admin and `turnTraces` rows. The E2E agent stub never answers the question `tháng này chi bao nhiêu mà agent không trả lời?` (`UNREACHABLE` in `server/test/helpers/bot-api-stub.js`): ask it as a user and the stub trace `AGENT_UNAVAILABLE · TypeError` is counted here. The link filters the list by `status` + `reason` (or `node` + `reason`) and by day, so the list may also show older traces of the same group from that day; add the user's e-mail to see just one account's.

## Admin: health (built, T85, §2.13.3, §2.13.5)
- **ID:** `admin-health`. **Status: built (bundle B-MON-2). Verified by `client/e2e/monitoring.spec.ts` (TC-F16-43, TC-F16-21; the end-to-end server writes the `agentHealthChecks` rows `monitor` would write, `server/test/helpers/e2e-server.js`) and `ErrorsHealthPages.test.tsx`; the live cases TC-F16-51…54 are `client/e2e/live-tunnel.spec.ts` (`TUNNEL_LIVE=1`).**
- **Source Entry Points:**
  - UI: `client/src/features/admin/HealthPage.tsx`; guard `client/src/auth/AdminRoute.tsx`
  - API / state: `client/src/features/admin/adminApi.ts` (`getHealth`; tag `AdminHealth`), `server/src/routes/admin.js` (`GET /api/admin/health`; one live check per call), `server/src/routes/health.js` (`GET /api/health/agent`, public) behind `agentHealthRateLimit` in `server/src/middleware/rateLimit.js`; data `agentHealthChecks` written by `monitor` (`agent/monitor.py`), `tools/heal-agent-tunnel.sh` on the agent host
  - Bot (if any): none
- **Sub-features:**
  - `Bây giờ` / `Now` (a region): Express, MongoDB, the agent (`Trợ lý (qua địa chỉ công khai)` / `Assistant (through its public URL)`), and the embedder, each a card with a chip (`Ổn` / `OK`, `Lỗi` / `Down`, `Không rõ` / `Unknown`) and `Lần ổn gần nhất: 09:44` / `Last good check: 09:44`; under the agent `Trên máy chủ riêng: Ổn` / `On the agent host: OK (checked 10:02)` from the newest `agentHealthChecks` row.
  - `Lịch sử 24 giờ` / `Last 24 hours` (a region): a strip per part (including the agent on its own host), 288 boxes of 5 minutes (decorative, each with its time and word as a `title`), uptime `24 giờ 99,3% · 7 ngày 98%`, and a text summary `Express, 24 giờ qua: 287 ổn, 1 một phần, 0 lỗi, 0 không có dữ liệu`; a legend in words.
  - `Haiku 5.5 (T89; T91, §2.15.2)` (a region named `Haiku 5.5`, only when the answer has `haiku`): a chip `Bật` / `On` or `Chưa cấu hình` / `Not set up`, the month's spend (`Tháng 12/2026: US$0.31 · 1.200 vào / 340 ra`) read from `modelUsage`, with no limit; with no key the line `Trợ lý chưa có khoá Anthropic nên trả lời theo mẫu. Hãy đặt hạn mức chi tiêu trong Anthropic Console…` (health.haiku.noKeyHelp). There is no vLLM card and no `off` state.
  - `Heal line` (`role="status"`): `Đường hầm của trợ lý đã được tự sửa lần gần nhất lúc 09:20.` / `The assistant's tunnel was last healed automatically at 09:20.` when a row of the last 24 hours has `healed`.
  - `Banner` (`role="alert"`): `Không có dữ liệu từ máy chủ trợ lý từ 09:12` / `No data from the agent host since 09:12` (or `Chưa nhận được dữ liệu nào từ máy chủ trợ lý` / `No data has arrived from the agent host yet`), and `Trợ lý không trả lời từ 09:12…` / `The assistant has not been answering since 09:12…` when the agent is unreachable for 5 minutes or more.
  - A `Làm mới` / `Refresh` button; opening the page runs the live check.
- **User Navigation Path:**
  1. Sign in as an admin → click navigation link `Tình trạng` / `Health` (common:nav.adminHealth; rail group `Quản trị` / `Admin`, on a phone in the account sheet), or open `/admin/health`
  2. Wait for heading level 1 `Tình trạng` / `Health` (opening it runs one live check)
- **Shortcuts:** none. **Bot commands:** none.
- **Programmatic Selectors:**
  - Route: `/admin/health`; public `GET /api/health/agent` → `{agent: ok|down}` (`{agent: "not_configured"}` with `AGENT_URL` unset), its own limit of 120 calls a minute per IP (429 `RATE_LIMITED`)
  - Container: heading level 1; regions `Bây giờ` / `Now` and `Lịch sử 24 giờ` / `Last 24 hours`
  - State indicators: banner `role="alert"`; chips carry a word; error Alert with `Thử lại` / `Retry`
- **Verification / Triage Notes:** Stop the agent: red within 2 minutes. Stop `monitor`: grey boxes and the banner after 5 minutes. Kill the tunnel's quick URL: the heal script finds the new URL, pushes it and redeploys production within 5 minutes, and the page shows the heal line (acceptance checks in docs/02 §2.13.8; these need the GPU host and cannot run in the end-to-end server; `tools/heal-agent-tunnel.sh --help` and `--dry-run` say what it would do).

## Admin: prompts and skills with versions (built, T86, §2.13.4)
- **ID:** `admin-prompts`, `admin-skills`. **Status: built (bundle B-MON-2). Verified by `client/e2e/monitoring.spec.ts` (TC-F16-67, TC-F16-66, TC-F16-21; the end-to-end agent stub keeps the versions as the agent does and the server seeds 16 scratch prompts, skills and tools, one per Playwright worker) and `ConfigPages.test.tsx`; the live case TC-F16-68 is `agent/tests/test_live_config.py` (`GPU_HOST_LIVE=1`).**
- **Source Entry Points:**
  - UI: `client/src/features/admin/PromptsPage.tsx`, `SkillsPage.tsx` (thin wrappers of `ConfigPage.tsx`), `ConfigEditor.tsx`, `SkillForm.tsx`, `VersionList.tsx`, `VersionCompare.tsx`, `SaveConfigDialog.tsx`, `configParts.ts`; guard `client/src/auth/AdminRoute.tsx`
  - API / state: `client/src/features/admin/adminApi.ts` (`getConfigList`, `getConfigVersions`, `saveConfig`, `activateConfig`; tags `AgentConfig`, `ConfigVersion`), `server/src/routes/admin.js` (`GET /api/admin/config/:kind`, `GET /api/admin/config/:kind/:key/versions`, `POST /api/admin/config/:kind/:key`, `POST /api/admin/config/:kind/:key/activate`; `:kind` is `prompt`, `skill` or `tool`), `server/src/services/admin.js` (`listConfig`, `listConfigVersions`) and `server/src/services/agent.js` (`saveConfig`, `activateConfig`: the calls to the agent's `POST /v1/config` and `/v1/config/activate`); the agent side is `agent/versions.py` (`ConfigStore`), `agent/prompts/__init__.py`, `agent/skills/__init__.py`, `agent/app.py`
  - Bot (if any): none
- **Sub-features:**
  - `Prompts` (`/admin/prompts`): a list of the prompt files (`decide.vi`, `generate_answer.en`, `read_receipt` …) with the version in use as a chip; the text of the chosen one in a field `Nội dung` / `Text` with a counter (at most 20,000 characters).
  - `Skills & tools` (`/admin/skills`): two regions `Kỹ năng` / `Skills` and `Công cụ` / `Tools`; each row has a switch `Bật <key>` / `On <key>` that saves a version at once (no note, no dialog, no warning). A skill's form: `Đang bật`, `Mô tả`, `Ví dụ câu hỏi`, `Từ khoá kích hoạt`, pairs, follow-up chips, the vi and en templates, `Số bước tối đa`; a tool's: `Đang bật` and `Thời gian chờ (ms)` (100 to 60,000). `Chỉ xem (nằm trong code)` / `Read-only (lives in the code)` shows a skill's mode and tools and a tool's description, parameters, sideEffect and the skills that use it.
  - `Versions` (a list named `Các phiên bản` / `Versions`, newest first, version 0 `v0, từ code` / `v0, from code` last): the `Đang dùng` / `In use` chip marks the version `activeVersion` names (0 when no saved version is active); per version `Xem` / `View`, `Roll back` (accessible name `Roll back v2`) and, on version 0, `Đặt lại theo code` / `Reset to code` (each one click, no confirm; a snackbar names the version now live), and a line that says every change is live within 60 seconds.
  - `So sánh hai phiên bản` / `Compare two versions`: two selects `Bên trái` / `Left` and `Bên phải` / `Right`, a region `So sánh v1 và v2` with the changed lines marked by a sign and a hidden word, and a status line `N dòng khác nhau` / `N lines differ`.
  - `Save dialog` (`Lưu phiên bản mới` / `Save a new version`, for an edit of text; a draft that changes only the switch saves at once): an optional note (200 characters) and the warning `Prompt và kỹ năng thường được kiểm tra bằng bộ eval trước khi đổi (docs/07 §7.9.6); lưu ở đây bỏ qua bước đó.` / `Prompts and skills are normally checked with the skill eval before a change; saving here skips it.` A bad draft → 422 `CONFIG_INVALID`: its reason in a `role="alert"` Alert inside the dialog, the draft stays, nothing is saved; an agent that is down → the translated `AGENT_UNAVAILABLE`.
  - `Going live`: within 60 s the agent reloads when its set of active `(kind, key, version)` rows changes (a save, a roll back or a reset); the next trace's `Config used` shows the new version.
- **User Navigation Path:**
  1. Sign in as an admin → click link `Prompt` / `Prompts` or `Kỹ năng` / `Skills` (common:nav.adminPrompts, nav.adminSkills; rail group `Quản trị` / `Admin`, on a phone in the account sheet), or open `/admin/prompts`, `/admin/skills`
  2. Pick a key (for example `generate_answer.vi`), edit, click `Lưu` / `Save` → the dialog with the warning → `Lưu phiên bản` / `Save version`
  3. Click `Roll back` on an older version, or `Đặt lại theo code` / `Reset to code`
- **Shortcuts:** Esc closes the dialog. **Bot commands:** none.
- **Programmatic Selectors:**
  - Routes: `/admin/prompts`, `/admin/skills` (`?key=` and `?version=` select one, `?kind=tool` the tool list; the `Config used` links of a trace point here)
  - Container: heading level 1 `Prompt` / `Prompts`, `Kỹ năng & công cụ` / `Skills & tools`; the editor is a section named `Chỉnh sửa <key>` / `Edit <key>`
  - Primary actions: buttons `Lưu` / `Save`, `Roll back v<N>`, `Đặt lại theo code` / `Reset to code`; the dialog is labelled by its title, its warning tied by `aria-describedby`
  - State indicators: `role="alert"` Alert with the `CONFIG_INVALID` reason; snackbar `Đã lưu phiên bản N. Có hiệu lực trong vòng 60 giây.` / `Version N saved. It is live within 60 seconds.`; an `Đang dùng` / `In use` chip on one version
- **Verification / Triage Notes:** Needs the agent up (a save goes through it) and the version-0 rows it writes on start. Edit `generate_answer.vi`, save: version 1 active, the next trace shows `prompt:generate_answer.vi: 1` within 60 s; roll back: 0 within 60 s, and a reset the same. A prompt without its `[[f1]]` placeholder, or a skill with a bad field, is refused with 422 `CONFIG_INVALID`. Turning a skill off removes it from the scored skills of new traces. In the end-to-end run use the worker's scratch key (`e2e_prompt_<n>`, `e2e_skill_<n>`, `e2e_tool_<n>`), never a shared one.

## Telegram bot
- **ID:** `bot-telegram`
- **Source Entry Points:**
  - API / state: `server/src/routes/webhooks.js` (route `/telegram`), `server/src/bot/telegram.js` (`handleTelegramUpdate`, `pressButton`, `telegram` adapter), shared logic in `server/src/bot/core.js`
  - Bot: `server/src/bot/telegram.js`; webhook registration `server/src/scripts/setWebhooks.js`
  - Scripted steps: `tools/bot-e2e/scenarios.json` (TG-01 to TG-11)
- **Sub-features:**
  - `Private chats only`: updates whose `message.chat.type` is not `private` are ignored (a group would expose the money).
  - `Draft buttons`: each draft is sent with an inline keyboard ✅ save, ❌ discard and, only when `APP_URL` starts with `https://`, ✏️ (a URL button to `<APP_URL>/bot`, which redirects to `/`, Hôm nay, where the drafts wait).
  - `Button press`: on success the draft message is edited into the result text (buttons removed); on failure `answerCallbackQuery` shows the reason (max 200 chars). Every press is answered.
  - `Category buttons`: an expense draft the parser filed under the fallback `Khác` / `Other` gets a second row with the user's 3 most used categories, one button each (`k:<draftId>:<categoryId>`, callback data 51 bytes). A tap moves the draft there, teaches that category the note's first word and edits the message (the draft keeps ✅ / ❌); a late second tap changes nothing.
  - `Ask-back buttons`: when the agent asks "which one?" its numbered text comes with one button per option (`q:1` to `q:3`); a tap acts as if the user had typed that number.
  - `Typing`: `sendChatAction typing` every 4 s while the agent works on an answer.
  - `Other buttons`: `ao:<id>` / `an:<id>` under a confirm card; `bc:<YYYY-MM>` / `bs:<YYYY-MM>` under the monthly report; `b:…`, `ba:…`, `bn` under the `/visao` tip (all in `bot-reports`). Every press is answered at once to stop the spinner.
  - `Photos`: largest `message.photo` size, `file_id` is downloaded via `getFile`.
  - `Non-text messages` (stickers etc.): treated as empty text, so they get the help reply (or the link instructions when unlinked).
  - `Deep link`: `https://t.me/<TELEGRAM_BOT_USERNAME>?start=<CODE>` makes Telegram send `/start CODE`.
- **User Navigation Path:**
  1. Web app Cài đặt › Kết nối chat (`/settings#chats`), press `Liên kết Telegram` (`POST /api/chat-links/code`), open the Telegram link, tap Start (sends `/start <CODE>`) → reply starts with "Đã liên kết với tài khoản" (TG-01)
  2. Send `phở 45k` → reply "📝 Chi 45.000 ₫ ..." with buttons "✅ Lưu" / "❌ Huỷ" (TG-02)
  3. Press "✅ Lưu" → message becomes "✅ Đã lưu: Chi 45.000 ₫ ..." (TG-03)
  4. Send two lines `grab 32k` / `cafe 25k` → two drafts (TG-04); press "❌ Huỷ" → "❌ Đã huỷ: ..." (TG-05)
  5. Send `/today` → "📅 Hôm nay ... Chi: ..." (TG-07)
  6. Send `xin chào` → help text, nothing stored (TG-08); send `/start ABC234` when linked → `alreadyLinked` (TG-09)
- **Shortcuts / Bot commands:** Telegram: `/start CODE` (link), `/link CODE`, `/today`, `/month`, `/dubao`, `/lang vi` | `/lang en`, `/nhac toi|tuan|tat`, `/hoi <question>`, `/tongket`, `/tuan`, `/thang`, `/visao`, `/ngansach`, `/chep`, `/dunggoiy`, `/dinhky`, `/dongy`, `/thoi`, `/sua <changes>`, `/help`; typed `hoàn tác` / `undo`, `khôi phục`, `chia N`; `/start` with no code and any unknown command return the help text; `/today@botname` form is accepted. Under a confirm card of the assistant the buttons `✅ Đồng ý` (`ao:<actionId>`) and `✖️ Thôi` (`an:<actionId>`); typed `ok` / `huy` also work (see `bot-capture`). Photo upload (see `bot-receipt-photos`).
- **Programmatic Selectors:**
  - Route: `POST /api/webhooks/telegram` (200 at once, work continues in background; 401 `UNAUTHENTICATED` on bad secret)
  - Auth header: `X-Telegram-Bot-Api-Secret-Token` = `TELEGRAM_WEBHOOK_SECRET`
  - Update shapes: `update.message` (`text`, `photo[]`), `update.callback_query`
  - Callback data: `c:<24-hex transaction id>` (confirm), `x:<24-hex id>` (discard), `k:<24-hex draft id>:<24-hex category id>` (file the draft under that category); regex `^([cxk]):([0-9a-f]{24})(?::([0-9a-f]{24}))?$`; ✏️ is a URL button, not a callback. Others: `q:<1-3>` (ask-back choice), `ao:<id>` / `an:<id>` (confirm card), `bc:` / `bs:` (monthly report), `b:`, `ba:`, `bn` (budget tip); see `bot-reports`
  - Button labels: vi `✅ Lưu` / `❌ Huỷ` / `✏️ Sửa`, en `✅ Save` / `❌ Discard` / `✏️ Edit` (`messages.*.buttons.save/discard/edit`)
  - Reply keys: `draft`, `saved`, `discarded`, `notFound`, `alreadyConfirmed`, `today`, `month`, `help`, `linked`, `alreadyLinked`, `pleaseLink`, `tapToLink`, `locked`, `offerTap`, `moved`, `learned`, `hasCategory`
- **Verification / Triage Notes:** Staging has no bots: the webhook points at production, so bot flows are tested only against production or the real-chat script `tools/bot-e2e/bot-e2e.mjs` (needs a fresh code from `bot-e2e.mjs code`). Linked account language (`user.language`) picks the reply language. Locked web account gets `locked` for every message. Replies pass `maySend` (monthly quota gate) except capture and link kinds.

## Zalo bot
- **ID:** `bot-zalo`
- **Source Entry Points:**
  - API / state: `server/src/routes/webhooks.js` (route `/zalo`), `server/src/services/channelUsage.js` (`recordSend`, quota counter)
  - Bot: `server/src/bot/zalo.js` (`handleZaloEvent`, `zalo` adapter), `server/src/bot/core.js`
  - Scripted steps: `tools/bot-e2e/scenarios.json` (ZL-01 to ZL-14)
- **Sub-features:**
  - `No buttons`: a draft is the text plus `replyHint`; the user answers by typing `ok`, `huy` or a new amount.
  - `Amount-only correction`: a single line with only an amount (note empty, e.g. `55k`) while a draft waits edits that draft's amount (`correctDraft`, same service as `PATCH /transactions/:id`) and resends it.
  - `Typed category`: an expense draft filed under `Khác` / `Other` ends with the line `offerType` ("Gõ tên một danh mục để mình ghi nhớ: …", the user's 3 most used categories). While that draft waits, a message that is exactly one of the user's category names (case and accents ignored) moves the draft there and teaches the category the note's first word (`learned`, else `moved`); the draft is sent again. A second answer finds the draft already filed (`hasCategory`).
  - `Other typed words`: `chia N` alone turns the waiting draft into one share of its amount (`nothingToSplit` when nothing waits); `hoàn tác` / `undo` deletes the last transaction this chat confirmed and `khôi phục` brings it back; a lone `1` to `3` after an ask-back picks that option (see `bot-capture`).
  - `Pending order`: `ok` / `huy` act on `chatLinks.pendingTransactionId` or else the newest waiting draft from the chat; the reply names the next waiting draft (`nextPending`). A recurring-bill draft not shown yet (`transactions.undelivered`) is never one of them.
  - `Recurring-bill draft`: the cron makes it the evening before a bill is due (B3) and Zalo cannot be messaged first, so it follows the reply to the user's next text message (`showWaitingRecurring`, one per reply, under the `proactive` guard) with the line `recurringLead` above the draft; only then do `ok`, `huy` and `55k` reach it.
  - `Monthly quota`: every sent message is counted (`recordSend('zalo')`); free plan 3,000/month; non-capture/link replies stop when nearly used up.
  - `Private chats only`: `chat_type` must be `PRIVATE`; only text and image events are handled.
  - `Link`: the Zalo link from the Bot page (`ZALO_BOT_URL`) carries no data, so the user pastes `/link CODE`.
- **User Navigation Path:**
  1. Open the Zalo bot from `Chép mã & mở Zalo` on `/settings#chats`, send `/link <CODE>` → "Đã liên kết với tài khoản" (ZL-01)
  2. Send `grab 32k` → "📝 Chi 32.000 ₫ ..." ending with the "ok / huy" hint (ZL-02)
  3. Send `ok` → "✅ Đã lưu: ..." (ZL-03)
  4. Send `cafe 25k`, then `huy` → "❌ Đã huỷ: ..." (ZL-04, ZL-05)
  5. Send `ok` with nothing waiting → "Không có khoản nháp nào đang chờ." (ZL-06)
  6. Send two lines `an sang 30k` / `tra sua 40k` → two drafts; `ok` saves newest and names the next; second `ok` saves the older (ZL-10 to ZL-13)
  7. Send `/month` (ZL-07, ZL-14)
- **Shortcuts / Bot commands:** Zalo: `/link CODE`, `/start CODE`, `/today`, `/month`, `/dubao`, `/lang vi|en`, `/nhac toi|tuan|tat`, `/hoi <question>`, `/tongket`, `/tuan`, `/thang`, `/visao`, `/ngansach`, `/chep`, `/dunggoiy`, `/dinhky`, `/dongy`, `/thoi`, `/sua <changes>`, `/help`; typed `ok`, `huy` (for drafts), `/dongy` and `/thoi` (for the assistant's confirm card); a bare amount such as `55k` to correct the waiting draft; a category name under a `Khác` draft; `chia N`; `hoàn tác` / `undo`, `khôi phục`; a lone `1` to `3` (an ask-back answer); photo. Zalo's monthly cap cuts the assistant's answers off from 2,400 messages and proactive messages from 2,000 (capture and linking never stop).
- **Programmatic Selectors:**
  - Route: `POST /api/webhooks/zalo` (401 on bad secret)
  - Auth header: `X-Bot-Api-Secret-Token` = `ZALO_WEBHOOK_SECRET`
  - Events: `body.event_name` = `message.text.received` (text) or `message.image.received` (`message.photo_url`, older `message.photo`); body may be wrapped in `{ result }`
  - Callback data / buttons: none (no buttons)
  - Typed words (normalized, accent-insensitive): `ok`, `huy` (so "huỷ" also matches), `hoan tac` / `undo`, `khoi phuc`, `chia N`, a category name, `1` to `3`
  - Reply keys: `draft`, `replyHint`, `nextPending`, `nothingPending`, `saved`, `discarded`, `today`, `month`, `help`, `linked`, `alreadyLinked`, `pleaseLink`, `tapToLink`, `invalidCode`, `offerType`, `moved`, `learned`, `hasCategory`, `nothingToSplit`
- **Verification / Triage Notes:** Staging has no bots (webhook points at production). Zalo ids are stable per user; chat id is `message.chat.id`. Messages delivered twice are deduplicated through the unique `chatRef` (`<messageId>:<line>`).

## WhatsApp bot
- **ID:** `bot-whatsapp`
- **Source Entry Points:**
  - API / state: `server/src/routes/webhooks.js` (routes `GET` and `POST /whatsapp`), `server/src/config/env.js` (`whatsappConfigured`)
  - Bot: `server/src/bot/whatsapp.js` (`handleWhatsAppWebhook`, `whatsapp` adapter), `server/src/bot/core.js`
- **Sub-features:**
  - `Webhook verification`: Meta's setup GET is answered with `hub.challenge` only when `hub.mode=subscribe` and the verify token matches (else 403 `FORBIDDEN`).
  - `Signed POST`: `X-Hub-Signature-256` = `sha256=` + HMAC-SHA256 of the raw body with the app secret; bad or missing gives 401. 503 `FEATURE_NOT_CONFIGURED` when any of the four WhatsApp settings is missing.
  - `BSUID keys`: chat is keyed by `message.from_user_id`; the phone number is never read or stored; replies go to that id.
  - `Reply buttons`: ✅ save, ❌ discard, ✏️ edit (✏️ only when `APP_URL` set; answered with `<APP_URL>/bot` as a message, which redirects to `/`). The result is a new message (WhatsApp can't edit).
  - `Ignored`: group messages, `reaction`, `system`, `statuses[]`, fields other than `messages`.
  - `Long replies`: split in pieces of 4096 chars; button message body cut at 1024.
  - `Deep link`: `https://wa.me/<WHATSAPP_NUMBER>?text=/link <CODE>` (URL-encoded), only when WhatsApp is fully configured.
- **User Navigation Path:**
  1. Web `/settings#chats`, press `Liên kết WhatsApp`, open the WhatsApp link (text `/link <CODE>` prefilled), send → linked reply
  2. Send `phở 45k` → interactive message with buttons "✅ Lưu", "❌ Huỷ", "✏️ Sửa"
  3. Tap "✅ Lưu" → new message "✅ Đã lưu: ..."
  4. Send `/today` or `/month`
- **Shortcuts / Bot commands:** WhatsApp: `/link CODE`, `/start CODE`, `/today`, `/month`, `/dubao`, `/lang vi|en`, `/nhac toi|tuan|tat`, `/chep`, `/dunggoiy`, `/dinhky`, `/ngansach`, `/sua <changes>`, `/help`; typed `ok`, `huy`, `hoàn tác` / `undo`, `khôi phục`, `chia N`; photo. The assistant ones (`/hoi`, `/tongket`, `/tuan`, `/thang`, `/visao`, and a question typed in plain words) answer the help text, and `/dongy` / `/thoi` find no card (`nothingToConfirm`), because WhatsApp has no assistant, no card buttons, no category buttons and no proactive messages yet. Non-text message types get the help reply.
- **Programmatic Selectors:**
  - Route: `GET /api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…`; `POST /api/webhooks/whatsapp` (200 always once signed)
  - Auth: query `hub.verify_token` = `WHATSAPP_VERIFY_TOKEN`; header `X-Hub-Signature-256` with `WHATSAPP_APP_SECRET`
  - Payload: `entry[].changes[].value.messages[]`, `message.type` = `text` | `image` | `interactive` (`button_reply.id`)
  - Button reply ids: `c:<24-hex id>` confirm, `x:<24-hex id>` discard, `e:<24-hex id>` edit (opens `<APP_URL>/bot`, which redirects to `/`); regex `^([cxe]):([0-9a-f]{24})$`
  - Button titles: vi `✅ Lưu` / `❌ Huỷ` / `✏️ Sửa`, en `✅ Save` / `❌ Discard` / `✏️ Edit`
  - Reply keys: same as Telegram
- **Verification / Triage Notes:** Staging has no bots (webhook points at production). No WhatsApp steps exist in `tools/bot-e2e/scenarios.json` (only TG and ZL), so WhatsApp flows are (unverified) by script. Webhook is off without all four WhatsApp env settings.

## Bot capture (text to draft, ok / huy, corrections, questions)
- **ID:** `bot-capture`
- **Source Entry Points:**
  - API / state: `server/src/services/transactions.js` (`parseTransactions`, `confirmTransaction`, `updateTransaction`), `server/src/routes/transactions.js` (`POST /api/transactions/parse`, `POST /api/transactions/:id/confirm`)
  - Bot: `server/src/bot/core.js` (`handleMessage`, `routeText`, `handleButton`, `createDrafts`, `answerPending`, `correctDraft`, `confirm`, `discard`, `fixLast`, `undoLast`, `restoreLast`, `splitPending`, `typedCategory`, `tapCategory`, `draftMessage`), `server/src/bot/parser.js` (`parseText`, `parseLine`, `readFixes`, `loneSplit`, `splitBill`), `server/src/bot/ask.js` (`classify`, `classifyWithRule`), `server/src/bot/period.js`, `server/src/services/draftHints.js`
- **Sub-features:**
  - `Question or capture`: after the photo, `/hoi` and the other commands, the reserved words (`ok`, `huy`, `hoàn tác`, `undo`, `khôi phục`, a lone `1` to `3`, a typed category name on Zalo, `chia N`), `classify()` reads the text. A question (leading `?`, `/hoi`, a trailing `?`, `bao nhiêu`, `chưa` / `không` at the end, `so với`, `tại sao`, `top …`, `tìm …`, and a bare number right after an assistant answer; since T90, rule 7b: one line with a letter and no number at all, such as "xin chào" or "phở") is never drafted or stored: on Telegram and Zalo the agent service answers it; WhatsApp, the agent being off, down or busy, and Zalo past its cap get the help text. A text with an explicit amount, or several lines, is a capture. A tie goes to "question", so no money is created by mistake.
  - `One line, one draft`: first 10 non-empty lines of a message are parsed; each line with an amount becomes a draft (`status: draft`, `source` = platform, `chatRef` = platform + chat id + `<messageId>:<line>`, unique so redeliveries make no duplicate).
  - `Lines without an amount`: reported with `noAmountLines` (line numbers, max amount); no line at all with an amount gives the help text.
  - `Amount syntax`: `45k`, `45 k`, `1tr`, `1.5tr`, `1tr2`, `150.000`, `150000đ`; bare `45` is read as 45,000 (a guess shown in the draft); year/month after "năm"/"tháng" is a date, not money.
  - `Income`: line starting with `+`, words `luong thuong nhan salary bonus received`, or a matching income category keyword; otherwise expense.
  - `Date words`: `hôm qua` / `hqua` / `yesterday`, `dd/mm`, `dd/mm/yyyy`.
  - `Wallet and category`: a word equal to a wallet alias (`mm`, `tm`, `ck`...) picks the wallet, else the user's default wallet, else the first; category by longest whole-word keyword, else the fallback category; leftover words are the note (max 200 chars).
  - `ok` / `huy`: typed, accent-insensitive, confirm or discard the pending draft (all platforms; the only way on Zalo). A recurring-bill draft the cron made and the chat has not shown yet (`transactions.undelivered`) is never the pending draft, so neither `ok` / `huy` nor a bare amount, `/sua`, `chia N` or a typed category name touch it; `pendingDraft()` leaves it out (see `bot-reports` for how it is made and shown).
  - `Double-check lines` (A6): the draft message ends with `hintBig` ("Lớn gấp N lần khoản … thường ngày (…). Gõ nhầm?") when the amount is far above the category's usual one, and `hintDuplicate` for the same amount and category in the last 10 minutes; advice only, nothing is blocked.
  - `Category offer` (A7): an expense draft in the fallback `Khác` / `Other` offers the user's 3 most used categories (Telegram buttons `k:…`, Zalo typed name; WhatsApp none). The chosen category also learns the note's first word.
  - `Fix the last one` (A4): `/sua <changes>` replaces the amount, wallet alias, date or category keyword of the waiting draft, else of the transaction this chat confirmed in the last 15 minutes (`fixed`, `nothingToFix`); an amount change on an expense runs the budget warning again. `hoàn tác` / `undo` soft-deletes that last confirmed transaction (`undone`, `nothingToUndo`) and `khôi phục` restores it (`restored`, `nothingToRestore`).
  - `Split the bill` (A5): `chia N` (N from 2 to 50) inside a line (`cơm 1tr2 chia 4`) makes the draft one share: each share is rounded up to the next 1.000 ₫ and the note ends with `(1.200.000 ₫ ÷ 4)`. Typed alone it does the same to the waiting draft, receipt drafts too (`nothingToSplit` when nothing waits).
  - `Confirm`: same service as the web, adds a budget warning line (`budgetWarning`, over at 100%).
  - `Discard`: soft delete of a draft only.
  - `Correction`: Zalo only, bare-amount reply edits the waiting draft; Telegram and WhatsApp use the ✏️ button which opens `<APP_URL>/bot`, redirected to `/` (Hôm nay) where the draft can be edited with `Sửa`.
  - `Locked user`: web-locked accounts get `locked` and nothing is recorded.
- **User Navigation Path:**
  1. Linked chat: send `phở 45k` → draft message "📝 Chi 45.000 ₫ · <category> · <wallet> · <date> · phở"
  2. Telegram/WhatsApp: tap "✅ Lưu" or "❌ Huỷ"; Zalo: reply `ok` or `huy`
  3. Optional correction: Zalo reply `55k`; Telegram/WhatsApp tap "✏️ Sửa" (opens web `/bot` → `/`, then `Sửa` on the draft)
  4. Multi-line: send `grab 32k` + newline + `cafe 25k` → two drafts
- **Shortcuts / Bot commands:** All platforms: free text lines `<note> <amount> [wallet alias] [hôm qua|dd/mm]`, `+<note> <amount>` for income, `ok`, `huy`, `hoàn tác` / `undo`, `khôi phục`, `chia N`, `/sua <changes>`. Zalo only: bare amount (e.g. `55k`) and a typed category name. Telegram only: category buttons. A question typed in plain words or after `/hoi` goes to the assistant (`bot-reports`), not to capture.
- **Programmatic Selectors:**
  - Route: none of its own (arrives via the webhooks)
  - Telegram callback data: `c:<id>` / `x:<id>`; WhatsApp button ids: `c:<id>` / `x:<id>` / `e:<id>`
  - Typed words: `ok`, `huy`, `hoan tac`, `undo`, `khoi phuc`, `chia N`, `/sua …`
  - Reply keys: `draft`, `replyHint`, `buttons.save/discard/edit`, `nextPending`, `saved`, `discarded`, `notFound`, `alreadyConfirmed`, `nothingPending`, `noAmountLines`, `overallBudget`, `budgetWarning`, `help`, `locked`, `expense`, `income`, `hintBig`, `hintDuplicate`, `offerTap`, `offerType`, `moved`, `learned`, `hasCategory`, `fixed`, `nothingToFix`, `undone`, `nothingToUndo`, `restored`, `nothingToRestore`, `nothingToSplit`
  - Reply text (vi): `📝 …`, `✅ Đã lưu: …`, `❌ Đã huỷ: …`, `Không có khoản nháp nào đang chờ.`, `Không tìm thấy khoản nháp này.`, `Khoản này đã được lưu rồi.`
- **Verification / Triage Notes:** Web quick add and bots share `parseText` and `classify`; web preview is `POST /api/transactions/parse` (max 2000 chars), which answers `question: true` for a question. Draft amounts are checked 1 to 10^13 ₫. Scripted checks: TG-02..06, ZL-02..06, ZL-10..14.

## Bot reports and commands
- **ID:** `bot-reports`
- **Source Entry Points:**
  - API / state: `server/src/services/stats.js` (`daily`, `monthSummary`), `server/src/services/budgets.js` (`listBudgets`, `copyBudgets`, `createBudget`, `suggestBudgets`, `earlyWarnings`), `server/src/services/users.js` (`updateMe`), `server/src/services/agent.js` (`turn`, for `/tongket`, `/tuan`, `/thang`), `server/src/services/cron.js` (the evening digest, the Sunday and day-1 reports, the recurring-bill drafts), `server/src/services/recurring.js` (`detectRecurring`, `recurringBills`)
  - Bot: `server/src/bot/core.js` (`runCommand`, `readCommand`, `setNotify`, `askAgent`, `sendReport`, `budgetOffer`, `handleBudgetButton`, `earlyWarningText`, `recurringList`, `showRecurringDraft`, `showWaitingRecurring`, `sendExplanation`, `budgetCommand`, `handleBudgetTip`), `server/src/bot/parser.js` (`readBudget`), `server/src/bot/telegram.js` (`sendButtons`, the `bc:` / `bs:` presses, `pressBudgetTip`), `server/src/services/budgets.js` (`setBudget`)
- **Sub-features:**
  - `/hoi <question>` (Telegram and Zalo): the text after `/hoi` goes to the agent service (`askAgent`, a chat turn on the chat's own thread) and its answer is the reply: one message of at most 1,500 characters, with the sources line kept. When the agent offers a choice the text is numbered, with one `q:<n>` button per option on Telegram, or a lone `1` to `3` typed on Zalo. A bare `/hoi`, the agent unset, down or busy, WhatsApp, and Zalo past 2,400 messages a month reply the help text instead. A plain-words question with no `/hoi` takes the same route (see `bot-capture`). A confirm card (`/dongy`, `/thoi` below) can come back instead of an answer.
  - `/model …` (T89): **removed by T91**: it is answered like any unknown command (the help text) and `/help` no longer lists it.
  - `/today`: today's expense and income (Asia/Ho_Chi_Minh day) from the same statistics as the dashboard; confirmed transactions only.
  - `/month`: month expense and income, the overall budget usage, then each category budget fullest first (also when there is no overall budget). Each budget line ends with the daily limit (`tối đa …/ngày`) from day 5 of the month.
  - `/dubao` (Express only, no agent): where each budget of this month is heading: the overall budget, then each category budget, with spent, limit, left, days left, the daily limit, the projected end of month and, when it will run out, the date. Before day 5 it replies `paceTooEarly`; with no budget this month `paceNoBudget`.
  - `/lang vi|en`: sets the user's language, same setting as web Settings; replies `languageSet`.
  - `/nhac toi|tuan|tat` (accents and case ignored): sets `users.notify` to `daily` / `weekly` / `off`, the same field as `PATCH /api/users/me { notify }`; replies what was chosen plus where it arrives (`notifyHowTelegram`, `notifyHowZalo`); any other word replies `notifyUsage` and changes nothing.
  - `/tongket`: the evening digest now (agent skill `ban_tin_toi`, a chat turn that names its skill, so a command and no question); one message cut at a line end within 1,500 characters; on Telegram the waiting drafts come again with ✅ / ❌; an empty digest replies `digestQuiet`; agent unset or down replies the help text.
  - `/tuan`, `/thang`: the weekly or monthly report now (agent skills `tong_ket_tuan`, `tong_ket_thang`; a chat turn that names its skill with the text `/tuan` or `/thang`, so a command and no question); this week or this month so far; one message cut at a line end within 1,500 characters; on Telegram `/thang` has `📋 Chép T11` and `✨ Dùng gợi ý` under it (for next month's budgets); agent unset, down or busy replies the help text.
  - `/visao` (agent skill `giai_thich_tang_chi`; a chat turn that names its skill with the text `/visao` and what follows it, so a command and no question): why spending rose against the same days before and one tip; one message within 1,500 characters. When the tip proposes a budget for a category, Telegram has the button `💰 Đặt 750.000 ₫` (`buttons.setBudget`) under it, Zalo ends with `budgetTipHint` and the line `/ngansach Đi lại 750000` to type. Agent unset, down or busy replies the help text.
  - The tip button's tap writes nothing: it replies `budgetAsk` (category, month, new limit and old one) with `✅ Đồng ý` (`ba:<YYYY-MM>:<categoryId>:<limit>`) and `✖️ Thôi` (`bn`); Đồng ý writes the month in its data and replies `budgetCreated`, `budgetChanged` or `budgetSame`; Thôi replies `budgetCancelled`; a category that is not the user's gets `budgetGone`.
  - `/ngansach <category> <amount>` (Express only, no agent): this month's budget for one of the user's own expense categories (name without case or accents), the amount read by the parser; replies `budgetCreated` ("✅ Đã đặt ngân sách \"Ăn uống\" tháng 11/2026: 3.000.000 ₫."), `budgetChanged` (from old to new) or `budgetSame`; an unreadable amount or an empty name replies `budgetUsage`, an unknown category `budgetNoCategory`; nothing is written then.
  - `/chep`, `/dunggoiy` (Express only, no agent): for this month, `/chep` copies last month's budgets (`copyBudgets`), `/dunggoiy` creates the suggested ones (`suggestBudgets` + `createBudget`, a budget that exists is kept); the reply says what was created (`copyDone` / `copyNothing`, `suggestDone` / `suggestAllThere` / `suggestNothing`). The Telegram buttons under the monthly report do the same for the month in their data (`bc:2026-12`, `bs:2026-12`).
  - `/dinhky` (Express only, no agent; Vietnamese only): lists the recurring bills found in the last 180 days, one line each (`recurringItem`: name, amount, days between, next date, confidence, times), at most 8, only those sure enough for a draft (0.7); with reminders off the last line (`recurringOff`) says drafts come only after `/nhac toi` or `/nhac tuan`, with them on `recurringOn`; nothing found replies `recurringNone`.
  - The cron's messages (not a command): the evening digest starts with the early over-budget warning (B2) for `daily` users; the weekly report on Sunday evening and the monthly report on day 1 go to `daily` and `weekly` users; the evening before a recurring bill is due `daily` and `weekly` users get it as a draft (B3, `recurringLead` above the draft; Telegram with ✅ / ❌, Zalo after the reply to the next message; WhatsApp none until T70), see the daily cron in `docs/02` §2.11.2.
  - `/dongy`, `/thoi` (T69, Telegram and Zalo; WhatsApp has no cards until T70): confirm or cancel the newest confirm card this chat waits on (under 10 minutes old); replies the agent's confirm answer or `actionDone` ("Đã xong: <summary>"), `actionCancelled`, `actionAlready`, `actionGone`, `actionFailed`, or `nothingToConfirm` when nothing waits. The card comes from a question such as `/hoi đặt ngân sách đi lại 600k`: the agent's text plus, on Telegram, `✅ Đồng ý` / `✖️ Thôi` (`ao:<actionId>` / `an:<actionId>`; the press takes the buttons off the card and replies in a new message), on Zalo the line `actionHint` that says to type `/dongy` or `/thoi`. A proposal that does not match the user's own words gets `proposalRefused` and no card.
  - `/help`: help text; also the reply to `/start` without a code and to any unknown command, and to text with no amount.
  - Command parsing: `/cmd`, `/cmd@botname`, case-insensitive, argument after whitespace.
- **User Navigation Path:**
  1. In a linked chat send `/today` → "📅 Hôm nay dd/mm/yyyy / Chi: … / Thu: …"
  2. Send `/month` → "📅 Tháng mm/yyyy / Chi / Thu / Ngân sách …"
  2b. Send `/dubao` → "… dự báo ngân sách" lines per budget (from day 5), or `paceTooEarly` / `paceNoBudget`
  3. Send `/lang en` → "Switched to English."; `/lang vi` → "Đã chuyển sang tiếng Việt."
  4. Send `/nhac toi` → "🔔 Đã bật bản tin buổi tối …" plus where it arrives; `/nhac tat` → "🔕 Đã tắt nhắc …"
  5. Send `/tongket` → the digest ("🌙 …" lines from the agent), or `digestQuiet`
  6. Send `/tuan` or `/thang` → the report from the agent; on Telegram `/thang` ends with the buttons `📋 Chép T11` / `✨ Dùng gợi ý` (tap one → "Đã tạo N ngân sách cho 12/2026 …")
  7. Send `/chep` or `/dunggoiy` (the Zalo way) → "Đã tạo N ngân sách cho 12/2026 (ngân sách đã có giữ nguyên)." or the line that there is nothing to do
  8. Send `/visao` → the report with the tip; on Telegram tap `💰 Đặt …` → the question "Đặt ngân sách …?" with `✅ Đồng ý` / `✖️ Thôi`; tap `✅ Đồng ý` → "✅ Đã đặt ngân sách …". Send `/ngansach ăn uống 3tr` → "✅ Đã đặt ngân sách …" (or "đổi … từ … thành …")
  9. Send `/dinhky` → "🔁 Khoản định kỳ trong 180 ngày qua:" and a line such as "• Tiền nhà ~3.500.000 ₫ · ~31 ngày/lần · lần tới ~01/12 · tin cậy 0,79 (5 lần)", then the line about drafts
  10. Send `/hoi đặt ngân sách đi lại 600k` (the model gate open) → "Mình đề xuất: …" with `✅ Đồng ý` / `✖️ Thôi` (Telegram) or the line about `/dongy` (Zalo); tap `✅ Đồng ý` or send `/dongy` → "Đã xong: …"; `/thoi` → "Đã huỷ, không có gì thay đổi: …"
- **Shortcuts / Bot commands:** Telegram, Zalo, WhatsApp (identical): `/today`, `/month`, `/dubao`, `/lang vi`, `/lang en`, `/nhac toi`, `/nhac tuan`, `/nhac tat`, `/tongket`, `/tuan`, `/thang`, `/visao` (the assistant ones answer only on Telegram and Zalo; so does `/hoi <question>`), `/ngansach`, `/chep`, `/dunggoiy`, `/dinhky`, `/dongy`, `/thoi` (the assistant ones, T69, answer only on Telegram and Zalo), `/help`; Telegram buttons `bc:<YYYY-MM>` and `bs:<YYYY-MM>` under the monthly report, `ao:<actionId>` and `an:<actionId>` under a confirm card, `b:<categoryId>:<limit>` under the `/visao` tip and `ba:…` / `bn` under its question, `q:<1-3>` under an ask-back.
- **Programmatic Selectors:**
  - Route: none (via the webhooks)
  - Commands: `/today`, `/month`, `/dubao`, `/hoi <question>`, `/lang <vi|en>`, `/nhac <toi|tuan|tat>`, `/tongket`, `/tuan`, `/thang`, `/visao`, `/ngansach <category> <amount>`, `/chep`, `/dunggoiy`, `/dinhky`, `/dongy`, `/thoi`, `/help`; Telegram callback data `bc:<YYYY-MM>`, `bs:<YYYY-MM>`, `b:<categoryId>:<limit>`, `ba:<YYYY-MM>:<categoryId>:<limit>`, `bn`, `ao:<actionId>`, `an:<actionId>`, `q:<1-3>`
  - Reply keys: `paceHeader`, `paceOverall`, `paceCategory`, `paceNoBudget`, `paceTooEarly`, `actionHint`, `nothingToConfirm`, `today`, `month` (`Tháng`/`Month`, `Ngân sách`/`Budget`), `languageSet`, `notifyDaily`, `notifyWeekly`, `notifyOff`, `notifyHowTelegram`, `notifyHowZalo`, `notifyUsage`, `digestQuiet`, `copyDone`, `copyNothing`, `suggestDone`, `suggestAllThere`, `suggestNothing`, `earlyWarning`, `recurringLead`, `recurringHeader`, `recurringItem`, `recurringNone`, `recurringOn`, `recurringOff`, `buttons.copyBudgets/useSuggested/setBudget/yes/no`, `budgetUsage`, `budgetNoCategory`, `budgetGone`, `budgetCreated`, `budgetChanged`, `budgetSame`, `budgetAsk`, `budgetCancelled`, `budgetTipHint`, `help`, `overallBudget`, `budgetWarning`
  - vi help text: "Gửi mỗi khoản trên một dòng ... Lệnh: /today (hôm nay), /month (tháng này), /dubao (dự báo ngân sách), /visao (vì sao chi nhiều hơn), /ngansach <danh mục> <số tiền> (đặt ngân sách tháng này), /hoi (câu hỏi), /sua (sửa), /tongket (tổng kết hôm nay), /tuan (tổng kết tuần), /thang (tổng kết tháng), /chep (chép ngân sách tháng trước), /dunggoiy (dùng ngân sách gợi ý), /nhac toi|tuan|tat (nhắc), /dinhky (khoản định kỳ), /lang vi|en, /help"
- **Verification / Triage Notes:** TG-07 (`/today`), ZL-07, ZL-14 (`/month`). Seed confirmed transactions first; drafts are not counted. Replies of kind `other` are skipped by `maySend` when the platform's monthly quota is nearly used up.

## Bot linking (link codes, deep links, claim links)
- **ID:** `bot-linking`
- **Source Entry Points:**
  - UI: `client/src/features/bot`, `client/src/features/link` (owned by the web scanners; the `/link?t=<token>` screen and Cài đặt › Kết nối chat, `/settings#chats`)
  - API / state: `server/src/routes/chatLinks.js` (mounted at `/api/chat-links`), `server/src/services/chatLinks.js`
  - Bot: `server/src/bot/core.js` (`linkChat`, `linkInstructions`, `sendLinked`)
- **Sub-features:**
  - `Link code`: `POST /api/chat-links/code` → `{ code, expiresAt, links: { telegram, whatsapp, zalo } }`; 6 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, 10 minutes, single use, hashed; limit 5 per user per 10 minutes (429 `RATE_LIMITED`).
  - `Deep links`: Telegram `https://t.me/<bot>?start=<CODE>` (sends `/start CODE`); WhatsApp `https://wa.me/<number>?text=/link <CODE>`; Zalo is `ZALO_BOT_URL` with no data (user pastes `/link CODE`). A link is `null` when its setting is missing.
  - `Redeem`: `/start CODE` or `/link CODE` from an unlinked chat creates the ChatLink; wrong or expired gives `invalidCode` plus the claim link; already linked gives `alreadyLinked` (a chat stays on its first account).
  - `Claim link`: any message from an unlinked chat is answered with (bilingual) `pleaseLink` + `tapToLink` `<APP_URL>/link?t=<token>` (32 base64url chars, 10 minutes, single use, one live link per chat; no token without `APP_URL`).
  - `Claim`: `POST /api/chat-links/claim/preview` `{ token }` → `{ platform, displayName }`; `POST /api/chat-links/claim` `{ token }` → 201 ChatLink, then the bot messages the chat `linked`; 404 `LINK_TOKEN_INVALID`, 409 `CHAT_ALREADY_LINKED`.
  - `List / unlink`: `GET /api/chat-links`, `DELETE /api/chat-links/:id` (204; also kills the chat's pending claim link), `PATCH /api/chat-links/:id/claim-notice` (204, dismisses the "Not you? Unlink" notice).
  - Unlinked chats store nothing except the claim row; the message text is not kept.
- **User Navigation Path:**
  1. Web: open `/settings#chats`, press `Liên kết <app>` (`POST /api/chat-links/code`), open the Telegram / WhatsApp link, or in Zalo send `/link <CODE>`
  2. Or from an unlinked chat send any message, tap the `<APP_URL>/link?t=<token>` link, sign in on the web and confirm (claim)
  3. Chat replies "✅ Đã liên kết với tài khoản <name>. Thử gửi: phở 45k"
- **Shortcuts / Bot commands:** `/start CODE`, `/link CODE` (all three platforms; Telegram deep link sends `/start CODE`, WhatsApp deep link prefills `/link CODE`).
- **Programmatic Selectors:**
  - Routes: `POST /api/chat-links/code`, `GET /api/chat-links`, `DELETE /api/chat-links/:id`, `POST /api/chat-links/claim/preview`, `POST /api/chat-links/claim`, `PATCH /api/chat-links/:id/claim-notice` (all need a JWT)
  - Web claim route: `/link?t=<token>`; linking section: `/settings#chats` (the old `/bot` redirects to `/`)
  - Reply keys: `linked`, `invalidCode`, `alreadyLinked`, `pleaseLink`, `tapToLink`, `locked`
- **Verification / Triage Notes:** Code expires in 10 minutes; `bot-e2e.mjs code` makes a fresh one (TG-01, ZL-01, TG-09 for the refusal). Staging has no bots, so the chat half cannot be run there. The claim message (`sendLinked`) is sent after the 201 response; a failed send is only logged.

## Receipt photos
- **ID:** `bot-receipt-photos`
- **Source Entry Points:**
  - API / state: `server/src/routes/receipts.js` (`POST /api/receipts`), `server/src/services/receipts.js` (`createReceiptDraft`, `imageType`), `server/src/services/receiptQwen.js` (`qwenToDraft`: the agent's reply to a draft; the name is from the Qwen days), `server/src/services/agent.js` (`readReceipt`). `analyzeReceipt` and `receiptToDraft` (the KIE client) stay in `receipts.js`, unused
  - Bot: `server/src/bot/core.js` (`readReceipt`); downloads in each adapter's `downloadPhoto`
- **Sub-features:**
  - `Chat photo`: a photo in a linked chat gets "🧾 Đang đọc hoá đơn…", then a draft (merchant, total, category) with the platform's buttons; a second line `🧾 N dòng hàng · …` says whether line items add up to the total.
  - `Web upload`: `POST /api/receipts`, multipart field `image`, max 4.5 MB → 201 `{ transaction }` (draft, source "receipt"); 400 missing field, 413 too big, 415 not JPEG or PNG, 422 `RECEIPT_UNREADABLE`, 429 `RATE_LIMITED` (30 reads a day), 503 `AGENT_UNAVAILABLE` / `AGENT_BUSY` / `FEATURE_NOT_CONFIGURED`.
  - `Reader`: Claude Haiku 5.5 through the agent service, `POST ${AGENT_URL}/v1/receipt` with `Authorization: Bearer ${AGENT_SECRET}`, `allowLlm: true` always (no switch, no model gate), 60 s budget; `receiptReads.reader` is `haiku`. A failed call is 503 `AGENT_UNAVAILABLE` (the bot asks for the amount), a photo whose total is not printed is `NO_TOTAL`. There is no other reader and no second model: KIE's client code is kept in `receipts.js` but not called.
  - `Fallback`: none. Unreadable (422 or 415, not JPEG/PNG) gives `receiptUnreadable`, the day's 30 reads used (429) gives `receiptCapReached`, other failures (agent down, busy, over 60 s, not configured) give `receiptUnavailable`; each asks the user to type the amount.
  - `Dedup`: a redelivered photo (same `chatRef`) is not read twice.
- **User Navigation Path:**
  1. Linked chat (Telegram or Zalo), send a receipt photo (JPEG/PNG)
  2. Bot replies "🧾 Đang đọc hoá đơn…"
  3. After a few seconds (60 s at most) a draft arrives with "✅ Lưu" / "❌ Huỷ" (Telegram), or with the "ok / huy" hint (Zalo)
  4. Confirm or discard (TG-10, TG-11, ZL-08, ZL-09)
- **Shortcuts / Bot commands:** Send a photo (Telegram `message.photo`, Zalo `message.image.received`, WhatsApp `message.type=image`). No command.
- **Programmatic Selectors:**
  - Route: `POST /api/receipts` (JWT, multipart `image`); chat photos arrive via the webhooks
  - Reply keys: `readingReceipt`, `receiptItems`, `receiptUnreadable`, `receiptUnavailable`, `receiptCapReached`, `draft`
  - Scripted: `node tools/bot-e2e/bot-e2e.mjs ... --photo <server/test/fixtures/receipts/*.jpg>`, wait up to 60 s
- **Verification / Triage Notes:** Needs `AGENT_URL` / `AGENT_SECRET` and the agent service with its model; staging has no agent (decision D19), so a photo there gets `receiptUnavailable` (unverified). A photo needs a few seconds, up to 60 s when queued. Receipt photos are not covered by a WhatsApp scenario.

## Daily cron and the evening digest
- **ID:** `daily-cron`
- **Source Entry Points:**
  - API / state: `server/src/routes/cron.js` (mounted at `/api/cron`), `server/src/routes/admin.js` (`POST /cron/daily`), `server/src/services/cron.js` (`runDaily`, `reportsDue`, `isoWeek`), `server/src/models/Notice.js`, `server/src/routes/notices.js`, `server/src/services/notices.js`, `server/src/services/agent.js` (`turn`, `trigger: schedule`), `server/src/services/recurring.js`, `vercel.json` (`crons`)
  - UI: the `Chạy nhắc nhở hằng ngày` / `Run the daily reminders` button in `client/src/features/admin/AdminUsersPage.tsx` (`admin-users`), the banner in `client/src/features/dashboard/NoticeBanner.tsx`
  - Bot: `server/src/bot/core.js` (`sendProactive`, `carryNotices`, `fitLines`, `earlyWarningText`, `showRecurringDraft`, `showWaitingRecurring`)
- **Sub-features:**
  - `GET /api/cron/daily`: Vercel's cron (`0 13 * * *`, 20:00 Vietnam time; the function may run 300 s) with `Authorization: Bearer <CRON_SECRET>`; with `CRON_SECRET` unset every call is 401. Answers `{ users, sent, pending, stored, skipped, failed }`.
  - `POST /api/admin/cron/daily` ("Chạy nhắc nhở hằng ngày"): admin only, the same loop; a second press sends nothing again.
  - The loop: active users whose `notify` is `daily` or `weekly` (none saved counts as off), one after the other. Each message has its own `notices` row (`digest` keyed by the Vietnam date, `week` by the ISO week, `month` by the month that ended), written before the send, so a second run sends nothing again.
  - What each user is due: `daily` users get the evening digest (agent skill `ban_tin_toi`), which starts with the early over-budget warning (at most 3 budgets, once per budget per week, kind `pace`); `daily` and `weekly` users get the weekly report on Sunday evening (`tong_ket_tuan`) and the monthly report on day 1 (`tong_ket_thang`, about the month that ended); every looped user may get the recurring bill due tomorrow as a draft (Telegram and Zalo only). An empty text writes nothing.
  - Delivery: the user's first chat in the order Telegram, Zalo, WhatsApp (WhatsApp has no proactive send yet). Telegram directly (the digest then lists the waiting drafts again with buttons; the monthly report carries `bc:` / `bs:` buttons); Zalo-only: the text waits (`pending`) and rides on the user's next text reply while Zalo's count is under 2,000; no chat at all: the row only, and the web shows it as the Copilot note `Copilot nhắn lúc …` on Hôm nay (see `today-page`). A recurring draft on Zalo is made flagged `undelivered` and comes with the next reply.
- **User Navigation Path:**
  1. Opt in: send `/nhac toi` in a linked chat (or `PATCH /api/users/me { "notify": "daily" }`)
  2. An admin clicks `Chạy nhắc nhở hằng ngày` / `Run the daily reminders` on `/admin/users` (or calls `POST /api/admin/cron/daily`) → Telegram gets the digest; on Zalo send any command such as `/today` → the reply ends with the digest
- **Shortcuts / Bot commands:** `/nhac toi|tuan|tat`, `/tongket`, `/tuan`, `/thang` (see `bot-reports`)
- **Programmatic Selectors:**
  - Routes: `GET /api/cron/daily`, `POST /api/admin/cron/daily`, `GET /api/notices/latest`, `POST /api/notices/:id/seen`
  - UI: button `Chạy nhắc nhở hằng ngày` / `Run the daily reminders` (admin:users.cron.run) on `/admin/users`; the Copilot note on Hôm nay, role `status` `Copilot nhắn lúc {time} {day}` / `Copilot wrote at {time} {day}`
  - Env: `CRON_SECRET` (optional)
  - Data: collection `notices` `{ userId, kind (digest|week|month|pace), key, text, pending, createdAt }`, unique on `(userId, kind, key)`; `users.notify`
- **Verification / Triage Notes:** needs the agent service (`AGENT_URL`, `AGENT_SECRET`) and a linked chat; the end-to-end server's agent stub answers `/v1/turn` with canned text and has no `ban_tin_toi` text, so the digest is covered by the Vitest suite (`server/test/proactive.test.js`). Crons do not fire locally or on a branch deploy; staging shares the bot tokens, so remove `CRON_SECRET` there unless it should send.

## Webhook API entry points
- **ID:** `webhooks-api`
- **Source Entry Points:**
  - API / state: `server/src/routes/webhooks.js`, mounted at `/api/webhooks` in `server/src/routes/index.js`; raw body kept for WhatsApp in `server/src/app.js`
  - Registration: `server/src/scripts/setWebhooks.js`
- **Sub-features:**
  - `POST /api/webhooks/telegram`: checks `X-Telegram-Bot-Api-Secret-Token`, answers 200, then `handleTelegramUpdate` runs in `waitUntil`.
  - `POST /api/webhooks/zalo`: checks `X-Bot-Api-Secret-Token`, answers 200, then `handleZaloEvent`.
  - `GET /api/webhooks/whatsapp`: Meta verification handshake (query logged without the token).
  - `POST /api/webhooks/whatsapp`: HMAC `X-Hub-Signature-256`, answers 200, then `handleWhatsAppWebhook`.
  - No JWT on any of them; failures after the 200 are only logged (`<platform> webhook update failed:`).
- **User Navigation Path:**
  1. Platform calls the URL (set with `setWebhooks.js` for Telegram and Zalo, in Meta's dashboard for WhatsApp)
  2. Wrong secret or signature → 401 `UNAUTHENTICATED`; WhatsApp not configured → 503 `FEATURE_NOT_CONFIGURED`; wrong verify token → 403 `FORBIDDEN`
- **Shortcuts / Bot commands:** none
- **Programmatic Selectors:**
  - Routes: `POST /api/webhooks/telegram`, `POST /api/webhooks/zalo`, `GET /api/webhooks/whatsapp`, `POST /api/webhooks/whatsapp`
  - Env: `TELEGRAM_WEBHOOK_SECRET`, `ZALO_WEBHOOK_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`
  - Response: 200 empty body (Telegram, Zalo, WhatsApp POST); WhatsApp GET returns the `hub.challenge` as text/plain
- **Verification / Triage Notes:** Staging has no bots and its webhook points at production. In tests env defaults exist (`test-telegram-secret`, `test-zalo-secret`, `test-whatsapp-*`). Not found in code: any WhatsApp e2e scenario, so there is no entry for one. `docs/testing/bot-e2e.md` was not read; names above come from code and `scenarios.json`.
