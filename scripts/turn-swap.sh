#!/bin/sh
# THROWAWAY SPIKE: a turn in progress while the supervisor swaps the facet.
# usage: scripts/turn-swap.sh <base-url> <swap: none|plugin|abort> [auth-header]
set -eu
B="$1/spike/facet"; SWAP="$2"; AUTH="${3:-x-noop: 1}"
T="${TMPDIR:-/tmp}"
c() { curl -sS -H "$AUTH" "$@"; }
c -X POST "$B/model/script" -H 'content-type: application/json' -d "{\"chunks\":${CHUNKS:-60},\"delayMs\":250}" >/dev/null
SID=$(c -X POST "$B/turn" -H 'content-type: application/json' -d "{\"text\":\"turn-$SWAP\"}" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['sessionID'])")
echo "session $SID"
sleep 2
case "$SWAP" in
  plugin)
    sed "s/revision v1/revision swap-$(date +%s)/" "$(dirname "$0")/../plugins/v1.js" > "$T/swap-plugin.js"
    jq -Rs '{source: ., mode: "cold", bundler: "do"}' "$T/swap-plugin.js" | c -X POST "$B/plugin" -H 'content-type: application/json' --data @- \
      | python3 -c "import json,sys; d=json.load(sys.stdin); print('swap', d.get('activated'), 'downtime', d.get('downtimeMs'))" ;;
  abort) c -X POST "$B/abort" | python3 -c "import json,sys; print('abort', json.load(sys.stdin)['elapsedMs'])" ;;
esac
for i in $(seq 1 40); do
  STATUS=$(c "$B/turn?id=$SID")
  ACTIVE=$(echo "$STATUS" | python3 -c "import json,sys; print(json.load(sys.stdin)['active'])")
  [ "$ACTIVE" = "None" ] && break
  sleep 1
done
echo "settled after ~${i}s: active=$ACTIVE"
echo "$STATUS" | python3 -c "
import json,sys
d=json.load(sys.stdin)
for m in d['context'] if isinstance(d['context'], list) else [d['context']]:
    text = m.get('text') or ' '.join(p.get('text','') for p in m.get('content',[]) if isinstance(p, dict))
    print(' ', m.get('type'), repr(text[:120]), m.get('error') or m.get('finish') or '')
"
c "$B/model/log" | python3 -c "
import json,sys
for e in json.load(sys.stdin): print('  model', e['seq'], e['path'], e.get('lastUser'), 'msgs', e.get('messages'), '->', e.get('outcome'), 'chunks', e.get('chunksSent'), 'ms', (e.get('endedAt') or e['at']) - e['at'])
"
