# Implement the signed-in Session PWA and live-state services

Type: task
Status: resolved
Blocked by: 33
Slice: B
Spec: [§3, §6](../spec.md#3-user-experience)

## Outcome

The User can work in a Project Session from a phone, leave during a turn and recover authoritative state on return.

## Scope

- Build Sign-in and Session transcript/composer, Session creation, interrupt, permissions/questions and model/agent pickers on the pinned OpenCode client.
- Use one Effect ManagedRuntime, thin rune stores and sanitised markdown with lazy highlighting; components do not call Effect directly.
- Fetch initial state, patch events, close hidden SSE, reconnect with capped backoff and re-fetch after `server.connected`.
- Maintain random localStorage Sign-in id, expired Sign-in/deep-link return, version mismatch bar and delayed waking feedback.
- Add the shell-only service worker; push behaviour belongs to ticket 45. Use fixture Projects until lifecycle UI lands.

## Acceptance

- [x] Browser tests cover send/interrupt, approval/question replies, stream end/5xx recovery and stale-event reconciliation.
- [x] Hide/close the page during a live turn: work continues and returning re-fetches correct state.
- [x] Hidden SSE is aborted; expired Sign-in is visible without confusing it with agent Session completion.
- [x] Phone-sized layouts work; rendered untrusted markdown cannot execute scripts and caches contain only the public shell.

## References

[PWA scope](06-pwa-sign-in-and-api-contract.md), [stack](25-control-plane-stack.md). Files/diffs/terminal are ticket 35; target-phone integration is also checked in ticket 49.

## Answer

Implemented the pinned 2.1.2 Effect client transport, one browser ManagedRuntime,
live-state service and thin rune controller; Project/Session selection and creation,
transcript/composer/interrupt, permission and question forms, model/agent/variant
selection, Sign-in identity/expiry, version mismatch and delayed waking feedback.
Markdown is sanitised before and after lazy limited-language Shiki highlighting.
The service worker pre-caches only public shell/build assets and never caches runtime
API/auth/OAuth responses or Session URL keys. Push remains ticket 45.

Added the gateway's explicit read-only `GET /api/session/active` allowlist entry for
authoritative running-state recovery. No execution capability or wildcard was added.

### Verification (2026-10-26)

- `mise exec -- pnpm run verify`: all builds/typechecks, Effect rule tests and
  formatting/lint pass; 321 tests pass in 39 files, with 3 existing skips.
- Chromium component/service tests cover interactions, hidden transport cancellation,
  Sign-in/deep-link preservation, model selection, reconnect/5xx/capped backoff,
  text patches and snapshot races, continuous-stream progress, 390px layout and XSS.
  The separate `pwa-shell` suite tests the actual built service worker/Cache Storage.
- Deployed the Worker/PWA to `https://opencode.alessandrojcm.dev` using Alchemy
  beta.84 and fnox, with `.env` loading disabled. Re-read the actual account, zone,
  Organization and existing GitHub IdP before planning. Access resources were no-ops.
- Real fixtures: `brain-session34` and `sbx-session34` in `alessandro-cuppari`, Node
  26.12.0, pnpm 12.14.0, OpenCode 2.1.2, key-only sshd through private Sprite proxy.
  The Brain used `brain/test/fake-model.ts` for deterministic real agent turns;
  no external model-provider credentials were injected.
- Human GitHub Access Sign-in succeeded. Browser sent a real prompt, observed
  Running, explicitly interrupted it and observed `Turn interrupted`/Idle.
  A subsequent turn requested approval for `printf SESSION34_TOOL_OK` on the real
  Sandbox; browser Allow once completed it, then answered the real `question`
  tool with `Verified`, reaching `REAL_APPROVAL_AND_QUESTION_COMPLETE` and Idle.
- Closed the actual page during a 20-second turn in Session
  `ses_e8650107affeAwt0JsjYnJLPfw`. A separate Brain probe still observed running
  state and `brain-turn-<Session id>` Task hold after closure. Reopening the Session
  recovered `REAL_SPRITE_HIDDEN_COMPLETE`/Idle; the probe then reported no holds.
- Hidden visibility is covered by the browser suite. On the deployed page, an
  injected `pagehide` lifecycle event produced `net::ERR_ABORTED` for SSE;
  `pageshow` opened a fresh stream. This is lifecycle simulation, not a claim
  about OS backgrounding or the target phone.
- Removed only the app's Access cookie to simulate expiry, then reconnected:
  real gateway 401 cleared private UI and showed Sign-in with the exact Session
  return link. Restored the cookie privately afterward, without printing it.
- Deployed Cache Storage had one shell cache, 31 public entries and zero API,
  auth/OAuth, query-bearing or Session keys. A 390×844 desktop-Chromium viewport
  was inspected; actual target-phone integration remains ticket 49.

### Review

Independent build reviewers were unavailable (`Agent build cannot run as a
subagent`), so Standards and Spec were self-reviewed against the ticket/spec,
frontend-quality and Effect architecture guidance. Fixed cold signed-out deep-link
loss, snapshot starvation during a busy stream, root selection of an unrouted
Brain-local Project, opaque-cursor/order exclusivity and resolved `default` model
variants. Each has a regression test. Project choices remain visible on 403;
OpenCode's Project list is not itself a list of provisioned Sandboxes.

User approved the three provider-import migrations for the concurrent Alchemy
beta.84 upgrade and a separate prerequisite commit. Unrelated dirty test moves,
deletions and an existing screenshot remain outside this task.

### Cleanup

Destroyed only `brain-session34` and `sbx-session34` after verifying the final
turn was idle with no Task holds; `sprite list -o alessandro-cuppari` confirmed
their removal. Closed the acceptance tab. Production Cloudflare assets/Worker,
Access and shared Alchemy state remain. The Worker points to the now-deleted
fixture, so a new Brain and binding/credential update are needed for live API
work. See [deployment state](../../../infra/README.md#current-deployment-state).

## Comments

- 2026-12-07: The PWA built here was removed from the codebase under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md). This ticket remains the historical record of its acceptance.
