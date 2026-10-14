# THROWAWAY SPIKE: ticket 20, shared Session store

Spike code for `.scratch/remote-opencode/issues/20-shared-session-store.md`. Don't merge it to `main`.

- `server.ts` + `run.sh`: a thin OpenCode 2.0.29 server (`createRoutes` + `Bun.serve`) whose database is a libSQL URL
  (`Database.node.replace(Database.configuredClient(libsql))`). It counts libSQL round trips (`GET /spike/db`,
  `DELETE` resets) and `SPIKE_DB_DELAY_MS` adds a fixed delay per round trip to simulate a remote database.
  Two adapter fixes were needed: answer the tuning PRAGMAs locally (sqld rejects `journal_mode`, and `#sqlite`
  on Bun always issues them), and set `transactionStatements: false` so OpenCode's drizzle session uses libSQL's
  interactive `transaction("write")` instead of `BEGIN` on a stateless HTTP stream.
- `stock.sh`: stock `opencode serve` with isolated XDG dirs, for the export/import probe.
- `oc.py`: client for either server (`session`, `list`, `prompt`, `json`, `post`, `db`). Prompts wait on
  `POST /api/experimental/session/:id/wait`, so polling doesn't inflate the database counters. The prompt route
  has no `model` field; `oc.py` sets the model with `POST /api/session/:id/model` first.
- `bench.sh <dir> [n]`: the same tool-using turn N times on one new Session.

Run locally:

```bash
docker run -d --name spike-sqld -p 127.0.0.1:8088:8080 ghcr.io/tursodatabase/libsql-server:latest
SPIKE_ROOT=$TMPDIR/spike-store ./run.sh alpha 8091 http://127.0.0.1:8088
SPIKE_ROOT=$TMPDIR/spike-store ./run.sh beta  8092 http://127.0.0.1:8088
OC=http://127.0.0.1:8091 OC_PASSWORD_FILE=$TMPDIR/spike-store/password ./oc.py list
```

To test an older server on the same database, copy `server.ts`/`run.sh` to a directory pinned to 2.0.26:
there, `effect`, `@effect/platform-node`, `@effect/platform-node-shared` and `@effect/sql-libsql` must all be
`4.0.0-rc.112` (use `overrides`), and the imports become `effect/unstable/http` and `effect/unstable/sql`.

Findings are in the ticket's comments.
