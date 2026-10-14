#!/usr/bin/env bash
# THROWAWAY SPIKE (ticket 20). Stock `opencode serve` with isolated XDG dirs, as one Sandbox's server.
#   stock.sh <name> <port>
set -euo pipefail
name=$1 port=$2
R=${SPIKE_ROOT:-$HOME/spike-store}/$name
mkdir -p $R/data $R/config/opencode $R/state $R/cache
[ -f $R/config/opencode/opencode.jsonc ] || printf '{ "update": "disable" }\n' > $R/config/opencode/opencode.jsonc
exec env XDG_DATA_HOME=$R/data XDG_CONFIG_HOME=$R/config XDG_STATE_HOME=$R/state XDG_CACHE_HOME=$R/cache \
  OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_SERVER_PASSWORD="$(cat ${SPIKE_ROOT:-$HOME/spike-store}/password)" \
  ${OPENCODE_BIN:-opencode} serve --hostname 127.0.0.1 --port $port
