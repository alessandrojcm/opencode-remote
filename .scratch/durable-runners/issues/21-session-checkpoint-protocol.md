# Session checkpoint protocol

Type: grilling
Status: open
Blocked by: 11
Map: [../map.md](../map.md)

## Question

How does a Session's work get safely checkpointed to GitHub? Ref naming (e.g. `opencode/<session>`), cadence (per turn, on idle, before destroy), commit authorship and message, handling of ignored files and push failures/conflicts, what happens on a forced hard-deadline kill, branch retention and cleanup, and the User-visible "last checkpointed commit" state.
