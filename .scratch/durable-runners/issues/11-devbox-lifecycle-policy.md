# Devbox lifecycle policy

Type: grilling
Status: open
Blocked by: 01, 07
Map: [../map.md](../map.md)

## Question

When is a Devbox created and destroyed? Working hypothesis: Sessions never end on their own (they live cheaply in the Brain); a Devbox is created lazily on the first tool call, destroyed after N idle minutes and always by a hard deadline, and rebuilt from the Blueprint plus the Session branch on the next tool call. Pick N, the deadline, what counts as activity, and how the agent and User see Devbox state.

## Comments

- Research surfaced a real choice: Namespace idle **stop** keeps the filesystem and restarts quickly, while **destroy** is fully throwaway but depends on a successful checkpoint push. See [Persisting uncommitted Devbox work](07-devbox-workspace-persistence.md).
- Use DO alarms for idle checks ([Cloudflare agent primitives catalogue](05-cloudflare-agent-primitives.md)); map onto the OpenCode Workspace driver `suspendForIdle`/`destroy` ([OpenCode V2 remote execution seam](02-opencode-remote-execution-seam.md)).
