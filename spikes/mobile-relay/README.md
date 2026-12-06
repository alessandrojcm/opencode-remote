# Spike: OpenCode mobile app → dogfood Brain through Cloudflare One

Question: can the stock OpenCode mobile app use the embedded dogfood Brain, with Cloudflare
deciding who gets in (an enrolled device and the owner's identity) instead of a key alone, and
does the Brain still wake on demand and pause when idle?

```
Phone (Cloudflare One app, enrolled as the owner)
  └─▶ Access app "Spike mobile relay" on brain-app.alessandrojcm.dev
        policy: owner email + Gateway posture (traffic through Cloudflare One)
        "Authenticate with Cloudflare One Client": no browser login for the app
  └─▶ Worker spike-mobile-relay (src/worker.ts)
        re-verifies the Access assertion; requires the OpenCode credential (password or
        pairing session token) except for pairing redemption, PTY tickets and preflights;
        moves it to auth_token and adds the Sprite bearer
  └─▶ https://brain-dogfood-xmsi.sprites.app (private Sprite URL; the request wakes it)
```

Why no tunnel or Tailscale: in-VM VPN/tunnel traffic neither wakes nor holds a paused Sprite
([research](../../.scratch/remote-opencode/research/sprite-private-network-wake.md)); requests to
the Sprite URL do both.

Typecheck: `pnpm --dir worker exec wrangler types --config ../spikes/mobile-relay/wrangler.jsonc ../spikes/mobile-relay/worker-configuration.d.ts`,
then `node_modules/.bin/tsc -p spikes/mobile-relay/tsconfig.json`.

## Pair the phone

1. Install the Cloudflare One app, sign in to team `alessandrojcm` with GitHub, and turn it on.
   On iOS it replaces any other VPN (Tailscale) while on.
2. `mise exec -- fnox --no-daemon exec -- node spikes/mobile-relay/pair.ts` prints a single-use
   `https://brain-app.alessandrojcm.dev/auth/connect/<code>` link (5 minutes).
3. Paste it into the OpenCode app's server field.

## Cloudflare resources created on 2026-12-06

All in account `a07a8aaa70c92c93aba98ced034eeb35`, outside Alchemy state.

| Resource | ID / value |
| --- | --- |
| Access org setting `allow_authenticate_via_warp` | `false` → `true` (applies only to apps that opt in) |
| Access org setting `warp_auth_non_browser_401` | `false` → `true` |
| Access org setting `warp_auth_session_duration` | unset → `720h` |
| Reusable policy "Spike mobile relay: enroll owner device via GitHub" | `c15758ef-c965-43f6-ab16-a8366b44f4be` |
| Reusable policy "Spike mobile relay: owner through Cloudflare One" | `2e7d810c-25a0-4227-acbf-49748ff3a8fb` |
| Access app (device enrollment, `warp`) | `e3e7b48a-cab2-41b6-a5ee-cc69fa30ca4c` |
| Access app "Spike mobile relay" (`brain-app.alessandrojcm.dev`) | `2507a4ee-9406-4772-bf24-66ab4694f7cc`, aud `6d6dbf12…142e3` |
| Worker `spike-mobile-relay` + custom domain `brain-app.alessandrojcm.dev` | deployed with Wrangler |

Pre-existing and reused, not modified: the GitHub IdP `96f09662-…`, the Gateway posture rule
`7bee61ba-3415-42a9-9f64-c2c56243da78`, the default device profile (Traffic and DNS mode).

The Alchemy `AccessOrganization` resource only declares name, auth domain and session duration,
so the three org settings above don't drift its plan.

## Results

- 2026-12-06: `pair.ts` obtained a pairing code from the dogfood Brain through the Sprite URL.
- 2026-12-06: without Cloudflare One, every request to `brain-app.alessandrojcm.dev` (including a
  forged `Cf-Access-Jwt-Assertion`) gets Access's 403 page; the Worker never runs.
- The Worker's session check matches `ServerAuth.verifySession` from `@opencode/server` 2.4.3
  (valid, wrong password, expired and tampered tokens).
- Pending, on the phone: pairing, Project/Session listing, a streamed turn, a terminal,
  wake from pause and pause after closing the app.

## Clean up

```sh
mise exec -- pnpm --dir worker exec wrangler delete --config ../spikes/mobile-relay/wrangler.jsonc
```

Then delete both Access apps and both policies above, and set the three org settings back
(PUT `/access/organizations` with the current body minus `service_token_inactivity`, which
the API rejects when its fields are null). Remove the phone under Zero Trust → Devices.
