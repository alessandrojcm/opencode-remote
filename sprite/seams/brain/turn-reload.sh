#!/usr/bin/env bash
# Ticket 24 item 5, run on the Brain: start a long turn and schedule a hot reload of
# brain.task in the middle, then return at once so no exec keeps the Sprite awake.
# Usage: brain/turn-reload.sh ROOT SECONDS RELOAD_AFTER_MS [model]
set -euo pipefail
ROOT=$1; SECS=$2; AFTER=$3; MODEL=${4:-opencode/mimo-v2.6-flash-free}
P=$(cat $ROOT/xdg/password); B=http://127.0.0.1:${SPIKE_PORT:-8094}; D=$ROOT/project
c() { curl -sf -u opencode:$P -H "x-opencode-directory: $D" -H content-type:application/json "$@"; }
S=$(c -d "{\"location\":{\"directory\":\"$D\"},\"permissions\":[{\"action\":\"*\",\"resource\":\"*\",\"effect\":\"allow\"}]}" $B/api/session | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("data",d)["id"])')
c -d "{\"model\":{\"providerID\":\"${MODEL%%/*}\",\"id\":\"${MODEL#*/}\"}}" $B/api/session/$S/model >/dev/null
c -d "{\"text\":\"Use the bash tool to run exactly \`sleep $SECS\` with a timeout of $(( (SECS + 60) * 1000 )) ms, then reply with the single word done.\"}" $B/api/session/$S/prompt >/dev/null
c -d "{\"file\":\"$(cd "$(dirname "$0")" && pwd)/plugins/task.ts\",\"afterMs\":$AFTER}" $B/spike/brain/load
echo; echo "session $S started $(date -u +%H:%M:%S)Z, reload in ${AFTER}ms"
