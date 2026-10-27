# Implement Config repo and Secret management with out-of-band rollback

Type: task
Status: claimed
Blocked by: 33
Slice: C
Spec: [§5](../spec.md#5-customizations-secrets-and-recovery)

## Outcome

Brain RPC owns live Config repos and encrypted Secrets; dedicated Control plane recovery works even when OpenCode is broken.

## Scope

- Attach User-selected optional skills/OpenCode Config repos at the agreed paths; expose status, Customization load errors and read-only Blueprint discovery hooks.
- Pull on startup/Sync with rebase, preserve local changes and stop on conflict. Do not add polling or agent attach/swap authority.
- Set/replace/remove named fnox/age Secrets and the Brain's restricted token, commit/push encrypted state, and expose names/status only.
- Record known-good config revisions; rollback through restricted Sprites exec saves local edits to a branch, restores revisions and restarts.
- Use GitHub Connectors without copying a PAT onto the Brain; report failures without widening credential scope.

## Acceptance

- [ ] Live edits load and can be pushed; sync conflicts preserve edits and report actionable status.
- [x] Secret values never appear in lists/logs; encrypted changes survive re-cloning with the proper age identity (local real-fnox and emitted-Brain tests; no live credentials used).
- [ ] Rollback works with OpenCode unavailable and preserves uncommitted work.
- [ ] Agent tools cannot attach/swap Config repos; token expiry and manual replacement are exposed. Creation accounting remains deferred by the User; do not estimate remaining builds.

## References and limits

[Config repos](13-config-repo.md), [credentials](04-credentials-and-rebuild.md). Settings UI is ticket 39. Config conflict resolution via a non-Project Session remains deferred; do not invent that workflow here.

## Local progress (not acceptance)

- Config repo startup sync and control-plane RPC exist; live Connector behavior remains unverified.
- The Brain exposes fnox/age Secret RPC with local encrypted Git commit/push tests. Token replacement stores ciphertext and expiry and atomically applies the private credential file; the existing SSH masters require a Brain restart. Startup applies configured ciphertext before constructing Sandbox transports. No live credential rotation is claimed.
- The User selected explicit verification: only exact clean revisions captured at fresh boot and explicitly validated by the User may become a rollback checkpoint. Boot candidates, explicit confirmation, conservative change detection and out-of-band recovery now have local tests; deployment requires the Brain name Worker binding and installed recovery scripts. A clean checkout or plugin list alone is not a checkpoint. Local watcher and Git checks do not guarantee hostile same-uid isolation or observe symlink targets. Live Sprite recovery remains unverified.
- Recovery preflights before stopping the Brain Service, pins both targets, and restores onto attached recovery branches. Startup respects pins across restarts; a successful explicit User Sync/attach clears the relevant pin. An emitted-Brain regression verifies that a newer broken remote is not pulled until the User asks.
- Final shared-workspace verification: `mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm run verify` passed with 398 tests and three pre-existing platform skips, including build, typecheck, Effect lint and formatting. OpenAI `gpt-6.1-terra#medium` workers implemented and reviewed both tickets. The Worker pool now bounds optional cached-module prefetch after a measured 40.5 MB reply exceeded workerd's 32 MiB WebSocket limit; ordinary fetches, filesystem caching and all tests remain enabled.
- Production is unchanged. Live Connector behavior, Sprite Service recovery, actual token adoption after restart and deployed UI/WebSocket acceptance still need replacement fixtures and approval; this ticket is not resolved by the local checks.
