import type { SpritesApi } from "@remote-opencode/sprites-api";
import { Option, Schema, type Duration, type Redacted, type Types } from "effect";

export type { ExecResult } from "./exec.ts";

/** A Sprite's identity and state: its data, never a client handle. */
export interface SpriteInfo {
  readonly name: string;
  readonly id?: string;
  readonly status?: string;
  readonly labels: readonly string[];
  /** Its URL; absent when it has none. */
  readonly url?: string;
  /** The container image it was created from; absent for the Sprites base image. */
  readonly image?: string;
}

/** The fields `SpriteInfo` keeps from a Sprite in any API response. */
export function spriteInfo(sprite: {
  readonly name: string;
  readonly id?: string | undefined;
  readonly status?: string | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly url?: string | null | undefined;
  readonly config?: { readonly image_url?: string | undefined } | undefined;
  /** A `SpriteInfo`'s own image, when it is read again. */
  readonly image?: string | undefined;
}): SpriteInfo {
  const info: Types.Mutable<SpriteInfo> = {
    name: sprite.name,
    labels: [...(sprite.labels ?? [])],
  };

  if (sprite.id !== undefined) info.id = sprite.id;

  if (sprite.status !== undefined) info.status = sprite.status;

  if (sprite.url !== undefined && sprite.url !== null) info.url = sprite.url;

  const image = sprite.config?.image_url ?? sprite.image;

  if (image) info.image = image;

  return info;
}

/** A Sprite checkpoint: its id (`v1`, … unless chosen), creation time and comment. */
export interface CheckpointInfo {
  readonly id: string;
  readonly createTime: string | null;
  readonly comment: string | null;
}

/** A Sprite's keep-awake lease and idle policy. */
export interface KeepAwakeLease {
  /** When the lease ends, in Unix milliseconds; null when none is held. */
  readonly until: number | null;
  readonly autoIdle: boolean;
  readonly idleTimeoutMs: number;
  /** The longest lease one request can take. */
  readonly maxMs: number;
}

export function keepAwakeLease(lease: SpritesApi.KeepAwakeLease): KeepAwakeLease {
  return {
    until: lease.keep_awake_until_ms,
    autoIdle: lease.auto_idle,
    idleTimeoutMs: lease.idle_timeout_ms,
    maxMs: lease.max_keep_awake_ms,
  };
}

/** A child of the presenting token. `ttl` is required; every other field narrows it. */
export interface TokenMint {
  readonly ttl: Duration.Input;
  readonly description?: string;
  /** Sprite names the child may touch must start with it. */
  readonly namePrefix?: string;
  /** Creations the child may make, forks and failed creates included. */
  readonly maxSprites?: number;
  /** Sprite name, or `*`, to the actions allowed on it, such as `["read", "exec"]`. */
  readonly sprites?: ReadonlyMap<string, readonly SpritesApi.TokenAction[]>;
  /** Sprites must carry every label. */
  readonly labels?: readonly string[];
  /** An SSH public key line or `SHA256:` fingerprint; the child then works only over SSH. */
  readonly sshKey?: string;
}

export interface MintedToken {
  /** What `DELETE /v1/tokens/{id}` takes; null when the API omits it. */
  readonly id: string | null;
  readonly token: Redacted.Redacted<string>;
  readonly expiresAt: string | null;
}

/** The presenting token. */
export interface TokenInfo {
  readonly id: string;
  readonly format: "macaroon" | "opaque";
  /** The longest child TTL it can mint now, in seconds; 0 when it can mint none. */
  readonly maxChildTtlSeconds: number;
  /** Creations counted against its limits, failed ones included; null for opaque tokens. */
  readonly spritesCreated: number | null;
  /** The creations its `CreateLimits` caveats allow (the lowest); null when none limits it. */
  readonly maxSprites: number | null;
  readonly expiresAt: string | null;
}

const CreateLimits = Schema.Struct({
  limits: Schema.Struct({ max_sprites: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
});

/**
 * The lowest `max_sprites` among a token's `CreateLimits` caveats; null when none limits
 * creation. A caveat body is untyped JSON, so it is decoded here; an unreadable one is skipped.
 */
export function caveatMaxSprites(
  caveats: readonly SpritesApi.TokenCaveat[] | undefined,
): number | null {
  const limits = (caveats ?? []).flatMap((caveat) =>
    caveat.type === "CreateLimits"
      ? Option.toArray(Schema.decodeUnknownOption(CreateLimits)(caveat.body))
      : [],
  );

  return limits.length === 0 ? null : Math.min(...limits.map((each) => each.limits.max_sprites));
}

/** Where a grant lives: the organisation (label selectors) or one cluster (Sprite refs). */
export type GrantScope =
  | { readonly scope: "org" }
  | { readonly scope: "cluster"; readonly cluster: string };

/** Lets source Sprites call one service (or lifecycle capability) on target Sprites. */
export type ServiceGrantSpec =
  | {
      readonly scope: "org";
      readonly id: string;
      readonly service: string;
      readonly sourceLabels: readonly string[];
      readonly targetLabels: readonly string[];
      readonly description?: string;
    }
  | {
      readonly scope: "cluster";
      readonly cluster: string;
      readonly id: string;
      readonly service: string;
      /** Source Sprite name. */
      readonly source: string;
      /** Target Sprite name; the grant reaches `service` on it. */
      readonly target: string;
      readonly description?: string;
    };

export interface ServiceGrant {
  readonly id: string;
  readonly service: string;
  readonly scope: "org" | "cluster";
  readonly cluster: string | null;
  readonly sourceLabels: readonly string[];
  readonly targetLabels: readonly string[];
  /** Source Sprite name, for a cluster grant. */
  readonly source: string | null;
  /** Target Sprite name, for a cluster grant. */
  readonly target: string | null;
  readonly description: string | null;
}

/** Identifies one grant for deletion. */
export type ServiceGrantRef = Pick<ServiceGrant, "id" | "service" | "scope" | "cluster">;

/** Fields the grant endpoints return, in the list and event shapes alike. */
type GrantFields = Pick<
  SpritesApi.ServiceGrant,
  | "id"
  | "service_name"
  | "scope"
  | "cluster_id"
  | "source"
  | "target"
  | "source_ref"
  | "target_ref"
  | "description"
>;

/** A cluster grant's `target_ref` is `<sprite>/<service>`. */
function targetSprite(ref: string | null | undefined, service: string) {
  if (!ref) return null;

  return ref.endsWith(`/${service}`) ? ref.slice(0, -service.length - 1) : ref;
}

export function serviceGrant(grant: GrantFields): ServiceGrant {
  const service = grant.service_name ?? "";

  return {
    id: grant.id ?? "",
    service,
    scope: grant.scope ?? "org",
    cluster: grant.cluster_id ?? null,
    sourceLabels: [...(grant.source?.labels_all ?? [])],
    targetLabels: [...(grant.target?.labels_all ?? [])],
    source: grant.source_ref ?? null,
    target: targetSprite(grant.target_ref, service),
    description: grant.description ?? null,
  };
}

/** A named service on a Sprite: an endpoint, a process, or both. */
export interface ServiceDefinition {
  readonly endpoint?: { readonly port: number; readonly protocol: "http" | "tcp" };
  readonly process?: { readonly argv: readonly string[] } | { readonly shell: string };
  readonly restart?: "always" | "on-failure" | "never";
  /** Services to start first. */
  readonly needs?: readonly string[];
  /** Shown in discovery. */
  readonly description?: string;
}

export interface ServiceInfo {
  readonly name: string;
  readonly running: boolean;
  readonly exposure: "public" | "authenticated" | "internal" | null;
  /** How granted Sprites reach it, such as `tcp://sshd--NAME--default.sprite.internal:2222`. */
  readonly internalUrl: string | null;
  readonly endpoint: { readonly port: number; readonly protocol: "http" | "tcp" } | null;
}

/** The runtime object is untyped in the spec; only `running` is read. */
export const ServiceRuntime = Schema.Struct({ running: Schema.Boolean });

/**
 * One NDJSON line. Mutations answer HTTP 200 even when they fail, ending with an error event:
 * `{"type":"error","error":{"code":…}}`, or `code` at the top level for checkpoint create.
 */
const StreamEvent = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  code: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Struct({ code: Schema.optionalKey(Schema.String) })]),
  ),
});

export type StreamOutcome =
  | {
      readonly ok: true;
      readonly type: string | undefined;
      /** The last line, for the caller to decode with the event schema it expects. */
      readonly last: string | undefined;
    }
  | { readonly ok: false; readonly code: string | undefined };

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(StreamEvent));

/** The outcome of an NDJSON (or single JSON) mutation body: its last event, or its error. */
export function streamOutcome(body: string): StreamOutcome {
  const lines = body.split("\n").filter((line) => line.trim() !== "");
  const last = lines.at(-1);

  if (last === undefined) return { ok: true, type: undefined, last: undefined };

  const event = decodeEvent(last);

  if (Option.isNone(event)) return { ok: false, code: undefined };

  const { type, code, error } = event.value;

  if (type === "error")
    return { ok: false, code: Schema.is(Schema.String)(error) ? code : (error?.code ?? code) };

  return { ok: true, type, last };
}

/**
 * The machine-readable code of a failed response's body: `{"error":{"code":…}}` (the API's
 * `Error` and NDJSON `ErrorEvent`) or a top-level `code` (`MessageError`, `Problem`). Only the
 * code is ever read; messages and details stay behind.
 */
const ErrorCode = Schema.Union([
  Schema.Struct({ error: Schema.Struct({ code: Schema.String }) }),
  Schema.Struct({ code: Schema.String }),
]);

const decodeErrorText = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorCode));

/**
 * The API's machine-readable error code from a failed response's JSON text (`{error: {code}}` or
 * `{code}`), or undefined when the text is not one of those shapes.
 */
export function errorCodeOfText(text: string): string | undefined {
  return Option.match(decodeErrorText(text), {
    onNone: () => undefined,
    onSome: (decoded) => ("error" in decoded ? decoded.error.code : decoded.code),
  });
}
