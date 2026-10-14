# Path-routed host seams (ticket 22) — THROWAWAY SPIKE

An embedded OpenCode 2.0.29 server on the Brain whose host seams route by path.
Every Location stays local (no `workspaceID`); anything under the Project's
path, and the snapshot store, goes to the Sandbox. See
`.scratch/remote-opencode/issues/22-path-routed-host-seams.md` for the results.

| File | Seam |
|---|---|
| `route.ts` | The one rule: longest routed prefix wins; a process goes where its cwd (or git's `-C`/`--git-dir`/`--work-tree`/`GIT_DIR`) is |
| `spawner.ts` | Replaces `CrossSpawnSpawner.node` (under `AppProcess` and `Environment`): ticket 19's `ssh <sandbox> '…'` spawner, chosen per process |
| `fs-agent.ts` → `dist/fs-agent.js` | One long-lived node process per Sandbox, newline-delimited JSON over ssh stdin/stdout; plain `node:fs` and the same `glob` FSUtil uses |
| `agent-client.ts`, `remote-fs.ts` | An effect `FileSystem` over the agent, errno mapped to the same `PlatformError` reasons |
| `routed-fs.ts` | Replaces `FSUtil.node`: `FSUtil.layer` on a routed `FileSystem`, plus routed `readDirectoryEntries`, `scan`, `globUp` (the three that bypass it) |
| `environment.ts` | Replaces `Environment.node`: tool file operations routed per path; Sandbox paths use OpenCode's exec-default scripts |
| `pty.ts` | Decorates `Pty.node`: a terminal on a routed cwd runs `ssh -tt <sandbox>` inside the same bun-pty |
| `plugin-mirror.ts`, `plugins.ts` | Decorates `ConfigPluginSource.node`: before each plugin activation, `rsync -a --checksum --delete` the routed config dirs (`.opencode/`, with `node_modules`) and configured plugin dirs to the same path on the Brain, because the plugin loader reads raw disk |
| `watcher.ts` | Replaces `Watcher.nativeNode`: watches on routed paths run as `fs.watch` in the fs agent, so plugins, config and `AGENTS.md` hot-reload from the Sandbox |
| `stats.ts` | Remote-call counters by seam (`GET`/`DELETE /spike/stats`, `GET /spike/recent`) |
| `server.ts`, `run.sh` | `createRoutes(options, urls, [replacements])` on `Bun.serve`, port 8092, XDG dirs in `~/spike-seams-xdg`. Calls `ensurePluginRuntime()` as the CLI does; without it no plugin that imports `effect` or `@opencode/plugin` loads |
| `oc.py`, `oc.sh` | Ticket 20's client plus `shell`, `stats`, `recent`, `delete` with a body |

```sh
bun install && bun run test && bun run typecheck   # locally; tests run the agent with local node and a fake ssh
# on the Brain (copy the folder to ~/spike-seams first, without node_modules):
cd ~/spike-seams && bun install && bun run build:agent && bash run.sh
./oc.sh session /projects/honojs/hono   # plain POST /api/session, no workspaceID
```
