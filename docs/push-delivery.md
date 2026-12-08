# Push delivery contract

Status: contract for [ticket 45](../.scratch/remote-opencode/issues/45-web-push-and-notification-navigation.md), from [ticket 44](../.scratch/remote-opencode/issues/44-push-delivery-contract.md) (2026-10-29).

> **2026-12-07:** [ADR 0005](adr/0005-stock-opencode-clients-through-cloudflare-one.md) dropped the PWA; OpenCode's own push is expected to replace this delivery. [Ticket 59](../.scratch/remote-opencode/issues/59-opencode-push-replaces-web-push.md) confirms that and then removes this contract and `brain.push`. Until then the code below still exists.

Replaces the [ticket 07](../.scratch/remote-opencode/issues/07-web-push-from-the-sprite.md) spike's two-second linger.

The Brain sends Web Push itself, with the VAPID key from fnox. Subscriptions are stored on the Brain;
no Worker sender, KV store or other Cloudflare product holds them. iOS is parked.

Two pieces of code are executable parts of this contract:

- `contracts/src/brain-push.ts`: the `brain.push` RPC, the endpoint allowlist, the subscription and
  Sign-in id schemas, and the encrypted `PushPayload`. Tests: `contracts/test/brain-push.test.ts`.
- `brain/src/push/protocol.ts`: the delivery state machine (`step`, `restore`, `PushStore`,
  `PushLimits`). It is pure: the `brain.push` runtime passes in events, RPC calls, ticks and send
  results with the time, then carries out the commands it gets back, in order. Tests:
  `brain/test/push-protocol.test.ts`, including a seeded interleaving test that checks hold
  ownership after every step.

Ticket 45 builds the runtime around them: the plugin, the store file, the sender, the Worker routes
and the service worker. A change to a rule below must change the code and its tests too.

## Guarantee

**Bounded, best-effort, at-least-once *attempts*, with no promise of exactly-once delivery.** For every
notice the Brain records while it has a subscription, it attempts each subscription until the push
service accepts the message, refuses it, or three minutes pass. The Sprite stays awake for that
period. Nothing beyond the push service's acceptance is tracked.

| Stage | What it means | Recorded? |
| --- | --- | --- |
| Push service acceptance (HTTP 2xx) | The provider queued the message, for up to its `TTL` | Yes: the end of delivery and the hold |
| Browser receipt (`push` event) | The service worker ran | No: receipt beacons would need service-worker credentials |
| `showNotification()` resolved | The browser API call succeeded | No |
| Visible OS notification | The User could see it | Never inferred; OS settings, Focus modes and permissions can hide it silently |

Known ways a notice can be **lost**:

- The push service accepted it but the device stayed offline past `TTL` (1 hour for completions,
  4 hours for asks), or the OS or browser suppressed it.
- Every attempt failed within the three-minute deadline (5 attempts at most).
- The Brain was down or asleep past the deadline. On restart a stale delivery is abandoned, not sent.
- The turn was so short that `brain.task` released its turn hold before `brain.push` processed the
  start event, and the Sprite paused in that gap. A pause freezes the process, so the notice is then
  sent on the next wake if that is within the deadline. See [Task handoff](#task-handoff).
- A permission or question was asked and answered while `brain.push` was not subscribed (asks are
  ephemeral events, and reconcile only sees asks that are still pending).

Known ways a notice can be **duplicated**:

- The Brain crashed or restarted after the push service accepted a message but before the result
  was persisted. The attempt counts as made and is retried.
- A timeout or network error after the provider actually accepted it.
- A request already accepted by the provider when an answer, a newer notice or an unsubscribe aborts it.

Duplicates share the notification `tag` `session:<sessionID>` and the push `Topic` header, so the
newer one replaces the older in the tray (and, where the provider supports `Topic`, in the provider's
queue) instead of stacking. The device may still alert twice. Each payload carries `at`, the
time the Brain recorded the notice. That way a late arrival (a retry, or an aborted request that the
provider had already accepted) never replaces a newer notification for the Session. See
[service worker](#service-worker-deep-links-and-sign-in-expiry).

## Subscriptions

Ownership is per **Sign-in id**: the random UUIDv4 the PWA keeps in `localStorage` and sends as
`x-sign-in-id`. The Worker takes it from that header after verifying the Access JWT and adds it to
the RPC input as `signInId`. The PWA never puts it in a body, and the Worker rejects an input that
contains `signInId` (excess key) or a missing or malformed header. One User owns every Sign-in, so
the Sign-in id separates devices; it is not an authentication secret.

- **One subscription per Sign-in.** `subscribe` with a new endpoint replaces the Sign-in's old one and
  supersedes the old endpoint's unsettled deliveries. The same endpoint again refreshes its keys,
  `expirationTime` and `refreshedAt`.
- **No transfer.** An endpoint owned by another Sign-in returns `owned-elsewhere`. The PWA then calls
  `PushSubscription.unsubscribe()`, subscribes again for a fresh endpoint, and retries. The old
  endpoint dies at the provider and is removed on its first `404`/`410`.
- **Removal.** `unsubscribe` only removes the caller's own `(signInId, endpoint)`. Any other endpoint
  reads as `not-found`, so one Sign-in cannot probe another's. Removal cancels that endpoint's
  deliveries.
- **Expiry.** A subscription is dropped when the provider answers `404`/`410`, when its
  `expirationTime` passes, or when no signed-in launch has refreshed it for 60 days. The PWA calls
  `subscribe` with `pushManager.getSubscription()` on every signed-in launch.
- **Cap.** 20 Sign-ins with subscriptions (`full`). This bounds fan-out per event.
- **Endpoint validation** (`isPushEndpoint`): HTTPS, the default port, a non-root path, no
  credentials or fragment, at most 1024 characters, and a host of `fcm.googleapis.com`,
  `*.push.services.mozilla.com`, `*.notify.windows.com` or `*.push.apple.com`. A query string is
  allowed because Windows puts its token there. The endpoint is a URL chosen by the browser, so the
  allowlist is what stops `subscribe` from becoming a Brain-side request forgery. These hosts also
  belong in the Brain's egress allowlist (ticket 48). Keys must be a 65-byte uncompressed P-256 point
  (`p256dh`) and a 16-byte `auth` secret, both base64url.
- **VAPID rotation.** `status` returns the current `vapidPublicKey`. If the PWA's subscription was
  created with a different key, it unsubscribes and subscribes again. Until it does, sends are
  refused with `401`/`403`, settled as `rejected`, and the subscription is kept.

The store is `<state>/remote-opencode/push.json` (`PushStore`, versioned). Decode it with Schema at
load and write it atomically (temp file, then rename). A file that will not decode is moved aside and
logged, and the Brain starts with an empty store; the PWA re-subscribes on its next launch.

## Presence and suppression

`presence { signInId, sessionID, visible }` is a lease of 45 seconds. While a Session is on screen
and the document is visible, the PWA renews it every 15 seconds. On `visibilitychange` to hidden,
and when it leaves the Session, it sends `visible: false` (`fetch` with `keepalive`). Presence is
memory-only: after a Brain restart nothing is suppressed until the next report, so mistakes fall on
the side of notifying.

A delivery is **suppressed on every device** if, when it falls due, any Sign-in holds an unexpired
visible lease for the notice's Session (User decision, 2026-10-29). The check runs at every attempt,
so opening the Session also stops pending retries.

## Notices

| OpenCode event | Notice | Notes |
| --- | --- | --- |
| `session.execution.started` | arms the turn | takes the push hold |
| `session.execution.succeeded` | `completed` | |
| `session.execution.failed` | `failed` | |
| `session.execution.interrupted`, `inactivity` | `stopped` | |
| `session.execution.interrupted`, `user` / `superseded` | none | the User acted, or another turn replaced it |
| `session.execution.interrupted`, `shutdown` | none, stays armed | the turn resumes after restart |
| `permission.asked` | `permission` (`ask:<id>`) | `Urgency: high` |
| `form.created` | `question` (`ask:<form id>`) | MCP's `global` owner is ignored |
| `permission.replied`, `form.replied`, `form.cancelled` | cancels that ask's deliveries | |

- Only Project Sessions notify: the Session ID must match `PushSessionID` and the directory must be
  canonical.
- An armed turn is consumed by exactly one end, so a replayed or duplicate end does nothing. Asks are
  deduplicated by request ID while they are pending.
- A new notice for a Session supersedes that Session's unsettled deliveries. Each Session has one
  notification slot, matching the shared tag.
- **Reconcile** runs at setup and then every minute. It uses a snapshot of `Session.Service.active`,
  the pending permissions and forms, and the push holds `TaskHolds` reports, together with the time
  the snapshot was read (`at`):
  - An active Session that is not armed (a reload or restart mid-turn) is armed.
  - An armed turn missing from two consecutive snapshots ended unobserved and gets an `ended` notice
    (outcome unknown). The two-snapshot rule keeps an end event that is still queued behind the
    snapshot from turning into a false `ended`. Turns armed after `at` are not judged by it.
  - A pending ask that has not been seen is notified. A delivery for an ask that is no longer
    pending, and was created before `at`, is cancelled.
  - Wanted holds are renewed, and push holds that are no longer wanted are released (strays left by an
    earlier instance).

## Send, retry and settle

Before any send, the runtime persists the delivery as `sending` with its attempt counted
(write-ahead). Each attempt is one `POST` with `aes128gcm` encryption, VAPID, `TTL`, `Urgency` and
`Topic` (base64url SHA-256 of the Session ID, 32 characters), aborted after 15 seconds.

| Result | Outcome |
| --- | --- |
| 2xx | `accepted` |
| 404, 410 | `gone`: delete the subscription and settle all its deliveries, even if this one was already settled |
| 429, 5xx, timeout, network error | retry after 2 s, 10 s, 30 s, 60 s (or `Retry-After`, if longer, capped at 60 s) |
| any other 4xx | `rejected`; keep the subscription |
| 5 attempts made, or the next retry would land after the 3-minute deadline | `abandoned` |

`suppressed`, `superseded` and `cancelled` settle a delivery without a send. If one of them settles a
delivery while its request is in flight, `step` emits `abort` and the runtime cancels the request.
Cancellation stops future attempts. It cannot recall a message the provider has already accepted.
A late result for a settled delivery changes nothing, except `gone`.

After a restart, `restore` turns every `sending` delivery back to pending, due now, with the attempt
still counted. Deliveries past their deadline, or with all five attempts used, are abandoned at the
next tick. Retries never
outlive the deadline plus one attempt timeout.

## Task handoff

Holds go through `TaskHolds` with the owner `{ kind: "push", id: <sessionID> }`, never through the
Tasks API. A Session wants a push hold while it has an armed turn or an unsettled delivery.
`step` emits `acquire` when a Session starts wanting a hold, and `release` as soon as it stops. The
runtime acquires each hold for five minutes and renews it on every reconcile.

The handoff from `brain.task` works by **overlap, not timing**. The push hold is taken when the turn
*starts*, alongside the turn hold, so it is already in place when `brain.task` releases the turn hold
at the end. It stays until the last delivery settles: accepted, refused, suppressed, cancelled or
abandoned. Waiting asks are sent while the turn hold is also held. Holds live in the host, so a
`brain.push` reload never drops them, and reconcile repairs any drift. If the Brain dies, the Sprite
Task expires five minutes after the last renewal.

Commands run in the order returned: `persist` (which must succeed before anything later runs), then
`acquire`, `abort`, `settled` (logs and metrics), `send`, and finally `release`. A failed persist stops that
step's sends. The runtime retries the step's input instead of sending something it has not recorded.

## Service worker, deep links and Sign-in expiry

The service worker stores no credentials and makes no API calls. A restart therefore loses nothing.

- **`push`:** decode the payload with `PushPayload` and drop anything that does not decode. Show a
  notification titled by kind ("Turn finished", "Turn failed", "Turn stopped", "Turn ended",
  "Permission needed", "Question waiting") with the Project name as the body, `tag:
  session:<sessionID>`, and `data: { path }`, where `path` is `sessionHref({ directory, sessionID })`
  (`/?directory=…&session=…`). Never show Session titles, messages, prompts or permission details
  (User decision, 2026-10-29). Nothing is cached, and the payload is never written to Cache Storage
  or IndexedDB. If `registration.getNotifications({ tag })` already shows a notification with a
  later `at`, re-show that one with `silent: true` instead of replacing it. Browsers require every
  push to display something.
- **`notificationclick`:** focus an open same-origin window and navigate it to `path`, or
  `clients.openWindow(path)`. `path` is rebuilt from the decoded fields, never taken from a URL in the
  message. It is relative, same-origin and token-free.
- **Wake:** the shell loads from the public cache. Its first `/api` request goes through the Worker to
  the Brain's private URL, which wakes a sleeping Sprite.
- **Expired Sign-in:** the API answers 401, and the PWA shows its signed-out state with
  `/auth/login?returnTo=<sessionHref>`. Access signs the User in, and the Worker's validated `303`
  returns to the Session. A subscription outlives an Access session, so notifications keep arriving
  while the User is signed out.
- **`pushsubscriptionchange`:** ignored. The service worker has no Sign-in id (`localStorage` is not
  available there). The next signed-in launch re-subscribes, and the dead endpoint is removed on its
  `410`.

## Limits

| Setting | Value |
| --- | --- |
| Attempts per delivery | 5 |
| Backoff | 2 s, 10 s, 30 s, 60 s; `Retry-After` up to 60 s |
| Attempt timeout | 15 s |
| Delivery deadline (and push hold bound) | 3 min after the notice (+ one attempt timeout) |
| Push hold expiry without renewal | 5 min |
| Presence lease / PWA renewal | 45 s / 15 s |
| `TTL` | completion 1 h, ask 4 h |
| Subscriptions | 20; dropped after 60 days without refresh |

## Not verified here

This contract was checked with unit tests on the pure state machine and the schemas, not on a real
Sprite or browser. Ticket 45 still has to show: an actual tap through a sleeping Brain and an
expired Sign-in, with a restarted service worker; real provider responses for `410`, `429` and
VAPID mismatch; and that `Topic` replacement works on each provider. Visible desktop delivery is
reported separately from browser receipt.
