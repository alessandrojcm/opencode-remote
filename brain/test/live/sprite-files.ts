import type { SpritesSdkInterface } from "@remote-opencode/sprites";
import { Effect, Redacted } from "effect";
import { shq } from "../../src/routing/transport.ts";

/**
 * Writes `bytes` to `file` on Sprite `name` as the Sprite's user: base64 over exec stdin, since
 * the Sprites client sends no binary bodies and exec arguments travel in a URL.
 */
export async function writeBytes(
  sdk: SpritesSdkInterface,
  name: string,
  file: string,
  bytes: Buffer,
) {
  const result = await Effect.runPromise(
    sdk.exec(name, ["bash", "-c", `umask 077 && base64 -d > ${shq(file)}`], {
      input: Redacted.make(bytes.toString("base64")),
      timeout: "10 minutes",
    }),
  );

  if (result.exitCode !== 0) throw new Error(`${name}: writing ${file} exited ${result.exitCode}`);
}
