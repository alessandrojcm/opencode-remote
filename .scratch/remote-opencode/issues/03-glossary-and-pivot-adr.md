# Glossary and pivot ADR

Type: grilling
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

`CONTEXT.md` still defines the Durable Object design: Brain, Devbox, Checkpoint, Blueprint, Project setup, Setup proposal and Smoke check. Settle the glossary for the [map](../map.md) now that [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md) has split the host into a brain and per-Project Sandboxes, and decide whether the pivot gets an ADR. This carries round 2 Q2 and Q7 of [Chart the native-OpenCode slice](01-chart-native-opencode.md), plus the glossary question ticket 08 left open.

- **Proposed terms:**
  - **Brain** (revived): the long-lived Sprite running `opencode serve`, which holds every Session and global Customization. It used to mean the Durable Object.
  - **Sandbox:** a Project's disposable Sprite, holding its Working copy and toolchain. It replaces Devbox.
  - **Working copy:** the Project's checkout. It physically lives on the Sandbox and is mounted on the Brain at the same path.
  - **Control plane:** the Cloudflare Worker plus the PWA. It handles sign-in, the proxy to the Brain, Web Push, Project creation, GitHub, Blueprints and Sandbox lifecycle. It replaces the earlier proposal "Gateway".
  - **Sprite:** Fly's word for either machine. Should the glossary keep the vendor word for the machine kind and use Brain and Sandbox for the roles, or use a neutral word (Machine, Workstation)?
- **Reword:** Project, Session and Customization, so that they live on the Brain while each Project's Working copy lives on its Sandbox.
- **Keep:** User, Sign-in, Secret.
- **Blueprint** returns as the setup a Sandbox is built from. Its format is fog on the map, and where it lives is [Config repo for Customizations and Blueprints](13-config-repo.md). Does Project setup come back with it?
- **Checkpoint** collides with Sprite checkpoints. Ticket 08's reset pushes work in progress to a Session branch first (Q1), and that's the old Checkpoint idea. Name it without the word, e.g. "Session branch".
- **Drop:** Devbox, Setup proposal and Smoke check, unless Blueprints bring them back.
- **Archive:** move the old glossary to `.scratch/durable-runners/CONTEXT.md`, so that effort's tickets still read correctly.
- **ADR:**
  - Record `docs/adr/0002`: "OpenCode runs unchanged on a Brain Sprite; each Project's Working copy lives on a Sandbox Sprite mounted over SSHFS; Cloudflare only fronts it; documented interfaces only"? The decision is hard to reverse, surprising in a repo named `opencode-durable-objects`, and the result of a real trade-off.
  - ADR 0001 (SSH as the only Brain-to-Devbox transport) would become superseded. SSH comes back, but as SSHFS and `ssh` through `sprite proxy` from a stock server, not as an `ssh2` connection inside a Workspace driver.
  - Should the ADR wait for [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) to say go?

## Comments

- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). The proposal of one Sprite named "Sprite" plus a Cloudflare "Gateway" became Brain, Sandbox, Working copy and Control plane. Blueprint moved from Drop to Keep.
- Grilling round 1 (2026-10-12): Q1–Q15 were asked, and the User agreed with every recommendation. Facts checked first:
  - Fly's homepage calls Sprites "full Linux computers designed for agents, not sandboxes", and uses "control plane" for its own dashboard and API.
  - Fly Machines are a separate Fly product.
  - Nothing in the repository links to `CONTEXT.md` by path except `AGENTS.md`.
  - The scenario that renamed the Session branch: two Sessions edit one shared Working copy, and a Reset pushes both Sessions' edits in one commit, so the branch can't belong to either Session.

## Answer

Resolved 2026-10-12.

- **Glossary:** [`CONTEXT.md`](../../../CONTEXT.md) is now "OpenCode remote agent".
  - **Brain** (revived): the User's one long-lived Sprite together with the OpenCode server on it, holding every Session and global Customization.
  - **Sprite** stays as the vendor word for the kind of machine. Brain and Sandbox are the roles. Avoid "Machine", because Fly Machines are a different product.
  - **Sandbox:** a Project's disposable Sprite. It replaces Devbox. [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md) may change it to per-Session.
  - **Working copy:** any checkout of the Project's repository on its Sandbox, worktrees included. It's mounted on the Brain at the same path, and the Brain keeps no copy of its own.
  - **Control plane:** the Worker and the PWA it serves, as one term. It replaces "Gateway". Fly's side is "the Sprites API". The PWA gets no term of its own yet.
  - **Project:** always backed by a GitHub repository.
  - **Session**, **Customization** and **Secret:** reworded for the Sandbox. Where global Customizations are stored is left to [Config repo for Customizations and Blueprints](13-config-repo.md), and Secrets may change with [Credentials and rebuild](04-credentials-and-rebuild.md).
  - **User** and **Sign-in:** unchanged.
  - **Reset:** new. **WIP branch** replaces Checkpoint. It belongs to the Working copy, not to a Session, and a Sandbox is never destroyed until it has been pushed, unless the User explicitly discards the work.
  - **Blueprint:** returns without the image, the machine size or the immutability. Versioning is fog.
  - **Project setup:** kept.
  - **Dropped:** Devbox, Setup proposal and Smoke check. The last two are noted in the map's Blueprint fog.
- **Archive:** the old glossary is at [`.scratch/durable-runners/CONTEXT.md`](../../durable-runners/CONTEXT.md), and that effort's map points to it.
- **ADRs:**
  - [0002 OpenCode runs unchanged on a Brain Sprite, and Cloudflare only fronts it](../../../docs/adr/0002-opencode-unchanged-on-brain-sprite.md) is accepted.
  - [0003 Each Project's Working copy lives on a Sandbox Sprite mounted over SSHFS](../../../docs/adr/0003-working-copy-on-mounted-sandbox.md) is `proposed`. [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) accepts it on a go or supersedes it on a no-go; a comment there says so.
  - [0001](../../../docs/adr/0001-ssh-only-devbox-transport.md) is superseded by 0002. It stays in place, with a note pointing to the archived glossary.
- **Prose:** glossary terms are capitalised in the map and in the open tickets. Resolved tickets keep their wording.
