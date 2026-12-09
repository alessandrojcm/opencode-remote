import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Effect workspaces' production sources; `sandbox/` stays portable and Promise-based. */
export const EFFECT_SOURCES = [
  "brain/src",
  "fs-agent/src",
  "sprites/src",
  "worker/src",
  "contracts/src",
];

/**
 * effect-boundary: generated Hey API client code (Promise-based `fetch` calls) that `Sprites`
 * wraps call by call with `Effect.tryPromise`. Regenerated, never edited; excluded from the scan.
 */
export const GENERATED_SOURCES = ["sprites/src/generated"];

const CONFIG = "tooling/ast-grep/sgconfig.yml";

/**
 * `ast-grep-ignore` comments, which ast-grep honours with no reason (a first-line one silences
 * the whole file, including any rule that would flag it). `// effect-boundary: <reason>` is the
 * only exemption the Effect rules accept.
 */
export function findSuppressions(root: string, directories: readonly string[]): string[] {
  return directories.flatMap((directory) =>
    readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .flatMap((file) => {
        const path = join(root, directory, file);

        return readFileSync(path, "utf8")
          .split("\n")
          .flatMap((line, index) =>
            line.includes("ast-grep-ignore") ? [`${relative(root, path)}:${index + 1}`] : [],
          );
      }),
  );
}

function run(root: string, args: readonly string[]) {
  return spawnSync("ast-grep", args, { cwd: root, stdio: "inherit" }).status ?? 1;
}

if (import.meta.main) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const suppressions = findSuppressions(root, EFFECT_SOURCES);

  for (const location of suppressions)
    console.error(
      `${location}: ast-grep-ignore is not allowed; mark a real boundary with // effect-boundary: <reason> (docs/agents/effect-architecture.md#boundaries)`,
    );

  const tests = run(root, ["test", "-c", CONFIG, "--skip-snapshot-tests"]);

  const scan = run(root, [
    "scan",
    "-c",
    CONFIG,
    ...GENERATED_SOURCES.map((directory) => `--globs=!${directory}/**`),
    ...EFFECT_SOURCES,
  ]);

  process.exitCode = suppressions.length > 0 || tests !== 0 || scan !== 0 ? 1 : 0;
}
