# Implement the signed-in Session PWA and live-state services

Type: task
Status: open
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

- [ ] Browser tests cover send/interrupt, approval/question replies, stream end/5xx recovery and stale-event reconciliation.
- [ ] Hide/close the page during a live turn: work continues and returning re-fetches correct state.
- [ ] Hidden SSE is aborted; expired Sign-in is visible without confusing it with agent Session completion.
- [ ] Phone-sized layouts work; rendered untrusted markdown cannot execute scripts and caches contain only the public shell.

## References

[PWA scope](06-pwa-sign-in-and-api-contract.md), [stack](25-control-plane-stack.md). Files/diffs/terminal are ticket 35; target-phone integration is also checked in ticket 49.
