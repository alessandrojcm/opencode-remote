import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Context, Effect, Exit, Fiber, type Layer, ManagedRuntime, Option, Stream } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vite-plus/test";
import {
  errnoOf,
  SandboxFileBackend,
  type SandboxFiles,
  type WatchChange,
} from "../src/files/sandbox-files.ts";
import { freshInstallRoot } from "./fs-agent-package.ts";
import {
  agentBackend,
  agentPackage,
  InMemoryRpcBackend,
  LocalBackend,
  recordingTransports,
} from "./files.ts";

const text = (value: string) => new TextEncoder().encode(value);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** One Sandbox's files from a backend Layer, built for the enclosing describe block. */
function useSandboxFiles(backend: Layer.Layer<SandboxFileBackend>, sandbox: string) {
  const runtime = ManagedRuntime.make(backend);
  let files: SandboxFiles | undefined;

  beforeAll(async () => {
    files = Context.get(await runtime.context(), SandboxFileBackend)(sandbox);
  });

  afterAll(() => runtime.dispose());

  return () => {
    if (!files) throw new Error("SandboxFiles used before its Layer was built");

    return files;
  };
}

/** The `SandboxFiles` interface contract, the same for every file backend. */
function sandboxFilesContract(name: string, backend: Layer.Layer<SandboxFileBackend>) {
  describe(`SandboxFiles: ${name}`, () => {
    const files = useSandboxFiles(backend, "sbx-files");
    let root = "";

    beforeEach(() => {
      root = realpathSync(mkdtempSync(path.join(tmpdir(), "sandbox-files-")));

      return () => rmSync(root, { recursive: true, force: true });
    });

    test("writes, reads whole files and byte ranges", async () => {
      const file = path.join(root, "a.txt");

      await run(files().writeFile(file, text("hello world")));
      expect(decode(await run(files().readFile(file)))).toBe("hello world");
      expect(await run(files().readFileString(file))).toBe("hello world");

      const range = await run(
        Stream.runCollect(files().stream(file, { offset: 6, bytesToRead: 3 })).pipe(
          Effect.map((chunks) => decode(new Uint8Array(Buffer.concat([...chunks])))),
        ),
      );

      expect(range).toBe("wor");
    });

    test("stats follow symlinks and lstat does not", async () => {
      writeFileSync(path.join(root, "target"), "abc");
      symlinkSync(path.join(root, "target"), path.join(root, "link"));

      const followed = await run(files().stat(path.join(root, "link")));
      const link = await run(files().lstat(path.join(root, "link")));

      expect(followed.type).toBe("File");
      expect(Number(followed.size)).toBe(3);
      expect(Option.isSome(followed.mtime)).toBe(true);
      expect(link.type).toBe("SymbolicLink");
    });

    test("lists entries with their types, and scans like FSUtil's glob", async () => {
      // FileSystem.makeDirectory, the method under test, not a constructor.
      await run(files().makeDirectory(path.join(root, "src", "deep"), { recursive: true }));
      writeFileSync(path.join(root, "src", "one.ts"), "");
      writeFileSync(path.join(root, "src", "deep", "two.ts"), "");
      symlinkSync(path.join(root, "src", "one.ts"), path.join(root, "src", "alias.ts"));

      const entries = await run(files().readDirectoryEntries(path.join(root, "src")));

      expect([...entries].toSorted((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: "alias.ts", type: "SymbolicLink" },
        { name: "deep", type: "Directory" },
        { name: "one.ts", type: "File" },
      ]);

      const found = await run(files().scan("**/*.ts", { cwd: root, nodir: true }));

      expect([...found].toSorted()).toEqual(["src/alias.ts", "src/deep/two.ts", "src/one.ts"]);

      const kept = await run(
        files().scan("**/*.ts", { cwd: root, nodir: true, ignore: ["src/deep/**"] }),
      );

      expect([...kept].toSorted()).toEqual(["src/alias.ts", "src/one.ts"]);
    });

    test("fails as node would: reason from errno, errno fields on the cause", async () => {
      const missing = await run(Effect.flip(files().stat(path.join(root, "nope"))));

      expect(missing.reason._tag).toBe("NotFound");
      expect(errnoOf(missing)).toMatchObject({ code: "ENOENT", syscall: "stat" });
      expect(await run(files().exists(path.join(root, "nope")))).toBe(false);

      writeFileSync(path.join(root, "file"), "");

      const through = await run(Effect.flip(files().readFile(path.join(root, "file", "x"))));

      expect(through.reason._tag).toBe("BadResource");
      expect(errnoOf(through).code).toBe("ENOTDIR");
    });

    test("renames, copies, sets times and removes", async () => {
      const from = path.join(root, "from.txt");
      const moved = path.join(root, "moved.txt");

      writeFileSync(from, "x");
      await run(files().rename(from, moved));
      await run(files().copyFile(moved, path.join(root, "copy.txt")));

      const time = new Date("2026-01-02T03:04:05.000Z");

      await run(files().utimes(moved, time, time));

      expect(Option.getOrUndefined((await run(files().stat(moved))).mtime)?.getTime()).toBe(
        time.getTime(),
      );

      await run(files().remove(moved));
      expect([...(await run(files().readDirectory(root)))]).toEqual(["copy.txt"]);
    });

    test("scoped temporary files are removed with their scope", async () => {
      const file = await run(
        Effect.scoped(
          Effect.gen(function* () {
            // FileSystem.makeTempFileScoped, the method under test, not a constructor.
            const created = yield* files().makeTempFileScoped({ directory: root });

            expect(existsSync(created)).toBe(true);

            return created;
          }),
        ),
      );

      expect(existsSync(file)).toBe(false);
    });

    test("watches named entries with OpenCode's event names", async () => {
      const changes: WatchChange[] = [];

      const fiber = Effect.runFork(
        Stream.runForEach(
          files().watchTarget({ target: root, type: "entries", names: ["AGENTS.md"] }),
          (change) => Effect.sync(() => changes.push(change)),
        ),
      );

      // Let the watch register before changing anything.
      await new Promise((resolve) => setTimeout(resolve, 300));
      writeFileSync(path.join(root, "other.txt"), "ignored");
      writeFileSync(path.join(root, "AGENTS.md"), "watched");

      for (let attempt = 0; attempt < 50 && changes.length === 0; attempt++)
        await new Promise((resolve) => setTimeout(resolve, 50));

      await run(Fiber.interrupt(fiber));

      expect(changes.length).toBeGreaterThan(0);
      expect(changes.every((change) => change.path === path.join(root, "AGENTS.md"))).toBe(true);
      expect(changes[0]?.type).toMatch(/create|update/);
    });
  });
}

sandboxFilesContract("local disk", LocalBackend);

sandboxFilesContract("RPC adapter, in process", InMemoryRpcBackend);

/** A fresh install root, so killing one test's agent cannot touch another's. */
function ownAgent() {
  const own = { ...agentPackage, root: freshInstallRoot() };

  afterAll(() => rmSync(own.root, { recursive: true, force: true }));

  return own;
}

sandboxFilesContract("agent over the local transport", agentBackend(ownAgent()));

describe("agent file backend", () => {
  const own = ownAgent();
  const calls: string[] = [];
  const files = useSandboxFiles(agentBackend(own, recordingTransports(calls)), "sbx-files");

  test("launches the agent once and keeps one connection", async () => {
    await run(files().exists("/"));

    // One process installs and runs the agent.
    expect(calls).toEqual(["sbx-files"]);
    expect(existsSync(path.join(own.root, own.version))).toBe(true);

    await run(files().exists("/tmp"));
    expect(calls).toHaveLength(1);
  });

  test("reconnects after the agent dies", async () => {
    execFileSync("pkill", ["-f", own.root]);

    // In-flight calls during the restart may fail; a later call reaches the new agent.
    let ok = false;

    for (let attempt = 0; attempt < 50 && !ok; attempt++) {
      ok = Exit.isSuccess(await Effect.runPromiseExit(files().exists("/")));

      if (!ok) await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(ok).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
  });
});
