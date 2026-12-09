import { Effect, Layer, Redacted, Result } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { ExecSocket, SpritesSdk, type ExecOptions, type ExecResponder } from "../src/index.ts";

/** The token every contract session presents; no failure may contain it. */
export const EXEC_TOKEN = "exec-secret";

/** Echoes stdin to stdout and argv to stderr; `exit N` exits N; `drop` closes without exit. */
export const contractSprite: ExecResponder = ({ command, stdin }) => {
  if (command[0] === "drop") return undefined;

  return {
    stdout: new TextDecoder().decode(stdin),
    stderr: command.join(" "),
    exitCode: command[0] === "exit" ? Number(command[1]) : 0,
  };
};

/** Runs `argv` on `sbx-one` through `SpritesSdk.layer` over `sockets`. */
export const execThrough = (
  sockets: Layer.Layer<ExecSocket>,
  argv: readonly [string, ...string[]],
  options?: ExecOptions,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const sdk = yield* SpritesSdk;

      return yield* sdk.exec("sbx-one", argv, options);
    }).pipe(
      Effect.result,
      Effect.provide(SpritesSdk.layer(Redacted.make(EXEC_TOKEN)).pipe(Layer.provide(sockets))),
    ),
  );

/**
 * The `ExecSocket` contract: `layer(respond)` is an implementation whose Sprite answers every
 * session with `respond`. Each implementation joins with one call, in whichever runtime it needs
 * (`layerFetch` runs in the Worker's workerd suite).
 */
export function execContract(
  name: string,
  layer: (respond: ExecResponder) => Layer.Layer<ExecSocket>,
) {
  const sockets = layer(contractSprite);

  describe(`ExecSocket contract: ${name}`, () => {
    it("sends stdin, then returns output and exit status", async () => {
      const result = await execThrough(sockets, ["cat", "-"], {
        input: Redacted.make("credential ✓"),
      });

      expect(Result.getOrThrow(result)).toEqual({
        stdout: "credential ✓",
        stderr: "cat -",
        exitCode: 0,
      });
    });

    it("returns a nonzero exit as a result", async () => {
      expect(Result.getOrThrow(await execThrough(sockets, ["exit", "7"]))).toMatchObject({
        exitCode: 7,
      });
    });

    it("keeps no output when asked to discard it", async () => {
      const result = await execThrough(sockets, ["cat"], {
        input: Redacted.make("kept nowhere"),
        discardOutput: true,
      });

      expect(Result.getOrThrow(result)).toEqual({ stdout: "", stderr: "", exitCode: 0 });
    });

    it("fails a session that closes before its exit status, without the token", async () => {
      const result = await execThrough(sockets, ["drop"]);

      expect(Result.getFailure(result)).toMatchObject({ value: { reason: "upstream" } });
      expect(JSON.stringify(result)).not.toContain(EXEC_TOKEN);
    });
  });
}
