# stdio MCP after a dropped Devbox connection

Type: grilling
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

[SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md) showed that a stdio MCP server spawned through the Devbox-placed Location's `Environment` works over an SSH exec channel. When the connection drops, though, the server process dies and OpenCode never restarts it. `onClose` marks it `failed`, every later call returns "Not connected", and OpenCode only recovers an HTTP session expiry (`packages/core/src/mcp/index.ts`, `watch`/`recover`). [ADR 0001](../../../docs/adr/0001-ssh-only-devbox-transport.md) assumed "stdio MCP restarts after any drop". How should a Devbox-side stdio MCP server come back?

- (a) **The Brain reconnects it.** When a link reconnects, the Brain reconnects the MCP servers of the Locations on that Workspace. The public `mcp.connect` addresses a Location by directory only, so this needs an in-process handle or a replaced `Mcp` node.
- (b) **The wrapper keeps the server alive across drops.** The server runs detached, like a Shell job, with reattachable stdin/stdout (FIFOs or a Unix socket), and the exec channel only relays.
- (c) **Upstream restart-on-close for stdio servers**, as OpenCode already does for an HTTP session expiry.

Weigh lost in-flight calls, server state, and what happens on a Brain restart, which also kills the server, and on a Devbox stop.
