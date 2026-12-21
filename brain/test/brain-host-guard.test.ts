import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { pluginDirectory, plugins, resetToolSource, rpc } from "./brain-host-fixture.ts";
import { startHarness, type Harness } from "./harness.ts";

/** Control RPC at the Brain's RPC Location and the guard against config removes. */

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
