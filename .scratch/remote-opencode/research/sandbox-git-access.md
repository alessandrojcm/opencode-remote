# Git access for Sandboxes: clone private repositories and push without a GitHub token

2026-12-19, for [ticket 80](../issues/80-sandbox-git-access.md). Live probes ran on the personal Sprites 2 org, on
disposable Sprites that have since been destroyed.

## Recommendation

Use **per-Sandbox SSH deploy keys that the Brain manages through the GitHub Connector**. The Sandbox
generates an ed25519 key pair, and its private half never leaves the Sandbox. The Brain registers the
public half as a read-write deploy key on the Project's one repository
(`POST /repos/{owner}/{repo}/keys` through the Connector gateway). The Sandbox then clones and pushes
over SSH to `github.com`. The Brain deletes the key when the Sandbox is destroyed or replaced by
Reset. This was tested end to end on real Sprites: clone, commit, push of a branch, a refused
request against another private repository, and revocation. It needs no GitHub token, no
GitHub App and no change to the Connector or org. It does put a repository-scoped Git credential on
the Sandbox, so the User has to amend spec §5 (see [Spec change](#spec-change-needed)). In parallel,
the User should ask Fly whether the gateway will carry Git smart-HTTP
([drafted question](#question-for-fly)). If Fly adds it, that path would put no credential on a Sprite
at all, and it would replace deploy keys.

## Fly's answer

None yet. Contacting Fly is the User's step. This research did not contact Fly; the question to send
is [below](#question-for-fly). Fly's documentation on 2026-12-19
([Connectors](https://docs.fly.io/sprites/concepts/connectors.md),
[Find and use connectors on Sprites 2](https://docs.fly.io/sprites/sprites-2/connectors.md), and a
docs search for "git", "smart http" and "credential helper") documents only REST calls through the
gateway. It mentions no Git transport, credential helper or `github.com` upstream.

## Setup

- Org: the personal Sprites 2 org. GitHub Connector `Pst-V0wHDeWEUaOKdt-fUQ`, gateway
  `http://sprite.internal/v1/gateway/github/Pst-V0wHDeWEUaOKdt-fUQ`, account `alessandrojcm`.
  Its access policy admits Sprites whose names start with `brain`. The policy was not changed.
- Disposable Sprites, both destroyed at the end and absent from `fly sprites list`:
  - `brain-probe80-a`: admitted by the Connector, standing in for the Brain.
  - `probe80-sbx`: not admitted, standing in for a Sandbox. `gateway/list` reported GitHub as
    `restricted` ("sprite name must start with 'brain'").
- Default Sprites 2 image: Git 2.53.0, OpenSSH 10.2p1.
- Write fixture: the User's private throwaway repository `alessandrojcm/sprites-connector-probe`
  (from ticket 14), used with the User's approval in this session. The test left it as it was: only
  `main` at `dd1377b`, with no deploy keys.

## What the Connector holds

`GET /user` through the gateway returned `x-oauth-scopes: read:org, repo` and `x-ratelimit-limit: 5000`.
The Connector therefore holds a **classic OAuth token** with the `repo` scope, not a GitHub App
installation token. Two consequences:

- The token can manage deploy keys on any repository where the account is an admin.
  `GET /repos/…/keys` returned `200 []`.
- GitHub would accept the token for Git smart-HTTP if the gateway sent it to `github.com`. The only
  obstacle is the gateway's upstream host.

GraphQL works through the gateway as well (`POST /graphql` → `{"viewer":{"login":"alessandrojcm"}}`).

## Options evaluated

### 1. Git smart-HTTP through the Connector gateway: blocked, needs Fly

Tested from `brain-probe80-a` against the private fixture and the public `octocat/Hello-World`:

| Request through the gateway | Result |
| - | - |
| `GET /<owner>/<repo>.git/info/refs?service=git-upload-pack` | `404` JSON `{"message":"Not Found","documentation_url":"https://docs.github.com/rest"}`, `server: github.com`, `x-github-media-type: github.v3` |
| the same, with `User-Agent: git/2.43.0` and `Git-Protocol: version=2` | `403` HTML page from GitHub |
| `…/<repo>/info/refs` (no `.git`) and `/github.com/<owner>/<repo>.git/info/refs` | the same `404`/`403` |
| `git-receive-pack` discovery | `403` HTML with Git headers |
| `POST /<owner>/<repo>.git/git-upload-pack` | `404` REST JSON |
| `/octocat/Hello-World.git/info/refs` (public) | `404` REST JSON |
| a nonsense REST path `/repos/<owner>/<repo>/zzz-not-a-route` | the identical `404` REST JSON |

For comparison, `https://api.github.com/<owner>/<repo>.git/info/refs` answers the same `404` JSON
without credentials, and `https://github.com/…` answers `401 text/plain`. The gateway forwards every
path to `api.github.com`, and that host does not serve Git. This matches ticket 36 (Sprites 1,
2026-11-05) and the 2026-12-18 Sprites 2 check. Nothing on our side can change it. It needs Fly to
route Git paths to `github.com` (the [question](#question-for-fly)).

Even if Fly adds it, there is a limit to note: the policy admits Sprites by name or label, and
`allowed_endpoints` belongs to the whole Connector, not to each Sprite. Every admitted Sandbox could
therefore reach every repository the token can, unless Fly also offers per-Sprite path rules.

### 2. A Git proxy on the Brain that holds no token: not viable

The Brain holds no token either. It reaches GitHub only through the same gateway, which serves only
REST. A Brain "Git proxy" would therefore have to translate Git into REST/GraphQL Git Data calls
(`/git/commits`, `/git/trees`, `/git/blobs`, `/git/refs`), for example as a `git-remote-<name>`
helper. Probed on `brain-probe80-a`:

- **Objects cannot be rebuilt exactly.** For `octocat/Hello-World` commit `7fd1a60`, the raw object
  (from a real clone) has `author The Octocat <octocat@nowhere.com> 1331075210 -0800`. REST returns
  `"date":"2012-03-06T23:06:50Z"`, and GraphQL returns `authoredDate`/`author.date` as
  `2012-03-06T23:06:50Z` as well. The `-0800` offset is lost, so a rebuilt commit gets a different
  SHA from GitHub's. History fetched this way would not match the remote, so later fetches and
  pushes could not line up with it.
- **Request volume.** It costs about one call per object. This product repository has about 13,000
  packed objects locally, while the Connector allows 5,000 REST and 5,000 GraphQL points an hour,
  shared by every Sprite that uses it. GitHub also caps content-creating requests (80 a minute and
  500 an hour), and a push is made of those.
- Signed commits, merges, LFS and submodules would each need special handling.

The REST tarball (ticket 77) stays useful for a read-only snapshot, but it has no history.

### 3. Per-Sandbox deploy keys managed by the Brain: works (recommended)

The sequence below ran on 2026-12-19 between 16:01 and 16:05 UTC:

1. On `probe80-sbx`: `ssh-keygen -t ed25519 -N ''` into `~/.ssh/probe80`. Only the `.pub` line left
   the Sprite.
2. On `brain-probe80-a`: `POST <gateway>/repos/alessandrojcm/sprites-connector-probe/keys` with
   `{"title":"probe80-sbx (ticket 80 probe, delete)","key":"ssh-ed25519 …","read_only":false}` →
   **201**, `id 173794650`, `verified: true`, `added_by: alessandrojcm`.
3. On `probe80-sbx`, with
   `GIT_SSH_COMMAND='ssh -i ~/.ssh/probe80 -o IdentitiesOnly=yes -o BatchMode=yes'`:
   - `ssh -T git@github.com` → "Hi alessandrojcm/sprites-connector-probe! You've successfully
     authenticated". GitHub identifies the key with the repository, not the account.
   - `clone git@github.com:alessandrojcm/sprites-connector-probe.git` → exit 0 (`dd1377b Initial
     commit`).
   - Commit `probe80.txt` on `probe80/test` and `push -u origin probe80/test` → exit 0,
     `[new branch]`, head `025893f`.
   - `ls-remote` showed `main` and `probe80/test`. The Brain's REST
     `GET /repos/…/branches/probe80%2Ftest` returned the same SHA, `025893f`.
   - **Scope check:** `ls-remote git@github.com:alessandrojcm/despiece.git` (another private repo
     owned by the same account) with the same key → "Please make sure you have the correct access
     rights". The key reaches one repository only.
4. Cleanup and revocation:
   - `push origin --delete probe80/test` from the Sandbox, then the Brain's REST check → `404`.
   - Brain: `DELETE <gateway>/repos/…/keys/173794650` → **204**. `GET …/keys` → `[]`.
     `git/matching-refs/heads/` → `["refs/heads/main"]`.
   - Sandbox: `ls-remote` with the deleted key → refused. The local key and clone were deleted, then
     both Sprites were destroyed.

Also observed: both a non-admitted Sprite and the admitted one reach `github.com:22`
(`Permission denied (publickey)` without a key) and `ssh.github.com:443`. Sandbox egress policy must
keep one of them open.

Properties and limits:

- **Scope:** one key, one repository. It can't call the API, open pull requests or reach other
  repositories. GitHub rejects a public key that is already in use as a deploy key elsewhere, so
  each Sandbox × repository pair needs its own key.
- **Lifetime:** a deploy key does not expire. Anything in the Sandbox, including the agent and
  Project code, can read the private key and use it from elsewhere until the Brain deletes it. The
  Brain must delete the key on Sandbox destroy and, after cutover, on Reset. It should also sweep
  orphaned keys by a recognisable title prefix (for example `remote-opencode sbx-<name>`) after a
  crash, since a Brain crash between create and record can leave one behind.
- **Who can register keys:** only repositories where the User's account is an **admin**. Owned
  repositories qualify, collaborator-only ones do not, and organisations can disable deploy keys by
  policy. The picker (ticket 79) can filter on `permissions.admin` from `/user/repos`. For other
  repositories this route doesn't work, and the picker should say so.
- **Branch protection** applies to deploy-key pushes. WIP branches for Reset (ticket 38) must be
  pushable, or the deploy key must be a ruleset bypass actor.
- **Reset:** the old Sandbox pushes its WIP branch with its own key. The replacement gets a new key
  before it clones, and the Brain deletes the old key only after cutover. Ticket 38's ordering
  already fits this.
- **Public repositories:** clone needs no key (`https://github.com/...`), but push still does, so
  every Project that pushes gets a key.
- **Pull requests and other GitHub API work** stay on the Brain through the Connector. The Sandbox
  only has Git.
- **Config repos (ticket 36)** have the same blocker on the Brain. A deploy key held by the Brain on
  each Config repo would unblock attach, sync and push the same way, and it falls under the same spec
  clause.

### 4. A short-lived, repository-scoped GitHub App token issued by the Brain: viable, heavier, not tested

The User would create their own GitHub App (Contents read & write, Metadata read) and install it on
the chosen repositories. Something holding the App's private key mints installation tokens
restricted to one repository (`POST /app/installations/{id}/access_tokens` with `repositories` and
`permissions`), valid for one hour. The Sandbox uses them through a Git credential helper that asks
the Brain for a fresh token. Compared with deploy keys:

- **Better:** tokens expire after an hour, so nothing lingers after a crash, and it works for any
  repository where the App is installed, including ones the User doesn't administer.
- **Worse:** the User must create and install an App. The private key, which can mint tokens for
  every installed repository, needs a home. On the Brain it is a GitHub credential on a Sprite,
  stronger than a token. On the relay's Fly Machine it means new code and a new credential boundary
  in the Control plane. The Sandbox also needs a live call path to that issuer on every fetch and
  push, which a sleeping or unavailable Brain would break. It still puts a GitHub token on the
  Sandbox, so spec §5 has to change either way.
- **Not tested:** creating a GitHub App falls outside this research's limits. If the User prefers
  it, the next step is: create the App, install it on `sprites-connector-probe`, and repeat the clone
  and push test with a minted token restricted to that repository.

### 5. A Custom API Connector based at `https://github.com`: not tested, not recommended

A fine-grained PAT stored in a Custom API Connector would keep the token off every Sprite. Spec §5
says that no PAT or new Custom API Connector is authorised as an implicit fallback. It would need an
org change (a new Connector and policy) that this research may not make. It is also unverified
whether the gateway streams Git request bodies and passes `Git-Protocol` headers. Admission by Sprite
name means every admitted Sandbox would reach every repository the PAT covers. The org already has a
`custom_api` Connector with no policy ("denies all sprites by default"). This research did not touch
it.

## Spec change needed

Yes. §5 reads "No Sprite holds a GitHub token". A deploy key is not a token: it cannot call the
GitHub API and reaches one repository. It is still a GitHub write credential on the Sandbox, so the
User should decide explicitly. Suggested wording:

> No Sprite holds a GitHub token. GitHub API access goes through the Sprites GitHub Connector on the
> Brain. For Git, each Sandbox (and the Brain, for each Config repo) holds its own SSH deploy key for
> exactly one repository. The key is generated on that Sprite, and its private half never leaves it.
> The Brain registers the key through the Connector and deletes it when the Sandbox is destroyed or
> replaced. Projects whose repository the User cannot administer cannot push.

That would also resolve the "Resolve native Git transport before promising Git-backed configuration
or lifecycle acceptance" clause for ticket 36 (Config repos) and ticket 38 (Reset). If Fly adds Git
to the gateway later, the clause can return to "no credential on any Sprite".

## Question for Fly

For the User to send (community forum or support). It names no repository or private details.

> **Sprites GitHub Connector: Git smart-HTTP (clone/fetch/push) through the gateway?**
>
> We use the GitHub OAuth Connector on Sprites 2 so that Sprites never hold a GitHub token. REST calls
> through `http://sprite.internal/v1/gateway/github/<connection_id>/...` work. Git over HTTPS does
> not: `GET <gateway>/<owner>/<repo>.git/info/refs?service=git-upload-pack` returns GitHub's REST
> `404` JSON (`documentation_url: https://docs.github.com/rest`, `x-github-media-type: github.v3`),
> because the gateway forwards every path to `api.github.com`. Git's smart-HTTP endpoints
> (`/info/refs`, `/git-upload-pack`, `/git-receive-pack`) live on `github.com`.
>
> 1. Is Git transport through the GitHub Connector supported or planned, for example by routing
>    `<owner>/<repo>.git/*` paths to `https://github.com` with the stored token sent as HTTP Basic
>    auth (`x-access-token:<token>`), so that `git -c url.<gateway>/.insteadOf=https://github.com/`
>    works for clone, fetch and push?
> 2. If so, will the gateway stream large request and response bodies (packfiles) and pass the
>    `Git-Protocol` header?
> 3. Can an access policy limit which repositories a given Sprite may reach (per-Sprite or per-label
>    `allowed_endpoints`), rather than one endpoint list for the whole Connector?
> 4. The GitHub App page says Sprites can "push changes". Does that mean `git push`, or the REST
>    Contents/Git Data APIs?
> 5. If not planned: is a Custom API Connector with `base_api_url: https://github.com` and Basic
>    auth a supported way to carry Git smart-HTTP?

## Not done here

- No GitHub App was created (option 4) and no Custom API Connector was set up (option 5).
- No product code was written. Deploy-key lifecycle (create, record, delete, orphan sweep), the
  picker's admin filter and egress rules belong to the implementation tickets (77, 79, 38, 36).
- The fixture repository `sprites-connector-probe` still exists. Its description says it is a
  throwaway from ticket 14. Deleting it is the User's call.
