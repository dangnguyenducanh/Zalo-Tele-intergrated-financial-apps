# 6. Deployment (Vercel + MongoDB Atlas free)

Target: **0 VND/month**. Web and API on Vercel Hobby, data on an Atlas free cluster, receipt reading in Docker on our own GPU host behind a Cloudflare Tunnel: a local Qwen3.5-2B model reached through the agent service (§6.13; since card T72 it reads every receipt). The small service that answers KIE's contract (§6.6) and KIE itself are kept, but Express does not call them. The planned agent service (§2.11) also runs on that host behind a tunnel of its own, so it adds no bill either (§6.13).

## 6.1 Free tier facts (checked 2026-11-20)

| Service | What we get for free | Limits that matter here |
|---|---|---|
| **Vercel Hobby** | Static hosting + Vercel Functions (Fluid compute) | Function max duration **300 s** (default 300 s); request/response body **4.5 MB**; function bundle 250 MB; an Express app becomes **one** function; `express.static` is ignored (static files are served from build output); Hobby is for **non-commercial** use (a class project qualifies) |
| **MongoDB Atlas Free cluster** (formerly M0) | Shared cluster | **512 MB** storage; one free cluster per project; capped data transfer per rolling 7 days; no backups; can upgrade later |
| **Cloudflare quick tunnel** (`cloudflared tunnel --url …`) | Public HTTPS URL to a local port, no account | Random `*.trycloudflare.com` URL that **changes on every restart**; meant for testing and demos. A named tunnel (free Cloudflare account + own domain) gives a stable URL. Used for the receipt service today and, planned, for the agent service (§6.13) |
| **Telegram Bot API** | Free | Webhook needs HTTPS; bot file downloads ≤ 20 MB |
| **Zalo Bot Platform** (Basic plan) | Free | Up to **3 bots**, each bot talks to at most **50 users**, **3,000 messages/month**; webhook needs HTTPS; messages ≤ 2000 chars; no buttons |
| **WhatsApp Cloud API** (Meta), §2.10 | Messages from users; the bot's replies up to **1,000 a month** per business number (figures from §2.10.1) | Replies past that are billed per message, so a payment method is needed by then; the bot may reply only within **24 h** of the user's last message; up to 3 reply buttons; long replies split at 4096 chars (§2.10.4); webhook needs HTTPS |
| **Vercel Cron Jobs** (Hobby), *planned, §2.11* | Scheduled `GET` calls to our own function | Once a day at most, fired at any time within the scheduled hour, on **production deployments only**, no retry (§2.11.2) |
| **GPU host** (our own machine) | vLLM serving Qwen3.5-2B (Apache-2.0) for receipts (§6.6, about 11 GB of GPU memory); *planned, §2.11:* the agent service with bge-m3. Weights are downloaded once from Hugging Face | One RTX 5880 Ada (48 GB) shared with other services that already use about 30 GB: vLLM gets `--gpu-memory-utilization 0.25` (≈ 12 GB: 4.5 GB of weights + KV cache), bge-m3 ≈ 2.3 GB. At most **8** requests in the model at once and **16** queued; beyond that `AGENT_BUSY` (§6.13) |
| **Gmail SMTP**, *planned, §2.12* | A Google account with an app password | About **500 mails a day**; too many bounces or mails to fake addresses make Google stop the account sending for up to 24 h (§2.12.1). Vercel blocks only port 25, so port 465 works |

**Why not host KIE on Hugging Face Spaces?** Its docs still list a free CPU Basic tier (2 vCPU, 16 GB, sleeps after 48 h idle), but 2026 forum threads report free Docker Spaces being restricted. It is not reliable enough for demo day. Our own machine plus a tunnel is fully under our control.

**Checked on the dev server (192.168.30.28):** Docker 29.1.3 ✅, `cloudflared` at `/usr/local/bin/cloudflared` ✅, Node 22.22.1 ✅, **Vercel CLI not installed**: the scripts run it through `npx`, pinned to **`vercel@66.6.0`** (zero-config Express needs ≥ 47.0.5). The version is set in one place, `VERCEL_CLI` at the top of `tools/deploy.sh`, which `tools/vercel-env-push.sh` also reads, so a new CLI release cannot change a deploy until that line is changed.

## 6.2 MongoDB Atlas (≈ 10 min)

> **Done on 2026-11-20** (project "Project 0"):
> - Free cluster **`finance-btl`** on AWS **us-east-1** (MongoDB 8.0); its host is in `server/.env` only
> - One DB user, auto-created by Atlas, then reduced from *Atlas admin* to **readWriteAnyDatabase**
> - IP access list: `0.0.0.0/0` (Vercel) plus the setup machine's IP
> - The password is not stored by Claude. Paste it with `tools/set-secret.sh MONGODB_PASSWORD` (§6.3), which puts it into `MONGODB_URI` in `server/.env` and pushes that to both Vercel projects. If it's lost, use Database Access → Edit → Edit Password → Autogenerate.

1. Sign in at **cloud.mongodb.com** → create a project, e.g. `finance-btl`.
2. **Create cluster → Free**. Pick a region near the Vercel function region: Vercel Functions default to Washington D.C. (`iad1`), so choose **AWS us-east-1**. If you move the function region (Project → Settings → Functions), match it, e.g. Singapore `sin1` ↔ AWS `ap-southeast-1`.
3. **Database Access → Add user**: user `finance_app`, auto-generated strong password, role **readWriteAnyDatabase** (not `atlasAdmin`). One cluster holds several databases: `finance` (production), `finance_staging` (staging) and `finance_wt<n>` (local worktrees, §6.8), so `readWrite` on `finance` alone is not enough.
4. **Network Access → Add IP → `0.0.0.0/0`**. Vercel functions have dynamic IPs, so this is required on the free plan; a strong DB password is the protection.
5. **Connect → Drivers** → copy the URI and add the DB name:
   `mongodb+srv://finance_app:<password>@<cluster>.mongodb.net/finance?retryWrites=true&w=majority&appName=finance-btl`
   When `MONGODB_DB` is set, it overrides the database name in the URI. That is how one URI serves every environment.
6. Not used here: the **Vercel Marketplace → MongoDB Atlas** integration (creates or links a cluster and injects the URI into one Vercel project). Our scripts set `MONGODB_URI` and the per-target `MONGODB_DB` in both projects themselves (§6.3).

## 6.3 Vercel (≈ 10 min)

**Repo files Vercel needs:**

`api/index.js`
```js
import app from '../server/src/app.js';
export default app;
```

`vercel.json`
```json
{
  "$schema": "https://openapi.vercel.sh/vercel.json",
  "framework": null,
  "installCommand": "npm ci",
  "buildCommand": "npm run build -w client",
  "outputDirectory": "client/dist",
  "functions": { "api/index.js": { "maxDuration": 300 } },
  "rewrites": [
    { "source": "/api/(.*)", "destination": "/api" },
    { "source": "/(.*)", "destination": "/index.html" }
  ]
}
```
Static files from `client/dist` are served first. `/api/*` goes to the Express function, which still sees the original path such as `/api/wallets`. Every other path falls back to the SPA. The planned `/link` screen (§2.10.3) is one of those paths, so `vercel.json` does not change for it. The same holds for the planned `/verify-email` and `/forgot-password` screens (§2.12).

*(Built, T53; §2.11.2.)* The daily cron is one key of `vercel.json`, next to `rewrites`:

```json
  "crons": [
    { "path": "/api/cron/daily", "schedule": "0 13 * * *" }
  ]
```
`0 13 * * *` is 13:00 UTC, so 20:00–20:59 Vietnam time. The function's `maxDuration` is 300 s and the cron's loop is sequential (§4.11). See §6.13.
⚠️ Verify both rewrites in build step 1 (`GET /api/health` and a deep link like `/budgets` on refresh) before building features.

**Projects:** two Vercel projects, **`sochitieu-btl`** (production, DB `finance`) and **`sochitieu-btl-staging`** (staging, DB `finance_staging`). Neither is Git-connected: deploys go through the CLI (below). Build settings live in `vercel.json` (no framework preset, `npm ci`, `npm run build -w client`, output `client/dist`); Node 22.x comes from `engines` in `package.json`. The scripts find the projects through `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID_PROD` and `VERCEL_PROJECT_ID_STAGING` in `server/.env`, so no `vercel link` is needed.

**Environment variables** are copied from `server/.env` by `tools/vercel-env-push.sh staging|production [KEY...]` (all keys, or only the ones named). It sets the project's **Production** environment only, since every deploy is a production deploy. Values go through stdin and are never printed. `tools/set-secret.sh KEY...` asks for each value hidden, saves it in `server/.env`, then pushes the changed keys to **both** projects. Changing them needs a **redeploy**. To switch a secret off, `tools/set-secret.sh --remove KEY...` asks for nothing: it deletes the `KEY=` lines from `server/.env`, then removes the variables from **both** projects (`tools/vercel-env-push.sh staging|production --remove KEY...` does one project). A key that is not in `server/.env` is not an error: it is still removed from Vercel. A failed removal is named by key and the retry command is printed. Both tools answer `--help`. **One pair is never saved in `server/.env`, so there is nothing to copy:** `GMAIL_USER` and `GMAIL_APP_PASSWORD` are set only in the dashboard (§6.14); a line that is there anyway is still pushed. A name that is not a key (`--remove` in the wrong place, a typo) stops the push with the usage and exit 2; nothing is sent.

| Variable | Where it comes from |
|---|---|
| `MONGODB_URI` | Atlas §6.2 (`tools/set-secret.sh MONGODB_PASSWORD` puts the password into it) |
| `JWT_ACCESS_SECRET` | `openssl rand -hex 32` |
| `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL_DAYS` | `15m`, `7` |
| `APP_URL` | per target: `PROD_URL` or `STAGING_URL` from `server/.env` |
| `MONGODB_DB` | per target: `finance` or `finance_staging` |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET` | §6.4 |
| `ZALO_BOT_TOKEN`, `ZALO_WEBHOOK_SECRET`, `ZALO_BOT_URL` | §6.5 |
| `WHATSAPP_NUMBER` | the WhatsApp bot's number, international format, digits only, no leading 0 (e.g. `849…`); optional: without it the link card has no WhatsApp button (§6.12) |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN` | §6.12; all four are needed, or the WhatsApp webhook answers 503 and the link card hides WhatsApp |
| `AGENT_URL`, `AGENT_SECRET` *(built, T48)*, `CRON_SECRET` *(built, T53)*, `ASSISTANT_ENABLED` and `ASSISTANT_CHANNELS` *(built, T64)* | §6.13 (`AGENT_URL` is pushed from `AGENT_PUBLIC_URL`, like `KIE_URL`, to production; **staging gets it only by the explicit** `tools/vercel-env-push.sh staging AGENT_URL`, decision D19) |
| `GMAIL_USER`, `GMAIL_APP_PASSWORD` | set **only in the Vercel dashboard** of both projects, never in `server/.env`, so they are not meant to be in that file (§6.14: a line that is there is still copied by the no-key push). Optional; both are needed for mail |
| `KIE_URL` | the value of `KIE_PUBLIC_URL` (§6.6); if that is empty, a non-local `KIE_URL` is pushed as is |
| `KIE_API_KEY` | §6.6 (the Qwen service and KIE check the same key) |

Kept local and never pushed: `VERCEL_*`, `SEED_*`, `TEST_USER_*`, `PROD_URL`, `STAGING_URL`, `PORT`, `VITE_PORT`, `WT_SLOT`, the local `APP_URL`, `MONGODB_DB` (replaced by the per-target values above) and `KIE_URL`, `KIE_PUBLIC_URL` (`KIE_PUBLIC_URL` is pushed as `KIE_URL`). Built (T48): `AGENT_URL` and `AGENT_PUBLIC_URL` the same way (`AGENT_PUBLIC_URL` is pushed as `AGENT_URL`; the local `AGENT_URL`, the GPU host's own address, is never sent, and with `AGENT_PUBLIC_URL` empty nothing is pushed and the tool says so). **Staging gets `AGENT_URL` only by the explicit push** `tools/vercel-env-push.sh staging AGENT_URL`: a full push to staging, and `AGENT_PUBLIC_URL` (the name `tools/set-secret.sh` passes), skip it there and say so (decision D19, §6.13 Staging). Empty values and `.env.example` placeholders are skipped. Seeding runs locally (§6.7).

The bot variables are the same in both projects. A bot has one webhook, and both point at production (§6.4). The WhatsApp bot works the same way: its callback URL is set once per Meta app (§6.12).

**Deploy** (staging first):

1. `tools/deploy.sh staging` deploys the current checkout with `--prod` to the project's main domain and prints the URL. It runs the pinned Vercel CLI through `npx` and needs a logged-in CLI. The CLI never reads `.gitignore`, so `.vercelignore` keeps every `.env` file (but `.env.example`) and `agent/` out of the upload: the CLI itself skips only `.env.local` and `.env.*.local`, and `server/.env` holds the real keys (BUG-042, TC-NF-19). The deployed API reads its variables from the Vercel project, not from a file.
2. Check staging: `GET /api/health` → `{status:'ok', db:'up'}`, plus a deep link on refresh.
3. `tools/deploy.sh production`, then check it the same way. In the agent flow production is deployed only by the merger's `deploy-production`, after `main` has passed its verify and from a lease on `main`, never from an arbitrary checkout ([08 §8.4](08-agent-workflow.md), R5).

## 6.4 Telegram bot

> **Done on 2026-11-20:** bot **"Sổ Chi Tiêu BTL"**, username **@sochitieu_btl_bot** (https://t.me/sochitieu_btl_bot). Command menu set via `/setcommands`: start, link, today, month, lang, help. The token is in your BotFather chat; save it with `tools/set-secret.sh TELEGRAM_BOT_TOKEN` (§6.3).

1. In Telegram, open **@BotFather** → `/newbot` → name + username → copy the **token**.
2. Generate a secret: `openssl rand -hex 24`.
3. Register the webhook (after the first Vercel deploy) with the **production** URL, `https://sochitieu-btl.vercel.app`. A bot has one webhook, so registering the staging URL takes it away from production. One command registers **both** bots (Telegram and Zalo) and prints only each platform's answer; a bot whose token or secret is missing is skipped:

```bash
node --env-file=server/.env server/src/scripts/setWebhooks.js https://<project>.vercel.app
```

   By hand, for Telegram only. `set-secret.sh` writes the values only to `server/.env` and Vercel, so **load them from `server/.env` first**: in a subshell `( … )`, so they don't stay in your shell, and only the keys the command needs (sourcing the whole file can break on values such as a `MONGODB_URI` with `&`). The token and secret then reach curl **through stdin** (`-K -` reads curl options from it), not as arguments: `printf` is a shell builtin and starts no process, while curl's arguments are visible to every user of the machine in `ps` for as long as curl runs.

```bash
( . <(grep -E '^(TELEGRAM_BOT_TOKEN|TELEGRAM_WEBHOOK_SECRET)=' server/.env)
  printf 'url = https://api.telegram.org/bot%s/setWebhook\ndata = secret_token=%s\n' "$TELEGRAM_BOT_TOKEN" "$TELEGRAM_WEBHOOK_SECRET" |
    curl -s -K - -d "url=https://<project>.vercel.app/api/webhooks/telegram" -d 'allowed_updates=["message","callback_query"]' )
```

4. Check it the same way: `( . <(grep '^TELEGRAM_BOT_TOKEN=' server/.env); printf 'url = https://api.telegram.org/bot%s/getWebhookInfo\n' "$TELEGRAM_BOT_TOKEN" | curl -s -K - )` should show the URL and no `last_error_message`.

## 6.5 Zalo bot

1. Create the bot **in the Zalo phone app** (official guide: bot.zaloplatforms.com/docs/create-bot). It can't be done from Zalo Web, because Zalo Web search doesn't find OA accounts and the creator is a mini app:
   1. Open Zalo → search the OA **"Zalo Bot Manager"** → open the chat.
   2. Tap **"Tạo bot"** in the chat menu to open **Zalo Bot Creator**.
   3. Name it with the required **"Bot" prefix**, e.g. **"Bot Sổ Chi Tiêu"**, fill in the rest, and tap **Tạo Bot**.
   4. Zalo sends the bot info and the **Bot Token** to your Zalo account as a message. Save it with `tools/set-secret.sh ZALO_BOT_TOKEN` (§6.3), which writes `server/.env` and pushes it to both Vercel projects.
2. Generate a secret (8–256 chars): `openssl rand -hex 24`.
3. Register the webhook (polling via `getUpdates` stops working once a webhook is set). `setWebhooks.js` (§6.4) does it together with Telegram; by hand, loading the two keys from `server/.env` and passing them through stdin as in §6.4 (keep the JSON free of spaces: curl reads an unquoted option value up to the first space):

```bash
( . <(grep -E '^(ZALO_BOT_TOKEN|ZALO_WEBHOOK_SECRET)=' server/.env)
  printf 'url = https://bot-api.zaloplatforms.com/bot%s/setWebhook\ndata = {"url":"https://<project>.vercel.app/api/webhooks/zalo","secret_token":"%s"}\n' "$ZALO_BOT_TOKEN" "$ZALO_WEBHOOK_SECRET" |
    curl -s -K - -H 'Content-Type: application/json' )
```

4. Check it with `getWebhookInfo` (same base URL), then send the bot a text and a photo. Look at the **first real payloads** in Vercel → Logs to confirm `event_name`, `message.chat.id` and `message.photo_url` (field names come from community SDKs).
5. `ZALO_BOT_URL` for the link card's **Copy & open Zalo** button (§2.10.2): in **Zalo Bot Creator**, pick the bot to open its details page and copy the bot's share link, an `https://` link such as `https://zalo.me/…` (this menu path is not verified yet: the only source found documents the bot's group-invite link, so check it on a phone and correct this step). Save it with `tools/set-secret.sh ZALO_BOT_URL` (or together with the WhatsApp values, §6.12), then check on a phone that the link opens the bot's chat. Optional: without it, Zalo is left out of the link card, and `/link CODE` still works when typed. The value must start with `https://` and be at most 106 bytes (it goes into the card's QR code), and `WHATSAPP_NUMBER` must be digits only with the country code first (no `+`, spaces, dashes or leading 0): the API checks both at startup and **does not start** with a bad value, so check them before you redeploy.

## 6.6 Receipt service (Qwen; KIE kept as the rollback)

> **Not called since card T72 (2026-11-30).** Express now reads every receipt through the agent service (§6.13: `POST /v1/receipt`), with no switch and no fallback, so `KIE_URL` and the service below are not used by a photo. This section stays as the record of the standalone reader (and of KIE, which it can still replace on the same port) and for its own checks; nothing here is needed for receipts to work.

Receipts were read by **Qwen3.5-2B** on our GPU host (card T79). `agent/receipts/` is a small FastAPI service that answers KIE's contract (`POST /analyze` with `X-KIE-Key`, `GET /health`; [04-backend.md §4.8](04-backend.md#48-receipt-reader-client-servicesreceiptsjs-and-the-qwen-service)). So the app does not change: it still calls `KIE_URL` with `KIE_API_KEY`. **Only one reader listens on `127.0.0.1:8290`**, behind the same tunnel. Switching or rolling back changes which container owns that port; the tunnel URL, the Vercel variables and the deployment stay as they are.

`agent/receipts/compose.yaml` (project `sochitieu-receipts`) has two services, both reachable on the host's loopback only:

| Service (container) | Image | Listens on | Job |
|---|---|---|---|
| `vllm` (`sochitieu-vllm`) | `vllm/vllm-openai@sha256:c1c9f6fd…` (v0.31.0, the full digest is in the file) | `127.0.0.1:8300` (published from the container's port 8000) | Serves `Qwen/Qwen3.5-2B` at revision `15852e8c16360a2fea060d615a32b45270f8a8fc` as `qwen3.5-2b`, with the flags of §6.13. Never exposed through a tunnel |
| `qwen-receipts` | built from `agent/receipts/Dockerfile`, `FROM` the same vLLM image (nothing is installed) | `127.0.0.1:8290` (host network; `QWEN_RECEIPTS_PORT` picks another port for a test) | The contract and the reading method of [§2.6](02-features.md#26-receipt-photos-qwen-on-our-gpu-host). The file system is read-only, so no photo can be written to disk |

**Needs:** an NVIDIA GPU with about 12 GB free (measured: about 11 GB), Docker with Compose v2 and the NVIDIA Container Toolkit, and about 5 GB of disk for the weights in `HF_HOME` (default `~/.cache/huggingface`), downloaded once from Hugging Face.

**Settings of the service** (environment only): `KIE_API_KEY` (required: it refuses to start without it) and `VLLM_URL` (default `http://127.0.0.1:8300/v1`). Compose takes `KIE_API_KEY` from the shell that runs it, and the container keeps it, also across reboots. After changing the key, run the `up` command again. Don't run `docker compose config` while the key is exported: it prints the values.

Run every command below from the repository root of a checkout of the code you want to run, with `server/.env` present. The `( … )` subshell loads only `KIE_API_KEY`, so the key is never typed or printed and does not stay in your shell.

### Start and check (KIE keeps serving)

1. **vLLM.** If a container named `sochitieu-vllm` is already running (`docker ps`), keep it and skip this step. Else:

```bash
docker compose -f agent/receipts/compose.yaml up -d vllm
curl -s http://127.0.0.1:8300/v1/models      # lists qwen3.5-2b once loaded (a few minutes; longer on the first start)
```

2. **The service on a free port**, next to the live KIE:

```bash
( set -a; . <(grep '^KIE_API_KEY=' server/.env); set +a
  QWEN_RECEIPTS_PORT=8291 docker compose -f agent/receipts/compose.yaml up -d --build --no-deps qwen-receipts )
curl -s -w ' %{http_code}\n' http://127.0.0.1:8291/health     # {"status":"ok"} 200: the service reaches the model
```

3. **The contract test** against it, with the 5 sample receipts (needs `npm ci` once):

```bash
( cd server && set -a && . <(grep '^KIE_API_KEY=' .env) && set +a && KIE_URL=http://127.0.0.1:8291 npx vitest run test/kie.contract.test.js )
```

### Switch to Qwen

Photos sent during the few seconds between the two commands get "the receipt reader is not answering".

```bash
docker update --restart=no kie-receipts && docker stop kie-receipts    # KIE stays stopped, also after a reboot
( set -a; . <(grep '^KIE_API_KEY=' server/.env); set +a
  docker compose -f agent/receipts/compose.yaml up -d --build --no-deps qwen-receipts )   # no QWEN_RECEIPTS_PORT: 8290
docker update --restart=unless-stopped qwen-receipts    # always: after a rollback, `up` reuses the stopped container and its policy `no`
curl -s -w ' %{http_code}\n' http://127.0.0.1:8290/health
```

The `docker update` line matters on the second and later switches: the rollback below sets Qwen to `--restart=no`, and `up` starts that same container again without resetting it. Without the line, neither reader would come back after a reboot. Check with `docker inspect -f '{{.HostConfig.RestartPolicy.Name}}' qwen-receipts` (`unless-stopped`).

Then check the public address, `curl -s -w ' %{http_code}\n' <KIE_PUBLIC_URL>/health` → 200, and send one receipt photo from the web or a chat: it becomes a draft in about 10 s.

### Roll back to KIE

```bash
docker update --restart=no qwen-receipts && docker stop qwen-receipts
docker update --restart=unless-stopped kie-receipts && docker start kie-receipts
curl -s -w ' %{http_code}\n' http://127.0.0.1:8290/health     # KIE takes a moment to load
```

vLLM may keep running (it listens on loopback only); `docker stop sochitieu-vllm` frees its GPU memory.

### When something is wrong

- `/health` answers 503: vLLM is down or still loading. Photos get "the receipt reader is not answering" until it is back. Both containers restart by themselves after a reboot (`restart: unless-stopped`).
- `docker logs qwen-receipts` shows one line per request: whether a total was found and how long the reads took, or why it failed. It never holds the key, the photo or anything read from the receipt.
- A total of `""` is a normal answer: no payable total is printed (for example a torn receipt), or the direct read and the line copy do not agree on one (§2.6: a sideways or blurred photo, a total label the picker does not know, a fee printed below the total). The app asks the user to type the amount.

### The tunnel

The public address is a tunnel to port 8290, whichever reader owns it: `cloudflared tunnel --url http://localhost:8290` prints `https://<random>.trycloudflare.com`. Save that URL with `tools/set-secret.sh KIE_PUBLIC_URL` (and `KIE_API_KEY` the same way), then **redeploy**. `server/.env` keeps `KIE_URL` as the local address the dev server calls; Vercel's `KIE_URL` is pushed from `KIE_PUBLIC_URL`. A quick-tunnel URL changes every time `cloudflared` restarts, which means running `tools/set-secret.sh KIE_PUBLIC_URL` again and redeploying. For a stable URL, create a free Cloudflare account and a **named tunnel** on your own domain.

### KIE (the rollback)

How the `kie-receipts` container was set up, on any machine with Docker and about 4 GB of free RAM:

1. `git clone https://github.com/NguyenVanVuongDev/Document-Intelligence-KIE` (author's permission granted).
2. Add the API-key check: a FastAPI dependency on `/analyze` comparing header `X-KIE-Key` with env `KIE_API_KEY`, returning 401 otherwise.
3. Build and run: `docker compose up -d --build`. The first build downloads PaddleOCR models into the image, which takes several minutes. Map port 8000 to host port 8290 (or the port the tunnel points at).
4. Check locally: `curl -s localhost:<port>/health` → `{"status":"ok"}`.

KIE handles **one image at a time** (~20 s each in its own benchmark). In the spike on 16 receipts (2026-11-25) it read 8 payable totals correctly; the Qwen reader read all 16 by taking the total from the line copy alone. The service as shipped shows a total only when the direct read and the line copy agree (§2.6), so it reads 11 of the 14 printed totals and gives `""` on the other 3 (two sideways photos and one degraded printout), both torn receipts included, with no wrong total in any live run. KIE and its container are removed only by a later card.

## 6.7 Seed the database

From your machine, with the Atlas URI in `server/.env`. `MONGODB_DB` picks the database, and a value in the shell wins over `server/.env` (check it if you ran `tools/wt-env.sh` in this shell):

```bash
MONGODB_DB=finance npm run seed -w server                   # production
MONGODB_DB=finance_staging npm run seed:test -w server      # staging
```

`seed` creates the default category templates and the first admin from `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`. `seed:test` also creates **userA** and **userB** from `TEST_USER_A_EMAIL` / `TEST_USER_A_PASSWORD` and `TEST_USER_B_*`. A pair that isn't set is skipped, and existing accounts are left alone, so both are safe to run again. Don't commit those values.

## 6.8 Local development

- `server/.env` (git-ignored) holds the same variables, pointing to the same Atlas cluster with a separate database. `eval "$(tools/wt-env.sh)"` sets `MONGODB_DB=finance_wt<slot>` (the main checkout is slot 0, so `finance_wt0`); a value in the shell wins over `server/.env`.
- `npm run dev` starts the API on `:4100` and Vite on `:5300` with an `/api` proxy, so everything is same-origin like production. (3000/5173 are taken on the dev server; in a treehouse worktree, `eval "$(tools/wt-env.sh)"` gives slot *n* ports `4100+10n` / `5300+10n`.)
- Bots locally: create separate **dev bots** (one Telegram, one Zalo), run `cloudflared tunnel --url http://localhost:4100`, and point the dev bots' webhooks at that URL. The production bots stay attached to Vercel.

## 6.9 Demo-day checklist

- [ ] `https://<project>.vercel.app/api/health` → `{status:'ok', db:'up'}`
- [ ] Register → default wallet and categories appear; log in as the seeded admin → Admin menu visible
- [ ] Telegram: `getWebhookInfo` clean; link via deep link; `phở 45k` → ✅ → shows on the dashboard
- [ ] Zalo: `/link CODE`; `grab 32k` → `ok` → saved
- [ ] Receipts (§6.13): `curl -s http://127.0.0.1:8310/health` → `vllm: ok` on the GPU host; the agent's tunnel is running and `<AGENT_PUBLIC_URL>/health` → 200 (else push the new URL with `tools/set-secret.sh AGENT_PUBLIC_URL`, then redeploy); a receipt photo becomes a draft in about 10 s (60 s at most). With the agent stopped, a photo gets "type the amount" and the web upload answers 503: there is no other reader
- [ ] Light/dark and vi/en switch on login and in the app bar
- [ ] `.env` not in git (`git ls-files | grep -E '(^|/)\.env'` shows only `.env.example`)
- [ ] Real chats after a deploy: `node tools/bot-e2e/bot-e2e.mjs` steps pass (`--target prod` by default; see [docs/testing/bot-e2e.md](testing/bot-e2e.md))
- [ ] *(After the Meta setup, §6.12)* WhatsApp: Meta's **Configuration** panel shows the callback URL saved and `messages` subscribed; **Open WhatsApp** on the link card → Send → "Linked ✓" within 5 s; `phở 45k` → ✅ → saved
- [ ] Zalo: **Copy & open Zalo** opens the bot with `/link CODE` on the clipboard; paste + send → "Linked ✓"
- [ ] An unlinked chat gets a claim link on the production `APP_URL` (`…/link?t=…`); Confirm links it and the chat gets the success message
- [ ] The link card shows only the apps whose settings were pushed
- [ ] The `/link` confirm screen shows the warning ("Only confirm if you just messaged the bot yourself…"); after Confirm the Bot inbox shows "New chat linked from a chat link: … Not you? [Unlink]", and dismissing it keeps it gone after a reload
- [ ] *(Planned, §2.11)* Agent service: the `tunnel` container is up and `AGENT_PUBLIC_URL` is current (the KIE lesson: a dead tunnel silently broke receipts); `https://<agent tunnel>/health` → `vllm: ok`; `nvidia-smi` shows GPU memory headroom; one receipt is read in under 10 s (§6.13)
- [ ] *(Built, T64)* With the admin runtime switch **off**, the drawer shows "Trợ lý AI đang tạm tắt, chỉ trả lời theo mẫu" and "tháng này ăn uống hết bao nhiêu?" in the drawer and on Telegram still gets its exact answer with its sources line (badge "Theo mẫu"); switch it **on** (no redeploy, and `ASSISTANT_ENABLED=true`) → the line is gone and a question that only the model can choose is answered by it (badge "AI"); "tháng 10 thu bao nhiêu" in QuickAdd → nothing saved, the question chip shows
- [ ] *(Planned, §2.11)* A note no keyword matches (e.g. `quà sinh nhật 200k`) lands in Khác/Other → a category suggestion follows the draft within 3 s
- [ ] *(Planned, §2.11)* **Chạy ngay** on the admin page sends the digest to an opted-in Telegram test user; pressing it again sends nothing new
- [ ] *(Planned, §2.11)* Vercel → the production project → **Cron Jobs** lists `/api/cron/daily`
- [ ] *(Planned, §2.11)* Stop the agent service (`docker compose -p sochitieu-agent stop agent`) → a question gets the help text, a photo is not read: the bot asks for the amount and the web upload answers 503 `AGENT_UNAVAILABLE` (no other reader steps in); start it again
- [ ] *(Built, T85, §2.13)* Monitoring: `/admin/health` shows Express, MongoDB, the agent (public, with its "on the GPU host" line), vLLM and the embedder green with a check from the last 2 minutes (`monitor` is running); the heal cron job is installed (`crontab -l` shows `tools/heal-agent-tunnel.sh`) and `heal.log` shows no failed heal today
- [ ] *(Planned, §2.12)* Register a new address → the code arrives within about 15 s (check spam) → entering it lands on the Dashboard; **Forgot password?** → code → new password → the old one fails
- [ ] *(After the Meta setup, §6.12)* WhatsApp: the linked chat shows the profile name, and the test phone's number appears nowhere in the app (Bot inbox, Transactions, Admin) or in the API responses in DevTools

## 6.10 CI

`.github/workflows/ci.yml` runs on every pull request and on pushes to `main` and `staging` (Node 22): `npm ci`, `npm run typecheck` (client), `npm run lint` (ESLint), `npm test` (Vitest, server then client). Then the receipt service's Python tests: Python 3.12, `pip install -r agent/receipts/requirements-ci.txt` (the versions inside its vLLM image), `python -m pytest agent/receipts` with a fake model (no GPU; a request to any other address fails the test). The reader contract test skips itself when `KIE_URL` doesn't answer `/health`, so it always skips in CI. JUnit results are uploaded as the `test-results` artifact.

The same `ci` job then tests the agent service (T44), after `npm test` on purpose: Python 3.12 (`actions/setup-python`), `pip install -r agent/requirements-dev.txt` (the pinned FastAPI, uvicorn, LangGraph, pymongo and openai, plus httpx and pytest; **never** sentence-transformers or torch), and `npm run test:agent` with `HF_HUB_OFFLINE=1` and no `VLLM_BASE_URL`. The pytest fixture starts the `mongod` binary that mongodb-memory-server downloaded during `npm test` (it asks that package for the path; locally the first run downloads it), on a free port with authentication, so the database-role tests run against a real MongoDB. No GPU, model weights or network service are used, and the tests fail if they try. Its JUnit file is `test-results/agent-pytest.xml`, uploaded as the `agent-test-results` artifact. The required `ci` check covers both. To run it by hand: `python3.12 -m venv agent/.venv && agent/.venv/bin/pip install -r agent/requirements-dev.txt`, then `PATH="$PWD/agent/.venv/bin:$PATH" npm run test:agent`.

CI does **not** run the Playwright e2e suite (`npm run test:e2e`) and does not deploy. Deploys are manual (§6.3), and the real-chat check above is run by hand after one.

## 6.11 Sources

- Vercel: [Express on Vercel](https://vercel.com/docs/frameworks/backend/express), [@vercel/functions (`waitUntil`, `attachDatabasePool`)](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package), [Functions limitations](https://vercel.com/docs/functions/limitations), [Hobby plan](https://vercel.com/docs/plans/hobby), [Fluid compute defaults changelog](https://vercel.com/changelog/higher-defaults-and-limits-for-vercel-functions-running-fluid-compute)
- MongoDB: [Free cluster limitations](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/), [Atlas ↔ Vercel integration](https://mongodb.com/docs/atlas/reference/partner-integrations/vercel), [Atlas on Vercel Marketplace](https://vercel.com/blog/mongodb-atlas-is-now-available-on-the-vercel-marketplace)
- Telegram: [Bot API](https://core.telegram.org/bots/api) (`setWebhook`, `getFile`, inline keyboards)
- Zalo: [Zalo Bot Platform docs (mirror)](https://context7.com/websites/bot_zaloplatforms/llms.txt?tokens=10000); payload fields cross-checked in [chat-adapter-zalo](https://github.com/buiducnhat/chat-adapter-zalo) (`src/types.ts`, `src/adapter.ts`) and [Zalo-Bot-Node-SDK](https://github.com/inti25/Zalo-Bot-Node-SDK)
- WhatsApp Cloud API (Meta, checked 2026-11-25, for §6.12): [Get started](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started) (use case, API Setup, system-user token), [Access tokens](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens), [Register a business phone number](https://developers.facebook.com/docs/whatsapp/cloud-api/reference/registration), [Display names](https://developers.facebook.com/documentation/business-messaging/whatsapp/display-names), [Create a webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint) (verify token, Configuration panel), [Webhooks overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview) (permissions, fields), [Managing webhooks](https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/manage-webhooks) (`subscribed_apps`)
- Zalo bot link: [Using a Zalo Bot in group chats](https://bot.zapps.me/en/docs/build-bot-interaction-with-group) (the bot's details page in Zalo Bot Creator; it documents the group-invite link, not a 1:1 share link)
- Agent service and local model (for §6.13): [Qwen/Qwen3.5-2B model card](https://huggingface.co/Qwen/Qwen3.5-2B) (non-thinking mode, sampling settings), [BAAI/bge-m3](https://huggingface.co/BAAI/bge-m3), [vLLM docs](https://docs.vllm.ai/) (OpenAI-compatible server, structured outputs, Docker image `vllm/vllm-openai`), [LangGraph](https://langchain-ai.github.io/langgraph/), [Atlas custom database roles](https://www.mongodb.com/docs/atlas/security-add-mongodb-roles/) (also on free clusters, checked 2026-11-25), [Cloudflare quick tunnels](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/do-more-with-tunnels/trycloudflare/)
- Vercel Cron Jobs (for §6.13): [Cron jobs](https://vercel.com/docs/cron-jobs), [Managing cron jobs](https://vercel.com/docs/cron-jobs/manage-cron-jobs) (`CRON_SECRET`, Hobby limits)
- Gmail (for §6.14): [Sign in with app passwords](https://support.google.com/accounts/answer/185833), [Nodemailer with Gmail](https://nodemailer.com/usage/using-gmail/)
- KIE: [Document-Intelligence-KIE](https://github.com/NguyenVanVuongDev/Document-Intelligence-KIE) (`README.md`, `src/api/main.py`, `Dockerfile`)
- Hugging Face: [Spaces overview](https://huggingface.co/docs/hub/en/spaces-overview), [2026 community thread on free CPU Spaces](https://discuss.huggingface.co/t/official-community-complaint-revert-free-cpu-basic-spaces-and-remove-anti-developer-sdk-restrictions/177703)

## 6.12 WhatsApp Cloud API (Meta) setup (§2.10)

> **The adapter is built (card T34, #74); the Meta side is yours.** `server/src/bot/whatsapp.js` and the route `/api/webhooks/whatsapp` are in the code, and nothing was ever sent to Meta by the build: its tests stub the Graph API. Until you have done the steps below the app deploys and works with WhatsApp off: with any of the four webhook settings unset, `GET` and `POST /api/webhooks/whatsapp` answer 503 and the link card hides WhatsApp, even when `WHATSAPP_NUMBER` is set. Do the steps in this order, once. The bot talks to Meta's WhatsApp Cloud API directly, with no provider in between.

**In short:** (1) create the Meta app and the business number (Meta's side, steps 1–4); (2) `tools/set-secret.sh` the six values and redeploy; (3) register the number; (4) enter the callback URL and verify token in Meta's dashboard and subscribe to `messages`; (5) send `phở 45k` from a phone.

**On Meta's side** (once; §2.10.1 lists what the owner needs):

1. At **developers.facebook.com** → **My Apps → Create app**, choose the **WhatsApp** use case ("Connect with customers through WhatsApp") and attach a **Meta business portfolio** (create one if you have none).
2. In the app: **Use cases → Customize → API Setup** (older apps: **WhatsApp → API Setup**). Connect or create the **WhatsApp Business account**, then add the bot's phone number (**From** → add a new number):
   - a number that is **not already on WhatsApp** and can receive an SMS or a voice call for the code;
   - the **display name** the chat shows. Meta reviews it; the status is in **WhatsApp Manager → Account tools → Phone numbers**.
3. **Permanent token** in **Business settings → Users → System users**: **Add** an **Admin** system user → **Assign assets**: the app (**Manage app**, full control) and the WhatsApp account (full control) → **Generate token**: pick the app, expiry **Never**, permissions `business_management`, `whatsapp_business_messaging`, `whatsapp_business_management`. Meta shows it once, so paste it straight into `tools/set-secret.sh` (below). Don't use the temporary token from API Setup: it expires within a day.
4. **Payment method:** the bot's replies are free only up to the monthly allowance (§2.10.1). Add a payment method to the WhatsApp Business account (Meta Business Suite → WhatsApp Manager) before the bot gets past it.

**Where each value comes from:**

| Variable | Where it comes from |
|---|---|
| `WHATSAPP_ACCESS_TOKEN` | the system-user token (step 3) |
| `WHATSAPP_PHONE_NUMBER_ID` | **API Setup**, under the selected **From** number: **Phone number ID** (not the WhatsApp Business account ID shown next to it) |
| `WHATSAPP_APP_SECRET` | **App settings → Basic → App secret → Show**. It signs every webhook `POST` (`X-Hub-Signature-256`, §2.10.4) |
| `WHATSAPP_VERIFY_TOKEN` | you choose it: `openssl rand -hex 24`. It goes into Meta's **Verify token** field below and is only used for Meta's `GET` setup check |
| `WHATSAPP_NUMBER` | the business number in international format, **digits only** (country code first, no `+`, spaces or leading 0), for `wa.me` links |
| `ZALO_BOT_URL` | §6.5 step 5 |

**Save and push** all six at once:

```bash
tools/set-secret.sh WHATSAPP_ACCESS_TOKEN WHATSAPP_PHONE_NUMBER_ID WHATSAPP_APP_SECRET WHATSAPP_VERIFY_TOKEN WHATSAPP_NUMBER ZALO_BOT_URL
```

It saves them in `server/.env` and pushes them to **both** Vercel projects. The scripts don't change for this: none of the six is on the local-only list in `tools/vercel-env-push.sh`, so they are pushed as typed, like the Telegram and Zalo keys. If a push fails, repeat it with `tools/vercel-env-push.sh production WHATSAPP_ACCESS_TOKEN …` (and `staging`). Then **redeploy** (`tools/deploy.sh production`): Meta's setup check below needs `WHATSAPP_VERIFY_TOKEN` live. `.env.example` lists the six names without values.

**Register the number and the webhook** (after that deploy; production URL, as in §6.4):

1. Register the number for the Cloud API, once, with a 6-digit two-step verification PIN you choose (keep it: Meta asks for it to change or remove the number). `<version>` is the Graph API version pinned in the adapter: `v26.0` (`GRAPH_VERSION` in `server/src/bot/whatsapp.js`, §2.10.4; Meta's changelog lists it as supported until July 2028). Load the two keys from `server/.env` first, and pass the token through stdin as in §6.4: `-H @-` reads the `Authorization` header from stdin, so the token never appears in curl's arguments (visible in `ps`):

```bash
( . <(grep -E '^(WHATSAPP_ACCESS_TOKEN|WHATSAPP_PHONE_NUMBER_ID)=' server/.env)
  printf 'Authorization: Bearer %s\n' "$WHATSAPP_ACCESS_TOKEN" |
    curl -s "https://graph.facebook.com/<version>/$WHATSAPP_PHONE_NUMBER_ID/register" -H @- -H 'Content-Type: application/json' -d '{"messaging_product":"whatsapp","pin":"<6 digits>"}' )
```

   Check it: `GET https://graph.facebook.com/<version>/$WHATSAPP_PHONE_NUMBER_ID?fields=status,name_status` (same subshell, header through stdin) shows `status: CONNECTED`, and `name_status` tells whether the display name is approved. If the display name is changed later, register again once Meta approves the new name.
2. **Use cases → Customize → Configuration** (older apps: **WhatsApp → Configuration**): **Callback URL** `https://sochitieu-btl.vercel.app/api/webhooks/whatsapp`, **Verify token** = the `WHATSAPP_VERIFY_TOKEN` value → **Verify and save**. Meta sends the `GET` setup check (§2.10.4) and saves only if the route answers 200 with `hub.challenge`.
3. Under **Webhook fields**, **Subscribe** to `messages` only. It carries incoming messages and the sent/delivered/read statuses, which the route ignores.
4. Check it: send `phở 45k` to the business number from a phone; the draft comes back with ✅ / ❌ / ✏️ buttons and the `POST` shows in Vercel → Logs. If Meta's dashboard test reaches the route but real messages never do, the app may not be subscribed to the WhatsApp Business account: `GET https://graph.facebook.com/<version>/<WABA_ID>/subscribed_apps` should list it, and a `POST` to the same URL with the access token subscribes it.

A Meta app has one callback URL, so, like the Telegram and Zalo bots, the WhatsApp bot points at production only.

`setWebhooks.js` (§6.4) has a `whatsapp` entry. With the four settings present it calls nothing and prints `whatsapp: manual: …` with the callback URL to enter: Meta keeps the callback URL on the app, and a script could set it only through the Graph API's app subscriptions with an app token, which needs the app ID, and the app ID is not one of the six variables. So steps 2–3 above are the way. Without the settings it prints `whatsapp: skipped: …`, as it does for Telegram and Zalo.

**If something fails** (the Vercel logs show the status of every call):

- **Verify and save** is refused: a `503` on the `GET` means one of the four settings is missing in that Vercel project or the deploy is older than the push (redeploy); a `403` means the **Verify token** typed in Meta differs from `WHATSAPP_VERIFY_TOKEN`.
- Meta's dashboard test works but your own messages don't arrive: the app is not subscribed to the WhatsApp Business account (`subscribed_apps`, step 4 above). A `401` on the `POST` has two causes, and the log tells them apart: each refused `POST` writes one warning with its request id, and never the signature or any secret.
  - `<request id> whatsapp webhook: signature mismatch`: the body arrived but its signature is wrong or missing. `WHATSAPP_APP_SECRET` is not the secret of the app that owns the webhook (**App settings → Basic**, the same app as the number), or something other than Meta is calling.
  - `<request id> whatsapp webhook: no raw body (content-type …)`: the server kept no raw bytes to check the signature against, because the request was not JSON (the content type is in the line) or the platform handed Express a body it had already read ([04-backend.md §4.1](04-backend.md)). The app secret is not the problem; tests cannot show this one, so tell the developer, with the request id from the log.
- The bot is silent and the log says `WhatsApp send failed: …`: the access token is expired or lacks `whatsapp_business_messaging` (code 190 or 10), or the 24-hour window was closed (code 131047): only reply to a message you just sent. Nothing in the log contains the token.
- A user who changed their phone number may get a new BSUID: the bot then sees a new, unlinked chat and sends the claim link, and the user links again.

**When settings are missing** (§2.10.2, §2.10.5):

- The webhook-registration script skips that platform and prints `skipped: …`, as it does for Telegram and Zalo today.
- The link card leaves the app out of the picker: `POST /api/chat-links/code` returns `null` for its entry in `links`. WhatsApp's link is built from `WHATSAPP_NUMBER` and Zalo's is `ZALO_BOT_URL`, so without them the button is hidden (§2.10.2). WhatsApp is also hidden while any of the four webhook settings in the next point is unset (card T34, #74; `createLinkCode` checks `whatsappConfigured()`). Telegram's button follows the same rule with `TELEGRAM_BOT_USERNAME`. The card's side of this rule is built (card T32).
- If any of `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_APP_SECRET` and `WHATSAPP_VERIFY_TOKEN` is unset, the WhatsApp webhook is disabled: `GET` and `POST /api/webhooks/whatsapp` answer 503 `FEATURE_NOT_CONFIGURED` and process nothing (card T34, #74; [04-backend.md §4.2](04-backend.md#42-configuration)). So staging deploys and works without the WhatsApp settings, with WhatsApp hidden and its webhook off.

## 6.13 Agent service and local model (planned, §2.11)

> **Planned (§2.11), partly built.** The scaffold of the agent service is built (T44): `agent/` has `/health`, the bearer check, `python -m agent.setup`, the role definition `agent/role.json`, the Dockerfile and `agent/docker-compose.yml` with `agent` and `tunnel`. Beside it, `agent/receipts/` (§6.6) is the standalone receipt service; it already runs this section's vLLM and model, which the agent service reuses rather than starting a second one. Receipts: since card T72 Qwen reads them through the agent service's `/v1/receipt`, whatever the model gate says, and nothing else reads them (the owner's choice of 2026-11-30: no `RECEIPT_READER`, no KIE fallback); the standalone service of §6.6 is kept and unused. There is still no question engine, no `services/agent.js`, none of these variables in `server/src/config/env.js` (since written: `services/agent.js` and `AGENT_URL`/`AGENT_SECRET` by T48; the `crons` entry in `vercel.json`, `CRON_SECRET` and the `/api/cron/daily` route by T53). Do these steps when the agent service and `services/agent.js` are merged. The design is in [01-architecture.md §1.9](01-architecture.md#19-agent-service-and-local-model-planned-211) and [§2.11.4](02-features.md#2114-local-model-layer-qwen35-2b-on-vllm). Choices marked ⚑ are recommendations. **Built (T63): the model layer.** `agent/docker-compose.yml` has the `vllm` service, the agent reads `VLLM_BASE_URL` (loopback only) and `/health` says whether vLLM is `ok` or `down`. With the model gate open (T64 builds Express's half) the model picks among the close skills of a question and rewrites a follow-up; with the gate closed, vLLM stopped or anything failing, the rules answer exactly as in Stage R. The agent starts and answers with vLLM stopped.

**What runs where.** Express on Vercel stays the only public API. On the GPU host, one `docker compose` project, `sochitieu-agent`, runs three services:

| Service | Image | Listens on | Job |
|---|---|---|---|
| `vllm` | `vllm/vllm-openai:v0.31.0` (pinned; §6.6 pins it by digest) | `127.0.0.1:8300` only | Serves `Qwen/Qwen3.5-2B` as `qwen3.5-2b` (OpenAI-compatible API) |
| `agent` | built from `agent/` (Python 3.12) | `127.0.0.1:8310` only | FastAPI + LangGraph, with the bge-m3 embedder in the same process |
| `tunnel` | `cloudflare/cloudflared` (tag pinned at setup) | — | Quick tunnel to the agent only. vLLM is never exposed |

### GPU host requirements

- An NVIDIA GPU with **≥ 12 GB free** for vLLM plus about 2.3 GB for bge-m3. The team's host has an RTX 5880 Ada (48 GB), of which other services already use about 30 GB, so vLLM is held to `--gpu-memory-utilization 0.25`.
- Docker with Compose v2 and the NVIDIA Container Toolkit (`docker run --rm --gpus all <any CUDA image> nvidia-smi` works).
- About **10 GB of disk** for the model cache (`HF_HOME`): Qwen3.5-2B ≈ 4.5 GB and bge-m3 ≈ 2.3 GB, downloaded once.
- Outbound HTTPS to Hugging Face (first start), Cloudflare (the tunnel) and Atlas (port 27017). Nothing inbound: the tunnel dials out. *Built (T88–T90, §2.14): also outbound HTTPS (port 443) to `api.anthropic.com`, from the `agent` container only (it is on the host network, so the host's own firewall decides; no proxy setting is read). If that destination is blocked, Haiku calls fail like any `ModelFailed` and every user is answered as on Qwen.*

### The vLLM command and model pinning

The command the `vllm` service runs (the same command works by hand for a test):

```bash
vllm serve Qwen/Qwen3.5-2B --served-model-name qwen3.5-2b --host 127.0.0.1 --port 8300 \
  --max-model-len 16384 --gpu-memory-utilization 0.25 --max-num-seqs 8 \
  --enable-auto-tool-choice --tool-call-parser qwen3_coder \
  --limit-mm-per-prompt '{"image": 1}'
```

- Non-thinking mode only (the model card warns the 2B model loops in thinking mode). The agent sends structured requests through `response_format: {type: json_schema}` (guided JSON) for `decide`, `read_receipt` and `llm_choose`.
- **Pinning.** At setup, record the Hugging Face commit hash of `Qwen/Qwen3.5-2B` and of `BAAI/bge-m3` in `agent/models.lock` (committed). Qwen's is recorded (`15852e8c…`, the one the receipts project runs); bge-m3's is recorded at go-live. The compose file passes the Qwen hash to vLLM as `--revision`, and the agent loads bge-m3 at its hash. The vLLM image tag and the Python packages are pinned too (versions in [01-architecture.md §1.4](01-architecture.md#14-tech-stack)). Change a pin only together with a run of the skill and receipt evals ([07-testing.md](07-testing.md)).

### The compose project (`agent/docker-compose.yml`)

**Built (T44):** `agent/docker-compose.yml` runs `agent` and `tunnel` only, both on the host network (so `127.0.0.1` is the host's loopback and no port is published). `agent` is built from `agent/Dockerfile` (Python 3.12.13; `requirements.txt` and `requirements-model.txt`, so sentence-transformers and torch are installed in the image only; the code is copied to `/app/agent`, keeping the `agent.` import path), reads `agent/.env`, mounts `HF_HOME` (compose reads it from `agent/.env`), runs as a non-root user (uid 10001), read-only with no capabilities and starts `uvicorn agent.app:create_app --factory` on `127.0.0.1:8310` without an access log. It loads bge-m3 at the `agent/models.lock` hash when it starts, so it refuses to start while that file still holds a placeholder. `tunnel` is `cloudflare/cloudflared:2026.11.2` (non-root already), also read-only with no capabilities and `no-new-privileges`. The `vllm` service and the agent's `depends_on` it were added by T63 (below).

**Built (T63): the `vllm` service.** `agent/docker-compose.yml` now has three services, all on the host network:
- `vllm`: the digest-pinned image of §6.6 (`vllm/vllm-openai@sha256:c1c9f6fd…`, v0.31.0) with the command of "The vLLM command" above, `--host 127.0.0.1 --port 8300` (this machine only; the tunnel points at the agent, never at vLLM), `--revision` the Qwen hash of `agent/models.lock` (a test keeps the two, and the receipts project's, equal), `--no-enable-log-requests` (no request line, so no prompt, in the log), the GPU reservation and `restart: unless-stopped`. It has the fixed container name `sochitieu-vllm`, the same as in §6.6, so a second copy (another 12 GB of GPU memory) cannot start.
- `agent`: `depends_on: vllm` with `required: false`. It never needs vLLM to start or to answer: with the model stopped it answers by rules (§2.11.3) and `/health` says `"vllm": "down"`. It reaches the model at `VLLM_BASE_URL`.
- `tunnel`: unchanged.

**vLLM is already running from §6.6?** Then keep it and start the rest only: `docker compose -p sochitieu-agent up -d --build --no-deps agent tunnel` (a plain `up` would try to create a second `sochitieu-vllm` and stop on the name). On a host that runs neither, a plain `docker compose -p sochitieu-agent up -d --build` starts all three, and §6.6's receipt service can then use this project's vLLM. Only one project owns the container at a time.

Compose reads `HF_HOME` from `agent/.env` for the volume paths. The `agent` image starts uvicorn on `127.0.0.1:8310`.

**Port 8310 already taken on the host?** Run the agent on another port with a compose override file (for example `agent/docker-compose.override.yml`, which compose reads on its own; keep it on that host and do not commit it): give `agent` a `command` that starts the same uvicorn line with the new `--port`, and give `tunnel` a `command` whose `--url` points at `http://127.0.0.1:<new port>`. Express never uses the port, only the tunnel URL (`AGENT_PUBLIC_URL`, pushed as `AGENT_URL`), so nothing else changes; use the new port in the local `curl` checks of this section.

### Atlas: a custom role and the user `sochitieu_agent`

The agent service never uses the app's `finance_app` user. In Atlas → the project → **Database & Network Access**:

1. **Custom Roles → Add New Custom Role**, name `sochitieuAgent`, with these **Collection Actions** on database `finance` (the committed definition is `agent/role.json`; the tests build the role from that file):

| Actions | Collections |
|---|---|
| `find` | `usersForAgent`, `categories`, `wallets`, `transactions`, `budgets` |
| `find`, `insert`, `update` | `pendingActions` |
| `find`, `insert`, `update`, `remove` | `agentSkills`, `agentTools`, `agentTurns`, `agentMemory`, `agentCategoryVectors`, `receiptReads` |
| `find`, `insert`, `remove`, `collStats` | `turnTraces` *(built, T83: one row per agent request; the size cap deletes the oldest rows and reads the size)* |
| `insert` | `agentHealthChecks` *(built, T85: `monitor`'s row every 60 s; Express reads it)* |
| `find`, `insert`, `update` | `agentConfigVersions` *(built, T86: the saved versions of prompts, skills and tools, `update` only flips `active`; nothing is ever removed)* |
| `find`, `insert`, `update` | `modelUsage` *(built, T88–T90, §2.14: the month's Haiku spend, one row per month; Express reads it with the app user)* |

   **Nothing on `users`** (decision D15, default taken 2026-11-25): a role cannot limit the fields of a collection, so `find` on `users` would let the agent read every password hash. `usersForAgent` is a view on `users` that shows only `_id`, `language` and `assistantOn`; step 2 creates it, and the role can list it before it exists. No database or global actions, no index or drop right (D14). Free clusters support custom roles and views; a change can take up to 30 s to apply. For another database (staging, `finance_staging`) repeat the three rows for that database. *(Built, T88–T90, §2.14: add the `modelUsage` row to the custom role in the Atlas UI (Database & Network Access → Custom Roles → `sochitieuAgent` → Edit) and to `agent/role.json`, then run `python -m agent.setup` again with the app user: it creates the collection and its unique index and prints `finance: 11 agent collections with their indexes, view usersForAgent`. Do both before the agent that uses it is deployed. An agent started before the role has the right still starts and answers; Haiku then counts as unavailable, because the month's spend cannot be read.)*
2. **Collections, indexes and the view** (the TTL and unique indexes of [03-database.md](03-database.md) §3.7, and `usersForAgent`) are created with the **app user**, because `sochitieu_agent` has no right to create them (decision D14, default taken 2026-11-25) and the service creates nothing when it starts. From the repository, with Python 3.12 and `pip install -r agent/requirements.txt`, and the app user's string read from `server/.env` without typing it:

```bash
MONGODB_URI="$(grep -E '^MONGODB_URI=' server/.env | cut -d= -f2-)" MONGODB_DB=finance python -m agent.setup
```

   It prints `finance: 10 agent collections with their indexes, view usersForAgent` (the eighth, `turnTraces`, since T83, and the ninth and tenth, `agentHealthChecks` and `agentConfigVersions`, since T85 and T86: run it again with the app user after those cards, and widen the role with them: the table above and `agent/role.json`). `MONGODB_DB` is optional when the URI names the database. Running it again is safe, and it is **run again after any card that changes an agent index or the `usersForAgent` view** (such a card says so). `python -m agent.setup --help` shows the usage. Setup stops with "setup needs the app user" if it is given `sochitieu_agent`'s string.
3. **Database Users → Add New Database User**: `sochitieu_agent`, **Autogenerate Secure Password**, role: only the custom role `sochitieuAgent`. The network access list already allows `0.0.0.0/0` (§6.2).
4. Its URI, with the database name: `mongodb+srv://sochitieu_agent:<password>@<cluster>.mongodb.net/finance?retryWrites=true&w=majority&appName=sochitieu-agent`. It goes only into `agent/.env` (next step).

### Agent host `agent/.env`

Git-ignored, on the GPU host only, never on Vercel. Create it empty with mode 600 (`install -m 600 /dev/null agent/.env`) and fill it in an editor, so no secret is typed on a command line:

| Variable | Value |
|---|---|
| `AGENT_SECRET` | `openssl rand -hex 32`. The service refuses a secret shorter than 32 characters. The same value goes to Vercel (setup step 6) |
| `MONGODB_URI_AGENT` | the `sochitieu_agent` URI above |
| `VLLM_BASE_URL` *(built, T63)* | `http://127.0.0.1:8300/v1`. It must be an `http(s)` address on this machine (127.0.0.1, localhost or ::1): the service refuses to start with another, because prompts never leave this machine. Unset, there is no model and the rules answer |
| `LLM_MODEL` | `qwen3.5-2b` |
| `EMBED_MODEL` | `BAAI/bge-m3` |
| `HF_HOME` | the model cache directory on the host, e.g. `/srv/hf-cache`. The container runs as uid 10001, so make it writable by that user before the first start (`sudo install -d -o 10001 -g 10001 -m 700 /srv/hf-cache`) |
| `ANTHROPIC_API_KEY` *(built, T88–T90, §2.14)* | optional. The key for Claude Haiku 5.5, from the Anthropic Console (a key made for this project alone, with a spend limit set in the Console too). Paste it with `tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY` (the paragraph below), never on a command line. Unset: Haiku is not available and `/health` says `haiku: not_configured`. **Never on Vercel** and never in `server/.env` |
| `HAIKU_MODEL` *(built, T88–T90, §2.14)* | optional, default `claude-haiku-5-5`; the script of the next paragraph also uses it to check the key |
| `HAIKU_MONTHLY_USD` *(built, T88–T90, §2.14)* | optional, default `5`: from the month's Haiku spend reaching it, Haiku is off until the month ends (Vietnam month). A value that is not a number above 0 stops the agent's start and the message names the variable |

The agent service refuses to start without `AGENT_SECRET` (at least 32 characters) or `MONGODB_URI_AGENT` (it exits with a message that names the variable, never its value), so it never runs open or with a guessable secret. The app user's `MONGODB_URI` is **not** put in this file: it is only for `python -m agent.setup`, which you run elsewhere.

**Pasting a secret into `agent/.env`:** `tools/set-agent-secret.sh [--restart] KEY…` is the agent's `tools/set-secret.sh`. Run it from the main checkout on the GPU host. For each key it asks for the value hidden and saves it in `agent/.env` (it creates the file with mode 600 when it is missing), never in `server/.env` and never on Vercel. It refuses a multi-line paste, a `#` and a leading quote. `--restart` then recreates the `agent` container with the compose project and files `agent/.env` names (`AGENT_COMPOSE_PROJECT`, `AGENT_COMPOSE_FILES`), so the value is loaded; `--remove KEY…` deletes the lines; `--help` prints the usage. **The Anthropic key for Haiku 5.5** (docs/02 §2.14, built): create a key in the Anthropic Console, then `tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY`. The script first asks Anthropic whether the key works (`GET /v1/models/claude-haiku-5-5`, the key sent through curl's stdin) and saves nothing when it is rejected (401 or 403); when Anthropic cannot be reached it saves the key unchecked and says so. Until §2.14 is built, the agent does not read the key.

### Haiku 5.5 as a second model (built, T88–T90, §2.14)

Built (T89). [§2.14](02-features.md#214-english-prompts-with-the-reply-language-from-the-model-haiku-55-as-a-second-model-and-small-talk-built) lets a user choose **Tự động** (Qwen first, Haiku 5.5 when Qwen fails) or **Haiku 5.5** (Haiku first). Everything below is a step on the GPU host or in Atlas and the app's admin page; **nothing is set on Vercel**. Users on Qwen, the default, send nothing to Anthropic whatever is set here.

- **The SDK.** `agent/requirements.txt` gains the `anthropic` package, pinned exactly like the others (the version is chosen by the card that adds it, T89, and written in [01-architecture.md §1.4](01-architecture.md#14-tech-stack)); the agent image has it after `docker compose -p sochitieu-agent up -d --build agent`. CI installs the same file and never calls Anthropic: the tests use a fake client (docs/07 §7.12).
- **Outbound HTTPS** to `api.anthropic.com` from the `agent` container (above). The `tunnel` and `monitor` containers do not reach it, and `monitor` does not even get the key (its environment lists only the variables it needs).
- **The key and the limit** are in `agent/.env` (the table above). A key is billed by Anthropic, so keep a spend limit in the Console as well: `HAIKU_MONTHLY_USD` is the agent's own cap (default 5) and stops Haiku by itself when `modelUsage` reaches it, but it counts what the agent measured, not what Anthropic billed.
- **Atlas.** The `modelUsage` right on the role and `python -m agent.setup` (above), before the agent is deployed.

**Rollout order** (the agent's request schemas refuse unknown fields, so a field Express sends that the agent does not know is a 422):
1. **Atlas:** the `modelUsage` row on the role, `python -m agent.setup` with the app user.
2. **The agent first:** deploy the card's agent code (`docker compose -p sochitieu-agent up -d --build agent`). With no key set it answers `haiku: not_configured` on `/health`, Qwen works as before, and nothing else changes: the old Express still sends no `assistantModel`, which the agent reads as `qwen`.
3. **Then Express** (`tools/deploy.sh staging`, then `production`, as every card): it starts sending `assistantModel`, `GET /api/assistant/models` answers and the picker appears. With `haikuEnabled` off (the default) Express sends `qwen` for everyone, so still nothing reaches Anthropic.
4. **The key:** `tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY` on the GPU host. The script asks Anthropic whether the key works and saves nothing when it is rejected (401 or 403). Check `curl -s http://127.0.0.1:8310/health` → `"haiku":"ok"`.
5. **Last, the admin switch:** Admin · Users → "Cho phép Haiku 5.5". Only now can a user's choice of Tự động or Haiku 5.5 reach Anthropic; `GET /api/assistant/models` says `haiku: ok` within a minute. Try it with a test account on **production** (D19: staging has no agent): pick Haiku 5.5, accept the dialog, ask one question, and check that its trace says `provider: anthropic` and that `modelUsage` has this month's row.

A rollback goes the other way round: switch off in the admin page, then roll back Express, then the agent.

**Turn Haiku off fast.**
- **At once, no redeploy:** the admin switch "Cho phép Haiku 5.5" off. The next request sends `qwen`, so no call goes out; users keep their saved choice and are answered as on Qwen; turn it on again and they are back on it.
- **On the GPU host:** `tools/set-agent-secret.sh --restart --remove ANTHROPIC_API_KEY` removes the key and recreates the agent; revoke the key in the Anthropic Console as well when it may have leaked.
- **By itself:** from `HAIKU_MONTHLY_USD` the agent stops using Haiku until the next Vietnam month; `/admin/health` says so.

**Checks and cost.**
- `/admin/health` shows the Haiku line (state, this month's dollars and tokens). A state of `not_configured` is not an alarm unless you meant to use Haiku.
- The traces say which model answered; a Qwen failure that Haiku covered is a `degraded` entry `ModelFailed: … → haiku` on `/admin/errors`, so a Qwen outage shows as Haiku traffic and as spend.
- A receipt photo of a user on Tự động or Haiku 5.5 may go to Anthropic (`[image, … KB]` is all a trace keeps). The limit counts these reads too.

### Vercel variables (Express)

All optional; a missing one turns its feature off (§2.11.6):

| Variable | Purpose | Value | When unset |
|---|---|---|---|
| `AGENT_URL` *(built, T48)* | The agent service's base URL | Vercel: pushed from `AGENT_PUBLIC_URL` (the tunnel URL) to production; on staging only by the explicit push (D19, Staging below). `server/.env`: the local address, e.g. `http://127.0.0.1:8310`, when you develop on the GPU host | No call to the agent service: a question gets the help text and the plain commands, a photo goes to KIE (or the bot asks for the amount), a fallback draft stays Khác/Other with the A7 buttons, and the cron sends only B3 drafts |
| `AGENT_SECRET` *(built, T48)* | `Authorization: Bearer …` on every call to the agent service | the same value as in `agent/.env` | The agent client is off, as with `AGENT_URL` unset |
| `ASSISTANT_ENABLED` *(built, T64)* | Hard on/off for the **local model**: the model gate's ceiling. The admin runtime switch (Admin · Users) works only below it; changing this one needs a redeploy. It does not stop questions: pipeline skills and templates answer either way (decision D26), it does not cover Qwen receipt reading: a photo is read whatever it says (the owner's choice of 2026-11-30, which replaced decision D29). To switch the assistant off completely, unset `AGENT_URL` and redeploy | `true` or `false` | `false`: the model is off and a question gets its template answer (or, for one only the model could answer, the numbered ask-back or the help text) |
| `ASSISTANT_CHANNELS` *(built, T64)* | Where the **model** may be used; templates answer on every assistant channel | `web,telegram,zalo,whatsapp` (any of the four, comma-separated) | all four; the per-channel daily caps (30 web, 20 Telegram, 10 Zalo, 5 WhatsApp) still apply |
| `CRON_SECRET` *(built, T53)* | Vercel sends it as `Authorization: Bearer …` on every cron call; the route checks it with `sameSecret()` | `openssl rand -hex 32`, set with `tools/set-secret.sh CRON_SECRET` (it pushes to both projects: see Daily cron below) | `sameSecret()` refuses an unset secret, so the scheduled call gets 401 and no proactive message goes out on a schedule: deploying without it is safe |

*Built (T88–T90, §2.14): nothing is added here.* The Anthropic key, the model name and the monthly limit are read by the agent only, from `agent/.env`; Express and Vercel never hold them (a stolen Vercel project cannot spend the key), and `tools/vercel-env-push.sh` and `tools/set-secret.sh` never see them. Whether Haiku may be used is the admin switch in the app (Admin · Users), not a variable.

`AGENT_PUBLIC_URL` stays local (like `KIE_PUBLIC_URL`) and is pushed as `AGENT_URL`. Built (T48): `tools/vercel-env-push.sh` keeps `AGENT_URL` and `AGENT_PUBLIC_URL` in its local-only list and maps `AGENT_PUBLIC_URL` to Vercel's `AGENT_URL` on **production**: on a full push, or when the key list names `AGENT_PUBLIC_URL` or `AGENT_URL`. On **staging** a full push and `AGENT_PUBLIC_URL` skip it and say so; only `tools/vercel-env-push.sh staging AGENT_URL` sets it (decision D19, Staging below). The names, without values, are in `.env.example`.

### Setup order

1. **GPU check:** `nvidia-smi` on the GPU host shows **≥ 12 GB free**.
2. **Atlas:** the custom role and the user `sochitieu_agent` (above), then `python -m agent.setup` with the app user for the collections, indexes and the `usersForAgent` view.
3. **`agent/.env`** (above), and the two hashes in `agent/models.lock`.
4. **Start:** `docker compose -p sochitieu-agent up -d --build` in `agent/` (with `--no-deps agent tunnel` added when §6.6's `sochitieu-vllm` already runs: see above). The first start downloads the models (several minutes). Then `curl -s http://127.0.0.1:8310/health` → `{"vllm":"ok","embedder":"ok",…}`; `"vllm":"down"` means vLLM is stopped, still loading or does not serve `qwen3.5-2b`, and the agent answers by rules until it is up.
5. **Tunnel URL:** `docker compose -p sochitieu-agent logs tunnel | grep -o 'https://[a-z0-9-]*\.trycloudflare\.com' | tail -1`.
6. **Save and push** on the machine with `server/.env` (values are asked hidden; paste the URL from step 5 and the `AGENT_SECRET` from `agent/.env`; type `-` to skip one):

```bash
tools/set-secret.sh AGENT_PUBLIC_URL AGENT_SECRET ASSISTANT_ENABLED CRON_SECRET
```

   This saves them in `server/.env` and pushes them to **both** Vercel projects, except that `AGENT_PUBLIC_URL` goes to **production only**, as `AGENT_URL`: on staging the tool skips it and says so (decision D19, Staging below). Set `ASSISTANT_ENABLED=true` only when Stage AI is ready (receipts do not wait for it). If a push fails, repeat it with `tools/vercel-env-push.sh production AGENT_URL …` (for staging, see Staging below).
7. **Redeploy** both projects (`tools/deploy.sh staging`, then `production`; in the agent flow production waits for the merger's `deploy-production`, [08 §8.4](08-agent-workflow.md) R5).
8. **Smoke test:**
   - `curl -s https://<agent tunnel>/health` from any machine → `vllm: ok`.
   - One question: ask "hôm nay tiêu bao nhiêu?" in the web drawer of **production** → an answer with its sources line (on staging, where `AGENT_URL` is unset, the same question gets the help text: that is the expected result, D19). By hand on the GPU host, with the secret read from `agent/.env` and passed through stdin (as in §6.4: `-H @-` reads the header from stdin, so the secret never appears in `ps`):

```bash
( . <(grep '^AGENT_SECRET=' agent/.env)
  printf 'Authorization: Bearer %s\n' "$AGENT_SECRET" |
    curl -s http://127.0.0.1:8310/v1/turn -H @- -H 'Content-Type: application/json' \
      -d '{"trigger":"chat","userId":"<a test user id>","channel":"web","threadKey":"smoke","requestId":"smoke-1","text":"hôm nay tiêu bao nhiêu?","language":"vi","today":"2026-11-25"}' )
```

   - One receipt: `POST /v1/receipt` the same way with one photo from `server/test/fixtures/receipts/` (base64 in `image`) → a `total` in under 10 s. The body needs every field, `allowLlm` too (`true`: the agent refuses `false` with 503, and Express always sends `true`):

```bash
( . <(grep '^AGENT_SECRET=' agent/.env)
  { printf '{"userId":"<a test user id>","mime":"image/jpeg","platform":"web","fileRef":"smoke-1","allowLlm":true,"image":"'
    base64 -w0 server/test/fixtures/receipts/mcocr_public_145014khrvg.jpg; printf '"}'; } |
    curl -s http://127.0.0.1:8310/v1/receipt -H @<(printf 'Authorization: Bearer %s\n' "$AGENT_SECRET") -H 'Content-Type: application/json' --data-binary @- )
```

### When something is missing or down

- **A Vercel variable unset:** see the "When unset" column above. Typed capture, drafts, `ok`/`huy`, buttons and the plain commands never depend on the agent service.
- **The agent service down, slow or busy:** questions get the help text and the plain commands (web: 503 `AGENT_UNAVAILABLE`, or `AGENT_BUSY` past 8 running + 16 queued); photos fall back to KIE when `KIE_URL` is set, else "type the amount"; categories stay Khác/Other; the cron skips that night's agent messages.
- **vLLM down but the agent up:** `/health` shows `vllm: down` (it is asked at most every 5 seconds, and a call that failed marks it down for the same time). Pipeline skills still answer (they need no LLM); a question that several skills fit asks back with numbered options and a follow-up ("còn tuần trước?") is read as typed (built, T63); agent-mode questions, receipts and ties in the categorizer fall back as above.
- **Anthropic not reachable, the key rejected, or the month's limit reached (built, T88–T90, §2.14):** a call to Haiku fails as `ModelFailed` (or is not tried at the limit), so a user on Tự động or Haiku 5.5 is answered by Qwen, as a user on Qwen is; with Qwen down too, by templates. `/health` says `haiku: not_configured` without a key and `off` at the limit; a rejected key shows as degraded `ModelFailed: status` entries on `/admin/errors`.

### Check that vLLM logs no prompts

The prompts of the agent hold the user's questions, so vLLM runs with request logging off (`--no-enable-log-requests`; the flag is off by default, and the explicit one keeps it off if a default ever changes). After starting it, and after any change of its flags or image, send one question through the assistant and check the log, which must show no request line and no prompt:

```bash
docker compose -p sochitieu-agent logs vllm 2>&1 | grep -cE 'Received request|prompt_token_ids|prompt: '   # must print 0
docker logs sochitieu-vllm 2>&1 | grep -cE 'Received request|prompt_token_ids|prompt: '                      # the same check when it runs from §6.6
```

`docker compose -p sochitieu-agent logs vllm` and `docker logs sochitieu-vllm` read the same container; use the first when this project started it and the second otherwise. The access lines (`POST /v1/chat/completions 200`) and the throughput lines carry no text and may stay. A count above 0 means request logging is on: stop the container, remove `--enable-log-requests` or `VLLM_LOGGING_LEVEL=DEBUG` from wherever it came from, start it again and check once more.

### The tunnel URL changes

A quick-tunnel URL changes every time the `tunnel` container restarts (a reboot, `docker compose restart`, an image update). Then: step 5 for the new URL, `tools/set-secret.sh AGENT_PUBLIC_URL`, redeploy production (and staging, if you pushed `AGENT_URL` there). Until then every agent call fails and the fallbacks above apply. For a stable URL, use a free Cloudflare account and a **named tunnel** on your own domain, as for KIE (§6.6).

### Demo-day checks

The KIE lesson: a dead tunnel silently broke receipts. So before a demo (also in §6.9):

- `docker compose -p sochitieu-agent ps`: all three services up.
- `curl -s https://<agent tunnel>/health` → `vllm: ok`, and the URL equals the pushed `AGENT_PUBLIC_URL`.
- `nvidia-smi`: GPU memory headroom (nothing else has grabbed the 12 GB).
- One receipt read in under 10 s.
- *(Built, T88–T90, §2.14)* `curl -s https://<agent tunnel>/health` also shows `haiku`: `ok` when Haiku is set up and under its limit, `not_configured` when you chose not to use it.
- *(Planned, §2.13)* `docker compose -p sochitieu-agent ps` also lists `monitor`; `/admin/health` is green; the heal cron job is installed (see "Monitoring" below).

### Staging

⚑ **Decision D19 (default of 2026-11-25; the owner may change it): `AGENT_URL` stays unset on staging.** Questions there get the help text, photos go to KIE, and the web and chat features of the assistant are checked on production (the *Assistant on the web* charter runs there, or on staging only once a staging agent exists). The push tool enforces it: a full push to staging and `AGENT_PUBLIC_URL` (what `tools/set-secret.sh` passes) leave `AGENT_URL` unset and print why; only the explicit `tools/vercel-env-push.sh staging AGENT_URL` sets it. **What that explicit push means:** the agent service reads one database (the one in `MONGODB_URI_AGENT`, `finance`), so pointing staging at it finds none of the staging users' data in `finance_staging` and writes their `agentTurns` into `finance`. The alternative: if staging needs the agent, run a second `agent` service in the same compose project with its own port, its own `MONGODB_URI_AGENT` (database `finance_staging`, the role granted on that database too) and its own tunnel; it can share the one `vllm`.

*(Built, T88–T90, §2.14)* With `AGENT_URL` unset on staging, `GET /api/assistant/models` answers `haiku: not_configured` there, the picker greys Tự động and Haiku 5.5 out, and Haiku is tried on production only, like the rest of the assistant.

### Daily cron

*(Built, T53: the entry, the route and the digest. The agent service must answer for the digest to be written: with `AGENT_URL` unset a run only counts every user as skipped. Built, T62: the recurring-bill drafts (§2.11.2 B3) need no agent, so with `AGENT_URL` unset the cron still makes them for users who turned reminders on, and sends the Telegram ones; a Zalo one goes out with the user's next reply.)* `CRON_SECRET` is in the table above: generate it with `openssl rand -hex 32` and paste it at the step 6 prompt. You never type it anywhere else: Vercel adds the header itself. After the deploy that carries the `crons` entry (§6.3), Vercel → the project → **Settings → Cron Jobs** lists `/api/cron/daily`, with a **Run** button for a manual test. Crons don't fire locally; use the admin **Chạy ngay** button (`POST /api/admin/cron/daily`) there and for the demo.

**Both projects run the cron.** §2.11.2 says production only, but every deploy of ours is a production deploy (§6.3), so Vercel runs the `crons` entry in the staging project too, against `finance_staging` and with the same bot tokens. Whether staging should send proactive messages is **left to you**. To stop it, remove `CRON_SECRET` from the staging project after the push (Vercel → `sochitieu-btl-staging` → Settings → Environment Variables) and redeploy staging: its cron calls then get 401. With `AGENT_URL` unset on staging (above), its cron sends only B3 drafts anyway.

### Monitoring: `monitor` and the tunnel heal (built, §2.13)

Built (T85): `agent/monitor.py`, the `monitor` entry of `agent/docker-compose.yml`, `tools/heal-agent-tunnel.sh` (`--help`, `--dry-run`) and the pages. What is left is yours, on the GPU host: the Atlas role, `agent.setup`, the variables, `docker compose up`, and the crontab line below. Design: [§2.13.5](02-features.md#2135-health-checks-and-tunnel-self-heal-on-the-gpu-host) and [01-architecture.md §1.9 "Admin monitoring"](01-architecture.md#admin-monitoring-planned-213). Vercel's free plan runs a cron once a day, so the checks run on the GPU host, in two pieces with different rights.

**The `monitor` service.** A fourth service of the `sochitieu-agent` compose project, built from the agent image (`python -m agent.monitor`; `--help` says the usage, `--once` runs one check and prints the states without writing): no GPU, read-only, `cap_drop: ALL`, no Docker socket; it mounts the heal script's state dir (`~/.local/state/sochitieu-agent`, below) **read-only**, the host path in the compose entry being the builder's. Every 60 s it calls `PROD_URL/api/health/agent` (the public path through the tunnel), `PROD_URL/api/health` (Express and MongoDB) and the agent's own `/health` on the host's loopback (agent, vLLM, embedder), and inserts one row into `agentHealthChecks` with the agent's MongoDB user (30-day TTL, no user data). `agentPublic` is stored `unknown` when `/api/health/agent` answers `not_configured`. It never needs the tunnel URL. It must reach the agent on loopback, so it follows the other services' network setup (the exact compose entry is left to the builder).

New settings in `agent/.env`:

| Variable | Value |
|---|---|
| `PROD_URL` | Production's public base URL (`https://<project>.vercel.app`, no trailing slash). Staging is never monitored. The heal script reads it too |
| `TRACE_MAX_MB` | Size cap of `turnTraces` in MB, default `150`; the agent checks it after an insert, at most once a minute, and deletes the oldest rows past it (§2.13.1, [03-database.md](03-database.md)). Optional. Express reads the same name for the size line of `/admin/traces` only ("Traces use 63 / 150 MB", default 150): if it is changed in `agent/.env`, set it in the Vercel project too |
| `AGENT_COMPOSE_PROJECT` | Read by the heal script only: the compose project name, in `agent/.env` on the GPU host. Default `sochitieu-agent` |
| `AGENT_COMPOSE_FILES` | Read by the heal script only: the compose files of this project, in order, including the host's own override file (for example `docker-compose.yml:docker-compose.override.yml`, relative to `agent/`). No host path is in the repo. Needed only on a host that runs the heal script |
| `AGENT_LOCAL_PORT` | The port the agent listens on at `127.0.0.1` (default `8310`; the other one when an override file moved it). Read by the heal script and passed to `monitor` by the compose file. Optional |
| `HEAL_STATE_DIR_ON_HOST` | Optional, read by compose only: the host directory the heal script writes its state to and `monitor` mounts read-only (default `~/.local/state/sochitieu-agent`). Create it first (`mkdir -p`) so it belongs to the user of the cron job, not to root |

**The heal script `tools/heal-agent-tunnel.sh`.** A host cron job that runs every minute as the user who runs the compose project. It reads no database: each run it makes the two checks itself, `curl` of `<PROD_URL>/api/health/agent` and of `http://127.0.0.1:<AGENT_LOCAL_PORT>/health` (2 s timeouts; the public one fails on an error, a refusal, a timeout or `agent: down`), and keeps its count of runs in a row in a small state file `fails`, next to `healed`. It fixes the one case a restart can fix: the agent answers locally but not through its public URL (the public check failed and the local one passed, on 2 runs in a row). Then it restarts `tunnel`, waits for the new `https://*.trycloudflare.com` line (read from what was logged after the restart began: the container's log is kept across a restart and still holds the dead URL), checks `<new URL>/health`, writes it as `AGENT_PUBLIC_URL` in `server/.env`, runs `tools/vercel-env-push.sh production AGENT_URL` and redeploys the **current production build** (`vercel redeploy` of the production URL: same code with the new variable; never a deploy of the checkout). It then appends the heal time to a state file, `healed` (one ISO time per line), in `~/.local/state/sochitieu-agent/` (next to `heal.log`); `monitor` reads it through its read-only mount and copies the newest time it has not recorded yet into its next row's `healed`. **It runs on the GPU host and needs, there:** a checkout of the repo (for `tools/`), `server/.env` with `AGENT_PUBLIC_URL` and the Vercel project ids, and a logged-in Vercel CLI (the steps above already use all three). It runs the same compose command as the rest of this section, so on a host that runs the agent on another port through the compose override file (see "Port 8310 already taken"), the script uses that file and that port too: it reads the compose project name, the compose files (the host's own override file included) and the agent's local port and `PROD_URL` from `agent/.env` (`AGENT_COMPOSE_PROJECT`, `AGENT_COMPOSE_FILES`, `AGENT_LOCAL_PORT`, `PROD_URL`: the table above), so no host path is in the repo.

Limits:
- **At most once every 10 minutes and 6 times a day.** A failed heal stops there and leaves the health page red.
- **Only when the agent is fine locally.** With the local check failing it does nothing: the container's `restart: unless-stopped` owns that.
- **Production only.** Staging is never touched (decision D19: staging has no `AGENT_URL`).
- Its log has times and outcomes, never the URL's secret path or a token.

Crontab line (`crontab -e` as that user; create the log directory first with `mkdir -p ~/.local/state/sochitieu-agent`). Give the line its own `PATH` with the bin folder of the Node that `npx` should come from (`dirname "$(command -v npx)"` in your login shell, e.g. an nvm folder; Node 20 or newer, which the pinned Vercel CLI needs) first: cron starts with a bare `PATH`, and on a host where `/usr/bin/npx` runs an old system Node the push step fails with `heal failed at step: push AGENT_URL to production` (BUG-050). After a Node upgrade, update that folder.

```cron
* * * * * PATH=<node bin folder>:/usr/local/bin:/usr/bin:/bin <repo>/tools/heal-agent-tunnel.sh >> ~/.local/state/sochitieu-agent/heal.log 2>&1
```

**Setup order (after step 8 above, when the monitoring cards are merged):**
9. **Atlas:** the role of step 2 gains the rights on `turnTraces` (T83), `agentHealthChecks` (T85) and `agentConfigVersions` (T86) (`agent/role.json` is the definition: the three rows of the table in step 1), then run `python -m agent.setup` again with the app user (step 2) to create the collections and their indexes; it prints `10 agent collections`. Until the role and the collections are there the agent still starts and answers on the files, and logs `node=config error=OperationFailure`. If `monitor` is started with no `PROD_URL` (or another bad setting) it logs the message once and waits, so Docker does not restart it in a loop; set the variable and `docker compose up -d monitor` again.
10. **`agent/.env`:** add `PROD_URL` (and `TRACE_MAX_MB` if 150 is not right). `mkdir -p ~/.local/state/sochitieu-agent` as the user of the cron job. Where the agent runs on another port or with an override file, also `AGENT_COMPOSE_FILES` and `AGENT_LOCAL_PORT` for the heal script.
11. **Redeploy production** so it carries `GET /api/health/agent` and the admin routes (in the agent flow, the merger's `deploy-production`, [08 §8.4](08-agent-workflow.md) R5).
12. **Start `monitor`** on the GPU host: `docker compose -p sochitieu-agent up -d --build` in `agent/` (with `--no-deps` and the service names, as in step 4, when §6.6's `sochitieu-vllm` already runs). Within 2 minutes `/admin/health` shows each part green.
13. **Install the heal cron job** (the crontab line above) and check that `heal.log` is created and stays quiet while everything is up.

**Checks:** stop `monitor` → grey boxes and the "no data" banner after 5 minutes; restart `cloudflared` by hand so production's `AGENT_URL` is stale → within 5 minutes the script pushes the new URL, redeploys and a question answers again; stop the agent container → no heal is tried and the page stays red until it is back (§2.13.8).

**The tunnel URL changes** (above) is then done by the script for production; the manual steps stay for staging (if you pushed `AGENT_URL` there) and for the moment the script gives up.

## 6.14 Gmail SMTP for email codes (§2.12)

> **Built (T35):** the mailer (`server/src/services/mail.js`), the two settings and the remove command. **Nothing calls the mailer yet**: sign-up and password reset by email are still planned (§2.12.2, §2.12.3), so setting the variables changes nothing for users until they ship. Do the steps below when the sign-up card (T38) is deployed and checked, not before.

**What each variable does** (both optional; both must be set for mail to be on, §2.12.4):

| Variable | Purpose | When unset |
|---|---|---|
| `GMAIL_USER` | The sending Gmail address (a space or newline pasted around it is dropped); mails come from `"Sổ chi tiêu" <GMAIL_USER>` | see below |
| `GMAIL_APP_PASSWORD` | The 16-character Google app password for that address (not the account password). Whitespace in it is dropped, so it can be pasted as Google shows it | see below |

With either one unset:
- **Development and test:** the API boots, and the code is written to the server log instead of sent (`[mail] signup code for a***@gmail.com: 123456`), so the whole flow works without Gmail.
- **Production:** `sendCode` rejects and `canSendCodes()` is false: register works as today (201, logged in, no code), so sign-ups never stop; `POST /api/auth/password/forgot` answers 503 `FEATURE_NOT_CONFIGURED`. (Those two answers come with the cards that call the mailer.)

**Where they live: the dashboard only (decision D8).** Set `GMAIL_USER` and `GMAIL_APP_PASSWORD` only in the Vercel dashboard of the two projects, **never in `server/.env`**. Every agent worktree gets a copy of that file; a Gmail value in it would let a test run, a local server or a worktree send real mail from your account. The test setup also deletes both variables from the environment, so a test cannot send mail either. For the same reason `tools/set-secret.sh GMAIL_USER GMAIL_APP_PASSWORD` is not the way to set them. Keep them empty in `server/.env` (`.env.example` lists the names, empty). `tools/vercel-env-push.sh` with no KEY still pushes every key that is in `server/.env`, so a Gmail line left there would be pushed: leave none.

**One-time setup** on the Google account that will send the mail:

1. Turn on **2-Step Verification**: Google account → **Security** → **2-Step Verification**. App passwords exist only with it on.
2. Make an **app password**: Google account → Security → 2-Step Verification → **App passwords**; name it, e.g. `sochitieu`. Google shows the 16 characters once, in groups of four.
3. Changing the Google account's password revokes every app password. Then make a new one and replace it in the dashboard.

**Set them** (do this for **both** projects, `sochitieu-btl` and `sochitieu-btl-staging`):

1. Vercel → the project → **Settings → Environment Variables** → add `GMAIL_USER` (the Gmail address) and `GMAIL_APP_PASSWORD` (the app password, spaces or not), for the **Production** environment.
2. **Redeploy** the project (`tools/deploy.sh staging`, then `production`), because variables change only with a new deployment.
3. Check it, once the sign-up card is live: register a new address on staging, and the code should arrive within about 15 s (look in spam too).

**Switch mail off** (the escape hatch, §2.12.4): if Google stops the account sending (bounces, or the 500-a-day limit), remove both values and redeploy. Sign-up then works without codes until the account recovers. Either:

- delete both variables in the dashboard of each project (**Settings → Environment Variables**), or
- run `tools/set-secret.sh --remove GMAIL_USER GMAIL_APP_PASSWORD`. It asks for nothing, deletes those lines from `server/.env` if they are there (a key that is not there is not an error), and removes the variables from **both** Vercel projects. A removal that fails (a variable already gone from one project counts too) is named by key, the command exits non-zero and prints the retry command for that project, e.g. `tools/vercel-env-push.sh staging --remove GMAIL_USER`. Values are never printed.

Then redeploy both projects: `tools/deploy.sh staging`, then `tools/deploy.sh production`.

**Logs** never contain the code or the password in production; addresses are masked (`a***@gmail.com`, §2.12.5).
