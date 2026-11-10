import { randomUUID } from "node:crypto";
import path from "node:path";
import { LifecycleOperation, LifecycleResource, ScriptResult } from "@remote-opencode/contracts";
import { Context, Effect, FileSystem, Layer, Ref, Schema } from "effect";

/** The setup a Sandbox was built from: one validated Blueprint and setup snapshot. */
export const CapturedSetup = Schema.Struct({
  blueprint: Schema.String,
  blueprintVersion: Schema.String,
  setupVersion: Schema.String,
  revision: Schema.Number,
  /** The definition every stage used, even if the Config repo changed during the build. */
  install: Schema.String,
  inputs: Schema.Record(Schema.String, Schema.String),
  script: Schema.String,
});

export type CapturedSetup = typeof CapturedSetup.Type;

/** A Project: Brain-owned identity, desired setup and its one current Sandbox. */
export const ProjectRecord = Schema.Struct({
  id: Schema.String,
  /** Credential-free GitHub HTTPS URL. */
  repository: Schema.String,
  /** The main Working copy, on the Sandbox. */
  directory: Schema.String,
  createdAt: Schema.Number,
  /** Desired setup, never committed to Git; editing it executes nothing. */
  setup: Schema.Struct({
    revision: Schema.Number,
    blueprint: Schema.String,
    inputs: Schema.Record(Schema.String, Schema.String),
    script: Schema.String,
  }),
  secretsConnector: Schema.Boolean,
  sandbox: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      generation: Schema.Number,
      /** Reachable with its Working copy and routed: Sessions may use it. */
      available: Schema.Boolean,
    }),
  ),
  captured: Schema.NullOr(CapturedSetup),
  scripts: Schema.Struct({
    install: Schema.NullOr(ScriptResult),
    setup: Schema.NullOr(ScriptResult),
  }),
  operation: Schema.NullOr(LifecycleOperation),
  resources: Schema.Array(LifecycleResource),
});

export type ProjectRecord = typeof ProjectRecord.Type;

const StoreFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), projects: Schema.Array(ProjectRecord) }),
);

/** The Project records could not be read or written. */
export class ProjectStoreError extends Schema.TaggedError<ProjectStoreError>()(
  "ProjectStoreError",
  { file: Schema.String, cause: Schema.Defect() },
) {
  override get message() {
    return `Project records in ${this.file} could not be read or written`;
  }
}

export interface ProjectStoreInterface {
  readonly load: Effect.Effect<readonly ProjectRecord[], ProjectStoreError>;
  /** Replaces every record at once; a crash leaves the previous or the new file, never half. */
  readonly save: (projects: readonly ProjectRecord[]) => Effect.Effect<void, ProjectStoreError>;
}

/** Durable Project records on the Brain, so a restart keeps identities, setups and mappings. */
export class ProjectStore extends Context.Service<ProjectStore, ProjectStoreInterface>()(
  "@remote-opencode/ProjectStore",
) {
  /** A JSON file on the Brain's disk, replaced by rename. */
  static readonly layer = (file: string) =>
    Layer.effect(
      ProjectStore,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const failed = (cause: unknown) => new ProjectStoreError({ file, cause });

        return ProjectStore.of({
          load: Effect.gen(function* () {
            if (!(yield* fs.exists(file))) return [];

            const stored = yield* Schema.decodeUnknownEffect(StoreFile)(
              yield* fs.readFileString(file),
            );

            return stored.projects;
          }).pipe(Effect.mapError(failed)),
          save: (projects) =>
            Effect.gen(function* () {
              const temporary = `${file}.${randomUUID()}.tmp`;

              yield* fs.makeDirectory(path.dirname(file), { recursive: true });
              yield* fs.writeFileString(
                temporary,
                `${yield* Schema.encodeEffect(StoreFile)({ version: 1, projects })}\n`,
                { mode: 0o600 },
              );
              yield* fs.rename(temporary, file);
            }).pipe(Effect.mapError(failed)),
        });
      }),
    );

  /** Kept in memory only, for tests. */
  static readonly layerMemory = (initial: readonly ProjectRecord[] = []) =>
    Layer.effect(
      ProjectStore,
      Effect.gen(function* () {
        const stored = yield* Ref.make(initial);

        return ProjectStore.of({
          load: Ref.get(stored),
          save: (projects) => Ref.set(stored, projects),
        });
      }),
    );
}
