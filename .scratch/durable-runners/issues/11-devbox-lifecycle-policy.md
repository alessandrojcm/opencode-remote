# Devbox lifecycle policy

Type: grilling
Status: open
Blocked by: 01, 07
Map: [../map.md](../map.md)

## Question

When is a Devbox created and destroyed? Working hypothesis: Sessions never end on their own (they live cheaply in the Brain); a Devbox is created lazily on the first tool call, destroyed after N idle minutes and always by a hard deadline, and rebuilt from the Blueprint plus the Session branch on the next tool call. Pick N, the deadline, what counts as activity, and how the agent and User see Devbox state.
