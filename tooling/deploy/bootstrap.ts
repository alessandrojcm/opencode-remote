import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { brainDirectory } from "@remote-opencode/contracts";
import { Schema } from "effect";

// effect-boundary: operator and Alchemy-action Node provisioning code, outside the product runtime.

/**
 * Brain host operations over `fly sprites` (flyctl 0.5.34 or later; the `sprite` CLI cannot reach a
 * Sprites 2 organization). It reads `SPRITE_TOKEN` (the root token), which decides the
 * organization, so `-o` matters only for a Fly login. The
 * Alchemy stack (`infra/brain.ts`) owns the Brain Sprite, its tokens and password, and calls these
 * as Actions; `tooling/deploy.ts` exposes the read-only and recovery ones to an operator.
 */
export interface Settings {
  readonly organization: string;
  readonly brain: string;
}

/** Runs a program; `environment` adds to (never replaces) the inherited environment. */
export type Command = (
  program: string,
  args: readonly string[],
  input?: string,
  environment?: Readonly<Record<string, string>>,
) => string;

/**
 * Keeps macOS `tar` (bsdtar) from adding `._*` AppleDouble entries for extended attributes;
 * GNU tar ignores it.
 */
export const archiveEnvironment = { COPYFILE_DISABLE: "1" } as const;

export const home = "/home/sprite";

export const configDirectory = `${home}/.config/remote-opencode`;
export const uploadDirectory = `${home}/remote-opencode-bootstrap`;
export const runtimeDirectory = `${home}/remote-opencode-runtime`;
export const releasesDirectory = `${home}/remote-opencode-releases`;

/** The release the last activation replaced; `rollback` reactivates it. */
export const previousRuntime = `${runtimeDirectory}.previous`;

/** The Project the TUI launcher opens by default; Projects are created on the Brain. */
export const projectDirectory = "/projects/remote-opencode";

export const passwordFile = `${configDirectory}/brain-password`;
export const brainTokenFile = `${configDirectory}/sandbox-token`;

/**
 * Removes the link earlier releases made for Config recovery's fixed command (removed on
 * 2026-12-10). Idempotent; only ever a symlink, never a real directory at that path.
 */
export const removeRecoveryLink = (root = home) =>
  `if [ -L ${quote(`${root}/remote-opencode`)} ]; then rm ${quote(`${root}/remote-opencode`)}; fi`;

const workspaces = [
  "brain",
  "contracts",
  "sandbox",
  "sprites",
  "sprites-api",
  "fs-agent",
  "worker",
  "relay",
];

/** The production-only install of a staged runtime (`pnpm <args>` in the release directory). */
export const runtimeInstallArgs = [
  "--filter",
  "@remote-opencode/brain...",
  "install",
  "--prod",
  "--frozen-lockfile",
] as const;

export const runtimeImportCheck =
  'await import("./fs-agent/dist/index.mjs"); await import("./brain/dist/sandbox-module.mjs");';

const NamePattern = /^[a-z0-9][a-z0-9-]*$/;

/** Checks the organisation and Brain names before any command uses them. */
export function settings(value: Settings): Settings {
  if (!NamePattern.test(value.organization) || !NamePattern.test(value.brain))
    throw new Error("Invalid organization or Sprite name");

  if (!value.brain.startsWith("brain-")) throw new Error("The Brain's name must start with brain-");

  return value;
}

/** Runs `program`; `environment` adds to (never replaces) the inherited environment. */
export function run(
  program: string,
  args: readonly string[],
  input?: string,
  environment: Readonly<Record<string, string>> = {},
): string {
  const result = spawnSync(program, args, {
    encoding: "utf8",
    input,
    env: { ...process.env, ...environment },
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Never include argv, stdin, child output or inherited credentials in an error.
  if (result.error || result.status !== 0) {
    const logs = path.join(os.tmpdir(), "remote-opencode-deploy-logs");
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    const log = path.join(logs, `${Date.now()}-${randomUUID()}.log`);
    writeFileSync(log, `${result.stdout ?? ""}\n${result.stderr ?? ""}`, { mode: 0o600 });

    throw new Error(
      `${program} failed (exit ${result.status ?? "unavailable"}); private diagnostic: ${log}`,
    );
  }

  return result.stdout.trim();
}

export function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** The digest the release action would activate for the local emitted build. */
export function runtimeDigest(root: string): string {
  const temp = mkdtempSync(path.join(os.tmpdir(), "deploy-digest-"));

  try {
    return stageRuntime(root, path.join(temp, "runtime"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

/** The Brain gets an allowlisted emitted runtime, never a Project checkout or local dependencies. */
export function stageRuntime(root: string, target: string): string {
  mkdirSync(target, { recursive: true });

  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"])
    cpSync(path.join(root, file), path.join(target, file));

  for (const workspace of workspaces) {
    const destination = path.join(target, workspace);
    mkdirSync(destination);
    cpSync(path.join(root, workspace, "package.json"), path.join(destination, "package.json"));

    if (["brain", "contracts", "sandbox", "sprites", "sprites-api", "fs-agent"].includes(workspace))
      cpSync(path.join(root, workspace, "dist"), path.join(destination, "dist"), {
        recursive: true,
      });
  }

  cpSync(path.join(root, "brain", "bin"), path.join(target, "brain", "bin"), { recursive: true });
  const hash = createHash("sha256");

  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const file = path.join(directory, entry.name);

      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) {
        hash
          .update(path.relative(target, file))
          .update("\0")
          .update(readFileSync(file))
          .update("\0");
      } else throw new Error("Runtime allowlist contains a non-regular file");
    }
  }

  visit(target);

  return hash.digest("hex");
}

export function remote(command: Command, selected: Settings, line: string, input?: string) {
  const args = ["exec", "-o", selected.organization, "-s", selected.brain, "--no-port-forward"];

  args.push(input === undefined ? "--no-stdin" : "--stdin");

  return command("fly", ["sprites", ...args, "--", "bash", "-c", line], input);
}

/** Copies a local file to the Brain; `fly sprites file push` accepts up to 16 MiB. */
function push(command: Command, selected: Settings, source: string, destination: string) {
  command("fly", [
    "sprites",
    "file",
    "push",
    "-o",
    selected.organization,
    "-s",
    selected.brain,
    "--parents",
    source,
    destination,
  ]);

  // Pushed files are written as root; the Sprite user must own (and chmod) them.
  remote(command, selected, `sudo chown sprite:sprite ${quote(destination)}`);
}

/**
 * Writes `value` to `file` as a 0600 file through stdin, never argv, replacing it atomically. Each
 * step must succeed and the written file must hold every byte, so a full disk leaves the installed
 * file untouched and fails the deploy.
 */
export function writeSecretFile(command: Command, selected: Settings, file: string, value: string) {
  const pending = quote(`${file}.pending`);

  remote(
    command,
    selected,
    [
      "set -euo pipefail",
      "umask 077",
      `mkdir -p ${quote(path.posix.dirname(file))}`,
      `trap 'rm -f ${pending}' EXIT`,
      `cat > ${pending}`,
      `test "$(wc -c < ${pending})" -eq ${Buffer.byteLength(value)}`,
      `mv -f ${pending} ${quote(file)}`,
    ].join("\n"),
    value,
  );
}

/** The pinned tool versions host setup installs, from the repository's manifests. */
export function hostVersions(root: string) {
  const manifest = Schema.decodeUnknownSync(
    Schema.Struct({
      engines: Schema.Struct({ node: Schema.String }),
      packageManager: Schema.String,
    }),
  )(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")));

  const brainManifest = Schema.decodeUnknownSync(
    Schema.Struct({ dependencies: Schema.Struct({ "@opencode/server": Schema.String }) }),
  )(JSON.parse(readFileSync(path.join(root, "brain", "package.json"), "utf8")));

  const pnpm = /^pnpm@(\d+\.\d+\.\d+)$/.exec(manifest.packageManager)?.[1];

  if (!pnpm) throw new Error("Expected an exact pnpm packageManager pin");

  return {
    node: manifest.engines.node,
    pnpm,
    opencode: brainManifest.dependencies["@opencode/server"],
  };
}

export type HostVersions = ReturnType<typeof hostVersions>;

const hostScripts = ["setup-host.sh", "start-brain.sh"] as const;

/** A digest of what host setup installs, so a change to it reruns setup. */
export function hostSetupDigest(root: string, versions: HostVersions) {
  const hash = createHash("sha256").update(JSON.stringify(versions));

  for (const script of hostScripts)
    hash.update(readFileSync(path.join(root, "tooling", "deploy", script)));

  return hash.digest("hex");
}

/**
 * Sets up the Brain host: installs the pinned toolchains, the Service entrypoint, the TUI launcher
 * and the Project directory, and writes the password and the Brain's Sprites token. Idempotent.
 */
export function setupBrainHost(
  command: Command,
  selected: Settings,
  root: string,
  versions: HostVersions,
  secrets: { readonly password: string; readonly brainToken: string },
) {
  remote(command, selected, `mkdir -p ${quote(configDirectory)} ${quote(uploadDirectory)}`);

  for (const script of hostScripts)
    push(
      command,
      selected,
      path.join(root, "tooling", "deploy", script),
      `${uploadDirectory}/${script}`,
    );

  remote(
    command,
    selected,
    `bash ${uploadDirectory}/setup-host.sh brain ${quote(versions.node)} ${quote(versions.pnpm)} ${quote(versions.opencode)}`,
  );

  writeSecretFile(command, selected, passwordFile, secrets.password);
  writeSecretFile(command, selected, brainTokenFile, secrets.brainToken);
  installLauncher(command, selected);
}

/** The Brain's `opencode-tui` launcher (run it from `fly sprites console`; there is no operator SSH). */
function installLauncher(command: Command, selected: Settings) {
  const temp = mkdtempSync(path.join(os.tmpdir(), "deploy-launcher-"));

  try {
    const launcher = path.join(temp, "opencode-tui");
    writeFileSync(launcher, launcherScript(), { mode: 0o700 });
    push(command, selected, launcher, `${home}/.local/bin/opencode-tui`);
    remote(
      command,
      selected,
      `chmod 700 ${home}/.local/bin/opencode-tui; sudo install -d -o sprite -g sprite /projects`,
    );
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function launcherScript() {
  return [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    'export PATH="$HOME/.local/node/bin:$HOME/.local/bin:/.sprite/bin:$PATH"',
    `export OPENCODE_PASSWORD="$(cat ${quote(passwordFile)})"`,
    // Passing the logical path must not create a Project checkout on the Brain.
    `exec opencode --server http://127.0.0.1:4096 "\${1:-${projectDirectory}}" "\${@:2}"`,
    "",
  ].join("\n");
}

/**
 * The Brain's Sprite Service. The Sprite URL routes only to the default `http` service, which
 * cannot be deleted; `create` replaces its definition.
 */
export function brainService() {
  const start = `--cmd /bin/bash --args ${uploadDirectory}/start-brain.sh --dir ${runtimeDirectory} --http-port 4096`;

  return [
    `sprite-env services create http ${start} >/dev/null`,
    "sprite-env services restart http",
  ];
}

export function activateRuntime(
  command: Command,
  selected: Settings,
  release: string,
  archiveDigest: string,
) {
  remote(
    command,
    selected,
    [
      "set -euo pipefail",
      `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
      `printf '%s  %s\n' ${quote(archiveDigest)} ${uploadDirectory}/runtime.tar.gz | sha256sum -c -`,
      `if [ ! -f ${release}/.ready ]; then`,
      `mkdir -p ${release}`,
      `tar -xzf ${uploadDirectory}/runtime.tar.gz -C ${release}`,
      `cd ${release}`,
      `pnpm ${runtimeInstallArgs.join(" ")}`,
      "fi",
      `cd ${release}`,
      `node --input-type=module -e ${quote(runtimeImportCheck)}`,
      `touch ${release}/.ready`,
      `if [ -e ${runtimeDirectory} ] && [ ! -L ${runtimeDirectory} ]; then echo 'Refusing to overwrite a non-symlink runtime' >&2; exit 1; fi`,
      // The release this one replaces is what `rollback` reactivates.
      `active=$(readlink ${runtimeDirectory} || true)`,
      `if [ -n "$active" ] && [ "$active" != ${release} ]; then ln -sfn "$active" ${previousRuntime}.next; mv -Tf ${previousRuntime}.next ${previousRuntime}; fi`,
      `ln -sfn ${release} ${runtimeDirectory}.next`,
      `mv -Tf ${runtimeDirectory}.next ${runtimeDirectory}`,
      removeRecoveryLink(),
      `chmod 700 ${uploadDirectory}/start-brain.sh`,
      ...brainService(),
      `rm ${uploadDirectory}/runtime.tar.gz`,
    ].join("\n"),
  );
}

/** Uploads and activates the local emitted runtime; returns the activated digest. */
export function deployRuntime(command: Command, selected: Settings, root: string) {
  const temp = mkdtempSync(path.join(os.tmpdir(), "deploy-release-"));

  try {
    const runtime = path.join(temp, "runtime");
    const digest = stageRuntime(root, runtime);
    const archive = path.join(temp, "runtime.tar.gz");
    command("tar", ["-czf", archive, "-C", runtime, "."], undefined, archiveEnvironment);
    const archiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    push(command, selected, archive, `${uploadDirectory}/runtime.tar.gz`);
    push(
      command,
      selected,
      path.join(root, "tooling/deploy/start-brain.sh"),
      `${uploadDirectory}/start-brain.sh`,
    );
    activateRuntime(command, selected, `${releasesDirectory}/${digest}`, archiveDigest);

    return digest;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export type Rollback =
  | { readonly outcome: "rolled-back"; readonly from: string; readonly to: string }
  | { readonly outcome: "unchanged"; readonly active: string };

const digestPattern = /^[a-f0-9]{64}$/;

/** The digest of the Brain's active release, or `undefined` before the first activation. */
export function activeRuntime(command: Command, selected: Settings) {
  const active = remote(command, selected, `readlink ${runtimeDirectory} || true`);

  if (active === "") return undefined;

  const digest = path.posix.basename(active);

  if (!digestPattern.test(digest) || active !== `${releasesDirectory}/${digest}`)
    throw new Error("The active runtime is not a release");

  return digest;
}

/**
 * Reactivates the release the last activation replaced and restarts the Brain; the two then swap
 * places, so a second rollback undoes the first. With `failed`, it acts only while that release
 * is the active one, so a deploy that failed before activation leaves the Brain alone. With
 * `replaced` (the release active before the deploy), it also does nothing when the deploy
 * reactivated the release that was already active: `.previous` then still names an older release
 * the failed deploy never replaced. It rolls back code only: the Brain's database and
 * `start-brain.sh` are not versioned with releases.
 */
export function rollbackRuntime(
  command: Command,
  selected: Settings,
  failed?: string,
  replaced?: string,
): Rollback {
  if (failed !== undefined && !digestPattern.test(failed))
    throw new Error("The failed release must be a runtime digest");

  if (replaced !== undefined && !digestPattern.test(replaced))
    throw new Error("The replaced release must be a runtime digest");

  if (replaced !== undefined && failed === undefined)
    throw new Error("The replaced release needs the failed release");

  if (failed !== undefined && failed === replaced) return { outcome: "unchanged", active: failed };

  const output = remote(command, selected, rollbackScript(failed));
  const [outcome, first = "", second = ""] = output.split("\n").at(-1)?.split(" ") ?? [];
  const from = path.basename(first);

  if (outcome === "unchanged") return { outcome, active: from };

  if (outcome === "rolled-back") return { outcome, from, to: path.basename(second) };

  throw new Error("Rollback did not report its outcome");
}

export function rollbackScript(failed?: string) {
  return [
    "set -euo pipefail",
    `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
    `active=$(readlink ${runtimeDirectory})`,
    ...(failed === undefined
      ? []
      : [
          `if [ "$active" != ${quote(`${releasesDirectory}/${failed}`)} ]; then echo "unchanged $active"; exit 0; fi`,
        ]),
    `previous=$(readlink ${previousRuntime} || true)`,
    `if [ -z "$previous" ]; then echo 'No previous release is recorded; nothing to roll back to' >&2; exit 1; fi`,
    `case "$previous" in ${releasesDirectory}/*) ;; *) echo 'The recorded previous release is outside the releases directory' >&2; exit 1 ;; esac`,
    `if [ ! -f "$previous/.ready" ]; then echo 'The previous release is not ready' >&2; exit 1; fi`,
    `cd "$previous"`,
    `node --input-type=module -e ${quote(runtimeImportCheck)}`,
    `ln -sfn "$previous" ${runtimeDirectory}.next`,
    `mv -Tf ${runtimeDirectory}.next ${runtimeDirectory}`,
    `ln -sfn "$active" ${previousRuntime}.next`,
    `mv -Tf ${previousRuntime}.next ${previousRuntime}`,
    ...brainService().map((line) => `${line} >/dev/null`),
    `echo "rolled-back $active $previous"`,
  ].join("\n");
}

/**
 * The Brain answers its authenticated API on loopback. The password stays inside the checking
 * process (read from its file), never in argv or a URL.
 */
export function verify(command: Command, selected: Settings) {
  return remote(
    command,
    selected,
    [
      "set -euo pipefail",
      `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
      `node --input-type=module -e ${quote(`
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const password = readFileSync('${passwordFile}', 'utf8').trim();
const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64') };
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    const response = await fetch('http://127.0.0.1:4096/api/info', { headers, signal: AbortSignal.timeout(5000) });
    if (response.ok) { console.log('Authenticated Brain API verified'); process.exit(0); }
    if (response.status === 401) throw new Error('The Brain refused its own password');
  } catch (error) { if (error instanceof Error && error.message.includes('password')) throw error; }
  await setTimeout(1000);
}
throw new Error('Brain readiness timed out');
`)}`,
    ].join("\n"),
  );
}

/** What `brain.lifecycle.prepareTemplate` answers. */
const PreparedTemplate = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), checkpoint: Schema.String, built: Schema.Boolean }),
    Schema.Struct({ ok: Schema.Literal(false), error: Schema.String }),
  ]),
);

export type TemplatePreparation =
  | { readonly outcome: "ready"; readonly checkpoint: string; readonly built: boolean }
  | { readonly outcome: "failed"; readonly reason: string };

/**
 * Asks the released Brain to build the Sandbox template's checkpoint unless it exists
 * (`brain.lifecycle.prepareTemplate`), so the Brain computes it with its own setup and fs agent
 * pin. Its Brain plugins activate after the API answers, so `rpc.unavailable` is retried.
 */
export function prepareTemplate(command: Command, selected: Settings): TemplatePreparation {
  const output = remote(
    command,
    selected,
    [
      "set -euo pipefail",
      `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
      `node --input-type=module -e ${quote(`
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const password = readFileSync('${passwordFile}', 'utf8').trim();
const headers = {
  Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64'),
  'content-type': 'application/json',
  'x-opencode-directory': '${brainDirectory}',
};
for (let attempt = 0; attempt < 60; attempt++) {
  const response = await fetch('http://127.0.0.1:4096/api/rpc/brain.lifecycle/prepareTemplate', {
    method: 'POST', headers, body: JSON.stringify({ input: {} }),
  });
  const text = await response.text();
  if (response.ok) { console.log('prepared ' + JSON.stringify(JSON.parse(text).output)); process.exit(0); }
  if (!text.includes('rpc.unavailable')) throw new Error('prepareTemplate answered HTTP ' + response.status);
  await setTimeout(1000);
}
throw new Error('brain.lifecycle did not become available');
`)}`,
    ].join("\n"),
  );

  const reported = output
    .split("\n")
    .findLast((line) => line.startsWith("prepared "))
    ?.slice("prepared ".length);

  if (reported === undefined) throw new Error("The Brain did not report the template");

  const prepared = Schema.decodeUnknownSync(PreparedTemplate)(reported);

  return prepared.ok
    ? { outcome: "ready", checkpoint: prepared.checkpoint, built: prepared.built }
    : { outcome: "failed", reason: prepared.error };
}

/** The deploy's preparation: it reports a failure instead of throwing, so it can't fail a release. */
export function tryPrepareTemplate(command: Command, selected: Settings): TemplatePreparation {
  try {
    return prepareTemplate(command, selected);
  } catch (error) {
    return {
      outcome: "failed",
      reason: error instanceof Error ? error.message : "template preparation failed",
    };
  }
}
