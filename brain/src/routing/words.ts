import { Redacted } from "effect";
import type { Word } from "effect/process/CommandLine";

/**
 * A command word or env value as the Sandbox process must receive it. Effect's own spawner
 * passes `Redacted` values to the child unchanged, so a remote shell line carries the value.
 */
export function plainWord(word: Word): string;
export function plainWord(word: Word | undefined): string | undefined;
export function plainWord(word: Word | undefined) {
  return word !== undefined && Redacted.isRedacted(word) ? Redacted.value(word) : word;
}

/** `env` with every `Redacted` value unwrapped (see `plainWord`). */
export function plainEnv(
  env: Readonly<Record<string, Word | undefined>> | undefined,
): Record<string, string | undefined> | undefined {
  if (!env) return undefined;

  return Object.fromEntries(Object.entries(env).map(([key, value]) => [key, plainWord(value)]));
}
