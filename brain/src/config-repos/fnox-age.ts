import path from "node:path";
import { Context, Effect, FileSystem, Layer, Redacted, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";

/** Encryption is deliberately separate from committing or selecting recipients. */
export class FnoxAgeError extends Schema.TaggedError<FnoxAgeError>()("FnoxAgeError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export interface FnoxAgeInterface {
  readonly encrypt: (
    recipients: readonly string[],
    value: Redacted.Redacted<string>,
  ) => Effect.Effect<string, FnoxAgeError>;
  readonly decrypt: (
    config: string,
    name: string,
  ) => Effect.Effect<Redacted.Redacted<string>, FnoxAgeError>;
}

/** fnox's age provider produces an age file encoded in base64 for fnox.toml. */
export class FnoxAge extends Context.Service<FnoxAge, FnoxAgeInterface>()(
  "@remote-opencode/FnoxAge",
) {
  static readonly layerTest = (
    encrypt: FnoxAgeInterface["encrypt"],
    decrypt: FnoxAgeInterface["decrypt"] = () =>
      Effect.fail(new FnoxAgeError({ reason: "Unable to decrypt Secret" })),
  ) => Layer.succeed(FnoxAge, FnoxAge.of({ encrypt, decrypt }));
  static readonly layer = (command: string) =>
    Layer.effect(
      FnoxAge,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner;

        const fail = () =>
          new FnoxAgeError({ reason: "Unable to encrypt Secret with fnox age provider" });

        const encrypt = Effect.fn("FnoxAge.encrypt")(function* (
          recipients: readonly string[],
          value: Redacted.Redacted<string>,
        ) {
          if (
            recipients.length === 0 ||
            recipients.some(
              (recipient) =>
                !/^(age1[0-9a-z]+|ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\r\n"]*)?)$/.test(recipient),
            )
          )
            return yield* fail();

          return yield* Effect.scoped(
            Effect.gen(function* () {
              const directory = yield* fs.makeTempDirectoryScoped({ prefix: "brain-fnox-" });
              const config = path.join(directory, "fnox.toml");
              const provider = `[providers.age]\ntype = "age"\nrecipients = ${JSON.stringify(recipients)}\n`;
              yield* fs.writeFileString(config, provider, { mode: 0o600 });

              const process = yield* spawner.spawn(
                ChildProcess.make(
                  "/bin/sh",
                  [
                    "-c",
                    'cat | "$@"',
                    "fnox-stdin",
                    command,
                    "--no-daemon",
                    "--non-interactive",
                    "-c",
                    config,
                    "set",
                    "SECRET",
                    "--provider",
                    "age",
                    "--from-file",
                    "/dev/stdin",
                  ],
                  {
                    cwd: directory,
                    env: {
                      HOME: directory,
                      XDG_CONFIG_HOME: directory,
                      FNOX_CONFIG_DIR: directory,
                    },
                    extendEnv: true,
                    stdin: Stream.make(new TextEncoder().encode(Redacted.value(value))),
                  },
                ),
              );

              const [code] = yield* Effect.all(
                [
                  process.exitCode,
                  Stream.runDrain(process.stdout),
                  Stream.runDrain(process.stderr),
                ],
                { concurrency: 3 },
              );

              if (code !== 0) return yield* fail();
              const output = yield* fs.readFileString(config);

              // The config started with no secrets and is generated solely by fnox. Do not parse arbitrary TOML here.
              const match = output.match(
                /^SECRET\s*=\s*\{\s*provider\s*=\s*"age",\s*value\s*=\s*"([A-Za-z0-9+/=]+)"\s*\}\s*$/m,
              );

              const ciphertext = match?.[1];

              if (
                !ciphertext ||
                !Buffer.from(ciphertext, "base64")
                  .subarray(0, 22)
                  .equals(Buffer.from("age-encryption.org/v1\n"))
              )
                return yield* fail();

              return ciphertext;
            }),
          ).pipe(Effect.timeout("30 seconds"), Effect.mapError(fail));
        });

        const decrypt = Effect.fn("FnoxAge.decrypt")(function* (config: string, name: string) {
          if (!/^[A-Z_][A-Z0-9_]{0,127}$/.test(name)) return yield* fail();

          return yield* Effect.scoped(
            Effect.gen(function* () {
              const child = yield* spawner.spawn(
                ChildProcess.make(
                  command,
                  ["--no-daemon", "--non-interactive", "-c", config, "get", name],
                  { stdin: "ignore" },
                ),
              );

              const [code, output] = yield* Effect.all(
                [
                  child.exitCode,
                  Stream.mkString(Stream.decodeText(child.stdout)),
                  Stream.runDrain(child.stderr),
                ],
                { concurrency: 3 },
              );

              if (code !== 0 || !output.endsWith("\n")) return yield* fail();

              return Redacted.make(output.slice(0, -1));
            }),
          ).pipe(Effect.timeout("30 seconds"), Effect.mapError(fail));
        });

        return FnoxAge.of({ encrypt, decrypt });
      }),
    );
}
