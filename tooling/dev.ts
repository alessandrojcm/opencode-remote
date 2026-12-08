import { spawnSync } from "node:child_process";
import { serveFrontend } from "./dev-process.ts";
import { settings } from "./dogfood/bootstrap.ts";
import { safeEnvironment, startLocalGateway, type GatewayCredentials } from "./dev-runtime.ts";

const root = process.cwd();

function runBuild(): void {
  const environment = safeEnvironment(process.env);

  for (const args of [
    ["--filter", "@remote-opencode/worker...", "build"],
    // The emitted Worker bundle is a Vite+ task, not a package.json build script.
    ["exec", "vp", "run", "@remote-opencode/worker#build"],
  ]) {
    const result = spawnSync("pnpm", args, {
      cwd: root,
      env: environment,
      stdio: "inherit",
    });

    if (result.error || result.status !== 0)
      throw new Error(
        "Could not build the Worker and its workspace dependencies; see build output above.",
      );
  }
}

function capture(
  program: string,
  args: readonly string[],
  environment: NodeJS.ProcessEnv,
  failure: string,
): string {
  const result = spawnSync(program, [...args], {
    cwd: root,
    encoding: "utf8",
    env: environment,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
  });

  if (result.error || result.status !== 0) throw new Error(failure);

  return result.stdout.trim();
}

function privateSpriteOrigin(value: string): string | undefined {
  const url = URL.parse(value);

  if (
    !url ||
    url.protocol !== "https:" ||
    !url.hostname.endsWith(".sprites.app") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    return undefined;

  return url.origin;
}

function explicitCredentials(environment: NodeJS.ProcessEnv): GatewayCredentials | undefined {
  const origin = environment.BRAIN_ORIGIN;
  const spriteToken = environment.BRAIN_SPRITE_TOKEN;
  const password = environment.BRAIN_PASSWORD;
  const supplied = [origin, spriteToken, password].some((value) => value !== undefined);

  if (!supplied) return undefined;

  if (!origin?.trim() || !spriteToken?.trim() || !password?.trim())
    throw new Error(
      "Explicit local Brain configuration is incomplete. Set BRAIN_ORIGIN, BRAIN_SPRITE_TOKEN, and BRAIN_PASSWORD together, or unset all three to use the dogfood Brain.",
    );

  const checkedOrigin = privateSpriteOrigin(origin);

  if (!checkedOrigin)
    throw new Error(
      "BRAIN_ORIGIN must be a private HTTPS Sprite origin (https://<sprite>.sprites.app).",
    );

  return { origin: checkedOrigin, spriteToken, password };
}

function localDogfoodCredentials(environment: NodeJS.ProcessEnv): GatewayCredentials {
  const selected = settings(environment);

  const spriteToken = environment.SPRITE_TOKEN?.trim()
    ? environment.SPRITE_TOKEN.trim()
    : capture(
        "mise",
        ["exec", "--", "fnox", "--no-daemon", "--non-interactive", "get", "SPRITE_TOKEN"],
        safeEnvironment(environment),
        "Could not read SPRITE_TOKEN from the environment or fnox; authenticate with mise/fnox and retry.",
      );

  if (!spriteToken)
    throw new Error("SPRITE_TOKEN is empty; authenticate with mise/fnox and retry.");

  const commandEnvironment = { ...safeEnvironment(environment), SPRITE_TOKEN: spriteToken };

  const urlOutput = capture(
    "sprite",
    ["url", "-o", selected.organization, "-s", selected.brain],
    commandEnvironment,
    `Could not read the URL for ${selected.brain} in ${selected.organization}; verify Sprite CLI access and that the persistent Brain exists.`,
  );

  const candidate = /https:\/\/[^\s"'<>]+/.exec(urlOutput)?.[0]?.replace(/[),.;]+$/, "");
  const origin = candidate && privateSpriteOrigin(candidate);

  if (!origin)
    throw new Error(
      `Sprite CLI did not return a valid private HTTPS URL for ${selected.brain}; no credentials were logged.`,
    );

  const password = capture(
    "sprite",
    [
      "exec",
      "-o",
      selected.organization,
      "-s",
      selected.brain,
      "--no-stdin",
      "--",
      "cat",
      "/home/sprite/.config/remote-opencode-dogfood/brain-password",
    ],
    commandEnvironment,
    `Could not read the existing Brain password from ${selected.brain}; run the dogfood setup or provide all three explicit BRAIN_* values.`,
  );

  if (!password)
    throw new Error(
      `The existing Brain password on ${selected.brain} was empty; no resources were changed.`,
    );

  return { origin, spriteToken, password };
}

function credentials(environment: NodeJS.ProcessEnv): GatewayCredentials {
  return explicitCredentials(environment) ?? localDogfoodCredentials(environment);
}

async function main(): Promise<void> {
  runBuild();
  const selected = credentials(process.env);
  const gateway = await startLocalGateway({ root, credentials: selected });
  console.log(
    `Local gateway ready at ${gateway.origin}; starting the PWA at http://localhost:${process.env.PWA_DEV_PORT ?? "5173"}`,
  );
  await serveFrontend(gateway, root);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Local development startup failed.");
  process.exitCode = 1;
});
