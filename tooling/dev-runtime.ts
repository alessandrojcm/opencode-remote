import { Miniflare, convertV4MiniflareOptions, type V4WorkerOptions } from "miniflare";
import { resolve } from "node:path";
import { localAudience, localIssuer, localJwks } from "./local-auth.ts";

export interface GatewayCredentials {
  readonly origin: string;
  readonly spriteToken: string;
  readonly password: string;
}

export interface LocalGatewayOptions {
  readonly root?: string;
  readonly credentials: GatewayCredentials;
  readonly outboundService?: V4WorkerOptions["outboundService"];
}

export interface LocalGateway {
  readonly miniflare: Miniflare;
  readonly origin: string;
  readonly dispose: () => Promise<void>;
}

/** Starts the emitted production Worker in an ephemeral, loopback-only workerd runtime. */
export async function startLocalGateway(options: LocalGatewayOptions): Promise<LocalGateway> {
  const root = options.root ?? process.cwd();

  const miniflare = new Miniflare(
    convertV4MiniflareOptions({
      scriptPath: resolve(root, "worker/dist/remote_opencode/index.js"),
      modules: true,
      rootPath: root,
      host: "127.0.0.1",
      port: 0,
      compatibilityDate: "2026-10-18",
      compatibilityFlags: ["nodejs_compat"],
      bindings: {
        GATEWAY_MODE: "local",
        LOCAL_JWT_ISSUER: localIssuer,
        LOCAL_JWT_AUDIENCE: localAudience,
        LOCAL_JWT_JWKS: JSON.stringify(localJwks),
        BRAIN_ORIGIN: options.credentials.origin,
        BRAIN_SPRITE_TOKEN: options.credentials.spriteToken,
        BRAIN_PASSWORD: options.credentials.password,
      },
      outboundService: options.outboundService,
      telemetry: { enabled: false },
      logRequests: false,
    }),
  );

  try {
    const origin = (await miniflare.ready).origin;

    return {
      miniflare,
      origin,
      dispose: () => miniflare.dispose(),
    };
  } catch (error) {
    await miniflare.dispose();
    throw error;
  }
}

/** Copy only non-secret host environment values to local build and frontend processes. */
export function safeEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const safe: NodeJS.ProcessEnv = {};

  for (const [name, value] of Object.entries(environment)) {
    if (/(?:^|_)(?:TOKEN|PASSWORD|SECRET|KEY|CREDENTIALS?|DATABASE_URL|DSN)(?:_|$)/i.test(name))
      continue;

    if (name === "BRAIN_ORIGIN" || name === "PWA_DEV_GATEWAY_URL") continue;

    if (value !== undefined) safe[name] = value;
  }

  return safe;
}

/** Vite only needs the non-secret host environment plus the local gateway URL. */
export function frontendEnvironment(
  environment: NodeJS.ProcessEnv,
  gatewayOrigin: string,
): NodeJS.ProcessEnv {
  const safe = safeEnvironment(environment);
  safe.PWA_DEV_GATEWAY_URL = gatewayOrigin;

  return safe;
}
