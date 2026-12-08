import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe } from "vite-plus/test";
import { sandboxContract, type ContractDisk } from "../../../sandbox/test/contract.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { SandboxModuleLive } from "../../src/routing/sandbox-backend.ts";
import { BrainSpawner, SandboxSpawners } from "../../src/routing/spawner.ts";
import { SandboxTransports } from "../../src/routing/transport.ts";
import { sandbox } from "../../src/sandbox-module.ts";
import { pinnedFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { agentBackend, TestBrainProcess } from "../files.ts";

/**
 * Opt-in live run of the `@remote-opencode/sandbox` contract through the routed module, the
 * production agent file backend and the ssh transport, against a real Sandbox. Run it on a
 * machine whose ssh config reaches the Sandbox by name (the Brain); see brain/README.md.
 */
const name = process.env.BRAIN_LIVE_SANDBOX;

if (!name) throw new Error("BRAIN_LIVE_SANDBOX (a Sandbox ssh host alias) is required");

const run = promisify(execFile);

/** The Sandbox's own disk, read over plain ssh rather than through the code under test. */
const ssh = async (line: string) =>
  (await run("ssh", ["-T", "-o", "BatchMode=yes", name, line], { encoding: "utf8" })).stdout;

const sandboxDisk: ContractDisk = {
  create: async () =>
    (
      await ssh(
        'd=$(mktemp -d /tmp/sandbox-contract-XXXXXX) && mkdir "$d/dir" && printf alpha > "$d/dir/a.txt" && realpath "$d"',
      )
    ).trim(),
  readText: (file) => ssh(`cat '${file}'`),
  remove: async (directory) => {
    if (directory) await ssh(`rm -rf '${directory}'`);
  },
};

describe(`live Sandbox ${name}`, () => {
  const runtime = ManagedRuntime.make(
    SandboxModuleLive.pipe(
      Layer.provideMerge(SandboxSpawners.layer),
      Layer.provideMerge(
        // The registry package, as production installs it (the default root, shared by runs).
        agentBackend(
          pinnedFsAgent,
          SandboxTransports.layer().pipe(
            Layer.provideMerge(
              Layer.mergeAll(BrainSpawner.layer, TestBrainProcess, NodeFileSystem.layer),
            ),
          ),
        ),
      ),
      Layer.provideMerge(
        SandboxRouter.layer({ routes: [], dataDirectory: "/brain-data" }).pipe(
          Layer.provide(ProjectRouteStore.layerMemory()),
        ),
      ),
    ),
  );

  let router: SandboxRouter["Service"];

  beforeAll(async () => {
    router = Context.get(await runtime.context(), SandboxRouter);
  });

  afterAll(() => runtime.dispose());

  sandboxContract(
    "routed @remote-opencode/sandbox over ssh",
    (directory) => {
      Effect.runSync(router.add({ prefix: directory, sandbox: name }));

      return sandbox(directory);
    },
    { remote: true, host: name },
    sandboxDisk,
  );
});
