import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { NodeServices } from "@effect/platform-node";
import {
  ExecCommand,
  Sprites,
  SpritesSdk,
  type SpritesError,
  type SpritesSdkInterface,
} from "@remote-opencode/sprites";
import { type Duration, Effect, Layer, Redacted, Result, Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { pinnedFsAgent } from "../../src/files/sandbox-fs-agent.ts";
import { SandboxProvisioner, SSHD_SERVICE } from "../../src/lifecycle/provisioner.ts";
import {
  internalHost,
  sandboxKnownHosts,
  sandboxSshKey,
  spritesInternalTarget,
} from "../../src/routing/sprites-transport.ts";
import { shq } from "../../src/routing/transport.ts";

/**
 * Opt-in, resource-creating live driver for ticket 63, run from a developer machine with a
 * Sprites 2 organisation token in `SPRITES2_TOKEN` (never printed):
 *
 *   mise exec -- fnox --no-daemon exec -- node brain/test/live/sprites-internal.ts
 *
 * It creates a Brain-shaped Sprite and a Sandbox named `s2-t63-<random>-*`, provisions the
 * Sandbox through `SandboxProvisioner.layerInternal` (sshd TCP service, pinned host key; the
 * driver makes the labels and org grant with the root token, as the one-time setup does), copies this checkout and the Brain-owned ssh state to the Brain Sprite, and there
 * runs `test:live` over the internal network. It then watches the Sandbox sleep once the Brain's
 * last connection closes (through API status), times wakes from that and from cold, and
 * checks a fork gets its own host key. Every Sprite and the grant it made are destroyed, even on
 * failure. Use a disposable organisation: never one holding a real Brain.
 */
const token = process.env.SPRITES2_TOKEN;

if (!token) throw new Error("SPRITES2_TOKEN is required; activate it through fnox");

const id = Math.random().toString(36).slice(2, 7);
const prefix = `s2-t63-${id}`;
const brain = `${prefix}-brain`;
const sandbox = `${prefix}-sbx`;
const fork = `${prefix}-fork`;
const labels = { brain: `${prefix}-b`, sandbox: `${prefix}-s` };
const grant = `${prefix}-sshd`;
const local = mkdtempSync(path.join(tmpdir(), "t63-live-"));
const directory = path.join(local, "sandbox-ssh");
const remoteSsh = "/home/sprite/t63-ssh";
const repo = path.resolve(import.meta.dirname, "../../..");

const sdkLayer = SpritesSdk.layer(Redacted.make(token)).pipe(Layer.provide(FetchHttpClient.layer));

const sdk: SpritesSdkInterface = await Effect.runPromise(SpritesSdk.pipe(Effect.provide(sdkLayer)));

/**
 * `Sprites` without the `brain-`/`sbx-` prefix policy, which the disposable `s2-t63-` names fall
 * outside; listing stays inside this run's prefix.
 */
const unguarded = Layer.succeed(
  Sprites,
  Sprites.of({
    ...sdk,
    list: () => sdk.list(prefix),
    exec: (name, argv, options) =>
      Effect.flatMap(Schema.decodeUnknownEffect(ExecCommand)(argv).pipe(Effect.orDie), (command) =>
        sdk.exec(name, command, options),
      ),
  }),
);

const provisioner = await Effect.runPromise(
  SandboxProvisioner.pipe(
    Effect.provide(
      SandboxProvisioner.layerInternal({
        directory,
        sandboxLabel: labels.sandbox,
        // This driver connects a root-created Sandbox and never forks.
        template: `${prefix}-template`,
        fsAgent: pinnedFsAgent,
      }).pipe(Layer.provide(unguarded), Layer.provide(NodeServices.layer)),
    ),
  ),
);

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** What a run reports, as JSON per key: plain values and API results, never a credential. */
const evidence = new Map<string, string>();

const note = <A>(key: string, value: A) => evidence.set(key, JSON.stringify(value) ?? "null");

note("prefix", prefix);

note("started", new Date().toISOString());

const timed = async <A>(label: string, work: () => Promise<A>) => {
  const started = Date.now();
  const result = await work();

  note(`${label}Ms`, Date.now() - started);

  return result;
};

/** Runs a bash script on `name`; fails with its tail on a nonzero exit. */
const bash = async (name: string, script: string, timeout: Duration.Input = "20 minutes") => {
  const result = await run(sdk.exec(name, ["bash", "-c", script], { timeout }));
  const stdout = String(result.stdout);

  if (result.exitCode !== 0)
    throw new Error(
      `${name} exited ${result.exitCode}:\n${stdout.slice(-4000)}\n${String(result.stderr).slice(-4000)}`,
    );

  return stdout;
};

/**
 * `@fly/sprites`, the Sprites package's own dependency, for its file write (the Sprites package
 * exposes no file API, and exec arguments travel in a URL, too small for the workspace).
 */
interface FlyFiles {
  readonly SpritesClient: new (token: string) => {
    sprite(name: string): {
      filesystem(): { writeFile(file: string, data: Buffer): Promise<void> };
    };
  };
}

// effect-boundary: a test driver loading the SDK the Sprites package wraps, by its own resolution.
const fly: FlyFiles = await import(
  pathToFileURL(createRequire(path.join(repo, "sprites", "package.json")).resolve("@fly/sprites"))
    .href
);

const files = new fly.SpritesClient(token);

/** Writes `bytes` to `file` on `name`, owned by the Sprite's user (the API writes as root). */
const upload = async (name: string, file: string, bytes: Buffer) => {
  await files.sprite(name).filesystem().writeFile(file, bytes);
  await bash(name, `sudo chown sprite:sprite ${shq(file)}`);
};

/** The workspace packages and root files `pnpm install --frozen-lockfile` needs; no state. */
const bundle = () =>
  execFileSync(
    "tar",
    [
      "--exclude=node_modules",
      "--exclude=dist",
      "--exclude=*.tgz",
      "--exclude=.env*",
      "-czf",
      "-",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.base.json",
      "tsconfig.json",
      "vite.config.ts",
      "brain",
      "contracts",
      "fs-agent",
      "sandbox",
      "sprites",
      "worker",
      "tooling",
    ],
    { cwd: repo, maxBuffer: 256 * 1024 * 1024 },
  );

const liveEnv = [
  `BRAIN_LIVE_SANDBOX=${sandbox}`,
  "BRAIN_LIVE_TRANSPORT=sprites-internal",
  `BRAIN_LIVE_SSH_DIRECTORY=${remoteSsh}`,
].join(" ");

const brainPath = 'export PATH="$HOME/.local/bin:$PATH"';

let failure: unknown;

/** The live suite's exit status; nonzero fails the driver once evidence and cleanup are done. */
let suiteExit = 0;

try {
  console.log(`T63_RESOURCES=${prefix}-*`);

  // The one-time root setup (`tooling/sprites-tokens.ts setup` in production): the labels and
  // the org grant, which a restricted Brain token cannot make.
  await timed("createBrain", () => run(sdk.create(brain, [labels.brain])));
  await run(
    sdk.createGrant({
      scope: "org",
      id: grant,
      service: SSHD_SERVICE,
      sourceLabels: [labels.brain],
      targetLabels: [labels.sandbox],
      description: "t63 live: Brain to Sandbox sshd",
    }),
  );
  await timed("createSandbox", () => run(sdk.create(sandbox, ["remote-opencode", labels.sandbox])));
  // As a template fork has it: the pinned fs agent, which `connect` checks.
  await bash(
    sandbox,
    [
      "set -euo pipefail",
      'export PATH="$HOME/.local/bin:/.sprite/bin:/usr/local/share/mise/shims:$PATH"',
      `d="$HOME/.local/lib/remote-opencode/fs-agent/${pinnedFsAgent.version}"`,
      '[ -d "$d" ] || npm install --prefix "$d" --no-audit --no-fund --loglevel=error ' +
        shq(pinnedFsAgent.spec),
    ].join("\n"),
  );
  await timed("connect", () => run(provisioner.connect(sandbox)));

  const [info, service, grants] = await Promise.all([
    run(sdk.get(sandbox)),
    run(sdk.getService(sandbox, SSHD_SERVICE)),
    run(sdk.listGrants({ scope: "org" })),
  ]);

  note("sandboxLabels", info.labels);
  note("service", service);
  note(
    "grants",
    grants.filter((each) => each.id === grant),
  );

  // The Brain: this checkout, pnpm, and the Brain-owned ssh state `connect` wrote.
  await timed("upload", () => upload(brain, "/tmp/t63.tgz", bundle()));
  await bash(
    brain,
    [
      "set -euo pipefail",
      `mkdir -p ${remoteSsh}/known_hosts && chmod 700 ${remoteSsh} ${remoteSsh}/known_hosts`,
      "rm -rf ~/t63 && mkdir ~/t63 && tar xzf /tmp/t63.tgz -C ~/t63",
    ].join("\n"),
  );
  await upload(brain, `${remoteSsh}/id_ed25519`, readFileSync(sandboxSshKey(directory)));
  await upload(
    brain,
    sandboxKnownHosts(remoteSsh, sandbox),
    readFileSync(sandboxKnownHosts(directory, sandbox)),
  );
  await bash(brain, `chmod 600 ${remoteSsh}/id_ed25519 ${remoteSsh}/known_hosts/*`);

  note(
    "brainInstall",
    (
      await timed("install", () =>
        bash(
          brain,
          [
            "set -euo pipefail",
            brainPath,
            "cd ~/t63",
            "node --version",
            "npm install -g --prefix ~/.local pnpm@12.14.0 --loglevel=error >/dev/null",
            "pnpm install --frozen-lockfile > /tmp/t63-install.log 2>&1 || { tail -40 /tmp/t63-install.log; exit 1; }",
            "pnpm --filter '@remote-opencode/brain...' build > /tmp/t63-build.log 2>&1 || { tail -60 /tmp/t63-build.log; exit 1; }",
            "echo built",
          ].join("\n"),
        ),
      )
    ).trim(),
  );

  // The live suite over the internal network, from the Brain.
  const target = spritesInternalTarget({ directory: remoteSsh }, sandbox);
  const ssh = ["ssh", "-T", ...target.options, target.host].map(shq).join(" ");

  note(
    "firstConnect",
    (
      await bash(
        brain,
        `s=$(date +%s%N); ${ssh} 'hostname; uptime'; echo "$(( ($(date +%s%N) - s) / 1000000 )) ms"`,
      )
    ).trim(),
  );

  const suite = await run(
    sdk.exec(
      brain,
      [
        "bash",
        "-c",
        `${brainPath}; cd ~/t63/brain && ${liveEnv} pnpm test:live 2>&1 | tail -60; exit "\${PIPESTATUS[0]}"`,
      ],
      { timeout: "30 minutes" },
    ),
  );

  suiteExit = suite.exitCode;
  note("suiteExit", suite.exitCode);
  note("suite", String(suite.stdout).slice(-5000));

  // The ControlMaster's process title, which `brain-service` matches to clean up after a crash.
  note(
    "masterTitle",
    (
      await bash(
        brain,
        `${ssh} true; for p in /proc/[0-9]*; do t=$(tr '\\0' ' ' < $p/cmdline 2>/dev/null); case "$t" in "ssh: /tmp/ro-"*) echo "$t";; esac; done`,
      )
    ).trim(),
  );

  // Idle sleep, observed through the API: close the master, then watch the status.
  const exitMaster = `${ssh.replace("'ssh' '-T'", "'ssh' '-O' 'exit'")} 2>/dev/null; true`;

  await bash(brain, exitMaster);
  note(
    "brainConnectionsAfterExit",
    (
      await bash(
        brain,
        "ss -tnp 2>/dev/null | grep ':2222' || echo none; pgrep -a ssh || echo no-ssh",
      )
    ).trim(),
  );

  const idle: string[] = [];

  for (let second = 0; second <= 120; second += 10) {
    idle.push(`${second}s:${(await run(sdk.get(sandbox))).status}`);
    await new Promise((resolve) => setTimeout(resolve, 10_000));
  }

  note("idleStatuses", idle);
  note(
    "idleWake",
    (
      await bash(
        brain,
        `s=$(date +%s%N); ${ssh} true; echo "$(( ($(date +%s%N) - s) / 1000000 )) ms"`,
      )
    ).trim(),
  );

  // Wake from cold: stop the Sandbox through the API (a warm stop), wait up to 15 minutes for
  // the platform to take it cold, then connect from the Brain.
  await bash(brain, exitMaster);
  await run(sdk.stop(sandbox));

  const stopped: string[] = [];

  for (let second = 0; second <= 900; second += 15) {
    const status = (await run(sdk.get(sandbox))).status;

    stopped.push(`${second}s:${status}`);

    if (status === "cold") break;
    await new Promise((resolve) => setTimeout(resolve, 15_000));
  }

  note("statusesAfterStop", stopped);
  note("statusBeforeColdConnect", (await run(sdk.get(sandbox))).status);

  note(
    "coldConnect",
    (
      await bash(
        brain,
        `s=$(date +%s%N); ${ssh} true; echo "$(( ($(date +%s%N) - s) / 1000000 )) ms"`,
      )
    ).trim(),
  );
  note("statusAfterColdConnect", (await run(sdk.get(sandbox))).status);

  // A fork shares the template's disk: its sshd must come up with a host key of its own.
  await run(sdk.checkpoint(sandbox, "t63"));
  await run(sdk.fork(sandbox, "t63", fork));

  const key = "/home/sprite/.config/remote-opencode/sshd/ssh_host_ed25519_key";

  const [template, forked] = await Promise.all([
    bash(sandbox, `cat ${key}.pub`),
    bash(
      fork,
      // The owner marker sits beside the private key (`provisioner.ts`), not the `.pub`.
      `for i in $(seq 30); do [ "$(cat ${key}.owner 2>/dev/null)" = "$(hostname)" ] && break; sleep 1; done; cat ${key}.owner; cat ${key}.pub`,
    ),
  ]);

  note("forkHostKeyDiffers", template.trim() !== forked.trim().split("\n").at(-1));
  note("forkKeyOwner", forked.trim().split("\n")[0]);
  note("forkLabels", (await run(sdk.get(fork))).labels);
  note("forkService", await run(sdk.getService(fork, SSHD_SERVICE)));
  note("forkKeyFiles", await bash(fork, `ls -l ${key}*; hostname`));
} catch (error) {
  failure = error;
  // Credential-safe: SpritesErrors carry only a reason and the API's error code.
  console.error("T63_FAILED", error instanceof Error ? `${error.name}: ${error.message}` : error);
  console.error(JSON.stringify(error));
} finally {
  // Everything this run made, even on failure.
  const cleanup = async (label: string, effect: Effect.Effect<unknown, SpritesError>) => {
    const result = await Effect.runPromise(Effect.result(effect));

    note(`cleanup.${label}`, Result.isFailure(result) ? (result.failure.code ?? "error") : "ok");
  };

  for (const name of [fork, sandbox, brain]) await cleanup(name, sdk.destroy(name));

  await cleanup(
    "grant",
    sdk.deleteGrant({ id: grant, service: SSHD_SERVICE, scope: "org", cluster: null }),
  );

  note(
    "leftSprites",
    (await run(sdk.list(prefix))).map((each) => each.name),
  );
  note(
    "leftGrants",
    (await run(sdk.listGrants({ scope: "org" })))
      .filter((each) => each.id.startsWith(prefix))
      .map((each) => each.id),
  );
  note("host", internalHost(sandbox));
  rmSync(local, { recursive: true, force: true });

  console.log(`T63_EVIDENCE={${[...evidence].map(([key, json]) => `"${key}":${json}`).join(",")}}`);
}

if (failure || suiteExit !== 0) process.exitCode = 1;
