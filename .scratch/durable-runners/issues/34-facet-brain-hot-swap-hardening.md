# Facet Brain hot-swap hardening

Type: prototype
Status: resolved
Blocked by: 33
Map: [../map.md](../map.md)
Prototype: branch `spike/self-written-plugin` (commits `f0eb16d`, `9ec0ea4`; `src/swap-worker.ts`, `wrangler.swap.jsonc`, `scripts/*-swap.sh`, "Hot-swap hardening" in `SPIKE.md`)

## Question

Can the Facet Brain from [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) swap plugin revisions fast enough and safely enough for self-modification to feel like OpenCode on Bun? Extend the spike on `spike/self-written-plugin`, in this order, measuring each item deployed:

1. **Swap latency.** Break the ~6 s swap down into isolate creation, module compilation, OpenCode boot and plugin setup. Then try a blue-green swap: warm the new revision before aborting the old facet. Use whatever [Cloudflare support for hot code replacement in a running Durable Object](33-cloudflare-hot-code-replacement.md) finds instead, if it offers something better.
2. **A turn running during a swap.** Use a fake model provider (served by the supervisor or an outbound intercept) and swap while a turn is in progress, as happens when the agent edits its own plugin. Does OpenCode's eviction recovery resume the turn, or is it lost?
3. **Client streams across a swap.** What happens to SSE `/api/event` and in-flight RPC when the facet aborts? Is the PWA's reconnect-and-refetch enough, or does the supervisor need to hold the stream?
4. **Failure detection.** Replace the 10 s timeout with a real activation signal. SDK plugins don't appear in `plugin.list()`; find an activation status or failure event, or have `setup()` report to the supervisor.
Former items 5–7 were split out to [Effect plugins in the Facet Brain](37-effect-plugins-in-facet-brain.md), [Project plugins in a one-OpenCode-per-User Facet Brain](38-project-plugins-in-facet-brain.md) and [Dynamic Worker revision cost and limits](39-dynamic-worker-revision-cost-and-limits.md).

Outcome: the swap protocol and its measured guarantees, which feed [Customization storage and loading](14-customization-storage-and-loading.md).

## Answer

**Self-modification works, but it isn't Bun-fast: each plugin revision costs about 1.5 s of Brain downtime, and a turn running during the swap restarts its current model step.** Everything below was measured deployed on Workers Paid (worker `opencode-facet-swap-spike`, deleted afterwards), with local `wrangler dev` runs as cross-checks.

### The swap protocol

1. **Bundle off the supervisor.** Bundle the agent's plugin in a separate `PluginBundler` Durable Object, not in the supervisor isolate that already holds the 22 MB OpenCode text. Bundling takes 2.5–4 s there (versus 0.55 s in-process), but it happens before the cutover.
2. **Gate, then cut over.** Hold new calls (an activation epoch), store the candidate revision, `facets.abort()`, and start the facet on the new Loader ID. Don't warm the candidate first (see below).
3. **Activation signal from OpenCode itself.** Wait for `plugin.updated` on the facet's event stream, then read `plugin.list()`. The agent plugin appears as `{source: {type: "sdk"}, state: {status: "active"}}` or `{status: "failed", error}` with its stack. SDK plugins *are* in the inventory: the [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) missed them because the first `list()` boots the Location and answers before activation settles. The only remaining timeout is a deadline for a `setup()` that never returns: OpenCode holds activation and publishes nothing, and prompts and the LLM runner wait on that activation, so a hung plugin stalls the Brain until it is rolled back.
4. **Roll back** to the previous Loader ID on `failed` or the deadline: 0.4 s after a throwing setup (detected in 1.3 s), 1.6 s after a hang (detected at the 30 s cap). Sessions are intact.
5. **The supervisor holds client streams** and replays nothing: the client re-fetches on the epoch marker.

### Measurements (deployed)

| | Result |
|---|---|
| Restart, same code (`abort`) | 60–90 ms; same isolate, so module globals survive |
| Fresh Loader ID, full 22 MB module set, compile and evaluate only | 1.1–1.6 s (a tiny module takes 13 ms) |
| Swap to a fresh Loader ID, no bundling | 1.4–2.7 s downtime |
| Plugin swap, bundler in the supervisor | 0.55 s bundle + **3.2–4.5 s** downtime |
| Plugin swap, bundler in a separate DO | 2.5–4 s bundle (before cutover) + **1.4–1.8 s** downtime |
| Blue-green (warm the candidate's `Warmup` entrypoint first) | warm 1.2–4.5 s, then **the same downtime** (1.3–2.2 s): the facet starts in a different isolate from the warmed entrypoint, so warming buys nothing |
| Memory | 3 of the first 13 bundled swaps on the first deployment failed with "Durable Object's isolate exceeded its memory limit and was reset". There were none in the 44 swaps after a redeploy. Cause unconfirmed; see [Facet Brain memory headroom](40-facet-brain-memory-headroom.md) |

The 1.5 s floor is compiling the 22 MB OpenCode bundle in a fresh isolate on every revision, which [Cloudflare support for hot code replacement in a running Durable Object](33-cloudflare-hot-code-replacement.md) says can't be shared across Loader IDs. Shrinking that bundle is the only lever on the floor.

### A turn running during a swap

A fake OpenAI-compatible provider (`@opencode/ai/providers/openai-compatible`) is served by the supervisor as the facet's `globalOutbound`. It streams 60 chunks over 15 s, and the swap happens 2 s in. A plugin swap and a plain abort behave identically:

- OpenCode's boot-time sweep resumes the turn on the new facet as soon as it boots (the activation check boots it). The interrupted assistant message is left empty, a synthetic message is added ("The server restarted while you were working. Continue from where you left off without repeating completed work."), and the model is called again with the full context. The turn then completes normally.
- **Partial output of the interrupted step is lost, and the step is paid for twice.** The interrupted upstream request is neither completed nor cancelled cleanly; it dies with the facet's I/O context.
- Boot also sends local-provider discovery probes (`/api/tags`, `/api/v1/models`, `/health`) out through `globalOutbound`. Harmless here, but the product's outbound must deny them.

### Client streams and in-flight calls across a swap

- **Pass-through SSE** from the facet ends with a clean EOF on abort (no error). An `EventSource` would reconnect, but every event until then is missed, so reconnect-and-refetch (as [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md) already plans) is required.
- **Supervisor-held SSE** keeps the connection. The supervisor re-subscribes to the new facet about 0.5 s after the abort and marks the gap (`epoch-ended`, then `subscribed`). Events after the swap (`session.created`) arrive, but events emitted during the gap are lost, so the client still re-fetches on the marker. It does avoid reconnect storms, and it lets the supervisor own the Web Push presence logic.
- **An in-flight RPC** on the facet rejects immediately with the `abort()` reason. A stub obtained before the abort, and a call made during the restart, both succeed on the new facet. So the gate is for ordering, not correctness: in-flight calls must be retried by the supervisor or surface as errors.

### Not answered here

- Effect plugins, Project plugins and Dynamic Worker cost were split out to [Effect plugins in the Facet Brain](37-effect-plugins-in-facet-brain.md), [Project plugins in a one-OpenCode-per-User Facet Brain](38-project-plugins-in-facet-brain.md) and [Dynamic Worker revision cost and limits](39-dynamic-worker-revision-cost-and-limits.md) (resolved).
- When to swap relative to a running Session (now, after the step, or when idle) is a policy for [Customization activation contract](18-customization-activation-contract.md).

## Comments
- From [Cloudflare support for hot code replacement in a running Durable Object](33-cloudflare-hot-code-replacement.md): no Cloudflare primitive replaces abort-and-restart, and modules can't be shared across Worker Loader IDs. For item 1, prove a blue-green swap: warm the candidate with a harmless RPC (as the Playground's `__warmup__` does), then abort and start it. For item 3, test the supervisor holding public SSE/WebSocket connections and gating calls with an activation epoch; in-flight behaviour on `abort()` is unverified and must be measured.
