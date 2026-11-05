import path from "node:path";
import { randomUUID } from "node:crypto";
// effect-boundary: Node's synchronous watch registration and callbacks establish the observation window before capture
import { existsSync, watch } from "node:fs";
import { ConfigCheckpoint, type ConfigRevisions } from "@remote-opencode/contracts";
import { Context, Effect, FileSystem, Layer, Schema } from "effect";
import { ConfigRepoLock, ConfigRepos, type ConfigRepoPaths } from "../config-repos/config-repos.ts";

type Revisions = typeof ConfigRevisions.Type;

type Checkpoint = typeof ConfigCheckpoint.Type;

/**
 * The one published recovery target, read by `brain/bin/brain-recover.mjs`: the verified
 * revisions together with this Service's own Config roots, so one rename publishes both and a
 * failed confirmation leaves the previous target whole. The RPC still reports the v1 shape.
 */
const RecoveryTarget = Schema.Struct({
  version: Schema.Literal(2),
  verified: Schema.Literal(true),
  bootId: ConfigCheckpoint.fields.bootId,
  revisions: ConfigCheckpoint.fields.revisions,
  roots: Schema.Struct({ skills: Schema.String, opencode: Schema.String }),
});

type Candidate = {
  readonly bootId: string;
  readonly revisions: Revisions;
  readonly valid: boolean;
  readonly verified: false;
};

export class RecoveryError extends Schema.TaggedError<RecoveryError>()("RecoveryError", {
  reason: Schema.String,
}) {}

export interface ConfigRecoveryInterface {
  readonly status: Effect.Effect<{
    readonly candidate: Candidate;
    readonly checkpoint: Checkpoint | null;
  }>;
  readonly confirm: (input: {
    readonly bootId: string;
    readonly revisions: Revisions;
    readonly acknowledged: true;
  }) => Effect.Effect<void, RecoveryError>;
  readonly invalidate: Effect.Effect<void>;
  readonly pluginSetup: Effect.Effect<void>;
}

export class ConfigRecovery extends Context.Service<ConfigRecovery, ConfigRecoveryInterface>()(
  "@remote-opencode/ConfigRecovery",
) {
  static readonly layer = (paths: ConfigRepoPaths, startupValid = true) =>
    makeLayer(paths, startupValid);
  static readonly layerTest = (paths: ConfigRepoPaths, startupValid = true) =>
    makeLayer(paths, startupValid);
}

// effect-boundary: fs.watch requires synchronous callbacks and a closeable Node watcher
const observe = (paths: ConfigRepoPaths, changed: () => void) => {
  const watchers: ReturnType<typeof watch>[] = [];

  try {
    for (const dir of [paths.skills, paths.opencode]) {
      const parent = path.dirname(dir);
      const name = path.basename(dir);

      const parentWatcher = watch(parent, (_event, file) => {
        if (!file || file.toString() === name) changed();
      });

      parentWatcher.on("error", changed);
      watchers.push(parentWatcher);

      if (existsSync(dir)) {
        // Git status refreshes .git/index itself. Git metadata is rechecked at confirmation;
        // watch the customization files, not transient Git bookkeeping.
        const watcher = watch(dir, { recursive: true }, (_event, file) => {
          if (
            !file ||
            (file.toString() !== ".git" && !file.toString().startsWith(`.git${path.sep}`))
          )
            changed();
        });

        watcher.on("error", changed);
        watchers.push(watcher);
      }
    }

    return () => {
      for (const watcher of watchers) watcher.close();
    };
  } catch (error) {
    for (const watcher of watchers) watcher.close();
    throw error;
  }
};

const makeLayer = (paths: ConfigRepoPaths, startupValid: boolean) =>
  Layer.effect(
    ConfigRecovery,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repos = yield* ConfigRepos;
      const lock = yield* ConfigRepoLock;
      const bootId = randomUUID();
      let valid = startupValid;
      let setups = 0;

      const invalidate = Effect.sync(() => {
        valid = false;
      });

      const fail = (reason: string) => new RecoveryError({ reason });

      const close = yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            observe(paths, () => {
              valid = false;
            }),
          catch: () => fail("Cannot observe Config repos"),
        }).pipe(
          Effect.catch(() =>
            Effect.sync(() => {
              valid = false;

              return () => {};
            }),
          ),
        ),
        (stop) => Effect.sync(stop),
      );

      void close;

      const revisions = Effect.gen(function* () {
        const statuses = yield* Effect.forEach(["skills", "opencode"] as const, (kind) =>
          repos.status(kind),
        );

        if (statuses.some((s) => s.dirty || s.conflict || (s.attached && !s.revision)))
          return yield* fail("Config repos are not clean");

        for (const status of statuses) {
          if (!status.attached && (yield* fs.exists(paths[status.kind]))) {
            const entries = yield* fs.readDirectory(paths[status.kind]);

            if (entries.length > 0) return yield* fail("Unmanaged Config directory is not empty");
          }
        }

        return { skills: statuses[0]!.revision ?? null, opencode: statuses[1]!.revision ?? null };
      }).pipe(Effect.mapError(() => fail("Cannot capture clean Config repos")));

      const captured = yield* revisions.pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            valid = false;

            return { skills: null, opencode: null };
          }),
        ),
      );

      // A legacy v1 file has no roots; it is neither read nor migrated (confirm again).
      const checkpointPath = path.join(paths.state, "verified-checkpoint-v2.json");

      const readCheckpoint = fs.readFileString(checkpointPath).pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.fromJsonString(RecoveryTarget), {
            onExcessProperty: "error",
          }),
        ),
        Effect.map(({ bootId, revisions }): Checkpoint | null => ({
          version: 1,
          verified: true,
          bootId,
          revisions,
        })),
        Effect.catch(() => Effect.succeed(null)),
      );

      const same = (a: Revisions, b: Revisions) =>
        a.skills === b.skills && a.opencode === b.opencode;

      return ConfigRecovery.of({
        invalidate,
        pluginSetup: Effect.sync(() => {
          if (setups++ > 0) valid = false;
        }),
        status: Effect.gen(function* () {
          const checkpoint = yield* readCheckpoint;

          return {
            candidate: { bootId, revisions: captured, valid, verified: false as const },
            checkpoint,
          };
        }),
        confirm: (input) =>
          lock.withLock(
            Effect.gen(function* () {
              if (
                !valid ||
                input.acknowledged !== true ||
                input.bootId !== bootId ||
                !same(input.revisions, captured)
              )
                return yield* fail("Candidate is invalid or does not match this boot");
              const current = yield* revisions.pipe(Effect.tapError(() => invalidate));

              if (!valid || !same(current, captured)) {
                yield* invalidate;

                return yield* fail("Config repos changed since boot");
              }

              const temp = path.join(paths.state, `.checkpoint-${randomUUID()}.tmp`);
              yield* fs
                .makeDirectory(paths.state, { recursive: true })
                .pipe(Effect.mapError(() => fail("Cannot write checkpoint")));
              // Recovery restores these product-owned roots (this Service's own configuration),
              // never paths chosen by an RPC caller.
              const roots = { skills: paths.skills, opencode: paths.opencode };
              yield* fs
                .writeFileString(
                  temp,
                  JSON.stringify({
                    version: 2,
                    verified: true,
                    bootId,
                    revisions: captured,
                    roots,
                  }) + "\n",
                  { mode: 0o600 },
                )
                .pipe(Effect.mapError(() => fail("Cannot write checkpoint")));

              if (!valid) {
                yield* fs.remove(temp).pipe(Effect.ignore);

                return yield* fail("Config repos changed since boot");
              }

              yield* fs
                .rename(temp, checkpointPath)
                .pipe(Effect.mapError(() => fail("Cannot publish checkpoint")));
            }),
          ),
      });
    }),
  );
