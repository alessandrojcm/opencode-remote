#!/usr/bin/env bash
# THROWAWAY SPIKE (ticket 20). Run the same tool-using turn N times on a fresh Session
# and print turn time plus libSQL round trips per turn.
#   OC=... OC_PASSWORD_FILE=... bench.sh <directory> [n]
set -euo pipefail
cd "$(dirname "$0")"
dir=$1 n=${2:-3}
s=$(./oc.py session "$dir" "bench $(date +%s)")
for i in $(seq 1 "$n"); do
  ./oc.py db reset >/dev/null
  turn=$(./oc.py prompt "$s" "Use glob to list *.md files, read AGENTS.md, run 'git status --short' with the shell tool, then write a 20-line poem about the secret word. Do not edit files." | head -1)
  echo "$turn $(./oc.py db)"
done
