import { expect, test } from "vite-plus/test";
import { pairingLink, pairingToken } from "../pair.ts";

test("Sprites 2 pairing presents the root token, never the Sprites 1 one or 'undefined'", () => {
  const sprites1 = { SPRITE_TOKEN: "sprites-1" };

  expect(pairingToken("sprites-internal", { ...sprites1, SPRITES2_TOKEN: "fnox-root" })).toBe(
    "fnox-root",
  );
  expect(
    pairingToken("sprites-internal", {
      ...sprites1,
      SPRITES2_ROOT_TOKEN: "ci-root",
      SPRITES2_TOKEN: "fnox-root",
    }),
  ).toBe("ci-root");
  // Unset or blank is missing, so `main` refuses before any request carries `Bearer undefined`.
  expect(pairingToken("sprites-internal", sprites1)).toBeUndefined();
  expect(pairingToken("sprites-internal", { SPRITES2_TOKEN: "  \n" })).toBeUndefined();
});

test("Sprites 1 pairing presents SPRITE_TOKEN, trimmed", () => {
  expect(pairingToken("sprite-proxy", { SPRITE_TOKEN: " sprites-1\n", SPRITES2_TOKEN: "x" })).toBe(
    "sprites-1",
  );
  expect(pairingToken("sprite-proxy", {})).toBeUndefined();
});

test("the pairing link is on the relay origin", () => {
  expect(pairingLink("https://relay.example", "a b")).toBe(
    "https://relay.example/auth/connect/a%20b",
  );
});
