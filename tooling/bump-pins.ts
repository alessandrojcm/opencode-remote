import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Schema } from "effect";
import { parse, parseDocument } from "yaml";

// The update-pins workflow's edit step: it moves pins and leaves verification to `pnpm run verify`.

export const TARGETS = ["opencode", "claude-code"] as const;

export type Target = (typeof TARGETS)[number];

export const CLAUDE_CODE_PACKAGE = "@anthropic-ai/claude-code";
export const CLAUDE_AGENT_SDK = "@anthropic-ai/claude-agent-sdk";

/** Where host setup pins the Claude Code CLI it installs on the Brain. */
export const SETUP_HOST = "tooling/deploy/setup-host.sh";

/** Every manifest `tooling/check-versions.ts` reads; only pins already present move. */
export const MANIFESTS = [
  "package.json",
  "worker/package.json",
  "brain/package.json",
  "contracts/package.json",
  "sprites/package.json",
  "sandbox/package.json",
  "fs-agent/package.json",
  "sprites-api/package.json",
  "relay/package.json",
] as const;

const EXACT = /^\d+\.\d+\.\d+$/;

/** An exact version or a dist-tag; anything else could smuggle npm options. */
const REQUESTED = /^(?:\d+\.\d+\.\d+|[a-z][a-z0-9-]*)$/;

const CLAUDE_PIN = /^(\s*claude_code_version=)"(\d+\.\d+\.\d+)"$/m;

/** A manifest dependency line whose pin moves: any `@opencode/*` package or the Claude Agent SDK. */
const OPENCODE_PIN = /("@opencode\/[a-z0-9-]+":\s*")(\d+\.\d+\.\d+)(")/g;
const SDK_PIN = /("@anthropic-ai\/claude-agent-sdk":\s*")(\d+\.\d+\.\d+)(")/g;

/** `npm view <spec> <field> --json`'s output; empty when the field is absent. */
export type Registry = (spec: string, field: string) => string;

const Dependencies = Schema.Record(Schema.String, Schema.String);

const Version = Schema.fromJsonString(Schema.String.check(Schema.isPattern(EXACT)));

const Manifest = Schema.fromJsonString(
  Schema.Struct({ dependencies: Schema.optionalKey(Dependencies) }),
);

const Workspace = Schema.Struct({ minimumReleaseAgeExclude: Schema.Array(Schema.String) });

export function claudeCodePin(script: string): string {
  const pin = CLAUDE_PIN.exec(script)?.[2];

  if (pin === undefined) throw new Error(`${SETUP_HOST} has no claude_code_version="X.Y.Z" pin`);

  return pin;
}

export function setClaudeCodePin(script: string, version: string): string {
  claudeCodePin(script);

  return script.replace(CLAUDE_PIN, `$1"${version}"`);
}

export interface OpenCodePins {
  readonly opencode: string;
  readonly claudeAgentSdk: string;
}

/** Moves every `@opencode/*` pin and the Claude Agent SDK pin in a manifest's text. */
export function setOpenCodePins(manifest: string, pins: OpenCodePins): string {
  return manifest
    .replace(OPENCODE_PIN, `$1${pins.opencode}$3`)
    .replace(SDK_PIN, `$1${pins.claudeAgentSdk}$3`);
}

/**
 * Replaces the `@opencode/*` entries of `minimumReleaseAgeExclude` with `packages` (`name@version`),
 * keeping other entries and the file's comments, so a release younger than pnpm's minimum age
 * installs.
 */
export function setReleaseAgeExcludes(workspace: string, packages: readonly string[]): string {
  const excludes = Schema.decodeUnknownSync(Workspace)(parse(workspace)).minimumReleaseAgeExclude;
  const kept = excludes.filter((name) => !name.startsWith("@opencode/"));
  const document = parseDocument(workspace);

  document.set(
    "minimumReleaseAgeExclude",
    document.createNode([...new Set([...packages, ...kept])].sort()),
  );

  return document.toString({ lineWidth: 0 });
}

const exact = (registry: Registry, spec: string) => {
  const output = registry(spec, "version");

  try {
    return Schema.decodeUnknownSync(Version)(output);
  } catch {
    throw new Error(`npm has no single exact version for ${spec}`);
  }
};

const dependencies = (registry: Registry, spec: string, field: string) => {
  const output = registry(spec, field);

  return output === "" ? {} : Schema.decodeUnknownSync(Schema.fromJsonString(Dependencies))(output);
};

/** The `@opencode/*` packages `spec` installs directly, as exact `name@version` specs. */
const opencodeDependencies = (registry: Registry, spec: string) =>
  ["dependencies", "optionalDependencies"]
    .flatMap((field) => Object.entries(dependencies(registry, spec, field)))
    .flatMap(([name, version]) => {
      if (!name.startsWith("@opencode/")) return [];

      if (!EXACT.test(version)) throw new Error(`${spec} depends on ${name}@${version}, not exact`);

      return [`${name}@${version}`];
    });

export interface OpenCodeRelease extends OpenCodePins {
  /** The Effect version the release's `@opencode/core` pins exactly. */
  readonly effect: string;
  /** Every `@opencode/*` package the pinned ones install, as `name@version`. */
  readonly packages: readonly string[];
}

/** Resolves `requested` and reads what the release pins: its peers, Effect and `@opencode` closure. */
export function resolveOpenCode(
  registry: Registry,
  requested: string,
  roots: readonly string[],
): OpenCodeRelease {
  const opencode = exact(registry, `@opencode/server@${requested}`);
  const core = `@opencode/core@${opencode}`;
  const claudeAgentSdk = dependencies(registry, core, "peerDependencies")[CLAUDE_AGENT_SDK];
  const effect = dependencies(registry, core, "dependencies")["effect"];

  if (claudeAgentSdk === undefined || !EXACT.test(claudeAgentSdk))
    throw new Error(`${core} does not pin ${CLAUDE_AGENT_SDK} exactly`);

  if (effect === undefined || !EXACT.test(effect))
    throw new Error(`${core} does not pin effect exactly`);

  const seen = new Set<string>();
  const pending = roots.map((name) => `${name}@${opencode}`);

  for (let spec = pending.pop(); spec !== undefined; spec = pending.pop()) {
    if (seen.has(spec)) continue;

    seen.add(spec);
    pending.push(...opencodeDependencies(registry, spec));
  }

  return { opencode, claudeAgentSdk, effect, packages: [...seen].sort() };
}

const read = (root: string, file: string) => readFileSync(resolve(root, file), "utf8");

const pins = (root: string, file: string) =>
  Schema.decodeUnknownSync(Manifest)(read(root, file)).dependencies ?? {};

/** Applies the bump to the checkout at `root`; returns the exact version it pinned. */
export function bump(root: string, target: Target, requested: string, registry: Registry): string {
  if (!REQUESTED.test(requested))
    throw new Error("Give an exact version (X.Y.Z) or an npm dist-tag such as latest");

  if (target === "claude-code") {
    const version = exact(registry, `${CLAUDE_CODE_PACKAGE}@${requested}`);

    writeFileSync(resolve(root, SETUP_HOST), setClaudeCodePin(read(root, SETUP_HOST), version));

    return version;
  }

  const roots = Object.keys(pins(root, "brain/package.json")).filter((name) =>
    name.startsWith("@opencode/"),
  );

  const release = resolveOpenCode(registry, requested, roots);
  const effect = pins(root, "package.json")["effect"];

  // Effect is also the published fs agent's peer and devDependency: moving it changes that
  // package's bytes, which only the fs agent release flow may publish (docs/fs-agent-releases.md).
  if (release.effect !== effect)
    throw new Error(
      `OpenCode ${release.opencode} pins effect ${release.effect}, but the repository pins ${effect}. ` +
        "An Effect bump changes the published fs agent; do it through the fs agent release flow first.",
    );

  for (const file of MANIFESTS)
    writeFileSync(resolve(root, file), setOpenCodePins(read(root, file), release));

  writeFileSync(
    resolve(root, "pnpm-workspace.yaml"),
    setReleaseAgeExcludes(read(root, "pnpm-workspace.yaml"), release.packages),
  );

  return release.opencode;
}

/** npm's registry, through the npm on PATH. */
export const npmRegistry: Registry = (spec, field) =>
  execFileSync("npm", ["view", spec, field, "--json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();

if (import.meta.main) {
  const [target, requested = "latest"] = process.argv.slice(2);
  const selected = TARGETS.find((each) => each === target);

  if (selected === undefined)
    throw new Error(`usage: node tooling/bump-pins.ts ${TARGETS.join("|")} [version|latest]`);

  const version = bump(process.cwd(), selected, requested, npmRegistry);

  // A step output: `echo` it into $GITHUB_OUTPUT.
  process.stdout.write(`version=${version}\n`);
}
