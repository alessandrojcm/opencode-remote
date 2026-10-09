#!/bin/sh
# THROWAWAY SPIKE: what a client's SSE stream sees when the facet restarts.
# usage: scripts/sse-swap.sh <base-url> <events|events/held> [auth-header]
set -u
B="$1/spike/facet"; ROUTE="$2"; AUTH="${3:-x-noop: 1}"
T="${TMPDIR:-/tmp}"; LOG="$T/sse-$$.log"
now() { python3 -c 'import time; print(int(time.time()*1000))'; }
START=$(now)
( curl -sN -H "$AUTH" "$B/$ROUTE"; echo "CURL-EXIT $?" ) > "$LOG" 2>&1 &
sleep 3
echo "abort at +$(( $(now) - START ))ms"
curl -s -H "$AUTH" -X POST "$B/abort" > /dev/null
echo "facet back at +$(( $(now) - START ))ms"
sleep 1
curl -s -H "$AUTH" -X POST "$B/state" -H 'content-type: application/json' -d '{"label":"after-abort"}' > /dev/null
echo "state written at +$(( $(now) - START ))ms"
sleep 3
kill %1 2>/dev/null
echo "== $ROUTE"
grep -E '^(event|data|CURL)' "$LOG" | python3 -c "
import sys, json
for line in sys.stdin:
    line = line.rstrip()
    if line.startswith('data: '):
        try:
            d = json.loads(line[6:]); line = 'data: ' + (d.get('type') or json.dumps(d))[:150]
        except Exception: pass
    print(' ', line[:200])
"
rm -f "$LOG"
