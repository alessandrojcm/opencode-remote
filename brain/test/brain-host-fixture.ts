import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Option, Schema } from "effect";
import { BRAIN_HOST_VERSION } from "../src/brain-plugins/host.ts";
import { startFakeModel } from "./fake-model.ts";
import { startHarness, type Harness } from "./harness.ts";

/**
 * Shared setup for the emitted Brain with its Brain plugins (`brain-host-*.test.ts`): control RPC
 * at the Brain's RPC Location, the guard against config removes, version-checked hot reload, turn
 * holds on a (fake) Sprite keep-awake lease across reloads and crashes, and the crash sweep of
 * Sandbox commands. Turns run against a fake OpenAI-compatible model, so no provider is needed.
 * Each test file starts its own Brain, so the files run in parallel.
 */

const dist = path.resolve(import.meta.dirname, "../dist");

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * A plugin directory inside the emitted package, so plugin files resolve the Brain's own
 * `effect`, `@opencode/plugin` and `@remote-opencode/contracts` as the shipped ones do.
 */
export function pluginDirectory() {
  const directory = mkdtempSync(path.join(dist, ".test-plugins-"));

  copyFileSync(path.join(dist, "brain-plugins", "task.mjs"), path.join(directory, "task.mjs"));
  copyFileSync(
    path.join(dist, "brain-plugins", "secrets.mjs"),
    path.join(directory, "secrets.mjs"),
  );

  return directory;
}

export const probeSource = (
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

export const resetToolSource = `import { Effect } from "effect";
export const serverVersion = ${JSON.stringify(BRAIN_HOST_VERSION)};
export default { id: "brain.reset-tool", effect: () => Effect.void };
`;

export const rpc = (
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

export const Holds = Schema.Struct({
  output: Schema.Array(Schema.Struct({ task: Schema.String })),
});

const ProbeVersion = Schema.Struct({ output: Schema.String });

export const decode = <A>(schema: Schema.Codec<A>, body: Schema.Json) =>
  Schema.decodeUnknownSync(schema)(body);

export const plugins = async (h: Harness, directory: string) => {
  // A cold Location's first list can be empty while activation runs.
  for (let attempt = 0; attempt < 50; attempt++) {
    const listed = decode(PluginList, (await h.request("GET", "/api/plugin", { directory })).body);

    if (listed.data.length > 0)
      return new Map(listed.data.map((plugin) => [plugin.id ?? "", plugin.state]));

    await sleep(100);
  }

  return new Map<string, PluginState>();
};

export const pidOf = (file: string) => Number(readFileSync(file, "utf8").split(" ")[0]);

/** The command line of a live process, or "" when there is none. */
export const command = (pid: number) => {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
};

export const waitFor = async (check: () => boolean | Promise<boolean>, ms = 15000) => {
  const deadline = Date.now() + ms;

  while (Date.now() < deadline) {
    if (await check()) return true;

    await sleep(100);
  }

  return false;
};

/** A Brain whose turns run against the fake model, with the `brain.probe` plugin at `v1`. */
export async function startTurnBrain() {
  const directory = pluginDirectory();

  writeFileSync(path.join(directory, "probe.mjs"), probeSource("v1"));

  const model = await startFakeModel();

  const h = await startHarness(
    ({ root }) => {
      mkdirSync(path.join(root, "config", "opencode"), { recursive: true });
      writeFileSync(
        path.join(root, "config", "opencode", "opencode.json"),
        JSON.stringify(model.config()),
      );
    },
    { env: { BRAIN_PLUGIN_DIRECTORY: directory } },
  );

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

  /** The keep-awake writes since `from`: the last must be the one release, with none before it. */
  const releases = (from: number) => {
    const writes = h.sprite.requests.slice(from);

    return {
      deletes: writes.filter((line) => line.startsWith("DELETE /v1/self/keep-awake")).length,
      last: writes.at(-1),
    };
  };

  const stop = async () => {
    await h.stop();
    await model.close();
    rmSync(directory, { recursive: true, force: true });
  };

  return { h, model, directory, newSession, prompt, active, probe, reload, releases, stop };
}

export type TurnBrain = Awaited<ReturnType<typeof startTurnBrain>>;
