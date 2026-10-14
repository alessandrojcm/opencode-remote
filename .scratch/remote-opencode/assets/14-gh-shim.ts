// T4 probe: present the Sprites GitHub Connector to `gh` as a GitHub Enterprise Server host.
// /api/v3/<path> -> <gateway>/<path>, /api/graphql -> <gateway>/graphql. The placeholder token is dropped.
const base = process.env.GATEWAY_BASE!
const log = (line: string) => console.log(line)

Bun.serve({
  port: 443,
  hostname: "127.0.0.1",
  tls: { cert: Bun.file("/tmp/gh-shim/cert.pem"), key: Bun.file("/tmp/gh-shim/key.pem") },
  async fetch(req) {
    const url = new URL(req.url)
    let path = url.pathname
    if (path.startsWith("/api/v3")) path = path.slice("/api/v3".length) || "/"
    else if (path === "/api/graphql") path = "/graphql"
    const headers = new Headers(req.headers)
    headers.delete("authorization")
    headers.delete("host")
    const res = await fetch(base + path + url.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.arrayBuffer(),
      redirect: "manual",
    })
    log(`${req.method} ${url.pathname} -> ${res.status}`)
    const out = new Headers(res.headers)
    out.delete("content-encoding")
    out.delete("content-length")
    return new Response(await res.arrayBuffer(), { status: res.status, headers: out })
  },
})
log("gh-shim listening on 127.0.0.1:443")
