# Self-written plugin hot-load spike

Type: prototype
Status: open
Blocked by: 25
Map: [../map.md](../map.md)

## Question

Does the end-to-end self-modification loop actually work on Cloudflare? Spike: in a Brain on workerd, the agent writes a TypeScript plugin with at least one npm dependency (e.g. a new tool, or a new provider), it's stored durably, transpiled and bundled at runtime, loaded via Worker Loader (or whatever [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md) recommends), registered with OpenCode through an RPC bridge, and usable in the next turn without a redeploy. Then: survive a DO eviction (plugin reloads on wake), and roll back a deliberately broken plugin without bricking the Brain. Measure load latency and cost. Spike code on `spike/self-written-plugin`.

## Comments

- Narrowed by [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md): agent-written TS + one npm dep → `@cloudflare/worker-bundler` → persisted content hash → `LOADER.get()` → trusted bridge registers one tool → usable next turn. Also prove cold-wake reload, failed build or health check keeps the old revision, rollback, and whether abort/cancellation and tool progress cross the RPC boundary. Measure bundle size, build time, cold and warm activation, CPU, and the 10-in-flight Dynamic Worker limit. Needs a Workers Paid plan.
