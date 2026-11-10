# Initial spec delivery backlog

Source: [initial spec](spec.md), especially [delivery slices](spec.md#10-proposed-delivery-slices-and-acceptance).

Tickets 01–25 are the existing wayfinding/research record. Tickets 26–55 below are delivery work, not claims that the spikes shipped; tickets 26, 27, 30, 31, 32, 33, 34, 35, 36, 44, 50, 51, 52 and 53 are resolved and the rest remain open (29 is claimed; 37 is claimed, implemented locally and awaiting authorized live acceptance). Tickets 32, 35 and 36 were closed at the User's request with their remaining live checks explicitly unverified. Ticket 36's Project Secret storage passed two-Sandbox live acceptance; its temporary fixtures were destroyed, while live Connector/recovery/token-adoption checks remain unverified. Tickets 33–34 completed production gateway/auth/transport and Session PWA acceptance; their temporary Brain and Sandbox fixtures were destroyed with User authorization, leaving the Cloudflare gateway without a live Brain backend. Target-phone integration remains with 49. Numbers continue the existing tracker; `Blocked by` lists hard prerequisites. A resolved dependency unblocks work, but does not authorize destructive production actions or settle an open User decision.

## A. Foundation and routed Brain

| Ticket | Hard prerequisites |
|---|---|
| [26 — Scaffold the project, toolchain and CI](issues/26-product-toolchain.md) | None |
| [30 — Sprites and RPC foundations](issues/30-sprites-and-rpc-foundation.md) | 26 |
| [31 — Routed Brain runtime and Sandbox API](issues/31-routed-brain-runtime.md) | 30 |
| [50 — Effect architecture conformance](issues/50-effect-architecture-conformance.md) | None; ticket 31 resolves only after its Brain part lands |
| [51 — Worker Effect conformance](issues/51-worker-effect-conformance.md) | None; finishes ticket 50 and unblocks a green `verify` |
| [32 — Brain plugins, Tasks and crash cleanup](issues/32-brain-plugins-and-task-continuity.md) | 31 |
| [52 — Publish the fs agent as a pinned npm package](issues/52-publish-fs-agent-package.md) | 31 |
| [53 — Install and launch the pinned fs agent through `SandboxFsAgent`](issues/53-sandbox-fs-agent-install-and-launch.md) | 52 |
| [54 — Make the Sandbox provider swappable](issues/54-swappable-sandbox-provider.md) (low priority) | 31 |

## B. Signed-in Session vertical slice

| Ticket | Hard prerequisites |
|---|---|
| [33 — Access gateway and initial deployment](issues/33-access-gateway-and-deployment.md) | 30, 32 |
| [34 — Session PWA and live state](issues/34-session-pwa-and-live-state.md) | 33 |
| [35 — Files, diffs, revert and terminal](issues/35-session-files-diffs-and-terminal.md) | 34 |

Use provisioned Project fixtures to prove this slice before the Project creation UI exists. Fixtures are not a second product lifecycle.

## C. Work-preserving lifecycle and configuration

| Ticket | Hard prerequisites |
|---|---|
| [27 — Decide Blueprint/setup contract](issues/27-blueprint-contract.md) | None |
| [36 — Config repos, Secrets and rollback](issues/36-config-repos-and-secrets.md) | 33 |
| [37 — Project creation and Blueprint builds](issues/37-project-creation-and-blueprints.md) | 27, 32, 36, 53 |
| [38 — Safe Reset and removal](issues/38-safe-reset-and-removal.md) | 37 |
| [39 — Projects, onboarding and Settings UI](issues/39-projects-onboarding-and-settings-ui.md) | 35, 38 |
| [40 — Provider and MCP logins](issues/40-provider-and-mcp-logins.md) | 39 |

Ticket 27's [accepted contract](../../docs/blueprints.md) settles the KDL definition,
version/setup model, fnox ownership and warning-ready lifecycle. It does not ship
37–39 or prove Lua Connector access. Ticket 53 resolved on 2026-11-05 after its
ssh-based live smoke, so 37's hard prerequisites are all resolved; resolving 27
does not change 40's dependency.

## D. Private Previews and background holds

| Ticket | Hard prerequisites |
|---|---|
| [41 — Approved background job holds](issues/41-background-job-holds.md) | 38 |
| [42 — Preview registration and Tunnel transport](issues/42-preview-registration-and-transport.md) | 33, 37 |
| [43 — Preview lifetime holds, Reset and controls](issues/43-preview-holds-reset-and-controls.md) | 39, 41, 42 |

## E. Away-from-phone and operational readiness

| Ticket | Hard prerequisites |
|---|---|
| [28 — Decide Brain release/recovery contract](issues/28-brain-release-contract.md) | None |
| [29 — Decide optional backup/move contract](issues/29-brain-recovery-contract.md) | None |
| [44 — Specify durable push/Task protocol](issues/44-push-delivery-contract.md) | 32 |
| [45 — Push and notification navigation](issues/45-web-push-and-notification-navigation.md) | 39, 44 |
| [46 — Optional backup, Brain move/rebuild](issues/46-brain-backup-move-and-rebuild.md) | 29, 40, 43, 45 |
| [47 — Releases and emergency rollback](issues/47-release-pipeline-and-emergency-rollback.md) | 28, 39 |
| [55 — Product update detection and safe PWA activation](issues/55-product-update-detection-and-safe-pwa-activation.md) | 28, 47 |
| [48 — Egress and operating costs](issues/48-egress-and-operating-costs.md) | 40, 43, 45 |
| [49 — Integrated daily-driver acceptance](issues/49-daily-driver-acceptance.md) | 46, 47, 48, 55 |

## Start and parallelism

- **First implementation ticket:** 26. Decisions 27, 28 and 29 can be discussed independently in parallel; implementation waits for their recorded outcomes where listed.
- After 33, Session UI and Config repo work can proceed independently. After 37, lifecycle and Preview transport can proceed independently.
- Feature tickets own tests and deployed proof for their boundaries. Ticket 49 is integration acceptance, not a place to defer all testing.
- The index groups work by spec slice, not a requirement to serialize every ticket in a group. Ticket files own acceptance criteria and dependency state.
- The [product update proposal](../../docs/product-updates.md) feeds ticket 28's
  contract and ticket 47's pipeline; ticket 55 adds browser update detection and
  safe activation without duplicating deployment ownership.

## Deliberately not activated

Non-Project Sessions (including Config repo editing), iOS push proof, Sandbox checkpoints, per-worktree Sandboxes, automatic idle cleanup, offline product data, multi-User distribution and large-clone investigations remain parked/deferred. Turso Sync remains an unselected recovery candidate, not a new probe ticket. Read-only Blueprint/Customization “Edit in a Session” has no target until the User revisits that design.

No production resources or runtime code are created by this backlog. Product implementation must follow the repository's branch/workflow guidance and obtain any missing credential/provisioning authorization when execution reaches it.
