# Auth and User isolation

Type: grilling
Status: resolved
Blocked by: 05, 09
Map: [../map.md](../map.md)

## Question

How does a User sign in, and how is the OpenCode server (password-only by default) protected so Users never see each other's data? Cloudflare Access vs an app-level auth library vs OAuth via GitHub; where the identity check happens (Worker in front of the DO routing to the User's Brain); how the PWA authenticates its event stream.

## Comments

- Fact (V2 source, `packages/server/src/workerd.ts`): the only built-in protection on the workerd OpenCode server is an optional `password`. A Durable Object has no public URL, so it's reachable only through a binding.
- Grilling round 1 (user):
  - Q1: Sign in with GitHub, built into the edge Worker (OAuth code flow, done once at sign-in). Cloudflare Access is rejected: it's Zero Trust/VPN-style protection and the wrong shape for app sign-in. An auth library such as Better Auth should be considered later; it's in the map's fog.
  - Q2: the stable user id is `github:<numeric id>`, never the login.
  - Q3: a stateless HMAC-signed cookie `{userId, exp}`, `HttpOnly; Secure; SameSite=Lax`, about 30 days. Revoke by rotating the secret.
  - Q4: an allowlist of GitHub numeric ids in a Worker variable. For now it holds only the operator.
  - Q5: the same cookie authenticates the event stream (same-origin SSE/WebSocket). No tokens in URLs. Strict `Origin` check on state-changing requests and WebSocket upgrades.
  - Q6: the OpenCode server must be reachable only by the edge Worker, so it never leaks. No OpenCode `password`. The Brain checks its owner id.
  - Q7: isolation in this slice means no shared state plus correct routing. Defending against cross-User attacks is passed to [Credential storage and injection](13-credential-storage-and-injection.md) as a requirement.
  - Q8: the signed-in state is a **Sign-in**. "Login session" is avoided because it collides with Session.

## Answer

**Sign in with GitHub at the edge Worker; a signed cookie carries the User; the Brain is reachable only through the Worker.**

- **Sign-in:** the edge Worker runs the GitHub OAuth code flow, used only to prove who the User is. Whether the same GitHub integration also grants repo access (GitHub App vs OAuth App) is decided in [Credential storage and injection](13-credential-storage-and-injection.md). Cloudflare Access isn't used. An auth library (Better Auth) is a later option.
- **Who may sign in:** an allowlist of GitHub numeric ids in a Worker variable. Today that's only the operator. Anyone else is refused before a DO is touched.
- **Stable user id:** `github:<numeric id>`. It's the Brain's DO name (`idFromName`) and the `<userId>:` Worker Loader ID prefix.
- **Sign-in cookie:** stateless, HMAC-signed with a Worker secret, payload `{userId, exp}`, `HttpOnly; Secure; SameSite=Lax`, about 30-day expiry. Revoking means rotating the secret, which signs everyone out. That's acceptable for one User.
- **Event stream and API:** the PWA is served from the same origin (Static Assets), so the cookie authenticates every request, including SSE and WebSocket upgrades. Tokens never go in URLs. Every state-changing request and every WebSocket upgrade must pass a strict `Origin` check, to stop cross-site request forgery and WebSocket hijacking.
- **Worker to Brain:** the Worker takes `userId` only from the verified cookie, strips any identity header the client sends, and sets its own `x-user-id`. It routes with `idFromName(userId)`. The Brain writes its owner id to DO key-value storage on the first request and rejects any request whose id doesn't match.
- **Brain exposure:** the OpenCode server is reachable only through the edge Worker's DO binding. No other Worker binds the namespace, and nothing forwards raw OpenCode routes. The facade's route allowlist is set in [Browser-to-Brain API contract](19-browser-to-brain-api-contract.md). No OpenCode `password` is set.
- **Isolation in this slice:** no shared state (Brain, Worker Loader IDs and Devboxes all scoped to one User) plus correct routing. Requirement for [Credential storage and injection](13-credential-storage-and-injection.md): a Devbox never holds a credential that reaches beyond its own User and Session.
