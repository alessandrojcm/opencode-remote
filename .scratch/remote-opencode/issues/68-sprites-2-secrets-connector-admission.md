# Admit Sprites 2 Sandboxes to the Secrets Connector without per-Sandbox labels

Type: task
Status: open
Blocked by: 64, 66
Spec: [§5](../spec.md#5-customizations-secrets-and-recovery), [Blueprints](../../../docs/blueprints.md)

## Outcome

A Sprites 2 Sandbox whose Project selects live-service Secrets can reach the Doppler Lua Connector, and other Sandboxes can't. The Brain does this with its restricted child token.

## Context

On Sprites 1, the Brain labelled each selected Sandbox `remote-opencode-secrets` (plus a per-Project label), and the Doppler Custom API Connector's access policy admits only Sprites with that label ([37](37-project-creation-and-blueprints.md), [docs/blueprints.md](../../../docs/blueprints.md)). On Sprites 2:

- The Brain's child token (`sbx-` prefix) **can't choose labels**, even at creation (403 "this token cannot choose sprite labels"). Changing labels needs org-admin rights. Evidence: [64](64-sprites-2-scoped-tokens.md)'s 2026-12-08 probe list and its live run `s2-t64-gojpr` (403 for "create with a label" and "relabelling the template").
- Sandboxes are created only by forking the labelled template, and a fork carries exactly the template's labels. Evidence: 64's fork probe (a restricted child forked a root-labelled template and the fork came out labelled `sandbox`) and [66](66-sandbox-templates-by-fork.md)'s live run. So today no Sprites 2 Sandbox gets `remote-opencode-secrets` or a per-Project label, and none can use the Secrets Connector.
- These findings, and the scopes of 64 and 66 that follow from them (no labels at creation; labels come from the template), are recorded on their branches (PRs #31 and #32). The copies of 64 and 66 on `main` predate the probe and still say "set labels at creation" until those PRs land.
- Connector access policies are managed through the connectors API (`PATCH/PUT /v1/oauth/connections/{id}`; see the Sprites 2 spec vendored by [65](65-sprites-2-api-client.md)). Which selectors a policy accepts besides labels (Sprite names, name prefixes, refs) is **unverified**.

## Options to evaluate

1. **A second template** labelled `sandbox` + `remote-opencode-secrets`, which the Brain forks for Projects that select Secrets. No admin at runtime, but every Secrets-enabled Sandbox gets the same access. There are no per-Project labels, and two templates need upkeep.
2. **A Connector policy on something other than labels,** for example exact Sprite names. Updating the policy per Sandbox needs a token with rights on the connector. Check whether a child token can be scoped to one connector (`connectors` field on `POST /v1/tokens`) and allowed to edit its policy.
3. **Admin labelling by the root token** out of band: a CI or local command run when a Project selects Secrets. It's correct, but Project creation would wait on something outside the Brain.
4. **Ask Fly** whether child tokens can set labels on Sprites within their `name_prefix`. That would restore the Sprites 1 design.

## Scope

- Probe option 2's unknowns and the connector policy API in the Sprites 2 org (disposable resources only; clean up; never print tokens). Then pick an option with the User.
- Implement the chosen option in `brain/src/lifecycle/` and the root setup tooling `tooling/sprites-tokens.ts` (added by [64](64-sprites-2-scoped-tokens.md)), and update `docs/blueprints.md` and `brain/README.md`.

## Acceptance

- [ ] A live check in the Sprites 2 org: a Secrets-selected Sandbox reaches the Doppler Connector, and a non-selected Sandbox is refused.
- [ ] The Brain needs no root or admin token at runtime, or the User has explicitly accepted the exception.
- [ ] `mise exec -- pnpm run verify` passes.

## References

[64](64-sprites-2-scoped-tokens.md), [66](66-sandbox-templates-by-fork.md), [37](37-project-creation-and-blueprints.md), [36](36-config-repos-and-secrets.md), [docs/blueprints.md](../../../docs/blueprints.md).
