#!/usr/bin/env bash
# Ticket 05: the part of a cold wake we can force. Stop a Sprite's Service, let the Sprite
# pause, then time one request through the Worker: the Sprite proxy must start the Service
# that owns --http-port before it answers. Usage: stopped-service.sh <sprite> <service> <worker path>
# Env: T, K (with-secrets.sh).
set -euo pipefail
sprite=$1 service=$2 path=$3
W=https://spike-05-proxy.me-a07.workers.dev
sprite exec -s "$sprite" -- sprite-env services stop "$service" >/dev/null
st() { sprite api "/v1/sprites/$sprite" -- -s 2>/dev/null | python3 -c 'import json,sys
for l in sys.stdin:
  if l.startswith("{"):
    d=json.loads(l)["data"]; print(d["status"] if (d["last_running_at"] or d["last_warming_at"]) else "?"); break'; }
until [ "$(st)" = warm ] || [ "$(st)" = cold ]; do sleep 2; done
echo "$sprite paused ($(st)), $service stopped; requesting $path"
for i in 1 2; do curl -s -o /dev/null -D /dev/stderr -w "request $i: %{http_code} in %{time_total}s\n" -H "x-spike-key: $K" "$W$path" 2>&1 | grep -E "^request|x-spike-(up|tun|first)"; done
sprite exec -s "$sprite" -- sprite-env services list | python3 -c 'import json,sys; print([(s["name"], s["state"]["status"]) for s in json.load(sys.stdin)])'
