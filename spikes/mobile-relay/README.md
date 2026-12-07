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

The spike's Worker code and pairing script were deleted on 2026-12-07 after production took them
over ([ticket 56](../../.scratch/remote-opencode/issues/56-production-relay-and-pairing.md):
`worker/src/brain-relay.ts`, `pnpm run pair`); recover them from git history if needed.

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
| Worker `spike-mobile-relay` + custom domain `brain-app.alessandrojcm.dev` | deployed with Wrangler; deleted 2026-12-07 |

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

Done on 2026-12-07. The Worker `spike-mobile-relay` and its `brain-app.alessandrojcm.dev` custom
domain were deleted with `wrangler delete`; the spike Access app `2507a4ee…` and both spike
policies (`2e7d810c…`, `c15758ef…`) were deleted through the API after production's stack adopted
the `warp` enrollment app with its own policy. The three org settings are now declared by the
production stack. The phone stays enrolled.
