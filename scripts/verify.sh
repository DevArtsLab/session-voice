#!/usr/bin/env bash
# API smoke checks from AGENTS.md against a running server.
# Usage: scripts/verify.sh [--devin]
#   --devin also exercises /api/devin/session + /api/devin/chat (spawns a real
#   devin acp process, ~10s, costs a Devin turn).
set -u

BASE="${BASE_URL:-http://localhost:8000}"
cd "$(dirname "$0")/.."
[[ -f .env.local ]] && set -a && . ./.env.local && set +a
HDR=()
[[ -n "${SESSION_VOICE_TOKEN:-}" ]] && HDR=(-H "Authorization: Bearer $SESSION_VOICE_TOKEN")

fail=0
check() {
  local name="$1" want="$2"; shift 2
  local out
  out=$(curl -sS --max-time "${MAX:-15}" "$@" 2>&1)
  if echo "$out" | grep -q "$want"; then
    echo "PASS  $name"
  else
    echo "FAIL  $name -> ${out:0:200}"
    fail=1
  fi
}

check "GET /api/sessions"          '\['        "$BASE/api/sessions" "${HDR[@]+"${HDR[@]}"}"
check "GET /api/quota"             'remaining' "$BASE/api/quota" "${HDR[@]+"${HDR[@]}"}"
check "GET /api/outbox"            '\['        "$BASE/api/outbox" "${HDR[@]+"${HDR[@]}"}"
check "GET /api/transcribe/providers" 'faster-whisper' "$BASE/api/transcribe/providers" "${HDR[@]+"${HDR[@]}"}"
check "POST /api/llm/chat"         'reply\|detail' -X POST "$BASE/api/llm/chat" "${HDR[@]+"${HDR[@]}"}" \
  -H 'Content-Type: application/json' \
  -d '{"system":"reply with one word","messages":[{"role":"user","content":"hi"}]}'

if [[ "${1:-}" == "--devin" ]]; then
  MAX=90 check "POST /api/devin/session" 'sessionId' -X POST "$BASE/api/devin/session" "${HDR[@]+"${HDR[@]}"}" \
    -H 'Content-Type: application/json' -d '{}'
  MAX=120 check "POST /api/devin/chat" 'reply' -X POST "$BASE/api/devin/chat" "${HDR[@]+"${HDR[@]}"}" \
    -H 'Content-Type: application/json' -d '{"text":"say ready and nothing else"}'
fi

[[ "$fail" -eq 0 ]] && echo "all checks passed"
exit "$fail"
