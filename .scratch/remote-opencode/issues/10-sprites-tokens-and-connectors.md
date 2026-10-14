# Sprites restricted tokens and Connectors

Type: research
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). The Brain needs a Sprites token for `sprite proxy` (the SSHFS mount and SSH into each Sandbox), and `git push` and `gh` now run in the Sandbox. Ticket 08's comments mark two facts UNVERIFIED. Settle them from primary sources: the Fly docs (index at `https://docs.fly.io/llms.txt`, where every page has a `.md` form), the [Sprites OpenAPI](https://docs.fly.io/sprites/api/openapi.json), `sprite --help`, and Fly's repositories on GitHub.

1. **Restricted tokens.**
   - Can a token limited to a Sprite-name prefix, with a creation cap, be minted for headless use: CLI, API, or a Worker secret? So far it's documented only for the remote MCP OAuth consent ([remote MCP](https://docs.fly.io/sprites/integrations/remote-mcp.md)).
   - For each kind of token (org, restricted, any other), which operations does it allow: the Sprite URL, `sprite proxy`, exec, `/fs/*`, checkpoints, network policy, create and destroy?
   - Can any token reach and exec into Sprites without being able to destroy them?
   - How is each token revoked and rotated?
2. **Connectors** ([connectors](https://docs.fly.io/sprites/concepts/connectors.md)).
   - Do they carry `git` smart-HTTP (clone, fetch and push over HTTPS) and the `gh` CLI's API calls from a process inside a Sprite? How does the process opt in: a proxy, a rewritten base URL, or a credential helper?
   - Can a GitHub Connector be limited to some repositories or to push on some branches only?
   - Do they carry an OpenCode model provider's HTTPS calls (managed OpenRouter, a custom API) from the Brain?
   - How does a Sprite get admitted (name prefix, labels), and what happens to a Sprite created later that matches?
3. **URL access:** can a Sprite's private URL accept a credential narrower than an org token? This matters for the Control plane in [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md).

Write the findings to `research/sprites-tokens-and-connectors.md`, citing a source for every claim. Mark anything the docs leave unclear as UNVERIFIED, together with the test that would settle it. The findings feed [Credentials and rebuild](04-credentials-and-rebuild.md).

## Comments

- 2026-10-12: the `build` subagent failed with `ModelUnavailable: toast/openai.gpt-6-luna`, so this research was done in the main session rather than by a background `/research` agent. No `research/` branch was kept. Like the other findings in this effort, the findings file sits untracked beside them.
- 2026-10-12, corrected after review by the User. The first answer took the GitHub Connector for an OAuth app with the `repo` scope and proposed per-repository `allowed_endpoints`. In fact it is the GitHub App [Fly.io Sprites](https://github.com/apps/fly-io-sprites), and you choose its repositories when you install it. The User also ruled model Connectors out, because OpenCode handles model providers itself. The findings and the answer below are corrected.

## Answer

Resolved 2026-10-12. The findings, with sources, a token-by-operation table and the settling tests, are in [research/sprites-tokens-and-connectors.md](../research/sprites-tokens-and-connectors.md).

1. **Restricted tokens.**
   - **Minting:** you mint restricted tokens in the dashboard at `sprites.dev/account/<org>`. A token can be limited by name prefix, labels, a creation cap and an expiry (release notes, 2026-02-02). Once minted, it works headlessly through `sprite auth setup --token`, `SPRITE_TOKEN` or Bearer. The CLI can't mint tokens. The SDKs' `createToken` (`POST /v1/organizations/{org}/tokens` with a Fly macaroon) mints only unrestricted tokens.
   - **Scope:** a restriction limits which Sprites a token can see and act on. No documented token separates exec from destroy. A prefix-restricted token can, however, keep the Brain out of reach.
   - **Revocation:** delete the token in the dashboard. MCP tokens are cleaned up when the grant is revoked. Rotating means minting a new token and deleting the old one.
2. **Connectors.**
   - **GitHub Connector:** it is the "Fly.io Sprites" GitHub App. The User picks its repositories when installing it, it can't be limited to particular branches, and its tokens stay in the gateway and renew every eight hours. The App page says Sprites can "push changes", but whether `git` smart-HTTP passes through the gateway is UNVERIFIED (as opposed to REST only). If it doesn't, a Custom API Connector pointed at `github.com` might carry `git`. `gh` can't use the gateway directly, because it accepts only a hostname.
   - **Model providers:** out of this design. OpenCode's own provider integration handles models (the User's call, 2026-10-12).
   - **Admission:** a Connector admits Sprites by prefix, by labels, or both, and denies by default. The policy is checked on every call, so a Sprite created later that matches is admitted (UNVERIFIED by test).
3. **URL:** no credential narrower than an org token is documented for a Sprite URL. `private_access` (default `admins`) narrows only browser logins by org members. Whether restricted tokens open URLs is UNVERIFIED.

The UNVERIFIED items, each with the test that settles it, are T1–T4, T6 and T7 in the findings. T5 was dropped. They became [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md), which now also blocks [Credentials and rebuild](04-credentials-and-rebuild.md).
