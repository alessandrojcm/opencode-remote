# Confirm Namespace's supported interfaces

Type: task (HITL)
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Before choosing a transport, get answers from Namespace (support or community channel) and gather access. Checklist for the User:

1. Ask whether `private-api.<site>.namespaceapis.com` (DevBoxService) and the `gate.<ingress-domain>` WebSocket gateway are stable, supported interfaces for non-SDK clients (e.g. Cloudflare Workers).
2. Ask whether Namespace can register a Cloudflare-issued OIDC issuer for workload federation, or recommend another Worker-compatible identity.
3. Ask whether persistent volumes can be attached to, or restored into, a *new* Devbox via API.
4. Create a Namespace account/workspace for this experiment (if not already) and mint a scoped, expiring API token for spikes; record where it is stored (never in the repo).

Resolved when the answers and the token location are recorded here.

## Comments

- From [Blueprint definition and authorship](12-blueprint-definition.md): also confirm that Blueprints can be created, listed (filtered by label) and deleted over the public Connect API from `fetch`, and what the RPC names are. Check any Blueprint count limit, whether `devboxes.create` can override `initScript`/env per Devbox when given a Blueprint, and what tools `builtin:default` ships with.
- From [Credential storage and injection](13-credential-storage-and-injection.md): (a) may a third-party web app use the CLI sign-in API `nsl.signin.SigninService/StartLogin` + `CompleteTenantLogin` to link a User's workspace, then `TokenService.CreateRevokableToken` for a scoped token? Is there, or will there be, a proper OAuth or consent flow? (b) What does partner enrolment need (`TenantService`, a pinned ES256 static key instead of an OIDC issuer)? (c) Which grants does the Brain's revocable token need for create/start/stop/delete Devbox and Blueprint CRUD? The public permission list has no `stop` action. Use the Link Namespace flow (or a scoped token) for the spike token in step 4.
- Working notes (claimed session): workspace already exists — `devbox auth check` shows tenant `tenant_fe0p5a0eg7nli` logged in via the `devbox` CLI (0.0.186). `nsc` is not installed locally.
- Docs pass (namespace.so/docs, 2026-10-07) — most of the checklist is answered by public docs; only the workspace-linking questions need Namespace:
  - **Interfaces (1):** "non-SDK client" was the wrong framing. The TypeScript SDK (`@namespacelabs/sdk`) is the supported path and accepts a custom Connect `transport` ([Devbox Client](https://namespace.so/docs/reference/typescript-sdk/devbox/devbox-client)), so lifecycle and Blueprint calls can likely use a fetch-based `@connectrpc/connect-web` transport on workerd. Devbox *connections* (commands, files, terminal) go through `ws`, `ssh2` and `@connectrpc/connect-node` (HTTP/2): Node-only, likely broken on workerd. Whether they run under `nodejs_compat`, or need a replaced transport, is for us to test (Brain-to-Devbox transport), not a support question.
  - **OIDC (2):** custom issuers still need Namespace Support ([OIDC federation](https://namespace.so/docs/federation/openid)). Self-serve `nsc auth trust-relationships add` lists only GCP, fly.io, rwx and Buildkite. Workers have no native OIDC token anyway, so stay on revocable scoped tokens (`nsc token create`). Dropped from the support ask.
  - **Volumes (3):** moot. The map already persists work by WIP push ([Devbox lifecycle policy](11-devbox-lifecycle-policy.md)). Dropped.
  - **Blueprints (4–5):** `client.blueprints` has create/get/list/update/delete by name ([Use blueprints](https://namespace.so/docs/reference/typescript-sdk/devbox/blueprints)). `list` takes only cursor/limit/orderBy, so there's **no label filter**: filter client-side or by name prefix. Count limit not documented (low stakes).
  - **Per-Devbox overrides (6):** **No.** Blueprint creation accepts only `name`, `blueprint`, `labels`, `site`, `purpose`, `access`, `start` ([Create and manage Devboxes](https://namespace.so/docs/reference/typescript-sdk/devbox/manage)). The repo startup script and declared Secrets therefore can't ride `initScript`/`environment` on a Blueprint-based create; run them as a post-boot exec with spawn env. Feed back to [Blueprint definition and authorship](12-blueprint-definition.md) and [Credential storage and injection](13-credential-storage-and-injection.md).
  - **`builtin:default` tools (7):** not documented; check by running `devbox create` and listing what it has.
  - **Grants (10):** `devbox` actions are `activate`, `create`, `expire`, `fetch`, `list`, `update` ([Permissions](https://namespace.so/docs/security/permissions)); no `stop`, and no Blueprint resource is listed. Test this with a scoped token instead of asking.
  - **Still for Namespace:** workspace linking for a third-party app (8) and partner enrolment (9). Neither is in the public docs.

## Answer

No questions need to go to Namespace. The public docs (namespace.so/docs, read 2026-10-07) answer the checklist, or make the question moot. What's left is checked by testing:

- **Interfaces:** use `@namespacelabs/sdk`, Namespace's supported client, not hand-rolled calls to private endpoints. Lifecycle and Blueprint calls take an injectable Connect `transport`, so a fetch-based transport should work on workerd. Devbox connections (commands, files, terminal) depend on `ws`, `ssh2` and Node HTTP/2. Whether they run on workerd under `nodejs_compat`, or need a replaced transport, is decided by testing in [Brain-to-Devbox transport](23-brain-to-devbox-transport.md).
- **Identity:** revocable scoped tokens (`nsc token create`, `--grant`, `--expires_in`), the documented path "where federation is unavailable". Not OIDC: Workers don't issue OIDC tokens, and custom issuers need Namespace Support.
- **Volumes:** moot. Work persists by WIP push ([Devbox lifecycle policy](11-devbox-lifecycle-policy.md)).
- **Blueprints:** create/get/list/update/delete by name. `list` has **no label filter** (cursor/limit/orderBy only), so filter on our side. A Blueprint-based create **cannot override** `initScript` or `environment` (it accepts only name, blueprint, labels, site, purpose, access, start). Run the Project startup script and declared Secrets as a post-boot exec with spawn env.
- **Linking a User's workspace:** the docs describe no delegated or OAuth flow for third-party apps. `nsl.signin` (`StartLogin`/`CompleteTenantLogin`) is undocumented CLI internals. The documented route is the User minting a scoped revocable token and pasting it. For the slice that's the primary path, and the sign-in flow is a possible later upgrade.
- **Partner enrolment:** not needed; ruled out of scope.
- **Left to test empirically** (in [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md)): the grants needed to *stop* a Devbox and to manage Blueprints (the permission list has `devbox` activate/create/expire/fetch/list/update, no `stop` and no Blueprint resource), and what `builtin:default` ships with.
- **Spike token:** the User mints it; its storage location gets recorded on the skeleton ticket (never in the repo).
