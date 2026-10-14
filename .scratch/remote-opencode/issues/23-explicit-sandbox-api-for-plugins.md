# Explicit Sandbox API for Project plugins

Type: prototype
Status: resolved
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

## Answer

**Yes.** A small explicit module is enough for Project plugins that we or the agent write. Don't specify the plugin host on the Sandbox now. It becomes worth specifying only if the User needs a third-party plugin that does I/O on its Project, unchanged.

- **The module** is `@remote-opencode/sandbox`. `sandbox(ctx.location.directory)` returns `{ remote, host, directory, read, readText, write, list, stat, exec, run }`.
  - `exec(argv | string, { cwd, env, stdin, signal })` returns web streams for stdout and stderr, `exited` (the exit code, or 128 + n when killed by a signal) and `kill`. `run` is `exec` with the output collected as text.
  - Relative paths and the default cwd resolve against the directory. Errors carry node's errno `code`, and a missing command or cwd exits with 127, the same on both implementations.
- **Routed implementation:** each path, and each exec's cwd, goes through the server's one Router:
  - files go to the Sandbox's fs agent;
  - processes go to ticket 19's ssh spawner;
  - an unrouted path, even from a Sandbox handle, uses the local backend.
- **Delivery** works as the ticket proposed, plus one internal:
  - `Bun.plugin` + `build.module` provides the module, and a virtual module wins over an installed copy of the package.
  - `prepareSource` *would* track it as a missing package. The server adds the name to the object `ensurePluginRuntime()` returns, which makes `provides()` true. That's one more internal to re-check on each upgrade.
- **Portability:** the package's own copy is plain `node:fs` and `child_process` (`remote: false`). The same probe code runs under plain node and Bun.
- **Guardrail:** before each activation, the server scans every absolute plugin target's local module graph for `node:fs`, `fs/promises`, `child_process`, `Bun.$`, `Bun.spawn`, `Bun.file`, `Bun.write`, and the same names imported from `"bun"`. It logs one warning per plugin and lists it at `GET /spike/plugin-warnings`. It warns rather than blocks, because Brain paths are legitimate. Global (Brain) plugins are scanned too, because they also see Project Locations.
- **MCP:** a Project's stdio MCP server already runs on the Sandbox. It spawns through `Environment.spawner` with cwd set to the Location directory (`mcp/client.js`), so the routed spawner sends it there. Nothing new is needed. One thing to watch: a stdio MCP server in the *Brain's* global config also gets the Location directory as its cwd, so it runs on the Sandbox too.

## Comments
- Session 1 (2026-10-14): **all four steps done.** Commits `a33aa4c`, `5ec486e` and `040f17f` on `spike/path-routed-seams` (`sprite/seams/`: `sandbox/`, `sandbox-api.ts`, `plugin-guard.ts`, `probes-23/`; see its README). OpenCode 2.0.29; Brain `opencode` (Bun 1.4.2); Sandbox `sbx-hono-2` at `552ea024`.
  - **Step 1, unit tests:** 70 pass, both locally (Bun 1.3.11) and on the Brain.
    - `sandbox-api.test.ts` runs one suite against both implementations, at the same seams as before: a local fs agent and a fake `ssh` on `PATH`. It covers read/write/list/stat, errno codes, argv and `sh -c`, cwd and env, stdin (string, stream, none), exit code 127, stdout streaming before exit, and abort. It also covers routing (a Brain path from a Sandbox handle stays local) and the package running under plain node.
    - `sandbox-delivery.test.ts`: the virtual module wins over an installed copy, and `prepareSource` watches only the plugin file.
    - `plugin-guard.test.ts`.
  - **Step 2, on the Brain.** `sandbox-probe` loaded with `remote=true host=sbx-hono-2`. The model called its tool:

    | Call | Result | Time |
    |---|---|---|
    | `readText("package.json")` | `hono` | 5–18 ms |
    | `run(["git","rev-parse","HEAD"])` | `552ea024…` | 25–37 ms |
    | `run(["node","-v"])` | `v24.18.0` (the Sandbox's) | 1.14–1.25 s: `/.sprite/bin/node` is a bash shim that takes 1.1 s on its own on the Sandbox |
    | `run("hostname; pwd")` | `sbx-hono-2`, `/projects/honojs/hono` | 25–31 ms |
    | `write("sandbox-probe.txt")`, `write(".opencode/sandbox-probe.out")` | on the Sandbox; the Brain had only the `.opencode/` mirror | 4–10 ms |
    | `list(".opencode")` | includes `sandbox-probe.out` | 3–4 ms |

    - **The write survives a mirror sync.** I touched `project-probe.ts` on the Sandbox, the plugin reloaded and the mirror ran. `sandbox-probe.out` then appeared in the Brain's mirror, copied *from* the Sandbox, and was still on the Sandbox.
    - `/spike/stats` for the tool: 7 calls on the `plugin` seam, and no Brain fallbacks.
    - It also works after the ssh master drops: after `ssh -O exit`, the next call reconnected and returned the same report.
  - **The direct probe** (`direct-probe.ts`, which uses `node:fs/promises`, `Bun.spawn` and `Bun.$`):
    - **What the guardrail logged:** `plugin …/direct-probe.ts uses direct file or process APIs, which run on the Brain, not on the Project's Sandbox (import "node:fs/promises" …; Bun.spawn …; Bun.$ …). Use sandbox(ctx.location.directory) from "@remote-opencode/sandbox" …`. `sandbox-probe` wasn't flagged.
    - **What its tool returned:** `read` ENOENT; `git` exit 128, because the cwd exists on the Brain (the `.opencode/` mirror's parent) but isn't a repository; `hostname` `opencode`.
  - **Step 3, MCP.** `where-mcp.mjs`, configured in the Project's `opencode.jsonc`, connected. Through codemode, its `where` tool reported `hostname: sbx-hono-2, cwd: /projects/honojs/hono`.
    - **When the connection drops** (`ssh -O exit` on the Brain):
      - the server on the Sandbox sees stdin EOF and exits cleanly within 0.3 s, so no orphan is left;
      - OpenCode marks it `failed: "Connection closed: MCP server process exited with code 255"`;
      - it **does not reconnect on its own**: 30 s later it was still `failed`, and the model reported the tool as gone.
    - `POST /api/experimental/mcp/where/connect` brought it back in 1.2 s, including a new ssh master. A product server should reconnect failed stdio MCP servers whose cwd is routed when the Sandbox comes back, for example after a Sandbox wake or a Reset.
  - **Step 4, verdict:** see the Answer. Gaps that remain:
    - The guardrail's warnings reach only the server log and `/spike/plugin-warnings`. `/api/plugin` is OpenCode's route, and the agent never sees them. Since the agent writes plugins for itself, the product should also put the rule in the Brain's instructions or a skill, or show the warning to the agent.
    - It's a static scan. A `require` built at runtime, `eval`, or a dependency inside `node_modules` that does I/O on the Project isn't flagged.
    - Reads of the plugin's own `.opencode/` files with `node:fs` work, against the mirror, but are flagged anyway. Writes there are lost at the next sync.
    - The module has no `remove`, `mkdir`, `rename` or `watch`. Add them when a plugin needs them; the fs agent already has every one.
    - `Host.resolve` from `@opencode/plugin/host` threw under Bun 1.3.11 for a directory without a `tui` entry, because Bun's resolve error has no `code`, so the guard resolves entrypoints itself. Whether this breaks OpenCode's own directory plugins is unverified.
    - Bun's `Readable.toWeb` returns an already-"used" stream when the child never started (ENOENT). The local backend therefore wraps node streams by hand.
  - **Unblocking:** the Brain's restricted token `SPRITE_SPIKE_TOKEN` had stopped authenticating. The User minted a new one, which is now in fnox and on the Brain at `~/.config/sprite-spike/token`. The local `sprite` login had also expired, so I ran every `sprite` command with that token. **The new token lists and execs `opencode` too, so it doesn't look restricted to the `sbx-` prefix.**
  - **Cleanup:**
    - The server is stopped, the herdr pane is closed, the Brain's ssh master is closed, and `/projects/honojs/hono` is removed from the Brain.
    - On `sbx-hono-2`, I removed `~/spike-seams-xdg`, `/tmp/oc-fs-agent-*`, `/tmp/oc-spawn`, `/tmp/where-mcp.log` and both probe outputs. It's clean at `552ea024`.
    - The new fixtures stay on the Sandbox, excluded from git via `info/exclude`: `.opencode/plugins/sandbox-probe.ts`, `.opencode/plugins/direct-probe.ts`, `.opencode/mcp/where-mcp.mjs`, and `opencode.jsonc`. The `opencode.jsonc` starts the `where` MCP server in every later Session on this Project.
- Session 1, continued (2026-10-14): **the User keeps the explicit module** and won't do anything more until a plugin actually breaks. Third-party plugins that do Project I/O themselves (`fs`, `Bun.$`, `child_process` on the Working copy) won't work. Plugins that use only hooks, providers, `fetch` or OpenCode's own tools do work. If one breaks, the options are: wrap or fork the plugin; rewrite `node:fs` and `child_process` imports for plugin files only (close to the runtime patching the User rejected); or the plugin host on the Sandbox.
