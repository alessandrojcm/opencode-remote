# Namespace Devbox limits per User

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

[SSH Workspace driver walking skeleton](41-ssh-workspace-driver-skeleton.md) couldn't create a second Devbox. Namespace returned `resource_exhausted: per-user devbox limit reached (1)` while the User had one other, non-ephemeral Devbox. With one Devbox per Session, that caps the User at one Session with a Devbox at a time, stopped Devboxes included ([Devbox lifecycle policy](11-devbox-lifecycle-policy.md) already notes that stopped Devboxes count toward the plan limit). From Namespace's public docs, pricing and API:

- What are the per-user and per-workspace Devbox limits on each plan? Does a stopped Devbox count? Does an ephemeral one?
- Can a workspace raise the limit, and does a scoped token's identity (`TENANT_SCOPE` vs a member) change which limit applies?
- Does the API expose the limit or current usage, so the Brain can check before provisioning?

Record what the Brain sees when it hits the limit, so the lifecycle policy can decide what a new Session does then.
