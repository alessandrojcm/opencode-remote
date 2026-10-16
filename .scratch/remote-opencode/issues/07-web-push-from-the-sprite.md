# Web Push from the Sprite

Type: prototype
Status: open
Blocked by: 05, 06
Map: [../map.md](../map.md)

## Question

In shape B of the [map](../map.md), an OpenCode plugin on the Sprite, alongside the Task plugin from [Fly-only proof of concept](02-fly-only-poc.md), reports to the Worker when a turn finishes or a permission or question is waiting. The Worker holds the VAPID keys and the push subscriptions (in KV), sends Web Push, and suppresses it while the Session is on screen, using the presence heartbeat from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md). Prove:

- delivery to an installed iOS PWA and to a desktop browser;
- the report reaches the Worker before the Sprite pauses, because the Task is held until delivery is confirmed;
- the plugin authenticates to the Worker without a long-lived credential sitting where the agent can easily misuse it;
- what the User sees after tapping a notification while the Sprite is asleep (wake, then the Session).

## Comments

- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md): "the Sprite" here means the Brain, where OpenCode and its plugins run. Nothing else changes.
- 2026-10-16, from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md#answer): sign-in is Cloudflare Access, which has no per-device id, so the PWA makes a random Sign-in id and sends it with presence and its push subscription. Where presence and subscriptions live (the Brain or the Worker) is [Control plane stack](25-control-plane-stack.md). The service worker, manifest and icons sit outside Access, but `/api/*` doesn't, so registering a subscription needs a live Access session. A tapped notification that opens the PWA after the Access session expired lands on "Signed out. Sign in".
- 2026-10-16, from [Control plane stack](25-control-plane-stack.md#answer): **the Brain sends Web Push itself**, with the VAPID key in fnox, and push subscriptions and presence are Brain plugin RPC at `/srv/brain`, keyed by the PWA's Sign-in id (`x-sign-in-id`). The Worker doesn't send push. That replaces "the plugin authenticates to the Worker": the open question is now keeping the VAPID key out of the agent's easy reach on the Brain. The Brain's egress allowlist has to admit the push services. The service worker is a hand-written SvelteKit `src/service-worker.ts` that handles `push` and `notificationclick`.
