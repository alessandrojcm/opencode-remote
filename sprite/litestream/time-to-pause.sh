#!/usr/bin/env bash
# Time how long a Sprite stays `running` after the caller's last exec ended.
# Polls the Sprites API (control plane, does not wake the Sprite) every 2 s.
#
#   time-to-pause.sh <sprite> [timeout-seconds]
# Prints "paused after Ns (status)" or "still running after Ns".
set -uo pipefail
sprite=$1; timeout=${2:-600}
start=$(date +%s)
status() {
  ~/.local/bin/sprite api "/v1/sprites/$sprite" -- -s 2>/dev/null | python3 -c '
import json,sys
for l in sys.stdin:
    l=l.strip()
    if l.startswith("{"):
        d=json.loads(l)
        # Responses with both timestamps null look like a replica without live state; skip them.
        if d.get("last_running_at") or d.get("last_warming_at"): print(d.get("status"), d.get("last_warming_at"))
        break'
}
while (( $(date +%s) - start < timeout )); do
  read -r s w <<<"$(status)"
  if [[ -n "${s:-}" && "$s" != running ]]; then
    echo "paused after $(( $(date +%s) - start ))s ($s, last_warming_at $w)"; exit 0
  fi
  sleep 2
done
echo "still running after ${timeout}s"; exit 1
