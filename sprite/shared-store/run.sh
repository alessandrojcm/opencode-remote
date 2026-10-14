#!/usr/bin/env bash
# THROWAWAY SPIKE (ticket 20). Start one thin server against a shared libSQL database.
#   run.sh <name> <port> <libsql-url>    (SPIKE_DB_TOKEN for Turso Cloud)
# Each server gets its own XDG dirs under $SPIKE_ROOT/<name>, so the database is the only shared state.
set -euo pipefail
name=$1 port=$2 url=$3
R=${SPIKE_ROOT:-$HOME/spike-store}/$name
mkdir -p $R/data $R/config/opencode $R/state $R/cache
[ -f $R/config/opencode/opencode.jsonc ] || printf '{ "update": "disable" }\n' > $R/config/opencode/opencode.jsonc
[ -f ${SPIKE_ROOT:-$HOME/spike-store}/password ] || (head -c 18 /dev/urandom | base64 | tr -d '/+=' > ${SPIKE_ROOT:-$HOME/spike-store}/password; chmod 600 ${SPIKE_ROOT:-$HOME/spike-store}/password)
cd "$(dirname "$0")"
exec env XDG_DATA_HOME=$R/data XDG_CONFIG_HOME=$R/config XDG_STATE_HOME=$R/state XDG_CACHE_HOME=$R/cache \
  OPENCODE_DISABLE_AUTOUPDATE=1 SPIKE_NAME=$name SPIKE_PORT=$port SPIKE_DB_URL=$url \
  SPIKE_PASSWORD="$(cat ${SPIKE_ROOT:-$HOME/spike-store}/password)" bun server.ts
