#!/usr/bin/env bash
# Configure an SSH daemon as a durable Sprite Service, never as a shell daemon.
set -euo pipefail
export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"

# `internal` (Sprites 2): listen on every address as a TCP Sprite service, which only Sprites
# granted by the org label grant reach (`sshd--<sprite>.sprite.internal:2222`); `sprite proxy`
# does not exist there. Without it, loopback behind `sprite proxy` (Sprites 1).
[[ ( $# -eq 1 || ( $# -eq 2 && "$2" == internal ) ) && "$1" = /* ]] || {
  echo "usage: bash setup-sshd.sh /absolute/owned/config/directory [internal]" >&2
  exit 64
}
config_dir=$1
network=${2:-loopback}
mkdir -p "$config_dir"
chmod 700 "$config_dir"

host_key="$config_dir/ssh_host_ed25519_key"
authorized_keys="$config_dir/authorized_keys"
config="$config_dir/sshd_config"
[[ -f "$authorized_keys" ]] || : > "$authorized_keys"
chmod 600 "$authorized_keys"
if [[ ! -f "$host_key" ]]; then
  ssh-keygen -q -t ed25519 -N '' -f "$host_key"
fi
host_public_key="$host_key.pub"
if [[ ! -f "$host_public_key" ]]; then
  ssh-keygen -y -f "$host_key" > "$host_public_key"
fi
chmod 600 "$host_key"
chmod 644 "$host_public_key"
sudo chown sprite:sprite "$config_dir" "$host_key" "$host_public_key" "$authorized_keys"

# PerSourcePenalties is off: every `sprite proxy` connection arrives from one address and
# first opens an extra connection that never authenticates. OpenSSH (9.8+) penalises
# those, so a burst of new connections blocks all Sandbox ssh for 16 s, which shows up
# behind the proxy as a hang rather than an error. The listener is loopback-only and key-only,
# reached only through the authenticated proxy (ticket 53). MaxSessions/MaxStartups allow the
# Brain's multiplexed bursts, and ClientAlive* drops a sleeping Brain's connections. This is the
# same config as brain/src/lifecycle/provisioner.ts (SSHD_CONFIG), which also serves the Sprites 2
# internal-network listener.
listen_address=127.0.0.1
[[ "$network" == internal ]] && listen_address=0.0.0.0
cat > "$config" <<EOF
Port 2222
ListenAddress $listen_address
HostKey $host_key
AuthorizedKeysFile $authorized_keys
PidFile $config_dir/sshd.pid
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
AuthenticationMethods publickey
UsePAM yes
PermitEmptyPasswords no
UseDNS no
PerSourcePenalties no
MaxSessions 128
MaxStartups 64:30:256
ClientAliveInterval 30
ClientAliveCountMax 4
X11Forwarding no
PrintMotd no
Subsystem sftp internal-sftp
EOF
chmod 600 "$config"
sudo chown sprite:sprite "$config"

# Validate now, and recreate volatile /run state at every Service start too.
sudo install -d -m 755 /run/sshd
sudo /usr/sbin/sshd -t -f "$config"
startup="$config_dir/start-sshd.sh"
cat > "$startup" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
install -d -m 755 /run/sshd
exec /usr/sbin/sshd -D -e -f "$1"
EOF
chmod 700 "$startup"

if [[ "$network" == internal ]]; then
  # Sprites 2's `create` replaces an existing definition; the org grant names service `sshd`.
  sprite-env services create sshd \
    --cmd /usr/bin/sudo \
    --args "/bin/bash,$startup,$config" \
    --dir "$HOME" \
    --port 2222 --protocol tcp >/dev/null
  sprite-env services restart sshd >/dev/null
  exit 0
fi

# The installed runtime does not update a running Service's args on `create`.
# Recreate only this owned Service definition; keys and logs remain untouched.
# sprite exec stays connected even while the SSH Service is stopped.
services=$(sprite-env services list)
status=$(printf '%s' "$services" | python3 -c 'import json,sys; print(next((s["state"]["status"] for s in json.load(sys.stdin) if s["name"] == "sshd"), "missing"))')
if [[ "$status" == running ]]; then
  sprite-env services stop sshd
fi
if [[ "$status" != missing ]]; then
  sprite-env services delete sshd
fi
# Register for cold boots and crash restarts; never replace this with sshd &.
sprite-env services create sshd \
  --cmd /usr/bin/sudo \
  --args "/bin/bash,$startup,$config" \
  --dir "$HOME" \
  --duration 10s
