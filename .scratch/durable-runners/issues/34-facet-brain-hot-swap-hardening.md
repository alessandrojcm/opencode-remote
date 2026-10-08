# Facet Brain hot-swap hardening

Type: prototype
Status: open
Blocked by: 33
Map: [../map.md](../map.md)

## Question

Can the Facet Brain from [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) swap plugin revisions fast enough and safely enough for self-modification to feel like OpenCode on Bun? Extend the spike on `spike/self-written-plugin`, in this order, measuring each item deployed:

1. **Swap latency.** Break the ~6 s swap down into isolate creation, module compilation, OpenCode boot and plugin setup. Then try a blue-green swap: warm the new revision before aborting the old facet. Use whatever [Cloudflare support for hot code replacement in a running Durable Object](33-cloudflare-hot-code-replacement.md) finds instead, if it offers something better.
2. **A turn running during a swap.** Use a fake model provider (served by the supervisor or an outbound intercept) and swap while a turn is in progress, as happens when the agent edits its own plugin. Does OpenCode's eviction recovery resume the turn, or is it lost?
3. **Client streams across a swap.** What happens to SSE `/api/event` and in-flight RPC when the facet aborts? Is the PWA's reconnect-and-refetch enough, or does the supervisor need to hold the stream?
4. **Failure detection.** Replace the 10 s timeout with a real activation signal. SDK plugins don't appear in `plugin.list()`; find an activation status or failure event, or have `setup()` report to the supervisor.
5. **Effect plugins.** Ship `effect` and `@opencode/plugin` as shared modules of the prebuilt bundle, with the plugin bundle marking them external. Prove an `@opencode/plugin/effect` plugin with scopes and cancellation works.
6. **Project plugins.** Register Project plugins through the SDK's per-instance `instances.configure` in a one-OpenCode-per-User Brain. Measure the combined bundle size and rebuild cost as Projects add plugins.
7. **Cost and limits.** Billing per unique Dynamic Worker per revision, and how long old revisions stay alive.

Outcome: the swap protocol and its measured guarantees, which feed [Customization storage and loading](14-customization-storage-and-loading.md).

## Comments
- From [Cloudflare support for hot code replacement in a running Durable Object](33-cloudflare-hot-code-replacement.md): no Cloudflare primitive replaces abort-and-restart, and modules can't be shared across Worker Loader IDs. For item 1, prove a blue-green swap: warm the candidate with a harmless RPC (as the Playground's `__warmup__` does), then abort and start it. For item 3, test the supervisor holding public SSE/WebSocket connections and gating calls with an activation epoch; in-flight behaviour on `abort()` is unverified and must be measured.
