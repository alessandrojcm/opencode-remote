#!/bin/sh
# Run the Go engine's unit tests. The engine only builds for js/wasm, so the
# test binary runs under Node through the Go toolchain's wasm runner.
set -eu
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root/go"
# Go's wasm runner refuses to start when its arguments and environment exceed
# about 8 KB, and nested package-manager scripts add hundreds of npm_* variables.
# Run with only what Go and Node need.
exec env -i HOME="$HOME" PATH="$PATH" TMPDIR="${TMPDIR:-/tmp}" \
  GOOS=js GOARCH=wasm go test -tags "$(cat tags.txt)" \
  -exec "$(go env GOROOT)/lib/wasm/go_js_wasm_exec" "$@" .
