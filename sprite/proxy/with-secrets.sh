#!/usr/bin/env bash
# Run a ticket 05 measurement with the secrets it needs, read from fnox at the repo root.
#   sprite/proxy/with-secrets.sh bun sprite/proxy/measure-sse.ts
set -euo pipefail
root=$(git -C "$(dirname "$0")" rev-parse --path-format=absolute --git-common-dir)/..
T=$(cd "$root" && mise exec -- fnox get SPRITE_SPIKE_TOKEN)
P=$(cd "$root" && mise exec -- fnox get OPENCODE_SPIKE05_PASSWORD)
K=$(cd "$root" && mise exec -- fnox get SPIKE05_KEY)
export T P K
exec "$@"
