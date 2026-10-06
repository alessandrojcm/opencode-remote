# Namespace Devbox API capabilities

Type: research
Status: open
Blocked by: none
Research: branch `research/namespace-devbox-api`, findings at `.scratch/durable-runners/research/namespace-devbox-api.md` on that branch
Map: [../map.md](../map.md)

## Question

What can Namespace's API/SDK do for a Devbox driven remotely from a Cloudflare Worker? Specifically: create and destroy machines (from a base image or custom image/Dockerfile), deadlines/TTLs and auto-destroy, run commands and stream output, read/write/list/search files, interactive terminals (PTY), network reachability from a Worker (public endpoints, auth tokens), startup latency, pricing per minute and per size, and API auth model (per-account tokens, workload identity). Which of these are callable over plain HTTP/fetch from workerd (no Node-only SDK)?
