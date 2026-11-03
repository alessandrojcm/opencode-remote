import { Context, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import {
  BrainGatewayRpc,
  BrainConfigRpc,
  BrainSecretsRpc,
  BrainTaskRpc,
  isCanonicalDirectory,
  privateSpriteOrigin,
} from "@remote-opencode/contracts";
import { OpenCode } from "@opencode/client/effect";
import { Pty } from "@opencode/schema/pty";
import { PromptInput } from "@opencode/schema/prompt-input";
import { Session } from "@opencode/schema/session";
import { Shell } from "@opencode/schema/shell";
import { BrainRpc, authenticateBrain, brainAuthToken, type BrainConnection } from "./brain-rpc.ts";
import { manualRedirectHttpClient } from "./http.ts";
import { gatewayRoute, relativeFile, type GatewayMatch } from "./gateway-policy.ts";

export class GatewayError extends Schema.TaggedError<GatewayError>()("GatewayError", {
  status: Schema.Number,
}) {}

export interface BrainRelayInterface {
  readonly relay: (request: Request) => Effect.Effect<Response, GatewayError>;
}

/** The documented marker for which Cloudflare Access answers an expired session with 401. */
export const FETCH_MARKER = "XMLHttpRequest";

const reject = (status: number) => new GatewayError({ status });

const noStore = { "Cache-Control": "no-store" } as const;

type Body = Readonly<Record<string, Schema.Json>>;

type OpenCodeClient = Effect.Success<ReturnType<typeof OpenCode.make>>;

/**
 * Bound JSON before decoding so prompts cannot make the Worker buffer an unbounded body. A
 * deployed Worker sees a bodyless mutation as a zero-byte stream rather than a null body, so
 * emptiness is decided from the bytes read; only a non-empty body must be `application/json`.
 */
const readBody = Effect.fn("BrainRelay.readBody")(function* (request: Request) {
  if (!request.body) return {};
  const decoder = new TextDecoder();

  const { size, text } = yield* Stream.fromReadableStream({
    evaluate: () => request.body!,
    onError: () => reject(400),
  }).pipe(
    Stream.runFoldEffect(
      () => ({ size: 0, text: "" }),
      (state, chunk) => {
        const size = state.size + chunk.byteLength;

        return size > 1_048_576
          ? Effect.fail(reject(413))
          : Effect.succeed({ size, text: state.text + decoder.decode(chunk, { stream: true }) });
      },
    ),
  );

  if (size === 0) return {};

  if (!request.headers.get("Content-Type")?.toLowerCase().startsWith("application/json"))
    return yield* reject(400);

  return yield* Schema.decodeUnknownEffect(
    Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)),
  )(text + decoder.decode()).pipe(Effect.mapError(() => reject(400)));
});

/** Same-origin `Origin`, or the fetch marker for mutations; WebSockets always need `Origin`. */
const refuseCrossSite = Effect.fn("BrainRelay.refuseCrossSite")(function* (
  request: Request,
  url: URL,
) {
  const origin = request.headers.get("Origin");
  const websocket = request.headers.get("Upgrade")?.toLowerCase() === "websocket";
  const mutation = !["GET", "HEAD"].includes(request.method);

  if (
    (origin && origin !== url.origin) ||
    (websocket && origin !== url.origin) ||
    (mutation && !origin && request.headers.get("X-Requested-With") !== FETCH_MARKER)
  )
    return yield* reject(403);
});

/** The admitted route, its upgrade requirement and exactly one value for each allowed query key. */
const admit = Effect.fn("BrainRelay.admit")(function* (request: Request, url: URL, path: string) {
  const match = gatewayRoute(request.method, path);

  if (!match) return yield* reject(404);
  const websocket = request.headers.get("Upgrade")?.toLowerCase() === "websocket";

  if (websocket && !match.route.websocket) return yield* reject(404);

  if (match.route.websocket && !websocket) return yield* reject(426);

  if (
    [...url.searchParams.keys()].some(
      (key) => !match.route.query.includes(key) || url.searchParams.getAll(key).length !== 1,
    )
  )
    return yield* reject(400);

  return match;
});

/** Files and Changes paths must stay inside the Working copy. */
const checkRelativePaths = Effect.fn("BrainRelay.checkRelativePaths")(function* (
  { route, params }: GatewayMatch,
  url: URL,
) {
  if (route.operation === "fs.list" && !relativeFile(url.searchParams.get("path") ?? "."))
    return yield* reject(403);

  if (route.operation === "fs.read") {
    const file = yield* Effect.try({
      try: () => decodeURIComponent(params.file ?? ""),
      catch: () => reject(400),
    });

    if (!relativeFile(file)) return yield* reject(403);
  }
});

/** Only inline data or a canonical local `file:` URI inside the selected Working copy. */
const checkAttachments = Effect.fn("BrainRelay.checkAttachments")(function* (
  files: Schema.Json,
  directory: string,
) {
  const attachments = yield* Schema.decodeUnknownEffect(Schema.Array(PromptInput.FileAttachment))(
    files,
  ).pipe(Effect.mapError(() => reject(400)));

  for (const attachment of attachments) {
    if (attachment.uri.startsWith("data:")) continue;
    const url = URL.parse(attachment.uri);

    if (!url || url.protocol !== "file:" || !["", "localhost"].includes(url.hostname))
      return yield* reject(403);

    const file = yield* Effect.try({
      try: () => decodeURIComponent(url.pathname),
      catch: () => reject(403),
    });

    if (!isCanonicalDirectory(file) || (file !== directory && !file.startsWith(`${directory}/`)))
      return yield* reject(403);
  }
});

/**
 * The body the Brain receives: only the route's keys, never another execution directory, and
 * with the selected Working copy pinned where OpenCode would otherwise choose a Location or cwd.
 */
const projectBody = Effect.fn("BrainRelay.projectBody")(function* (
  { route }: GatewayMatch,
  request: Request,
  directory: string,
) {
  if (["GET", "HEAD"].includes(request.method)) return undefined;
  const body: Body = yield* readBody(request);

  if (
    Object.keys(body).some((key) => !route.body.includes(key)) ||
    (body.cwd !== undefined && body.cwd !== directory)
  )
    return yield* reject(403);

  switch (route.operation) {
    case "session.create": {
      if (body.location !== undefined) {
        const location = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ directory: Schema.String }),
          { onExcessProperty: "error" },
        )(body.location).pipe(Effect.mapError(() => reject(403)));

        if (location.directory !== directory) return yield* reject(403);
      }

      return { ...body, location: { directory } };
    }

    case "pty.create":
      return { ...body, cwd: directory };
    case "session.revert.stage": {
      if (body.files === undefined) return body;

      const files = yield* Schema.decodeUnknownEffect(Schema.Array(Schema.String))(body.files).pipe(
        Effect.mapError(() => reject(400)),
      );

      if (!files.every(relativeFile)) return yield* reject(403);

      return body;
    }

    case "session.prompt":
    case "session.command":
      if (body.files !== undefined) yield* checkAttachments(body.files, directory);

      return body;
    default:
      return body;
  }
});

/** A continued Session listing must be scoped to exactly this directory by upstream's cursor codec. */
const checkSessionCursor = Effect.fn("BrainRelay.checkSessionCursor")(function* (
  url: URL,
  directory: string,
) {
  const cursor = url.searchParams.get("cursor");

  if (cursor === null) return;
  const filter = yield* Session.ListCursor.parse(cursor).pipe(Effect.mapError(() => reject(400)));

  if (!("directory" in filter) || filter.directory !== directory) return yield* reject(403);
});

const json = <A extends object>(value: A) => Response.json(value, { headers: noStore });

const responseHeaders = (headers: Readonly<Record<string, string>>) => {
  const result = new Headers(noStore);

  if (headers["content-type"]) result.set("Content-Type", headers["content-type"]);

  return result;
};

/** Authenticated, non-redirecting, streaming Brain transport behind an independent route policy. */
export class BrainRelay extends Context.Service<BrainRelay, BrainRelayInterface>()(
  "@remote-opencode/BrainRelay",
) {
  static readonly layerHttp = (connection: BrainConnection) =>
    Layer.effect(
      BrainRelay,
      Effect.gen(function* () {
        const http = (yield* HttpClient.HttpClient).pipe(authenticateBrain(connection));
        const brain = yield* BrainRpc;
        const fetch = yield* FetchHttpClient.Fetch;

        /** One typed OpenCode call; upstream errors never surface their authenticated URL. */
        const opencode = Effect.fn("BrainRelay.opencode")(
          function* <A, E>(origin: URL, call: (client: OpenCodeClient) => Effect.Effect<A, E>) {
            const client = yield* OpenCode.make({ baseUrl: origin.origin });

            return yield* call(client);
          },
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.mapError(() => reject(502)),
        );

        // Later feature tickets must add each named method deliberately; contracts never grant access.
        const relayBrainRpc = Effect.fn("BrainRelay.brainRpc")(function* (
          request: Request,
          url: URL,
        ) {
          if (request.method !== "POST" || url.search) return yield* reject(404);

          if (
            ![
              "/api/brain/brain.task/holds",
              "/api/brain/brain.config/status",
              "/api/brain/brain.config/recoveryStatus",
              "/api/brain/brain.config/confirmRecovery",
              "/api/brain/brain.config/attach",
              "/api/brain/brain.config/sync",
              "/api/brain/brain.config/blueprints",
              "/api/brain/brain.config/customizations",
              "/api/brain/brain.secrets/list",
              "/api/brain/brain.secrets/set",
              "/api/brain/brain.secrets/remove",
              "/api/brain/brain.secrets/tokenStatus",
              "/api/brain/brain.secrets/replaceToken",
            ].includes(url.pathname)
          )
            return yield* reject(404);

          const body = yield* readBody(request);

          const input = yield* Schema.decodeUnknownEffect(
            Schema.Record(Schema.String, Schema.Json),
          )(body.input).pipe(Effect.mapError(() => reject(400)));

          const allowed = url.pathname.endsWith("/confirmRecovery")
            ? ["bootId", "revisions", "acknowledged"]
            : url.pathname.endsWith("/replaceToken")
              ? ["value", "expiresAt"]
              : url.pathname.endsWith("/set")
                ? ["directory", "name", "value"]
                : url.pathname.endsWith("/remove")
                  ? ["directory", "name"]
                  : url.pathname === "/api/brain/brain.secrets/list"
                    ? ["directory"]
                    : url.pathname.endsWith("/attach")
                      ? ["kind", "url"]
                      : url.pathname.endsWith("/sync")
                        ? ["kind"]
                        : [];

          if (
            Object.keys(body).some((key) => key !== "input") ||
            Object.keys(input).some((key) => !allowed.includes(key))
          )
            return yield* reject(400);

          const decode = <A, I>(schema: Schema.Codec<A, I>) =>
            Schema.decodeUnknownEffect(Schema.Struct({ input: schema }), {
              onExcessProperty: "error",
            })(body).pipe(Effect.mapError(() => reject(400)));

          const configs = brain.client(BrainConfigRpc);
          const secrets = brain.client(BrainSecretsRpc);

          const authorizeSecretProject = Effect.fn("BrainRelay.authorizeSecretProject")(function* (
            directory: string,
          ) {
            if (!isCanonicalDirectory(directory)) return yield* reject(403);

            const decision = yield* brain
              .client(BrainGatewayRpc)
              .authorize({ directory })
              .pipe(Effect.mapError(() => reject(502)));

            if (!decision.allowed) return yield* reject(403);
          });

          let output;

          switch (url.pathname) {
            case "/api/brain/brain.config/recoveryStatus": {
              const envelope = yield* decode(BrainConfigRpc.methods.recoveryStatus.input);
              output = yield* configs
                .recoveryStatus(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/confirmRecovery": {
              const envelope = yield* decode(BrainConfigRpc.methods.confirmRecovery.input);
              output = yield* configs
                .confirmRecovery(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.task/holds": {
              const envelope = yield* decode(BrainTaskRpc.methods.holds.input);
              output = yield* brain
                .client(BrainTaskRpc)
                .holds(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/status": {
              const envelope = yield* decode(BrainConfigRpc.methods.status.input);
              output = yield* configs
                .status(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/attach": {
              const envelope = yield* decode(BrainConfigRpc.methods.attach.input);

              if (
                !/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(
                  envelope.input.url,
                )
              )
                return yield* reject(400);
              output = yield* configs
                .attach(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/sync": {
              const envelope = yield* decode(BrainConfigRpc.methods.sync.input);
              output = yield* configs.sync(envelope.input).pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/blueprints": {
              const envelope = yield* decode(BrainConfigRpc.methods.blueprints.input);
              output = yield* configs
                .blueprints(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.config/customizations": {
              const envelope = yield* decode(BrainConfigRpc.methods.customizations.input);
              output = yield* configs
                .customizations(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.secrets/list": {
              const envelope = yield* decode(BrainSecretsRpc.methods.list.input);
              yield* authorizeSecretProject(envelope.input.directory);
              output = yield* secrets.list(envelope.input).pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.secrets/set": {
              const envelope = yield* decode(BrainSecretsRpc.methods.set.input);
              yield* authorizeSecretProject(envelope.input.directory);
              output = yield* secrets.set(envelope.input).pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.secrets/remove": {
              const envelope = yield* decode(BrainSecretsRpc.methods.remove.input);
              yield* authorizeSecretProject(envelope.input.directory);
              output = yield* secrets
                .remove(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.secrets/tokenStatus": {
              const envelope = yield* decode(BrainSecretsRpc.methods.tokenStatus.input);
              output = yield* secrets
                .tokenStatus(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            case "/api/brain/brain.secrets/replaceToken": {
              const envelope = yield* decode(BrainSecretsRpc.methods.replaceToken.input);
              output = yield* secrets
                .replaceToken(envelope.input)
                .pipe(Effect.mapError(() => reject(502)));
              break;
            }

            default:
              return yield* reject(404);
          }

          return json({ output });
        });

        /** The selected Working copy, after the Brain confirms its route (and Session Location). */
        const authorize = Effect.fn("BrainRelay.authorize")(function* (
          { route, params }: GatewayMatch,
          url: URL,
        ) {
          if (route.scope === "global") return "";
          const directory = url.searchParams.get("location[directory]") ?? "";

          if (!isCanonicalDirectory(directory)) return yield* reject(403);

          // Fail closed: a Session route without its ID must never be authorized as a Project one.
          if (route.scope === "session" && !params.sessionID) return yield* reject(403);

          const decision = yield* brain
            .client(BrainGatewayRpc)
            .authorize(
              route.scope === "session"
                ? { directory, sessionID: params.sessionID }
                : { directory },
            )
            .pipe(Effect.mapError(() => reject(502)));

          if (!decision.allowed) return yield* reject(403);

          return directory;
        });

        /**
         * Handles that a Project Location can hold but that may run elsewhere (a Session's tool can
         * pick another cwd) are only exposed when they run in exactly this Working copy.
         */
        const ownedPty = Effect.fn("BrainRelay.ownedPty")(function* (
          origin: URL,
          id: string | undefined,
          directory: string,
        ) {
          const ptyID = yield* Schema.decodeUnknownEffect(Pty.ID)(id).pipe(
            Effect.mapError(() => reject(400)),
          );

          const info = yield* opencode(origin, (client) =>
            client.pty.get({ ptyID, location: { directory } }),
          );

          if (info.data.cwd !== directory) return yield* reject(403);

          return info;
        });

        const ownedShell = Effect.fn("BrainRelay.ownedShell")(function* (
          origin: URL,
          id: string | undefined,
          directory: string,
        ) {
          const shellID = yield* Schema.decodeUnknownEffect(Shell.ID)(id).pipe(
            Effect.mapError(() => reject(400)),
          );

          const info = yield* opencode(origin, (client) =>
            client.shell.get({ id: shellID, location: { directory } }),
          );

          if (info.data.cwd !== directory) return yield* reject(403);

          return info;
        });

        /** Answers reads of owned handles here; returns nothing when the request is to be forwarded. */
        const handleOwnership = Effect.fn("BrainRelay.handleOwnership")(function* (
          { route, params }: GatewayMatch,
          origin: URL,
          url: URL,
          directory: string,
        ) {
          switch (route.operation) {
            case "session.list":
              yield* checkSessionCursor(url, directory);

              return undefined;
            case "pty.list": {
              const listed = yield* opencode(origin, (client) =>
                client.pty.list({ location: { directory } }),
              );

              return json({ ...listed, data: listed.data.filter((pty) => pty.cwd === directory) });
            }

            case "pty.get":
              return json(yield* ownedPty(origin, params.ptyID, directory));
            case "pty.update":
            case "pty.remove":
            case "pty.connect-token":
            case "pty.connect":
              yield* ownedPty(origin, params.ptyID, directory);

              return undefined;
            case "shell.list": {
              const listed = yield* opencode(origin, (client) =>
                client.shell.list({ location: { directory } }),
              );

              return json({
                ...listed,
                data: listed.data.filter((shell) => shell.cwd === directory),
              });
            }

            case "shell.get":
              return json(yield* ownedShell(origin, params.shellID, directory));
            case "shell.output":
              yield* Schema.decodeUnknownEffect(Shell.OutputInput)(
                Object.fromEntries(
                  route.query
                    .filter((key) => key !== "location[directory]" && url.searchParams.has(key))
                    .map((key) => [key, Number(url.searchParams.get(key))]),
                ),
              ).pipe(Effect.mapError(() => reject(400)));
              yield* ownedShell(origin, params.shellID, directory);

              return undefined;
            case "shell.remove":
              yield* ownedShell(origin, params.shellID, directory);

              return undefined;
            default:
              return undefined;
          }
        });

        /** Native `fetch` keeps the 101 response's WebSocket intact instead of buffering frames. */
        const upgrade = Effect.fn("BrainRelay.upgrade")(function* (target: URL, request: Request) {
          target.searchParams.set("auth_token", brainAuthToken(connection));

          const response = yield* Effect.tryPromise({
            try: () =>
              fetch(target, {
                headers: {
                  Upgrade: "websocket",
                  Origin: target.origin,
                  Authorization: `Bearer ${Redacted.value(connection.token)}`,
                },
                redirect: "manual",
                signal: request.signal,
              }),
            catch: () => reject(502),
          });

          if (response.status !== 101 || !response.webSocket) return yield* reject(502);

          return new Response(null, {
            status: 101,
            webSocket: response.webSocket,
            headers: noStore,
          });
        });

        /** Streams a successful response; failures keep only an actionable client status. */
        const forward = Effect.fn("BrainRelay.forward")(function* (
          { route }: GatewayMatch,
          target: URL,
          method: string,
          body: Body | undefined,
        ) {
          const response = yield* http
            .execute(
              HttpClientRequest.fromWeb(
                new Request(target, {
                  method,
                  headers:
                    route.operation === "pty.connect-token"
                      ? {
                          "Content-Type": "application/json",
                          "x-opencode-ticket": "1",
                          Origin: target.origin,
                        }
                      : { "Content-Type": "application/json" },
                  body: body ? JSON.stringify(body) : undefined,
                }),
              ),
            )
            .pipe(Effect.mapError(() => reject(502)));

          if (response.status < 200 || response.status >= 300)
            return yield* reject(
              [400, 404, 409, 413, 422, 429].includes(response.status) ? response.status : 502,
            );

          if (response.status === 204 || response.status === 205)
            return new Response(null, {
              status: response.status,
              headers: responseHeaders(response.headers),
            });

          const stream = yield* Stream.toReadableStreamEffect(
            response.stream.pipe(Stream.mapError(() => reject(502))),
          );

          return new Response(stream, {
            status: response.status,
            headers: responseHeaders(response.headers),
          });
        });

        const relayOpenCode = Effect.fn("BrainRelay.openCode")(function* (
          request: Request,
          url: URL,
        ) {
          const path = url.pathname.slice("/api/oc".length);
          const match = yield* admit(request, url, path);
          const origin = privateSpriteOrigin(connection.origin);

          if (!origin) return yield* reject(503);
          yield* checkRelativePaths(match, url);
          const directory = yield* authorize(match, url);
          const body = yield* projectBody(match, request, directory);
          const answered = yield* handleOwnership(match, origin, url, directory);

          if (answered) return answered;
          const target = new URL(path + url.search, origin);

          if (match.route.operation === "session.list")
            target.searchParams.set("directory", directory);

          return match.route.websocket
            ? yield* upgrade(target, request)
            : yield* forward(match, target, request.method, body);
        });

        return BrainRelay.of({
          relay: Effect.fn("BrainRelay.relay")(function* (request) {
            const url = new URL(request.url);
            yield* refuseCrossSite(request, url);

            if (url.pathname.startsWith("/api/brain/")) return yield* relayBrainRpc(request, url);

            if (!url.pathname.startsWith("/api/oc/")) return yield* reject(404);

            return yield* relayOpenCode(request, url);
          }),
        });
      }),
    );

  /** Alternative transport Layer is supplied through HttpClient (including fake fetch in contract tests). */
  static readonly layer = (connection: BrainConnection) =>
    BrainRelay.layerHttp(connection).pipe(
      Layer.provide(BrainRpc.layerHttp(connection)),
      Layer.provide(manualRedirectHttpClient),
    );
}
