#!/bin/sh
# Build the Go engine to src/tailnet.wasm from the vendored sources (go/vendor), offline, and
# refresh wasm_exec.js from the Go toolchain that built it (they must match).
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root/go"
GOFLAGS=-mod=vendor GOOS=js GOARCH=wasm go build -tags "$(cat tags.txt)" -trimpath -ldflags "-s -w" -o "$root/src/tailnet.wasm" .
cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" "$root/src/wasm_exec.js"
