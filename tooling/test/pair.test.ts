import { expect, test } from "vite-plus/test";
import { pairingLink } from "../pair.ts";

test("the pairing link is on the relay origin", () => {
  expect(pairingLink("https://relay.example", "a b")).toBe(
    "https://relay.example/auth/connect/a%20b",
  );
});
