import { Plugin } from "@opencode/plugin/effect";
import type { CommandInvocation } from "@opencode/plugin/effect/command";
import { Effect, type Scope } from "effect";
import { BRAIN_HOST_VERSION, BrainHost } from "../host.ts";

export const serverVersion = BRAIN_HOST_VERSION;

const USAGE = "Give one version: an exact X.Y.Z or an npm dist-tag (latest when omitted).";

/** The command's one argument, `latest` when there is none. */
const requested = (input: CommandInvocation) =>
  Effect.gen(function* () {
    const words = input.prompt.text.trim().split(/\s+/).filter(Boolean);

    if (words.length > 1) return yield* Effect.fail(new Error(USAGE));

    return words[0] ?? "latest";
  });

/**
 * User slash commands that update the Brain's tools. `/update-claude` installs Claude Code on the
 * Brain at once (the Claude agent provider spawns it from there; Sandboxes never run it) and asks
 * the repository to pin that version. `/update-opencode` asks the repository to bump OpenCode;
 * its workflow verifies, pushes and deploys, which restarts the Brain. Registers no agent tools.
 */
export default Plugin.define<Scope.Scope | BrainHost>({
  id: "brain.updates",
  effect: Effect.fn("brain.updates.setup")(function* (context) {
    const host = yield* BrainHost;
    const { claudeCode, pins } = host.updates;

    const report = (input: CommandInvocation, text: string) =>
      context.session
        .synthetic({ sessionID: input.sessionID, text, metadata: { source: "brain.updates" } })
        .pipe(Effect.asVoid);

    const updateClaude = (input: CommandInvocation) =>
      Effect.gen(function* () {
        const version = yield* requested(input);

        const installed = yield* claudeCode
          .install(version)
          .pipe(Effect.mapError((error) => new Error(error.reason)));

        const from =
          installed.previous === undefined
            ? ""
            : installed.previous === installed.version
              ? " (already installed)"
              : ` (was ${installed.previous})`;

        const pinned = yield* pins
          .request({ target: "claude-code", version: installed.version })
          .pipe(
            Effect.mapError(
              (error) =>
                new Error(
                  `Claude Code ${installed.version} is installed on the Brain${from}, but its pin was not updated: ${error.reason}. The next deploy reinstalls the pinned version.`,
                ),
            ),
          );

        yield* report(
          input,
          `[brain.updates] Claude Code ${installed.version} is installed on the Brain${from}; new Claude agent sessions use it. Pinning it in the repository: ${pinned.runs}`,
        );
      });

    const updateOpenCode = (input: CommandInvocation) =>
      Effect.gen(function* () {
        const version = yield* requested(input);

        const pinned = yield* pins
          .request({ target: "opencode", version })
          .pipe(Effect.mapError((error) => new Error(error.reason)));

        yield* report(
          input,
          `[brain.updates] Requested OpenCode ${version}. The workflow bumps the OpenCode and Claude Agent SDK pins (refusing a release on another Effect), verifies the bump with check.yml, and only then moves main and deploys; the Brain restarts when the release activates. Follow it at ${pinned.runs}`,
        );
      });

    yield* context.command.transform((editor) => {
      editor.add({
        name: "update-claude",
        description: "install Claude Code on the Brain now and pin it [version|latest]",
        execute: updateClaude,
      });

      editor.add({
        name: "update-opencode",
        description: "bump, verify and deploy OpenCode through CI [version|latest]",
        execute: updateOpenCode,
      });
    });
  }),
});
