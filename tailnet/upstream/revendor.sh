#!/bin/sh
# Re-vendor after changing TAILSCALE_COMMIT, a patch, or a Go dependency. Downloads Tailscale at
# TAILSCALE_COMMIT into upstream/tailscale (gitignored), applies patches/*.patch, and regenerates
# go/vendor, which is what the build uses. Commit go/vendor, go.mod and go.sum afterwards.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
pin=$(cat "$here/TAILSCALE_COMMIT")
tree="$here/tailscale"
rm -rf "$tree"
mkdir -p "$tree"
curl -sfL "https://codeload.github.com/tailscale/tailscale/tar.gz/$pin" | tar xz -C "$tree" --strip-components=1
for p in "$here"/patches/*.patch; do
  patch -s -p1 -d "$tree" <"$p"
done
cd "$here/../go"
GOFLAGS=-mod=mod GOOS=js GOARCH=wasm go mod tidy
GOFLAGS=-mod=mod GOOS=js GOARCH=wasm go mod vendor
echo "go/vendor regenerated from Tailscale $pin"
