import { expect, test } from "vite-plus/test";
import { modelKey } from "../src/lib/session/models.js";
import { Model } from "@opencode/client/effect";
import { Schema } from "effect";

test("OpenCode's resolved default variant selects the model's base option", () => {
  const ref = Schema.decodeUnknownSync(Model.Ref);
  expect(modelKey(ref({ providerID: "fake", id: "slow", variant: "default" }))).toBe("fake/slow");
  expect(modelKey(ref({ providerID: "fake", id: "slow", variant: "high" }))).toBe("fake/slow#high");
});
