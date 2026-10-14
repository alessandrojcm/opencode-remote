/**
 * THROWAWAY SPIKE (ticket 22): the file half of a Sandbox, as one long-lived
 * process. The Brain starts it once over the ssh ControlMaster
 * (`ssh <sandbox> node /tmp/oc-fs-agent-<hash>.js`) and sends it
 * newline-delimited JSON requests; each answer is one JSON line with the same id.
 * Every operation is a plain node:fs call, so nothing is cached and the Brain
 * always sees the Sandbox's current state.
 *
 * Bundled for node with `bun run build:agent` (it carries the same `glob`
 * package FSUtil.scan uses, so remote scans match local ones).
 */
import fs from "node:fs"
import fsp from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import crypto from "node:crypto"
import readline from "node:readline"
import { glob } from "glob"

type Args = any[]

const info = (stats: fs.Stats) => ({
  type: stats.isFile()
    ? "File"
    : stats.isDirectory()
      ? "Directory"
      : stats.isSymbolicLink()
        ? "SymbolicLink"
        : stats.isBlockDevice()
          ? "BlockDevice"
          : stats.isCharacterDevice()
            ? "CharacterDevice"
            : stats.isFIFO()
              ? "FIFO"
              : stats.isSocket()
                ? "Socket"
                : "Unknown",
  mtimeMs: stats.mtimeMs,
  atimeMs: stats.atimeMs,
  birthtimeMs: stats.birthtimeMs,
  dev: stats.dev,
  rdev: stats.rdev,
  ino: stats.ino,
  mode: stats.mode,
  nlink: stats.nlink,
  uid: stats.uid,
  gid: stats.gid,
  size: stats.size,
  blksize: stats.blksize,
  blocks: stats.blocks,
})

const entryType = (entry: fs.Dirent) =>
  entry.isDirectory() ? "directory" : entry.isSymbolicLink() ? "symlink" : entry.isFile() ? "file" : "other"

const tempDirectory = (options: { directory?: string; prefix?: string } = {}) => {
  const directory = typeof options.directory === "string" ? path.join(options.directory, ".") : os.tmpdir()
  return fsp.mkdtemp(options.prefix ? path.join(directory, options.prefix) : directory + "/")
}

const ops: Record<string, (...args: Args) => Promise<unknown>> = {
  ping: async () => ({ pid: process.pid, node: process.version, host: os.hostname() }),
  access: (file: string, options: { readable?: boolean; writable?: boolean } = {}) =>
    fsp.access(file, fs.constants.F_OK | (options.readable ? fs.constants.R_OK : 0) | (options.writable ? fs.constants.W_OK : 0)),
  copy: (from: string, to: string, options: { overwrite?: boolean; preserveTimestamps?: boolean } = {}) =>
    fsp.cp(from, to, { force: options.overwrite ?? false, preserveTimestamps: options.preserveTimestamps ?? false, recursive: true }),
  copyFile: (from: string, to: string) => fsp.copyFile(from, to),
  chmod: (file: string, mode: number) => fsp.chmod(file, mode),
  chown: (file: string, uid: number, gid: number) => fsp.chown(file, uid, gid),
  link: (from: string, to: string) => fsp.link(from, to),
  symlink: (target: string, file: string) => fsp.symlink(target, file),
  readLink: (file: string) => fsp.readlink(file),
  realPath: (file: string) => fsp.realpath(file),
  rename: (from: string, to: string) => fsp.rename(from, to),
  truncate: (file: string, length?: number) => fsp.truncate(file, length),
  utimes: (file: string, atimeMs: number, mtimeMs: number) => fsp.utimes(file, atimeMs / 1000, mtimeMs / 1000),
  makeDirectory: (file: string, options: { recursive?: boolean; mode?: number } = {}) =>
    fsp.mkdir(file, { recursive: options.recursive ?? false, mode: options.mode }).then(() => undefined),
  makeTempDirectory: tempDirectory,
  makeTempFile: async (options: { directory?: string; prefix?: string; suffix?: string } = {}) => {
    const directory = await tempDirectory(options)
    const random = crypto.randomBytes(6).toString("hex")
    const name = path.join(directory, options.suffix ? `${random}${options.suffix}` : random)
    await fsp.writeFile(name, new Uint8Array(0))
    return name
  },
  remove: (file: string, options: { recursive?: boolean; force?: boolean } = {}) =>
    fsp.rm(file, { recursive: options.recursive ?? false, force: options.force ?? false }),
  readDirectory: (file: string, options: { recursive?: boolean } = {}) =>
    fsp.readdir(file, { recursive: options.recursive ?? false }),
  readDirectoryEntries: async (file: string) =>
    (await fsp.readdir(file, { withFileTypes: true })).map((entry) => ({ name: entry.name, type: entryType(entry) })),
  readFile: async (file: string, range?: { offset: number; length?: number }) => {
    if (!range) return (await fsp.readFile(file)).toString("base64")
    const handle = await fsp.open(file, "r")
    try {
      const length = range.length ?? Math.max(0, (await handle.stat()).size - range.offset)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, range.offset)
      return buffer.subarray(0, bytesRead).toString("base64")
    } finally {
      await handle.close()
    }
  },
  writeFile: (file: string, base64: string, options: { flag?: string; mode?: number } = {}) =>
    fsp.writeFile(file, Buffer.from(base64, "base64"), { flag: options.flag, mode: options.mode }),
  stat: async (file: string) => info(await fsp.stat(file)),
  lstat: async (file: string) => info(await fsp.lstat(file)),
  glob: async (pattern: string, options: { root?: string; exclude?: string[] } = {}) => {
    const found: string[] = []
    for await (const item of fsp.glob(pattern, { cwd: options.root, exclude: options.exclude })) found.push(item)
    return found
  },
  // Same options FSUtil's Glob.scan passes to `glob`.
  scan: (pattern: string, options: { cwd?: string; absolute?: boolean; dot?: boolean; follow?: boolean; nodir?: boolean } = {}) =>
    glob(pattern, options) as Promise<string[]>,
}

const reply = (line: object) => process.stdout.write(JSON.stringify(line) + "\n")

// Watches push `{ event: id, path, type }` lines until `unwatch`. Same targets
// and event shape as OpenCode's Watcher.Native (Parcel's create/update/delete).
const watches = new Map<string, fs.FSWatcher>()
ops.watch = async (
  id: string,
  target: string,
  options: { type: "file" | "entries" | "directory"; names?: string[]; ignore?: string[] },
) => {
  const directory = options.type === "file" ? path.dirname(target) : target
  const wanted = options.type === "file" ? new Set([path.basename(target)]) : options.type === "entries" ? new Set(options.names) : undefined
  const ignored = (options.ignore ?? []).map((entry) => path.resolve(target, entry))
  const watcher = fs.watch(directory, { recursive: options.type === "directory" }, (event, file) => {
    if (!file) return
    if (wanted && !wanted.has(file)) return
    const full = path.join(directory, file)
    if (ignored.some((entry) => full === entry || full.startsWith(entry + "/"))) return
    reply({ event: id, path: full, type: event === "change" ? "update" : fs.existsSync(full) ? "create" : "delete" })
  })
  watcher.on("error", (error) => reply({ event: id, error: String(error) }))
  watches.get(id)?.close()
  watches.set(id, watcher)
}
ops.unwatch = async (id: string) => {
  watches.get(id)?.close()
  watches.delete(id)
}

let inflight = 0
let ended = false
const settle = () => {
  inflight--
  if (ended && inflight === 0) process.exit(0)
}

readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", async (line) => {
  if (!line.trim()) return
  let id: unknown
  inflight++
  try {
    const request = JSON.parse(line) as { id: unknown; op: string; args?: Args }
    id = request.id
    const op = ops[request.op]
    if (!op) throw Object.assign(new Error(`unknown op ${request.op}`), { code: "ENOSYS" })
    reply({ id, ok: true, value: (await op(...(request.args ?? []))) ?? null })
  } catch (error: any) {
    reply({
      id,
      ok: false,
      error: { code: error?.code ?? "UNKNOWN", syscall: error?.syscall, path: error?.path, message: String(error?.message ?? error) },
    })
  } finally {
    settle()
  }
})
process.stdin.on("end", () => {
  ended = true
  if (inflight === 0) process.exit(0)
})
