# Namespace API from workerd

Type: research
Status: open
Blocked by: 01
Research: branch `research/namespace-api-from-workerd`, findings at `.scratch/durable-runners/research/namespace-api-from-workerd.md` on that branch
Map: [../map.md](../map.md)

## Question

Can a Cloudflare Worker/DO drive a Namespace Devbox without the Node SDK? Using the published Connect/protobuf schema: which services and RPCs cover Devbox create/get/delete, command execution (start, stream/replay output, stop), file read/write/list, and terminal; are command, file and terminal transports reachable as plain HTTP or Connect streaming over `fetch`/WebSocket from workerd, or only via SSH/SFTP-like channels? And can Namespace trust a Cloudflare-issued OIDC token (or another Worker-compatible identity), or must we use a scoped token?
