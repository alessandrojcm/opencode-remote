# Facet Brain memory headroom

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/self-written-plugin` (commit `009ba51`; `scripts/memory-probe.py`, `scripts/facet-form.mjs`, "Memory headroom" in `SPIKE.md`)

## Question

During [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md), 3 of the first 13 deployed plugin swaps failed with "Durable Object's isolate exceeded its memory limit and was reset". There were none in 44 swaps after a redeploy. What is the memory budget of one Brain (supervisor + `brain` facet + any helper DO), and what causes the resets? Candidates:

- the supervisor holding the 22 MB OpenCode text and handing a copy to every `LOADER.get` callback
- esbuild-wasm in the supervisor isolate
- old facet isolates not yet released
- OpenCode's own heap growing with Sessions and events

Measure:

- reset rate over a long run of swaps, with the bundler in the supervisor versus a separate DO
- whether serving the OpenCode module text from somewhere other than the supervisor's own module graph helps (a static asset, KV/R2, or a smaller bundle)
- what a reset does to a running turn and to supervisor-held streams
- how much headroom a User with many Sessions has

Extend `spike/self-written-plugin` (`wrangler.swap.jsonc`).

## Answer

**The resets came from the supervisor, not the facet. Its isolate held the OpenCode text as a 45.5 MB two-byte string, and esbuild-wasm grew on top of it with each in-process bundle. The facet is the tight one, though: a booted Brain had only about 30 MiB of JS heap left with the raw bundle. Shipping the bundle minified and ASCII-only doubles that to about 60 MiB. Keeping it out of the supervisor's module graph frees the supervisor almost entirely.** Everything below was measured deployed on Workers Paid (worker `opencode-facet-swap-spike`, five deployments, deleted afterwards), with the core runtime set unless stated.

### How it was measured

Workers have no memory counter: under `nodejs_compat`, `process.memoryUsage()` returns zeros. Each probe instead adds ballast to one isolate (supervisor, bundler DO or facet) in 2–4 MiB steps. The ballast is plain JS heap, 1 MiB of doubles per array. The probe records the most it held before the isolate was replaced. That figure is the isolate's headroom. Every number is from a fresh isolate. Most runs were repeated, and repeats agreed within 4 MiB. Each isolate reports a random id, so a reset shows up as a new id.

- **The binding limit is JS heap, at about 128 MiB per isolate.** A supervisor without the facet text held 128 MiB of ballast. ArrayBuffer ballast went much further: 164 MiB in a supervisor that already held the 45 MB text, and 100 MiB in the facet. So the 128 MB limit is effectively a V8 heap limit.
- **Each facet isolate has its own budget.** So does the bundler DO, which ran in a separate isolate from the supervisor when deployed but shared it under `wrangler dev`.
- **A Worker's module graph costs every DO class in it.** The bundler DO's isolate also loads the embedded text: 84 MiB headroom, like the supervisor's.

### Headroom by bundle form and placement

`scripts/facet-form.mjs` builds three forms. *Raw* is Wrangler's output; its 212 non-Latin-1 characters force V8 to store the whole text as two bytes per character. *ASCII* escapes those characters. *Min* also minifies, keeping names. The text is either *embedded* (a Text module in the supervisor) or fetched as an *asset* from Static Assets when the Loader asks for code.

| Facet bundle | Size (V8 string) | Supervisor headroom | Facet headroom | Swap to a fresh Loader ID |
|---|---|---|---|---|
| core, raw, embedded (as in [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md)) | 22.8 MB (45.5 MB, two-byte) | 80–84 MiB | **28–32 MiB** | 3.3–5.9 s |
| core, min, embedded | 15.8 MB (15.8 MB) | 112 MiB | 60 MiB | 2.9–6.1 s |
| core, min, asset | 15.8 MB (15.8 MB) | **128 MiB** | **58–60 MiB** | 2.9–5.5 s |
| vanilla, raw, embedded | 29.6 MB (59.3 MB, two-byte) | 72 MiB | **2 MiB** | 7.8–40 s |
| vanilla, min, asset | 22.0 MB (22.0 MB) | 128 MiB | 38 MiB | 4.7–5.8 s |

- **The facet text sits on the JS heap at its V8 size, in both isolates.** Minifying saved 30 MiB in the facet, matching the string shrinking from 45.5 to 15.8 MB. Moving it to an asset saved 44 MiB in the supervisor. The rest of a booted facet (compiled code plus OpenCode's own heap) is about 68 MB.
- **Vanilla's ~30 s stalls ([Effect plugins in the Facet Brain](37-effect-plugins-in-facet-brain.md)) were memory pressure.** With the raw vanilla set, a booted facet had 2 MiB left; reloads took 8–40 s and none failed. Minified, the same set has 38 MiB left and swaps in 4.7–5.8 s. Its extra modules cost 22 MiB more heap than the core set.
- **Minifying barely moves the swap floor.** Compiling in a fresh isolate took 2.2–3.2 s minified versus 2.6–4.0 s raw: a 31% smaller text saved about a fifth. Absolute timings on these deployments were about twice those on [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) (compile 1.1–1.6 s then) for the same raw bundle, so compare within this ticket only. With the bundler DO, swap downtime (p50) was 4.2 s raw versus 3.5–4.1 s minified.
- **Assets work from a DO.** A Durable Object can call `env.ASSETS.fetch()` (with `run_worker_first`, so the file isn't public). The fetch adds 120–220 ms per Loader miss. Static Assets cap a file at 25 MiB, so raw vanilla (28.3 MiB) can't be an asset; R2 has no such cap.

### What caused the resets

| Swap series (15 each) | Memory resets | Supervisor headroom after 5 / 10 / 15 swaps |
|---|---|---|
| raw, embedded, bundler in the supervisor | **2** ("Durable Object's isolate exceeded its memory limit and was reset.") | 84 / 72 / 68 MiB |
| raw, embedded, bundler DO | 0 | 84 / 84 / 84 MiB |
| min, asset, bundler in the supervisor | 0 | 120 / 116 / 112 MiB |
| min, asset, bundler DO (10 swaps) | 0 | — |

Both failures replaced the supervisor's isolate. Every in-process bundle makes esbuild-wasm's memory grow (4–12 MiB per five bundles), and that memory never shrinks. On top of the 44 MiB of resident text plus each swap's own allocations, that occasionally crossed the limit. The candidates:

- **The supervisor holding the 22 MB text: yes**, together with esbuild. The text alone used a third of the supervisor's budget.
- **esbuild-wasm in the supervisor: yes.** It only reset the isolate while the text was also resident, but its share keeps growing.
- **Old facet isolates: no.** Every revision gets a fresh isolate with its own budget. Supervisor headroom stayed flat over 15 DO-bundler swaps, and fresh facets always measured the same.
- **OpenCode's heap growing:** Sessions are cheap and Projects aren't (next section).

In-process bundling also roughly doubled swap downtime (6.5–11 s versus 3–5.5 s with the bundler DO) in both forms, even though bundling finishes before the cutover.

### Headroom for many Sessions and Projects

- **Sessions: about 60 KiB each.** 100 new Sessions with one short turn each, in one facet isolate, cut headroom from 58 to 52 MiB (min). Turns with long transcripts or large tool outputs will cost more while they run.
- **Projects: about 2.3–3 MiB each.** Each Project directory with a Session gets its own SDK instance (a second Location graph, see [Project plugins in a one-OpenCode-per-User Facet Brain](38-project-plugins-in-facet-brain.md)). Even with no Project plugin, headroom fell with the number of Projects:

| Projects with a Session | 0 | 4 | 8 | 12 | 16 |
|---|---|---|---|---|---|
| Facet headroom, min | 60 MiB | 48 | 40 | 30 | 24 |
| Facet headroom, raw | 28–32 MiB | 18 | 10 | load reset the facet | load reset the facet |

With the minified core bundle, a User's Brain fits about 20 Projects with live Sessions. With the raw bundle it fits about 10. Nothing releases an SDK instance in the spike.
- **Near the limit, everything slows down before anything fails.** Loading 12 raw Projects took 22 s, versus 5 s for 4, and ballast steps near the limit took about 10 s each. Users see a slow Brain, not an error.

### What a reset does to a running turn and to streams

Both cases used a turn streaming from the fake model, with the pass-through `/events` and the supervisor-held `/events/held` streams open.

- **Facet over its limit.** The supervisor's call fails with "Worker exceeded memory limit.", and only the facet's isolate is replaced; the supervisor survives. The pass-through SSE ends with a clean EOF. The held SSE gets `epoch-ended` (reason "Error: Worker exceeded memory limit.") and re-subscribes 3.5 s later, which boots a new facet. Its boot sweep resumes the turn as after an abort: empty assistant message, synthetic "server restarted" message, the step re-run and paid for twice, then a normal finish. The reset isn't instant. A facet far over its heap limit kept serving in-flight work for about 30 s (a turn finished meanwhile) before it was replaced. Otherwise the replacement happened between requests, transparently.
- **Supervisor over its limit.** The call fails with "Durable Object's isolate exceeded its memory limit and was reset." **Its facet goes with it**: the running turn was cut and a new facet was constructed with the new supervisor. Every client stream through the supervisor ends: the held SSE got an EOF, and the pass-through stream delivered nothing more (no EOF within the observation window). Nothing resumed the turn until the next requests arrived. A ballast release and a status poll 0.3 s later recreated both, and the resumed turn then completed. With no client connected, nothing would have resumed it.

### What this means for the Brain

- Ship the facet bundle minified and ASCII-only, and serve it from Static Assets (or R2 above 25 MiB), never from the supervisor's module graph. The supervisor then has nearly its whole budget for client streams and the swap protocol.
- Keep bundling in a separate DO. Once the text is out of the Worker's module graph, the bundler isolate is clean too. A separate Worker for the bundler only matters if the text stays embedded.
- The core runtime set stays the default. Vanilla's full set is affordable only minified, and it costs 22 MiB of the facet's headroom.
- The supervisor must notice a dead facet and resume it. It should keep its own event subscription to the facet open while any Session runs, so a facet reset re-boots it at once, as the held SSE did here. It also needs a watchdog alarm while Sessions are running, so a reset of the supervisor itself resumes them with no client connected.
- The Brain can't read its own memory use, so the budget has to be enforced by count: active SDK instances (Projects), concurrently running turns, and the facet bundle size as a build-time check.

### Not answered here

- **A storage reset under bursts.** Twice on the raw deployment, starting 30–50 Sessions at once ended in "Internal error in Durable Object storage caused object to be reset": the supervisor and facet objects were reset, but both isolates survived. 40 Sessions at once worked on the same deployment, and 5 × 20 on the minified one. The spike's fake model rewrites a growing log array in supervisor KV on every model request, so this may be spike-specific. It is a check for the Session stress test.
- **Releasing idle SDK instances.** Whether the SDK can release a Project's instance once its Sessions go idle, and what re-creating it costs. This decides how far the ~20-Project ceiling can move.

## Comments
- From [Effect plugins in the Facet Brain](37-effect-plugins-in-facet-brain.md): a facet bundle that shares vanilla's full plugin runtime set (28.9 MB instead of 21.8 MB, booted through `@opencode/sdk/workerd/effect`) stalled for about 28–30 s at random when deployed. Graceful `shutdown()` RPCs, new-facet construction after an abort, and a plain `GET /state` all stalled, with or without plugin background fibers, and even with a Promise plugin. The facet's own clock showed no wait, so the time was spent outside its code. There were no "exceeded its memory limit" errors and no local stalls. The `core` set (22.2 MB) never stalled in about 30 deployed operations. Check whether bundle size or memory pressure explains it: `RUNTIME_MODULES=vanilla pnpm swap:deploy` reproduces it, and the supervisor's `phases` / `shutdownWallMs` / `abortToConstructMs` fields show where the time goes.
- From [Project plugins in a one-OpenCode-per-User Facet Brain](38-project-plugins-in-facet-brain.md): a 30.5 MB module set (22 MB of OpenCode plus 8.8 MB from 32 Project modules) swapped 5 times deployed, with no stall or reset. Size alone therefore doesn't explain the 28.9 MB stall seen with vanilla's runtime set. Each Project with Sessions also runs a second Location graph, its SDK instance, next to the shared one. Measure that graph's heap when sizing headroom for many Projects.
