import {
  Session,
  type Agent,
  type Command,
  type Skill,
  type Form,
  type Model,
  type OpenCodeEvent,
  type Permission,
  type Project,
  type SessionMessage,
} from "@opencode/client/effect";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Queue,
  Ref,
  Result,
  Schema,
  Scope,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { ApiError, OpenCodeTransport, type PromptContext } from "./opencode.js";
import { patchText } from "./events.js";

export interface Destination {
  readonly directory: string;
  readonly sessionID?: string;
}

export interface SessionState {
  readonly revertEventRevision: number;
  readonly connection: "loading" | "live" | "reconnecting" | "hidden" | "signed-out" | "error";
  readonly session?: Session.Info;
  readonly messages: readonly SessionMessage.Info[];
  readonly error?: string;
  readonly pending: boolean;
  readonly waking: boolean;
  readonly directory: string;
  readonly projects: readonly Project.Info[];
  readonly sessions: readonly Session.Info[];
  readonly models: readonly Model.Info[];
  readonly agents: readonly Agent.Info[];
  readonly commands: readonly Command.Info[];
  readonly skills: readonly Skill.Info[];
  readonly permissions: readonly Permission.Request[];
  readonly forms: readonly Form.Info[];
  readonly running: boolean;
  readonly version?: string;
}

export const initialState: SessionState = {
  revertEventRevision: 0,
  connection: "loading",
  session: undefined,
  error: undefined,
  version: undefined,
  messages: [],
  pending: false,
  waking: false,
  directory: "",
  projects: [],
  sessions: [],
  models: [],
  agents: [],
  commands: [],
  skills: [],
  permissions: [],
  forms: [],
  running: false,
};

function belongsTo(event: OpenCodeEvent, state: SessionState, target: Destination) {
  if (event.type === "server.connected") return true;
  const directory = state.directory || target.directory;
  const sessionID = state.session?.id ?? target.sessionID;

  if (directory && event.location && event.location.directory !== directory) return false;

  if (
    [
      "command.updated",
      "skill.updated",
      "agent.updated",
      "model.updated",
      "config.updated",
    ].includes(event.type)
  )
    return true;

  if (event.type === "form.created") return !sessionID || event.data.form.sessionID === sessionID;

  return "sessionID" in event.data && (!sessionID || event.data.sessionID === sessionID);
}

export interface LiveSessionInterface {
  readonly state: Effect.Effect<SessionState>;
  readonly changes: Stream.Stream<SessionState>;
  readonly open: (destination: Destination) => Effect.Effect<void>;
  readonly send: (
    text: string,
    paths?: readonly string[],
    context?: PromptContext,
  ) => Effect.Effect<boolean>;
  readonly runCommand: (
    name: string,
    text: string,
    paths?: readonly string[],
    context?: PromptContext,
  ) => Effect.Effect<boolean>;
  readonly compact: Effect.Effect<boolean>;
  readonly shell: (command: string) => Effect.Effect<boolean>;
  readonly interrupt: Effect.Effect<boolean>;
  readonly visible: (visible: boolean) => Effect.Effect<void>;
  readonly refresh: Effect.Effect<void>;
  readonly create: Effect.Effect<boolean>;
  readonly permission: (id: Permission.ID, decision: Permission.Reply) => Effect.Effect<boolean>;
  readonly answer: (id: Form.ID, answer: Form.Answer) => Effect.Effect<boolean>;
  readonly agent: (agent: Agent.ID) => Effect.Effect<boolean>;
  readonly model: (model: Model.Ref) => Effect.Effect<boolean>;
}

export class LiveSession extends Context.Service<LiveSession, LiveSessionInterface>()(
  "@remote-opencode/pwa/LiveSession",
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const transport = yield* OpenCodeTransport;
      const scope = yield* Scope.Scope;
      const state = yield* SubscriptionRef.make(initialState);
      const destination = yield* Ref.make<Destination | undefined>(undefined);
      const visible = yield* Ref.make(true);
      const running = yield* Ref.make<Fiber.Fiber<void> | undefined>(undefined);
      const refreshQueue = yield* Ref.make<Queue.Queue<void> | undefined>(undefined);
      const expired = yield* Deferred.make<void>();
      const lock = yield* Semaphore.make(1);

      const update = (patch: Partial<SessionState>) =>
        SubscriptionRef.update(state, (current) =>
          current.connection === "signed-out" ? current : { ...current, ...patch },
        );

      const failed = Effect.fn("LiveSession.failed")(function* (error: ApiError) {
        if (error.status === 401)
          yield* SubscriptionRef.set<SessionState>(state, {
            ...initialState,
            connection: "signed-out",
          });
        else
          yield* update({
            connection: "error",
            error:
              error.status === 403
                ? "This Working copy is not available. Choose another Project."
                : "Request failed. Try again.",
          });

        if (error.status === 401) yield* Deferred.succeed(expired, undefined);
      });

      const requestRefresh = Effect.gen(function* () {
        const queue = yield* Ref.get(refreshQueue);

        if (queue) yield* Queue.offer(queue, undefined);
      });

      const withWaking = <A, E>(effect: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const timer = yield* Effect.sleep(1000).pipe(
            Effect.andThen(update({ waking: true })),
            Effect.forkChild,
          );

          return yield* effect.pipe(
            Effect.ensuring(Fiber.interrupt(timer).pipe(Effect.andThen(update({ waking: false })))),
          );
        });

      const refresh = Effect.fn("LiveSession.refresh")(function* (target: Destination) {
        const version = yield* transport.info;
        yield* update({ version });

        const projects = (yield* transport.projects).filter(
          (project) => project.canonical !== "/srv/brain" && project.id !== "global",
        );

        // OpenCode can discover Brain-local directories too. Keep the chooser usable
        // when a requested Project is rejected; never assume list order means routed.
        yield* update({ projects });
        const directory = target.directory;

        if (!directory) return { ...initialState, version, projects };
        const sessions = yield* transport.sessions(directory);
        const catalog = yield* transport.catalog(directory);

        const id = target.sessionID
          ? yield* Schema.decodeUnknownEffect(Session.ID)(target.sessionID).pipe(
              Effect.mapError(() => new ApiError({ status: 400 })),
            )
          : sessions.data[0]?.id;

        if (!id)
          return {
            ...initialState,
            ...catalog,
            directory,
            version,
            projects,
            sessions: sessions.data,
          };

        const [session, messages, permissions, forms, active] = yield* Effect.all(
          [
            transport.session(directory, id),
            transport.messages(directory, id),
            transport.permissions(directory, id),
            transport.forms(directory, id),
            transport.active,
          ],
          { concurrency: 4 },
        );

        return {
          session,
          messages,
          permissions,
          forms,
          ...catalog,
          projects,
          sessions: sessions.data,
          directory,
          version,
          running: id in active,
        };
      });

      const cycle = Effect.fn("LiveSession.cycle")(function* (target: Destination) {
        const queue = yield* Queue.sliding<void>(1);
        yield* Ref.set(refreshQueue, queue);
        yield* Queue.offer(queue, undefined);
        const revision = yield* Ref.make(0);
        const ready = yield* Ref.make(false);
        const connected = yield* Ref.make(false);
        const seeded = yield* Deferred.make<void>();

        const sync = Effect.gen(function* () {
          let delay = 250;

          while (true) {
            yield* Queue.take(queue);
            yield* Ref.set(ready, false);
            const before = yield* Ref.get(revision);
            const result = yield* Effect.result(withWaking(refresh(target)));

            if (Result.isFailure(result)) {
              yield* failed(result.failure);

              if (result.failure.status === 0 || result.failure.status >= 500) {
                yield* Effect.sleep(delay);
                delay = Math.min(10_000, delay * 2);
                yield* Queue.offer(queue, undefined);
              }
            } else {
              const reconciled = before === (yield* Ref.get(revision));
              yield* update({
                ...result.success,
                connection: (yield* Ref.get(connected)) ? "live" : "reconnecting",
                error: undefined,
              });
              yield* Ref.set(ready, true);
              yield* Deferred.succeed(seeded, undefined);
              delay = 250;

              if (!reconciled) {
                // Publish progress even during a busy stream, but never replay buffered deltas
                // onto a snapshot that may already include them. A follow-up read converges.
                yield* Queue.offer(queue, undefined);
                yield* Effect.sleep(100);
              }
            }
          }
        });

        const receive = Effect.fn("LiveSession.receive")(function* (event: OpenCodeEvent) {
          if (!belongsTo(event, yield* SubscriptionRef.get(state), target)) return;

          if (
            event.type === "session.revert.staged" ||
            event.type === "session.revert.cleared" ||
            event.type === "session.revert.committed"
          )
            yield* SubscriptionRef.update(state, (current) => ({
              ...current,
              revertEventRevision: current.revertEventRevision + 1,
            }));

          if (event.type === "server.connected") yield* Ref.set(connected, true);
          yield* Ref.update(revision, (value) => value + 1);
          const current = yield* SubscriptionRef.get(state);
          const patched = (yield* Ref.get(ready)) ? patchText(current.messages, event) : undefined;

          if (patched) return yield* update({ messages: patched });
          yield* Ref.set(ready, false);
          yield* Queue.offer(queue, undefined);
        });

        const watch = Effect.gen(function* () {
          // Seed first, then open the volatile stream. server.connected always requests a
          // second snapshot, covering the gap without letting a busy stream starve the seed.
          yield* Deferred.await(seeded);
          let delay = 250;

          while (true) {
            const result = yield* Effect.result(Stream.runForEach(transport.events, receive));

            yield* Ref.set(connected, false);
            yield* Ref.set(ready, false);

            if (Result.isFailure(result) && result.failure.status === 401)
              return yield* failed(result.failure);

            if (
              Result.isFailure(result) &&
              result.failure.status > 0 &&
              result.failure.status < 500
            )
              return yield* failed(result.failure);
            yield* update({ connection: "reconnecting" });
            yield* Effect.sleep(delay);
            delay = Math.min(10_000, delay * 2);
          }
        });

        yield* Effect.all([sync, watch], { concurrency: "unbounded" }).pipe(
          Effect.raceFirst(Deferred.await(expired)),
          Effect.asVoid,
          Effect.ensuring(Ref.set(refreshQueue, undefined)),
        );
      }, Effect.catch(failed));

      const restart = Effect.gen(function* () {
        const previous = yield* Ref.getAndSet(running, undefined);

        if (previous) yield* Fiber.interrupt(previous);
        const current = yield* SubscriptionRef.get(state);

        if (current.connection === "signed-out") return;

        if (!(yield* Ref.get(visible))) return yield* update({ connection: "hidden" });
        const target = yield* Ref.get(destination);

        if (target) yield* Ref.set(running, yield* cycle(target).pipe(Effect.forkIn(scope)));
      });

      const action = (operation: (session: Session.Info) => Effect.Effect<void, ApiError>) =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);

          if (!current.session || current.pending || current.connection !== "live") return false;
          yield* update({ pending: true, error: undefined });

          return yield* withWaking(operation(current.session)).pipe(
            Effect.andThen(requestRefresh),
            Effect.as(true),
            Effect.catch((error) => failed(error).pipe(Effect.as(false))),
            Effect.ensuring(update({ pending: false })),
          );
        });

      return LiveSession.of({
        state: SubscriptionRef.get(state),
        changes: SubscriptionRef.changes(state),
        open: (target) =>
          lock.withPermit(
            Effect.gen(function* () {
              yield* Ref.set(destination, target);

              if ((yield* SubscriptionRef.get(state)).connection === "signed-out") return;
              yield* update({ ...initialState, directory: target.directory });
              yield* restart;
            }),
          ),
        visible: (value) =>
          lock.withPermit(
            Effect.gen(function* () {
              if ((yield* Ref.get(visible)) === value) return;
              yield* Ref.set(visible, value);
              yield* restart;
            }),
          ),
        refresh: lock.withPermit(
          Effect.gen(function* () {
            if ((yield* SubscriptionRef.get(state)).connection === "error") yield* restart;
            else yield* requestRefresh;
          }),
        ),
        create: Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);

          if (!current.directory || current.pending || current.connection !== "live") return false;
          yield* update({ pending: true, error: undefined });

          return yield* withWaking(transport.create(current.directory)).pipe(
            Effect.flatMap((session) =>
              lock.withPermit(
                Ref.set(destination, { directory: current.directory, sessionID: session.id }).pipe(
                  Effect.andThen(restart),
                ),
              ),
            ),
            Effect.as(true),
            Effect.catch((error) => failed(error).pipe(Effect.as(false))),
            Effect.ensuring(update({ pending: false })),
          );
        }),
        permission: (id, decision) =>
          action((session) =>
            transport.permission(session.location.directory, session.id, id, decision),
          ),
        answer: (id, answer) =>
          action((session) => transport.answer(session.location.directory, session.id, id, answer)),
        agent: (agent) =>
          action((session) => transport.agent(session.location.directory, session.id, agent)),
        model: (model) =>
          action((session) => transport.model(session.location.directory, session.id, model)),
        send: (text, paths = [], context) =>
          action((session) =>
            transport.send(session.location.directory, session.id, text, paths, context),
          ),
        runCommand: (name, text, paths = [], context) =>
          action((session) =>
            transport.runCommand(
              session.location.directory,
              session.id,
              name,
              text,
              paths,
              context,
            ),
          ),
        compact: action((session) => transport.compact(session.location.directory, session.id)),
        shell: (text) =>
          action((session) => transport.shell(session.location.directory, session.id, text)),
        interrupt: action((session) => transport.interrupt(session.location.directory, session.id)),
      });
    }),
  );
}
