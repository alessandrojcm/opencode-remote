import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { read, startHarness, type Harness } from "./harness.ts";

/**
 * Routed integration: the emitted Brain with real OpenCode routes and two "Sandboxes" reached
 * through a fake ssh that records every call. The fake runs on this machine, so these tests
 * prove where each operation was sent and that results are coherent; physical isolation and
 * the no-copy canary are checked against real Sprites (see brain/README.md).
 */
let h: Harness;

const decode = <A>(schema: Schema.Codec<A>, body: Schema.Json) =>
  Schema.decodeUnknownSync(schema)(body);

const Data = <A>(data: Schema.Codec<A>) => Schema.Struct({ data });

function plugin(directory: string, name: string, source: string) {
  const file = path.join(directory, ".opencode", "plugins", name);

  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, source);
}

beforeAll(async () => {
  h = await startHarness(({ a }) => {
    mkdirSync(path.join(a, ".opencode", "lib"), { recursive: true });
    writeFileSync(path.join(a, ".opencode", "lib", "word.ts"), 'export const word = "quince";\n');

    plugin(
      a,
      "probe.ts",
      [
        'import { sandbox } from "@remote-opencode/sandbox";',
        'import { word } from "../lib/word.ts";',
        "export default {",
        '  id: "probe",',
        "  setup: async (ctx) => {",
        "    const box = sandbox(ctx.location.directory);",
        '    if ((await box.list(".")).some((entry) => entry.name === "probe.out")) return;',
        '    const ran = await box.run("echo $FAKE_SANDBOX");',
        '    await box.write("probe.out", JSON.stringify({ remote: box.remote, host: box.host, ran: ran.stdout.trim(), word, readme: await box.readText("README.md") }));',
        "  },",
        "};",
        "",
      ].join("\n"),
    );

    plugin(
      a,
      "direct.ts",
      'import { readFileSync } from "node:fs";\nexport default { id: "direct", setup: async () => void readFileSync };\n',
    );
  });
}, 60000);

afterAll(() => h?.stop());

async function shell(directory: string, command: string) {
  const created = await h.request("POST", "/api/shell", { directory, body: { command } });
  const id = decode(Data(Schema.Struct({ id: Schema.String })), created.body).data.id;

  for (let attempt = 0; attempt < 100; attempt++) {
    const info = await h.request("GET", `/api/shell/${id}`, { directory });

    if (decode(Data(Schema.Struct({ status: Schema.String })), info.body).data.status !== "running")
      break;

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const output = await h.request("GET", `/api/shell/${id}/output`, { directory });

  return decode(Data(Schema.Struct({ output: Schema.String })), output.body).data.output;
}

function project(directory: string) {
  return h
    .request("GET", "/api/location", { directory })
    .then(
      (response) =>
        decode(Schema.Struct({ project: Schema.Struct({ id: Schema.String }) }), response.body)
          .project.id,
    );
}

describe("embedded Brain", () => {
  test("serves health openly and everything else behind the password", async () => {
    expect((await h.request("GET", "/healthz", { auth: false })).status).toBe(200);
    expect((await h.request("GET", "/api/info", { auth: false })).status).toBe(401);
    expect((await h.request("GET", "/api/info")).status).toBe(200);
  });

  test("resolves each Project's identity on its own Sandbox", async () => {
    const [a, b] = await Promise.all([project(h.projects.a), project(h.projects.b)]);

    expect(a).not.toBe(b);

    const session = await h.request("POST", "/api/session", {
      directory: h.projects.a,
      body: { location: { directory: h.projects.a } },
    });

    expect(session.status).toBe(200);
    expect(
      decode(Data(Schema.Struct({ projectID: Schema.String })), session.body).data.projectID,
    ).toBe(a);
  });

  test("runs shell on the Project's Sandbox and sees its edits immediately", async () => {
    expect(
      await shell(
        h.projects.a,
        "echo $FAKE_SANDBOX; sed -i.bak 's/hello/HELLO/' README.md && rm README.md.bak",
      ),
    ).toBe("sbx-a\n");

    expect(
      (await h.request("GET", "/api/fs/read/README.md", { directory: h.projects.a })).text,
    ).toBe("HELLO a\n");

    const diff = await h.request("GET", "/api/vcs/diff?mode=working", { directory: h.projects.a });

    expect(decode(Data(Schema.Array(Schema.Unknown)), diff.body).data).toContainEqual(
      expect.objectContaining({ file: "README.md", status: "modified" }),
    );

    expect(await shell(h.projects.b, "echo $FAKE_SANDBOX; cat README.md")).toBe("sbx-b\nhello b\n");
    expect(
      (await h.request("GET", "/api/vcs/status", { directory: h.projects.b })).body,
    ).toMatchObject({ data: [] });
  });

  test("loads Project plugins from the mirror and gives them the routed Sandbox module", async () => {
    let probe = "";

    for (let attempt = 0; attempt < 100 && !probe; attempt++) {
      await h.request("GET", "/api/plugin", { directory: h.projects.a });

      const file = path.join(h.projects.a, "probe.out");

      if (existsSync(file)) probe = read(file);
      else await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(JSON.parse(probe)).toEqual({
      remote: true,
      host: "sbx-a",
      ran: "sbx-a",
      word: "quince",
      readme: expect.stringMatching(/a\n$/),
    });

    expect(h.output()).toMatch(/Plugin .*direct\.ts uses direct file or process APIs/);
    expect(h.output()).not.toMatch(/Plugin .*probe\.ts uses direct/);
  });

  test("creates default-directory worktrees on the Project's Sandbox", async () => {
    const projectID = await project(h.projects.a);
    const before = h.fake.calls().length;

    const created = await h.request("POST", "/api/worktree", {
      directory: h.projects.a,
      body: { projectID, name: "feature" },
    });

    expect(created.status).toBe(200);

    const directory = decode(Schema.Struct({ directory: Schema.String }), created.body).directory;

    expect(directory).toContain(path.join("worktree", projectID.slice(0, 6)));
    expect(await shell(directory, "echo $FAKE_SANDBOX; git rev-parse --show-toplevel")).toBe(
      `sbx-a\n${directory}\n`,
    );
    expect(
      h.fake
        .calls()
        .slice(before)
        .every((call) => call.host === "sbx-a"),
    ).toBe(true);

    expect(
      JSON.parse(
        read(path.join(h.root, "state", "opencode", "remote-opencode", "project-routes.json")),
      ),
    ).toMatchObject({ [projectID]: "sbx-a" });
  });

  test("never sends one Project's paths to the other Project's Sandbox", () => {
    const calls = h.fake.calls();

    expect(calls.some((call) => call.host === "sbx-a")).toBe(true);
    expect(calls.some((call) => call.host === "sbx-b")).toBe(true);

    for (const call of calls) {
      if (call.host === "sbx-a") expect(call.line).not.toContain(h.projects.b);

      if (call.host === "sbx-b") expect(call.line).not.toContain(h.projects.a);
    }
  });

  // Last: it restarts the Brain under every test above.
  test("keeps Sessions in its data directory across a restart, as `opencode serve` does", async () => {
    const created = await h.request("POST", "/api/session", {
      directory: h.projects.b,
      body: { location: { directory: h.projects.b } },
    });

    const id = decode(Data(Schema.Struct({ id: Schema.String })), created.body).data.id;

    await h.restart();

    const session = await h.request("GET", `/api/session/${id}`, { directory: h.projects.b });

    expect(session.status).toBe(200);
    expect(existsSync(path.join(h.root, "data", "opencode", "opencode.db"))).toBe(true);
    expect(await shell(h.projects.b, "echo $FAKE_SANDBOX")).toBe("sbx-b\n");
  });
});
