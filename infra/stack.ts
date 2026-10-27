import { privateSpriteOrigin } from "@remote-opencode/contracts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

/** The public origin; the Worker custom domain and Access destinations both come from it. */
const APP_ORIGIN = "https://opencode.alessandrojcm.dev";
const APP_HOSTNAME = new URL(APP_ORIGIN).hostname;
const ACCESS_SESSION_DURATION = "730h";
const WORKER_FIRST_PATHS = ["/api/*", "/auth/*", "/oauth/*"];

/**
 * Which GitHub Access login method the owner policy requires. `existing` references an IdP that
 * is configured and owned outside this stack by its (non-secret) ID; the stack never declares,
 * updates or deletes it and never reads its OAuth credentials. `managed` keeps the bootstrap
 * mode in which this stack owns an `OpenCode GitHub` IdP built from OAuth app credentials.
 */
export type GitHubAccess =
  | { readonly kind: "existing"; readonly identityProviderId: string }
  | {
      readonly kind: "managed";
      readonly clientId: string;
      readonly clientSecret: Redacted.Redacted<string>;
    };

/**
 * `ACCESS_GITHUB_IDP_ID` (a UUID) selects `existing`; the OAuth inputs are then not read. Without
 * it, both `ACCESS_GITHUB_CLIENT_ID` and `ACCESS_GITHUB_CLIENT_SECRET` are required.
 */
export const githubAccessConfig: Config.Config<GitHubAccess> = Config.option(
  Config.schema(Schema.String.check(Schema.isUUID()), "ACCESS_GITHUB_IDP_ID"),
).pipe(
  Config.flatMap(
    Option.match({
      onSome: (identityProviderId): Config.Config<GitHubAccess> =>
        Config.succeed({ kind: "existing", identityProviderId }),
      onNone: () =>
        Config.all({
          clientId: Config.String("ACCESS_GITHUB_CLIENT_ID"),
          clientSecret: Config.Redacted("ACCESS_GITHUB_CLIENT_SECRET"),
        }).pipe(Config.map((managed): GitHubAccess => ({ kind: "managed", ...managed }))),
    }),
  ),
);

export interface InfrastructureConfig {
  readonly accessTeamDomain: string;
  readonly accessOrganizationName: string;
  readonly ownerEmail: string;
  readonly github: GitHubAccess;
  readonly zoneId: string;
  readonly brainOrigin: string;
  /** Exact Sprite API name; omission keeps out-of-band recovery disabled. */
  readonly brainSpriteName?: string;
  readonly brainSpriteToken: Redacted.Redacted<string>;
  readonly brainPassword: Redacted.Redacted<string>;
}

export const infrastructure = (config: InfrastructureConfig) =>
  Effect.gen(function* () {
    const brainOrigin = normalizeBrainOrigin(config.brainOrigin);
    const brainSpriteName = config.brainSpriteName ?? "";

    if (brainSpriteName !== "" && !/^brain-[a-z0-9-]+$/.test(brainSpriteName))
      throw new Error("BRAIN_SPRITE_NAME must be an exact brain- Sprite name, or omitted");

    // Organization is a singleton. Supplying the currently-observed name
    // preserves it while changing only the requested global session lifetime.
    const organization = yield* Cloudflare.Access.Organization("AccessOrganization", {
      authDomain: config.accessTeamDomain,
      name: config.accessOrganizationName,
      sessionDuration: ACCESS_SESSION_DURATION,
    });

    const githubLoginMethodId =
      config.github.kind === "existing"
        ? config.github.identityProviderId
        : (yield* Cloudflare.Access.IdentityProvider("GitHub", {
            name: "OpenCode GitHub",
            type: "github",
            config: {
              clientId: config.github.clientId,
              // The pinned provider takes a plain string; it stays in secret-bearing state.
              clientSecret: Redacted.value(config.github.clientSecret),
            },
          })).identityProviderId;

    // PIN is an account singleton that other Access apps may use. Omitting `name` keeps its
    // observed display name on adoption; retaining it means removing this declaration or
    // destroying the stack never calls the provider's delete.
    const emailPin = yield* Cloudflare.Access.IdentityProvider("EmailPin", {
      type: "onetimepin",
    }).pipe(RemovalPolicy.retain());

    const githubOwner = yield* Cloudflare.Access.Policy("GitHubOwner", {
      name: "OpenCode owner via GitHub",
      decision: "allow",
      include: [{ email: config.ownerEmail }],
      require: [{ loginMethod: { id: githubLoginMethodId } }],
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
      domain: { name: APP_HOSTNAME, zoneId: config.zoneId },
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
        BRAIN_ORIGIN: brainOrigin,
        BRAIN_SPRITE_NAME: brainSpriteName,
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
  const parsed = privateSpriteOrigin(origin);

  if (!parsed)
    throw new Error("BRAIN_ORIGIN must be an https://<name>.sprites.app origin without a path");

  return parsed.origin;
}
