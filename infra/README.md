# Production Cloudflare infrastructure

Alchemy and `@alchemy.run/cloudflare` are pinned at the workspace root (`2.0.0-beta.84`) and Node/pnpm are
pinned by mise. This directory owns the production-only Alchemy stack in
[`../alchemy.run.ts`](../alchemy.run.ts): the gateway Worker and PWA static
assets, its custom domain, Access identity providers/policies/application, and
Worker bindings. Sprites are runtime infrastructure and are not managed by
Alchemy.

For an operator-managed persistent Brain and one self-development Sandbox, use
the [dogfood bootstrap](../tooling/dogfood/README.md). It has separate plan/apply/
verify commands, explicit ownership markers, private SSH/credential files and no
destructive cleanup. It does not add Sprites to Alchemy or change the production
gateway's backend binding.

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

On 2026-10-28 the operator dogfood bootstrap provisioned persistent
`brain-dogfood` and `sbx-dogfood` in `alessandro-cuppari`. They are intentionally
retained for SSH/TUI self-development, not temporary acceptance fixtures. The
Brain runs the emitted runtime; `/projects/remote-opencode` is checked out only
on the Sandbox. Operator keys/state are local in ignored `.dogfood/`. Cloudflare
bindings and Connector grants were not changed, so these Sprites do not restore
the PWA's backend. See the [bootstrap evidence and limits](../tooling/dogfood/README.md).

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
the persistent `https://brain-dogfood-xmsi.sprites.app` and sent that Brain's own password,
read from `~/.config/remote-opencode-dogfood/brain-password` on the Sprite. The keychain
`BRAIN_PASSWORD` is a different, older value, so do not redeploy from it alone.
`BRAIN_SPRITE_TOKEN`, Access, PIN, the policies and the empty `BRAIN_SPRITE_NAME` were noop.
`/api/oc/api/info`, Project and Session listing and the live Session view then worked through
Access from a browser. The ignored root `.env` now names the dogfood origin; still pass `BRAIN_PASSWORD` from the Sprite. Model-provider credentials on the dogfood Brain
are separate and were failing at the time.

## Provisioning inputs

Copy [`infra/.env.example`](.env.example) to the ignored root `.env` and fill
these values. Use `fnox` or another secret provider instead of `.env` if that
is your established local workflow. Never commit the populated file.

| Input                                                    | Source / handling                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Cloudflare credentials                                   | Prefer `mise exec -- pnpm exec alchemy profile edit --add Cloudflare`. The Cloudflare profile stores deployment credentials locally. CI uses `CLOUDFLARE_ACCOUNT_ID` plus `CLOUDFLARE_API_TOKEN`.                                                                                                                                                                  |
| `CLOUDFLARE_ZONE_ID`                                     | The ID of the already-existing `alessandrojcm.dev` zone in the same Cloudflare account/profile. Alchemy attaches the Worker custom domain to this exact zone; the stack does not create or adopt a Zone resource.                                                                                                                                                  |
| `ACCESS_TEAM_DOMAIN`                                     | Read the current Zero Trust team auth domain in Cloudflare, e.g. `team-name.cloudflareaccess.com`. Do not assume the historical `spring-surf-cc23` value is still active.                                                                                                                                                                                          |
| `ACCESS_ORGANIZATION_NAME`                               | Read the current Zero Trust Organization display name before deploying. The singleton Organization provider otherwise defaults its desired name to the team domain. Supply the current value to preserve it while setting the global session lifetime.                                                                                                             |
| `ACCESS_OWNER_EMAIL`                                     | The one exact email allowed by both login policies. No wildcard/domain-wide access is granted.                                                                                                                                                                                                                                                                     |
| `ACCESS_GITHUB_IDP_ID`                                   | Existing mode. The ID (UUID) of a GitHub IdP already configured in this account's Zero Trust organization; read it from the IdP list and confirm its type is `github`. The GitHub owner policy requires this exact login-method ID. The stack declares no GitHub IdP, never reads its OAuth secret and cannot update or delete it. An empty value counts as unset. |
| `ACCESS_GITHUB_CLIENT_ID`, `ACCESS_GITHUB_CLIENT_SECRET` | Managed (bootstrap) mode, read only when `ACCESS_GITHUB_IDP_ID` is unset. OAuth credentials for a GitHub OAuth App configured for Cloudflare Access. Register the callback `https://<ACCESS_TEAM_DOMAIN>/cdn-cgi/access/callback`; this is not the product's `/oauth/callback`. The client secret is read as a redacted Alchemy config value.                      |
| `BRAIN_ORIGIN`                                           | Private Brain Sprite URL, exactly `https://<name>.sprites.app` with no path. The stack validates the scheme/host.                                                                                                                                                                                                                                                  |
| `BRAIN_SPRITE_NAME`                                      | Optional exact Sprite API name beginning `brain-`, not a name inferred from the URL hostname. Enables dedicated out-of-band Config repo recovery using the existing Brain credential. Install the fixed recovery scripts first; see [Brain recovery](../brain/README.md). Omission disables that operation without affecting the gateway.                          |
| `BRAIN_SPRITE_TOKEN`, `BRAIN_PASSWORD`                   | Brain Sprite bearer token and OpenCode password. They are redacted Worker secret bindings and are never stack outputs. Prefer a prefix-restricted token; the current deployment's approved reuse is described below.                                                                                                                                               |

Before the first apply, confirm the Alchemy profile's active account ID and
that it owns both the supplied zone and the Access Organization. Do not rely on
historical account identifiers. The Access Organization is an account
singleton that Alchemy adopts on first reconciliation, so this is a
read-before-write step: read the current Organization name/team domain and
inspect the generated plan before allowing the stack to update the global
one-month session setting. Alchemy's Organization resource updates only
declared values; omitted settings are not managed. The explicit current name
prevents an unintended display-name change.
In existing mode the GitHub IdP stays outside Alchemy state: the stack only
places its ID in the GitHub owner policy, so a destroy deletes that policy but
never the IdP. Alchemy does not look the ID up; confirm it before planning and
check the planned policy's `loginMethod` ID. In managed mode the stack creates
a GitHub IdP named `OpenCode GitHub` to avoid taking over an unrelated
account-wide `GitHub` integration, and destroying the stack deletes it. PIN (`onetimepin`) is an account singleton
that other Access applications may already use. The stack declares it without a
name, so Alchemy adopts an existing PIN provider with its observed display name
(it creates one only if none exists), and with `RemovalPolicy.retain()`, so
removing the declaration or destroying the stack drops it from Alchemy state
without calling the provider's delete. Adoption still needs approval: inspect
the plan for it before applying. The resource-plan test checks both the
declaration and that a destroy never deletes it. Whether the account's PIN
provider is shared is not verified here.

Changing an already-deployed stack from managed to existing mode removes the
managed `GitHub` declaration. Alchemy then plans to delete the formerly owned
`OpenCode GitHub` IdP; referencing an external ID does not transfer ownership of
the old resource. Review that deletion explicitly before applying a mode
change. A first deployment in existing mode has no old managed IdP to remove.

`APP_ORIGIN` in `stack.ts` is the one public origin; the custom domain and the
Access destinations derive from it. It is not a Worker binding. `BRAIN_ORIGIN`
is validated with the same `privateSpriteOrigin` predicate the Worker uses.

The GitHub IdP client credentials and Brain credentials are independent of the
Cloudflare API token. Do not put Cloudflare API credentials in Worker bindings.
In managed mode, the pinned IdP provider requires a plain-string OAuth client secret in its
private deployment props/state. Treat Alchemy state and detailed property
plans as secret-bearing; do not paste `--detailed` output or publish it to CI
logs. Brain credentials remain redacted Worker secret bindings.

Use separate restricted Sprite runtime tokens: `BRAIN_SPRITE_TOKEN` reaches
only the Brain's name prefix and belongs in the Worker secret binding;
`SANDBOX_SPRITE_TOKEN` reaches only the provisioned Sandbox prefix and belongs
on the Brain for its SSH `sprite proxy` transport. Keep the provisioning org
token local. The fixture prefixes are `brain-remote-opencode` and
`sbx-gateway-fixture`. Mint restricted tokens in the Sprite dashboard with the
lowest accepted creation cap and an expiry; rotation is manual. A prefix token
also allows exec and destroy within that prefix, not just HTTP or proxy access.
Store both through fnox/keychain, then verify their matching-host access and
opposite-host rejection before injection. Sandboxes receive neither token.

For the initial deployment, the User explicitly approved reusing the existing
broad `SPRITE_TOKEN` on 2026-10-22. The fnox names `BRAIN_SPRITE_TOKEN` and
`SANDBOX_SPRITE_TOKEN` therefore reference that same existing keychain item;
their names do not imply separate restrictions. The Worker can reach both
hosts, and the Brain's proxy credential can reach the Brain too. This is an
accepted deployment exception, not proof of prefix isolation. The Brain reads
its proxy token from a private `0600` file, its Sprite Service metadata contains
only file paths, and the Sandbox receives no Sprite token. Switching those
fnox references to separately restricted tokens remains the narrower option.

## Commands

Build the PWA/Worker output first; Alchemy uploads the already-built files from
`worker/dist/client` and `worker/dist/remote_opencode/index.js`:

```sh
mise exec -- pnpm run build
mise exec -- pnpm run infra:plan
mise exec -- pnpm run infra:deploy
```

When secrets are stored in fnox rather than `.env`, inject them into the same
production commands without printing their values:

```sh
mise exec -- fnox --no-daemon --non-interactive exec -- pnpm run infra:plan
mise exec -- fnox --no-daemon --non-interactive exec -- pnpm run infra:deploy
```

`infra:plan` does not apply the declared product resources, but the Cloudflare
state backend can prompt to bootstrap/upgrade its shared state Worker, or resume
an unfinished bootstrap. Treat those as real infrastructure changes and review
them separately; do not accept an unexpected state-store apply as a "read-only"
probe. Review the
Access Organization session/name change, custom domain, Access path
destinations, and `workers.dev` disablement in its output before deployment.
`infra:deploy` is the only deployment command documented here and always uses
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
One Access Application
protects only `/api/*` and `/auth/login`; the static shell and `/oauth/*`
callback path remain outside Access. `/oauth/callback` remains reserved for
ticket 40 and is not implemented by this infrastructure slice. The Worker
still must enforce JWT verification and return fetch-friendly `401` responses
on expired sessions; infrastructure does not replace that runtime check.

The static asset configuration keeps SPA deep-link fallback, matching the
existing Wrangler config, while `/api/*`, `/auth/*` and `/oauth/*` run through
the Worker first so fallback HTML cannot answer gateway or callback requests.
Automatic fetch tracing is disabled intentionally: Cloudflare's documented
`url.full`/`url.query` span attributes would retain OpenCode's `auth_token`.
Logs remain enabled, but automatic invocation logs are off too. The gateway
does not log request URLs, headers, bodies, or upstream error messages. Do not
enable URL-bearing observability until that credential path can be redacted.
Alchemy `2.0.0-beta.83` cannot plan Access `allowedIdps` when their values are
outputs of IdP resources (it coerces the output array to `.name`). The app
therefore leaves the chooser's account-level IdP list unmanaged; its two
reusable allow policies require the exact owner email **and** the matching
GitHub/PIN login-method ID. Other IdPs may appear in the login chooser but do
not satisfy either allow policy and cannot authorize a request. The resource
plan test guards these conditions. Revisit `allowedIdps` after the pinned
Alchemy version can plan that output array.

The resource-plan test builds a scratch Alchemy plan from these same resource
declarations and never applies it:

```sh
mise exec -- pnpm exec vp test run tooling/test/infra.test.ts
```
