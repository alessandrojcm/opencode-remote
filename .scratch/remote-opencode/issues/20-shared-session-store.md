# Shared Session store for one OpenCode server per Sandbox

Type: prototype
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)
Prototype: branch `spike/shared-session-store` (worktree `.worktrees/shared-session-store`)
Prototype: branch `spike/shared-session-store` (worktree `.worktrees/shared-session-store`)

## Question

The User wants to try **one OpenCode server per Sandbox** (the map's "If the mount fails"). Each Sprite runs OpenCode next to its Working copy, so git, snapshots and discovery are local and coherent. The Control plane reaches each Sprite through `@opencode/client`. The User's requirement (2026-10-14): **Session history must not be split across N Sprites.** The Control plane has to see every Session, and a Reset or a Sandbox loss must not destroy history. It should also make a later move back to one Brain with a Workspace driver easy.

Which store gives that, and at what cost? Compare:

1. **One live shared database.** Every server opens the same SQLite-compatible database (Turso/libSQL remote or an embedded replica, or a Durable Object SQLite behind a custom `SqlClient`).
   - `opencode serve` only takes a file path (`ServerOptions.database.path`). An injected client needs `Database.configuredClient(...)` on an embedded host, i.e. the thin server from [Workspace driver spike](19-workspace-driver-spike.md), so this gives up stock `opencode serve`.
   - Probe whether OpenCode tolerates other writers on the same tables. The Bus keeps an in-memory map of Session owners (`packages/core/src/bus.ts`), and `event_sequence` assigns per-aggregate sequence numbers. Also check global tables (`project`, `credential`, `kv`, `account`, `workspace`), migrations run by servers on different versions, and query latency from a Sprite to the database.
2. **A local database per Sandbox, mirrored by the Control plane.** Stock `opencode serve` on each Sprite. The Control plane keeps the full history in its own store and restores it on Reset or move.
   - Found 2026-10-14 against the Brain's 2.0.26: `GET /api/experimental/session/:id/log` returns only a `log.synced` marker (`seq: 72`) and no events. `opencode serve` doesn't retain event payloads: `Bus.configured({ persist: options.events?.persist })` in `packages/server/src/routes.ts`, and the CLI never sets `events`. So history can't be replayed from the log. `follow=true` may still stream live events; check that.
   - `GET /api/experimental/session/:id/export` returns `{ info, messages }` (10 messages for that Session). `POST /api/experimental/session/import` takes it back at a Location. Both are experimental.
   - Probe: export, then import on a fresh server, keeping the Session ID, children, snapshots and revert state. Then mirror live events with `log?follow=true` or `/api/event`, without keeping a paused Sprite awake.
3. **A local database per Sandbox, backed up with Litestream** ([Probe Litestream to Tigris](18-probe-litestream-to-tigris.md)). This survives a Reset, but the Control plane only sees the data by restoring it.

Build the winner on `sbx-hono-2` with stock `opencode serve`, if the winner allows it. Measure the turn time and what a Reset does to history.

## Comments
- 2026-10-14, the User asked whether Turso solves multiple writers, and whether embedding the SDK makes Turso easier.
  - **At the database level, yes.** Writes from several clients are serialised by the Turso Cloud primary. Turso's own engine adds `BEGIN CONCURRENT` (MVCC). It reached Turso Cloud as an early preview on 2026-08-03 ([Turso blog](https://turso.tech/blog/concurrent-writes-on-turso-cloud)). Embedded replicas read locally and send writes to the primary. `turso.sync` writes locally and syncs with push/pull, but it is still in beta.
  - **The risk is one layer up, in OpenCode's process-local state.** Per-Session sequence numbers are allocated inside a database transaction (`packages/core/src/bus.ts`, the `event_sequence` read in `db.transaction`), which is safe under a serialising database. But the Session-location cache, the per-aggregate locks and the live event PubSub are per process. A server never hears about writes made by another server. That is fine if **every Session has exactly one writing server** (its Project's Sprite), which this design guarantees. To check: global tables written by every server (`project`, `credential`, `kv`, `account`, `workspace`); every server on the same OpenCode version, because each runs migrations; listing Sessions made by another server.
  - **Embedding is required, and it's small.** Replace `Database.node` with `Database.configuredClient(<SqlClient layer>)` in the [Workspace driver spike](19-workspace-driver-spike.md)'s `createRoutes` overrides. `@effect/sql-libsql` 4.0.4 matches `effect` 4 and talks to libSQL, remote or as an embedded replica. The MVCC engine (`@tursodatabase/database` / `serverless`) has no Effect `SqlClient`, so it would need an adapter like OpenCode's `sqlite.workerd.ts`. The cost is the one ticket 19 lists: pinned internal packages, no stock web app, no `opencode service` or `pair`.
  - **Latency to measure:** each durable event commit is an interactive transaction with several round trips. Embedded replicas don't speed up writes. Measure a turn with the Sprite and the database in nearby regions.
  - **Probe order:** (a) semantics against a self-hosted `sqld` on a Sprite: two embedded servers on one database, Sessions created on each, cross-listing, global tables; (b) latency against Turso Cloud; (c) option 2 (export/import plus following live events) as the stock-server fallback.
- Session 1 (2026-10-14): **all three probes done, and option 2 is built on `sbx-hono-2`.** Commit `f631b13` on `spike/shared-session-store` (`sprite/shared-store/`, see its `README.md`). OpenCode 2.0.29. Probe (a) ran on the laptop against `sqld` in Docker (`ghcr.io/tursodatabase/libsql-server`), not on a Sprite, because the semantics don't depend on where the database runs. Probe (b) simulated the distance with a fixed delay per round trip; Turso Cloud itself wasn't measured. Model: the free `opencode/mimo-v2.6-flash-free` (it was steadier than `ling-3.1-flash-free`; `cat-jam-free` now maps to the deprecated `exo-free`). The prompt route has no `model` field, so set it with `POST /api/session/:id/model`.
  - **Option 1, one shared libSQL database, works mechanically:**
    - **Adapter:** a thin server (`createRoutes` + `Bun.serve`, as in ticket 19) with `Database.node.replace(Database.configuredClient(libsql))` on `@effect/sql-libsql` 4.0.1 (it has to match the `effect` 4.0.1 that 2.0.29 pins, not 4.0.4). It needs two fixes:
      - sqld rejects `PRAGMA journal_mode = WAL`, and on Bun the `#sqlite` import condition always issues the tuning pragmas, so the adapter answers them locally.
      - The client is marked `transactionStatements: false`, so OpenCode's drizzle session uses libSQL's interactive `transaction("write")` rather than `BEGIN` on a stateless HTTP stream.
    - **Boot:** the first server bootstrapped 50 migrations in 68 ms. A second server on the same database booted in 50 ms.
    - **Sharing:** each server lists, reads and continues the other's Sessions, and `project` rows from both servers coexist.
    - **Error on every boot:** writing the models.dev catalog to `kv` fails with `ARGS_INVALID … string or blob too big`. OpenCode logs a warning and refetches the catalog.
  - **Option 1 breaks OpenCode's single-process assumptions:**
    - **Live events stay on their own server.** `/api/event` on alpha showed nothing from a turn on beta, so the Control plane would need one stream per Sprite anyway.
    - **Nothing stops two writers.** Prompts sent to one Session through both servers at once both ran: two answers, two `idle`s, no database error. A handoff in sequence (alpha prompts beta's idle Session, then beta continues) is clean.
    - **A booting server takes over other servers' turns.** I killed alpha in the middle of a `sleep 25` shell call and restarted beta. Beta's `resumeSuspendedSessions` resumed alpha's Session (`resume_attempts` 1) and re-ran the shell command on beta's host. `packages/core/src/session/execution/restart.ts` says the sweep "assumes every orphaned claim's owner is dead", and stock `serve --service` runs it at boot. With one database per Brain that holds; with N Sprites on one database it doesn't, and the sweep can't be filtered.
    - **Versions have to move in lockstep.** A 2.0.26 server booted silently on the 2.0.29 schema, which only added a column it doesn't know (`project_time_archived`), and it worked. But 12 of the 49 migrations in `v2` drop, rename or rebuild tables, so a rolling upgrade across Sprites would sooner or later break the servers not yet upgraded.
    - **Security (inferred from the schema, not tested):** every Sandbox, a box that runs agent code, would hold read/write credentials to every Session and to the global `credential` and `account` tables. This works against [Model providers through Connectors](21-model-providers-through-connectors.md).
    - **Latency:** one tool turn (glob, read, shell, a 20-line reply) made 30–48 write transactions (188–302 statements inside them) and 61–147 other statements, so roughly 280–490 round trips. Against local sqld the database took 0.3–0.9 s of the turn. With 30 ms added per round trip, it took 9.8–12.2 s, turns went from 25–28 s to 29–41 s, and accepting a prompt went from 14 ms to 0.5–1.6 s. Embedded replicas would not help, because every turn is mostly writes. At an RTT of about 5 ms in the same region it would be about 1.5–2.5 s per turn.
  - **Snapshots are local in every option.** The per-step snapshot store is `$XDG_DATA_HOME/opencode/snapshot/<project>/…` on the server's own disk, not in the database. After wiping it, a revert whose earlier state held uncommitted content failed with `500` (`Snapshot.Error: fatal: not a tree object`). Reverts whose earlier state can be rebuilt from committed files still worked (a new file, or an edit to a committed file), because the trees are content-addressed. A Reset rebuilds the Working copy anyway, so per-step revert across a Reset is lost whatever the store.
  - **Option 2, stock `opencode serve` per Sandbox mirrored through export and import, works:**
    - **Export:** `GET /api/experimental/session/:id/export` returns `{ info, messages }` for one Session. Children aren't included: find them with `GET /api/session?parentID=` or the `subagent` tool's `metadata.sessionID`, and export each one. Sizes: 27 KB for 17 messages, 6 KB for a 6-message Session with a subagent.
    - **Import:** `POST /api/experimental/session/import` with `{ info, messages, location }` on a fresh server keeps the Session ID, `parentID` (import the parent first), the Project ID (the remote-derived `8bbf308d…` for hono, unlike ticket 19), and a staged revert (`info.revert` is exported). The model continued with the full context.
    - **No incremental sync:** importing a Session that already exists returns `409 ConflictError`. The mirror can only pull whole exports, and only restore into a server that doesn't have the Session yet.
    - **Live mirroring:** `log?follow=true` on stock serve sends only the `log.synced` marker and then nothing, even during a turn, because events aren't persisted. Only the server-local `/api/event` streams live.
  - **Built on `sbx-hono-2`:** stock OpenCode 2.0.29 (installed with `https://opencode.ai/v2/install`) runs as Sprite Service `opencode` (`serve --service`, `--http-port 8080`, password in `~/.config/opencode/service.json`), reached from the laptop through `sprite proxy -s sbx-hono-2 18080:8080`.
    - **Turn times:** three tool turns on `/projects/honojs/hono` took 50, 30 and 38 s, dominated by the free model, and a turn with a subagent took 136 s. All the tools ran locally against the Working copy.
    - **Reset simulation:** I exported both Sessions to the laptop (playing the Control plane), stopped the service, moved `~/.local/share/opencode` (6.7 MB) and `~/.local/state/opencode` aside, and restarted: no Sessions. I imported the parent, then the child (about 320 ms each through the proxy). `?parentID=` linked them again, and the next turn recalled the file created before the Reset and the subagent's answer. Reverting the step that created a file before the Reset also worked (a new file on a clean tree). It was committed afterwards, so the Working copy is clean at `552ea024`.
  - **Not tested:** Turso Cloud itself; option 3 (Litestream, ticket 18); whether an open `/api/event` stream keeps a Sandbox from pausing; a Sandbox plugin that pushes an export to the Control plane when a Session goes idle.

## Answer

**Option 2: a local database per Sandbox, with the Control plane keeping a mirror of the exports.** Each Sandbox runs stock `opencode serve --service`. The Control plane pulls `export` for each Session (children separately) after every turn that went idle, and keeps them as the record. A Reset or a lost Sandbox restores them with `import` (parents first) into the new server, keeping Session IDs and parent links. The same call at a different Location covers a later move back to one Brain with a Workspace driver.

- **Why not option 1.** A shared database works mechanically, but it gives up stock `opencode serve`, and the pinned adapter needs fixes. OpenCode's single-process assumptions also break: a booting server takes over other servers' interrupted turns and re-runs them on its own disk, nothing prevents two writers on one Session, live events stay per server, and every server must upgrade in lockstep. It would also put every Session and every credential within reach of each Sandbox. And it adds about 280–490 round trips to every turn (about 10 s at 30 ms).
- **Costs of option 2:**
  - The history kept by the Control plane only goes up to the last export, so a turn in flight is lost with its Sandbox.
  - Import doesn't merge, so the mirror is pull-only.
  - The routes are experimental.
  - The Control plane needs a trigger for each idle. Either it holds `/api/event` open to each Sprite, at an unmeasured cost to sleep, or a Sandbox plugin pushes the export, which is untested.
  - Per-step snapshots stay local and die with the Sandbox in every option.
- **Option 3 (Litestream)** remains an optional extra for losing a Sandbox mid-turn. It doesn't give the Control plane visibility, so it can't replace the mirror.

## Comments after the Answer
- 2026-10-14, the User: exporting Sessions for the Control plane to store is a hack, because a lot of metadata would be lost anyway. Customizations don't replicate either: if Sandbox A changes a plugin, Sandbox B only sees it after a push and a pull, because plugins live in Git. **OpenCode isn't ready for decentralised multi-Sandbox work until the Workspace driver is feature-complete**, so one server per Sandbox is parked again. The findings above still stand.
  - **What the export leaves out, from the probe:**
    - `info` carries only `cost, id, location, model, outcome, permissions, projectID, revert, time, title, tokens`.
    - Not carried: the event log, the inbox and pending deliveries (`session_inbox`, `session_pending`), instruction entries, the execution claim (`time_suspended`), and summary diffs.
    - Also not carried: everything global to a server, such as `credential`, `account`, saved permission approvals (`permission`), `kv`, and MCP auth.
