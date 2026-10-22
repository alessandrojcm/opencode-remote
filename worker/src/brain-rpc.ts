import { brainDirectory, privateSpriteOrigin } from "@remote-opencode/contracts";
import { OpenCode } from "@opencode/client/effect";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { HttpClient, HttpClientRequest } from "effect/http";
import { manualRedirectHttpClient } from "./http.ts";

export class BrainRpcError extends Schema.TaggedError<BrainRpcError>()("BrainRpcError", {
  reason: Schema.Literals(["configuration", "input", "upstream", "output"]),
}) {}

export interface BrainConnection {
  readonly origin: string;
  readonly token: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
}

export interface BrainDefinition {
  readonly id: string;
  readonly methods: Readonly<
    Record<
      string,
      {
        readonly input: Schema.Codec<unknown>;
        readonly output: Schema.Codec<unknown>;
      }
    >
  >;
}

export type BrainMethods<D extends BrainDefinition> = {
  readonly [M in keyof D["methods"]]: (
    input: D["methods"][M]["input"]["Encoded"],
  ) => Effect.Effect<D["methods"][M]["output"]["Type"], BrainRpcError>;
};

/** Server-side only. The gateway's method allowlist is deliberately separate. */
export interface BrainRpcClient {
  /** Typed methods for one Brain RPC definition; inputs are validated before anything is sent. */
  readonly client: <const D extends BrainDefinition>(definition: D) => BrainMethods<D>;
}

/** A method's input or output in its encoded (wire) form; the method's schema decodes it. */
export type EncodedValue = BrainDefinition["methods"][string]["input"]["Encoded"];

/** One already-validated, encoded call; resolves to the method's encoded output. */
type Send = (call: {
  readonly rpcID: string;
  readonly method: string;
  readonly input: EncodedValue;
}) => Effect.Effect<unknown, BrainRpcError>;

/** In-memory Brain handlers for `layerTest`, keyed by RPC id then method; they return encoded output. */
export type BrainHandlers = Readonly<
  Record<
    string,
    Readonly<Record<string, (input: EncodedValue) => Effect.Effect<EncodedValue, BrainRpcError>>>
  >
>;

const clientFor =
  (send: Send): BrainRpcClient["client"] =>
  (definition) => {
    const methods = Object.fromEntries(
      Object.entries(definition.methods).map(([name, method]) => [
        name,
        Effect.fn(`BrainRpc.${definition.id}.${name}`)(function* (input: EncodedValue) {
          const decodedInput = yield* Schema.decodeUnknownEffect(method.input)(input).pipe(
            Effect.mapError(() => new BrainRpcError({ reason: "input" })),
          );

          const value = yield* Schema.encodeEffect(method.input)(decodedInput).pipe(
            Effect.mapError(() => new BrainRpcError({ reason: "input" })),
          );

          const output = yield* send({ rpcID: definition.id, method: name, input: value });

          return yield* Schema.decodeUnknownEffect(method.output)(output).pipe(
            Effect.mapError(() => new BrainRpcError({ reason: "output" })),
          );
        }),
      ]),
    );

    // SAFETY: Object.fromEntries loses the method-key/schema relationship preserved by the map above.
    return methods as BrainMethods<typeof definition>;
  };

/** OpenCode's Basic `opencode:<password>` credential, as its `auth_token` query value. */
export const brainAuthToken = (connection: BrainConnection) =>
  Base64.encode(`opencode:${Redacted.value(connection.password)}`);

/** Adds the restricted Sprite bearer and the OpenCode credential to every Brain request. */
export const authenticateBrain = (connection: BrainConnection) =>
  HttpClient.mapRequest((request) =>
    request.pipe(
      HttpClientRequest.setUrlParam("auth_token", brainAuthToken(connection)),
      HttpClientRequest.bearerToken(connection.token),
    ),
  );

export class BrainRpc extends Context.Service<BrainRpc, BrainRpcClient>()(
  "@remote-opencode/BrainRpc",
) {
  /** Calls the Brain over the `HttpClient` in context, adding the Sprite token and OpenCode password. */
  static readonly layerHttp = (connection: BrainConnection) =>
    Layer.effect(
      BrainRpc,
      Effect.gen(function* () {
        const http = (yield* HttpClient.HttpClient).pipe(authenticateBrain(connection));

        const send: Send = Effect.fn("BrainRpc.send")(function* (call) {
          const origin = privateSpriteOrigin(connection.origin);

          if (!origin) return yield* new BrainRpcError({ reason: "configuration" });

          const envelope = yield* Effect.gen(function* () {
            const client = yield* OpenCode.make({ baseUrl: origin.origin });

            return yield* client.rpc.call({
              ...call,
              location: { directory: brainDirectory },
            });
          }).pipe(
            Effect.provideService(HttpClient.HttpClient, http),
            Effect.timeout("30 seconds"),
            // Never retain upstream errors: they can contain the authenticated URL or echoed credentials.
            Effect.mapError(() => new BrainRpcError({ reason: "upstream" })),
          );

          return envelope.output;
        });

        return BrainRpc.of({ client: clientFor(send) });
      }),
    );

  /** Production: the platform `fetch`, with redirects left unfollowed. */
  static readonly layer = (connection: BrainConnection) =>
    BrainRpc.layerHttp(connection).pipe(Layer.provide(manualRedirectHttpClient));

  /** In-memory Brain: same validation and decoding, calls answered by `handlers`. */
  static readonly layerTest = (handlers: BrainHandlers) =>
    Layer.succeed(
      BrainRpc,
      BrainRpc.of({
        client: clientFor(({ rpcID, method, input }) => {
          const handler = handlers[rpcID]?.[method];

          return handler
            ? handler(input).pipe(Effect.mapError(() => new BrainRpcError({ reason: "upstream" })))
            : Effect.fail(new BrainRpcError({ reason: "upstream" }));
        }),
      }),
    );
}
