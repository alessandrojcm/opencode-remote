# Web Push from the Sprite

Type: prototype
Status: resolved
Blocked by: 05, 06
Map: [../map.md](../map.md)

## Question

In shape B of the [map](../map.md), an OpenCode plugin on the Sprite, alongside the Task plugin from [Fly-only proof of concept](02-fly-only-poc.md), reports to the Worker when a turn finishes or a permission or question is waiting. The Worker holds the VAPID keys and the push subscriptions (in KV), sends Web Push, and suppresses it while the Session is on screen, using the presence heartbeat from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md). Prove:

- delivery to an installed iOS PWA and to a desktop browser;
- the report reaches the Worker before the Sprite pauses, because the Task is held until delivery is confirmed;
- the plugin authenticates to the Worker without a long-lived credential sitting where the agent can easily misuse it;
- what the User sees after tapping a notification while the Sprite is asleep (wake, then the Session).

## Comments

- 2026-10-16, scope for this run (the User): **no iPhone available, so iOS delivery proof is parked.** This probe proves desktop-browser delivery, the Task-held-until-delivered timing, VAPID-key hygiene, and tap-while-asleep from a laptop browser. iOS stays open.
- 2026-10-16, scope for this run (the User): **straight to Sprite** — iterate on real Sprites rather than building locally first.
- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md): "the Sprite" here means the Brain, where OpenCode and its plugins run. Nothing else changes.
- 2026-10-16, from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md#answer): sign-in is Cloudflare Access, which has no per-device id, so the PWA makes a random Sign-in id and sends it with presence and its push subscription. Where presence and subscriptions live (the Brain or the Worker) is [Control plane stack](25-control-plane-stack.md). The service worker, manifest and icons sit outside Access, but `/api/*` doesn't, so registering a subscription needs a live Access session. A tapped notification that opens the PWA after the Access session expired lands on "Signed out. Sign in".
- 2026-10-16, from [Control plane stack](25-control-plane-stack.md#answer): **the Brain sends Web Push itself**, with the VAPID key in fnox, and push subscriptions and presence are Brain plugin RPC at `/srv/brain`, keyed by the PWA's Sign-in id (`x-sign-in-id`). The Worker doesn't send push. That replaces "the plugin authenticates to the Worker": the open question is now keeping the VAPID key out of the agent's easy reach on the Brain. The Brain's egress allowlist has to admit the push services. The service worker is a hand-written SvelteKit `src/service-worker.ts` that handles `push` and `notificationclick`.

## Answer

Resolved 2026-10-16 with a scoped result: **go for Brain-originated Web Push to a desktop browser's notification API, not proof of a visible OS notification.** The User accepted that scope after seeing no banner. OS suppression is plausible but was not diagnosed. iOS is parked at the User's request.

The uncommitted code and findings were archived on 2026-10-18 at `/Users/alessandrojcm/repos/opencode-prototype-archives/web-push-20261018-134135/snapshot.tar.gz` before removing `.worktrees/web-push`. The archive includes `sprite/seams/brain/plugins/push.ts`, `push-page/`, server-owned Task holds, `brain/PUSH-07.md` and sanitised evidence in `brain/results-07/delivery.log`, plus a manifest and tracked-change patches alongside the snapshot. All 38,345 entries were verified against the source. Branch `spike/web-push` remains at `ce187bf445298da297f6d0235efb01efe105f67f` (based on `spike/brain-plugin-registration`); the branch alone does not contain the archived uncommitted work.

- **Real Sprite and desktop browser:** `sbx-push-07` ran the embedded 2.0.29 seams server as Service `brain` on port 8094. The final send was accepted by Mozilla's push service in 235 ms; a worker receipt followed 190 ms later, and a `shown` receipt followed 161 ms after that, meaning `showNotification()` resolved. No visible banner was confirmed. The page was a small Fly-only probe, not the product PWA or Access gateway.
- **Presence suppression:** confirmed for a visible Session, with the server recording `suppressed: 1`. Subscriptions/presence were memory-only RPC at `/srv/brain`. They were not persisted to fnox or a database in this spike.
- **Task handoff:** an initial turn-end race released the Task before push acceptance. A shared hold plus a 2 s release linger kept it through acceptance on subsequent runs. This is measured evidence, not a production guarantee: independent event subscribers still race, and the linger must not substitute for a durable delivery/hold protocol. Failure/retry behaviour and permission/question notifications were not verified.
- **VAPID hygiene is not isolation:** the key was loaded from a mode-600 file and not logged, but the Brain's own uid could still read it. Trusted plugins run inside the Brain process. Do not claim fnox or a mode-600 file protects it from Brain-side agent execution.
- **Browser auth bugs:** the RPC response needed unwrapping from `output`; an empty URL token masked the saved token (regression test added). A service-worker restart also loses its in-memory credential, so delivery beacons and tap URLs can lose auth. The earlier claim about Fly's login redirect stripping the query was not verified.
- **Not proved:** actual notification tap → sleeping Brain → Session, expired Sign-in, cold wake, iOS delivery, and visible desktop delivery. Keep these as explicit follow-ups rather than inferred success. Production also needs durable subscriptions, bounded delivery/retries, endpoint restrictions and subscription ownership validation.

Verification: `bun run test` (75 pass, 0 fail), `bun x tsc --noEmit -p .`, and `bun run build:agent` all passed in `sprite/seams`. The auth regression failed before the fix and passed afterwards. Sprite HTML fallback was verified live; `no-store` server headers were only checked locally.

Cleanup: the paid Sprite `sbx-push-07` was destroyed; the local proxy and test server were stopped; temporary VAPID key files and upload archive were deleted. The old probe URL and password no longer work.
