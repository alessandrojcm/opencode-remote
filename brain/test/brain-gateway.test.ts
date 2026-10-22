import path from "node:path";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const Authorized = Schema.Struct({ output: Schema.Struct({ allowed: Schema.Boolean }) });

const decode = <A>(schema: Schema.Codec<A>, body: Schema.Json) =>
  Schema.decodeUnknownSync(schema)(body);

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 60000);

afterAll(() => h?.stop());

function authorize(directory: string, sessionID?: string) {
  if (sessionID === undefined)
    return h.request("POST", "/api/rpc/brain.gateway/authorize", {
      directory: h.brainDirectory,
      body: { input: { directory } },
    });

  return h.request("POST", "/api/rpc/brain.gateway/authorize", {
    directory: h.brainDirectory,
    body: { input: { directory, sessionID } },
  });
}

const createSession = async (directory: string) => {
  const response = await h.request("POST", "/api/session", {
    directory,
    body: { location: { directory } },
  });

  return Schema.decodeUnknownSync(Schema.Struct({ data: Schema.Struct({ id: Schema.String }) }))(
    response.body,
  ).data.id;
};

describe("brain.gateway authority", () => {
  test("is available at the Brain RPC Location before any Project is booted", async () => {
    const response = await authorize(h.projects.a);

    expect(response.status).toBe(200);
    expect(decode(Authorized, response.body).output.allowed).toBe(true);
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
      // The Worker's shared canonical-directory predicate denies these too.
      "/",
      `${h.projects.a}/`,
      `${h.projects.a}\\child`,
    ]) {
      const response = await authorize(directory);

      expect(response.status, directory).toBe(200);
      expect(decode(Authorized, response.body).output.allowed, directory).toBe(false);
    }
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
    ]) {
      const response = await authorize(directory);

      expect(response.status, directory).toBe(200);
      expect(decode(Authorized, response.body).output.allowed, directory).toBe(false);
    }
  });

  test("scopes an optional Session to its exact authoritative Location directory", async () => {
    const sessionID = await createSession(h.projects.a);

    expect(decode(Authorized, (await authorize(h.projects.a, sessionID)).body).output.allowed).toBe(
      true,
    );
    expect(decode(Authorized, (await authorize(h.projects.b, sessionID)).body).output.allowed).toBe(
      false,
    );
    expect(
      decode(Authorized, (await authorize(h.projects.a, "ses_missing")).body).output.allowed,
    ).toBe(false);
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
    expect(decode(Authorized, (await authorize(worktree)).body).output.allowed).toBe(true);
    expect(
      decode(
        Authorized,
        (await authorize(path.join(h.root, "data", "opencode", "snapshot", projectID))).body,
      ).output.allowed,
    ).toBe(false);
  });
});
