# Workerd-compatible Namespace agent transport

## Answer (TL;DR)

- **No supported workerd/browser AgentService transport was found.** The current and latest `@namespacelabs/sdk` is `1.4.0`, published from `64c73d9461d95cc70aacf43602010036054cf77c` (2026-09-29). It exports no browser/worker entrypoint and declares Node-only `@connectrpc/connect-node`, `ws`, and `ssh2` dependencies. [npm metadata](https://registry.npmjs.org/@namespacelabs/sdk/1.4.0); [SDK package](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/package.json)
- The supported SDK command path is an authenticated gateway WebSocket carrying a raw byte stream to the `agent` Unix socket, then Node `@connectrpc/connect-node` gRPC over HTTP/2. `createConnection` is injectable, but it only replaces the *underlying socket*; Connect still calls `node:http2.connect()`. [SDK connection](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L171-L201); [Connect transport](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/grpc-transport.ts); [session manager](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/http2-session-manager.ts#L238-L266)
- Current workerd still explicitly has no HTTP/2 implementation: its `node:http2.connect()` is an importable stub that throws `ERR_METHOD_NOT_IMPLEMENTED`. Therefore neither the SDK nor a custom `createConnection` makes its command path run in a Durable Object. [workerd `http2.ts`](https://github.com/cloudflare/workerd/blob/main/src/node/http2.ts)
- A Worker can open the WebSocket and exchange binary frames, so a new pure-JS HTTP/2 client over that byte stream is technically conceivable. The SDK's cleartext `baseUrl: "http://devbox-agent"` plus direct socket injection is evidence that the target is an HTTP/2 cleartext (h2c prior-knowledge) byte service. It is **UNVERIFIED** that Namespace documents/supports that raw protocol for third-party clients, or that the agent accepts Connect/gRPC-web over HTTP/1.1 instead.
- Detached execution itself fits: `StartExec` returns an ID; `StreamExecLogs` replays retained output then follows live output; `StopExec` supports graceful/force cancellation. Replay has **no cursor/offset or reconnect token**: every reader begins from retained output. [Agent schema](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/proto/namespace/private/devbox/wire/wire_pb.ts#L2691-L2750); [command reference](https://namespace.so/docs/reference/typescript-sdk/devbox/commands)
- This AgentService cannot satisfy OpenCode's long-lived bidirectional stdin contract. It has only a bytes `stdin` field in the initial `RunCommand`, no `WriteStdin` and no client/bidirectional streaming RPC. The SDK's interactive input is instead an SSH shell channel. [schema](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/proto/namespace/private/devbox/wire/wire_pb.ts#L2691-L2750); [SSH terminal implementation](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L130-L141)
- **Recommendation:** do not build the walking skeleton on a Browser/Worker reimplementation of this private tunnel. Use a Node execution sidecar/relay running the supported Namespace SDK, or pause the native-transport map decision pending a Namespace-supported Worker transport. That relay is a Brain-owned execution protocol, so it is an explicit architectural change—not evidence that the native Namespace transport runs in workerd.

## Findings

### Version and supported client surface

The npm registry's latest tag is `@namespacelabs/sdk@1.4.0`; its provenance `gitHead` is `64c73d9461d95cc70aacf43602010036054cf77c`. GitHub `main` resolves to the same SHA (checked 2026-10-08). The published exports are `.`, `./api`, `./auth`, `./devbox`, `./vnc`, and generated `./proto` paths—there is no `browser`, `web`, `worker`, or alternate transport export. Its runtime dependencies are `ws` and `ssh2`; its peer dependency is specifically `@connectrpc/connect-node`, not the fetch/browser package. This confirms the prior pinned version is still current rather than superseded by a Worker transport. [registry package metadata](https://registry.npmjs.org/@namespacelabs/sdk/1.4.0); [package source at SHA](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/package.json)

`nsc`/the `devbox` CLI is not an alternative protocol established by public source in this investigation. The supported TypeScript Devbox documentation describes commands, files, and terminals through this same SDK surface; no documented HTTP/fetch AgentService endpoint, Connect-web endpoint, or gRPC-web endpoint was found. **UNVERIFIED:** the CLI's implementation and whether Namespace has an unpublished alternate transport.

### Exactly where the Node transport is coupled

After `Activate`, `ConnectionManager.connectAgent()` obtains an instance and ingress domain, issues a gateway token, and opens:

```
wss://gate.<ingress-domain>/<instance-id>/hsvc.unixsocket?name=agent
Authorization: Bearer <gateway token>
```

`GatewaySocket` adapts the `ws` client to a Node `Duplex`. `AgentConnection` passes that Duplex to `createGrpcTransport({ baseUrl: "http://devbox-agent", nodeOptions: { createConnection } })`; it intentionally permits only one consumption of that socket. [gateway and Adapter](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L20-L85); [agent construction](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L171-L201); [gateway dial](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L684-L739)

The injection point is real but insufficient: Connect's `NodeHttp2TransportOptions.nodeOptions` are passed to Node's `http2.connect()`. Its session manager unconditionally executes `http2.connect(authority, http2SessionOptions)` and then relies on the returned `ClientHttp2Session` for streams, PING, GOAWAY, etc. A replacement socket therefore cannot replace Node's HTTP/2 frame/state-machine implementation. [Connect option definition](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/node-transport-options.ts#L28-L47); [Connect `http2.connect` call](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/http2-session-manager.ts#L238-L266)

Workerd has changed Node compatibility substantially—`node:crypto`, `node:net`, and Node streams are now documented as supported—but not HTTP/2. Cloudflare lists `node:http2` among *non-functional stub modules*, and workerd source says it has no intention of implementing HTTP/2: `connect()` immediately throws. This is a current source-level confirmation, not merely an old documentation caveat. [Cloudflare Node compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/); [workerd stub](https://github.com/cloudflare/workerd/blob/main/src/node/http2.ts)

### Could a non-Node h2 client use the agent gateway?

At the byte level, this is plausible but not supported/proven:

1. Workers support outbound WebSockets with binary messages, so a Worker can establish the authenticated gateway tunnel and shuttle `Uint8Array`s. [Cloudflare WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/)
2. The Node SDK supplies an already-open socket to cleartext `http://devbox-agent`, rather than configuring TLS/ALPN. Node HTTP/2 uses prior knowledge for cleartext client sessions. That strongly indicates the Unix socket behind `name=agent` expects raw h2c bytes.
3. A pure-JS HTTP/2 framing/client implementation could generate the preface, SETTINGS, HPACK headers, DATA and RST_STREAM frames and multiplex a unary/server-streaming gRPC call over those WebSocket messages. This would be a replacement HTTP/2 stack, not merely a Connect transport configuration.

However, the gateway and agent server sources are not public in the searched Namespace repositories, and the public API documentation distinguishes generic unary HTTP calls from streaming procedures that require a protocol client. There is no evidence that the gateway advertises an HTTP/1.1 upgrade, that its Unix socket accepts Connect protocol or gRPC-web, or that Namespace commits to raw h2c compatibility for external clients. Treat all three as **UNVERIFIED**. In particular, a normal browser Connect client over `fetch` is not a drop-in substitute: it uses HTTP/1.1-compatible Connect/gRPC-web-style request framing, whereas this SDK selects the Node HTTP/2 gRPC transport. [Namespace public API streaming note](https://namespace.so/docs/reference/api); [SDK transport choice](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L171-L201)

### What AgentService does and does not provide

The generated service lists unary `StartExec`, `StopExec`, and `ListLogs`; server-streaming `RunExec` and `StreamExecLogs`; and unrelated state/port/git/session operations. There is no client-streaming or bidirectional method in that descriptor and no `WriteStdin` message/method. `RunCommand.stdin` is a one-time `ValueOrSecret` bytes field. A fully general HTTP/2 client could implement bidi *if the server exposed it*, but cannot invent a bidi execution API absent from AgentService. [generated descriptor and request messages](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/proto/namespace/private/devbox/wire/wire_pb.ts#L2691-L2750)

The detached subset behaves as follows:

| OpenCode-relevant property | Evidence / result |
| --- | --- |
| Start detached work | `StartExec` returns agent-local `exec_id`; a started command survives a client disconnect. **Supported by the SDK.** |
| Read output later and live | `StreamExecLogs(exec_id)` first replays retained bytes and then follows live output through a final result chunk. **Supported by the SDK.** |
| Cursor / resume semantics | No request cursor, byte offset, sequence number, or automatic reconnect exists. Each reader independently starts from all retained output. The Brain must deduplicate/persist its own observed output if a reconnect occurs. **Supported semantics, but not cursor semantics.** |
| Cancel | `StopExec` accepts graceful (`SIGTERM`) or force (`SIGKILL`), without waiting for exit. **Supported by the SDK.** |
| Incremental stdin / stdio MCP | Initial stdin only; no Agent RPC writes after start. **Not supported by AgentService.** |

The documentation makes the replay/no-cursor result explicit: each `logs()` call is an independent reader, does not track position, and does not reconnect. It also documents that executions and retained logs may be lost when the VM is replaced or records are evicted. [Namespace commands reference](https://namespace.so/docs/reference/typescript-sdk/devbox/commands#execution-logs); [SDK execution contract](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/models.ts#L183-L220)

### SSH, SFTP, and a possible interactive escape hatch

Files and interactive terminals travel through a second gateway tunnel, `?name=ssh`. The SDK gives that byte stream to `ssh2.Client.connect({ sock })`; the terminal is `Client.shell()` and supports ongoing `write`, while files use an SFTP channel. [SDK SSH connection](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L742-L790); [terminal and SFTP](https://github.com/namespacelabs/typescript-sdk/blob/64c73d9461d95cc70aacf43602010036054cf77c/src/devbox/connection.ts#L85-L168)

Unlike HTTP/2, the relevant runtime primitives now exist: Cloudflare documents native `node:net` as a wrapper around Workers TCP sockets and native `node:crypto` (with stated exceptions), and `ssh2` has a pure-JS crypto fallback when its optional native addon cannot load. The SDK's use of a supplied `sock` means it does not need `ssh2` to originate TCP or DNS. [Cloudflare net](https://developers.cloudflare.com/workers/runtime-apis/nodejs/net/); [Cloudflare crypto](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/); [ssh2 client supplied socket path](https://github.com/mscdex/ssh2/blob/v1.17.0/lib/client.js#L1119-L1137); [ssh2 optional native crypto binding/fallback](https://github.com/mscdex/ssh2/blob/v1.17.0/lib/protocol/crypto.js#L12-L25)

This makes a workerd SSH/SFTP experiment more promising than the HTTP/2 route, but it is still **UNVERIFIED** end-to-end: `ssh2` has not been bundled and handshake-tested under this repository's Wrangler/workerd version, and the maintained Namespace SDK still needs its Node `ws` GatewaySocket adaptation. If it does run after replacing gateway dialing with Worker `fetch`-upgrade WebSocket plumbing, SSH provides the needed long-lived bidirectional stdin and SFTP files—but through the SSH protocol, not AgentService. It must also respect Durable Object socket lifetime/cost constraints. [Workers TCP socket considerations](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/#considerations)

### Smallest viable upstream changes

For *detached commands only*, Namespace could make this supported with either:

1. a Worker/browser SDK entrypoint that dials the gateway using Workers WebSocket APIs and supplies a maintained h2c-over-WebSocket client; or
2. a documented gateway endpoint offering Connect/gRPC-web over HTTP/1.1 `fetch` (including server streaming) and generated browser client configuration.

Both need an explicit supported contract for gateway URL formation, bearer auth, WebSocket message/byte-stream behavior, close/error semantics, and the agent protocol version. An SDK abstraction accepting a generic transport would improve maintainability but, alone, does not solve workerd's missing HTTP/2 implementation.

For the full OpenCode Shell/stdio-MCP contract, Namespace also needs an interactive execution API: for example `OpenExec`/`AttachExec` as a bidirectional stream with input, stdout/stderr, exit, cancellation and resumable output cursor semantics—or a documented workerd-compatible SSH/SFTP client path. The former is preferable for a Durable Object because it avoids embedding SSH/SFTP just to execute commands. A cursor/acknowledged replay token would additionally prevent duplicate log delivery across a DO reconnect. These are Namespace product/API changes, not a Brain-owned protocol.

## Implications for the map

- **Walking skeleton choice:** keep the current direct-workerd skeleton free of Namespace command/file integration. Do **not** select “native Namespace transport from the Brain” yet: the maintained command path cannot run because `node:http2` throws, and AgentService is insufficient for OpenCode's interactive stdin even if h2c were reimplemented.
- **If progress is required now:** make the architecture decision explicit and use a separately deployed Node relay/runner that owns the supported `@namespacelabs/sdk` connection. The Brain calls that relay over a narrow authenticated protocol. This is operationally viable but contradicts the map preference against a Brain-owned execution protocol, so it needs its own ADR/ticket rather than being smuggled in as a transport adapter.
- **Most valuable next prototype (no Namespace resources until authorised):** create a temporary Worker bundle that imports the current `ssh2` stack and substitutes a Worker WebSocket-to-Duplex adapter, then run a purely local protocol fixture to establish whether Wrangler/workerd can bundle/load it. This settles only runtime packaging, not Namespace authentication or gateway interoperability.
- **Upstream ask:** ask Namespace to state whether `hsvc.unixsocket?name=agent` is a supported raw h2c API and whether it can provide a Worker/browser client or a Connect/gRPC-web endpoint. Separately ask for a bidi exec/stdin API and resumable log cursor. Until those answers, direct h2c-over-WebSocket is **UNVERIFIED** and should not be production architecture.
- **New tickets suggested:** (1) “Namespace-supported Worker Agent transport and protocol contract”; (2) “OpenCode interactive stdin/files capability mapping: SSH-in-workerd vs new Agent bidi API”; (3) only if the relay option is chosen, “secure Node runner/relay protocol, identity, lifecycle, and failure recovery.”

## Sources

- Namespace Labs, [`typescript-sdk` at `64c73d9461d95cc70aacf43602010036054cf77c`](https://github.com/namespacelabs/typescript-sdk/tree/64c73d9461d95cc70aacf43602010036054cf77c): published transport implementation and generated AgentService schema.
- npm, [`@namespacelabs/sdk@1.4.0` metadata](https://registry.npmjs.org/@namespacelabs/sdk/1.4.0): latest dist-tag version, dependencies, exports, and `gitHead`.
- Namespace, [Run commands](https://namespace.so/docs/reference/typescript-sdk/devbox/commands) and [Public API](https://namespace.so/docs/reference/api): documented detached execution/replay behavior and streaming protocol caveat.
- ConnectRPC, [`connect-es` v2.2.0 Node gRPC transport](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/grpc-transport.ts), [transport options](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/node-transport-options.ts), and [HTTP/2 session manager](https://github.com/connectrpc/connect-es/blob/v2.2.0/packages/connect-node/src/http2-session-manager.ts): Node HTTP/2 dependency and `createConnection` scope.
- Cloudflare, [Node.js compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/), [workerd HTTP/2 stub](https://github.com/cloudflare/workerd/blob/main/src/node/http2.ts), [WebSockets](https://developers.cloudflare.com/workers/runtime-apis/websockets/), [TCP sockets](https://developers.cloudflare.com/workers/runtime-apis/tcp-sockets/), [Node crypto](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/), and [Node net](https://developers.cloudflare.com/workers/runtime-apis/nodejs/net/).
- mscdex, [`ssh2` v1.17.0 client](https://github.com/mscdex/ssh2/blob/v1.17.0/lib/client.js) and [crypto implementation](https://github.com/mscdex/ssh2/blob/v1.17.0/lib/protocol/crypto.js): supplied-socket operation and optional native crypto acceleration with JavaScript fallback.
