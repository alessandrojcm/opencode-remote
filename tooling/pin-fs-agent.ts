import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Schema } from "effect";
import { FS_AGENT_NAME } from "./fs-agent-release.ts";

const Package = Schema.Record(Schema.String, Schema.Unknown);
const Dependencies = Schema.Record(Schema.String, Schema.String);
const Identity = Schema.Struct({ name: Schema.String, version: Schema.String });

/** Changesets does not version private packages; keep this consumer's exact pin in the release PR. */
export function pinFsAgent(root: string): void {
  const agent = Schema.decodeUnknownSync(Identity)(
    JSON.parse(readFileSync(resolve(root, "fs-agent/package.json"), "utf8")),
  );

  if (agent.name !== FS_AGENT_NAME || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(agent.version))
    throw new Error("Cannot pin an unexpected fs agent name or non-exact version");

  const file = resolve(root, "brain/package.json");
  const brain = Schema.decodeUnknownSync(Package)(JSON.parse(readFileSync(file, "utf8")));
  const dependencies = Schema.decodeUnknownSync(Dependencies)(brain.dependencies);

  if (!(FS_AGENT_NAME in dependencies)) throw new Error("Brain fs agent dependency is missing");

  writeFileSync(
    file,
    `${JSON.stringify({ ...brain, dependencies: { ...dependencies, [FS_AGENT_NAME]: `workspace:${agent.version}` } }, null, 2)}\n`,
  );
}

if (import.meta.main) pinFsAgent(process.cwd());
