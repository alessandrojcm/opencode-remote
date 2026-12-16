// effect-boundary: operator admin entrypoint and Alchemy provider helpers (root Sprites token), outside the product runtime.
import { NodeSocket } from "@effect/platform-node";
import { BaseImage, type BaseImagePin, SandboxNetwork } from "@remote-opencode/contracts";
import {
  ExecSocket,
  SPRITES_API_URL,
  SPRITES_API_VERSION,
  SpritesSdk,
  type SpritesError,
  type TokenInfo,
  type TokenMint,
} from "@remote-opencode/sprites";
import { type Duration, Effect, Layer, Option, Redacted, Result, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { rootToken } from "./sprites-root-token.ts";

/**
 * Sprites 2 administration with the root token. The Alchemy stack (`infra/brain.ts`) creates the
 * Brain Sprite and mints its tokens with these helpers. `setup` makes, idempotently, what the
 * Brain's restricted token cannot: the org `sshd` grant from the Brain's label to the Sandbox
 * label, the Brain's label, and the labelled Sandbox template every Sandbox is forked from (the
 * Brain builds and checkpoints its contents), created from the pinned base image (`BaseImage`).
 * The stack runs it for each new Brain; run it by hand after destroying the template. No token
 * value is printed.
 */

/** What the Brain's child may do, within its name prefix (ticket 64's decision). */
export const BRAIN_ACTIONS = [
  "read",
  "create",
  "fork",
  "checkpoint",
  "exec",
  "fs",
  "services",
  "start",
  "stop",
  "update",
  "destroy",
] as const;

const SpriteName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*$/));
const Prefix = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]*-$/));
const Count = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0));

const Settings = Schema.Struct({
  brain: SpriteName,
  sandboxPrefix: Prefix,
  template: SpriteName,
  grant: SpriteName,
  brainLabel: SpriteName,
  sandboxLabel: SpriteName,
  brainMaxSprites: Count,
  ttlDays: Count,
  healthPath: Schema.String.check(Schema.isPattern(/^\/[^\s]*$/)),
});

export type Settings = typeof Settings.Type;

export class AdminError extends Schema.TaggedError<AdminError>()("AdminError", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** The settings from the environment; every Sprite name is validated, none is inferred. */
export const settings = (environment: NodeJS.ProcessEnv) =>
  Schema.decodeUnknownEffect(Settings)({
    brain: environment.SPRITES_BRAIN || "",
    sandboxPrefix: environment.SPRITES_SANDBOX_PREFIX || "sbx-",
    template: environment.SPRITES_TEMPLATE || SandboxNetwork.template,
    grant: environment.SPRITES_GRANT || SandboxNetwork.grant,
    brainLabel: environment.SPRITES_BRAIN_LABEL || SandboxNetwork.brainLabel,
    sandboxLabel: environment.SPRITES_SANDBOX_LABEL || SandboxNetwork.sandboxLabel,
    brainMaxSprites: environment.SPRITES_BRAIN_MAX_SPRITES || "1000",
    ttlDays: environment.SPRITES_TOKEN_TTL_DAYS || "90",
    healthPath: environment.SPRITES_BRAIN_HEALTH_PATH || "/healthz",
  }).pipe(
    Effect.mapError(
      () => new AdminError({ reason: "Invalid settings: set SPRITES_BRAIN (and check overrides)" }),
    ),
    Effect.flatMap((value) =>
      value.template.startsWith(value.sandboxPrefix)
        ? Effect.succeed(value)
        : Effect.fail(
            new AdminError({ reason: "The template must be inside the Brain token's prefix" }),
          ),
    ),
  );

/** The Brain's child: every Sandbox action, only on `sbx-` names, with a creation cap. */
export function brainMint(value: Settings): TokenMint {
  return {
    ttl: `${value.ttlDays} days`,
    description: `remote-opencode Brain ${value.brain}`,
    namePrefix: value.sandboxPrefix,
    maxSprites: value.brainMaxSprites,
    sprites: new Map([["*", BRAIN_ACTIONS]]),
  };
}

/** The relay's child: `proxy` on the Brain Sprite and nothing else. */
export function relayMint(value: Settings): TokenMint {
  return {
    ttl: `${value.ttlDays} days`,
    description: `remote-opencode relay to ${value.brain}`,
    sprites: new Map([[value.brain, ["proxy"]]]),
  };
}

const failed = (reason: string) => (error: SpritesError) =>
  new AdminError({ reason: error.code ? `${reason} (${error.code})` : reason });

/** The pinned base image (`BaseImage.ref`); none until the first build is pinned. */
export const pinnedImage = (pin: Pick<BaseImagePin, "ref"> = BaseImage) =>
  pin.ref === null ? {} : { image: pin.ref };

/** How a Sprite's image reads in a report. */
const imageName = (image: string | undefined) => image ?? "the Sprites base image";

/** Makes the one-time Sprites 2 setup; changes nothing that is already right. */
export const setup = Effect.fn("SpritesTokens.setup")(function* (
  value: Settings,
  pin: Pick<BaseImagePin, "ref"> = BaseImage,
) {
  const sdk = yield* SpritesSdk;
  const done: string[] = [];

  const grants = yield* sdk
    .listGrants({ scope: "org" })
    .pipe(Effect.mapError(failed("The org grants could not be listed")));

  const existing = grants.find((grant) => grant.id === value.grant);

  if (!existing) {
    yield* sdk
      .createGrant({
        scope: "org",
        id: value.grant,
        service: SandboxNetwork.service,
        sourceLabels: [value.brainLabel],
        targetLabels: [value.sandboxLabel],
        description: "remote-opencode: the Brain reaches Sandbox sshd",
      })
      .pipe(Effect.mapError(failed("The org grant could not be created")));
    done.push(`created grant ${value.grant}`);
  } else if (
    existing.service !== SandboxNetwork.service ||
    existing.sourceLabels.join() !== value.brainLabel ||
    existing.targetLabels.join() !== value.sandboxLabel
  ) {
    return yield* new AdminError({
      reason: `Grant ${value.grant} exists with other labels or service; inspect it, it is not replaced`,
    });
  }

  const label = (name: string, wanted: string) =>
    Effect.gen(function* () {
      const info = yield* sdk.get(name);

      if (info.labels.includes(wanted)) return;

      yield* sdk.setLabels(name, [...info.labels, wanted]);
      done.push(`labelled ${name} ${wanted}`);
    }).pipe(Effect.mapError(failed(`${name} could not be labelled ${wanted}`)));

  yield* label(value.brain, value.brainLabel);

  const template = yield* sdk.get(value.template).pipe(Effect.option);

  if (Option.isNone(template)) {
    const image = pinnedImage(pin);

    yield* sdk
      .create(value.template, [value.sandboxLabel], image)
      .pipe(Effect.mapError(failed(`The template ${value.template} could not be created`)));
    done.push(`created template ${value.template} from ${imageName(image.image)}`);
  } else {
    yield* label(value.template, value.sandboxLabel);

    // An image is fixed at creation, so setup never replaces a template: the old one keeps
    // working (base setup installs what its image lacks). Moving it is a manual step.
    if (pin.ref !== null && template.value.image !== pin.ref)
      done.push(
        `template ${value.template} runs ${imageName(template.value.image)}, not the pinned ${pin.ref}; see infra/README.md#base-image to recreate it`,
      );
  }

  return done;
});

/** Exec over Node's global WebSocket, which takes the token as a handshake header. */
export const nodeExec = ExecSocket.layerWebSocket.pipe(
  Layer.provide(NodeSocket.layerWebSocketConstructor),
);

/** `tokens/self` as `token`: what its holder sees, and whether it is still accepted. */
export type Inspect = (token: Redacted.Redacted<string>) => Effect.Effect<TokenInfo, SpritesError>;

export const inspectWithPlatform: Inspect = (token) =>
  Effect.flatMap(SpritesSdk, (sdk) => sdk.tokenSelf()).pipe(
    Effect.provide(SpritesSdk.layer(token).pipe(Layer.provide(nodeExec))),
  );

/** Whether the platform still accepts a token, as `tokens/self` answers for it. */
export type TokenStatus = (
  token: Redacted.Redacted<string>,
) => Effect.Effect<"accepted" | "refused", AdminError>;

/**
 * `tokens/self` by HTTP status: 2xx accepted, 401/403 refused (revoked, expired, or its parent root
 * token replaced). Anything else, a transport error or a 5xx, fails instead, so a blip is never read
 * as a refusal. The `SpritesSdk` error keeps no status, which is why this reads the response itself.
 */
export const tokenStatusWithPlatform: TokenStatus = (token) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;

    const response = yield* HttpClientRequest.get(`${SPRITES_API_URL}/v1/tokens/self`).pipe(
      HttpClientRequest.bearerToken(Redacted.value(token)),
      HttpClientRequest.setHeader("Sprites-Api-Version", SPRITES_API_VERSION),
      http.execute,
      Effect.timeout("30 seconds"),
      Effect.mapError(() => new AdminError({ reason: "tokens/self did not answer" })),
    );

    if (response.status >= 200 && response.status < 300) return "accepted" as const;

    if (response.status === 401 || response.status === 403) return "refused" as const;

    return yield* new AdminError({ reason: `tokens/self answered ${response.status}` });
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** Checks `token` opens the Brain's private URL (`healthPath` answers 200 through it). */
export const verifyRelay = (value: Settings) => (token: Redacted.Redacted<string>) =>
  Effect.gen(function* () {
    const sdk = yield* SpritesSdk;
    const http = yield* HttpClient.HttpClient;

    const info = yield* sdk
      .get(value.brain)
      .pipe(Effect.mapError(failed("The Brain Sprite could not be read")));

    if (!info.url) return yield* new AdminError({ reason: "The Brain Sprite has no URL" });

    const response = yield* HttpClientRequest.get(new URL(value.healthPath, info.url).href).pipe(
      HttpClientRequest.bearerToken(Redacted.value(token)),
      http.execute,
      Effect.timeout("60 seconds"),
      Effect.mapError(() => new AdminError({ reason: "The Brain's URL did not answer" })),
    );

    if (response.status !== 200)
      return yield* new AdminError({
        reason: `The Brain's URL answered ${response.status} with the new relay token`,
      });
  }).pipe(Effect.provide(FetchHttpClient.layer));

/** The Brain answers 200 at its health path through its private URL; a cold wake gets retries. */
export const brainHealth = (
  check: Effect.Effect<void, AdminError, SpritesSdk>,
  attempts = 12,
  interval: Duration.Input = "10 seconds",
) =>
  check.pipe(
    Effect.retry({ schedule: Schedule.spaced(interval), times: attempts - 1 }),
    Effect.as({ health: "ok" as const }),
  );

if (import.meta.main) {
  const [command] = process.argv.slice(2);

  const outcome = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* () {
        if (command !== "setup")
          return yield* new AdminError({ reason: "Usage: node tooling/sprites-tokens.ts setup" });

        const token = rootToken(process.env);

        if (!token)
          return yield* new AdminError({
            reason: "SPRITES2_ROOT_TOKEN (CI) or SPRITES2_TOKEN (fnox) is required",
          });

        const value = yield* settings(process.env);

        return {
          setup: yield* setup(value).pipe(
            Effect.provide(SpritesSdk.layer(Redacted.make(token)).pipe(Layer.provide(nodeExec))),
          ),
        };
      }),
    ),
  );

  if (Result.isSuccess(outcome)) console.log(JSON.stringify(outcome.success, null, 2));
  else {
    console.error(outcome.failure.reason);
    process.exitCode = 1;
  }
}
