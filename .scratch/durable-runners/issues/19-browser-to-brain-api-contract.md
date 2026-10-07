# Browser-to-Brain API contract

Type: grilling
Status: open
Blocked by: 09, 10
Map: [../map.md](../map.md)

## Question

Which OpenCode routes does the authenticated Worker facade expose to the PWA (and which product routes does it add for Projects, Devbox status, Customizations, credentials)? How does the PWA stay consistent: SSE vs hibernatable WebSocket, a durable event cursor (experimental session log?) vs re-fetch on reconnect?

## Comments

- From [Auth and User isolation](10-auth-and-user-isolation.md): a same-origin, HMAC-signed `HttpOnly` cookie authenticates every request, including SSE and WebSocket upgrades. Tokens never go in URLs. A strict `Origin` check applies to state-changing requests and WebSocket upgrades. The Worker sets `x-user-id`, and the Brain checks it against its stored owner. The facade must not forward raw OpenCode routes; this ticket sets the allowlist.
