# Credential storage and injection

Type: grilling
Status: resolved
Blocked by: 05, 06, 10
Map: [../map.md](../map.md)

## Question

Where do a User's credentials live (model providers, GitHub, Namespace, MCP), how are they encrypted, and how do they reach the Brain and the Devbox (e.g. a short-lived GitHub token scoped to the Project's repo for push)? GitHub App vs OAuth App for repo access. What the agent can and cannot read.

## Comments

- From [Auth and User isolation](10-auth-and-user-isolation.md): the User signs in with GitHub (OAuth code flow at the edge Worker) to prove who they are. Decide here whether repo access reuses that GitHub integration or uses a separate GitHub App. Requirement: a Devbox must never hold a credential that reaches beyond its own User and Session (e.g. no account-wide Namespace token).
- From [Blueprint definition and authorship](12-blueprint-definition.md): a Blueprint declares the *names* of the secrets it needs, and this ticket decides where their values live and how they reach the Devbox (Namespace Blueprint `environment` takes plain strings only, and the spec file has `from_secret_id`). The [Provisioning agent](28-provisioning-agent.md) also needs read access to the repo on GitHub from the Brain before any Devbox exists. Private checkout on Namespace needs its GitHub app on the org; decide whether to rely on that or inject a scoped token.

## Answer

Decided in a grilling session (2026-10-07). New research: [research/namespace-account-linking.md](../research/namespace-account-linking.md), including the addendum from reading the Namespace CLI and SDK source.

1. **GitHub: one GitHub App** for both sign-in and repo access. Its user-to-server OAuth replaces the plain OAuth flow from [Auth and User isolation](10-auth-and-user-isolation.md), and repo access uses installation tokens (1 h, limited to chosen repos and permissions) minted with the App's private key, a Worker secret. The User picks repos when installing the App. The [Provisioning agent](28-provisioning-agent.md) reads a repo from the Brain with a token limited to that repo and `contents: read`. Pushes appear as made via `<app>[bot]`; commit authorship comes from the git config we set. No OAuth App with `repo` scope (it can't be narrowed per repo).
2. **Encryption at rest:** none at the app layer in the slice. Nothing but the Brain process and the operator can reach the Brain's SQLite (the agent's tools run on the Devbox, and agent-written plugins run in Worker Loader isolates), so an operator-held key protects nothing. We rely on Cloudflare's at-rest encryption, and the facade never exposes OpenCode's credential-list endpoint. Envelope encryption is fog, tied to hosted vs self-hosted.
3. **Namespace: Link Namespace.** Each User connects their own Namespace workspace and pays for it. The Brain runs the CLI's sign-in flow (anonymous `nsl.signin.SigninService/StartLogin` returns a `login_url`; the User approves; the Brain polls `CompleteTenantLogin` and gets a tenant token). It converts that into a scoped revocable `nsrt_` token with `TokenService.CreateRevokableToken` (only Devbox, Blueprint and needed grants; expiry ≤ 1 year), stores it in the Brain's credential store, discards the session token, and warns in the UI before expiry. The in-flight `login_id` lives in DO storage so it survives eviction. Fallback: the User pastes a scoped token from `nsc token create`. Namespace credentials never reach a Devbox. `nsl.signin` is the CLI's internal API, so its supportability is asked in [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md). Partner tenants (`EnsureTenantForExternalAccount`, operator-signed ES256 JWT) are fog under hosted vs self-hosted.
4. **Model provider credentials** stay in the Brain's OpenCode credential store and config and never reach the Devbox, even when the User's code needs the same key. That case is a Secret.
5. **Secrets.** A Secret is a per-User named value (see `CONTEXT.md`), stored in the Brain's OpenCode `credential` table under a synthetic integration id per name (e.g. `secret:DATABASE_URL`), as OpenCode does for MCP. There are no product tables, and values never go into the repo or any Namespace object (Blueprint, vault). Values are per User only in the slice; per-Project overrides are fog. Four consumers:
   - Brain config `{env:NAME}` substitution, through the `env` map that `ConfigVariable.substitute` already accepts (`packages/core/src/config/variable.ts`);
   - agent-written plugins, which receive *all* Secrets as their env, as vanilla plugins see `process.env`;
   - Devboxes, for the names their Blueprint declares (a missing one blocks the build with a prompt, per [Blueprint definition and authorship](12-blueprint-definition.md));
   - stdio MCP servers on the Devbox.

   Any Secret is readable by the agent by definition (it can write a plugin that reads it). Per-plugin scoping and brokered plugin outbound are fog; plugin outbound is open internet for now.
6. **Getting Secrets onto the Devbox:** the Brain passes the declared Secrets as env on the Devbox create request (so the init and setup scripts see them) and as env on every command spawned through the Workspace driver. There's no sync to the Namespace vault, and we write nothing to disk.
7. **Git without a token on the Devbox.** GitHub tokens can't be limited to a branch, so the Devbox holds none. Clone, fetch and push go over Git smart HTTP to a **Git proxy** in the edge Worker. The proxy holds the installation token, reads only the Project's repo, and accepts ref updates only to the Session branch. The Devbox authenticates with a capability token that works only for its own Session (User, Session, repo, branch). We clone ourselves through the proxy rather than use Namespace's checkout and its GitHub app, so there's one trust path for Git. PRs and other repo writes go through a Brain-side tool, not `gh` on the Devbox. Feasibility is in [Session-branch Git proxy](29-session-branch-git-proxy.md).

Graduated: [Session-branch Git proxy](29-session-branch-git-proxy.md).
- From [Capabilities deferred from the minimal slice](20-deferred-opencode-capabilities.md): the Devbox also gets a short-lived, repo-scoped **Cloudflare Artifacts** token for its Session's snapshot repo, minted by the Brain on each Devbox start. This doesn't break the no-GitHub-token rule.
- From [Session checkpoint protocol](21-session-checkpoint-protocol.md): item 7 is loosened. The Git proxy accepts pushes to any branch of the Project's repo except the default branch, not only the Session branch, and the capability token is no longer bound to one branch. Branch protection is the User's job on their remote.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): no documented delegated or OAuth flow exists; `nsl.signin` is undocumented. For the slice, **the primary path is a pasted scoped `nsc token create` token**; the sign-in flow becomes a later upgrade. Declared Secrets can't ride `environment` on a Blueprint-based create, so they go as spawn env only. Partner tenants are out of scope.
- From [Provisioning agent](28-provisioning-agent.md): the GitHub App also needs `pull_requests: write`, because the Brain opens the `opencode/setup` PR for a new or adapted setup script.
