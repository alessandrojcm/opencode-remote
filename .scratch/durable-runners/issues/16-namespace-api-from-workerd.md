# Namespace API from workerd

Type: research
Status: resolved
Blocked by: 01
Research: branch `research/namespace-api-from-workerd`, findings at `.scratch/durable-runners/research/namespace-api-from-workerd.md` on that branch
Map: [../map.md](../map.md)

## Question

Can a Cloudflare Worker/DO drive a Namespace Devbox without the Node SDK? Using the published Connect/protobuf schema: which services and RPCs cover Devbox create/get/delete, command execution (start, stream/replay output, stop), file read/write/list, and terminal; are command, file and terminal transports reachable as plain HTTP or Connect streaming over `fetch`/WebSocket from workerd, or only via SSH/SFTP-like channels? And can Namespace trust a Cloudflare-issued OIDC token (or another Worker-compatible identity), or must we use a scoped token?

## Answer

Only lifecycle is plain HTTP. Devbox `Create`/`Fetch`/`Expire`/`Activate`/`Stop` are unary Connect RPCs callable with `fetch` + bearer token. The SDK uses a *private* endpoint (`private-api.iad.namespaceapis.com`), though, and whether that's a supported contract is unverified. Commands go through an `AgentService` (`StartExec`/`StreamExecLogs`, with replayable logs) reached as gRPC over HTTP/2 tunnelled through an authenticated WebSocket gateway. Files (SFTP) and terminals (SSH shell) go over SSH through the same WebSocket gateway. Workers can open outbound WebSockets and TCP, so it's technically plausible, but it means porting an HTTP/2-gRPC client and an SSH/SFTP client to workerd. That's a custom transport, not Connect-over-`fetch`. OIDC needs Namespace Support to register an issuer, and Cloudflare isn't a documented issuer, so start with a scoped, expiring Namespace token held as a Worker secret. Full findings: [research/namespace-api-from-workerd.md](../research/namespace-api-from-workerd.md).

## Comments

- Graduated: [Brain-to-Devbox transport](23-brain-to-devbox-transport.md) and [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md).
- DO TCP sockets live up to 15 min and bill duration; only 6 simultaneous outbound connections. Bound and reconnect gateway sessions.
