# Self-written plugin hot-load spike

Type: prototype
Status: open
Blocked by: 25
Map: [../map.md](../map.md)

## Question

Does the end-to-end self-modification loop actually work on Cloudflare? Spike: in a Brain on workerd, the agent writes a TypeScript plugin with at least one npm dependency (e.g. a new tool, or a new provider), it's stored durably, transpiled and bundled at runtime, loaded via Worker Loader (or whatever [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md) recommends), registered with OpenCode through an RPC bridge, and usable in the next turn without a redeploy. Then: survive a DO eviction (plugin reloads on wake), and roll back a deliberately broken plugin without bricking the Brain. Measure load latency and cost. Spike code on `spike/self-written-plugin`.

**Part B: do we really have to give up full plugins?** The research excluded some capabilities because they *seemed* not to cross an isolate boundary. They aren't proven impossible. Try to break that assumption, one capability at a time, and record for each whether it works, works degraded, or is impossible, with the reason:
1. `transform()` editors (`agent.transform`, `tool.transform`, …): proxy the mutable editor over RPC, or replay the plugin's edits as a recorded patch.
2. `session.hook` / `permission.hook` / `tool.hook`: round-trip each call over RPC; measure the added latency per turn.
3. Long-lived event subscriptions: stream bus events to the Dynamic Worker (RPC `ReadableStream` or callback stubs) and check behaviour across DO eviction.
4. `aisdk` hooks and custom providers: can a provider's request/stream functions live in the Dynamic Worker?
5. Effect plugins (`@opencode/plugin/effect`): can Effect services, scopes and cancellation be bridged, or must an Effect plugin run in the same isolate?
6. **Inversion:** instead of bridging plugins into the Brain, load the *Brain itself* (OpenCode + the User's plugins bundled together by `@cloudflare/worker-bundler`) as a Dynamic Worker. A thin DO keeps durable storage and passes it as an RPC binding, giving native in-isolate plugins. Check whether OpenCode's DO SQLite layer (synchronous `sql.exec`) survives being an RPC stub, what the bundle size and rebuild time on every plugin change are, and whether eviction recovery still works.

Outcome: a capability table that tells [Customization storage and loading](14-customization-storage-and-loading.md) and [Customization activation contract](18-customization-activation-contract.md) which plugin API is achievable. If Part B outgrows one session, split it into its own prototype ticket.

## Comments

- Narrowed by [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md): agent-written TS + one npm dep → `@cloudflare/worker-bundler` → persisted content hash → `LOADER.get()` → trusted bridge registers one tool → usable next turn. Also prove cold-wake reload, failed build or health check keeps the old revision, rollback, and whether abort/cancellation and tool progress cross the RPC boundary. Measure bundle size, build time, cold and warm activation, CPU, and the 10-in-flight Dynamic Worker limit. Needs a Workers Paid plan.
