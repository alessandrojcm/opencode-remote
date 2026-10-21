import { scratchStack, toEffect, type MakeOptions } from "alchemy/Test/Core";
import type * as Plan from "alchemy/Plan";
import * as Cloudflare from "alchemy/Cloudflare";
import * as Provider from "alchemy/Provider";
import * as Output from "alchemy/Output";
import type { ResourceClass, ResourceLike } from "alchemy/Resource";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { expect, test } from "vite-plus/test";
import { infrastructure, type InfrastructureConfig } from "../../infra/stack.ts";

// beta.83 exposes Worker as a Platform but its Provider.succeed overload
// rejects that class due generic variance; at runtime it uses the same Type.
// @ts-expect-error Worker.Provider has the Cloudflare.Worker type key required by this test.
const workerResourceClass: ResourceClass<ResourceLike> = Cloudflare.Worker;

const resourceProviders = Layer.mergeAll(
  Provider.succeed(workerResourceClass, noApply("Cloudflare.Worker")),
  Provider.succeed(Cloudflare.Access.Organization, noApply("Cloudflare.Access.Organization")),
  Provider.succeed(
    Cloudflare.Access.IdentityProvider,
    noApply("Cloudflare.Access.IdentityProvider"),
  ),
  Provider.succeed(Cloudflare.Access.Policy, noApply("Cloudflare.Access.Policy")),
  Provider.succeed(Cloudflare.Access.Application, noApply("Cloudflare.Access.Application")),
);

const fakeProviders = Layer.provideMerge(
  Layer.effect(
    Cloudflare.Providers,
    Provider.collection([
      workerResourceClass,
      Cloudflare.Access.Organization,
      Cloudflare.Access.IdentityProvider,
      Cloudflare.Access.Policy,
      Cloudflare.Access.Application,
    ]),
  ),
  resourceProviders,
);

const options: MakeOptions<Layer.Success<typeof fakeProviders>> = {
  providers: fakeProviders,
  state: Layer.succeed(State.State, State.InMemoryService({})),
  stage: "test_infrastructure_plan",
  sidecar: false,
};

const scratch = scratchStack(options, "infrastructure-plan");

const fixture: InfrastructureConfig = {
  accessTeamDomain: "team.example.cloudflareaccess.com",
  accessOrganizationName: "Existing Team Display Name",
  ownerEmail: "owner@example.test",
  githubClientId: "github-oauth-client-id",
  githubClientSecret: "github-oauth-client-secret",
  zoneId: "existing-zone-id",
  brainOrigin: "https://brain-123.sprites.app",
  brainSpriteToken: Redacted.make("test-sprite-token"),
  brainPassword: Redacted.make("test-brain-password"),
};

test("plans the production gateway declarations without applying them", async () => {
  const plan = await Effect.runPromise(toEffect(scratch.plan(infrastructure(fixture)), options));
  const resources = Object.values(plan.resources).filter(isPlannedResource);
  const gateway = resourceOfType(resources, "Cloudflare.Worker");
  const application = resourceOfType(resources, "Cloudflare.Access.Application");
  const organization = resourceOfType(resources, "Cloudflare.Access.Organization");
  const github = resourceNamed(resources, "Cloudflare.Access.IdentityProvider", "GitHub");
  const pin = resourceNamed(resources, "Cloudflare.Access.IdentityProvider", "EmailPin");

  const policies = resources.filter(
    (resource) => resource.resource.Type === "Cloudflare.Access.Policy",
  );

  expect(gateway.props).toMatchObject({
    main: "./worker/dist/remote_opencode/index.js",
    bundle: false,
    domain: { name: "opencode.alessandrojcm.dev", zoneId: fixture.zoneId },
    workersDev: false,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
    assets: {
      directory: "./worker/dist/client",
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/auth/*", "/oauth/*"],
    },
    env: {
      GATEWAY_MODE: "production",
      APP_ORIGIN: "https://opencode.alessandrojcm.dev",
      BRAIN_ORIGIN: fixture.brainOrigin,
    },
  });
  const gatewayEnv = gateway.props.env;
  expect(Redacted.isRedacted(gatewayEnv.BRAIN_SPRITE_TOKEN)).toBe(true);
  expect(Redacted.isRedacted(gatewayEnv.BRAIN_PASSWORD)).toBe(true);
  const boundNames = Object.keys(gatewayEnv);

  for (const localJwtName of ["LOCAL_JWT_JWKS", "LOCAL_JWT_ISSUER", "LOCAL_JWT_AUDIENCE"]) {
    expect(boundNames).not.toContain(localJwtName);
  }

  expect(Output.isOutput(gatewayEnv.ACCESS_AUDIENCE)).toBe(true);
  expect(Output.isOutput(gatewayEnv.ACCESS_TEAM_DOMAIN)).toBe(true);
  expect(Object.keys(Output.upstreamAny(gatewayEnv.ACCESS_AUDIENCE))).toContain(
    application.resource.FQN,
  );
  expect(Object.keys(Output.upstreamAny(gatewayEnv.ACCESS_TEAM_DOMAIN))).toContain(
    organization.resource.FQN,
  );

  expect(application.props).toMatchObject({
    type: "self_hosted",
    destinations: [
      { type: "public", uri: "https://opencode.alessandrojcm.dev/api/*" },
      { type: "public", uri: "https://opencode.alessandrojcm.dev/auth/login" },
    ],
    sessionDuration: "730h",
    autoRedirectToIdentity: false,
  });
  expect(application.props.allowedIdps).toBeUndefined();
  expect(application.props.policies).toHaveLength(2);
  expect(policies).toHaveLength(2);

  expect(github.props).toMatchObject({
    name: "OpenCode GitHub",
    type: "github",
    config: { clientId: fixture.githubClientId },
  });
  expect(pin.props).toMatchObject({ name: "EmailPin", type: "onetimepin" });
  expect(organization.props).toMatchObject({
    authDomain: fixture.accessTeamDomain,
    name: fixture.accessOrganizationName,
    sessionDuration: "730h",
  });

  expect(policies.map(({ props }) => props.decision)).toEqual(["allow", "allow"]);
  expect(policies.map(({ props }) => props.include)).toEqual([
    [{ email: fixture.ownerEmail }],
    [{ email: fixture.ownerEmail }],
  ]);
  expect(policies.map(loginMethodSource)).toEqual([[github.resource.FQN], [pin.resource.FQN]]);
  expect(Object.keys(Output.upstreamAny(application.props.policies))).toEqual(
    expect.arrayContaining(policies.map(({ resource }) => resource.FQN)),
  );
});

type PlannedResource = Plan.Create | Plan.Update | Plan.Replace;

function resourceOfType(resources: readonly PlannedResource[], type: string): PlannedResource {
  const resource = resources.find((candidate) => candidate.resource.Type === type);

  if (!resource) throw new Error(`Missing planned resource ${type}`);

  return resource;
}

function resourceNamed(
  resources: readonly PlannedResource[],
  type: string,
  logicalId: string,
): PlannedResource {
  const resource = resources.find(
    (candidate) => candidate.resource.Type === type && candidate.resource.LogicalId === logicalId,
  );

  if (!resource) throw new Error(`Missing planned resource ${type}:${logicalId}`);

  return resource;
}

function isPlannedResource(value: Plan.Apply): value is PlannedResource {
  return "props" in value;
}

function loginMethodSource(policy: PlannedResource): string[] {
  const id = policy.props.require[0].loginMethod.id;
  expect(Output.isOutput(id)).toBe(true);

  return Object.keys(Output.upstreamAny(id));
}

function noApply(resourceType: string) {
  return {
    reconcile: () => Effect.die(new Error(`resource-plan test attempted to apply ${resourceType}`)),
    delete: () => Effect.void,
  };
}
