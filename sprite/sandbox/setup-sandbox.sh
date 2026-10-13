#!/usr/bin/env bash
# Prepare a Sandbox Sprite (ticket 09): a key-only sshd on 127.0.0.1:2222 as a
# Sprite Service, ripgrep, and /projects owned by the sprite user.
# Run inside the Sandbox:  sprite exec -s <sandbox> --file setup-sandbox.sh:/tmp/s.sh -- bash /tmp/s.sh
set -euo pipefail
sudo apt-get update -qq
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq openssh-server ripgrep >/dev/null
sudo mkdir -p /projects
sudo chown sprite:sprite /projects
sudo tee /etc/ssh/sshd_config.d/sandbox.conf >/dev/null <<'CONF'
Port 2222
ListenAddress 127.0.0.1
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
AllowUsers sprite
ClientAliveInterval 30
CONF
# /run is not kept across a cold boot, so the wrapper recreates sshd's
# privilege-separation directory every start.
sudo tee /usr/local/bin/sandbox-sshd >/dev/null <<'SH'
#!/bin/sh
sudo mkdir -p /run/sshd
exec sudo /usr/sbin/sshd -D -e
SH
sudo chmod 755 /usr/local/bin/sandbox-sshd
# sandbox-run: the remote end of the Brain's shell-hook plugin (sandbox-shell.ts).
# Arguments are base64 so nothing needs shell quoting: cwd, command, and env as
# NUL-separated K=V pairs. The command runs in its own process group under a
# login shell (for /.sprite/bin and ~/.local/bin on PATH). When the SSH channel
# closes (the Brain killed ssh on timeout or interrupt), stdin hits EOF and the
# watcher kills the group: TERM, then KILL after 3 s, as OpenCode does locally.
sudo tee /usr/local/bin/sandbox-run >/dev/null <<'SH'
#!/bin/bash
set -u
cwd=$(printf %s "$1" | base64 -d)
cmd=$(printf %s "$2" | base64 -d)
while IFS= read -r -d '' kv; do export "$kv"; done < <(printf %s "${3:-}" | base64 -d)
cd "$cwd" || exit 1
# Keep the SSH channel's stdin for the watcher: bash gives every & job
# /dev/null as stdin unless it is redirected explicitly.
exec 4<&0
# sprite exec puts /.sprite/bin (node, bun, the language tools) on PATH; ssh
# doesn't, and a login shell's /etc/profile resets PATH, so prepend inside it.
export SANDBOX_RUN_CMD="$cmd"
setsid bash -lc 'export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"; eval "$SANDBOX_RUN_CMD"' </dev/null 4<&- &
pid=$!
( read -r _ <&4; kill -TERM -- -$pid 2>/dev/null && { sleep 3; kill -KILL -- -$pid 2>/dev/null; } ) >/dev/null 2>&1 &
watcher=$!
exec 4<&-
wait $pid
rc=$?
kill $watcher 2>/dev/null
exit $rc
SH
sudo chmod 755 /usr/local/bin/sandbox-run
# Login shells over ssh (sandbox-run, the Brain's terminal) get the same PATH
# as sprite exec: /etc/profile resets PATH and drops /.sprite/bin.
echo 'case ":$PATH:" in *:/.sprite/bin:*) ;; *) PATH="/.sprite/bin:$PATH" ;; esac' | sudo tee /etc/profile.d/zz-sprite-path.sh >/dev/null
mkdir -p ~/.ssh && chmod 700 ~/.ssh && touch ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys
sprite-env services list | grep -q '"sshd"' || sprite-env services create sshd --cmd /usr/local/bin/sandbox-sshd --duration 3s
sprite-env services get sshd
