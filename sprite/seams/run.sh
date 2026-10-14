#!/usr/bin/env bash
# Start the ticket 22 spike server on the Brain, isolated from the stock
# `opencode serve` (port 8080) and from ticket 19's server (~/spike-xdg, 8090).
set -euo pipefail
X=$HOME/spike-seams-xdg
mkdir -p $X/data $X/config/opencode $X/state $X/cache
[ -f $X/config/opencode/opencode.jsonc ] || printf '{ "update": "disable" }\n' > $X/config/opencode/opencode.jsonc
[ -f $X/password ] || (head -c 18 /dev/urandom | base64 | tr -d '/+=' > $X/password; chmod 600 $X/password)
cd "$(dirname "$0")"
exec env XDG_DATA_HOME=$X/data XDG_CONFIG_HOME=$X/config XDG_STATE_HOME=$X/state XDG_CACHE_HOME=$X/cache \
  OPENCODE_DISABLE_AUTOUPDATE=1 SPIKE_PORT=${SPIKE_PORT:-8092} SPIKE_PASSWORD="$(cat $X/password)" bun server.ts
