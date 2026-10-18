# Implement Config repo and Secret management with out-of-band rollback

Type: task
Status: open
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
- [ ] Secret values never appear in lists/logs; encrypted changes survive re-cloning with the proper age identity.
- [ ] Rollback works with OpenCode unavailable and preserves uncommitted work.
- [ ] Agent tools cannot attach/swap Config repos; token accounting/expiry and manual replacement are exposed.

## References and limits

[Config repos](13-config-repo.md), [credentials](04-credentials-and-rebuild.md). Settings UI is ticket 39. Config conflict resolution via a non-Project Session remains deferred; do not invent that workflow here.
