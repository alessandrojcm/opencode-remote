import { Effect } from "effect";
import { expect, test } from "vite-plus/test";
import { SignInIdentity } from "../src/lib/session/identity.js";

test("Sign-in identity survives reloads without persisting any Project or Session data", async () => {
  localStorage.clear();
  const read = Effect.flatMap(SignInIdentity, (identity) => identity.id);
  const first = await Effect.runPromise(read.pipe(Effect.provide(SignInIdentity.layer)));
  const second = await Effect.runPromise(read.pipe(Effect.provide(SignInIdentity.layer)));

  expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(second).toBe(first);
  expect(Object.keys(localStorage)).toEqual(["remote-opencode.sign-in-id"]);
  expect(await Effect.runPromise(read.pipe(Effect.provide(SignInIdentity.layerTest(first))))).toBe(
    first,
  );
  localStorage.clear();
});
