# Settle the Blueprint and Project setup contract

Type: grilling
Status: resolved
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

- [x] Record the User's decisions, example definitions and invalid examples, version comparison and failure semantics.
- [x] Specify inputs/outputs needed by lifecycle RPC, Blueprint details and Project setup editing.
- [x] Preserve Config repo ownership and Brain-owned Project setups; no images or create-from-checkpoint assumption.
- [x] Update the spec with the agreed contract and identify remaining explicit deferrals.

## References

[Config repos](13-config-repo.md), [lifecycle](11-sandbox-scope-and-lifecycle.md), [credentials](04-credentials-and-rebuild.md). Do not change the parked non-Project Session design.

## Answer

Resolved on 2026-11-05 after the User confirmed the simplified contract in
[docs/blueprints.md](../../../docs/blueprints.md). This closes the decision ticket,
not implementation or live acceptance.

- Experiment with KDL 2 manifests with embedded installation scripts. Use a
  computed SHA-256 version of the validated build definition, excluding display
  metadata and KDL formatting. Public string inputs/defaults/required flags go
  through `BP_*` environment variables, not script interpolation.
- Keep desired Blueprint/inputs/optional Project script in the Brain's Project
  record. Build order remains base setup, Blueprint without Project Secrets,
  checkout/restore, Project setup. Editing setup waits for an explicit Reset;
  create/Reset captures one definition/setup snapshot for the whole operation.
- Separate availability from setup success: user-script failures leave a
  reachable Sandbox available with warnings for agent repair, including Reset.
  WIP push, transport and Working-copy restore failures still block destructive
  cutover. Record attempted versus successful script versions honestly.
- Install fnox, interactive shell activation and a Lua provider for the Sprites
  Connector. Projects own their fnox configuration/provider choices. Development
  values need not be encrypted; there is no new product-owned key lifecycle or
  Brain-to-Sandbox Secret injection pipeline. Doppler holds live-service
  credentials, selected through an explicit fnox profile. Only explicitly
  selected Project Sandboxes receive relevant Connector admission; its Doppler
  token is never installed on the Sandbox.
- Activation loads the eligible Project/profile environment at interactive
  prompt boundaries. Noninteractive scripts can use fnox explicitly; activation
  does not automatically populate every routed agent process. Secret-free repair
  commands remain usable. Blueprint Secret names are requirements metadata, not
  an ambient environment allowlist.
- Validate syntax/schema/inputs before creating a Sprite, without a mandatory
  throwaway build. Existing encrypted files, age-specific Secret APIs and Brain
  system credentials remain unchanged, with no automatic migration.

[fnox/Connector research](../research/fnox-sprites-connectors.md) establishes the
pinned Lua/activation interfaces and Doppler CLI's token preflight from primary
sources. Actual Lua-to-Connector/Doppler operation, shell installation and scoped
live access still require implementation and separately authorized acceptance in
ticket 37. No code, dependency, credential, Connector policy or deployed resource
is changed by this decision.
