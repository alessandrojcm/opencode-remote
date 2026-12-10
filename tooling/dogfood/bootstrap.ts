import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { SandboxNetwork } from "@remote-opencode/contracts";
import { Schema } from "effect";

/**
 * How the Brain reaches the Sandbox, as `BRAIN_SANDBOX_TRANSPORT` names it:
 *
 * - `sprite-proxy` (Sprites 1, the default): sshd on loopback, reached through a `sprite proxy`
 *   ProxyCommand holding the Brain's broad token.
 * - `sprites-internal` (Sprites 2): sshd as a TCP Sprite service, reached over the internal
 *   network through the org label grant. The bootstrap labels both Sprites at creation, the
 *   Brain's file holds its `sbx-` child token (never the root), and the Brain is the default
 *   `http` service, the only one the Sprite URL routes to. `sprite proxy` does not work on
 *   Sprites 2 (bad handshake), so there is no operator SSH: use `sprite console`.
 */
const Transport = Schema.Literals(["sprite-proxy", "sprites-internal"]);

export type Transport = typeof Transport.Type;

// effect-boundary: operator-only Node provisioning entrypoint, outside the product runtime.
const Settings = Schema.Struct({
  organization: Schema.String,
  brain: Schema.String,
  sandbox: Schema.String,
  repository: Schema.String,
  ref: Schema.String,
  directory: Schema.String,
  transport: Transport,
});

export type Settings = typeof Settings.Type;

const State = Schema.Struct({
  owner: Schema.String,
  organization: Schema.String,
  brain: Schema.String,
  sandbox: Schema.String,
  repository: Schema.String,
  directory: Schema.String,
});

export type State = typeof State.Type;

export type Command = (program: string, args: readonly string[], input?: string) => string;

export const home = "/home/sprite";
export const configDirectory = `${home}/.config/remote-opencode-dogfood`;
export const uploadDirectory = `${home}/remote-opencode-bootstrap`;
export const runtimeDirectory = `${home}/remote-opencode-runtime`;
export const releasesDirectory = `${home}/remote-opencode-releases`;

/** The release the last activation replaced; `rollback` reactivates it. */
export const previousRuntime = `${runtimeDirectory}.previous`;

/** Fixed install path of the Control plane's recovery command (`worker/src/config-recovery.ts`). */
export const recoveryInstallDirectory = `${home}/remote-opencode`;
export const projectDirectory = "/projects/remote-opencode";

const workspaces = [
  "brain",
  "contracts",
  "sandbox",
  "sprites",
  "sprites-api",
  "fs-agent",
  "worker",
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

export function settings(environment: NodeJS.ProcessEnv): Settings {
  const value = Schema.decodeUnknownSync(Settings)({
    organization: environment.DOGFOOD_ORG ?? "alessandro-cuppari",
    brain: environment.DOGFOOD_BRAIN ?? "brain-dogfood",
    sandbox: environment.DOGFOOD_SANDBOX ?? "sbx-dogfood",
    repository:
      environment.DOGFOOD_REPOSITORY ??
      "https://github.com/alessandrojcm/opencode-durable-objects.git",
    ref: environment.DOGFOOD_REF ?? "HEAD",
    directory: projectDirectory,
    transport: environment.DOGFOOD_TRANSPORT ?? "sprite-proxy",
  });

  for (const name of [value.organization, value.brain, value.sandbox])
    if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) throw new Error("Invalid organization or Sprite name");

  if (!value.brain.startsWith("brain-") || !value.sandbox.startsWith("sbx-"))
    throw new Error("Dogfood names must use brain- and sbx- prefixes");

  if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+(?:\.git)?$/.test(value.repository))
    throw new Error("Repository must be a credential-free GitHub HTTPS URL");

  if (!/^[A-Za-z0-9][A-Za-z0-9._/@~^{}-]*$/.test(value.ref)) throw new Error("Invalid source ref");

  return value;
}

export function run(program: string, args: readonly string[], input?: string): string {
  const result = spawnSync(program, args, {
    encoding: "utf8",
    input,
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });

  // Never include argv, stdin, child output or inherited credentials in an error.
  if (result.error || result.status !== 0) {
    const logs = path.resolve(".dogfood", "logs");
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

export function loadState(file: string, selected: Settings, create = true): State {
  if (!existsSync(file)) {
    if (!create) throw new Error("Existing dogfood ownership state is required for deploy");
    const state = { ...selected, owner: randomUUID() };
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(state, null, 2), { mode: 0o600, flag: "wx" });

    return state;
  }

  const state = Schema.decodeUnknownSync(State)(JSON.parse(readFileSync(file, "utf8")));

  for (const key of ["organization", "brain", "sandbox", "repository", "directory"] as const)
    if (state[key] !== selected[key]) throw new Error(`Dogfood state disagrees with ${key}`);

  if (!ownerPattern.test(state.owner)) throw new Error("Invalid ownership marker");

  return state;
}

const ownerPattern = /^[a-f0-9-]{36}$/;

/**
 * Ownership for `deploy` and `rollback`, which never create one: the local state file, else
 * `DOGFOOD_OWNER` (CI has no `.dogfood/`). Either way the remote marker must still match it.
 */
export function ownedState(file: string, selected: Settings, environment: NodeJS.ProcessEnv) {
  const owner = environment.DOGFOOD_OWNER?.trim();

  if (existsSync(file)) {
    const state = loadState(file, selected, false);

    if (owner && owner !== state.owner)
      throw new Error("DOGFOOD_OWNER disagrees with the local ownership state");

    return state;
  }

  if (!owner) throw new Error("Existing dogfood ownership state or DOGFOOD_OWNER is required");

  if (!ownerPattern.test(owner)) throw new Error("Invalid ownership marker");

  return { ...selected, owner } satisfies State;
}

/**
 * The token the `sprite` CLI uses for deploy, rollback and verify: the file a CI job wrote its
 * short-lived child token to (`SPRITES_DEPLOY_TOKEN_FILE`), else the operator's root token.
 */
export function spriteToken(environment: NodeJS.ProcessEnv): string | undefined {
  const file = environment.SPRITES_DEPLOY_TOKEN_FILE;

  if (file) {
    const token = readFileSync(file, "utf8").trim();

    if (!token) throw new Error("SPRITES_DEPLOY_TOKEN_FILE is empty");

    return token;
  }

  return environment.SPRITES2_ROOT_TOKEN || environment.SPRITES2_TOKEN || undefined;
}

/** The digest `deploy` would activate for the local emitted build (its release directory name). */
export function runtimeDigest(root: string): string {
  const temp = mkdtempSync(path.join(os.tmpdir(), "dogfood-digest-"));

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

export function remote(
  command: Command,
  selected: Settings,
  host: string,
  line: string,
  input?: string,
) {
  const args = ["exec", "-o", selected.organization, "-s", host, "--no-port-forward"];

  if (input === undefined) args.push("--no-stdin");

  return command("sprite", [...args, "--", "bash", "-c", line], input);
}

export function ensureSprite(
  command: Command,
  selected: Settings,
  host: string,
  owner: string,
): void {
  const names = command("sprite", ["list", "-o", selected.organization, "--prefix", host]).split(
    /\s+/,
  );

  const marker = `${configDirectory}/owner`;

  if (names.includes(host)) {
    const actual = remote(command, selected, host, `cat ${quote(marker)}`);

    if (actual !== owner) throw new Error(`Refusing to adopt unowned Sprite ${host}`);

    return;
  }

  // Sprites 2: only the root token may label, and the org grant joins these labels.
  const labels =
    selected.transport === "sprites-internal"
      ? [
          "--label",
          host === selected.brain ? SandboxNetwork.brainLabel : SandboxNetwork.sandboxLabel,
        ]
      : [];

  command("sprite", ["create", "-o", selected.organization, "--skip-console", ...labels, host]);
  remote(
    command,
    selected,
    host,
    `umask 077; mkdir -p ${quote(configDirectory)} ${quote(uploadDirectory)}; printf %s ${quote(owner)} > ${quote(marker)}`,
  );
}

/** Where this target's local ownership state and operator files live (ignored `.dogfood/`). */
export function localDirectory(root: string, selected: Settings) {
  return selected.transport === "sprites-internal"
    ? path.join(root, ".dogfood", "sprites-2")
    : path.join(root, ".dogfood");
}

function push(
  command: Command,
  selected: Settings,
  host: string,
  source: string,
  destination: string,
) {
  command("sprite", [
    "file",
    "push",
    "-o",
    selected.organization,
    "-s",
    host,
    "--parents",
    source,
    destination,
  ]);

  // Sprites 2 writes pushed files as root; the Sprite user must own (and chmod) them.
  if (selected.transport === "sprites-internal")
    remote(command, selected, host, `sudo chown sprite:sprite ${quote(destination)}`);
}

/** The Sandbox's sshd as the Brain reaches it: `sprite proxy` (Sprites 1) or the internal network. */
export function sshConfiguration(selected: Settings, publicHostKey: string) {
  const internal = selected.transport === "sprites-internal";

  return {
    knownHosts: `${selected.sandbox} ${publicHostKey}\n`,
    config: [
      `Host ${selected.sandbox}`,
      `  HostName ${internal ? `sshd--${selected.sandbox}.sprite.internal` : selected.sandbox}`,
      `  HostKeyAlias ${selected.sandbox}`,
      "  User sprite",
      "  Port 2222",
      "  BatchMode yes",
      "  IdentitiesOnly yes",
      `  IdentityFile ${configDirectory}/ssh-key`,
      `  UserKnownHostsFile ${configDirectory}/known_hosts`,
      "  StrictHostKeyChecking yes",
      "  ControlMaster auto",
      "  ControlPersist 60",
      ...(internal
        ? [
            // `brain-service` finds leftover internal masters by this title; a cold wake takes 2-4 s.
            "  ControlPath /tmp/ro-%C",
            "  ConnectTimeout 30",
            "  ServerAliveInterval 15",
            "  ServerAliveCountMax 4",
          ]
        : [
            `  ControlPath ${configDirectory}/ssh-%C`,
            `  ProxyCommand ${uploadDirectory}/sandbox-proxy`,
          ]),
      "",
    ].join("\n"),
  };
}

function prepareTransport(command: Command, selected: Settings, temp: string) {
  const key = `${configDirectory}/ssh-key`;

  const publicKey = remote(
    command,
    selected,
    selected.brain,
    `umask 077; if [ ! -f ${quote(key)} ]; then ssh-keygen -q -t ed25519 -N '' -f ${quote(key)}; fi; cat ${quote(`${key}.pub`)}`,
  );

  const authorization = path.join(temp, "authorized_keys");
  writeFileSync(authorization, `${publicKey}\n`);
  push(command, selected, selected.sandbox, authorization, `${configDirectory}/authorized_keys`);
  const network = selected.transport === "sprites-internal" ? " internal" : "";
  remote(
    command,
    selected,
    selected.sandbox,
    `bash ${uploadDirectory}/setup-sshd.sh ${quote(configDirectory)}${network}`,
  );

  const hostKey = remote(
    command,
    selected,
    selected.sandbox,
    `cat ${configDirectory}/ssh_host_ed25519_key.pub`,
  );

  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+(?: .*)?$/.test(hostKey))
    throw new Error("Invalid SSH host key");
  const ssh = sshConfiguration(selected, hostKey);

  for (const [name, content] of [
    ["ssh-config", ssh.config],
    ["known_hosts", ssh.knownHosts],
  ] as const) {
    const file = path.join(temp, name);
    writeFileSync(file, content);
    push(command, selected, selected.brain, file, `${configDirectory}/${name}`);
  }

  if (selected.transport === "sprites-internal") {
    remote(
      command,
      selected,
      selected.brain,
      `chmod 600 ${configDirectory}/ssh-config ${configDirectory}/known_hosts`,
    );

    return;
  }

  const proxy = path.join(temp, "sandbox-proxy");
  writeFileSync(
    proxy,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      `export SPRITE_TOKEN="$(cat ${quote(`${configDirectory}/sandbox-token`)})"`,
      `exec ${home}/.local/bin/sprite proxy -o ${quote(selected.organization)} -s ${quote(selected.sandbox)} -W :2222`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  push(command, selected, selected.brain, proxy, `${uploadDirectory}/sandbox-proxy`);
  remote(
    command,
    selected,
    selected.brain,
    `chmod 700 ${uploadDirectory}/sandbox-proxy; chmod 600 ${configDirectory}/ssh-config ${configDirectory}/known_hosts`,
  );
}

/**
 * Private local key for operator SSH; the Brain receives only its public half. Sprites 2 has no
 * `sprite proxy`, so there only the TUI launcher is installed (run it from `sprite console`).
 */
export function prepareOperator(command: Command, selected: Settings, root: string) {
  const directory = localDirectory(root, selected);
  mkdirSync(directory, { recursive: true, mode: 0o700 });

  if (selected.transport === "sprites-internal") {
    installLauncher(command, selected, directory);

    return;
  }

  const key = path.join(directory, "operator-key");

  if (!existsSync(key)) command("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);

  push(command, selected, selected.brain, `${key}.pub`, `${configDirectory}/authorized_keys`);
  remote(
    command,
    selected,
    selected.brain,
    `bash ${uploadDirectory}/setup-sshd.sh ${quote(configDirectory)}`,
  );

  const hostKey = remote(
    command,
    selected,
    selected.brain,
    `cat ${configDirectory}/ssh_host_ed25519_key.pub`,
  );

  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+(?: .*)?$/.test(hostKey))
    throw new Error("Invalid Brain SSH host key");
  const sprite = command("which", ["sprite"]);

  if (!path.isAbsolute(sprite) || /\s/.test(sprite))
    throw new Error("Sprite CLI needs a whitespace-free absolute path for SSH ProxyCommand");
  writeFileSync(path.join(directory, "known_hosts"), `${selected.brain} ${hostKey}\n`, {
    mode: 0o600,
  });
  writeFileSync(
    path.join(directory, "ssh-config"),
    [
      `Host ${selected.brain}`,
      `  HostName ${selected.brain}`,
      `  HostKeyAlias ${selected.brain}`,
      "  User sprite",
      "  Port 2222",
      "  IdentitiesOnly yes",
      "  BatchMode yes",
      `  IdentityFile "${key}"`,
      `  UserKnownHostsFile "${path.join(directory, "known_hosts")}"`,
      "  StrictHostKeyChecking yes",
      `  ProxyCommand ${sprite} proxy -o ${selected.organization} -s ${selected.brain} -W :2222`,
      "",
    ].join("\n"),
    { mode: 0o600 },
  );

  installLauncher(command, selected, directory);
}

/** The Brain's `dogfood` TUI launcher and the logical Project directory (never a checkout). */
function installLauncher(command: Command, selected: Settings, directory: string) {
  const launcher = path.join(directory, "dogfood");
  writeFileSync(
    launcher,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'export PATH="$HOME/.local/node/bin:$HOME/.local/bin:/.sprite/bin:$PATH"',
      `export OPENCODE_PASSWORD="$(cat ${quote(`${configDirectory}/brain-password`)})"`,
      // Passing the logical path must not create a Project checkout on the Brain.
      `exec opencode --server http://127.0.0.1:4096 ${quote(selected.directory)} "$@"`,
      "",
    ].join("\n"),
    { mode: 0o700 },
  );
  push(command, selected, selected.brain, launcher, `${home}/.local/bin/dogfood`);
  remote(
    command,
    selected,
    selected.brain,
    `chmod 700 ${home}/.local/bin/dogfood; sudo install -d -o sprite -g sprite /projects; sudo install -d -o sprite -g sprite ${quote(selected.directory)}`,
  );
}

function installProject(command: Command, selected: Settings, bundle: string, revision: string) {
  push(command, selected, selected.sandbox, bundle, `${uploadDirectory}/source.bundle`);
  // Existing work is never reset, fetched, checked out or overlaid on a repeat apply.
  remote(
    command,
    selected,
    selected.sandbox,
    [
      "set -euo pipefail",
      `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
      `sudo install -d -o sprite -g sprite /projects`,
      `if [ ! -e ${quote(selected.directory)} ]; then`,
      `git clone ${uploadDirectory}/source.bundle ${quote(selected.directory)}`,
      `git -C ${quote(selected.directory)} checkout -b dogfood ${quote(revision)}`,
      `git -C ${quote(selected.directory)} remote set-url origin ${quote(selected.repository)}`,
      "fi",
      `test "$(git -C ${quote(selected.directory)} remote get-url origin)" = ${quote(selected.repository)}`,
      `cd ${quote(selected.directory)}`,
      "mise trust --yes mise.toml",
      "mise install",
      "mise exec -- pnpm install --frozen-lockfile",
      `rm ${uploadDirectory}/source.bundle`,
    ].join("\n"),
  );
}

/**
 * The Brain's Sprite Service. On Sprites 2 the Sprite URL routes only to the default `http`
 * service, which cannot be deleted; `create` replaces its definition.
 */
export function brainService(selected: Settings) {
  const start = `--cmd /bin/bash --args ${uploadDirectory}/start-brain.sh --dir ${runtimeDirectory} --http-port 4096`;

  return selected.transport === "sprites-internal"
    ? [`sprite-env services create http ${start} >/dev/null`, "sprite-env services restart http"]
    : [
        `sprite-env services create brain ${start} --no-stream`,
        "sprite-env services restart brain --no-stream",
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
    selected.brain,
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
      `if [ -e ${recoveryInstallDirectory} ] && [ ! -L ${recoveryInstallDirectory} ]; then echo 'Refusing to overwrite a non-symlink recovery install' >&2; exit 1; fi`,
      `ln -sfn ${runtimeDirectory} ${recoveryInstallDirectory}.next`,
      `mv -Tf ${recoveryInstallDirectory}.next ${recoveryInstallDirectory}`,
      `chmod 700 ${uploadDirectory}/start-brain.sh`,
      ...brainService(selected),
      `rm ${uploadDirectory}/runtime.tar.gz`,
    ].join("\n"),
  );
}

/** Update only an already-owned Brain; preserve Sandbox setup, routes, keys and credentials. */
export function deployRuntime(command: Command, selected: Settings, state: State, root: string) {
  requireOwnedBrain(command, selected, state, "deploy to");
  const temp = mkdtempSync(path.join(os.tmpdir(), "dogfood-deploy-"));

  try {
    const runtime = path.join(temp, "runtime");
    const digest = stageRuntime(root, runtime);
    const archive = path.join(temp, "runtime.tar.gz");
    command("tar", ["-czf", archive, "-C", runtime, "."]);
    const archiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    push(command, selected, selected.brain, archive, `${uploadDirectory}/runtime.tar.gz`);
    push(
      command,
      selected,
      selected.brain,
      path.join(root, "tooling/dogfood/start-brain.sh"),
      `${uploadDirectory}/start-brain.sh`,
    );
    activateRuntime(command, selected, `${releasesDirectory}/${digest}`, archiveDigest);

    return digest;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function requireOwnedBrain(command: Command, selected: Settings, state: State, verb: string) {
  const owner = remote(
    command,
    selected,
    selected.brain,
    `cat ${quote(`${configDirectory}/owner`)}`,
  );

  if (owner !== state.owner)
    throw new Error(`Refusing to ${verb} unowned Sprite ${selected.brain}`);
}

export type Rollback =
  | { readonly outcome: "rolled-back"; readonly from: string; readonly to: string }
  | { readonly outcome: "unchanged"; readonly active: string };

const digestPattern = /^[a-f0-9]{64}$/;

/** The digest of the Brain's active release, or `undefined` before the first activation. */
export function activeRuntime(command: Command, selected: Settings, state: State) {
  requireOwnedBrain(command, selected, state, "read");

  const active = remote(command, selected, selected.brain, `readlink ${runtimeDirectory} || true`);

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
  state: State,
  failed?: string,
  replaced?: string,
): Rollback {
  if (failed !== undefined && !digestPattern.test(failed))
    throw new Error("The failed release must be a runtime digest");

  if (replaced !== undefined && !digestPattern.test(replaced))
    throw new Error("The replaced release must be a runtime digest");

  if (replaced !== undefined && failed === undefined)
    throw new Error("The replaced release needs the failed release");

  requireOwnedBrain(command, selected, state, "roll back");

  if (failed !== undefined && failed === replaced) return { outcome: "unchanged", active: failed };

  const output = remote(command, selected, selected.brain, rollbackScript(selected, failed));
  const [outcome, first = "", second = ""] = output.split("\n").at(-1)?.split(" ") ?? [];
  const from = path.basename(first);

  if (outcome === "unchanged") return { outcome, active: from };

  if (outcome === "rolled-back") return { outcome, from, to: path.basename(second) };

  throw new Error("Rollback did not report its outcome");
}

export function rollbackScript(selected: Settings, failed?: string) {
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
    ...brainService(selected).map((line) => `${line} >/dev/null`),
    `echo "rolled-back $active $previous"`,
  ].join("\n");
}

/** Prints `present` when the Brain's Sprites token file is non-empty. */
const brainTokenCheck = `test -s ${configDirectory}/sandbox-token && echo present || echo absent`;

export function provision(
  command: Command,
  selected: Settings,
  state: State,
  root: string,
  token: string,
) {
  if (!token.trim()) throw new Error("SPRITE_TOKEN is required; no resources were changed");
  const revision = command("git", ["rev-parse", "--verify", `${selected.ref}^{commit}`]);

  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error("Source ref did not resolve to a commit");
  const temp = mkdtempSync(path.join(os.tmpdir(), "dogfood-bootstrap-"));

  try {
    const runtime = path.join(temp, "runtime");
    const digest = stageRuntime(root, runtime);
    const archive = path.join(temp, "runtime.tar.gz");
    command("tar", ["-czf", archive, "-C", runtime, "."]);
    const archiveDigest = createHash("sha256").update(readFileSync(archive)).digest("hex");
    const bundle = path.join(temp, "source.bundle");
    command("git", ["bundle", "create", bundle, selected.ref]);

    const manifest = Schema.decodeUnknownSync(
      Schema.Struct({
        engines: Schema.Struct({ node: Schema.String }),
        packageManager: Schema.String,
      }),
    )(JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")));

    const brainManifest = Schema.decodeUnknownSync(
      Schema.Struct({ dependencies: Schema.Struct({ "@opencode/server": Schema.String }) }),
    )(JSON.parse(readFileSync(path.join(root, "brain", "package.json"), "utf8")));

    const pnpmVersion = /^pnpm@(\d+\.\d+\.\d+)$/.exec(manifest.packageManager)?.[1];

    if (!pnpmVersion) throw new Error("Expected an exact pnpm packageManager pin");

    for (const host of [selected.brain, selected.sandbox])
      ensureSprite(command, selected, host, state.owner);

    for (const host of [selected.brain, selected.sandbox]) {
      for (const script of ["setup-host.sh", "setup-sshd.sh", "start-brain.sh"])
        push(
          command,
          selected,
          host,
          path.join(root, "tooling", "dogfood", script),
          `${uploadDirectory}/${script}`,
        );

      remote(
        command,
        selected,
        host,
        `bash ${uploadDirectory}/setup-host.sh ${host === selected.brain ? "brain" : "sandbox"} ${quote(manifest.engines.node)} ${quote(pnpmVersion)} ${quote(brainManifest.dependencies["@opencode/server"])}`,
      );
    }

    const release = `${releasesDirectory}/${digest}`;

    if (selected.transport === "sprites-internal") {
      // `token` is the root here and never leaves this machine. The root setup labels and grants;
      // the Brain's file gets its own `sbx-` child, minted once and later only rotated.
      const tokens = (...args: string[]) =>
        command("env", [
          `SPRITES_BRAIN=${selected.brain}`,
          process.execPath,
          path.join(root, "tooling", "sprites-tokens.ts"),
          ...args,
        ]);

      tokens("setup");

      if (remote(command, selected, selected.brain, brainTokenCheck) !== "present")
        tokens("rotate", "brain");
    } else {
      remote(
        command,
        selected,
        selected.brain,
        `umask 077; cat > ${configDirectory}/sandbox-token.pending; mv ${configDirectory}/sandbox-token.pending ${configDirectory}/sandbox-token`,
        token,
      );
    }

    const transport = path.join(temp, "sandbox-transport");
    writeFileSync(transport, selected.transport);
    push(command, selected, selected.brain, transport, `${configDirectory}/sandbox-transport`);
    remote(
      command,
      selected,
      selected.brain,
      `umask 077; if [ ! -f ${configDirectory}/brain-password ]; then openssl rand -hex 32 > ${configDirectory}/brain-password; fi`,
    );
    prepareTransport(command, selected, temp);
    installProject(command, selected, bundle, revision);

    push(command, selected, selected.brain, archive, `${uploadDirectory}/runtime.tar.gz`);
    const routes = path.join(temp, "routes.json");
    writeFileSync(
      routes,
      JSON.stringify({
        sandboxes: {
          [selected.sandbox]: {
            ssh: { host: selected.sandbox, options: ["-F", `${configDirectory}/ssh-config`] },
          },
        },
        routes: [{ prefix: selected.directory, sandbox: selected.sandbox }],
      }),
    );
    push(command, selected, selected.brain, routes, `${configDirectory}/routes.json`);
    const organization = path.join(temp, "sprites-org");
    writeFileSync(organization, selected.organization);
    push(command, selected, selected.brain, organization, `${configDirectory}/sprites-org`);
    activateRuntime(command, selected, release, archiveDigest);

    return { revision, digest };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function verify(command: Command, selected: Settings) {
  return remote(
    command,
    selected,
    selected.brain,
    [
      "set -euo pipefail",
      `export PATH="${home}/.local/bin:/.sprite/bin:$PATH"`,
      `ssh -F ${configDirectory}/ssh-config ${quote(selected.sandbox)} ${quote(`test -d ${selected.directory}/.git && test -z "\${SPRITE_TOKEN:-}"`)}`,
      `test ! -e ${quote(`${selected.directory}/package.json`)}`,
      // The password stays inside the Brain process environment, not URL/argv.
      `node --input-type=module -e ${quote(`
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
const password = readFileSync('${configDirectory}/brain-password', 'utf8').trim();
const headers = { Authorization: 'Basic ' + Buffer.from('opencode:' + password).toString('base64'), 'x-opencode-directory': '${selected.directory}' };
let ready = false;
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    const response = await fetch('http://127.0.0.1:4096/api/info', { headers, signal: AbortSignal.timeout(5000) });
    if (response.ok) { ready = true; break; }
  } catch {}
  await setTimeout(1000);
}
if (!ready) throw new Error('Brain readiness timed out');
const file = await fetch('http://127.0.0.1:4096/api/fs/read/package.json', { headers, signal: AbortSignal.timeout(30000) });
if (!file.ok || !(await file.text()).includes('remote-opencode')) throw new Error('Routed Project read failed');
console.log('Authenticated Brain API, routed Project read and Sandbox SSH verified');
const created = await fetch('http://127.0.0.1:4096/api/shell', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'pwd; test -z "\${SPRITE_TOKEN:-}" && printf DOGFOOD_NO_TOKEN' }), signal: AbortSignal.timeout(30000) });
if (!created.ok) throw new Error('Routed shell creation failed');
const { data: { id } } = await created.json();
let complete = false;
for (let attempt = 0; attempt < 60; attempt++) {
  const status = await fetch('http://127.0.0.1:4096/api/shell/' + encodeURIComponent(id), { headers, signal: AbortSignal.timeout(5000) });
  if (!status.ok) throw new Error('Shell status unavailable');
  if ((await status.json()).data.status !== 'running') { complete = true; break; }
  await setTimeout(500);
}
if (!complete) throw new Error('Routed shell timed out');
const output = await fetch('http://127.0.0.1:4096/api/shell/' + encodeURIComponent(id) + '/output', { headers, signal: AbortSignal.timeout(5000) });
const { data: { output: text } } = await output.json();
if (!text.includes('${selected.directory}') || !text.includes('DOGFOOD_NO_TOKEN')) throw new Error('Routed shell proof failed');
await fetch('http://127.0.0.1:4096/api/shell/' + encodeURIComponent(id), { method: 'DELETE', headers: { ...headers, 'Content-Type': 'application/json' }, body: '{}' });
console.log('Routed shell cwd and absent Sandbox Sprite token verified');
`)}`,
    ].join("\n"),
  );
}
