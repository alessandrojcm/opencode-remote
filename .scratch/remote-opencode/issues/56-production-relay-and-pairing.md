# Production relay, Cloudflare One access and pairing

Type: task
Status: claimed
Blocked by: None
Slice: B
Spec: [§2](../spec.md#2-architecture-and-ownership), [§8](../spec.md#8-security-stack-and-releases), [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)

## Outcome

The User's enrolled phone reaches the production Brain from the stock OpenCode app through Cloudflare One, Access and the relay Worker, and pairs with one command. The PWA-shaped gateway is gone.

## Scope

- Replace the Worker's `/api/oc/*` allowlist relay, `/api/brain/*` named RPCs and the `brain.gateway/authorize` dependency with the relay proven in [`spikes/mobile-relay`](../../../spikes/mobile-relay/README.md) (branch `spike/mobile-app-access`): verify the Access assertion, require the OpenCode credential (password or pairing session token, mirroring `ServerAuth.verifySession`) except pairing redemption, PTY tickets and preflights, move it to `auth_token`, add the Sprite bearer, stream bodies and WebSockets. Follow [Effect architecture](../../../docs/agents/effect-architecture.md) and keep URL-bearing traces off.
- Keep `/api/recovery/config` (out-of-band Config repo recovery) or move it to a Brain plugin tool explicitly; don't drop it silently.
- Alchemy: the posture-checked Access application on the relay hostname (owner email + Gateway posture, Cloudflare One authentication on), the `warp` device-enrollment application and its policy. Our Alchemy (`2.0.0-beta.85`) cannot set the organization's `allow_authenticate_via_warp` / `warp_auth_session_duration` / `warp_auth_non_browser_401`; upgrade the provider or record a one-off API step.
- Decide the hostname (reuse `opencode.alessandrojcm.dev` or keep `brain-app.`); `/` and every path go through Access.
- A pairing command (`pnpm run pair`) calling the Brain's `/api/pair` and printing the relay link.
- Tear down the spike's resources listed in the spike README once production replaces them.
- Delete the PWA-only Brain RPCs/contracts left without a caller only if ticket 57 doesn't reuse them.

## Acceptance

- [ ] Without the Cloudflare One client, every path returns Access's denial; the Worker never runs.
- [ ] An enrolled phone pairs, lists Projects, streams a turn, answers a permission and opens a terminal with no login page.
- [ ] Bad, expired and tampered OpenCode tokens get 401 from the Worker without a Brain request.
- [ ] A paused Brain wakes on the first request; it pauses after the app is closed.
- [ ] `pnpm run verify` is green and the production plan shows only the intended Cloudflare changes.

## Comments

### 2026-12-07: code complete, deployment pending

Decisions (User, 2026-12-07):

- Hostname: keep `opencode.alessandrojcm.dev`; the spike's `brain-app.` goes with the spike teardown.
- `/api/recovery/config` stays a Worker route (a Brain tool can't recover a Brain that won't boot). It now requires Access plus the OpenCode credential instead of the PWA's same-origin check.
- Alchemy upgraded to `2.0.0-beta.87`, which declares the org's Cloudflare One settings. beta.86+ declare an `effect ^4.1.4` peer against our OpenCode-aligned 4.1.0; the plan test and verify pass.
- `brain.gateway` deleted (plugin, contract, `BrainHost.authorizeProject`; `BRAIN_HOST_VERSION` 7 → 8). The Project check stays for Project Secrets (`brain/src/project-authority.ts`). The `brain.config`/`brain.secrets`/`brain.task` RPCs stay for ticket 57.

Done in code: the relay replaces the PWA gateway ([worker/README.md](../../../worker/README.md)), mirroring OpenCode's own `authorizationLayer` (credential from `auth_token` or Basic; exemptions for pairing redemption, ticketed PTY/persistent-PTY/client-MCP connects and preflights). The stack declares the enrollment (`warp`) app plus GitHub policy, and the relay app with an owner email + Gateway posture policy (`ACCESS_GATEWAY_POSTURE_ID`) on the whole hostname. It also sets the org settings and stops declaring the PIN IdP (retained, so it is not deleted). `pnpm run pair` is `tooling/pair.ts`. `pnpm run verify` is green.

Findings:

- Per the Access API, `allow_authenticate_via_warp` on the organization applies to every app that doesn't opt out. The spike README's "applies only to apps that opt in" is wrong. Alchemy's Application has no per-app field.
- Since beta.86 the Organization update sends every undeclared toggle as its default; the production plan must show none changing.

Remaining:

1. Production plan with the inputs (`ACCESS_GATEWAY_POSTURE_ID` is new), reviewed for org-setting drift, adoption of the spike's `warp` app, deletion of `PinOwner`, and the `GatewayAccess` destination/policy change.
2. User-approved deploy, with `BRAIN_PASSWORD` read from the dogfood Brain (infra README).
3. Phone acceptance (all five boxes).
4. Spike teardown (the Worker `spike-mobile-relay` and its code were deleted on 2026-12-07): Access app `2507a4ee…` and its policy `2e7d810c…`, enrollment policy `c15758ef…` once the adopted `warp` app no longer references it, and then `spikes/mobile-relay/`. The org settings are now Alchemy-managed, so don't revert them.

### 2026-12-07: deployed

User-approved production deploy; see [infra deployment state](../../../infra/README.md#current-deployment-state). The first apply failed on `GatewayAccess` (Alchemy kept the stored `…/api/*` domain), so the Worker briefly served the relay with Access covering only `/api/*`. Requests elsewhere were still refused by the Worker's own assertion check (`/` → 401). The fix, declaring `domain`, applied on the second run. Unauthenticated requests to `/`, `/api/info`, `/auth/connect/x` and `/api/healthz` now get Access's 403. Spike teardown is complete: Worker, Access app and both policies are gone. The org settings are unchanged apart from being declared, and `cache_device_posture` and strict service-token auth stayed on.

Remaining: phone acceptance (`pnpm run pair`, then the four acceptance boxes that need the phone), then resolve.

### 2026-12-09: relay repointed to the Sprites 2 Brain (ticket 67)

- **Deploy.** User-approved `infra:deploy`: Worker version `cf7bd092-4846-4e99-9676-e64ed27a5e25` relays to `https://brain-dogfood-b7mrd.sprites.app` (org `alessandro-cuppari-sprites-2`) with the proxy-only `BRAIN_RELAY_TOKEN` and that Brain's password. `BRAIN_SPRITE_TOKEN` is unbound. Access, the Organization and the policies are unchanged (plan: noop). Rollback commands to the Sprites 1 Brain (version `46e7a19e-…`) are in ticket 67.
- **Pairing.** `pnpm run pair` needs `DOGFOOD_ORG=alessandro-cuppari-sprites-2 DOGFOOD_TRANSPORT=sprites-internal`; earlier pairings point at the old Brain's password.
- **Acceptance.** The phone acceptance here is unchanged and now runs against the Sprites 2 Brain. Expect the Brain not to pause while idle (ticket 67 finding).
