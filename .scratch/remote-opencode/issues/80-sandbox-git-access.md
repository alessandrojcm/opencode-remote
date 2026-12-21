# Git access for Sandboxes: cloning private repositories and pushing

Type: research
Status: open
Blocked by: None
Spec: [§5](../spec.md#credentials-and-secrets), [57, Project creation](57-brain-operations-as-agent-tools.md#project-creation-grilled-2026-12-15-on-the-brain-resumed-2026-12-18)

## Question

How can a Sandbox clone a private repository and push to GitHub, when the spec forbids a GitHub
token on any Sprite (spec §5)?

## Why

- **Git through the Connector fails.** Git over HTTP through the GitHub Connector's gateway answers
  404 for `info/refs`. [36](36-config-repos-and-secrets.md) found this on Sprites 1 (2026-11-05),
  and it was confirmed on Sprites 2 (2026-12-18).
- **The REST tarball isn't enough.** It works (a 302 redirect to `codeload.github.com`), but it has
  no history and no way to push.
- **What that blocks today:**
  - 34 of the account's 80 repositories can't be picked ([77](77-github-repositories-through-sprites-2-connector.md));
  - no Sandbox can push, not even to a public repository;
  - Reset ([38](38-safe-reset-and-removal.md)) needs to push work in progress, so it's blocked too.

## Work

1. Ask Fly whether the Connector gateway will support Git over HTTP.
2. Evaluate the alternatives, with evidence for each:
   - a short-lived GitHub App token, scoped to one repository and issued by the Brain. This needs
     the User to change the spec.
   - a Git proxy on the Brain that holds no token.
   - other routes Fly suggests.
3. Write the findings to `.scratch/remote-opencode/research/sandbox-git-access.md`, with a
   recommendation.

## Acceptance criteria

The note records Fly's answer, or that none came, and recommends one option, backed by a test
against a real Sprite.
