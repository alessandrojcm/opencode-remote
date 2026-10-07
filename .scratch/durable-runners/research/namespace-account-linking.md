# Namespace account linking for third-party web apps

## Summary

- **No publicly documented, self-service OAuth/OIDC authorization-code or device-code integration for third-party apps was found.** The public docs describe Namespace's own CLI browser login and workload OIDC federation, not an app registration/consent flow with third-party client IDs and redirect URIs. Treat absence of such a flow as **UNVERIFIED**, not proof that Namespace has no private/partner capability.
- `nsc login` and `devbox login` are first-party interactive browser logins. The CLI prints a `cloud.namespace.so/login/...` URL, and the Devbox CLI stores a user/session credential locally; the documented flow is not an OAuth contract that a web app can redirect to and consume.
- `IssueTenantTokenWithOIDC` is workload federation, not a user-account-linking OAuth grant. Current docs say an OIDC issuer must be registered by Namespace Support, with workspace ID and expected claims/audience. **No self-serve issuer-registration path is documented.**
- A user can create a revocable token with explicit resource/action grants. Default expiry is 24 hours, max 365 days; a membership-scoped `--user` token can be non-expiring, but that option is explicitly long-lived and is not a substitute for a third-party consent flow. Tokens can be listed, refreshed, and revoked.
- A token can be restricted to listed `devbox` actions (`create`, `list`, `fetch`, `activate`, `expire`, `update`) and/or vault actions. The public permission list has no distinct Devbox `stop` action, so the exact least-privilege grant for stop is **UNVERIFIED**. It does list `vault/object` actions, including `create`, `update`, `delete`, `list`, and `reveal`.
- Namespace's public API schema/Go generated client exposes `TokenService.IssueTenantToken`, which requires a **partner token** and accepts a target tenant, integration-specified `actor_id`, duration, policies, and access grants. This is a possible partner/integration route, but how to obtain partner credentials or enroll as a partner is **UNVERIFIED** in public docs.
- `IssueTenantTokenWithOIDC` similarly creates short-lived tenant credentials from a trusted issuer. Its self-service prerequisites are not met by a generic third-party app unless Namespace trusts that app's issuer; docs route initial issuer registration to Support.
- Vault secrets are workspace-scoped, versioned encrypted objects, creatable through the Vault API/CLI/dashboard. A Devbox spec can reference a secret by ID using `env[].from_secret_id`; docs do not show a blueprint secret-ID reference (blueprint SDK environment is documented as string key/value pairs), so that capability is **UNVERIFIED**.
- Blueprints can be managed through the TypeScript SDK (create/list/get/update/delete); CLI docs say the Devbox CLI cannot manage them. Namespace documents multi-workspace IAM and account memberships, but no generally available reseller/partner onboarding program or OAuth consent integration was established.

## Findings

### 1. Account linking and CLI login

The `nsc login` reference says login opens a browser and asks the user to select a workspace; the sample prints a URL under `https://cloud.namespace.so/login/workspace?id=...`. `devbox auth login` likewise prints a browser URL, waits for authorization, and saves a user credential in the OS config directory. It notes some flows display a verification code, but does not document OAuth authorization-code/device-code parameters, third-party app registration, client credentials, redirect URI registration, scopes, or a consent screen for external apps. The SDK docs explain that `devbox login` creates a user credential containing a session credential; the SDK uses that credential to mint short-lived bearer tokens. This is first-party CLI local-auth behavior, not documented as a web-app linking API.

**Conclusion:** A third-party app cannot rely on a supported public OAuth “Link Namespace” flow based on the sources reviewed. Do not reverse-engineer or reuse the CLI's login URL as an app auth contract. Whether Namespace offers a private integration or partner program is **UNVERIFIED**.

### 2. Tokens, grants, expiry, and revocation

`nsc token create` describes revocable tokens with resource/action grants. Grant JSON has `resource_type`, `resource_id`, and `actions`; grants can be repeated. Example Devbox/API action shape based on the public permission table:

```json
{"resource_type":"devbox","resource_id":"*","actions":["create","list","fetch","activate","expire"]}
```

The documented Devbox permission actions are `activate` (start/resume), `create`, `expire` (delete), `fetch`, `list`, and `update`. Lifecycle docs also expose `devbox stop`, but the permission matrix does not list a separate `stop` action; how that call is authorized is **UNVERIFIED**. Blueprint-specific resource/action grants are not listed in the public permissions page; exact blueprint grant requirements are **UNVERIFIED**.

Token creation defaults to **24 hours**, maximum **365 days**. `--user` binds token to the caller's workspace membership so non-admin members can create tokens scoped to their own permissions; absent `--user`, token creation requires workspace admin. `--no_expiry` overrides expiry only with `--user`. `nsc token list`, `refresh`, and `revoke` are documented; revocation immediately disables use and is irreversible. Refresh extends existing expiry (does not issue a new bearer) and supports up to 365 days. The user-bound no-expiry mode is long-lived; a web app holding that token would be holding a durable credential unless it is rotated/revoked.

The public permission table offers narrower grants (e.g. only Devbox actions). It also defines `vault/object`: `create`, `delete`, `describe`, `list`, `reveal`, `update`. Whether a non-admin Devbox User can create tokens with particular Devbox/vault grants depends on their own permissions; do not assume a Devbox-only grant can also manage vault secrets.

### 3. OIDC workload federation and partner API

The OpenID federation guide explicitly says external OIDC issuers must first be registered by Namespace Support and asks for issuer URL, workspace ID, expected claims and audience. After that, a workspace trust relationship matches issuer/subject and grants; `nsc auth exchange-oidc-token` exchanges the assertion for Namespace credentials. The general API guide names `TokenService.IssueTenantTokenWithOIDC`, which accepts an OIDC token and returns a bearer token. This flow is designed for external workloads; it is not described as user consent or a way to bind an app to each end-user's Namespace account.

**Current public evidence on self-service:** the OpenID guide still says “Contact Namespace Support” for issuer registration. The docs separately describe self-managed workspace trust relationships, but no self-service mechanism to register an issuer was found. Mark self-service registration **UNVERIFIED / not documented**; confirm with Namespace before designing around it. Cloudflare is not among the documented issuer examples/providers and its compatibility is **UNVERIFIED**.

The public generated Go Connect client in `namespacelabs/integrations` documents `TokenService.IssueTenantToken` as requiring a “partner token.” Its request includes `tenant_id`, integration-specified `actor_id`, `duration_secs`, `policies`, and `access` grants; response issues a tenant bearer. This looks like a partner/multi-tenant integration mechanism capable of acting for a target workspace, but the public docs do not explain partner-token acquisition, enrollment, user consent, or eligibility. Those details are **UNVERIFIED**. Generated client also confirms revokable token operations and the API's `TOKEN_SCOPE` vs `TENANT_MEMBERSHIP_SCOPE` token scope variants.

### 4. Vault and blueprints

Namespace describes secrets as belonging to “your workspace's vault.” The API is `VaultService` at the global API endpoint, with API support documented alongside CLI/dashboard management. Secrets are encrypted at rest, versioned, optionally revealable (immutable after creation), and support labels. The public `VaultService` generated Go messages include `CreateObjectRequest` with secret value/revealable/labels and `UpdateObjectRequest` with version concurrency control. Therefore, secret creation via API is supported, not just CLI.

For Devboxes, the Secrets doc shows a Devbox spec with `env` entries such as `name: GITHUB_TOKEN` and `from_secret_id: sec_...`; secret values are explicitly requested and injected at Devbox creation. It gives a separate `ContainerRequest.env_vars[].from_secret_id` example. Blueprints have SDK-managed CRUD and may define environment variables, but the published blueprint definition documents `environment?: Record<string, string>` and does not document `from_secret_id` references. Whether a blueprint can directly reference vault objects is **UNVERIFIED**; avoid claiming it can based only on the Devbox-spec example.

RBAC docs say Vault secret management is an Owner/Admin capability. A Devbox User can create/use/manage their own Devboxes, but workspace-level “Manage Vault Secrets” is not granted to that role. Token grant behavior should still be checked against the caller's actual membership permissions.

### 5. Multi-tenant / partner use

The API reference says IAM is the service family for tenants, tokens, and tenant membership, and says to integrate IAM to create/manage multiple workspaces programmatically. OIDC exchange supports `tenant_id` when an account has access to more than one tenant. The public API includes partner-authenticated tenant-token issuance with an `actor_id` intended to identify the integration's user. This establishes an API-level multi-tenant/partner capability, not a public self-serve SaaS partner onboarding or end-user consent product. No reseller contract, partner registration portal, or delegated-per-user OAuth app docs were found; mark them **UNVERIFIED**.

## Sources

### Namespace official docs / API reference

- [Public API: endpoints and authentication](https://namespace.so/docs/reference/api) — Connect/gRPC endpoints; bearer auth; OIDC and revocable-token options; IAM service family.
- [`nsc login`](https://namespace.so/docs/reference/cli/login) — first-party browser login and workspace selection.
- [`devbox auth`](https://namespace.so/docs/reference/devbox-cli/auth) — browser flow, verification-code note, stored local user credential.
- [TypeScript SDK authentication](https://namespace.so/docs/reference/typescript-sdk/devbox/authentication) — user session credential to short-lived bearer behavior; credential resolution; no direct SDK OIDC exchange.
- [`nsc token create`](https://namespace.so/docs/reference/cli/token-create) — grants, 24h default/365d maximum, `--user`, `--no_expiry`.
- [`nsc token list`](https://namespace.so/docs/reference/cli/token-list), [`refresh`](https://namespace.so/docs/reference/cli/token-refresh), [`revoke`](https://namespace.so/docs/reference/cli/token-revoke) — lifecycle and revocation.
- [Permissions](https://namespace.so/docs/security/permissions) — public resource/action matrix for Devboxes and vault.
- [Workload Federation with OpenID Connect](https://namespace.so/docs/federation/openid) — Support-required issuer registration and OIDC exchange.
- [Workspace Access Controls](https://namespace.so/docs/workspaces/access) — RBAC; Admin/Owner vault management and Devbox User capability.
- [Secrets](https://namespace.so/docs/architecture/storage/secrets) — per-workspace vault, API/CLI/dashboard, create/update, and `from_secret_id` examples.
- [Devbox Blueprints](https://namespace.so/docs/devbox/blueprint) and [TypeScript blueprint API](https://namespace.so/docs/reference/typescript-sdk/devbox/blueprints) — blueprint CRUD and config shape.
- [Devbox lifecycle](https://namespace.so/docs/devbox/lifecycle) — create/stop/start/delete operations.

### Namespace GitHub / generated SDK and API source

- [`namespacelabs/integrations` generated Connect TokenService client](https://github.com/namespacelabs/integrations/blob/main/proto/namespace/cloud/iam/v1beta/iamv1betaconnect/tokens.connect.go) — `IssueTenantToken` partner-token requirement; OIDC and revokable token methods.
- [`namespacelabs/integrations` generated IAM token messages](https://github.com/namespacelabs/integrations/blob/main/proto/namespace/cloud/iam/v1beta/tokens.pb.go) — tenant token actor, duration, policy/access grants; token scope variants.
- [`namespacelabs/integrations` generated Vault messages](https://github.com/namespacelabs/integrations/blob/main/proto/namespace/cloud/vault/v1beta/vault.pb.go) — API create/update/list/delete object request structures.
- [`namespacelabs/integrations` auth/token.go](https://github.com/namespacelabs/integrations/blob/main/auth/token.go) — local user credential/session token refresh and workload/user token resolution.
- [`namespacelabs/typescript-sdk` auth/token.ts](https://github.com/namespacelabs/typescript-sdk/blob/main/src/auth/token.ts) — SDK default/user/workload token loading and session-backed bearer issuance.
- [`namespacelabs/typescript-sdk` Vault client](https://github.com/namespacelabs/typescript-sdk/blob/main/src/api/vault/client.ts) — maintained API client for Vault service.

**Research note:** Exa MCP was not available in this session's tool catalog. I used direct retrieval of Namespace's official Markdown docs and primary Namespace GitHub/generated SDK sources instead. Negative findings (no public OAuth app/consent flow, no documented self-serve partner enrollment) are therefore framed as “not found / unverified,” not proof of nonexistence.

## Addendum (2026-10-07): SDK and CLI source read directly

The first pass read the docs and token-loading code but not the login flow or the TenantService doc comments. Reading them changes the picture.

### CLI sign-in is a polling flow over plain JSON RPC

`foundation/internal/fnapi/signin.go` (the `nsc` CLI):

- `nsl.signin.SigninService/StartLogin`, an **anonymous** call to the IAM endpoint with `{supported_kinds: ["tenant"], tenant_id?, session_duration_secs?}`, returns `{login_id, login_url, kind: "tenant"}`. The user opens `login_url` and picks a workspace.
- `nsl.signin.SigninService/CompleteTenantLogin`, also anonymous, takes `{login_id}` and waits until the user approves. It returns `{tenant_token, tenant_name, session_token}`.
- `IssueTenantTokenFromSession {session_token, token_duration_secs}` then mints short-lived tenant tokens.

This is a device-style flow using `fetch`-able JSON calls, with no localhost callback. A Brain could run it ("Link Namespace" button → show URL → poll). With the resulting tenant token it can call `TokenService.CreateRevokableToken` (needs `{"token/revokable","create"}`), get a narrowly scoped `nsrt_` token with an expiry of up to 1 year, and then discard the session token. **Caveat:** `nsl.signin` is an internal CLI API, not a documented third-party contract; whether Namespace supports this use is **UNVERIFIED**. The in-flight `login_id` must be kept in DO storage to survive eviction.

### Partner/tenant model, without Cloudflare being an OIDC issuer

`typescript-sdk/src/proto/namespace/cloud/iam/v1beta/tenants_pb.ts`, TenantService doc comment:

- A partner can `CreateTenant` or `EnsureTenantForExternalAccount(external_account_id)` (idempotent, one tenant per external id, e.g. `github:<id>`), `IssueTenantToken` with scoped access, `SuspendTenant`, `RemoveTenant`.
- Partner auth is a JWT `iss=<issuer>, sub=<Partner ID>, aud="namespace.so"`, sent as `Authorization: Bearer oidc_<token>`. Trust is set up manually through support@namespace.so. **The documented alternative to a full OIDC provider:** "Namespace can pin static credentials for you": the partner sends an issuer URL and an ES256 public key and receives a `kid`. A Worker can sign such a JWT with an ES256 private key held as a Worker secret, so no Cloudflare OIDC issuer is needed.
- Under this model the operator owns and pays for one Namespace tenant per User, so isolation comes from separate tenants rather than labels. This is the hosted-service shape.

Sources: [foundation `internal/fnapi/signin.go`](https://github.com/namespacelabs/foundation/blob/main/internal/fnapi/signin.go); [typescript-sdk `tenants_pb.ts`](https://github.com/namespacelabs/typescript-sdk/blob/main/src/proto/namespace/cloud/iam/v1beta/tenants_pb.ts) and `tokens_pb.ts` (TokenService `CreateRevokableToken`, `IssueTenantToken`).
