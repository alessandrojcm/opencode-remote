#!/bin/sh
# Run the tests our Tailscale patches add, natively, in the patched tree that revendor.sh
# downloads (run it first). They use a fake ACME server on loopback.
set -eu
cd "$(dirname "$0")/tailscale"
go test ./feature/acme/ -run 'TLSCertStorer' "$@"
