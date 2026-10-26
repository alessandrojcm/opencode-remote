import {
  AbsolutePath,
  ClientError,
  OpenCode,
  type Agent,
  type Form,
  type Model,
  type OpenCodeEvent,
  type Permission,
  type Project,
  type Session,
  type SessionMessage,
} from "@opencode/client/effect";
import type { SessionActiveOutput, SessionListOutput } from "@opencode/client/effect/api";
import { Context, Effect, Layer, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError, HttpClientRequest } from "effect/http";

export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  status: Schema.Number,
}) {}

const apiError = <E>(error: E): ApiError => {
  const cause = Schema.is(ClientError)(error) ? error.cause : error;

  if (HttpClientError.isHttpClientError(cause)) {
    const reason = cause.reason;

    if (reason instanceof HttpClientError.StatusCodeError)
      return new ApiError({ status: reason.response.status });
  }

  return new ApiError({ status: 0 });
};

const WorkingDirectory = Context.Reference<string>("@remote-opencode/pwa/WorkingDirectory", {
  defaultValue: () => "",
});

export interface OpenCodeTransportInterface {
  readonly sessions: (directory: string) => Effect.Effect<SessionListOutput, ApiError>;
  readonly events: Stream.Stream<OpenCodeEvent, ApiError>;
  readonly session: (
    directory: string,
    sessionID: Session.ID,
  ) => Effect.Effect<Session.Info, ApiError>;
  readonly messages: (
    directory: string,
    sessionID: Session.ID,
  ) => Effect.Effect<readonly SessionMessage.Info[], ApiError>;
  readonly send: (
    directory: string,
    sessionID: Session.ID,
    text: string,
  ) => Effect.Effect<void, ApiError>;
  readonly interrupt: (directory: string, sessionID: Session.ID) => Effect.Effect<void, ApiError>;
  readonly info: Effect.Effect<string, ApiError>;
  readonly projects: Effect.Effect<readonly Project.Info[], ApiError>;
  readonly active: Effect.Effect<SessionActiveOutput, ApiError>;
  readonly catalog: (
    directory: string,
  ) => Effect.Effect<
    { readonly models: readonly Model.Info[]; readonly agents: readonly Agent.Info[] },
    ApiError
  >;
  readonly create: (directory: string) => Effect.Effect<Session.Info, ApiError>;
  readonly permissions: (
    directory: string,
    sessionID: Session.ID,
  ) => Effect.Effect<readonly Permission.Request[], ApiError>;
  readonly forms: (
    directory: string,
    sessionID: Session.ID,
  ) => Effect.Effect<readonly Form.Info[], ApiError>;
  readonly permission: (
    directory: string,
    sessionID: Session.ID,
    requestID: Permission.ID,
    decision: Permission.Reply,
  ) => Effect.Effect<void, ApiError>;
  readonly answer: (
    directory: string,
    sessionID: Session.ID,
    formID: Form.ID,
    answer: Form.Answer,
  ) => Effect.Effect<void, ApiError>;
  readonly agent: (
    directory: string,
    sessionID: Session.ID,
    agent: Agent.ID,
  ) => Effect.Effect<void, ApiError>;
  readonly model: (
    directory: string,
    sessionID: Session.ID,
    model: Model.Ref,
  ) => Effect.Effect<void, ApiError>;
}

export class OpenCodeTransport extends Context.Service<
  OpenCodeTransport,
  OpenCodeTransportInterface
>()("@remote-opencode/pwa/OpenCodeTransport") {
  static layer(baseUrl: string, signInID: string) {
    return Layer.effect(
      this,
      Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient;

        const configured = HttpClient.transformResponse(
          http,
          Effect.provideService(FetchHttpClient.RequestInit, {
            cache: "no-store",
            credentials: "same-origin",
            redirect: "manual",
          }),
        );

        const scoped = HttpClient.mapRequestEffect(
          HttpClient.filterStatusOk(configured),
          (request) =>
            Effect.gen(function* () {
              const requestDirectory = yield* WorkingDirectory;

              const withHeaders = HttpClientRequest.setHeaders(request, {
                "x-requested-with": "XMLHttpRequest",
                "x-sign-in-id": signInID,
              });

              return requestDirectory
                ? HttpClientRequest.setUrlParam(
                    withHeaders,
                    "location[directory]",
                    requestDirectory,
                  )
                : withHeaders;
            }),
        );

        const client = yield* OpenCode.make({ baseUrl }).pipe(
          Effect.provideService(HttpClient.HttpClient, scoped),
        );

        const at = <A, E>(directory: string, effect: Effect.Effect<A, E>) =>
          effect.pipe(
            Effect.provideService(WorkingDirectory, directory),
            Effect.timeout(30_000),
            Effect.mapError(apiError),
          );

        return OpenCodeTransport.of({
          info: client.server.info().pipe(
            Effect.map((info) => info.version),
            Effect.timeout(30_000),
            Effect.mapError(apiError),
          ),
          projects: client.project.list().pipe(Effect.timeout(30_000), Effect.mapError(apiError)),
          active: client.session.active().pipe(Effect.timeout(30_000), Effect.mapError(apiError)),
          catalog: Effect.fn("OpenCodeTransport.catalog")(function* (directory) {
            const [models, agents] = yield* Effect.all(
              [at(directory, client.model.list()), at(directory, client.agent.list())],
              { concurrency: 2 },
            );

            return { models: models.data, agents: agents.data };
          }),
          create: (directory) =>
            Schema.decodeUnknownEffect(AbsolutePath)(directory).pipe(
              Effect.flatMap((path) =>
                at(directory, client.session.create({ location: { directory: path } })),
              ),
              Effect.mapError(apiError),
            ),
          permissions: (directory, sessionID) =>
            at(directory, client.permission.list({ sessionID })),
          forms: (directory, sessionID) => at(directory, client.session.form.list({ sessionID })),
          permission: (directory, sessionID, requestID, decision) =>
            at(directory, client.permission.reply({ sessionID, requestID, decision })),
          answer: (directory, sessionID, formID, answer) =>
            at(directory, client.session.form.reply({ sessionID, formID, answer })),
          agent: (directory, sessionID, agent) =>
            at(directory, client.session.switchAgent({ sessionID, agent })),
          model: (directory, sessionID, model) =>
            at(directory, client.session.switchModel({ sessionID, model })),
          events: client.event.subscribe().pipe(Stream.mapError(apiError)),
          sessions: (directory) => at(directory, client.session.list()),
          session: (directory, sessionID) => at(directory, client.session.get({ sessionID })),
          messages: Effect.fn("OpenCodeTransport.messages")(function* (directory, sessionID) {
            const messages: SessionMessage.Info[] = [];
            let cursor: string | undefined;

            do {
              const page = yield* at(
                directory,
                client.message.list({
                  sessionID,
                  limit: 100,
                  ...(cursor ? { cursor } : { order: "asc" }),
                }),
              );

              messages.push(...page.data);
              cursor = page.cursor.next;
            } while (cursor);

            return messages;
          }),
          send: (directory, sessionID, text) =>
            at(directory, client.session.prompt({ sessionID, text })).pipe(Effect.asVoid),
          interrupt: (directory, sessionID) =>
            at(directory, client.session.interrupt({ sessionID })).pipe(Effect.asVoid),
        });
      }),
    );
  }
}
