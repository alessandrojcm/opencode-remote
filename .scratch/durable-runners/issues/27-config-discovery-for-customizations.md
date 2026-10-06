# Config discovery for Brain and Project Customizations

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

How do we make OpenCode V2 in the Brain see both config levels the way vanilla does: global Customizations stored in the Brain (DO SQLite/R2), and Project Customizations in the Project's repo (`opencode.json`, `.opencode/`, `.agents/`, `AGENTS.md`), which lives on the Devbox, or on GitHub when no Devbox is running?

Today discovery is Location-scoped (cached by `(directory, workspaceID)`) and reads through the host `FSUtil`/NodeFileSystem, never through the Workspace driver's `Environment.files`. In workerd, global config resolves to a non-durable `<tmpdir>/opencode/config`, and only the inline `config.content` is reliable.

Find the cheapest seam that chains the two levels with vanilla precedence:
- a bridge plugin that uses the skill, agent and command transforms;
- replacing the `FSUtil`/`ConfigDiscovery` nodes through the internal `ServerFetch` overrides, or the proposed upstream replacements option;
- a virtual filesystem behind `FSUtil`;
- mirroring files into the isolate.

Cover config documents, `AGENTS.md`/instructions, skills/agents/commands, and Project plugins (which need [Agent-written plugins via Worker Loader](25-worker-loader-for-opencode-plugins.md)-style loading from the Devbox checkout). Also cover reload when the agent edits either level, and behaviour when the Session has no Devbox. Cite the V2 source (`opencode` project reference, branch `v2`).
