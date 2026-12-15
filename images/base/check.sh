#!/usr/bin/env bash
# Checks a host made from the base image: the user, sudo, sshd and every pinned tool's version.
# The Dockerfile runs it as its last build step, and the live check runs it on a new Sprite.
# Prints one line per check and exits nonzero on the first mismatch.
set -euo pipefail

export PATH="$HOME/.local/bin:/usr/local/share/mise/shims:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

fail() {
  echo "base image check failed: $*" >&2
  exit 1
}

[[ "$(id -un)" == sprite ]] || fail "running as $(id -un), not sprite"
[[ "$HOME" == /home/sprite ]] || fail "HOME is $HOME"
sudo -n true || fail "sudo needs a password"
[[ -x /usr/sbin/sshd ]] || fail "sshd is missing"
# A host key baked into the image would be shared by every Sprite made from it.
! compgen -G '/etc/ssh/ssh_host_*' >/dev/null || fail "the image carries sshd host keys"
# Sprites exec sets its own LANG, so check the locale exists and is the system default.
locale -a | grep -qx 'en_US.utf8' || fail "en_US.UTF-8 is not generated"
grep -qx 'LANG=en_US.UTF-8' /etc/default/locale || fail "the default locale is not en_US.UTF-8"
sshd_version=$(/usr/sbin/sshd -V 2>&1 || true)
[[ "$sshd_version" =~ OpenSSH_(9\.(8|9)|[1-9][0-9]\.) ]] || fail "OpenSSH 9.8+ is needed for PerSourcePenalties: $sshd_version"

# version <label> <expected> <command...>: the command's output must contain the expected
# version as a whole word.
version() {
  local label=$1 expected=$2 output
  shift 2
  output=$("$@" 2>&1) || fail "$label did not run: $output"
  [[ "$output" =~ (^|[^0-9.])v?${expected//./\\.}([^0-9.]|$) ]] || fail "$label is not $expected: $output"
  echo "$label $expected"
}

version mise 2026.10.13 mise --version
version node 26.12.0 node --version
version pnpm 12.14.0 pnpm --version
version fnox 1.40.0 fnox --version
version ast-grep 0.51.0 ast-grep --version
version uv 0.13.13 uv --version
version bun 1.4.5 bun --version
version gh 2.106.1 gh --version
version dotagents 3.5.0 dotagents --version
version but 0.22.3 but --version

for tool in git git-lfs rsync rg fd jq sqlite3 python3 make gcc unzip xz curl gpg dbus-daemon gnome-keyring-daemon; do
  command -v "$tool" >/dev/null || fail "$tool is missing"
done
echo "apt tools present"
