import { privateSpriteOrigin } from "@remote-opencode/contracts";
import { RELAY_ORIGIN } from "./relay-origin.ts";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

const APP_HOSTNAME = new URL(RELAY_ORIGIN).hostname;
const ACCESS_SESSION_DURATION = "730h";

/** How long an enrolled Cloudflare One client's session stands in for an Access login. */
const CLOUDFLARE_ONE_SESSION_DURATION = "720h";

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
  /**
   * The existing Gateway device posture rule (traffic arrives through the Cloudflare One
   * client), referenced by ID; it is owned outside this stack.
   */
  readonly gatewayPostureRuleId: string;
  readonly zoneId: string;
  readonly brainOrigin: string;
  /** Exact Sprite API name; omission keeps out-of-band recovery disabled. */
  readonly brainSpriteName?: string;
  /**
   * The relay's bearer: on Sprites 2 a child token with only `proxy` on the Brain Sprite
   * (`tooling/sprites-tokens.ts rotate relay --keychain`, adding `--worker` once the Worker
   * exists). It cannot exec, so recovery needs its own token.
   */
  readonly brainRelayToken: Redacted.Redacted<string>;
  /**
   * Exec-capable Brain token for out-of-band recovery alone; required with `brainSpriteName`.
   * Omitted, the Worker holds no token beyond the proxy-only relay token.
   */
  readonly brainSpriteToken?: Redacted.Redacted<string>;
  readonly brainPassword: Redacted.Redacted<string>;
}

export const infrastructure = (config: InfrastructureConfig) =>
  Effect.gen(function* () {
    const brainOrigin = normalizeBrainOrigin(config.brainOrigin);
    const brainSpriteName = config.brainSpriteName ?? "";

    if (brainSpriteName !== "" && !/^brain-[a-z0-9-]+$/.test(brainSpriteName))
      throw new Error("BRAIN_SPRITE_NAME must be an exact brain- Sprite name, or omitted");

    if (brainSpriteName !== "" && !config.brainSpriteToken)
      throw new Error("BRAIN_SPRITE_NAME enables recovery, which needs BRAIN_SPRITE_TOKEN");

    // The recovery token is bound only when recovery is configured; otherwise no Worker binding
    // holds more than the proxy-only relay token.
    const recovery = Object.fromEntries(
      brainSpriteName !== "" && config.brainSpriteToken
        ? [["BRAIN_SPRITE_TOKEN", config.brainSpriteToken]]
        : [],
    );

    // Organization is a singleton. Supplying the currently-observed name preserves it. The
    // Cloudflare One settings let an enrolled client's session satisfy Access without a browser
    // login, and answer a non-browser request without one with 401 instead of login HTML. They
    // apply to every Access app in the account that does not opt out.
    const organization = yield* Cloudflare.Access.Organization("AccessOrganization", {
      authDomain: config.accessTeamDomain,
      name: config.accessOrganizationName,
      sessionDuration: ACCESS_SESSION_DURATION,
      allowAuthenticateViaWarp: true,
      warpAuthSessionDuration: CLOUDFLARE_ONE_SESSION_DURATION,
      warpAuthNonBrowser401: true,
      // Already on in the account; Alchemy would otherwise send the default (off).
      strictServiceTokenAuth: true,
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

    // Enrolling a device in the Cloudflare One client is the only interactive login.
    const githubOwner = yield* Cloudflare.Access.Policy("GitHubOwner", {
      name: "OpenCode owner device enrollment via GitHub",
      decision: "allow",
      include: [{ email: config.ownerEmail }],
      require: [{ loginMethod: { id: githubLoginMethodId } }],
    });

    // The account has one device-enrollment (`warp`) app; Alchemy adopts an existing one.
    const enrollment = yield* Cloudflare.Access.Application("DeviceEnrollment", {
      type: "warp",
      policies: [githubOwner],
    });

    const ownerThroughCloudflareOne = yield* Cloudflare.Access.Policy("OwnerThroughCloudflareOne", {
      name: "OpenCode owner through Cloudflare One",
      decision: "allow",
      include: [{ email: config.ownerEmail }],
      require: [{ devicePosture: { integrationUid: config.gatewayPostureRuleId } }],
    });

    // Every path on the relay hostname, `/` included, needs the enrolled owner device.
    const application = yield* Cloudflare.Access.Application("GatewayAccess", {
      type: "self_hosted",
      // Declared with the destination: Alchemy otherwise keeps the stored domain, which
      // Cloudflare rejects when it is not one of the destinations.
      domain: APP_HOSTNAME,
      destinations: [{ type: "public", uri: APP_HOSTNAME }],
      sessionDuration: ACCESS_SESSION_DURATION,
      policies: [ownerThroughCloudflareOne],
    });

    const gateway = yield* Cloudflare.Worker("Gateway", {
      main: "./worker/dist/remote_opencode/index.js",
      bundle: false,
      compatibility: { date: "2026-10-18", flags: ["nodejs_compat"] },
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
        BRAIN_RELAY_TOKEN: config.brainRelayToken,
        BRAIN_PASSWORD: config.brainPassword,
        ...recovery,
      },
    });

    return {
      url: gateway.url,
      accessApplicationId: application.applicationId,
      accessAudience: application.aud,
      accessTeamDomain: organization.authDomain,
      deviceEnrollmentApplicationId: enrollment.applicationId,
    };
  });

function normalizeBrainOrigin(origin: string): string {
  const parsed = privateSpriteOrigin(origin);

  if (!parsed)
    throw new Error("BRAIN_ORIGIN must be an https://<name>.sprites.app origin without a path");

  return parsed.origin;
}
