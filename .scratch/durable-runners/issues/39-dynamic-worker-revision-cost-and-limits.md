# Dynamic Worker revision cost and limits

Type: research
Status: resolved
Blocked by: none
Research: branch `research/dynamic-worker-revision-cost` (commit `0a5f6c3`), findings at [research/dynamic-worker-revision-cost.md](../research/dynamic-worker-revision-cost.md)
Map: [../map.md](../map.md)

## Question

What does each Facet Brain plugin revision cost, and which limits apply? Citing primary sources (Cloudflare docs, pricing, changelog, `workerd` source), and measuring where docs are silent: how Dynamic Workers are billed (per unique Worker Loader ID / revision, per load, per request, CPU), how long an old revision's isolate and cached code stay alive after the supervisor stops using it, whether stale IDs can be evicted, any cap on distinct IDs or total code size per account or per DO, and what a self-modifying agent that produces many revisions a day would cost per User.

Split out of [Facet Brain hot-swap hardening](34-facet-brain-hot-swap-hardening.md) (its former item 7).

## Answer

**Cheap enough to ignore at one User; the open cost is startup CPU, which must be measured.**

- **Billing** is per daily Dynamic Worker identity (ID + code): 1,000 per month included on Workers Paid, then $0.002 per identity per day. Requests and CPU (including startup and code parsing) bill at Workers Standard rates. No per-MB code fee.
- **20 revisions a day** comes to 600 identities a month per User: $0 while the account's shared 1,000 last, then about $1.20 per User-month. An old hash loaded again on a later day counts again.
- **Old revisions:** `facets.abort()` stops the old isolate and keeps the facet's SQLite. Loader caching is best-effort, with no TTL, no explicit eviction and no stale-ID listing. Never rely on a warm cache; keep enough to rebuild any ID you route to.
- **Limits:** at most 10 distinct Dynamic Workers in flight per DO (documented). workerd caps the uncompressed module map at 64 MiB and the Loader `env` at 1 MiB (implementation evidence), which leaves about 42 MiB of headroom over the 22 MB OpenCode bundle. `WorkerCode.limits` can cap a plugin's CPU and subrequests. No documented cap on the number of IDs or the cache size.
- **Storage:** the 22 MB OpenCode bundle is deploy-time code in the supervisor (`FACET_SOURCE`), not a per-revision artifact. Only plugin bundles need storing; keep the active and last-known-good ones.
- **Unknown:** whether a supervisor-to-facet call counts as a Dynamic Worker request, a DO request or both. Check account analytics in a deployed spike.

## Comments
