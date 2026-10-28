# Effect architecture

Applies to the Effect workspaces' production code: `brain/src`, `fs-agent/src`, `sprites/src`, `worker/src` and
`contracts/src` and `pwa/src`. `sandbox/` stays portable and Promise-based. The PWA's one
`ManagedRuntime` lives in `session/controller.svelte.ts`; components use that Promise-facing
adapter, not Effect programs. Service-worker event callbacks are a separate browser context
with native `waitUntil`/`respondWith` Promise contracts, not a second application runtime.
`pnpm run lint:effect` (part of `typecheck`) enforces what syntax can show; `code-review` holds the
rest of this document as the Standards axis. Look up Effect APIs with the `effect` skill.

## Seams

A **seam** is any capability whose implementation can differ: another host, provider, transport, or
a test. Every seam has all of these:

1. **A `Context.Service` whose interface names the capability**, in the callers' terms. The
   mechanism stays inside one implementation: no argv builders, ssh options or rsync hosts in the
   interface. Members return `Effect` or `Stream`.
2. **At least two Layers**: `layer` for production and an alternative such as `layerTest` (Effect's
   naming), an in-memory store, or a local-disk backend.
3. **One contract test suite run against every Layer.** A new implementation joins by adding one more
   suite invocation.
4. **Implementations built inside their Layer.** The Layer `yield*`s its dependencies; helpers are
   `Effect.fn`s that `yield*` what they need, so each dependency shows in the requirements type. The
   composition root provides Layers, and tests provide Layers too.
5. **Alternatives as Layers.** A behaviour flag (`sharedDisk: true`) or an optional injection
   parameter (`sdk?`, `fetch?`) marks a missing Layer.

- **OpenCode layer-node replacements** are Effects that `yield*` their services and return the
  `X.node.replace(...)` value (for example `routedPtyReplacement` in `brain/src/routing/pty.ts`).
  The composition root (`brain/src/seams.ts`) `yield*`s them, so no service is passed as an
  argument.
- **Process facts** such as the boot ID and the Brain's own environment are a service
  (`BrainProcess`, read through Effect's `ConfigProvider`), not module-level values or
  `process.env`.
- **HTTP seams** take `HttpClient` from context. `layer` provides the platform client, and tests
  provide `FetchHttpClient.Fetch` instead of injecting a `fetch` parameter
  (`worker/src/brain-rpc.ts`).

Reference: `SandboxFiles` in `fs-agent/src/sandbox-files.ts` (interface plus `SandboxFileBackend`
service), its agent and local backends, and `brain/test/sandbox-files.test.ts` (one contract, three
implementations).

| Rule | Catches |
| --- | --- |
| `seam-no-promise-shape` | `Promise` in an interface, type alias or `Context.Service<…>` beside a service |
| `seam-no-plain-class` | a class that extends nothing; state belongs in `Ref`/`RcMap` inside a Layer |
| `seam-no-passed-services` | a `yield* SomeTag` value passed to a plain function call, including same-file `makeX(service)` constructors |

## Effect throughout

| Instead of | Use | Rule |
| --- | --- | --- |
| `node:fs`, `node:child_process`, `node:http`, `node:net`, `node:timers`, `node:module` | `FileSystem`, `ChildProcessSpawner`, `HttpServer`/`HttpClient`, `Socket`, `Schedule` | `effect-no-node-io` |
| `async`, `new Promise`, `Promise.*`, `.then` | `Effect.gen`, `Effect.fn`, `Stream` | `effect-no-promise` |
| `Effect.run*` inside the program | `Effect.forkScoped`, `FiberSet`; a captured runtime at a boundary | `effect-no-run` |
| `throw` | `return yield* new SomeTaggedError(…)` | `effect-no-throw` |
| `console.*` | `Effect.log`, `Effect.logWarning`, `Effect.logError` | `effect-no-console` |
| `process.env` | `Config` (`Config.String`, `Config.Port`, `Config.Redacted` for secrets) | `effect-no-process-env` |
| `setTimeout`, `setInterval` | `Effect.sleep`, `Effect.timeout`, `Schedule` | `effect-no-timers` |
| `Schema.decodeUnknownSync` and other `*Sync` codecs | `Schema.decodeUnknownEffect`, `Schema.decodeUnknownOption`, `Schema.is` | `effect-no-sync-schema` |
| `new Map` inside a Layer | `RcMap`, `Cache`, `Ref`, `SynchronizedRef` | `effect-no-map-in-layer` |

`node:path`, `node:url`, `node:os` and `node:crypto` are pure helpers and stay allowed.

## Boundaries

A **boundary** is where a contract we do not own forces non-Effect code: the Workers `fetch` export,
Node's `registerHooks`, an OpenCode interface with Promise or callback members (such as
`Watcher.NativeInterface`), the portable `@remote-opencode/sandbox` backend, or a process
entrypoint. Bundle size, startup time, convenience and test access are not boundaries; measure a
cost before citing it (Effect added about 20 ms to the fs agent's start).

- **Wrap a third-party Promise or throwing call** with `Effect.tryPromise`, `Effect.promise` or
  `Effect.try`. The rules skip those bodies, so keep each body to the third-party call itself.
- **Write a Promise-facing adapter** as one declaration with `// effect-boundary: <the contract that
  forces it>` on the line directly above it, after any JSDoc. The marker exempts the whole
  declaration, so the adapter only translates; the Effect service does the work. Bridge with a
  runtime captured from the layer (`FiberSet.makeRuntimePromise`, `Effect.runPromiseWith`).
- When the boundary's contract comes through a banned Node import (`node:module` for
  `registerHooks`, `node:http` for `NodeHttpServer.make`), the import needs its own marker with
  the same reason, because `effect-no-node-io` matches the import.
- The marker is the only exemption. `lint:effect` rejects every `ast-grep-ignore` comment.

## Fixing findings

When a rule or reviewer flags a pattern, sweep the whole changeset for that pattern and fix every
instance, including those in files nobody cited.

## Rule maintenance

Rules live in `tooling/ast-grep/rules/`, with valid and invalid cases in `rule-tests/` (no
snapshots) and the shared `effect-boundary` and `effect-wrapped` utilities in `utils/`.
`tooling/lint-effect.ts` owns the scanned paths and runs the rule tests, the scan and the
suppression check. ast-grep comes from `mise.toml`.

A `has` or `inside` sub-rule that compares a node against a metavariable bound earlier (for example
`has: { kind: import_specifier, has: { field: name, pattern: $FN } }`) tests only the first candidate.
Match the argument rather than the call, or put the metavariable in a `pattern`, and cover the
second-candidate case with a test.
