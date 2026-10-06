# Durable Object topology and ownership

Type: grilling
Status: resolved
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
- Fact (Cloudflare Workers limits): the 6-connection limit only counts connections still waiting for response headers, so streams that are already open don't count. Memory is 128 MB per isolate; going over lets in-flight requests finish and starts a fresh isolate. With unlimited Sessions, memory and CPU are the likely first failures, not connections.
- Grilling round 3 (user):
  - Q6: a Project's OpenCode directory is `/projects/<owner>/<repo>`, one Project per GitHub repo per User. In workerd, OpenCode derives the Project ID from this path, and the Devbox checkout uses the same path.
  - Q7: the edge Worker authenticates, then routes with `idFromName(<stable user id>)`. There's no registry DO. Where the id comes from is decided in [Auth and User isolation](10-auth-and-user-isolation.md).
  - Q8: the Brain owns Devbox lifecycle state through the Namespace Workspace driver and multiplexes idle checks on one DO alarm. Whether to put a separate DO per Devbox for the transport is left to [Brain-to-Devbox transport](23-brain-to-devbox-transport.md).
- Grilling round 4 (user), Q5: the Brain is just OpenCode. It stores only what OpenCode stores, with no product tables for now. A Project is OpenCode's Project at `/projects/<owner>/<repo>`, and a Session's Devbox is OpenCode's Workspace binding. Any Project setting OpenCode doesn't already model, such as the Blueprint reference, has to be expressed through OpenCode config (global or Project) or Workspace driver options. [Blueprint definition and authorship](12-blueprint-definition.md) has to fit that.
- Grilling round 5 (user):
  - Q9: Worker Loader IDs are always `<userId>:<hash of code + config>`, so a loaded Dynamic Worker and the bindings in its env are never shared across Users.
  - Q10: the [Self-written plugin hot-load spike](26-self-written-plugin-spike.md) is reframed. Its primary hypothesis is the Brain itself as a Dynamic Worker (OpenCode plus plugins bundled, native in-isolate). The bridge is the fallback. It should also explore Cloudflare Sandbox as a plugin runtime.
  - Fact: vanilla's native TypeScript and npm loading is Bun (`Bun.Transpiler`/`resolveSync` in `packages/plugin/src/source.bun.ts`, `Npm.Service` install in `packages/core/src/plugin/module.ts`). Worker Loader takes JS/Python strings only, with no build step. So compilation is unavoidable on workerd, via `@cloudflare/worker-bundler` or Bun on the Devbox.

## Answer

**One Brain per User.** Each User's Brain is a single OpenCode V2 instance in one SQLite-backed DO, holding all of their Projects, Sessions, credentials and global Customizations. The User is the isolation boundary.

- **Routing:** the edge Worker authenticates the User and routes with `idFromName(<stable user id>)`. There's no registry DO.
- **Storage:** the Brain stores only what OpenCode stores, with no product tables. A Project is OpenCode's Project at `/projects/<owner>/<repo>` (in workerd, OpenCode derives the Project ID from this path, and the Devbox checks out at the same path). A Session's Devbox is the Namespace Workspace driver's binding. Any other Project setting, such as the Blueprint reference, must be expressed through OpenCode config or Workspace driver options.
- **Devbox lifecycle:** the Brain owns it, with idle checks multiplexed on one DO alarm. Whether the transport gets a separate DO per Devbox is left to [Brain-to-Devbox transport](23-brain-to-devbox-transport.md).
- **Concurrency:** Sessions are not capped. The walking skeleton stress-tests until something breaks. Memory (128 MB per isolate) and single-thread CPU are the likely first limits, not the 6-connection cap, which only counts connections waiting for headers. Splitting into one Brain per Session is the fallback.
- **Customizations:** two levels, as in vanilla. Global ones live in the Brain; Project ones live in the repo. They're chained through the config source from [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md).
- **Plugins:** Worker Loader IDs are prefixed with the User. The plugin spike now tests the Brain itself as a Dynamic Worker first, with the bridge as fallback and Sandbox to explore.
