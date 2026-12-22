import { createHash } from "node:crypto";
import path from "node:path";
import { SandboxNetwork } from "@remote-opencode/contracts";
import { Sprites, type CheckpointInfo } from "@remote-opencode/sprites";
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema, Semaphore } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import {
  SANDBOX_SSH_PORT,
  sandboxKnownHosts,
  sandboxSshKey,
} from "../routing/sprites-transport.ts";
import {
  type FsAgentPackage,
  fsAgentInstallLines,
  fsAgentVersionLines,
} from "../files/sandbox-fs-agent.ts";
import { BASE_SETUP } from "./base-setup.ts";

/** A Sandbox could not be created or made reachable. Credential-safe. */
export class ProvisionError extends Schema.TaggedError<ProvisionError>()("ProvisionError", {
  sandbox: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/**
 * `create` found a Sandbox with that name already there and made nothing. The Sprite is someone
 * else's (another Project's, or one made outside the Brain), so the caller must not record it as
 * its own or ever destroy it.
 */
export class SandboxExists extends Schema.TaggedError<SandboxExists>()("SandboxExists", {
  sandbox: Schema.String,
}) {
  override get message() {
    return `Sandbox ${this.sandbox} already exists; refusing to adopt it`;
  }
}

/** The template checkpoint Sandboxes fork from; `built` when this call made it. */
export interface PreparedTemplate {
  readonly checkpoint: string;
  readonly built: boolean;
}

/** Creating a Project's Sandbox and making it reachable through the Brain's transport. */
export interface SandboxProvisionerInterface {
  /** Creates Sandbox `name`. Fails with `SandboxExists`, creating nothing, when it already exists. */
  readonly create: (name: string) => Effect.Effect<void, ProvisionError | SandboxExists>;
  /** Makes an existing Sandbox reachable through the Brain's transport. Idempotent. */
  readonly connect: (name: string) => Effect.Effect<void, ProvisionError>;
  /** Destroys Sandbox `name` and everything on it. Succeeds when it does not exist. */
  readonly destroy: (name: string) => Effect.Effect<void, ProvisionError>;
  /**
   * Makes sure the template has the checkpoint `create` forks, building it when missing, so the
   * first creation after a release does not wait for a build. Idempotent.
   */
  readonly prepareTemplate: Effect.Effect<PreparedTemplate, ProvisionError>;
}

export interface SpriteProvisionerOptions {
  /** Brain-owned ssh state: key and pinned host keys (`sandboxSshKey`, `sandboxKnownHosts`). */
  readonly directory: string;
  /**
   * The label the org grant targets. A Sandbox gets it from the template it is forked from,
   * never from the Brain: a restricted Brain token cannot choose labels.
   */
  readonly sandboxLabel: string;
  /**
   * The template Sprite every Sandbox is forked from (`SandboxNetwork.template`). The one-time
   * root setup creates it with `sandboxLabel`; the Brain prepares and checkpoints its contents.
   */
  readonly template: string;
  /** The fs agent the template carries: the Brain's pin (`SandboxFsAgent`'s package). */
  readonly fsAgent: FsAgentPackage;
  /** Template checkpoints kept, the current one included (3). */
  readonly keepCheckpoints?: number | undefined;
}

/** The Sprite service name of every Sandbox's sshd; the internal host is `sshd--<sandbox>`. */
export const SSHD_SERVICE = SandboxNetwork.service;

/**
 * The sshd configuration every Sandbox runs: key-only on port 2222. Kept equal to
 * `tooling/deploy/setup-sshd.sh` by `test/provisioner.test.ts`.
 *
 * - `PerSourcePenalties no`: every connection arrives from one address (the internal network's
 *   198.18.0.1), so OpenSSH's penalties would refuse all ssh for 16 s
 *   after a burst, which looks like a hang (ticket 53).
 * - `MaxSessions`/`MaxStartups`: the Brain multiplexes every process, file agent and watch over
 *   one ControlMaster, and a cold burst opens many connections at once; the defaults (10) refused
 *   sessions in a 20-session burst (ticket 61).
 * - `ClientAlive*`: a sleeping Brain stops answering, so sshd drops its connections within two
 *   minutes and they stop holding the Sandbox awake; the Brain reconnects when it wakes.
 */
export const SSHD_CONFIG = `Port 2222
ListenAddress 0.0.0.0
HostKey $host_key
AuthorizedKeysFile $authorized_keys
PidFile $config_dir/sshd.pid
PasswordAuthentication no
KbdInteractiveAuthentication no
ChallengeResponseAuthentication no
PermitRootLogin no
PubkeyAuthentication yes
AuthenticationMethods publickey
UsePAM yes
PermitEmptyPasswords no
UseDNS no
PerSourcePenalties no
MaxSessions 128
MaxStartups 64:30:256
ClientAliveInterval 30
ClientAliveCountMax 4
X11Forwarding no
PrintMotd no
Subsystem sftp internal-sftp`;

/**
 * The sshd Service command, run as root: regenerates the host key when it was made on another
 * Sprite (a fork shares its template's disk, host key included; a Sprite's hostname is its
 * name), then runs sshd. Arguments: the config and the host key.
 */
export const SSHD_START = [
  "#!/usr/bin/env bash",
  "set -euo pipefail",
  "config=$1 host_key=$2",
  'if [ "$(cat "$host_key.owner" 2>/dev/null)" != "$(hostname)" ]; then',
  '  rm -f "$host_key" "$host_key.pub"',
  "  ssh-keygen -q -t ed25519 -N '' -f \"$host_key\" >&2",
  '  hostname > "$host_key.owner"',
  // Owned like their directory, so the Sandbox user's setup can still replace them.
  '  chown --reference="${host_key%/*}" "$host_key" "$host_key.pub" "$host_key.owner"',
  "fi",
  "install -d -m 755 /run/sshd",
  'exec /usr/sbin/sshd -D -e -f "$config"',
].join("\n");

/**
 * Installs what the routed transport and base setup need: sshd, rsync, git, curl and gnupg, plus
 * the D-Bus session bus and gnome-keyring binaries GitButler's secret-service token storage
 * requires. The stock image ships neither (`but` then runs but loses its forge token with a
 * DBus autolaunch error); actually persisting it also needs a running session bus with an
 * unlocked keyring, verified live in a Sandbox under `dbus-run-session`.
 */
const PACKAGES = [
  'need=""',
  '[ -x /usr/sbin/sshd ] || need="$need openssh-server"',
  'command -v rsync >/dev/null || need="$need rsync"',
  'command -v git >/dev/null || need="$need git"',
  'command -v curl >/dev/null || need="$need curl"',
  'command -v gpg >/dev/null || need="$need gnupg"',
  'command -v dbus-daemon >/dev/null || need="$need dbus gnome-keyring"',
  'command -v gnome-keyring-daemon >/dev/null || need="$need dbus gnome-keyring"',
  'if [ -n "$need" ]; then',
  "  export DEBIAN_FRONTEND=noninteractive",
  "  sudo apt-get update -qq >&2",
  "  sudo apt-get install -y -qq --no-install-recommends $need >&2",
  "fi",
];

/**
 * Rex Server (Superlogical), pinned. It is proprietary and its terms grant no redistribution, so
 * the public base image does not carry it: the template build installs Superlogical's own .deb,
 * checked against this digest, and every fork inherits it. The package enables no unit and the
 * install starts nothing; the first `rex -S ssh://…` connection starts a personal server.
 * No Rex identity or state is made here, so forks share none.
 */
export const REX = {
  version: "1.0.1",
  sha256: "184bdd3c16baac8f9aa5b9624b129962ad3e9e6b717b13a6388be1ee07a13810",
} as const;

/** Installs `REX` when the Sprite lacks that version. Idempotent; amd64 only, as Sprites are. */
const REX_INSTALL = [
  `rex_version=${REX.version}`,
  'if [ "$(dpkg-query -W -f=\'${Version}\' rex 2>/dev/null || true)" != "$rex_version" ]; then',
  '  [ "$(dpkg --print-architecture)" = amd64 ] || { echo "Rex is pinned for amd64 only" >&2; exit 65; }',
  "  rex_work=$(mktemp -d)",
  '  rex_deb="$rex_work/rex_${rex_version}_amd64.deb"',
  '  curl --fail --silent --show-error --location --proto \'=https\' --tlsv1.2 --retry 3 --output "$rex_deb" "https://pkgs.superlogical.com/rex/apt/pool/main/r/rex/rex_${rex_version}_amd64.deb"',
  `  echo "${REX.sha256}  $rex_deb" | sha256sum --check --quiet - >&2 || { echo "Rex package checksum verification failed" >&2; exit 1; }`,
  "  export DEBIAN_FRONTEND=noninteractive",
  // apt resolves the package's dependencies; the local file wins over Ubuntu's unrelated `rex`.
  '  sudo apt-get install -y -qq --no-install-recommends "$rex_deb" >&2',
  '  rm -rf "$rex_work"',
  '  [ "$(/usr/bin/rex version | head -n 1)" = "rex $rex_version" ] || { echo "Rex $rex_version did not install" >&2; exit 1; }',
  "fi",
];

/** PATH for Sprites exec scripts: the Sprites 2 image's `node`/`npm` are mise shims. */
const EXEC_PATH = 'export PATH="$HOME/.local/bin:/.sprite/bin:/usr/local/share/mise/shims:$PATH"';

/**
 * Runs once through Sprites exec on a new Sandbox, before ssh exists: installs what the routed
 * transport needs (a template fork already has it), authorizes `$1` as the only key and writes
 * the sshd config and Service command. A host key made on another Sprite (a fork's template) is
 * replaced. sshd is registered as a Sprite service through the API afterwards. Prints the config
 * directory, then the host public key last.
 */
export const infraSetup = () =>
  [
    "set -euo pipefail",
    EXEC_PATH,
    '[[ "$1" =~ ^ssh-ed25519\\ [A-Za-z0-9+/=]+(\\ [^[:cntrl:]]*)?$ ]] || { echo "invalid public key" >&2; exit 64; }',
    ...PACKAGES,
    'config_dir="$HOME/.config/remote-opencode/sshd"',
    'mkdir -p "$config_dir" && chmod 700 "$config_dir"',
    'host_key="$config_dir/ssh_host_ed25519_key"',
    'authorized_keys="$config_dir/authorized_keys"',
    'config="$config_dir/sshd_config"',
    'printf \'%s\\n\' "$1" > "$authorized_keys" && chmod 600 "$authorized_keys"',
    // As the Service command does: a key made on another Sprite (a fork's template) is replaced.
    'if [ "$(cat "$host_key.owner" 2>/dev/null)" != "$(hostname)" ]; then',
    '  rm -f "$host_key" "$host_key.pub"',
    "  ssh-keygen -q -t ed25519 -N '' -f \"$host_key\" >&2",
    '  hostname > "$host_key.owner"',
    "fi",
    '[ -f "$host_key.pub" ] || ssh-keygen -y -f "$host_key" > "$host_key.pub"',
    'chmod 600 "$host_key" && chmod 644 "$host_key.pub"',
    'cat > "$config" <<EOF',
    SSHD_CONFIG,
    "EOF",
    'chmod 600 "$config"',
    "sudo install -d -m 755 /run/sshd",
    'sudo /usr/sbin/sshd -t -f "$config"',
    'startup="$config_dir/start-sshd.sh"',
    "cat > \"$startup\" <<'EOF'",
    SSHD_START,
    "EOF",
    'chmod 700 "$startup"',
    "printf '%s\\n' \"$config_dir\"",
    'cat "$host_key.pub"',
  ].join("\n");

/**
 * The Sandbox template's contents, run through Sprites exec on the template before it is
 * checkpointed: the packages `infraSetup` would install (a base-image template has them), Rex
 * (`REX`), the pinned fs agent, then product base
 * setup (fnox, the Connector provider, login-shell activation; `BASE_SETUP` is idempotent, so a
 * fork's base setup finds it done). No key, sshd config or service: each fork gets its own
 * through `infraSetup()`, so no fork shares a host key or an authorized key.
 */
export const templateSetup = (fsAgent: FsAgentPackage) =>
  [
    "set -euo pipefail",
    EXEC_PATH,
    ...PACKAGES,
    'command -v node >/dev/null && command -v npm >/dev/null || { echo "node and npm are missing from the image" >&2; exit 65; }',
    ...REX_INSTALL,
    fsAgentInstallLines(fsAgent),
    "bash -s <<'REMOTE_OPENCODE_BASE_SETUP'",
    BASE_SETUP,
    "REMOTE_OPENCODE_BASE_SETUP",
  ].join("\n");

/** Prints the fs agent version installed for `fsAgent`: the template build's check. */
export const fsAgentCheck = (fsAgent: FsAgentPackage) =>
  ["set -eu", EXEC_PATH, fsAgentVersionLines(fsAgent)].join("\n");

/** Every template checkpoint this Brain makes starts with this; others are never pruned. */
export const TEMPLATE_CHECKPOINT_PREFIX = "ro-";

/**
 * The checkpoint id for a template built by `templateSetup(fsAgent)`: a digest of the script
 * (base tools, the fs agent's spec and version, base setup). Changing any of them names a new
 * checkpoint, so the next Sandbox creation rebuilds the template.
 */
export function templateCheckpoint(fsAgent: FsAgentPackage) {
  const digest = createHash("sha256").update(templateSetup(fsAgent)).digest("hex");

  return `${TEMPLATE_CHECKPOINT_PREFIX}${digest.slice(0, 16)}`;
}

/**
 * The template checkpoints to delete so at most `keep` of this Brain's remain, `current`
 * among them: the oldest first, never `current` or a checkpoint this Brain did not make.
 */
export function prunableCheckpoints(
  checkpoints: readonly CheckpointInfo[],
  current: string,
  keep: number,
) {
  const ours = checkpoints
    .filter((each) => each.id.startsWith(TEMPLATE_CHECKPOINT_PREFIX) && each.id !== current)
    .toSorted((a, b) => (a.createTime ?? "").localeCompare(b.createTime ?? ""));

  return ours.slice(0, Math.max(0, ours.length - Math.max(0, keep - 1))).map((each) => each.id);
}

const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\0\r\n]*)?$/;

const CONFIG_DIRECTORY = /^\/[^\0\r\n,]+$/;

/** How long infrastructure setup (package installs included) may take on a new Sprite. */
const INFRA_TIMEOUT = "10 minutes";

/** The end of a failed script's stderr, for a reason; setup scripts handle no Secret values. */
const tail = (stderr: string) => {
  const last = stderr.trim().split("\n").slice(-3).join("; ").slice(-300);

  return last ? `: ${last}` : "";
};

/** What infrastructure setup reported: where the sshd config lives and the host public key. */
interface InfraReport {
  readonly configDirectory: string;
  readonly hostKey: string;
}

/** The last two stdout lines of `infraSetup`, when well formed. */
export function infraReport(stdout: string): InfraReport | undefined {
  const [configDirectory = "", hostKey = ""] = stdout.trim().split("\n").slice(-2);

  return CONFIG_DIRECTORY.test(configDirectory) && HOST_KEY.test(hostKey)
    ? { configDirectory, hostKey }
    : undefined;
}

/** The Brain-side ssh state and the Sprites exec setup of a Sandbox's sshd. */
const spriteSsh = Effect.fn("SandboxProvisioner.spriteSsh")(function* (directory: string) {
  const sprites = yield* Sprites;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const key = sandboxSshKey(directory);
  const failed = (sandbox: string, reason: string) => new ProvisionError({ sandbox, reason });

  /** The Brain's own key pair, created once; only its public half leaves the Brain. */
  const publicKey = Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(directory, "known_hosts"), {
      recursive: true,
      mode: 0o700,
    });

    if (!(yield* fs.exists(key))) {
      const code = yield* Effect.scoped(
        spawner
          .spawn(
            ChildProcess.make(
              "ssh-keygen",
              ["-q", "-t", "ed25519", "-N", "", "-C", "remote-opencode-brain", "-f", key],
              {
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
              },
            ),
          )
          .pipe(Effect.flatMap((child) => child.exitCode)),
      );

      if (Number(code) !== 0) return yield* Effect.fail("ssh-keygen failed");
    }

    return (yield* fs.readFileString(`${key}.pub`)).trim();
  });

  /** Installs and configures sshd through Sprites exec; the report names its host key. */
  const setup = (name: string) =>
    Effect.gen(function* () {
      const publicHalf = yield* publicKey.pipe(
        Effect.mapError(() => failed(name, "The Brain's ssh key is unavailable")),
      );

      const result = yield* sprites
        .exec(name, ["bash", "-c", infraSetup(), "infra-setup", publicHalf], {
          timeout: INFRA_TIMEOUT,
        })
        .pipe(Effect.mapError(() => failed(name, "Sprites exec did not complete")));

      const report = infraReport(String(result.stdout));

      if (result.exitCode !== 0 || !report)
        return yield* failed(name, `Sandbox ssh setup failed (exit ${result.exitCode})`);

      return report;
    });

  /**
   * Pins `hostKey` for `name` alone (`HostKeyAlias`), replacing any earlier pin under that name.
   * The key was read through Sprites exec, an authenticated channel, so it is trusted.
   */
  const pin = (name: string, hostKey: string) =>
    fs
      .writeFileString(sandboxKnownHosts(directory, name), `${name} ${hostKey}\n`, { mode: 0o600 })
      .pipe(Effect.andThen(fs.chmod(sandboxKnownHosts(directory, name), 0o600)));

  return { sprites, failed, setup, pin };
});

export class SandboxProvisioner extends Context.Service<
  SandboxProvisioner,
  SandboxProvisionerInterface
>()("@remote-opencode/SandboxProvisioner") {
  /**
   * A Sprite per Sandbox, forked from a checkpoint of the labelled template, whose
   * sshd is a TCP Sprite service the Brain reaches over the internal network
   * (`spritesInternalTarget`). The one-time setup with the root token
   * (`tooling/sprites-tokens.ts setup`) owns the org grant, the labels and the template Sprite;
   * the Brain's restricted token can do neither, but it can fork, and a fork keeps its source's
   * labels.
   *
   * - `create` forks the template's checkpoint for the current `templateSetup`. Only when the fork
   *   answers `checkpoint_not_found` does it build and checkpoint the template through Sprites
   *   exec (pruning old ones to `keepCheckpoints`) and fork again. It never lists checkpoints
   *   first: Sprites answers 500 for a suspended Sprite's list, and an idle template is
   *   suspended. It refuses a fork without `sandboxLabel`.
   * - `connect` is the fork's first boot: it refuses a Sandbox without the label, writes sshd's
   *   config and a host key of its own (`infraSetup()`), registers sshd through the API
   *   and pins the host key. The fs agent is not checked again: the checkpoint id names its
   *   version, the template build checked it, and base setup installs the pin anyway.
   *
   * No credential is installed on the Sandbox or the template, and none is on the transport path.
   */
  static readonly layer = (options: SpriteProvisionerOptions) =>
    Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const { sprites, failed, setup, pin } = yield* spriteSsh(options.directory);
        const { template, fsAgent } = options;
        const label = options.sandboxLabel;
        const keep = options.keepCheckpoints ?? 3;
        const checkpoint = templateCheckpoint(fsAgent);
        const building = yield* Semaphore.make(1);

        /** Without the label the org grant does not reach it, and the Brain cannot add it. */
        const requireLabel = (name: string) =>
          sprites.get(name).pipe(
            Effect.catchTag("SpritesError", () =>
              Effect.fail(failed(name, "The Sandbox could not be read")),
            ),
            Effect.flatMap((info) =>
              info.labels.includes(label)
                ? Effect.void
                : Effect.fail(
                    failed(
                      name,
                      `The Sandbox lacks the ${label} label, so the Brain cannot reach it; create Sandboxes from the labelled template`,
                    ),
                  ),
            ),
          );

        const register = (name: string, report: InfraReport) =>
          Effect.gen(function* () {
            yield* sprites.putService(name, SSHD_SERVICE, {
              endpoint: { port: SANDBOX_SSH_PORT, protocol: "tcp" },
              restart: "always",
              process: {
                argv: [
                  "/usr/bin/sudo",
                  "/bin/bash",
                  `${report.configDirectory}/start-sshd.sh`,
                  `${report.configDirectory}/sshd_config`,
                  `${report.configDirectory}/ssh_host_ed25519_key`,
                ],
              },
              description: "remote-opencode Sandbox sshd",
            });

            const service = yield* sprites.getService(name, SSHD_SERVICE);

            if (service.endpoint?.protocol !== "tcp" || service.endpoint.port !== SANDBOX_SSH_PORT)
              return yield* failed(name, "sshd is not registered as a TCP service");
          }).pipe(
            Effect.catchTag("SpritesError", () =>
              Effect.fail(failed(name, "sshd could not be registered as a Sprite service")),
            ),
          );

        /** Runs a Sprites exec script on `name`; a nonzero exit fails with `reason`. */
        const exec = (name: string, script: string, reason: string) =>
          sprites.exec(name, ["bash", "-c", script], { timeout: INFRA_TIMEOUT }).pipe(
            Effect.mapError(() => failed(name, `${reason}: Sprites exec did not complete`)),
            Effect.flatMap((result) =>
              result.exitCode === 0
                ? Effect.succeed(String(result.stdout).trim())
                : Effect.fail(
                    failed(
                      name,
                      `${reason} (exit ${result.exitCode})${tail(String(result.stderr))}`,
                    ),
                  ),
            ),
          );

        /** The fs agent version installed on `name`, which must be the Brain's pin. */
        const checkAgent = (name: string) =>
          exec(name, fsAgentCheck(fsAgent), "The fs agent could not be checked").pipe(
            Effect.flatMap((version) =>
              version.split("\n").at(-1) === fsAgent.version
                ? Effect.void
                : Effect.fail(
                    failed(
                      name,
                      `The fs agent is ${version.split("\n").at(-1) || "missing"}, not the Brain's pin ${fsAgent.version}`,
                    ),
                  ),
            ),
          );

        /** Reading a Sprite works whatever its state, so this holds for a suspended template. */
        const requireTemplate = Effect.gen(function* () {
          const info = yield* sprites
            .get(template)
            .pipe(
              Effect.mapError(() =>
                failed(
                  template,
                  `The Sandbox template ${template} is missing; run tooling/sprites-tokens.ts setup with the root token`,
                ),
              ),
            );

          if (!info.labels.includes(label))
            return yield* failed(
              template,
              `The Sandbox template ${template} lacks the ${label} label; run tooling/sprites-tokens.ts setup`,
            );
        });

        /**
         * Builds and checkpoints the template for the current `templateSetup`, then prunes old
         * checkpoints. Only after a fork found no current checkpoint: listing a suspended Sprite's
         * checkpoints answers 500, while the build's exec wakes the template first.
         */
        const buildTemplate = Effect.gen(function* () {
          yield* Effect.logInfo("Building the Sandbox template", { template, checkpoint });
          yield* exec(template, templateSetup(fsAgent), "The Sandbox template could not be built");
          yield* checkAgent(template);
          yield* sprites
            .checkpoint(
              template,
              checkpoint,
              `remote-opencode Sandbox template, fs agent ${fsAgent.version}`,
            )
            .pipe(
              Effect.mapError(() =>
                failed(template, "The Sandbox template could not be checkpointed"),
              ),
            );

          // Old checkpoints only cost storage; a failed list or delete is logged, never fatal.
          const listed = yield* sprites.listCheckpoints(template).pipe(
            Effect.catchTag("SpritesError", (error) =>
              Effect.logWarning("The template's checkpoints could not be listed for pruning", {
                template,
                code: error.code,
              }).pipe(Effect.as([])),
            ),
          );

          yield* Effect.forEach(prunableCheckpoints(listed, checkpoint, keep), (old) =>
            sprites.deleteCheckpoint(template, old).pipe(
              Effect.catchTag("SpritesError", (error) =>
                Effect.logWarning("An old template checkpoint could not be deleted", {
                  template,
                  checkpoint: old,
                  code: error.code,
                }),
              ),
            ),
          );
        });

        /** Template builds this process completed, so a waiting creation knows to fork again. */
        const builds = yield* Ref.make(0);

        /**
         * Forks `name` from the current checkpoint; none when the template has no such checkpoint.
         * Sprites answers that fork with HTTP 404 `checkpoint_not_found` and creates nothing
         * (checked live with both version headers, 2026-12-16).
         */
        const forkFromCheckpoint = (name: string) =>
          sprites.fork(template, checkpoint, name).pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (error) => error.code === "checkpoint_not_found",
              () => Effect.succeedNone,
            ),
            Effect.mapError(() =>
              failed(name, "The Sandbox could not be forked from the template"),
            ),
          );

        /**
         * Forks Sandbox `name` from the template, refusing to adopt one that already exists. The
         * template is built only when its current checkpoint is missing, under one permit, so
         * concurrent creations build it once and the others fork from that build. A fork counts
         * against the token's creation allowance even when it fails, so a creation forks again
         * before building only if another build finished since its own attempt.
         */
        const fork = (name: string) =>
          Effect.gen(function* () {
            const existing = yield* sprites.get(name).pipe(Effect.option);

            if (Option.isSome(existing)) return yield* new SandboxExists({ sandbox: name });

            yield* requireTemplate;

            const before = yield* Ref.get(builds);
            const forked = yield* forkFromCheckpoint(name);

            const info = Option.isSome(forked)
              ? forked.value
              : yield* building.withPermits(1)(
                  Effect.gen(function* () {
                    if ((yield* Ref.get(builds)) !== before) {
                      const again = yield* forkFromCheckpoint(name);

                      if (Option.isSome(again)) return again.value;
                    }

                    yield* buildTemplate;
                    yield* Ref.update(builds, (count) => count + 1);

                    const built = yield* forkFromCheckpoint(name);

                    if (Option.isSome(built)) return built.value;

                    return yield* failed(
                      name,
                      "The template's checkpoint was missing right after it was made",
                    );
                  }),
                );

            if (!info.labels.includes(label))
              return yield* failed(
                name,
                `The fork lacks the ${label} label, so the Brain cannot reach it; check the template's labels`,
              );
          });

        /**
         * Builds the current checkpoint unless the template already has it. Unlike `create`, it
         * must know without forking, so it starts the template first: Sprites answers 500 for a
         * suspended Sprite's checkpoint list. The template idles back to sleep afterwards.
         */
        const prepareTemplate = building.withPermits(1)(
          Effect.gen(function* () {
            yield* requireTemplate;
            yield* sprites
              .start(template)
              .pipe(
                Effect.mapError(() =>
                  failed(template, "The Sandbox template could not be started"),
                ),
              );

            const listed = yield* sprites
              .listCheckpoints(template)
              .pipe(
                Effect.mapError(() =>
                  failed(template, "The template's checkpoints could not be listed"),
                ),
              );

            if (listed.some((each) => each.id === checkpoint))
              return { checkpoint, built: false } satisfies PreparedTemplate;

            yield* buildTemplate;
            yield* Ref.update(builds, (count) => count + 1);

            return { checkpoint, built: true } satisfies PreparedTemplate;
          }),
        );

        return SandboxProvisioner.of({
          // A restricted token cannot choose labels, even at creation: they come from the template.
          create: (name) => fork(name),
          prepareTemplate,
          connect: (name) =>
            Effect.gen(function* () {
              yield* requireLabel(name);

              const report = yield* setup(name);

              yield* register(name, report);
              yield* pin(name, report.hostKey).pipe(
                Effect.mapError(() => failed(name, "The Sandbox's host key could not be pinned")),
              );
            }),
          // A Sprite that is already gone is what destroying it wanted; the list says whether it is.
          destroy: (name) =>
            sprites.destroy(name).pipe(
              Effect.catchTag("SpritesError", () =>
                sprites.list().pipe(
                  Effect.flatMap((listed) =>
                    listed.some((each) => each.name === name)
                      ? Effect.fail(failed(name, "The Sandbox could not be destroyed"))
                      : Effect.void,
                  ),
                  Effect.catchTag("SpritesError", () =>
                    Effect.fail(failed(name, "The Sandbox could not be destroyed")),
                  ),
                ),
              ),
            ),
        });
      }),
    );

  /**
   * Sandboxes that share the Brain's disk (`SandboxTransports.layerLocal` or the fake ssh), for
   * fixtures and tests: nothing to create, every Sandbox is already reachable, and there is no
   * template to prepare.
   */
  static readonly layerLocal = Layer.effect(
    SandboxProvisioner,
    Effect.gen(function* () {
      const created = yield* Ref.make<ReadonlySet<string>>(new Set());

      return SandboxProvisioner.of({
        create: (name) =>
          Ref.modify(created, (names) =>
            names.has(name) ? [false, names] : [true, new Set([...names, name])],
          ).pipe(
            Effect.flatMap((added) =>
              added ? Effect.void : Effect.fail(new SandboxExists({ sandbox: name })),
            ),
          ),
        connect: () => Effect.void,
        // The disk is shared with the Brain, so nothing on it is removed; the name is freed.
        destroy: (name) =>
          Ref.update(created, (names) => new Set([...names].filter((each) => each !== name))),
        prepareTemplate: Effect.succeed({ checkpoint: "local", built: false }),
      });
    }),
  );

  /** No provisioning configured: Project creation explains why rather than guessing. */
  static readonly layerUnavailable = (reason: string) =>
    Layer.succeed(
      SandboxProvisioner,
      SandboxProvisioner.of({
        create: (name) => Effect.fail(new ProvisionError({ sandbox: name, reason })),
        connect: (name) => Effect.fail(new ProvisionError({ sandbox: name, reason })),
        destroy: (name) => Effect.fail(new ProvisionError({ sandbox: name, reason })),
        prepareTemplate: Effect.fail(
          new ProvisionError({ sandbox: SandboxNetwork.template, reason }),
        ),
      }),
    );
}
