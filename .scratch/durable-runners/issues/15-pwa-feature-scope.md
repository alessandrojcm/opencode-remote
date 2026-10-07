# PWA feature scope and UI approach

Type: grilling
Status: resolved
Blocked by: 04
Map: [../map.md](../map.md)

## Question

What does the minimal Svelte PWA include (Project list, Session list and chat, permission prompts, Devbox status, Blueprint and Customization management, credential settings), and do we reuse any OpenCode UI packages? What stack (SvelteKit on Workers static assets?) and how does it talk to the Brain (SDK over fetch + event stream)?

## Comments

- Grilling round 1 (user): the stack choice and how the PWA reaches the Brain moved to [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md), because the stack depends on the contract's shape. This ticket keeps what the PWA shows and does. Web Push moved into the slice; no offline queue.
- Grilling round 2 (user): agreed to every Web Push recommendation.

## Answer

The minimal PWA is **phone-first** (works on desktop), built in Svelte 5. No OpenCode UI packages (they're Solid). **Tailwind v4 + shadcn-svelte** (bits-ui) primitives; transcript markdown through a sanitising renderer with lazy-loaded code highlighting. Stack and transport are decided in [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md).

**Screens in the slice**

1. **Sign in**: Sign in with GitHub; a "not on the allowlist" page for everyone else.
2. **Onboarding checklist**, shown until done: Link Namespace (CLI sign-in flow, pasted token as fallback), at least one model provider credential (API key or device flow), install the GitHub App on some repos, enable notifications (on iOS: add to Home Screen first).
3. **Projects**: list, plus *Add Project* (pick a repo from the GitHub App installation), which starts the provisioning agent's Project setup proposal. The proposal screen is designed in [Provisioning agent](28-provisioning-agent.md).
4. **Project → Sessions**: list with per-Session badges (running / waiting on you / idle), plus *New Session*.
5. **Session**: transcript (text, collapsed reasoning, tool calls with status, input and output), composer with interrupt, permission prompts (once / always / reject), model picker, Devbox status chip (provisioning / running / stopped / destroyed / checkpoint failed with *Retry* and *Destroy anyway*), link to the Session WIP branch on GitHub.
6. **Settings**: provider credentials, Secrets (values write-only), Devbox stop/destroy timers, Namespace link status and re-link, notifications on/off for this device.

**Customizations**: a read-only list of active global and Project Customizations, showing source and load status/errors. Creating and editing happen through chat with the agent; no editor.

**Deferred**: terminal, file tree, diffs and revert, Session archive and search, a separate "Needs you" list (push covers it), offline queue.

**PWA and Web Push**

- Manifest plus a service worker that caches only the app shell. Never cache authenticated API, Git or OAuth responses.
- Push triggers: a pending permission or question, an agent turn finishing while the Session waits on the User, a failed checkpoint, a Project setup proposal ready or a failed smoke check, an agent error that stops the turn. Routine Devbox stop/destroy doesn't push. One on/off switch per device; no per-event settings.
- One push subscription per Sign-in, stored in the Brain. Deleted on sign-out or expiry and on a push-service `404`/`410`. The Brain sends from the DO when it sees the event, using an operator VAPID key pair held as a Worker secret, through a Web Crypto library such as `@block65/webcrypto-web-push`.
- Payload: Project name, Session title, a short reason, and a deep link to the Session. No transcript or tool output. Stays under the ~4 KB encrypted limit.
- Opt-in only from a user tap (onboarding item or Settings toggle). iOS needs the app on the Home Screen (16.4+).
- Suppression happens in the **Brain, not the service worker**: no push while a Sign-in reports the Session is open and visible, with a short staleness timeout. Every push that's sent shows a notification, because Safari revokes permission for pushes that show nothing.
- Tapping a notification opens the Session (at the permission prompt if there is one). No inline Allow/Reject buttons in the slice.
- Amended by [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): file tree, diffs and revert are **no longer deferred**. The Session screen gains a **Changes** view (per-turn diff from Snapshot, plus vs-base diff from Vcs), a **Files** browser with editing (`fs.write` is in scope), a **Revert to here** action (stage, then confirm or cancel), and **`@file` autocomplete**. Without a running Devbox, these read from the last checkpoint, labelled "as of <sha>", with *Start Devbox*. The Devbox chip shows a copyable `devbox ssh` command; the terminal stays out.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): the checklist's **Link Namespace** step is now **paste a Namespace token**. The User runs `nsc token create` with the listed grants and an expiry, and pastes the result. There's no CLI sign-in flow in the slice (it's undocumented), so show the exact command. Settings shows the token's status and expiry, and lets the User replace it.
