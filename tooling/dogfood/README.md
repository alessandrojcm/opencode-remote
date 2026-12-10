# Dogfood Sprite bootstrap scripts

Operator-only bootstrap for **one persistent Brain and one Sandbox**, before the
Project lifecycle UI exists. This is not Alchemy state, a general Project lifecycle,
or the future release pipeline. It never destroys a Sprite, resets a checkout,
pushes Git branches, changes Connectors, or updates Cloudflare bindings.

## Run from this repository

Since 2026-12-09 the production relay serves `brain-dogfood`/`sbx-dogfood` in the Sprites 2
org `alessandro-cuppari-sprites-2` (ticket 67), the default target. The `sprite` CLI acts with the
root `SPRITES2_TOKEN` from fnox:

```sh
mise exec -- pnpm run dogfood:plan
mise exec -- fnox --no-daemon exec -- pnpm run dogfood:apply   # or dogfood:deploy / dogfood:verify
```

`apply` first runs the full local `verify`. It then creates `brain-dogfood` and
`sbx-dogfood`, installs the pinned toolchains, transfers an allowlisted emitted runtime to the
Brain, and seeds the Sandbox from a Git bundle of the **committed** local `HEAD`. Uncommitted
changes and local credentials are not included in that bundle; no GitHub push is needed for local
commits to reach the Sandbox. The runtime is built from the verified local working tree, not the
bundle. Record this distinction when testing uncommitted runtime changes.

- **Labels and token.** Both Sprites are created with their `SandboxNetwork` labels. `apply` then
  runs `tooling/sprites-tokens.ts setup` (the org `sshd` grant, labels and `sbx-template`). When the
  Brain's token file is empty it also runs `rotate brain`, so the Brain holds its `sbx-` child. The
  root token never reaches a Sprite. Later rotations are monthly in CI
  ([infra README](../../infra/README.md#sprites-2-tokens)).
- **sshd.** The Sandbox's sshd listens on `0.0.0.0:2222` as a TCP Sprite service
  (`setup-sshd.sh <dir>`). The Brain reaches it at `sshd--sbx-dogfood.sprite.internal` with no
  ProxyCommand and `ControlPath /tmp/ro-%C`.
- **Brain service.** The Brain is the Sprite's default `http` service on port 4096: the Sprite URL
  routes only to `http`, which can't be deleted, and `services create http` replaces its
  definition.
- **Pushed files.** `sprite file push` writes files as root, so each push is chowned to `sprite`.
- **No operator SSH.** `sprite proxy` fails on Sprites 2 (`websocket: bad handshake`). Use
  `sprite console -o alessandro-cuppari-sprites-2 -s brain-dogfood`, then `dogfood`.
- **Pairing.** Run `mise exec -- fnox --no-daemon exec -- pnpm run pair`.

**Idle sleep** ([ticket 69](../../.scratch/remote-opencode/issues/69-idle-sleep.md)). An open
internal-network connection holds both the Brain and the Sandbox awake, so the Brain closes its fs
agent connection 30 s after its last file call; with the ControlMaster's 60 s `ControlPersist`,
both Sprites sleep about two minutes after the Brain last used the Sandbox, once no client is
connected and nothing is held. An open terminal or a running remote command holds both. A
sleeping Brain wakes through the relay, and the Sandbox on the Brain's next connection.

Override `DOGFOOD_ORG`, `DOGFOOD_BRAIN`, `DOGFOOD_SANDBOX`, `DOGFOOD_REPOSITORY`,
or `DOGFOOD_REF` explicitly when needed. Names must retain `brain-`/`sbx-` prefixes;
the repository URL must be credential-free GitHub HTTPS. The Project path is fixed
at `/projects/remote-opencode`. No model/provider credentials are read from this
machine or copied by the bootstrap.

Local `.dogfood/sprites-2/state.json` records an ownership nonce. Existing Sprites must
contain that same marker or apply fails closed; prefix matches are not ownership.
Keep this ignored state for reruns. A failure immediately after resource creation
but before the marker write needs operator inspection; the tool will not silently
adopt the unmarked resource. Failures retain resources and existing work, never
auto-delete them. Child diagnostics are saved privately under `.dogfood/logs/`,
not printed; treat those files as sensitive before sharing.

Reruns of `apply` preserve the existing Sandbox Git checkout and the Brain's
password, SSH keys, database and Config repos. They reinstall dependencies and
restart Services, so rerun only when no turn is active. Runtime files are installed
into content-addressed release directories; dependencies finish installing before
the active symlink changes. Old releases are retained, but this is **not** a
guarantee that database migrations can be rolled back. Concurrent applies or
deploys are unsupported.

## Update only the Brain runtime

For an existing owned pair, use this instead of repeating host/Sandbox setup:

```sh
mise exec -- fnox --no-daemon exec -- pnpm run dogfood:deploy
```

This runs full local verification and checks the fs-agent artifact against its
published version. It uploads the emitted runtime from the local working tree,
installs production dependencies, checks runtime imports, and restarts only the
Brain. Existing `.dogfood/sprites-2/state.json` (or `DOGFOOD_OWNER`) and the matching remote ownership marker
are required. It does not update the Sandbox checkout/toolchain, routes, SSH keys
or credentials. Do not deploy during an active turn.

Both `apply` and `deploy` check the fs-agent library and Sandbox module imports
before marking a release ready or changing the active symlink, even for cached
releases. The deployed workspace root supplies Effect as a production dependency
for the fs-agent library's optional peer; the standalone fs-agent CLI remains
dependency-free. A failed import leaves the previous active release untouched.

GitHub push.

### CI deploys

Since ticket 70, `.github/workflows/deploy-dogfood.yml` runs this deploy for the pair
after every successful `check.yml` push run on `main` (and on `workflow_dispatch`). It deploys the
exact verified commit, and only while that commit is still `main`'s head. Deploys serialize and
are never cancelled. The workflow skips until `sprites-admin` has variables `SPRITES_BRAIN` and
`DOGFOOD_ORG` and secret `DOGFOOD_OWNER` ([infra README](../../infra/README.md#sprites-2-tokens)).

The job builds without repeating `verify`, which `check.yml` already ran on that commit. Then it:

1. Runs the `fs-agent:check-published` gate with `FS_AGENT_PUBLISH_WAIT_MINUTES=30`, so a merge
   that bumps the pin waits for `fs-agent-release.yml` to publish it. Different published bytes
   still fail at once.
2. Records the local build's digest (`node tooling/dogfood.ts digest`, which reads no token).
3. Mints a 30-minute token for the Brain Sprite only (`sprites-tokens.ts mint deploy`), writes it
   to `SPRITES_DEPLOY_TOKEN_FILE` and only then exports that path to later steps.
4. Records the active release (`node tooling/dogfood.ts active`).
5. Runs `node tooling/dogfood.ts deploy`, which activates the release and runs `dogfood:verify`.
6. Checks `/healthz` through the private URL (`sprites-tokens.ts health`, with retries for a cold
   wake).
7. On failure, runs `node tooling/dogfood.ts rollback <digest> <active>`, verifies again and fails
   the run.
8. Always revokes the token at the end.

These commands also work locally with explicit inputs; no `sprite` login or `.dogfood/` state is
needed:

- `SPRITES_DEPLOY_TOKEN_FILE`: the `sprite` CLI uses this token instead of the root token.
- `DOGFOOD_OWNER`: the ownership nonce, used when there is no local state file. If both are
  present, they must agree.

`node tooling/dogfood.ts digest` prints the release digest of the local build.

Each activation records the release it replaced as `~/remote-opencode-runtime.previous`.
Reactivating the active release keeps that record.
`rollback [<digest> [<replaced>]]` checks the ownership marker, then reactivates that release
(import check first), swaps the two links and restarts the Brain, so a second rollback undoes the
first. With a digest it does nothing unless that release is the active one; with `<replaced>`, the
release active before the deploy, it also does nothing when the two are equal, because the deploy
then replaced nothing. It restores code only: the database
and `start-brain.sh` are not per release. The Worker and the Sandbox are never deployed from CI.

Keep the TUI on the repository's pinned server version. Its `/update` suggestion
is not a coordinated Brain release; do not update the client independently while
testing compatibility with this runtime.

### Personal OpenCode config (agents-config)

Since [ticket 72](../../.scratch/remote-opencode/issues/72-brain-personal-config.md), the Brain's
OpenCode uses the User's public [agents-config](https://github.com/alessandrojcm/agents-config)
(override with `DOGFOOD_AGENTS_REPOSITORY`, a credential-free GitHub HTTPS URL). `deploy` and
`apply` sync it **before** activating the release; a sync failure prints a warning (a `::warning::`
annotation in CI) and never fails or rolls back the deploy. To resync without a deploy:

```sh
mise exec -- fnox --no-daemon exec -- pnpm run dogfood:agents-sync
```

It takes the same inputs as `deploy` (`.dogfood/sprites-2/state.json` or `DOGFOOD_OWNER`, and
`SPRITES_DEPLOY_TOKEN_FILE` in CI) and fails loudly.

`~/.agents` and the Brain's config directory are also the Brain's Config repos. The sync holds the
Brain's out-of-band sync lock (`/srv/brain/config-state/sync.lock`, a directory) throughout, so a
Brain restarting meanwhile waits before its startup sync touches Git. It refuses while that lock
exists; a lock left by a killed sync also blocks Brain startup, so remove it once no sync runs
([Config repos](../../brain/README.md#config-repos)). Its links make the config directory nonempty,
so attaching a separate OpenCode Config repo there is refused, by design.

To undo a bad agents-config push, revert it in agents-config and resync (`dogfood:agents-sync`, or
the next deploy). There is no Config recovery checkpoint: "Roll back config" was dropped on
2026-12-10 ([spec §5](../../.scratch/remote-opencode/spec.md)). On the Brain, the sync:

1. Clones `~/.agents` the first time, or fetches and fast-forwards it to the default branch,
   first restoring `agents.lock` (dotagents rewrites it on every install for skills without a
   pinned ref; any other local change still blocks a conflicting fast-forward). It
   refuses a `~/.agents` that isn't a checkout of that repository, and a nonempty real
   `~/.config/opencode` (an empty one is replaced in the next step).
2. Once the checkout exists, links `~/.config/opencode` to `~/.agents/opencode`, as the repo's
   `bootstrap.sh` does: dotagents writes the agents there, and the personal config reads
   `{env:HOME}/.config/opencode/...`.
3. Runs the headless part of `bootstrap.sh` in `~/.agents`: `mise install` (tools scoped to that
   directory, not linked into the global mise config), `dotagents install`, and
   `bun install --frozen-lockfile` in `opencode/`. `bootstrap.sh` itself is not run (it links
   `latest` tools into every shell's mise config).
4. Only after all of that succeeds: links each entry of `~/.agents/opencode` into the Brain's
   config directory (`~/.config/remote-opencode-dogfood/opencode`, `$XDG_CONFIG_HOME/opencode`),
   never over a real file or directory the Brain owns there (`blueprints/`), drops links to
   removed entries, writes the Brain's `opencode.json`, and records the commit in
   `~/.config/remote-opencode-dogfood/agents-config-revision`.

A failed step resets the checkout to the previous commit (`git reset --keep`, so local edits stay)
and reruns `dotagents install`, or removes a clone this run made together with the
`~/.config/opencode` link it made, so the Brain keeps the previous synced config and no link
dangles. Skills come from `~/.agents/skills` through OpenCode's `~/.agents` compatibility
root, so they appear as soon as the checkout exists.

The Brain's `opencode.json` is the Brain's machine-only config. It denies the Mac-only `browse`
MCP server through `experimental.policies`. A policy is used because `opencode.jsonc` outranks
`opencode.json` in one directory and MCP servers are replaced, not merged, per document, so a
`disabled` entry would lose; the lowest-priority authored policy wins, so it holds over the
personal and any Project config. Guarded Brain plugins can't be removed by config either way.

The personal plugins (`astgrep`, `git-guardian`, `session-retro`) load on the Brain: agents-config
keeps them runtime-neutral (`node:` APIs, explicit `.ts` relative imports), because the Mac's
OpenCode runs them under Bun and the Brain under Node. `astgrep` and the `git-guardian` repository
probe run their commands through `@remote-opencode/sandbox`, so a Project's run on its Sandbox;
`session-retro` keeps its database in the Brain's data directory. The plugin loader therefore warns
that they import `node:` file or process APIs; for these plugins that is expected. ast-grep
0.51.0 is linked into `~/.local/bin` on both hosts by `setup-host.sh`, the one directory on the
Sandbox transport's and the Brain Service's PATH (neither activates mise).

The Brain also pulls `~/.agents` at every boot as its skills Config repo (`brain.config`), so a
restart can move the checkout past the recorded commit without rerunning `dotagents install`; the
next sync catches up.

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
mise exec -- fnox --no-daemon exec -- pnpm run dogfood:verify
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

### 2026-10-28 live evidence and remaining failures (Sprites 1 pair, since destroyed)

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
API. Inspect `sprite-env services get http` and
`/.sprite/logs/services/http.log`; the same command can restart the Service after
a correction. Releases are under `~/remote-opencode-releases/`; the active link is
`~/remote-opencode-runtime`, and the release it replaced is `~/remote-opencode-runtime.previous`.
`node tooling/dogfood.ts rollback` switches to it and restarts the Brain; otherwise repoint the
link only to a known-good retained release and restart `http`, after checking database
compatibility. No automatic reset,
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
Both hosts install `fnox` and `ast-grep@0.51.0` (repository-required, and used by the personal
`astgrep` plugin) through a signature-verified official mise installer, and link `ast-grep` into
`~/.local/bin`. Brain setup
installs and verifies `@opencode/cli` at the supplied version. The Brain no longer
gets the `sprite` CLI: nothing on it calls the CLI (it uses the API).

New hosts are created by `node tooling/sprites-tokens.ts create <name> <label>`,
from the pinned [base image](../../images/base/README.md) (the stock Sprites
image while no image is pinned), because the `sprite` CLI can't choose an image.
Setup stays correct on either image: it skips nothing, and its installs are
idempotent. Moving the existing pair to the image is a Brain move; see
[infra](../../infra/README.md#base-image).

Sandbox setup also installs GitButler CLI 0.22.3 through its official
signature-verifying installer, without changing this machine's GitButler state
or automatically initializing a remote workspace.

## SSH setup

After the parent uploads public keys to `<owned-dir>/authorized_keys`, run
`bash setup-sshd.sh <absolute-owned-dir>`. The script keeps its generated host
key (and `ssh_host_ed25519_key.pub`) in that directory and replaces a key-only
root `sshd` TCP Sprite service on `0.0.0.0:2222`, which only Sprites the org grant
admits reach. It sets `PerSourcePenalties no`, because all internal-network
connections share one source address. Without it, bursts trigger a 16 s refusal
of all ssh, which appears as a hang. Existing Sandboxes pick this up on the next apply.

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
- `~/.config/remote-opencode-dogfood/ssh-key` and `ssh-config` (owned by the
  parent; the entrypoint neither reads nor copies them)

The entrypoint exports only paths for the two secret files, binds the Brain to
loopback on port 4096, uses `/srv/brain`, and puts state under the named XDG
roots. It loads no dotenv or JSON file and never logs secret contents.
