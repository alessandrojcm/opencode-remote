# Blueprint definition and authorship

Type: grilling
Status: open
Blocked by: 01
Map: [../map.md](../map.md)

## Question

What is a Blueprint concretely (Namespace image/Dockerfile, setup script, devcontainer.json, services), where is it stored, and who writes it — the User, the agent (self-provisioning on first Session), or detection from the repo? How is a Blueprint built and cached so Devbox startup is fast, and how is it changed over time?

## Comments

- From [Durable Object topology and ownership](09-durable-object-topology.md): the Brain stores only what OpenCode stores. The Blueprint (or a reference to it, e.g. a Namespace Blueprint name or version) must live in OpenCode config (global or Project, e.g. the repo) or in Workspace driver options, not in a product table. Note the name clash: Namespace has its own "Blueprint" object; say "Namespace Blueprint" when that is what you mean.
