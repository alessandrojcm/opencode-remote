// Ticket 23 probe: a tiny stdio MCP server that reports where it runs.
import os from "node:os"
import fs from "node:fs"
import readline from "node:readline"

const started = new Date().toISOString()
fs.appendFileSync("/tmp/where-mcp.log", `${started} start pid=${process.pid} host=${os.hostname()} cwd=${process.cwd()}\n`)
process.on("exit", (code) => fs.appendFileSync("/tmp/where-mcp.log", `${new Date().toISOString()} exit pid=${process.pid} code=${code}\n`))
for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, () => {
  fs.appendFileSync("/tmp/where-mcp.log", `${new Date().toISOString()} ${signal} pid=${process.pid}\n`)
  process.exit(0)
})
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n")
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return
  const request = JSON.parse(line)
  if (request.id === undefined) return
  switch (request.method) {
    case "initialize":
      return send({ id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "where", version: "0.0.1" } } })
    case "ping":
      return send({ id: request.id, result: {} })
    case "tools/list":
      return send({ id: request.id, result: { tools: [{ name: "where", description: "Reports the host and directory this MCP server runs in.", inputSchema: { type: "object", properties: {} } }] } })
    case "tools/call":
      return send({ id: request.id, result: { content: [{ type: "text", text: JSON.stringify({ hostname: os.hostname(), cwd: process.cwd(), pid: process.pid, node: process.version, started }) }] } })
    default:
      return send({ id: request.id, error: { code: -32601, message: `unknown method ${request.method}` } })
  }
})
process.stdin.on("end", () => process.exit(0))
