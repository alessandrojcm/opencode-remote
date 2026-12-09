import { NodeFileSystem } from "@effect/platform-node";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, beforeAll, describe } from "vite-plus/test";
import { sandboxContract, type ContractDisk } from "../../../sandbox/test/contract.ts";
import { ProjectRouteStore, SandboxRouter } from "../../src/routing/router.ts";
import { SandboxModuleLive } from "../../src/routing/sandbox-backend.ts";
import { BrainSpawner, SandboxSpawners } from "../../src/routing/spawner.ts";
import { sandbox } from "../../src/sandbox-module.ts";
import { agentBackend, TestBrainProcess } from "../files.ts";
import { liveFsAgent } from "./fs-agent-package.ts";
import { liveSandbox, liveSsh, liveTransports } from "./transport.ts";

/**
 * Opt-in live run of the `@remote-opencode/sandbox` contract through the routed module, the
 * production agent file backend and the ssh transport (`BRAIN_LIVE_TRANSPORT`), against a real
 * Sandbox. Run it on the Brain; see brain/README.md.
 */
const name = liveSandbox;

/** The Sandbox's own disk, read over plain ssh rather than through the code under test. */
const ssh = liveSsh;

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
          liveFsAgent,
          liveTransports.pipe(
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
