# Workerd-compatible Namespace agent transport

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Can the supported Namespace Devbox agent transport (the authenticated gateway WebSocket plus command gRPC) run from Cloudflare workerd without introducing a Brain-owned execution protocol? Establish whether Namespace has a workerd/browser transport, whether its Node SDK can accept a compatible HTTP/2-over-WebSocket implementation, or what minimal upstream SDK/Namespace change would make it possible. Confirm the resulting transport supports detached command start, output replay, cancellation, and stdio needed by the OpenCode Shell and MCP contracts.

## Comments

- [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md) proved the maintained Node SDK can create and execute on a Devbox with browser credentials, but its command transport imports `@connectrpc/connect-node` and Node HTTP/2, which Cloudflare documents as non-functional in workerd.
- The map decision in [Brain-to-Devbox transport](23-brain-to-devbox-transport.md) remains in force: use Namespace's native transport rather than adding a Brain-owned execution agent.
