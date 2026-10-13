#!/usr/bin/env bash
# Ticket 09 step 7: Reset a Project's Sandbox by building a replacement, then
# swapping the mount. Run on the Brain:
#   reset-sandbox.sh <old-sandbox> <new-sandbox> <project-path>
# Build: commit work in progress in every Working copy (main checkout and each
# worktree) to a WIP branch, carry it over as a git bundle (stand-in for a push
# through the GitHub Connector), create and set up the new Sandbox, clone the
# remote at the same path, restore each Working copy's state (uncommitted again),
# recreate worktrees at the same paths, and install dependencies.
# Swap: unmount the old Sandbox, mount the new one at the same path. The old
# Sandbox is left for the caller to destroy once the swap is verified.
set -euo pipefail
OLD=$1 NEW=$2 PROJECT=$3
HERE=$(cd "$(dirname "$0")" && pwd)
export SPRITE_TOKEN=$(cat ~/.config/sprite-spike/token)
t0=$(date +%s)
step() { echo "[$(( $(date +%s) - t0 ))s] $*"; }

step "WIP on $OLD"
ssh -o ControlMaster=no "$OLD" bash -s -- "$PROJECT" <<'SH'
set -euo pipefail
cd "$1"
stamp=$(date -u +%Y%m%d%H%M%S)
: > /tmp/wip.list
git worktree list --porcelain | awk '/^worktree /{print $2}' | while read -r wt; do
  cd "$wt"
  base=$(git rev-parse HEAD)
  branch=wip/$(basename "$wt")-$stamp
  git add -A
  if git diff --cached --quiet; then tree_changed=0; else tree_changed=1; fi
  git -c user.name=reset -c user.email=reset@sandbox commit -q --allow-empty -m "WIP $(basename "$wt")" 
  git branch -f "$branch" HEAD
  git reset -q --mixed "$base"
  echo "$wt $base $branch $tree_changed" >> /tmp/wip.list
done
cd "$1"
git bundle create -q /tmp/wip.bundle $(awk '{print $3}' /tmp/wip.list)
cat /tmp/wip.list
SH
ssh -o ControlMaster=no "$OLD" cat /tmp/wip.list > /tmp/wip.list
ssh -o ControlMaster=no "$OLD" cat /tmp/wip.bundle > /tmp/wip.bundle
origin=$(ssh -o ControlMaster=no "$OLD" git -C "$PROJECT" remote get-url origin)

step "create $NEW"
~/.local/bin/sprite create --skip-console "$NEW"   # restricted tokens cannot set labels >/dev/null
step "set up $NEW"
~/.local/bin/sprite exec -s "$NEW" --file "$HERE/../sandbox/setup-sandbox.sh:/home/sprite/setup-sandbox.sh" -- bash /home/sprite/setup-sandbox.sh >/dev/null
~/.local/bin/sprite exec -s "$NEW" -- bash -c "echo '$(cat ~/.ssh/id_ed25519.pub)' >> ~/.ssh/authorized_keys"
bash "$HERE/setup-brain.sh" "$NEW" >/dev/null

step "clone and restore on $NEW"
ssh -o ControlMaster=no "$NEW" "cat > /tmp/wip.bundle" < /tmp/wip.bundle
ssh -o ControlMaster=no "$NEW" "cat > /tmp/wip.list" < /tmp/wip.list
ssh -o ControlMaster=no "$NEW" bash -s -- "$PROJECT" "$origin" <<'SH'
set -euo pipefail
project=$1 origin=$2
export PATH=$HOME/.local/bin:/.sprite/bin:$PATH
mkdir -p "$(dirname "$project")"
git clone -q "$origin" "$project"
cd "$project"
echo .worktrees/ >> .git/info/exclude   # product base setup: worktrees live inside the Working copy
git fetch -q /tmp/wip.bundle 'refs/heads/*:refs/heads/*'
while read -r wt base branch changed; do
  if [ "$wt" != "$project" ]; then git -C "$project" worktree add -q --detach "$wt" "$base"; fi
  cd "$wt"
  git checkout -q --detach "$base" 2>/dev/null || true
  [ "$wt" = "$project" ] && git checkout -q -B main "$base"
  # Working tree and index as they were: tracked changes and new files, uncommitted.
  git read-tree -m -u "$branch"
  git reset -q --mixed "$base"
done < /tmp/wip.list
cd "$project"
command -v pnpm >/dev/null || npm i -g --prefix ~/.local pnpm@12.6.0 >/dev/null 2>&1
pnpm install --frozen-lockfile >/tmp/pnpm-install.log 2>&1
git worktree list
SH

step "swap mount $OLD -> $NEW"
sudo ln -sf /proc/self/mounts /etc/mtab
fusermount3 -u "$PROJECT" 2>/dev/null || true
ssh -O exit "$OLD" 2>/dev/null || true
pkill -f "sprite proxy -s $OLD " 2>/dev/null || true
sshfs "$NEW:$PROJECT" "$PROJECT" -o reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,idmap=user,ControlMaster=no
mount | grep " $PROJECT "
step "done"
