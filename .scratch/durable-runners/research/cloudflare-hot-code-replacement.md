# Hot code replacement for a Dynamic Worker Durable Object Facet

## Answer summary

- Cloudflare documents **abort then `get()` with a new class** as the code-update mechanism for a Facet. It preserves the named Facet's SQLite database; `delete()` is the operation that destroys it. [Facets: `abort`](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#abort)
- No primary source found a graceful-drain/handover callback, atomic class replacement, or retained-in-flight-call facility for Facets. Treat `abort()` as a hard cutover: it invalidates every old stub. **In-flight request/RPC/stream termination semantics are UNVERIFIED.**
- A blue-green preparation step is supported in the limited sense that the supervisor can call `LOADER.get(newContentHash, callback)` and invoke an entrypoint before changing the Facet. `get()` returns synchronously but loading happens only when a request reaches its stub; there is no documented eager-compile API. The official Playground deliberately invokes a missing `__warmup__` RPC to force that first load. [Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/#get) [Playground source](https://github.com/cloudflare/agents/blob/main/examples/dynamic-workers-playground/src/server.ts)
- `get()` caches/reuses a Dynamic Worker's isolate only for the **same ID and identical code** and makes no affinity/warmth guarantee. There is no documented base-plus-overlay module set or cross-ID JS code cache. Immutable content-hash IDs are the supported cache key; the 22 MB unchanged Brain bundle is consequently re-parsed for a new Worker ID. [Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/#get)
- Running-isolate module registration/hot import is not exposed. Loader supplies a complete static module map, and a Dynamic Worker cannot be changed without a new ID/code load. `allowExperimental` only permits compatibility flags under a parent experimental flag and is not available in production; it is not a module-registration feature. [Loader API](https://developers.cloudflare.com/dynamic-workers/api-reference/#workercode)
- Put clocks, public HTTP/SSE/WebSocket connections, and cutover coordination in the stable supervisor. Facets cannot set alarms (observed in the spike; public docs did not document the restriction), while normal DOs can. Facet hibernatable-WebSocket support is **UNVERIFIED**; do not route durable UI sockets into the Facet until tested.
- **Conclusion:** abort-and-restart is the supported path. Optionally pre-load and health-check a candidate hash, then quiesce caller admission, `abort("brain", reason)`, `get("brain", newClass)`, and reconnect/retry at the supervisor protocol layer. This removes neither the new-ID compilation cost nor the need to make the Brain's turn/stream protocol resumable.

## Scope and evidence standard

This note answers ticket 33's deployed observation: a stable supervisor owns a Facet named `brain`; each Customization revision supplies a prebuilt OpenCode `brain.js` plus runtime-bundled `plugin.js`; the supervisor currently aborts then obtains the Facet with a class from the new Worker Loader ID. The reported roughly 6 s new-ID swap and 119 ms same-ID restart are experiment results supplied by the ticket, not Cloudflare-published performance guarantees.

Only Cloudflare primary material was used: Cloudflare documentation/blog, public Cloudflare GitHub source, and the official Dynamic Workers Playground. A missing API or behavioural guarantee is explicitly **UNVERIFIED**, not inferred from the absence of a page.

## 1. Replacing a Facet class while retaining state

### Supported mechanism

`ctx.facets.get(name, callback)` creates/resumes the named Facet. When it has not started or has hibernated, the runtime invokes `callback` to obtain `FacetStartupOptions`, including a `DurableObjectClass` extracted from a Dynamic Worker. If it is already running, the existing Facet is reused and the callback is not called. [Facet `get`](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#get)

The Facet documentation gives the exact update sequence: `ctx.facets.abort(name, reason)`, followed by `get()` with a callback returning a different class. `abort()` shuts down the running Facet, invalidates all its existing stubs (subsequent calls throw `reason`), and **preserves storage**. The separate `delete()` API both aborts and permanently deletes the named Facet database. Therefore the supervisor must retain the same Facet name (`brain`) for state continuity and must not call `delete()` on revision changes. [Facet `abort`](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#abort) [Facet `delete`](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#delete)

The class may receive an explicit Facet `id`; otherwise it sees the parent's `ctx.id`. This allows the supervisor to keep identity stable on a same-name restart, but is not a migration/handover API. [Facet startup options](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#facetstartupoptions)

### No documented drain or handover

The Facet API surface documents only `get`, `abort`, and `delete`; `abort` is synchronous and has no awaitable completion, grace period, hook, replacement argument, or state-transfer callback. The public Facet guide has no drain API or lifecycle hook. **UNVERIFIED:** whether the runtime waits for, cancels, or allows individual in-flight facet dispatches to settle before teardown; how an already-streaming `Response` behaves; and the exact error observed by a call that was already dispatched rather than a later call on an invalidated stub.

Design implication: provide a supervisor-level activation protocol rather than count on Facet lifecycle behaviour. Persist `candidate`, `active`, and `previous-known-good` immutable content hashes; health-check the candidate before cutover; stop accepting new calls for the old revision; record an activation epoch; abort; obtain a fresh `brain` stub; then have callers reconnect/retry using the epoch. The Brain's existing durable OpenCode history remains the recovery boundary for work interrupted by this hard cutover.

## 2. Caching or sharing modules across Worker Loader IDs

`LOADER.get(id, callback)` is the supported caching mechanism. A first-seen ID loads an isolate; later calls for the same ID may reuse a warm isolate, but may also start from scratch. The callback runs when the system needs a new isolate and does not have the code cached. Cloudflare requires exactly the same content whenever the same ID's callback is called, and advises a versioned or content-hash ID whenever content changes. There is explicitly no isolate affinity, even for repeated calls through one stub. [Loader `get`](https://developers.cloudflare.com/dynamic-workers/api-reference/#get)

That makes an immutable content hash appropriate for the complete `{brain.js, plugin.js, compatibility date/flags, environment-shaping configuration}` WorkerCode. It can reuse a previously built/loaded revision and avoids creating a billed worker repeatedly, but a changed `plugin.js` requires a new ID and thus cannot promise reuse of the unchanged `brain.js` isolate or its parsed JS.

Neither the public WorkerCode schema nor the documented Loader API offers imports from another Dynamic Worker, a shared module set, an overlay/delta module map, a compiled-code cache key distinct from Worker ID+code, or a `precompile()` method. The Workerd source corroborates the shape: `WorkerCode` carries one complete `modules` map, and `extractSource()` totals all module bodies into one Dynamic Worker source; there is no base/overlay field. [WorkerCode reference](https://developers.cloudflare.com/dynamic-workers/api-reference/#workercode) [workerd `worker-loader.h`](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.h) [workerd `worker-loader.c++`](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.c%2B%2B)

`worker-loader.c++` currently enforces a 64 MiB total uncompressed module-body cap (`MAX_DYNAMIC_WORKER_CODE_SIZE`), described in the source as mirroring the documented paid Worker uncompressed limit. Thus the reported 22 MB bundle fits that implementation cap but consumes about one third of it before the plugin/modules. Because this is an implementation detail rather than a Dynamic Workers documentation limit, treat the exact 64 MiB value as **UNVERIFIED as a Cloudflare production contractual limit** and enforce a materially lower application budget. The same source caps serialized Dynamic Worker `env` at 1 MiB. [workerd source, constants and `extractSource`](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.c%2B%2B)

The WorkerCode module types include JS/CJS, text, data, JSON, Python and compiled Wasm. Passing an already-compiled `WebAssembly.Module` can share that Wasm compiled code with a loaded Worker in workerd source, but this is specifically Wasm—not a mechanism for sharing the JavaScript OpenCode bundle between Dynamic Worker IDs. [WorkerCode modules](https://developers.cloudflare.com/dynamic-workers/api-reference/#workercode) [workerd Wasm handling](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.c%2B%2B)

## 3. Pre-warming a revision and `LOADER.get()` load timing

`get()` itself is synchronous and returns a `WorkerStub`. If the Worker is not loaded, requests sent through that stub wait for the Worker to load; failed loading makes the request throw. Thus merely constructing/storing the stub does not establish an eager compile guarantee. A first actual `fetch()` or RPC is the documented way to cause loading. [Loader `get`](https://developers.cloudflare.com/dynamic-workers/api-reference/#get)

The official Playground shows the practical pattern. It first obtains `worker.getEntrypoint()`, calls optional `__warmup__()` and intentionally ignores its expected failure because the non-existent method cold-starts the Worker, measures `loadTime`, then performs the real `fetch()`. It hashes sorted source and options into `workerId` and runs `createWorker()` only within `LOADER.get()`'s cache-miss callback. [Playground documentation](https://developers.cloudflare.com/dynamic-workers/examples/dynamic-workers-playground/#caching-dynamic-workers) [Playground source: `executeWorker` and `fetch`](https://github.com/cloudflare/agents/blob/main/examples/dynamic-workers-playground/src/server.ts)

For this Brain, blue-green pre-warm can therefore be:

1. Produce and persist immutable candidate WorkerCode under a new content hash.
2. Call `LOADER.get(candidateHash, callback)` and invoke a harmless **explicit health RPC** exported by the candidate (prefer this over the Playground's intentional missing-method failure).
3. Verify the remote code's response, expected schema/version, and any required storage-compatibility marker. Do not let that health RPC mutate Facet state.
4. Only then perform the supervisor's short admission quiesce and `abort`/same-name `get` cutover.

This is a best-effort warm-up, not a reservation: Cloudflare says cached isolates *may* be kept warm and there is no guarantee a later call uses the same isolate. The Facet itself will still be constructed after `get("brain", ...)`, so the end-to-end cutover must measure and tolerate its construction time. **UNVERIFIED:** whether `worker.getDurableObjectClass("Brain")` alone compiles/initializes the candidate Dynamic Worker; do not use it as the only pre-warm signal.

## 4. Runtime loading inside an existing isolate

Dynamic Workers are the documented runtime-code boundary: the parent supplies a complete WorkerCode module map to `load()` or to a `get()` callback, and the runtime loads that code in a separate Dynamic Worker. `load()` creates a fresh Worker each time; `get()` reuses by immutable ID where possible. This is intentionally different from modifying the importing isolate's module graph. [Loader `load` and `get`](https://developers.cloudflare.com/dynamic-workers/api-reference/#load)

No public API found permits adding, replacing, or registering an ES module in an already-running Worker/Facet. Dynamic `import()` is normal JavaScript syntax for resolving modules already in the deployed module graph, but an import of runtime-supplied source/URL/module name that was not supplied in WorkerCode is **UNVERIFIED and is not a documented Dynamic Workers update path**. There is likewise no supported `eval`/`new Function` route documented for a Worker; the Cloudflare Dynamic Workers announcement says generated code should not be `eval()`ed in the application and positions Worker Loader as the isolated alternative. [Dynamic Workers announcement](https://blog.cloudflare.com/dynamic-workers/)

`WorkerCode.allowExperimental` merely allows experimental compatibility flags in `compatibilityFlags` when the calling Worker itself has the `experimental` flag; Cloudflare states experimental flags cannot be enabled in production. It does not add code-reload/module-registration APIs. [WorkerCode compatibility fields](https://developers.cloudflare.com/dynamic-workers/api-reference/#workercode)

The documented supported compiler path for TypeScript/npm is `@cloudflare/worker-bundler` `createWorker()`, which resolves dependencies and returns a `mainModule` plus module map for Loader; it does not change a currently running Facet. [Playground bundling guide](https://developers.cloudflare.com/dynamic-workers/examples/dynamic-workers-playground/#bundling-code-at-runtime)

## 5. Requests, RPC, WebSockets, and SSE during `abort()`

What is documented is narrow but important: `abort()` invalidates *all existing Facet stubs*; any subsequent call on one throws the supplied reason. A new `get()` returns a stub which behaves like a Durable Object stub and supports `fetch()` and direct RPC calls. [Facet reference](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#thisctxfacets-reference)

**UNVERIFIED:** the outcome for an in-flight Facet HTTP request, an in-flight direct RPC method, an already-accepted WebSocket, an SSE `Response` body, and any queued request at `abort()` time. The documentation's invalid-stub sentence governs calls after invalidation, not delivery/closure semantics for work already running. The production protocol should therefore treat all Facet-facing calls as interruptible and retryable where safe, with request IDs/idempotency persisted by the supervisor/Brain.

Normal Durable Objects support hibernatable server-side WebSockets through `ctx.acceptWebSocket()`, retain the client connection across DO hibernation, and call the constructor on a later message; standard accepted WebSockets do not use that hibernation API. Normal DO docs also say a normal deployed-code update disconnects all WebSockets. [DO WebSocket guide](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#durable-objects-hibernation-websocket-api) [deployment disconnection note](https://developers.cloudflare.com/durable-objects/best-practices/websockets/#websocket-disconnection-on-deploy)

The Facet API exposes only the Facet's `Fetcher`/DO-stub-like request interface and contains no Facet WebSocket or hibernation statement. **UNVERIFIED:** whether Facets support `ctx.acceptWebSocket`, whether such sockets survive normal Facet hibernation, and whether `abort()` closes them. Keep browser WebSockets/SSE on the stable supervisor (or outer Worker) and forward resumable, bounded messages into the Facet; this is also the only layer that can coordinate cutover and reconnect UX.

## 6. Facet and Dynamic Worker limits

### Explicit limits and capabilities

| Area | Verified finding | Design consequence |
| --- | --- | --- |
| Facet storage | Named Facets have independent SQLite databases within the parent DO; supervisor and Facet storage are isolated. `abort` preserves it; `delete` removes it. [Facets](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/) | Keep stateful plugin/Brain schema migrations backward-compatible and reversible before cutover. |
| Facet identity | Startup `id` is optional; omission inherits parent `ctx.id`. [Startup options](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/#facetstartupoptions) | Use an explicit/stable identity only if the Brain needs one; it does not affect the database name, which is the Facet name. |
| Dynamic Workers in one DO | Across all concurrent requests to one DO, at most **10 distinct** Dynamic Workers may have in-flight requests; multiple calls to one Worker count once. [Dynamic Worker limits](https://developers.cloudflare.com/dynamic-workers/platform/limits/) | Bound blue-green overlap, stale revisions, compilation/health checks, and any other Dynamic Worker use to fewer than ten simultaneously active hashes. |
| Per invocation | Dynamic Workers use plan CPU/subrequest limits by default; `WorkerCode.limits` or `getEntrypoint(..., { limits })` can impose lower caps and immediately throw on breach. [Custom limits](https://developers.cloudflare.com/dynamic-workers/usage/limits/) | Cap untrusted plugin CPU/subrequests. This is not a documented per-Facet memory/CPU allocation. |
| Parent DO | SQLite-backed DOs: 10 GB/object (Paid), 30 s default active CPU/request configurable to 5 min, six simultaneous outgoing connections/request, 32 MiB received WebSocket message. [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/) | These are the supervisor's shared envelope; no separate Facet memory/CPU quota is documented. |
| Module map | No public Dynamic Workers module-size value found. Workerd source currently rejects total uncompressed module bodies over 64 MiB; see section 2. | Application-limit the 22 MB base plus plugin well below 64 MiB and measure deployed behaviour. |
| Alarms | A normal DO can schedule one alarm via storage and implements `alarm()`. [DO Alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) The spike's direct result is “Facets currently cannot set alarms.” | Move timers to the supervisor. Public Facet docs do not state this restriction, so the exact restriction/version is **UNVERIFIED by a primary published source**. |
| Billing | Paid plan only. Included 1,000 unique Dynamic Workers/month; then $0.002 per unique Worker per day, plus Workers Standard request/CPU rates. Identity is Worker ID **and code**; startup parsing/initialization is billable CPU. [Pricing](https://developers.cloudflare.com/dynamic-workers/pricing/) | Stable immutable IDs avoid repeat bills for unchanged code, but every plugin revision is a new billable identity/day. |

There is no documented per-Facet memory limit, per-Facet CPU limit, maximum Facet count, module-set limit, or documented Facet-specific billing multiplier in the sources reviewed. These are **UNVERIFIED** rather than unlimited. Dynamic Workers' blog claims isolates use “a few megabytes” and start in “a few milliseconds,” but this is directional marketing, not a facet resource/SLO commitment. [Dynamic Workers announcement](https://blog.cloudflare.com/dynamic-workers/)

## 7. Cloudflare prior art for stateful self-modifying code

1. **Facet guide (closest stateful update precedent).** Cloudflare's own production-oriented wording says a supervisor loads dynamic code, creates a child Facet with isolated persistent storage, and uses `abort()` then `get()` with a different class for code updates while preserving storage. It is the direct endorsed analogue for this Brain; it does not supply a graceful replacement primitive. [Durable Object Facets](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/)
2. **Dynamic Workers Playground.** It accepts/imports code, bundles TS/npm at runtime, hashes deterministic files/options into a Worker ID, calls `LOADER.get()` on cache miss, forces a first invocation to measure cold load, and streams output/logs to the browser. It handles code changes by a changed hash/new Dynamic Worker, not in-place mutation. Its `LogSession` DO is the stable stateful/log-streaming coordinator; the generated Worker is disposable. [Playground docs](https://developers.cloudflare.com/dynamic-workers/examples/dynamic-workers-playground/) [source](https://github.com/cloudflare/agents/blob/main/examples/dynamic-workers-playground/src/server.ts) [logging source](https://github.com/cloudflare/agents/tree/main/examples/dynamic-workers-playground/src)
3. **Code Mode and generated-app platforms.** Cloudflare describes Code Mode as executing per-task generated code in Dynamic Workers with narrow RPC capabilities, `globalOutbound: null` for isolation, and a host-owned API boundary. It describes “vibe code” apps as spun up on demand and returned to cold storage; it does not describe patching a running generated isolate. [Dynamic Workers blog](https://blog.cloudflare.com/dynamic-workers/) [Dynamic Workers overview](https://developers.cloudflare.com/dynamic-workers/)
4. **Agents SDK.** The SDK is a normal deployed-code, DO-based agent runtime with durable identity, local SQL, real-time connections, scheduled tasks and recoverable execution. It is useful precedent for keeping durable lifecycle/connection machinery in a stable DO, but no source found supports it as a hot-code replacement mechanism for a Facet. [Agents overview](https://developers.cloudflare.com/agents/) **UNVERIFIED:** a first-party Agents example that updates arbitrary agent code in place while preserving an active agent object's runtime connections.

## Recommended activation contract

The documented primitive does not replace abort-and-restart. Adopt it deliberately:

```text
build candidate -> persist immutable hash + metadata
  -> LOADER.get(candidate hash) -> candidate.health()     # best-effort warm/load proof
  -> validate health/schema + record activation epoch
  -> supervisor stops admitting facet work / informs streams of reconnect
  -> ctx.facets.abort("brain", CutoverError(epoch))
  -> ctx.facets.get("brain", () => ({ class: candidateClass, id: stableId }))
  -> invoke a readiness RPC; activate only on success
  -> supervisor resumes admission; retries/reconnects carry epoch/request IDs
```

Keep the previous immutable hash until new readiness succeeds, but do **not** infer that this rolls back work interrupted by `abort()`: old in-memory work is not a durable handover. Store durable operation progress and make the OpenCode/UI transport resume from persisted events. Measure candidate bundle, Loader callback/build time, first health invocation, first facet request, and old/new overlap against the 10-distinct-Dynamic-Worker DO limit.

## Sources

- [Durable Object Facets — Cloudflare Docs](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/) (accessed 2026-10-08)
- [Worker Loader API reference — Cloudflare Docs](https://developers.cloudflare.com/dynamic-workers/api-reference/) (accessed 2026-10-08)
- [Dynamic Workers limits — Cloudflare Docs](https://developers.cloudflare.com/dynamic-workers/platform/limits/) and [custom resource limits](https://developers.cloudflare.com/dynamic-workers/usage/limits/) (accessed 2026-10-08)
- [Dynamic Workers pricing — Cloudflare Docs](https://developers.cloudflare.com/dynamic-workers/pricing/) (accessed 2026-10-08)
- [Dynamic Workers Playground — Cloudflare Docs](https://developers.cloudflare.com/dynamic-workers/examples/dynamic-workers-playground/) and [Cloudflare Agents Playground source](https://github.com/cloudflare/agents/blob/main/examples/dynamic-workers-playground/src/server.ts) (accessed 2026-10-08)
- [“Sandboxing AI agents, 100x faster” — Cloudflare Blog](https://blog.cloudflare.com/dynamic-workers/) (accessed 2026-10-08)
- [Cloudflare workerd Worker Loader implementation](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.c%2B%2B) and [interface](https://github.com/cloudflare/workerd/blob/main/src/workerd/api/worker-loader.h) (accessed 2026-10-08)
- [Durable Objects WebSockets — Cloudflare Docs](https://developers.cloudflare.com/durable-objects/best-practices/websockets/), [DO limits](https://developers.cloudflare.com/durable-objects/platform/limits/), and [DO alarms](https://developers.cloudflare.com/durable-objects/api/alarms/) (accessed 2026-10-08)
- [Build Agents on Cloudflare — Cloudflare Docs](https://developers.cloudflare.com/agents/) (accessed 2026-10-08)
