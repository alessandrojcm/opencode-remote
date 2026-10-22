/** No backslashes, C0/C1 control characters or DEL: none may select or smuggle a path. */
export const safePathCharacters = (value: string) =>
  value.split("").every((character) => {
    const code = character.charCodeAt(0);

    return character !== "\\" && code > 31 && (code < 127 || code > 159);
  });

/**
 * The only accepted spelling of a Project directory: absolute, not `/`, no empty, `.` or `..`
 * segment (so no `//` or trailing slash) and only safe characters. Hostile input is rejected,
 * never normalized into a valid route. The Worker and the Brain both apply this predicate; the
 * Brain then checks its own routes, data directories and Sessions.
 */
export const isCanonicalDirectory = (directory: string) =>
  directory.startsWith("/") &&
  directory !== "/" &&
  safePathCharacters(directory) &&
  directory
    .split("/")
    .slice(1)
    .every((part) => part !== "" && part !== "." && part !== "..");

/**
 * A private Sprite URL such as the Brain's: `https://<name>.sprites.app` and nothing else, so no
 * credentials, path, query or fragment can ride along with the Sprite token.
 */
export const privateSpriteOrigin = (value: string): URL | undefined => {
  const origin = URL.parse(value);

  return origin &&
    origin.protocol === "https:" &&
    origin.hostname.endsWith(".sprites.app") &&
    !origin.username &&
    !origin.password &&
    !origin.search &&
    !origin.hash &&
    origin.pathname === "/"
    ? origin
    : undefined;
};
