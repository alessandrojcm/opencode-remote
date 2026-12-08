import { Effect, Exit, Layer, ManagedRuntime, Stream } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { LiveSession, initialState, type Destination } from "./live.js";
import { OpenCodeTransport, type PromptContext } from "./opencode.js";
import { Markdown } from "./markdown.js";
import { sessionHref } from "./navigation.js";
import type { Form, Permission, Pty, SessionMessage } from "@opencode/client/effect";
import { modelOptions } from "./models.js";
import { SignInIdentity } from "./identity.js";
import { TerminalSessions } from "./terminal.js";
import { createTerminalController } from "./terminal-controller.svelte.js";

// effect-boundary: Svelte's reactive state and Promise-facing event handlers
export function createSessionController(
  origin: string,
  identity: Layer.Layer<SignInIdentity> = SignInIdentity.layer,
  http: Layer.Layer<HttpClient.HttpClient> = FetchHttpClient.layer,
) {
  const transport = Layer.unwrap(
    Effect.gen(function* () {
      const signIn = yield* SignInIdentity;

      return OpenCodeTransport.layer(`${origin}/api/oc`, yield* signIn.id);
    }),
  ).pipe(Layer.provide(identity));

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Markdown.layer,
      transport.pipe(Layer.provide(http)),
      TerminalSessions.layer(origin).pipe(Layer.provide(transport), Layer.provide(http)),
      LiveSession.layer.pipe(Layer.provide(transport), Layer.provide(http)),
    ),
  );

  let state = $state.raw(initialState);
  let destination = $state.raw<Destination>({ directory: "" });
  let revertRevision = $state(0);
  let revertKey = "";

  const observer = runtime.runFork(
    Effect.flatMap(LiveSession, (live) =>
      Stream.runForEach(live.changes, (value) =>
        Effect.sync(() => {
          const nextKey = value.session?.revert
            ? JSON.stringify([
                value.directory,
                value.session.id,
                value.session.revert,
                value.revertEventRevision,
              ])
            : "";

          if (nextKey !== revertKey || (nextKey && value.connection !== state.connection)) {
            revertRevision++;
            revertKey = nextKey;
          }

          state = value;

          if (value.session)
            destination = { directory: value.directory, sessionID: value.session?.id };
          else if (value.directory && !destination.directory)
            destination = { directory: value.directory };
        }),
      ),
    ).pipe(
      Effect.catchCause(() =>
        Effect.sync(() => {
          state = {
            ...initialState,
            connection: "error",
            error: "Cannot start the app. Allow site storage and reload.",
          };
        }),
      ),
    ),
  );

  const open = (target: Destination) => {
    destination = target;

    return runtime.runPromiseExit(Effect.flatMap(LiveSession, (live) => live.open(target)));
  };

  const visible = (value: boolean) =>
    runtime.runPromiseExit(Effect.flatMap(LiveSession, (live) => live.visible(value)));

  const command = (effect: Effect.Effect<boolean, never, LiveSession>) =>
    runtime.runPromiseExit(effect).then((exit) => Exit.isSuccess(exit) && exit.value);

  return {
    terminal: (
      directory: string,
      output: (text: string) => void,
      connected: () => void,
      existing?: Pty.ID,
    ) =>
      createTerminalController(
        (emit) =>
          runtime.runPromise(
            Effect.flatMap(TerminalSessions, (service) => service.open(directory, emit, existing)),
          ),
        (effect) => runtime.runPromise(effect),
        output,
        connected,
      ),
    terminals: (directory: string) =>
      runtime.runPromise(Effect.flatMap(TerminalSessions, (service) => service.list(directory))),
    removeTerminal: (directory: string, id: Pty.ID) =>
      runtime.runPromise(
        Effect.flatMap(TerminalSessions, (service) => service.remove(directory, id)),
      ),
    get state() {
      return state;
    },
    get revertRevision() {
      return revertRevision;
    },
    get signInHref() {
      return `/auth/login?returnTo=${encodeURIComponent(sessionHref(destination))}`;
    },
    get href() {
      return sessionHref(destination);
    },
    files: (directory: string, path: string) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.files(directory, path))),
    findFiles: (directory: string, query: string) =>
      runtime.runPromise(
        Effect.flatMap(OpenCodeTransport, (api) => api.findFiles(directory, query)),
      ),
    readFile: (directory: string, path: string) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.readFile(directory, path))),
    changes: (directory: string) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.changes(directory))),
    status: (directory: string) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.status(directory))),
    diff: (directory: string, sessionID: NonNullable<typeof state.session>["id"]) =>
      runtime.runPromise(
        Effect.flatMap(OpenCodeTransport, (api) => api.diff(directory, sessionID)),
      ),
    revert: async (
      directory: string,
      sessionID: NonNullable<typeof state.session>["id"],
      messageID: SessionMessage.ID,
    ) => {
      const result = await runtime.runPromise(
        Effect.flatMap(OpenCodeTransport, (api) => api.revert(directory, sessionID, messageID)),
      );

      revertRevision++;

      await runtime.runPromise(Effect.flatMap(LiveSession, (live) => live.refresh));

      return result;
    },
    clearRevert: async (directory: string, sessionID: NonNullable<typeof state.session>["id"]) => {
      await runtime.runPromise(
        Effect.flatMap(OpenCodeTransport, (api) => api.clearRevert(directory, sessionID)),
      );
      revertRevision++;
      await runtime.runPromise(Effect.flatMap(LiveSession, (live) => live.refresh));
    },
    createPty: (directory: string) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.createPty(directory))),
    resizePty: (directory: string, id: Pty.ID, rows: number, cols: number) =>
      runtime.runPromise(
        Effect.flatMap(OpenCodeTransport, (api) => api.resizePty(directory, id, rows, cols)),
      ),
    removePty: (directory: string, id: Pty.ID) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.removePty(directory, id))),
    ptyToken: (directory: string, id: Pty.ID) =>
      runtime.runPromise(Effect.flatMap(OpenCodeTransport, (api) => api.ptyToken(directory, id))),
    open,
    visible,
    mount: (target: Destination) => {
      const visibility = () => {
        void visible(document.visibilityState === "visible");
      };

      const hidden = () => {
        void visible(false);
      };

      const start = runtime.runPromiseExit(
        Effect.flatMap(LiveSession, (live) =>
          live
            .visible(document.visibilityState === "visible")
            .pipe(Effect.andThen(live.open(target))),
        ),
      );

      destination = target;
      void start;
      document.addEventListener("visibilitychange", visibility);
      window.addEventListener("pagehide", hidden);
      window.addEventListener("pageshow", visibility);

      return () => {
        document.removeEventListener("visibilitychange", visibility);
        window.removeEventListener("pagehide", hidden);
        window.removeEventListener("pageshow", visibility);
        void visible(false);
      };
    },
    refresh: () => runtime.runPromiseExit(Effect.flatMap(LiveSession, (live) => live.refresh)),
    markdown: (text: string) =>
      runtime
        .runPromiseExit(Effect.flatMap(Markdown, (markdown) => markdown.render(text)))
        .then((exit) => (Exit.isSuccess(exit) ? exit.value : "")),
    permission: (id: Permission.ID, decision: Permission.Reply) =>
      command(Effect.flatMap(LiveSession, (live) => live.permission(id, decision))),
    answer: (id: Form.ID, answer: Form.Answer) =>
      command(Effect.flatMap(LiveSession, (live) => live.answer(id, answer))),
    create: () => command(Effect.flatMap(LiveSession, (live) => live.create)),
    selectAgent: (id: string) =>
      command(
        Effect.flatMap(LiveSession, (live) => {
          const agent = state.agents.find(
            (agent) => agent.id === id && !agent.hidden && agent.mode !== "subagent",
          );

          return agent ? live.agent(agent.id) : Effect.succeed(false);
        }),
      ),
    selectModel: (key: string) =>
      command(
        Effect.flatMap(LiveSession, (live) => {
          const choice = modelOptions(state.models).find((choice) => choice.key === key);

          return choice ? live.model(choice.ref) : Effect.succeed(false);
        }),
      ),
    runCommand: (
      name: string,
      text: string,
      paths: readonly string[] = [],
      context?: PromptContext,
    ) =>
      command(Effect.flatMap(LiveSession, (live) => live.runCommand(name, text, paths, context))),
    compact: () => command(Effect.flatMap(LiveSession, (live) => live.compact)),
    shell: (text: string) => command(Effect.flatMap(LiveSession, (live) => live.shell(text))),
    send: (text: string, paths: readonly string[] = [], context?: PromptContext) =>
      runtime
        .runPromiseExit(Effect.flatMap(LiveSession, (live) => live.send(text, paths, context)))
        .then((exit) => Exit.isSuccess(exit) && exit.value),
    interrupt: () =>
      runtime
        .runPromiseExit(Effect.flatMap(LiveSession, (live) => live.interrupt))
        .then((exit) => Exit.isSuccess(exit) && exit.value),
    dispose: async () => {
      observer.interruptUnsafe();
      await runtime.dispose();
    },
  };
}

export type SessionController = ReturnType<typeof createSessionController>;
