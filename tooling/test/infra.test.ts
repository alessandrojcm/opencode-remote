import { scratchStack, toEffect, type MakeOptions } from "@alchemy.run/test/Core";
import type * as Plan from "alchemy/Plan";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Provider from "alchemy/Provider";
import * as Output from "alchemy/Output";
import type { ResourceClass, ResourceLike } from "alchemy/Resource";
import * as State from "alchemy/State";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { expect, test } from "vite-plus/test";
import {
  githubAccessConfig,
  infrastructure,
  type InfrastructureConfig,
} from "../../infra/stack.ts";

// beta.83 exposes Worker as a Platform but its Provider.succeed overload
// rejects that class due generic variance; at runtime it uses the same Type.
// @ts-expect-error Worker.Provider has the Cloudflare.Worker type key required by this test.
const workerResourceClass: ResourceClass<ResourceLike> = Cloudflare.Worker;

interface FakeProvider {
  // SAFETY: fakes return only the attributes these declarations read, not each provider's full set.
  readonly reconcile: (input: { readonly news: object }) => Effect.Effect<any>;
  readonly delete: (input: { readonly id: string }) => Effect.Effect<void>;
}

/** Fake Cloudflare providers built from `make(type)`; nothing reaches an account. */
const testOptions = (stage: string, make: (type: string) => FakeProvider) => {
  const providers = Layer.provideMerge(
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
    Layer.mergeAll(
      Provider.succeed(workerResourceClass, make("Cloudflare.Worker")),
      Provider.succeed(Cloudflare.Access.Organization, make("Cloudflare.Access.Organization")),
      Provider.succeed(
        Cloudflare.Access.IdentityProvider,
        make("Cloudflare.Access.IdentityProvider"),
      ),
      Provider.succeed(Cloudflare.Access.Policy, make("Cloudflare.Access.Policy")),
      Provider.succeed(Cloudflare.Access.Application, make("Cloudflare.Access.Application")),
    ),
  );

  const options: MakeOptions<Layer.Success<typeof providers>> = {
    providers,
    state: Layer.succeed(State.State, State.InMemoryService({})),
    stage,
    sidecar: false,
  };

  return options;
};

const options = testOptions("test_infrastructure_plan", noApply);

const scratch = scratchStack(options, "infrastructure-plan");

const fixture: InfrastructureConfig = {
  accessTeamDomain: "team.example.cloudflareaccess.com",
  accessOrganizationName: "Existing Team Display Name",
  ownerEmail: "owner@example.test",
  github: {
    kind: "managed",
    clientId: "github-oauth-client-id",
    clientSecret: Redacted.make("github-oauth-client-secret"),
  },
  gatewayPostureRuleId: "7bee61ba-3415-42a9-9f64-c2c56243da78",
  zoneId: "existing-zone-id",
  brainOrigin: "https://brain-123.sprites.app",
  brainSpriteName: "brain-test",
  brainRelayToken: Redacted.make("test-relay-token"),
  brainSpriteToken: Redacted.make("test-sprite-token"),
  brainPassword: Redacted.make("test-brain-password"),
};

test("plans the production relay declarations without applying them", async () => {
  const plan = await Effect.runPromise(toEffect(scratch.plan(infrastructure(fixture)), options));
  const resources = Object.values(plan.resources).filter(isPlannedResource);
  const gateway = resourceOfType(resources, "Cloudflare.Worker");
  const application = resourceNamed(resources, "Cloudflare.Access.Application", "GatewayAccess");
  const enrollment = resourceNamed(resources, "Cloudflare.Access.Application", "DeviceEnrollment");
  const organization = resourceOfType(resources, "Cloudflare.Access.Organization");
  const github = resourceNamed(resources, "Cloudflare.Access.IdentityProvider", "GitHub");
  const githubOwner = resourceNamed(resources, "Cloudflare.Access.Policy", "GitHubOwner");

  const ownerDevice = resourceNamed(
    resources,
    "Cloudflare.Access.Policy",
    "OwnerThroughCloudflareOne",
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
    env: {
      GATEWAY_MODE: "production",
      BRAIN_ORIGIN: fixture.brainOrigin,
      BRAIN_SPRITE_NAME: fixture.brainSpriteName,
    },
  });
  const gatewayEnv = gateway.props.env;
  expect(Object.keys(gatewayEnv).sort()).toEqual([
    "ACCESS_AUDIENCE",
    "ACCESS_TEAM_DOMAIN",
    "BRAIN_ORIGIN",
    "BRAIN_PASSWORD",
    "BRAIN_RELAY_TOKEN",
    "BRAIN_SPRITE_NAME",
    "BRAIN_SPRITE_TOKEN",
    "GATEWAY_MODE",
  ]);
  expect(Redacted.isRedacted(gatewayEnv.BRAIN_RELAY_TOKEN)).toBe(true);
  expect(Redacted.isRedacted(gatewayEnv.BRAIN_SPRITE_TOKEN)).toBe(true);
  expect(Redacted.isRedacted(gatewayEnv.BRAIN_PASSWORD)).toBe(true);
  expect(Output.isOutput(gatewayEnv.ACCESS_AUDIENCE)).toBe(true);
  expect(Output.isOutput(gatewayEnv.ACCESS_TEAM_DOMAIN)).toBe(true);
  expect(Object.keys(Output.upstreamAny(gatewayEnv.ACCESS_AUDIENCE))).toContain(
    application.resource.FQN,
  );
  expect(Object.keys(Output.upstreamAny(gatewayEnv.ACCESS_TEAM_DOMAIN))).toContain(
    organization.resource.FQN,
  );

  // Every path on the hostname, `/` included, is behind the device-checked policy alone.
  expect(application.props).toMatchObject({
    type: "self_hosted",
    domain: "opencode.alessandrojcm.dev",
    destinations: [{ type: "public", uri: "opencode.alessandrojcm.dev" }],
    sessionDuration: "730h",
  });
  expect(Object.keys(Output.upstreamAny(application.props.policies))).toEqual([
    ownerDevice.resource.FQN,
  ]);
  expect(ownerDevice.props).toEqual({
    name: "OpenCode owner through Cloudflare One",
    decision: "allow",
    include: [{ email: fixture.ownerEmail }],
    require: [{ devicePosture: { integrationUid: fixture.gatewayPostureRuleId } }],
  });

  // GitHub is only the device-enrollment login.
  expect(enrollment.props).toMatchObject({ type: "warp" });
  expect(Object.keys(Output.upstreamAny(enrollment.props.policies))).toEqual([
    githubOwner.resource.FQN,
  ]);
  expect(githubOwner.props).toMatchObject({
    decision: "allow",
    include: [{ email: fixture.ownerEmail }],
  });
  expect(loginMethodSource(githubOwner)).toEqual([github.resource.FQN]);
  expect(github.props).toMatchObject({
    name: "OpenCode GitHub",
    type: "github",
    config: { clientId: "github-oauth-client-id" },
  });

  expect(organization.props).toMatchObject({
    authDomain: fixture.accessTeamDomain,
    name: fixture.accessOrganizationName,
    sessionDuration: "730h",
    allowAuthenticateViaWarp: true,
    warpAuthSessionDuration: "720h",
    warpAuthNonBrowser401: true,
    strictServiceTokenAuth: true,
  });

  expect(
    resources.filter((resource) => resource.resource.Type === "Cloudflare.Access.Policy"),
  ).toHaveLength(2);

  for (const resource of resources)
    expect(resource.resource.RemovalPolicy, resource.resource.LogicalId).toBe("destroy");
});

test("destroying the stack deletes its own resources", async () => {
  const deleted: string[] = [];

  const lifecycle = testOptions("test_infrastructure_lifecycle", (type) => ({
    reconcile: ({ news }) =>
      Effect.succeed({
        ...news,
        identityProviderId: `${type}-id`,
        policyId: `${type}-id`,
        applicationId: "application-id",
        aud: "application-aud",
        authDomain: fixture.accessTeamDomain,
        url: "https://opencode.alessandrojcm.dev",
      }),
    delete: ({ id }) => Effect.sync(() => void deleted.push(`${type}:${id}`)),
  }));

  const stack = scratchStack(lifecycle, "infrastructure-lifecycle");
  await Effect.runPromise(toEffect(stack.deploy(infrastructure(fixture)), lifecycle));
  await Effect.runPromise(toEffect(stack.destroy(), lifecycle));

  expect(deleted).toContain("Cloudflare.Access.IdentityProvider:GitHub");
  expect(deleted).toContain("Cloudflare.Worker:Gateway");
});

const EXISTING_GITHUB_IDP_ID = "96f09662-153b-41c1-acb8-1aaf88e00648";

const existingFixture: InfrastructureConfig = {
  ...fixture,
  github: { kind: "existing", identityProviderId: EXISTING_GITHUB_IDP_ID },
};

test("an existing GitHub IdP is referenced by its exact ID, never declared", async () => {
  const plan = await Effect.runPromise(
    toEffect(scratch.plan(infrastructure(existingFixture)), options),
  );

  const resources = Object.values(plan.resources).filter(isPlannedResource);

  const identityProviders = resources.filter(
    (resource) => resource.resource.Type === "Cloudflare.Access.IdentityProvider",
  );

  const githubOwner = resourceNamed(resources, "Cloudflare.Access.Policy", "GitHubOwner");

  expect(identityProviders).toEqual([]);
  expect(githubOwner.props).toEqual({
    name: "OpenCode owner device enrollment via GitHub",
    decision: "allow",
    include: [{ email: fixture.ownerEmail }],
    require: [{ loginMethod: { id: EXISTING_GITHUB_IDP_ID } }],
  });
  expect(JSON.stringify(plan.resources)).not.toContain("github-oauth-client");
});

test("destroying an existing-IdP stack cannot delete the external GitHub IdP", async () => {
  const deleted: string[] = [];

  const lifecycle = testOptions("test_infrastructure_existing_idp", (type) => ({
    reconcile: ({ news }) =>
      Effect.succeed({
        ...news,
        identityProviderId: `${type}-id`,
        policyId: `${type}-id`,
        applicationId: "application-id",
        aud: "application-aud",
        authDomain: fixture.accessTeamDomain,
        url: "https://opencode.alessandrojcm.dev",
      }),
    delete: ({ id }) => Effect.sync(() => void deleted.push(`${type}:${id}`)),
  }));

  const stack = scratchStack(lifecycle, "infrastructure-existing-idp");
  await Effect.runPromise(toEffect(stack.deploy(infrastructure(existingFixture)), lifecycle));
  await Effect.runPromise(toEffect(stack.destroy(), lifecycle));

  expect(deleted).toContain("Cloudflare.Access.Policy:GitHubOwner");
  expect(deleted).toContain("Cloudflare.Worker:Gateway");
  expect(
    deleted.filter((entry) => entry.startsWith("Cloudflare.Access.IdentityProvider:")),
  ).toEqual([]);
  expect(deleted.join("\n")).not.toContain(EXISTING_GITHUB_IDP_ID);
});

test("ACCESS_GITHUB_IDP_ID selects the existing IdP without reading OAuth credentials", async () => {
  const load = (env: Record<string, string>) =>
    Effect.runPromise(githubAccessConfig.parse(ConfigProvider.fromUnknown(env)));

  await expect(load({ ACCESS_GITHUB_IDP_ID: EXISTING_GITHUB_IDP_ID })).resolves.toEqual({
    kind: "existing",
    identityProviderId: EXISTING_GITHUB_IDP_ID,
  });

  const managed = await load({
    ACCESS_GITHUB_CLIENT_ID: "github-oauth-client-id",
    ACCESS_GITHUB_CLIENT_SECRET: "github-oauth-client-secret",
  });

  expect(managed).toMatchObject({ kind: "managed", clientId: "github-oauth-client-id" });
  expect(managed.kind === "managed" && Redacted.value(managed.clientSecret)).toBe(
    "github-oauth-client-secret",
  );

  await expect(load({ ACCESS_GITHUB_CLIENT_ID: "github-oauth-client-id" })).rejects.toThrow(
    /ACCESS_GITHUB_CLIENT_SECRET/,
  );
  // Effect's config providers treat an empty value as unset, which selects managed mode.
  await expect(load({ ACCESS_GITHUB_IDP_ID: "" })).rejects.toThrow(/ACCESS_GITHUB_CLIENT_ID/);

  for (const invalid of ["GitHub", "not-a-uuid", `${EXISTING_GITHUB_IDP_ID}x`])
    await expect(load({ ACCESS_GITHUB_IDP_ID: invalid }), invalid).rejects.toThrow(
      /ACCESS_GITHUB_IDP_ID/,
    );
});

test("the Brain origin must be a bare private Sprite origin", async () => {
  for (const brainOrigin of [
    "https://brain-123.sprites.app/path",
    "https://user:pass@brain-123.sprites.app",
    "https://brain-123.sprites.app/?auth_token=x",
    "https://brain-123.sprites.app/#x",
    "https://brain.example.test",
  ])
    await expect(
      Effect.runPromise(
        toEffect(scratch.plan(infrastructure({ ...fixture, brainOrigin })), options),
      ),
      brainOrigin,
    ).rejects.toThrow(/BRAIN_ORIGIN/);
});

test("recovery binds only an exact Brain Sprite name and can remain disabled", async () => {
  for (const brainSpriteName of ["sbx-test", "brain-../other", "brain-test?cmd=x", "brain-test "])
    await expect(
      Effect.runPromise(
        toEffect(scratch.plan(infrastructure({ ...fixture, brainSpriteName })), options),
      ),
      brainSpriteName,
    ).rejects.toThrow(/BRAIN_SPRITE_NAME/);

  const plan = await Effect.runPromise(
    toEffect(scratch.plan(infrastructure({ ...fixture, brainSpriteName: "" })), options),
  );

  const resources = Object.values(plan.resources).filter(isPlannedResource);
  const env = resourceOfType(resources, "Cloudflare.Worker").props.env;
  expect(env.BRAIN_SPRITE_NAME).toBe("");
  // Without recovery the Worker holds only the proxy-only relay token.
  expect(Object.keys(env)).not.toContain("BRAIN_SPRITE_TOKEN");
  expect(Redacted.isRedacted(env.BRAIN_RELAY_TOKEN)).toBe(true);
});

test("recovery needs its own exec-capable token beside the relay token", async () => {
  const { brainSpriteToken: _omitted, ...withoutRecoveryToken } = fixture;

  await expect(
    Effect.runPromise(toEffect(scratch.plan(infrastructure(withoutRecoveryToken)), options)),
  ).rejects.toThrow(/BRAIN_SPRITE_TOKEN/);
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

function noApply(resourceType: string): FakeProvider {
  return {
    reconcile: () => Effect.die(new Error(`resource-plan test attempted to apply ${resourceType}`)),
    delete: () => Effect.void,
  };
}
