# Brain and per-Project Sandboxes

Type: grilling
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

The User's diagram (2026-10-12) splits the single Sprite into a long-lived **brain** Sprite running the one OpenCode server, plus one disposable Sprite per Project that the agent can break, reset or recreate without fear. A Cloudflare control plane (Svelte PWA) is the only client of the brain. It creates Projects (cloning), handles GitHub, owns Blueprints, adds UI and controls Sprites. The plugins and skills repositories on GitHub feed the brain. The brain's SQLite lives outside the Sprite so it survives. OpenCode snapshots are integrated with Sprite checkpoints.

This touches the hard constraint "one Sprite runs one `opencode serve` … holds every Project", and the fog items "One Sprite or one per Project", "Previewing dev servers from the phone" and "Checkpoints in the UI". Settle:

- how the brain's tools reach a Project's environment;
- what a teardown keeps and who may trigger one;
- where durable state lives (SQLite, Customizations, Blueprints);
- how a dev server on a Sandbox is reached from the phone, and whether OpenTunnel or Fly's `sprites-opencode-plugin` helps;
- whether only the control plane can reach the brain;
- how OpenCode snapshots and Sprite checkpoints relate;
- what changes on the map.

## Comments

- Facts gathered 2026-10-12 (Fly docs fetched that day; OpenCode V2 source at `46172108`):
  - **No Fly Volumes on Sprites.** Create takes only `name` and `url_settings` (`/v1/sprites` in the [OpenAPI](https://docs.fly.io/sprites/api/openapi.json)), with no volume, image, template or create-from-checkpoint. The disk is real ext4 that syncs continuously to durable object storage, and "SQLite works in every mode" ([lifecycle](https://docs.fly.io/sprites/concepts/lifecycle.md)). Only destroying the Sprite loses it. An off-Sprite copy means Litestream or a backup to Tigris or R2.
  - **Checkpoints** are copy-on-write, fast and non-interrupting. A restore replaces the writable overlay, restarts the environment and ends active sessions. The last five are mounted read-only at `/.sprite/checkpoints/`. Automatic `auto-` checkpoints exist. Code inside the Sprite can create and restore its own checkpoints with `sprite-env checkpoints …` ([checkpoints](https://docs.fly.io/sprites/concepts/checkpoints.md)). Restoring the brain's checkpoint would roll back OpenCode's own database.
  - **OpenCode snapshots** are a shadow Git repository at `<data>/snapshot/<projectID>/<hash(worktree)>`, run with local Git against the local worktree (`packages/core/src/snapshot.ts:96`). They are a different layer from Sprite checkpoints: per-step code undo, not an environment save point.
  - **URL:** one HTTP port per Sprite. Only one Service can set `--http-port`; a second gets `409`. A request to the URL wakes the Sprite and starts that Service ([services](https://docs.fly.io/sprites/concepts/services.md)). Auth is `sprite` (org members by browser login, or `Authorization: Bearer <org token>`) or `public`. `private_access` is `admins` or `organization`. There is no other scoping ([networking](https://docs.fly.io/sprites/concepts/networking.md), OpenAPI `UrlSettings`). A WebSocket TCP proxy reaches any port: `wss://api.sprites.dev/v1/sprites/{name}/proxy`.
  - **Egress policy** is a DNS allowlist set from outside the Sprite and read-only inside it. With a policy in force, private IPs are always blocked. There's no documented private network between Sprites.
  - **Tokens:** org tokens reach every Sprite (URL, exec, destroy). Restricted tokens (a Sprite-name prefix plus a creation cap) are documented only for the remote MCP OAuth consent ([remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md)). Whether a scoped API token can be minted for headless use is UNVERIFIED. **Connectors** keep provider tokens (GitHub OAuth, custom API, managed OpenRouter) in the org and admit Sprites by name prefix and labels, with path allow and block lists. The gateway recognises the calling Sprite by Fly's request signature, so the Sprite holds no token ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)). Whether it carries `git` smart-HTTP is UNVERIFIED.
  - **Fly's `sprites-opencode-plugin`** connects to the hosted MCP server at `sprites.dev/mcp` and adds guidance and approval guards for destroy, restore and network-policy writes. "OpenCode continues to run outside the Sprite"; remote work goes through `sprites_exec`, `sprites_file_*`, `sprites_service_*`, `sprites_checkpoint_*` and `sprites_policy_network_*`. Auth is OpenCode's browser OAuth (a localhost callback), or `oauth: false` with a header credential ([README](https://github.com/superfly/sprites-opencode-plugin)).
  - **"OpenCode tunnel"** is OpenTunnel (`@opentunnel/client` 0.4.0), behind `opencode service set remote true` and `opencode pair --remote` (`packages/cli/src/services/remote-tunnel.ts`). It gives a public `https://<route>.<tunnel>.opentunnel.xyz` with TLS end to end. Per [opentunnel.xyz](https://opentunnel.xyz/), "anyone with your url can reach your services", and route names are not authentication. The client holds an outbound connection, so it can't wake a paused Sprite, and a pause drops it (inferred from the lifecycle docs, UNVERIFIED by test). There was an opentunnel.xyz outage ([#54624](https://github.com/anomalyco/opencode/issues/54624)).
  - **OpenCode remote-execution seams:**
    - The Workspace driver (`packages/core/src/workspace/driver.ts`) can only be registered through the SDK embedding (`workspaceProviders`, `packages/sdk/src/internal/host.ts:21`). Plugins and `opencode serve` can't register one, and the default registry is empty. Restart continuity runs only when a `lifecycle` is passed (`packages/server/src/process.ts:107`).
    - A plugin can rewrite every Shell command before it spawns, through `shell.hook("create.before")` with mutable `command`, `cwd`, `shell` and `env` (`packages/plugin/src/effect/shell.ts`, triggered at `packages/core/src/shell.ts:274`). The shell tool goes through it.
    - read, edit, glob, grep, snapshots and Vcs still act on the files local to the server.
- Facts added 2026-10-12 after the User asked about [anomalyco/opentunnel](https://github.com/anomalyco/opentunnel) (commit `4b066b2`) and the SDK:
  - **OpenTunnel** is the OpenCode team's hosted relay at `opentunnel.xyz`, and it is what `opencode pair --remote` uses.
    - `opentunnel route add 3000` gives `https://<random-16>.<id>.opentunnel.xyz`. One tunnel per machine carries many routes, and TLS passes through raw, so WebSockets and HMR work.
    - It has no access control. The README says a route name "is not authentication: anyone with the URL can reach the target", and the target sees a loopback peer and a `Host` the visitor chose (`docs/trust-boundary.md`).
    - The client keeps an outbound bridge alive with heartbeat pings (`docs/protocol.md`). The relay resets a connection after 15 min with no traffic (`CONNECTION_IDLE_TIMEOUT_MS`, `docs/server.md`).
    - It can't wake a paused Sprite. Whether its pings keep a Sprite awake is UNVERIFIED.
    - A self-hosted relay needs the Rust server, MySQL and ACME DNS-01 on a domain you own.
  - **The SDK** (`@opencode/sdk` 2.0.26) uses the same router as `opencode serve`: `createEmbeddedRoutes` and `createRoutes` both call `makeRoutes` (`packages/server/src/routes.ts:80-105`).
    - At startup it resumes suspended Sessions, as `serve --service` does (`packages/sdk/src/internal/host.ts`, compare `packages/server/src/process.ts:236-242`).
    - `workspaceProviders` exists only in the Effect API. The Promise `CreateOptions` omits it (`packages/sdk/src/promise.ts:21`).
    - It opens no listener and has no password, and its database defaults to `:memory:`. The public Effect interface exposes a typed client, `sessions.create` and `workspace.create/provision/destroy`, but not the HTTP handler.
    - Serving the API over the network therefore takes your own routes, or a small host built from `@opencode/server/routes` (`createRoutes` accepts overrides; the package exports `./*`) plus a Bun listener.
  - **Gaps the SDK doesn't close:**
    - A Workspace driver is only a process spawner plus optional file operations (`packages/core/src/environment/driver.ts`).
    - The public API can't name a Location placed on a Workspace, because `Location.PublicRef` omits `workspaceID` (`packages/schema/src/location.ts:14`).
    - Snapshots run local Git on the brain's copy of the directory, so per-step revert in a Sandbox Session is probably broken (UNVERIFIED).
    - durable-runners 41 found that `Workspace.connect` drops the driver's file overrides, so every file operation becomes a remote exec.
- **What the SDK adds over `opencode serve` plus plugins** (checked 2026-10-12):
  - **Plugins can already** add, update or remove any tool, including replacing a built-in tool's `execute` (`tool.transform`, `ToolEditor.update`, `packages/plugin/src/effect/tool.ts`; `Tool.Info.execute` is in `packages/schema/src/tool.ts:99`).
    - `tool.hook("execute.before")` can rewrite a call's `tool` and `input`, and `shell.hook("create.before")` can rewrite any command.
    - `vcs.transform` can add a VCS provider (info, status, diff, branches), and `worktree.transform` can add a worktree strategy.
    - `rpc.register` can add endpoints with events, and plugins also get permission and session hooks.
  - **Only the SDK** can register Workspace drivers (`workspaceProviders`). Core then calls the driver's `create`, `connect`, `suspendForIdle` and `destroy` for you.
  - **Only the SDK** can replace internal services through `embed.overrides` (LayerNode replacements, an internal API pinned to an exact version). That includes Snapshot (per-step undo and revert), Pty (terminal), FileSystem and FileSystemSearch (the file browser endpoints), the file watcher, ShellSelect and RipgrepBinary.
  - **Neither** moves Project instruction and config discovery (`AGENTS.md`, `.opencode/`), LSP or formatters off the server's disk (durable-runners 27: that needs an upstream `ConfigSource`).
  - The control plane can serve a Sandbox's terminal and file browser straight from the Sprites API (TTY exec WebSocket, `/fs/*`), without OpenCode.
- Facts added 2026-10-12:
  - Project config discovery, `AGENTS.md` lookup and Project identity all read the server's own disk through `FSUtil`, even for a Location placed on a Workspace (`packages/core/src/config/discovery.ts:24-36`, `packages/core/src/config/plugin/instruction.ts:27-58`, `packages/core/src/project.ts:101`). With the SDK route, the brain still needs a checkout of the repo.
  - **Correction:** V2 has no LSP runtime yet ("TODO: Add LSP notification and diagnostics after LSP runtime exists", `packages/core/src/tool/plugin/edit.ts:107`). Earlier comments listed LSP among the features that act on local files.
- User, 2026-10-12: "to make my design possible we do need the SDK". This holds only if the working copy lives in the Sandbox Sprite and per-step revert must work there. Confirmation was asked in round 1b.
- Round 1b answers (User, 2026-10-12):
  - **Q1:** a reset always commits and pushes the agent's work in progress to a Session branch first, then rebuilds and checks that branch out again. A discard needs the User's explicit choice.
  - **Q2:** per-step revert ("revert to this message") is a must on Sandbox files.
  - The User asked whether OpenCode can't fully work on a remote machine, and whether a replaced Workspace driver could make every file remote.
- Facts added 2026-10-12, on which services a Workspace driver reaches:
  - The driver feeds only the per-Location `Environment` service (processes and file operations, `packages/core/src/environment/environment.ts`). Tools, Shell and ripgrep go through it; ripgrep's `deps` include `Environment.node` (`packages/core/src/ripgrep.ts:275`).
  - These bypass it and use `FSUtil` and local Git on the server's disk:
    - Snapshot (`packages/core/src/snapshot.ts:222`)
    - FileSystem, the file browser API (`packages/core/src/filesystem.ts:222`)
    - Vcs (`packages/core/src/vcs.ts:259`); a plugin can replace it with `vcs.transform`
    - Pty (`packages/core/src/pty.ts:320`)
    - Config and `AGENTS.md` discovery
    - Project identity, a global node (`packages/core/src/project.ts:386`; Git is also global, `packages/core/src/git.ts:1292`)
  - Project plugins are imported by Bun from a local file.
  - **Correction to the durable-runners 41 finding:** current source honours a driver's file `overrides` (`...environment.overrides`, `packages/core/src/workspace.ts:174`), so a driver can use the Sprites `/fs/*` API instead of one exec per file operation.
  - Fly documents mounting a Sprite with SSHFS: `sshd` runs as a Sprite Service and the client uses `ProxyCommand="sprite proxy -s %h -W 22"` with `-o reconnect,ServerAliveInterval=15` ([working with Sprites](https://docs.fly.io/sprites/working-with-sprites.md#mounting-filesystem-locally)). FUSE on the brain Sprite is UNVERIFIED.
- The User proposed a hybrid on 2026-10-12: route (a), the SSHFS mount, under an SDK host with the native profile, so OpenCode stays vanilla while services remain replaceable. Facts:
  - On Bun, the SDK host loads plugins from disk exactly as `opencode serve` does. The plugin source is chosen by the `bun` export condition (`packages/plugin/package.json` `#plugin-source`, used by `packages/core/src/plugin/module.ts:40`).
  - The SDK host doesn't serve the stock web app. The CLI adds it as a transform (`WebUi.handler()`, `packages/cli/src/server-process.ts:92`).
  - `ServerProcess.start` (`@opencode/server/process`) accepts a transform and a lifecycle but no overrides. A host that needs overrides builds on `createRoutes` plus its own listener.
  - Both hosts share the router, database schema and config directories. Switching hosts later should therefore keep Sessions and Customizations when both point at the same files (UNVERIFIED: the prototype should check the database path).
- Round 1c answers (User, 2026-10-12):
  - **Q9:** prototype the hybrid now: an SDK host from day one (native profile, no driver, no overrides) plus the SSHFS mount and a plugin that sends shell commands to the Sandbox. The User declined the recommendation to start on `opencode serve`.
  - **Q8:** accepted, since the host is the SDK from the start.
  - Graduated: [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md). Q3–Q7 are still open.
- The SDK docs ([opencode.ai/v2/docs/build/sdk](https://opencode.ai/v2/docs/build/sdk/), source in `services/www/src/docs/content/build/sdk/`) describe three ways to build on OpenCode:
  - **Extend:** plugins.
  - **Run it as a server:** `@opencode/client` against `opencode serve`.
  - **Embed:** the SDK, which "opens no HTTP listener".

  The documented SDK surface is `create`, the generated client, `sessions`, `events`, worktrees and plugins. `workspaceProviders`, `embed.overrides` and `@opencode/server/*` (`createRoutes`, `ServerProcess.start`) are absent from the docs, which makes them undocumented internals. The documented SDK therefore adds nothing to the hybrid over `opencode serve` plus plugins, and serving its API over the network requires the undocumented server package.
- **Accepted design (User, 2026-10-12)**, built from documented interfaces only. It supersedes the SDK-host answers to Q8, Q9 and Q10 in round 1c.
  - **Brain:** one Fly Sprite runs unchanged `opencode serve --service` as a Sprite Service and holds every Session and global Customization. Only the control plane holds the token that reaches its private URL.
  - **Sandbox:** one Sprite per Project holds that Project's working copy and toolchain, and runs `sshd` as a Sprite Service.
  - **Mount:** the brain mounts the Sandbox's project directory over SSHFS through `sprite proxy` at the same path, e.g. `/projects/<owner>/<repo>`. OpenCode's native tools, per-step revert, diffs, `AGENTS.md` and Project plugins therefore act on ordinary local paths.
  - **Commands:** a global plugin on the documented shell hook `create.before` rewrites every Shell command to run in the Sandbox over SSH, in the same directory.
  - **Previews:** the Sandbox's own Sprite URL serves its dev server. OpenTunnel is only for deliberately public sharing.
  - **Reset** (Q1): commit the work in progress and push it to a Session branch, rebuild the Sandbox, check the branch out again, and remount.
  - **No SDK:** it's documented for embedding with no listener, and `workspaceProviders` and the service overrides are undocumented. Revisit only if [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) shows the mount can't work.
  - Still open: Q3–Q7, the glossary (proposed: Working copy, Sandbox, Brain, Control plane), and the token model for the brain.

## Answer

Resolved 2026-10-12 on the design the User accepted (the last comment above). Q1 and Q2 are decided. The User chose to graduate Q3–Q7 into their own tickets rather than grill them here.

- **Brain:** one Sprite runs unchanged `opencode serve --service` as a Sprite Service, and holds every Session and global Customization. In shape B, only the control plane holds the token that reaches its private URL.
- **Sandbox:** a Sprite per Project holds that Project's working copy and toolchain, and runs `sshd` as a Sprite Service. [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md) may change this to one per Session.
- **Mount:** the brain mounts the Sandbox's project directory over SSHFS through `sprite proxy`, at the same path on both, e.g. `/projects/<owner>/<repo>`. OpenCode's native tools, per-step revert, diffs, `AGENTS.md` and Project plugins therefore act on ordinary local paths.
- **Commands:** a global plugin on the documented shell hook `create.before` runs every Shell command in the Sandbox over SSH, in the same directory. `git push`, `gh` and dev servers therefore run in the Sandbox.
  - OpenCode's terminal (Pty) spawns locally through `bun-pty` and doesn't pass through the shell hook (`packages/core/src/pty.ts:183`), so it runs on the brain.
- **Previews:** the Sandbox's own Sprite URL serves its dev server. OpenTunnel is only for deliberately public sharing: it has no access control and can't wake a paused Sprite.
- **Durable state:** Sprites have no Fly Volumes. The brain's disk syncs continuously to object storage and survives everything except destroying the Sprite.
  - OpenCode snapshots give per-step undo on the mounted working copy.
  - Sprite checkpoints are environment save points.
  - Restoring the brain's checkpoint would roll back OpenCode's own database.
- **Q1, reset:** commit the work in progress and push it to a Session branch, rebuild the Sandbox, check the branch out again, and remount. Discarding the work needs the User's explicit choice.
- **Q2:** per-step revert ("revert to this message") must work on Sandbox files. The mount gives it without replacing OpenCode's Snapshot service.
- **Documented interfaces only, no SDK host.**
  - The SDK is documented for embedding and opens no listener. `workspaceProviders`, `embed.overrides` and `@opencode/server/*` are undocumented.
  - This supersedes the SDK-host answers in round 1c (Q8–Q10).
  - The SDK Workspace driver comes back only if [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) shows the mount can't work. It's in the map's fog.
- **Graduated:**
  - Q3 (one Sandbox per Project or per Session) and Q4 (who may reset or destroy one) → [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md).
  - Q5 (who opens previews, and whether a link wakes the Sandbox) → [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md).
  - Q6 (whether Sessions survive destroying the brain) → [Credentials and rebuild](04-credentials-and-rebuild.md), in its rebuild item.
  - Q7 (one config repo, and whether the agent pushes to `main`) → [Config repo for Customizations and Blueprints](13-config-repo.md).
  - The brain's Sprites token model → [Credentials and rebuild](04-credentials-and-rebuild.md), after [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md).
  - The glossary (Working copy, Sandbox, Brain, Control plane) → [Glossary and pivot ADR](03-glossary-and-pivot-adr.md).
  - Measurements → [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md).
- **Map:** rewritten around the brain and Sandbox split. [Fly-only proof of concept](02-fly-only-poc.md), the tickets from [Glossary and pivot ADR](03-glossary-and-pivot-adr.md) to [Web Push from the Sprite](07-web-push-from-the-sprite.md), and [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) were re-scoped; each one's Comments say how.
