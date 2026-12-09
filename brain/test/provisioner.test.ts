import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Sprites, SpritesSdk, type ExecResult } from "@remote-opencode/sprites";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import {
  INFRA_SETUP,
  infraSetup,
  SSHD_CONFIG,
  SSHD_START,
  SandboxProvisioner,
  sandboxSshConfig,
} from "../src/lifecycle/provisioner.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "provisioner-")));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyForTests root@sbx";

/** Every Sprites exec the production layer made, by Sprite. */
const execs: { readonly name: string; readonly argv: readonly string[] }[] = [];

const CONFIG_DIRECTORY = "/home/sprite/.config/remote-opencode/sshd";

/** Host keys a Sandbox reports; `sbx-rekeyed` reports a new one each setup, as after a reset. */
let rekeys = 0;

const hostKey = (name: string) =>
  name === "sbx-rekeyed"
    ? `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIRekeyed${++rekeys} root@sbx`
    : HOST_KEY;

const answer = (name: string, argv: readonly string[]): ExecResult => {
  execs.push({ name, argv });

  return name === "sbx-broken"
    ? { stdout: "", stderr: "apt failed", exitCode: 100 }
    : {
        stdout: `installing…\n${CONFIG_DIRECTORY}\n${hostKey(name)}\n`,
        stderr: "",
        exitCode: 0,
      };
};

let directories = 0;

const production = () => {
  const directory = path.join(root, `ssh-${++directories}`);

  return {
    directory,
    layer: SandboxProvisioner.layer({
      directory,
      organization: "org",
      tokenFile: "/run/brain/sandbox-token",
      sprite: "/usr/local/bin/sprite",
    }).pipe(
      Layer.provide(
        Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
          Layer.provide(
            SpritesSdk.layerTest({
              sprites: ["sbx-one", "sbx-two", "sbx-broken"].map((name) => ({
                id: name,
                name,
                labels: [],
              })),
              exec: answer,
            }),
          ),
        ),
      ),
      Layer.provide(NodeServices.layer),
    ),
  };
};

/**
 * Stands in for the labelled template (ticket 66): a Sprite the Brain creates inherits the
 * Sandbox label, as a fork of the template does, since the Brain cannot choose labels.
 */
const inheritsSandboxLabel = (base: Layer.Layer<SpritesSdk>) =>
  Layer.effect(
    SpritesSdk,
    Effect.map(SpritesSdk, (sdk) =>
      SpritesSdk.of({
        ...sdk,
        create: (name, labels) => sdk.create(name, [...labels, "ro-sandbox"]),
      }),
    ),
  ).pipe(Layer.provide(base));

/** The Sprites 2 Layer over an in-memory organisation that the test can read. */
const internal = (labels: readonly string[] = ["ro-sandbox"]) => {
  const directory = path.join(root, `ssh-${++directories}`);

  const sdk = SpritesSdk.layerTest({
    sprites: ["sbx-one", "sbx-two", "sbx-rekeyed", "sbx-broken"].map((name) => ({
      id: name,
      name,
      labels: [...labels],
    })),
    exec: answer,
  });

  return {
    directory,
    sdk,
    layer: (shared: Layer.Layer<SpritesSdk>) =>
      SandboxProvisioner.layerInternal({ directory, sandboxLabel: "ro-sandbox" }).pipe(
        Layer.provide(
          Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(
            Layer.provide(inheritsSandboxLabel(shared)),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
  };
};

const run = <A, E>(
  layer: Layer.Layer<SandboxProvisioner>,
  effect: Effect.Effect<A, E, SandboxProvisioner>,
) => Effect.runPromise(effect.pipe(Effect.provide(layer)));

const contract: readonly [string, () => Layer.Layer<SandboxProvisioner>][] = [
  ["layer", () => production().layer],
  [
    "layerInternal",
    () => {
      const fixture = internal();

      return fixture.layer(fixture.sdk);
    },
  ],
  ["layerLocal", () => SandboxProvisioner.layerLocal],
];

describe.each(contract)("SandboxProvisioner.%s", (_, layer) => {
  test("creates and connects a Sandbox once, refusing to adopt an existing one", async () => {
    const result = await run(
      layer(),
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;

        yield* provisioner.create("sbx-new", ["remote-opencode"]);
        yield* provisioner.connect("sbx-new");
        yield* provisioner.connect("sbx-new");

        return yield* provisioner.create("sbx-new", []).pipe(Effect.flip);
      }),
    );

    expect(result.reason).toBe("Sandbox sbx-new already exists; refusing to adopt it");
  });
});

describe("SandboxProvisioner.layer", () => {
  test("authorizes only the Brain's public key and pins the Sandbox's host key", async () => {
    const { directory, layer } = production();

    execs.length = 0;
    await run(
      layer,
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.connect("sbx-one")),
    );

    const [call] = execs;
    const publicKey = readFileSync(path.join(directory, "id_ed25519.pub"), "utf8").trim();

    expect(call?.name).toBe("sbx-one");
    expect(call?.argv.slice(0, 2)).toEqual(["bash", "-c"]);
    expect(call?.argv.slice(3)).toEqual(["infra-setup", publicKey]);
    expect(call?.argv.join(" ")).not.toContain("PRIVATE KEY");
    expect(statSync(path.join(directory, "id_ed25519")).mode & 0o077).toBe(0);

    expect(readFileSync(path.join(directory, "known_hosts", "sbx-one"), "utf8")).toBe(
      `sbx-one ${HOST_KEY}\n`,
    );

    const host = readFileSync(path.join(directory, "hosts", "sbx-one.conf"), "utf8");

    expect(host).toContain("StrictHostKeyChecking yes");
    expect(host).toContain(`ProxyCommand ${path.join(directory, "proxy")} %n`);
    expect(readFileSync(sandboxSshConfig(directory), "utf8")).toBe(
      `Include ${path.join(directory, "hosts")}/*.conf\n`,
    );

    const proxy = readFileSync(path.join(directory, "proxy"), "utf8");

    expect(proxy).toContain("'/usr/local/bin/sprite' proxy -o 'org' -s \"$1\" -W :2222");
    expect(proxy).toContain("cat '/run/brain/sandbox-token'");
    expect(statSync(path.join(directory, "proxy")).mode & 0o777).toBe(0o700);
  });

  test("ssh config resolves to the Sandbox through the proxy", async () => {
    const { directory, layer } = production();

    await run(
      layer,
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.connect("sbx-two")),
    );

    const resolved = execFileSync("ssh", ["-G", "-F", sandboxSshConfig(directory), "sbx-two"], {
      encoding: "utf8",
    });

    expect(resolved).toContain("port 2222");
    expect(resolved).toContain("user sprite");
    expect(resolved).toContain(`proxycommand ${path.join(directory, "proxy")} %n`);
    expect(resolved).toContain("hostkeyalias sbx-two");
  });

  test("a failed infrastructure setup is a credential-safe failure with nothing written", async () => {
    const { directory, layer } = production();

    const error = await run(
      layer,
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.connect("sbx-broken")).pipe(
        Effect.flip,
      ),
    );

    expect(error.reason).toBe("Sandbox ssh setup failed (exit 100)");
    expect(existsSync(path.join(directory, "hosts", "sbx-broken.conf"))).toBe(false);
  });

  test("refuses names outside the Sandbox prefix", async () => {
    const error = await run(
      production().layer,
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.create("brain-x", [])).pipe(
        Effect.flip,
      ),
    );

    expect(error.reason).toBe("The Sprite could not be created");
  });
});

describe("SandboxProvisioner.layerInternal", () => {
  /** Runs `body` with the Layer and the SDK it shares, so the test reads the organisation. */
  const withInternal = async <A, E>(
    body: Effect.Effect<A, E, SandboxProvisioner | SpritesSdk>,
    labels: readonly string[] = ["ro-sandbox"],
  ) => {
    const fixture = internal(labels);

    // One Layer value, so the provisioner and the test share one in-memory organisation.
    return {
      directory: fixture.directory,
      result: await Effect.runPromise(
        body.pipe(Effect.provide(Layer.merge(fixture.layer(fixture.sdk), fixture.sdk))),
      ),
    };
  };

  test("creates without choosing labels or grants and registers sshd as TCP", async () => {
    execs.length = 0;

    const { directory, result } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;
        const sdk = yield* SpritesSdk;

        yield* provisioner.create("sbx-new", ["remote-opencode"]);
        yield* provisioner.connect("sbx-new");
        yield* provisioner.connect("sbx-new");

        return {
          info: yield* sdk.get("sbx-new"),
          grants: yield* sdk.listGrants({ scope: "org" }),
          service: yield* sdk.getService("sbx-new", "sshd"),
        };
      }),
    );

    // Only the label the (simulated) template gives: the Brain asked for none.
    expect(result.info.labels).toEqual(["ro-sandbox"]);
    expect(result.grants).toEqual([]);
    expect(result.service.endpoint).toEqual({ port: 2222, protocol: "tcp" });

    const setup = execs.find((call) => call.name === "sbx-new")?.argv[2] ?? "";

    expect(setup).toBe(infraSetup("internal"));
    expect(setup).toContain("listen_address=0.0.0.0");
    expect(setup).not.toContain("sprite-env services create");
    expect(readFileSync(path.join(directory, "known_hosts", "sbx-new"), "utf8")).toBe(
      `sbx-new ${HOST_KEY}\n`,
    );
    expect(existsSync(path.join(directory, "proxy"))).toBe(false);
    expect(existsSync(sandboxSshConfig(directory))).toBe(false);
  });

  test("refuses a Sandbox without the Sandbox label, before any setup", async () => {
    execs.length = 0;

    const { result } = await withInternal(
      Effect.gen(function* () {
        const error = yield* (yield* SandboxProvisioner).connect("sbx-one").pipe(Effect.flip);

        return { error, info: yield* (yield* SpritesSdk).get("sbx-one") };
      }),
      ["other"],
    );

    expect(result.error.reason).toContain("lacks the ro-sandbox label");
    expect(result.info.labels).toEqual(["other"]);
    expect(execs).toEqual([]);
  });

  test("keeps one pin per Sandbox name, replaced when the same name reports a new key", async () => {
    const { directory } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;

        yield* provisioner.connect("sbx-one");
        yield* provisioner.connect("sbx-rekeyed");
        yield* provisioner.connect("sbx-rekeyed");
      }),
    );

    expect(readFileSync(path.join(directory, "known_hosts", "sbx-one"), "utf8")).toBe(
      `sbx-one ${HOST_KEY}\n`,
    );
    expect(readFileSync(path.join(directory, "known_hosts", "sbx-rekeyed"), "utf8")).toBe(
      `sbx-rekeyed ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIRekeyed${rekeys} root@sbx\n`,
    );
    expect(statSync(path.join(directory, "known_hosts", "sbx-one")).mode & 0o077).toBe(0);
  });

  test("a failed setup pins nothing", async () => {
    const fixture = internal();

    const error = await Effect.runPromise(
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.connect("sbx-broken")).pipe(
        Effect.flip,
        Effect.provide(fixture.layer(fixture.sdk)),
      ),
    );

    expect(error.reason).toBe("Sandbox ssh setup failed (exit 100)");
    expect(existsSync(path.join(fixture.directory, "known_hosts", "sbx-broken"))).toBe(false);
  });
});

describe("infrastructure setup script", () => {
  test("is valid bash", () => {
    expect(() => execFileSync("bash", ["-n"], { input: INFRA_SETUP })).not.toThrow();
    expect(() => execFileSync("bash", ["-n"], { input: infraSetup("internal") })).not.toThrow();
    expect(() => execFileSync("bash", ["-n"], { input: SSHD_START })).not.toThrow();
  });

  test("runs the same sshd configuration as the dogfood setup", () => {
    const dogfood = readFileSync(
      path.resolve(import.meta.dirname, "../../tooling/dogfood/setup-sshd.sh"),
      "utf8",
    );

    const heredoc = /cat > "\$config" <<EOF\n([\s\S]*?)\nEOF/.exec(dogfood)?.[1];

    expect(heredoc).toBe(SSHD_CONFIG);
  });
});
