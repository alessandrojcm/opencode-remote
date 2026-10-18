import { expect, test } from "vite-plus/test";
import { handleRequest } from "../src/handler";

test("serves a schema-checked health response", async () => {
  const response = await handleRequest(new Request("http://localhost/healthz"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ service: "brain", status: "ok" });
});

test("does not expose unimplemented product routes", async () => {
  expect((await handleRequest(new Request("http://localhost/projects"))).status).toBe(404);
});
