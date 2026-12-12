# Production Cloudflare infrastructure

Alchemy and `@alchemy.run/cloudflare` are pinned at the workspace root (`2.0.0-beta.87`) and Node/pnpm are
pinned by mise. This directory owns the production-only Alchemy stack in
[`../alchemy.run.ts`](../alchemy.run.ts): the relay Worker ([ADR 0005](../docs/adr/0005-stock-opencode-clients-through-cloudflare-one.md)), its custom domain, the
Access organization's Cloudflare One settings, the device-enrollment and relay Access applications
and their policies, and Worker bindings. Sprites are runtime infrastructure and are not managed by
Alchemy.

Alchemy beta.86 and later declare an `effect` peer of `^4.1.4`, while the workspace pins Effect
4.1.0 to OpenCode's release; pnpm reports the peer mismatch. The stack's plan test, typecheck and
product verification pass with 4.1.0. Revisit when the OpenCode pin moves Effect.

The same stack owns the Brain: its Sprite, Sprites tokens, password, host setup and runtime
release ([`infra/brain.ts`](brain.ts), [deployment](../tooling/deploy/README.md), ticket 73). The
Worker's `BRAIN_ORIGIN`, `BRAIN_RELAY_TOKEN` and `BRAIN_PASSWORD` are those resources' outputs, so
nothing is copied between them. CI runs `alchemy deploy` on every push to `main` and monthly.

There is deliberately no staging Alchemy stack. The stack refuses any stage
other than `production`; do not add a stage to get a preview environment. Local
gateway development uses the existing Worker Vite setup, which continues to
verify signed local JWTs. It does not use `alchemy dev` to bypass production
Access/JWT verification.

## Current deployment state

Ticket 34's Session PWA and live-state acceptance completed on 2026-10-26.
The production Worker/PWA at `https://opencode.alessandrojcm.dev` remains
deployed, with Access resources unchanged. The User-authorized temporary
Sprites `brain-session34` and `sbx-session34` were then destroyed; `sprite list`
confirmed neither remains. Ticket 33's earlier fixtures were also destroyed.
No Brain is currently connected to this gateway. `BRAIN_ORIGIN` names the deleted
`https://brain-session34-xmsi.sprites.app` fixture, so relayed Brain API calls
are unavailable until a replacement runtime is provisioned and its binding
and credentials updated. The custom domain, Access configuration and shared
Alchemy state backend remain. Worker `/api/healthz` checks only the gateway,
not a live Brain. See [ticket 34](../.scratch/remote-opencode/issues/34-session-pwa-and-live-state.md)
for browser, Task-hold, shell-cache and deterministic real-turn evidence.

On 2026-10-28 the operator deployment bootstrap provisioned a persistent Brain and
Sandbox pair in the Sprites 1 org `alessandro-cuppari` (destroyed on 2026-12-10) for SSH/TUI
self-development. The Brain ran the emitted runtime; `/projects/remote-opencode` was checked out
only on the Sandbox. Cloudflare bindings and Connector grants were not changed, so that pair did
not restore the PWA's backend. See the [bootstrap evidence and limits](../tooling/deploy/README.md).

On 2026-11-05 ticket 35's deployed acceptance made two User-approved Gateway
writes (`alchemy deploy --stage production` from reviewed plans): a test deploy
pointing `BRAIN_ORIGIN` at a temporary live35 Brain, then a restore deploy. The
current production Worker version is `5588c506-3447-4272-9294-0776c3795a22`:
the **new build** is retained, and `BRAIN_ORIGIN` again names the deleted
`https://brain-session34-xmsi.sprites.app` origin, so there is still no
connected Brain. `BRAIN_PASSWORD` and `BRAIN_SPRITE_TOKEN` were re-sent from the
known keychain items; they are write-only, so the previous secret values are not
claimed to be restored. `BRAIN_SPRITE_NAME` now exists as an empty binding, so
the out-of-band Config recovery endpoint stays disabled. Access, the Organization, IdPs, policies, DNS/custom
domain and certificates were unchanged; no Wrangler rollback was used. The three
owned live35 Sprites were destroyed. That run's terminal and viewport evidence
used desktop-Chromium phone-sized viewports, not a physical phone or iOS
(ticket 49), and the known `fs.list` directory-symlink finding in ticket 35 is
unchanged. See the [live 35 evidence](../.scratch/remote-opencode/research/live-35-20261105.md).

On 2026-11-11 a User-approved production deploy (`alchemy deploy --stage production`,
reviewed plan: the Gateway alone updated) shipped the current build. It pointed `BRAIN_ORIGIN` at
that persistent Sprites 1 Brain and sent that Brain's own password,
read from `~/.config/remote-opencode/brain-password` on the Sprite. The keychain
`BRAIN_PASSWORD` is a different, older value, so do not redeploy from it alone.
`BRAIN_SPRITE_TOKEN`, Access, PIN, the policies and the empty `BRAIN_SPRITE_NAME` were noop.
`/api/oc/api/info`, Project and Session listing and the live Session view then worked through
Access from a browser. The ignored root `.env` now names the deployment origin; still pass `BRAIN_PASSWORD` from the Sprite. Model-provider credentials on the deployed Brain
are separate and were failing at the time.

On 2026-12-07 a User-approved production deploy (ticket 56) replaced the PWA gateway with
the relay. The `Gateway` Worker ran the relay build against the Sprites 1 Brain
with that Brain's own password; `BRAIN_SPRITE_NAME` stays empty, so recovery is still disabled.
`GatewayAccess` now covers the whole hostname with the owner email + Gateway posture policy;
the stack adopted the account's `warp` enrollment app (`e3e7b48a…`) and gave it the GitHub
enrollment policy; `PinOwner` was deleted and the PIN IdP dropped from state, not deleted. The
first apply failed on `GatewayAccess` because Alchemy kept the stored `domain` (`…/api/*`), which
Cloudflare rejects when it is not a destination; the stack now declares `domain` with the
destination. The Organization update left `cache_device_posture` and strict service-token auth on.
Without the Cloudflare One client every path answers with Access's 403.

On 2026-12-09 a User-approved production deploy (ticket 67) moved the relay to the Sprites 2
Brain. The reviewed plan updated only `Gateway`:

- `BRAIN_ORIGIN` named the first Sprites 2 Brain (org `alessandro-cuppari-sprites-2`), since
  replaced by `brain-main`.
- `BRAIN_PASSWORD` was that Brain's own password.
- `BRAIN_RELAY_TOKEN` was created: the proxy-only child from `rotate relay --keychain`.
- `BRAIN_SPRITE_TOKEN` was unbound.
- Access, the Organization and the policies were noop.

That Worker version was `cf7bd092-4846-4e99-9676-e64ed27a5e25`. The Sprites 1 Brain the previous
version served was destroyed on 2026-12-10, so there is no rollback to it
([ticket 67](../.scratch/remote-opencode/issues/67-dogfood-on-sprites-2.md)). No root `.env`
existed. The non-secret inputs came from Alchemy state:

- `alchemy state cat RemoteOpenCode/production/<resource>` gives the zone, team domain and
  organization name, the owner email, the GitHub IdP ID (`GitHubOwner`) and the posture rule ID
  (`OwnerThroughCloudflareOne`).
- The secrets came from fnox and the Brain's password file.

On 2026-12-10 Config recovery was removed ([spec §5](../.scratch/remote-opencode/spec.md)), and
with it the Worker's `/api/recovery/config` route and the stack's `BRAIN_SPRITE_NAME` and
`BRAIN_SPRITE_TOKEN` inputs. The Worker holds no Sprites token beyond the proxy-only relay token.

On 2026-12-11 the User replaced the deployment pair with a fresh one, carrying nothing over
(no provider auth, sessions, Projects or Secrets). `deploy:apply` created `brain-main` and
`sbx-main` from the pinned base image; the previous pair was then destroyed. A User-approved
production deploy repointed the relay; its plan updated only `Gateway`:

- `BRAIN_ORIGIN` is `https://brain-main-b7mrd.sprites.app`.
- `BRAIN_PASSWORD` is `brain-main`'s own password (also in the keychain).
- `BRAIN_RELAY_TOKEN` is a new proxy-only child for `brain-main` (`rotate relay --keychain`;
  `infra:deploy` installed it, so `--worker` was not needed). The previous one was revoked.
- `BRAIN_SPRITE_NAME` is unbound, which also removed the Config recovery route.
- Access, the Organization and the policies are noop.

The Worker version is `00d3d8f8-2ffe-4c86-94f2-35fdd62b72b9`; the inputs came from Alchemy state
and fnox as above. `alchemy deploy` needs `--yes` when it has no terminal to confirm in.

On 2026-12-12 (ticket 73) the stack took over the Brain. Both previous tokens were revoked (and
confirmed refused), `brain-main` and `sbx-main` were destroyed, and a local `alchemy deploy`
created `brain-main` again from the pinned base image with a generated password, new Brain and
relay tokens, host setup, the agents-config sync and the release, then updated `Gateway`'s
password and relay token (`BRAIN_ORIGIN` kept its value). The first run failed only because the
relay token was minted before its Sprite existed; it now waits for the Sprite, and the rerun
succeeded. A plan afterwards showed no changes. There is no fixed Sandbox any more, and the Brain
starts empty: provider logins have to be redone. The `sprites-admin` environment now holds the
root token, `ACCESS_OWNER_EMAIL` (a secret, so public logs mask it) and the non-secret stack
inputs; it still needs `CLOUDFLARE_API_TOKEN` before CI can deploy.

## Provisioning inputs

Copy [`infra/.env.example`](.env.example) to the ignored root `.env` and fill
these values. Use `fnox` or another secret provider instead of `.env` if that
is your established local workflow. Never commit the populated file.

| Input                                                    | Source / handling                                                                                                                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cloudflare credentials                                   | Prefer `mise exec -- pnpm exec alchemy profile edit --add Cloudflare`. The Cloudflare profile stores deployment credentials locally. CI uses `CLOUDFLARE_ACCOUNT_ID` plus `CLOUDFLARE_API_TOKEN`.                                                                                                                                                                       |
| `CLOUDFLARE_ZONE_ID`                                     | The ID of the already-existing `alessandrojcm.dev` zone in the same Cloudflare account/profile. Alchemy attaches the Worker custom domain to this exact zone; the stack does not create or adopt a Zone resource.                                                                                                                                                       |
| `ACCESS_TEAM_DOMAIN`                                     | Read the current Zero Trust team auth domain in Cloudflare, e.g. `team-name.cloudflareaccess.com`. Do not assume the historical `spring-surf-cc23` value is still active.                                                                                                                                                                                               |
| `ACCESS_ORGANIZATION_NAME`                               | Read the current Zero Trust Organization display name before deploying. The singleton Organization provider otherwise defaults its desired name to the team domain. Supply the current value to preserve it while setting the global session lifetime.                                                                                                                  |
| `ACCESS_OWNER_EMAIL`                                     | The one exact email allowed by both policies (device enrollment and relay). No wildcard/domain-wide access is granted.                                                                                                                                                                                                                                                  |
| `ACCESS_GITHUB_IDP_ID`                                   | Existing mode. The ID (UUID) of a GitHub IdP already configured in this account's Zero Trust organization; read it from the IdP list and confirm its type is `github`. The device-enrollment policy requires this exact login-method ID. The stack declares no GitHub IdP, never reads its OAuth secret and cannot update or delete it. An empty value counts as unset. |
| `ACCESS_GATEWAY_POSTURE_ID`                              | The ID (UUID) of the existing Gateway device posture rule (Zero Trust → Reusable components → Posture checks), which passes when traffic arrives through the Cloudflare One client. The relay's Access policy requires it; the stack never declares, changes or deletes it.                                                                                             |
| `ACCESS_GITHUB_CLIENT_ID`, `ACCESS_GITHUB_CLIENT_SECRET` | Managed (bootstrap) mode, read only when `ACCESS_GITHUB_IDP_ID` is unset. OAuth credentials for a GitHub OAuth App configured for Cloudflare Access. Register the callback `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/callback`; this is not the product's `/oauth/callback`. The client secret is read as a redacted Alchemy config value.                           |
| `SPRITES2_ROOT_TOKEN` / `SPRITES2_TOKEN`                 | The Sprites 2 root token (CI secret / operator fnox). The stack creates the Brain Sprite and mints its tokens with it; it never reaches a Sprite or the Worker. Every Alchemy command on this stack needs it, `alchemy state` included.                                                                                                                                 |

Before the first apply, confirm the Alchemy profile's active account ID and
that it owns both the supplied zone and the Access Organization. Do not rely on
historical account identifiers. The Access Organization is an account
singleton that Alchemy adopts on first reconciliation, so this is a
read-before-write step: read the current Organization name/team domain and
inspect the generated plan before applying. Since beta.86 Alchemy's Organization
update sends the **whole** settings body: undeclared toggles (UI read-only,
auto-redirect, deny-unmatched requests, end-user app creation, MFA for all apps,
strict service-token auth, service-token inactivity) are sent as their defaults,
so the plan must show them already at those defaults. The explicit current name
prevents an unintended display-name change. The stack turns on Cloudflare One
authentication (`allowAuthenticateViaWarp`, 720-hour sessions, 401 for
non-browser requests); per the Access API this applies to **every** Access app in
the account that does not opt out, not only the relay. Alchemy's Application
resource has no per-app opt-out.

The device-enrollment (`warp`) application is an account singleton: Alchemy adopts
an existing one on first reconciliation and replaces its policies with the stack's
GitHub enrollment policy. The relay application protects the whole hostname with
the owner email plus the Gateway posture rule; there is no login method on it, and
GitHub is only the enrollment login.

In existing mode the GitHub IdP stays outside Alchemy state: the stack only
places its ID in the enrollment policy, so a destroy deletes that policy but
never the IdP. Alchemy does not look the ID up; confirm it before planning and
check the planned policy's `loginMethod` ID. In managed mode the stack creates
a GitHub IdP named `OpenCode GitHub` to avoid taking over an unrelated
account-wide `GitHub` integration, and destroying the stack deletes it. The
account's one-time PIN provider is no longer declared; it was declared with
`RemovalPolicy.retain()`, so the next deploy drops it from Alchemy state without
deleting it.

Changing an already-deployed stack from managed to existing mode removes the
managed `GitHub` declaration. Alchemy then plans to delete the formerly owned
`OpenCode GitHub` IdP; referencing an external ID does not transfer ownership of
the old resource. Review that deletion explicitly before applying a mode
change. A first deployment in existing mode has no old managed IdP to remove.

`APP_ORIGIN` in `stack.ts` is the one public origin; the custom domain and the
Access destinations derive from it. It is not a Worker binding. The Brain Sprite's
URL is validated with the same `privateSpriteOrigin` predicate the Worker uses.

The GitHub IdP client credentials and Brain credentials are independent of the
Cloudflare API token. Do not put Cloudflare API credentials in Worker bindings.
In managed mode, the pinned IdP provider requires a plain-string OAuth client secret in its
private deployment props/state. Treat Alchemy state and detailed property
plans as secret-bearing; do not paste `--detailed` output or publish it to CI
logs. Alchemy state also holds the Brain password and both Sprites child tokens (the User's
decision of 2026-12-12); the state store encrypts them at rest. Brain credentials remain
redacted Worker secret bindings.

The Brain reads its token from a private `0600` file, its Sprite Service metadata
holds only file paths, and Sandboxes receive no Sprite token.

## Sprites 2 tokens

On Sprites 2 (ticket 64) each holder gets a child of the root token
([evidence](../.scratch/remote-opencode/research/sprites-2-spike.md#5-scoped-tokens)):

| Holder | Where                                                                                               | Restrictions                                                                                                                                                                                                       |
| ------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Root   | Operator keychain (`SPRITES2_TOKEN`) and the `sprites-admin` CI environment (`SPRITES2_ROOT_TOKEN`) | None. Never on the Brain, never in the Worker.                                                                                                                                                                     |
| Brain  | `BRAIN_SANDBOX_TOKEN_FILE` on the Brain Sprite (`0600`)                                             | `name_prefix: sbx-`, `max_sprites` 1000, actions `read, create, fork, checkpoint, exec, fs, services, start, stop, update, destroy`. Cannot label Sprites, create grants, reach the Brain Sprite or mint children. |
| Relay  | Worker secret `BRAIN_RELAY_TOKEN`                                                                   | `{"<brain>": ["proxy"]}`: opens the Brain's private URL only; 401 on other Sprites' URLs, 403 on exec.                                                                                                             |

Both children are `SpriteToken` resources in the stack. They live 90 days and are replaced
(minted, installed in the Brain's token file or the Worker, then the old one revoked) once within
45 days of expiry (more than the longest gap between monthly runs), so the Deploy workflow's monthly run keeps them valid without anyone rotating
by hand. A minted token that `tokens/self` refuses is revoked again and never handed on. Children
die with their parent, so replacing the root token means a full redeploy. The root token is the
one that may label Sprites and make grants; the Brain relies on them but cannot make them (see
[Brain provisioning](../brain/README.md#projects-and-blueprint-builds)).

`node tooling/sprites-tokens.ts setup` (also `pnpm run sprites:tokens setup`) makes, idempotently,
the org sshd grant, the Brain's label and the labelled template `sbx-template`. The stack runs it
for every new Brain; run it by hand after destroying the template:

```sh
mise exec -- fnox --no-daemon exec -- env SPRITES_BRAIN=brain-main node tooling/sprites-tokens.ts setup
```

**CI.** `.github/workflows/deploy-brain.yml` (the Deploy workflow) runs in the GitHub environment
`sprites-admin`, which is limited to the `main` deployment branch. Only its deploy step sees the
environment's secrets. See [deploying](../tooling/deploy/README.md#deploying) for what it holds.

## Base image

The Brain and Sandbox Sprites are meant to start from the base image (`images/base/`, ticket
[71](../.scratch/remote-opencode/issues/71-base-image.md)), pinned once in
`contracts/src/base-image.ts` ([bumping it](../images/base/README.md#ci-and-the-pin)). The root
token creates both from it: `sprites-tokens.ts setup` the template, the stack's `Sprite` resource
the Brain. A Sprite's image is fixed at creation, so a new pin changes nothing that exists.

**The Sandbox template.** Sandboxes are forks of `sbx-template`, so moving it moves every new
Sandbox; existing Sandboxes keep their image. An old template keeps working: `templateSetup`
installs whatever its image lacks. To move it (no Project is affected, but no Sandbox can be
created while it is missing):

1. `sprite destroy -o <org> sbx-template` (root token). This deletes its checkpoints too.
2. `sprites-tokens.ts setup`: it creates the template from the pin, with the Sandbox label.
3. The next Project creation builds and checkpoints the template (about 10 s on the image).

**The Brain (needs the User's go-ahead).** A Sprite's image is fixed at creation, so `brain-main`
can't change image in place. To move it, export provider auth if it should be kept (`auth export`,
[deployment README](../tooling/deploy/README.md#explicit-provider-auth-transfer)), destroy
`brain-main` and rerun the Deploy workflow. The stack recreates it from the pin with new tokens and
points the Worker at it. Sessions and Projects on the old Brain are lost unless a Brain backup is
restored.

`sbx-template` is still on the stock Sprites image (setup reported it on 2026-12-12); move it as
above when convenient.

## Commands

Build the Worker output first; Alchemy uploads the already-built
`worker/dist/remote_opencode/index.js`:

```sh
mise exec -- pnpm run build
mise exec -- pnpm run infra:plan
mise exec -- pnpm run infra:deploy
```

When secrets are stored in fnox rather than `.env`, inject them into the same
production commands without printing their values:

```sh
mise exec -- fnox --no-daemon --non-interactive exec -- pnpm run infra:plan
mise exec -- fnox --no-daemon --non-interactive exec -- pnpm run infra:deploy --yes
```

`infra:plan` does not apply the declared product resources, but the Cloudflare
state backend can prompt to bootstrap/upgrade its shared state Worker, or resume
an unfinished bootstrap. Treat those as real infrastructure changes and review
them separately; do not accept an unexpected state-store apply as a "read-only"
probe. Review the
Access Organization session/name change, custom domain, Access path
destinations, and `workers.dev` disablement in its output before deployment.
`infra:deploy` (CI's Deploy workflow runs the same `alchemy deploy`) always uses
the `production` stage. Both commands use the active Alchemy Cloudflare profile
and the local `.env` / configured secret provider.

On a new account/profile, bootstrap the shared state backend explicitly before
planning product resources:

```sh
mise exec -- pnpm exec alchemy provider cloudflare bootstrap --profile default --no-input
```

This is a real infrastructure apply: it provisions `alchemy-state-store`, its
Durable Object, the account Secrets Store (adopting one if present), and the
named authentication/encryption secrets. It stores sensitive local state-store
credentials in the Alchemy profile. In beta.83, `alchemy plan --no-input` cannot
approve this first bootstrap and `plan` has no `--yes` flag; the separate
bootstrap command handles it without an interactive confirmation. Omit
`--force` when adopting an existing store. Review this shared infrastructure
separately from the production gateway plan, and keep its state/credentials
private. Do not tear it down as gateway cleanup.

For local gateway development and signed test JWTs, use the Worker's existing
dev server rather than Alchemy:

```sh
mise exec -- pnpm --filter @remote-opencode/worker dev
```

The Worker bundle's Access audience/team-domain bindings come from the actual
Access Application and Organization resource outputs; the Organization's
team auth domain is rendered as the `https://` issuer expected by the Worker.
The relay Access application protects every path on the hostname, `/` included.
The Worker still verifies the assertion and the OpenCode credential on every
request; infrastructure does not replace those runtime checks
([Worker](../worker/README.md)).

Automatic fetch tracing is disabled intentionally: Cloudflare's documented
`url.full`/`url.query` span attributes would retain OpenCode's `auth_token`.
Logs remain enabled, but automatic invocation logs are off too. The relay
logs no query, header, body or upstream error message. Do not enable URL-bearing
observability until that credential path can be redacted.

The resource-plan test builds a scratch Alchemy plan from these same resource
declarations and never applies it:

```sh
mise exec -- pnpm exec vp test run tooling/test/infra.test.ts
```
