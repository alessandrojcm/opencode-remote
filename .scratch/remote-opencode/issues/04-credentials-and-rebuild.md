# Credentials and rebuild

Type: grilling
Status: resolved
Blocked by: 10, 11, 14
Map: [../map.md](../map.md)

> Named-Secret storage below is historical: on 2026-10-28 the User chose encrypted Project-owned files in each Project's Git repository, not the global OpenCode Config repo. See [ticket 36](36-config-repos-and-secrets.md) and [current spec §5](../spec.md#credentials-and-secrets). Brain and Connector credentials remain separate; this correction does not provision keys or settle Blueprint injection.

> [Ticket 27](../../../docs/blueprints.md), confirmed 2026-11-05, further settles
> Project-owned fnox/providers: development plaintext is allowed, live-service
> values come from Doppler through a Lua Connector, and no product-owned key
> lifecycle or Brain-to-Sandbox value handoff is added. Existing age APIs/ciphertext
> and the Brain system-token flow remain unchanged.

> GitHub authentication below also records a historical decision: on 2026-11-05
> the User confirmed the native Sprites GitHub Connector direction, not a new PAT
> or Custom API setup. The [current ticket 36 probe](../research/live-36-20261105.md)
> verified REST access but failed smart-HTTP Git through that native gateway.
> Native Git transport remains an explicit integration blocker; no fallback is
> silently authorized by the earlier PAT plan.

## Question

This carries round 2 Q3 and Q4 of [Chart the native-OpenCode slice](01-chart-native-opencode.md), and Q6 and the token model from [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). There are two kinds of Sprite: the Brain runs OpenCode, and every Shell command runs in a Project's Sandbox. The facts these choices wait on are in [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md).

1. **Credentials.**
   - **The Brain's Sprites token.** The Brain needs one for `sprite proxy`, which carries the SSHFS mount and SSH into each Sandbox. An org token also reaches the URL of, execs into, and can destroy every Sprite in the org, the Brain included. Can a restricted token or another split enforce what [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md) decides about who may reset or destroy? Where does the token sit, given that the agent's read tool works on the Brain's disk?
   - **GitHub in the Sandbox.** `git push`, `gh` and the Reset's push of work in progress all run in the Sandbox. Options:
     - `gh` auth or a fine-grained PAT on every Sandbox, as on a laptop, with GitHub branch protection guarding the default branches;
     - a GitHub Connector, so the Sandbox holds no token;
     - a Git proxy (durable-runners 29, Session-branch Git proxy).
   - **GitHub on the Brain**, if [Config repo for Customizations and Blueprints](13-config-repo.md) has the Brain push its own config.
   - **Model providers:** OpenCode's own auth store on the Brain, or a Connector (managed OpenRouter, a custom API)?
2. **If the Brain is destroyed.** Its checkpoints die with it, and its disk holds every Session. A Sandbox is rebuilt by design (ticket 08 Q1). Options for the Brain:
   - accept the loss;
   - a bootstrap script that rebuilds the Brain, with Customizations coming back from wherever [Config repo for Customizations and Blueprints](13-config-repo.md) puts them;
   - both of those, plus continuous replication of OpenCode's database with Litestream, or a scheduled backup of `~/.local/share/opencode`, to Fly's Tigris or to R2. Does a backup in R2 break "Cloudflare stores nothing of record"?
3. **Logins that call back to localhost** (provider browser logins, remote MCP OAuth) happen on the Brain. Use `sprite proxy` from a laptop for now? The broker from durable-runners 22 stays in the fog.

## Comments

- Re-scoped 2026-10-12 by [Brain and per-Project Sandboxes](08-brain-and-project-sandboxes.md). Retitled from "Credentials and rebuild on the Sprite". Added the Brain's Sprites token, GitHub credentials in the Sandbox (because commands run there), and Q6 (whether Sessions survive destroying the Brain). The dotfiles-repo option moved to [Config repo for Customizations and Blueprints](13-config-repo.md). The Connectors research the old version asked for first is now [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md).
- 2026-10-12, after [Sprites restricted tokens and Connectors](10-sprites-tokens-and-connectors.md): the facts and a least-privilege sketch are in [research/sprites-tokens-and-connectors.md](../research/sprites-tokens-and-connectors.md) (see "Implications for Credentials and rebuild"). In short:
  - **The Brain's token:** a dashboard-minted restricted token for the Sandbox prefix keeps the Brain out of its own token's reach. No token gives exec without destroy, and the token on disk is reachable by OpenCode's `read` tool.
  - **GitHub:** the GitHub Connector is the Fly.io Sprites GitHub App. The User picks its repositories when installing it, nothing can limit it by branch, and the Sandbox holds no token. Whether `git` push passes through it is untested. `gh` needs a token or a shim.
  - **Model providers: decided by the User.** OpenCode's own provider integration on the Brain handles them, so Sprites Connectors play no part. Don't re-ask this in the grilling.
  - **Brain URL:** only an org token is documented to open it.

  Now also blocked by [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md), which settles those UNVERIFIED points.
- 2026-10-12, on "where does the token sit": Sprites have no secret store, and a Service's `--env` is a plain environment variable. A probe on the POC Brain found that:
  - OpenCode runs as `sprite`, and `/proc/<pid>/environ` is readable by that user;
  - `sprite` has passwordless `sudo`;
  - `sprite-env services get` returns the Service's `env` through the management socket.

  The agent's shell can't reach the token, because Shell commands run in the Sandbox. But a self-written plugin, a stdio MCP server, or a `read` of `/proc/<pid>/environ` can. The options are OpenCode permissions, privilege separation (OpenCode under a user without `sudo`, with the token in a helper under another user), or relying on the token's restriction. See "Secrets on a Sprite" in [research/sprites-tokens-and-connectors.md](../research/sprites-tokens-and-connectors.md).
- 2026-10-12, **decided by the User:** accept the exposure. The Brain's Sprites token lives in the Service's environment (or the `sprite` CLI config), and code on the Brain can read it. There will be no OpenCode permission hardening and no privilege separation. The only mitigation is restricting the token to the Sandbox prefix, with a cap and an expiry. Whether a restricted token can run `sprite proxy` and exec is still tested by T1 in [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md). Don't re-ask where the token sits in the grilling.
- 2026-10-12, from [Sandbox scope and lifecycle](11-sandbox-scope-and-lifecycle.md):
  - **The Brain's token creates every Sandbox.** A global plugin on the Brain owns the Sandbox lifecycle (create, Reset, destroy). A Reset builds the replacement before it destroys the old Sandbox, so the cap must be at least the number of Projects plus one. Whether destroying a Sprite frees a slot under the cap is unknown; T1 in [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md) can check it.
  - **The Control plane needs no Sandbox token.** It calls the Brain plugin's RPC, so it needs only what opens the Brain's URL.
  - **Enforcement:** the agent may Reset through a tool with permission `ask`, and it gets no destroy tool. The token can still destroy any Sandbox, so this rests on which tools exist. That's consistent with the exposure already accepted above.
- 2026-10-12, from [Config repo for Customizations and Blueprints](13-config-repo.md):
  - **GitHub on the Brain is needed.** The Brain clones, pulls and pushes the User's Config repos (skills into `~/.agents`, OpenCode config into `~/.config/opencode`), and the agent pushes its Customization changes straight to `main` from there. Which credential, and whether the GitHub Connector (if the Brain were admitted) could carry it, belongs here.
  - **The Control plane runs commands on the Brain.** "Roll back config" runs through the Sprites API exec on the Brain, bypassing OpenCode. The org token that opens the Brain's URL can already do this.
  - **If the Brain is destroyed:** Customizations come back by re-cloning the Config repos. Project records, Project setups included, live only on the Brain's disk, so they're lost with it unless this ticket chooses a backup.
- 2026-10-13, from [Probe Sprites tokens and Connectors](14-probe-sprites-tokens-and-connectors.md#answer): this ticket is now unblocked. These facts replace the 2026-10-12 summary above where they differ:
  - **The Brain's token:** a prefix token can exec, run `sprite proxy`, read and write files, set policy and **destroy** Sprites matching its prefix, and nothing else. It can't see or change Connectors. **Its cap counts every creation over its life**, and destroying a Sprite doesn't free a slot. So size the cap for the builds and Resets expected before the token expires, not for the number of Projects. Only the dashboard mints one, and rotation is manual.
  - **The Brain's URL:** a restricted token opens a Sprite's URL when the name matches its prefix. A token for the Brain's name could replace the Control plane's org token, but it could also exec into and destroy the Brain.
  - **GitHub in the Sandbox:** the dashboard's GitHub Connector is an OAuth grant reaching all the User's repositories (accepted by the User). It carries REST and GraphQL, and `gh` works through a TLS shim, but it doesn't carry `git`. A **Custom API Connector** at `https://github.com` (header `Authorization`, prefix `Basic`, token base64(`x-access-token:<PAT>`)) carries `git` clone, fetch and push, with no credential on the Sandbox and a fine-grained PAT confining it to chosen repositories. But push bodies over about 8 MB get `413` and fetches over about 60 MB get `502`. Any token that can label a Sandbox `sandbox` grants it both Connectors.
- Facts gathered 2026-10-13 for the grilling (OpenCode V2 source at `46172108`; the map's research):
  - **OpenCode keeps every credential in its database.** Provider keys and OAuth tokens, MCP OAuth included, are JSON in the `credential` table of `~/.local/share/opencode/opencode.db` (`packages/core/src/credential/sql.ts`), which runs in WAL mode (`database/database.ts:40`). A backup of the database is therefore a backup of every login.
  - **Per-step revert history** is a Git store per Working copy at `~/.local/share/opencode/snapshot/<project>/<hash>` on the Brain (`packages/core/src/snapshot.ts:96`). It can be large, and a backup can leave it out at the cost of revert history.
  - **What survives a destroyed Brain:** every Sandbox (each is its own Sprite) with its Working copies, the Config repos and the WIP branches on GitHub. What dies: Sessions, credentials, Project records with their Project setups, and the mapping from Projects to Sandboxes.
  - **Who can destroy the Brain:** the Brain's own token can't (prefix `sbx-`). Only the User's org login, whatever token the Control plane holds for the Brain, or Fly itself can.
  - **Sleep and outbound connections:** the docs count an "open TCP connection" against idleness without saying whether outbound ones count. Whether Litestream's uploads keep the Brain awake is UNVERIFIED.
  - **"Cloudflare stores nothing of record"** dates from [Chart the native-OpenCode slice](01-chart-native-opencode.md) (shape B), where the Worker keeps only push subscriptions in KV. Its point is that the Brain is the one source of truth.
- Round 1 (2026-10-13). Q1–Q6 asked: the Sandbox's GitHub access, the cap and expiry of the `sbx-` token, the Control plane's credential for the Brain, a destroyed Brain, logins that call back to localhost, and where Secrets live. The User answered two:
  - **Q5:** "that's not good UX". This rejects forwarding a laptop's `sprite proxy` for callback logins, so it's re-asked with new options.
  - **Q6:** asked whether fnox could hold Secrets, or a cloud secret service, perhaps through a Connector. Re-asked with those options.
  - Q1–Q4 got no comment and are put back for confirmation.
- Facts gathered 2026-10-13 for Q5 and Q6:
  - **Every built-in subscription login has a device flow.** At OpenCode `46172108`, OpenAI offers "Codex browser (legacy)", which redirects to `localhost`, and also "Codex device code (legacy)". xAI, the OpenCode Console and GitHub Copilot are device flows only (`packages/core/src/plugin/provider/*.ts`). With API keys as well, model-provider logins need no callback on a phone.
  - **Remote MCP OAuth listens on the Brain's loopback.** `authorize()` serves the callback on `127.0.0.1` at `oauth.callback_port`, or at the port in `oauth.redirect_uri`, or at an ephemeral port. It checks `state` and exchanges the code itself (`packages/core/src/mcp/oauth.ts:352-523`). The pending attempt is held only in memory. The docs describe `redirect_uri` as a "pre-registered loopback URI whose path and port reach the local callback listener" (`mcp-servers.mdx`). The source accepts any URL, registers it through DCR and skips CIMD, but a non-loopback value isn't documented.
  - **A relay fits the documented interfaces.** Something that receives the browser's redirect can hand `code` and `state` to a Brain plugin over RPC, and the plugin requests `http://127.0.0.1:<callback_port><path>?…` on the Brain. That's OpenCode's own documented listener, and the exchange then completes unchanged. The Control plane can receive the redirect only if `redirect_uri` points at it, which is the undocumented use. Otherwise the User pastes back the failed loopback URL.
  - **No Sprites Connector for secrets services.** The 47 Connectors on the [ecosystem page](https://fly.io/sprites/ecosystem/) include none for 1Password, Doppler, Infisical, Bitwarden, Vault or a cloud secret manager. A Connector only injects a credential into HTTP requests. A Secret such as `DATABASE_URL` has to reach the program as a value, so a Connector can't stand in for it.
  - **fnox (1.39.0, already in this repo's `mise.toml`):**
    - **The `age` provider** encrypts values inline in a committable `fnox.toml`. Decryption uses an age identity from `FNOX_AGE_KEY`, a `key_file` or `~/.config/fnox/age.txt`, and it works offline. Several recipients are allowed, such as the Brain's key and the User's own ([age provider](https://fnox.jdx.dev/providers/age.html)).
    - **Remote providers:** 1Password, Bitwarden (and Secrets Manager), Doppler, Infisical, Vault, AWS SM/PS, GCP SM, Azure and others. Each needs that service's machine credential on the Brain.
    - **Commands:** `fnox exec`, `fnox export` and `fnox sync` (which caches remote secrets into a local encryption provider).
    - **`fnox proxy`** puts real credentials into HTTPS requests for a child process. But it binds to loopback only, rejects chunked bodies and stops at 10 MiB, so it can't serve `git` for a Sandbox ([credential proxy](https://fnox.jdx.dev/guide/proxy.html)).
- Round 2 answers (User, 2026-10-13: "agreed with a, for q6 lets do a for all but ideally we add this to the control plane"). Read as follows, and put back to the User for confirmation in round 3:
  - **Q1–Q4:** as recommended. Connectors only, with one fine-grained PAT behind two Custom API Connectors. The `sbx-` token gets about 100 creations and a 6-month expiry, with what's left shown in the Control plane. The Control plane holds a token for the Brain's name. A bootstrap script plus a backup taken when a turn ends.
  - **Q5: (a), the one-tap relay.** Each remote MCP server sets `redirect_uri` to the Control plane's callback and sets a fixed `callback_port`. The Worker forwards the callback to a Brain plugin over RPC, and the plugin passes it to OpenCode's loopback listener. The User counts `redirect_uri` as a documented field. There's no paste-back fallback. Model-provider logins use device flow or API keys.
  - **Q6: fnox with `age` "for all".** Secrets and the Brain's own Sprites token sit encrypted in a `fnox.toml` in the OpenCode Config repo, decryptable by the Brain's age key and the User's. "Ideally we add this to the Control plane": the PWA manages them, asking the Brain over RPC to set a value and push.
- Round 3 (2026-10-13). Q7–Q12 asked: what the PAT covers, GitHub on the Brain, where a backup goes, re-adopting Sandboxes after a restore, who runs the bootstrap, and MCP servers that refuse the relay. The User didn't object to the round 2 reading of Q1–Q3, Q5 and Q6, so those stand. The User replied with questions:
  - "is the PAT for using git in the sprite right?" (Q7). Yes. It's the token inside the two Custom API Connectors, and no Sprite holds it.
  - "what backup" (Q9), "see 19" (Q10, taken as "see Q9"; the only 19 on file is durable-runners' API contract) and "which bootstrap" (Q11). **Q4 had not landed**, so it's re-asked in plain terms. Q9–Q11 wait on it.
  - "what?" (Q12). Re-explained.
  - Q8 got no answer and is still open.
- Round 3b answers (User, 2026-10-13: "q4 yes c is ok we need to see where to copy it, i would be surprised if fly didnt provide something / agreed w/ rest"):
  - **Q4: (c).** A bootstrap script plus a backup of the Brain's state, with the target to be chosen.
  - **Q7: (a).** The fine-grained PAT covers all the User's repositories, including future ones, with Contents, Pull requests, Issues and Workflows. The agent can push to any branch. An org's repositories get their own PAT and Connector pair when a Project needs one.
  - **Q8: (a).** The Brain uses the same two Connectors through a shared label, and holds no GitHub token.
  - **Q12: (a).** For an MCP server that refuses DCR with an https redirect, register a client by hand with the Control plane's callback and set `client_id`. The laptop is the last resort. A plugin flags remote MCP servers missing `redirect_uri` or `callback_port`.
- Facts gathered 2026-10-13 on where Fly lets a copy live off a Sprite (docs.fly.io, `llms.txt` index):
  - **Sprites have no off-Sprite backup.** Checkpoints live in Fly's durable storage but die with their Sprite ([checkpoints](https://docs.fly.io/sprites/concepts/checkpoints.md); ticket 08). Fly's own way to copy data off a Sprite is `rsync` over `sprite exec` ([Sprite maintenance](https://docs.fly.io/sprites/sprite-maintenance.md)).
  - **Fly recommends moving to a new Sprite for maintenance.** Its advice for storage upgrades, and an option for Ubuntu release upgrades, is to create a new Sprite and copy the data over, keeping the old one as a fallback. The new Sprite gets a different name and URL, inherits no labels (so it can lose Connector access), and needs its Services recreated (same page). The bootstrap plus restore is therefore also how the Brain gets upgraded, not only disaster recovery.
  - **Tigris is Fly's object storage.** `fly storage create` makes a private bucket billed on the Fly bill, with an S3 endpoint at `https://t3.storage.dev`. Keys are printed once and managed in the Tigris console. **Snapshot-enabled buckets keep every write,** so the bucket's whole history can be restored, but snapshots must be enabled when the bucket is created (`tigris buckets create --enable-snapshots`), and `fly storage create` doesn't enable them ([Tigris](https://docs.fly.io/tigris/index.md)).
  - **The Sprites Tigris Connector** reaches buckets without keys on the Sprite ([ecosystem](https://fly.io/sprites/ecosystem/)). Its body-size limits aren't documented. The Custom API Connector refused bodies over about 8 MB, and OpenCode's database can be bigger.
  - LiteFS Cloud, Fly's earlier SQLite backup service, "was retired on October 15, 2024" ([LiteFS Cloud backups](https://docs.fly.io/litefs/cloud-backups.md)).
- Round 4 answers (User, 2026-10-13): **Q9:** "ok i agree if its not too expensive". **Q11:** "why from my laptop? that's not a good UX, why doesn't the control plane do it?", so it's re-asked with the Control plane doing it. Q10 got no answer.
- Facts gathered 2026-10-13 on what a copy weighs:
  - **The User's laptop database, a stand-in for a well-used Brain:** `opencode.db` is 20.8 GB for 1,721 Sessions over about 89 days. 17.6 GB of that is free pages (`PRAGMA freelist_count`), so the live data is about 3.2 GB: `session_message` 1.26 GB, `part` 0.9 GB, `event` 0.53 GB and `message` 0.23 GB (`dbstat`). zstd `-3` packs the whole file into 1.07 GB. The revert history (`snapshot/`) is 617 MB. **A full copy at the end of every turn is out**, at gigabytes per copy.
  - **Litestream v0.5.17** (2026-08-31) replicates SQLite incrementally to S3-compatible storage. It detects Tigris on its own ([Tigris guide](https://litestream.io/guides/tigris/)). By default it takes a full snapshot every 24 h and keeps 24 h. `sync-interval` sets how often changes are uploaded, and the docs put the worst case at about 43,200 PUTs a month at `1m` ([config reference](https://litestream.io/reference/config/), "Cost Considerations"). **Its client-side `age` encryption is gone in v0.5.x** (rejected at startup since v0.5.1). It supports only server-side SSE-C or SSE-KMS. Whether Tigris accepts SSE-C is UNVERIFIED.
  - **Tigris pricing** ([pricing](https://www.tigrisdata.com/pricing/)): Standard storage is $0.02/GB-month with the first 5 GB free. PUTs are $0.005 per 1,000 with the first 10,000 free each month. GETs are $0.0005 per 1,000, deletes are free and egress is free. Fly bills separately for data sent to Tigris. **Snapshot-enabled buckets don't fit:** they keep every version, can't use lifecycle or TTL rules, and a `DeleteObject` with a `versionId` removes that version from every snapshot ([snapshots and forks](https://www.tigrisdata.com/docs/buckets/snapshots-and-forks/)).
  - **Estimates:** Litestream with `sync-interval: 1m` keeps about one compressed snapshot plus a day of changes, roughly 1–3 GB and mostly inside the free 5 GB. PUTs are at most about $0.20 a month. A daily full copy (`VACUUM INTO`, zstd, age) is about 1 GB per day uploaded, and seven of them kept is about 7 GB, a few cents a month in storage. **Either way it's well under $1 a month.**
- Round 5 answers (User, 2026-10-13: "agreed w/ all"):
  - **Q9:** Litestream, continuous, to an ordinary Tigris bucket. If the probe finds it keeps the Brain awake or Tigris refuses SSE-C, fall back to a daily age-encrypted copy.
  - **Q10:** (a). A restored Brain attaches each Project to its live Sandbox with the highest number, and flags orphans without destroying them.
  - **Q11:** the Control plane moves and rebuilds the Brain. The age key is copied from the old Brain on a move and pasted by the User on a rebuild, and never stored in Cloudflare.

## Answer

Resolved 2026-10-13 in five rounds of grilling. The details and sources are in the Comments above.

1. **Sprites tokens: restricted only, no org token anywhere.**
   - **The Brain's token** has prefix `sbx-`, about 100 creations and a 6-month expiry. Code on the Brain can read it, which was accepted on 2026-10-12. It sits encrypted in fnox (item 3). The lifecycle Brain plugin counts its own creations. The Control plane shows the builds left and the expiry, and offers "Replace Sprites token", which asks the Brain to update fnox and push.
   - **The Control plane's token** has prefix `brain-` (Brains are named `brain-<n>`), about 10 creations and a 1-year expiry, and is held as a Worker secret. It opens the Brain's URL, runs "Roll back config" through exec, and builds new Brains (item 4).
   - **Sandboxes hold no Sprites token.** No Sandbox name starts with `brain-`, and no Brain name starts with `sbx-`.
   - Restricted tokens are minted only in the dashboard, so every rotation is manual.
2. **GitHub: no GitHub token on any Sprite.**
   - **One fine-grained PAT.** It covers all the User's repositories, including future ones, with Contents, Pull requests, Issues and Workflows read/write. It sits in two Custom API Connectors:
     - `https://github.com`, with `Authorization: Basic base64(x-access-token:<PAT>)`, for `git`;
     - `https://api.github.com`, with `Bearer <PAT>`, for REST and GraphQL, which `gh` reaches through the TLS shim.
   - **Admission:** both Connectors admit the label `github`, which the Brain and every Sandbox carry. The Brain uses them for its Config repos (`git` `insteadOf` only, no shim). The OAuth GitHub Connector is retired.
   - **Accepted:**
     - pushes over about 8 MB and fetches over about 60 MB fail;
     - the agent can push to any branch, as on a laptop, because the PAT acts as the User and GitHub can't tell them apart;
     - rotating the PAT is a dashboard job;
     - repositories owned by an org get their own PAT and Connector pair when a Project needs one.
   - **Probe:** [Probe GitHub Connectors for gh and large clones](17-probe-github-connectors.md) checks the `api.github.com` Connector and a partial clone of a big repository.
3. **Secrets: fnox with `age`, "for all".**
   - Secrets and the Brain's Sprites token sit encrypted in a `fnox.toml` in the User's OpenCode Config repo. The recipients are the Brain's age key and the User's own key.
   - They survive a destroyed Brain through Git. The Control plane manages them by name, never showing values, through Brain RPC that sets a value and pushes.
   - How a Sandbox receives the Secrets its Blueprint names goes to the Blueprint fog. No Sprites Connector exists for secrets services, and none could hand over a value.
   - **Model providers** stay in OpenCode's own auth store, as the User decided earlier.
4. **If the Brain is destroyed, or has to move.**
   - **Brain backup:** Litestream (v0.5.x, `sync-interval: 1m`) replicates OpenCode's database and the Project records to an ordinary Tigris bucket on the User's Fly account. The bucket key is in fnox. It leaves out the per-step revert history. It costs well under $1 a month and loses about a minute of work in a disaster.
     - [Probe Litestream to Tigris on a Sprite](18-probe-litestream-to-tigris.md) checks that the Brain still sleeps and that Tigris accepts SSE-C. Litestream v0.5 has no client-side encryption, and the database holds every login.
     - If either check fails, fall back to a daily copy: `VACUUM INTO`, zstd, encrypted to the fnox age keys, seven kept.
   - **Brain move and Brain rebuild** are Control plane actions: "Move Brain" while the old Brain runs (Fly recommends moving to a new Sprite for upgrades), and "Rebuild Brain" once it's gone. The Worker:
     1. takes a fresh backup first (moves only);
     2. creates `brain-<n+1>` and labels it `github`;
     3. gives it its age key, copied from the old Brain on a move or pasted by the User on a rebuild, and never stored in Cloudflare;
     4. runs the product's bootstrap script, which installs OpenCode, the Brain plugins and Litestream, registers the Service, clones the Config repos and restores the backup;
     5. moves an `active` label to the new Brain, so the Worker finds the current Brain without Cloudflare storing a pointer.

     The User destroys the old Brain once the new one works. In shape A the same script runs from the laptop.
   - **After a restore:** the lifecycle plugin attaches each Project to its live Sandbox with the highest `<n>`. A Sandbox with no Project is flagged in the Control plane and never destroyed automatically.
5. **Logins that call back to localhost.**
   - **Remote MCP OAuth is one tap.**
     - Each remote MCP server sets `oauth.redirect_uri` to the Control plane's callback and a fixed `oauth.callback_port`.
     - The Worker passes `code` and `state` to a Brain plugin over RPC. The plugin requests OpenCode's own listener on `127.0.0.1`, which checks `state` and completes the exchange unchanged.
     - The plugin holds a Sprite Task while a login is pending, because the attempt exists only in memory.
     - The User counts a non-loopback `redirect_uri` as use of a documented field.
     - A server that refuses DCR with an https redirect gets a client registered by hand, with the callback, as `client_id`. The laptop is the last resort.
     - A plugin flags remote MCP servers that lack the two fields.
   - **Model-provider logins** use device flow or API keys. Every built-in subscription login has a device flow. The PWA hides "Codex browser (legacy)".
   - Shape A keeps using the laptop.

No ADR: each choice is cheap to reverse. `CONTEXT.md` gains **Brain backup** and **Brain move**, and **Secret** now says where Secrets live.

Handed on:

- [Probe GitHub Connectors for gh and large clones](17-probe-github-connectors.md) and [Probe Litestream to Tigris on a Sprite](18-probe-litestream-to-tigris.md): new task tickets.
- [Worker-to-Sprite proxy](05-worker-to-sprite-proxy.md): the `brain-` token and the `active` label settle its credential question, and it gains the MCP callback route.
- [PWA scope, sign-in and API contract](06-pwa-sign-in-and-api-contract.md): Secrets, token status, Move and Rebuild Brain, orphaned Sandboxes, MCP login warnings and device-flow logins.
- [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md): the Brain's credential, and `git` through the Connectors.
- [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md): the new Brain plugins (the MCP OAuth relay, Secrets RPC, and backup coordination if the backup falls back to a daily copy). Under [ADR 0004](../../../docs/adr/0004-embedded-opencode-with-path-routed-seams.md), the Brain's server registers them itself as the guarded `brain.oauth`, `brain.secrets` and backup plugins, and the Control plane calls them at `/srv/brain` ([16's Answer](16-brain-plugin-placement.md#answer)). Litestream stays a second Sprite Service beside that server, not a plugin.
- The map's Blueprint fog: the base setup every Sandbox needs before its Blueprint, and Secret delivery.
- 2026-10-14: **the User reopened "model providers stay in OpenCode's auth store"**, because one OpenCode server per Sandbox would put `auth.json` next to agent-run code. The Connector route is explored in [Model providers through Connectors](21-model-providers-through-connectors.md).
- 2026-10-15, from [Probe Litestream to Tigris on a Sprite](18-probe-litestream-to-tigris.md#answer): **the Brain backup becomes an optional backup plugin with selectable adapters, off by default** (the User). Tigris ignores SSE-C, and the User accepts plaintext in a private bucket. Measured adapters:
  - Litestream: about a minute of loss, about $2 a month, a 226 s restore for 3 GiB. A 95-row gap after a pause is still unexplained.
  - Daily age copy: up to a day of loss, 4–5 min of Sprite time under a Task, about a 1.5 min restore.

  Q9 and Q11 change: with no adapter turned on, a rebuild has nothing to restore from, and a move needs another way to copy the Brain's state.

- 2026-10-17, the User: [ticket 18 records Turso Sync as a possible replacement for database replication](18-probe-litestream-to-tigris.md#possible-alternative-turso-sync-unproven), using the embedded host's database layer replacement. Untested: compatibility, push-before-pause durability, fresh-Brain bootstrap and coverage outside OpenCode's database. This is a candidate, not a selected default or a reopening of the parked multi-server design.
