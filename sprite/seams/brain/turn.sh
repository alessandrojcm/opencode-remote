#!/usr/bin/env bash
# Ticket 24 edges, run on the Brain: start a turn in DIR and return at once.
# Usage: brain/turn.sh ROOT DIR "prompt" [model]   -> prints the session ID
set -euo pipefail
ROOT=$1; D=$2; TEXT=$3; MODEL=${4:-opencode/mimo-v2.6-flash-free}
P=$(cat $ROOT/xdg/password); B=http://127.0.0.1:${SPIKE_PORT:-8094}
c() { curl -sf -u opencode:$P -H "x-opencode-directory: $D" -H content-type:application/json "$@"; }
S=$(c -d "{\"location\":{\"directory\":\"$D\"},\"permissions\":[{\"action\":\"*\",\"resource\":\"*\",\"effect\":\"allow\"}]}" $B/api/session | python3 -c 'import json,sys;d=json.load(sys.stdin);print(d.get("data",d)["id"])')
c -d "{\"model\":{\"providerID\":\"${MODEL%%/*}\",\"id\":\"${MODEL#*/}\"}}" $B/api/session/$S/model >/dev/null
python3 -c 'import json,sys;print(json.dumps({"text":sys.argv[1]}))' "$TEXT" | c -d @- $B/api/session/$S/prompt >/dev/null
echo "$S"
