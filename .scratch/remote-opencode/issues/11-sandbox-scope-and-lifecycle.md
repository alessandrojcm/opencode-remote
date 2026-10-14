# Sandbox scope and lifecycle

Type: grilling
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md), Q3 and Q4. A Sandbox is a disposable Sprite that holds a Working copy and its toolchain, mounted on the Brain over SSHFS at the same path. Settle:

1. **Scope (Q3):** one Sandbox per Project, shared by all of its Sessions, or one per Session?
   - **Shared:** concurrent Sessions edit the same Working copy and share running dev servers, the way two Sessions on a laptop do.
   - **Per Session:** each Session gets its own Sprite and checkout, mounted at its own path (for example a worktree path), so per-Session state can't collide. This costs more Sprites and mounts, and raises the question of how OpenCode's Project identity and `worktree.transform` see the extra paths. [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) checks Project identity on a mount.
   - **Or both:** shared by default, with per-Session on request.
2. **Authority (Q4):** who may reset a Sandbox, and who may destroy one?
   - Choose among the User through the Control plane, the agent through a tool, and the Control plane automatically.
   - Settled already in 08 (Q1): a Reset always commits and pushes the work in progress to a WIP branch first, and a discard needs the User's explicit choice.
   - Fly's `sprites-opencode-plugin` puts approval guards on destroy, restore and network-policy writes, which is prior art for an agent-facing tool.
   - The token model in [Credentials and rebuild](04-credentials-and-rebuild.md) has to enforce whatever is decided. An org token on the Brain can destroy any Sprite in the org.
3. **Idle and destroy:** Sprites sleep on their own. Is an unused Sandbox destroyed after some time and rebuilt from GitHub and its Blueprint when next needed, or kept until the User destroys it? Weigh the cost of keeping storage (Sprite pricing is in [research/agent-host-options.md](../research/agent-host-options.md)) against rebuild time.
4. **Creation:** in the User's diagram, the Control plane creates the Sandbox when it creates or clones a Project. Is that still the only path, or can the agent ask for a Sandbox?

## Comments

- 2026-10-12, from [Glossary and pivot ADR](03-glossary-and-pivot-adr.md): `CONTEXT.md` defines a **Sandbox** as "a Project's disposable Sprite". The **WIP branch** belongs to the Working copy, not to a Session, because a shared Sandbox mixes several Sessions' edits. If Q3 picks per-Session Sandboxes, amend both entries. **Reset** is the glossary term for item 2's reset; "destroy" stays plain English.
- Facts gathered 2026-10-12 (OpenCode V2 docs at `46172108`, `services/www/src/docs/content/build/plugins/`):
  - **Worktrees:** a plugin can add a worktree strategy through `ctx.worktree.transform`, and `worktree.directory` sets where worktrees go. The interface works on local directories: "Remote workspace provisioning is not part of this interface." A mount counts as local to OpenCode, so a strategy could create a Sandbox per worktree and mount it, within the documented interfaces.
  - **RPC:** a plugin can expose methods that other plugins and clients call (`Rpc.define`, `build/plugins/rpc.mdx`). `ctx.session.interrupt` is documented. The plugin API has no `session.list`, so a plugin tracks which Sessions are busy from events.
  - **Cost:** nothing is charged per Sprite. Cold storage is $0.02/GB-month while the data exists, and hot storage is $0.50/GB-month only while the Sprite is awake ([research/agent-host-options.md](../research/agent-host-options.md)). The `honojs/hono` Sandbox in [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) holds about 950 MB, mostly `node_modules`.
  - **Creation time:** a new Sprite always runs its whole Blueprint, because Sprites can't be created from a checkpoint. Creating the Sprite took 0.36 s and `pnpm install` 6 s, before any toolchain install.
  - **Enforcement:** the Brain's restricted `sbx-` token can destroy any Sandbox, and code on the Brain can read it (accepted in [Credentials and rebuild](04-credentials-and-rebuild.md)). Whatever this ticket decides about authority is enforced by which tools exist, not by the token.
- Round 1 answers (User, 2026-10-12: "agreed w/ all", accepting every recommendation):
  - **Q1, scope:** one Sandbox per Project, shared by all its Sessions. A Session that needs isolation uses an OpenCode worktree inside the mounted directory, e.g. `/projects/<owner>/<repo>/.worktrees/<name>`. A Sandbox therefore holds the Project's Working copies, meaning the main checkout plus any worktrees. Each Working copy has its own WIP branch, so a Reset pushes one per worktree. A Sandbox per worktree, through a worktree-strategy plugin, goes to the fog.
  - **Q2, Reset:** the User may reset from the Control plane (in shape A, from a laptop). The agent may reset through a tool with OpenCode permission `ask`, so the User approves each agent Reset. Nothing resets automatically. After a Blueprint changes, the Control plane shows the Sandbox as built from an older version and offers a Reset.
  - **Q3, destroy and discard:** a Sandbox is destroyed only inside a Reset or when the User removes the Project in the Control plane, and both push the WIP branches first. Discarding unpushed work takes the User's explicit choice in the Control plane. The agent gets no destroy tool. Since the token can't enforce this, "the agent can't destroy" means only that no tool for it exists.
  - **Q4, idle:** a Sandbox is kept until the User removes its Project. Its cold storage costs cents a month, while a rebuild costs a Blueprint run and loses everything Git doesn't carry (`.env` files, local databases, caches, other ignored files). Automatic cleanup of idle Sandboxes goes to the "Cost controls" fog.
  - **Q5, creation:** only creating or cloning a Project creates a Sandbox. In shape A that's done by hand or with a script. The agent never creates Sprites, and a Reset's replacement doesn't count as a new Sandbox. A throwaway Sprite to prove a Blueprint works belongs to the Blueprint fog.
- Fact added 2026-10-12: OpenCode documents a prompt-admission hook (`session.hook("prompt")`, `build/plugins/index.mdx` "Prompt admission"), so a plugin can turn away new prompts on a Project.
- Round 2 answers (User, 2026-10-12: "agreed", accepting every recommendation):
  - **Q6, where lifecycle runs:** a global plugin on the Brain owns all of it: creating a Sandbox, running its Blueprint, cloning, Reset, and destroying when a Project is removed. It exposes documented RPC methods. The Control plane's "create Project", "Reset" and "remove Project" call them through the proxy, and so does the agent's Reset tool. In shape A, a laptop calls the same RPC. The Control plane needs no Sandbox token. The plugin holds a Sprite Task while lifecycle work runs.
  - **Q7, busy Sessions:** the agent's Reset tool refuses while any other Session on the Project has a running turn. The User's Reset lists the busy Sessions and offers "interrupt them and Reset". During a Reset the plugin turns away new prompts on the Project ("Sandbox is resetting") and fails Shell commands at once instead of letting them hang. The agent's own Reset call returns once the new Sandbox is mounted, and its turn continues there.
  - **Q8, Reset order:** build, then swap. The plugin pushes the WIP branches and creates the replacement under a new name (e.g. `sbx-<owner>-<repo>-<n>`). It runs the Blueprint, clones, and recreates the worktrees at the same paths on their WIP branches. Only then does it remount and destroy the old Sandbox. If the build fails, the old Sandbox is remounted. The Brain's token needs one Sprite of headroom under its cap, and a Sandbox's name and URL change with every Reset.
  - **Q9, removing a Project:** its Sessions stay on the Brain as readable history, and prompt admission refuses new prompts on them. Deleting them is a separate checkbox in the Control plane. Cloning the same repository at the same path again may reattach them (UNVERIFIED: depends on Project identity on a mount).

## Answer

Resolved 2026-10-12 in two rounds of grilling. The User accepted every recommendation; details are in the Comments above.

1. **Scope:** one Sandbox per Project, shared by all of its Sessions. A Session that needs isolation works in an OpenCode worktree inside the mounted directory (e.g. `/projects/<owner>/<repo>/.worktrees/<name>`). A Sandbox therefore holds the Project's **Working copies**, meaning the main checkout and its worktrees, and each Working copy has its own WIP branch. A Sandbox per worktree, through a worktree-strategy plugin, goes to the fog. `CONTEXT.md` is amended (Sandbox, Working copy, Reset).
2. **Authority:**
   - **Reset:** the User through the Control plane (in shape A, from a laptop), or the agent through a Reset tool with OpenCode permission `ask`. Never automatic: after a Blueprint changes, the Control plane only shows that the Sandbox is out of date and offers a Reset.
   - **Destroy:** only inside a Reset, or when the User removes the Project. Both push every WIP branch first.
   - **Discard:** only by the User's explicit choice in the Control plane.
   - **The agent has no destroy tool.** The Brain's token could still destroy Sandboxes, so this rests on which tools exist, not on the token.
3. **Idle:** a Sandbox is kept until its Project is removed. Its cold storage costs cents a month, while a rebuild costs a Blueprint run and loses what Git doesn't carry. Cleaning up idle Sandboxes goes to the "Cost controls" fog.
4. **Creation:** only creating or cloning a Project creates a Sandbox. The agent never creates Sprites, and a Reset's replacement isn't a new Sandbox.
5. **Mechanism (Q6–Q9):**
   - **Owner:** a global plugin on the Brain owns the whole Sandbox lifecycle and exposes it over documented plugin RPC. The Control plane and the agent's tool are its callers. The Destination's Control plane line now reads "asks the Brain to create, reset or destroy Sandboxes".
   - **Busy Sessions:** a Reset refuses while another Session on the Project is busy, unless the User chooses "interrupt them and Reset". While it runs, the Project turns away new prompts and fails Shell commands at once.
   - **Order:** build the replacement under a new name, then swap. A failed build leaves the old Sandbox in place. The token cap is therefore the number of Projects plus one.
   - **Removing a Project:** its Sessions stay as history unless the User also chooses to delete them.

Handed on:

- [Credentials and rebuild](04-credentials-and-rebuild.md): the cap, and the Control plane needing no Sandbox token.
- [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md) and [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md): the lifecycle RPC and the Sandbox controls.
- [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md): worktrees on the mount, build-then-swap, and Project identity after a re-clone.
- [Previews and background jobs on a Sandbox](12-previews-and-background-jobs.md): a URL that changes with each Reset, and worktrees competing for one port.
- [Config repo for Customizations and Blueprints](13-config-repo.md): the Brain plugin reads Blueprints.
