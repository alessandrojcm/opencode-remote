# PWA scope, sign-in and API contract

Type: grilling
Status: resolved
Blocked by: 02, 11
Map: [../map.md](../map.md)

## Question

Re-scope the durable-runners decisions for shape B of the [map](../map.md): a Brain Sprite and per-Project Sandboxes, behind a Cloudflare Control plane.

- **Sign-in:** durable-runners 10 chose GitHub sign-in at the Worker, an allowlist of one operator, and a stateless signed `HttpOnly` cookie. Does that still fit one User, or is something simpler enough?
- **Screens:** durable-runners 15 planned a phone-first Svelte 5 PWA with Tailwind and shadcn-svelte.
  - The Control plane now also creates Projects (clone from GitHub, pick a Blueprint) and controls Sandboxes (status, reset, destroy). Who may do what comes from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md).
  - Which screens does that make? Projects, Sessions, Session and Settings are likely, plus Project creation and Sandbox controls.
  - What does the PWA show while the Brain or a Sandbox wakes?
- **Native capabilities:**
  - Diffs and revert come from OpenCode working on the mounted Working copy.
  - OpenCode's terminal (Pty) spawns on the Brain and doesn't pass through the shell hook (`packages/core/src/pty.ts:183`). A terminal and a file browser on the Sandbox could come straight from the Sprites API instead: the TTY exec WebSocket and `/fs/*`.
  - Which of these does the PWA get, and from which source?
- **Stack:** durable-runners 19 and 30 chose:
  - `@opencode/client` at `/api/oc` behind a route allowlist;
  - SSE while the app is visible, with a re-fetch on reconnect;
  - a presence heartbeat for push suppression;
  - a static SvelteKit app beside a hand-written gateway Worker.

  Keep all of it? The Worker now also calls the Sprites API and GitHub.
- **Gaps:** which gaps in the stock web app, recorded by [Fly-only proof of concept](02-fly-only-poc.md), the PWA must close first.

## Answer

Resolved 2026-10-16 by grilling (one session, two rounds). **A phone-first SvelteKit PWA rebuilt on `@opencode/client`, behind Cloudflare Access with GitHub as the identity provider, on a subdomain of the User's existing Cloudflare zone.** The rest of the stack moves to [Control plane stack](25-control-plane-stack.md).

1. **Sign-in: Cloudflare Access**, replacing durable-runners 10's GitHub OAuth at the Worker. One User fits the free plan, it covers the User's other hostnames in the account too, and it's lighter than an auth library such as Better Auth. Passkeys verified by the Worker were the alternative, the most robust on iOS but more code.
   - **Identity provider:** GitHub, with the allowlist set to the User's GitHub account; one-time PIN by email as the backup.
   - **Session length:** one month for the app and the global session.
   - **What Access protects:** `/api/*` and a `/auth/login` page. The static app shell, the manifest, the icons and the MCP login callback stay public, so adding the app to the Home Screen works and the shell holds no data. The Worker checks the MCP callback's `state` itself.
   - **Behind Access:** the Worker verifies `Cf-Access-Jwt-Assertion` (team keys and app audience) on every protected request, and the `workers.dev` route is turned off so Access can't be bypassed.
   - **Expiry:** the PWA sends `X-Requested-With`, so an expired session gets a 401, not a redirect. It then shows "Signed out. Sign in", which navigates to `/auth/login`. The event stream reads over `fetch`, not `EventSource`, because `EventSource` can't see the status. Sign-out is `/cdn-cgi/access/logout`.
   - **Sign-in id:** Access has no per-device id, so the PWA creates a random one per Sign-in for push and presence. Where it's kept is for tickets 25 and 07.
   - **iOS facts behind this** (research, unverified on a device): an installed web app keeps its cookies apart from Safari's, so a login that finishes in Safari leaves the app signed out; Apple usually keeps OAuth redirects inside the app, by guessing; a server-set `HttpOnly` cookie isn't subject to the 7-day cap; WebKit bugs report cookies being reset at random in iOS 17–18 web apps. Check Access on the User's phone when building.
2. **Domain:** a subdomain of the User's existing zone in the Cloudflare account. The name is chosen when building. Per-Project preview hosts under it are ticket 12's call.
3. **Session views: rebuilt in Svelte** on `@opencode/client`. The stock app is Solid, and `@opencode/app` and `@opencode/session-ui` aren't published.
4. **Screens:**
   1. Sign in.
   2. Onboarding checklist: model provider, Config repos, the Brain's Sprites token, notifications.
   3. Projects: each with a Sandbox chip (ready / resetting / out of date).
   4. New Project: repo picker from Brain RPC, Blueprint, Project setup.
   5. Project: Sessions with running / waiting / idle badges; Reset (lists busy Sessions, offers to interrupt them); Remove (push or discard, optionally delete Sessions); edit Project setup; Preview link.
   6. Session: transcript, composer, interrupt, permissions and questions, model and agent pickers, Changes, Files, Revert to here, `@file`, terminal.
   7. Settings: Config repos (Sync, Roll back, conflicts, the Customization list with load errors); Secrets (names only); Blueprints; model providers (device flow and API keys); MCP logins with warnings; Sprites token status; Brain (Move, Rebuild, orphaned Sandboxes); notifications.
5. **Blueprint settings: read-only** (name, Projects using it, Secrets it needs, current version) with "Edit in a Session". No editor in the PWA.
6. **Native capabilities:** the terminal is OpenCode's Pty; files and diffs come from `fs.*`, `vcs.*` and `session.diff`. All of them are routed to the Sandbox. No Sprites TTY exec or `/fs/*`, and no Brain terminal.
7. **Waking:** no waking screen. A "Waking Brain…" bar appears when a request takes longer than about 1 s. Sandbox state comes from `brain.lifecycle` RPC, and a Sandbox's first Pty or shell call shows a delayed spinner.
8. **Deferred:**
   - **Sessions outside a Project** (on a Config repo, or loose chats): the User has another idea. Until it's settled, "Edit in a Session" for Blueprints and Customizations has no target. Recorded in the map's open items.
   - **The stack** beyond "SvelteKit": [Control plane stack](25-control-plane-stack.md).

## Comments

- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). Blueprints, Project creation and Sandbox controls are back in scope. The terminal and file browser can come from the Sprites API. Now also blocked by [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md).
- 2026-10-12, from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md): the Sandbox controls the PWA needs, all calling the Brain plugin's lifecycle RPC.
  - **Create or clone a Project:** the only way a Sandbox is created.
  - **Reset:** lists any busy Sessions on the Project and offers "interrupt them and Reset". While it runs, show the Project as resetting.
  - **Out of date:** show when a Sandbox was built from an older Blueprint, and offer a Reset. Nothing resets automatically.
  - **Remove Project:** pushes the WIP branches, or discards them by the User's explicit choice. A separate checkbox also deletes the Project's Sessions; otherwise they stay as history.
  - **Agent Reset approvals:** the agent's Reset tool uses permission `ask`, so the PWA must surface permission requests.
  - **No "destroy" or "park"** while the Project stays.
- 2026-10-12, from [Config repo for Customizations and Blueprints](13-config-repo.md): more controls, all through Brain plugin RPC unless noted.
  - **Config repos (Settings):** two optional fields, a skills repo and an OpenCode config repo, which the Brain clones. The agent never attaches or swaps them.
  - **Sync config:** pulls both Config repos. On a conflict, show it and leave the fix to a Session.
  - **Roll back config:** moves the Config repos back to the last commit at which every plugin loaded cleanly, and restarts OpenCode. It runs through the Sprites API exec on the Brain, not through OpenCode, so it works when OpenCode is broken.
  - **Project setup:** entered in Project creation (beside the Blueprint choice) and editable later. The Brain keeps it; it isn't committed.
  - **Blueprints and out-of-date Sandboxes** come from the Brain over RPC, never from GitHub.
  - Prior art from durable-runners 15 and 18: a read-only list of Customizations with load status and the last error (`plugin.list` shows `active` or `failed`).
- 2026-10-13, from [Credentials and rebuild](04-credentials-and-rebuild.md#answer): more controls, through Brain plugin RPC unless noted.
  - **Secrets:** list them by name, never showing values. Set, replace and remove go through Brain RPC, which updates the age-encrypted `fnox.toml` in the OpenCode Config repo and pushes.
  - **Sprites token status:** builds left and the expiry of the Brain's `sbx-` token, with "Replace Sprites token" (the value goes into fnox on the Brain). Also the expiry of the Worker's own `brain-` token.
  - **Move Brain and Rebuild Brain:** run by the Worker through the Sprites API (create `brain-<n+1>`, label, age key, bootstrap script, restore, move the `active` label). Rebuild is offered when the Brain is gone, and asks the User to paste the Brain's age key. The User destroys the old Brain afterwards. Show progress, because the restore takes time.
  - **Orphaned Sandboxes:** after a restore, list any `sbx-` Sandbox that no Project claims. Never destroy one automatically.
  - **MCP logins:** a remote MCP server's login opens its consent page, and the redirect returns to the Control plane's callback (see [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md)). Warn about remote MCP servers that lack `oauth.redirect_uri` or `oauth.callback_port`.
  - **Model-provider logins:** offer device flow and API keys only. Hide "Codex browser (legacy)", which calls back to `localhost`.
- 2026-10-13, from [Fly-only proof of concept](02-fly-only-poc.md): the User has ruled out the stock web app as the daily driver. It works on the phone but lacks every Control plane feature. The User specifically wants **Blueprint settings**, **Secret settings** and a **terminal emulator** in the PWA. The terminal should open in the Sandbox (Sprites TTY exec WebSocket), not in OpenCode's Pty on the Brain, which ticket 09 is checking. The question for this ticket is no longer which gaps to close first but whether the PWA embeds or reuses any of the stock app's Session views or rebuilds them on `@opencode/client`.
- 2026-10-16, from [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md#answer):
  - **Stack holds:** the gateway relays `/api/oc/*` to the Brain's Sprite URL with SSE unbuffered (2–6 ms added). OpenCode's 15 s heartbeat keeps the stream under Cloudflare's ~125 s idle cut, so nothing extra is needed for SSE.
  - **Close the stream when hidden.** An open connection keeps the Brain awake, and the Brain never pauses under one. On stream end, reconnect, retry 5xx with a short backoff (a server restart gave one 502), and re-fetch after `server.connected`.
  - **Allowlist:** deny-by-default stays (`spike/worker-proxy`, `worker/src/allowlist.ts`). Pty (including its WebSocket) and shell are now allowed, because they run on the Sandbox. That answers the Native capabilities question for the terminal: OpenCode's Pty, not the Sprites TTY exec. Plugin RPC is allowed only for named `<id>/<method>` pairs at `/srv/brain`.
  - **Wake UI:** a warm wake adds tens of ms, so no waking state is needed for it. A cold wake wasn't observed; estimate 4–5 s on the first request.
- 2026-10-16, grilling session 1, round 1 (the User's answers):
  - **Session views:** rebuilt in Svelte on `@opencode/client`. The stock app is Solid, and `@opencode/app` and `@opencode/session-ui` aren't published (only `@opencode/ui` and `@opencode/client` are, at 2.0.31), so reusing it isn't an option.
  - **Screens:** agreed as proposed: Sign in; Onboarding checklist (model provider, Config repos, the Brain's Sprites token, notifications); Projects (Sandbox chip: ready / resetting / out of date); New Project (repo picker from Brain RPC, Blueprint, Project setup); Project (Sessions with running / waiting / idle badges, Reset, Remove, edit Project setup, Preview link); Session (transcript, composer, interrupt, permissions and questions, model and agent pickers, Changes, Files, Revert to here, `@file`, terminal); Settings (Config repos with Sync, Roll back, conflicts and the Customization list; Secrets; Blueprints; model providers; MCP logins; Sprites token status; Brain Move, Rebuild and orphaned Sandboxes; notifications).
  - **Blueprint settings:** read-only (name, Projects using it, Secrets it needs, current version) with "Edit in a Session". No editor in the PWA.
  - **Sessions outside a Project** (on a Config repo, or loose chats): **deferred** by the User, who has another idea in mind. Recorded in the map's fog. "Edit in a Session" therefore has no settled target yet.
  - **Native capabilities:** terminal from OpenCode's Pty, files and diffs from `fs.*`, `vcs.*` and `session.diff`, all routed to the Sandbox. No Sprites TTY exec or `/fs/*`, and no Brain terminal.
  - **Stack:** SvelteKit for now. Everything else about the stack (the gateway's shape, the Worker's own routes versus Brain RPC, where presence and push subscriptions live) moves to [Control plane stack](25-control-plane-stack.md).
  - **Waking UI:** no waking screen; a "Waking Brain…" bar after about 1 s; Sandbox state from `brain.lifecycle` RPC; a delayed spinner on a Sandbox's first Pty or shell call.
  - **Sign-in:** leaning towards Cloudflare Access for now, as reusable and lighter than an auth library such as Better Auth. Details in round 2.
