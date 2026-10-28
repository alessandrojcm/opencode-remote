#!/usr/bin/env bash
# Bootstrap the repeatable, non-secret base image for a dogfood Sprite.
set -euo pipefail

usage() {
  echo "usage: bash setup-host.sh brain|sandbox <node-version> <pnpm-version> <opencode-version>" >&2
  exit 64
}

[[ $# -eq 4 ]] || usage
ROLE=$1
NODE_VERSION=$2
PNPM_VERSION=$3
OPENCODE_VERSION=$4
case "$ROLE" in brain|sandbox) ;; *) usage ;; esac
[[ "$NODE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "node version must be X.Y.Z" >&2; exit 64; }
[[ "$PNPM_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "pnpm version must be X.Y.Z" >&2; exit 64; }
[[ "$OPENCODE_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "OpenCode version must be X.Y.Z" >&2; exit 64; }

export DEBIAN_FRONTEND=noninteractive
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  git openssh-server rsync curl xz-utils ripgrep build-essential python3

case "$(uname -m)" in
  x86_64) node_arch=x64; sprite_arch=amd64 ;;
  aarch64|arm64) node_arch=arm64; sprite_arch=arm64 ;;
  *) echo "unsupported Node architecture: $(uname -m)" >&2; exit 1 ;;
esac

local_dir="$HOME/.local"
node_name="node-v${NODE_VERSION}-linux-${node_arch}"
node_url="https://nodejs.org/dist/v${NODE_VERSION}/${node_name}.tar.xz"
checksums_url="https://nodejs.org/dist/v${NODE_VERSION}/SHASUMS256.txt"
node_dir="$local_dir/lib/$node_name"
mkdir -p "$local_dir/bin" "$local_dir/lib" "$HOME/.cache/remote-opencode-dogfood"
workdir=
sprite_workdir=
mise_workdir=
cleanup() {
  rm -rf "${workdir:-}" "${sprite_workdir:-}" "${mise_workdir:-}"
}
trap cleanup EXIT

# Node publishes the artifact and its SHA-256 manifest together. Do not extract
# anything unless the requested artifact has an exact manifest entry and matches it.
if [[ ! -x "$node_dir/bin/node" ]] || [[ "$("$node_dir/bin/node" --version)" != "v$NODE_VERSION" ]]; then
  workdir=$(mktemp -d "$HOME/.cache/remote-opencode-dogfood/node.XXXXXX")
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$workdir/SHASUMS256.txt" "$checksums_url"
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$workdir/$node_name.tar.xz" "$node_url"
  expected=$(awk -v file="$node_name.tar.xz" '$2 == file { print $1 }' "$workdir/SHASUMS256.txt")
  [[ "$expected" =~ ^[0-9a-f]{64}$ ]] || { echo "official Node checksum entry missing for $node_name" >&2; exit 1; }
  actual=$(sha256sum "$workdir/$node_name.tar.xz" | awk '{print $1}')
  [[ "$actual" == "$expected" ]] || { echo "Node checksum verification failed" >&2; exit 1; }
  stage="$local_dir/lib/.${node_name}.new"
  rm -rf "$stage"
  mkdir -p "$stage"
  tar -xJf "$workdir/$node_name.tar.xz" -C "$stage" --strip-components=1
  [[ "$("$stage/bin/node" --version)" == "v$NODE_VERSION" ]] || { echo "downloaded Node version is not $NODE_VERSION" >&2; exit 1; }
  rm -rf "$node_dir"
  mv "$stage" "$node_dir"
fi
ln -sfn "lib/$node_name" "$local_dir/node"
# The Sandbox transport deliberately exposes only ~/.local/bin and
# ~/.sprite/bin. Keep these entrypoints there so spawned non-interactive shells
# cannot fall back to Sprite's preinstalled Node 24.
for executable in node npm npx; do
  ln -sfn "$local_dir/node/bin/$executable" "$local_dir/bin/$executable"
done
export PATH="$local_dir/bin:$local_dir/node/bin:/.sprite/bin:$HOME/.sprite/bin:$PATH"

# npm is supplied by the checksum-verified Node distribution. Pin the actual
# pnpm package instead of accepting npm's current tag.
npm install --global --prefix "$local_dir" "pnpm@$PNPM_VERSION"
[[ "$(pnpm --version)" == "$PNPM_VERSION" ]] || { echo "pnpm pin verification failed" >&2; exit 1; }

# Keep interactive SSH/TUI shells on the same Node as the Sprite Service. This
# is the only managed .bashrc region; preserve every other user customization.
bashrc="$HOME/.bashrc"
marker_begin='# >>> remote-opencode-dogfood PATH >>>'
marker_end='# <<< remote-opencode-dogfood PATH <<<'
snippet=$(cat <<'EOF'
# >>> remote-opencode-dogfood PATH >>>
export PATH="$HOME/.local/bin:$HOME/.local/node/bin:/.sprite/bin:$HOME/.sprite/bin:$PATH"
# Sprite maps localhost to fdf::1 as well as IPv4. Chromium's loopback policy and
# Node's default IPv6 bind disagree there; preserve an explicit operator choice.
case " ${NODE_OPTIONS:-} " in
  *--dns-result-order=*) ;;
  *) export NODE_OPTIONS="${NODE_OPTIONS:+$NODE_OPTIONS }--dns-result-order=ipv4first" ;;
esac
# <<< remote-opencode-dogfood PATH <<<
EOF
)
touch "$bashrc"
if grep -Fqx "$marker_begin" "$bashrc"; then
  tmp=$(mktemp "${bashrc}.XXXXXX")
  awk -v begin="$marker_begin" -v end="$marker_end" -v replacement="$snippet" '
    $0 == begin { print replacement; replacing=1; next }
    replacing && $0 == end { replacing=0; next }
    !replacing { print }
  ' "$bashrc" > "$tmp"
  mv "$tmp" "$bashrc"
else
  printf '\n%s\n' "$snippet" >> "$bashrc"
fi

if [[ "$ROLE" == sandbox ]] && [[ "$(but --version 2>/dev/null || printf absent)" != "but 0.22.3" ]]; then
  but_arch=$(uname -m)
  case "$but_arch" in arm64) but_arch=aarch64 ;; esac
  but_workdir=$(mktemp -d "$HOME/.cache/remote-opencode-dogfood/but.XXXXXX")
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 \
    --output "$but_workdir/metadata.json" "https://app.gitbutler.com/installers/info/linux/$but_arch"
  installer_url=$(python3 -c 'import json,sys; u=json.load(open(sys.argv[1]))["url"]; assert u.startswith("https://releases.gitbutler.com/"); print(u)' "$but_workdir/metadata.json")
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$but_workdir/installer" "$installer_url"
  chmod 700 "$but_workdir/installer"
  # The official installer verifies the selected release's signature before installation.
  "$but_workdir/installer" 0.22.3
  [[ "$(but --version)" == "but 0.22.3" ]] || { echo "GitButler CLI pin verification failed" >&2; exit 1; }
  rm -rf "$but_workdir"
fi

if [[ "$ROLE" == brain ]]; then
  # The Brain is the sole owner of this control-plane location; the Sandbox
  # never receives it. Explicit ownership also makes service cold boots match
  # interactive setup runs.
  sudo install -d -o sprite -g sprite /srv/brain

  # OpenCode V2 publishes the CLI through @opencode/cli and its platform
  # packages. npm resolves the matching platform package for this host.
  npm install --global --prefix "$local_dir" "@opencode/cli@$OPENCODE_VERSION"
  opencode_version_output=$(opencode --version)
  [[ "$opencode_version_output" =~ (^|[^0-9])v?${OPENCODE_VERSION}([^0-9]|$) ]] || {
    echo "OpenCode CLI version verification failed: $opencode_version_output" >&2
    exit 1
  }

  sprite_version=v0.0.1-rc48
  sprite_name="sprite-linux-${sprite_arch}"
  sprite_url="https://sprites-binaries.t3.storage.dev/client/${sprite_version}/${sprite_name}.tar.gz"
  sprite_workdir=$(mktemp -d "$HOME/.cache/remote-opencode-dogfood/sprite.XXXXXX")
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$sprite_workdir/$sprite_name.tar.gz" "$sprite_url"
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$sprite_workdir/$sprite_name.tar.gz.sha256" "${sprite_url}.sha256"
  sprite_expected=$(awk '{print $1; exit}' "$sprite_workdir/$sprite_name.tar.gz.sha256")
  [[ "$sprite_expected" =~ ^[0-9a-fA-F]{64}$ ]] || { echo "Sprites CLI checksum is invalid" >&2; exit 1; }
  sprite_actual=$(sha256sum "$sprite_workdir/$sprite_name.tar.gz" | awk '{print $1}')
  [[ "${sprite_actual,,}" == "${sprite_expected,,}" ]] || { echo "Sprites CLI checksum verification failed" >&2; exit 1; }
  sprite_stage="$sprite_workdir/extract"
  mkdir -p "$sprite_stage"
  tar -xzf "$sprite_workdir/$sprite_name.tar.gz" -C "$sprite_stage"
  [[ -f "$sprite_stage/sprite" ]] || { echo "Sprites CLI archive has no sprite executable" >&2; exit 1; }
  install -m 755 "$sprite_stage/sprite" "$local_dir/bin/sprite"
  "$local_dir/bin/sprite" --help >/dev/null
fi

if [[ "$ROLE" == brain || "$ROLE" == sandbox ]]; then
  # Verify the installer script before executing it. mise's official signature
  # is made by the documented release key; its installer verifies release
  # artifact checksums itself.
  sudo apt-get install -y --no-install-recommends gnupg
  mise_workdir=$(mktemp -d "$HOME/.cache/remote-opencode-dogfood/mise.XXXXXX")
  gpg --batch --keyserver hkps://keys.openpgp.org --recv-keys 24853EC9F655CE80B48E6C3A8B81C9D17413A06D
  curl --fail --location --proto '=https' --tlsv1.2 --retry 3 --output "$mise_workdir/install.sh.sig" https://mise.jdx.dev/install.sh.sig
  gpg --batch --output "$mise_workdir/install.sh" --decrypt "$mise_workdir/install.sh.sig"
  MISE_INSTALL_PATH="$local_dir/bin/mise" MISE_INSTALL_SKIP_IF_EXISTS=1 sh "$mise_workdir/install.sh"
  if [[ "$ROLE" == sandbox ]]; then
    "$local_dir/bin/mise" install ast-grep@0.51.0 fnox
  else
    "$local_dir/bin/mise" install fnox
  fi
  "$local_dir/bin/mise" use --global fnox
  ln -sfn "$("$local_dir/bin/mise" which fnox)" "$local_dir/bin/fnox"
fi

state_dir="$HOME/.local/state/remote-opencode-dogfood"
mkdir -p "$state_dir"
printf '%s\n' "$OPENCODE_VERSION" > "$state_dir/requested-opencode-version"
