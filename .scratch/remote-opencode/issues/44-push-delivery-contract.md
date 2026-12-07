# Specify durable push delivery and Task handoff

Type: task
Status: resolved
Blocked by: 32
Slice: E prerequisite
Spec: [§6, §9](../spec.md#6-sleep-live-updates-and-notifications)

## Outcome

A testable production protocol for notification delivery while the Brain may sleep, replacing the spike's fixed linger.

## Scope

- Define durable subscription ownership by Sign-in id, endpoint validation, removal/expiry and visible-Session presence semantics.
- Define completion/permission/question event processing, bounded send/retry/duplication behaviour and Task ownership through the chosen acceptance boundary.
- Specify service-worker restart-safe auth/deep links and Sign-in expiry behaviour without caching private data or embedding privileged tokens in URLs.
- Distinguish push-provider acceptance, browser receipt, successful notification API calls and visible OS delivery; do not promise exactly-once delivery.

## Acceptance

- [x] Record shared schemas/state transitions, failure/restart handling, Task release and retry bounds with race-focused tests or executable protocol examples.
- [x] State the delivery guarantee and residual loss/duplication limits explicitly; a two-second timer is not the protocol.
- [x] Update the spec's open push item with the implementation contract; seek User choice only for materially different product outcomes.
- [x] Keep Brain-originated sends/VAPID and no Cloudflare product store; iOS remains parked.

## References

[Push probe](07-web-push-from-the-sprite.md), [Task reload findings](24-probe-brain-plugin-registration.md), [stack](25-control-plane-stack.md).

## Answer

Resolved 2026-10-29. The contract is [docs/push-delivery.md](../../../docs/push-delivery.md), and two executable pieces back it:

- **Shared schemas** in `contracts/src/brain-push.ts`: the `brain.push` RPC (`status`, `subscribe`, `unsubscribe`, `presence`, each keyed by a UUIDv4 `signInId` that the Worker injects from `x-sign-in-id`), `isPushEndpoint` (HTTPS on FCM, Mozilla, WNS or Apple push hosts only), the subscription key shapes, and the encrypted `PushPayload` (`kind`, canonical `directory`, `sessionID`, Project name and an `at` ordering stamp; no URL, token or Session content).
- **State transitions** in `brain/src/push/protocol.ts`: a pure `step(state, input, now)` that returns ordered `persist`/`acquire`/`abort`/`settled`/`send`/`release` commands, plus `restore` for restarts and the versioned `PushStore` schema. `brain/test/push-protocol.test.ts` has 36 tests. They cover hold handoff at turn start, answers arriving during a retry or while a send is in flight (the in-flight request is aborted), a newer notice superseding an in-flight one (`at` ordering), restart during a send (counted attempt, possible duplicate, no sixth attempt), stale deliveries after a sleep, bounded retries and `Retry-After`, `410` removal (including after settlement), permanent refusal, suppression on every device, missed starts, ends and asks, replayed events, supersession, ownership and the cap. A seeded interleaving test also checks after every step that the push holds equal exactly the armed turns plus the unsettled deliveries. Breaking the release rule fails 8 of them.

**Guarantee:** bounded, best-effort, at-least-once attempts, never exactly-once. Up to five attempts are made within three minutes of the event, and push-service acceptance is the last stage recorded. The contract lists the residual loss cases (TTL expiry, OS suppression, exhausted retries, a Brain down past the deadline, a turn shorter than the plugin's event lag, asks answered while unsubscribed). It also lists the duplication cases (a crash, timeout or abort after acceptance), which collapse through the shared tag and `Topic`. **Task handoff** works by overlap: a `{ kind: "push", id: sessionID }` hold is taken when the turn starts and released when the Session's last delivery settles, so the push hold is already in place when `brain.task` releases the turn hold. Reconcile renews holds and releases strays. The service worker holds no credentials and makes no API calls; it rebuilds `/?directory=…&session=…` from the payload, and expired Sign-in goes through the existing `/auth/login?returnTo=` flow.

User decisions (2026-10-29): a visible Session suppresses its notifications on every device; notifications show only the kind and the Project name.

The spec's §6 and §9 now point at the contract. Brain-originated VAPID sends are kept, with no Cloudflare store, and iOS remains parked. No runtime, Worker route or service-worker code was added; ticket 45 implements them around these modules. `mise exec -- pnpm run verify` passed: 500 tests, 3 existing skips. A two-axis review (standards, spec) found two issues, both fixed: a restart could allow a sixth attempt, and a settled in-flight send was not aborted or ordered. The `sessionID`/`directory` data-clump note was left as a judgement call.

## Comments

- 2026-12-07: Under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md) the stock OpenCode push replaces this delivery once confirmed ([59](59-opencode-push-replaces-web-push.md)); the contract stays until then.
