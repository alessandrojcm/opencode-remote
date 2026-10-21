import * as Cloudflare from "alchemy/Cloudflare";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";

const APP_ORIGIN = "https://opencode.alessandrojcm.dev";
const ACCESS_SESSION_DURATION = "730h";
const WORKER_FIRST_PATHS = ["/api/*", "/auth/*", "/oauth/*"];

export interface InfrastructureConfig {
  readonly accessTeamDomain: string;
  readonly accessOrganizationName: string;
  readonly ownerEmail: string;
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  readonly zoneId: string;
  readonly brainOrigin: string;
  readonly brainSpriteToken: Redacted.Redacted<string>;
  readonly brainPassword: Redacted.Redacted<string>;
}

export const infrastructure = (config: InfrastructureConfig) =>
  Effect.gen(function* () {
    const brainOrigin = normalizeBrainOrigin(config.brainOrigin);

    // Organization is a singleton. Supplying the currently-observed name
    // preserves it while changing only the requested global session lifetime.
    const organization = yield* Cloudflare.Access.Organization("AccessOrganization", {
      authDomain: config.accessTeamDomain,
      name: config.accessOrganizationName,
      sessionDuration: ACCESS_SESSION_DURATION,
    });

    const github = yield* Cloudflare.Access.IdentityProvider("GitHub", {
      name: "OpenCode GitHub",
      type: "github",
      config: {
        clientId: config.githubClientId,
        clientSecret: config.githubClientSecret,
      },
    });

    const emailPin = yield* Cloudflare.Access.IdentityProvider("EmailPin", {
      name: "EmailPin",
      type: "onetimepin",
    });

    const githubOwner = yield* Cloudflare.Access.Policy("GitHubOwner", {
      name: "OpenCode owner via GitHub",
      decision: "allow",
      include: [{ email: config.ownerEmail }],
      require: [{ loginMethod: { id: github.identityProviderId } }],
    });

    const pinOwner = yield* Cloudflare.Access.Policy("PinOwner", {
      name: "OpenCode owner via email PIN",
      decision: "allow",
      include: [{ email: config.ownerEmail }],
      require: [{ loginMethod: { id: emailPin.identityProviderId } }],
    });

    const application = yield* Cloudflare.Access.Application("GatewayAccess", {
      type: "self_hosted",
      destinations: [
        { type: "public", uri: `${APP_ORIGIN}/api/*` },
        { type: "public", uri: `${APP_ORIGIN}/auth/login` },
      ],
      // beta.83 cannot plan an Output<string>[] in allowedIdps: it coerces
      // that array output to `.name`. The loginMethod=require conditions
      // below still limit authorization to GitHub/PIN; other team IdPs may
      // appear in the chooser but cannot match either allow policy.
      autoRedirectToIdentity: false,
      sessionDuration: ACCESS_SESSION_DURATION,
      policies: [githubOwner, pinOwner],
    });

    const gateway = yield* Cloudflare.Worker("Gateway", {
      main: "./worker/dist/remote_opencode/index.js",
      bundle: false,
      compatibility: { date: "2026-10-18", flags: ["nodejs_compat"] },
      assets: {
        directory: "./worker/dist/client",
        notFoundHandling: "single-page-application",
        runWorkerFirst: WORKER_FIRST_PATHS,
      },
      domain: { name: "opencode.alessandrojcm.dev", zoneId: config.zoneId },
      workersDev: false,
      // Automatic fetch traces persist url.full/url.query, including OpenCode's auth_token.
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: false },
        traces: { enabled: false },
      },
      env: {
        GATEWAY_MODE: "production",
        ACCESS_TEAM_DOMAIN: Output.interpolate`https://${organization.authDomain}`,
        ACCESS_AUDIENCE: application.aud,
        APP_ORIGIN,
        BRAIN_ORIGIN: brainOrigin,
        BRAIN_SPRITE_TOKEN: config.brainSpriteToken,
        BRAIN_PASSWORD: config.brainPassword,
      },
    });

    return {
      url: gateway.url,
      accessApplicationId: application.applicationId,
      accessAudience: application.aud,
      accessTeamDomain: organization.authDomain,
    };
  });

function normalizeBrainOrigin(origin: string): string {
  const parsed = URL.parse(origin);

  if (
    !parsed ||
    parsed.protocol !== "https:" ||
    !parsed.hostname.endsWith(".sprites.app") ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.pathname !== "/" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new Error("BRAIN_ORIGIN must be an https://<name>.sprites.app origin without a path");
  }

  return parsed.origin;
}
