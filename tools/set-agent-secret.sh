#!/usr/bin/env bash
# Paste secrets of the agent service (docs/02 §2.14.4) without them ever being shown, logged or put on a command line.
# The agent's own tools/set-secret.sh: it writes agent/.env on the GPU host and never touches server/.env or Vercel.
# Usage: tools/set-agent-secret.sh [--restart] KEY [KEY...]
#        tools/set-agent-secret.sh [--restart] --remove KEY [KEY...]
#   e.g. tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY
# ANTHROPIC_API_KEY is checked with Anthropic first: one real POST /v1/messages to <HAIKU_MODEL> with max_tokens 1 (cost ~0;
# the key sent through curl's stdin), the call the agent makes. It is not saved when Anthropic refuses it (any 4xx but 408,
# 409 and 429, the same rule as agent/llm.py's TRANSIENT, with Anthropic's JSON error body: a 400 for a key not scoped to a workspace too, which the old check let through as "could not tell", BUG-058). --restart recreates the agent container afterwards, with the compose project and
# files that agent/.env names (AGENT_COMPOSE_PROJECT, AGENT_COMPOSE_FILES: the same as tools/heal-agent-tunnel.sh).
set -euo pipefail
usage() {
  cat <<'USAGE'
Usage: tools/set-agent-secret.sh [--restart] KEY [KEY...]
       tools/set-agent-secret.sh [--restart] --remove KEY [KEY...]
Asks for each value (hidden) and saves it in agent/.env (the agent service on the GPU host; never server/.env, never Vercel).
ANTHROPIC_API_KEY is checked with Anthropic first and is not saved when it is rejected.
--remove deletes the KEY= lines instead. --restart recreates the agent container afterwards so it loads the new values.
Values are never printed. Example: tools/set-agent-secret.sh --restart ANTHROPIC_API_KEY
USAGE
}
restart=0; remove=0
while [ $# -gt 0 ]; do
  case "$1" in
    -h | --help) usage; exit 0 ;;
    --restart) restart=1; shift ;;
    --remove) remove=1; shift ;;
    --*) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || { usage >&2; exit 2; }
for key in "$@"; do
  [[ "$key" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "bad key name: $key" >&2; exit 2; }
done
root="$(git rev-parse --show-toplevel)"
env_file="$root/agent/.env"
if [ ! -f "$env_file" ]; then
  [ "$remove" = 0 ] || { echo "agent/.env not found: nothing to remove" >&2; exit 1; }
  (umask 077 && : > "$env_file") # agent/.env is git-ignored; created readable by this user only
  echo "  created agent/.env (copy the other settings from agent/.env.example)"
fi
envval() { local v="$1"; v="${v%%#*}"; printf '%s' "${v%"${v##*[![:space:]]}"}"; }
get() { envval "$(grep -E "^$1=" "$env_file" | head -1 | cut -d= -f2- || true)"; }

tmp=""
# Drop anything still waiting on the terminal (extra pasted lines, or an unfinished last line), so it never
# reaches the next prompt or the shell. Returns 0 if it threw away anything that wasn't blank.
drain() {
  [ -t 0 ] || return 1
  local junk got=1
  while :; do
    junk=""
    if IFS= read -rs -t 0.2 -n 4096 junk; then [[ "$junk" =~ [^[:space:]] ]] && got=0; continue; fi
    [[ "$junk" =~ [^[:space:]] ]] && got=0
    break
  done
  return $got
}
trap '[ -z "$tmp" ] || rm -f "$tmp"; drain || true' EXIT
# Replace every KEY= line (or append one). Key and value reach awk through ENVIRON, so they are not visible in `ps`.
set_key() { # key value
  tmp="$(mktemp "$env_file.XXXXXX")"
  K="$1" V="$2" awk 'BEGIN { k = ENVIRON["K"]; v = ENVIRON["V"] }
    index($0, k "=") == 1 { if (!done) print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }' "$env_file" > "$tmp"
  cat "$tmp" > "$env_file" # keeps agent/.env's own mode
  rm -f "$tmp"; tmp=""
}
remove_keys() { # key...
  tmp="$(mktemp "$env_file.XXXXXX")"
  KEYS="$*" awk 'BEGIN { n = split(ENVIRON["KEYS"], k, " ") }
    { for (i = 1; i <= n; i++) if (index($0, k[i] "=") == 1) next }
    { print }' "$env_file" > "$tmp"
  cat "$tmp" > "$env_file"
  rm -f "$tmp"; tmp=""
}
# 0 = Anthropic answered with the key, 1 = refused it (any 4xx but 408, 409 and 429 with a JSON body; `refused` says
# "400 invalid_request_error"), 2 = could not tell (network, 408, 409, 429, 5xx, or a 4xx page that is not JSON, e.g. a proxy's).
# Only the status and Anthropic's error type are shown, never the body's message.
refused=""
check_anthropic() { # value
  local model out status body kind
  model="$(get HAIKU_MODEL)"; model="${model:-claude-haiku-5-5}"
  out="$(printf 'header = "x-api-key: %s"\n' "$1" |
    curl -sS -w '\n%{http_code}' --max-time 20 -K - \
      -H 'anthropic-version: 2023-06-01' -H 'content-type: application/json' \
      -d "{\"model\":\"$model\",\"max_tokens\":1,\"messages\":[{\"role\":\"user\",\"content\":\"Hi\"}]}" \
      https://api.anthropic.com/v1/messages 2>/dev/null || true)"
  status="${out##*$'\n'}"
  body="${out%$'\n'*}"
  case "$status" in
    200) return 0 ;;
    408 | 409 | 429) ;; # a timeout, a conflict or a rate limit says nothing about the key (agent/llm.py TRANSIENT)
    4??)
      if [[ "$body" != \{* ]]; then # not Anthropic's JSON error (a proxy or firewall page): it says nothing about the key
        echo "  could not check the key with Anthropic (HTTP $status, not an answer from Anthropic)" >&2
        return 2
      fi
      kind="$(printf '%s' "$body" | grep -o '"type" *: *"[a-z_]*"' | grep -v '"error"$' | head -1 | sed 's/.*"\([a-z_]*\)"$/\1/' || true)"
      refused="$status ${kind:-error}"
      return 1 ;;
  esac
  echo "  could not check the key with Anthropic (HTTP ${status:-no answer})" >&2
  return 2
}

errors=0
if [ "$remove" = 1 ]; then
  for key in "$@"; do
    if grep -qE "^$key=" "$env_file"; then echo "  removing $key from agent/.env"; else echo "  $key is not in agent/.env"; fi
  done
  remove_keys "$@"
  changed=("$@")
else
  changed=()
  for key in "$@"; do
    value=""
    while :; do
      printf '\nPaste %s (hidden, then Enter; "-" = skip): ' "$key"
      if ! IFS= read -rs value; then echo; echo "  input ended before $key was given; stopping here" >&2; errors=1; break 2; fi
      echo
      if drain; then echo "  your paste had more than one line, so nothing was saved: paste $key again as one line"; continue; fi
      value="${value//$'\r'/}"
      value="${value#"${value%%[![:space:]]*}"}"
      value="${value%"${value##*[![:space:]]}"}"
      if [ -z "$value" ]; then echo "  (nothing pasted: paste it again, or type - to skip)"; continue; fi
      [ "$value" = "-" ] && { echo "  skipped $key"; continue 2; }
      case "$value" in
        # docker compose's env_file cuts an unquoted value at ' #' and strips quotes, so such a value would change.
        *'#'* | \'* | \"* | \`*) echo "  rejected: a value with '#' or a leading quote can't be stored in agent/.env" >&2; continue ;;
      esac
      if [ "$key" = ANTHROPIC_API_KEY ]; then
        check_anthropic "$value" && rc=0 || rc=$?
        if [ "$rc" = 1 ]; then echo "  rejected by Anthropic (HTTP $refused): nothing saved; paste another key or - to skip"; continue; fi
        [ "$rc" = 0 ] && echo "  Anthropic accepted the key"
        [ "$rc" = 2 ] && echo "  saving it unchecked: if the agent's /health says haiku failing later, run this again with a new key"
      fi
      set_key "$key" "$value"
      echo "  saved $key to agent/.env (${#value} chars)"
      changed+=("$key")
      break
    done
  done
fi

if [ ${#changed[@]} -gt 0 ] && [ "$restart" = 1 ]; then
  project="$(get AGENT_COMPOSE_PROJECT)"; project="${project:-sochitieu-agent}"
  files="$(get AGENT_COMPOSE_FILES)"; files="${files:-docker-compose.yml}"
  compose=(docker compose -p "$project")
  IFS=: read -r -a names <<< "$files"
  for name in "${names[@]}"; do compose+=(-f "$name"); done
  echo "Recreating the agent container ($project) so it loads agent/.env…"
  if (cd "$root/agent" && "${compose[@]}" up -d --no-deps --force-recreate agent >/dev/null); then
    echo "  agent restarted"
  else
    echo "  restart FAILED: run it yourself from agent/: ${compose[*]} up -d --no-deps --force-recreate agent" >&2
    errors=1
  fi
elif [ ${#changed[@]} -gt 0 ]; then
  echo "Restart the agent to load it: run again with --restart, or docker compose up -d --no-deps --force-recreate agent in agent/."
fi
echo
if [ ${#changed[@]} -gt 0 ]; then echo "Done: ${changed[*]} (agent/.env only; nothing sent to Vercel)."; else echo "Nothing changed."; fi
exit "$errors"
