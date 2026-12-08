import path from "node:path";
import { Sprites, type ServiceGrant } from "@remote-opencode/sprites";
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import {
  SANDBOX_SSH_PORT,
  sandboxKnownHosts,
  sandboxSshConfig,
  sandboxSshKey,
} from "../routing/sprites-transport.ts";
import { shq } from "../routing/transport.ts";

export { sandboxSshConfig } from "../routing/sprites-transport.ts";

/** A Sandbox could not be created or made reachable. Credential-safe. */
export class ProvisionError extends Schema.TaggedError<ProvisionError>()("ProvisionError", {
  sandbox: Schema.String,
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

/** Creating a Project's Sandbox and making it reachable through the Brain's transport. */
export interface SandboxProvisionerInterface {
  /** Creates Sandbox `name` with labels. Fails, creating nothing, when it already exists. */
  readonly create: (name: string, labels: readonly string[]) => Effect.Effect<void, ProvisionError>;
  /** Makes an existing Sandbox reachable through the Brain's transport. Idempotent. */
  readonly connect: (name: string) => Effect.Effect<void, ProvisionError>;
}

export interface SpriteProvisionerOptions {
  /** Brain-owned ssh state: key, per-Sandbox host entries and pinned host keys. */
  readonly directory: string;
  /** The Sprites organisation the ProxyCommand reaches. */
  readonly organization: string;
  /** The Brain's private Sprites token file, read by the ProxyCommand at each connection. */
  readonly tokenFile: string;
  /** The `sprite` CLI on the Brain. */
  readonly sprite: string;
}

export interface InternalProvisionerOptions {
  /** Brain-owned ssh state: key and pinned host keys (`sandboxSshKey`, `sandboxKnownHosts`). */
  readonly directory: string;
  /** The label the Brain's Sprite carries and the one every Sandbox gets at creation. */
  readonly labels: { readonly brain: string; readonly sandbox: string };
  /** The org grant's ID when provisioning has to create it. */
  readonly grant?: string | undefined;
}

/** The org grant that lets the Brain reach every Sandbox's sshd, when none exists yet. */
export const SSHD_GRANT_ID = "remote-opencode-sshd";

/** The Sprite service name of every Sandbox's sshd; the internal host is `sshd--<sandbox>`. */
export const SSHD_SERVICE = "sshd";

/**
 * Where sshd listens. `loopback` is reached only through the authenticated `sprite proxy`
 * (Sprites 1); `internal` is a Sprite TCP service that only granted Sprites reach (Sprites 2).
 */
export type SshdNetwork = "loopback" | "internal";

/**
 * The sshd configuration every Sandbox runs: key-only on port 2222. Kept equal to
 * `tooling/dogfood/setup-sshd.sh` by `test/provisioner.test.ts`.
 *
 * - `PerSourcePenalties no`: every connection arrives from one address (the `sprite proxy`, or
 *   the internal network's 198.18.0.1), so OpenSSH's penalties would refuse all ssh for 16 s
 *   after a burst, which looks like a hang (ticket 53).
 * - `MaxSessions`/`MaxStartups`: the Brain multiplexes every process, file agent and watch over
 *   one ControlMaster, and a cold burst opens many connections at once; the defaults (10) refused
 *   sessions in a 20-session burst (ticket 61).
 * - `ClientAlive*`: a sleeping Brain stops answering, so sshd drops its connections within two
 *   minutes and they stop holding the Sandbox awake; the Brain reconnects when it wakes.
 */
export const SSHD_CONFIG = `Port 2222
ListenAddress $listen_address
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

/** Registers the `loopback` sshd as a Sprite Service from inside the Sandbox (Sprites 1). */
const LOOPBACK_SERVICE = [
  // Recreate only this owned Service definition: `create` does not update a running one's args.
  "if sprite-env services get sshd >/dev/null 2>&1; then",
  "  sprite-env services stop sshd >&2 || true",
  "  sprite-env services delete sshd >&2",
  "fi",
  'sprite-env services create sshd --cmd /usr/bin/sudo --args "/bin/bash,$startup,$config,$host_key" --dir "$HOME" --duration 10s >&2',
];

/**
 * Runs once through Sprites exec on a new Sandbox, before ssh exists: installs what the routed
 * transport needs (sshd, rsync, git, and gnupg/curl for base setup), guards the image's `.bashrc`
 * `bind` lines (they add warnings to every routed command), authorizes `$1` as the only key and
 * writes the sshd config and Service command. For `loopback` it also registers sshd as a Sprite
 * Service; an `internal` one is registered through the API. Prints the config directory, then
 * the host public key last.
 */
export const infraSetup = (network: SshdNetwork) =>
  [
    "set -euo pipefail",
    'export PATH="$HOME/.local/bin:/.sprite/bin:$PATH"',
    '[[ "$1" =~ ^ssh-ed25519\\ [A-Za-z0-9+/=]+(\\ [^[:cntrl:]]*)?$ ]] || { echo "invalid public key" >&2; exit 64; }',
    'need=""',
    '[ -x /usr/sbin/sshd ] || need="$need openssh-server"',
    'command -v rsync >/dev/null || need="$need rsync"',
    'command -v git >/dev/null || need="$need git"',
    'command -v curl >/dev/null || need="$need curl"',
    'command -v gpg >/dev/null || need="$need gnupg"',
    'if [ -n "$need" ]; then',
    "  export DEBIAN_FRONTEND=noninteractive",
    "  sudo apt-get update -qq >&2",
    "  sudo apt-get install -y -qq --no-install-recommends $need >&2",
    "fi",
    'if [ -f "$HOME/.bashrc" ]; then',
    "  sed -i -E 's/^([[:space:]]*)bind /\\1[[ $- == *i* ]] \\&\\& bind /' \"$HOME/.bashrc\"",
    "fi",
    `listen_address=${network === "internal" ? "0.0.0.0" : "127.0.0.1"}`,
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
    ...(network === "loopback" ? LOOPBACK_SERVICE : []),
    "printf '%s\\n' \"$config_dir\"",
    'cat "$host_key.pub"',
  ].join("\n");

/** The Sprites 1 (`loopback`) setup, as `SandboxProvisioner.layer` runs it. */
export const INFRA_SETUP = infraSetup("loopback");

const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\0\r\n]*)?$/;

const CONFIG_DIRECTORY = /^\/[^\0\r\n,]+$/;

/** How long infrastructure setup (package installs included) may take on a new Sprite. */
const INFRA_TIMEOUT = "10 minutes";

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

/** The Brain-side ssh state and the steps both Sprite Layers share. */
const spriteSsh = Effect.fn("SandboxProvisioner.spriteSsh")(function* (directory: string) {
  const sprites = yield* Sprites;
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner;
  const key = sandboxSshKey(directory);
  const failed = (sandbox: string, reason: string) => new ProvisionError({ sandbox, reason });

  /** The Brain's own key pair, created once; only its public half leaves the Brain. */
  const publicKey = Effect.gen(function* () {
    yield* fs.makeDirectory(path.join(directory, "hosts"), { recursive: true, mode: 0o700 });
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
  const setup = (name: string, network: SshdNetwork) =>
    Effect.gen(function* () {
      const publicHalf = yield* publicKey.pipe(
        Effect.mapError(() => failed(name, "The Brain's ssh key is unavailable")),
      );

      const result = yield* sprites
        .exec(name, ["bash", "-c", infraSetup(network), "infra-setup", publicHalf], {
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

  /** Creates Sandbox `name`, refusing to adopt one that already exists. */
  const create = (name: string, labels: readonly string[]) =>
    Effect.gen(function* () {
      const existing = yield* sprites.get(name).pipe(Effect.option);

      if (Option.isSome(existing))
        return yield* failed(name, `Sandbox ${name} already exists; refusing to adopt it`);

      yield* sprites
        .create(name, labels)
        .pipe(Effect.mapError(() => failed(name, "The Sprite could not be created")));
    });

  return { sprites, fs, failed, setup, pin, create };
});

export class SandboxProvisioner extends Context.Service<
  SandboxProvisioner,
  SandboxProvisionerInterface
>()("@remote-opencode/SandboxProvisioner") {
  /**
   * Sprites 1: a Sprite per Sandbox, reached over ssh through `sprite proxy` with a Brain-owned
   * key and pinned host key. Sprites exec is used only to install that sshd. No Brain, GitHub,
   * model-provider or Sprites credential is installed on the Sandbox.
   */
  static readonly layer = (options: SpriteProvisionerOptions) =>
    Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const { directory } = options;
        const { fs, failed, setup, pin, create } = yield* spriteSsh(directory);
        const key = sandboxSshKey(directory);

        /** The ssh entry and pinned host key for one Sandbox, plus the shared config and proxy. */
        const writeHost = Effect.fn("SandboxProvisioner.writeHost")(function* (
          name: string,
          hostKey: string,
        ) {
          const proxy = path.join(directory, "proxy");

          yield* fs.writeFileString(
            proxy,
            [
              "#!/bin/sh",
              "# Reads the Brain's token at each connection; it never reaches the Sandbox.",
              `SPRITE_TOKEN="$(cat ${shq(options.tokenFile)})" || exit 1`,
              "export SPRITE_TOKEN",
              `exec ${shq(options.sprite)} proxy -o ${shq(options.organization)} -s "$1" -W :2222`,
              "",
            ].join("\n"),
            { mode: 0o700 },
          );
          yield* fs.chmod(proxy, 0o700);
          yield* fs.writeFileString(
            sandboxSshConfig(directory),
            `Include ${path.join(directory, "hosts")}/*.conf\n`,
            { mode: 0o600 },
          );

          yield* pin(name, hostKey);
          yield* fs.writeFileString(
            path.join(directory, "hosts", `${name}.conf`),
            [
              `Host ${name}`,
              `  HostName ${name}`,
              `  HostKeyAlias ${name}`,
              "  User sprite",
              "  Port 2222",
              "  BatchMode yes",
              "  IdentitiesOnly yes",
              `  IdentityFile ${key}`,
              `  UserKnownHostsFile ${sandboxKnownHosts(directory, name)}`,
              "  StrictHostKeyChecking yes",
              "  ControlMaster auto",
              "  ControlPersist 60",
              // Short: socket paths of 104 bytes or more are rejected on macOS.
              "  ControlPath /tmp/ro-%C",
              `  ProxyCommand ${proxy} %n`,
              "",
            ].join("\n"),
            { mode: 0o600 },
          );
        });

        return SandboxProvisioner.of({
          create,
          connect: (name) =>
            Effect.gen(function* () {
              const report = yield* setup(name, "loopback");

              yield* writeHost(name, report.hostKey).pipe(
                Effect.mapError(() => failed(name, "The Sandbox's ssh entry could not be written")),
              );
            }),
        });
      }),
    );

  /**
   * Sprites 2: a Sprite per Sandbox, labelled at creation, whose sshd is a TCP Sprite service
   * the Brain reaches over the internal network (`spritesInternalTarget`). One org grant joins
   * the Brain's label to the Sandboxes' for `sshd`; `connect` creates it when missing. Sprites
   * exec installs sshd; the API registers it. No credential is installed on the Sandbox, and
   * none is on the transport path.
   */
  static readonly layerInternal = (options: InternalProvisionerOptions) =>
    Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const { sprites, failed, setup, pin, create } = yield* spriteSsh(options.directory);
        const { brain, sandbox: label } = options.labels;

        const joins = (grant: ServiceGrant) =>
          grant.scope === "org" &&
          grant.service === SSHD_SERVICE &&
          grant.sourceLabels.length === 1 &&
          grant.sourceLabels[0] === brain &&
          grant.targetLabels.length === 1 &&
          grant.targetLabels[0] === label;

        const granted = sprites
          .listGrants({ scope: "org" })
          .pipe(Effect.map((grants) => grants.some(joins)));

        // A concurrent connect may create it first: a failed create is fine if one now exists.
        const ensureGrant = (name: string) =>
          Effect.gen(function* () {
            if (yield* granted) return;

            const created = yield* sprites
              .createGrant({
                scope: "org",
                id: options.grant ?? SSHD_GRANT_ID,
                service: SSHD_SERVICE,
                sourceLabels: [brain],
                targetLabels: [label],
                description: "remote-opencode: the Brain reaches Sandbox sshd",
              })
              .pipe(Effect.option);

            if (Option.isNone(created) && !(yield* granted))
              return yield* failed(name, "The Brain's sshd grant could not be created");
          }).pipe(
            Effect.catchTag("SpritesError", () =>
              Effect.fail(failed(name, "The Brain's sshd grant could not be read")),
            ),
          );

        /** A Sandbox made before labelling (or by hand) gets the label; restricted tokens cannot. */
        const ensureLabel = (name: string) =>
          Effect.gen(function* () {
            const info = yield* sprites.get(name);

            if (!info.labels.includes(label))
              yield* sprites.setLabels(name, [...info.labels, label]);
          }).pipe(
            Effect.catchTag("SpritesError", () =>
              Effect.fail(failed(name, `The Sandbox could not be labelled ${label}`)),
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

        return SandboxProvisioner.of({
          create: (name, labels) => create(name, [...new Set([...labels, label])]),
          connect: (name) =>
            Effect.gen(function* () {
              yield* ensureGrant(name);
              yield* ensureLabel(name);

              const report = yield* setup(name, "internal");

              yield* register(name, report);
              yield* pin(name, report.hostKey).pipe(
                Effect.mapError(() => failed(name, "The Sandbox's host key could not be pinned")),
              );
            }),
        });
      }),
    );

  /**
   * Sandboxes that share the Brain's disk (`SandboxTransports.layerLocal` or the fake ssh), for
   * fixtures and tests: nothing to create, and every Sandbox is already reachable.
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
              added
                ? Effect.void
                : Effect.fail(
                    new ProvisionError({
                      sandbox: name,
                      reason: `Sandbox ${name} already exists; refusing to adopt it`,
                    }),
                  ),
            ),
          ),
        connect: () => Effect.void,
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
      }),
    );
}
