# Cloudflare Tunnel previews: partial probe

2026-10-16–17, feeding [ticket 12](../issues/12-previews-and-background-jobs.md). **Design accepted by the User; production lifecycle is not implemented.** The User chose Cloudflare Tunnel over maintaining a custom reverse proxy in each Sandbox, with a Worker intercepting preview requests to wake the Sprite before forwarding. Active Preview streams/WebSockets explicitly hold the Sandbox awake, with release 30 seconds after the last connection closes; idle pages can sleep and wake on their next request. Background jobs use separate approved time-limited holds.

## Environment and method

- Disposable Sprite `sbx-cloudflared-12`, org `alessandro-cuppari`, Ubuntu x86_64; `cloudflared` 2026.10.1.
- Sprite Service `web`: `python3 -m http.server 3000 --bind 127.0.0.1`, working directory containing only an `index.html` with `preview-probe-12`. Its Sprite URL HTTP port was 3000. No repository or secrets were served.
- Quick Tunnel as a separate Sprite Service: `cloudflared tunnel --url http://127.0.0.1:3000 --no-autoupdate`. Repeated with `--protocol http2` after stopping the default QUIC tunnel.
- Control-plane status polls through `sprite api /v1/sprites/sbx-cloudflared-12`, which do not wake the Sprite. Responses reporting `cold` with both timestamps null were interleaved with valid `warm` responses: do not treat those null responses as cold-boot proof (see the existing Sprite POC notes).
- An explicit `sprite exec -- sleep 35` held the Sprite awake during the HTTP/2 recovery check. This tests recovery while awake, not a completed Worker wake implementation.

## Observations

1. **QUIC served the page:** HTTP 200 in 0.244 s through `https://facing-wind-shannon-someone.trycloudflare.com` at 18:10:12 UTC. The connector registered in `lhr13` at 18:09:48.
2. **The tunnel did not prevent a warm pause.** Valid status responses reported `warm`, with `last_warming_at: 18:10:41Z`. A later tunnel request returned HTTP 530 / Cloudflare error 1033 rather than serving the page. The long QUIC measurement was interrupted; its planned stopped-tunnel baseline did not run.
3. **HTTP/2 also connected:** `https://concord-reseller-finite-reform.trycloudflare.com`, registered at 19:01:32 UTC. Logs show the edge connection closing at 19:06:29 and re-registering at 19:06:47 after explicit exec activity. This demonstrates reconnection, not a cold boot.
4. **Recovered HTTP/2 traffic worked:** four requests during the awake hold returned HTTP 200 with the exact test body, in 0.273, 0.101, 0.090 and 0.075 s. The Sprite was already reported running at this check's start, so these are request times, not wake-latency measurements.
5. **HTTP/2 did not prevent sleep either:** after the hold completed, valid responses reported `warm` with `last_warming_at: 19:07:44Z`. A request after about 40 s idle returned HTTP 530 in 0.190 s; the following status remained `warm`. Direct tunnel traffic did not wake it in this trial.

## Interpretation after the Quick Tunnel test

Cloudflare Tunnel can serve a Sprite's local dev server without a custom Sandbox router. Both tested protocols allowed warm sleep. A direct tunnel hostname alone did not supply wake-on-open. A candidate design is Access → Worker (wake/ensure readiness) → a distinct tunnel origin → local port; avoiding recursive Worker routing, retaining the externally visible origin and protecting the origin from bypass all require verification.

At that stage the following were unverified (named-Tunnel and deployed-Worker results follow below):

- Named Tunnel, stable hostnames, two hostname-to-port routes, DNS and Access policies.
- Worker-controlled wake and readiness, HTTP and WebSocket/HMR relaying, redirects, origin/Host handling, and browser/API access across protected previews.
- Cold boot, persistent named-tunnel identity, service startup ordering, and re-provisioning after Reset.
- Whether active preview traffic or sockets provide the intended keep-awake behaviour through Tunnel.

Cloudflare documents programmatic named-tunnel creation, hostname-to-local-service ingress configuration, and DNS creation in [Create a tunnel (API)](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel-api/). Private previews additionally require Access configuration. Quick Tunnels are temporary public endpoints, not the proposed private product setup.

### Follow-up: credentials and onboarding

The User approved `npx --yes cf auth login` (cf 1.0.0-beta.18), successfully authorizing CLI OAuth with Tunnel, DNS, Access and Workers scopes. The older expired Wrangler login is not the credential source for this CLI. The User selected `alessandrojcm.dev` for temporary `probe12-*` hostnames; existing records must remain untouched. `cf zones list` confirmed the zone active, and `cf tunnels list --is-deleted false` returned no tunnels.

The next gate was Zero Trust onboarding: `cf zero-trust organization get` returned HTTP 403, code 9999, `access.api.error.not_enabled: Access is not enabled`. [Cloudflare's setup guide](https://developers.cloudflare.com/cloudflare-one/setup/) requires the User to choose a team name and subscription plan and complete payment details even on Free. The User subsequently completed onboarding; see the named-Tunnel follow-up.

## Cleanup

`sbx-cloudflared-12` was destroyed successfully; `sprite list -o alessandro-cuppari` returned no Sprites afterwards. The test Herdr pane was closed. The Quick Tunnel connectors were terminated with the Sprite. Probe scripts and JSONL output are temporary local artifacts under the approved `T/opencode` directory (`cloudflared-12-*`), not product code.

## Named Tunnel follow-up

After the User completed Zero Trust onboarding, `cf zero-trust organization get` succeeded. Team auth domain: `spring-surf-cc23.cloudflareaccess.com`. The initial identity provider is Cloudflare account login, restricted to account members; GitHub sign-in from ticket 06 has not been configured or tested here.

Provisioned through `npx --yes cf` on 2026-10-16, using the selected zone:

- Named, remotely configured Tunnel `probe12-named` and Sprite `sbx-cloudflared-named-12`.
- Public-facing hostnames `probe12-web.alessandrojcm.dev` and `probe12-api.alessandrojcm.dev`, forwarding to ports 3000 and 3001. Two minimal Bun servers test JSON, redirects and WebSocket echo; no repository content is served.
- Separate `probe12-web-origin.alessandrojcm.dev` and `probe12-api-origin.alessandrojcm.dev` hostnames for future Worker subrequests, avoiding routing recursion.
- Four Access applications were created **before** the four proxied CNAME records. Public-facing applications allow the owner's exact email and a temporary client service token for automated tests. Origin applications accept only a separate origin service token, not the client token. Tokens expire in two hours.
- Connector token uploaded privately to the Sprite, read with `--token-file`; Cloudflare account OAuth stays on the laptop. No custom Sandbox router.

### Passing live checks (19:22 UTC)

`test-named.ts` passed every assertion:

- Anonymous public-facing requests: HTTP 302 to Access login. Anonymous origin requests: HTTP 403.
- Authenticated hostnames route to their respective ports, returning HTTP 200 and the expected stable external URL.
- Both `/redirect` responses preserve their public hostname and point to `/arrived` (HTTP 302).
- WebSocket echo succeeds on both public-facing hostnames while the Sprite is held awake.
- The client token cannot bypass the future Worker through either origin (HTTP 403); the distinct origin token gets HTTP 200.

These are service-token HTTP/WebSocket tests, **not browser sign-in, Vite HMR, or a deployed Worker**.

A browser-only check was attempted through Playwriter, but no Chrome extension session was connected (`extension_not_connected`). No browser/DOM evidence was collected; the User needs to connect the extension before browser sign-in or HMR can be checked.

### Important lifecycle difference (19:25 UTC)

An additional live socket probe held the Sprite awake through exec for 30 seconds, connected a WebSocket through the named Tunnel, then ended the exec hold:

- Hold ended 19:25:13.375. `ping-0` was echoed at 19:25:13.409.
- Valid Sprite status reports record `last_warming_at: 19:25:14Z`, although the tunnel WebSocket remained open.
- The next ping was sent at 19:25:18.710; the socket closed abnormally (1006) at 19:25:19.410.
- Later valid status reports remained `warm`; null-timestamp `cold` responses were ignored as before.

**An open Tunnel preview WebSocket does not supply the keep-awake property previously observed for Sprite URL/proxy sockets.** The design needs an explicit hold throughout active preview use, not just a one-time wake. This corrects the assumption inherited from ticket 05's different transport. The first attempt to open this probe's WebSocket raced tunnel reconnection and failed; adding readiness polling made the probe complete. Readiness must be checked before forwarding upgrades.

### Worker probe boundary

An ephemeral Worker scaffold under the approved temporary directory `T/opencode/probe12-named/` resolves the two preview hosts to their distinct protected origins, calls documented Sprites HTTP exec for a bounded wake hold, polls readiness before forwarding, and replaces client Access credentials with the origin service token. Its 25-second exec hold is only a bounded test aid, **not the active-preview lifetime implementation**. Original application requests are forwarded once, after safe readiness checks.

On 2026-10-16, local checks passed: generated Wrangler environment/runtime types plus TypeScript, two tests (11 assertions), and Wrangler dry-run. The Worker was not yet deployed at that point. Dependencies are isolated in that temporary directory, not the repository.

The next gate was a short-lived restricted Sprites credential rather than uploading the full local login to the Worker. On 2026-10-17 the User supplied it as fnox `SPRITE_TOKEN`. The inherited environment contained an older, invalid value: retrieve the current fnox value explicitly from the repository before testing or deploying. The current value successfully accessed the probe Sprite without printing the secret. The two temporary Access service tokens were renewed for two hours.

The first named-test resources were removed, then recreated for the final browser check. **Final cleanup is complete**, as recorded below. Existing DNS/applications and the User's Zero Trust organization were outside cleanup scope.

## Deployed Worker results (2026-10-17)

Worker `probe12-tunnel-wake` was deployed with Wrangler 4.136.0 using the refreshed `cf` OAuth credential locally and a mode-600 secrets file containing only its restricted Sprite token and origin service-token credentials. Its two routes match the public preview hostnames; `workers.dev` and version preview URLs are disabled. Cloudflare account-management credentials were not uploaded.

The live HTTP/WebSocket suite passed again **through the deployed Worker**, without a local exec hold: both ports, external-URL redirects, WebSocket echo, anonymous denial and origin bypass denial. Original POST forwarding is covered by a unit test; the live app tests use GET/upgrades.

Two additional cycles waited for valid `warm` status/timestamps through non-waking API polls before requesting the API preview:

| Before request | Result | End-to-end | Worker readiness time |
| --- | --- | --- | --- |
| Warm since 09:31:44Z | HTTP 200, correct port/path | 10.325 s | 10.242 s |
| Warm since 09:32:15Z | HTTP 200, correct port/path | 0.199 s | 0.180 s |

The tunnel can take seconds to reconnect, even after a warm pause. Show a starting state and allow the readiness budget before upgrading WebSockets; the first client test's 10-second handshake timeout was shorter than that budget and was corrected to 35 seconds.

### Gotchas found and corrected

- **Exec must emit output immediately.** A bare `sleep 25` made the Worker wait for exec response headers and hit its 15-second fetch timeout, returning HTTP 500. Tailing the Worker showed `TimeoutError`. The probe now executes `bash -c 'printf "preview-ready\\n"; sleep 25'`, drains the response under `waitUntil`, handles wake timeout as HTTP 502 and checks app readiness before forwarding. Regression test checks the immediate-output command and once-only POST forwarding.
- **Public Host needs explicit origin configuration.** Tunnel `originRequest.httpHostHeader` is set to each public preview hostname on its distinct origin ingress rule. Live responses confirm the local app sees the public `Host`, and explicitly configured external URLs generate correct redirects. However, the edge overwrites `X-Forwarded-Host` with the **origin** hostname despite the Worker's attempted value. Agent app setup must use its registered external URL/public Host rather than blindly trusting `X-Forwarded-Host`. This probe does not establish generic framework proxy-header compatibility.
- A Python urllib request was refused by existing Cloudflare security with error 1010; Bun's client reached the app. No account/zone security rules were loosened.

### Browser module-fetch failure and fix

The first browser attempt reached the static Vite HTML but failed to execute `/main.js` and `/@vite/client`, so no HMR socket opened. The browser agent suggested an Access/path-policy problem; that suggestion was **not** acted on. The configured Access applications are hostname-wide, not path allowlists.

A backend differential replay reproduced the failure. Ordinary requests, or requests adding only `Origin` or `Referer`, returned real JavaScript with HTTP 200. Adding module fetch metadata caused the Worker to return HTTP 503 after its 20-second readiness budget. Minimizing the headers isolated **`Sec-Fetch-Dest: script`**. Directly requesting the origin's `/__ready` with that header returned **404**, while `Sec-Fetch-Mode: cors` or `Sec-Fetch-Site: same-origin` alone returned the SPA HTML with HTTP 200. The parent-observed 503 body was the Worker's plain `Preview is not ready`, not an Access login page.

Cause: the Worker copied asset-request headers into its synthetic HTML readiness probe. Vite's fallback correctly refused to serve HTML for a script destination. A regression test failed before the fix. The readiness request now has its own minimal service-auth headers and `Accept: text/html`; the real asset request retains its original metadata. No Access, CORS or zone security policy was relaxed. After deployment, all five replay variants returned HTTP 200 with JavaScript; `repro-module.ts` asserts both status and module content.

Local checks after the fixes: generated environment/runtime types plus TypeScript **without `skipLibCheck`**, five Bun unit tests (27 assertions), and Wrangler dry-run all pass. The tests cover host allowlisting, credential/header sanitation, auth rejection before wake, wake → readiness → once-only POST forwarding, and separation of health-probe headers from browser module metadata. Strict checking exposed that ordinary helper functions exported from the Worker entrypoint do not satisfy the generated runtime's entrypoint constraints; those helpers were moved to a separate `routing.ts` module rather than suppressing the type error.

Cold boot, actual service restart recovery, Reset/tunnel reprovisioning and sustained active-preview holds remain separate verification gates. Browser sign-in presented the Cloudflare identity-provider login form when first retried; service-token browser testing must not be reported as human sign-in proof.

## Real browser HMR verified (2026-10-17, 15:27 UTC)

The final check was run directly by the parent agent in **one existing Chrome probe tab**, without a subagent or new tab. Vite 7.3.7 listened on port 3002 with explicit public `origin`, allowed host, and `wss` HMR host/port 443. The fixed Worker and named Tunnel were deployed with the fresh fnox credential; Access service-token headers were scoped to the one probe page, with a guard against forwarding them to other hosts.

1. Loaded `https://probe12-web.alessandrojcm.dev/`: DOM showed `probe12-before`, `window.probe12Loads` was 1, one WebSocket was observed, and Vite logged `[vite] connected.`.
2. Saved a random page-lifetime marker and `performance.timeOrigin`.
3. Uploaded the changed `/home/sprite/probe12-vite/value.js` on the Sandbox, exporting `probe12-after`.
4. The browser DOM changed to `probe12-after`. Assertions confirmed load count still **1**, unchanged page marker, and unchanged time origin. Vite logged `[vite] hot updated: /value.js via /main.js`.

**This proves actual HMR without a page reload**, through Access → deployed Worker → named Tunnel → Sandbox Vite. A bounded explicit exec hold kept the Sandbox awake during the test; this does not prove the production active-connection hold/30-second release implementation. Proof JSON is in the temporary `hmr-proof.json` artifact and contains no credentials.

The earlier delegated browser attempts had repeated session/time-out failures and created unwanted tabs. They were stopped; that failure was not treated as HMR evidence. The final direct check reused a single tab, separated setup/navigation/assertions into bounded calls and used a 45-second navigation timeout rather than restarting after the default 10-second execution budget.

### Credential activation

Use `mise exec -- fnox --no-daemon exec -- sprite ...` from the repository for these probes. Inherited environment values and the fnox daemon had returned previous `SPRITE_TOKEN` values. Fresh reads authenticated listing, but creation still returned 401 until the User minted a new token and reauthenticated the CLI; the API did not expose the exact reason for that operation-specific rejection. Do not claim the token's permissions or expiry were diagnosed from the vague 401. The final fresh activation successfully created the probe Sprite and ran all setup/upload commands. The two missing legacy fnox entries (`SPRITE_SPIKE_TOKEN`, `TIGRIS_PROBE_AWS_ACCESS_KEY_ID`) emitted warnings and were left unchanged.

## Final cleanup

Verified removal of the temporary Worker `probe12-tunnel-wake`, four `probe12-*` DNS records, four Access applications, two Access service tokens, named Tunnel `probe12-named`, and `sbx-cloudflared-named-12`. DNS name lookups through the management CLI and the non-deleted Tunnel list confirmed absence; the local resource manifest records `cleanup_verified: true`. This applies to the recreated final probe as well as the earlier setup. No product Brain or existing DNS/application was changed.

The browser test page's headers/routes were cleared, that one owned probe tab was closed, and the Playwriter session was deleted. Other user tabs were left untouched. The bounded hold process was stopped and the test Herdr pane closed. The User's fnox `SPRITE_TOKEN` and Zero Trust organization were retained. Temporary local copies of the test secrets were removed; only non-secret evidence, scripts and dummy type-generation values remain.
