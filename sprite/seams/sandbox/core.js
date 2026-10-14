// @remote-opencode/sandbox, shared core. `createSandbox` turns one "backend" per
// path (the machine that holds it) into the public Sandbox handle. The package's
// own `sandbox()` always picks `localBackend`; remote-opencode's server picks a
// Sandbox backend for routed paths and this same `localBackend` for the rest.
import { spawn } from "node:child_process"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { Readable } from "node:stream"

const typeOf = (entry) =>
  entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : entry.isFile() ? "file" : "other"

// Readable.toWeb isn't safe here: under Bun it hands out an already-"used"
// stream when the child never started (ENOENT). Pause/resume keeps backpressure.
const toWeb = (readable) => {
  let done = false
  return new ReadableStream({
    start: (controller) => {
      const finish = (error) => {
        if (done) return
        done = true
        if (error) controller.error(error)
        else controller.close()
      }
      readable.on("data", (chunk) => {
        controller.enqueue(new Uint8Array(chunk))
        if (controller.desiredSize !== null && controller.desiredSize <= 0) readable.pause()
      })
      readable.once("end", () => finish())
      readable.once("close", () => finish())
      readable.once("error", (error) => finish(error))
    },
    pull: () => void readable.resume(),
    cancel: () => void readable.destroy(),
  })
}

export const localBackend = {
  host: "local",
  remote: false,
  read: async (file) => new Uint8Array(await fs.readFile(file)),
  write: (file, bytes) => fs.writeFile(file, bytes),
  list: async (directory) =>
    (await fs.readdir(directory, { withFileTypes: true })).map((entry) => ({ name: entry.name, type: typeOf(entry) })),
  stat: async (file) => {
    const info = await fs.stat(file)
    return { type: typeOf(info), size: info.size, mtimeMs: info.mtimeMs, mode: info.mode }
  },
  exec: (argv, options) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    })
    if (options.stdin instanceof ReadableStream) Readable.fromWeb(options.stdin).pipe(child.stdin)
    else if (options.stdin !== undefined) child.stdin.end(options.stdin)
    child.stdin?.on("error", () => {})
    const exited = new Promise((resolve, reject) => {
      child.once("error", (error) => {
        // A missing command or cwd: the same 127 a shell (and the Sandbox) reports.
        if (error.code === "ENOENT") resolve(127)
        else reject(error)
      })
      child.once("close", (code, signal) => resolve(code ?? 128 + (os.constants.signals[signal] ?? 0)))
    })
    options.signal?.addEventListener("abort", () => child.kill("SIGTERM"), { once: true })
    return {
      stdout: toWeb(child.stdout),
      stderr: toWeb(child.stderr),
      exited,
      kill: (signal = "SIGTERM") => void child.kill(signal),
    }
  },
}

const text = async (stream) => {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let out = ""
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) out += decoder.decode(chunk.value, { stream: true })
  return out + decoder.decode()
}

export function createSandbox(directory, backendFor) {
  const root = path.resolve(directory)
  const base = backendFor(root)
  const resolve = (file = ".") => path.resolve(root, file)
  const exec = (command, options = {}) => {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error("aborted")
    // A string always means `sh -c`, wherever it runs.
    const argv = typeof command === "string" ? ["sh", "-c", command] : [...command]
    if (argv.length === 0) throw new TypeError("exec needs a command")
    const cwd = resolve(options.cwd)
    return backendFor(cwd).exec(argv, { ...options, cwd })
  }
  return {
    remote: base.remote,
    host: base.host,
    directory: root,
    read: (file) => backendFor(resolve(file)).read(resolve(file)),
    readText: async (file) => new TextDecoder().decode(await backendFor(resolve(file)).read(resolve(file))),
    write: (file, data) =>
      backendFor(resolve(file)).write(resolve(file), typeof data === "string" ? new TextEncoder().encode(data) : data),
    list: (file) => backendFor(resolve(file)).list(resolve(file)),
    stat: (file) => backendFor(resolve(file)).stat(resolve(file)),
    exec,
    run: async (command, options) => {
      const execution = exec(command, options)
      const [stdout, stderr, code] = await Promise.all([text(execution.stdout), text(execution.stderr), execution.exited])
      return { code, stdout, stderr }
    },
  }
}
