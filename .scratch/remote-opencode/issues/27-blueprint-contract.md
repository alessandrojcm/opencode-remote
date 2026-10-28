# Settle the Blueprint and Project setup contract

Type: grilling
Status: open
Blocked by: none
Slice: C prerequisite
Spec: [§4, §5, §9](../spec.md#4-projects-and-sandbox-lifecycle)

## Outcome

An agreed, implementable contract for building and versioning Sandboxes. This is a decision ticket, not permission to invent a format during implementation.

## Questions

- What files/schema in `blueprints/` define installation, required Secrets and supported inputs?
- What is a Blueprint version, how is the built version recorded, and what marks a Sandbox out of date?
- What structure does the Brain-owned Project setup use, and what is the exact ordering of base setup, Blueprint, checkout and Project setup?
- How are named Secrets decrypted/delivered from the selected Project repository's fnox configuration without logging values or putting management credentials on the Sandbox? Project Secret ownership is settled by the User's 2026-10-28 correction in ticket 36; a shared Blueprint requests names, not global values. Key provisioning and runtime delivery still need decisions.
- How are definitions validated/tested before use? Decide whether any throwaway-build workflow is needed rather than silently reviving the deferred Smoke check.

## Acceptance

- [ ] Record the User's decisions, example definitions and invalid examples, version comparison and failure semantics.
- [ ] Specify inputs/outputs needed by lifecycle RPC, Blueprint details and Project setup editing.
- [ ] Preserve Config repo ownership and Brain-owned Project setups; no images or create-from-checkpoint assumption.
- [ ] Update the spec with the agreed contract and identify remaining explicit deferrals.

## References

[Config repos](13-config-repo.md), [lifecycle](11-sandbox-scope-and-lifecycle.md), [credentials](04-credentials-and-rebuild.md). Do not change the parked non-Project Session design.
