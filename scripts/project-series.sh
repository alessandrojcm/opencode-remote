#!/bin/sh
# THROWAWAY SPIKE: Project plugin bundle and swap cost as Projects add plugins.
# usage: scripts/project-series.sh <base-url> <layout: modules|combined> "<counts>" [auth-header] [parallel: 0|1]
set -eu
B="$1/spike/facet"; LAYOUT="$2"; COUNTS="$3"; AUTH="${4:-x-noop: 1}"; PARALLEL="${5:-0}"
c() { curl -sS -H "$AUTH" "$@"; }
summary() {
  python3 -c "
import json,sys; d=json.load(sys.stdin); p=d.get('phases') or {}
print('  $1', 'activated', d.get('activated'), 'projects', d.get('projects'), 'bundled', d.get('bundled'), 'bundleMs', d.get('bundleMs'),
      'projectKB', round((d.get('projectBytes') or 0)/1024), 'setMB', round((d.get('moduleSetBytes') or 0)/1048576, 2), 'downtime', d.get('downtimeMs'),
      'abortToConstruct', p.get('abortToConstructMs'), (d.get('error') or '')[:80])"
}
c -X POST "$B/model/script" -H 'content-type: application/json' -d '{"chunks":1,"delayMs":10}' >/dev/null
P=$([ "$PARALLEL" = 1 ] && echo true || echo false)
for N in $COUNTS; do
  DIRS=$(python3 -c "import json; print(json.dumps(['/projects/series/p%d' % i for i in range($N)]))")
  echo "N=$N layout=$LAYOUT parallel=$P"
  c -X POST "$B/projects" -H 'content-type: application/json' \
    -d "{\"replace\":true,\"layout\":\"$LAYOUT\",\"parallel\":$P,\"template\":{\"dirs\":$DIRS,\"rev\":\"$LAYOUT-$N-$(date +%s)\"}}" | summary all
  c -X POST "$B/projects" -H 'content-type: application/json' \
    -d "{\"parallel\":$P,\"template\":{\"dirs\":[\"/projects/series/p0\"],\"rev\":\"$LAYOUT-$N-one-$(date +%s)\"}}" | summary one
  LAST=$((N - 1))
  for D in /projects/series/p0 /projects/series/p$LAST; do
    c -X POST "$B/turn" -H 'content-type: application/json' -d "{\"text\":\"series $D\",\"directory\":\"$D\"}" \
      | python3 -c "import json,sys; d=json.load(sys.stdin); r=d.get('result') or d; print('  first prompt $D', 'rpcMs', d.get('elapsedMs'), 'promptMs', r.get('promptMs'), (r.get('inbox') or {}).get('error', '') if isinstance(r.get('inbox'), dict) else '')"
  done
done
c "$B/projects" | python3 -c "
import json,sys; f=json.load(sys.stdin)['facet']
for x in f['configured'][-4:]: print('  configured', x)
for x in f['status'][-4:]: print('  status', x['key'], x['status'])"
