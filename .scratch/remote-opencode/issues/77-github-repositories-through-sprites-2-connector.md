# List the User's GitHub repositories through the Sprites 2 Connector

Type: task
Status: open
Blocked by: None
Spec: [57, Project creation](57-brain-operations-as-agent-tools.md#project-creation-grilled-2026-12-15-on-the-brain-resumed-2026-12-18)

## Goal

The Brain (our server running OpenCode on the Sprite `brain-main`) can list every public GitHub
repository the User's account can access. The project picker ([79](79-project-picker-creates-projects.md))
shows this list.

## Why

- **The list fails in production.** `brain.lifecycle.repositories` answers "No GitHub Connector is
  configured (BRAIN_GITHUB_GATEWAY)" (seen 2026-12-15).
- **A Connector already exists.** A GitHub Connector is an OAuth credential that Sprites holds; a
  Sprite calls GitHub through a gateway URL and never sees the token. The org's Connector is for
  account `alessandrojcm`, with scopes `repo` and `read:org`, and its access policy admits Sprites
  whose names start with `brain`.
- **It works when called directly.** On 2026-12-18, `/user/repos` through it returned 80
  repositories: 62 owned, 34 private.
- **Three things stop the Brain using it:**
  - the deploy never sets `BRAIN_GITHUB_GATEWAY`;
  - `brain/src/config.ts:242` accepts only `https://`, but the Sprites 2 gateway is
    `http://sprite.internal/v1/gateway/github/<connection id>`;
  - `brain/src/lifecycle/github.ts` reads only the first page of 100.

## Approach

- **Finding the gateway:** at startup, read `gateway_base_url` from
  `http://sprite.internal/v1/gateway/list?provider=github`. `BRAIN_GITHUB_GATEWAY` still overrides
  it, and `http://sprite.internal` URLs are accepted.
- **Listing:** call `GET /user/repos?affiliation=owner,collaborator,organization_member` and follow
  every page.
- **Filtering:** drop private repositories, which Sandboxes can't clone yet
  ([80](80-sandbox-git-access.md)). Also drop Config repos: repositories the Brain checks out for its
  own configuration, such as `~/.agents`, which can never get a Sandbox.
- **Caching:** cache the list for about 60 s. If a refresh fails, serve the last good list.

## Acceptance criteria

- On `brain-main`, the list matches the public repositories `gh api /user/repos` returns for the
  account, with no private repositories and no Config repos.
- Tests against a fake gateway cover:
  - several pages;
  - filtering out private repositories and Config repos;
  - serving from the cache;
  - a failed refresh.

## Out of scope

- Private repositories ([80](80-sandbox-git-access.md)).
- An owner allowlist.
- The picker ([79](79-project-picker-creates-projects.md)).
