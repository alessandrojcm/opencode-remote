#!/usr/bin/env bash
# Ticket 05: a Vite app on the Sandbox with two dev servers, as Sprite Services.
#   preview   port 5173, --http-port (the Sandbox's Sprite URL), base /p/demo/
#   preview2  port 5174, no URL; reached through the TCP proxy, base /t/demo/
# Each serves GET <base>__echo (the request's headers, as JSON) and the HMR client.
# Run inside the Sandbox: sprite exec -s <sandbox> --file setup-preview.sh:/home/sprite/sp.sh -- bash /home/sprite/sp.sh
set -euo pipefail
export PATH=/.sprite/bin:$PATH
sudo mkdir -p /projects/demo && sudo chown sprite:sprite /projects/demo
APP=/projects/demo/app
mkdir -p $APP/src && cd $APP
[ -f package.json ] || cat > package.json <<'JSON'
{ "name": "demo", "private": true, "type": "module", "scripts": { "dev": "vite" } }
JSON
[ -d node_modules/vite ] || npm i -D vite@7 >/dev/null 2>&1
cat > vite.config.js <<'JS'
import { defineConfig } from "vite"
export default defineConfig({
  base: process.env.VITE_BASE ?? "/",
  server: { host: process.env.VITE_HOST ?? "0.0.0.0", port: Number(process.env.VITE_PORT ?? 5173), strictPort: true, allowedHosts: true },
  plugins: [{
    name: "echo",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // <base>__sse?every=N: one event at once, then one every N s (0 = never), held open.
        if (req.url.includes("__sse")) {
          const every = Number(new URL(req.url, "http://x").searchParams.get("every") ?? 0)
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
          let n = 0
          const send = () => res.write(`data: ${JSON.stringify({ n: n++, at: Date.now() })}\n\n`)
          send()
          const timer = every > 0 ? setInterval(send, every * 1000) : null
          req.on("close", () => timer && clearInterval(timer))
          return
        }
        if (!req.url.includes("__echo")) return next()
        res.setHeader("content-type", "application/json")
        res.end(JSON.stringify({ url: req.url, method: req.method, headers: req.headers, port: server.config.server.port }))
      })
    },
  }],
})
JS
cat > index.html <<'HTML'
<!doctype html><html><head><meta charset="utf-8"><title>demo preview</title></head>
<body><h1 id="msg">loading</h1><script type="module" src="./src/main.js"></script></body></html>
HTML
[ -f src/main.js ] || cat > src/main.js <<'JS'
export const message = "v1"
document.getElementById("msg").textContent = `${message} @ ${new Date().toISOString()}`
if (import.meta.hot) import.meta.hot.accept()
JS
for spec in "preview 5173 /p/demo/ --http-port,5173" "preview2 5174 /t/demo/ "; do
  set -- $spec
  sprite-env services list | grep -q "\"$1\"" && continue
  extra=()
  [ -n "${4:-}" ] && extra=(--http-port "${4#--http-port,}")
  sprite-env services create "$1" --cmd /.sprite/bin/node --args "$APP/node_modules/vite/bin/vite.js" \
    --env "VITE_PORT=$2,VITE_BASE=$3,PATH=/.sprite/bin:/usr/bin:/bin" --dir $APP "${extra[@]}" --duration 4s
done
sprite-env services list
