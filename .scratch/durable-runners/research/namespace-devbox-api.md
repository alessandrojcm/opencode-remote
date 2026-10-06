# Namespace Devbox API capabilities

## Answer (TL;DR)

- Namespace can create, start, stop, inspect, label, and permanently delete a Devbox. Creation accepts a Linux image/reference or a saved Blueprint; macOS uses Namespace-managed images. A `start: false` Devbox is possible. [Namespace Devbox management](https://namespace.so/docs/reference/typescript-sdk/devbox/manage)
- The managed TypeScript Devbox SDK is documented for a Node.js application, not workerd. **UNVERIFIED:** whether its Node transport, filesystem/SFTP implementation, and terminal transport bundle and run in Cloudflare Workers. Do not make it the Brain's runtime dependency without a spike. [SDK overview](https://namespace.so/docs/reference/typescript-sdk)
- A Brain can call Namespace's documented public API over `fetch`: unary Connect RPCs are JSON `POST`s with `Authorization: Bearer`; the API documentation explicitly says any HTTP-capable language can call it. Streaming RPCs require Connect stream framing or a generated client. [Namespace Public API](https://namespace.so/docs/reference/api)
- Commands have a suitable detached execution model: start structured argv or shell-script executions, persist the execution ID in the Brain, then reconnect to read status, replay retained output, follow live output, or stop it. A disconnect from the caller does not stop a detached execution. [Command SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/commands)
- Namespace supports interactive terminal/PTY semantics (input, output callbacks, resize, exit) but the SDK terminal is connection-bound and cannot be reattached later. For a durable Brain this needs a relay/reconnect design; direct workerd compatibility is **UNVERIFIED**. [Terminal SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/terminals)
- The Devbox SDK supplies remote file read/write, byte ranges and streams, directory listing, create/remove/rename/copy, plus single-file upload/download. It has no documented first-class recursive search API; run `find`/`rg` remotely instead. Its upload/download API takes local paths, so it is not directly usable in a filesystem-less Brain. [File SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/files); OpenCode source: `/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts:109-138`.
- Auto-stop is configurable and maximum runtime is plan-bounded (Developer 4h, Team 5h, Business 24h); stopping preserves storage, deletion removes it. Ephemeral Devboxes delete their instance and storage when they stop. [Devbox lifecycle](https://namespace.so/docs/devbox/lifecycle); [Agent Devboxes](https://namespace.so/docs/devbox/agents)
- The documented price is $0.004 per Devbox Minute: Linux S/M/L/XL consume 1/2/4/8 Devbox Minutes per wall-clock minute; macOS M/L consume 15/30. Persistent bytes cost $0.20/GB-month. Namespace documents no quantitative startup-latency SLO; **UNVERIFIED** beyond its qualitative “after a few seconds” UI guidance. [Namespace pricing](https://namespace.so/pricing); [Devbox overview](https://namespace.so/docs/devbox)
- A Namespace bearer token is required for every API call. Namespace recommends OIDC workload federation for automation; its documented federation providers do not include Cloudflare Workers. Therefore Worker-to-Namespace workload identity is **UNVERIFIED**; use a scoped, expiring revokable Namespace token held as a Worker secret unless Namespace confirms a compatible Cloudflare OIDC issuer/trust setup. [Public API authentication](https://namespace.so/docs/reference/api); [Devbox SDK authentication](https://namespace.so/docs/reference/typescript-sdk/devbox/authentication)

## Findings

### Lifecycle, images, Blueprint, and retention

`client.devboxes.create()` can create from a direct Linux image reference/name, from a Blueprint, or as macOS (where custom image selection is forbidden). It supports a repository checkout/ref, labels, private/workspace access, `ephemeral`, volume size, network policy, callback endpoint, and `start`; default creation waits for a ready Devbox. `get`, `start`, `stop`, `delete`, and `update` are also documented. [Namespace Devbox management](https://namespace.so/docs/reference/typescript-sdk/devbox/manage)

Namespace Blueprints are reusable definitions with image, size, site, access, environment, persistent volume size, ephemeral behavior, network policy, busy timeout, init script, and version-control checkout. Updates replace the definition wholesale and are last-write-wins, so a Project-owned Blueprint needs application-level version/concurrency handling. [Namespace Blueprint SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/blueprints)

Images may be registered from an image reference; Namespace can optimize a registered image for a site, and that operation can take several minutes. Image metadata can configure workspace dir, shell, lifecycle commands, and session commands. This supports a prebuilt Project Blueprint/image, rather than building a Dockerfile at every Session start. [Namespace Image SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/images)

A normal Devbox preserves storage across explicit stop/start, but delete removes the Devbox and persistent storage irreversibly. An ephemeral Devbox ties instance and storage to one run and deletes both on stop. [Devbox lifecycle](https://namespace.so/docs/devbox/lifecycle); [Agent Devboxes](https://namespace.so/docs/devbox/agents)

For idle stop, Namespace counts open SSH/IDE connection, a session created in the previous 15 minutes, or a task marker; it explicitly warns a long build can otherwise be stopped mid-work. The hard maximum duration applies regardless of activity. This platform policy is not the same as the map's prospective Session-level idle policy. [Devbox lifecycle](https://namespace.so/docs/devbox/lifecycle)

### Commands, output, and PTYs

`exec()` and `shell()` run foreground commands and return stdout, stderr, exit code, and signal. `executions.start()` / `startShell()` return promptly with a Devbox-local execution ID; `status`, `logs`, `wait`, and `stop` can be used from a later process. Log readers replay buffered output and then follow it; individual readers do not reconnect automatically. Execution handles/logs are local to a Devbox and may disappear when its machine is replaced or execution is evicted. [Namespace Command SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/commands)

For a command lasting longer than the Brain request/connection, detached execution is the clear fit. The Brain must persist `{Devbox ID, execution ID}` before relying on completion and must tolerate the ambiguous outcome when a start request disconnects after the command reached the agent; Namespace specifically directs callers to `executions.list()` before retrying. [Namespace Command SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/commands)

`terminal.open()` provides a pseudo-terminal with `write`, `resize`, `onData`, `onExit`, `onError`, and `wait`. Namespace says it is tied to its connection and does not persist for reattachment; this does not directly satisfy OpenCode's durable `Pty` replacement without a Brain-managed terminal protocol. [Namespace Terminal SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/terminals)

### Files and search

The SDK's `fs` supports read as UTF-8/bytes/`ReadableStream`, byte ranges, write, existence check, rename, recursive mkdir/remove/copy, and immediate directory listing. It says filesystem operations use an SFTP or command session and auto-start stopped Devboxes. It does not document search/glob/recursive listing. [Namespace File SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/files)

The Brain cannot use its own local filesystem in the current workerd profile: OpenCode deliberately makes `FileSystem.read/list/find/write`, `FileSystemSearch.find`, and PTY creation unavailable pending a remote sandbox. OpenCode source: `/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts:19-32,109-138`.

Consequently, implement remote read/write/list directly over the Devbox connection/API or through a minimal command agent; implement search using a safe, structured remote `rg`/`find` invocation. **UNVERIFIED:** the exact public Connect RPCs needed to reproduce Devbox SFTP/file operations from bare `fetch`; Namespace's public API guide only supplies the generic unary JSON POST wire shape and warns that streaming needs a client. [Namespace Public API](https://namespace.so/docs/reference/api)

### Networking and authentication

The public API is Protobuf-defined and available over gRPC and Connect. Namespace documents the Connect unary form as an HTTP POST with JSON and bearer authorization, and says it can be called by any HTTP-capable language/tool. Thus workerd `fetch` can make unary calls, subject to selecting the correct service endpoint and implementing the published request/response schema. [Namespace Public API](https://namespace.so/docs/reference/api)

Namespace documents `x-nsc-ingress-auth: Bearer <ingress access token>` for programmatic calls to an authenticated public ingress. Devbox shareable HTTP URLs also require Namespace authentication; port forwarding is a local long-running CLI tunnel and therefore is not a Brain-to-Devbox transport. [Namespace ingress](https://namespace.so/docs/architecture/networking/ingress); [Devbox URLs](https://namespace.so/docs/devbox/url)

Every API call uses a Namespace bearer token. Namespace recommends an OIDC trust relationship and exchange for an automated workload, with scoped short-lived credentials; when federation is unavailable, it recommends a revokable scoped/expiring token. The listed federation guides are OIDC generally plus GitHub Actions, CircleCI, GCP, AWS, and RWX, not Cloudflare. [Namespace Public API](https://namespace.so/docs/reference/api); [Namespace federation index](https://namespace.so/docs/federation)

The TypeScript SDK's default authentication relies on token files and its examples use Node facilities (`process`, `Buffer`). Its installation page says “Node.js application.” This is strong evidence to avoid assuming workerd compatibility, but it is not proof of incompatibility; it remains **UNVERIFIED** pending a Worker bundle/runtime spike. [Namespace TypeScript SDK](https://namespace.so/docs/reference/typescript-sdk); [Devbox authentication SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/authentication)

### Costs and latency

Namespace bills Devboxes at $0.004 per Devbox Minute and persistent storage at $0.20/GB-month. The published S/M/L/XL usage multipliers make Linux equivalent wall-time rates $0.004/$0.008/$0.016/$0.032 per minute; macOS M/L are $0.060/$0.120 per minute. These are derived from the published rate and multipliers. [Namespace pricing](https://namespace.so/pricing)

The docs state that `create()` waits until ready, document a 90-second default connection timeout in the SDK, and describe dashboard creation as ready “after a few seconds.” They publish no startup distribution, cold/warm guarantee, or API creation SLO. **UNVERIFIED:** expected startup latency for a Project Blueprint at the target site. [Devbox Client SDK reference](https://namespace.so/docs/reference/typescript-sdk/devbox/devbox-client); [Devbox overview](https://namespace.so/docs/devbox)

## Implications for the map

- **02 — OpenCode remote execution seam:** Namespace covers the required operational categories, but its SDK cannot be assumed workerd-safe. Design the replacement services against a Brain-owned remote-execution adapter, initially implemented with documented unary Connect `fetch` calls plus a narrow Devbox transport; do not leak the Node SDK into OpenCode services. Detached execution IDs and their replayable logs map naturally to Shell/process work, while PTY needs a separate connection-bound relay design.
- **07 — Persisting uncommitted Devbox work:** destruction really removes persistent storage, and Namespace execution IDs/logs are also Devbox-local. The map must persist the Session branch/sync checkpoint outside the Devbox before deletion; normal stop is not sufficient if the intended policy is destroy-on-idle.
- **11 — Devbox lifecycle policy:** Namespace has an auto-stop mechanism and an absolute maximum duration, but auto-stop uses SSH/session/task-marker signals that the detached Brain model may not maintain. The Brain must own Session activity, explicitly delete to enforce “throwaway,” and rebuild around the platform hard deadline. Decide whether to set Namespace `busyTimeoutMs`/task markers for detached commands.
- **12 — Blueprint definition and authorship:** a Namespace Blueprint can directly express image, setup (`initScript`), checkout, volume, network policy, and ephemeral behavior; registered images can be optimized per site. Blueprint updates are wholesale last-write-wins, so map a versioned Project Blueprint to Namespace names/versions and decide whether it is per-User or per-Project.
- **13 — Credential storage and injection:** Namespace supports bearer tokens, OIDC federation, scoped revokable tokens, vault-backed environment secrets, and ingress access tokens. Cloudflare workload federation has not been verified; ticket 13 must choose a short-lived token broker or a scoped token stored in Worker Secrets, and ensure Devbox GitHub/model credentials are injected without exposing their values to the Brain/agent.
- **New research ticket:** prove a minimal Cloudflare Worker implementation against the published Connect schema: lifecycle create/get/delete; whether Devbox command and file transports are exposed as usable raw HTTP/streaming APIs; and exact Cloudflare-to-Namespace OIDC trust configuration. This is a blocking integration spike, not product-code work.
- **Out of scope for the initial map:** pooled/warm Devboxes contradict the one-Devbox-per-Session throwaway constraint and risk state bleed; only reconsider after strong per-Session reset/isolation semantics and cost evidence.

## Sources

- Namespace, [Public API](https://namespace.so/docs/reference/api) — public Connect/gRPC API, JSON unary fetch shape, streaming caveat, endpoint families, bearer/federation auth.
- Namespace, [Devbox management SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/manage) — lifecycle and creation inputs.
- Namespace, [Commands SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/commands) — command, detached execution, replayable logs and stop semantics.
- Namespace, [Terminal SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/terminals) — connection-bound PTY API.
- Namespace, [Files SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/files) — remote filesystem operations and SFTP/command-session implementation note.
- Namespace, [Blueprint SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/blueprints) and [Image SDK](https://namespace.so/docs/reference/typescript-sdk/devbox/images) — reusable configurations and image optimization.
- Namespace, [Devbox lifecycle](https://namespace.so/docs/devbox/lifecycle), [Agent Devboxes](https://namespace.so/docs/devbox/agents), and [Devbox spec](https://namespace.so/docs/reference/devbox-cli/spec-file) — retention, ephemeral behavior, hard limits and configuration.
- Namespace, [Ingress](https://namespace.so/docs/architecture/networking/ingress), [Devbox URLs](https://namespace.so/docs/devbox/url), and [Pricing](https://namespace.so/pricing) — external access/auth and published pricing.
- OpenCode V2 source, `/Users/alessandro.cuppari/.local/share/opencode/repos/github.com/anomalyco/opencode@v2/packages/server/src/workerd.ts:19-32,109-138` — unavailable local services requiring remote backing.
