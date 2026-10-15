#!/usr/bin/env bash
# Time `litestream restore` of the replica, latest and at a timestamp.
#
#   restore-test.sh [timestamp]   # RFC 3339, e.g. 2026-10-15T15:30:00Z
set -euo pipefail
. /home/sprite/probe/aws.env
cfg=/home/sprite/probe/litestream.yml
db=/home/sprite/probe/db/opencode.db
w=/home/sprite/probe/work; mkdir -p "$w"; rm -f "$w"/r*.db*
t() { local s=$(date +%s.%N); "$@"; printf '%-22s %6.1fs\n' "$label" "$(echo "$(date +%s.%N) - $s" | bc)"; }
label="restore latest" t litestream restore -config "$cfg" -o "$w/r-latest.db" "$db"
echo "  $(stat -c %s "$w/r-latest.db" | numfmt --to=iec)  rows $(sqlite3 "$w/r-latest.db" 'select count(*) from part')  live rows $(sqlite3 "$db" 'select count(*) from part')"
label="quick_check" t sqlite3 "$w/r-latest.db" "PRAGMA quick_check"
rm -f "$w"/r-latest.db*
if [[ -n "${1:-}" ]]; then
  label="restore -timestamp" t litestream restore -config "$cfg" -timestamp "$1" -o "$w/r-ts.db" "$db"
  echo "  rows at $1: $(sqlite3 "$w/r-ts.db" 'select count(*) from part')"
  rm -f "$w"/r-ts.db*
fi
litestream ltx -config "$cfg" "$db" 2>/dev/null | awk 'NR>1{n++} END{print "  ltx files listed:", n}' || true
