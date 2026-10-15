#!/usr/bin/env bash
# One hour of bursty writes with Litestream running; samples cost and WAL.
#
#   hour-run.sh [minutes] [burst-seconds] [rows-per-second] [gap-seconds]
# Defaults: 60 min; a 120 s burst at 5 rows/s (one ~3.5 KB row per
# transaction) every 300 s, i.e. ~50% busy, ~25 MB of rows an hour.
# Writes samples to ~/probe/hour.csv every 30 s:
#   t, wal_bytes, checkpoints, PUT, GET, LIST(+other), DELETE, put_bytes
# and prints the deltas over the run at the end.
set -uo pipefail
mins=${1:-60}; burst=${2:-120}; rate=${3:-5}; gap=${4:-300}
db=/home/sprite/probe/db/opencode.db
out=/home/sprite/probe/hour.csv
sample() {
  local m; m=$(curl -s 127.0.0.1:9090/metrics)
  op() { echo "$m" | awk -v o="$1" '$1 ~ /^litestream_replica_operation_total/ && $1 ~ "operation=\""o"\"" {s+=$2} END{printf "%d", s}'; }
  local ck; ck=$(echo "$m" | awk '$1 ~ /^litestream_checkpoint_count/ {s+=$2} END{printf "%d", s}')
  local pb; pb=$(echo "$m" | awk '$1 ~ /^litestream_replica_operation_bytes/ && $1 ~ /PUT/ {s+=$2} END{printf "%d", s}')
  local other; other=$(echo "$m" | awk '$1 ~ /^litestream_replica_operation_total/ && $1 !~ /operation="(PUT|GET|DELETE)"/ {s+=$2} END{printf "%d", s}')
  printf '%s,%s,%s,%s,%s,%s,%s,%s\n' "$(date +%s)" "$(stat -c %s "$db-wal" 2>/dev/null || echo 0)" "$ck" "$(op PUT)" "$(op GET)" "$other" "$(op DELETE)" "$pb"
}
echo "t,wal,checkpoints,put,get,other,delete,put_bytes" > "$out"
echo "ops seen: $(curl -s 127.0.0.1:9090/metrics | grep -o 'operation="[A-Z]*"' | sort -u | tr '\n' ' ')"
first=$(sample); echo "$first" >> "$out"
end=$(( $(date +%s) + mins * 60 )); next_burst=$(date +%s); maxwal=0
while (( $(date +%s) < end )); do
  if (( $(date +%s) >= next_burst )); then
    echo "$burst $rate" > /home/sprite/probe/ctl/burst; next_burst=$(( next_burst + gap ))
  fi
  sleep 30
  s=$(sample); echo "$s" >> "$out"
  w=$(cut -d, -f2 <<<"$s"); (( w > maxwal )) && maxwal=$w
done
last=$(sample); echo "$last" >> "$out"
python3 - "$first" "$last" "$maxwal" <<'EOF'
import sys
a=[int(x) for x in sys.argv[1].split(",")]; b=[int(x) for x in sys.argv[2].split(",")]
names=["seconds","wal_now","checkpoints","PUT","GET","other(LIST..)","DELETE","PUT bytes"]
for i,n in enumerate(names):
    if i==1: print(f"{n:14} {b[1]}  (max sampled {sys.argv[3]})"); continue
    print(f"{n:14} {b[i]-a[i]}")
EOF
tail -3 /.sprite/logs/services/writer.log
