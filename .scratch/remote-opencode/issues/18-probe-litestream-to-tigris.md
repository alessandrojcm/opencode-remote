# Probe Litestream to Tigris on a Sprite

Type: task
Status: open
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
