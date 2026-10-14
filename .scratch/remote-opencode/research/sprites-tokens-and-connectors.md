# Sprites restricted tokens and Connectors

**As of 2026-10-12.** This file answers [Sprites restricted tokens and Connectors](../issues/10-sprites-tokens-and-connectors.md) and feeds [Credentials and rebuild](../issues/04-credentials-and-rebuild.md).

Sources:

- the Fly docs (`.md` pages under `docs.fly.io/sprites/`);
- the Sprites OpenAPI (`info.version` 0.1.12, environment `v0.0.1-rc48`);
- the [Sprites release notes](https://fly.io/sprites/release-notes/), the [Sprites ecosystem page](https://fly.io/sprites/ecosystem/), and the [Fly.io Sprites GitHub App page](https://github.com/apps/fly-io-sprites);
- the local `sprite` CLI (`sprite version 2026-09-02 (6390abf)`);
- Fly's repositories at the commits linked below;
- two read-only probes run from the Sandbox Sprite `sbx-hono`: reading the preinstalled `sprite-api-gateway` skill, and `GET /v1/gateway/list`.

No token, Connector or Sprite was created, changed or destroyed. Anything marked **UNVERIFIED** has a settling test in [Tests that settle the UNVERIFIED items](#tests-that-settle-the-unverified-items).

> **Corrected 2026-10-13 by [Probe Sprites tokens and Connectors](../issues/14-probe-sprites-tokens-and-connectors.md#answer).** The dashboard's GitHub Connector is an OAuth grant (`repo,read:org`), not the GitHub App, so it reaches every repository the User can, not just chosen ones. It doesn't carry `git`, but a Custom API Connector at `https://github.com` with `Basic` auth does, within size limits. Restricted tokens do open Sprite URLs and respect their prefix there. The cap counts every creation, and destroying a Sprite doesn't free a slot. Read the ticket's Answer before relying on the GitHub and URL sections below.

## Answers

1. **Restricted tokens**
   - **Headless restricted token: yes, but you mint it in the dashboard.** The release notes for 2026-02-02 say you "can now create API tokens with restrictions like maximum sprite count, required name prefixes, and label-based access control. Tokens can also have expiration dates." The token is minted at `sprites.dev/account/<org>` and used headlessly through `sprite auth setup --token`, `SPRITE_TOKEN`, or a Bearer header. Fly's own CI uses one "restricted to `ci-*` names". The CLI has no command that mints tokens. The SDKs' `createToken` mints only an unrestricted token. Whether that endpoint accepts restriction fields is **UNVERIFIED** (T2).
   - **Operations per token kind:** an org token can do everything. A restricted token is limited to Sprites that match its prefix and labels, and carries a creation cap and an optional expiry. Within that set, no per-operation split is documented. Whether a restricted token opens a Sprite URL is **UNVERIFIED** (T1). See the [table](#token-kind--operation).
   - **Exec without destroy: no documented way.** The finest split anywhere is the hosted MCP server's two scopes, and its `sprites:write` covers "create/update/destroy and command execution". What a restricted token can do is keep particular Sprites, such as the Brain, outside its reach.
   - **Revocation and rotation:**
     - Dashboard tokens are managed at `sprites.dev/account`. That page needs a login, so the exact delete flow is **UNVERIFIED** (T1).
     - MCP tokens are "cleaned up on revocation" of the OAuth grant.
     - There is no rotate endpoint. Rotating means minting a new token, swapping it in, then deleting the old one. An expiry date forces rotation.
     - `sprite org logout` removes locally stored tokens. Whether it also revokes them on the server is **UNVERIFIED**.
2. **Connectors**
   - **`git` smart-HTTP: UNVERIFIED (T3).** According to the [GitHub App page](https://github.com/apps/fly-io-sprites), Sprites "can then read code, open issues and pull requests, and push changes", and the App's Contents read & write permission covers "committing and pushing changes". But the only gateway call the docs show is a REST path on GitHub's API host, while smart-HTTP is served from `github.com`. So "push" may mean the REST Contents and Git Data APIs rather than `git push`. There is no proxy and no credential helper. A process opts in by calling the gateway URL, which for `git` would mean `url.<gateway>.insteadOf`. If the GitHub Connector doesn't carry smart-HTTP, a Custom API Connector based at `https://github.com` might.
   - **`gh`: not directly.** `gh` accepts only a hostname (`GH_HOST`), not a base URL with a path, so it would need a local shim. **UNVERIFIED** (T4).
   - **Limiting the GitHub Connector to some repositories: yes, when you link it.** The GitHub Connector is the "Fly.io Sprites" GitHub App (developer `superfly`). You install it on an account or organization and "pick the repositories Sprites may use", and a change made on GitHub "applies at once". Its access tokens "expire after eight hours and are renewed automatically" inside the gateway ([GitHub App page](https://github.com/apps/fly-io-sprites)). No `allowed_endpoints` are needed to limit repositories.
   - **Limiting it to some branches: no.** The App's permissions apply per repository, and the Connector policy matches paths only, not methods or bodies. Branch protection or rulesets on GitHub are the only branch guard.
   - **Model provider calls from the Brain: not used.** The User decided that OpenCode's own provider integration handles models. Model Connectors exist (OpenRouter, OpenAI, Anthropic, Custom API) but play no part in this design.
   - **Admission:** a Connector admits Sprites by name prefix, by labels (all must match), by both together, or `allow_all`. It denies by default. The gateway checks the calling Sprite against the policy on every call, so a Sprite created later that matches gets access without any change (inferred, **UNVERIFIED** by test: T6).
3. **URL access: no narrower URL credential is documented.** With `auth: sprite`, the URL accepts org members through a browser login, or "an org token". `private_access: admins | organization` (default `admins`) narrows only which org members may sign in through the browser. Whether a restricted token works on a URL is **UNVERIFIED** (T1).

## Token kind × operation

`org` is the token that `sprite login` or `sprite org auth` stores. `restricted` is a dashboard token with a prefix, labels, a cap and an expiry. `MCP` is the hosted MCP server's OAuth grant, which is restricted by default.

| Operation | org | restricted | MCP (restricted) |
|---|---|---|---|
| Sprite URL (`auth: sprite`) | yes ("Visit the URL … or use an org token", `sprite url --help`; [networking](https://docs.fly.io/sprites/concepts/networking.md)) | **UNVERIFIED** (T1) | not offered (the MCP server exposes no URL tool, [sprites-mcp README](https://github.com/superfly/sprites-mcp/blob/f6b73746f755c787a193c1fcb4dc7c748554c1a6/README.md)) |
| `sprite proxy` / WebSocket TCP proxy | yes (any Bearer token, [asyncapi](https://docs.fly.io/sprites/api/asyncapi.json) "Authentication") | yes on matching Sprites, inferred from "Restrictions are enforced on every call" ([sprites-mcp README](https://github.com/superfly/sprites-mcp/blob/f6b73746f755c787a193c1fcb4dc7c748554c1a6/README.md)); **UNVERIFIED** (T1) | not offered |
| exec | yes | yes on matching Sprites (Fly's herdr E2E CI runs exec with a `ci-*` token, [herdr-sprites-plugin README](https://github.com/superfly/herdr-sprites-plugin/blob/c53e9544952050781da29b171fe3abba120362f9/README.md) L168–171) | yes, scope `sprites:write` |
| `/fs/*` | yes ([OpenAPI](https://docs.fly.io/sprites/api/openapi.json), `bearerAuth` on every path) | on matching Sprites, **UNVERIFIED** | not offered (the README's tool list has no file tools) |
| checkpoints | yes | yes on matching Sprites (same herdr CI: "create/restore checkpoints") | yes ([remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md)) |
| network policy | yes | on matching Sprites, **UNVERIFIED** | yes ([remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md)) |
| create | yes | only names with the prefix, up to the cap ([release notes](https://fly.io/sprites/release-notes/) 2026-02-02 and 2026-02-06) | prefix (default `mcp-`) and cap set on consent |
| destroy | yes | yes on matching Sprites (herdr CI: "create/destroy Sprites") | yes, `destroy_sprite` |
| Connector management (`/v1/oauth/*`) | yes ([connectors](https://docs.fly.io/sprites/concepts/connectors.md) "Automating with the API") | **UNVERIFIED** | not offered |

Visibility follows the restriction. Per [remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md), a Sprite "may be outside the token's allowed name prefix" and so isn't found. The [release notes](https://fly.io/sprites/release-notes/) for 2026-03-24 say "Label-restricted tokens still enforce access correctly" in the access checks. A restricted token therefore confines which Sprites it can see and act on, not just which Sprites it can create.

## Tokens in detail

- **Format:** `org-slug/org-id/token-id/token-value` (`sprite auth --help`, [CLI commands](https://docs.fly.io/sprites/cli/commands.md)). The asyncapi gives `<org>/<id>/<secret>`. It is sent as `Authorization: Bearer <token>` to `api.sprites.dev`, to the WebSockets, and to a Sprite URL.
- **Minting:**
  - **Dashboard:** "create and manage tokens at sprites.dev/account" ([CLI authentication](https://docs.fly.io/sprites/cli/authentication.md)). A Fly employee [points at](https://community.fly.io/t/any-business-or-team-capabilities-planned-for-sprites/27128) `https://sprites.dev/account/ORG_SLUG` for generating a token for `sprite auth setup --token`. Restrictions are set here (release notes, 2026-02-02).
  - **CLI:** `sprite login` and `sprite org auth` run a browser flow and store a token. No `token` or `tokens` subcommand exists (checked with `--help` on CLI 2026-09-02).
  - **SDK, from a Fly macaroon:** `POST /v1/organizations/{org}/tokens` with `Authorization: FlyV1 <macaroon>` and the body `{description, invite_code}` returns `{token}` ([sprites-go `CreateToken`](https://github.com/superfly/sprites-go/blob/5ff594349257ca2c5a8f7cd787a3ad64cbb0f039/client.go#L251-L345), [sprites-js `createToken`](https://github.com/superfly/sprites-js/blob/bc239a3eb09822c2608d5a2c0ac030547767d2d6/src/client.ts#L379-L402)). This is the only headless way to mint one. It sends no restriction fields, and the endpoint is missing from the published OpenAPI. Still **UNVERIFIED**:
    - whether a narrower Fly macaroon, such as a deploy token, can call it;
    - whether the Sprites API accepts a Fly macaroon directly.
  - **MCP OAuth consent:** "A restricted token is automatically created on approval and cleaned up on revocation" (release notes, 2026-03-25). The consent screen sets the prefix, the cap, a label and an expiry ([sprites-mcp README](https://github.com/superfly/sprites-mcp/blob/f6b73746f755c787a193c1fcb4dc7c748554c1a6/README.md) L114–116). A restricted token must have a non-empty prefix. "Full access" means "unrestricted access to all sprites in the org" ([sprites-grok-plugin README](https://github.com/superfly/sprites-grok-plugin/blob/0b6adb56ce17d85e73dcdf67514e9046d79b6ac2/README.md) L90–98). The OAuth access token belongs to the MCP server's own endpoints (`/oauth/token` on `sprites.dev/mcp`). Whether it is also valid against `api.sprites.dev` is **UNVERIFIED**, so don't plan on reusing it.
- **The org token is admin-equivalent.** It reaches every Sprite's URL, exec, filesystem and policy, it creates and destroys Sprites, and it manages Connectors. The [remote MCP warning](https://docs.fly.io/sprites/integrations/remote-mcp.md) describes full access as able to "manage any Sprite the selected organization token can access".

## Connectors in detail

- **Mechanism:** a Connector stores one credential encrypted in the org ("AES-256-GCM", release notes 2026-03-03), together with an access policy. A Sprite calls `https://api.sprites.dev/v1/gateway/<provider>/<connection_id>/<path>` with no `Authorization` header. "The gateway identifies the calling Sprite from Fly.io's request signature", checks the policy, and forwards `<path>` to the provider with the credential attached. "Gateway calls must originate from inside a running Sprite, not from your laptop or CI" ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)). The calling Sprite needs no proxy settings: the environment of `sbx-hono` has no `*_PROXY` variables (probe).
- **Discovery:** inside a Sprite, `curl -s https://api.sprites.dev/v1/gateway/list` returns `connections` (with `gateway_base_url`, `scopes`, `usage_snippet` and `request_scopes_url`) and `available` (with `setup_url`). The probe from `sbx-hono` returned `connections: []` and listed `github` as "Repos, issues, pull requests", with `default_scopes: ["repo","read:org"]`. Those are OAuth-app scope names, but the Connector is a GitHub App (see **GitHub** below), so what it can reach is set by the repositories chosen at install, not by those scopes. Every Sprite ships a `sprite-api-gateway` skill for Claude, Cursor, Codex and Gemini, which calls the gateway "the only supported way to access external APIs from a Sprite environment" (read from `~/.claude/skills/sprite-api-gateway/SKILL.md` on `sbx-hono`).
- **Policy (`AccessPolicy` in the OpenAPI):**
  - `name_prefix`;
  - `sprite_labels` ("All listed labels are required");
  - `allow_all`;
  - `allowed_endpoints` and `blocked_endpoints`: exact paths or trailing-`*` prefixes, with blocks "checked before allow rules". Only the API can edit these.
  - A Connector with no policy "refuses every Sprite".
  - Prefix and labels together must both match, and `allow_all` overrides both ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)).
  - There is no method field, so a path rule allows every HTTP method on that path.
- **Labels:** these are set on the Sprite with `sprite create --label` or `sprite config update --label` (CLI `--help`). The Go SDK sends `labels` on create and `labels` or `clear_labels` on update ([types.go](https://github.com/superfly/sprites-go/blob/5ff594349257ca2c5a8f7cd787a3ad64cbb0f039/types.go#L41-L53)). The published OpenAPI `CreateSpriteRequest` lists only `name` and `url_settings`. A process inside a Sprite with no Sprites token has no way to change its own labels, its network policy, or a Connector's policy. The [run-agent-code](https://fly.io/run-agent-code/) page says of the network policy: "code running inside can read the policy but has no route to widen it".
- **GitHub:** the "Fly.io Sprites" GitHub App, published by `superfly` ([GitHub App page](https://github.com/apps/fly-io-sprites)).
  - **Repositories:** you install the App on an account or organization and "pick the repositories Sprites may use". "Sprites reach only the repositories selected on each installation", and a change on GitHub "applies at once". Uninstalling the App on GitHub, or deleting the Connector, removes access.
  - **Permissions:** Contents read & write ("Reading code, committing and pushing changes"), Issues and Pull requests read & write, and read-only Metadata and Organization members. It "cannot manage Actions, webhooks, secrets or repository settings".
  - **Tokens:** they stay in the gateway and "expire after eight hours and are renewed automatically".
  - **The ecosystem page** adds that "Access follows the authorizing user's permissions and granted OAuth scopes" ([ecosystem](https://fly.io/sprites/ecosystem/)). For a GitHub App, that means the App's permissions intersected with what the user can reach on the selected repositories.
  - **The only documented gateway call** is `/repos/acme/website/issues`, a REST path on the API host ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)).
  - **Branches:** they travel in request bodies (`POST /repos/o/r/git/refs`, PR bases, push packs), and the App's permissions apply per repository. Nothing on the Sprites side can limit branches, so the only guard is GitHub branch protection or rulesets.
- **`git` over HTTPS:** smart-HTTP runs against `https://github.com/<owner>/<repo>.git/info/refs`, `git-upload-pack` and `git-receive-pack`. GitHub authenticates it with a token used as the password ([GitHub: about remote repositories](https://docs.github.com/en/get-started/git-basics/about-remote-repositories)). The App page says Sprites can "push changes", but no Sprites source says whether that means `git push` through the gateway or the REST Contents and Git Data APIs. The fallback is a **Custom API** Connector, which "supports bearer or custom headers, query parameters, and token-bearing URL paths" and requires a public upstream ([ecosystem](https://fly.io/sprites/ecosystem/)). Based at `https://github.com`, it would put a token of the User's own in the Connector. Three things are **UNVERIFIED** (T3), for either Connector:
  - whether it passes streaming request bodies and `Git-Protocol` headers;
  - which header form github.com accepts;
  - whether `git` follows an `insteadOf` rewrite onto a path-prefixed base URL.
- **`gh`:** it builds API URLs from `GH_HOST`, a hostname, and needs `GH_TOKEN` or `GH_ENTERPRISE_TOKEN` (`gh help environment`, gh 2.102.0). `gh api` takes "a path of a GitHub API v3 endpoint, or `graphql`" (`gh api --help`). The gateway's per-Connector path prefix therefore can't be expressed. Using `gh` would need a local reverse proxy in the Sandbox, presented as a GitHub Enterprise Server host that forwards `/api/v3/*` and `/api/graphql` to the Connector, with a placeholder token. **UNVERIFIED** (T4).
- **Model providers: not used in this design.** The User decided that OpenCode's own provider integration handles models on the Brain. For reference, the [ecosystem](https://fly.io/sprites/ecosystem/) page lists Connectors for OpenAI, Anthropic, OpenRouter (managed or with your own key) and others, and each forwards only a fixed set of API paths.
- **Admission of a later Sprite:** the policy is evaluated against "the requesting Sprite's identity" on each call, and the dashboard's "Authorized Sprites" list "will update live as you change the rules" ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)). A Sprite created later with a matching prefix or labels should therefore be admitted with no change to the Connector. **UNVERIFIED** by test (T6).
- **Revoking a Connector:** "Deleting a connector immediately revokes all Sprite access to it". Updating its policy uses `PUT /v1/oauth/connections/:id` ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)).

## Secrets on a Sprite

- **Sprites have no secret store.** None of the 21 non-API Sprites pages documents one; they were searched for "secret", "environment variable", "env" and "credential" on 2026-10-12. A Service takes plain `--env <K=v,...>` "environment variables" ([services](https://docs.fly.io/sprites/concepts/services.md)). Fly's own [connectors](https://docs.fly.io/sprites/concepts/connectors.md) page treats a token in the environment as exposed: "every Sprite that needs that token now holds a copy of a long-lived secret … Auditing access means reading process environments." Fly Machines' `fly secrets` is a different product.
- **What a probe on the Brain (`opencode`) showed, 2026-10-12** (only names were printed, never values):
  - the OpenCode Service runs as `sprite` (uid 1001), the same user as every `sprite exec`;
  - `/proc/<pid>/environ` of the OpenCode process is readable by `sprite`;
  - `sprite` has passwordless `sudo`, so a root-only file wouldn't stop code running as `sprite` either;
  - `sprite-env services get opencode` returns the Service definition through the management socket, including its `env` map.
- **So a token in the Service's environment is readable by:**
  - anything running as `sprite` on the Brain;
  - the management socket, inside the Brain;
  - the OpenCode process itself, which is where plugins run.
- **What the design does cut off:** the agent's Shell commands run in the Sandbox, so `env` or `cat /proc/...` in a Bash tool call sees the Sandbox, not the Brain. What still runs on the Brain:
  - OpenCode's in-process tools: `read` on `/proc/<pid>/environ` or `~/.sprites/`, behind the `external_directory` permission;
  - plugins, including ones the agent writes for itself, which see `process.env` directly;
  - stdio MCP servers, which inherit the environment;
  - the User's Pty.

## URL access in detail

- `url_settings.auth` is either `sprite` or `public`. `private_access` is either `admins` or `organization` and describes "Who may access a sprite-authenticated URL" ([OpenAPI](https://docs.fly.io/sprites/api/openapi.json) `UrlSettings`). The release notes for 2026-04-21 say "The default remains admin-only", and that `organization` opens it to all org members.
- In `sprite` mode a URL allows "access via browser to Sprite org members, and via org tokens" (`sprite url --help`). [Networking](https://docs.fly.io/sprites/concepts/networking.md) says "reachable only by members of your org, through the browser or with an org token".
- Nothing documents a per-Sprite URL token, or a token valid only for URLs. If T1 shows restricted tokens work on URLs and respect the prefix, the Control plane can hold a token that reaches only the Brain's URL. Otherwise the Worker that fronts the Brain holds an org token, and OpenCode's own server password is the only narrower lock.

## Tests that settle the UNVERIFIED items

Run them in the `alessandro-cuppari` org against the throwaway Sprites. Never print a token.

- **T1. A restricted token on each operation.**
  1. At `sprites.dev/account/alessandro-cuppari`, mint a token restricted to the prefix `sbx-`, with a cap of 2 and a 1-day expiry. Note every option the form offers, especially any read-only or operation choice.
  2. With `SPRITE_TOKEN=<t>`, run:
     - `sprite list`: expect only `sbx-*`.
     - `sprite exec -s sbx-hono -- true` (expect 0) and `sprite exec -s opencode -- true` (expect not found or 403).
     - `ssh -o ProxyCommand='sprite proxy -s sbx-hono -W :2222' sprite@sbx-hono true`.
     - `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $t"` against the `sbx-hono` URL and against `https://opencode-xmsi.sprites.app/`. 200 on `sbx-hono` with 401 or 403 on the Brain means URLs accept restricted tokens and respect the prefix. 401 on both means only org tokens open URLs.
     - Three `sprite create --skip-console sbx-tmp-N`: the third should fail on the cap. `sprite destroy --force` on one of them shows whether the token can destroy.
  3. Delete the token in the dashboard and rerun `sprite list`: a 401 confirms revocation.
- **T2. Whether the tokens API takes restrictions.** In browser devtools, watch the request the dashboard sends when T1 mints its token. If it calls `POST /v1/organizations/{org}/tokens` with restriction fields, a Fly macaroon can mint restricted tokens headlessly.
- **T3. `git` through a Connector.**
  1. Link the GitHub Connector, installing the App on one throwaway repository only, and admit label `sandbox`.
  2. On `sbx-hono`, take the `gateway_base_url` from `/v1/gateway/list` and run `git -c url.<base>/.insteadOf=https://github.com/` with `ls-remote`, then `clone`, then `push` of a branch `wip/test`.
  3. Repeat against a repository the App wasn't installed on, and expect a refusal.
  4. If the GitHub Connector rejects smart-HTTP paths, try a Custom API Connector with base `https://github.com`. Send a token in a custom `Authorization` header as `Basic base64(x-access-token:<token>)`, and try Bearer too.
- **T4. `gh` through a shim.**
  1. Through the GitHub Connector, check REST and GraphQL directly: `curl $BASE/repos/<owner>/<repo>` and `curl -X POST $BASE/graphql -d '{"query":"{viewer{login}}"}'`.
  2. Then put a loopback TLS reverse proxy in front of the gateway, set `GH_HOST` to it and `GH_ENTERPRISE_TOKEN` to a placeholder, and run `gh pr list -R <owner>/<repo>`.
- **T5. Dropped:** model calls stay with OpenCode.
- **T6. Admitting a later Sprite.** After the Connector in T3 exists, run `sprite create --skip-console --label sandbox sbx-late`, then inside it run `curl -s https://api.sprites.dev/v1/gateway/list`. The Connector should be listed under `connections`.
- **T7. Label tampering.** Run `sprite config update --label sandbox <name>` with a label-restricted token on a Sprite outside its labels. Expect 403, which shows that a restricted token can't relabel its way to more access.

## Implications for Credentials and rebuild

These facts allow the following least-privilege layout. [Sandbox scope and lifecycle](../issues/11-sandbox-scope-and-lifecycle.md) decides who resets and destroys.

- **Naming carries the security boundary.** Give every Sandbox one prefix, such as `sbx-`, and keep the Brain's name outside it. A restricted token confines by name or label, and that is the only confinement Sprites offers.
- **Why restrict the Brain's token at all:** the token lives on the Brain, in the OpenCode Service's environment or in `~/.sprites/`. Neither is hidden from code running as `sprite` (see [Secrets on a Sprite](#secrets-on-a-sprite)). The agent's shell can't see it, because Shell commands run in the Sandbox. But a self-written plugin or a `read` of `/proc/<pid>/environ` can, and the agent writes the text of every command, so a prompt-injected agent can paste the token into `curl`. An org token in that position can:
  - destroy the Brain, and with it every Session, since checkpoints die with their Sprite;
  - open the Brain's URL and read or write any Sprite's files;
  - change network policies, or widen a Connector to `allow_all`;
  - create Sprites without limit.

  A prefix-restricted token with a cap and an expiry shrinks that to "can wreck Sandboxes", which are rebuildable, though any work not yet pushed is lost. It also limits how much a runaway agent can create, and how long a leaked token stays useful.
- **The Brain's token:** a dashboard-minted restricted token for the Sandbox prefix, with an expiry. Its cap is the number of Sandboxes the Brain may create. If only the Control plane creates them, use the lowest cap the form accepts. The token gives full control of Sandboxes, including destroy, but can't see or touch the Brain. No documented token gives exec without destroy. Rotation is manual in the dashboard, unless T2 shows the tokens API takes restrictions. **Decided by the User (2026-10-12):** accept that code on the Brain can read the token. There will be no OpenCode permission hardening and no privilege separation. The token's prefix restriction, cap and expiry are the only mitigation.
- **The Control plane Worker:** it needs to reach the Brain's URL. Unless T1 says otherwise, that takes an org token, which makes the Worker the most privileged holder. Keep that token as a Worker secret, and keep OpenCode's server password as a second lock ([Worker-to-Sprite proxy](../issues/05-worker-to-sprite-proxy.md)). Creating, resetting and destroying Sandboxes can use a second, restricted token for the Sandbox prefix, so a bug in Sandbox handling can't destroy the Brain.
- **Sandboxes hold no Sprites token.** Without one, a Sandbox can't widen its own network policy, change its labels, or change a Connector's policy.
- **GitHub REST and GraphQL from a Sandbox:** a GitHub Connector admitted by a `sandbox` label. The User chooses its repositories when installing the GitHub App, so no Connector path rules are needed. One installation serves every Project; give a Project its repository by adding it to the installation. Nothing limits branches, so guard the default branch with GitHub branch protection or rulesets.
- **`git push` from a Sandbox:** through the GitHub Connector if T3 passes, so the Sandbox holds no token. Otherwise there are three options:
  - a GitHub token on the Sandbox (`gh auth` or a fine-grained PAT), as on a laptop;
  - a GitHub App installation token that the Control plane mints, which "will expire after 1 hour" ([GitHub: installation access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)). This needs a refresh path, such as a credential helper that asks the Control plane.
  - durable-runners 29's Git proxy.
- **`gh`:** works only with a token on the Sandbox, or with the shim from T4.
- **Model providers:** they stay in OpenCode's own provider configuration and auth store on the Brain (the User's decision). This design uses no Sprites Connector for them.
