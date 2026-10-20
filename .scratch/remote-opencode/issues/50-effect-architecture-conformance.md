# Make Brain, Sprites and Worker conform to the Effect architecture rules

Type: task
Status: resolved
Spec: [Effect architecture](../../../docs/agents/effect-architecture.md)

## Outcome

`brain/src`, `sprites/src` and `worker/src` follow [Effect architecture](../../../docs/agents/effect-architecture.md): every seam is a `Context.Service` with swappable Layers and one contract test, code is Effect throughout, and the only non-Effect code is a thin adapter under `// effect-boundary: <reason>` at a contract we do not own. `mise exec -- pnpm run verify` is green again; it has been red since the rules landed.

## Context

- The session that built ticket 31 cut corners, and the User had to point them out file by file. Asked why its fs agent wasn't Effect, it cited a bundle-size cost that turned out to be about 20 ms of startup. Asked about `files/agent.ts`, it admitted to raw `spawn` Promises, a hand-rolled stream wrapper, sync reads, a `Map` cache and `console.warn`, then fixed only that one file. The session was `ses_eacb3ae13ffewuJdTYPfGR3dtf`; the retro run was `run_mvffbrcy0001xci7`.
- In response, the rules now exist as a policy (`docs/agents/effect-architecture.md`), an `effect` skill (`.agents/skills/effect/`) and ast-grep rules (`tooling/ast-grep/`, run by `tooling/lint-effect.ts` from `pnpm run typecheck`).
- At the time of writing they report **86 findings: Brain 75, Sprites 7, Worker 4**. Lint can't see the seam problems listed under "Review-only problems", and those matter as much as the findings.
- Repo state:
  - The policy and rule files are uncommitted and not yet on any branch.
  - The Brain code is ticket 31's uncommitted work on `task/31-routed-brain`, which is stacked on `task/30-sprites-rpc`.
  - The Sprites and Worker code is committed (tickets 26 and 30).
  - Nothing is committed without the User's go-ahead.

## Steps

1. **Load the `effect` and `codebase-design` skills, and read the policy doc.** Done when you can say, for each seam in the inventory, which Layers it will have and what its contract test covers.
2. **Ask the User where this work lands.** For example: the Brain fixes inside ticket 31's branch, and the Sprites/Worker fixes as a separate commit on a branch the User names. Also confirm whether ticket 33 (Access gateway) is about to replace `worker/src/index.ts`, in which case its fix moves there.
3. **Fix the seams first,** because they decide the structure. Use the review-only list and the `seam-*` findings. Done when every seam below has a production `layer`, an alternative Layer and one contract suite that runs against both. Tests provide Layers instead of calling `new Router(...)`, `makeX(...)` or `sshTransport(...)` directly.
4. **Fix the `effect-*` findings.** Each pattern's Effect replacement is in the policy table. Look up every API in `node_modules/effect` before using it, as the skill says. Done when the only `effect-*` findings left are in the declarations you'll mark in step 5.
5. **Mark the real boundaries.** These are the "Boundaries (mark, don't rewrite)" rows below. Each one becomes a thin adapter that bridges through a runtime captured from its Layer (`FiberSet.makeRuntimePromise`, `Effect.runPromiseWith`). Adding a marker anywhere else needs the User's agreement first.
6. **Sweep the whole changeset.** For every pattern you fixed, search for the remaining instances, including in tests and in files no finding pointed at. Done when `rg -n "new Router\(|make[A-Z]\w*\(|sharedDisk" brain/test sprites/test worker/test` finds only intentional uses, and each of those has a comment saying why.
7. **Verify.**
   - `mise exec -- pnpm --filter @remote-opencode/brain build` before the Brain tests, because they read `brain/dist`.
   - Then `mise exec -- pnpm run verify`.
   - Update `brain/README.md`, `sandbox/README.md`, ticket 31's Implementation section and `docs/agents/effect-architecture.md` wherever a convention changed.

## Acceptance

- [x] `mise exec -- pnpm run verify` passes, and `lint:effect` reports 0 findings.
- [x] Every `// effect-boundary:` marker sits on a row of the "Boundaries (mark, don't rewrite)" table below or has the User's agreement, and each reason names the contract that forces it.
- [x] `SandboxRouter` (with its route store), `SandboxTransports`, `PluginMirror`, `PluginGuard`, the spawners, `SpritesSdk` and the Worker's Brain RPC client each have a production Layer, an alternative Layer and one contract suite that runs against both.
- [x] No interface describes a mechanism. In particular, `SandboxTransport` no longer exposes argv builders or rsync settings, and could be implemented over the Sprites exec API.
- [x] Behaviour is chosen by which Layer is provided: `sharedDisk` and the optional `sdk`/`fetch` injection parameters are gone.
- [x] The Brain routing, contract and integration tests still pass, and no call reaches the wrong Sandbox. The fake-ssh harness tests only the ssh transport Layer.

## Review-only problems (lint can't see these)

- **`routing/transport.ts`: `SandboxTransport` describes ssh, not a capability.** It exposes `exec(line)` and `terminal(line)` argv builders plus `rsync: { shell, host }`. Its consumers (spawner, Pty, plugin mirror, fs agent upload) build ssh command lines themselves.
  - Change: an interface for what callers need, such as running a process, opening a terminal and syncing a directory, with an ssh Layer and a local Layer.
  - Design test: the Sprites SDK exec API (`@fly/sprites` on Node; ticket 30's exec WebSocket in workerd) could implement it with no ssh vocabulary.
- **`plugins/mirror.ts` and `config.ts`: the `sharedDisk` flag.** It's a test escape hatch inside production code. Replace it with a no-op mirror Layer, chosen at the composition root from the route configuration.
- **`routing/transport.ts`: module-level side effect.** `BOOT_ID = randomUUID()` runs at import time. Make it a service, so tests can fix the value and pid-file cleanup can be tested.
- **Tests:**
  - `brain/test/routing.test.ts` and `brain/test/plugins.test.ts` construct implementations directly and swap ssh by putting a fake binary on `PATH`. Provide Layers instead.
  - Keep `fake-ssh.ts` only for the ssh transport Layer's own contract run.
- **`sprites/src/index.ts`: the `Sprites` service shape is `ReturnType<typeof makeSprites>`.** Declare it as an explicit interface.

## Inventory (lint findings at the time of writing)

Rerun `mise exec -- pnpm run lint:effect` for live positions. For one rule, run `mise exec -- ast-grep scan -c tooling/ast-grep/sgconfig.yml --filter <rule> brain/src`.

### Seams to restructure

| File | Findings | Fix |
| --- | --- | --- |
| `brain/src/seams.ts` | `seam-no-passed-services` ×15 (lines 83–89) | Make each routed replacement a Layer that `yield*`s its own dependencies, and provide the built services to it before handing it to `X.node.replace(...)`, for example with `Layer.provide`. |
| `brain/src/routing/router.ts` | `seam-no-plain-class`; `throw` ×4; `node:fs`; `new Map` in a Layer; `decodeUnknownSync` | Turn `Router` into the `SandboxRouter` interface with tagged errors and state in a `Ref`. Move project-route persistence behind its own store service: a `FileSystem` Layer plus an in-memory Layer. |
| `brain/src/plugins/mirror.ts` | `node:child_process`, `node:fs/promises`; Promise interface; `async`, `Promise.*`; `throw`; passed services | Give `PluginMirror` an Effect interface. Run rsync through the Brain spawner or the new transport capability. Deduplicate concurrent refreshes with an Effect primitive instead of a `Map` of Promises. See also the `sharedDisk` item above. |
| `brain/src/routing/spawner.ts` | passed services ×4; `Effect.runFork` (pid-file `forget`) | Build `makeSandboxSpawner`/`makeRoutedSpawner` inside their Layers. Fork the cleanup into the Layer's scope (`FiberSet`, `Effect.forkIn`). |
| `brain/src/files/agent.ts` | passed services (line 170) | Make `agentClient` an `Effect.fn` that `yield*`s `BrainSpawner` and `SandboxTransports`. |
| `brain/src/files/rpc.ts` | passed services (line 314) | Make `readRange` an `Effect.fn` that `yield*`s `LocalFiles`, or inline it. |
| `brain/src/files/local.ts` | passed services (line 177) | Build `LocalFiles` inside its Layer. |
| `sprites/src/index.ts` | `seam-no-promise-shape` ×5; `async`; `throw` | Make `SpritesSdk` a service with Effect methods: `layer` wraps `@fly/sprites` with `Effect.tryPromise` (map `ExecError` to its result inside the wrap), plus a `layerTest`. `Sprites` gets an explicit interface and `yield*`s `SpritesSdk`. Remove the `sdk` option. Keep `Sprites.layer({ prefix, token })` working for `sprites/test/live-smoke.ts`, and follow `sprites/README.md` for workerd. |
| `worker/src/brain-rpc.ts` | `async` fetch wrapper (line 67) | Add the credentials with `HttpClient.mapRequest`, and drop `connection.fetch`. Tests provide the HTTP layer instead (for example `FetchHttpClient.Fetch`). |

### Effect throughout

| File | Findings | Fix |
| --- | --- | --- |
| `brain/src/config.ts` | `node:fs`; `decodeUnknownSync` ×2; `throw` | Read settings with `Config` (`Config.Redacted` for the password) and files with `FileSystem`. Fail with tagged errors. |
| `brain/src/index.ts` | `process.env`; `console.log` | Read the configuration through `Config`, and use `Effect.log`. |
| `brain/src/handler.ts` | `Promise.resolve`, `runPromise(Effect.sync(...))`, `decodeUnknownSync` | Delete the file. Serve `/healthz` as an `HttpRouter` route in `server.ts`, and move `brain/test/handler.test.ts` accordingly. |
| `brain/src/server.ts` | `node:http`; `decodeUnknownSync(server.address())` | Get the address from the Effect `HttpServer` rather than decoding `server.address()`. If `NodeHttpServer` still needs `createServer`, mark only that import. |
| `brain/src/plugins/guard.ts` | `node:fs` (sync); `console.warn` | Use `FileSystem` and `Effect.logWarning`. The guard's logger callback becomes the Effect logger. |
| `brain/src/plugins/source.ts` | `console.warn` (line 100) | `Effect.logWarning`. |
| `brain/src/routing/transport.ts` | `process.env` in `forwardedEnv` | Read the Brain's own environment once, through a service or `Config`. |
| `worker/src/index.ts` | `async fetch`; `runPromise`; `decodeUnknownSync` | Write the handler with `HttpRouter.toWebHandler` and the JWT check as an Effect (`jose` inside `Effect.tryPromise`). Only the `export default { fetch }` adapter is a boundary. Hand this to ticket 33 if it is about to replace the file. |

### Boundaries (mark, don't rewrite)

Each of these becomes one thin adapter declaration under a marker that names the contract.

| File | Contract that forces it | Note |
| --- | --- | --- |
| `brain/src/plugins/runtime.ts` | Node's `registerHooks` resolve hooks are synchronous and throw | Mark the hook functions. |
| `brain/src/routing/watcher.ts` | OpenCode's `Watcher.NativeInterface`: a `publish` callback and `unsubscribe: () => Promise` | Bridge with a runtime captured from the Layer, not `Effect.runFork`/`runPromise`. Replace `console.warn` with `Effect.logWarning`. |
| `brain/src/routing/sandbox-backend.ts` | The portable `@remote-opencode/sandbox` `Backend` is Promise-based | Replace `Effect.runSync(Scope.make())` and the repeated `runPromise` calls with one captured runtime. The adapter only translates. |
| `brain/src/routing/environment.ts` | OpenCode's `makeLocalDriver(spawner)` takes a spawner | Mark that single call. |
| `brain/src/files/local.ts` | Possibly: Effect's `FileSystem` may have no `lstat`, typed directory entries or per-entry `fs.watch` | Check `node_modules/effect/src/FileSystem.ts` and platform-node's `NodeFileSystem.ts` first. Use them where they cover the need, and mark only the remainder. |

## Also fix

- **The root `typecheck` script runs steps twice.** `vp run -r typecheck` already runs the root package's own `tsc -p tooling/tsconfig.json` and `lint:effect` steps, and the shell chain then runs both again. Make each run once, and check with `vp run --last-details`.

## Comments

- 2026-10-19: Done in the working tree and uncommitted, by the User's choice; the User decides where each part lands. Every acceptance item is met except the first: `lint:effect` reports 3 findings, all in `worker/src/index.ts`, which the User handed to [ticket 33](33-access-gateway-and-deployment.md) (noted there). Apart from that, `verify` passes: versions, build, typecheck, 167 tests in 20 files (1 skipped: Sprites exec on the production SDK needs the network, so the live smoke covers it), and `vp check`.
  - Design: `SandboxTransport` is now `run`/`terminal`/`pull`, with `SandboxTransports.layer` (ssh) and `layerLocal`. `BrainProcess` replaces the import-time `BOOT_ID` and the `process.env` read. `SandboxRouter` keeps its table in a `Ref`, and its `ProjectRouteStore` has a file Layer and a memory Layer. Replacements are Effects that `seams.ts` `yield*`s. `sharedDisk` became the top-level routes-file `"pluginMirror": "none"`, which selects `PluginMirror.layerNoop`.
  - The integration harness still uses fake ssh: it runs the emitted Brain over the production ssh transport and asserts hosts per call. Every unit suite uses the local Layers.
  - Boundary markers sit only on table rows. The rows for `runtime.ts` and `server.ts` also mark their `node:module`/`node:http` import, and `files/local.ts` marks `node:fs` because Effect's `FileSystem` has no `lstat` and no typed entries.
  - `Sprites.layer({ prefix, token })` is now `Sprites.layerWithSdk` over `SpritesSdk.layer`; `makeSprites` is gone.
  - Root `typecheck` runs `vp run --filter '!remote-opencode' typecheck`, so the tooling steps run once.
- 2026-10-20: Correction: the `sharedDisk` and `sdk` parameters are gone, but `worker/src/sprites-exec.ts` `openSpriteExec` still takes an optional `fetch`, so the "Behaviour is chosen by which Layer is provided" box is unticked again. This remainder and the 3 `worker/src/index.ts` findings move to [ticket 51](51-worker-effect-conformance.md), which resolves this ticket when it lands.
- 2026-10-20: Resolved by [ticket 51](51-worker-effect-conformance.md): `worker/src/index.ts` is an Effect `HttpRouter` app and `openSpriteExec` became the `SpriteExec` service (`layer` over `FetchHttpClient.Fetch`, `layerTest`), so every acceptance box holds. `verify` passes end to end and `lint:effect` reports 0 findings. Still uncommitted; the User decides where it lands, and ticket 31 resolves only after that.
