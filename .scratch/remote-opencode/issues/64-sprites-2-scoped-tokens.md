# Replace broad Sprite tokens with Sprites 2 child tokens

Type: task
Status: open
Blocked by: None
Spec: [§2](../spec.md#2-architecture-and-ownership)

## Outcome

- The Brain holds a child token that can manage only `sbx-` Sprites.
- The relay Worker holds a child token that can only reach the Brain's URL.
- The root token lives only on the User's machine (fnox) and in a protected CI environment. It does the one-time admin setup and rotates the children before they expire.

## Context

Today the Brain, the Sandbox lifecycle and the Worker all use the same broad dashboard token: the `fnox.toml` aliases `BRAIN_SPRITE_TOKEN` and `SANDBOX_SPRITE_TOKEN` both point at `SPRITE_TOKEN` ([infra/README.md](../../../infra/README.md#provisioning-inputs)). Sprites 2 mints child tokens through the API (`POST /v1/tokens` with `ttl`; `Sprites` service from [65](65-sprites-2-api-client.md)). Ticket 61 verified ([evidence](../research/sprites-2-spike.md#5-scoped-tokens)):

- **Brain-shaped child token** (`name_prefix`, `max_sprites`, an action list):
  - `GET /sprites` is filtered;
  - creating outside the prefix or exec on another Sprite → 403;
  - an action not in its list → 403;
  - keep-awake works with `start`/`stop`.
- **Relay-shaped child token** (`{"<brain>": ["proxy"]}`): opens the Brain's private URL, 401 on other Sprites' URLs, 403 on exec.
- `GET /v1/tokens/self` returns `sprites_created` and `expires_at`.
- `POST /v1/tokens/revoke` revokes one child (204, then 401).
- Children expire after at most a year, or when their parent does.
- A token with `max_sprites` can't mint children.

Probed on 2026-12-08 (all resources were destroyed afterwards):

- A prefix-scoped child **can't choose labels**, even at creation: 403 "this token cannot choose sprite labels".
- It **can't create service grants**, org- or cluster-scoped: 403 `resource_unspecified`.
- It can't create Sprites in another cluster.
- An org grant with an empty target selector is refused (`missing_selector_labels`).
- **A fork copies the source's labels, and a restricted child can fork** (with `fork` and `create`). A fork of a root-labelled template came out labelled `sandbox`, and the Brain reached its `sshd` service through the label grant. So the admin work happens once, not per Sandbox:
  - the org grant;
  - the Brain's label;
  - the template's label.

## Decisions (User, 2026-12-08)

- **The root token** lives in the User's keychain (`SPRITES2_TOKEN` in `fnox.toml`) and in CI. Never on the Brain, never in the Worker.
- **CI:**
  - a GitHub environment `sprites-admin`, whose deployment branches are limited to `main`, holds the secret `SPRITES2_ROOT_TOKEN`;
  - only workflows that run on `main` (schedule or `workflow_dispatch`) use it, and `pull_request` workflows never see it;
  - the agent sets up the environment and the secret after the workflow lands.
- **Brain token:**
  - `name_prefix: "sbx-"`, a generous `max_sprites` (every attempt counts);
  - actions `read, create, fork, checkpoint, exec, fs, services, start, stop, update, destroy`;
  - `destroy` is included because Reset and Project removal need it, and the prefix already keeps the Brain out of reach.

## Scope

- **Setup tooling** (root token), idempotent:
  - create the org `sshd` grant (`brain` → `sandbox`);
  - label the Brain at creation;
  - create or label the Sandbox template with `sandbox`, coordinating with [66](66-sandbox-templates-by-fork.md);
  - mint the Brain and relay children.
  Fold it into the dogfood tooling (`tooling/dogfood/`) or a `tooling/sprites-tokens.ts` command.
- **Brain side:**
  - the Brain reads its child token the way it reads the current token file;
  - it warns, through logs and the hold/status surfaces it already has, when `tokens/self.expires_at` is within 30 days;
  - Sandbox provisioning no longer labels new Sandboxes itself. They get their labels from the template fork ([63](63-internal-network-sandbox-transport.md)'s per-Sandbox labelling moves to the template).
- **Relay token:** `proxy` on the Brain Sprite only. Update `worker/src/index.ts`, `infra/stack.ts` and `alchemy.run.ts`.
- **Rotation:**
  - a `rotate` command mints a new child, installs it, verifies it with `tokens/self`, then revokes the old one;
  - it runs locally and from a scheduled `workflow_dispatch`-able workflow in the `sprites-admin` environment;
  - the Brain token can be rotated from CI with only the root token;
  - the relay token's rotation in CI also needs a Cloudflare credential that can update the Worker secret. Implement it locally, and leave CI relay rotation behind a clearly named optional secret; don't add a Cloudflare credential to CI without the User.
- **Token accounting:** replace the deferral in [sprites/README.md](../../../sprites/README.md#token-accounting) with `sprites_created` against the token's `max_sprites`.
- **Docs:** update [infra/README.md](../../../infra/README.md) (credential boundaries, CI environment) and the fnox aliases.

## Acceptance

- [x] A live check, in the Sprites 2 org, shows each token's denials:
  - Brain token: wrong prefix, the Brain Sprite itself, label choice;
  - relay token: exec, and another Sprite's URL.
- [x] A Brain token forks a labelled template, and the fork is reachable through the org grant.
- [x] Rotation replaces a child without downtime, and the old one returns 401.
- [ ] The Worker relays to the Brain with the proxy-only token.
- [x] The rotation workflow exists, uses the `sprites-admin` environment, and can't be triggered with the secret from a pull request.
- [x] `mise exec -- pnpm run verify` passes.

## References

[61](61-sprites-2-spike.md), [63](63-internal-network-sandbox-transport.md), [65](65-sprites-2-api-client.md), [66](66-sandbox-templates-by-fork.md), [research/sprites-tokens-and-connectors.md](../research/sprites-tokens-and-connectors.md), [56](56-production-relay-and-pairing.md).

## Comments

### 2026-12-08: implemented; deployed-Worker relay UNVERIFIED

**Design.**
- **Shared names.** `SandboxNetwork` (`contracts/src/sandbox-network.ts`): grant `remote-opencode-sshd`, service `sshd`, labels `remote-opencode-brain` → `remote-opencode-sandbox`, template `sbx-template`.
- **Admin tool** `tooling/sprites-tokens.ts` (root token from `SPRITES2_ROOT_TOKEN` in CI or `SPRITES2_TOKEN` through fnox; it never prints a token):
  - `setup` is idempotent. It makes the org grant, refusing to adopt a same-named grant with other labels; adds the Brain's label; and creates or labels the template.
  - `rotate brain`: mint (`name_prefix sbx-`, `max_sprites` 1000, the decided actions, TTL 90 days), then `tokens/self` as the child (it must carry its `CreateLimits`). Install by root exec, with the token as the HTTP exec body (stdin), never argv: an atomic `mv` to the Brain's token file at mode 600, checked by sha256 and mode. Then a 30 s grace, revoke the old token, and confirm `tokens/self` refuses it. A minted token that fails any check before install is revoked again.
  - `rotate relay --keychain [--worker]`, run locally only: mint `{"<brain>": ["proxy"]}`, check `<brain URL>/healthz` answers 200 with it, `fnox set` the keychain item, then (with `--worker`) set the Worker secret through the Cloudflare API, then revoke the old token (the keychain's `BRAIN_RELAY_TOKEN`). `--keychain` is required, so the keychain stays the value `infra:deploy` sends. A token a slot already accepted is never revoked on a later failure (nor the Brain's after its `mv`); the rerun replaces it.
  - `status` reports expiry and `spritesCreated`/`maxSprites`.
- **Sprites.**
  - `SpritesSdk.layerReloading(token)` reads the token before every call and rebuilds clients only on change.
  - `ExecOptions.input` (HTTP exec body).
  - `TokenInfo.maxSprites` is parsed from the `CreateLimits` caveat (live shape `{"limits":{"max_sprites":N}}`).
  - Token accounting in sprites/README is now `spritesCreated` against `maxSprites`.
- **Brain.**
  - The token file is read per Sprites call, so rotation needs no restart.
  - `layerInternal` no longer labels Sandboxes or creates the grant. `create` sends no labels, and `connect` refuses a Sandbox without `BRAIN_SANDBOX_LABEL`. `BRAIN_SPRITE_LABEL` was removed.
  - `watchTokenExpiry` (`sprites-internal` only) reads `tokens/self` at boot and every 12 h. Within 30 days, or when the token is refused, it logs a warning and reports it as `warning` in `brain.secrets` `tokenStatus`. `BRAIN_HOST_VERSION` went from 8 to 9.
- **Worker/infra.**
  - The relay reads `BRAIN_RELAY_TOKEN` and never falls back.
  - `BRAIN_SPRITE_TOKEN` is now optional and recovery-only; it is bound only with `BRAIN_SPRITE_NAME`, and the stack refuses the name without it.
  - fnox `BRAIN_RELAY_TOKEN` is a separate keychain item, `REMOTE_OPENCODE_BRAIN_RELAY_TOKEN`, so rotation can never overwrite `SPRITE_TOKEN`.
- **CI.** `.github/workflows/sprites-token-rotation.yml` runs on `schedule` (monthly) and `workflow_dispatch` only, gated by `if: github.ref == 'refs/heads/main'`, in `environment: sprites-admin`, with `permissions: contents: read`.
  - The root token reaches only the Brain rotate step; the workflow holds no Cloudflare credential.
  - The relay is not rotated in CI: CI could neither revoke the old token (Worker secrets are write-only; `GET /v1/tokens` lists only root tokens) nor update the keychain copy `infra:deploy` sends (Entire finding on PR #31, 2026-12-09).

**Tests.**
- `tooling/test/sprites-tokens.test.ts` covers:
  - settings;
  - the mint shapes;
  - `setup` being idempotent and refusing a conflicting grant;
  - rotation revoking the previous token, revoking an uninstallable token, and refusing a child without its limit;
  - the workflow's triggers, environment and secret gating.
- `brain/test/token-expiry.test.ts`, the new `provisioner.test.ts` cases (no labels or grant, refuses an unlabelled Sandbox), the sprites `layerReloading`/`CreateLimits` tests, the Worker's no-fallback test and the infra binding tests.

**Live.** Org `alessandro-cuppari-sprites-2`, driver `tooling/test/sprites-tokens-live.ts`, final run `s2-t64-gojpr` (earlier runs `qohwr`, `cwcj8`, `kpyfi`). The Brain child was scoped to `t64sbx-gojpr-`, with `max_sprites` 5.
- **Setup.** The first run created the grant, the Brain label and the labelled template; the second run changed nothing.
- **Brain token.**
  - `tokens/self`: macaroon, `maxSprites` 5, `maxChildTtlSeconds` 0.
  - HTTP 403 for: create with the wrong prefix; create with a label; get, exec and destroy on the Brain Sprite; relabelling the template; creating a grant; minting a child.
  - The list shows only the prefix.
- **Fork.** The Brain token forked the template checkpoint, and the fork carried the Sandbox label (`spritesCreated` 0 → 1).
  - From the Brain over the internal network, `sshd--<fork>.sprite.internal:2222/healthz` answered 200; an unlabelled Sprite with the same service answered `000` (refused).
  - The `sshd` service here was a stand-in HTTP listener. Real sshd over the grant is ticket 63's evidence.
- **Rotation.**
  - A client on `layerReloading` read a token file and polled `tokens/self` every 200 ms across a rotation: 36 OK, 0 failed, 2 distinct tokens.
  - A first run without a grace period saw 1 failure: an in-flight call raced the revocation. That is why the grace was added.
  - The Brain-file rotation installed at mode 600, and the old Brain token then got `tokens/self` 401.
- **Relay token.**
  - `<brain URL>/healthz` answered 200 (401 with no token).
  - Another Sprite's URL answered 401.
  - Exec and get on the Brain answered 403.
  - After rotation the old token got 401 on the Brain URL and on `tokens/self`.
- **Cleanup.** Every run destroyed all its Sprites, the grant and its tokens (6 minted, 0 still valid). A final org listing showed 0 Sprites and 0 grants. No Sprites 1 resource and no production Worker was touched, and no token was printed.

**UNVERIFIED.**
- **"The Worker relays to the Brain with the proxy-only token."** The Worker was not deployed, at the User's instruction. The token was checked against a disposable Brain's private URL directly, and the Worker's tests show the relay sends only `BRAIN_RELAY_TOKEN`.
- **`--worker` and `--keychain` installs.** The Cloudflare API call and `fnox set` have not been run live.
- **The `sprites-admin` environment and its secrets** don't exist yet, so the workflow has never run.

**Open.**
- Ticket 66 must prepare `sbx-template` and fork it. Until then, Project creation on Sprites 2 with a restricted token makes Sandboxes that `connect` refuses.
- Ticket 67 must create the Sprites 2 Brain and run `setup`/`rotate`.
- The production Worker (Sprites 1 Brain) needs `BRAIN_RELAY_TOKEN` set before its next deploy.
- `@fly/sprites` CRUD errors carry no API code (`denied:upstream`), so the evidence uses raw HTTP statuses.


### 2026-12-09: deployed with the dogfood move (ticket 67)

- **Production.** `rotate relay --keychain` minted the relay child. It checked `/healthz` 200 through the new Brain's URL and installed the token in the keychain item. `infra:deploy` then put it in the Worker as `BRAIN_RELAY_TOKEN` and unbound `BRAIN_SPRITE_TOKEN` (version `cf7bd092-4846-4e99-9676-e64ed27a5e25`).
- **Not live-tested.** `--worker` was not used: there was no Cloudflare API token, only wrangler OAuth.
- **Relay code with that token**, run locally against the real Sprites 2 Brain, relayed `/api/info` with 200.
- **The deployed Worker behind Access is still UNVERIFIED.** The operator's Mac has no working Cloudflare One client, so the phone check in ticket 67 closes the "Worker relays…" box.
- **CI.** `sprites-admin` exists (branch policy `main`, secret `SPRITES2_ROOT_TOKEN`, variables `SPRITES_BRAIN`/`SPRITES_BRAIN_TOKEN_FILE`). Run [48342979188](https://github.com/alessandrojcm/opencode-durable-objects/actions/runs/48342979188) rotated the Brain token and revoked the old one, and the Brain kept working.
- **The `--keychain` install worked live.** `fnox set` also rewrote the `BRAIN_RELAY_TOKEN` line's spacing in `fnox.toml`; that change was discarded.
