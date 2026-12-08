import {
  AbsolutePath,
  ClientError,
  OpenCode,
  Session,
  type Agent,
  type Command,
  type Skill,
  type Form,
  type FileSystem,
  type Model,
  type OpenCodeEvent,
  type Permission,
  type Project,
  type Pty,
  type SessionMessage,
} from "@opencode/client/effect";
import type {
  SessionActiveOutput,
  SessionListOutput,
  SessionDiffOutput,
  VcsStatusOutput,
  SessionPromptInput,
} from "@opencode/client/effect/api";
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

export type PromptContext = Pick<SessionPromptInput, "skills" | "agents" | "files">;

export interface OpenCodeTransportInterface {
  readonly files: (
    directory: string,
    path: string,
  ) => Effect.Effect<readonly FileSystem.Entry[], ApiError>;
  readonly findFiles: (
    directory: string,
    query: string,
  ) => Effect.Effect<readonly FileSystem.Entry[], ApiError>;
  readonly readFile: (directory: string, path: string) => Effect.Effect<string, ApiError>;
  readonly changes: (directory: string) => Effect.Effect<SessionDiffOutput, ApiError>;
  readonly status: (directory: string) => Effect.Effect<VcsStatusOutput["data"], ApiError>;
  readonly diff: (
    directory: string,
    sessionID: Session.ID,
  ) => Effect.Effect<SessionDiffOutput, ApiError>;
  readonly revert: (
    directory: string,
    sessionID: Session.ID,
    messageID: SessionMessage.ID,
  ) => Effect.Effect<Session.Revert, ApiError>;
  readonly clearRevert: (directory: string, sessionID: Session.ID) => Effect.Effect<void, ApiError>;
  readonly createPty: (directory: string, title?: string) => Effect.Effect<Pty.Info, ApiError>;
  readonly listPtys: (directory: string) => Effect.Effect<readonly Pty.Info[], ApiError>;
  readonly resizePty: (
    directory: string,
    ptyID: Pty.ID,
    rows: number,
    cols: number,
  ) => Effect.Effect<void, ApiError>;
  readonly removePty: (directory: string, ptyID: Pty.ID) => Effect.Effect<void, ApiError>;
  readonly ptyToken: (directory: string, ptyID: Pty.ID) => Effect.Effect<string, ApiError>;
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
    paths: readonly string[],
    context?: PromptContext,
  ) => Effect.Effect<void, ApiError>;
  readonly runCommand: (
    directory: string,
    sessionID: Session.ID,
    name: string,
    text: string,
    paths: readonly string[],
    context?: PromptContext,
  ) => Effect.Effect<void, ApiError>;
  readonly compact: (directory: string, sessionID: Session.ID) => Effect.Effect<void, ApiError>;
  readonly shell: (
    directory: string,
    sessionID: Session.ID,
    command: string,
  ) => Effect.Effect<void, ApiError>;
  readonly interrupt: (directory: string, sessionID: Session.ID) => Effect.Effect<void, ApiError>;
  readonly info: Effect.Effect<string, ApiError>;
  readonly projects: Effect.Effect<readonly Project.Info[], ApiError>;
  readonly active: Effect.Effect<SessionActiveOutput, ApiError>;
  readonly catalog: (directory: string) => Effect.Effect<
    {
      readonly models: readonly Model.Info[];
      readonly agents: readonly Agent.Info[];
      readonly commands: readonly Command.Info[];
      readonly skills: readonly Skill.Info[];
    },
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

        const attachments = (
          directory: string,
          paths: readonly string[],
          context?: PromptContext,
        ) => ({
          ...context,
          files: [
            ...paths.map((path) => ({
              uri: `file://${`${directory}/${path}`.split("/").map(encodeURIComponent).join("/")}`,
              name: path,
            })),
            ...(context?.files ?? []),
          ],
        });

        return OpenCodeTransport.of({
          files: (directory, path) =>
            at(directory, client.file.list({ path })).pipe(Effect.map((result) => result.data)),
          findFiles: (directory, query) =>
            at(
              directory,
              query.trim()
                ? client.file.find({ query, type: "file", limit: 50 })
                : client.file.list({ path: "." }),
            ).pipe(Effect.map((result) => result.data)),
          readFile: (directory, path) =>
            at(
              directory,
              scoped
                .execute(
                  HttpClientRequest.get(
                    `${baseUrl}/api/fs/read/${path.split("/").map(encodeURIComponent).join("/")}`,
                  ),
                )
                .pipe(Effect.flatMap((response) => response.text)),
            ),
          changes: (directory) =>
            at(directory, client.vcs.diff({ mode: "working" })).pipe(
              Effect.map((result) => result.data),
            ),
          status: (directory) =>
            at(directory, client.vcs.status()).pipe(Effect.map((result) => result.data)),
          diff: (directory, sessionID) => at(directory, client.session.diff({ sessionID })),
          // The pinned Effect client serializes the optional `files` as null. The gateway
          // rejects that shape; omit it so OpenCode uses its default file restoration.
          revert: (directory, sessionID, messageID) =>
            at(
              directory,
              scoped
                .execute(
                  HttpClientRequest.post(
                    `${baseUrl}/api/session/${encodeURIComponent(sessionID)}/revert/stage`,
                  ).pipe(HttpClientRequest.bodyJsonUnsafe({ messageID })),
                )
                .pipe(
                  Effect.flatMap((response) => response.json),
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(Schema.Struct({ data: Session.Revert })),
                  ),
                  Effect.map((result) => result.data),
                ),
            ),
          clearRevert: (directory, sessionID) =>
            at(directory, client.session.revert.clear({ sessionID })),
          createPty: (directory, title) =>
            at(directory, client.pty.create({ cwd: directory, title })).pipe(
              Effect.map((result) => result.data),
            ),
          listPtys: (directory) =>
            at(directory, client.pty.list()).pipe(Effect.map((result) => result.data)),
          resizePty: (directory, ptyID, rows, cols) =>
            at(directory, client.pty.update({ ptyID, size: { rows, cols } })).pipe(Effect.asVoid),
          removePty: (directory, ptyID) => at(directory, client.pty.remove({ ptyID })),
          ptyToken: (directory, ptyID) =>
            at(directory, client.pty.connect.token({ ptyID, "x-opencode-ticket": "1" })).pipe(
              Effect.map((result) => result.data.ticket),
            ),
          info: client.server.info().pipe(
            Effect.map((info) => info.version),
            Effect.timeout(30_000),
            Effect.mapError(apiError),
          ),
          projects: client.project.list().pipe(Effect.timeout(30_000), Effect.mapError(apiError)),
          active: client.session.active().pipe(Effect.timeout(30_000), Effect.mapError(apiError)),
          catalog: Effect.fn("OpenCodeTransport.catalog")(function* (directory) {
            const [models, agents, commands, skills] = yield* Effect.all(
              [
                at(directory, client.model.list()),
                at(directory, client.agent.list()),
                at(directory, client.command.list()),
                at(directory, client.skill.list()),
              ],
              { concurrency: 4 },
            );

            return {
              models: models.data,
              agents: agents.data,
              commands: commands.data,
              skills: skills.data,
            };
          }),
          // The pinned Effect client serializes the optional `id` and `parentID` as null, which
          // the gateway's deny-by-default `session.create` body allowlist rejects. Send only the
          // selected Location, as for `revert`; OpenCode assigns the ID and a root Session.
          create: (directory) =>
            Schema.decodeUnknownEffect(AbsolutePath)(directory).pipe(
              Effect.flatMap((path) =>
                at(
                  directory,
                  scoped
                    .execute(
                      HttpClientRequest.post(`${baseUrl}/api/session`).pipe(
                        HttpClientRequest.bodyJsonUnsafe({ location: { directory: path } }),
                      ),
                    )
                    .pipe(
                      Effect.flatMap((response) => response.json),
                      Effect.flatMap(
                        Schema.decodeUnknownEffect(Schema.Struct({ data: Session.Info })),
                      ),
                      Effect.map((result) => result.data),
                    ),
                ),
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
          send: (directory, sessionID, text, paths, context) =>
            at(
              directory,
              client.session.prompt({
                sessionID,
                text,
                ...attachments(directory, paths, context),
              }),
            ).pipe(Effect.asVoid),
          runCommand: (directory, sessionID, name, text, paths, context) =>
            at(
              directory,
              client.session.command({
                sessionID,
                name,
                text,
                ...attachments(directory, paths, context),
              }),
            ),
          compact: (directory, sessionID) =>
            at(directory, client.session.compact({ sessionID })).pipe(Effect.asVoid),
          shell: (directory, sessionID, command) =>
            at(directory, client.session.shell({ sessionID, command })),
          interrupt: (directory, sessionID) =>
            at(directory, client.session.interrupt({ sessionID })).pipe(Effect.asVoid),
        });
      }),
    );
  }
}
