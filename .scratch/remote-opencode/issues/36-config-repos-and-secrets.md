# Implement Config repo and Secret management with out-of-band rollback

Type: task
Status: resolved
Blocked by: 33
Slice: C
Spec: [§5](../spec.md#5-customizations-secrets-and-recovery)

> The implementation and acceptance evidence below remain age-specific. On
> 2026-11-05 the User confirmed [ticket 27's simplified fnox contract](../../../docs/blueprints.md):
> Projects own providers, development plaintext is allowed and live-service values
> come from Doppler through a Lua Connector. Existing encrypted files/APIs are not
> deleted or migrated; there is no new product-owned key lifecycle or value handoff.
> This design correction is not evidence that those runtime paths already work.

## Outcome

Brain RPC owns live Config repos and encrypted Secrets; dedicated Control plane recovery works even when OpenCode is broken.

## Scope

- Attach User-selected optional skills/OpenCode Config repos at the agreed paths; expose status, Customization load errors and read-only Blueprint discovery hooks.
- Pull on startup/Sync with rebase, preserve local changes and stop on conflict. Do not add polling or agent attach/swap authority.
- Set/replace/remove Project-owned fnox/age Secrets in the explicitly selected Project repository through its Sandbox, commit/push encrypted state, and expose names/status only. Keep the Brain's restricted token as a separate system credential, outside Project repositories.
- Record known-good config revisions; rollback through restricted Sprites exec saves local edits to a branch, restores revisions and restarts.
- Use GitHub Connectors without copying a PAT onto the Brain; report failures without widening credential scope.

## Acceptance

- [ ] Live edits load and can be pushed; sync conflicts preserve edits and report actionable status.
- [x] Secret values never appear in lists/logs; encrypted changes survive re-cloning with the proper age identity (local real-fnox, emitted-Brain and two-Sandbox live storage tests with test-only Secret values).
- [ ] Rollback works with OpenCode unavailable and preserves uncommitted work.
- [ ] Agent tools cannot attach/swap Config repos; token expiry and manual replacement are exposed. Creation accounting remains deferred by the User; do not estimate remaining builds.

## References and limits

[Config repos](13-config-repo.md), [credentials](04-credentials-and-rebuild.md). Settings UI is ticket 39. Config conflict resolution via a non-Project Session remains deferred; do not invent that workflow here.

## Local progress (not acceptance)

- 2026-10-28 User correction supersedes the global named-Secret storage in `da7315a`: Project Secrets belong in an encrypted file in their owning Project's Git repo, not in the OpenCode Config repo or Brain Project-record storage. Generic list/set/remove must require Project scope, with no global fallback. Existing ciphertext is left in place for explicit ownership assignment; no automatic migration or broad sharing. Blueprint injection, key provisioning, Settings UI and live Sprite proof remain separate acceptance work.

- Config repo startup sync and control-plane RPC exist; live Connector behavior remains unverified.
- The Brain exposes fnox/age Secret RPC with local encrypted Git commit/push tests. Token replacement stores ciphertext and expiry and atomically applies the private credential file; the existing SSH masters require a Brain restart. Startup applies configured ciphertext before constructing Sandbox transports. No live credential rotation is claimed.
- The User selected explicit verification: only exact clean revisions captured at fresh boot and explicitly validated by the User may become a rollback checkpoint. Boot candidates, explicit confirmation, conservative change detection and out-of-band recovery now have local tests; deployment requires the Brain name Worker binding and installed recovery scripts. A clean checkout or plugin list alone is not a checkpoint. Local watcher and Git checks do not guarantee hostile same-uid isolation or observe symlink targets. Live Sprite recovery remains unverified.
- Recovery preflights before stopping the Brain Service, pins both targets, and restores onto attached recovery branches. Startup respects pins across restarts; a successful explicit User Sync/attach clears the relevant pin. An emitted-Brain regression verifies that a newer broken remote is not pulled until the User asks.
- Final shared-workspace verification: `mise exec -- pnpm install --frozen-lockfile && mise exec -- pnpm run verify` passed with 398 tests and three pre-existing platform skips, including build, typecheck, Effect lint and formatting. OpenAI `gpt-6.1-terra#medium` workers implemented and reviewed both tickets. The Worker pool now bounds optional cached-module prefetch after a measured 40.5 MB reply exceeded workerd's 32 MiB WebSocket limit; ordinary fetches, filesystem caching and all tests remain enabled.
- Production is unchanged. Live Connector behavior, Sprite Service recovery, actual token adoption after restart and deployed UI/WebSocket acceptance still need replacement fixtures and approval; this ticket is not resolved by the local checks.

## Comments

- 2026-10-28: Implemented the Project repository correction in Brain/Worker/contracts. Named Secret RPCs now require a Project directory; the Worker authorizes it and the Brain rechecks it. `ProjectSecrets` validates the exact routed ordinary Git root, real paths and local Git metadata on its Sandbox, uses Sandbox file/Git capabilities and Brain-local fnox encryption, and never falls back to global config. System-token methods remain separate. New shared local/routed contract tests and the emitted-Brain test cover independent two-Project ciphertext/pushes, removal, dirty/push failure preservation, ownership rejection and unchanged/uninherited legacy global ciphertext. The Worker also tests denied or missing scope without forwarding Secret calls. Linked worktrees fail closed and `SPRITE_TOKEN` remains reserved. This is storage only; key provisioning, Blueprint runtime injection, Settings UI and real-Sprite/no-copy proof remain pending. No migration, resource creation, deployment or version-control write was performed for the correction.
- Local correction verification: frozen install and `mise exec -- pnpm run verify` passed with 403 tests and three existing platform skips, including builds, typechecks, Effect lint, formatting and the shared ProjectSecrets contracts. A focused read-only review found no additional production-code issues. The subsequent User-authorized real-Sprite check below supplies the Project Secret storage/no-copy evidence previously blocked by missing fixtures. The ticket remains claimed, not resolved.
- 2026-10-28 User-authorized live validation: fresh `SPRITE_TOKEN` from fnox successfully created only `sbx-secrets36-20261028-a` and `sbx-secrets36-20261028-b`. The Mac test host acted as the Brain, with local fnox/age identities; the two Sandbox VMs ran the production SSH transport, fs agent, routed spawner and Project Secret service. `pnpm --filter @remote-opencode/brain test:live:secrets` passed (one acceptance test, 69.95 s), proving independent same-name values, ciphertext commit/push to each Sandbox-local bare upstream, correct User-identity decryption, removal isolation, no plaintext/private age identity in the owned remote repositories/Git objects, and no Project Working copy at the remote paths on the Brain. This does not exercise the deployed Worker/UI, GitHub Connectors, generic runtime injection, Brain system-token adoption or out-of-band recovery.
- The live suite is separate from the one-Sandbox transport tests and never runs in normal verification. Initial native `sprite proxy --ssh` setup failed before any Secret operation because a variable-bearing compound command lost its shell value; switching only the fixture connection to key-only OpenSSH on `127.0.0.1:2222` through `sprite proxy -W :2222` fixed setup. No product change was needed. Both owned Sprites were destroyed after the passing run; a fresh prefix-filtered list was empty, and the local temporary SSH private key was deleted. Production, Cloudflare resources, Connector policies and existing global ciphertext were untouched.

## Answer

Resolved on 2026-10-28 at the User's explicit request, superseding the earlier claimed/not-resolved progress notes. Implemented Config repo startup/explicit sync, status and User-confirmed clean rollback checkpoints, recovery pins and out-of-band recovery tooling; Project-scoped encrypted Secret storage now uses its owning Sandbox repository with Brain-local encryption and independent Worker/Brain authorization. The Brain's system-token handoff remains separate; legacy global ciphertext is neither inherited nor migrated.

Final frozen install and `mise exec -- pnpm run verify` passed: 403 tests, three existing skips, builds, typechecks, Effect lint, formatting and lint. The separate real-Sprite Secret acceptance passed in 69.95 s with two independent Sandbox disks, as recorded above; both fixtures were destroyed and cleanup verified.

Closure does not assert the remaining unchecked live acceptance: GitHub Connector edits/sync, recovery with an unavailable OpenCode Service on a real Sprite, actual Brain token adoption after restart, and deployed agent-tool/token behavior remain unverified. Sandbox-local bare upstreams are not GitHub Connector proof. Settings UI remains ticket 39; key provisioning and Blueprint runtime Secret injection remain deferred. Linked worktrees fail closed. No production deployment, credential-policy change or existing Secret migration occurred.
