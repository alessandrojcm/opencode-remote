# Session-branch Git proxy

Type: research
Status: open
Blocked by: none
Map: [../map.md](../map.md)

## Question

Can a Cloudflare Worker act as a Git smart-HTTP proxy between a Devbox and GitHub that (1) authenticates the Devbox with a Session-scoped capability token, (2) talks to GitHub with a GitHub App installation token the Devbox never sees, (3) serves clone/fetch (`git-upload-pack`) for only the Project's repo, and (4) allows `git-receive-pack` ref updates only to the Session branch? Rejecting others means parsing the pkt-line command list before streaming the packfile.

Establish: request/response streaming and body size limits for large clones and pushes in Workers, CPU limits while streaming, how to reject a push with a proper Git error, protocol v2 vs v1 differences, LFS (out or in), the shape of the capability token (HMAC vs JWT, expiry, refresh during checkpoint retries), how the Devbox's git is configured to use it (credential helper or `http.extraHeader`), and any existing implementations to reuse. Cite primary sources (Git protocol docs, Cloudflare Workers limits, GitHub App token docs).

## Comments

- Graduated from [Credential storage and injection](13-credential-storage-and-injection.md), item 7.
