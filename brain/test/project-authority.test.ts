import path from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const Listed = Schema.Struct({
  output: Schema.Struct({
    names: Schema.Array(Schema.String),
    error: Schema.optional(Schema.String),
  }),
});

const UNAUTHORIZED = "Project is not authorized";

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 60000);

afterAll(() => h?.stop());

/** Project Secrets are the Project-scoped RPC that checks this authority before anything else. */
async function authorized(directory: string) {
  const response = await h.request("POST", "/api/rpc/brain.secrets/list", {
    directory: h.brainDirectory,
    body: { input: { directory } },
  });

  expect(response.status, directory).toBe(200);

  return Schema.decodeUnknownSync(Listed)(response.body).output.error !== UNAUTHORIZED;
}

describe("Project authority", () => {
  test("is available at the Brain RPC Location before any Project is booted", async () => {
    expect(await authorized(h.projects.a)).toBe(true);
  });

  test("allows only canonical absolute paths learned by the Sandbox router", async () => {
    for (const directory of [
      "/srv/brain",
      path.join(h.root, "unrouted"),
      "relative/project",
      `${h.projects.a}/../b`,
      `${h.projects.a}//child`,
      `${h.projects.a}/./child`,
      `${h.projects.a}/bad\npath`,
      "/",
      `${h.projects.a}/`,
      `${h.projects.a}\\child`,
    ])
      expect(await authorized(directory), directory).toBe(false);
  });

  test("denies Brain config, data and snapshot-store paths", async () => {
    const projectID = await h
      .request("GET", "/api/location", { directory: h.projects.a })
      .then(
        (response) =>
          Schema.decodeUnknownSync(
            Schema.Struct({ project: Schema.Struct({ id: Schema.String }) }),
          )(response.body).project.id,
      );

    for (const directory of [
      path.join(h.root, "config", "opencode"),
      path.join(h.root, "data", "opencode"),
      path.join(h.root, "data", "opencode", "snapshot", projectID),
      path.join(h.root, "data", "opencode", "snapshot", projectID, "nested"),
    ])
      expect(await authorized(directory), directory).toBe(false);
  });

  test("allows a learned default worktree but not its snapshot store", async () => {
    const projectID = await h
      .request("GET", "/api/location", { directory: h.projects.a })
      .then(
        (response) =>
          Schema.decodeUnknownSync(
            Schema.Struct({ project: Schema.Struct({ id: Schema.String }) }),
          )(response.body).project.id,
      );

    const worktree = path.join(
      h.root,
      "data",
      "opencode",
      "worktree",
      projectID.slice(0, 6),
      "feature",
    );

    const created = await h.request("POST", "/api/worktree", {
      directory: h.projects.a,
      body: { projectID, name: "feature" },
    });

    expect(created.status).toBe(200);
    expect(await authorized(worktree)).toBe(true);
    expect(await authorized(path.join(h.root, "data", "opencode", "snapshot", projectID))).toBe(
      false,
    );
  });
});
