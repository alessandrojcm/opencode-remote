# SSH and SFTP over the Namespace gateway in workerd

Type: prototype
Status: resolved
Blocked by: 31
Map: [../map.md](../map.md)

## Question

Can a Durable Object reach a Devbox over Namespace's own SSH path: `ssh2` (pure-JS crypto) on a Worker `fetch`-upgrade WebSocket to `wss://gate.<ingress-domain>/<instance-id>/hsvc.unixsocket?name=ssh`, wrapped in a Duplex adapter? Spike it in two steps on `spike/ssh-over-gateway`:

1. **Local, no Namespace resources:** bundle `ssh2` with Wrangler under `nodejs_compat` and complete a handshake, exec and SFTP read/write against a local SSH server through a WebSocket-to-TCP fixture.
2. **Against a real Devbox (needs the User's go-ahead and a working gateway credential, see [Scoped Namespace token gateway authorization](32-scoped-token-gateway-authorization.md)):** handshake (copy how the SDK authenticates), an exec channel that receives stdin over time (a stdio-MCP-like echo loop), SFTP read/write/readdir, cancelling with a signal or by closing the channel, and what happens to running channels when the DO is evicted or the socket drops.

Measure handshake latency and Brain CPU per handshake and per MB moved with pure-JS crypto, and whether one SSH connection can multiplex a Session's channels. Record how detached work could survive a dropped connection (e.g. `StartExec` for detached runs and SSH only for interactive stdio, or `setsid` plus log files).

## Answer

**Yes. A Durable Object can drive a real Devbox over Namespace's own `name=ssh` gateway with `ssh2`**, without any server-side change. Spike: `spike/ssh-over-gateway` (`72afc87` local, `2ace02e` real gateway). See `src/ssh-spike/README.md` and `spike-results/` on that branch. Two ephemeral Devboxes were used with `devbox login` browser credentials and both were deleted.

- **Running it in workerd:** alias the native addons, `define __dirname`, set the WebSocket `binaryType = "arraybuffer"`, and pin `aes128-ctr`/`aes256-ctr` + `hmac-sha2-256-etm`, which falls back to `ecdh-sha2-nistp256`. Under workerd `node:crypto`, AES-GCM fails (`No auth tag provided`) and chacha20 is unsupported. Namespace's OpenSSH offers all of the pinned algorithms.
- **Every functional check passes inside the Durable Object as it does in Node:**
  - exec with exit code and stderr
  - **stdin streamed over time** (stdio MCP is viable, about 88 ms per line round trip)
  - 10 multiplexed channels on one connection
  - the full SFTP op set
  - reconnect after an abrupt drop
- **Latency:** handshake about 790 ms per fresh connection, reconnect about 1.05 s, exec about 175 ms. Keep one connection per Devbox and multiplex channels on it.
- **Cancellation:** Namespace's sshd **ignores the SSH `signal` request**, and closing a channel doesn't kill its process. Cancel with kill-by-pid in a second exec.
- **Detached work:** a dropped connection (what the Devbox sees when the DO is evicted) kills a plain exec through SIGPIPE. A `nohup … > log &` job survives and resumes from a byte offset. So OpenCode's background Shell executions need a small shell wrapper we own: pid, log file, exit-code file, byte-offset cursor, kill by pid.
- **Throughput depends on how bytes are moved:** sequential `writeFile`/`readFile` 0.15–0.35 MiB/s (one 32 KiB round trip at a time); pipelined SFTP (32 in flight) 3–4 MiB/s; `cat` over an exec channel 7–10 MiB/s.
- **Still open:** Brain CPU in a *deployed* Worker (Node baseline: about 19 ms per handshake, 40–75 ms per MiB of bulk transfer). Also whether the User's pasted scoped token (the product's credential, per [Credential storage and injection](13-credential-storage-and-injection.md)) is accepted on the `ssh` gateway; only browser credentials were tried.

## Comments

- Step 1 (local) passed on `spike/ssh-over-gateway` (commit `72afc87`, [README](../../../src/ssh-spike/README.md) on that branch). `ssh2` runs in a Durable Object over a gateway-shaped Bearer WebSocket against real OpenSSH: exec, stdin streamed over time, SIGTERM via SSH `signal`, 10 multiplexed channels, the full SFTP op set, 8 MiB moved in about 85 ms. To get there: alias the native addons, `define __dirname`, set `binaryType = "arraybuffer"`, and **pin `aes128-ctr` + `hmac-sha2-256-etm`**. Under workerd `node:crypto`, AES-GCM fails (`No auth tag provided`) and chacha20 is unsupported. Key exchange falls back to `ecdh-sha2-nistp256`.
- Detached work: a dropped connection kills a plain exec (SIGPIPE), and closing a channel *doesn't* kill its process. A `nohup … > log &` job survives and resumes from a byte offset. So detached Shell executions over SSH need a small shell-level wrapper: pid, log file, exit-code file, kill by pid/process group.
- Step 2 is still open: the real gateway. Check the Namespace server's ciphers, `MaxSessions` and `signal` support, measure deployed CPU, and use `devbox login` browser credentials to get around the scoped-token 403.
