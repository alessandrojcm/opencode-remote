import { NodeFileSystem, NodeRuntime } from "@effect/platform-node";
import { Effect } from "effect";
import { brainConfig } from "./config.ts";
import { startBrain } from "./server.ts";

if (import.meta.main) {
  NodeRuntime.runMain(
    Effect.gen(function* () {
      const config = yield* brainConfig.pipe(Effect.provide(NodeFileSystem.layer));
      const { url } = yield* startBrain(config);

      yield* Effect.log(`Brain listening at ${url}`);

      return yield* Effect.never;
    }).pipe(Effect.scoped),
  );
}
