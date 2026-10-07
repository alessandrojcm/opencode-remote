# Credential storage and injection

Type: grilling
Status: open
Blocked by: 05, 06, 10
Map: [../map.md](../map.md)

## Question

Where do a User's credentials live (model providers, GitHub, Namespace, MCP), how are they encrypted, and how do they reach the Brain and the Devbox (e.g. a short-lived GitHub token scoped to the Project's repo for push)? GitHub App vs OAuth App for repo access. What the agent can and cannot read.

## Comments

- From [Auth and User isolation](10-auth-and-user-isolation.md): the User signs in with GitHub (OAuth code flow at the edge Worker) to prove who they are. Decide here whether repo access reuses that GitHub integration or uses a separate GitHub App. Requirement: a Devbox must never hold a credential that reaches beyond its own User and Session (e.g. no account-wide Namespace token).
- From [Blueprint definition and authorship](12-blueprint-definition.md): a Blueprint declares the *names* of the secrets it needs, and this ticket decides where their values live and how they reach the Devbox (Namespace Blueprint `environment` takes plain strings only, and the spec file has `from_secret_id`). The [Provisioning agent](28-provisioning-agent.md) also needs read access to the repo on GitHub from the Brain before any Devbox exists. Private checkout on Namespace needs its GitHub app on the org; decide whether to rely on that or inject a scoped token.
