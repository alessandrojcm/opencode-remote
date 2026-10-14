---
status: superseded by ADR-0004
---

# Each Project's Working copy lives on a Sandbox Sprite mounted over SSHFS

**Superseded by [ADR 0004](0004-embedded-opencode-with-path-routed-seams.md) (2026-10-14).** The Working copy stays on a per-Project Sandbox at the same path, but OpenCode's host seams are routed to it, and nothing is mounted.

Each Project gets its own disposable Sandbox Sprite, shared by all of the Project's Sessions, which holds its Working copies (the main checkout and any OpenCode worktrees inside it) and toolchain and runs `sshd` as a Sprite Service. The Brain mounts the Project's directory over SSHFS through `sprite proxy`, at the same path on both Sprites (e.g. `/projects/<owner>/<repo>`). Unchanged OpenCode therefore reads, edits, diffs, reverts each step, and finds `AGENTS.md` and Project plugins on ordinary local paths. A Brain plugin on the documented shell hook `create.before` runs every Shell command in the Sandbox over SSH, in the same directory. The Sandbox can be Reset or destroyed without touching the Brain.

The status is `proposed` until [Mounted Sandbox prototype](../../.scratch/remote-opencode/issues/09-mounted-sandbox-prototype.md) says go, which accepts this ADR. A no-go supersedes it and reopens "documented interfaces only" in [ADR 0002](0002-opencode-unchanged-on-brain-sprite.md). Decided in [Brain and per-Project Sandboxes](../../.scratch/remote-opencode/issues/08-brain-and-project-sandboxes.md).

**On hold (2026-10-14).** The User chose to run one OpenCode server on one Sprite, with the Working copies on it, until OpenCode's Workspace driver is feature-complete (see "Interim plan" in the [map](../../.scratch/remote-opencode/map.md)). The mount's incoherence (ticket 09) wasn't fixed, and neither alternative is usable yet: the driver (ticket 19) and one server per Sandbox (ticket 20). If the driver lands, it probably supersedes this ADR.

## Considered Options

- **The Working copy on the Brain's own disk** (one Sprite for everything): the agent can't break or Reset its environment without risking every Session and Customization.
- **An SDK Workspace driver** using the Sprites exec and `/fs/*` APIs: it needs the undocumented `workspaceProviders` and a self-built listener. Snapshot (per-step revert), the file browser, Vcs, Pty, config discovery and Project identity still read the Brain's disk.
- **Fly's `sprites-opencode-plugin`** (the hosted Sprites MCP server): OpenCode stays on the outside and works through `sprites_exec` and `sprites_file_*` tools. Its native tools, diffs and per-step revert never touch the remote files.

## Consequences

- Per-step revert ("revert to this message") on Sandbox files is a requirement, and the mount provides it without replacing OpenCode's Snapshot service.
- OpenCode's terminal (Pty) spawns through `bun-pty`, bypasses the shell hook, and runs on the Brain in the mounted directory.
- Shell commands whose working directory is in one of the User's Config repos run on the Brain, and any other command outside a mounted Project is refused ([Config repo for Customizations and Blueprints](../../.scratch/remote-opencode/issues/13-config-repo.md)).
- A Reset pushes everything not yet on the remote to a WIP branch first, one per Working copy. A discard needs the User's explicit choice. Who may reset or destroy, and how, is in [Sandbox scope and lifecycle](../../.scratch/remote-opencode/issues/11-sandbox-scope-and-lifecycle.md).
