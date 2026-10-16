#!/usr/bin/env bash
# Ticket 24: start the seams server with no Sandbox routes, Brain plugins registered,
# and a scratch Project. ROOT holds the XDG dirs, the Brain dir and the Project.
# Usage: brain/run.sh [ROOT]   (default $HOME/spike-24). Env passes through
# (SPIKE_BRAIN_GUARD=0, SPIKE_TASK_UNLOAD=release, SPIKE_PORT).
set -euo pipefail
ROOT=${1:-$HOME/spike-24}
X=$ROOT/xdg
mkdir -p $X/data $X/config/opencode $X/state $X/cache ${SPIKE_BRAIN_DIR:-$ROOT/brain} $ROOT/project
[ -f $X/config/opencode/opencode.jsonc ] || printf '{ "update": "disable" }\n' > $X/config/opencode/opencode.jsonc
[ -f $X/password ] || (head -c 18 /dev/urandom | base64 | tr -d '/+=' > $X/password; chmod 600 $X/password)
if [ ! -d $ROOT/project/.git ]; then
  git -C $ROOT/project init -q && echo "# spike 24 project" > $ROOT/project/README.md
  git -C $ROOT/project add . && git -C $ROOT/project -c user.email=s@x -c user.name=s commit -qm init
fi
cd "$(dirname "$0")/.."
exec env XDG_DATA_HOME=$X/data XDG_CONFIG_HOME=$X/config XDG_STATE_HOME=$X/state XDG_CACHE_HOME=$X/cache \
  OPENCODE_DISABLE_AUTOUPDATE=1 SPIKE_ROUTES=0 SPIKE_BRAIN_DIR=${SPIKE_BRAIN_DIR:-$ROOT/brain} SPIKE_PORT=${SPIKE_PORT:-8094} \
  SPIKE_PASSWORD="$(cat $X/password)" bun server.ts
