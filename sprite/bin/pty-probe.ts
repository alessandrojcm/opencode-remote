// Ticket 09: drive an OpenCode terminal (Pty) the way the web app does and show
// where it runs. Run on the Brain:  bun pty-probe.ts <directory> "<input line>"
const [directory, line = "hostname; pwd; which node; exit"] = Bun.argv.slice(2)
const service = await Bun.file(`${Bun.env.HOME}/.config/opencode/service.json`).json()
const base = "http://127.0.0.1:8080"
const auth = `Basic ${btoa(`opencode:${service.password}`)}`
const headers = { authorization: auth, "content-type": "application/json", "x-opencode-directory": directory }

const created = await (await fetch(`${base}/api/pty`, { method: "POST", headers, body: JSON.stringify({}) })).json()
const pty = created.data
console.log("pty", JSON.stringify({ id: pty.id, command: pty.command, args: pty.args, cwd: pty.cwd, pid: pty.pid }))
const token = await (
  await fetch(`${base}/api/pty/${pty.id}/connect-token`, { method: "POST", headers: { ...headers, "x-opencode-ticket": "1" } })
).json()
const url = new URL(`${base.replace("http", "ws")}/api/pty/${pty.id}/connect`)
url.searchParams.set("location[directory]", directory)
url.searchParams.set("ticket", token.data?.ticket ?? "")
const ws = new WebSocket(url.toString(), { headers: { authorization: auth } } as any)
let output = ""
const started = Date.now()
ws.onmessage = (event) => {
  output += typeof event.data === "string" ? event.data : new TextDecoder().decode(event.data as ArrayBuffer)
}
ws.onopen = () => setTimeout(() => ws.send(`${line}\r`), 2500)
await new Promise((resolve) => {
  ws.onclose = resolve
  setTimeout(resolve, 12000)
})
console.log(`--- output after ${Date.now() - started} ms ---`)
console.log(output.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g, ""))
await fetch(`${base}/api/pty/${pty.id}`, { method: "DELETE", headers })
