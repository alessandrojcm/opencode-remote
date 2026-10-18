# Specify durable push delivery and Task handoff

Type: task
Status: open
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

- [ ] Record shared schemas/state transitions, failure/restart handling, Task release and retry bounds with race-focused tests or executable protocol examples.
- [ ] State the delivery guarantee and residual loss/duplication limits explicitly; a two-second timer is not the protocol.
- [ ] Update the spec's open push item with the implementation contract; seek User choice only for materially different product outcomes.
- [ ] Keep Brain-originated sends/VAPID and no Cloudflare product store; iOS remains parked.

## References

[Push probe](07-web-push-from-the-sprite.md), [Task reload findings](24-probe-brain-plugin-registration.md), [stack](25-control-plane-stack.md).
