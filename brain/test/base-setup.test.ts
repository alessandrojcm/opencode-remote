import { execFile, execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, Layer, Ref, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { SandboxFsAgent } from "../src/files/sandbox-fs-agent.ts";
import {
  BASE_SETUP,
  CONNECTOR_PROVIDER_PATH,
  FNOX_VERSION,
  SandboxBaseSetup,
} from "../src/lifecycle/base-setup.ts";
import { BrainSpawner } from "../src/routing/spawner.ts";
import { SandboxTransports } from "../src/routing/transport.ts";
import { TestBrainProcess } from "./files.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "base-setup-")));
const home = path.join(root, "home");
const project = path.join(root, "project");
const fnox = execFileSync("sh", ["-c", "command -v fnox"], { encoding: "utf8" }).trim();

/** What the fake Connector gateway was asked, without any credential it never received. */
const requests: { readonly url: string; readonly headers: IncomingHttpHeaders }[] = [];

const gateway = createServer((request, response) => {
  requests.push({ url: request.url ?? "", headers: request.headers });

  if (request.url?.includes("name=MISSING")) return response.writeHead(404).end("{}");

  if (request.url?.includes("name=BROKEN")) return response.writeHead(500).end("upstream detail");

  response
    .writeHead(200, { "content-type": "application/json" })
    .end(
      JSON.stringify({ name: "DATABASE_URL", value: { raw: "raw", computed: "postgres://dev" } }),
    );
});

let gatewayUrl = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));

  const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Number }))(
    gateway.address(),
  );

  gatewayUrl = `http://127.0.0.1:${port}/v1/gateway/doppler/conn`;
});

afterAll(() => {
  gateway.close();
  rmSync(root, { recursive: true, force: true });
});

/** A "Sandbox" on this machine whose HOME is the test's own, so setup never touches the real one. */
const IsolatedTransports = Layer.effect(
  SandboxTransports,
  Effect.gen(function* () {
    const spawner = yield* BrainSpawner;

    return SandboxTransports.of((sandbox) => ({
      sandbox,
      run: (line, options) =>
        spawner.spawn(
          ChildProcess.make("sh", ["-c", line], {
            ...options,
            env: { HOME: home },
            extendEnv: true,
            detached: true,
          }),
        ),
      terminal: () => ({ command: "false", args: [] }),
      pull: () => Effect.void,
    }));
  }),
).pipe(Layer.provide(Layer.mergeAll(BrainSpawner.layer, TestBrainProcess)));

const agentInstalls: string[] = [];

const RecordingFsAgent = Layer.succeed(
  SandboxFsAgent,
  SandboxFsAgent.of({
    install: (sandbox) => Effect.sync(() => void agentInstalls.push(sandbox)),
    launch: () => Effect.die("not launched by base setup"),
  }),
);

const apply = () =>
  Effect.runPromise(
    Effect.flatMap(SandboxBaseSetup, (setup) => setup.apply("sbx-test")).pipe(
      Effect.provide(
        SandboxBaseSetup.layer.pipe(
          Layer.provide(Layer.merge(IsolatedTransports, RecordingFsAgent)),
        ),
      ),
    ),
  );

/**
 * An interactive or noninteractive login bash, as the routed terminal starts one. Asynchronous,
 * so this process's fake gateway can answer fnox meanwhile.
 */
function bash(args: readonly string[], input = "") {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      "/bin/bash",
      [...args],
      {
        cwd: project,
        encoding: "utf8",
        env: { HOME: home, PATH: "/usr/bin:/bin", TERM: "dumb" },
        timeout: 20000,
      },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );

    child.stdin?.end(input);
  });
}

describe("SandboxBaseSetup.layer", () => {
  beforeAll(async () => {
    mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
    // The pinned fnox is already installed, so setup skips the download (the live suite covers it).
    symlinkSync(fnox, path.join(home, ".local", "bin", "fnox"));
    writeFileSync(path.join(home, ".profile"), "export FROM_PROFILE=kept\n");
    mkdirSync(project);
    writeFileSync(
      path.join(project, "fnox.toml"),
      `[providers.doppler]
type = "lua"
plugin = "${CONNECTOR_PROVIDER_PATH}"
options = { gateway = "${gatewayUrl}", project = "app", config = "dev" }

[secrets]
DATABASE_URL = { provider = "doppler", value = "DATABASE_URL" }
`,
    );
    await apply();
  });

  test("pins the repository's fnox", async () => {
    expect((await bash(["-c", '"$HOME/.local/bin/fnox" --version'])).trim()).toBe(
      `fnox ${FNOX_VERSION}`,
    );
  });

  test("installs the fs agent first, through its own installer", () => {
    expect(agentInstalls).toContain("sbx-test");
  });

  test("a new .bash_profile keeps loading what bash read before", async () => {
    expect(await bash(["-l", "-c", 'printf %s "$FROM_PROFILE"'])).toBe("kept");
  });

  test("an interactive login shell loads the Project environment at its prompt", async () => {
    const output = await bash(
      ["-l", "-i"],
      `cd ${project}\nprintf 'value=%s\\n' "$DATABASE_URL"\nexit\n`,
    );

    expect(output).toContain("value=postgres://dev");
  });

  test("noninteractive commands are not activated", async () => {
    expect(await bash(["-l", "-c", 'printf "value=%s" "${DATABASE_URL:-}"'])).toBe("value=");
  });

  test("the Connector provider sends no credential and an explicit lookup works", async () => {
    requests.length = 0;

    expect((await bash(["-c", '"$HOME/.local/bin/fnox" get DATABASE_URL'])).trim()).toBe(
      "postgres://dev",
    );
    expect(requests).toHaveLength(1);
    const url = new URL(requests[0]?.url ?? "", "http://gateway");

    expect(url.pathname).toBe("/v1/gateway/doppler/conn/v3/configs/config/secret");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      project: "app",
      config: "dev",
      name: "DATABASE_URL",
    });
    expect(requests[0]?.headers.authorization).toBeUndefined();
  });

  test("a failing provider leaves the shell usable for Secret-free repair", async () => {
    writeFileSync(
      path.join(project, "fnox.toml"),
      readFileSync(path.join(project, "fnox.toml"), "utf8").replace(
        'value = "DATABASE_URL"',
        'value = "BROKEN"',
      ),
    );

    const output = await bash(["-l", "-i"], `cd ${project}\necho repaired\nexit\n`);

    expect(output).toContain("repaired");
    expect(output).not.toContain("upstream detail");
  });

  test("is idempotent and keeps exactly one managed region", async () => {
    await apply();

    const profile = readFileSync(path.join(home, ".bash_profile"), "utf8");

    expect(profile.match(/>>> remote-opencode fnox >>>/g)).toHaveLength(1);
    expect(profile.startsWith('if [ -f "$HOME/.bash_login" ]')).toBe(true);
  });

  test("the script itself is valid shell", () => {
    expect(() => execFileSync("bash", ["-n"], { input: BASE_SETUP })).not.toThrow();
  });
});

describe("SandboxBaseSetup.layerTest", () => {
  test("records set-up Sandboxes and refuses those it is told to", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const applied = yield* Ref.make<readonly string[]>([]);

        return yield* Effect.gen(function* () {
          const setup = yield* SandboxBaseSetup;

          yield* setup.apply("sbx-ok");
          const refused = yield* setup.apply("sbx-bad").pipe(Effect.flip);

          return { applied: yield* Ref.get(applied), refused: refused.reason };
        }).pipe(
          Effect.provide(
            SandboxBaseSetup.layerTest({
              applied,
              fail: (sandbox) => (sandbox === "sbx-bad" ? "no fnox" : undefined),
            }),
          ),
        );
      }),
    );

    expect(result).toEqual({ applied: ["sbx-ok"], refused: "no fnox" });
  });
});
