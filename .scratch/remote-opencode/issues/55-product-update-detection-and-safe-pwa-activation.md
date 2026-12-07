# Product update detection and safe PWA activation

Type: task
Status: resolved
Blocked by: 28, 47
Slice: E
Spec: [§8, §10 E](../spec.md#8-security-stack-and-releases)

## Outcome

The User can distinguish the active product release from an available browser
build and safely refresh the PWA without losing unsent input or interrupting a
Brain turn. Product updates remain coordinated releases, not independent
OpenCode upgrades.

## Scope and ownership

- Consume ticket 28/47's product release identity and compatibility metadata;
  retain the existing upstream OpenCode-version check as a separate signal.
- Detect a new browser build and show a clear update-ready/deferred state.
  Detection must not keep the Brain awake or run hidden-page polling.
- Implement a coherent waiting-service-worker activation and page-refresh flow,
  including multiple tabs. Do not merely reload an old cached shell or mix new
  assets with an old page.
- Defer refresh with unsent composer input unless it can be restored under an
  agreed storage/privacy policy or the User explicitly chooses to discard it.
- Handle clients beyond the supported compatibility window: keep readable state
  where possible and require an update before incompatible mutations.
- Reconnect and reconcile after refresh using the existing Session transport;
  no browser reload stops or restarts a Brain turn.

Ticket 47 owns artifact delivery, staging, locks, admission/drain, server/plugin
activation and recovery. This ticket consumes that pipeline; it does not add a
second deployment endpoint, updater daemon or independent Sandbox/npm updater.
The precise release metadata and refresh policy are prerequisites, not choices
to bypass while ticket 28 remains open.

## Acceptance

- [ ] A product-only release at the same OpenCode pin is detectable; upstream
      version equality does not falsely report that the browser is current.
- [ ] Tests distinguish the intended active release from staged code and a
      healthy older plugin generation retained after a failed load.
- [ ] A waiting new shell activates coherently on the supported refresh path;
      multiple old tabs and a failed/mixed shell install do not force mixed builds.
- [ ] Browser tests prove unsent input is preserved, refresh is deferred, or
      explicit discard is required; there is no silent draft loss.
- [ ] A prior compatible PWA works during Brain-first delivery; an incompatible
      older PWA is told to update before issuing unsupported mutations.
- [ ] A hidden/closed PWA performs no update polling that wakes or holds the Brain.
- [ ] Refresh during a running turn reconnects to the same Session and reconciles
      authoritative state; no duplicate prompt, permission answer or interruption.
- [ ] Public-shell caches contain no API/auth responses or private Session data;
      any draft persistence has a separately recorded privacy/storage decision.
- [ ] Build, typecheck, browser/component tests and product verification pass;
      deployed release/refresh acceptance is recorded separately from local tests.

## References

- [Coordinated product update proposal](../../../docs/product-updates.md)
- [OpenCode updater research](../research/opencode-auto-update.md)
- [Brain release contract](28-brain-release-contract.md)
- [Release pipeline and emergency rollback](47-release-pipeline-and-emergency-rollback.md)
- [Current PWA boundaries](../../../pwa/README.md)

## Answer

Superseded on 2026-12-07 by [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md): the PWA was dropped in favour of the stock OpenCode clients. There is no product browser client to refresh; the stock OpenCode apps update themselves. Brain release coordination stays with [28](28-brain-release-contract.md) and [47](47-release-pipeline-and-emergency-rollback.md).
