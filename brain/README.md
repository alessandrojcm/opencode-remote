# Brain

`@remote-opencode/brain` embeds unforked OpenCode on Node and routes every Project operation to
that Project's Sandbox Sprite ([ADR 0004](../docs/adr/0004-embedded-opencode-with-path-routed-seams.md)).
The Brain holds Sessions and credentials; it never holds a Working copy.

## Running

```sh
mise exec -- pnpm run build                      # builds contracts, sandbox, then brain/dist
BRAIN_PASSWORD=… BRAIN_ROUTES=routes.json \
  mise exec -- node brain/dist/index.mjs
```

| Variable                                 | Meaning                                                                        |
| ---------------------------------------- | ------------------------------------------------------------------------------ |
| `BRAIN_PASSWORD` / `BRAIN_PASSWORD_FILE` | Required. OpenCode Basic-auth password (user `opencode`).                      |
| `BRAIN_ROUTES`                           | JSON file of provisioned Sandbox routes (below). Without it nothing is routed. |
| `PORT`, `BRAIN_HOSTNAME`                 | Listen address; defaults `4096`, `127.0.0.1`. `PORT=0` picks a free port.      |
| `XDG_*_HOME`                             | OpenCode's data, state, config and cache roots, as for stock OpenCode.         |

Sessions persist in `$XDG_DATA_HOME/opencode/opencode.db`, as with `opencode serve`
(`createRoutes` without `database.path` would keep them in memory).

`GET /healthz` is unauthenticated; every other path is OpenCode's own API behind the password.
The server prints `Brain listening at <url>` once routes are built, then resumes Sessions whose
execution claim was never released (OpenCode's restart continuity).

```json
{
  "sandboxes": {
    "sbx-hono": { "ssh": { "host": "sbx-hono", "options": ["-o", "BatchMode=yes"] } }
  },
  "routes": [{ "prefix": "/projects/honojs/hono", "sandbox": "sbx-hono" }]
}
```

Routes stand in for Project records until ticket 37's Project creation owns them; do not add a
second lifecycle here. Each Sandbox is reached through `SandboxTransports.layer`, ssh to
`<host>`; the ControlMaster and `sprite proxy` ProxyCommand belong to the Brain's ssh
configuration (base setup), not to this package. A top-level `"pluginMirror": "none"` marks a
local fixture whose Sandboxes share the Brain's disk: the composition root then provides
`PluginMirror.layerNoop` instead of copying (mirroring a directory onto itself retriggers its
watches). The default is `"copy"`. Settings are read with Effect `Config` (`brainConfig` in
`src/config.ts`); a missing password or bad routes file fails with `BrainConfigError`.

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
(`src/files/sandbox-files.ts`): Effect's `FileSystem` plus `lstat`, `readDirectoryEntries`,
`scan` (FSUtil's `glob` semantics) and `watchTarget` (OpenCode's native watcher semantics). The
interface also fixes the error contract (node-shaped `PlatformError`s with errno on `cause`) and
forbids caching. A file backend is a `SandboxFileBackend` layer, `(sandbox) => SandboxFiles`;
how it reaches the Sandbox is its own business. `Seams.layer({ files })` takes it, so swapping
backends is a composition-root change; nothing else in the Brain knows which one runs.

| Backend                                 | Module                                                | Wiring                                                                                                                                                                                                                                                                                                      |
| --------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `agentFileBackend(bundle)` (production) | `files/agent.ts`, `files/rpc.ts`, `files/fs-agent.ts` | Uploads the bundled agent (Effect included, so the Sandbox needs only `node`) content-addressed to `/tmp/oc-fs-agent-<hash>.mjs`, runs it over the Sandbox's transport, and speaks `SandboxFilesRpcs` (ndjson Effect RPC) on its stdio. The client reconnects, re-uploading if needed; watches resubscribe. |
| `LocalFileBackend`                      | `files/local.ts`                                      | This machine's disk. The agent serves exactly this, so a backend is tested by running the same contract against it.                                                                                                                                                                                         |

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
mise exec -- pnpm --filter @remote-opencode/brain build   # tests read dist/fs-agent.mjs and dist/index.mjs
mise exec -- pnpm --filter @remote-opencode/brain test
```

Each seam has one contract suite run against every Layer: `transport.test.ts`
(`SandboxTransports.layer` over the fake ssh and `layerLocal`), `spawner.test.ts`,
`mirror.test.ts` (`layer`/`layerNoop`), `plugins.test.ts` (`PluginGuard.layer`/`layerTest`),
`routing.test.ts` (`SandboxRouter` over both `ProjectRouteStore` Layers) and
`sandbox-files.test.ts`. Tests provide Layers; they do not call constructors.
`test/fake-ssh.ts` is an `ssh` (passed as `SandboxTransports.layer(() => ({ command }))`, or on
`PATH` for the emitted Brain) that records each host and remote line, then runs the line locally.
Only the ssh transport's own tests and the emitted-Brain integration use it. `test/brain.test.ts` boots the emitted Brain with two git Projects routed to
`sbx-a`/`sbx-b` and checks auth, Project identity, shell coherence (edit → `fs.read` and
`vcs.diff` immediately), Project plugins with the routed Sandbox module and the guard warning,
default-directory worktrees, persisted Project routes, and that no call for one Project reaches
the other's Sandbox. The fake Sandboxes share this disk, so physical isolation and the no-copy
canary need real Sprites.

The live suite, `test/live/` (its own Vite config, never discovered by `pnpm test`), runs the
shared `@remote-opencode/sandbox` contract through the routed module, agent backend and ssh
transport against a real Sandbox. Run it on a host whose ssh config reaches the Sandbox by name:

```sh
BRAIN_LIVE_SANDBOX=sbx-… mise exec -- pnpm --filter @remote-opencode/brain test:live
```

The ticket 31 live run (`.scratch/remote-opencode/issues/31-routed-brain-runtime.md`, Answer)
records the rest of the real-Sprite checks. OpenSSH exits 255 when the remote command dies by a
signal; the Sandbox spawner turns that into the stock `KilledBySignal` failure after its own kill.

## OpenCode 2.0.32 internals audit

Re-check all of this before adopting another OpenCode release.

- **Entry points:** `@opencode/server/routes` `createRoutes(options, urls, replacements)`;
  `SessionRestart.Service.resumeSuspendedSessions`; `NodeHttpServer.make` as `ServerProcess` uses it.
  `ServerProcess.start` cannot take replacements, so the Brain reproduces its listen/continuity part.
- **Nodes and services:** `CrossSpawnSpawner.node`; `FSUtil.node`, `FSUtil.layer`,
  `FSUtil.FileSystemError`; `Environment.node`/`Service`, `makeFiles`, `makeLocalDriver`, `Failed`,
  `NotFound`, `WrongKind`; `Watcher.nativeNode`/`nativeLayer`/`Native`; `Project.node.mapLayer`
  (`resolve`); `Pty.node.mapLayer`; `PersistentPty.node.mapLayer` (new since 2.0.29: Session
  terminals through the `opencode-pty` daemon); `ConfigPluginSource.node.mapLayer`; `Location.Service`;
  `Config.Service.entries`; `Host.resolve`; `LayerNode.compile`; `makeLocationNode`; `Global.Path`.
- **Untyped assumptions:** `FSUtil.layer` bypasses its FileSystem only in `readDirectoryEntries`,
  `scan` and `globUp`; `glob` stays at FSUtil's version (13.0.5, bundled into the agent), and any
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
