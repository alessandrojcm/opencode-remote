# Implement Project records, Sandbox creation and Blueprint builds

Type: task
Status: resolved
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

## Answer

Resolved on 2026-11-11 at the User's request. `brain.lifecycle` (`BrainLifecycleRpc`,
`brain/src/lifecycle/`) creates a Project's one Sandbox from a GitHub repository through the ticket 27
contract, records it durably on the Brain and routes its Working copy. See
[Projects and Blueprint builds](../../../brain/README.md#projects-and-blueprint-builds).

- Local acceptance: `pnpm run verify` is green. It covers admission refusals, the staged build,
  setup warnings versus fatal stages, restart, interruption and cancel, setup edits and
  out-of-date status, fnox status, base-setup activation and the Lua provider.
- Live acceptance (2026-11-10, User-authorized, all fixtures cleaned up): a real Sprite build
  passed 5/5, and the GitHub picker request passed through the native Connector. The Doppler read
  through a label-gated Connector passed 9 of 10 assertions. The explicit-read hash failed on
  fnox's trailing newline, and that failure skipped the provider-token absence assertion. Both
  are fixed in the suite. The User accepted them without a rerun.
- Left to other tickets: private-repository clones through the GitHub Connector (blocked by ticket
  36's smart-HTTP finding), Worker relay and UI exposure (39), and Reset/removal (38). The public
  Sprites API cannot create a Doppler or Custom API Connector; the dashboard can.

## Comments

### 2026-11-10: implemented locally; live acceptance not run

`brain.lifecycle` and `BrainLifecycleRpc` landed. The design notes are in
[Projects and Blueprint builds](../../../brain/README.md#projects-and-blueprint-builds). Verified
locally with fixtures (`pnpm run verify`):

- Admission refuses invalid URLs, missing or invalid Blueprints, unknown or unresolved inputs, bad
  script syntax, duplicate Projects and Config repos before any Sprite exists. A
  create → base → Blueprint → checkout → setup → route build ends with an available, routed,
  authorized Working copy, through both Layers and the emitted Brain.
- Blueprint and Project script failures and timeouts give available Sandboxes with warnings and no
  successful version. Injected create, base-setup and clone failures report their fatal stage. An
  unanswered create keeps a `requested` Sprite record. Nothing is deleted.
- A restart keeps records, setups and routes. A build interrupted by shutdown or a crash is reported
  `interrupted` and not replayed. Cancel is recorded as `cancelled`.
- Setup edits save a new revision and execute nothing. Blueprint or setup changes mark the Sandbox
  out of date without mutation. A broken desired Blueprint is a configuration error that keeps the
  Sandbox.
- Base setup applies the fnox pin, the Lua provider and the `~/.bash_profile` activation region. The
  real fnox 1.40.0 loads a Connector-provided value in an interactive login shell, does not activate
  noninteractive shells, sends no Authorization header, and leaves the shell usable when the
  provider fails.

Not verified, needing separate authorization: real Sprite creation and sshd/infra setup, the
first mise/fnox download on a fresh image, the Lua provider through a real Doppler Connector, and the
GitHub repository picker through the Brain's Connector. A GitHub clone of a private repository is
still blocked: ticket 36 found that the native Connector does not carry smart-HTTP. Public
repositories clone directly. GitHub Connector base setup on Sandboxes is unchanged (none is
installed). The Worker relay does not yet expose `brain.lifecycle`; ticket 39 owns the UI path.

### 2026-11-10: live acceptance (User-authorized)

- **Real Sprite build passed** (`test:live:lifecycle`, 5/5, about 40 s). Run from the laptop as the
  Brain, it used the production provisioner, ssh transport, pinned registry fs agent and base
  setup against a fresh Sprite, `sbx-hello-world-*` in `alessandro-cuppari`.
  - Sprites exec set up key-only sshd with `PerSourcePenalties no`. ssh then worked through the
    generated `sprite proxy` config with the pinned host key.
  - mise installed fnox 1.40.0 on the fresh image. The Lua provider file was installed, and an
    interactive login shell registers `_fnox_hook`.
  - The Blueprint ran before checkout and both scripts saw `BP_GREETING`. The public
    `octocat/Hello-World` cloned to `/projects/octocat/Hello-World`, and the route was added.
  - `true` over the transport produced no stderr (the `bind` guard works). No `SPRITE_TOKEN` was
    in the Sandbox environment or shell profiles. `fnoxStatus` read the Working copy through the fs
    agent.
  - The Sprite was destroyed afterwards. `sprite list` shows only the dogfood pair.
- **GitHub picker request passed** from `brain-dogfood`. The native Connector already admits
  `brain` prefixes, so no policy changed. The picker's exact request (`/user/repos?per_page=100&sort=updated`,
  no Authorization header) returned 200 with 79 repositories, and all of them match `UserRepos`. This
  checks the request through the Connector, not the running dogfood Brain, which predates this code.
- **Doppler Connector read (User-authorized), 9 of 10 assertions.** Throwaway Doppler
  environment `opencode-sprites/live37`, holding one random `LIVE37_PROBE`. A read-only service
  token went into a dashboard-created Custom API Connector. The public Sprites API rejects both
  `provider: doppler` and guessed Custom API fields, so the API was used only to set the policy:
  `sprite_labels: ["remote-opencode-secrets"]`, `allowed_endpoints: ["/v3/configs/config/secret"]`.
  - The unlabelled `sbx-dogfood` got **403**. A new Sandbox created with `secretsConnector: true`
    got the label.
  - An interactive login shell with `FNOX_PROFILE=live` loaded `LIVE37_PROBE` through the installed
    Lua provider. Its SHA-256 matched the value set in Doppler, which was never printed. The
    default profile did not load it, either explicitly or interactively, and `fnoxStatus` listed
    `default` and `live` without values.
  - The explicit `fnox -P live get` returned exit 0, but the test hashed fnox's trailing newline, so
    its hash differed. That failure also skipped the `DOPPLER_TOKEN`/`~/.doppler` absence assertion.
    Both are fixed in the suite, as separate assertions, but have not been rerun: a rerun needs the
    Connector created in the dashboard again. Base setup installs no Doppler credential.
  - Cleanup: the Connector was deleted (204), the `live37` environment and its tokens were deleted,
    the Sprite was destroyed and the local token file removed.
- 2026-12-07: Project creation was to be reached from the PWA; under [ADR 0005](../../../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md) the agent drives `brain.lifecycle` through tools ([57](57-brain-operations-as-agent-tools.md)).
