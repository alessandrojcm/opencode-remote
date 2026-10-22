import { expect, test } from "vite-plus/test";
import { isCanonicalDirectory, privateSpriteOrigin } from "../src/index.ts";

test("only the canonical spelling of an absolute Project directory is accepted", () => {
  for (const directory of ["/projects/one", "/home/sprite/repo", "/projects/one two"])
    expect(isCanonicalDirectory(directory), directory).toBe(true);

  for (const directory of [
    "",
    "/",
    "projects/one",
    "/projects/one/",
    "/projects//one",
    "/projects/./one",
    "/projects/one/..",
    "/projects\\one",
    "/projects/one\n",
    "/projects/\u0085one",
  ])
    expect(isCanonicalDirectory(directory), JSON.stringify(directory)).toBe(false);
});

test("a private Sprite origin carries no credentials, path, query or fragment", () => {
  expect(privateSpriteOrigin("https://brain-123.sprites.app")?.origin).toBe(
    "https://brain-123.sprites.app",
  );

  for (const origin of [
    "http://brain-123.sprites.app",
    "https://sprites.app",
    "https://brain.sprites.app.evil.test",
    "https://user:pass@brain-123.sprites.app",
    "https://brain-123.sprites.app/api",
    "https://brain-123.sprites.app/?auth_token=x",
    "https://brain-123.sprites.app/#fragment",
    "not a url",
  ])
    expect(privateSpriteOrigin(origin), origin).toBeUndefined();
});
