# Workerd-compatible Namespace agent transport

Type: research
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Can the supported Namespace Devbox agent transport (the authenticated gateway WebSocket plus command gRPC) run from Cloudflare workerd without introducing a Brain-owned execution protocol? Establish whether Namespace has a workerd/browser transport, whether its Node SDK can accept a compatible HTTP/2-over-WebSocket implementation, or what minimal upstream SDK/Namespace change would make it possible. Confirm the resulting transport supports detached command start, output replay, cancellation, and stdio needed by the OpenCode Shell and MCP contracts.

## Answer

**No: Namespace's command transport can't run in workerd, and even if it could, it lacks the stdin OpenCode needs.** Findings: [research/workerd-namespace-agent-transport.md](../research/workerd-namespace-agent-transport.md).

- `@namespacelabs/sdk@1.4.0` (`64c73d9`, still latest on 2026-10-08) has no browser/worker entrypoint. Commands run as Node `@connectrpc/connect-node` gRPC over HTTP/2 on the `name=agent` gateway WebSocket. The injectable `createConnection` swaps only the socket. Connect still calls `node:http2.connect()`, which workerd stubs to throw, and workerd has said it won't implement HTTP/2.
- Running h2c over the WebSocket ourselves would mean writing an HTTP/2 stack in JS. Namespace hasn't said that protocol is supported (**UNVERIFIED**). No gRPC-web or Connect-over-HTTP/1.1 agent endpoint was found.
- AgentService can start a detached command (`StartExec` → id), stream its logs from the start of what it kept, then live (`StreamExecLogs`), and cancel it (`StopExec`). It has **no log cursor** (every reader starts over) and **stdin only as part of the first request**. There's no client-streaming or bidi RPC, so stdio MCP and interactive Shell input can't use it.
- The SSH path (`name=ssh` gateway + `ssh2`) looks more promising. workerd now ships `node:crypto`/`node:net`, `ssh2` falls back to pure-JS crypto, and the SDK hands it a socket it already opened. SSH exec channels give bidi stdin and SFTP gives files. Not yet tested on workerd or against the Namespace gateway (**UNVERIFIED**). Downside: SSH channels die with the connection, so they don't survive DO eviction.
- What Namespace would need to change: a Worker/browser SDK transport, or a documented Connect/gRPC-web gateway endpoint. Separately, a bidi `OpenExec`/`AttachExec` with stdin and a resumable output cursor.
- A Node relay running the SDK would work, but it's a Brain-owned execution protocol. That reverses [Brain-to-Devbox transport](23-brain-to-devbox-transport.md), so it needs its own decision.

Follow-ups: [SSH and SFTP over the Namespace gateway in workerd](35-ssh-over-gateway-in-workerd.md), then [Brain-to-Devbox transport after the workerd finding](36-brain-to-devbox-transport-revisited.md).

## Comments

- [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md) proved the maintained Node SDK can create and execute on a Devbox with browser credentials, but its command transport imports `@connectrpc/connect-node` and Node HTTP/2, which Cloudflare documents as non-functional in workerd.
- The map decision in [Brain-to-Devbox transport](23-brain-to-devbox-transport.md) remains in force: use Namespace's native transport rather than adding a Brain-owned execution agent.
