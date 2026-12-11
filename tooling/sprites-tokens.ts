// effect-boundary: operator and CI admin entrypoint (root Sprites token), outside the product runtime.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { NodeSocket } from "@effect/platform-node";
import { BaseImage, type BaseImagePin, SandboxNetwork } from "@remote-opencode/contracts";
import {
  ExecSocket,
  SpritesSdk,
  type SpritesError,
  type TokenInfo,
  type TokenMint,
} from "@remote-opencode/sprites";
import { type Duration, Effect, Layer, Option, Redacted, Result, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { rootToken } from "./sprites-root-token.ts";

/**
 * Sprites 2 credential administration with the root token (ticket 64):
 *
 * - `setup` makes, idempotently, what the Brain's restricted token cannot: the org `sshd` grant
 *   from the Brain's label to the Sandbox label, the Brain's label, and the labelled Sandbox
 *   template every Sandbox is forked from (the Brain builds and checkpoints its contents),
 *   created from the pinned base image (`BaseImage`).
 * - `create <name> <label>` creates one labelled Sprite from the pinned base image: the deployment
 *   bootstrap's hosts.
 * - `rotate brain` mints the Brain's child token (`sbx-` only), checks it with `tokens/self`,
 *   writes it atomically to the Brain's token file (the Brain reads it before every call), checks
 *   the file, then revokes the old token and confirms it is refused.
 * - `rotate relay` mints the relay's proxy-only child, checks it opens the Brain's URL, installs
 *   it in the operator's keychain (`--keychain`, the value `infra:deploy` sends) and, with
 *   `--worker`, the Worker secret too, then revokes the old one when its value is known (fnox's
 *   `BRAIN_RELAY_TOKEN`). It runs locally only: `--worker` needs `--keychain`, so the keychain is
 *   the single source of truth and a later deploy never sends an older token.
 * - `status` reports each installed token's expiry and creation count, never its value.
 *
 * A minted token that fails before it is installed is revoked again. No token value is printed.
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
const AbsolutePath = Schema.String.check(Schema.isPattern(/^\/[^\0\n]+$/));
const Count = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0));

const Settings = Schema.Struct({
  brain: SpriteName,
  tokenFile: AbsolutePath,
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
  /**
   * The new token may already be in use where it was installed, so `rotate` must not revoke it:
   * a later slot failed after an earlier one accepted it, or a check failed after the write.
   */
  installed: Schema.optional(Schema.Boolean),
}) {
  override get message() {
    return this.reason;
  }
}

/** The settings from the environment; every Sprite name is validated, none is inferred. */
export const settings = (environment: NodeJS.ProcessEnv) =>
  Schema.decodeUnknownEffect(Settings)({
    brain: environment.SPRITES_BRAIN || "",
    tokenFile:
      environment.SPRITES_BRAIN_TOKEN_FILE ||
      "/home/sprite/.config/remote-opencode-dogfood/sandbox-token",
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

const HostName = Schema.String.check(Schema.isPattern(/^(brain|sbx)-[a-z0-9-]+$/));

/**
 * Creates `name`, labelled `label`, from the pinned base image; fails, creating nothing more,
 * when it exists. Only the root token may choose labels, so the deployment bootstrap creates its
 * hosts here.
 */
export const createHost = Effect.fn("SpritesTokens.createHost")(function* (
  name: string,
  label: string,
  pin: Pick<BaseImagePin, "ref"> = BaseImage,
) {
  const sdk = yield* SpritesSdk;

  const [host, wanted] = yield* Effect.all([
    Schema.decodeUnknownEffect(HostName)(name),
    Schema.decodeUnknownEffect(SpriteName)(label),
  ]).pipe(
    Effect.mapError(
      () => new AdminError({ reason: "create needs a brain- or sbx- name and a label" }),
    ),
  );

  const image = pinnedImage(pin);

  const info = yield* sdk
    .create(host, [wanted], image)
    .pipe(Effect.mapError(failed(`${host} could not be created`)));

  return { created: info.name, image: imageName(info.image) };
});

/** Where one child token lives, so rotation can read the old one and install the new one. */
export interface TokenSlot {
  readonly name: string;
  /** The installed token, when it can be read. */
  readonly current: Effect.Effect<Option.Option<Redacted.Redacted<string>>, AdminError>;
  /** Installs `token` and confirms it is in place. */
  readonly install: (token: Redacted.Redacted<string>) => Effect.Effect<void, AdminError>;
}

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

/** A rotation's outcome; ids and dates only. */
export interface Rotated {
  readonly slot: string;
  readonly id: string | null;
  readonly expiresAt: string | null;
  readonly maxSprites: number | null;
  readonly previous: "none" | "unknown" | "revoked";
}

/** How long the previous token stays valid after the new one is installed. */
export const ROTATION_GRACE = "30 seconds";

/**
 * Mints a child, checks it with `tokens/self` (and `verify`), installs it, waits `grace` so
 * calls already made with the previous token finish, then revokes the previous one and confirms
 * `tokens/self` now refuses it. Holders that read the slot per use switch at install, so
 * nothing is ever without a valid token. A new token that is not installed is revoked again.
 */
export const rotate = Effect.fn("SpritesTokens.rotate")(function* (
  mint: TokenMint,
  slot: TokenSlot,
  inspect: Inspect,
  verify: (token: Redacted.Redacted<string>) => Effect.Effect<void, AdminError, SpritesSdk> = () =>
    Effect.void,
  grace: Duration.Input = ROTATION_GRACE,
) {
  const sdk = yield* SpritesSdk;
  const previous = yield* slot.current;

  const minted = yield* sdk
    .mintToken(mint)
    .pipe(Effect.mapError(failed(`The ${slot.name} token could not be minted`)));

  const self = yield* Effect.gen(function* () {
    const info = yield* inspect(minted.token).pipe(
      Effect.mapError(failed(`The new ${slot.name} token is refused`)),
    );

    if (mint.maxSprites !== undefined && info.maxSprites !== mint.maxSprites)
      return yield* new AdminError({
        reason: `The new ${slot.name} token does not carry its creation limit`,
      });

    yield* verify(minted.token);
    yield* slot.install(minted.token);

    return info;
  }).pipe(
    Effect.tapError((error) =>
      error.installed ? Effect.void : sdk.revokeToken(minted.token).pipe(Effect.ignore),
    ),
    // A partial or unknown install may leave either token in use, so neither was revoked: name
    // both by id so the one the holder does not use can be revoked by hand.
    Effect.catchIf(
      (error) => error.installed === true,
      (error) =>
        Option.match(previous, {
          onNone: () => Effect.succeed("none"),
          onSome: (old) =>
            inspect(old).pipe(
              Effect.map((info) => info.id),
              Effect.orElseSucceed(() => "unknown"),
            ),
        }).pipe(
          Effect.flatMap((id) =>
            Effect.fail(
              new AdminError({
                reason: `${error.reason}. New ${slot.name} token id ${minted.id ?? "unknown"}, previous id ${id}: once you know which one the holder uses, revoke the other with DELETE /v1/tokens/{id}`,
                installed: true,
              }),
            ),
          ),
        ),
    ),
  );

  if (Option.isNone(previous))
    return {
      slot: slot.name,
      id: minted.id,
      expiresAt: self.expiresAt,
      maxSprites: self.maxSprites,
      previous: "none",
    } satisfies Rotated;

  if (Redacted.value(previous.value) === Redacted.value(minted.token))
    return yield* new AdminError({ reason: "The minted token equals the installed one" });

  yield* Effect.sleep(grace);

  yield* sdk
    .revokeToken(previous.value)
    .pipe(Effect.mapError(failed(`The previous ${slot.name} token could not be revoked`)));

  const after = yield* Effect.result(inspect(previous.value));

  if (Result.isSuccess(after))
    return yield* new AdminError({
      reason: `The previous ${slot.name} token is still accepted after revocation`,
    });

  return {
    slot: slot.name,
    id: minted.id,
    expiresAt: self.expiresAt,
    maxSprites: self.maxSprites,
    previous: "revoked",
  } satisfies Rotated;
});

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/**
 * The Brain's token file, through root exec on the Brain Sprite. The token goes in as stdin
 * (stdin frames on the exec WebSocket), never argv; the file is replaced atomically with mode 0600.
 */
export const brainTokenSlot = (value: Settings) =>
  Effect.gen(function* () {
    const sdk = yield* SpritesSdk;

    const current = sdk.exec(value.brain, ["cat", value.tokenFile]).pipe(
      Effect.mapError(failed("The Brain's token file could not be read")),
      Effect.map((result) => {
        const text = String(result.stdout).trim();

        return result.exitCode === 0 && text !== ""
          ? Option.some(Redacted.make(text))
          : Option.none();
      }),
    );

    /** The token file's sha256 (newlines stripped) and mode, as `sha256sum` and `stat` print. */
    const readBack = Effect.suspend(() =>
      sdk.exec(value.brain, [
        "sh",
        "-c",
        'tr -d "\\n" < "$1" | sha256sum && stat -c %a "$1"',
        "check-token",
        value.tokenFile,
      ]),
    ).pipe(
      Effect.map((check) => {
        const [digest = "", mode = ""] = String(check.stdout)
          .trim()
          .split(/\s+-?\s*/);

        return { digest, mode };
      }),
    );

    const install = (token: Redacted.Redacted<string>) =>
      Effect.gen(function* () {
        // A lost response (None) leaves the write's outcome unknown: the mv may have committed.
        const written = yield* sdk
          .exec(
            value.brain,
            [
              "sh",
              "-c",
              'umask 077 && mkdir -p "$(dirname "$1")" && cat > "$1.pending" && mv "$1.pending" "$1"',
              "install-token",
              value.tokenFile,
            ],
            { input: token },
          )
          .pipe(Effect.option);

        if (Option.isSome(written) && written.value.exitCode !== 0)
          return yield* new AdminError({
            reason: `The Brain's token file could not be written (exit ${written.value.exitCode})`,
          });

        const unknown = Option.isNone(written);

        const check = yield* readBack.pipe(
          Effect.mapError(
            () =>
              new AdminError({
                reason: unknown
                  ? "The Brain's token file write did not answer and the file could not be read back, so which token it holds is unknown; neither token was revoked"
                  : "The Brain's token file could not be checked; the new token was not revoked, since the file may hold it",
                installed: true,
              }),
          ),
        );

        const holdsNew = check.digest === sha256(Redacted.value(token));

        // Read back after a lost response: the file provably does not hold the new token.
        if (unknown && !holdsNew)
          return yield* new AdminError({
            reason:
              "The Brain's token file write did not answer and the file does not hold the new token",
          });

        if (!holdsNew || check.mode !== "600")
          return yield* new AdminError({
            reason:
              "The Brain's token file does not hold the new token as expected; the new token was not revoked, since the file may hold it",
            installed: true,
          });
      });

    return { name: "brain", current, install } satisfies TokenSlot;
  });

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

/** The relay Worker's `BRAIN_RELAY_TOKEN` secret, through the Cloudflare API. */
export const workerSecretSlot = (environment: NodeJS.ProcessEnv): TokenSlot => {
  const account = environment.CLOUDFLARE_ACCOUNT_ID ?? "";
  const script = environment.RELAY_WORKER_NAME ?? "";

  const credential = environment.CLOUDFLARE_API_TOKEN ?? "";

  return {
    name: "relay (Worker secret)",
    current: Effect.succeed(Option.none()),
    install: (token) =>
      Effect.gen(function* () {
        if (!account || !script || !credential)
          return yield* new AdminError({
            reason:
              "--worker needs CLOUDFLARE_ACCOUNT_ID, RELAY_WORKER_NAME and CLOUDFLARE_API_TOKEN",
          });

        const http = yield* HttpClient.HttpClient;

        const response = yield* HttpClientRequest.put(
          `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/workers/scripts/${encodeURIComponent(script)}/secrets`,
        ).pipe(
          HttpClientRequest.bearerToken(credential),
          HttpClientRequest.bodyJsonUnsafe({
            name: "BRAIN_RELAY_TOKEN",
            text: Redacted.value(token),
            type: "secret_text",
          }),
          http.execute,
          Effect.mapError(() => new AdminError({ reason: "The Cloudflare API did not answer" })),
        );

        if (response.status !== 200)
          return yield* new AdminError({
            reason: `The Worker secret could not be set (HTTP ${response.status})`,
          });
      }).pipe(Effect.provide(FetchHttpClient.layer)),
  };
};

/** The operator's keychain item behind fnox's `BRAIN_RELAY_TOKEN`, which `infra:deploy` sends. */
export const keychainSlot: TokenSlot = {
  name: "relay (keychain)",
  current: Effect.succeed(Option.none()),
  install: (token) =>
    Effect.try({
      try: () =>
        spawnSync("fnox", ["--no-daemon", "set", "BRAIN_RELAY_TOKEN"], {
          input: Redacted.value(token),
          stdio: ["pipe", "ignore", "ignore"],
        }).status,
      catch: () => new AdminError({ reason: "fnox could not be run" }),
    }).pipe(
      Effect.flatMap((status) =>
        status === 0
          ? Effect.void
          : Effect.fail(new AdminError({ reason: "fnox set BRAIN_RELAY_TOKEN failed" })),
      ),
    ),
};

/**
 * Installs into every slot in order; `previous` is the value `rotate` revokes afterwards. Once a
 * slot has accepted the token, a later slot's failure is marked `installed`, so `rotate` leaves
 * the token valid rather than break the slot that holds it.
 */
export const relaySlot = (
  slots: readonly TokenSlot[],
  previous: Option.Option<Redacted.Redacted<string>>,
): TokenSlot => ({
  name: "relay",
  current: Effect.succeed(previous),
  install: (token) =>
    Effect.forEach(
      slots,
      (slot, index) =>
        slot.install(token).pipe(
          Effect.mapError((error) =>
            index === 0
              ? error
              : new AdminError({
                  reason: `${error.reason}; the new token is installed in ${slots
                    .slice(0, index)
                    .map((each) => each.name)
                    .join(", ")} and was not revoked, so rerun the rotation`,
                  installed: true,
                }),
          ),
        ),
      { discard: true },
    ),
});

/**
 * What a CI Brain deploy does on the Brain Sprite, and nothing else: read it (its URL), exec
 * (`sprite exec`), fs (`sprite file push`) and proxy (`/healthz` through its private URL). It
 * names only the Brain, so it can neither create Sprites nor reach the Sandbox.
 */
export const DEPLOY_ACTIONS = ["read", "exec", "fs", "proxy"] as const;

export function deployMint(value: Settings, minutes: number): TokenMint {
  return {
    ttl: `${minutes} minutes`,
    description: `remote-opencode CI deploy to ${value.brain}`,
    sprites: new Map([[value.brain, DEPLOY_ACTIONS]]),
  };
}

/** `SPRITES_DEPLOY_TOKEN_FILE`: where the deploy token is written, read and removed. */
export const deployTokenFile = (environment: NodeJS.ProcessEnv) =>
  Schema.decodeUnknownEffect(AbsolutePath)(environment.SPRITES_DEPLOY_TOKEN_FILE ?? "").pipe(
    Effect.mapError(
      () => new AdminError({ reason: "SPRITES_DEPLOY_TOKEN_FILE must be an absolute path" }),
    ),
  );

/**
 * Mints the deploy token, checks `tokens/self` accepts it, and writes it to a new 0600 file (never
 * stdout). A token that cannot be written is revoked again.
 */
export const mintDeploy = Effect.fn("SpritesTokens.mintDeploy")(function* (
  mint: TokenMint,
  file: string,
  inspect: Inspect,
) {
  const sdk = yield* SpritesSdk;

  const minted = yield* sdk
    .mintToken(mint)
    .pipe(Effect.mapError(failed("The deploy token could not be minted")));

  yield* Effect.gen(function* () {
    yield* inspect(minted.token).pipe(Effect.mapError(failed("The new deploy token is refused")));
    yield* Effect.try({
      try: () => writeFileSync(file, Redacted.value(minted.token), { mode: 0o600, flag: "wx" }),
      catch: () => new AdminError({ reason: "The deploy token file could not be created" }),
    });
  }).pipe(Effect.tapError(() => sdk.revokeToken(minted.token).pipe(Effect.ignore)));

  return { deployToken: minted.id, expiresAt: minted.expiresAt };
});

/** Revokes the token in `file`, confirms it is refused and removes the file; no file is a no-op. */
export const revokeDeploy = Effect.fn("SpritesTokens.revokeDeploy")(function* (
  file: string,
  inspect: Inspect,
) {
  const sdk = yield* SpritesSdk;

  if (!existsSync(file)) return { revoked: "none" as const };

  const token = Redacted.make(readFileSync(file, "utf8").trim());

  if (Redacted.value(token) !== "")
    yield* sdk
      .revokeToken(token)
      .pipe(Effect.mapError(failed("The deploy token could not be revoked")));

  if (Redacted.value(token) !== "" && Result.isSuccess(yield* Effect.result(inspect(token))))
    return yield* new AdminError({ reason: "The deploy token is still accepted after revocation" });

  rmSync(file, { force: true });

  return { revoked: "deploy" as const };
});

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

/** Expiry and creation counts of a token, as its holder sees them. */
const tokenReport = (name: string, info: TokenInfo) => ({
  token: name,
  expiresAt: info.expiresAt,
  spritesCreated: info.spritesCreated,
  maxSprites: info.maxSprites,
});

const program = (
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
  presented: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const [command, target, ...flags] = argv;

    if (command === "create") return yield* createHost(target ?? "", flags[0] ?? "");

    const value = yield* settings(environment);

    if (command === "setup") return { setup: yield* setup(value) };

    if (command === "rotate" && target === "brain") {
      const slot = yield* brainTokenSlot(value);

      return yield* rotate(brainMint(value), slot, inspectWithPlatform);
    }

    if (command === "rotate" && target === "relay") {
      // The keychain first: it is the source of truth, and the slot `previous` comes from.
      const slots = [
        ...(flags.includes("--keychain") ? [keychainSlot] : []),
        ...(flags.includes("--worker") ? [workerSecretSlot(environment)] : []),
      ];

      if (!flags.includes("--keychain"))
        return yield* new AdminError({
          reason:
            "rotate relay needs --keychain (with --worker once the Worker exists): the keychain holds the value infra:deploy sends and the previous token to revoke",
        });

      const previous = Option.map(
        Option.fromNullishOr(environment.BRAIN_RELAY_TOKEN || undefined),
        Redacted.make,
      );

      const rotated = yield* rotate(
        relayMint(value),
        relaySlot(slots, previous),
        inspectWithPlatform,
        verifyRelay(value),
      );

      return Option.isNone(previous) ? { ...rotated, previous: "unknown" as const } : rotated;
    }

    if (command === "mint" && target === "deploy") {
      const minutes = Number(environment.SPRITES_DEPLOY_TOKEN_MINUTES || "30");

      if (!Number.isInteger(minutes) || minutes < 5 || minutes > 120)
        return yield* new AdminError({
          reason: "SPRITES_DEPLOY_TOKEN_MINUTES must be a whole number from 5 to 120",
        });

      return yield* mintDeploy(
        deployMint(value, minutes),
        yield* deployTokenFile(environment),
        inspectWithPlatform,
      );
    }

    if (command === "revoke" && target === "deploy")
      return yield* revokeDeploy(yield* deployTokenFile(environment), inspectWithPlatform);

    if (command === "health") return yield* brainHealth(verifyRelay(value)(presented));

    if (command === "status") {
      const slot = yield* brainTokenSlot(value);
      const brain = yield* slot.current;
      const relay = Option.fromNullishOr(environment.BRAIN_RELAY_TOKEN || undefined);
      const report: ReturnType<typeof tokenReport>[] = [];

      if (Option.isSome(brain))
        report.push(
          tokenReport(
            "brain",
            yield* inspectWithPlatform(brain.value).pipe(
              Effect.mapError(failed("The Brain's token is refused")),
            ),
          ),
        );

      if (Option.isSome(relay))
        report.push(
          tokenReport(
            "relay",
            yield* inspectWithPlatform(Redacted.make(relay.value)).pipe(
              Effect.mapError(failed("The relay token is refused")),
            ),
          ),
        );

      return { status: report };
    }

    return yield* new AdminError({
      reason:
        "Usage: node tooling/sprites-tokens.ts setup | create <name> <label> | rotate brain | rotate relay --keychain [--worker] | mint deploy | revoke deploy | health | status",
    });
  });

/** The deploy token in `SPRITES_DEPLOY_TOKEN_FILE`: absolute, readable and non-empty. */
export const readDeployToken = Effect.fn("SpritesTokens.readDeployToken")(function* (
  environment: NodeJS.ProcessEnv,
) {
  const file = yield* deployTokenFile(environment);

  const missing = new AdminError({
    reason: "SPRITES_DEPLOY_TOKEN_FILE must hold the deploy token",
  });

  const token = yield* Effect.try({
    try: () => readFileSync(file, "utf8").trim(),
    catch: () => missing,
  });

  if (token === "") return yield* missing;

  return Redacted.make(token);
});

/** The token a command presents: `health` the deploy token (its file), never the root. */
export const presentedToken = (argv: readonly string[], environment: NodeJS.ProcessEnv) =>
  argv[0] === "health"
    ? readDeployToken(environment)
    : Option.match(Option.fromNullishOr(rootToken(environment)), {
        onNone: () =>
          Effect.fail(
            new AdminError({
              reason: "SPRITES2_ROOT_TOKEN (CI) or SPRITES2_TOKEN (fnox) is required",
            }),
          ),
        onSome: (token) => Effect.succeed(Redacted.make(token)),
      });

if (import.meta.main) {
  const argv = process.argv.slice(2);

  const outcome = await Effect.runPromise(
    Effect.result(
      Effect.gen(function* () {
        const presented = yield* presentedToken(argv, process.env);

        return yield* program(argv, process.env, presented).pipe(
          Effect.provide(SpritesSdk.layer(presented).pipe(Layer.provide(nodeExec))),
        );
      }),
    ),
  );

  if (Result.isSuccess(outcome)) console.log(JSON.stringify(outcome.success, null, 2));
  else {
    console.error(outcome.failure.reason);
    process.exitCode = 1;
  }
}
