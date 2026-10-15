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

## Answer

**The Brain backup is the fallback: a daily age-encrypted copy.** Tigris doesn't apply SSE-C, so Litestream to Tigris would leave every login in OpenCode's database readable in the bucket.

1. **Encryption: fails.** A `PutObject` with an SSE-C key succeeds. The object then reads back as plaintext with no key or with a wrong key, and no response echoes the SSE-C headers. Same result on `fly.storage.tigris.dev` and `t3.storage.dev`. Tigris documents this: SSE-C headers "are accepted but not applied, so customer-provided keys are not used". Tigris always encrypts at rest with its own keys ([S3 compatibility, Notes](https://www.tigrisdata.com/docs/api/s3/)). The SSE-C settings in Litestream's [config reference](https://litestream.io/reference/config/) are therefore a silent no-op on Tigris.
2. **Sleep: Litestream doesn't keep the Sprite awake.** Measured from the end of the last `sprite exec` to `last_warming_at`, polled through the Sprites API:
   - writer Service alone: paused after about 1 s, three runs out of three;
   - writer plus a Litestream Service (`sync-interval: 1m`), idle, and after three 20 s write bursts: also about 1 s each time.
   - The cost: changes from the last minute before a pause sit unuploaded until the next wake. Litestream then resumes with no sync errors. The pause itself came much faster than the documented "about 30 seconds", and a Service's own background work (here a 20 s burst started from a short exec) froze mid-burst.
3. **The fallback's cost on the 3 GiB database**, two runs (first with the writer writing 5 rows/s during the copy, second idle):

   | Step | Run 1 | Run 2 |
   |---|---|---|
   | `VACUUM INTO` (writer keeps writing; 445 of 450 rows went through) | 144 s | 79 s |
   | `zstd -3 -T0` piped into `age -r` | 129 s | 112 s |
   | Result | 1.1 GiB | 1.1 GiB |
   | Upload to Tigris (boto3 multipart) | 14 s | 15 s |
   | Download | 11 s | 10 s |
   | `age -d` piped into `zstd -d` | 49 s | 63 s |
   | `PRAGMA quick_check` (optional) | 75 s | 137 s |

   - **About 4–5 min of Sprite time per copy,** dominated by disk I/O rather than CPU. In isolation `zstd -3 -T0` reads the whole database in 6 s, `age` encrypts 1 GiB in 1 s, and `dd` writes 1 GiB with fsync in 8 s. The same steps run 10–20× slower on a freshly written 3 GiB file, and repeat reads vary 7–18 s. So the Brain must hold a Task for the copy. Doing it "at the first turn end 24 hours after the last copy" adds up to 5 min of active Brain per day.
   - It needs about 4 GiB of free scratch disk (copy plus compressed output) while it runs.
   - A restore is about 1–1.5 min plus an optional 1–2 min integrity check. The restored row count matched the copy's snapshot.
   - Storage: 1.1 GiB a day; seven kept is about 8 GiB, a few cents a month above Tigris's free 5 GB.
4. **Side note, Litestream storage:** Litestream's first sync of the 3 GiB database put 2.7 GiB on Tigris three times (L0, L1 compaction and snapshot) before retention pruned it, about 8 GB. That's above the free tier. Moot under the fallback, but relevant if continuous replication returns with a store that honours SSE-C (AWS S3; Cloudflare R2 runs into "Cloudflare stores nothing of record").

**What changes:** [Credentials and rebuild](04-credentials-and-rebuild.md#answer) takes its fallback as written: a daily `VACUUM INTO`, zstd and age copy to the fnox age keys, kept seven deep, plus one before every Brain move. Add to it: the copy holds a Task and needs about 4 GiB of scratch space; the work lost in a disaster is up to a day rather than a minute; and the backup coordination becomes a Brain plugin (ticket 04's handoff to [16](16-brain-plugin-placement.md)), since there's no Litestream Service. Litestream's restore time, PUTs per hour and WAL checkpointing weren't measured, because the fallback makes them moot.
