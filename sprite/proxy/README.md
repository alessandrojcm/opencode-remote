# Worker-to-Sprite proxy (ticket 05) — THROWAWAY SPIKE

The Worker is in `worker/` (`spike-05-proxy`, deleted after the runs). This folder holds the Sandbox setup and the measurement scripts. Results are in `results/`, and the write-up is in `.scratch/remote-opencode/issues/05-worker-to-sprite-proxy.md`.

| File | What |
|---|---|
| `setup-preview.sh` | Vite 7 on the Sandbox as two Services: `preview` (5173, `--http-port`, base `/p/demo/`) and `preview2` (5174, no URL, base `/t/demo/`). Each serves `<base>__echo` (request headers) and `<base>__sse?every=N` |
| `with-secrets.sh` | Exports `T` (sbx- token), `P` (Brain password), `K` (spike key) from fnox, then runs the command |
| `measure-sse.ts` | Event stream direct vs through the Worker during one turn; `QUIET_S` then holds both open |
| `hold-stream.ts` | Holds one stream through the Worker and logs events, ends and the Sprite's status |
| `measure-wake.ts` | First request after a pause vs running, Brain and Sandbox (both preview routes) |
| `sse-after-pause.ts` | Event stream connect time after the Brain has paused (the PWA coming back) |
| `hmr-idle.ts` | Vite HMR socket through the Worker, held idle |
| `stopped-service.sh` | Request to a Sprite whose `--http-port` Service was stopped (doesn't restart it) |

```sh
cd worker && npm i && npm run typecheck && npm test
npx wrangler deploy --secrets-file <json with SPRITE_TOKEN, OPENCODE_PASSWORD, SPIKE_KEY>
./sprite/proxy/with-secrets.sh bun sprite/proxy/measure-sse.ts
```

The Brain is the ticket 24 seams server (`sprite/seams/brain/run.sh`) as the Service `brain` with `--http-port 8094`, bound to 127.0.0.1.
