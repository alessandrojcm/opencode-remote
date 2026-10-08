# Self-written plugin hot-load spike

Type: prototype
Status: resolved
Blocked by: 25
Map: [../map.md](../map.md)
Prototype: branch `spike/self-written-plugin` (`src/brain-facet.ts`, `src/brain-supervisor.ts`, `SPIKE.md`)

## Question

**Reframed by [Durable Object topology and ownership](09-durable-object-topology.md).** The Brain is just OpenCode and should behave exactly like vanilla, including native plugins. Compare these three hosting models side by side, in this order, on the same loop and measurements. Within each one, store plugin source in DO storage or in Cloudflare Artifacts (closed beta).

- **A (primary): the Brain itself as a Dynamic Worker.** This is item 6 of Part B below, promoted. OpenCode and the User's plugins (global plus Project) are bundled together and loaded through Worker Loader. A thin DO owns storage and passes it in as an RPC binding, so plugins run natively in-isolate with no bridge. Key risks: OpenCode's synchronous DO SQLite (`sql.exec`) behind an RPC stub; bundle size and rebuild time on every plugin change (64 MiB Worker size, 1 s startup); eviction recovery; and how Project plugins change the bundle per Project.
- **B (fallback): the plugin as a separate Dynamic Worker behind the trusted RPC bridge.** This is the original framing below, plus Part B items 1–5.
- **C (explore): [Cloudflare Sandbox](https://developers.cloudflare.com/sandbox/) as the plugin runtime.** A container running Bun could load plugins the vanilla way: native TypeScript, real npm installs, no bundler. Check whether it can host plugins for a Brain that stays in a DO, which still means a bridge. The alternative, OpenCode itself running in the Sandbox, would break the hard constraint that the Brain lives in a DO, so record what that would cost rather than adopt it. Note the map rules out Sandbox only *as the Devbox*. Measure cold start, cost while idle, how state survives the container sleeping, and latency per hook call.

Compilation (TypeScript plus npm) is needed for A and B because Worker Loader accepts JS/Python modules only, with no build step. Use `@cloudflare/worker-bundler`, or build with Bun on the Devbox when one is running. Worker Loader IDs are always `<userId>:<hash of code + config>`.

Original framing (still applies to B):

Does the end-to-end self-modification loop actually work on Cloudflare? Spike: in a Brain on workerd, the agent writes a TypeScript plugin with at least one npm dependency (e.g. a new tool, or a new provider), it's stored durably, transpiled and bundled at runtime, loaded via Worker Loader (or whatever [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md) recommends), registered with OpenCode through an RPC bridge, and usable in the next turn without a redeploy. Then: survive a DO eviction (plugin reloads on wake), and roll back a deliberately broken plugin without bricking the Brain. Measure load latency and cost. Spike code on `spike/self-written-plugin`.

**Part B: do we really have to give up full plugins?** The research excluded some capabilities because they *seemed* not to cross an isolate boundary. They aren't proven impossible. Try to break that assumption, one capability at a time, and record for each whether it works, works degraded, or is impossible, with the reason:
1. `transform()` editors (`agent.transform`, `tool.transform`, …): proxy the mutable editor over RPC, or replay the plugin's edits as a recorded patch.
2. `session.hook` / `permission.hook` / `tool.hook`: round-trip each call over RPC; measure the added latency per turn.
3. Long-lived event subscriptions: stream bus events to the Dynamic Worker (RPC `ReadableStream` or callback stubs) and check behaviour across DO eviction.
4. `aisdk` hooks and custom providers: can a provider's request/stream functions live in the Dynamic Worker?
5. Effect plugins (`@opencode/plugin/effect`): can Effect services, scopes and cancellation be bridged, or must an Effect plugin run in the same isolate?
6. **Inversion:** instead of bridging plugins into the Brain, load the *Brain itself* (OpenCode + the User's plugins bundled together by `@cloudflare/worker-bundler`) as a Dynamic Worker. A thin DO keeps durable storage and passes it as an RPC binding, giving native in-isolate plugins. Check whether OpenCode's DO SQLite layer (synchronous `sql.exec`) survives being an RPC stub, what the bundle size and rebuild time on every plugin change are, and whether eviction recovery still works.

Outcome: a capability table that tells [Customization storage and loading](14-customization-storage-and-loading.md) and [Customization activation contract](18-customization-activation-contract.md) which plugin API is achievable. If Part B outgrows one session, split it into its own prototype ticket.

## Answer

**The Brain runs as a Dynamic Durable Object Facet, so OpenCode and agent-written plugins share one isolate and use the full native plugin API.** No plugin bridge is needed, and nothing has to be redeployed.

How it works: OpenCode's workerd profile and the facet class are bundled **once at build time** (22 MB of JS). A stable supervisor DO class holds plugin revisions. When a plugin changes, the supervisor bundles only the agent's TypeScript with `@cloudflare/worker-bundler`, then hands Worker Loader `{ "brain.js": <prebuilt OpenCode>, "plugin.js": <agent plugin> }`. It aborts the `brain` facet and starts it again with the new class. The facet keeps its own native SQLite. Cloudflare stores the supervisor's and the facet's databases together as one Durable Object, so this is still one Brain per User, not two. The Brain dynamic-imports `./plugin.js` and registers it with `opencode.plugin()`.

What was proven, both locally and deployed on Workers Paid (all remote resources deleted afterwards):

| Check | Result |
|---|---|
| OpenCode workerd boots inside a facet on the facet's own SQLite | yes; boots in 30–40 ms once the code is loaded |
| Agent-written plugin (TypeScript + `lodash-es`) receives OpenCode's real context in the same isolate | yes; it shares `globalThis` with the Brain |
| Native API: `tool.transform` adds a tool, **removes a built-in** (`webfetch`), `session.hook("context")` registers, `tool.list()` shows the result, and the new tool executes | yes |
| Hot swap to a new plugin revision without a redeploy | yes; deployed: 531 ms bundle + 5.97 s swap (cold start of a new 22 MB module set) |
| Sessions and facet KV survive the swap, a simulated eviction, and a rollback | yes |
| Restart with the same code (simulated eviction) | 119 ms deployed |
| First cold start, including bundling the first plugin | 9.2 s deployed |
| Plugin that fails to bundle | rejected before the swap; the old revision keeps running |
| Plugin whose `setup()` throws | detected by the health check (10 s probe timeout), rolled back to the last good revision in 329 ms, sessions intact |
| Facet alarms | **not supported**: "Facets currently cannot set alarms." OpenCode itself sets none; Brain-side timers such as Devbox lifecycle must live in the supervisor |

Why the earlier Model A failed: the host DO's `DurableObjectStorage` can't be passed to a Dynamic Worker, and compiling all of OpenCode inside the DO ran out of memory. Facets fix the first problem because each facet owns native SQLite. Prebuilding OpenCode at deploy time fixes the second.

The two other models are kept as fallbacks only:
- **B** (plugin in a separate Dynamic Worker behind an RPC bridge) works, but only a narrowed plugin contract crosses the bridge. That is not acceptable as the main design, because OpenCode's plugin API is too broad to reduce to RPC-shaped calls.
- **C** (Bun Container) runs TypeScript and npm natively (cold 1.06–1.53 s, warm 2.3–2.6 s), but it still needs a bridge into the Brain.

Not yet verified:
- **Effect plugins** (`@opencode/plugin/effect`) need to share OpenCode's `effect` instance rather than bundle their own copy.
- **Swap latency during a running turn.** Aborting the facet interrupts in-flight work; OpenCode's recovery should resume it, but that wasn't tested.
- **Failure detection that doesn't rely on a fixed timeout.**
- **Project plugins in a one-OpenCode-per-User Brain.** Each Project's plugins change the combined bundle.
- **The facet's `ctx.id`, WebSockets and SSE behaviour.**

## Comments

- Narrowed by [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md): agent-written TS + one npm dep → `@cloudflare/worker-bundler` → persisted content hash → `LOADER.get()` → trusted bridge registers one tool → usable next turn. Also prove cold-wake reload, failed build or health check keeps the old revision, rollback, and whether abort/cancellation and tool progress cross the RPC boundary. Measure bundle size, build time, cold and warm activation, CPU, and the 10-in-flight Dynamic Worker limit. Needs a Workers Paid plan.
- Prototype branch `spike/self-written-plugin` now has a local Worker Loader harness (`SPIKE.md`). Model B bundled a TypeScript `lodash-es` plugin from durable DO source (279,896-byte output; 4.3–4.6 s local cold build/activation), invoked it from the Brain, and received its callback. A rejected broken revision kept the prior revision; a healthy revision activated and rollback restored the initial revision; restarting Wrangler rebuilt from the persisted source. The Brain registers the bundled `worker_loader_plugin` through OpenCode's runtime SDK plugin seam, but a model-backed Session has not chosen it yet. Model A bundled the dynamic Brain attempt but Worker Loader rejected the `DurableObjectStorage` binding as unserializable after 33.2 s. Model C and paid-account/cost measurements remain unrun.
- Deployed Model B is blocked on this account: `wrangler deploy` returned Cloudflare error `10195`, “In order to use Dynamic Workers, you must switch to a paid plan.” No Worker was created (the configured name had no existing deployment), and the ephemeral `SPIKE_TOKEN` secrets file was removed after the failed command. Upgrade at <https://dash.cloudflare.com/cd4727c660487fcaaecc1c800cbb5299/workers/plans>; then retry the protected deployment and run the live measurements. Container/Sandbox Model C also requires Workers Paid.
- Retried the protected deployment after the reported upgrade (2026-10-08 13:56 UTC); Cloudflare again returned error `10195` for account `cd4727c660487fcaaecc1c800cbb5299`. The Worker was not created and the one-time secret file was removed. The plan either has not propagated yet or a different Cloudflare account was upgraded; verify that this account's Workers plan is Paid before retrying.
- **Deployed comparison (Workers Paid, then torn down):** Model B worked remotely: TypeScript + `lodash-es` compiled to a 279,896-byte Dynamic Worker and executed over the Brain bridge in 2,796 ms on the first run (601 ms bundling); an updated revision compiled in 524 ms and ran in 2,228 ms; rollback restored the previous content-hash revision and a later run took 568 ms (520 ms bundling). Dynamic code called the Brain back successfully in every run. The precompiled `worker_loader_plugin` is registered through OpenCode's runtime SDK seam, but no model-backed Session selected it. **The originally specified Model A topology is not viable, not Dynamic Workers categorically:** local Worker Loader rejected the host Brain's `DurableObjectStorage` as unserializable, and compiling the entire OpenCode package in that host DO exhausted its memory and reset it. Moving large package evaluation behind dynamic imports reduced host-Worker validation startup to 44 ms but did not cure the compilation failure. A Dynamic DO Facet that *owns* its own native SQLite, rather than receiving the host DO's storage over RPC, has not been tested and remains a distinct potential native-plugin architecture. Model C ran TypeScript + `lodash-es` natively in a Bun Container controlled by a separate DO: successful cold run 1,062 ms (install 226 ms), cold restore after destroying the Container 1,531 ms (install 200 ms), warm calls 2,346–2,649 ms (install 2–35 ms). Its source remained in DO storage across a Container destroy, but native plugin code still needs an RPC bridge to the Brain and this test enabled direct registry egress. The remote Worker and Container application were both deleted after measuring; no Cloudflare resources remain.
- Model A re-tested as a Dynamic DO Facet (see Answer). The Facet Brain is the chosen path; B and C are fallbacks only.
