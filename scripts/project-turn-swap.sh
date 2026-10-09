#!/bin/sh
# THROWAWAY SPIKE: does changing one Project's plugin restart a turn running in another Project?
# usage: scripts/project-turn-swap.sh <base-url> <running-in-dir> <changed-dir> [auth-header]
set -eu
B="$1/spike/facet"; RUNNING="$2"; CHANGED="$3"; AUTH="${4:-x-noop: 1}"
c() { curl -sS -H "$AUTH" "$@"; }
c -X POST "$B/model/script" -H 'content-type: application/json' -d "{\"chunks\":${CHUNKS:-40},\"delayMs\":250}" >/dev/null
SID=$(c -X POST "$B/turn" -H 'content-type: application/json' -d "{\"text\":\"long turn in $RUNNING\",\"directory\":\"$RUNNING\"}" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['sessionID'])")
echo "session $SID in $RUNNING"
sleep 2
c -X POST "$B/projects" -H 'content-type: application/json' -d "{\"template\":{\"dirs\":[\"$CHANGED\"],\"rev\":\"swap-$(date +%s)\"}}" \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('changed $CHANGED: activated', d.get('activated'), 'bundle', d.get('bundleMs'), 'downtime', d.get('downtimeMs'), d.get('error') or '')"
for i in $(seq 1 60); do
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
    print(' ', m.get('type'), repr(text[:100]), m.get('error') or m.get('finish') or '')
"
c "$B/model/log" | python3 -c "
import json,sys
for e in json.load(sys.stdin): print('  model', e['seq'], e.get('lastUser'), 'msgs', e.get('messages'), '->', e.get('outcome'), 'chunks', e.get('chunksSent'), [t for t in (e.get('tools') or []) if t.startswith('project')])
"
