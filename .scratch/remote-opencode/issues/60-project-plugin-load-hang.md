# Project plugin load hangs under the app's concurrent first requests

Type: task
Status: open
Blocked by: None
Slice: A

## Problem

On 2026-12-06 the OpenCode mobile app connected to `brain-dogfood` through the spike relay and fired about 15 concurrent requests in a second. They booted the routed Location `/projects/remote-opencode` (3.5 s), then at 18:30:04 the Brain logged `loading plugin` for `.opencode/plugins/git-guardian.ts` and never `Git Guardian plugin initialized` (on 2026-12-01 and 12-03, same build, it took about a second). The User's prompt was never admitted: its POST hung inside the Brain while other requests for the Project answered instantly. No child processes ran on the Brain or Sandbox and there were no Task holds. The PWA never produced this request burst.

## Acceptance

- [ ] Root cause identified with evidence.
- [ ] A regression test fires the app's connect burst at an unbooted routed Project with a Project plugin, then a prompt, and passes within a bound.
- [ ] Fix verified against `brain-dogfood` from the mobile app.

## Comments

- 2026-12-07: diagnosis started in a background agent (local reproduction first; live Brain only with approval).
- 2026-12-07: local diagnosis, not reproduced.
  - **Why the prompt hung:** prompt admission and the LLM runner wait for `awaitActivation`, a latch that opens only when the Location's first plugin `activate()` finishes (installed `@opencode/core` 2.4.3 dist: `space-18w5gv51.js:50`, `space-5nnmj2vh.js:146,157-168`, `space-qv38gjap.js:47-57`). `GET /api/agent` doesn't wait for it. So activation never completed.
  - **Candidates after `loading plugin git-guardian`** (`space-3g8pxbqh.js:106`):
    - `sources.read`, which waits on pending plugin-file watches (`@opencode/plugin/dist/source.js:13,37`) and the vm `import()`;
    - any plugin setup that `registry.activate` runs one at a time before git-guardian's: about 60 built-ins, the Brain SDK plugins, `entire.ts`.
  - **Ruled out:**
    - the plugin mirror, which finishes before the log line (`brain/src/plugins/source.ts:111-118`);
    - routed watch start (`brain/src/routing/watcher.ts:45`);
    - router locks;
    - the setups of `entire.ts` and the Brain SDK plugins.
  - **Unconfirmed lead:** all Sandbox file I/O shares one fs-agent RPC connection with no per-call timeout (`brain/src/files/agent.ts:78`). Effect RPC's read loop waits when a request's 16-slot chunk queue is full (`effect/src/rpc/RpcClient.ts:600,1357-1368`), so one stalled watch consumer would block every reply. Effect's 5 s ping should have produced WARNs, though, and the live log had no WARN/ERROR between 18:30:04 and 18:31:47.
  - **Repro attempt:** emitted Brain plus fake-ssh and the fake model, the app's burst, then a prompt, with 0–1 s of added ssh latency, run three times. Every run passed in about 4 s. The harness can't run the real rsync mirror (`pluginMirror: "none"`). An inherited `OPENCODE=1` makes `entire.ts` export its V1 form and fail to load, so tests must unset it. Test kept at [research/60-plugin-burst.test.ts.txt](../research/60-plugin-burst.test.ts.txt).
  - **Next, needs User approval:** add per-plugin debug logs around `Plugin.load`/setup on `brain-dogfood` (or OTLP export) and repeat the app connect. A Node stack dump won't show an async wait.

