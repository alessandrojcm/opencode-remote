import { Effect, Exit, Layer, ManagedRuntime, Stream } from "effect";
import { FetchHttpClient, type HttpClient } from "effect/http";
import { LiveSession, initialState, type Destination } from "./live.js";
import { OpenCodeTransport } from "./opencode.js";
import { Markdown } from "./markdown.js";
import { sessionHref } from "./navigation.js";
import type { Form, Permission } from "@opencode/client/effect";
import { modelOptions } from "./models.js";
import { SignInIdentity } from "./identity.js";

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
    Layer.merge(
      Markdown.layer,
      LiveSession.layer.pipe(Layer.provide(transport), Layer.provide(http)),
    ),
  );

  let state = $state.raw(initialState);
  let destination = $state.raw<Destination>({ directory: "" });

  const observer = runtime.runFork(
    Effect.flatMap(LiveSession, (live) =>
      Stream.runForEach(live.changes, (value) =>
        Effect.sync(() => {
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
    get state() {
      return state;
    },
    get signInHref() {
      return `/auth/login?returnTo=${encodeURIComponent(sessionHref(destination))}`;
    },
    get href() {
      return sessionHref(destination);
    },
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
    send: (text: string) =>
      runtime
        .runPromiseExit(Effect.flatMap(LiveSession, (live) => live.send(text)))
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
