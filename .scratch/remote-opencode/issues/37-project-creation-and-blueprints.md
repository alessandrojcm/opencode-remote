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
- Execute product base setup, Blueprint, checkout and Project setup in the order decided in ticket 27; deliver only requested Secrets.
- Record built Blueprint version, expose usage/out-of-date status and keep idle Sandboxes; never auto-Reset or auto-destroy them.
- Register routes with the Brain runtime; keep one Sandbox per Project shared by its Sessions/worktrees.

## Acceptance

- [ ] UI-independent RPC creates a usable Project from GitHub through ready Sandbox, with secrets absent from progress/logs.
- [ ] Restart preserves records/mappings/setups and build state is recoverable or clearly failed, not silently duplicated.
- [ ] Inject create/install/clone/setup failures: report the failed stage and account for partial resources without unsafe deletion.
- [ ] Blueprint changes mark Sandboxes out of date without mutation; Config repos never get a Sandbox.
- [ ] Product base Connector setup works; do not expand into parked large-clone investigations.

## References

[Lifecycle](11-sandbox-scope-and-lifecycle.md), [Config repos](13-config-repo.md), [token limits](14-probe-sprites-tokens-and-connectors.md).
