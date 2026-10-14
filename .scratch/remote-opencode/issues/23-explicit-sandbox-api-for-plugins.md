# Explicit Sandbox API for Project plugins

Type: prototype
Status: open
Blocked by: none
Map: [../map.md](../map.md)
Prototype: continue on branch `spike/path-routed-seams` (worktree `.worktrees/path-routed-seams`, code in `sprite/seams/`)

## Question

Under [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), OpenCode's own I/O reaches each Project's Sandbox through routed seams ([Path-routed host seams](22-path-routed-host-seams.md)). Project plugin *code* still runs in the Brain's process. The V2 plugin API offers no file or process API:
- `ctx.shell` only hooks shell creation;
- a tool's `execute` context carries only IDs and `progress`.

So a plugin that does real work on the Project uses `node:fs`, `Bun.spawn`, `Bun.$` or `Bun.file` directly, and those reach the Brain:
- reads and spawns in the Project fail with ENOENT;
- spawns without a cwd run on the Brain;
- writes are lost.

The User (2026-10-14) rejected patching those runtime APIs as a hack. They chose an **explicit API that says "this is running on a remote machine"**. A plugin host on the Sandbox, proxying the plugin API over RPC, remains a fallback if third-party plugins must work unchanged. It isn't a documented OpenCode interface.

**Can a small, explicit Sandbox module give Project plugins correct file and process access on the Sandbox, and stay portable to stock OpenCode?**

## Design to prototype

- **The module.** A plugin does `import { sandbox } from "<name>"`, for example `@remote-opencode/sandbox`:
  - `sandbox(ctx.location.directory)` returns `{ remote: boolean, read, write, list, stat, exec }`;
  - `exec(argv | command, { cwd, env, stdin, signal })` streams stdout and stderr and resolves with the exit code.
- **Routed implementation (our server).** Build it on the seams that already exist:
  - files go through the fs agent client (`agent-client.ts`, `remote-fs.ts`);
  - processes go through `makeRoutedSpawner` (`spawner.ts`);
  - routing comes from `makeRouter` (`route.ts`).
  A path that isn't routed uses the local implementation, so Brain paths (for example a Config repo) keep working.
- **Delivery.** Our server provides the module to plugins the way `@opencode/plugin/runtime` provides `effect` and `@opencode/plugin`: `Bun.plugin({ setup(build) { build.module("<name>", () => ({ exports, loader: "object" })) } })`. `Bun.plugin` is documented Bun API. Register it next to `ensurePluginRuntime()` in `server.ts`. Check that `prepareSource` (in `@opencode/plugin/source.bun.ts`) doesn't track it as a missing package. It skips specifiers for which `provides()` is true, but that only knows OpenCode's own two modules.
- **Portability.** Publish the same name as a package whose default implementation is plain local `node:fs` and `child_process`, with `remote: false`. A plugin written against it then runs unchanged under stock OpenCode.
- **Guardrail.** At plugin load, scan the plugin's imports (`Bun.Transpiler.scan`, as OpenCode's `prepareSource` already does) for `node:fs`, `fs`, `node:child_process`, `Bun.$` and `Bun.spawn`. Log a warning naming the plugin. Optionally surface it in `/api/plugin`. A good place is the `ConfigPluginSource` decoration in `plugins.ts`, which already sees every target before activation.
- **MCP.** Check the documented alternative too: a stdio MCP server configured in the Project spawns through the Location's `Environment` with cwd set to the Project (`core/mcp/stdio.ts`, `core/mcp/client.ts`). It should therefore already run on the Sandbox through the routed spawner. This is unverified so far.

## Steps

1. The module, routed and local, with unit tests at the same seams as the existing ones: a local fs agent and a fake `ssh` on `PATH` (see `spawner.test.ts` and `plugin-mirror.test.ts`).
2. A probe Project plugin on `sbx-hono-2`. Its tool reads `package.json`, runs `git rev-parse HEAD` and `node -v` through `exec`, and writes a file into the Project. Prove each one happens on the Sandbox, and that the write survives the next mirror sync. Also add a second probe that uses `node:fs` directly, and confirm the guardrail flags it.
3. A stdio MCP server in the Project's `opencode.jsonc`, for example a tiny node script that reports `hostname` and `process.cwd()`. Show it runs on the Sandbox, and what happens to it when the ssh connection drops.
4. Verdict: is the explicit module enough for the User's Project plugins? Does the plugin host on the Sandbox need specifying?

## Setup and gotchas

- **Brain:** Sprite `opencode`. The server lives in `~/spike-seams` (copy `sprite/seams/` there without `node_modules`, then `bun install && bun run build:agent`). Start it with `bash ~/spike-seams/run.sh` in a herdr pane (port 8092; XDG dirs and password in `~/spike-seams-xdg`). Drive it with `~/spike-seams/oc.sh` (`session`, `prompt`, `shell`, `stats [reset]`, `recent`, `get`/`post`/`delete`). `docs/agents/sprite-poc-spike.md` has more. The stock `opencode serve` on 8080 stays untouched.
- **Sandbox:** `sbx-hono-2`, with `honojs/hono` at `/projects/honojs/hono`, clean at `552ea024`. The probe fixtures are ignored by git via `info/exclude`:
  - `.opencode/agents/probe.md`;
  - `.opencode/plugins/project-probe.ts` and `seams-probe.ts`;
  - `.opencode/lib/word.ts`, which currently says "medlar";
  - `.opencode/node_modules/seams-dep`.
- **Keep the Brain without a copy** of `/projects/honojs/hono`, so that leaks fail loudly. The server creates the `.opencode/` mirror while it runs; delete it afterwards (`rm -r /projects/honojs/hono` on the Brain).
- **Cleanup:**
  - close the ssh master: `ssh -O exit sbx-hono-2`;
  - on the Sandbox, remove `~/spike-seams-xdg` (the snapshot store), `/tmp/oc-fs-agent-*.js` and `/tmp/oc-spawn`. Ticket 19's spawner leaves one pid file per process there.
- **Plugins in an embedded server need `ensurePluginRuntime()`,** as the CLI calls it. Without it they fail with a bare "Plugin failed to load", and the supervisor's warning prints its cause as `[Object ...]`. To see the real error, load the plugin in a script that calls `ensurePluginRuntime()` and `createPluginSources(...).read(fileURL)`.
- `pgrep -af` under `sprite exec … bash -c` matches its own command line. Use `ps -eo pid,args | grep "[b]un server.ts"`.
- The free model `opencode/mimo-v2.6-flash-free` makes a turn take 30–40 s. Judge seam cost from `/spike/stats`, not from wall time.
- OpenCode 2.0.29 source for reading: clone tag `v2.0.29` sparsely (`packages/core/src`, `util/src`, `server/src`, `plugin/src`, `schema/src`, `cli/src`). The `opencode` project reference is at 2.0.26.

## Comments
