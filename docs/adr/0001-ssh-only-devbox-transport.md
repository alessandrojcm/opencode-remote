---
status: superseded by ADR-0002
---

# SSH is the only Brain-to-Devbox transport

Superseded when OpenCode moved off the Durable Object ([ADR 0002](0002-opencode-unchanged-on-brain-sprite.md)). Brain and Devbox here have the meanings in the archived [durable-runners glossary](../../.scratch/durable-runners/CONTEXT.md).

The Brain reaches a Devbox over SSH alone: `ssh2` over Namespace's `name=ssh` gateway WebSocket, for commands, streamed stdin (stdio MCP) and files (SFTP). It does not use the Namespace SDK's command path. That path is gRPC over Node HTTP/2, which workerd stubs, and it has no streaming stdin or output cursor anyway. We keep `@namespacelabs/sdk` for lifecycle and `Activate` (gateway token, SSH key) and own only the WebSocket-to-`ssh2` connection.

The cost is a small shell convention we own. Every Shell command runs under a wrapper that the Brain uploads over SFTP: process group, output file on the Devbox, exit-code file, byte-offset cursor, and kill by pid, because Namespace's sshd ignores SSH `signal`. This partly reverses [Brain-to-Devbox transport](../../.scratch/durable-runners/issues/23-brain-to-devbox-transport.md), which expected commands to use the SDK's agent gateway. It does not add a Brain-owned execution service. Decided in [Brain-to-Devbox transport after the workerd finding](../../.scratch/durable-runners/issues/36-brain-to-devbox-transport-revisited.md).

## Considered Options

- **SSH plus a pure-JS h2c client for AgentService detached execs.** It would only replace the wrapper, at the cost of a JS HTTP/2 stack and an unconfirmed protocol.
- **A Node relay running the SDK.** This is a Brain-owned protocol on a non-Cloudflare host, and it still hits the same gateway authorisation.
- **Our own agent baked into Blueprints behind public ingress.** This is a Brain-owned protocol. Installing it still needs a Namespace credential and an exec path, and every immutable Blueprint would carry an agent version.
- **Waiting for Namespace to ship a Worker transport or a bidi exec API.** This blocks the slice for an unknown time.

## Consequences

- The connection lives in the Facet Brain's Namespace Workspace driver: one connection per Devbox with channels multiplexed on it. If a Facet can't open the outbound WebSocket, or SSH contends for Brain CPU or memory, it moves to a per-Devbox DO that stores nothing durable, never to the supervisor.
- A Brain restart cancels running Shell commands, as in vanilla OpenCode: the Shell replacement kills leftover jobs, and OpenCode's restart recovery tells the agent. The wrapper only keeps jobs alive across a transient connection drop. stdio MCP restarts after any drop.
- We trust the gateway's TLS and bearer token as the server's authentication (`hostVerifier: () => true`, as the SDK does), because `Activate` returns no host key.
- We depend on SDK internals: the `hsvc.unixsocket?name=ssh` URL shape and the gateway-token step. Pin the SDK version and ask Namespace to confirm the path is supported for non-SDK clients.
- If revokable tokens can never use the gateway, the User credential changes, not this transport.
