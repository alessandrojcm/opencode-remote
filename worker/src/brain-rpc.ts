import { brainDirectory } from "@remote-opencode/contracts";
import { OpenCode } from "@opencode/client/effect";
import { Context, Effect, Layer, Redacted, Schema } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient } from "effect/http";

export class BrainRpcError extends Schema.TaggedError<BrainRpcError>()("BrainRpcError", {
  reason: Schema.Literals(["configuration", "input", "upstream", "output"]),
}) {}

interface BrainConnection {
  readonly origin: string;
  readonly token: Redacted.Redacted<string>;
  readonly password: Redacted.Redacted<string>;
  readonly fetch?: typeof globalThis.fetch;
}

interface BrainDefinition {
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

type BrainMethods<D extends BrainDefinition> = {
  readonly [M in keyof D["methods"]]: (
    input: D["methods"][M]["input"]["Encoded"],
  ) => Effect.Effect<D["methods"][M]["output"]["Type"], BrainRpcError>;
};

/** Server-side only. The gateway's method allowlist is deliberately separate. */
export function makeBrainRpc(connection: BrainConnection) {
  return <const D extends BrainDefinition>(definition: D): BrainMethods<D> => {
    const methods = Object.fromEntries(
      Object.entries(definition.methods).map(([name, method]) => [
        name,
        (input: D["methods"][keyof D["methods"]]["input"]["Encoded"]) =>
          Effect.gen(function* () {
            const origin = URL.parse(connection.origin);

            if (
              !origin ||
              origin.protocol !== "https:" ||
              !origin.hostname.endsWith(".sprites.app") ||
              origin.username ||
              origin.password ||
              origin.search ||
              origin.hash ||
              origin.pathname !== "/"
            )
              return yield* new BrainRpcError({ reason: "configuration" });

            const decodedInput = yield* Schema.decodeUnknownEffect(method.input)(input).pipe(
              Effect.mapError(() => new BrainRpcError({ reason: "input" })),
            );

            const value = yield* Schema.encodeEffect(method.input)(decodedInput).pipe(
              Effect.mapError(() => new BrainRpcError({ reason: "input" })),
            );

            const authenticatedFetch: typeof globalThis.fetch = async (input, init) => {
              const request = new Request(input, init);
              const url = new URL(request.url);
              url.searchParams.set(
                "auth_token",
                Base64.encode(`opencode:${Redacted.value(connection.password)}`),
              );
              const headers = new Headers(request.headers);
              headers.set("Authorization", `Bearer ${Redacted.value(connection.token)}`);

              return (connection.fetch ?? globalThis.fetch)(
                new Request(url, new Request(request, { headers, redirect: "manual" })),
              );
            };

            const envelope = yield* Effect.gen(function* () {
              const client = yield* OpenCode.make({ baseUrl: origin.origin });

              return yield* client.rpc.call({
                rpcID: definition.id,
                method: name,
                input: value,
                location: { directory: brainDirectory },
              });
            }).pipe(
              Effect.provide(FetchHttpClient.layer),
              Effect.provideService(FetchHttpClient.Fetch, authenticatedFetch),
              Effect.timeout("30 seconds"),
              // Never retain upstream errors: they can contain the authenticated URL or echoed credentials.
              Effect.mapError(() => new BrainRpcError({ reason: "upstream" })),
            );

            const decoded = yield* Schema.decodeUnknownEffect(method.output)(envelope.output).pipe(
              Effect.mapError(() => new BrainRpcError({ reason: "output" })),
            );

            return decoded;
          }),
      ]),
    );

    // SAFETY: Object.fromEntries loses the method-key/schema relationship preserved by the loop above.
    return methods as BrainMethods<D>;
  };
}

export class BrainRpc extends Context.Service<BrainRpc, ReturnType<typeof makeBrainRpc>>()(
  "@remote-opencode/BrainRpc",
) {
  static layer = (connection: BrainConnection) => Layer.succeed(BrainRpc, makeBrainRpc(connection));
}
