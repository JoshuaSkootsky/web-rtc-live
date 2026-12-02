#!/usr/bin/env bash
# Builds the web app, serves everything from the SFU on :3001, and opens a
# throwaway public URL via a Cloudflare quick tunnel (no account needed).
#
# Media note: the tunnel carries HTTPS + signaling. WebRTC media dials the
# SFU directly over UDP, so remote viewers need the SFU reachable (public IP,
# port-forwarded 40000-40100) or a TURN server. See README "Going public".
set -euo pipefail

cd "$(dirname "$0")/.."

PORT="${PORT:-3001}"
ANNOUNCED_IP="${ANNOUNCED_IP:-$(hostname -I | awk '{print $1}')}"

echo "[demo] building web app…"
npm run build --workspace apps/web --silent

echo "[demo] starting SFU on :$PORT (announced $ANNOUNCED_IP)…"
PORT="$PORT" ANNOUNCED_IP="$ANNOUNCED_IP" \
  npx tsx services/sfu/src/index.ts &
SFU_PID=$!
trap 'kill "$SFU_PID" 2>/dev/null || true' EXIT

until curl -sf "http://localhost:$PORT/healthz" > /dev/null; do
  sleep 0.3
done
echo "[demo] sfu healthy"

echo "[demo] opening tunnel…"
scripts/bin/cloudflared tunnel --url "http://localhost:$PORT" 2>&1 |
  grep --line-buffered -oE 'https://[a-z0-9-]+\.trycloudflare\.com' |
  while read -r url; do
    echo
    echo "  watch   → $url/?room=demo"
    echo "  studio  → $url/studio?room=demo"
    echo
  done

wait "$SFU_PID"
