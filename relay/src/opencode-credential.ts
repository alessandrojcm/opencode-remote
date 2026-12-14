import { Clock, Effect, Option, Redacted, Result } from "effect";
import { Base64, Base64Url } from "effect/encoding";

/** OpenCode's own query parameter for the Basic credential (`ServerAuth` in `@opencode/server`). */
export const AUTH_TOKEN_QUERY = "auth_token";

const OPENCODE_USERNAME = "opencode";

const encoder = new TextEncoder();

const hmac = Effect.fn("OpenCodeCredential.hmac")(function* (
  key: Uint8Array<ArrayBuffer>,
  data: string,
) {
  const imported = yield* Effect.promise(() =>
    crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]),
  );

  const signature = yield* Effect.promise(() =>
    crypto.subtle.sign("HMAC", imported, encoder.encode(data)),
  );

  return new Uint8Array(signature);
});

/** Constant-time for equal lengths; a length mismatch is not secret. */
const equal = (a: string, b: string) => {
  const left = encoder.encode(a);
  const right = encoder.encode(b);

  if (left.length !== right.length) return false;
  let difference = 0;

  for (let index = 0; index < left.length; index++) difference |= left[index]! ^ right[index]!;

  return difference === 0;
};

/**
 * Mirrors `ServerAuth.verifySession` in `@opencode/server` 2.4.3: a pairing session token is
 * `<expiry seconds>.<base64url HMAC(HMAC(password, "opencode-session-v1"), expiry)>`.
 * Re-check it when bumping the OpenCode pin.
 */
export const verifySession = Effect.fn("OpenCodeCredential.verifySession")(function* (
  token: string,
  password: Redacted.Redacted<string>,
) {
  const parts = token.split(".");

  if (parts.length !== 2) return false;
  const [expiry = "", signature = ""] = parts;
  const expires = Number(expiry);
  const now = yield* Clock.currentTimeMillis;

  if (!Number.isSafeInteger(expires) || expires * 1000 <= now) return false;
  const key = yield* hmac(encoder.encode(Redacted.value(password)), "opencode-session-v1");

  return equal(Base64Url.encode(yield* hmac(key, expiry)), signature);
});

/**
 * The OpenCode secret a request carries, when it is the Brain password or a valid session token.
 * Like OpenCode, `auth_token` (base64 `opencode:<secret>`) wins over a Basic `Authorization`.
 */
export const openCodeSecret = Effect.fn("OpenCodeCredential.secret")(function* (
  request: Request,
  password: Redacted.Redacted<string>,
) {
  const encoded =
    new URL(request.url).searchParams.get(AUTH_TOKEN_QUERY) ??
    /^Basic\s+(.+)$/i.exec(request.headers.get("Authorization") ?? "")?.[1];

  if (!encoded) return Option.none<Redacted.Redacted<string>>();
  const decoded = Base64.decodeString(encoded);

  if (Result.isFailure(decoded)) return Option.none<Redacted.Redacted<string>>();
  const separator = decoded.success.indexOf(":");

  if (separator === -1 || decoded.success.slice(0, separator) !== OPENCODE_USERNAME)
    return Option.none<Redacted.Redacted<string>>();
  const secret = decoded.success.slice(separator + 1);

  const valid =
    (secret !== "" && equal(secret, Redacted.value(password))) ||
    (yield* verifySession(secret, password));

  return valid ? Option.some(Redacted.make(secret)) : Option.none<Redacted.Redacted<string>>();
});
