# OpenCode remote agent — initial specification

Status: draft for review; re-steered 2026-12-07 by [ADR 0005](../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)
Date: 2026-10-17
Sources: [wayfinder map](map.md), [domain glossary](../../CONTEXT.md), [ADR 0004](../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), [ADR 0005](../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)

> **2026-12-07:** the PWA is dropped. The User works through the stock OpenCode apps, reaching the Brain through Cloudflare One, Access and a relay Worker. Sections 2, 3, 6 and 8 are updated; elsewhere, read "Control plane screen/RPC" as "agent tool" pending [57](issues/57-brain-operations-as-agent-tools.md) and [58](issues/58-secrets-without-the-model.md).

## 1. Purpose and scope

A daily-driver cloud agent for one User, reached through the stock OpenCode apps (phone first). The User can work on GitHub Projects, leave while the agent runs, return to its results or approval requests, and open private application Previews. Sessions and global Customizations belong to a long-lived Brain; each Project's code and toolchain belong to its disposable Sandbox.

This document consolidates the map's accepted decisions into product requirements. It does not claim that the spikes are production implementations. Later ticket answers and ADR 0004 supersede older references to stock `opencode serve`, SSHFS mounts, Worker-originated push and mandatory backups. The glossary defines the domain terms used here.

**Required** below means required for the described product, not already implemented. Section 9 records unresolved decisions and verification gaps. Section 10 proposes an implementation order; it is not a new scope agreement or an implementation ticket list.

### In scope

- One User, one Brain, one Sandbox per Project, and multiple Sessions and Working copies per Project.
- GitHub Project creation, agent work, files, diffs, per-step revert and a Sandbox terminal.
- Explicit, work-preserving Reset and Project removal.
- User-owned Config repos, Secrets, Blueprints and Project setups.
- Private Previews, approved background keep-awake holds, and notifications through OpenCode's own push.
- Brain move/rebuild controls, conditional on an available state-copy or backup mechanism.

### Not in this initial scope

- Multiple Users, shared hosting, or a deploy-your-own distribution.
- A Sandbox per Session or per worktree, automatic idle destruction, or automatic Reset.
- Sessions outside a Project, including loose chats and Config repo Sessions; their design is deferred.
- Offline Project/Session data, an event-log cursor, and alternative live transports.
- Public Preview sharing as a product feature; deliberate public sharing stays with OpenTunnel.
- Brain checkpoint rollback, Sandbox checkpoint workflows, or a different hosting architecture.
- iOS push verification, parked by the User. Phone-first layout does not imply verified iOS delivery.

## 2. Architecture and ownership

```text
OpenCode app ── Cloudflare One ── Access ── relay Worker ── private Sprite URL ── Brain
                     │                                    │
                     │                             routed host seams
                     │                                    │
Preview URL ── Access / wake / readiness ── Tunnel ── Project Sandbox
```

| Component | Owns | Must not become |
|---|---|---|
| Brain | OpenCode Sessions and credentials, Project records and setups, Sandbox mappings, Preview definitions, presence and push subscriptions | A checkout of Project code or an executor of Project commands |
| Sandbox | One Project's Working copies, toolchain, processes and per-step snapshot stores | A Session database or holder of model-provider, GitHub or Sprites tokens |
| Config repos | Global Customizations, Blueprints and separately managed Brain credential configuration | Project Secret storage or product Brain plugin delivery |
| Control plane | Cloudflare One device enrollment and Access (Sign-in), the relay Worker, Preview routing, MCP callback relay, out-of-band Brain recovery | A second source of truth for product records, or a UI |
| Optional Brain backup | An off-Brain copy through a selected adapter | An assumed always-on recovery guarantee |

Cloudflare may hold deployment configuration, Worker secrets and disposable routing caches, but no product data of record. Preview Tunnel/DNS/Access resources are managed by the Control plane; their product definitions remain on the Brain.

### Brain runtime

1. Embed unforked OpenCode V2 in our Node server, pinned to an exact version. Use `@opencode/server` routes on Node HTTP; initialise the plugin runtime, password handling and restart continuity ourselves.
2. Route process spawning, filesystem/tool operations, git, snapshots, worktrees, watchers and Pty by Project path to its Sandbox. Include git path flags and OpenCode data-directory paths, not just a process's current directory.
3. Keep the same Working copy paths on both sides of the routing boundary. Do not mount or copy Working copies onto the Brain. Mirror only Project plugin-loading directories (`.opencode/` and configured plugin directories) as required by the loader.
4. Project plugin code runs on the Brain. Project I/O uses `@remote-opencode/sandbox`; warn about direct host I/O. Unmodified third-party plugins doing Project I/O are not guaranteed to work. The package's local implementation must also work under stock OpenCode.
5. Register Brain plugins from the product at boot. Boot `/srv/brain` before serving Control plane RPC. Project-scoped methods take a Project argument; they do not use a Project Location for control operations.
6. Guard `brain.task`, `brain.lifecycle`, `brain.oauth`, `brain.secrets`, and backup coordination when present against config removal. Keep the separate `brain.reset-tool` disableable. No Brain-wide config setting is currently enforced.
7. Ship Brain plugins separately for version-checked hot reload. A failed import or setup retains the previous working version. Register `brain.task` first, reconstruct busy state after reload, and do not release an active turn's Task on plugin unload.
8. Before resuming turns after a crash, stop commands left running by an earlier boot. The Service wrapper must clean up orphaned ssh processes so the Service can restart. This prevents known overlap; it does not promise exactly-once execution of tool side effects.

Sources: [22](issues/22-path-routed-host-seams.md), [23](issues/23-explicit-sandbox-api-for-plugins.md), [16](issues/16-brain-plugin-placement.md), [24](issues/24-probe-brain-plugin-registration.md).

## 3. User experience

There is no product UI ([ADR 0005](../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)). The stock OpenCode apps provide Sessions, the transcript, composer, permissions/questions, model/agent pickers, files, diffs, revert and the terminal over the routed Brain.

- A device is a Sign-in once it is enrolled in the User's Cloudflare One organization and paired with the Brain (a single-use pairing link from a local command).
- Everything the PWA screens were to offer (onboarding, Projects, New Project, Project controls, Settings, Previews, logins, Brain recovery) becomes something the User asks the agent to do, through Brain plugin tools with the authority rules in §4 preserved. The per-operation design is [57](issues/57-brain-operations-as-agent-tools.md); Secret values never pass through the model ([58](issues/58-secrets-without-the-model.md)).
- Closing the app never interrupts an agent turn.

Superseded source: [06](issues/06-pwa-sign-in-and-api-contract.md).

## 4. Projects and Sandbox lifecycle

### Create and work

1. Only creating or cloning a Project creates its initial Sandbox. `brain.lifecycle` owns creation, base setup, Blueprint execution, checkout and Project setup. The Control plane calls it through RPC.
2. Apply product base setup for Connector access, routed execution, fnox and shell activation before the Blueprint. Run the Blueprint without Project Secrets, then checkout/restore, then Project setup. [Ticket 27's contract](../../docs/blueprints.md) specifies KDL 2 manifests, computed versions, public inputs and one captured definition/setup snapshot per operation.
3. All of a Project's Sessions share one Sandbox. OpenCode worktrees provide separate Working copies when isolation is needed; they do not provide separate toolchains or ports.
4. Keep an idle Sandbox until its Project is removed. A Blueprint change marks it out of date and offers Reset; it never triggers one.
5. Separate Sandbox availability from setup success. Blueprint/Project script failures leave a reachable Sandbox with its Working copies available, show setup warnings and let the agent repair it. Infrastructure/checkout failures remain fatal and must account for partial resources. Save setup edits without executing them; compare desired versus captured Blueprint/setup revisions and retain distinct attempted/successful script results.

### Reset

1. The User may request Reset. The agent may request it only through an approval-required tool (`ask`), and must refuse while another Session on the Project is busy. The User may explicitly interrupt busy Sessions and proceed.
2. Warn about active background holds/jobs and require an explicit interruption choice. During Reset, reject new Project prompts and fail shell calls promptly with a resetting error.
3. Commit and push each Working copy's unpushed work to its own WIP branch before any destructive step. A failed push must block destruction; only the User may explicitly discard work.
4. Build a replacement Sprite under a new name. Reapply base setup, Blueprint and Project setup, restoring the Working copies at the same paths from their WIP branches.
5. Switch routing only after the replacement is reachable and all Working copies are restored. WIP push, infrastructure or restore failures leave the old Sandbox and its jobs usable; Blueprint/Project script failures alone permit an available replacement with visible setup warnings (User decision, ticket 27, 2026-11-05). Destroy the old Sandbox only after a successful switch.
6. Preserve Project identity, Session history, Preview definitions and stable Preview URLs. Preview processes and arbitrary jobs are not carried over. Per-step snapshot stores live on the old Sandbox: **Reset loses revert history for older turns**.
7. WIP branches do not preserve ignored files, local databases, caches or arbitrary process state. Reset is not a full Sandbox backup.

### Remove

- Only the User removes a Project. Push its WIP branches first, or obtain an explicit discard choice, then destroy its Sandbox. There is no separate destroy/park control while retaining an active Project.
- Keep Sessions as readable history and refuse further prompts unless the User separately chooses to delete them. Do not promise automatic reattachment if the same repository is later added again.
- The agent has no destroy tool. This is a product authority rule, not a restriction enforced by the Sprites token.

Sources: [11](issues/11-sandbox-scope-and-lifecycle.md), [ADR 0004](../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md).

## 5. Customizations, Secrets and recovery

### Config repos and Blueprints

- The User may attach a skills Config repo at `~/.agents` and an OpenCode Config repo at `~/.config/opencode`. Both are optional live checkouts; the agent may edit them but never attach or swap them.
- Changes load live and the agent commits/pushes them directly to `main`. Commands in these folders run on the Brain. This is trusted Brain-side execution, not Sandbox isolation.
- Pull at Brain startup and on “Sync config”, rebasing unpushed commits. After rollback, keep restored Config repos locally pinned across restarts until an explicit successful User Sync or attach clears the pin; startup must not immediately pull the broken remote revision back. Never discard local changes; stop and report conflicts. Do not poll on a timer.
- “Roll back config” bypasses OpenCode through Sprites exec: save uncommitted edits to a branch, restore verified config revisions, and restart. It must work when OpenCode itself is broken. The User explicitly verifies the exact clean revisions after a fresh Brain restart before they become rollback targets (User decision, 2026-10-27). A healthy plugin list after hot reload is not automatic verification: OpenCode can retain an older generation after a failed reload. Without verified revisions, rollback must refuse rather than guess.
  - **Dropped (User decision, 2026-12-10).** “Roll back config”, its verified-revision checkpoints and the post-rollback pins in the previous bullet were removed. Recovery from a bad config push is now: revert it in the Config repo (for the dogfood Brain, agents-config), then resync (`dogfood:agents-sync` or the next deploy, which syncs the Brain through Sprites exec without OpenCode). The two bullets above are kept as the record of the earlier decision.
- Read Blueprints from `blueprints/` in the Brain's OpenCode Config repo. Keep Project setups in Project records on the Brain, not in Git. Report Blueprint usage/version and out-of-date Sandboxes over RPC.
- Follow [the Blueprint contract](../../docs/blueprints.md): one KDL 2 manifest per Blueprint with an embedded script, declared public string inputs and Secret requirement names. Compute versions from the validated build definition, not display metadata or source formatting. Validate before creation; no mandatory temporary build or revived Smoke check. Secret requirements are names/status metadata, not an injection allowlist for fnox activation.
- Product Brain plugins are outside Config repos and change only through a product release. The product repository is an ordinary Project.

### Credentials and Secrets

- No Sprite holds a GitHub token. The User confirmed the native Sprites GitHub OAuth Connector direction on 2026-11-05, rather than the historical PAT/Custom API workaround. The live ticket 36 probe verified native REST access but its documented gateway returned GitHub REST 404 for smart-HTTP Git; Config repo clone/push/sync through that path remains blocked. Resolve native Git transport before promising Git-backed configuration or lifecycle acceptance; no PAT or new Custom API Connector is authorized as an implicit fallback. See [the probe](research/live-36-20261105.md).
- Keep model-provider credentials in OpenCode's auth store on the Brain. Offer API keys and device flow, not localhost browser callbacks.
- Projects own their fnox configuration and provider choices; a Secret belongs to a Project, not a shared Blueprint or global OpenCode Config repo. Development-only values may be plaintext; encryption and key provisioning are optional Project choices, not a new product-owned key lifecycle (User correction, ticket 27, 2026-11-05). Live-service credentials live in Doppler, loaded through a fnox Lua provider calling a Sprites Connector. Keep the provider token in the Connector and grant only explicit Project Sandbox admission. Existing ticket 36 age-specific Secret APIs/files remain unchanged and are not a generic plaintext/Doppler manager; do not automatically delete, re-encrypt or migrate them or legacy global ciphertext. Secret lists/status remain names-only and explicitly Project-scoped.
- Keep the Brain's Sprites token as a separate system credential; it is not a Project Secret and must never be copied into a Project repository. Its encrypted system configuration and private runtime credential file remain separate from the Project Secret API. Connector-managed credentials and OpenCode provider logins keep their existing boundaries.
- Base setup installs fnox, the Lua Connector provider and interactive shell activation. Development is the default profile; live-service credentials require an explicit profile selection. Activation loads the selected Project/profile's environment-enabled entries at prompt boundaries; profiles are not authorization. Noninteractive scripts can invoke fnox explicitly when needed, without an automatic Brain-side value handoff or generic ambient agent/Preview injection. Keep Secret-free repair commands usable on provider failure, and values out of argv, lifecycle/tool outputs and retained product diagnostics. Code receiving a value can read or disclose it; neither fnox nor a Connector hides application Secrets from that code. Lua/Connector operation and actual shell startup still need acceptance; see [the research](research/fnox-sprites-connectors.md).
- Relay remote MCP OAuth through the Control plane's public callback, validate pending `state`, then pass it through Brain RPC to OpenCode's loopback listener. Hold the Brain awake while login is pending. Flag missing redirect/callback-port configuration; use manual client registration if the provider rejects dynamic registration with the HTTPS callback.

### Brain move, rebuild and backup

- Backup is an **optional Brain plugin with selectable adapters**, not mandatory Litestream. A daily age-encrypted copy is a demonstrated option; Litestream has an unexplained pause-related data gap and is not a proven lossless default.
- Recover Sessions, credentials, Project records/setups and mappings from the selected copy mechanism. Re-clone Customizations from Config repos and Project fnox configuration from its owning repository. If a Project chooses encryption, recover its identity separately; preserve/reestablish explicitly authorized live-service Connector access without copying provider tokens to Sandboxes. Do not use a Brain checkpoint restore, which rolls back the live Session database.
- The Control plane orchestrates Brain move/rebuild through Sprites even when OpenCode is unavailable. Move copies the age key from the old Brain; rebuild asks the User for it. Never persist that key on Cloudflare.
- Restore Project-to-Sandbox associations using live Sandbox identity/generation; list orphans and never destroy them automatically. Keep the old Brain until the User verifies the replacement and destroys it.
- With no backup adapter enabled, move/rebuild needs another explicit state-copy source. Do not offer a recovery guarantee from a missing or stale backup. Exact consistency, cutover and adapter contracts remain open.

Sources: [13](issues/13-config-repo.md), [04](issues/04-credentials-and-rebuild.md), [18](issues/18-probe-litestream-to-tigris.md).

## 6. Sleep, live updates and notifications

- A running turn holds a Sprite Task on the Brain. Lifecycle work and pending MCP logins also hold it awake. The phone is not responsible for keeping work running.
- The stock OpenCode app owns its event stream and reconnection. An open stream through the relay keeps the Brain awake while the app is open; closing the app lets it sleep.
- Notifications for turn completion and waiting permissions/questions come from OpenCode's own push, which the app registers with the Brain on connect. Ticket [59](issues/59-opencode-push-replaces-web-push.md) confirms delivery and then removes the product's Web Push (`brain.push`, the [push delivery contract](../../docs/push-delivery.md)). If OpenCode's push needs the Brain awake to deliver, a Task hold covers it; never a release linger.

Sources: [05](issues/05-worker-to-sprite-proxy.md), [07](issues/07-web-push-from-the-sprite.md), [25](issues/25-control-plane-stack.md).

## 7. Previews and background jobs

1. A Preview names one application server in one Working copy. Persist its command, directory, port and enabled/stopped definition with the Project record. Return its stable private external URL **before startup**, so the agent can configure redirects, callbacks, allowed hosts and HMR.
2. The agent gets a Project-scoped register/start tool. The User can start, stop and remove Previews in the Control plane. An enabled Preview starts on request; explicit Stop disables that until an explicit Start. Show startup/readiness errors without endless retries. Do not automatically restart arbitrary shell commands.
3. Use Control plane-managed named Cloudflare Tunnels, ingress, DNS and Access. Run `cloudflared` on the Sandbox with only its connector token, not Cloudflare management credentials. Do not add a custom Sandbox reverse proxy.
4. The Worker resolves the current Sandbox, wakes it with a restricted credential, waits for readiness and forwards HTTP/WebSocket traffic through a separate protected origin hostname. That origin must not bypass User authorization.
5. Explicitly hold the Sandbox awake while Preview HTTP streams/WebSockets are active. Release thirty seconds after the last connection closes, with lost-client/relay recovery. Tunnel sockets alone do not keep Sprites awake. An idle page without an open connection may sleep and wake on its next request.
6. Background dev servers/watchers otherwise have no hold. An explicit background hold defaults to one hour, accepts a duration/cancellation, and releases when the job finishes. Expiry releases the hold, not kills the job; later sleep may interrupt it. Every agent hold or extension needs approval showing purpose and duration; direct User actions need no second approval.
7. Show holds and expiry in the Control plane. Preserve Preview definitions and stable URLs across Reset, not processes; switch the connector/origin without mixing old/new Working copies. Enabled Previews restart on the next request.

Source: [12](issues/12-previews-and-background-jobs.md). Warm wake and browser HMR passed a throwaway probe; production connection-lifetime holds, cold startup, human Sign-in and cross-Preview browser API/CORS behaviour did not.

## 8. Security, stack and releases

### Trust boundaries

- Sign-in is Cloudflare's: the device runs the Cloudflare One client enrolled through GitHub, and the Access application on the relay hostname requires the User's identity plus the Gateway posture check, accepting the client's session without a browser login. Unenrolled requests never reach the Worker ([ADR 0005](../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)).
- The relay re-verifies the Access JWT (signature, team keys, audience), requires the OpenCode credential (Brain password or pairing session token) except for pairing redemption, PTY tickets and preflights, and forwards the full OpenCode API. There is no route allowlist: a paired device can open Sessions on the Brain itself. This is an accepted risk for a single User.
- Keep the Sprites bearer out of the client. Sprite URL auth consumes `Authorization`; the relay moves the OpenCode credential to the `auth_token` query parameter and never logs URLs.
- Brain credentials are restricted to `sbx-`; Worker Brain-management credentials to `brain-`. Preview wake needs a separate restricted Sandbox credential in the Worker. Sandboxes hold no Sprites token; no runtime component uses an org token.
- Token creation caps count lifetime creations, including Resets, not simultaneous Sprites. Local usage accounting and remaining-build estimates are deferred until an authoritative usage source is available: external usage and ambiguous creates would cause drift (User decision, 2026-10-18). Replacement remains manual; only the dashboard can mint replacements.
- Brain-side plugins and Config repo commands are trusted. Same-uid code can read Brain credentials, Secrets and VAPID keys; age and file permissions do not provide runtime isolation. No additional Brain privilege separation was agreed.
- Configure Sprite egress policy from outside the Sprite. Admit required Connector, provider, Tunnel, backup and push destinations; detailed allowlists remain to be specified. Do not claim egress policy prevents trusted Brain code from reading credentials.

### Agreed implementation stack

- pnpm workspaces: `worker/`, `brain/`, `contracts/`, `fs-agent/`, `sprites/`, `sandbox/`. Node runs the Brain and development tooling; mise pins Node and pnpm. Vite+ supplies build/task/test/lint/format tooling. This supersedes ticket 25's original Bun choice (User decision, 2026-10-18).
- Effect services in the Brain and Worker.
- Use Effect HTTP routing for the Worker except plain `fetch` WebSocket upgrades. Share RPC definitions through Effect Schema contracts.
- Pin the OpenCode client to the Brain's exact OpenCode version and pin Effect with it. CI checks alignment.
- Wrap `@fly/sprites` in an Effect service. In workerd, replace its package-metadata read through a bundler alias and use our own exec WebSocket upgrade path. Use documented Sprites interfaces only.
- Alchemy v2, exactly pinned, owns the whole production deployment: the Cloudflare resources and, since the User's decision of 2026-12-12, the Brain Sprite, its grant and template, its Sprites tokens, its password, host setup and runtime release ([ticket 73](issues/73-alchemy-owned-deployment.md)). Project Sandboxes stay with the Brain's lifecycle, and runtime Preview/Tunnel changes use the Control plane runtime service, not an Alchemy reconciliation loop.
- GitHub Actions runs that stack on every push to `main`; keep RPC changes additive for one release. Server changes restart the Brain. Turn drain, plugin-only hot reload as a release path, migration rollback and compatibility metadata were dropped with tickets 28 and 47 on 2026-12-12.
- Production plus local development only. Local auth uses JWTs signed by a test key; never disable verification. Vitest and Cloudflare's Vitest plugin are the test tools.

Sources: [04](issues/04-credentials-and-rebuild.md), [05](issues/05-worker-to-sprite-proxy.md), [06](issues/06-pwa-sign-in-and-api-contract.md), [25](issues/25-control-plane-stack.md).

## 9. Open decisions and evidence limits

These are not permission to choose a new architecture silently. Resolve each before implementing the affected contract or making a reliability claim.

| Item | What is missing | Affects |
|---|---|---|
| Blueprint/fnox implementation evidence | Contract settled in [ticket 27](issues/27-blueprint-contract.md) and [docs/blueprints.md](../../docs/blueprints.md); KDL/schema/version implementation, Lua Connector acceptance, login-shell activation and warning-ready lifecycle behavior remain unverified | Project creation, Reset, out-of-date detection (37–39) |
| Native GitHub Connector Git transport | User requires the native Connector. Ticket 36's current live probe passed REST but failed smart-HTTP Git through its documented gateway; no alternate authentication/transport has been approved | Git-backed Config repo acceptance, Project checkout and WIP pushes |
| Brain releases | One Alchemy stack deploys from CI ([ticket 73](issues/73-alchemy-owned-deployment.md)); its open questions are unattended Worker/Access changes, CI access to Alchemy state and secrets in that state | Safe production updates (73) |
| Non-Project Sessions | Config repo editing and loose-chat design | “Edit in a Session” and in-app config conflict resolution |
| Backup/recovery contract | Adapter/copy selection, coverage, consistency/cutover, recovery-point expectations; unexplained Litestream gap | Move/rebuild guarantees |
| Push production protocol | Contract specified ([ticket 44](issues/44-push-delivery-contract.md), [push delivery contract](../../docs/push-delivery.md)). Still unverified: the implementation, a real tap/wake through a sleeping Brain and an expired Sign-in, provider-specific responses, and visible OS delivery | Reliable away-from-phone workflow; iOS remains parked |
| Preview production lifecycle | Connection holds/grace/lost clients, cold service startup, Stop/failure states and Reset routing | Reliable Preview lifecycle |
| Phone authorization | Production relay and Cloudflare One enrollment ([56](issues/56-production-relay-and-pairing.md)); Preview access through Cloudflare One, cross-Preview API/CORS | Actual phone/private-app use |
| Toolchain compatibility | Vitest 5 Worker integration, Cloudflare Vite plugin, SDK on Node/workerd, real Alchemy Access resources | First build/deployment |
| Egress and cost | Concrete policies, measured awake-idle/turn use, storage/model budgets and bill | Operating envelope; no latency/spend SLA yet |

Cold wake latency has not been characterised. Existing timings are probe evidence, not performance acceptance thresholds. Sandbox checkpoints, per-worktree Sandboxes, offline data and multi-User distribution remain deferred, not blockers for the agreed core.

## 10. Proposed delivery slices and acceptance

Implementation tickets: [delivery backlog](delivery.md) (26–60). Open decisions have separate prerequisite tickets; parked work remains deferred.

Each slice must pass build, typecheck and relevant tests. Run deployed integration checks where a local fake cannot prove the boundary. Reuse spike findings, not their proof status.

### A. Foundation and routed Brain

- Establish the pinned monorepo/toolchain and local JWT-verified gateway.
- Prove a Brain plus two Project Sandboxes route files, shell, git, watchers, worktrees, snapshots and Pty without cross-Project or Brain writes.
- Prove shell-made edits are immediately visible to diffs/snapshots and per-step revert. Project plugins work through the Sandbox API; unsupported direct I/O warns.
- Prove `/srv/brain` RPC before any Project, guarded plugins under wildcard removal, hot-reload fallback, active-turn Task continuity and crash recovery without orphaned command overlap.

### B. Signed-in Session vertical slice

- Deploy the relay, the posture-checked Access application and device enrollment on the chosen domain. Prove unenrolled requests never reach the Worker and invalid/expired credentials are rejected ([56](issues/56-production-relay-and-pairing.md)).
- From the target phone, pair the OpenCode app, open a Project Session, send/interrupt a prompt, answer a permission/question, inspect files/diffs, revert and use its Sandbox terminal.
- Close the app during a turn: it continues, and the Brain sleeps once idle. Reopen: the app reconnects and wakes the Brain.

### C. Work-preserving lifecycle and configuration

- Implement the settled Blueprint contract, then create a Project through RPC from repository selection to available Sandbox with distinct setup success/warnings and observable fatal infrastructure failures. Verify fnox activation and explicitly scoped Lua Connector access without provider tokens on the Sandbox.
- Reset multiple Working copies: verify WIP pushes, same paths/Project identity, retained Sessions and loss of old revert history. Inject push/infrastructure/restore failures and prove the old Sandbox is not destroyed; script-only failures must instead yield an available replacement with visible warnings.
- Verify busy-Session admission rules, User interruption/discard authority, history-preserving removal and out-of-date indicators.
- Attach/sync Config repos, report conflicts/load errors, change Secrets without exposing values, and recover broken config through exec while OpenCode is unavailable.

### D. Private Previews and background holds

- Register a Preview, obtain its URL before starting, open it through human Access Sign-in, and prove readiness, redirects, WebSockets and browser HMR.
- Verify active-connection holds, thirty-second release grace, lost-client cleanup, sleep/wake, cold startup and explicit Stop/failure behaviour.
- Reset with Previews/jobs present: require interruption consent, preserve definitions/URLs, and prove clean origin cutover, preservation on fatal replacement failure, and script-warning visibility without pretending Preview readiness.
- Verify approved background hold creation/extension, job completion, cancellation and expiry semantics.

### E. Away-from-phone and operational readiness

- Confirm OpenCode's own push delivers completion and permission/question notifications from a sleeping Brain and that tapping opens the Session; then remove the product Web Push ([59](issues/59-opencode-push-replaces-web-push.md)).
- Resolve Brain release/recovery mechanics and selected backup/copy contract. Exercise upgrade, failed-release recovery, Brain move/rebuild, credential restoration and orphan reporting without automatic deletion.
- Re-check routed internals at the chosen OpenCode pin, verify client compatibility, apply the concrete egress policy and measure real usage/cost before calling the product a daily driver.
