# Worker-to-Sprite proxy

Type: prototype
Status: claimed
Blocked by: 02, 09
Map: [../map.md](../map.md)

## Question

In shape B of the [map](../map.md), can a Cloudflare Worker serve the PWA and relay `/api/oc/*`, including the SSE event stream, to the Brain's private Sprite URL, and route previews to a Sandbox? Extend the Brain from [Fly-only proof of concept](02-fly-only-poc.md) and the Sandbox from [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) with a throwaway Worker on a `spike/` branch, and check:

- **Credential:** which credential gets the Worker through the private URLs of the Brain and of each Sandbox. An org token can manage every Sprite in the org. Can the URL's "who may access" setting (`url_settings` in the update-sprite API) or a narrower token limit that? [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md) gathers the documented answer. The credential stays a Worker secret and never reaches the browser.
- **Streaming:** SSE from the Brain reaches the phone unbuffered through the Worker. Measure the first-event latency, the heartbeat that quiet streams need, and what the PWA sees when the Brain pauses (an end of stream, then a re-fetch, as in durable-runners 19).
- **Waking:** a request through the Worker wakes a warm and a cold Brain, and a warm and a cold Sandbox. Measure the first-response latency for each.
- **Previews:** route a Sandbox's dev server to the phone through the Worker, under a per-Project host or path, with WebSocket HMR working. Try both the Sandbox's Sprite URL and another port through the WebSocket TCP proxy `wss://api.sprites.dev/v1/sprites/{name}/proxy`. Who may open a preview is [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md).
- **OpenCode's own password:** keep it as a second lock behind the Worker, or rely on the Worker alone?
- **Route allowlist:** does durable-runners 19's deny-by-default allowlist still make sense now that fs, Pty and shell work natively?

## Comments

- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). The Worker relays to the Brain and routes previews to Sandbox URLs. Now also blocked by [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md), which provides the Sandbox and its dev server.
- 2026-10-12, from [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md): the docs name only org members (through a browser login) and an org token as credentials for a private URL. `private_access` (default `admins`) narrows only browser logins. Test T1 in [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md) checks whether a restricted token opens a URL and respects its prefix. Run it first if this prototype starts before that task resolves.
- 2026-10-12, from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md):
  - **Lifecycle RPC:** a global plugin on the Brain owns the Sandbox lifecycle and exposes it as plugin RPC methods. The Worker relays the Control plane's "create Project", "Reset" and "remove Project" to them, so check that plugin RPC passes through the proxy and the route allowlist.
  - **Sandbox names change:** a Reset creates the replacement under a new name. The per-Project preview route must therefore follow the Project's current Sandbox, not a fixed Sprite name.
- 2026-10-13, from [Credentials and rebuild](04-credentials-and-rebuild.md#answer):
  - **The credential question is settled.** The Worker holds a restricted Sprites token for the prefix `brain-`, as a Worker secret, never an org token. Brains are named `brain-<n>`. The Worker finds the current Brain by an `active` label, which moves at a Brain move or rebuild, so it must not hard-code a Sprite name or URL. For this prototype the POC Brain `opencode` is fine.
  - **Previews:** the `brain-` token can't open Sandbox URLs. A preview route needs either a second token for `sbx-` in the Worker, or a path through the Brain. That's for this prototype and [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md) to settle.
  - **MCP login callback route:** add `GET /oauth/callback` (exact path to be decided). It passes `code` and `state` to a Brain plugin's RPC, and that plugin requests OpenCode's loopback listener. It shouldn't require a Sign-in cookie, because the browser that finishes consent may not share the PWA's cookies. The Brain checks `state`.
- 2026-10-16, handoff after [Fly-only proof of concept](02-fly-only-poc.md#answer) closed (now unblocked; 02 and 09 are resolved):
  - **The Brain is no longer stock `opencode serve`.** Proxy to the seams server (ADR 0004): branch `spike/brain-plugin-registration`, `sprite/seams/`, started by `brain/run.sh` as a Sprite Service. To serve the Sprite URL, register the Service with `--http-port` and make the server listen where the Sprite proxy reaches it. 02 never checked whether the proxy reaches `127.0.0.1`, so check that first. Control plane RPC goes to `/srv/brain` (`POST /api/rpc/{id}/{method}`, `x-opencode-directory: /srv/brain`). `brain.probe` (`whoami`, `project`) is a ready RPC target to relay.
  - **Moved here from 02:** wake latency through the URL (warm and cold) and the SSE stream across a pause. A cold pause can't be forced (the Sprites docs: "you don't choose"); record one if it happens, otherwise say so. A warm pause happens about 1–10 s after the last activity once no Task is held.
  - **Credential:** the design is a `brain-` restricted token as a Worker secret ([ticket 04](04-credentials-and-rebuild.md#answer)). Only the dashboard mints tokens, so either ask the User for one, or name the spike Brain `sbx-…` and use the existing `SPRITE_SPIKE_TOKEN` (prefix `sbx-`). [Ticket 14](14-probe-sprites-tokens-and-connectors.md) showed that prefix matching opens URLs, so the behaviour is the same. Read it with `mise exec -- fnox get SPRITE_SPIKE_TOKEN` from the repo root. The same token also reaches Sandbox URLs for previews.
  - **Building Sprites:** `docs/agents/sprite-poc-spike.md` has the commands and gotchas, including ticket 24's: wrap the server so a crash kills its leftover ssh processes, and the startup sweep. `sprite/sandbox/setup-sandbox.sh` and `sprite/brain/setup-brain.sh` set up a Sandbox and the Brain's ssh to it. Destroy every spike Sprite when done (`sprite destroy --force <name>`); the User pays for them.
  - **Cloudflare:** `npx wrangler` (4.151) is logged in to the User's account `a07a8aaa70c92c93aba98ced034eeb35`. A deployed spike Worker is public, so put a throwaway shared secret in front of it (sign-in is ticket 06), and delete the Worker afterwards. Load the `wrangler` and `workers-best-practices` skills before writing it.
