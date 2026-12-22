# Brain deployment

The production deployment is one Alchemy stack, [`alchemy.run.ts`](../../alchemy.run.ts)
([ticket 73](../../.scratch/remote-opencode/issues/73-alchemy-owned-deployment.md)). It owns:

- the Brain Sprite `brain-main` in the personal Fly org, slug `alessandro-cuppari` (shown as `personal`; Sprites 2 on), labelled and
  created from the pinned [base image](../../images/base/README.md);
- the org `sshd` grant, the Brain's label and the Sandbox template `sbx-template`;
- the Brain's `sbx-` child token and the relay's proxy-only token;
- the OpenCode password (`Alchemy.Random`);
- host setup, the agents-config sync and the runtime release on the Brain;
- the relay's Fly App, secrets and Machine ([relay](../../relay/README.md),
  [ADR 0007](../../docs/adr/0007-tailnet-relay-on-a-fly-machine.md)), whose `BRAIN_ORIGIN`,
  `BRAIN_RELAY_TOKEN` and `BRAIN_PASSWORD` come straight from the resources above.

The stack creates no Sandbox: Project Sandboxes are the Brain's own, created from the template.
Alchemy state replaces any ownership marker or local state file. The code lives in
[`infra/brain.ts`](../../infra/brain.ts) (resources and actions) and this directory (the host
operations and scripts the actions run over `fly sprites`, flyctl 0.5.34 or later; the `sprite`
CLI cannot reach a Sprites 2 organization).

## Deploying

CI deploys on every push to `main`, on the first of each month and on `workflow_dispatch`
(`.github/workflows/deploy-brain.yml`, the **Deploy** workflow), in one job. It applies every plan
unattended, Worker changes included. `main` is not re-verified after a merge: branch protection
requires the pull request's `verify` check (`check.yml`) on a branch that is up to date with
`main`, so the merged tree is the verified one. The run:

1. Skips unless the commit is still `main`'s head. A commit merged from a pull request whose head
   has a successful `verify` check run is only built; any other commit (a direct push, a bypassed
   or failed check) runs the full `pnpm run verify`.
2. Names the relay image by its inputs (`relay/dist/main.mjs`, the Dockerfile and `start.sh`) as
   `remote-opencode-relay:src-<hash>`. It reuses that image when GHCR already has it, so an
   unchanged relay leaves the Machine alone; otherwise it builds and pushes it. The Fly Machine
   pulls it anonymously, so the package must be public (Packages → `remote-opencode-relay` →
   Change visibility, once after the first push).
3. Runs the `fs-agent:check-published` gate with `FS_AGENT_PUBLISH_WAIT_MINUTES=30`, so a merge
   that bumps the pin waits for `fs-agent-release.yml` to publish it.
4. Runs `alchemy deploy --stage production --yes`, the only step that sees a secret.

The `sprites-admin` environment (deployment branch `main`) holds:

| Name                            | Kind     | What                                                                                     |
| ------------------------------- | -------- | ---------------------------------------------------------------------------------------- |
| `SPRITES2_ROOT_TOKEN`           | secret   | The Sprites 2 root token: creates the Brain Sprite and mints its tokens                  |
| `CLOUDFLARE_API_TOKEN`          | secret   | Alchemy's Cloudflare credentials; it also finds the state store with it                  |
| `FLY_API_TOKEN`                 | secret   | A Fly.io org token for the Sprites organization: the relay's App, secrets, Machine       |
| `TAILSCALE_OAUTH_CLIENT_SECRET` | secret   | A Tailscale OAuth client secret (`auth_keys`, `tag:opencode-relay`) the relay joins with |
| `TAILNET_OWNER`                 | secret   | The Tailscale login the relay admits; a secret only so public workflow logs mask it      |
| `CLOUDFLARE_ACCOUNT_ID`         | variable |                                                                                          |

The `ACCESS_*` and `CLOUDFLARE_ZONE_ID` entries from the Cloudflare One design are no longer read
and can be deleted once the switch has deployed.

The workflow skips until `SPRITES2_ROOT_TOKEN`, `CLOUDFLARE_API_TOKEN`, `FLY_API_TOKEN`,
`TAILSCALE_OAUTH_CLIENT_SECRET` and `CLOUDFLARE_ACCOUNT_ID` are set. `TAILSCALE_AUTHKEY` is no
longer read; its key had expired.

**The Cloudflare deploy token.** `CLOUDFLARE_API_TOKEN` is an account-owned token
(`remote-opencode-deploy`) with these permissions:

| Permission                                                  | Scope                    | Why                                                                                         |
| ----------------------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------- |
| Workers Scripts: Edit                                       | Account                  | Deleting the old relay Worker (first Fly deploy only), and the state store's preview Worker |
| Access: Apps and Policies: Edit                             | Account                  | Deleting the Cloudflare One design's apps and policies (first tailnet deploy only)          |
| Access: Organizations, Identity Providers, and Groups: Edit | Account                  | The Cloudflare One design's Organization resource (first tailnet deploy only)               |
| Access: Organizations: Edit                                 | Account                  | Granted alongside the combined permission above; whether either alone suffices is untested  |
| Secrets Store: Read and **Edit**                            | Account                  | Finding the state store's token; Edit is needed to bind it into the preview Worker          |
| Account Settings: Read                                      | Account                  | Account lookups                                                                             |
| Zone: Read                                                  | Zone `alessandrojcm.dev` | Detaching the old custom domain (first tailnet deploy only)                                 |
| Workers Routes: Edit                                        | Zone `alessandrojcm.dev` | The pairing redirect Worker's custom domain, `opencode.alessandrojcm.dev`                   |

In CI Alchemy has no cached state-store credentials, so it reads the store's auth token through
a short-lived preview Worker bound to the Secrets Store secret. With Secrets Store Read only, that
fails as `Edge-preview secret read failed: Failed to create edge preview session` (found on
2026-12-12: Read alone fails, adding Edit fixes it). A local deploy uses the profile's cached
credentials and never takes this path, so it can't reveal a missing permission.

Minting or changing this token needs a credential with the account-level **API Tokens: Edit**
permission; the User edits it in the dashboard.

To deploy from a Mac (for example while CI is down), with the Alchemy Cloudflare profile and the
stack inputs in `.env` or the environment. Like CI, it runs the fs-agent publication gate first:

```sh
mise exec -- fnox --no-daemon --non-interactive exec -- pnpm run infra:deploy
```

`infra:plan` shows the plan without applying it. Every Alchemy command on this stack, `alchemy
state` included, needs the root token, because the providers are built with it.

### What a deploy changes

Each part reruns only when its inputs change:

| Part                                          | Reruns when                                                               |
| --------------------------------------------- | ------------------------------------------------------------------------- |
| Brain Sprite                                  | it is missing (then everything below reruns)                              |
| Tokens                                        | within 45 days of expiry (90-day TTL), or the Brain changes               |
| Grant, label, template (`setup`)              | the Brain is recreated                                                    |
| Host setup (`setup-host.sh`, password, token) | a host script, a pinned version, the password or the Brain token changes  |
| agents-config sync                            | its default branch moves, its head can't be read, or the last sync failed |
| Runtime release                               | the emitted runtime's digest or the relay token changes                   |
| Sandbox template checkpoint                   | a release or the Brain changes, or the last preparation failed            |

After the release, the deploy asks the Brain to prepare the Sandbox template
(`brain.lifecycle.prepareTemplate`): the Brain builds the checkpoint its forks name unless it
exists, so the first Project after an fs agent or template change forks at once instead of
waiting for the build (about 40 s). The template then sleeps; forks need only its checkpoint.
A failed preparation is a warning: the first Project creation still builds the checkpoint
itself, and the next deploy retries.

A replaced token is revoked once nothing uses it. The monthly run keeps both tokens inside their
renewal window even without pushes.

**Recreating the Brain.** Delete `brain-main` (`fly sprites destroy`) and rerun the Deploy workflow. The
stack creates a fresh Brain, mints new tokens and redeploys the Worker with its new URL. The Brain
starts empty: Sessions, Projects and provider logins are not carried over (provider auth can be
moved by hand, see below). A same-named Sprite the stack did not create is refused rather than
adopted.

### The release

The release action uploads an allowlisted emitted runtime (never source, local dependencies or
credentials), installs production dependencies, checks the fs-agent library and Sandbox module
imports, switches the active link and restarts the Brain's `http` Service. It then checks the
authenticated API on loopback and `/healthz` through the private URL with the relay's token.

Each activation records the release it replaced as `~/remote-opencode-runtime.previous`. When
activation itself fails (the active link may already have switched) or a check fails after it, the
action reactivates the release it replaced and fails the deploy; a release that never became active
is left alone. It restores code only: the database and `start-brain.sh` are not per release.

Keep the TUI on the repository's pinned server version. Its `/update` suggestion is not a
coordinated Brain release; use the Brain's `/update-opencode` instead.

### Updating pinned tools

The Brain's `/update-opencode` and `/update-claude` commands ([tool updates](../../brain/README.md#brain-plugins-holds-and-crash-cleanup))
dispatch `.github/workflows/update-pins.yml`, which can also be run by hand (target
`opencode` or `claude-code`, version `X.Y.Z` or a dist-tag). It runs `tooling/bump-pins.ts`,
updates the lockfile and pushes the commit to an `update-pins/<target>-<version>` branch, then
dispatches `check.yml` there and waits for it. Checks from a `workflow_dispatch` run never satisfy
a required status check, so only when that run passes on the commit does the workflow post a
`verify` commit status on it (with `GITHUB_TOKEN`, as GitHub recommends) and fast-forward `main`,
which branch protection admits for a commit with a passing `verify` that is up to date with `main`
(GitHub Actions cannot be a bypass actor on a personal repository). Any failure, including `main`
moving meanwhile, leaves `main` untouched;
the branch is deleted either way. Because a `GITHUB_TOKEN` push starts no workflow, an OpenCode
bump then dispatches the Deploy workflow, which verifies again (the commit has no pull request)
before deploying. A Claude Code bump does not deploy: `/update-claude` already installed it, and
the next deploy's host setup installs the same pin.

### Operator commands

`tooling/deploy.ts` runs with the root token through fnox:

```sh
mise exec -- fnox --no-daemon exec -- node tooling/deploy.ts verify      # authenticated API
mise exec -- fnox --no-daemon exec -- node tooling/deploy.ts active      # active release digest
mise exec -- fnox --no-daemon exec -- node tooling/deploy.ts rollback    # swap to .previous
node tooling/deploy.ts digest                                            # local build's digest
```

Connect with `fly sprites console -o alessandro-cuppari -s brain-main`, then run
`opencode-tui [<Project directory>]`. There is no operator SSH. Pair the OpenCode app by opening `https://opencode.alessandrojcm.dev`
on a tailnet device ([relay pairing](../../relay/README.md#pairing)), or with `mise exec -- fnox
--no-daemon exec -- pnpm run pair`.

**Idle sleep** ([ticket 69](../../.scratch/remote-opencode/issues/69-idle-sleep.md)). An open
internal-network connection holds both the Brain and a Sandbox awake, so the Brain closes its fs
agent connection 30 s after its last file call; with the ControlMaster's 60 s `ControlPersist`,
both Sprites sleep about two minutes after the Brain last used the Sandbox, once no client is
connected and nothing is held. A sleeping Brain wakes through the relay.

## Personal OpenCode config (agents-config)

The Brain's OpenCode loads the User's public
[agents-config](https://github.com/alessandrojcm/agents-config)
([ticket 72](../../.scratch/remote-opencode/issues/72-brain-personal-config.md)). The deploy syncs it
before activating the release whenever its default branch moves. If the sync fails, the deploy logs
a warning, keeps the previous config and carries on; the next deploy tries again. If GitHub can't
be reached to read the head commit, it syncs anyway.

On the Brain, the sync:

1. Clones `~/.agents`, or fetches and fast-forwards it to the default branch. It refuses a
   `~/.agents` checked out from another repository and a nonempty real `~/.config/opencode`.
2. Links `~/.config/opencode` to `~/.agents/opencode`, as `bootstrap.sh` does.
3. Runs `mise install`, `dotagents install` and `bun install --frozen-lockfile` in the checkout.
   If one fails, it restores the previous commit (or removes a fresh clone) and stops.
4. Links each entry of `~/.agents/opencode` into the Brain's config directory
   (`~/.config/remote-opencode/opencode`), skipping what the Brain owns there
   (`opencode.json`, `blueprints/`). It also writes the Brain's `opencode.json`, which denies the
   Mac-only `browse` MCP server, and records the commit in
   `~/.config/remote-opencode/agents-config-revision`.

To undo a bad agents-config push, revert it upstream and rerun the Deploy workflow.

The sync holds `/srv/brain/config-state/sync.lock` (a directory), and the Brain waits for it
before its startup pull of `~/.agents`. A killed sync leaves the lock behind and blocks Brain
startup: remove it once no sync is running ([Config repos](../../brain/README.md#config-repos)).
Because of the links, the config directory is never empty, so attaching a separate OpenCode Config
repo there is refused.

The Brain still pulls `~/.agents` at every boot, so a restart can move the checkout past the
recorded commit without running `dotagents install`. The next sync catches up.

The personal plugins (`astgrep`, `git-guardian`, `session-retro`) run under the Brain's Node and
run their Project commands on the Sandbox through `@remote-opencode/sandbox`. The plugin loader's
warning about their `node:` file and process imports is expected. `setup-host.sh` links ast-grep
0.51.0 into `~/.local/bin`, which is on the Brain Service's PATH.

## Explicit provider auth transfer

V2 supports `opencode auth export` and `opencode auth import --server
http://127.0.0.1:4096` (stdin when no file is supplied). Use these against the
running Brain instead of copying legacy `auth.json` or an entire database. Auth
export contains secrets: capture it privately, select only authorized provider
entries, and stream them through authenticated Sprite exec to the Brain's import
command. Load the Brain password from its existing private file. Verify stored
values and active selections without printing them. Leave MCP credentials and
existing destination accounts untouched unless separately authorized.

On 2026-10-28, the User authorized this transfer to the Sprites 1 Brain (since destroyed). Five
provider credentials were imported and verified without printing them. OAuth refresh-token
rotation can invalidate another machine's copied login, so this is a one-off opt-in operation, not
automatic synchronization.

## Recovery

If the application is broken, use `fly sprites console`/`fly sprites exec` rather than its API. Inspect
`sprite-env services get http` and `/.sprite/logs/services/http.log`; the same command can restart
the Service after a correction. Inside an exec session, `sprite-env services stop|start` is
deferred (`"deferred": true`) until the session ends, so stop in one exec and change files in the
next, after checking that `brain/dist/index.mjs` no longer runs. The Service runs `brain-service`
(`start-brain.sh` execs it), so `pgrep -f start-brain.sh` finds nothing either way. Releases are under `~/remote-opencode-releases/`; the active link
is `~/remote-opencode-runtime`, and the release it replaced is `~/remote-opencode-runtime.previous`.
`node tooling/deploy.ts rollback` switches to it and restarts the Brain; otherwise repoint the link
only to a known-good retained release and restart `http`, after checking database compatibility.

Sprites map `localhost` to `fdf::1` and IPv4. The managed shell snippet selects Node's IPv4-first
DNS order unless the operator already selected an order; otherwise Chromium refuses the Vitest
loopback URL. Non-interactive shells that do not load `.bashrc` must set
`NODE_OPTIONS=--dns-result-order=ipv4first` explicitly.

## Host setup

`bash setup-host.sh brain|sandbox <node-version> <pnpm-version> <opencode-version>` installs a
checksum-verified official Node archive under `~/.local`, a pinned pnpm npm package, and only a
marked `PATH` region in `~/.bashrc`. It symlinks the pinned Node, npm and npx into `~/.local/bin`.
It installs `fnox` and `ast-grep@0.51.0` through a signature-verified official mise installer and
links `ast-grep` into `~/.local/bin`. Brain setup installs and verifies `@opencode/cli` at the
supplied version and the pinned Claude Code CLI (`@anthropic-ai/claude-code`, with only its
native-binary postinstall allowed) into `~/.local/bin`, so OpenCode's Claude agent provider finds
`claude` on the Brain Service's PATH out of the box; Sandbox setup (used by live-test fixtures) installs GitButler CLI 0.22.3 through
its official signature-verifying installer. Its installs are idempotent, and it skips nothing on
the base image.

## SSH setup (live-test fixtures)

The deployment no longer runs it: Project Sandboxes get their sshd from the Brain's own
provisioning. Live-test fixtures upload public keys to `<owned-dir>/authorized_keys` and run
`bash setup-sshd.sh <absolute-owned-dir>`. The script keeps its generated host key (and
`ssh_host_ed25519_key.pub`) in that directory and replaces a key-only root `sshd` TCP Sprite
service on `0.0.0.0:2222`, which only Sprites the org grant admits reach. It sets
`PerSourcePenalties no`, because all internal-network connections share one source address.
Without it, bursts trigger a 16 s refusal of all ssh, which appears as a hang.

## Brain Service contract

`start-brain.sh` is installed at `~/remote-opencode-bootstrap/start-brain.sh` and registered as the
Sprite's `http` Service with `/bin/bash` as the command and the script path as its only argument,
rather than putting secrets in Service environment metadata. The runtime is at
`~/remote-opencode-runtime`, including `brain/bin/brain-service`, `brain/dist`, workspace manifests
and `node_modules`.

The only fixed configuration paths are `~/.config/remote-opencode/brain-password` and
`~/.config/remote-opencode/sandbox-token`, both written by host setup with mode 0600 through stdin.
The entrypoint exports only their paths, binds the Brain to loopback on port 4096, uses
`/srv/brain`, and puts state under the named XDG roots. The Brain keeps its own Project routes in
its state directory. The entrypoint loads no dotenv or JSON file and never logs secret contents.
