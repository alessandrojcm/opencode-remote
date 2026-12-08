import path from "node:path";
import { Context, Effect, FileSystem, Layer, Option, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import {
  BLUEPRINT_ID,
  blueprintVersion,
  parseBlueprint,
  type Blueprint,
  type BlueprintIssue,
} from "./blueprint.ts";

/** The Blueprint directory could not be read at all (individual files report issues instead). */
export class BlueprintsError extends Schema.TaggedError<BlueprintsError>()("BlueprintsError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** One `blueprints/<id>.kdl`: valid with its version, or its credential-safe issues. */
export type BlueprintEntry =
  | { readonly id: string; readonly blueprint: Blueprint; readonly version: string }
  | { readonly id: string; readonly issues: readonly BlueprintIssue[] };

export interface BlueprintsInterface {
  /** Every `.kdl` file in the Config repo's `blueprints/`, valid or not, by ID. */
  readonly list: Effect.Effect<readonly BlueprintEntry[], BlueprintsError>;
  /** One Blueprint by ID; a missing file is an entry with an issue, not a failure. */
  readonly get: (id: string) => Effect.Effect<BlueprintEntry, BlueprintsError>;
  /** Shell syntax issues of a script (`bash -n`), labelled `field`. Never runs it. */
  readonly checkScript: (
    field: string,
    script: string,
  ) => Effect.Effect<readonly BlueprintIssue[], BlueprintsError>;
}

/** Blueprint files are small manifests; anything larger is refused unread. */
const MAX_BLUEPRINT_BYTES = 256 * 1024;

/**
 * The Brain's Blueprints: `blueprints/` in its OpenCode Config repo, read on every call so an
 * edit or sync is seen at once. Validation is not execution: no script runs here.
 */
export class Blueprints extends Context.Service<Blueprints, BlueprintsInterface>()(
  "@remote-opencode/Blueprints",
) {
  static readonly layer = (directory: string) =>
    Layer.effect(
      Blueprints,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner;
        const failure = (reason: string) => new BlueprintsError({ reason });

        const checkScript = Effect.fn("Blueprints.checkScript")(function* (
          field: string,
          script: string,
        ) {
          const result = yield* Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make("bash", ["-n"], {
                  stdin: Stream.make(new TextEncoder().encode(script)),
                  stdout: "ignore",
                }),
              );

              const [code, stderr] = yield* Effect.all(
                [child.exitCode, Stream.mkString(Stream.decodeText(child.stderr))],
                { concurrency: 2 },
              );

              return { code: Number(code), stderr };
            }),
          ).pipe(
            Effect.timeout("10 seconds"),
            Effect.mapError(() => failure("Cannot check shell syntax")),
          );

          if (result.code === 0) return [];

          // Only the line number: bash quotes the offending source.
          const line = /line (\d+)/.exec(result.stderr)?.[1];

          return [
            {
              field,
              message: line ? `Invalid shell syntax at line ${line}` : "Invalid shell syntax",
            },
          ];
        });

        const read = Effect.fn("Blueprints.read")(function* (id: string) {
          const file = path.join(directory, `${id}.kdl`);
          const info = yield* fs.stat(file).pipe(Effect.option);

          if (Option.isNone(info) || info.value.type !== "File")
            return { id, issues: [{ field: "file", message: "Blueprint not found" }] };

          if (Number(info.value.size) > MAX_BLUEPRINT_BYTES)
            return { id, issues: [{ field: "file", message: "Blueprint file is too large" }] };

          const source = yield* fs
            .readFileString(file)
            .pipe(Effect.mapError(() => failure(`Cannot read Blueprint ${id}`)));

          const parsed = parseBlueprint(id, source);

          if (!parsed.ok) return { id, issues: parsed.issues };

          const syntax = yield* checkScript("install", parsed.value.install);

          if (syntax.length > 0) return { id, issues: syntax };

          return { id, blueprint: parsed.value, version: blueprintVersion(parsed.value) };
        });

        return Blueprints.of({
          list: Effect.gen(function* () {
            if (!(yield* fs.exists(directory).pipe(Effect.orElseSucceed(() => false)))) return [];

            const names = yield* fs
              .readDirectory(directory)
              .pipe(Effect.mapError(() => failure("Cannot inspect Blueprints")));

            const ids = names
              .filter((name) => name.endsWith(".kdl"))
              .map((name) => name.slice(0, -".kdl".length))
              .sort();

            return yield* Effect.forEach(
              ids,
              (id): Effect.Effect<BlueprintEntry, BlueprintsError> =>
                BLUEPRINT_ID.test(id)
                  ? read(id)
                  : Effect.succeed({
                      id,
                      issues: [
                        { field: "file", message: "Blueprint file names must be lowercase IDs" },
                      ],
                    }),
            );
          }),
          get: (id): Effect.Effect<BlueprintEntry, BlueprintsError> =>
            BLUEPRINT_ID.test(id)
              ? read(id)
              : Effect.succeed({ id, issues: [{ field: "file", message: "Blueprint not found" }] }),
          checkScript,
        });
      }),
    );
}
