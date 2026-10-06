# Config discovery for Brain and Project Customizations

Type: research
Status: resolved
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

## Answer

The cheapest faithful seam is a new location-aware `ConfigSource`/provider beneath `Config`, replaced by workerd. It should materialize an ordered entry stream: Brain-global Customizations first, then Project Customizations from the Devbox checkout or—when no Devbox exists—a pinned GitHub tree, followed by vanilla explicit/direct/inline layers. That preserves vanilla's consumer-side, last-entry-wins precedence without emulating a filesystem. It must supply parsed/materialized config, agent, command, skill, and instruction content, because today directory entries make the config plugins rescan `FSUtil` host paths. On a Brain or Project revision change, the provider reloads and publishes `config.updated`; existing scanner plugins already debounce and rebuild their registries. Do not use a bridge transform as the main path (it reimplements every config consumer), nor a virtual `FSUtil` (it has Node `readdir`/glob bypasses and needs Watcher/path emulation). Project plugins remain declarations activated through the separate constrained Worker-Loader bridge—not arbitrary in-Brain imports. Full findings: [config-discovery-for-customizations.md](../research/config-discovery-for-customizations.md).

## Comments

- Follow-up: design materialized entry/file types (or provider-owned scanners) so remote content does not require synthetic disk paths.
- Follow-up: define Devbox/GitHub Project tree revision and Session pinning policy; GitHub authentication and automatic branch-head refresh are **UNVERIFIED** product choices.
- Follow-up: connect Project-plugin declarations to the remote Worker-Loader bridge with revisioned activation and rollback.
