# Probe GitHub Connectors for gh and large clones

Type: task
Status: parked
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Credentials and rebuild](04-credentials-and-rebuild.md#answer). No Sprite holds a GitHub token. One fine-grained PAT sits in two Custom API Connectors, both admitted by the label `github`: one at `https://github.com` for `git`, and one at `https://api.github.com` for `gh`, through the shim in [assets/14-gh-shim.ts](../assets/14-gh-shim.ts). [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md#answer) proved the `git` Connector. Two parts of the design are untested:

1. **`gh` through a Custom API Connector at `https://api.github.com`** with `Bearer <PAT>`, instead of the OAuth GitHub Connector. Do `gh api user`, `gh repo view`, `gh pr create`, `gh pr list` and a GraphQL query all work through the shim? Is a repository outside the PAT refused?
2. **The first clone of a large repository** through the `git` Connector, whose fetch responses fail at about 60 MB. Pick a public repository with a `.git` well over 60 MB, such as `superfly/flyctl` (69 MB), and try:
   - `git clone --filter=blob:none`;
   - `git clone --depth 1`;
   - after each, a checkout of another branch or commit that has to fetch more objects through the Connector.

   Record which works, and how long it takes compared with a direct clone.

Also check two smaller points:

- A push that changes `.github/workflows/` succeeds with the PAT's Workflows permission.
- A Sprite labelled `github` whose name doesn't start with `sbx-` can pull and push through the `git` Connector, as the Brain will for its Config repos.

This task is HITL. Only the User can do these steps:

- Mint the fine-grained PAT: all the User's repositories, with Contents, Pull requests, Issues and Workflows read/write. Or use one limited to the throwaway repositories for the probe.
- Create both Custom API Connectors in the dashboard:
  - **`https://github.com`:** header `Authorization`, prefix `Basic`, token base64(`x-access-token:<PAT>`);
  - **`https://api.github.com`:** Bearer `<PAT>`.

  The agent sets each Connector's policy to `{"sprite_labels":["github"]}` through the API.

The agent runs the probes on a throwaway `sbx-` Sprite labelled `github`. Store tokens in fnox and never print them. Afterwards, delete the probe Sprites and the probe branches. Keep the Connectors if the User wants them for the build.

What the results decide:

- **If item 1 fails,** `gh` uses the OAuth GitHub Connector instead. It's proven, but it reaches every repository the User can.
- **If item 2 fails for both kinds of clone,** reopen how a large repository's first clone reaches a Sandbox. Two candidates: clone from outside the gateway with a short-lived credential, or copy a clone onto the Sandbox.

## Comments

- 2026-10-15, **parked by the User as scope creep.** Nothing was run, and no PAT or Connector was created. Large clones are left until they cause a real problem.
