# Provisioning agent

Type: grilling
Status: open
Blocked by: 13, 15
Map: [../map.md](../map.md)

## Question

How does the provisioning agent from [Blueprint definition and authorship](12-blueprint-definition.md) work?

- Is it an OpenCode agent definition in a hidden Session, and does that Session count against the User's Sessions?
- Which tools does it get for reading the repo from GitHub inside the Brain (tree, file contents), and with which credential?
- How does it describe Blueprints well enough to match against them (a Namespace `description` plus labels, or a structured toolchain list)?
- What does its match / adapt / create proposal look like in the PWA, and how does the User accept, edit or reject it?
- How does it run the smoke check on a test Devbox (which tools to probe, timeout, cleanup, cost), and what happens when the check fails?
- How does the free-text describe flow feed into the same path?

## Comments
- From [Credential storage and injection](13-credential-storage-and-injection.md): the agent reads the repo from the Brain with a GitHub App installation token limited to that repo and `contents: read`. It creates Blueprints in the User's own linked Namespace workspace, and the smoke-check Devbox gets the declared Secrets as create env.
- From [PWA feature scope and UI approach](15-pwa-feature-scope.md): the proposal is reached from *Add Project* (repo picked from the GitHub App installation). A proposal that's ready or a failed smoke check sends a Web Push to the User. The UI kit is Tailwind + shadcn-svelte, phone-first.
- From [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md): the repo picker uses the gateway's `GET /api/gh/repos`. Proposal accept, edit and reject are product routes under `/api/app/*` in the Brain DO class. If the agent runs in a hidden Session, the PWA still reaches it only through allowlisted `session.*` routes.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): the Namespace credential is the User's pasted scoped token. A Devbox created *from* a Blueprint can't take `environment`/`initScript`, so a smoke-check Devbox built from the new Blueprint gets declared Secrets as spawn env on the exec, not as create env.
