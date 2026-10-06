# Brain-to-Devbox transport

Type: grilling
Status: open
Blocked by: 24
Map: [../map.md](../map.md)

## Question

How does the Brain talk to a Devbox for commands, files and (optionally) terminals? Options: (a) speak Namespace's gateway protocols from workerd: gRPC over HTTP/2 over WebSocket for commands, SSH/SFTP for files and PTY; (b) bake a small Brain-owned execution agent into every Blueprint image, exposing a simple HTTP/WebSocket API through Namespace ingress with an access token, and use Namespace's API only for lifecycle; (c) commands-only via `StartExec`/`StreamExecLogs`, with file operations implemented as structured commands. Weigh workerd feasibility, durability across DO eviction (reattachable execution IDs), the 6-connection limit, security, and how much it couples us to Namespace.

## Comments

- From [Durable Object topology and ownership](09-durable-object-topology.md): the Brain is per User and runs any number of Sessions. Decide whether the SSH/SFTP and gRPC-over-HTTP/2 transport runs in the Brain's single thread or in one DO per Devbox that the Brain calls over RPC. The walking skeleton's stress test should measure transport CPU.
- Correction: the 6-connection limit only covers connections still waiting for response headers (Workers limits docs), so long-lived gateway streams do not consume it.
