# Dogfood Sprite bootstrap scripts

Operator-only bootstrap for **one persistent Brain and one Sandbox**, before the
Project lifecycle UI exists. This is not Alchemy state, a general Project lifecycle,
or the future release pipeline. It never destroys a Sprite, resets a checkout,
pushes Git branches, changes Connectors, or updates Cloudflare bindings.

## Run from this repository

```sh
mise exec -- pnpm run dogfood:plan
SPRITE_TOKEN="$(mise exec -- fnox --no-daemon --non-interactive get SPRITE_TOKEN)" \
  mise exec -- pnpm run dogfood:apply
```

`apply` first runs the full local `verify`. It then creates `brain-dogfood` and
`sbx-dogfood` in `alessandro-cuppari`, installs the pinned toolchains, transfers an
allowlisted emitted runtime to the Brain, and seeds the Sandbox from a Git bundle
of the **committed** local `HEAD`. Uncommitted changes and local credentials are
not included in that bundle; no GitHub push is needed for local commits to reach
the Sandbox. The runtime is built from the verified local working tree, not the
bundle. Record this distinction when testing uncommitted runtime changes.

Override `DOGFOOD_ORG`, `DOGFOOD_BRAIN`, `DOGFOOD_SANDBOX`, `DOGFOOD_REPOSITORY`,
or `DOGFOOD_REF` explicitly when needed. Names must retain `brain-`/`sbx-` prefixes;
the repository URL must be credential-free GitHub HTTPS. The Project path is fixed
at `/projects/remote-opencode`. No model/provider credentials are read from this
machine or copied by the bootstrap. The existing approved broad Sprite token can
be used, but its placement on the Brain is **not** proof of prefix isolation.

Local `.dogfood/state.json` records an ownership nonce. Existing Sprites must
contain that same marker or apply fails closed; prefix matches are not ownership.
Keep this ignored state for reruns. A failure immediately after resource creation
but before the marker write needs operator inspection; the tool will not silently
adopt the unmarked resource. Failures retain resources and existing work, never
auto-delete them. Child diagnostics are saved privately under `.dogfood/logs/`,
not printed; treat those files as sensitive before sharing.

Reruns preserve the existing Sandbox Git checkout and the Brain's password,
SSH keys, database and Config repos. They reinstall dependencies and restart
Services, so rerun only when no turn is active. Runtime files are installed into
content-addressed release directories; dependencies finish installing before the
active symlink changes. Old releases are retained, but this is **not** a guarantee
that database migrations can be rolled back. Concurrent applies are unsupported.

## Connect over SSH

Apply creates a private local operator SSH key under `.dogfood/`, uploads only its
public half to the Brain, and pins the Brain host key fetched through the
authenticated Sprite control channel. It does not modify your normal SSH config.

```sh
SPRITE_TOKEN="$(mise exec -- fnox --no-daemon --non-interactive get SPRITE_TOKEN)" \
  ssh -F .dogfood/ssh-config -t brain-dogfood /home/sprite/.local/bin/dogfood
```

Alternatively, open `sprite console -o alessandro-cuppari -s brain-dogfood` and run
`~/.local/bin/dogfood`. The launcher loads the Brain password from its private
file and explicitly connects the pinned TUI to our embedded server—never a stock
background server. The Brain has an empty logical cwd placeholder (and the normal
Project-plugin mirror), **not** a repository checkout. Project tools still run on
the Sandbox.

Model access can be configured through OpenCode's own provider login or the
explicit credential transfer below. Use the pinned CLI's `auth login --help`
with the explicit server and `OPENCODE_PASSWORD` loaded from the same private
file; keep credentials out of command arguments. Git pushes also need the selected
GitHub Connector configured; bootstrap deliberately leaves Connector grants and
Git credentials unchanged. A reachable TUI is not proof of a real model turn or
GitHub push.

Keep the TUI on the repository's pinned server version. Its `/update` suggestion
is not a coordinated Brain release; do not update the client independently while
testing compatibility with this runtime.

### Explicit provider auth transfer

V2 supports `opencode auth export` and `opencode auth import --server
http://127.0.0.1:4096` (stdin when no file is supplied). Use these against the
running Brain instead of copying legacy `auth.json` or an entire database. Auth
export contains secrets: capture it privately, select only authorized provider
entries, and stream them through authenticated Sprite exec to the Brain's import
command. Load the Brain password from its existing private file. Verify stored
values and active selections without printing them. Leave MCP credentials and
existing destination accounts untouched unless separately authorized.

On 2026-10-28, the User authorized this transfer to `brain-dogfood`. Five provider
credentials (GitHub Copilot, OpenCode Go, Tensorix, OpenAI and OpenCode) were
imported and their stored values/active selections verified. Existing credentials
were preserved; no MCP credential, export file, local database or Sandbox copy was
created. No provider request/model turn was made to validate or refresh tokens.
OAuth refresh-token rotation can invalidate another machine's copied login, so
this is a one-off opt-in operation, not automatic bootstrap synchronization.

## Acceptance and recovery

```sh
SPRITE_TOKEN="$(mise exec -- fnox --no-daemon --non-interactive get SPRITE_TOKEN)" \
  mise exec -- pnpm run dogfood:verify
```

This checks pinned-host-key Sandbox SSH, authenticated Brain readiness, a routed
Project file read and shell cwd, absence of a Project checkout on the Brain, and
absence of the Sprite credential in the Sandbox shell. Run the repo's full
`NODE_OPTIONS=--dns-result-order=ipv4first mise exec -- pnpm run verify` **on the Sandbox** as a separate Linux/toolchain
acceptance step; successful local macOS tests are not that evidence.

Sprites map `localhost` to `fdf::1` and IPv4. The managed shell snippet selects
Node's IPv4-first DNS order unless the operator already selected an order;
otherwise Chromium refuses the Vitest loopback URL. Non-interactive shells that
do not load `.bashrc` must set that option explicitly. This retains all browser
tests; it does not disable them.

### 2026-10-28 live evidence and remaining failures

The persistent pair passed authenticated API, routed file/shell, pinned-host-key
SSH and no-copy/token checks. The pinned 2.1.2 TUI rendered over real operator SSH
at `/projects/remote-opencode:dogfood`; no model prompt or GitHub push is claimed.
Removing the empty `/run/sshd` while each SSH Service was stopped and starting it
again recreated that directory and restored access. This exercises volatile-state
recovery, not a whole-VM cold boot.

A second full apply reused the same source/runtime identities. Private before/
after comparisons confirmed that the Brain password and SSH public keys were
unchanged, and an owned untracked Sandbox canary survived. The canary was then
removed; operator SSH and the routed verification command passed again.

The committed Sandbox source is `e17086a007bcf4c63e5bcc60d31e31902a8b2bde`
(the assembled local workspace HEAD). Full Linux verification is **not green**:

- Seven existing Secret tests fail because `FnoxAge.encrypt` asks fnox to reopen
  `/dev/stdin`, while the Linux Effect spawner supplies a socket-backed fd. fnox
  reports `No such device or address (os error 6)`. A shell-pipe control succeeds;
  simply removing `--from-file` would trim whitespace and violate the existing
  value-preservation contract. No production Secret code was changed here.
- The existing transport test `a failed copy of a directory the Sandbox still has
  fails with its stderr` also fails: the fake SSH shares the same source and
  destination path, and this Linux rsync completes rather than rejecting the
  chmod-000 fixture. This is not a failure of the real pinned-host-key transport
  check above. That pre-existing fixture remains unchanged.
- Initial Chromium startup failed because of Sprite's localhost resolution. With
  IPv4-first Node resolution, the focused PWA suite passed all **43 tests**.

These findings limit self-development verification and Linux Secret management;
the bootstrap does not hide them with skipped tests or claim full product
acceptance. Provider-use validation, GitHub Connector authorization, an actual
development turn/push, and whole-VM cold-wake proof remain separate.

If the application is broken, use `sprite console`/`sprite exec` rather than its
API. Inspect `sprite-env services get brain` and
`/.sprite/logs/services/brain.log`; the same command can restart the Service after
a correction. Releases are under `~/remote-opencode-releases/`; the active link is
`~/remote-opencode-runtime`. Repoint it only to a known-good retained release and
restart `brain`, after checking database compatibility. No automatic reset,
cleanup, backup or restore is promised. These persistent Sprites are intentionally
billable and remain until the User explicitly chooses to remove them.

## Remote script contracts

These scripts are copied to and run on a Sprite by the provisioning driver; they
do not create Sprites, authenticate a model, upload credentials, or install the
runtime release.

## Host setup

Run `bash setup-host.sh brain|sandbox <node-version> <pnpm-version> <opencode-version>`.
It installs a checksum-verified official Node archive under `~/.local`, a pinned
pnpm npm package, and only a marked `PATH` region in `~/.bashrc`. It symlinks
the pinned Node, npm and npx into `~/.local/bin` for the Sandbox transport.
Both hosts install `fnox` through a signature-verified official mise installer;
the Sandbox also installs repository-required `ast-grep@0.51.0`. Brain setup
installs and verifies `@opencode/cli` at the supplied version, and installs the
checksum-verified documented Sprites CLI at `~/.local/bin/sprite`.

Sandbox setup also installs GitButler CLI 0.22.3 through its official
signature-verifying installer, without changing this machine's GitButler state
or automatically initializing a remote workspace.

## SSH setup

After the parent uploads public keys to `<owned-dir>/authorized_keys`, run
`bash setup-sshd.sh <absolute-owned-dir>`. The script keeps its generated host
key (and `ssh_host_ed25519_key.pub`) in that directory and updates a key-only
root `sshd` Sprite Service bound only to `127.0.0.1:2222`. It sets
`PerSourcePenalties no`, because all `sprite proxy` connections share one source
address and each opens an extra unauthenticated connection. Without it, bursts
trigger a 16 s refusal of all ssh, which appears as a hang behind the proxy.
Existing Sandboxes pick this up on the next apply.

## Brain Service contract

Install `start-brain.sh` at `~/remote-opencode-bootstrap/start-brain.sh`.
The parent must register it with Sprite Service using `/bin/bash` as the command
and the script path as its only argument, rather than putting secrets in Service
environment metadata. The parent installs the runtime at
`~/remote-opencode-runtime`, including `brain/bin/brain-service`, `brain/dist`,
workspace manifests, and `node_modules`.

The only fixed configuration paths are:

- `~/.config/remote-opencode-dogfood/routes.json` (non-secret routes; its SSH
  options should use `-F /home/sprite/.config/remote-opencode-dogfood/ssh-config`
  when a private SSH configuration is required)
- `~/.config/remote-opencode-dogfood/brain-password`
- `~/.config/remote-opencode-dogfood/sandbox-token`
- `~/.config/remote-opencode-dogfood/sprites-org` (non-secret organisation for Project creation;
  the entrypoint exports it as `BRAIN_SPRITES_ORG`, with `BRAIN_SPRITE_CLI` set to `~/.local/bin/sprite`)
- `~/.config/remote-opencode-dogfood/ssh-key` and `ssh-config` (owned by the
  parent; the entrypoint neither reads nor copies them)

The entrypoint exports only paths for the two secret files, binds the Brain to
loopback on port 4096, uses `/srv/brain`, and puts state under the named XDG
roots. It loads no dotenv or JSON file and never logs secret contents.
