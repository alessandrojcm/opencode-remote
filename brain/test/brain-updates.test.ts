import type { CommandDefinition } from "@opencode/plugin/effect/command";
import { Context, Effect, Exit, Layer, Ref, type Scope } from "effect";
import { describe, expect, test } from "vite-plus/test";
import { BrainHost } from "../src/brain-plugins/host.ts";
import updates from "../src/brain-plugins/plugins/updates.ts";
import { ClaudeCode } from "../src/updates/claude-code.ts";
import { PinRequests, type PinRequest } from "../src/updates/pin-requests.ts";

const REPOSITORY = "o/remote";
const RUNS = `https://github.com/${REPOSITORY}/actions/workflows/update-pins.yml`;

/**
 * Sets up `brain.updates` against a fake plugin context and returns its commands, the pins it
 * requested and the notices it posted. `pins` replaces the recording `PinRequests` when given.
 */
const setup = (pins?: Layer.Layer<PinRequests>) =>
  Effect.gen(function* () {
    const requested = yield* Ref.make<readonly PinRequest[]>([]);
    const commands = new Map<string, CommandDefinition>();
    const notices: string[] = [];

    const services = yield* Layer.build(
      Layer.mergeAll(
        ClaudeCode.layerTest({ latest: "2.1.355", "2.1.346": "2.1.346" }, "2.1.346"),
        pins ?? PinRequests.layerTest(requested, REPOSITORY),
      ),
    );

    const host = {
      updates: {
        claudeCode: Context.get(services, ClaudeCode),
        pins: Context.get(services, PinRequests),
      },
    };

    const context = {
      command: {
        transform: (callback: (editor: { add(definition: CommandDefinition): void }) => void) =>
          Effect.sync(() => {
            callback({ add: (definition) => commands.set(definition.name, definition) });

            return { dispose: Effect.void };
          }),
      },
      session: {
        synthetic: (input: { readonly text: string }) =>
          Effect.sync(() => {
            notices.push(input.text);
          }),
      },
    };

    // SAFETY: the plugin only uses `command.transform`, `session.synthetic` and `host.updates`.
    yield* updates.effect(context as never).pipe(Effect.provideService(BrainHost, host as never));

    const run = (name: string, text: string) => {
      const command = commands.get(name);

      if (command === undefined) return Effect.die(`no /${name}`);

      // SAFETY: the commands read only the prompt text and the Session ID.
      return command.execute({ sessionID: "ses_1", prompt: { text } } as never);
    };

    return { commands, notices, run, requests: Ref.get(requested) };
  });

const scoped = <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  Effect.runPromise(Effect.scoped(effect));

describe("brain.updates", () => {
  test("registers /update-claude and /update-opencode", async () => {
    const names = await scoped(setup().pipe(Effect.map(({ commands }) => [...commands.keys()])));

    expect(names).toEqual(["update-claude", "update-opencode"]);
  });

  test("/update-claude installs at once, then pins the exact installed version", async () => {
    const { notices, requests } = await scoped(
      Effect.gen(function* () {
        const plugin = yield* setup();

        yield* plugin.run("update-claude", "");

        return { notices: plugin.notices, requests: yield* plugin.requests };
      }),
    );

    expect(requests).toEqual([{ target: "claude-code", version: "2.1.355" }]);
    expect(notices).toEqual([
      `[brain.updates] Claude Code 2.1.355 is installed on the Brain (was 2.1.346); new Claude agent sessions use it. Pinning it in the repository: ${RUNS}`,
    ]);
  });

  test("/update-claude says the install stands but will not survive a deploy when pinning fails", async () => {
    const exit = await scoped(
      setup(PinRequests.layerUnavailable).pipe(
        Effect.flatMap((plugin) => plugin.run("update-claude", "latest")),
        Effect.exit,
      ),
    );

    expect(Exit.isFailure(exit) ? String(exit.cause) : "").toMatch(
      /Claude Code 2\.1\.355 is installed on the Brain \(was 2\.1\.346\), but its pin was not updated: .*The next deploy reinstalls the pinned version\./,
    );
  });

  test("/update-claude refuses an unpublished version without requesting a pin", async () => {
    const { exit, requests } = await scoped(
      Effect.gen(function* () {
        const plugin = yield* setup();

        return {
          exit: yield* Effect.exit(plugin.run("update-claude", "0.0.1")),
          requests: yield* plugin.requests,
        };
      }),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(requests).toEqual([]);
  });

  test("/update-opencode requests the bump and says the Brain restarts on deploy", async () => {
    const { notices, requests } = await scoped(
      Effect.gen(function* () {
        const plugin = yield* setup();

        yield* plugin.run("update-opencode", " 2.6.7 ");

        return { notices: plugin.notices, requests: yield* plugin.requests };
      }),
    );

    expect(requests).toEqual([{ target: "opencode", version: "2.6.7" }]);
    expect(notices[0]).toMatch(/Requested OpenCode 2\.6\.7\..*the Brain restarts/);
    expect(notices[0]).toContain(RUNS);
  });

  test("more than one argument is refused", async () => {
    const exit = await scoped(
      setup().pipe(
        Effect.flatMap((plugin) => plugin.run("update-opencode", "2.6.7 now")),
        Effect.exit,
      ),
    );

    expect(Exit.isFailure(exit)).toBe(true);
  });
});
