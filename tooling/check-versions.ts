import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { Schema } from "effect";
import { spritesSdkVersion } from "../sprites/src/metadata.ts";
import { FS_AGENT_NAME } from "./fs-agent-release.ts";

const DependencyVersions = Schema.Record(Schema.String, Schema.String);

const Manifest = Schema.Struct({
  dependencies: Schema.optionalKey(DependencyVersions),
  devDependencies: Schema.optionalKey(DependencyVersions),
  peerDependencies: Schema.optionalKey(DependencyVersions),
});

const Workspace = Schema.Struct({
  overrides: DependencyVersions,
  packageExtensions: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.Struct({ dependencies: Schema.optionalKey(DependencyVersions) }),
    ),
  ),
});

export function checkVersions(root: string): string[] {
  const read = (path: string) =>
    Schema.decodeUnknownSync(Manifest)(JSON.parse(readFileSync(resolve(root, path), "utf8")));

  const manifests = [
    "package.json",
    "pwa/package.json",
    "worker/package.json",
    "brain/package.json",
    "contracts/package.json",
    "sprites/package.json",
    "sandbox/package.json",
    "fs-agent/package.json",
  ].map(read);

  const errors: string[] = [];

  const dependency = (manifest: typeof Manifest.Type, name: string) =>
    manifest.dependencies?.[name] ?? manifest.devDependencies?.[name];

  const rootManifest = manifests[0]!;

  const fsAgent = Schema.decodeUnknownSync(
    Schema.Struct({ name: Schema.String, version: Schema.String }),
  )(JSON.parse(readFileSync(resolve(root, "fs-agent/package.json"), "utf8")));

  const fsAgentPin = dependency(manifests[3]!, FS_AGENT_NAME);

  if (fsAgent.name !== FS_AGENT_NAME || !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(fsAgent.version))
    errors.push("The fs agent must use its canonical npm name and an exact package version");

  if (fsAgentPin !== `workspace:${fsAgent.version}`)
    errors.push("Brain fs agent pin must exactly match the workspace package version");

  if (Object.keys(manifests[7]!.dependencies ?? {}).length > 0)
    errors.push("The fs agent package must have zero runtime dependencies");

  const workspace = Schema.decodeUnknownSync(Workspace)(
    parse(readFileSync(resolve(root, "pnpm-workspace.yaml"), "utf8")),
  );

  const client = dependency(manifests[1]!, "@opencode/client");
  const server = dependency(manifests[3]!, "@opencode/server");

  if (dependency(manifests[5]!, "@fly/sprites") !== spritesSdkVersion)
    errors.push("Sprites metadata alias must match the pinned SDK version");

  if (!client || client !== server)
    errors.push(`OpenCode/client mismatch: server=${server}, client=${client}`);

  for (const manifest of manifests) {
    for (const name of ["@opencode/client", "@opencode/schema"]) {
      const version = dependency(manifest, name);

      if (version && version !== server) errors.push(`${name} must match the OpenCode server`);
    }

    for (const [name, version] of Object.entries({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    })) {
      if (
        !version.startsWith("workspace:") &&
        !/^\d+\.\d+\.\d+(-[\w.-]+)?$/.test(version) &&
        !/^npm:.+@\d+\.\d+\.\d+$/.test(version)
      )
        errors.push(`${name} must be pinned exactly: ${version}`);
    }

    const workspaceEffect = dependency(manifest, "effect");

    // The portable Sandbox package deliberately has no dependencies.
    if (workspaceEffect !== undefined && workspaceEffect !== dependency(rootManifest, "effect"))
      errors.push("Effect must match in every workspace that uses it");
  }

  const installedServer = read("brain/node_modules/@opencode/server/package.json");

  // The Brain reports its pin as the OpenCode version (`OPENCODE_VERSION`), so the install must match.
  const InstalledVersion = Schema.Struct({ version: Schema.String });

  const installedVersion = Schema.decodeUnknownSync(InstalledVersion)(
    JSON.parse(
      readFileSync(resolve(root, "brain/node_modules/@opencode/server/package.json"), "utf8"),
    ),
  ).version;

  if (installedVersion !== server)
    errors.push(`Installed @opencode/server ${installedVersion} does not match the pin ${server}`);

  const installedClient = read("pwa/node_modules/@opencode/client/package.json");

  const effect = dependency(rootManifest, "effect");

  if (
    dependency(installedServer, "effect") !== effect ||
    installedClient.peerDependencies?.effect !== effect
  )
    errors.push("Effect does not match the OpenCode server/client release");

  if (workspace.overrides.effect !== effect)
    errors.push("Effect override must match the pinned version");

  // The `--prod` Brain runtime gets the fs agent's optional `effect` peer only through this
  // workspace extension (tooling/test/runtime-install.test.ts); it must stay the pinned Effect.
  if (workspace.packageExtensions?.[FS_AGENT_NAME]?.dependencies?.effect !== effect)
    errors.push("The fs agent's Effect package extension must match pinned Effect");

  for (const name of ["@effect/platform-node-shared", "@effect/sql-d1", "@effect/sql-sqlite-do"]) {
    if (workspace.overrides[name] !== effect)
      errors.push(`${name} override must match pinned Effect`);
  }

  if (
    workspace.overrides.vite !==
    `npm:@voidzero-dev/vite-plus-core@${dependency(rootManifest, "vite-plus")}`
  )
    errors.push("Vite core alias must match Vite+");
  const bundled = read("node_modules/vite-plus/package.json");

  if (
    dependency(rootManifest, "@oxlint/plugins") !== dependency(bundled, "oxlint")?.replace(/^=/, "")
  )
    errors.push("@oxlint/plugins must match Vite+'s bundled Oxlint version");

  if (workspace.overrides.vitest !== dependency(bundled, "vitest"))
    errors.push("Vitest override must match Vite+'s bundled version");

  return errors;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = checkVersions(process.argv[2] ?? process.cwd());

  if (errors.length) {
    console.error(errors.join("\n"));
    process.exitCode = 1;
  } else console.log("Exact dependency pins and OpenCode/client/Effect alignment verified.");
}
