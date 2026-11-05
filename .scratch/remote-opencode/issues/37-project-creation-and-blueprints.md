# Implement Project records, Sandbox creation and Blueprint builds

Type: task
Status: open
Blocked by: 27, 32, 36, 53
Slice: C
Spec: [§4, §5](../spec.md#4-projects-and-sandbox-lifecycle)

## Outcome

`brain.lifecycle` creates a Project's one Sandbox through the agreed build contract and durably records its identity and setup on the Brain.

## Scope

- Define typed Project/lifecycle RPC and durable records, current Sandbox mapping, build progress/errors and Project setup editing.
- Supply the GitHub repository picker through Brain Connector-backed API calls.
- Implement [ticket 27's accepted contract](../../../docs/blueprints.md): KDL 2 validation, computed versions, public inputs and one captured definition/setup snapshot. Run base setup, Blueprint without Project Secrets, checkout and Project setup; install fnox, interactive activation and the Lua Connector provider rather than a product-owned Secret injection/key pipeline.
- Let Projects own fnox/providers, allow plaintext development values and require explicit live-service profile/Project Connector selection. Verify activation on the actual login-shell path; noninteractive scripts can use fnox explicitly, and Secret-free repair remains available.
- Record attempted versus successfully installed Blueprint/setup versions, expose usage/out-of-date status and keep idle Sandboxes; user-script failures produce available Sandboxes with setup warnings, not false success. Never auto-Reset or auto-destroy them.
- Register routes with the Brain runtime; keep one Sandbox per Project shared by its Sessions/worktrees.

## Acceptance

- [ ] UI-independent RPC creates a usable Project from GitHub through available Sandbox, separating setup success/warnings from fatal infrastructure failures, with Secrets absent from progress/logs.
- [ ] Restart preserves records/mappings/setups and build state is recoverable or clearly failed, not silently duplicated.
- [ ] Inject create/base-transport/clone failures: report the fatal stage and account for partial resources without unsafe deletion. Blueprint/Project script failures instead leave reachable Working copies available for agent repair with visible warnings.
- [ ] Blueprint changes mark Sandboxes out of date without mutation; Config repos never get a Sandbox.
- [ ] Product base Connector setup works; do not expand into parked large-clone investigations.
- [ ] Pin/install fnox and the Lua provider; verify interactive profile/env loading, explicitly scoped Connector/Doppler reads without a provider token on the Sandbox, and a Secret-free repair path on provider failure. Local fixtures are not live Connector proof; obtain separate live authorization.

## References

[Lifecycle](11-sandbox-scope-and-lifecycle.md), [Config repos](13-config-repo.md), [token limits](14-probe-sprites-tokens-and-connectors.md).
