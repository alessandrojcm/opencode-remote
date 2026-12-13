# OpenCode remote agent

An experiment in running vanilla OpenCode V2 as a cloud agent for one User: a long-lived Brain holding every Session, a disposable Sandbox per Project, and a thin Control plane in front.

## Language

### People

**User**:
A person with their own isolated set of Projects, credentials, and Sessions.
_Avoid_: Account, tenant, customer

**Sign-in**:
One device allowed to reach the User's Brain: on the User's tailnet under their own login, and paired with the Brain through a stock OpenCode client. Revoking or expiring it ends the Sign-in, never a Session.
_Avoid_: Login session, session (when meaning authentication)

### Machines

**Sprite**:
Fly.io's persistent Linux microVM, the kind of machine the Brain and every Sandbox run on. Say Brain or Sandbox when the role matters.
_Avoid_: Machine (Fly Machines are a different product), VM, container, Devbox

**Brain**:
The User's one long-lived Sprite and the OpenCode server running on it, which holds every Session and global Customization. Each User has exactly one.
_Avoid_: Server, backend, host, "the Sprite"

**Sandbox**:
A Project's disposable Sprite, holding its Working copies and toolchain. All of the Project's Sessions share it. It lives until the User removes the Project, and a Reset replaces it.
_Avoid_: Devbox, environment, container, workspace

**Working copy**:
A checkout of a Project's repository on its Sandbox, at the same path the Brain's OpenCode sees it, reached through routed host seams (ADR 0004), not a mount: the main checkout, or a worktree of it that keeps one Session's edits apart. The Brain keeps no copy of its own.
_Avoid_: Worktree (when meaning any checkout), clone, mount, project directory

**Control plane**:
What stands between the User's devices and the Brain: the relay, a node on the User's tailnet in a Cloudflare Durable Object, which checks the caller's tailnet identity and Sign-in and wakes the Brain through its private Sprite URL (ADR 0006). It has no UI of its own; the User works through stock OpenCode clients, and manages Projects and Sandboxes by asking the agent. Fly's own management API is the Sprites API, not the Control plane.
_Avoid_: Gateway, Worker (when meaning all of it), backend, dashboard

### Work

**Project**:
A GitHub repository the User works on, plus its settings and its Sandbox.
_Avoid_: Workspace, repo (when meaning the settings too)

**Session**:
One OpenCode conversation with an agent, scoped to a Project. Its record lives on the Brain; its Shell commands run on the Project's Sandbox.
_Avoid_: Run, thread, chat, login session

**Preview**:
A named entry for an application server in one Working copy, reached through a stable private URL. Its identity and definition survive sleep and Reset; its running process does not.
_Avoid_: Deployment, Sprite URL, Session

**Customization**:
A skill, plugin, agent, command, instruction, or config a User (or the agent acting for them) adds to OpenCode, at one of two levels, as in vanilla OpenCode. A **global Customization** belongs to the User, applies to all their Projects, lives in their Config repos, and is loaded by the Brain independently of any Sandbox. A **Project Customization** lives in the Project's repository and persists through version control.
_Avoid_: Extension, add-on, self-modification (as a noun)

**Config repo**:
One of the User's own GitHub repositories that the Brain keeps a clone of as their global Customizations: a skills repo, an OpenCode config repo, or both. The User attaches one; the agent edits it but never attaches or swaps one on its own. Not a Project: it has no Sandbox.
_Avoid_: Dotfiles, settings repo, Project (when meaning these)

**Brain plugin**:
A plugin that ships with this product, inside the Brain's server, and makes the Brain work, such as owning the Sandbox lifecycle or keeping the Brain awake during a turn. Not a Customization: it is never edited on the Brain and doesn't live in a Config repo. It changes only through a product release, even when the User or the agent wrote the change. Product features that don't touch Sessions, tools or permissions belong to the server itself, not to a Brain plugin.
_Avoid_: Built-in plugin (OpenCode's own), global plugin (when meaning these)

**Secret**:
A named application value belonging to one Project (e.g. `DATABASE_URL`), including a development substitute or a credential for a real service. A Blueprint may request its name, but the value belongs to the Project, not the Blueprint or a global Config repo. The Project chooses its storage and how its processes receive it. Code that receives a Secret can read it. Separate from the Brain's own credentials and provider credentials held by Connectors.
_Avoid_: Env var (when meaning the stored value), credential (when meaning a provider login), token

### Keeping the Brain

**Brain backup**:
The continuously updated copy of the Brain's own state (its Sessions, logins and Project records), kept off the Brain so a new Brain can be restored from it. Customizations come back from Config repos; Project Secrets come back from their Project repositories, with the appropriate decryption identities.
_Avoid_: Checkpoint (a Sprite's, which dies with it), snapshot, WIP branch

**Brain move**:
Replacing the Brain with a new Sprite, built from scratch and restored from the Brain backup, while the old one still runs. When the old Brain is already gone, the same replacement is a **Brain rebuild**. The User destroys the old Brain once the new one works.
_Avoid_: Reset (a Sandbox's), migration, restore (a checkpoint's)

### Building and resetting Sandboxes

**Blueprint**:
A reusable, named definition of a Sandbox's toolchain (what gets installed and which Secrets it needs), shared by any of the User's Projects. It lives in the User's OpenCode config repo.
_Avoid_: Template, environment, image

**Project setup**:
What one Project adds on top of its Blueprint: which Blueprint it uses, and the steps run after the code is checked out. It belongs to the Project's record on the Brain, not to any repository.
_Avoid_: Bootstrap, init script, Blueprint (when meaning the per-Project part)

**Reset**:
Replacing a Project's Sandbox with a freshly built one while keeping its work: each Working copy's WIP branch is pushed first and checked out again on the new Sandbox. The User or the agent (with the User's approval) asks for one; nothing resets on its own.
_Avoid_: Restore (a Sprite checkpoint's), revert (OpenCode's per-step undo), rebuild, recreate

**WIP branch**:
A branch on the Project's remote holding everything in a Working copy that isn't on the remote yet, pushed before its Sandbox is reset or destroyed. A Sandbox is never destroyed until that push lands, unless the User explicitly discards the work.
_Avoid_: Checkpoint (a Sprite's), Snapshot (OpenCode's undo history), Session branch, stash, backup
