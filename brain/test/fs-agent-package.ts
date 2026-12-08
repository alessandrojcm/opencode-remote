import { execFileSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vite-plus/test";
import { Cause, Effect, Option, Queue, Schema, Stream } from "effect";
import {
  pinnedFsAgent,
  type FsAgentPackage,
  type SandboxFsAgentInterface,
} from "../src/files/sandbox-fs-agent.ts";

const workspace = path.resolve(import.meta.dirname, "../../fs-agent");

/** Temporary directories made here, removed after the importing test file. */
const created: string[] = [];

afterAll(() => {
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function temporary(prefix: string) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));

  created.push(directory);

  return directory;
}

/**
 * An `npm pack` tarball of the workspace fs agent (build it first), optionally relabelled as
 * another `version` or with its bin replaced by `bin`, the source of a stand-in agent.
 */
export function packFsAgent(
  options: { readonly version?: string; readonly bin?: string } = {},
): FsAgentPackage {
  const directory = temporary("fs-agent-tarball-");
  const source = path.join(directory, "package");
  const version = options.version ?? pinnedFsAgent.version;
  const manifest = JSON.parse(readFileSync(path.join(workspace, "package.json"), "utf8"));

  mkdirSync(source);
  cpSync(path.join(workspace, "dist"), path.join(source, "dist"), { recursive: true });
  cpSync(
    path.join(workspace, "THIRD_PARTY_NOTICES.md"),
    path.join(source, "THIRD_PARTY_NOTICES.md"),
  );
  writeFileSync(path.join(source, "package.json"), JSON.stringify({ ...manifest, version }));

  if (options.bin !== undefined) {
    writeFileSync(path.join(source, "dist/fs-agent.mjs"), `#!/usr/bin/env node\n${options.bin}\n`);
    chmodSync(path.join(source, "dist/fs-agent.mjs"), 0o755);
  }

  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--ignore-scripts", "--pack-destination", directory], {
      cwd: source,
      encoding: "utf8",
    }),
  );

  return { spec: path.join(directory, packed.filename), version };
}

/** A fresh install root, so tests sharing this disk never see each other's installs. */
export function freshInstallRoot() {
  return temporary("fs-agent-root-");
}

const ACCESS = '{"_tag":"Request","id":1,"tag":"access","payload":{"path":"/"},"headers":{}}\n';

/** Launches the agent, makes one RPC call (`access /`) and returns the agent's reply line. */
export const launchAndCall = (agent: SandboxFsAgentInterface, sandbox: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const input = yield* Queue.unbounded<Uint8Array, Cause.Done>();
      const handle = yield* agent.launch(sandbox, { stdin: Stream.fromQueue(input) });

      yield* Queue.offer(input, new TextEncoder().encode(ACCESS));

      const reply = yield* handle.stdout.pipe(Stream.decodeText, Stream.splitLines, Stream.runHead);

      yield* Queue.end(input);

      return Option.getOrElse(reply, () => "");
    }),
  );

const AccessSuccess = Schema.fromJsonString(
  Schema.Struct({
    _tag: Schema.Literal("Exit"),
    requestId: Schema.Literal(1),
    exit: Schema.Struct({ _tag: Schema.Literal("Success") }),
  }),
);

/** Whether `reply` is the agent's successful answer to `launchAndCall`'s request. */
export const isAccessSuccess = (reply: string) =>
  Option.isSome(Schema.decodeUnknownOption(AccessSuccess)(reply));
