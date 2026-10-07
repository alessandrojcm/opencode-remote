# Blueprint definition and authorship

Type: grilling
Status: resolved
Blocked by: 01
Map: [../map.md](../map.md)

## Question

What is a Blueprint concretely (Namespace image/Dockerfile, setup script, devcontainer.json, services), where is it stored, and who writes it — the User, the agent (self-provisioning on first Session), or detection from the repo? How is a Blueprint built and cached so Devbox startup is fast, and how is it changed over time?

## Comments

- From [Durable Object topology and ownership](09-durable-object-topology.md): the Brain stores only what OpenCode stores. The Blueprint (or a reference to it, e.g. a Namespace Blueprint name or version) must live in OpenCode config (global or Project, e.g. the repo) or in Workspace driver options, not in a product table. Note the name clash: Namespace has its own "Blueprint" object; say "Namespace Blueprint" when that is what you mean.
- Fact (Namespace docs, 2026-10-07): a Namespace Blueprint has `image` (required), `size`, `site`, `access`, `environment` (string map; no secret refs documented), `volumeSizeGB`, `ephemeral`, `features`, `networkPolicy`, `busyTimeoutMs`, `initScript`, `versionControl`. Each update creates a new `version`; new Devboxes use the latest, so they can't be pinned to an older one. `initScript` runs once per Devbox at first init, and its result isn't documented as cached across Devboxes. No devcontainer.json support and no repo-file auto-detection (the spec file needs an explicit `--from`). `devbox image build` builds a Dockerfile on Namespace's remote builder, pushes it to `nscr.io` and optimizes it ("a few minutes"; optimized images boot "in seconds"). There's no documented API to trigger that build from a Worker, private GHCR pulls are unverified, and so is what `builtin:default` contains. A private checkout needs the Namespace GitHub app on the org. Spec-file env supports `from_secret_id`. Cache Volumes exist but attaching them to a Devbox is unverified. No startup-latency benchmarks.
- Grilling round 1 (user): a Blueprint is a Namespace concept, reused across Projects. The agent analyses a Project and matches an existing Blueprint, adapts one with a different startup script, or creates a new one. The UI also lets the User describe a Blueprint for the app to create. This replaced the "Blueprint as a repo file" proposal.
- Grilling round 2 (user): agreed to two layers, immutable Blueprints, the split storage, and the confirm-in-UI provisioning flow. Voice dictation for describing a Blueprint comes in a later iteration.

## Answer

Decided in a grilling session (2026-10-07).

1. **Two layers.** A **Blueprint** is a reusable, catalogued Devbox definition (image, toolchains, size, declared secret names, `initScript`), realised as a Namespace Blueprint. Many Projects can share one. A **Project setup** is what one Project adds on top: which Blueprint it uses, plus a startup script run after checkout. "This Blueprint matches but needs a different startup script" means a new Project setup, not a forked Blueprint.
2. **Blueprints are immutable.** Namespace builds new Devboxes from a Blueprint's latest version and can't pin an older one. So the Brain never updates a Blueprint in place. A change creates a new Blueprint (e.g. `node-pg-2`), and Projects switch to it explicitly. Old ones are kept while any Project uses them.
3. **Storage (no product tables, per [Durable Object topology and ownership](09-durable-object-topology.md)):**
   - The catalogue is the Namespace Blueprints in the operator's workspace. Each User's are labelled and name-prefixed with their user id (`github:<id>`), and the Brain lists and uses only its own User's.
   - The Project's Blueprint choice lives in the User's global OpenCode config in the Brain, keyed by Project path (`/projects/<owner>/<repo>`). It names a catalogue entry that means nothing to other people who clone the repo.
   - The setup script lives in the repo, versioned with the code. A build uses the script at the commit it checks out (the Session branch), read through the config discovery seam ([Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md)).
4. **Authorship: match, adapt or create.**
   - When a Project is added, a **provisioning agent** (a hidden Session) reads the repo from GitHub: file tree, lockfiles, `.tool-versions`, any devcontainer.json. It needs no Devbox.
   - It proposes one of: matched X; adapt X with this setup script; new Blueprint Y. The User confirms in the UI.
   - Mid-Session, the agent may switch the Project's Blueprint or create one without asking, because it only applies on the next build. The Brain tells the agent with a non-resuming message that a rebuild (*Rebuild now*) applies it.
   - With no match and nothing created yet, the Project uses a stock default Blueprint.
5. **Creation path.** One path, two entry points: the provisioning agent's analysis, or a free-text description the User writes in the UI (voice dictation later). Both draft a Blueprint, boot one test Devbox from it, run a smoke check (expected tools present, setup script exits 0), and only then save it to the catalogue.
6. **Contents in the minimal slice.**
   - Stock public images (e.g. `node:22`, a devcontainers universal image) plus `initScript`. Nothing needs building, at the cost of running the script on every new Devbox.
   - The Blueprint declares machine size (default S), capped by a per-User maximum.
   - The Blueprint may set plain env values and declares the *names* of the secrets it needs. Values come from the User's credential store ([Credential storage and injection](13-credential-storage-and-injection.md)), never the repo or the Namespace Blueprint. A missing declared secret blocks the build with a UI prompt.
7. **Deferred to fog:** custom Dockerfile images (built by `devbox image build` on a builder Devbox, which needs Namespace credentials on a Devbox), image optimisation for faster boots, Cache Volumes, Blueprint sharing between Users, and voice dictation.

Graduated: [Provisioning agent](28-provisioning-agent.md).

## Comments

- Correction from [Credential storage and injection](13-credential-storage-and-injection.md): each User links their own Namespace workspace. Their Blueprint catalogue is the Namespace Blueprints in *their* workspace, not the operator's, so the user-id name prefix and label are no longer an isolation boundary (keep the label to tell our Blueprints from the User's others). Secret values are passed as Devbox create env by the Brain, never stored in the Namespace Blueprint or vault.
- From [Confirm Namespace's supported interfaces](24-confirm-namespace-interfaces.md): Blueprint `list` has no label filter (filter client-side), and a Blueprint-based `devboxes.create` cannot override `initScript`/`environment`, so the repo startup script runs as a post-boot exec.
