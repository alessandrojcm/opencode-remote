import path from "node:path";
import { Sprites } from "@remote-opencode/sprites";
import { Context, Effect, FileSystem, Layer, Option, Ref, Schema } from "effect";
import { ChildProcess } from "effect/process";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import { shq } from "../routing/transport.ts";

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

/** The ssh config Sandboxes made by `layer` are reached with (`ssh -F <file>`). */
export const sandboxSshConfig = (directory: string) => path.join(directory, "config");

/**
 * The sshd configuration every Sandbox runs: key-only, loopback port 2222, reached only through
 * the authenticated `sprite proxy`. `PerSourcePenalties no`: every proxied connection arrives
 * from one address after an extra unauthenticated one, so OpenSSH's penalties would refuse all
 * ssh for 16 s after a burst, which looks like a hang behind the proxy (ticket 53). Kept equal to
 * `tooling/dogfood/setup-sshd.sh` by `test/provisioner.test.ts`.
 */
export const SSHD_CONFIG = `Port 2222
ListenAddress 127.0.0.1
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
X11Forwarding no
PrintMotd no
Subsystem sftp internal-sftp`;

/**
 * Runs once through Sprites exec on a new Sandbox, before ssh exists: installs what the routed
 * transport needs (sshd, rsync, git, and gnupg/curl for base setup), guards the image's `.bashrc`
 * `bind` lines (they add warnings to every routed command), authorizes `$1` as the only key and
 * registers sshd as a Sprite Service. Prints the host public key last.
 */
export const INFRA_SETUP = [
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
  'config_dir="$HOME/.config/remote-opencode/sshd"',
  'mkdir -p "$config_dir" && chmod 700 "$config_dir"',
  'host_key="$config_dir/ssh_host_ed25519_key"',
  'authorized_keys="$config_dir/authorized_keys"',
  'config="$config_dir/sshd_config"',
  'printf \'%s\\n\' "$1" > "$authorized_keys" && chmod 600 "$authorized_keys"',
  '[ -f "$host_key" ] || ssh-keygen -q -t ed25519 -N \'\' -f "$host_key" >&2',
  '[ -f "$host_key.pub" ] || ssh-keygen -y -f "$host_key" > "$host_key.pub"',
  'chmod 600 "$host_key" && chmod 644 "$host_key.pub"',
  'cat > "$config" <<EOF',
  SSHD_CONFIG,
  "EOF",
  'chmod 600 "$config"',
  "sudo install -d -m 755 /run/sshd",
  'sudo /usr/sbin/sshd -t -f "$config"',
  'startup="$config_dir/start-sshd.sh"',
  "printf '%s\\n' '#!/usr/bin/env bash' 'set -euo pipefail' 'install -d -m 755 /run/sshd' 'exec /usr/sbin/sshd -D -e -f \"$1\"' > \"$startup\"",
  'chmod 700 "$startup"',
  // Recreate only this owned Service definition: `create` does not update a running one's args.
  "if sprite-env services get sshd >/dev/null 2>&1; then",
  "  sprite-env services stop sshd >&2 || true",
  "  sprite-env services delete sshd >&2",
  "fi",
  'sprite-env services create sshd --cmd /usr/bin/sudo --args "/bin/bash,$startup,$config" --dir "$HOME" --duration 10s >&2',
  'cat "$host_key.pub"',
].join("\n");

const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/=]+(?: [^\0\r\n]*)?$/;

/** How long infrastructure setup (package installs included) may take on a new Sprite. */
const INFRA_TIMEOUT = "10 minutes";

export class SandboxProvisioner extends Context.Service<
  SandboxProvisioner,
  SandboxProvisionerInterface
>()("@remote-opencode/SandboxProvisioner") {
  /**
   * Production: a Sprite per Sandbox, reached over ssh through `sprite proxy` with a Brain-owned
   * key and pinned host key. Sprites exec is used only to install that sshd. No Brain, GitHub,
   * model-provider or Sprites credential is installed on the Sandbox.
   */
  static readonly layer = (options: SpriteProvisionerOptions) =>
    Layer.effect(
      SandboxProvisioner,
      Effect.gen(function* () {
        const sprites = yield* Sprites;
        const fs = yield* FileSystem.FileSystem;
        const spawner = yield* ChildProcessSpawner;
        const { directory } = options;
        const key = path.join(directory, "id_ed25519");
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

          const knownHosts = path.join(directory, "known_hosts", name);

          yield* fs.writeFileString(knownHosts, `${name} ${hostKey}\n`, { mode: 0o600 });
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
              `  UserKnownHostsFile ${knownHosts}`,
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
          create: (name, labels) =>
            Effect.gen(function* () {
              const existing = yield* sprites.get(name).pipe(Effect.option);

              if (Option.isSome(existing))
                return yield* failed(name, `Sandbox ${name} already exists; refusing to adopt it`);

              yield* sprites
                .create(name, labels)
                .pipe(Effect.mapError(() => failed(name, "The Sprite could not be created")));
            }),
          connect: (name) =>
            Effect.gen(function* () {
              const publicHalf = yield* publicKey.pipe(
                Effect.mapError(() => failed(name, "The Brain's ssh key is unavailable")),
              );

              const result = yield* sprites
                .exec(name, ["bash", "-c", INFRA_SETUP, "infra-setup", publicHalf], {
                  timeout: INFRA_TIMEOUT,
                })
                .pipe(Effect.mapError(() => failed(name, "Sprites exec did not complete")));

              const hostKey = String(result.stdout).trim().split("\n").at(-1) ?? "";

              if (result.exitCode !== 0 || !HOST_KEY.test(hostKey))
                return yield* failed(name, `Sandbox ssh setup failed (exit ${result.exitCode})`);

              yield* writeHost(name, hostKey).pipe(
                Effect.mapError(() => failed(name, "The Sandbox's ssh entry could not be written")),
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
