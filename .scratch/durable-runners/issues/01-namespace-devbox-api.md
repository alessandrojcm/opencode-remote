# Namespace Devbox API capabilities

Type: research
Status: resolved
Blocked by: none
Research: branch `research/namespace-devbox-api`, findings at `.scratch/durable-runners/research/namespace-devbox-api.md` on that branch
Map: [../map.md](../map.md)

## Question

What can Namespace's API/SDK do for a Devbox driven remotely from a Cloudflare Worker? Specifically: create and destroy machines (from a base image or custom image/Dockerfile), deadlines/TTLs and auto-destroy, run commands and stream output, read/write/list/search files, interactive terminals (PTY), network reachability from a Worker (public endpoints, auth tokens), startup latency, pricing per minute and per size, and API auth model (per-account tokens, workload identity). Which of these are callable over plain HTTP/fetch from workerd (no Node-only SDK)?

## Answer

Namespace covers every operation the Brain needs: create/start/stop/delete, detached commands with replayable logs, file read/write/list, and PTY. But the TypeScript SDK targets Node, and it's unverified whether it runs on workerd. The public API is Connect RPC over HTTP (unary calls are JSON `POST` + bearer token), so a Brain can drive lifecycle over `fetch`. Command, file and PTY transports over raw HTTP still need proving. Deleting a Devbox removes its storage, and max runtime is plan-bounded (4h/5h/24h). Pricing is $0.004 per Devbox Minute (Linux S = 1×). Cloudflare isn't a documented OIDC federation source, so use a scoped Namespace token held as a Worker secret for now. Full findings: [research/namespace-devbox-api.md](../research/namespace-devbox-api.md).

## Comments

- New research ticket graduated: [Namespace API from workerd](16-namespace-api-from-workerd.md) (raw Connect transports + OIDC trust), now blocking the walking skeleton.
- Pooled/warm Devboxes ruled out of scope (conflicts with one throwaway Devbox per Session).
