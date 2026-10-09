#!/bin/sh
# THROWAWAY SPIKE: memory-reset rate of plugin swaps, by bundler placement and mode.
# usage: scripts/swap-series.sh <base-url> <auth-header> <bundler: local|do> <mode: cold|bluegreen> [runs]
set -u
B="$1/spike/facet"; AUTH="$2"; BUNDLER="$3"; MODE="$4"; RUNS="${5:-8}"
DIR="$(cd "$(dirname "$0")/.." && pwd)"; T="${TMPDIR:-/tmp}"
for i in $(seq 1 "$RUNS"); do
  sed "s/revision v1/revision $BUNDLER-$MODE-$(date +%s)-$i/" "$DIR/plugins/v1.js" > "$T/series.js"
  jq -Rs "{source: ., mode: \"$MODE\", bundler: \"$BUNDLER\"}" "$T/series.js" \
    | curl -sS -H "$AUTH" -X POST "$B/plugin" -H 'content-type: application/json' --data @- \
    | python3 -c "
import json,sys; d=json.load(sys.stdin); w=d.get('warm') or {}
print('  $BUNDLER $MODE', d.get('activated'), 'bundle', d.get('bundleMs'), 'warm', w.get('warmMs'), 'downtime', d.get('downtimeMs'), (d.get('error') or '')[:70])"
done
