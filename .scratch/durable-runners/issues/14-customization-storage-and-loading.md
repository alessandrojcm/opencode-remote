# Customization storage and loading

Type: grilling
Status: open
Blocked by: 03, 09, 26, 27, 34
Map: [../map.md](../map.md)

## Question

Given what the DO can do at runtime, how are Customizations (skills, plugins, agents, config) stored, versioned, loaded, and rolled back? How does the agent write a new plugin for itself and have it take effect, and what stops a bad self-written plugin from bricking the Brain?

## Comments

- Agent-written plugins must reload without a redeploy, like OpenCode on Bun; the user rejected a rebuild-and-redeploy pipeline as the default answer. Decide after [Self-written plugin hot-load spike](26-self-written-plugin-spike.md).
- From [Durable Object topology and ownership](09-durable-object-topology.md): Customizations follow vanilla's two levels. Global ones are stored in the Brain; Project ones live in the Project's repo. Loading depends on [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md).
- From [Config discovery for Brain and Project Customizations](27-config-discovery-for-customizations.md): decide the revision and pinning policy for a Session's Project tree (Devbox checkout vs a pinned GitHub tree), and how remote entries avoid synthetic disk paths.
- From [Self-written plugin hot-load spike](26-self-written-plugin-spike.md): plugins load natively into a Brain that runs as a Dynamic DO Facet. OpenCode is prebuilt; the supervisor keeps plugin revisions, bundles them at runtime, swaps by abort and restart, and rolls back on a failed health check. Still open: the revision store (supervisor SQLite vs Artifacts), how Project plugins combine into one User Brain, Effect plugin sharing, health checks that don't rely on a timeout, and swapping during a running turn.
