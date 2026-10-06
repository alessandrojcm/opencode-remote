# Durable Object topology and ownership

Type: grilling
Status: claimed
Blocked by: 02, 05
Map: [../map.md](../map.md)

## Question

Which Durable Objects exist and what does each own? One Brain per User, per Project, or per Session? Where do Project metadata, Blueprints, Customizations, and the Session-to-Devbox mapping live? How does one OpenCode instance address many Projects/Sessions, and what is the isolation boundary between Users?

## Comments

- Grilling round 1 (user):
  - Concurrency: no cap on concurrent Sessions per User. Let OpenCode run as it does vanilla and find where it breaks; the slice is a stress test.
  - Customization scope: works exactly like vanilla OpenCode. There's a global level and a per-Project level of config.
- Fact (V2 source): config, agent, command, skill, plugin and `AGENTS.md` discovery is Location-scoped and cached by `(directory, workspaceID)`. It reads through the host `FSUtil`/NodeFileSystem, never through the Workspace driver's `Environment.files`. In workerd, global config resolves to `<tmpdir>/opencode/config`, which isn't durable, and project discovery reads the Brain isolate's filesystem, not the Devbox. The SDK `instances` hook scopes plugins only, not Config. The non-disk entry points are `config.content` and the plugin transforms for skills, agents and commands. Project identity comes from the Git remote or root commit when `.git` is visible to the host; otherwise it's a hash of the directory.
- Grilling round 2 (user):
  - Q1: one Brain per User, a single OpenCode instance for all of a User's Projects and Sessions. This supersedes the "one Brain per Session" framing in the Cloudflare agent primitives catalogue. The fallback, splitting into one Brain per Session behind a User DO, applies only if the stress test shows it's needed.
  - Q4: both config levels count as Customizations. Global ones live in the Brain. Project ones stay in the Project's repo, the vanilla way. How to chain the two (perhaps via a plugin) graduated to [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md).
