#!/usr/bin/env bash
# Heal a dead quick tunnel of the agent service from the GPU host (docs/02 §2.13.5, docs/06 §6.13 "Monitoring"). A host cron job, every minute, as the user who runs the compose project:
#   * * * * * <repo>/tools/heal-agent-tunnel.sh >> ~/.local/state/sochitieu-agent/heal.log 2>&1
# It reads NO database. Each run it makes two checks itself (2 s timeouts):
#   public  <PROD_URL>/api/health/agent  answers {"agent":"ok",...}   (the way users reach the agent: through the tunnel and the URL Vercel holds)
#   local   http://127.0.0.1:<AGENT_LOCAL_PORT>/health  answers 200     (the agent on this host)
# and keeps the number of runs in a row with "public failed, local passed" in the state file `fails`. Only that case is healed, and only on the 2nd run in a row (a restart fixes
# it: the agent is fine, its tunnel or the URL is not): restart `tunnel`, read the new https://*.trycloudflare.com line (logged after the restart: the log of the start before is still there), check <new URL>/health
# (for up to HEAL_WAIT seconds, default 90), write it as AGENT_PUBLIC_URL in server/.env, tools/vercel-env-push.sh production AGENT_URL (tried twice), then redeploy the CURRENT production build (`vercel redeploy <PROD_URL>`: the same code with the new variable,
# never a deploy of this checkout). On success the heal time is appended to the state file `healed`; `monitor` reads it (read-only mount) into its next health row.
# With the local check failing it does nothing: the container's `restart: unless-stopped` owns that. At most one heal per 10 minutes and 6 per day, and an attempt that fails
# counts. Production only: the staging agent (docs/06 §6.13 Staging) is not healed, so no step names staging. Output (and so heal.log) is times, outcomes and, for a failed step,
# its HTTP status or exit code (BUG-059), never a URL or a token.
# Settings (compose project, files, the agent's port, PROD_URL) come from agent/.env: AGENT_COMPOSE_PROJECT (default sochitieu-agent), AGENT_COMPOSE_FILES (colon-separated,
# relative to agent/, default docker-compose.yml: put the host's own override file here), AGENT_LOCAL_PORT (default 8310), PROD_URL. No host path is in the repo.
# For tests and drills: HEAL_STATE_DIR (default ~/.local/state/sochitieu-agent), HEAL_NOW (epoch seconds, the clock), HEAL_SLEEP (seconds between polls, default 2),
# HEAL_WAIT (seconds to wait for the new URL to answer, default 90) and --dry-run.
set -uo pipefail

usage() {
  cat <<'USAGE'
Usage: tools/heal-agent-tunnel.sh [--dry-run]
       tools/heal-agent-tunnel.sh --help

Run it from cron every minute (see docs/06 §6.13 "Monitoring"). Checks <PROD_URL>/api/health/agent and the agent's own /health, and when the public one has failed and the
local one passed on 2 runs in a row restarts the tunnel, pushes the new URL to production and redeploys the current production build. At most once per 10 minutes and 6 per day.

  --dry-run   make the two checks and print what it would do; change nothing (no state file, no restart, no push, no redeploy)
  --help      this text

Reads agent/.env (PROD_URL, AGENT_COMPOSE_PROJECT, AGENT_COMPOSE_FILES, AGENT_LOCAL_PORT) and server/.env (VERCEL_ORG_ID, VERCEL_PROJECT_ID_PROD, AGENT_PUBLIC_URL).
State and log: ${HEAL_STATE_DIR:-~/.local/state/sochitieu-agent} (fails, healed, attempts, last, heal.log via cron). Never prints a URL or a token.
Drills: HEAL_NOW (the clock, epoch seconds), HEAL_STATE_DIR, HEAL_SLEEP (seconds between polls, 2), HEAL_WAIT (seconds the new URL gets to answer, 90); numbers without a leading zero.
USAGE
}

dry=0
case "${1:-}" in
  "") ;;
  -h | --help) usage; exit 0 ;;
  --dry-run) dry=1; shift ;;
  *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
esac
[ $# -eq 0 ] || { echo "unexpected argument: $1" >&2; usage >&2; exit 2; }

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
state="${HEAL_STATE_DIR:-$HOME/.local/state/sochitieu-agent}"
now="${HEAL_NOW:-$(date +%s)}"
pause="${HEAL_SLEEP:-2}"
wait_s="${HEAL_WAIT:-90}"
# Whole numbers without leading zeros: bash arithmetic reads 08 or 090 as octal and would die in the middle of a heal, after the restart.
for value in "$now" "$pause" "$wait_s"; do
  [[ "$value" =~ ^(0|[1-9][0-9]*)$ ]] || { echo "HEAL_NOW, HEAL_SLEEP and HEAL_WAIT are whole numbers without leading zeros" >&2; exit 2; }
done
stamp() { date -u -d "@$now" +%Y-%m-%dT%H:%M:%SZ; }
say() { printf '%s %s\n' "$(stamp)" "$*"; }

# A value of a KEY=value file as Node's --env-file reads it (what tools/vercel-env-push.sh does): quoted → inside the quotes; unquoted → cut at '#', trimmed.
envval() {
  local v="$1" q
  v="${v#"${v%%[![:space:]]*}"}"; q="${v:0:1}"
  if [[ "$q" == [\"\'\`] && "${v:1}" == *"$q"* ]]; then v="${v:1}"; printf '%s' "${v%%"$q"*}"; return; fi
  v="${v%%#*}"; printf '%s' "${v%"${v##*[![:space:]]}"}"
}
get() { [ -f "$2" ] && envval "$(grep -E "^$1=" "$2" | head -1 | cut -d= -f2- || true)" || true; }

agent_env="$root/agent/.env"
server_env="$root/server/.env"
prod_url="$(get PROD_URL "$agent_env")"; prod_url="${prod_url%/}"
project="$(get AGENT_COMPOSE_PROJECT "$agent_env")"; project="${project:-sochitieu-agent}"
files="$(get AGENT_COMPOSE_FILES "$agent_env")"; files="${files:-docker-compose.yml}"
port="$(get AGENT_LOCAL_PORT "$agent_env")"; port="${port:-8310}"
[ -n "$prod_url" ] || { say "stopped: PROD_URL is not set in agent/.env"; exit 1; }
[[ "$port" =~ ^[0-9]{1,5}$ ]] || { say "stopped: AGENT_LOCAL_PORT is not a port number"; exit 1; }

# One run at a time: a heal can take minutes and cron starts the next run after one.
if [ "$dry" = 0 ]; then
  mkdir -p "$state" && chmod 755 "$state"
  exec 9>"$state/lock"
  flock -n 9 || exit 0
fi
read_state() { [ "$dry" = 0 ] && [ -f "$state/$1" ] && cat "$state/$1" || true; }
write_state() { [ "$dry" = 1 ] || { printf '%s\n' "$2" > "$state/$1.tmp" && chmod 644 "$state/$1.tmp" && mv "$state/$1.tmp" "$state/$1"; }; }

# ---- the two checks ----
public_ok=0
body="$(curl -fsS --max-time 2 "$prod_url/api/health/agent" 2>/dev/null)" && [[ "$body" =~ \"agent\"[[:space:]]*:[[:space:]]*\"ok\" ]] && public_ok=1
# Production without AGENT_URL answers {"agent":"not_configured"}: there is no agent to heal, so it is not a failure.
[[ "${body:-}" =~ \"agent\"[[:space:]]*:[[:space:]]*\"not_configured\" ]] && public_ok=1
local_ok=0
curl -fsS --max-time 2 -o /dev/null "http://127.0.0.1:$port/health" 2>/dev/null && local_ok=1

if [ "$dry" = 1 ]; then # what the checks say, and what a real run would do with them; nothing is written or run
  [ "$public_ok" = 1 ] && say "dry run: public check passed: nothing to do" && exit 0
  [ "$local_ok" = 0 ] && say "dry run: public check failed and the agent is down on this host: no heal (the container restarts itself)" && exit 0
  say "dry run: public check failed and the agent is fine on this host: on the 2nd run in a row it would restart tunnel, read its new URL, wait up to ${wait_s} s for it to answer, write AGENT_PUBLIC_URL in server/.env, push AGENT_URL to production and redeploy the current production build"
  exit 0
fi
fails="$(read_state fails)"; fails="${fails:-0}"; [[ "$fails" =~ ^[0-9]+$ ]] || fails=0
last="$(read_state last)"
note() { # log a line only when the situation changed since the last run, so heal.log stays quiet while nothing happens
  if [ "$last" != "$1" ]; then say "$2"; fi
  write_state last "$1"
}

if [ "$public_ok" = 1 ]; then
  write_state fails 0
  [ "$last" = up ] || [ -z "$last" ] || say "public check passed again"
  write_state last up
  exit 0
fi
if [ "$local_ok" = 0 ]; then # the agent itself is down: its container restarts itself, nothing here can help
  write_state fails 0
  note agent_down "public check failed and the agent is down on this host: no heal (the container restarts itself)"
  exit 0
fi
fails=$((fails + 1)) # public failed, local passed
write_state fails "$fails"
if [ "$fails" -lt 2 ]; then
  note "tunnel_1" "public check failed, agent fine on this host (1 of 2 runs)"
  exit 0
fi

# ---- the limits: once per 10 minutes, 6 per day (attempts that failed count) ----
attempts="$(read_state attempts)"
latest="$(printf '%s\n' "$attempts" | grep -E '^[0-9]+$' | tail -1)"; latest="${latest:-0}"
today="$(date -d "@$now" +%F)"
used=0
while read -r at; do
  [[ "$at" =~ ^[0-9]+$ ]] && [ "$(date -d "@$at" +%F)" = "$today" ] && used=$((used + 1))
done <<< "$attempts"
if [ $((now - latest)) -lt 600 ]; then
  note tunnel_wait "public check still failing; the last heal attempt was less than 10 minutes ago: waiting"
  exit 0
fi
if [ "$used" -ge 6 ]; then
  note tunnel_limit "public check still failing; 6 heal attempts were made today: giving up until tomorrow"
  exit 0
fi

compose=(docker compose -p "$project")
IFS=: read -r -a names <<< "$files"
for name in "${names[@]}"; do compose+=(-f "$name"); done

# ---- the heal ----
write_state attempts "$(printf '%s\n%s' "$attempts" "$now" | grep -E '^[0-9]+$' | tail -20)" # first: an attempt that fails still counts
write_state fails 0
write_state last healing
say "heal started: public check failed twice while the agent is fine on this host"
fail() { say "heal failed at step: $1${2:+ ($2)}: the health page stays red"; exit 0; } # $2: why (an HTTP status, an exit code), never a URL

cd "$root/agent" || fail "checkout"
# Docker keeps a container's log across a restart and cloudflared prints its new banner a few seconds after it starts, so the log still holds the URL of the start before (a dead address).
# Only what was logged after the restart began is read: that is the new tunnel, or nothing yet (then the bounded wait below goes on).
since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
"${compose[@]}" restart tunnel >/dev/null 2>&1 || fail "restart tunnel" "docker exit $?"
url=""
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do
  url="$("${compose[@]}" logs --no-color --since "$since" tunnel 2>&1 | grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1)"
  [ -n "$url" ] && break
  sleep "$pause"
done
[ -n "$url" ] || fail "read the new tunnel URL" "no new URL in the tunnel log after 15 tries"
# A new quick tunnel answers 10-20 s after its banner, and a lookup made before its name exists is kept by the host's resolver as "no such name" for up to
# 60 s (the negative TTL of trycloudflare.com): 10 tries 2 s apart gave up while the tunnel was fine (BUG-059). So keep trying for wait_s seconds.
tries=$((wait_s / (pause > 0 ? pause : 2))); [ "$tries" -ge 1 ] || tries=1
checked=0; code=""; rc=0; started=$SECONDS
for ((try = 1; try <= tries; try++)); do
  code="$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' "$url/health" 2>/dev/null)"; rc=$?
  [ "$rc" = 0 ] && [ "$code" = 200 ] && { checked=1; break; }
  sleep "$pause"
done
if [ "$tries" = 1 ]; then made="1 try"; else made="$tries tries $pause s apart"; fi # what really happened: HEAL_SLEEP=0 or HEAL_WAIT=0 waits no 90 s
[ "$checked" = 1 ] || fail "check the new tunnel URL" "$made in $((SECONDS - started)) s, the last one: HTTP ${code:-000}, curl exit $rc"

[ -f "$server_env" ] || fail "server/.env missing"
tmp="$(mktemp "$server_env.XXXXXX")" || fail "write server/.env"
{ grep -v '^AGENT_PUBLIC_URL=' "$server_env" || true; printf 'AGENT_PUBLIC_URL=%s\n' "$url"; } > "$tmp" && chmod --reference="$server_env" "$tmp" && mv "$tmp" "$server_env" || { rm -f "$tmp"; fail "write server/.env"; }

# A push that fails once (Vercel or npx having a bad moment) is tried once more before the attempt is spent.
"$root/tools/vercel-env-push.sh" production AGENT_URL >/dev/null 2>&1 || {
  say "push AGENT_URL to production failed (exit $?): trying once more"
  sleep $((pause * 5))
  "$root/tools/vercel-env-push.sh" production AGENT_URL >/dev/null 2>&1 || fail "push AGENT_URL to production" "exit $?, tried twice"
}

# The current production build, not this checkout: the same code with the new variable.
cli="$(sed -n 's/^VERCEL_CLI="\(.*\)"$/\1/p' "$root/tools/deploy.sh")"
[ -n "$cli" ] || fail "find the Vercel CLI version"
VERCEL_ORG_ID="$(get VERCEL_ORG_ID "$server_env")" VERCEL_PROJECT_ID="$(get VERCEL_PROJECT_ID_PROD "$server_env")" \
  timeout 900 npx -y "$cli" redeploy "$prod_url" </dev/null >/dev/null 2>&1 || fail "redeploy production" "exit $?"

printf '%s\n' "$(stamp)" >> "$state/healed" && chmod 644 "$state/healed"
write_state last healed
say "healed: new tunnel URL pushed to production and the current production build redeployed"
