import { scratchStack, toEffect, type MakeOptions } from "@alchemy.run/test/Core";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Fly from "@alchemy.run/fly";
import type * as Plan from "alchemy/Plan";
import * as Provider from "alchemy/Provider";
import type { ResourceClass, ResourceLike } from "alchemy/Resource";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { expect, test } from "vite-plus/test";
import { PAIR_DOMAIN, PAIR_URL, RELAY_HOSTNAME } from "../../infra/relay-origin.ts";
import { RELAY_ORGANIZATION, RELAY_REGION, RELAY_TAG } from "../../infra/relay.ts";
import { infrastructure, type InfrastructureConfig } from "../../infra/stack.ts";

// Provider.collection and Provider.succeed reject the precise classes due to generic variance; at
// runtime each is keyed by its Type, which is what the fakes need.
// @ts-expect-error ResourceClass<App> is a ResourceClass keyed by "Fly.App".
const appClass: ResourceClass<ResourceLike> = Fly.App;

// @ts-expect-error ResourceClass<Secret> is a ResourceClass keyed by "Fly.Secret".
const secretClass: ResourceClass<ResourceLike> = Fly.Secret;

// @ts-expect-error ResourceClass<Machine> is a ResourceClass keyed by "Fly.Machine".
const machineClass: ResourceClass<ResourceLike> = Fly.Machine;

// @ts-expect-error ResourceClass<Worker> is a ResourceClass keyed by "Cloudflare.Worker".
const workerClass: ResourceClass<ResourceLike> = Cloudflare.Worker;

interface FakeProvider {
  // SAFETY: fakes return only the attributes these declarations read, not each provider's full set.
  readonly reconcile: (input: { readonly news: object }) => Effect.Effect<any>;
  readonly delete: (input: { readonly id: string }) => Effect.Effect<void>;
}

/** Fake Fly and Cloudflare providers built from `make(type)`; nothing reaches an account. */
const testOptions = (stage: string, make: (type: string) => FakeProvider) => {
  const providers = Layer.provideMerge(
    Layer.mergeAll(
      Layer.effect(Fly.Providers, Provider.collection([appClass, secretClass, machineClass])),
      Layer.effect(Cloudflare.Providers, Provider.collection([workerClass])),
    ),
    Layer.mergeAll(
      Provider.succeed(appClass, make("Fly.App")),
      Provider.succeed(secretClass, make("Fly.Secret")),
      Provider.succeed(machineClass, make("Fly.Machine")),
      Provider.succeed(workerClass, make("Cloudflare.Worker")),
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
  relayImage: "ghcr.io/owner/remote-opencode-relay:sha-test",
  tailnetOwner: "owner@example.test",
  tailscaleClientSecret: Redacted.make("tskey-client-test"),
  brainOrigin: "https://brain-123.sprites.app",
  brainRelayToken: Redacted.make("test-relay-token"),
  brainPassword: Redacted.make("test-brain-password"),
};

test("plans the relay's Fly App, its three secrets, one Machine and the pairing redirect, and nothing else", async () => {
  const plan = await Effect.runPromise(toEffect(scratch.plan(infrastructure(fixture)), options));
  const resources = Object.values(plan.resources).filter(isPlannedResource);

  expect(resources.map((resource) => resource.resource.Type).sort()).toEqual([
    "Cloudflare.Worker",
    "Fly.App",
    "Fly.Machine",
    "Fly.Secret",
    "Fly.Secret",
    "Fly.Secret",
  ]);
  expect(resourceOfType(resources, "Fly.App").props).toMatchObject({
    name: "remote-opencode-relay",
    orgSlug: RELAY_ORGANIZATION,
  });

  const secrets = Object.fromEntries(
    resources
      .filter((resource) => resource.resource.Type === "Fly.Secret")
      .map((resource) => secretOf(resource.props))
      .map((secret) => [secret.name, secret.value]),
  );

  expect(Object.keys(secrets).sort()).toEqual([
    "BRAIN_PASSWORD",
    "BRAIN_RELAY_TOKEN",
    "TS_AUTHKEY",
  ]);

  for (const value of Object.values(secrets)) expect(Redacted.isRedacted(value)).toBe(true);

  const machine = resourceOfType(resources, "Fly.Machine");

  expect(machine.props).toMatchObject({
    region: RELAY_REGION,
    image: fixture.relayImage,
    guest: { cpuKind: "shared", cpus: 1, memoryMb: 256 },
    // No public services or addresses: the relay is reachable only over the tailnet.
    services: [],
    mounts: [{ path: "/var/lib/tailscale", sizeGb: 1 }],
    restart: { policy: "always" },
    env: {
      TS_HOSTNAME: RELAY_HOSTNAME,
      TS_TAG: RELAY_TAG,
      TAILNET_OWNER: fixture.tailnetOwner,
      BRAIN_ORIGIN: fixture.brainOrigin,
    },
  });
  // Secrets reach the Machine as App secrets, never in its plain env.
  expect(Object.keys(machineEnv(machine.props)).sort()).toEqual([
    "BRAIN_ORIGIN",
    "RELAY_SECRETS",
    "TAILNET_OWNER",
    "TS_HOSTNAME",
    "TS_TAG",
  ]);

  // The public pairing address only redirects to the relay's tailnet-only /pair.
  const redirect = resourceOfType(resources, "Cloudflare.Worker");

  expect(redirect.props).toMatchObject({
    domain: PAIR_DOMAIN,
    workersDev: false,
  });

  const { script } = Schema.decodeUnknownSync(WorkerScript)(redirect.props);

  // The module the Worker runtime would load, run here as Node evaluates the same ES module.
  const worker: RedirectWorker = await import(`data:text/javascript,${encodeURIComponent(script)}`);

  const response = worker.default.fetch();

  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe(PAIR_URL);
  expect(response.headers.get("cache-control")).toBe("no-store");
});

test("destroying the stack deletes the relay's Fly resources and the pairing redirect", async () => {
  const deleted: string[] = [];

  const lifecycle = testOptions("test_infrastructure_lifecycle", (type) => ({
    reconcile: ({ news }) =>
      Effect.succeed({ ...news, appName: "remote-opencode-relay", name: "x", digest: "d" }),
    delete: ({ id }) => Effect.sync(() => void deleted.push(`${type}:${id}`)),
  }));

  const stack = scratchStack(lifecycle, "infrastructure-lifecycle");
  await Effect.runPromise(toEffect(stack.deploy(infrastructure(fixture)), lifecycle));
  await Effect.runPromise(toEffect(stack.destroy(), lifecycle));

  expect(deleted.sort()).toEqual([
    "Cloudflare.Worker:PairRedirect",
    "Fly.App:Relay",
    "Fly.Machine:RelayMachine",
    "Fly.Secret:RelayBrainPassword",
    "Fly.Secret:RelayBrainToken",
    "Fly.Secret:RelayTailscaleAuthKey",
  ]);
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

type PlannedResource = Plan.Create | Plan.Update | Plan.Replace;

const MachineEnv = Schema.Struct({ env: Schema.Record(Schema.String, Schema.Unknown) });
const SecretProps = Schema.Struct({ name: Schema.String, value: Schema.Unknown });
const WorkerScript = Schema.Struct({ script: Schema.String });

interface RedirectWorker {
  readonly default: { readonly fetch: () => Response };
}

function machineEnv(props: PlannedResource["props"]) {
  if (!Schema.is(MachineEnv)(props)) throw new Error("The Machine has no env");

  return props.env;
}

function secretOf(props: PlannedResource["props"]) {
  if (!Schema.is(SecretProps)(props)) throw new Error("The secret has no name");

  return props;
}

function resourceOfType(resources: readonly PlannedResource[], type: string): PlannedResource {
  const resource = resources.find((candidate) => candidate.resource.Type === type);

  if (!resource) throw new Error(`Missing planned resource ${type}`);

  return resource;
}

function isPlannedResource(value: Plan.Plan["resources"][string]): value is PlannedResource {
  return "props" in value;
}

function noApply(resourceType: string): FakeProvider {
  return {
    reconcile: () => Effect.die(new Error(`resource-plan test attempted to apply ${resourceType}`)),
    delete: () => Effect.void,
  };
}
