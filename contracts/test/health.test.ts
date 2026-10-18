import { Schema } from "effect";
import { expect, test } from "vite-plus/test";
import { Health } from "../src/index";

test("decodes the health response and rejects unknown services", () => {
  expect(Schema.decodeUnknownSync(Health)({ service: "brain", status: "ok" })).toEqual({
    service: "brain",
    status: "ok",
  });
  expect(() => Schema.decodeUnknownSync(Health)({ service: "other", status: "ok" })).toThrow();
});
