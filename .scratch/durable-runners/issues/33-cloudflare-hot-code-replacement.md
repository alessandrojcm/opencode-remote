# Cloudflare support for hot code replacement in a running Durable Object

Type: research
Status: resolved
Blocked by: none
Research: branch `research/cloudflare-hot-code-replacement` (commit `ed9e806`), findings at [research/cloudflare-hot-code-replacement.md](../research/cloudflare-hot-code-replacement.md)
Map: [../map.md](../map.md)

## Question

Does Cloudflare provide, or plan, a supported way to change the code a running Durable Object or Dynamic DO Facet executes without a cold restart? [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) proved a Facet Brain (OpenCode prebuilt + agent plugin in one isolate) works, but each plugin revision means aborting the facet and cold-loading a new 22 MB module set (~6 s deployed). Investigate, citing primary sources (Cloudflare docs, changelog, blog, `workerd` and `cloudflare/agents` source, and the Dynamic Workers playground):

1. Swapping code in place: anything beyond `ctx.facets.abort()` + `get()`, such as warm handover, a graceful-drain hook, or keeping state while replacing a class.
2. Sharing or caching modules across Worker Loader IDs, so a large unchanged dependency (OpenCode) isn't recompiled for each revision: code cache, shared module sets, or "base" plus "overlay" modules.
3. Pre-warming a Worker Loader ID before switching a facet to it, and whether `LOADER.get()` compiles eagerly.
4. Runtime module loading inside a running isolate (dynamic `import()` of runtime-supplied modules, `WebAssembly`/module registration APIs, any `unsafe` or experimental compatibility flags).
5. What happens to in-flight requests, RPC calls, WebSockets and SSE streams on `facets.abort()`, and whether facets support hibernatable WebSockets.
6. Facet limits: alarms (spike saw "Facets currently cannot set alarms"), `ctx.id`, memory and CPU per facet, module-set size limits, and billing per unique Dynamic Worker.
7. Prior art: how Cloudflare's own self-modifying-agent examples (Agents SDK, Code Mode, "vibe code" platforms, Durable Object Facets examples) handle code updates in a stateful object.

Outcome: either a Cloudflare primitive that replaces abort-and-restart, or confirmation that abort-and-restart (optionally blue-green pre-warmed) is the supported path, with its limits.

## Answer

**Cloudflare has no primitive for this. Abort-and-restart is the supported path.** The documented way to update a facet's code is `ctx.facets.abort(name)` followed by `get(name)` with the new class; the named facet's SQLite survives, and only `delete()` destroys it. No source documents a graceful drain, a handover hook, in-place class replacement, or a module-registration API in a running isolate.

- **Warming up a revision is possible.** `LOADER.get()` compiles lazily, so the supervisor can force a load with a harmless RPC on the candidate's ID before cutting over. The official Dynamic Workers Playground does exactly this with a `__warmup__` call. This is a best effort: Cloudflare guarantees no isolate affinity.
- **Modules can't be shared across revisions.** The cache key is the Worker Loader ID plus identical code. There is no base-plus-overlay module set and no cross-ID code cache, so every plugin revision re-parses the unchanged 22 MB OpenCode bundle. Pre-warming hides that cost; it doesn't remove it.
- **`abort()` is a hard cutover.** Every old stub is invalidated. What happens to in-flight requests, RPC calls and streams is **unverified**.
- **Supervisor responsibilities.** It should own timers (facets can't set alarms), public HTTP/SSE/WebSocket connections, and cutover coordination: stop admitting calls to the old revision, abort, start the new revision, and have clients retry against an activation epoch. Whether facets support hibernatable WebSockets is **unverified**.
- **Limits** include 10 distinct Dynamic Workers with requests in flight per DO, and a 64 MiB uncompressed module-map limit in workerd source (not a published contract).

## Comments
