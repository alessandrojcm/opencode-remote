/**
 * Gaps in the published Sprites spec, patched before generation. Each patch first checks
 * that its gap is still there and fails with `SpecDrift` when it is not, so a spec refresh that
 * fixes (or moves) a gap stops generation instead of silently patching the wrong thing.
 */
import * as OpenApiPatch from "@effect/openapi-generator/OpenApiPatch";
import { Effect, Option, Schema, type JsonPatch } from "effect";

export class SpecDrift extends Schema.TaggedError<SpecDrift>()("SpecDrift", {
  patch: Schema.String,
  detail: Schema.String,
}) {}

export interface SpecPatch {
  /** Names the gap in `SpecDrift` and in the generator's patch errors. */
  readonly source: string;
  readonly patch: JsonPatch.JsonPatch;
}

const JsonObject = Schema.Record(Schema.String, Schema.Json);

type JsonObject = typeof JsonObject.Type;

const isObject = Schema.is(JsonObject);

/** The value at a JSON Pointer (RFC 6901), if every step is an object member. */
function at(document: Schema.Json, pointer: string): Option.Option<Schema.Json> {
  return pointer
    .split("/")
    .slice(1)
    .map((token) => token.replaceAll("~1", "/").replaceAll("~0", "~"))
    .reduce<Option.Option<Schema.Json>>(
      (value, token) =>
        Option.flatMap(value, (current) =>
          isObject(current) && Object.hasOwn(current, token)
            ? Option.some(current[token]!)
            : Option.none(),
        ),
      Option.some(document),
    );
}

/** A JSON Pointer token for a path such as `/v1/sprites/{name}`. */
const token = (key: string) => key.replaceAll("~", "~0").replaceAll("/", "~1");

const objectAt = (
  patch: string,
  document: Schema.Json,
  pointer: string,
): Effect.Effect<JsonObject, SpecDrift> =>
  Option.match(Option.filter(at(document, pointer), isObject), {
    onNone: () => Effect.fail(new SpecDrift({ patch, detail: `no object at ${pointer}` })),
    onSome: (value) => Effect.succeed(value),
  });

const absent = (patch: string, document: Schema.Json, pointer: string) =>
  Option.isSome(at(document, pointer))
    ? Effect.fail(new SpecDrift({ patch, detail: `${pointer} now exists; revisit the patch` }))
    : Effect.void;

const CLUSTER_GRANTS = "cluster-service-grants";

/**
 * Cluster-scoped grants exist (verified live, ticket 65) but are not in the spec. They take
 * `source_ref` (a Sprite name) and `target_ref` (`<sprite>/<service>`), answer with
 * `scope: "cluster"` and `cluster_id`, and otherwise behave like the org-scoped operations, which
 * are copied under `/v1/clusters/{cluster}` with a `cluster` path parameter.
 */
const clusterGrants = Effect.fn("patches.clusterGrants")(function* (spec: Schema.Json) {
  const list = "/v1/service-grants";
  const one = "/v1/service-grants/{service_name}/{id}";
  const clusterList = "/v1/clusters/{cluster}/service-grants";
  const clusterOne = "/v1/clusters/{cluster}/service-grants/{service_name}/{id}";

  yield* absent(CLUSTER_GRANTS, spec, `/paths/${token(clusterList)}`);

  const request = yield* objectAt(CLUSTER_GRANTS, spec, "/components/schemas/ServiceGrantRequest");

  const properties = yield* objectAt(
    CLUSTER_GRANTS,
    spec,
    "/components/schemas/ServiceGrantRequest/properties",
  );

  const operation = Effect.fn("patches.clusterOperation")(function* (
    path: string,
    method: string,
    operationId: string,
  ) {
    const original = yield* objectAt(CLUSTER_GRANTS, spec, `/paths/${token(path)}/${method}`);

    const parameters = Option.getOrElse(
      Schema.decodeUnknownOption(Schema.Array(Schema.Json))(original.parameters),
      () => [],
    );

    return {
      ...original,
      operationId,
      parameters: [
        { in: "path", name: "cluster", required: true, schema: { type: "string" } },
        ...parameters,
      ],
    };
  });

  /** A cluster operation's body: the Sprite refs instead of the org label selectors. */
  const clusterBody = (pointer: string): JsonPatch.JsonPatchOperation => ({
    op: "replace",
    path: `${pointer}/requestBody`,
    value: {
      required: true,
      content: {
        "application/json": { schema: { $ref: "#/components/schemas/ClusterServiceGrantRequest" } },
      },
    },
  });

  const get = yield* operation(list, "get", "list_cluster_service_grants");
  const post = yield* operation(list, "post", "create_cluster_service_grant");
  const getOne = yield* operation(one, "get", "get_cluster_service_grant");
  const patchOne = yield* operation(one, "patch", "patch_cluster_service_grant");
  const deleteOne = yield* operation(one, "delete", "delete_cluster_service_grant");

  const patch: JsonPatch.JsonPatch = [
    {
      op: "add",
      path: "/components/schemas/ClusterServiceGrantRequest",
      value: {
        ...request,
        description: "A grant from one Sprite to one service on another, within one cluster.",
        properties: {
          ...properties,
          source_ref: { type: "string", description: "Source Sprite name." },
          target_ref: { type: "string", description: "Target `<sprite>/<service>`." },
        },
        required: ["id", "service_name", "source_ref", "target_ref"],
      },
    },
    {
      op: "replace",
      path: "/components/schemas/ServiceGrantScope/enum",
      value: ["org", "cluster"],
    },
    ...["ServiceGrant", "ServiceGrantEvent", "ServiceGrantDeletedEvent"].map(
      (name): JsonPatch.JsonPatchOperation => ({
        op: "add",
        path: `/components/schemas/${name}/properties/cluster_id`,
        value: { type: ["string", "null"] },
      }),
    ),
    {
      op: "add",
      path: `/paths/${token(clusterList)}`,
      value: { get, post },
    },
    {
      op: "add",
      path: `/paths/${token(clusterOne)}`,
      value: { get: getOne, patch: patchOne, delete: deleteOne },
    },
    clusterBody(`/paths/${token(clusterList)}/post`),
    clusterBody(`/paths/${token(clusterOne)}/patch`),
  ];

  return { source: CLUSTER_GRANTS, patch } satisfies SpecPatch;
});

const PARTIAL_LABELS = "partial-label-updates";

/**
 * `add_labels`/`remove_labels` are in `UpdateSpriteRequest`, but the API rejects them (400
 * `request must include url_settings or labels`, verified live in ticket 65). Only `labels`,
 * which replaces them, is kept.
 */
const partialLabels = Effect.fn("patches.partialLabels")(function* (spec: Schema.Json) {
  const path = "/components/schemas/UpdateSpriteRequest/properties";
  const properties = yield* objectAt(PARTIAL_LABELS, spec, path);

  if (!Object.hasOwn(properties, "add_labels") || !Object.hasOwn(properties, "remove_labels"))
    return yield* new SpecDrift({ patch: PARTIAL_LABELS, detail: "the fields are gone" });

  return {
    source: PARTIAL_LABELS,
    patch: [
      { op: "remove", path: `${path}/add_labels` },
      { op: "remove", path: `${path}/remove_labels` },
    ],
  } satisfies SpecPatch;
});

const NULLABLE_CIRCUIT = "nullable-service-circuit-open";

/**
 * `ServiceStatusRuntime.circuit_open` is declared `boolean`, but the API answers `null` until
 * restarts trip the circuit (verified live on 2026-12-18), so every `get_service` failed to
 * decode and the Brain could not register a Sandbox's sshd.
 */
const nullableCircuit = Effect.fn("patches.nullableCircuit")(function* (spec: Schema.Json) {
  const path = "/components/schemas/ServiceStatusRuntime/properties/circuit_open";
  const property = yield* objectAt(NULLABLE_CIRCUIT, spec, path);

  if (property["type"] !== "boolean")
    return yield* new SpecDrift({ patch: NULLABLE_CIRCUIT, detail: "the type changed" });

  return {
    source: NULLABLE_CIRCUIT,
    patch: [{ op: "replace", path: `${path}/type`, value: ["boolean", "null"] }],
  } satisfies SpecPatch;
});

const Paths = Schema.Struct({
  paths: Schema.Record(Schema.String, Schema.Record(Schema.String, Schema.Json)),
});

const Operation = Schema.Struct({
  parameters: Schema.optionalKey(Schema.Array(Schema.Json)),
  requestBody: Schema.optionalKey(Schema.Json),
  responses: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Struct({ content: Schema.optionalKey(JsonObject) })),
  ),
});

const operations = (spec: Schema.Json) =>
  Schema.decodeUnknownOption(Paths)(spec).pipe(
    Option.map(({ paths }) =>
      Object.entries(paths).flatMap(([path, methods]) =>
        Object.entries(methods).flatMap(([method, value]) =>
          Option.toArray(Schema.decodeUnknownOption(Operation)(value)).map((operation) => ({
            pointer: `/paths/${token(path)}/${method}`,
            method,
            operation,
          })),
        ),
      ),
    ),
    Option.getOrElse(() => []),
  );

const GET_BODIES = "get-request-bodies";

/**
 * Some GET operations (`list_sprites` among them) declare a JSON request body that repeats their
 * query parameters. The generator then requires a `payload` and sets a JSON body on the GET,
 * which `fetch` refuses. The query parameters stay.
 */
const getBodies = (spec: Schema.Json): SpecPatch => ({
  source: GET_BODIES,
  patch: operations(spec).flatMap(({ pointer, method, operation }) =>
    method === "get" && operation.requestBody !== undefined
      ? [{ op: "remove", path: `${pointer}/requestBody` } as const]
      : [],
  ),
});

const NDJSON = "application/x-ndjson";
const NDJSON_RESPONSES = "ndjson-responses";

const isJsonMediaType = (type: string) =>
  type === "application/json" || (type.startsWith("application/") && type.endsWith("+json"));

/**
 * Mutations answer HTTP 200 with an NDJSON event stream, ending in an `{"type":"error"}` event
 * when they fail. The generator's `httpclient` format decodes JSON, binary and SSE responses
 * only, so a 200 NDJSON response fell through to its unexpected-status failure. Each such
 * success is declared binary (the events move to `itemSchema`, as OpenAPI 3.2 does), so the
 * client returns the body's bytes and `@remote-opencode/sprites` decodes the final event. A
 * response that also offers JSON (`update_sprite` answers JSON for `labels`, the only field
 * sent) keeps only the JSON. Error statuses are left alone: `@remote-opencode/sprites` reads
 * the code of every failed response before the generated decoders see it.
 */
const ndjsonResponses = (spec: Schema.Json): SpecPatch => ({
  source: NDJSON_RESPONSES,
  patch: operations(spec).flatMap(({ pointer, method, operation }) =>
    Object.entries(operation.responses ?? {}).flatMap(
      ([status, response]): JsonPatch.JsonPatchOperation[] => {
        const content = response.content;

        if (
          method === "get" ||
          !status.startsWith("2") ||
          !content ||
          !Object.hasOwn(content, NDJSON)
        )
          return [];

        const path = `${pointer}/responses/${status}/content`;

        if (Object.keys(content).some(isJsonMediaType))
          return [{ op: "remove", path: `${path}/${token(NDJSON)}` }];

        return [
          {
            op: "replace",
            path,
            value: {
              [NDJSON]: {
                schema: { type: "string", format: "binary" },
                itemSchema: content[NDJSON]!,
              },
            },
          },
        ];
      },
    ),
  ),
});

const DEFAULT_RESPONSES = "default-responses";

/**
 * Some operations declare a `default` response (an `Error` for any other status). For
 * `delete_sprite`, whose success is a bodiless 204, the generator remaps it to a success with a
 * warning. Failed statuses never reach the generated decoders (`@remote-opencode/sprites` reads
 * each failure's code first), so every `default` response is removed.
 */
const defaultResponses = (spec: Schema.Json): SpecPatch => ({
  source: DEFAULT_RESPONSES,
  patch: operations(spec).flatMap(({ pointer, operation }) =>
    Object.hasOwn(operation.responses ?? {}, "default")
      ? [{ op: "remove", path: `${pointer}/responses/default` } as const]
      : [],
  ),
});

const VERSION_HEADER = "version-header-parameter";

const isVersionHeader = (parameter: Schema.Json) =>
  isObject(parameter) &&
  parameter["in"] === "header" &&
  parameter["name"] === "Sprites-Api-Version";

/**
 * Every operation declares the required `Sprites-Api-Version` header as a parameter, so the
 * generated calls would each take it. `@remote-opencode/sprites` sets it on every request from
 * `SPRITES_API_VERSION` instead, so the parameter is removed. Runs last, so the operations
 * `clusterGrants` copies lose it too. Indexes are removed highest first, as each removal shifts
 * the rest.
 */
const versionHeader = (spec: Schema.Json): SpecPatch => ({
  source: VERSION_HEADER,
  patch: operations(spec).flatMap(({ pointer, operation }) =>
    (operation.parameters ?? [])
      .flatMap((parameter, index) => (isVersionHeader(parameter) ? [index] : []))
      .toReversed()
      .map((index) => ({ op: "remove", path: `${pointer}/parameters/${index}` }) as const),
  ),
});

const PATCHES: readonly ((spec: Schema.Json) => Effect.Effect<SpecPatch, SpecDrift>)[] = [
  clusterGrants,
  partialLabels,
  nullableCircuit,
  (spec) => Effect.succeed(getBodies(spec)),
  (spec) => Effect.succeed(ndjsonResponses(spec)),
  (spec) => Effect.succeed(defaultResponses(spec)),
  (spec) => Effect.succeed(versionHeader(spec)),
];

/** The spec with every patch applied in order; each patch is built from the previous result. */
export const patchSpec = Effect.fn("patches.patchSpec")(function* (spec: Schema.Json) {
  let patched = spec;

  for (const build of PATCHES) {
    const { source, patch } = yield* build(patched);

    if (patch.length === 0)
      return yield* new SpecDrift({ patch: source, detail: "nothing left to patch" });

    patched = yield* OpenApiPatch.applyPatches([{ source, patch }], patched);
  }

  return patched;
});

/** Event schemas only NDJSON responses reference, generated for the client to decode. */
export const EVENT_SCHEMAS = ["ForkEvent", "ServiceGrantEvent", "ServiceGrantDeletedEvent"];
