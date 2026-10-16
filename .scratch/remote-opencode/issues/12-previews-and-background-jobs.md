# Previews and background jobs on a Sandbox

Type: grilling
Status: claimed
Blocked by: 09
Map: [../map.md](../map.md)

## Question

Graduated from [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md), Q5, together with the map's earlier fog items "Background jobs and sleep" and "Previewing dev servers". Shell commands now run in the Sandbox, and the Sandbox's own Sprite URL serves its dev server. OpenTunnel is only for deliberately public sharing. Settle:

1. **Who opens a preview:** only the User, signed in through the Control plane, or also anyone holding a link the User shares? A Sprite URL's auth is either `sprite` (org members, or a bearer org token) or `public`, with nothing in between (08's comments).
2. **Waking:** should opening a preview link wake a sleeping Sandbox?
   - A request to the URL wakes the Sprite and starts the Service that owns `--http-port`.
   - A dev server the agent started from Shell isn't a Service, so after a cold pause nothing may be listening. The options: register dev servers as Sprite Services, have the agent restart them, or show "not running".
3. **Ports:** a Sprite has one HTTP port. `sshd` sits on `127.0.0.1:2222`, which leaves the URL port free. A Project with several servers (frontend and API) needs either the WebSocket TCP proxy `wss://api.sprites.dev/v1/sprites/{name}/proxy` or a reverse proxy on the Sandbox.
4. **Background jobs and sleep:** do running dev servers and watchers keep the Sandbox awake by holding a Task on the Sandbox, or do they freeze or die when it pauses? What does the agent see after a wake?

Inputs: [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) records how a dev server started through the shell hook behaves across warm and cold pauses, and whether it's reachable through the Sandbox URL. The Control plane's routing is checked in [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md).

## Comments

- 2026-10-12, from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md):
  - **One port, several worktrees:** one Sandbox is shared by all of a Project's Sessions, and isolated Sessions work in worktrees inside it. Their dev servers therefore compete for the Sandbox's one URL port, which bears on item 3.
  - **The URL changes on Reset:** a Reset builds the replacement under a new Sprite name, so a Sandbox's URL changes. A stable preview link has to survive that.
- 2026-10-16, from [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md#answer):
  - **Routing works** through the Sandbox's Sprite URL under a path prefix, with Vite HMR. The dev server's base must be the prefix; a per-Project host needs a wildcard custom domain. Other ports work through the TCP proxy, but the Worker has to speak HTTP and WebSocket framing itself, and it's fragile.
  - **An open preview keeps the Sandbox awake** (an open socket counts as activity). Cloudflare cuts an idle preview socket after ~125 s, and Vite then reloads the page.
  - **A stopped Service stays stopped:** a request then gets a 502 and leaves the Service `failed`. So registering dev servers as Services only helps if nothing ever stops them.
  - The Worker needs a second restricted `sbx-` token for previews.
- 2026-10-16, from [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md#answer): the Control plane lives on a subdomain of the User's existing Cloudflare zone, behind Cloudflare Access with GitHub. Per-Project preview hosts under that zone are possible, and Access can protect them (User-only previews) or bypass them (shared links). That bears on item 1.
- 2026-10-16, from [Control plane stack](25-control-plane-stack.md#answer): the Worker's gateway is Effect, but preview relays (WebSocket upgrades) stay plain `fetch` code. The Worker resolves Project → Sandbox through the Effect `Sprites` service (`@fly/sprites`), and the Cloudflare side (domain, Access applications) is Alchemy IaC, so per-Project preview hosts and their Access bypass or protect policies would be Alchemy resources.
