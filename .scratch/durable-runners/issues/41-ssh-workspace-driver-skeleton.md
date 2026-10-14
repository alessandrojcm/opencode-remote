# SSH Workspace driver walking skeleton

Type: prototype
Status: resolved
Blocked by: 36
Map: [../map.md](../map.md)
Prototype: branch `spike/ssh-workspace-driver` (commit `1411010`; `src/devbox/`, `scripts/skeleton-namespace.ts`, "SSH Workspace driver walking skeleton" in `SPIKE.md`, raw results in `spike-results/`)

## Question

Does an OpenCode Session in the Facet Brain run its tools on a real Devbox end to end over the SSH transport chosen in [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md) ([ADR 0001](../../../docs/adr/0001-ssh-only-devbox-transport.md))? [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md) found no end-to-end path. Combine the Facet Brain from `spike/self-written-plugin` with the `ssh2` connection from `spike/ssh-over-gateway` on a new `spike/ssh-workspace-driver` branch. Use the supervisor-served fake model to script tool calls, `devbox login` browser credentials, and delete every Devbox in `finally`. In this order:

1. **Facet outbound WebSocket.** Can the `brain` Facet open the gateway WebSocket, either through `globalOutbound` or through a binding passed in its env? If it can't, stop and move the connection to a per-Devbox DO that stores nothing durable, as the ADR says.
2. **Namespace Workspace driver over SSH.** Compose it through the internal `ServerFetch`/`EmbeddedHost` overrides from [Workerd remote service composition](17-workerd-remote-service-composition.md), using one multiplexed connection per Devbox. The agent's bash, read, edit, write, glob and grep run on the Devbox at `/projects/<owner>/<repo>`.
3. **Remote Shell replacement with the uploaded wrapper.** Check these:
   - foreground commands, and background commands read by output cursor;
   - timeout and cancel through kill-by-pid;
   - the agent can `read` the output file on the Devbox;
   - a job survives a transient connection drop;
   - after a Facet `abort()`, leftover jobs are killed and OpenCode reports them cancelled.
4. **FileSystem/FileSystemSearch replacement.** Pipelined SFTP, `rg` for `find`, and exec `cat`/`tar` for bulk transfers.
5. **stdio MCP.** It runs over an exec channel with live stdin and respawns after a drop.
6. **Measure deployed:**
   - Brain CPU per handshake and per MiB;
   - latency per tool call;
   - how many channels Namespace allows per connection;
   - reconnect cost after a Facet swap.

Out of this ticket: the Vcs and Snapshot replacements, which are `git` over the same exec path, and the other checks listed on ticket 08.

## Answer

**Yes. An OpenCode Session in the Facet Brain runs `shell`, `read`, `write`, `edit`, `glob`, `grep` and a stdio MCP tool on a real Devbox at `/projects/acme/demo`, over one `ssh2` connection that the facet opens itself.** It works under local `wrangler dev` and deployed (worker `opencode-facet-swap-spike` on Workers Paid, three deployments, deleted afterwards). One ephemeral `builtin:default` Devbox was used with `devbox login` credentials and then deleted. Namespace refused a second Devbox (`per-user devbox limit reached (1)`), so the User's existing Devbox `acoustic-purpose-leue` was deleted first, with the User's go-ahead. Two items don't work yet: stdio MCP doesn't come back after a drop, and the public `fs.*` routes can't reach a Devbox-placed Location.

1. **Facet outbound WebSocket: works through `globalOutbound`.** The supervisor's `FacetOutbound` entrypoint `fetch`es the upgrade and hands the `101` and its `webSocket` back to the facet, deployed as well as locally. No per-Devbox DO is needed. **Gotcha:** after `facets.abort()` the same isolate can come back, so module globals survive while the old facet's WebSockets don't ("Cannot perform I/O on behalf of a different Durable Object"). Every per-facet object must be reset in the facet's constructor.
2. **Workspace driver over SSH: works through the internal composition route.** The public `@opencode/sdk/effect` `OpenCode.create(options, { overrides })` already takes overrides. The Brain inlines `WorkerdProfile.make` (`ServerWorkerd.serverOptions`/`replacements`) and appends its own replacements after the profile's. `@opencode/core`/`server`/`util`/`schema` are direct dependencies at the SDK's exact version, and pnpm links the same physical copies. Three more replacements than planned were needed:
   - **ShellSelect:** it probes the Brain's filesystem for `$SHELL`/`bash`, which throws in workerd.
   - **RipgrepBinary:** it would download `rg` into the Brain (upstream #52979).
   - **`experimental.portable_shell_scanner: true`:** the tree-sitter permission scanner crashes in workerd (`createRequire(undefined)`, upstream #42184). The portable scanner handled every command tried, including `for … $(seq …)` loops.

   `Workspace.connect` drops a driver's `overrides` ("deliberately omitted"). So the tools' `Environment.files` run OpenCode's exec-default scripts (`stat`/`cat`/`dd`/`find`) as one exec each over the SSH spawner, never SFTP. The spawner prints `$$` before `exec`, so it can kill by pid.
3. **Remote Shell with the uploaded wrapper: every check passes.**
   - **Upload:** the wrapper goes up over SFTP to a content-hashed path once per version and is re-checked with one `stat` per connection.
   - **Foreground and background commands:** foreground commands work, with exit codes and stderr. A background command returns at once with an output file on the Devbox, which the agent can `read`. OpenCode posts its normal completion notification when the job ends.
   - **Timeout and cancel:** kill-by-pid works. dash's `kill` can't signal a negative pgid, so the wrapper uses `setsid` plus `pkill -s <sid>`.
   - **Transient drop:** a background job survives a dropped connection. Its `wait` exec fails, retries after the reconnect, and the output is complete.
   - **Facet `abort()`:** the new Brain run's first connection `reap`s the old run's jobs (`sleep 120` killed). OpenCode reports "Command cancelled because the server restarted". **But both happen lazily:** OpenCode's restart recovery runs when that Project's SDK instance next boots, and the reap runs when the Devbox is next connected. Until the Project is touched again, a leftover job keeps running.
4. **FileSystem/FileSystemSearch replacement: works, with a routing gap.**
   - **Operations:** SFTP readdir for `list` takes about 350 ms (open/read/close round trips). `rg` on the Devbox serves `find` in about 180 ms; the stock ripgrep search already serves Workspace Locations once `rg` is replaced. `read`/`write` use pipelined SFTP, or `cat` over an exec channel for files of 1 MiB or more.
   - **Routing gap:** the public `fs.*` routes address a Location by directory only (`Location.PublicRef` has no `workspaceID`), so the PWA's calls land on the bare Location, not the Session's Devbox. The spike mapped a directory to its live link to test it. The product needs another seam.
5. **stdio MCP: works until the connection drops.** It runs on an exec channel with live stdin, and both calls of one turn went to the same process, about 260 ms per step. OpenCode connects it lazily, so its tools appear from the second turn after boot. **After a drop, the process dies and OpenCode never restarts it:** `onClose` marks the server `failed`, and every later call returns "Not connected". OpenCode only recovers an HTTP session expiry. ADR 0001's "stdio MCP restarts after any drop" needs a mechanism.
6. **Measured deployed** (Devbox in `iad`):

   | What | Result |
   | --- | --- |
   | SSH handshake | 0.72–0.85 s wall, of which 0.25–0.4 s is the gateway upgrade; **about 9 ms CPU** warm, about 30 ms in a fresh isolate |
   | Full connect | 1.4–1.6 s, including wrapper `stat` and `reap` |
   | CPU per MiB | **about 25–30 ms with `cat`, 35–40 ms with SFTP** (aes128-ctr + hmac-sha2-256-etm; workerd's `node:crypto` is native) |
   | Throughput | `cat` 9–11 MiB/s, pipelined SFTP 3.4–3.8 MiB/s |
   | Bare exec | 158 ms median |
   | Tool calls | `shell` about 0.9 s (start + wait + read + a cwd stat), `read` about 0.22 s, `glob` about 0.4 s; a 7-tool turn takes 6–7 s |
   | Channels per connection | **256 concurrent exec channels on one connection all succeeded**, so a second connection near 10 isn't needed |
   | Reconnect after a facet swap | 1.8–1.9 s to the first exec |
   | Facet heap headroom (`FACET_FORM=min`, asset) | 48–56 MiB with no link; 46 MiB with the link, SFTP, MCP and a background `wait` open, so SSH costs a few MiB at most |

   A facet's CPU isn't attributed in `wrangler tail`, so CPU was measured by running the same `ssh2` code in the supervisor (`/devbox/cpu`).

**`builtin:default` ships:** user `devbox` with passwordless `sudo`, `/bin/sh` = dash, GNU coreutils (OpenCode's exec defaults work), `rg` 14.1.0, git 2.43, bash and python3 3.14.

**Shortcut, not tested:** Devbox lifecycle stayed outside the Brain. The test script creates and activates the Devbox and registers it with the supervisor, which leases it to the Workspace. The driver binding holds ids only, and credentials come from the supervisor on every connect.

Graduated: [stdio MCP after a dropped Devbox connection](42-stdio-mcp-after-a-drop.md), [Addressing a Devbox-placed Session's files from the PWA](43-devbox-placed-location-addressing.md), [Namespace Devbox limits per User](44-namespace-devbox-limits.md). Moved to fog: eager restart recovery for Projects with leftover jobs (under "Background jobs across Brain restarts"), plus new upstream seams.

## Comments
- From [Facet Brain memory headroom](40-facet-brain-memory-headroom.md): the facet has only about 30 MiB of JS heap to spare with the raw bundle, or about 60 MiB minified and ASCII-only (`FACET_FORM=min`). Build the skeleton's facet minified. Measure what `ssh2`, its buffers and open channels cost with `scripts/memory-probe.py headroom --target facet` before and after connecting. Near the limit the Brain slows down long before it resets.
