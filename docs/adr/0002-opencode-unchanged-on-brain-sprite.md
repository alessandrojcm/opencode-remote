---
status: accepted, partly superseded by ADR-0004
---

# OpenCode runs unchanged on a Brain Sprite, and Cloudflare only fronts it

Vanilla OpenCode V2 runs as `opencode serve --service`, registered as a Sprite Service on one long-lived Fly.io Sprite: the Brain. The Brain holds every Session and global Customization on its own disk. In the destination, a thin Cloudflare Control plane serves the PWA, signs the User in, proxies to the Brain and sends Web Push. It stores nothing of record.

**Superseded by [ADR 0004](0004-embedded-opencode-with-path-routed-seams.md) (2026-10-14):** OpenCode now runs embedded in our own server, with internal layer overrides. The rest of this ADR stands.

We use documented interfaces only: `opencode serve`, the documented plugin hooks, and the documented Sprites API and CLI. That means no fork, and none of the SDK's `workspaceProviders`, `embed.overrides` or `@opencode/server/*`, which the OpenCode docs don't describe.

This reverses the plan that gave the repository its name. The [Durable Object effort](../../.scratch/durable-runners/map.md) worked end to end, but its costs were too high for a daily driver. Decided in [Chart the native-OpenCode slice](../../.scratch/remote-opencode/issues/01-chart-native-opencode.md) and [Brain and per-Project Sandboxes](../../.scratch/remote-opencode/issues/08-brain-and-project-sandboxes.md).

## Considered Options

- **OpenCode inside a Durable Object, with tools on Namespace Devboxes.** Every plugin change restarted the whole Brain (about 1.5–2 s), so running turns re-ran their model step. The Facet isolate's memory capped one Brain at about 20 Projects. A self-written SSH Workspace driver and upstream seams for config discovery were also needed (durable-runners tickets 34, 38, 40 and 41).
- **Namespace Devboxes as the host:** they stop at a maximum duration (4–24 h) even while busy.
- **Cloudflare Containers:** the disk is wiped every time the container sleeps.
- **E2B:** caps continuous runtime at 24 h.
- **Daytona:** doesn't count background processes as activity.
- **A plain VM:** works, but stays on all the time and has no checkpoints.
- **An SDK host** (`@opencode/sdk` with Workspace drivers or service overrides): the SDK is documented for embedding and opens no listener. Serving it over the network needs the undocumented `@opencode/server` package.

## Consequences

- A running turn holds a Sprite Task on the Brain, because a pause drops open connections, a streaming model call included.
- Restoring a Sprite checkpoint of the Brain would roll back OpenCode's own database, so it is never done.
- Where each Project's working copy lives is [ADR 0003](0003-working-copy-on-mounted-sandbox.md). If that mount fails, the only known fallback is an SDK Workspace driver. That would break "documented interfaces only", and this ADR would need superseding.
