# Brain

`@remote-opencode/brain` embeds unforked OpenCode on Node and routes every Project operation to
that Project's Sandbox Sprite ([ADR 0004](../docs/adr/0004-embedded-opencode-with-path-routed-seams.md)).
The Brain holds Sessions and credentials; it never holds a Working copy.

## Config repos

The guarded `brain.config` plugin exposes User-facing status, attachment, manual sync,
Blueprint names and sanitized plugin load status at the Brain RPC Location. It registers no
agent tools. The server attempts one rebase sync at startup for each existing checkout at
`~/.agents` and the OpenCode global config directory; absent repos are optional and failures
are reported in status without stopping startup. There is no periodic sync. Pull uses Git
autostash and never cleans untracked files; a rebase or autostash conflict requires manual
resolution. Attachment accepts credential-free GitHub HTTPS URLs and refuses a nonempty
destination, including an existing unmanaged OpenCode config directory. Git uses the Sprite's
configured Connector; no PAT is copied by this service.

The current authentication direction is the native Sprites GitHub OAuth
Connector. Ticket 36's [2026-11-05 probe](../.scratch/remote-opencode/research/live-36-20261105.md)
verified native REST access but smart-HTTP Git through its documented gateway
returned GitHub REST 404. This leaves real GitHub Config repo clone/push/sync
acceptance blocked; the historical PAT/Custom API setup is not an approved
fallback. Fixture-local upstreams prove Git behavior, not that transport.

An out-of-band writer of the Config repos (the deployment's agents-config sync) holds
`config-state/sync.lock` under `BRAIN_DIRECTORY` (a directory, created atomically) throughout. A
Brain that starts meanwhile (supervisor backoff or an HTTP wake) waits for the lock, without a
timeout, before startup sync touches Git; a stale lock from a killed sync therefore blocks Brain
startup until an operator removes it. In-process attach, Sync and Secret writes are serialized by
the Config repo lock instead.

There is no Config recovery checkpoint ("Roll back config" was dropped on 2026-12-10, [spec
§5](../.scratch/remote-opencode/spec.md)): to recover from a bad config push, revert it in the
Config repo and resync. No agent Config repo shell-routing guarantee follows from these RPCs.
Blueprint names are discovery only, not a Blueprint format, version or Secret-injection contract.

## Project Secrets

The RPC/storage implementation described here is age-specific. The accepted
[Blueprint/fnox contract](../docs/blueprints.md) (ticket 27, 2026-11-05) changes the
future lifecycle design: Projects own fnox/providers, development plaintext is
allowed, and live-service Doppler values use a Lua Connector with explicitly
selected Sandbox access. Existing ciphertext/APIs stay unchanged. That contract
does not implement generic provider mutation or prove runtime/Connector delivery.

Project Secrets belong in the application's own repository, not the OpenCode Config repo (User
decision, 2026-10-28). The `brain.secrets` named `list`, `set` and `remove` RPC inputs require an
explicit Project directory; a missing scope cannot fall back to global configuration. The Worker
authorizes the selected directory, and the Brain must validate the actual repository on its Sandbox
before reading or mutating the fixed `fnox.toml` at that repository root. The current implementation
accepts exact routed roots of ordinary repositories with their own `.git` directory. Linked
worktrees, redirected Git metadata, subdirectories and symlinked roots/configs fail closed; they do
not fall back to a different checkout. `SPRITE_TOKEN` stays reserved: it names the retired
Config-repo Brain token entry, which is never applied or managed as a Secret. Storage verification progress is recorded in [ticket 36](../.scratch/remote-opencode/issues/36-config-repos-and-secrets.md).

Key provisioning is not automated. The selected repository must already track a fnox age
configuration with distinct Brain and User public recipients; their private identities remain
outside Git. Encryption runs on the Brain with those public recipients, using fnox's
`--from-file /dev/stdin` path behind a real shell pipe, so the value is not placed in argv or a
plaintext temporary file. Keep this pipe bridge: Node's child stdin is a Unix socket on Linux,
and fnox cannot reopen that socket through `/dev/stdin` (`ENXIO`). The shell command stays static;
the fnox executable and options are positional arguments, and the Secret travels only over stdin.
Project file and Git operations belong on its Sandbox, not a copied checkout on the Brain.
Writes require a clean repository and commit only the encrypted file before pushing the exact
commit to its configured upstream. A failed push retains the encrypted commit locally.

Two Projects may independently use the same Secret name. There is no implicit global inheritance
or shared Blueprint value. Existing named ciphertext in global configuration is left untouched:
moving it requires explicit ownership assignment, not copying every value to every Project.
Cloning the Project repo recovers ciphertext, not the decryption identity. Configure the identity
path for the current host: an explicit fnox provider `key_file` overrides `FNOX_AGE_KEY_FILE`.
Deleting a current entry does not erase historical ciphertext from Git.

This is storage and management, not runtime injection. Ticket 27 settles fnox
installation/interactive activation and Project ownership, without a product key
provisioning or Brain-to-Sandbox Secret injection pipeline. Those lifecycle/Lua
paths still need implementation and live acceptance; no Settings UI is added here.

### Brain system credential

The Brain's restricted Sprites token is not a Project Secret, and Project Secret calls cannot
select or replace the Brain's private token file. Connector credentials and OpenCode provider
logins keep their existing storage boundaries.

Set `BRAIN_SANDBOX_TOKEN_FILE` to the Brain's private token file, which Project creation reads
before every Sprites API call. The transport reads no token at all.
The deployment stack owns that file ([Sprites 2 tokens](../infra/README.md#sprites-2-tokens)):
the `brain.secrets` `replaceToken`/`applyToken` RPCs refuse, so a restart cannot put an older,
possibly revoked, token back, and `tokenStatus` reports only the live expiry `warning` (below).

## Running

```sh
mise exec -- pnpm run build                      # builds contracts, sandbox, then brain/dist
BRAIN_PASSWORD=… BRAIN_ROUTES=routes.json \
  mise exec -- node brain/dist/index.mjs
```

| Variable                                 | Meaning                                                                                                                                                                                 |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BRAIN_PASSWORD` / `BRAIN_PASSWORD_FILE` | Required. OpenCode Basic-auth password (user `opencode`).                                                                                                                               |
| `BRAIN_ROUTES`                           | JSON file of provisioned Sandbox routes (below). Without it nothing is routed.                                                                                                          |
| `PORT`, `BRAIN_HOSTNAME`                 | Listen address; defaults `4096`, `127.0.0.1`. `PORT=0` picks a free port.                                                                                                               |
| `XDG_*_HOME`                             | OpenCode's data, state, config and cache roots, as for stock OpenCode.                                                                                                                  |
| `BRAIN_DIRECTORY`                        | The Control plane's RPC Location; default `/srv/brain` (created at boot).                                                                                                               |
| `BRAIN_PLUGIN_DIRECTORY`                 | Brain plugin files; default `dist/brain-plugins/` (source: `src/brain-plugins/plugins/`).                                                                                               |
| `BRAIN_PLUGIN_GUARD`                     | `off` lets config remove guarded Brain plugins: a debugging escape hatch only.                                                                                                          |
| `BRAIN_SPRITE_API`                       | Sprite runtime socket whose keep-awake lease carries holds, or `none`; default `/.sprite/api.sock` when present.                                                                        |
| `BRAIN_SANDBOX_TOKEN_FILE`               | Optional private Sprites token file, read before every Sprites call; never RPC-selected.                                                                                                |
| `BRAIN_PID_DIRECTORY`                    | Sandbox pid directory, default `/tmp/oc-spawn`; only for shared-disk fixtures.                                                                                                          |
| `BRAIN_PROJECTS_ROOT`                    | Where created Projects' Working copies live on Sandboxes, `<root>/<owner>/<repo>`; default `/projects`. Also the [project picker](#the-project-picker)'s root and the default Location. |
| `BRAIN_SANDBOX_PROVISIONER`              | `sprites`, `local` (fixture Sandboxes on the Brain's disk) or `none`; default `sprites` when configured.                                                                                |
| `BRAIN_SANDBOX_LABEL`                    | The label `connect` requires (the org grant's target); default `remote-opencode-sandbox`.                                                                                               |
| `BRAIN_SANDBOX_TEMPLATE`                 | The labelled template Sprite Sandboxes are forked from; default `sbx-template`.                                                                                                         |
| `BRAIN_GITHUB_GATEWAY`                   | A GitHub Connector `gateway_base_url` for the picker; unset discovers it on a Sprite, else no picker.                                                                                   |
| `BRAIN_TOOL_PREFIX`                      | npm prefix `/update-claude` installs Claude Code into; default `$HOME/.local` (host setup's, first on the Service's PATH).                                                              |
| `BRAIN_UPDATE_REPOSITORY`                | `owner/repo` whose `update-pins.yml` the update commands dispatch; default `alessandrojcm/opencode-remote`.                                                                             |

Sessions persist in `$XDG_DATA_HOME/opencode/opencode.db`, as with `opencode serve`
(`createRoutes` without `database.path` would keep them in memory).

`GET /healthz` is unauthenticated; every other path is OpenCode's own API behind the password.
As under `opencode serve`, OpenCode's served-handler middleware fronts both: other sites' browser
requests get 403, and CORS admits OpenCode's clients (the desktop app's `oc://renderer`,
`*.opencode.ai`, localhost).
Boot order (`startBrain`): build routes; register the Brain plugins, `brain.task` first; sweep
every configured Sandbox of commands an earlier boot left running; listen; boot `BRAIN_DIRECTORY`
through the API and wait until its guarded Brain plugins have activated; resume Sessions whose
execution claim was never released (OpenCode's restart continuity). `Brain listening at <url>` is
printed after all of that, so it means ready. `/srv/brain` must be writable by the Brain's user
(base setup), or boot fails.

```json
{
  "sandboxes": {
    "sbx-hono": { "ssh": { "host": "sbx-hono", "options": ["-o", "BatchMode=yes"] } }
  },
  "routes": [{ "prefix": "/projects/honojs/hono", "sandbox": "sbx-hono" }]
}
```

Provisioned routes remain for fixtures and the deployed pair; Projects created through
`brain.lifecycle` (below) add their own routes from their records at boot, so do not add a second
lifecycle here. A listed Sandbox's `ssh` settings (`command`, `host`, `options`, and `path`, the
directories put ahead of the Sandbox's PATH) replace the internal-network target; a listed Sandbox
without them is `ssh <name>`. A top-level `"pluginMirror": "none"` marks a
local fixture whose Sandboxes share the Brain's disk: the composition root then provides
`PluginMirror.layerNoop` instead of copying (mirroring a directory onto itself retriggers its
watches). The default is `"copy"`. Settings are read with Effect `Config` (`brainConfig` in
`src/config.ts`); a missing password or bad routes file fails with `BrainConfigError`.

## Sandbox transports

`Seams.layer` takes the `SandboxTransports` Layer as an option, so a new transport is a new Layer.
With Sprites provisioning the composition root builds it with `spriteTransports`
(`src/routing/sprites-transport.ts`); a local fixture (`BRAIN_SANDBOX_PROVISIONER=local` or `none`)
uses `SandboxTransports.layer`, plain `ssh <name>`. Both are `SandboxTransports.layerSsh` with a
per-Sandbox `SshTarget` (command, host, options, PATH). The transport owns the Sandbox's tool PATH:
it prefixes every `run` line and terminal with it, so callers never name host-image directories.

`spriteTransports` (ticket 63) is plain ssh to `sshd--<sandbox>.sprite.internal:2222`, the
Sandbox's sshd registered as a TCP Sprite service and allowed by one org service grant (`sshd`,
Brain label → Sandbox label). No `sprite proxy`, no ProxyCommand, and no Sprites token on the
transport path. Every option is on the command line (`spritesInternalTarget`, with `-F none` so the
Brain's own ssh config cannot interfere): the Brain-owned key, `HostKeyAlias <sandbox>` and
`UserKnownHostsFile .../known_hosts/<sandbox>`, `StrictHostKeyChecking yes`, `ControlMaster auto`,
`ControlPath /tmp/ro-%C`. PATH adds `$HOME/.local/bin:/.sprite/bin:/usr/local/share/mise/shims`:
the Sprite image's `/.sprite/bin` has only the Sprite CLIs, and `node`/`npm` are mise shims.

**Host keys.** Each Sandbox name has its own pin, written by `connect` from the key read over
Sprites exec (an authenticated channel). A Reset that replaces a Sandbox under a new name gets a new
pin and never meets the old one; a Sandbox recreated under the same name has its pin overwritten.
Forks share their template's disk, so the sshd Service command (`SSHD_START`) regenerates the host
key whenever `ssh_host_ed25519_key.owner` does not name this Sprite's hostname (its name), and
`connect` runs the same check before reporting the key. The Sandbox template itself carries no
sshd config, key or service, so a fork's first `connect` always makes its own.

**Sleep policy.** Over the internal network an open connection holds **both ends** awake: the
Sandbox it reaches and the Brain it leaves from (the connection runs through an in-VM platform
proxy on the Brain; ticket 69). Either sleeps about 30 s after the last one closes, and a new
connection wakes a Sandbox in 2–4 s (ticket 61). So the Brain's ssh connections decide when both
may sleep:

- The fs agent connection (`agentFileBackend`) closes `AGENT_IDLE_TIME_TO_LIVE` (30 s) after the
  last file call and reopens on the next one. Routed watches do not hold it: they attach to
  whichever connection is open and park while none is. Before the client closes, each attached
  watch snapshots what it watches through the agent's `readDirectoryEntries`/`lstat` (type, plus
  mtime, size and inode for non-directories; `ignore` applied as the agent applies it), then
  detaches; one more round trip makes the agent read those Interrupts before its stdin ends. On
  the next connection a watch subscribes first, waits one round trip, rescans, and reports the
  difference as concrete `create`/`update`/`delete` changes, so consumers that filter by path
  (OpenCode's command observer wants paths under `.opencode/command(s)`) see them. The agent has
  no install acknowledgement, so the round trip is an ordering barrier, not a confirmation. A tree
  past `WATCH_SNAPSHOT_LIMIT` (2000 entries) or a snapshot that fails (10 s limit) falls back to
  reporting every rescanned path as `update`, or, if the rescan also overflows or fails, the
  watched paths or root (`resubscribeChanges`). OpenCode's routed watches are config directories,
  a few files and git `HEAD`, far below the limit.
- `ControlPersist 60`: an idle master closes 60 s after its last session. With both, a Sandbox and
  an otherwise idle Brain sleep about two minutes (30 + 60 + 30 s) after the Brain last used the
  Sandbox. Bursts within that time reuse the agent and the master.
- Every running remote process is an ssh session and holds both: a turn's commands while they run,
  a terminal (`Pty`/`PersistentPty`) while it is open (also with the app closed), and any
  long-running server OpenCode starts on the Sandbox. Background work that must outlive its
  session needs an explicit hold ([ticket 41](../.scratch/remote-opencode/issues/41-background-job-holds.md)).
- The runtime stops the Brain Service when the Brain sleeps and restarts it on wake, so every wake is
  a boot, and its crash sweep connects to every configured Sandbox: a Brain wake also wakes its
  Sandboxes for about two minutes (ticket 69's open item).
- A sleeping Brain stops answering, so the Sandbox's sshd drops its connections after
  `ClientAliveInterval 30` × `ClientAliveCountMax 4` (two minutes) and the Sandbox can sleep; the
  Brain's clients reconnect when it wakes. `ServerAliveInterval 15` lets the Brain notice a dead
  Sandbox connection in the same way.

**sshd** (`SSHD_CONFIG`, equal to `tooling/deploy/setup-sshd.sh`): key-only, port 2222, listening
on `0.0.0.0`. `PerSourcePenalties no` stays: every internal connection arrives from one proxy
address (198.18.0.1).
`MaxSessions 128` and `MaxStartups 64:30:256` replace the defaults of 10, which refused sessions in a
20-session burst over one master.

Plain OpenSSH semantics are unchanged on both transports: a remote signal gives the client 255, and
a killed client leaves its remote command running, so the cleanup rules below apply as they are.

## Projects and Blueprint builds

`brain.lifecycle` (`src/lifecycle/`, RPC `BrainLifecycleRpc` in contracts) implements
[the Blueprint contract](../docs/blueprints.md) for Project creation (ticket 37). It registers no
agent tools. Builds run in the server (`ProjectLifecycle`, through `BrainHost`), so a plugin reload
never interrupts one.

- **Blueprints** (`blueprint.ts`, `blueprints.ts`): `<config>/blueprints/<id>.kdl`, parsed with
  `@bgotink/kdl` (KDL 2) and read on every call. The version is SHA-256 of a canonical encoding of the
  validated build definition. Scripts are checked with `bash -n`, never run. Diagnostics name the
  file/field/line and do not echo source.
- **Records** (`project-store.ts`): `$XDG_STATE_HOME/opencode/remote-opencode/projects.json`,
  replaced by rename. Each record holds the desired setup (revision-counted; editing runs nothing),
  the captured snapshot every build stage used, per-script attempted/successful versions, the current
  Sandbox and the resources a build made or may have made. At boot, available Projects' routes join
  the routes file's before the seams start, and a build left `running` becomes `interrupted`.
  Nothing is replayed automatically.
- **Create** validates everything before any Sprite exists, saves the record, then builds in the
  background under a `lifecycle` hold: `sandbox` → `transport` → `base` → `checkout` → `route` →
  `blueprint` → `setup`. The Sandbox is available from `route`, so a Session can start while the
  scripts run; the hold and the operation (`running`) last until they finish. `awaitRoute(project,
  timeout)` answers `routed` as soon as the Sandbox is available, `building` at the limit, or fails
  with the create's error; any number of callers can wait on one create. Blueprint and Project
  script exits are warnings, with output discarded. Sprite, ssh, base-setup, clone and route failures
  are fatal and recorded at their stage. A Sprite is recorded as `requested` before its create call,
  so an unanswered create stays accounted for. Nothing is deleted automatically; `discard` (the
  [project picker](#the-project-picker)'s reopen only, not Brain plugins) destroys the recorded
  Sprites of a create that ended without a route and drops its record. A Sandbox name that
  already exists (`SandboxExists`) is someone else's Sprite: it leaves the record, so nothing ever
  destroys it as this Project's. `cancel` interrupts
  a build the same way; after the route it stops the scripts and the Project stays routed.
  Repositories that are attached Config repos are refused. `DEFAULT_PROJECT_SETUP` (Blueprint
  `base`, `mise trust --yes` then `mise install`, either allowed to fail) is the setup for a Project
  created without one of its own.
- **Provisioning** (`provisioner.ts`, `SandboxProvisioner`): `layer` makes a private Sprite per
  Sandbox, then uses Sprites exec once (`infraSetup`) to install anything missing
  of sshd/rsync/git/curl/gnupg, authorize the Brain's own key and write the sshd config. The sshd
  config is kept equal to `tooling/deploy/setup-sshd.sh` by its test. The token file is read before
  every Sprites API call (`SpritesSdk.layerReloading`), so a rotated token applies from the next call
  without a restart. Exec uses `ExecSocket.layerWebSocket` over `NodeSocket.layerWebSocketConstructor`
  (Node's global WebSocket, with the token as a handshake header;
  [Sprites](../sprites/README.md#exec)). `layerLocal` serves shared-disk fixtures.
  - `layer` (ticket 66): **every Sandbox is a fork of the Sandbox template** (`BRAIN_SANDBOX_TEMPLATE`). The Brain's restricted child token can neither choose
    labels (even at creation) nor create grants (ticket 64), but it can fork, and a fork keeps its
    source's labels. The one-time root setup (`tooling/sprites-tokens.ts setup`,
    [infra](../infra/README.md#sprites-2-tokens)) makes the org grant `remote-opencode-sshd`, labels
    the Brain, and creates the empty template with `BRAIN_SANDBOX_LABEL`, from the pinned
    [base image](../images/base/README.md) (ticket 71). The Brain owns the template's contents;
    on the base image they install nothing but Rex and the fs agent, and an older template on the
    stock image still gets everything it lacks:
    - `create` forks the template's checkpoint `ro-<digest>`
      (`POST /v1/sprites/<template>/fork`, `{id, new_sprite_name}`), where the digest covers
      `templateSetup` (the base packages, Rex, the fs agent spec and version, `BASE_SETUP`), and
      refuses a fork without the label. It never lists checkpoints first: Sprites answers 500 for a
      suspended Sprite's checkpoint list, and an idle template is suspended, while the fork works
      in any state. Only when the fork answers 404 `checkpoint_not_found` (first use, a new fs agent
      pin or changed base tools) does the Brain run `templateSetup` on the template through Sprites
      exec (packages, the pinned fs agent, fnox base setup; no key, sshd config or service), check
      the fs agent version, checkpoint it and fork again. It then deletes its own oldest `ro-*`
      checkpoints beyond three (the platform allows 100; other checkpoints are never touched, and a
      failed list or delete is only logged). Builds are serialised, so concurrent creations build
      once, and a creation forks again before building only when another build finished
      meanwhile: a failed fork still counts against the token's creation allowance. Fork depth
      stays 1: the template is never itself a fork.
    - `prepareTemplate` (`brain.lifecycle.prepareTemplate`) builds the current checkpoint unless it
      exists, so the first creation after a release forks at once. The deploy calls it after each
      release ([the deploy](../tooling/deploy/README.md#what-a-deploy-changes)). It starts the
      template first, because it must list checkpoints, and lets it idle back to sleep.
    - `connect` is the fork's first boot: it refuses a Sandbox without the label, runs
      `infraSetup()` (sshd on `0.0.0.0`, a host key of its own), registers sshd through the API
      (`PUT /v1/sprites/<name>/services/sshd`, TCP 2222, `restart: always`), checks the endpoint
      and pins the host key in `known_hosts/<name>`. It does not check the fs agent again: the
      checkpoint id names its version, the template build checked it, and base setup installs the
      pin anyway.
    - Base setup, Blueprint installation and the Project script then run over ssh; base setup finds the fs agent and fnox already there. Blueprints customise after the fork,
      never the template.
    - **Rex** (`REX` in `provisioner.ts`): the template build installs Rex Server 1.0.1 from
      Superlogical's apt pool, checked against a pinned SHA-256, because its terms don't grant
      redistribution in our public image. No unit is enabled and nothing starts; the first
      `rex -S ssh://<sandbox>--default--<org>@sprites.dev` connection starts a personal server
      ([ticket 71](../.scratch/remote-opencode/issues/71-base-image.md#rex) has the probe).
    - A fork has only the template's labels; the Brain asks for no per-Sandbox labels. Secrets
      Connector admission (a Connector policy on `remote-opencode-secrets`) needs another mechanism,
      for example a second root-labelled template.
- **Token expiry** (`token-expiry.ts`): the Brain reads its token's `tokens/self` at boot and every
  12 hours. Within 30 days of `expires_at`, or when the token is refused, it logs a warning and the
  `brain.secrets` `tokenStatus` RPC reports it as `warning`. Rotation owns the token file
  ([Brain system credential](#brain-system-credential)).
- **Base setup** (`base-setup.ts`): the pinned fs agent through `SandboxFsAgent.install`, fnox
  `1.40.0` (through the base image's mise, else the signature-verified mise installer when absent), the Lua Connector provider at
  `~/.local/share/remote-opencode/fnox/sprites-connector.lua`, and a managed `~/.bash_profile` region
  that runs `fnox activate bash` in interactive shells only. A new profile first sources
  `.bash_login`/`.profile`, as bash did before it existed. The provider calls
  `<gateway>/v3/configs/config/secret` with no Authorization header. Projects opt in from their own
  `fnox.toml` (example in the module's doc comment).
- **Status** reports desired versus captured Blueprint/setup versions. `outOfDate` is `null` when
  unknown, and a broken desired Blueprint is a `configurationError` that keeps the Sandbox. `fnoxStatus`
  reports requirement names declared in the Project's `fnox.toml`, never values.

`test/lifecycle.test.ts` covers the pipeline over Layers. `test/brain-lifecycle.test.ts` creates a
Project through the emitted Brain with the fake ssh and real base setup. `test/base-setup.test.ts`
runs the real fnox activation and Lua provider against a fake gateway. `test/live/lifecycle.ts` is the opt-in, resource-creating real-Sprite acceptance, through the real
pipeline from public repositories; it destroys only Sprites it created. It runs on a Brain-shaped
Sprite, with a child token in `SPRITE_TOKEN` scoped to `BRAIN_LIVE_SANDBOX_PREFIX`, the root-labelled `BRAIN_LIVE_TEMPLATE` and `BRAIN_LIVE_SANDBOX_LABEL`. It creates two Projects:
the first builds and checkpoints the template, the second forks the ready one. It checks both forks
carry the label and have distinct, correctly pinned host keys, and prints each create-to-ready time
(`T66_EVIDENCE=`). `test/live/templates-by-fork.ts` sets all of that up with the root token
(`mise exec -- fnox --no-daemon exec -- node brain/test/live/templates-by-fork.ts`, reading
`SPRITES2_TOKEN`, never printing it). It uses `t66-<random>`/`t66sbx-<random>-` names, never `sbx-`.
It mints a Brain-shaped child, copies the workspace to the Brain Sprite, and runs the suite there.
Then it destroys every Sprite and the grant and revokes the child, even on failure. On 2026-12-08,
create-to-ready took 29.0 s with the template build and 6.3 s from the ready template.

### The project picker

The stock apps' "Open project" picker creates Projects (ticket 79, `src/lifecycle/picker.ts`).
OpenCode has no hook for it: the picker starts at the server's default Location, fills itself from
`file.list` and `file.find`, and opens a folder by sending its path as a Location. The Brain
intercepts at both of those points, through one service, `ProjectPicker` (`layer` over
`ProjectLifecycle` and `SandboxRouter`; `layerNone` with no picker, the contract's other Layer;
contract and behaviour in `test/picker.test.ts`):

- **Authorization first:** `withProjectPicker` acts only on a request that OpenCode's own check
  (`authorizedRequest` from `@opencode/server/middleware/authorization`: Basic or `auth_token`,
  pairing sessions, the session cookie, constant-time) accepts, against the password `createRoutes`
  gets. Any other request goes to OpenCode untouched, which answers 401 or validates its own
  tickets, so no unauthenticated request can create or discard a Sandbox. OpenCode's own
  Authorization middleware runs inside its HttpApi, together with the Location middleware, so the
  Brain has no seam between the two.
- **Default directory:** `withProjectPicker`, wrapped around the embedded OpenCode handler in
  `server.ts`, gives a request that names no Location (no `location[directory]` query, no
  `x-opencode-directory` header) the Projects root (`BRAIN_PROJECTS_ROOT`, `/projects`) instead of
  the process's working directory. The picker makes the root at boot. The deploy already creates
  `/projects`. If the root can't be made, the default stays OpenCode's, and the error is logged.
- **Listing and search:** `pickerFileSystemReplacement` decorates OpenCode's `FileSystem.node` (the
  service behind `file.list`/`file.find`; the Location comes from the node's context). Under the
  root, wherever the requested path has no route (owner-shaped routes such as `/projects/legacy`
  and routes nested in a repository folder stay Working copies), the root lists GitHub owners. An owner lists the repositories
  from `ProjectLifecycle.repositories` (public, not Config repos, cached 60 s), plus its existing
  Projects. A repository folder without a Project lists empty. `file.find` matches repository and
  owner folders by name. Routed Working copies and paths outside the root list as usual. Neither
  listing nor searching creates anything. When the repository list fails, only existing Projects
  show, and a warning is logged.
- **Opening:** `withProjectPicker` checks each request whose Location is
  `<root>/<owner>/<repo>` (or inside it) and has no route, before OpenCode builds that Location,
  which would otherwise answer 404. Finding the record and starting a create is serialised, so
  concurrent opens share one create. A repository without a Project is created with
  `DEFAULT_PROJECT_SETUP`. The request then waits on `awaitRoute` for up to 45 s, under the apps'
  60 s request limit. Answers:
  - routed: the request goes through;
  - still building: 503 `ServiceUnavailableError`; reopening waits on the same create;
  - a create that ended without a route: 503 with its error; the next open `discard`s it and
    creates again;
  - private, unknown or Config repositories, and owner folders: 404 `LocationNotFoundError` at
    once, with nothing created.

  There is no confirmation. `withProjectPicker` decides by the records, not the operation state:
  a Project whose scripts failed after its route is routed and opens normally.

The emitted-Brain checks (default Location, listing, search, a refused open and a 401 for an
unauthenticated one that creates nothing) are in
`test/brain-lifecycle.test.ts`.

Setting `BRAIN_LIVE_SECRETS_{GATEWAY,PROJECT,CONFIG,NAME,SHA256}` adds the
Secrets Connector checks: the Project is created with `secretsConnector`, and its `fnox.toml` reads a
test-only Doppler value through the Connector under the `live` profile, comparing only SHA-256s.
Sprites has no native Doppler Connector, and the public API does not document creating a Custom
API one. Create it in the dashboard (Custom API, base URL `https://api.doppler.com`, Bearer header,
test URL `/v3/me`, a read-only service token for an isolated config, not a branch of a real one),
then set its policy through the API to `sprite_labels: ["remote-opencode-secrets"]` and
`allowed_endpoints: ["/v3/configs/config/secret"]`. Clones of private repositories remain
unverified: ticket 36 found the native GitHub Connector does not carry smart-HTTP.

## Brain plugins, holds and crash cleanup

Brain plugins (`src/brain-plugins/`) are ordinary Effect plugins registered with OpenCode's
`SdkPlugins.register`, so they reach every Location without a Config repo. Each ships as its own
file in `dist/brain-plugins/` (one `pack` build per plugin in `vite.config.ts`, so no shared
chunks land there) exporting `serverVersion` and a default `Plugin`. `BrainPlugins` imports every
file, cache-busted by content hash, and refuses one that fails to import, exports no `brain.*`
plugin, or has a `serverVersion` other than `BRAIN_HOST_VERSION` (`host.ts`; bump it when
`BrainHostInterface` changes). A refused file never registers, so the running version stays.
Unchanged files are not registered again: re-registering restarts that plugin and every plugin
after it in every Location. `SIGHUP` (forwarded by the Service wrapper) reloads; no release path
triggers it (releases restart the Brain). A setup that fails is OpenCode's: it re-runs the previous
version and `/api/plugin` reports the plugin `failed` until a good release.

Setups get `BrainHost` from context: the Brain directory, the process's executing Sessions (the
plugin API has no list) and `TaskHolds`. The host lives in the server, so whatever a plugin keeps
there survives its reload.

**Guard.** `BrainPluginGuard` records registered IDs that are in `GUARDED_BRAIN_PLUGINS`
(`brain.task`, `brain.lifecycle`, `brain.oauth`, `brain.secrets`, `brain.backup`). The routed
`ConfigPluginSource` appends `add <id>` for each of them that a config `remove` matched, after
all config operations (`guardOperations`), so `-*` still removes everything else the User meant.
Only registered IDs are added back, so optional backup coordination is required only when present;
`brain.reset-tool` is never guarded.

**Holds.** `TaskHolds` (`src/holds/`) is the one place that holds the Brain awake. Each owner
(`{kind, id}`: `turn`/Session ID, `lifecycle`, `oauth`, `push`, …) gets its own Sprite-side hold
named `brain-<kind>-<id>` (`holdName`, plus a hash when the ID needs escaping), held until a
deadline the owner renews (`acquire … { for }`), released by `release`, or dropped as abandoned
once the deadline passes. A one-minute heartbeat refreshes each hold with a 5-minute expiry
(`taskExpiry`) capped at the hold's deadline, so a dead Brain frees the Sprite within 5 minutes.
`SpriteHolds` is the runtime seam:

- `layerKeepAwake`: the names and their ends stay in the Layer, and every hold or release sets the
  Sprite's single keep-awake lease (`POST /v1/self/keep-awake {duration_ms}`) to the furthest live
  end, at most an hour; the last release `DELETE`s it. Because each end is at most `taskExpiry`
  past its last refresh, a dead Brain's lease lapses within that bound. `layerKeepAwakeClient` is the same over any `HttpClient`
  (`test/fake-keep-awake.ts` is the in-memory socket).
- `layerMemory` for tests and `layerNone` off a Sprite.

`brain.task` (only its instance at `BRAIN_DIRECTORY` acts) acquires a
turn's hold on `session.execution.started`, releases it when the execution ends, and every minute
reconciles with the executing Sessions; on setup it rebuilds them, so a reload or a restart
re-acquires the same hold name (an upsert) without releasing it first. Nothing releases holds on
plugin unload. Its RPC `brain.task/holds` (`BrainTaskRpc` in contracts) lists every live hold.

**Brain idle policy.** The Brain keeps the runtime's default `auto_idle` with its 30 s
`idle_timeout_ms` and relies on holds. Open client connections to its URL already keep it awake,
holds cover the work that outlives a request (turns, builds, logins, pushes), and a longer timeout
would only bill idle minutes. With `layerKeepAwake` the lease is the Sprite's only one, so nothing
else on the Brain may write `/v1/self/keep-awake` (`sprite-env keep-awake`): last write wins.

**Push delivery** is specified in [the push delivery contract](../docs/push-delivery.md).
`src/push/protocol.ts` is its pure state machine (`step`, `restore`, `PushStore`), not yet wired to
a plugin (ticket 45). A `brain.push` runtime feeds it events, RPC calls, ticks and send results
with the time, and runs the returned commands in order: `persist` before anything else, and the
`{ kind: "push", id: sessionID }` holds through `TaskHolds`. Change the protocol and
`test/push-protocol.test.ts` together.

**Tool updates.** `brain.updates` registers two User slash commands in every Location (no agent
tools), each taking one exact version or npm dist-tag (`latest` when omitted):

- `/update-claude` installs that Claude Code on the Brain at once through `ClaudeCode`
  (`src/updates/claude-code.ts`: npm into `BRAIN_TOOL_PREFIX`, exactly as host setup does, then
  `claude --version`; a failed check reinstalls the previous version). The Claude agent provider
  spawns `claude` on the Brain only, so Sandboxes need nothing. It then asks the repository to pin
  the installed version; if that request fails, the install stands but the next deploy's host
  setup puts the pinned version back, and the command says so.
- `/update-opencode` only asks the repository to bump OpenCode. The Brain cannot rebuild itself:
  its seams are built against the pinned `@opencode/*` release.

Both requests go through `PinRequests` (`src/updates/pin-requests.ts`), which dispatches
`.github/workflows/update-pins.yml` on `main` of `BRAIN_UPDATE_REPOSITORY` through the GitHub
Connector (the gateway attaches the credential, so dispatching needs the Connector's `repo` scope on
that repository). The workflow (`tooling/bump-pins.ts`, then `check.yml`'s full verify on the
bump's own branch) aborts on any failure and otherwise fast-forwards `main` to the verified commit
([updating pinned tools](../tooling/deploy/README.md#updating-pinned-tools)); an OpenCode bump then dispatches the Deploy
workflow, whose release restarts the Brain. Bumps also move the Claude Agent SDK to the peer the new
`@opencode/core` pins, and refuse a release that pins another Effect, which needs the fs agent
release flow first. The [OpenCode internals audit](#opencode-internals-audit) is not automated;
verify is the only gate. Each command reports through a synthetic Session message, which wakes the
Session's agent for one reply.

**Crash cleanup.** Every Sandbox pid file is `<pid> <start time>` named `<bootId>-<uuid>`. Before
anything can start a turn, the boot runs `sweepLine` on each configured Sandbox, killing the
process session of every earlier boot's file whose pid still has the recorded start time (a reused
pid is left alone), so a resumed turn never runs beside the command it interrupted. A Sandbox that
cannot be swept within a minute is logged and skipped. On a Sprite, run the Brain through
`bin/brain-service` (the Service command). There is one Brain Service per Sprite: before starting
the server, and again when it exits for any reason, the wrapper kills every readable process
carrying any `BRAIN_SERVICE_RUN`, not only its own run's (ssh clients), plus its user's leftover
Sandbox ControlMasters by their process title (`ssh: /tmp/ro-<hash> [mux]`; a live master would
also hold its Sandbox awake), so the runtime can restart the Service at once. Earlier runs matter because a
`services restart` can kill a wrapper before its cleanup while the old teardown still starts a
ControlMaster that the next run would share through the ControlPath (ticket 32 live run). The
ControlMaster rewrites its environ for its process title, so it is found by that title.

The routed spawner also stops the remote session when a process's scope closes;
the transport's own finalizer only ends the local ssh client. A disconnected
client or ssh's `255` is not proof that the Sandbox command stopped. Stops and
pid-file cleanup are bounded to five seconds; a failed local kill gets a
two-second exit-observation grace (the native spawner allows one second for
stdio to close after exit). Unknown remote outcomes keep the pid record and
emit a credential-safe warning so scope release or the next boot can retry.
`killLine` checks the recorded start time before signalling, including a
session whose leader exited while children remain. It distinguishes a
delivered signal, an empty/dead/reused session, a missing record and an unknown
outcome. A `255` waits for an in-flight stop to report before classification;
an early stop before this handle writes its pid file retains stock
requested-kill semantics, while a later stop after the handle forgot its own
record cannot relabel a chosen `255`. The contract includes an ssh-like client
Layer with a separate command lifetime; local/fake ssh alone cannot prove this.

Cleanup remains best effort: cancellation before the remote shell writes its
pid file can miss it, and there is no remote SIGKILL escalation for commands
that ignore SIGTERM (`forceKillAfter` applies only to the local client). A
delivered signal does not establish that such a command actually exited.

**Not exactly once.** The sweep stops _overlap_, not repetition. A tool call interrupted by a
crash may already have had side effects (a push, a migration, a deploy), and the resumed turn may
run it again or not, depending on the model. Kills are `SIGKILL`, so a command gets no chance to
clean up. Commands on a Sandbox the boot could not reach are not stopped. Holds are best effort
too: a runtime hold failure is retried on the next heartbeat, and a Brain that dies leaves its
lease to expire.

## How routing works

`src/seams.ts` is the composition root: it provides the seam Layers once, then `yield*`s each
replacement (an Effect that `yield*`s its own services and returns the `LayerNode` replacement)
for `createRoutes`. Every Location stays local; underneath, paths under a routed prefix go to its
Sandbox. The route table is `SandboxRouter` (state in a `Ref`; learned Project routes in
`ProjectRouteStore`, a JSON file or in memory).

Everything that reaches a Sandbox's host goes through `SandboxTransport`
(`routing/transport.ts`), a capability interface: `run` a shell line, the `terminal` program for
the Brain's pty, and `pull` a directory to the same path on the Brain. `SandboxTransports.layer`
does it over ssh (`ssh -T`, `ssh -tt`, rsync over ssh); `layerLocal` runs on this machine and
copies nothing. Callers never see ssh. `BrainProcess` holds the boot ID and the Brain's own
environment (read through Effect's `ConfigProvider`), so tests fix both.

| Replaced node                                | Module                                       | Behaviour                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CrossSpawnSpawner.node`                     | `routing/spawner.ts`                         | A process runs where its cwd is (git also by `-C`, `--git-dir`, `--work-tree`, `GIT_DIR`): `transport.run('<pid file>; cd; exec …')`. Kill signals the remote session; finished pid files (`/tmp/oc-spawn/<boot>-<id>`) are removed through the file backend in the Layer's scope. Piped commands are refused on a Sandbox.              |
| `FSUtil.node`                                | `routing/routed-fs.ts`                       | Stock `FSUtil.layer` on a routed FileSystem, plus the three methods that bypass it. Sandbox paths go to that Sandbox's `SandboxFiles` (below).                                                                                                                                                                                           |
| `Environment.node`                           | `routing/environment.ts`                     | Tool file operations per path; Sandbox paths get the local driver's semantics on `SandboxFiles`.                                                                                                                                                                                                                                         |
| `Watcher.nativeNode`                         | `routing/watcher.ts`                         | Routed watches use `SandboxFiles.watchTarget`, so config, `AGENTS.md` and plugins reload from the Sandbox.                                                                                                                                                                                                                               |
| `Project.node` (decorated)                   | `routing/project.ts`                         | Once a routed directory resolves to a Project ID, `snapshot/<id>` and `worktree/<id:6>` under the data directory route to the same Sandbox; learned IDs persist in `$XDG_STATE_HOME/opencode/remote-opencode/project-routes.json`. Two Sandboxes resolving to one Project ID fail loudly.                                                |
| `Pty.node`, `PersistentPty.node` (decorated) | `routing/pty.ts`                             | A terminal with a routed cwd runs the transport's `terminal` program (over ssh: `ssh -tt <host> 'cd …; exec "$SHELL" -l'`).                                                                                                                                                                                                              |
| `ConfigPluginSource.node` (decorated)        | `plugins/source.ts`, `mirror.ts`, `guard.ts` | Before each activation, `.opencode/`-style config directories and configured local plugin directories are pulled to the same path on the Brain (`PluginMirror` over `transport.pull`; over ssh `rsync --checksum --delete`) (never a whole Working copy), then every local plugin graph is scanned for direct host I/O and warned about. |

## Sandbox file backend

Every file operation on a Sandbox goes through one interface, `SandboxFiles`
(`../fs-agent/src/sandbox-files.ts`, re-exported by `src/files/sandbox-files.ts`): Effect's `FileSystem` plus `lstat`, `readDirectoryEntries`,
`scan` (FSUtil's `glob` semantics) and `watchTarget` (OpenCode's native watcher semantics). The
interface also fixes the error contract (node-shaped `PlatformError`s with errno on `cause`) and
forbids caching. A file backend is a `SandboxFileBackend` layer, `(sandbox) => SandboxFiles`;
how it reaches the Sandbox is its own business. `Seams.layer({ files })` takes it, so swapping
backends is a composition-root change; nothing else in the Brain knows which one runs.

| Backend                         | Module                                                                                            | Wiring                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentFileBackend` (production) | `files/agent.ts`, `files/sandbox-fs-agent.ts`, `../fs-agent/src/rpc.ts`, `../fs-agent/src/cli.ts` | `SandboxFsAgent` launches the pinned agent on the Sandbox (see below) and the backend speaks `SandboxFilesRpcs` (ndjson Effect RPC) on its stdio. The Brain never uploads the agent. Install and launch failures fail the calls in flight (not a silent socket-open retry); the client reconnects on its schedule and watches resubscribe. The connection closes 30 s after its last call (sleep policy above); `agentFileBackendWith` sets another idle time. |
| `LocalFileBackend`              | `../fs-agent/src/local.ts`                                                                        | This machine's disk. The agent serves exactly this, so a backend is tested by running the same contract against it.                                                                                                                                                                                                                                                                                                                                            |

### Fs agent install and launch

`SandboxFsAgent` (`files/sandbox-fs-agent.ts`) owns the agent on each Sandbox. The install
identity is the exact npm version the Brain pins (`dependencies` in `package.json`, read as
`pinnedFsAgent`): a fix ships as a new version even when the protocol is unchanged.

- `launch(sandbox, { stdin })` is one shell line: unless
  `~/.local/lib/remote-opencode/fs-agent/<version>/node_modules/.bin/remote-opencode-fs-agent`
  exists, `npm install` the package into a temporary directory beside it and rename that into
  place, then `exec node` the agent. Install failures exit 97 before `exec`
  (`FsAgentInstallError`). `launch` returns only after the agent's stderr startup report; an exit
  before it or another protocol version is `FsAgentLaunchError`.
- `install(sandbox)` is the same install without the launch, for base setup and Reset (ticket 37).
- Racing installers each finish with the complete install: a losing `mv` nests its copy inside
  the winner's directory, which the line then removes. Old versions stay; cleanup is deferred.
- Sandboxes need `npm` on the transport's PATH and registry access. The Sprite image has it as a
  mise shim (`/usr/local/share/mise/shims`); the deployed Sandbox also has its pinned Node in `~/.local/bin` (verified 2026-10-29: npm 11.20,
  registry install about 1 s). A fresh Sprite installed and launched the pin over ssh with only the
  image's `/.sprite/bin` Node 24.22/npm 12.0 (ticket 53 live smoke, 2026-11-05).
- `BRAIN_FS_AGENT_PACKAGE` replaces the `npm install` argument (not the version) with, for
  example, an `npm pack` tarball of the same version. Tests and the emitted-Brain harness use
  `test/fs-agent-package.ts`'s tarball and their own install roots, so they never hit the registry
  or the developer's home.

`test/sandbox-fs-agent.test.ts` is the contract over the local transport and the fake ssh.
`test/live/fs-agent.ts`, part of `test:live`, installs the registry package on a real Sandbox.

The Brain also imports the workspace fs agent's library entry, which imports its optional
`effect` peer. The Brain runtime is installed with `--prod`, where the agent's `effect`
devDependency is absent, so the root `pnpm-workspace.yaml` adds `effect` through a
`packageExtensions` dependency (`tooling/test/runtime-install.test.ts`); `check:versions` requires
it to equal the pinned Effect. This is workspace install
configuration only: it does not change the published fs agent 0.1.2 manifest that Sandboxes
install.

`test/sandbox-files.test.ts` is the interface contract; it runs against the local adapter, the RPC
adapter in process (`RpcTest`) and the agent over the local transport. A new backend joins that
list. `LocalFiles` watches with Effect's `FileSystem.watch`; `lstat` and typed directory entries
are the only `node:fs` use left (Effect's `FileSystem` has neither).

`plugins/runtime.ts` is the Node counterpart of OpenCode's Bun-only `ensurePluginRuntime()`: a
`module.registerHooks` resolver gives plugins outside the Brain's install the host's `effect`
and `@opencode/plugin`, and resolves `@remote-opencode/sandbox` to `src/sandbox-module.ts`, the
routed implementation of [the Sandbox package](../sandbox/README.md).

`fs: { fff: false }` stays off: fff is a native indexer of the Brain's own disk.

## Tests

```sh
mise exec -- pnpm --filter @remote-opencode/brain... build   # builds the pinned fs-agent/dist bundle and Brain dist/index.mjs
mise exec -- pnpm --filter @remote-opencode/brain test
```

Each seam has one contract suite run against every Layer: `transport.test.ts`
(`SandboxTransports.layer` and `spriteTransports` over the fake ssh, and `layerLocal`), `spawner.test.ts`,
`mirror.test.ts` (`layer`/`layerNoop`), `plugins.test.ts` (`PluginGuard.layer`/`layerTest`),
`routing.test.ts` (`SandboxRouter` over both `ProjectRouteStore` Layers) and
`sandbox-files.test.ts`. Tests provide Layers; they do not call constructors.
`brain-host-*.test.ts` (shared setup in `brain-host-fixture.ts`; one Brain per file, so they run in
parallel) boot the emitted Brain with a fake Sprite runtime socket serving the
keep-awake lease (`fake-keep-awake-socket.ts`)
and a fake OpenAI-compatible model (`fake-model.ts`, so real turns and `shell` tool calls run
offline): control RPC before any Project, the guard under global `-*` and Project `-brain.*`
(`guard`), reload failures and a mid-turn `brain.task` reload (`reload`), turn holds
(`turn-holds`) and a SIGKILL mid-command with the sweep (`crash`). The
Service wrapper's leftover kills need procfs, so `service-wrapper.test.ts` runs them on Linux only
(they skip on macOS, so a Mac run does not prove them). Because the real wrapper kills every
tagged run, run those tests on a disposable host only, never beside a live Brain: before each
wrapper launch they fail closed, naming the pids, when another readable process carries a
`BRAIN_SERVICE_RUN` they did not start. That check is a qualification, not a race-free guard.
`test/fake-ssh.ts` is an `ssh` (passed as `SandboxTransports.layer(() => ({ command }))`, or on
`PATH` for the emitted Brain) that records each host and remote line, then runs the line locally.
Only the ssh transport's own tests, the `SandboxFsAgent` contract and the emitted-Brain integration use it. `test/brain.test.ts` boots the emitted Brain with two git Projects routed to
`sbx-a`/`sbx-b` and checks auth, Project identity, shell coherence (edit → `fs.read` and
`vcs.diff` immediately), Project plugins with the routed Sandbox module and the guard warning,
default-directory worktrees, persisted Project routes, and that no call for one Project reaches
the other's Sandbox. The fake Sandboxes share this disk, so physical isolation and the no-copy
canary need real Sprites.

The live suite, `test/live/` (its own Vite config, never discovered by `pnpm test`), runs the
shared `@remote-opencode/sandbox` contract through the routed module, agent backend and ssh
transport against a real Sandbox, and installs the pinned fs agent there from the npm registry.
`network.ts` adds a 24-session burst (with and without a ControlMaster), a remote kill (255) and
the crash-cleanup sweep of a command whose client was SIGKILLed. Run it on a Brain-labelled
Sprite, over the internal network as the composition root reaches Sandboxes
(`test/live/transport.ts`), with the Brain-owned ssh state `SandboxProvisioner.layer` wrote:

```sh
BRAIN_LIVE_SANDBOX=sbx-… \
  BRAIN_LIVE_SSH_DIRECTORY=$XDG_STATE_HOME/opencode/remote-opencode/sandbox-ssh \
  pnpm --filter @remote-opencode/brain test:live
```

`test/live/sprites-internal.ts` is the resource-creating driver for all of that. Run
it from a developer machine against a disposable organisation, never one with a real Brain:
`mise exec -- fnox --no-daemon exec -- node brain/test/live/sprites-internal.ts` (reads
`SPRITES2_TOKEN`, never prints it). It creates `s2-t63-<random>-{brain,sbx}`, provisions the Sandbox
through `SandboxProvisioner.layer` with run-scoped labels and grant, copies the workspace (no state or
secrets) and the ssh state to the Brain Sprite, and runs `test:live` there. It then closes the
Brain's master and watches the Sandbox's API status go to sleep, times a wake from that and from
cold (after an API stop), checks that a fork regenerates its host key, then destroys every Sprite
and the grant it made, even on failure. Sleep is read from the API, not an in-Sandbox ticker: a
ticker started over ssh (`setsid nohup`) kept the Sandbox `running` for 90 s in two runs, while
without it the Sandbox went `warm` 30–40 s after the master closed.

Configure a fixture's sshd with `tooling/deploy/setup-sshd.sh`, which sets `PerSourcePenalties
no`: every internal-network connection comes from one address, so the image's default OpenSSH 10.2
penalties would refuse all ssh for 16 s after a burst, which shows up as a hang, not an error
([ticket 53](../.scratch/remote-opencode/issues/53-sandbox-fs-agent-install-and-launch.md#answer)).
Live suites that need an fs agent on the Sandbox must pass `pinnedFsAgent`; `agentBackend`'s
default tarball exists only locally. With ControlMaster, keep `ControlPath` short (for example
`/tmp/x-%C`); macOS rejects socket paths of 104 bytes or more.

OpenSSH exits 255 when the remote command dies by a signal; the Sandbox spawner turns that into
the stock `KilledBySignal` failure after its own kill.

### Project Secret live acceptance

`test:live:secrets` is a separate opt-in suite requiring **two distinct** Sandbox SSH aliases and
an absolute path to an isolated SSH config. It runs the real Project Secret service on the test
host (the Brain role) with production SSH and fs-agent capabilities against independent Sandbox
disks. It creates and cleans only owned temporary repositories and local test age identities;
the caller provisions and later destroys the two temporary Sprites. Their existing filesystem,
credentials and Connector configuration are not used as test data.

Run it on a Brain-labelled Sprite. Give each fixture the key-only sshd TCP service from
`tooling/deploy/setup-sshd.sh`, and point the isolated config's hosts at
`sshd--<name>.sprite.internal`, port 2222, with `BatchMode yes`. Keep fixture-only host-key and
connection options in this isolated config, not the User's ordinary SSH config. The locked
`sprite` account requires `UsePAM yes` even with password and keyboard-interactive authentication
disabled. Fresh Sprite shells need `$HOME/.local/bin:/.sprite/bin:/usr/local/share/mise/shims` on
PATH; the production transport adds it.

```sh
BRAIN_LIVE_SECRETS_A=sbx-your-fixture-a \
BRAIN_LIVE_SECRETS_B=sbx-your-fixture-b \
BRAIN_LIVE_SECRETS_SSH_CONFIG=/absolute/path/to/fixture-ssh-config \
mise exec -- pnpm --filter @remote-opencode/brain test:live:secrets
```

This checks independent same-name Secrets, encrypted remote commits/pushes, User-identity
decryption, removal isolation, no plaintext/private age identity in the owned remote repositories,
and no Working copy at those paths on the Brain. Its upstreams are bare Git repos on the Sandbox,
so this is **not** GitHub Connector acceptance, a production Worker/UI check, key provisioning or
runtime Secret injection. The ordinary one-Sandbox `test:live` command is unchanged.

## OpenCode internals audit

Re-check all of this before adopting another OpenCode release. The pin lives only in
`brain/package.json` (`@opencode/server`, with the other `@opencode/*` pins kept equal by
`tooling/check-versions.ts`); `OPENCODE_VERSION` and `BRAIN_HOST_VERSION` are derived from it at
build time, so bumping the pin also makes the loader refuse Brain plugin files built for the old
release.

Last audited at 2.1.2 against 2.0.32: typecheck and the full Brain suite pass; the set of core,
server, util and plugin source modules importing `fs`/`child_process` is unchanged; the
supervisor's `resolve` is unchanged apart from minifier renames; the snapshot/worktree path
shapes and `FSUtil`'s single `readDirectoryEntries` bypass are unchanged.

The 2.2.5 upgrade replaces `Watcher.node` rather than the now-private `Watcher.nativeNode`;
the routed service delegates Brain-local watches to the original node. The new OpenCode
`FileWatch` consumes the routed Watcher and FSUtil services.

Last audited at 2.4.3 (Effect 4.1.0) against 2.2.5: typecheck and the full suite pass. Effect
4.1 adds `FileSystem.readDirectoryEntries` (`File`/`Directory`/… types) and derives `glob` from
it, so the routed FileSystem routes `readDirectoryEntries` by path, and `FSUtil` no longer
bypasses its FileSystem there: only `scan` and `globUp` remain replaced, and `Glob.Options` now
carries `ignore`. `Environment.Interface` gained `id`, `local`, `available` and `path`; the Brain
returns `Environment.local(spawner)` with routed `files` (including the new `append`), keeping
`local: true`. Ripgrep therefore still spawns the Brain's resolved `rg` path through the routed
spawner, as in 2.2.5, so that absolute path must exist on Sandboxes (it does on the shared Sprite
image). Effect 4.1 command words and env values may be `Redacted`; the routed spawner and git
routing unwrap them, since the Sandbox process must receive the value. New raw `fs` imports in
core are Brain-home state only (`util/which` on Windows, Claude-agent session files, machine
identity, the persistent-pty daemon's `service.json`); the supervisor's `resolve`, snapshot and
worktree paths are unchanged.

Last audited at 2.5.0 (Effect 4.1.0, every `@opencode/*` 2.5.0 package pins Effect exactly 4.1.0)
against 2.4.3, comparing the installed dists and the upstream `v2.4.3...v2.5.0` source diff:
typecheck and the full suite pass with no Brain source change. `FSUtil` and `Global` are
unchanged. `Environment.Interface` gained `spawnToFile` (and `Options.caseInsensitive`);
`Environment.make` derives it from the driver's spawner when the driver has none, and the local
driver has none, so the Brain's `Environment.local(spawner)` gets a `spawnToFile` that runs `sh`
through the routed spawner. OpenCode's command runner only calls it for non-`local` environments;
ours stays `local: true`, so shell output is still captured on the Brain (`shell/capture.ts`,
`createLocalCapture`). `Pty.node` now also depends on `Environment.node` and `EnvironmentHost` and
refuses PTYs when the environment is not `local`; the Brain's `Pty.node.mapLayer` still applies.
`PersistentPty.Interface` dropped `write` and `getPipe`. `CrossSpawnSpawner` only adds a
`CaptureDeadline` reference (default 1 second, as before). `createRoutes` adds `Environments`,
`MachinesFlag`, `ServerHandoff` and the Code Mode snapshot nodes, none of which the Brain replaces.
`EffectFlock` only gained Windows `EPERM` handling: its staleness check still compares
`performance.timeOrigin + performance.now()` against file mtimes, so `src/flock.ts`'s
real-time decoration (ticket 60) is still needed. `RipgrepBinary` still prefers a system `rg` on
the Brain's `PATH`, then reads `OPENCODE_RIPGREP_PATH`, and moved its download from
`<global bin>/rg` to `<global bin>/ripgrep/15.1.0/rg`, so a Brain without a system `rg` would
send that new path to Sandboxes. Plugins gain `push` and `form` context APIs, and
`PluginModule.load` resolves npm specs for `plugin.use` policy checks. New raw `fs` imports in
core are Brain-home state only: database blob migrations, the private-executable installer
(`persistent-pty`, ripgrep) and local shell capture.

- **Entry points:** `@opencode/server/routes` `createRoutes(options, urls, replacements)`;
  `SessionRestart.Service.resumeSuspendedSessions`; `NodeHttpServer.make` as `ServerProcess` uses it.
  `ServerProcess.start` cannot take replacements, so the Brain reproduces its listen/continuity part,
  including `ServerFetch.middleware` (cross-site 403 and CORS for OpenCode's own origins such as
  the desktop app's `oc://renderer`); without it browser-based clients cannot reach the Brain.
- **Nodes and services:** `CrossSpawnSpawner.node`; `FSUtil.node`, `FSUtil.layer`,
  `FSUtil.FileSystemError`; `Environment.node`/`Service`, `makeFiles`, `makeLocalDriver`, `Failed`,
  `NotFound`, `WrongKind`; `EffectFlock.node` (decorated by `src/flock.ts`); `Watcher.node`/`Service`; `Project.node.mapLayer`
  (`resolve`); `FileSystem.node.mapLayer` (`list`/`find`, the project picker; its base layer
  resolves `Location.directory` with `realPath`, and `file.list` paths are relative to it);
  `Pty.node.mapLayer`; `PersistentPty.node.mapLayer` (new since 2.0.29: Session
  terminals through the `opencode-pty` daemon); `ConfigPluginSource.node.mapLayer`; `Location.Service`;
  `Config.Service.entries`; `Host.resolve`; `LayerNode.compile`; `makeLocationNode`; `Global.Path`.
- **Brain plugins:** `SdkPlugins.Service.register` (re-registering an ID keeps its place and
  restarts it and every later plugin); `Session.Service.active`; the supervisor's `resolve`
  selector rule (copied as `selects` in `brain-plugins/guard.ts`) and its "`add` of a known ID
  re-enables it"; the registry re-running the previous version when a setup fails; the
  `session.execution.{started,succeeded,failed,interrupted}` events reaching the `BRAIN_DIRECTORY`
  instance from every Location.
- **Untyped assumptions (picker):** the server's Location middleware reads `location[directory]`
  and then `x-opencode-directory`, else `process.cwd()` (`requestDirectory` copies the first two);
  a location node's layer context contains `Location.Service`; the stock picker lists absolute
  paths against the default Location and opens a folder with `file.list(".")` and `location.get`
  in that Location.
- **Untyped assumptions:** `FSUtil.layer` bypasses its FileSystem only in `scan` and `globUp`; `glob` stays at FSUtil's version (13.0.5, bundled into the agent), and any
  other backend's `scan` must match it; git
  spawns use the worktree cwd or path flags; the snapshot store is
  `data/snapshot/<projectID>/<hash>` and default worktrees `data/worktree/<projectID:6>/`;
  `Environment` with a `workspaceID` is not supported (no Session is placed in a Workspace).
- **Node plugin loading:** on Node, `ensurePluginRuntime()` returns `{}` and plugin imports use
  normal resolution, hence the Brain's own resolve hook. `prepareSource` (registerHooks) and
  `core/plugin/module.ts` read the Brain's disk, hence the mirror.
- **Known Brain-side I/O (by design or leak):** shell output files (`data/shell/<projectID>`) are
  written on the Brain from the remote process's stdout; `shell/select.ts` resolves the shell path
  on the Brain, so that path must also exist on Sandboxes; `plugin/vcs/git.ts` untracked batch
  uses Brain `lstat`/tmp files and falls back to per-file git when the files are absent;
  `fff` and the native watcher are Brain-only (fff is disabled, routed watches replaced).
- **Any new raw `node:fs`, native module or pty spawn in core leaks to the Brain silently.** The
  Brain holding no copy of any Working copy (only plugin mirrors) is the canary.
