import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { Effect, Layer, Stream } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import {
  SandboxFsAgent,
  type FsAgentPackage,
  type SandboxFsAgentInterface,
} from "../src/files/sandbox-fs-agent.ts";
import { BrainSpawner } from "../src/routing/spawner.ts";
import { SandboxTransports } from "../src/routing/transport.ts";
import { createFakeSsh } from "./fake-ssh.ts";
import {
  freshInstallRoot,
  isAccessSuccess,
  launchAndCall,
  packFsAgent,
} from "./fs-agent-package.ts";
import { LocalTransports, TestBrainProcess } from "./files.ts";

const real = packFsAgent();
const next = packFsAgent({ version: "99.0.0" });
const exitsEarly = packFsAgent({ version: "0.0.1-exits", bin: "process.exit(3);" });

const mismatch = packFsAgent({
  version: "0.0.1-mismatch",
  bin: 'process.stderr.write(JSON.stringify({ protocolVersion: 999 }) + "\\n"); process.stdin.resume();',
});

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

function root() {
  const created = freshInstallRoot();

  roots.push(created);

  return created;
}

/** A copy of `pkg`'s tarball that a test may delete, to prove a later launch needs no install. */
function disposable(pkg: FsAgentPackage): FsAgentPackage {
  const directory = mkdtempSync(path.join(tmpdir(), "fs-agent-copy-"));
  const spec = path.join(directory, path.basename(pkg.spec));

  roots.push(directory);
  copyFileSync(pkg.spec, spec);

  return { ...pkg, spec };
}

/** Launches the agent, then kills it. */
const launchAndKill = (agent: SandboxFsAgentInterface, sandbox: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* agent.launch(sandbox, { stdin: Stream.never });

      yield* handle.kill({ killSignal: "SIGKILL" });
      yield* handle.exitCode.pipe(Effect.ignore);
    }),
  );

function expectSuccess(reply: string) {
  expect(isAccessSuccess(reply)).toBe(true);
}

/** Only the version directories, with no installer leftovers anywhere. */
function installed(at: string) {
  const entries = readdirSync(at).sort();

  for (const entry of entries)
    expect(readdirSync(path.join(at, entry))).not.toContainEqual(
      expect.stringMatching(/^\.install/),
    );

  return entries;
}

type Transports = Layer.Layer<SandboxTransports>;

function sandboxFsAgentContract(name: string, transports: Transports) {
  const using = <A, E>(
    pkg: FsAgentPackage,
    body: (agent: SandboxFsAgentInterface) => Effect.Effect<A, E>,
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        return yield* body(yield* SandboxFsAgent);
      }).pipe(Effect.provide(SandboxFsAgent.layer(pkg).pipe(Layer.provide(transports)))),
    );

  describe(`SandboxFsAgent over ${name}`, () => {
    test("a first launch installs the pinned version, then serves RPC", async () => {
      const at = root();
      const pkg = { ...real, root: at };

      expect(existsSync(path.join(at, real.version))).toBe(false);
      expectSuccess(await using(pkg, (agent) => launchAndCall(agent, "sbx-fs")));
      expect(installed(at)).toEqual([real.version]);
    });

    test("a second launch does not reinstall", async () => {
      const pkg = { ...disposable(real), root: root() };

      await using(pkg, (agent) => launchAndCall(agent, "sbx-fs"));
      rmSync(pkg.spec);

      expectSuccess(await using(pkg, (agent) => launchAndCall(agent, "sbx-fs")));
    });

    test("concurrent installs and launches all finish with one complete install", async () => {
      const at = root();
      const pkg = { ...real, root: at };

      const replies = await using(pkg, (agent) =>
        Effect.all(
          [
            agent.install("sbx-fs"),
            launchAndCall(agent, "sbx-fs"),
            agent.install("sbx-fs"),
            launchAndCall(agent, "sbx-fs"),
            agent.install("sbx-fs"),
          ],
          { concurrency: "unbounded" },
        ),
      );

      expectSuccess(replies[1]);
      expectSuccess(replies[3]);
      expect(installed(at)).toEqual([real.version]);

      // Base setup again: already installed, nothing to do.
      await using(pkg, (agent) => agent.install("sbx-fs"));
      expect(installed(at)).toEqual([real.version]);
    });

    test("a pin change installs alongside the old version", async () => {
      const at = root();

      await using({ ...real, root: at }, (agent) => launchAndCall(agent, "sbx-fs"));
      expectSuccess(await using({ ...next, root: at }, (agent) => launchAndCall(agent, "sbx-fs")));
      expect(installed(at)).toEqual([next.version, real.version].sort());
    });

    test("an install failure is an install error and leaves nothing behind", async () => {
      const at = root();
      const missing = { spec: path.join(at, "missing.tgz"), version: "0.0.1-missing", root: at };

      const [launched, set] = await using(missing, (agent) =>
        Effect.all([
          Effect.flip(Effect.scoped(agent.launch("sbx-fs", { stdin: Stream.empty }))),
          Effect.flip(agent.install("sbx-fs")),
        ]),
      );

      expect(launched._tag).toBe("FsAgentInstallError");
      expect(set._tag).toBe("FsAgentInstallError");
      expect(installed(at)).toEqual([]);
    });

    test("an agent that exits before reporting is a launch error", async () => {
      const error = await using({ ...exitsEarly, root: root() }, (agent) =>
        Effect.flip(Effect.scoped(agent.launch("sbx-fs", { stdin: Stream.never }))),
      );

      expect(error._tag).toBe("FsAgentLaunchError");
      expect(error.message).toContain("exited with code 3 before reporting");
    });

    test("a protocol mismatch is a launch error", async () => {
      const error = await using({ ...mismatch, root: root() }, (agent) =>
        Effect.flip(Effect.scoped(agent.launch("sbx-fs", { stdin: Stream.never }))),
      );

      expect(error._tag).toBe("FsAgentLaunchError");
      expect(error.message).toContain("reported protocol 999");
    });

    test("launches again after the agent dies, without reinstalling", async () => {
      const pkg = { ...disposable(real), root: root() };

      const reply = await using(pkg, (agent) =>
        launchAndKill(agent, "sbx-fs").pipe(
          Effect.andThen(Effect.sync(() => rmSync(pkg.spec))),
          Effect.andThen(launchAndCall(agent, "sbx-fs")),
        ),
      );

      expectSuccess(reply);
    });
  });
}

sandboxFsAgentContract("the local transport", LocalTransports);

const fake = createFakeSsh();

sandboxFsAgentContract(
  "the ssh transport (fake ssh)",
  SandboxTransports.layer(() => ({ command: fake.command })).pipe(
    Layer.provide(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer)),
  ),
);
