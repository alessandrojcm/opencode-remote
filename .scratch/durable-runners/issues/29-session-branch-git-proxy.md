# Session-branch Git proxy

Type: research
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Can a Cloudflare Worker act as a Git smart-HTTP proxy between a Devbox and GitHub that (1) authenticates the Devbox with a Session-scoped capability token, (2) talks to GitHub with a GitHub App installation token the Devbox never sees, (3) serves clone/fetch (`git-upload-pack`) for only the Project's repo, and (4) allows `git-receive-pack` ref updates only to the Session branch? Rejecting others means parsing the pkt-line command list before streaming the packfile.

Establish: request/response streaming and body size limits for large clones and pushes in Workers, CPU limits while streaming, how to reject a push with a proper Git error, protocol v2 vs v1 differences, LFS (out or in), the shape of the capability token (HMAC vs JWT, expiry, refresh during checkpoint retries), how the Devbox's git is configured to use it (credential helper or `http.extraHeader`), and any existing implementations to reuse. Cite primary sources (Git protocol docs, Cloudflare Workers limits, GitHub App token docs).

## Comments

- Graduated from [Credential storage and injection](13-credential-storage-and-injection.md), item 7.

## Answer

Feasible. A Worker can relay Git smart HTTP to GitHub as a stream. For `git-receive-pack` it parses the pkt-line command section, with a size bound, *before* sending any pack bytes upstream, and accepts only an update of the exact Session branch. Deletes, tags and any other ref are rejected. Upload-pack and protocol v2 are relayed unchanged. Packs are never buffered, so the 128 MB isolate memory is fine. The binding limit is the Cloudflare inbound body size per plan (100 MB on Free/Pro, 200 MB on Business, up to 5 GB on Enterprise), which caps a single push. Paid Worker CPU is configurable up to 5 min, and network wait doesn't count as CPU. Installation tokens (repo- and permission-scoped, 1 h) stay at the edge and are refreshed when GitHub answers 401. The Devbox gets a short-lived HMAC capability bound to User, Session, repo, exact branch, audience, expiry and nonce, supplied through a get-only credential helper or a header set for the process only. It's never written to `.git/config` or the URL, and it's renewed per Git command and checkpoint retry. Replacing a Devbox or ending a Session revokes it. LFS is out of scope for the relay. No existing Worker proxy is reusable (the only one found is read-only). The proxy can't apply GitHub branch protection or PR rules; those stay with GitHub and the Brain-side tools. **UNVERIFIED, to check in [Brain-to-Devbox walking skeleton](08-brain-to-devbox-skeleton.md):** GitHub's behaviour for receive-pack over v2, the error message the User sees when a push is rejected early, retry after token refresh, and whether chunked uploads are accepted. Full findings: [research/session-branch-git-proxy.md](../research/session-branch-git-proxy.md).

## Comments

- From [Session checkpoint protocol](21-session-checkpoint-protocol.md): the ref rule is loosened. Accept updates to any `refs/heads/*` except the repo's default branch, instead of only the exact Session branch. The pkt-line pre-check stays (now it rejects only the default branch, plus whatever else the slice keeps rejecting, such as deletes and tags), and the capability is bound to User, Session and repo, not to a branch.
