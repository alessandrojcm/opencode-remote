import { Pty } from "@opencode/core/pty";
import { Schema } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { startHarness, type Harness } from "./harness.ts";

const PtyData = Schema.Struct({ data: Pty.Info });
const PtyListData = Schema.Struct({ data: Schema.Array(Pty.Info) });

const decode = <A>(schema: Schema.Codec<A>, body: Schema.Json) =>
  Schema.decodeUnknownSync(schema)(body);

let h: Harness;

beforeAll(async () => {
  h = await startHarness();
}, 60000);

afterAll(() => h?.stop());

describe("routed transient PTY public info", () => {
  test("create, get and list report the logical Project cwd", async () => {
    const created = await h.request("POST", "/api/pty", {
      directory: h.projects.a,
      body: { command: "sleep", args: ["30"], cwd: h.projects.a },
    });

    expect(created.status).toBe(200);
    const info = decode(PtyData, created.body).data;

    try {
      expect(info.cwd).toBe(h.projects.a);

      const got = await h.request("GET", `/api/pty/${info.id}`, { directory: h.projects.a });
      expect(got.status).toBe(200);
      expect(decode(PtyData, got.body).data.cwd).toBe(h.projects.a);

      const listed = await h.request("GET", "/api/pty", { directory: h.projects.a });
      expect(listed.status).toBe(200);
      expect(decode(PtyListData, listed.body).data).toContainEqual(
        expect.objectContaining({ id: info.id, cwd: h.projects.a }),
      );

      expect(h.fake.calls().some((call) => call.host === "sbx-a")).toBe(true);
    } finally {
      await h.request("DELETE", `/api/pty/${info.id}`, { directory: h.projects.a });
    }
  });

  test("leaves an unrouted Brain PTY's cwd untouched", async () => {
    const created = await h.request("POST", "/api/pty", {
      directory: h.brainDirectory,
      body: { command: "sleep", args: ["30"], cwd: h.brainDirectory },
    });

    expect(created.status).toBe(200);
    const info = decode(PtyData, created.body).data;

    try {
      expect(info.cwd).toBe(h.brainDirectory);
    } finally {
      await h.request("DELETE", `/api/pty/${info.id}`, { directory: h.brainDirectory });
    }
  });
});
