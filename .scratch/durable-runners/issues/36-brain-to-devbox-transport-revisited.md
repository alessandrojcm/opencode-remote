# Brain-to-Devbox transport after the workerd finding

Type: grilling
Status: resolved
Blocked by: 35
Map: [../map.md](../map.md)

## Question

[Brain-to-Devbox transport](23-brain-to-devbox-transport.md) picked Namespace's native transport. [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md) then showed its command path can't run in workerd and has no streaming stdin. Given the result of [SSH and SFTP over the Namespace gateway in workerd](35-ssh-over-gateway-in-workerd.md), choose the transport for the slice:

- (a) SSH-only from the Brain: exec channels, SFTP, and a way for work to survive a dropped connection
- (b) SSH for stdio and files, plus a pure-JS h2c client for AgentService detached execs
- (c) a Node relay running `@namespacelabs/sdk`, accepted as a Brain-owned protocol (where it runs, its identity, failure recovery)
- (d) a Brain-owned agent baked into Blueprints
- (e) ask Namespace for a Worker transport or a bidi exec API and wait

Weigh which OpenCode contracts each one covers (Shell background execs with cursor and reattach, stdio MCP, every FileSystem op), DO eviction, CPU, and how tightly it ties us to Namespace. Record the choice as an ADR if it reverses the earlier decision.

## Answer

Decided in a grilling session (2026-10-09). **SSH is the only Brain-to-Devbox transport.** Recorded as [ADR 0001](../../../docs/adr/0001-ssh-only-devbox-transport.md), which partly reverses [Brain-to-Devbox transport](23-brain-to-devbox-transport.md).

- **Transport:** `ssh2` over Namespace's `name=ssh` gateway, for exec, streamed stdin and SFTP. Ciphers are pinned to aes-ctr with etm MACs. `@namespacelabs/sdk` (version pinned) handles lifecycle and `Activate` (gateway token, SSH key). We own only the WebSocket-to-`ssh2` connection. Server authentication is the gateway's TLS and bearer token, as in the SDK (`hostVerifier: () => true`), because `Activate` returns no host key.
- **Rejected:**
  - (b) SSH plus h2c AgentService: it would only replace the wrapper.
  - (c) a Node relay and (d) our own agent in Blueprints: both are Brain-owned protocols that 23 rejected, and both still need Namespace's gateway or a credential.
  - (e) waiting for Namespace: it blocks the slice.
- **Placement:** the Facet Brain's Namespace Workspace driver holds one connection per Devbox, with channels multiplexed on it, and opens a second near about 10 channels. If a Facet can't open the outbound WebSocket, or SSH contends for Brain CPU or memory, the connection moves to a per-Devbox DO that stores nothing durable, never to the supervisor.
- **Shell:**
  - **The wrapper:** every command runs under a wrapper the Brain uploads over SFTP on connect, to a versioned, content-hashed path. It handles the process group, the output file on the Devbox, the exit-code file and the byte-offset cursor.
  - **Timeout and cancel:** the Brain enforces timeouts and cancels with kill-by-pid, because Namespace ignores SSH `signal`.
  - **Restarts:** jobs survive a transient drop. After a Brain restart (plugin swap, eviction, deploy, memory reset), the Shell replacement kills every leftover job, and OpenCode's own `SessionRestart` recovery reports it cancelled, as in vanilla.
- **stdio MCP:** runs on a plain exec channel with live stdin and restarts after any drop. OpenCode reconnects lazily.
- **FileSystem:**
  - pipelined SFTP (about 32 requests in flight) for metadata and small files;
  - exec `rg` for `find` and FileSystemSearch;
  - exec `cat`/`tar` with streamed stdin and stdout for bulk transfers over about 1 MiB.
- **Credential:** [Scoped Namespace token gateway authorization](32-scoped-token-gateway-authorization.md) gates the product credential. If Namespace says revokable tokens can never use the gateway, [Credential storage and injection](13-credential-storage-and-injection.md) reopens; the transport stays. The skeleton uses `devbox login` browser credentials. Questions to add to that conversation, without waiting for answers: is `name=ssh` supported for a non-SDK client, and is there a host-key source?
- **Facts behind it:** the Cloudflare docs say outbound WebSockets don't hibernate and prevent eviction only for up to 15 minutes per operation. CPU is budgeted per incoming message. Vanilla OpenCode cancels running commands on restart (`session/execution/restart.ts`).

Graduated: [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md). Moved to fog: background jobs surviving a Brain restart, and the end-to-end checks left on [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md).

## Comments

- From [SSH and SFTP over the Namespace gateway in workerd](35-ssh-over-gateway-in-workerd.md): option (a) works against a real Devbox from a Durable Object. Exec, streamed stdin, SFTP and reconnect all pass. Costs to weigh: a shell wrapper we'd own for detached runs (pid, log, exit file, byte cursor, kill by pid, since SSH `signal` is ignored and drops kill plain execs); about 0.8 s handshakes, so keep one long-lived connection per Devbox in the DO; pipelined SFTP or `cat` for bulk transfers; algorithms pinned to aes-ctr + etm. Deployed-Worker CPU is unmeasured. Option (b) loses its point: AgentService's detached execs would only replace the wrapper, at the cost of a JS HTTP/2 stack.
- Fact (OpenCode `v2` `0bd95d0e`): vanilla `Shell` keeps jobs in memory (`packages/core/src/shell.ts`). On restart, `SessionRestart.recoverShell` marks every running background shell "Command cancelled because the server restarted" and notifies the agent, and interrupted turns resume with a synthetic message that re-runs the model step (`session/execution/restart.ts`). So vanilla treats a restart as cancelling running commands. A Facet Brain just restarts more often: on every plugin revision, eviction, deploy and memory reset.
- Fact (Cloudflare docs): outbound WebSockets don't hibernate. An open one prevents eviction only for up to 15 minutes per operation; later I/O can extend that, and duration is billed meanwhile. CPU is budgeted per incoming WebSocket message (30 s default, `limits.cpu_ms` up to 5 min). Byte streams can cross DO RPC. A Facet appears to have its own isolate and 128 MB. **UNVERIFIED:** whether a Facet can open an outbound WebSocket through `globalOutbound`, and what happens to an RPC stream when the other side aborts.
- Grilling round 1 (user agreed with every recommendation):
  - Q1: **(a) SSH only**: `ssh2` over the `name=ssh` gateway for exec, streamed stdin and SFTP, plus a shell wrapper we own for detached runs. (b) has no point, (c) and (d) are Brain-owned protocols that 23 rejected, and (e) blocks the slice. The gateway 403 in [Scoped Namespace token gateway authorization](32-scoped-token-gateway-authorization.md) hits (a)–(c) equally.
  - Q2: **match vanilla on a Brain restart.** After a restart, the Shell replacement kills every job left from the previous Brain run, by process group, and OpenCode's own recovery tells the agent the job was cancelled. The wrapper keeps jobs alive only across a transient drop while the Brain lives, and provides kill-by-pid, because Namespace ignores SSH `signal`. Background jobs surviving a restart goes to fog (needs an upstream `recoverShell`→`Shell` reattach seam).
  - Q3: **stdio MCP runs on a plain exec channel and restarts when the connection drops.** It gets no wrapper. OpenCode reconnects lazily, as in [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md). The skeleton checks that MCP respawns after a transient drop.
- Grilling round 2 (user agreed with every recommendation):
  - Q4: **the connection lives in the Facet Brain**, inside the Namespace Workspace driver: one connection per Devbox, channels multiplexed on it, and a second connection opened when one nears about 10 channels. The skeleton tests the Facet's outbound WebSocket first. If that fails, or the stress test shows SSH contending for Brain CPU or memory, the connection moves to a per-Devbox "Devbox link" DO that stores nothing durable, never to the supervisor.
  - Q5: **FileSystem split**: SFTP (about 32 requests pipelined, one long-lived subsystem channel) for metadata and small reads and writes; exec `rg` for `find` and FileSystemSearch; exec `cat`/`tar` with streamed stdin and stdout for bulk transfers over about 1 MiB.
  - Q6: **the Brain uploads the wrapper over SFTP when it connects**, to a versioned, content-hashed path, skipping the upload when it's already there. It's not baked into Blueprints and not sent inline. Background output files stay on the Devbox.
  - Q7: **if Namespace says revokable tokens can never use the gateway, the transport stands** and [Credential storage and injection](13-credential-storage-and-injection.md) reopens to choose another User credential. Ticket 32 gates the product credential; the skeleton keeps using `devbox login` browser credentials.
  - Q8: **keep `@namespacelabs/sdk` for lifecycle and `Activate`** (gateway token and SSH key) and own only the WebSocket-to-`ssh2` connection, with the SDK version pinned. Ask Namespace, in ticket 32's conversation, to confirm that `name=ssh` is supported for a non-SDK client, without waiting for the answer.
  - Q9: **record an ADR**, `docs/adr/0001-ssh-only-devbox-transport.md`, and point [Brain-to-Devbox transport](23-brain-to-devbox-transport.md) to it.
- Fact (`@namespacelabs/sdk@1.4.0` `src/devbox/connection.ts:776`): Namespace's own SDK connects with `hostVerifier: () => true`, and `Activate` returns the client key but no host key. Server authentication rests on the gateway's TLS and bearer token.
- Grilling round 3 (user agreed): Q10, **trust the gateway's TLS and bearer token** rather than pinning an SSH host key, as the SDK does. Ask Namespace whether a host-key source exists, without blocking. The User confirmed the summary and graduating [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md).
- From [SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md): two assumptions above didn't hold. One connection carried 256 concurrent channels, so a second connection near 10 isn't needed. And OpenCode doesn't restart a stdio MCP server after a drop: it stays `failed` with "Not connected". [stdio MCP after a dropped Devbox connection](42-stdio-mcp-after-a-drop.md) decides how it comes back. The connection does live in the facet: `globalOutbound` carries the WebSocket.
