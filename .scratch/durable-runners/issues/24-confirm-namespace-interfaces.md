# Confirm Namespace's supported interfaces

Type: task (HITL)
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Before choosing a transport, get answers from Namespace (support or community channel) and gather access. Checklist for the User:

1. Ask whether `private-api.<site>.namespaceapis.com` (DevBoxService) and the `gate.<ingress-domain>` WebSocket gateway are stable, supported interfaces for non-SDK clients (e.g. Cloudflare Workers).
2. Ask whether Namespace can register a Cloudflare-issued OIDC issuer for workload federation, or recommend another Worker-compatible identity.
3. Ask whether persistent volumes can be attached to, or restored into, a *new* Devbox via API.
4. Create a Namespace account/workspace for this experiment (if not already) and mint a scoped, expiring API token for spikes; record where it is stored (never in the repo).

Resolved when the answers and the token location are recorded here.

## Comments

- From [Blueprint definition and authorship](12-blueprint-definition.md): also confirm that Blueprints can be created, listed (filtered by label) and deleted over the public Connect API from `fetch`, and what the RPC names are. Check any Blueprint count limit, whether `devboxes.create` can override `initScript`/env per Devbox when given a Blueprint, and what tools `builtin:default` ships with.
