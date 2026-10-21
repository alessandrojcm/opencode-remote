import { Context, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { BrainGatewayRpc, BrainTaskRpc } from "@remote-opencode/contracts";
import { OpenCode } from "@opencode/client/effect";
import { Pty } from "@opencode/schema/pty";
import { PromptInput } from "@opencode/schema/prompt-input";
import { BrainRpc, brainOrigin, type BrainConnection } from "./brain-rpc.ts";
import { canonicalDirectory, gatewayRoute, relativeFile } from "./gateway-policy.ts";

export class GatewayError extends Schema.TaggedError<GatewayError>()("GatewayError", {
  status: Schema.Number,
}) {}

export interface BrainRelayInterface {
  readonly relay: (request: Request) => Effect.Effect<Response, GatewayError>;
}

/** Bound JSON before decoding so prompts cannot make the Worker buffer an unbounded body. */
const readBody = Effect.fn("BrainRelay.readBody")(function* (request: Request) {
  if (!request.body) return {};

  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
    return yield* new GatewayError({ status: 400 });
  const decoder = new TextDecoder();

  const { text } = yield* Stream.fromReadableStream({
    evaluate: () => request.body!,
    onError: () => new GatewayError({ status: 400 }),
  }).pipe(
    Stream.runFoldEffect(
      () => ({ size: 0, text: "" }),
      (state, chunk) => {
        const size = state.size + chunk.byteLength;

        return size > 1_048_576
          ? Effect.fail(new GatewayError({ status: 413 }))
          : Effect.succeed({ size, text: state.text + decoder.decode(chunk, { stream: true }) });
      },
    ),
  );

  return yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
  )(text + decoder.decode()).pipe(Effect.mapError(() => new GatewayError({ status: 400 })));
});

const responseHeaders = (headers: Readonly<Record<string, string>>) => {
  const result = new Headers({ "Cache-Control": "no-store" });

  if (headers["content-type"]) result.set("Content-Type", headers["content-type"]);

  return result;
};

const validateAttachments = Effect.fn("BrainRelay.validateAttachments")(function* (
  files: Schema.Json,
  directory: string,
) {
  const attachments = yield* Schema.decodeUnknownEffect(Schema.Array(PromptInput.FileAttachment))(
    files,
  ).pipe(Effect.mapError(() => new GatewayError({ status: 400 })));

  for (const attachment of attachments) {
    if (attachment.uri.startsWith("data:")) continue;
    const url = URL.parse(attachment.uri);

    if (!url || url.protocol !== "file:" || !["", "localhost"].includes(url.hostname))
      return yield* new GatewayError({ status: 403 });

    const file = yield* Effect.try({
      try: () => decodeURIComponent(url.pathname),
      catch: () => new GatewayError({ status: 403 }),
    });

    if (!canonicalDirectory(file) || (file !== directory && !file.startsWith(`${directory}/`)))
      return yield* new GatewayError({ status: 403 });
  }
});

/** Authenticated, non-redirecting, streaming Brain transport behind an independent route policy. */
export class BrainRelay extends Context.Service<BrainRelay, BrainRelayInterface>()(
  "@remote-opencode/BrainRelay",
) {
  static readonly layerHttp = (connection: BrainConnection) =>
    Layer.effect(
      BrainRelay,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;
        const brain = yield* BrainRpc;
        const fetch = yield* FetchHttpClient.Fetch;

        const authenticated = http.pipe(
          HttpClient.mapRequest((request) =>
            request.pipe(
              HttpClientRequest.setUrlParam(
                "auth_token",
                Base64.encode(`opencode:${Redacted.value(connection.password)}`),
              ),
              HttpClientRequest.bearerToken(connection.token),
            ),
          ),
        );

        return BrainRelay.of({
          relay: Effect.fn("BrainRelay.relay")(function* (request) {
            const clientUrl = new URL(request.url);
            const incomingOrigin = request.headers.get("Origin");
            const websocket = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
            const mutation = !["GET", "HEAD"].includes(request.method);

            if (
              (incomingOrigin && incomingOrigin !== clientUrl.origin) ||
              (websocket && incomingOrigin !== clientUrl.origin) ||
              (mutation && !incomingOrigin && !request.headers.get("X-Requested-With"))
            )
              return yield* new GatewayError({ status: 403 });

            // Later feature tickets must add each named method deliberately; contracts never grant access.
            if (clientUrl.pathname.startsWith("/api/brain/")) {
              if (
                request.method !== "POST" ||
                clientUrl.pathname !== "/api/brain/brain.task/holds" ||
                clientUrl.search
              )
                return yield* new GatewayError({ status: 404 });

              const envelope = yield* Schema.decodeUnknownEffect(
                Schema.Struct({ input: BrainTaskRpc.methods.holds.input }),
                { onExcessProperty: "error" },
              )(yield* readBody(request)).pipe(
                Effect.mapError(() => new GatewayError({ status: 400 })),
              );

              const output = yield* brain
                .client(BrainTaskRpc)
                .holds(envelope.input)
                .pipe(Effect.mapError(() => new GatewayError({ status: 502 })));

              return Response.json({ output }, { headers: { "Cache-Control": "no-store" } });
            }

            if (!clientUrl.pathname.startsWith("/api/oc/"))
              return yield* new GatewayError({ status: 404 });
            const path = clientUrl.pathname.slice("/api/oc".length);
            const route = gatewayRoute(request.method, path);

            if (!route) return yield* new GatewayError({ status: 404 });

            if (request.headers.get("Upgrade")?.toLowerCase() === "websocket" && !route.websocket)
              return yield* new GatewayError({ status: 404 });

            if (route.websocket && request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
              return yield* new GatewayError({ status: 426 });

            if (
              [...clientUrl.searchParams.keys()].some(
                (key) =>
                  !route.query.includes(key) || clientUrl.searchParams.getAll(key).length !== 1,
              )
            )
              return yield* new GatewayError({ status: 400 });
            const origin = brainOrigin(connection.origin);

            if (!origin) return yield* new GatewayError({ status: 503 });

            if (path.startsWith("/api/fs/read/") || path === "/api/fs/list") {
              const file =
                path === "/api/fs/list"
                  ? (clientUrl.searchParams.get("path") ?? ".")
                  : yield* Effect.try({
                      try: () => decodeURIComponent(path.slice("/api/fs/read/".length)),
                      catch: () => new GatewayError({ status: 400 }),
                    });

              if (!relativeFile(file)) return yield* new GatewayError({ status: 403 });
            }

            const directory = clientUrl.searchParams.get("location[directory]") ?? "";

            if (route.scope !== "global") {
              if (!canonicalDirectory(directory)) return yield* new GatewayError({ status: 403 });
              const sessionID = route.scope === "session" ? path.split("/")[3] : undefined;
              const argument = sessionID ? { directory, sessionID } : { directory };

              const decision = yield* brain
                .client(BrainGatewayRpc)
                .authorize(argument)
                .pipe(Effect.mapError(() => new GatewayError({ status: 502 })));

              if (!decision.allowed) return yield* new GatewayError({ status: 403 });
            }

            let body = !["GET", "HEAD"].includes(request.method)
              ? yield* readBody(request)
              : undefined;

            if (
              body &&
              (Object.keys(body).some((key) => !route.body.includes(key)) ||
                (body.cwd !== undefined && body.cwd !== directory))
            )
              return yield* new GatewayError({ status: 403 });

            if (request.method === "POST" && path === "/api/session") {
              if (body?.location !== undefined) {
                const location = yield* Schema.decodeUnknownEffect(
                  Schema.Struct({ directory: Schema.String }),
                  { onExcessProperty: "error" },
                )(body.location).pipe(Effect.mapError(() => new GatewayError({ status: 403 })));

                if (location.directory !== directory)
                  return yield* new GatewayError({ status: 403 });
              }

              body = { ...body, location: { directory } };
            }

            if (request.method === "POST" && path === "/api/pty")
              body = { ...body, cwd: directory };

            if (path.endsWith("/revert/stage") && body?.files !== undefined) {
              const files = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(
                body.files,
              ).pipe(Effect.mapError(() => new GatewayError({ status: 400 })));

              if (!files.every(relativeFile)) return yield* new GatewayError({ status: 403 });
            }

            if (path.endsWith("/prompt") && body?.files !== undefined)
              yield* validateAttachments(body.files, directory);

            const url = new URL(path + clientUrl.search, origin);

            if (request.method === "GET" && path === "/api/session")
              url.searchParams.set("directory", directory);
            url.searchParams.set(
              "auth_token",
              Base64.encode(`opencode:${Redacted.value(connection.password)}`),
            );

            if (request.method === "GET" && path === "/api/pty") {
              const listed = yield* Effect.gen(function* () {
                const client = yield* OpenCode.make({ baseUrl: origin.origin });

                return yield* client.pty.list({ location: { directory } });
              }).pipe(
                Effect.provideService(HttpClient.HttpClient, authenticated),
                Effect.mapError(() => new GatewayError({ status: 502 })),
              );

              return Response.json(
                { ...listed, data: listed.data.filter((pty) => pty.cwd === directory) },
                { headers: { "Cache-Control": "no-store" } },
              );
            }

            if (path.startsWith("/api/pty/")) {
              const id = yield* Schema.decodeUnknownEffect(Pty.ID)(path.split("/")[3]).pipe(
                Effect.mapError(() => new GatewayError({ status: 400 })),
              );

              const info = yield* Effect.gen(function* () {
                const client = yield* OpenCode.make({ baseUrl: origin.origin });

                return yield* client.pty.get({ ptyID: id, location: { directory } });
              }).pipe(
                Effect.provideService(HttpClient.HttpClient, authenticated),
                Effect.mapError(() => new GatewayError({ status: 502 })),
              );

              if (info.data.cwd !== directory) return yield* new GatewayError({ status: 403 });

              if (request.method === "GET" && !route.websocket)
                return Response.json(info, { headers: { "Cache-Control": "no-store" } });
            }

            if (route.websocket) {
              const response = yield* Effect.tryPromise({
                try: () =>
                  fetch(url, {
                    headers: {
                      Upgrade: "websocket",
                      Origin: origin.origin,
                      Authorization: `Bearer ${Redacted.value(connection.token)}`,
                    },
                    redirect: "manual",
                    signal: request.signal,
                  }),
                catch: () => new GatewayError({ status: 502 }),
              });

              if (response.status !== 101 || !response.webSocket)
                return yield* new GatewayError({ status: 502 });

              return new Response(null, {
                status: 101,
                webSocket: response.webSocket,
                headers: { "Cache-Control": "no-store" },
              });
            }

            const response = yield* http
              .execute(
                HttpClientRequest.fromWeb(
                  new Request(url, {
                    method: request.method,
                    headers: path.endsWith("/connect-token")
                      ? {
                          "Content-Type": "application/json",
                          "x-opencode-ticket": "1",
                          Origin: origin.origin,
                        }
                      : { "Content-Type": "application/json" },
                    body: body ? JSON.stringify(body) : undefined,
                  }),
                ).pipe(HttpClientRequest.bearerToken(connection.token)),
              )
              .pipe(Effect.mapError(() => new GatewayError({ status: 502 })));

            if (response.status < 200 || response.status >= 300)
              return yield* new GatewayError({
                status: [400, 404, 409, 413, 422, 429].includes(response.status)
                  ? response.status
                  : 502,
              });

            if (response.status === 204 || response.status === 205)
              return new Response(null, {
                status: response.status,
                headers: responseHeaders(response.headers),
              });

            const stream = yield* Stream.toReadableStreamEffect(
              response.stream.pipe(Stream.mapError(() => new GatewayError({ status: 502 }))),
            );

            return new Response(stream, {
              status: response.status,
              headers: responseHeaders(response.headers),
            });
          }),
        });
      }),
    );

  /** Alternative transport Layer is supplied through HttpClient (including fake fetch in contract tests). */
  static readonly layer = (connection: BrainConnection) =>
    BrainRelay.layerHttp(connection).pipe(
      Layer.provide(BrainRpc.layerHttp(connection)),
      Layer.provide(
        FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: "manual" })),
        ),
      ),
    );
}
