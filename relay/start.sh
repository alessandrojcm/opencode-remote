#!/bin/sh
# Joins the tailnet, serves HTTPS on the node's MagicDNS name through `tailscale serve`, and runs the
# relay on localhost behind it. Tailscale's state (node key, certificate) lives on the volume at
# /var/lib/tailscale, so the auth key (a Tailscale OAuth client secret) is used only the first time.
set -eu

: "${TS_AUTHKEY:?TS_AUTHKEY is required}"
hostname=${TS_HOSTNAME:-opencode}
tag=${TS_TAG:-tag:opencode-relay}
socket=/var/run/tailscale/tailscaled.sock
mkdir -p /var/lib/tailscale /var/run/tailscale

# Userspace networking: the relay only accepts tailnet connections through Serve and reaches the
# Brain over the Machine's own network, so no TUN device or routes are needed.
tailscaled --state=/var/lib/tailscale/tailscaled.state --socket="$socket" \
  --tun=userspace-networking &
tailscaled_pid=$!

until tailscale --socket="$socket" status --json >/dev/null 2>&1 || ! kill -0 "$tailscaled_pid"; do
  sleep 0.5
done

# An OAuth client secret works as an auth key for tagged nodes; it never expires. Say how the
# node joins: kept when offline, and approved.
auth_key=$TS_AUTHKEY
case "$auth_key" in
  tskey-client-*) auth_key="$auth_key?ephemeral=false&preauthorized=true" ;;
esac

# With stored state this is a no-op login; the key is only read when the node has none.
tailscale --socket="$socket" up --auth-key="$auth_key" --hostname="$hostname" \
  --advertise-tags="$tag"

# Localhost only: Serve's identity headers are trustworthy because nothing else reaches this port.
# The relay listens on 8080 (RELAY_PORT in src/main.ts).
tailscale --socket="$socket" serve --bg --https=443 http://127.0.0.1:8080

exec node /app/main.mjs
