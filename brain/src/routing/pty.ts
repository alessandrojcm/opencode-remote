import os from "node:os";
import { Effect, Layer, Ref } from "effect";
import { Location } from "@opencode/core/location";
import { PersistentPty } from "@opencode/core/persistent-pty";
import { Pty } from "@opencode/core/pty";
import { SandboxRouter } from "./router.ts";
import { SandboxTransports } from "./transport.ts";

const rememberCwd = (id: string, cwd: string) => (known: Readonly<Record<string, string>>) => ({
  ...known,
  [id]: cwd,
});

const forgetCwd = (id: string) => (known: Readonly<Record<string, string>>) => {
  const next = { ...known };
  delete next[id];

  return next;
};

/**
 * Decorates `Pty.node`: a terminal whose cwd is routed runs the program its Sandbox's
 * transport opens, from the Brain's own pty.
 */
export const routedPtyReplacement = Effect.gen(function* () {
  const router = yield* SandboxRouter;
  const transports = yield* SandboxTransports;

  // SAFETY: the decoration only reads services the node's own deps already provide (Location).
  return Pty.node.replace(
    Pty.node.mapLayer(
      (layer) =>
        Layer.effect(
          Pty.Service,
          Effect.gen(function* () {
            const pty = yield* Pty.Service;
            const location = yield* Location.Service;
            const logicalCwds = yield* Ref.make<Readonly<Record<string, string>>>({});

            const publicInfo = (info: Pty.Info) =>
              Ref.get(logicalCwds).pipe(
                Effect.map((known) => {
                  const cwd = known[info.id];

                  return cwd === undefined ? info : { ...info, cwd };
                }),
              );

            return Pty.Service.of({
              ...pty,
              list: () =>
                pty.list().pipe(Effect.flatMap((infos) => Effect.forEach(infos, publicInfo))),
              get: (id) => pty.get(id).pipe(Effect.flatMap(publicInfo)),
              create: (input) =>
                Effect.gen(function* () {
                  const cwd = input.cwd || location.directory;
                  const sandbox = yield* router.sandboxFor(cwd);

                  if (!sandbox) return yield* pty.create(input);

                  const info = yield* pty.create({
                    title: input.title,
                    ...transports(sandbox).terminal({
                      cwd,
                      command: input.command,
                      args: input.args,
                      env: input.env,
                    }),
                    cwd: os.homedir(),
                  });

                  yield* Ref.update(logicalCwds, rememberCwd(info.id, cwd));

                  return { ...info, cwd };
                }),
              update: (id, input) => pty.update(id, input).pipe(Effect.flatMap(publicInfo)),
              remove: (id) =>
                Effect.ensuring(pty.remove(id), Ref.update(logicalCwds, forgetCwd(id))),
            });
          }),
        ).pipe(Layer.provide(layer)) as never,
    ),
  );
});

/** Decorates `PersistentPty.node`, the Session-owned terminals, the same way. */
export const routedPersistentPtyReplacement = Effect.gen(function* () {
  const router = yield* SandboxRouter;
  const transports = yield* SandboxTransports;

  // SAFETY: the decoration only reads the service the node itself provides.
  return PersistentPty.node.replace(
    PersistentPty.node.mapLayer(
      (layer) =>
        Layer.effect(
          PersistentPty.Service,
          Effect.gen(function* () {
            const pty = yield* PersistentPty.Service;

            return PersistentPty.Service.of({
              ...pty,
              create: (sessionID, input) =>
                Effect.gen(function* () {
                  const sandbox = yield* router.sandboxFor(input.cwd);

                  if (!sandbox || !input.cwd) return yield* pty.create(sessionID, input);

                  return yield* pty.create(sessionID, {
                    ...input,
                    ...transports(sandbox).terminal({
                      cwd: input.cwd,
                      command: input.command,
                      args: input.args,
                      env: input.env,
                    }),
                    env: {},
                    cwd: os.homedir(),
                  });
                }),
            });
          }),
        ).pipe(Layer.provide(layer)) as never,
    ),
  );
});
