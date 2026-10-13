#!/usr/bin/env bash
# Prepare the Brain for a mounted Sandbox (ticket 09).
# Run inside the Brain:
#   sprite exec -s opencode --file setup-brain.sh:/tmp/b.sh -- bash /tmp/b.sh <sandbox> [<project-path>]
# Expects the restricted Sprites token (prefix sbx-) at ~/.config/sprite-spike/token (mode 600).
# Prints the Brain's public key; append it to the Sandbox's ~/.ssh/authorized_keys.
set -euo pipefail
SANDBOX=${1:?sandbox name}
PROJECT=${2:-}

test -s ~/.config/sprite-spike/token || { echo "missing ~/.config/sprite-spike/token" >&2; exit 1; }

mkdir -p ~/.ssh && chmod 700 ~/.ssh
test -f ~/.ssh/id_ed25519 || ssh-keygen -q -t ed25519 -N '' -C brain -f ~/.ssh/id_ed25519

# ProxyCommand wrapper: the token goes through the environment, never argv.
mkdir -p ~/.local/bin
cat > ~/.local/bin/sandbox-proxy <<'SH'
#!/bin/sh
# usage: sandbox-proxy <sandbox>  (stdio to the Sandbox's sshd on 127.0.0.1:2222)
SPRITE_TOKEN=$(cat "$HOME/.config/sprite-spike/token") exec "$HOME/.local/bin/sprite" proxy -s "$1" -W 127.0.0.1:2222
SH
chmod 755 ~/.local/bin/sandbox-proxy

# One Host block per Sandbox, alias = Sprite name.
touch ~/.ssh/config && chmod 600 ~/.ssh/config
if ! grep -q "^Host $SANDBOX\$" ~/.ssh/config; then
  cat >> ~/.ssh/config <<CONF
Host $SANDBOX
  User sprite
  ProxyCommand $HOME/.local/bin/sandbox-proxy %n
  IdentityFile ~/.ssh/id_ed25519
  StrictHostKeyChecking accept-new
  UserKnownHostsFile ~/.ssh/known_hosts_sandboxes
  ServerAliveInterval 15
  ServerAliveCountMax 3
  ControlMaster auto
  ControlPath ~/.ssh/cm-%n
  ControlPersist 10m
CONF
fi

cat ~/.ssh/id_ed25519.pub

if [ -n "$PROJECT" ]; then
  mkdir -p "$PROJECT"
  mountpoint -q "$PROJECT" || sshfs "$SANDBOX:$PROJECT" "$PROJECT" \
    -o reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,idmap=user,ControlMaster=no
  mount | grep " $PROJECT "
fi
