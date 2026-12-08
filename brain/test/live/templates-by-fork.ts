import { execFileSync } from "node:child_process";
import path from "node:path";
import { NodeSocket } from "@effect/platform-node";
import {
  ExecSocket,
  SpritesSdk,
  type SpritesError,
  type SpritesSdkInterface,
} from "@remote-opencode/sprites";
import { type Duration, Effect, Layer, Redacted, Result } from "effect";
import { SSHD_SERVICE } from "../../src/lifecycle/provisioner.ts";
import { shq } from "../../src/routing/transport.ts";

/**
 * Opt-in, resource-creating live driver for ticket 66, run from a developer machine with a
 * Sprites 2 organisation's root token in `SPRITES2_TOKEN` (never printed):
 *
 *   mise exec -- fnox --no-daemon exec -- node brain/test/live/templates-by-fork.ts
 *
 * As the one-time root setup does, it makes a Brain-shaped Sprite with a Brain label, an empty
 * template Sprite with a Sandbox label and the org `sshd` grant between them (all names under
 * `t66-<random>` and `t66sbx-<random>-`, never `sbx-`). It mints a Brain-shaped child token
 * scoped to `t66sbx-<random>-` with ticket 64's Brain actions, copies this checkout to the Brain
 * Sprite and there runs `test:live:lifecycle` over the internal network with that child: the
 * Brain builds and checkpoints the template, then forks two Projects' Sandboxes from it. Every
 * Sprite and the grant are destroyed and the child revoked, even on failure. Use a disposable
 * organisation: never one holding a real Brain.
 */
const token = process.env.SPRITES2_TOKEN;

if (!token) throw new Error("SPRITES2_TOKEN is required; activate it through fnox");

const id = Math.random().toString(36).slice(2, 7);
const prefix = `t66-${id}`;
const sandboxPrefix = `t66sbx-${id}-`;
const brain = `${prefix}-brain`;
const template = `${sandboxPrefix}template`;
const labels = { brain: `${prefix}-b`, sandbox: `${prefix}-s` };
const grant = `${prefix}-sshd`;
const repo = path.resolve(import.meta.dirname, "../../..");

/** Ticket 64's Brain token actions (`tooling/sprites-tokens.ts` `BRAIN_ACTIONS`). */
const BRAIN_ACTIONS = [
  "read",
  "create",
  "fork",
  "checkpoint",
  "exec",
  "fs",
  "services",
  "start",
  "stop",
  "update",
  "destroy",
];

/** Exec over Node's global WebSocket, with the token as a handshake header. */
const nodeExec = ExecSocket.layerWebSocket.pipe(
  Layer.provide(NodeSocket.layerWebSocketConstructor),
);

const sdkLayer = SpritesSdk.layer(Redacted.make(token)).pipe(Layer.provide(nodeExec));

const sdk: SpritesSdkInterface = await Effect.runPromise(SpritesSdk.pipe(Effect.provide(sdkLayer)));

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

/** What a run reports, as JSON per key: plain values and API results, never a credential. */
const evidence = new Map<string, string>();

const note = <A>(key: string, value: A) => evidence.set(key, JSON.stringify(value) ?? "null");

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
 * Writes `bytes` to `file` on `name` as the Sprite's user: base64 over exec stdin, since the
 * Sprites client sends no binary bodies and exec arguments travel in a URL.
 */
const writeBytes = async (name: string, file: string, bytes: Buffer) => {
  const result = await run(
    sdk.exec(name, ["bash", "-c", `umask 077 && base64 -d > ${shq(file)}`], {
      input: Redacted.make(bytes.toString("base64")),
      timeout: "10 minutes",
    }),
  );

  if (result.exitCode !== 0) throw new Error(`${name}: writing ${file} exited ${result.exitCode}`);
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
      "sprites-api",
      "worker",
      "tooling",
    ],
    { cwd: repo, maxBuffer: 256 * 1024 * 1024 },
  );

const brainPath = 'export PATH="$HOME/.local/bin:$PATH"';

let child: Redacted.Redacted<string> | undefined;

let failure: unknown;

/** The lifecycle suite's exit status; nonzero fails the driver once evidence and cleanup are done. */
let suiteExit = 0;

try {
  console.log(`T66_RESOURCES=${prefix}-* ${sandboxPrefix}*`);

  // The one-time root setup (`tooling/sprites-tokens.ts setup`): labels, template and grant.
  await timed("createBrain", () => run(sdk.create(brain, [labels.brain])));
  await run(
    sdk.createGrant({
      scope: "org",
      id: grant,
      service: SSHD_SERVICE,
      sourceLabels: [labels.brain],
      targetLabels: [labels.sandbox],
      description: "t66 live: Brain to Sandbox sshd",
    }),
  );
  await timed("createTemplate", () => run(sdk.create(template, [labels.sandbox])));

  // The Brain's restricted child, as `rotate brain` mints it, scoped to this run's prefix.
  const minted = await run(
    sdk.mintToken({
      ttl: "3 hours",
      description: `t66 live Brain ${brain}`,
      namePrefix: sandboxPrefix,
      maxSprites: 4,
      sprites: new Map([["*", BRAIN_ACTIONS]]),
    }),
  );

  child = minted.token;

  // The Brain: this checkout and pnpm; the child token through the exec body, never argv.
  await timed("upload", async () => {
    await writeBytes(brain, "/tmp/t66.tgz", bundle());
  });
  await bash(brain, "rm -rf ~/t66 && mkdir ~/t66 && tar xzf /tmp/t66.tgz -C ~/t66");

  const install = await run(
    sdk.exec(brain, ["bash", "-c", "umask 077 && cat > ~/t66-token"], { input: child }),
  );

  if (install.exitCode !== 0) throw new Error("The child token could not be installed");

  await timed("install", () =>
    bash(
      brain,
      [
        "set -euo pipefail",
        brainPath,
        "cd ~/t66",
        "npm install -g --prefix ~/.local pnpm@12.14.0 --loglevel=error >/dev/null",
        "pnpm install --frozen-lockfile > /tmp/t66-install.log 2>&1 || { tail -40 /tmp/t66-install.log; exit 1; }",
        "pnpm --filter '@remote-opencode/brain...' build > /tmp/t66-build.log 2>&1 || { tail -60 /tmp/t66-build.log; exit 1; }",
      ].join("\n"),
    ),
  );

  const liveEnv = [
    "BRAIN_LIVE_TRANSPORT=sprites-internal",
    `BRAIN_LIVE_SANDBOX_PREFIX=${sandboxPrefix}`,
    `BRAIN_LIVE_TEMPLATE=${template}`,
    `BRAIN_LIVE_SANDBOX_LABEL=${labels.sandbox}`,
  ].join(" ");

  const suite = await timed("suite", () =>
    run(
      sdk.exec(
        brain,
        [
          "bash",
          "-c",
          `${brainPath}; cd ~/t66/brain && SPRITE_TOKEN="$(cat ~/t66-token)" ${liveEnv} pnpm test:live:lifecycle 2>&1 | tail -80; exit "\${PIPESTATUS[0]}"`,
        ],
        { timeout: "40 minutes" },
      ),
    ),
  );

  const output = String(suite.stdout);

  suiteExit = suite.exitCode;
  note("suiteExit", suite.exitCode);
  note("suite", output.replace(/T66_EVIDENCE=.*\n?/, "").slice(-4000));
  note("lifecycle", JSON.parse(/T66_EVIDENCE=(.*)/.exec(output)?.[1] ?? "null"));
  note(
    "templateCheckpoints",
    (await run(sdk.listCheckpoints(template))).map((each) => each.id),
  );
  note(
    "templateKeyFiles",
    (await bash(template, "ls ~/.config/remote-opencode/sshd 2>/dev/null || echo none")).trim(),
  );
} catch (error) {
  failure = error;
  // Credential-safe: SpritesErrors carry only a reason and the API's error code.
  console.error("T66_FAILED", error instanceof Error ? `${error.name}: ${error.message}` : error);
} finally {
  // Everything this run made, even on failure.
  const cleanup = async (label: string, effect: Effect.Effect<unknown, SpritesError>) => {
    const result = await Effect.runPromise(Effect.result(effect));

    note(`cleanup.${label}`, Result.isFailure(result) ? (result.failure.code ?? "error") : "ok");
  };

  if (child) await cleanup("revoke", sdk.revokeToken(child));

  const made = [
    ...(await run(sdk.list(prefix).pipe(Effect.orElseSucceed(() => [])))),
    ...(await run(sdk.list(sandboxPrefix).pipe(Effect.orElseSucceed(() => [])))),
  ].map((info) => info.name);

  for (const name of new Set([...made, brain, template]))
    await cleanup(`destroy.${name}`, sdk.destroy(name));

  await cleanup(
    "grant",
    sdk.deleteGrant({ scope: "org", cluster: null, id: grant, service: SSHD_SERVICE }),
  );

  const remaining = async () =>
    [
      ...(await run(sdk.list(prefix).pipe(Effect.orElseSucceed(() => [])))),
      ...(await run(sdk.list(sandboxPrefix).pipe(Effect.orElseSucceed(() => [])))),
    ].map((info) => info.name);

  // Listing lags a destroy by some seconds (seen 2026-12-08); wait up to a minute for it.
  let left = await remaining();

  for (let attempt = 0; attempt < 12 && left.length > 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 5000));
    left = await remaining();
  }

  note("leftSprites", left);
  note(
    "leftGrants",
    (await run(sdk.listGrants({ scope: "org" }).pipe(Effect.orElseSucceed(() => []))))
      .filter((each) => each.id === grant)
      .map((each) => each.id),
  );

  if (child) {
    const refused = await Effect.runPromise(
      Effect.result(
        SpritesSdk.pipe(
          Effect.flatMap((childSdk) => childSdk.tokenSelf()),
          Effect.provide(SpritesSdk.layer(child).pipe(Layer.provide(nodeExec))),
        ),
      ),
    );

    note("childRefusedAfterRevoke", Result.isFailure(refused));
  }

  note("finished", new Date().toISOString());
  console.log("T66_EVIDENCE_BEGIN");

  for (const [key, value] of evidence) console.log(`${key}=${value}`);
  console.log("T66_EVIDENCE_END");
}

if (failure !== undefined || suiteExit !== 0) process.exitCode = 1;
