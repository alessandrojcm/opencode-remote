# Provisioning agent

Type: grilling
Status: resolved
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

- Grilling round 1 (user): the analysis must not open as a chat. It runs in the background and ends in a suggestion the User accepts; a chat is opened only when the first suggestion needs work. Agreed to the rest (app-run smoke check, setup script via a PR).

## Answer

Decided in a grilling session (2026-10-08).

1. **Form.** The provisioning agent is a hidden OpenCode agent (`hidden: true`) shipped by the Brain's own trusted plugin. Each run is an ordinary OpenCode Session under the Project's path (`/projects/<owner>/<repo>`). The Brain records its Session id in `/api/app` DO KV state, and the PWA leaves it out of the Sessions list. It is exempt from Devbox-at-creation ([Devbox lifecycle policy](11-devbox-lifecycle-policy.md)): it never gets a Devbox of its own.
2. **Background first, chat on demand.** Adding a Project starts the run with no chat on screen. The result is a **Setup proposal** card on the Project, plus a Web Push. The card offers:
   - **Accept**, blocked while any declared Secret is missing (shown inline).
   - **Edit**, to change the card's fields directly.
   - **Discuss**, which opens the provisioning Session's chat with the analysis already in it. A reply makes the agent propose again, and the card updates.
   - **Reject**, which falls back to the stock default Blueprint.
   **Re-run setup** on the Project starts a fresh run and replaces any pending proposal.
3. **Tools.** All are read-only and added by the trusted plugin:
   - `repo_tree` (paths and sizes, optional glob)
   - `repo_read` (one file, capped at 256 KB)
   - `repo_search` (GitHub code search, best-effort)
   - `blueprint_list` (the User's catalogue with recorded tool versions)
   - `propose_setup` (ends the run)
   Each repo call mints a fresh installation token limited to that repo with `contents: read`. The run pins the default branch's HEAD commit at start, and the proposal records it. There are no OpenCode file tools, no bash and no web access.
4. **Proposal shape.** `propose_setup` takes:
   - the outcome: `match`, `adapt` or `create`
   - the Blueprint name, or a draft (image, `initScript`, size, plain env, declared Secret names)
   - the setup script
   - the expected tools
   - a one-line rationale
   - the pinned commit
   The Brain stores it in DO KV, and Accept, Edit and Reject are `/api/app/*` routes ([Browser-to-Brain API contract](19-browser-to-brain-api-contract.md)).
5. **Matching.** Matching runs on structured facts, not prose: each Blueprint keeps the tool versions its last passing Smoke check recorded (e.g. `node 22.11, pnpm 9, psql 16`), alongside image, size and declared Secret names. Where to keep that record still follows the no-product-tables rule. Use Namespace Blueprint labels or description if they're large enough. Otherwise use a `blueprints` entry in the User's global config in the Brain, which the skeleton has to verify.
6. **Smoke check: run by the Brain as fixed code, not by the agent.**
   1. Create the draft Namespace Blueprint labelled `draft`.
   2. Boot a size S Devbox from it.
   3. Check the code out through the Git proxy.
   4. Run the setup script with the declared Secrets as spawn env, with a 15-minute timeout.
   5. Run each expected tool's version probe and record the output.
   6. Delete the Devbox in `finally`.
   On a pass, the `draft` label comes off and the recorded versions are saved. On a failure, the draft Blueprint is deleted. The usual cost is about 10 Devbox minutes (about $0.04).
   - On a failure, the logs go back to the provisioning Session and the agent revises and retries on its own up to 2 times. After that it sends a Web Push and the card shows the failure.
   - Which outcomes run it: `create` runs the full check, and `adapt` runs the existing Blueprint plus the new script. `match` runs only if the repo's setup script differs from the one last checked for that Blueprint and Project.
7. **Where the setup script lands.** For `adapt` or `create`, the smoke-check Devbox commits the script to an `opencode/setup` branch and pushes it through the Git proxy, which allows any branch except the default. The Brain then opens a PR. Until the PR is merged, a Devbox build whose checked-out commit has no setup script falls back to the one on `opencode/setup`. Consequence: the GitHub App also needs `pull_requests: write` ([Credential storage and injection](13-credential-storage-and-injection.md)).
8. **Free-text describe.** Settings → Blueprints → *Describe a Blueprint* runs the same agent in a Session under a non-Project directory (`/blueprints`), with no repo tools. It can only `create`, and its Smoke check checks tools only.
9. **Model.** The User's default model, overridable for the `provision` agent in global config like any agent.
10. **Glossary.** **Setup proposal** and **Smoke check** were added to `CONTEXT.md`.
