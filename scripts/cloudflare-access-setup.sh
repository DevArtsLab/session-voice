#!/usr/bin/env bash
# Provision the public voice surface for session-voice on Cloudflare:
# a named tunnel + DNS route + Access self-hosted app + allow policy.
# After this runs, start the tunnel with:
#   cloudflared tunnel run --token <token printed at the end>
# and run the app bound to loopback only:  uvicorn app:app --host 127.0.0.1
#
# Required env:
#   CF_API_TOKEN      token with Tunnel:Edit, DNS:Edit, Access:Edit on the account/zone
#   CF_ACCOUNT_ID     e.g. 2d2958f6b06a047cb36b346a0ab01056
#   CF_ZONE_ID        zone id for the domain below
#   HOSTNAME          public hostname, e.g. voice.devartslab.com
#   ALLOWED_EMAIL     email allowed through the Access login page
# Optional:
#   TUNNEL_NAME       default session-voice
#   ORIGIN_URL        default http://localhost:8000
set -euo pipefail

: "${CF_API_TOKEN:?}" "${CF_ACCOUNT_ID:?}" "${CF_ZONE_ID:?}" "${HOSTNAME:?}" "${ALLOWED_EMAIL:?}"
TUNNEL_NAME="${TUNNEL_NAME:-session-voice}"
ORIGIN_URL="${ORIGIN_URL:-http://localhost:8000}"
API="https://api.cloudflare.com/client/v4"

cf() {
  curl -sf -X "$1" "$API$2" \
    -H "Authorization: Bearer $CF_API_TOKEN" \
    -H "Content-Type: application/json" \
    ${3:+-d "$3"}
}

echo "==> creating tunnel $TUNNEL_NAME"
TUNNEL=$(cf POST "/accounts/$CF_ACCOUNT_ID/cfd_tunnel" \
  "{\"name\":\"$TUNNEL_NAME\",\"config_src\":\"cloudflare\"}")
TUNNEL_ID=$(echo "$TUNNEL" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['id'])")
TUNNEL_TOKEN=$(echo "$TUNNEL" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['token'])")
echo "    tunnel id: $TUNNEL_ID"

echo "==> ingress: $HOSTNAME -> $ORIGIN_URL"
cf PUT "/accounts/$CF_ACCOUNT_ID/cfd_tunnel/$TUNNEL_ID/configurations" \
  "{\"config\":{\"ingress\":[{\"hostname\":\"$HOSTNAME\",\"service\":\"$ORIGIN_URL\"},{\"service\":\"http_status:404\"}]}}" >/dev/null

echo "==> dns: CNAME $HOSTNAME -> $TUNNEL_ID.cfargotunnel.com"
cf POST "/zones/$CF_ZONE_ID/dns_records" \
  "{\"type\":\"CNAME\",\"name\":\"$HOSTNAME\",\"content\":\"$TUNNEL_ID.cfargotunnel.com\",\"proxied\":true}" >/dev/null

echo "==> access app for $HOSTNAME"
APP=$(cf POST "/accounts/$CF_ACCOUNT_ID/access/apps" \
  "{\"name\":\"Session Voice\",\"domain\":\"$HOSTNAME\",\"type\":\"self_hosted\",\"session_duration\":\"24h\"}")
APP_ID=$(echo "$APP" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['id'])")

echo "==> access policy: allow $ALLOWED_EMAIL"
cf POST "/accounts/$CF_ACCOUNT_ID/access/apps/$APP_ID/policies" \
  "{\"name\":\"Allow owner\",\"decision\":\"allow\",\"include\":[{\"email\":{\"email\":\"$ALLOWED_EMAIL\"}}]}" >/dev/null

echo "==> bypass policy: /api/telegram/* (Telegram webhooks cannot log in)"
cf POST "/accounts/$CF_ACCOUNT_ID/access/apps/$APP_ID/policies" \
  "{\"name\":\"Telegram webhook bypass\",\"decision\":\"bypass\",\"include\":[{\"request_path\":{\"path\":\"/api/telegram\"}}]}" >/dev/null 2>&1 \
  || echo "    note: path bypass may need manual creation in the Access UI"

cat <<EOF

Done. Next steps:

1. Run the tunnel connector on the app host:
     cloudflared tunnel run --token $TUNNEL_TOKEN
   (or install it as a service: cloudflared service install $TUNNEL_TOKEN)

2. Serve the app on loopback so only the tunnel can reach it:
     .venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000

3. Put the Access identity on the app side in .env.local:
     SESSION_VOICE_ACCESS_EMAILS=$ALLOWED_EMAIL
     SESSION_VOICE_PUBLIC_URL=https://$HOSTNAME
EOF
