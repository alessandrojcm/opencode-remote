import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { Option, Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { BRAIN_HOST_VERSION } from "../src/brain-plugins/host.ts";
import { holdName } from "../src/holds/task-holds.ts";
import { startFakeModel } from "./fake-model.ts";
import { startHarness, type Harness } from "./harness.ts";

/**
 * The emitted Brain with its Brain plugins: control RPC at the Brain's RPC Location, the guard
 * against config removes, version-checked hot reload, turn holds on a (fake) Sprite Tasks API
 * across reloads and crashes, and the crash sweep of Sandbox commands. Turns run against a
 * fake OpenAI-compatible model, so no provider is needed.
 */

const dist = path.resolve(import.meta.dirname, "../dist");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A plugin directory inside the emitted package, so plugin files resolve the Brain's own
 * `effect`, `@opencode/plugin` and `@remote-opencode/contracts` as the shipped ones do.
 */
function pluginDirectory() {
  const directory = mkdtempSync(path.join(dist, ".test-plugins-"));

  copyFileSync(path.join(dist, "brain-plugins", "task.mjs"), path.join(directory, "task.mjs"));
  copyFileSync(
    path.join(dist, "brain-plugins", "secrets.mjs"),
    path.join(directory, "secrets.mjs"),
  );

  return directory;
}

const probeSource = (
  version: string,
  setup = "",
) => `import { Plugin, Rpc } from "@opencode/plugin/effect";
import { Effect, Schema } from "effect";
export const serverVersion = ${JSON.stringify(BRAIN_HOST_VERSION)};
const Probe = Rpc.define({
  id: "brain.probe",
  methods: { version: { input: Schema.Struct({}), output: Schema.String } },
  events: {},
});
export default Plugin.define({
  id: "brain.probe",
  effect: (context) => Effect.gen(function* () {
    ${setup}
    yield* context.rpc.register(Probe, { version: () => Effect.succeed(${JSON.stringify(version)}) }).pipe(Effect.orDie);
  }),
});
`;

const resetToolSource = `import { Effect } from "effect";
export const serverVersion = ${JSON.stringify(BRAIN_HOST_VERSION)};
export default { id: "brain.reset-tool", effect: () => Effect.void };
`;

const rpc = (
  h: Harness,
  id: string,
  method: string,
  directory = h.brainDirectory,
  input: Schema.Json = {},
) => h.request("POST", `/api/rpc/${id}/${method}`, { directory, body: { input } });

const PluginList = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.optional(Schema.String),
      state: Schema.Struct({ status: Schema.String, error: Schema.optional(Schema.String) }),
    }),
  ),
});

type PluginState = (typeof PluginList.Type)["data"][number]["state"];

const SessionCreated = Schema.Struct({ data: Schema.Struct({ id: Schema.String }) });
const ActiveSessions = Schema.Struct({ data: Schema.Record(Schema.String, Schema.Json) });
const Holds = Schema.Struct({ output: Schema.Array(Schema.Struct({ task: Schema.String })) });
const ProbeVersion = Schema.Struct({ output: Schema.String });

const decode = <A>(schema: Schema.Codec<A>, body: Schema.Json) =>
  Schema.decodeUnknownSync(schema)(body);

const plugins = async (h: Harness, directory: string) => {
  // A cold Location's first list can be empty while activation runs.
  for (let attempt = 0; attempt < 50; attempt++) {
    const listed = decode(PluginList, (await h.request("GET", "/api/plugin", { directory })).body);

    if (listed.data.length > 0)
      return new Map(listed.data.map((plugin) => [plugin.id ?? "", plugin.state]));

    await sleep(100);
  }

  return new Map<string, PluginState>();
};

const pidOf = (file: string) => Number(readFileSync(file, "utf8").split(" ")[0]);

/** The command line of a live process, or "" when there is none. */
const command = (pid: number) => {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
};

const waitFor = async (check: () => boolean | Promise<boolean>, ms = 15000) => {
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    if (await check()) return true;

    await sleep(100);
  }

  return false;
};

describe("Brain plugins under config removes", () => {
  let h: Harness;
  let directory: string;

  beforeAll(async () => {
    directory = pluginDirectory();
    writeFileSync(path.join(directory, "reset-tool.mjs"), resetToolSource);

    h = await startHarness(
      ({ root, a }) => {
        const global = path.join(root, "config", "opencode");

        mkdirSync(path.join(global, "plugins"), { recursive: true });
        // The User removes every plugin globally, and every Brain plugin in Project a.
        writeFileSync(path.join(global, "opencode.json"), JSON.stringify({ plugins: ["-*"] }));
        writeFileSync(
          path.join(global, "plugins", "user.ts"),
          'export default { id: "user.global", setup: async () => {} };\n',
        );
        mkdirSync(path.join(a, ".opencode"), { recursive: true });
        writeFileSync(
          path.join(a, ".opencode", "opencode.json"),
          JSON.stringify({ plugins: ["-brain.*"] }),
        );
      },
      { env: { BRAIN_PLUGIN_DIRECTORY: directory } },
    );
  }, 60000);

  afterAll(async () => {
    await h?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  test("control RPC answers at the Brain's RPC Location before any Project exists", async () => {
    const holds = await rpc(h, "brain.task", "holds");

    expect(holds.status).toBe(200);
    expect(holds.body).toEqual({ output: [] });

    const secrets = await rpc(h, "brain.secrets", "list", h.brainDirectory, {
      directory: h.projects.a,
    });

    expect(secrets.status).toBe(200);
    expect(secrets.body).toMatchObject({ output: { names: expect.any(Array) } });
    expect(JSON.stringify(secrets.body)).not.toContain("Project is not authorized");
  });

  test("a global -* keeps guarded Brain plugins and still removes everything else", async () => {
    const state = await plugins(h, h.brainDirectory);

    expect(state.get("brain.task")?.status).toBe("active");
    expect(state.get("brain.secrets")?.status).toBe("active");
    expect(state.has("brain.reset-tool")).toBe(false);
    expect(state.has("user.global")).toBe(false);
    expect(state.has("opencode.agent")).toBe(false);
  });

  test("a Project's -brain.* keeps guarded plugins on and removes brain.reset-tool", async () => {
    const state = await plugins(h, h.projects.a);

    expect(state.get("brain.task")?.status).toBe("active");
    expect(state.has("brain.reset-tool")).toBe(false);
    expect((await rpc(h, "brain.task", "holds")).status).toBe(200);
  });
});

describe("Brain plugins without removes", () => {
  let h: Harness;
  let directory: string;

  beforeAll(async () => {
    directory = pluginDirectory();
    writeFileSync(path.join(directory, "reset-tool.mjs"), resetToolSource);
    h = await startHarness(() => {}, {
      env: { BRAIN_PLUGIN_DIRECTORY: directory, BRAIN_PLUGIN_GUARD: "off" },
    });
  }, 60000);

  afterAll(async () => {
    await h?.stop();
    rmSync(directory, { recursive: true, force: true });
  });

  test("register at every Location, brain.task first", async () => {
    const state = await plugins(h, h.projects.b);
    const ids = [...state.keys()];

    expect(state.get("brain.task")?.status).toBe("active");
    expect(state.get("brain.reset-tool")?.status).toBe("active");
    expect(ids.indexOf("brain.task")).toBeLessThan(ids.indexOf("brain.reset-tool"));
  });
});

describe("Brain plugin reloads, turn holds and crashes", () => {
  let h: Harness;
  let directory: string;
  let model: Awaited<ReturnType<typeof startFakeModel>>;

  beforeAll(async () => {
    directory = pluginDirectory();
    writeFileSync(path.join(directory, "probe.mjs"), probeSource("v1"));
    model = await startFakeModel();

    h = await startHarness(
      ({ root }) => {
        mkdirSync(path.join(root, "config", "opencode"), { recursive: true });
        writeFileSync(
          path.join(root, "config", "opencode", "opencode.json"),
          JSON.stringify(model.config()),
        );
      },
      { env: { BRAIN_PLUGIN_DIRECTORY: directory } },
    );
  }, 60000);

  afterAll(async () => {
    await h?.stop();
    await model?.close();
    rmSync(directory, { recursive: true, force: true });
  });

  const newSession = async () => {
    const created = await h.request("POST", "/api/session", {
      directory: h.projects.a,
      body: { location: { directory: h.projects.a } },
    });

    return decode(SessionCreated, created.body).data.id;
  };

  const prompt = (id: string) =>
    h.request("POST", `/api/session/${id}/prompt`, {
      directory: h.projects.a,
      body: { text: "go" },
    });

  const active = async () =>
    Object.keys(
      decode(
        ActiveSessions,
        (await h.request("GET", "/api/session/active", { directory: h.projects.a })).body,
      ).data,
    );

  /** The probe's answer, or undefined when it does not answer. */
  const probe = async () =>
    Option.getOrUndefined(
      Schema.decodeUnknownOption(ProbeVersion)((await rpc(h, "brain.probe", "version")).body),
    )?.output;

  const reload = async (expected: string) => {
    h.signal("SIGHUP");

    return waitFor(async () => (await probe()) === expected);
  };

  test("a running turn holds its own Sprite Task, released when it ends", async () => {
    const id = await newSession();
    const task = holdName({ kind: "turn", id });

    model.queue({ text: "hello", seconds: 3 });
    await prompt(id);

    expect(await waitFor(() => h.tasks.held().includes(task))).toBe(true);

    const holds = decode(Holds, (await rpc(h, "brain.task", "holds")).body);

    expect(holds.output.map((hold) => hold.task)).toContain(task);
    expect(await waitFor(async () => !(await active()).includes(id))).toBe(true);
    expect(await waitFor(() => !h.tasks.held().includes(task))).toBe(true);
  });

  test("reloads keep the previous version on import or setup failure", async () => {
    expect(await probe()).toBe("v1");

    writeFileSync(path.join(directory, "probe.mjs"), probeSource("v2"));
    expect(await reload("v2")).toBe(true);

    // A file that does not import, or was built for another server, is never registered.
    writeFileSync(path.join(directory, "probe.mjs"), "export const = broken;");
    h.signal("SIGHUP");
    await waitFor(() => /Brain plugin refused/.test(h.output()));
    expect(await probe()).toBe("v2");

    writeFileSync(
      path.join(directory, "probe.mjs"),
      probeSource("v3").replace(BRAIN_HOST_VERSION, "0+opencode-0.0.0"),
    );
    h.signal("SIGHUP");
    await sleep(1000);
    expect(await probe()).toBe("v2");

    // A setup that fails: OpenCode re-runs the previous version and reports the failure.
    writeFileSync(
      path.join(directory, "probe.mjs"),
      probeSource("v4", 'return yield* Effect.die(new Error("setup broke"));'),
    );
    h.signal("SIGHUP");
    expect(
      await waitFor(
        async () => (await plugins(h, h.brainDirectory)).get("brain.probe")?.status === "failed",
      ),
    ).toBe(true);
    expect(await probe()).toBe("v2");

    // The next good release recovers.
    writeFileSync(path.join(directory, "probe.mjs"), probeSource("v5"));
    expect(await reload("v5")).toBe(true);
    expect((await plugins(h, h.brainDirectory)).get("brain.task")?.status).toBe("active");
  });

  test("reloading brain.task mid-turn keeps the turn's Task held throughout", async () => {
    const id = await newSession();
    const task = holdName({ kind: "turn", id });

    model.queue({ text: "slow", seconds: 6 });
    await prompt(id);
    expect(await waitFor(() => h.tasks.held().includes(task))).toBe(true);

    const from = h.tasks.requests.length;

    // A new brain.task release: same plugin, different bytes.
    writeFileSync(
      path.join(directory, "task.mjs"),
      `${readFileSync(path.join(directory, "task.mjs"), "utf8")}\n// release 2\n`,
    );
    h.signal("SIGHUP");

    expect(
      await waitFor(() =>
        /Brain plugin registered[\s\S]*brain\.task[\s\S]*brain\.task ready/.test(
          h.output().slice(h.output().lastIndexOf("SIGHUP")),
        ),
      ),
    ).toBe(true);
    expect((await active()).includes(id)).toBe(true);
    expect(h.tasks.held()).toContain(task);

    // Nothing released the turn's Task until the turn ended.
    expect(await waitFor(async () => !(await active()).includes(id))).toBe(true);
    expect(await waitFor(() => !h.tasks.held().includes(task))).toBe(true);

    const deletes = h.tasks.requests
      .slice(from)
      .filter((line) => line.startsWith(`DELETE /v1/tasks/${task}`));

    expect(deletes).toHaveLength(1);
    expect(h.tasks.requests.slice(from).at(-1)).toBe(`DELETE /v1/tasks/${task} sprite`);
  });

  test("a crash mid-command: the restart sweeps the old command before the turn resumes", async () => {
    const id = await newSession();
    const task = holdName({ kind: "turn", id });
    const marker = path.join(h.root, "ran-after-crash");

    model.queue({ tool: "shell", input: { command: `sleep 20; echo ran >> ${marker}` } });
    await prompt(id);

    // The command is running on the Sandbox: a pid file whose process is the `sleep 20` shell.
    const running = () =>
      existsSync(h.pidDirectory)
        ? readdirSync(h.pidDirectory).filter((file) =>
            /sleep 20/.test(command(pidOf(path.join(h.pidDirectory, file)))),
          )
        : [];

    expect(await waitFor(() => h.fake.calls().some((call) => call.line.includes("sleep 20")))).toBe(
      true,
    );
    expect(await waitFor(() => running().length > 0)).toBe(true);

    const [file] = running();
    const pid = pidOf(path.join(h.pidDirectory, file ?? ""));
    const from = h.tasks.requests.length;

    await h.crash();

    // The old command's session is gone and its pid file removed before the turn resumed.
    expect(command(pid)).toBe("");
    expect(existsSync(path.join(h.pidDirectory, file ?? ""))).toBe(false);
    expect(h.output()).toMatch(/swept earlier boots' Sandbox processes[\s\S]*killed: 1/);

    // The resumed turn ends; the Task was never released in between.
    expect(await waitFor(async () => !(await active()).includes(id), 30000)).toBe(true);
    expect(await waitFor(() => !h.tasks.held().includes(task))).toBe(true);

    const deletes = h.tasks.requests
      .slice(from)
      .filter((line) => line.startsWith(`DELETE /v1/tasks/${task}`));

    expect(deletes).toHaveLength(1);
    expect(h.tasks.requests.slice(from).at(-1)).toBe(`DELETE /v1/tasks/${task} sprite`);
    expect(existsSync(marker)).toBe(false);
  }, 90000);
});
