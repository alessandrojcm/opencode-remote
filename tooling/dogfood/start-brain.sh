#!/usr/bin/env bash
# Sprite Service entrypoint. It intentionally receives secret *file paths* only.
set -euo pipefail

home=${HOME:?HOME is required}
runtime="$home/remote-opencode-runtime"
config="$home/.config/remote-opencode-dogfood"

export PATH="$home/.local/bin:$home/.local/node/bin:/.sprite/bin:$home/.sprite/bin:/usr/local/bin:/usr/bin:/bin"
export BRAIN_DIRECTORY=/srv/brain
export BRAIN_HOSTNAME=127.0.0.1
export PORT=4096
export BRAIN_ROUTES="$config/routes.json"
export BRAIN_PASSWORD_FILE="$config/brain-password"
export BRAIN_SANDBOX_TOKEN_FILE="$config/sandbox-token"
export XDG_DATA_HOME="$home/.local/share/remote-opencode-dogfood"
export XDG_STATE_HOME="$home/.local/state/remote-opencode-dogfood"
export XDG_CONFIG_HOME="$config"
export XDG_CACHE_HOME="$home/.cache/remote-opencode-dogfood"
# Project creation (brain.lifecycle): the non-secret organisation the bootstrap records, and the
# Sprites CLI the generated Sandbox ssh ProxyCommand runs. Without the file, creation reports
# itself unavailable instead of guessing.
export BRAIN_SPRITE_CLI="$home/.local/bin/sprite"
if [[ -r "$config/sprites-org" ]]; then
  BRAIN_SPRITES_ORG=$(<"$config/sprites-org")
  export BRAIN_SPRITES_ORG
fi
# Sprites 2 (the non-secret file the bootstrap records): Sandboxes over the internal network, the
# token file holds the Brain's `sbx-` child, and holds use the keep-awake lease (no Tasks API).
if [[ -r "$config/sandbox-transport" && "$(<"$config/sandbox-transport")" == sprites-internal ]]; then
  export BRAIN_SANDBOX_TRANSPORT=sprites-internal
  export BRAIN_SPRITE_HOLDS=keep-awake
fi

for required in "$runtime/brain/bin/brain-service" "$BRAIN_ROUTES" "$BRAIN_PASSWORD_FILE" "$BRAIN_SANDBOX_TOKEN_FILE"; do
  [[ -r "$required" ]] || { echo "Brain bootstrap prerequisite is missing: $required" >&2; exit 1; }
done
mkdir -p "$BRAIN_DIRECTORY" "$XDG_DATA_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME"
exec "$runtime/brain/bin/brain-service"
