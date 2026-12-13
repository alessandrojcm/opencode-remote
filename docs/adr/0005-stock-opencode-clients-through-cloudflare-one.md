---
status: superseded by 0006
---

> Superseded by [ADR 0006](0006-stock-opencode-clients-through-the-users-tailnet.md) on 2026-12-13: the relay is now a node on the User's tailnet, and Cloudflare One and Access are removed.

# Stock OpenCode clients reach the Brain through Cloudflare One and a relay Worker; the PWA is dropped

The User works through the stock OpenCode clients (the mobile app, and the web app or TUI where useful) instead of a product PWA. A phone reaches the Brain like this:

```text
OpenCode app ─ Cloudflare One client (enrolled device) ─ Access ─ relay Worker ─ private Sprite URL ─ Brain
```

- **Who gets in is decided by Cloudflare, not a key alone.** The device runs the Cloudflare One client, enrolled in the User's Zero Trust organization through GitHub. The Access application for the relay hostname requires the User's identity and the Gateway posture check (traffic arrives through the Cloudflare One client), and accepts the client's session without a browser login ("Authenticate with Cloudflare One Client"). Requests without it never reach the Worker.
- **The relay Worker** re-verifies the Access assertion, requires the OpenCode credential the app sends as Basic auth (the Brain password, or the 30-day session token a pairing link issues), moves it to OpenCode's `auth_token` query parameter, adds the Sprite bearer and forwards everything to the Brain's private Sprite URL. Pairing redemption, PTY tickets and CORS preflights pass without the OpenCode credential; OpenCode validates the code or ticket itself.
- **Waking stays with the Sprite URL.** A request to the Sprite URL wakes a paused Brain and an open connection keeps it awake. In-VM VPN or tunnel traffic (Tailscale, `cloudflared`) does neither ([research](../../.scratch/remote-opencode/research/sprite-private-network-wake.md)), which is why the relay targets the Sprite URL rather than a tunnel.
- **Pairing** uses OpenCode's own `/api/pair` and `/auth/connect/<code>`, which the embedded `createRoutes` already serves. A small command replaces `opencode pair`, printing a single-use link on the relay hostname.
- **Brain operations move into the agent.** Project creation, Blueprints, Config repos, Reset/removal, Previews and logins are driven by the model through Brain plugin tools rather than PWA screens. How Secrets are set without passing their values through the model is still open.
- **Notifications** come from the OpenCode app and server's own push; the product's Web Push delivery is no longer needed once that is confirmed.

Decided by the User on 2026-12-07, after the [mobile relay spike](../../spikes/mobile-relay/README.md) (branch `spike/mobile-app-access`): the app paired and worked through Access without a login page, with about 190 ms per relayed request.

## Considered options

- **Keep building the PWA.** It would trail the stock clients in usability, and the operations it was going to host (Projects, Settings) are better done by the agent.
- **Tailscale on the Brain Sprite.** Private and free, but tailnet traffic neither wakes nor holds a paused Sprite, so the Brain would have to stay awake permanently (an unmeasured extra cost, roughly $18–20 a month at 1 GB) through a never-ending Task hold.
- **Cloudflare Tunnel from the Brain.** Same sleep problem; ticket 12 measured it.
- **A public relay checking only the OpenCode token.** Works, but leaves one secret (a 30-day token, revocable only all at once) between the internet and the Brain.

## Consequences

- The PWA workspace, its local dev tooling and the Worker's static assets, SPA fallback and `/auth/login` are removed. The Worker's PWA-shaped API gateway (`/api/oc/*` route allowlist, `/api/brain/*` named RPCs and `brain.gateway/authorize`) is replaced by the relay in a follow-up ticket.
- **The full OpenCode API is reachable from a paired device.** There is no route allowlist and no Project-directory authorization at the edge, so a client can open Sessions on the Brain's own disk (`/srv/brain`), next to its credentials and the Sprites token. This is accepted: the User is the only client and wants the agent to be able to configure the system.
- The Cloudflare side needs the device-enrollment application, the posture-checked Access application and the organization's Cloudflare One authentication setting. Alchemy `2.0.0-beta.85` has no property for that organization setting.
- Sign-in revocation is per device in Cloudflare One; the OpenCode session token is revocable only by rotating the Brain password.
- iOS runs one VPN at a time, so the Cloudflare One client replaces any other VPN on the phone while it is on.
- This partly supersedes the Control plane described by ticket 25 and the spec's PWA, Sign-in and push sections. ADR 0004's Brain, routed seams and per-Project Sandboxes are unchanged.
