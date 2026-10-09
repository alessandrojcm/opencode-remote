#!/bin/sh
# THROWAWAY SPIKE: swap-latency series for Facet Brain hot-swap hardening.
# usage: scripts/swap-latency.sh <base-url> [auth-header] [runs]
set -u
B="$1/spike/facet"; AUTH="${2:-x-noop: 1}"; RUNS="${3:-3}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"; T="${TMPDIR:-/tmp}"
c() { curl -sS -H "$AUTH" "$@"; }
echo "# isolate + compile, fresh Loader IDs (no facet)"
for i in $(seq 1 "$RUNS"); do
  c -X POST "$B/warm?tiny=1" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  tiny', d['warmMs'], 'ms')"
  c -X POST "$B/warm" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  full', d['warmMs'], 'ms; second ping', d['secondPingMs'], 'ms')"
done
echo "# restart, same code (abort + activation)"
for i in $(seq 1 "$RUNS"); do
  c -X POST "$B/abort" | python3 -c "import json,sys; d=json.load(sys.stdin); print('  abort->active', d['elapsedMs'], 'ms', d['result'].get('agentPlugin',{}).get('state'))"
done
for mode in cold bluegreen; do
  echo "# plugin swap, $mode"
  for i in $(seq 1 "$RUNS"); do
    sed "s/revision v1/revision $mode-$(date +%s)-$i/" "$DIR/plugins/v1.js" > "$T/latency-plugin.js"
    jq -Rs "{source: ., mode: \"$mode\"}" "$T/latency-plugin.js" | c -X POST "$B/plugin" -H 'content-type: application/json' --data @- | python3 -c "
import json,sys; d=json.load(sys.stdin)
w=d.get('warm') or {}
print('  activated', d.get('activated'), 'bundle', d.get('bundleMs'), 'warm', w.get('warmMs'), 'downtime', d.get('downtimeMs'), 'same-isolate-as-warm', (w.get('result') or {}).get('isolateId') == ((d.get('swap') or {}).get('result') or {}).get('isolateId') if w else None, d.get('error') or '')"
  done
done
