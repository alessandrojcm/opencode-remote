import { scratchStack, toEffect, type MakeOptions } from "@alchemy.run/test/Core";
import type * as Plan from "alchemy/Plan";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Provider from "alchemy/Provider";
import type { ResourceClass, ResourceLike } from "alchemy/Resource";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { expect, test } from "vite-plus/test";
import { RELAY_HOSTNAME, RELAY_ORIGIN } from "../../infra/relay-origin.ts";
import { infrastructure, RELAY_SCHEDULE, type InfrastructureConfig } from "../../infra/stack.ts";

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
    Layer.effect(Cloudflare.Providers, Provider.collection([workerResourceClass])),
    Provider.succeed(workerResourceClass, make("Cloudflare.Worker")),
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
  tailnetOwner: "owner@example.test",
  tailscaleAuthKey: Redacted.make("tskey-auth-test"),
  brainOrigin: "https://brain-123.sprites.app",
  brainRelayToken: Redacted.make("test-relay-token"),
  brainPassword: Redacted.make("test-brain-password"),
};

test("plans the tailnet relay Worker and nothing else", async () => {
  const plan = await Effect.runPromise(toEffect(scratch.plan(infrastructure(fixture)), options));
  const resources = Object.values(plan.resources).filter(isPlannedResource);
  const relay = resourceOfType(resources, "Cloudflare.Worker");

  expect(resources.map((resource) => resource.resource.Type)).toEqual(["Cloudflare.Worker"]);
  expect(relay.props).toMatchObject({
    main: "./worker/dist/remote_opencode/index.js",
    bundle: false,
    // The Cloudflare One design's custom domain is detached; the relay has no public route.
    domain: null,
    workersDev: false,
    crons: [RELAY_SCHEDULE],
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: false },
      traces: { enabled: false },
    },
    env: {
      TS_HOSTNAME: RELAY_HOSTNAME,
      TAILNET_OWNER: fixture.tailnetOwner,
      BRAIN_ORIGIN: fixture.brainOrigin,
    },
  });
  expect(RELAY_ORIGIN).toBe(`https://${RELAY_HOSTNAME}.tail74bef5.ts.net`);

  const env = relay.props.env;

  expect(Object.keys(env).sort()).toEqual([
    "BRAIN_ORIGIN",
    "BRAIN_PASSWORD",
    "BRAIN_RELAY_TOKEN",
    "NODE",
    "TAILNET_OWNER",
    "TS_AUTHKEY",
    "TS_HOSTNAME",
  ]);
  expect(Redacted.isRedacted(env.TS_AUTHKEY)).toBe(true);
  expect(Redacted.isRedacted(env.BRAIN_RELAY_TOKEN)).toBe(true);
  expect(Redacted.isRedacted(env.BRAIN_PASSWORD)).toBe(true);
  expect(env.NODE).toMatchObject({ kind: "Cloudflare.DurableObject", className: "RelayNode" });

  const bindingTypes = Object.fromEntries(
    relay.bindings.map((binding) => [binding.sid, binding.data.bindings[0]?.type]),
  );

  expect(bindingTypes).toMatchObject({
    NODE: "durable_object_namespace",
    TS_AUTHKEY: "secret_text",
    BRAIN_PASSWORD: "secret_text",
    BRAIN_RELAY_TOKEN: "secret_text",
  });
  expect(relay.resource.RemovalPolicy).toBe("destroy");
});

test("destroying the stack deletes the relay Worker", async () => {
  const deleted: string[] = [];

  const lifecycle = testOptions("test_infrastructure_lifecycle", (type) => ({
    reconcile: ({ news }) => Effect.succeed({ ...news, url: undefined }),
    delete: ({ id }) => Effect.sync(() => void deleted.push(`${type}:${id}`)),
  }));

  const stack = scratchStack(lifecycle, "infrastructure-lifecycle");
  await Effect.runPromise(toEffect(stack.deploy(infrastructure(fixture)), lifecycle));
  await Effect.runPromise(toEffect(stack.destroy(), lifecycle));

  expect(deleted).toEqual(["Cloudflare.Worker:Gateway"]);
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

function resourceOfType(resources: readonly PlannedResource[], type: string): PlannedResource {
  const resource = resources.find((candidate) => candidate.resource.Type === type);

  if (!resource) throw new Error(`Missing planned resource ${type}`);

  return resource;
}

function isPlannedResource(value: Plan.Apply): value is PlannedResource {
  return "props" in value;
}

function noApply(resourceType: string): FakeProvider {
  return {
    reconcile: () => Effect.die(new Error(`resource-plan test attempted to apply ${resourceType}`)),
    delete: () => Effect.void,
  };
}
