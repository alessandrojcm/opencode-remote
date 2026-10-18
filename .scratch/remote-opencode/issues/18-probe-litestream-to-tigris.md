# Probe Litestream to Tigris on a Sprite

Type: task
Status: resolved
Blocked by: none
Map: [../map.md](../map.md)

## Question

Graduated from [Credentials and rebuild](04-credentials-and-rebuild.md#answer). The Brain backup is Litestream (v0.5.x, `sync-interval: 1m`) replicating OpenCode's database and the Project records to an ordinary Tigris bucket. The database holds every login as plain JSON, and Litestream v0.5 has no client-side encryption. Two untested points decide whether that stands or falls back to a daily age-encrypted copy:

1. **Sleep:** with Litestream running as a Sprite Service beside a writer that keeps the database open (as OpenCode does), does the Sprite still pause once writes stop? Record how long it takes, and compare with the same Sprite without Litestream. The idle rules count an open TCP connection, and they don't say whether outbound connections count.
2. **Encryption:** does Tigris accept Litestream's SSE-C (`sse-customer-key` or `sse-customer-key-path`)? Check that a restore with the key works and that a read without it fails.

Also measure:

- how long `litestream restore` takes for a database of a few GB;
- how many PUTs an hour of bursty writes costs at `sync-interval: 1m`;
- that WAL checkpoints keep working while the writer holds the database, so the file doesn't keep growing.

Use a **generated** database of about 3 GB, never a copy of a real `opencode.db`, which holds credentials. Use a **throwaway Sprite**, not the POC Brain, because [Fly-only proof of concept](02-fly-only-poc.md) and [Mounted Sandbox prototype](09-mounted-sandbox-prototype.md) are measuring it.

This task may be HITL. The Tigris bucket and a key limited to it come from `fly storage create` or the Tigris console, which needs the User's Fly login unless `flyctl` on the laptop is already authenticated. Store the key in fnox and never print it. Afterwards, delete the bucket, the key and the Sprite.

What the results decide: if item 1 or item 2 fails, the Brain backup becomes the fallback in [Credentials and rebuild](04-credentials-and-rebuild.md#answer). Once a day, at the first turn end 24 hours after the last copy and before every Brain move, the Brain compacts the database with `VACUUM INTO`, compresses it with zstd, encrypts it to the fnox age keys and uploads it, keeping seven.

## Comments

- 2026-10-15: **Item 2 fails, so the rest of the ticket was re-scoped.** Tigris accepts SSE-C headers and ignores them. The User chose to run the sleep check anyway (it still bears on any later continuous option) and to swap the Litestream-only measurements (restore time, PUTs per hour, WAL checkpoints) for timing the fallback. Code is on `spike/litestream-tigris` (`sprite/litestream/`). Ran on the throwaway Sprite `ls-probe` (8 vCPU, 15 GB) against a generated 3.0 GiB WAL database with a writer Service holding it open using OpenCode's pragmas. Sprite, bucket and SSE-C key are deleted.

- 2026-10-15: **Reopened by the User.** The bucket is private and reachable only with its key, and that key sits on the Brain next to the live database anyway. Client-side encryption only helps if the bucket key leaks on its own, or against Tigris itself. The User will accept plaintext Litestream to a private bucket for its minute-level loss window, timestamp restores and no backup plugin to build. Running the Litestream measurements that were skipped (restore time, PUTs per hour, WAL checkpoints) with `snapshot.retention: 168h`.

- 2026-10-15: Litestream run on a second throwaway Sprite (`ls-probe-2`, same generated 3.0 GiB database and writer), stopped by the User after about 12 min of bursty writes rather than the full hour. Sprite, bucket and key secret are deleted.

- 2026-10-17, the User: record **Turso Sync as a possible alternative** to Litestream; no implementation or new probe requested. See the candidate below. This ticket stays resolved with the measured findings intact; backup remains optional, not a newly selected default. The parked multi-server design in [ticket 20](20-shared-session-store.md) is separate and stays parked.

## Answer

**The Brain backup is an optional adapter, not a default** (the User, 2026-10-15). The product doesn't back up the Brain out of the box. A backup is a Brain plugin the User turns on and picks an adapter for. The two adapters measured here are Litestream to a private Tigris bucket and a daily age-encrypted copy. Neither is built in.

### Encryption

Tigris accepts SSE-C headers and doesn't apply them. A `PutObject` with an SSE-C key succeeds, and the object reads back as plaintext with no key or with a wrong key, on both `fly.storage.tigris.dev` and `t3.storage.dev`. Tigris documents this ("accepted but not applied, so customer-provided keys are not used"), and it always encrypts at rest with its own keys ([S3 compatibility, Notes](https://www.tigrisdata.com/docs/api/s3/)). Litestream's SSE-C settings are therefore a silent no-op on Tigris. The User accepts plaintext in a private bucket: its key sits on the Brain next to the live database anyway, so client-side encryption only helps if the bucket key leaks on its own, or against Tigris itself.

### Sleep

Litestream doesn't keep a Sprite awake. Measured from the end of the last `sprite exec` to the API's `last_warming_at`, the Sprite paused after about 1 s every time: with the writer alone, and with a Litestream Service beside it, both idle and after write bursts. That's much faster than the documented "about 30 seconds". Changes made in the minute before a pause upload after the next wake, with no sync errors. Background work in a Service freezes when the Sprite pauses, and that includes a Litestream snapshot, which carries on after the wake.

### Litestream adapter (v0.5.17, `sync-interval: 1m`, `snapshot.retention: 168h`)

- **WAL checkpoints keep working** while the writer holds the database open with OpenCode's pragmas: 14 checkpoints in 11.5 min, and the WAL never grew past 4.2 MB.
- **About one PUT per second of writing.** `sync-interval` batches *when* uploads happen, not how many: each second with writes becomes its own L0 object, plus a few compaction PUTs a minute. That came to about 1,650 PUTs an hour with writes about 50% of the time, roughly $1.60 a month at 3 h of writing a day (ticket 04 estimated $0.20). Raising the database's `monitor-interval` should lower it; untested.
- **Storage:** a Litestream snapshot is 2.7 GB for the 3 GiB database (zstd makes 1.1 GB). After the first snapshot, compaction levels L1 and L2 each re-uploaded the full 2.7 GB, so the bucket held 8.1 GB. With 7 days of retention, expect about 20–30 GB, roughly $0.30–0.50 a month. Each daily snapshot is a full upload in the background.
- **Restore of the latest state:** 226 s for 3 GiB, plus 174 s for an optional `quick_check`, which passed.
- **Open:** that restore came back 95 rows short of the live database. The missing rows were written just before the Sprite paused mid-burst, and Litestream had been awake for several minutes since. It's not settled whether a pending upload hadn't landed yet or writes were lost across the pause. A restore to a timestamp wasn't completed. Settle both before a Litestream adapter is trusted.

### Daily-copy adapter (`VACUUM INTO`, zstd, age)

Two runs on the 3 GiB database (the first with the writer writing 5 rows/s throughout, the second idle):

| Step | Run 1 | Run 2 |
|---|---|---|
| `VACUUM INTO` (the writer kept writing; 445 of 450 rows went through) | 144 s | 79 s |
| `zstd -3 -T0` piped into `age -r` | 129 s | 112 s |
| Result | 1.1 GiB | 1.1 GiB |
| Upload to Tigris (boto3 multipart) | 14 s | 15 s |
| Download | 11 s | 10 s |
| `age -d` piped into `zstd -d` | 49 s | 63 s |
| `PRAGMA quick_check` (optional) | 75 s | 137 s |

- **About 4–5 min of Sprite time per copy,** bound by disk I/O, not CPU. On their own, zstd reads the database in 6 s and age encrypts 1 GiB in 1 s. So a copy must hold a Task.
- It needs about 4 GiB of free disk on the Brain while it runs. The seven copies kept in the bucket come to about 8 GiB.
- A restore takes about 1–1.5 min plus the optional check, and the restored row count matched.
- It loses up to a day of work, against about a minute for Litestream.

### What changes

- [Credentials and rebuild](04-credentials-and-rebuild.md#answer): the Brain backup (Q9) becomes an optional backup plugin with selectable adapters, off by default. Both measurements above feed the adapters.
- Ticket 04 moves and rebuilds the Brain *from the backup*. With no adapter turned on, a rebuild has nothing to restore, and a move needs another way to copy the Brain's state, for example `rsync` over `sprite exec`, as Fly recommends ([Sprite maintenance](https://docs.fly.io/sprites/sprite-maintenance.md)). That's still to be settled.
- [Where Brain plugins and Brain-wide settings load from](16-brain-plugin-placement.md): the backup plugin isn't one of the guarded always-on `brain.*` plugins.

### Possible alternative: Turso Sync (unproven)

Replace the Brain's OpenCode database connection with a local Turso Sync database, push changes to Turso Cloud, and bootstrap a replacement Brain from that remote database. This could remove the separate Litestream Service for OpenCode's database; it does not diagnose or fix the 95-row gap measured above.

- **Injection seam, not a plugin hook:** current upstream `dev` exposes `Database.configuredClient(client)` for an Effect `SqlClient` layer, and the Effect SDK's `OpenCode.create(options, { overrides })` accepts layer-node replacements. A Turso Sync adapter would be host wiring alongside ADR 0004's existing replacements, not `ctx.storage` or a normal plugin database override. These are internal, version-pinned seams, not a documented public plugin contract ([database source](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/database/database.ts), [SDK source](https://github.com/anomalyco/opencode/blob/dev/packages/sdk/src/effect/opencode.ts), [host source](https://github.com/anomalyco/opencode/blob/dev/packages/sdk/src/internal/host.ts)).
- **Local-first sync:** `@tursodatabase/sync` writes locally and exposes explicit `push()`, `pull()` and sync-aware `checkpoint()` operations. Unlike the older libSQL embedded-replica default, writes need not go to the remote primary before committing locally. Remote durability begins only after a successful push ([Turso Sync usage](https://docs.turso.tech/sync)).
- **Probe before choosing:** adapt to Effect `SqlClient` and verify OpenCode's actual migrations, SQL, pragmas, transactions and rollback behavior. Test generated data through write/push, Sprite pause/wake, interruption during push, destruction of the local copy, and bootstrap onto a fresh Brain; compare exact records. Measure initial bootstrap time, ongoing sync cost and WAL growth. No compatibility or recovery result is established yet.
- **Durability boundary:** a timer alone can freeze when the Sprite pauses. Flush committed changes while the active-use Task is still held, before releasing it, and await a successful push wherever remote durability is promised. Define retry/failure behavior and the loss window for writes not yet pushed; don't assume a graceful shutdown runs.
- **Single writer and cutover:** quiesce and fence the old Brain, finish its push, then bootstrap and enable the new Brain. Turso's last-push-wins behavior is not coordination for two live OpenCode hosts; this proposal does not reopen ticket 20.
- **Coverage:** account explicitly for Project records and Project setups if they live outside this database, along with other required Brain files. Sync alone is not historical backup or protection against replicated accidental deletion; retention/point-in-time recovery and credential-bearing remote storage still need a decision.

If that probe passes, Turso Sync could replace the Litestream option for this database. Until then, the optional adapters and open move/rebuild contract above remain unchanged.
