# Brain-to-Devbox transport

Type: grilling
Status: resolved
Blocked by: 24
Map: [../map.md](../map.md)

## Question

How does the Brain talk to a Devbox for commands, files and (optionally) terminals? Options: (a) speak Namespace's gateway protocols from workerd: gRPC over HTTP/2 over WebSocket for commands, SSH/SFTP for files and PTY; (b) bake a small Brain-owned execution agent into every Blueprint image, exposing a simple HTTP/WebSocket API through Namespace ingress with an access token, and use Namespace's API only for lifecycle; (c) commands-only via `StartExec`/`StreamExecLogs`, with file operations implemented as structured commands. Weigh workerd feasibility, durability across DO eviction (reattachable execution IDs), the 6-connection limit, security, and how much it couples us to Namespace.

## Answer

Use Namespace's native Devbox transport; do not introduce a separate Brain-owned execution service in the walking skeleton.

The `@namespacelabs/sdk` already provides the transport: commands use its gateway connection, while files and terminals use its SSH/SFTP connection. Lifecycle uses the SDK's Connect client. The walking skeleton must test these supplied transports in workerd, including any `nodejs_compat` requirements or substitutions at its socket boundary. If a supplied transport cannot run in workerd, that is a spike result to record and an explicit constraint for a subsequent decision—not grounds to pre-emptively replace it with a custom protocol.

## Comments

- From [Durable Object topology and ownership](09-durable-object-topology.md): the Brain is per User and runs any number of Sessions. Decide whether the SSH/SFTP and gRPC-over-HTTP/2 transport runs in the Brain's single thread or in one DO per Devbox that the Brain calls over RPC. The walking skeleton's stress test should measure transport CPU.
- Correction: the 6-connection limit only covers connections still waiting for response headers (Workers limits docs), so long-lived gateway streams do not consume it.
- Hard requirements from [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): long-lived **bidirectional stdin** for stdio MCP, the full Shell contract (background executions with output cursor, cancel, reattach by id), and every FileSystem operation including write. Pty is not needed (the User terminal is `devbox ssh`).
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): don't ask Namespace about raw endpoints; build on `@namespacelabs/sdk`. Lifecycle/Blueprint calls take an injectable Connect `transport` (try `@connectrpc/connect-web` over `fetch`). Devbox connections use `ws` + `ssh2` + Node HTTP/2. The question is now whether those run on workerd under `nodejs_compat`, or what to swap in (e.g. a WebSocket-based socket for `ssh2`, or replacing the HTTP/2 agent channel).
- From [Workerd-compatible Namespace agent transport](31-workerd-compatible-namespace-agent-transport.md): the SDK's command path can't run in workerd (`node:http2` throws), and AgentService has no streaming stdin or log cursor. SSH/SFTP over the `name=ssh` gateway might run in workerd. This decision is reopened in [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md).
- Superseded in part by [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md) and [ADR 0001](../../../docs/adr/0001-ssh-only-devbox-transport.md). Commands as well as files now go over SSH on the `name=ssh` gateway. The SDK is kept for lifecycle and `Activate`. A shell wrapper we own replaces AgentService detached execs. There is still no Brain-owned execution service.
