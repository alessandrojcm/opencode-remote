#!/usr/bin/env bash
# Sprite Service entrypoint for Litestream (credentials and BUCKET from ~/probe/aws.env).
set -euo pipefail
. /home/sprite/probe/aws.env
exec /usr/local/bin/litestream replicate -config /home/sprite/probe/litestream.yml
