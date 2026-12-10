import { expect, test } from "vite-plus/test";
import { rootToken } from "../sprites-root-token.ts";

test("the root token is CI's, else fnox's, never another token", () => {
  expect(rootToken({ SPRITES2_TOKEN: "fnox-root", SPRITE_TOKEN: "other" })).toBe("fnox-root");
  expect(rootToken({ SPRITES2_ROOT_TOKEN: "ci-root", SPRITES2_TOKEN: "fnox-root" })).toBe(
    "ci-root",
  );
  expect(rootToken({ SPRITE_TOKEN: "other" })).toBeUndefined();
});

test("a blank root token is missing, so nothing presents 'Bearer undefined'", () => {
  expect(rootToken({ SPRITES2_TOKEN: "  \n" })).toBeUndefined();
  expect(rootToken({ SPRITES2_ROOT_TOKEN: " ", SPRITES2_TOKEN: " fnox-root\n" })).toBe("fnox-root");
});
