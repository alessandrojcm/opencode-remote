import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeServices } from "@effect/platform-node";
import { Sprites, SpritesSdk, type ExecResult, type SpriteInfo } from "@remote-opencode/sprites";
import { Effect, Layer, type Types } from "effect";
import { afterAll, describe, expect, test } from "vite-plus/test";
import type { FsAgentPackage } from "../src/files/sandbox-fs-agent.ts";
import {
  fsAgentCheck,
  infraSetup,
  prunableCheckpoints,
  SSHD_CONFIG,
  SSHD_START,
  SandboxExists,
  SandboxProvisioner,
  templateCheckpoint,
  templateSetup,
  REX,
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

/** The fs agent the Brain pins, whose version the template build checks. */
const AGENT: FsAgentPackage = { spec: "fs-agent@1.2.3", version: "1.2.3" };

const answer = (name: string, argv: readonly string[]): ExecResult => {
  execs.push({ name, argv });

  // The version the check script asks about, as if that install were present; a `-stale` pin
  // reads back as 1.0.0, as when the install did not take.
  if (argv[2]?.includes("node -p")) {
    const asked = /fs-agent\/'([^']+)'/.exec(argv[2])?.[1] ?? "";

    return {
      stdout: `${asked.endsWith("-stale") ? "1.0.0" : asked}\n`,
      stderr: "",
      exitCode: 0,
    };
  }

  if (argv[2]?.includes("REMOTE_OPENCODE_BASE_SETUP"))
    return { stdout: "", stderr: "", exitCode: 0 };

  return name === "sbx-broken"
    ? { stdout: "", stderr: "apt failed", exitCode: 100 }
    : {
        stdout: `installing…\n${CONFIG_DIRECTORY}\n${hostKey(name)}\n`,
        stderr: "",
        exitCode: 0,
      };
};

let directories = 0;

/** The Layer over an in-memory organisation that the test can read. */
const internal = (
  labels: readonly string[] = ["ro-sandbox"],
  options: {
    readonly fsAgent?: FsAgentPackage;
    readonly keep?: number;
    readonly template?: boolean;
    /** The template's state; an idle template on Sprites is `suspended`. */
    readonly templateStatus?: string;
  } = {},
) => {
  const directory = path.join(root, `ssh-${++directories}`);

  const sdk = SpritesSdk.layerTest({
    sprites: [
      "sbx-one",
      "sbx-two",
      "sbx-rekeyed",
      "sbx-broken",
      ...(options.template === false ? [] : ["sbx-template"]),
    ].map((name) => {
      const info: Types.Mutable<SpriteInfo> = { id: name, name, labels: [...labels] };

      if (name === "sbx-template" && options.templateStatus !== undefined)
        info.status = options.templateStatus;

      return info;
    }),
    exec: answer,
  });

  return {
    directory,
    sdk,
    layer: (shared: Layer.Layer<SpritesSdk>, fsAgent: FsAgentPackage = options.fsAgent ?? AGENT) =>
      SandboxProvisioner.layer({
        directory,
        sandboxLabel: "ro-sandbox",
        template: "sbx-template",
        fsAgent,
        keepCheckpoints: options.keep,
      }).pipe(
        Layer.provide(Sprites.layerWithSdk({ prefix: "sbx-" }).pipe(Layer.provide(shared))),
        Layer.provide(NodeServices.layer),
      ),
  };
};

const run = <A, E>(
  layer: Layer.Layer<SandboxProvisioner>,
  effect: Effect.Effect<A, E, SandboxProvisioner>,
) => Effect.runPromise(effect.pipe(Effect.provide(layer)));

const contract: readonly [string, () => Layer.Layer<SandboxProvisioner>][] = [
  [
    "layer",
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

        yield* provisioner.create("sbx-new");
        yield* provisioner.connect("sbx-new");
        yield* provisioner.connect("sbx-new");

        return yield* provisioner.create("sbx-new").pipe(Effect.flip);
      }),
    );

    expect(result).toBeInstanceOf(SandboxExists);
    expect(result.message).toBe("Sandbox sbx-new already exists; refusing to adopt it");
  });

  test("destroys a Sandbox, so its name can be created again, and ignores one that is gone", async () => {
    await run(
      layer(),
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;

        yield* provisioner.create("sbx-new");
        yield* provisioner.destroy("sbx-new");
        yield* provisioner.destroy("sbx-new");
        yield* provisioner.destroy("sbx-never");
        yield* provisioner.create("sbx-new");
      }),
    );
  });
});

describe("SandboxProvisioner.layer", () => {
  /** Runs `body` with the Layer and the SDK it shares, so the test reads the organisation. */
  const withInternal = async <A, E>(
    body: Effect.Effect<A, E, SandboxProvisioner | SpritesSdk>,
    labels: readonly string[] = ["ro-sandbox"],
    options: Parameters<typeof internal>[1] = {},
  ) => {
    const fixture = internal(labels, options);

    // One Layer value, so the provisioner and the test share one in-memory organisation.
    return {
      directory: fixture.directory,
      result: await Effect.runPromise(
        body.pipe(Effect.provide(Layer.merge(fixture.layer(fixture.sdk), fixture.sdk))),
      ),
    };
  };

  test("forks the labelled template, without choosing labels or grants, and registers sshd as TCP", async () => {
    execs.length = 0;

    const { directory, result } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;
        const sdk = yield* SpritesSdk;

        yield* provisioner.create("sbx-new");
        yield* provisioner.connect("sbx-new");
        yield* provisioner.connect("sbx-new");

        return {
          info: yield* sdk.get("sbx-new"),
          grants: yield* sdk.listGrants({ scope: "org" }),
          service: yield* sdk.getService("sbx-new", "sshd"),
        };
      }),
    );

    // Only the label the template gives: the Brain asked for none.
    expect(result.info.labels).toEqual(["ro-sandbox"]);
    expect(result.info.status).toBe("running");
    expect(result.grants).toEqual([]);
    expect(result.service.endpoint).toEqual({ port: 2222, protocol: "tcp" });

    const setup = execs.find((call) => call.name === "sbx-new")?.argv[2] ?? "";

    expect(setup).toBe(infraSetup());
    expect(setup).toContain("ListenAddress 0.0.0.0");
    expect(setup).not.toContain("sprite-env services create");
    expect(readFileSync(path.join(directory, "known_hosts", "sbx-new"), "utf8")).toBe(
      `sbx-new ${HOST_KEY}\n`,
    );
    expect(existsSync(path.join(directory, "proxy"))).toBe(false);
  });

  test("builds and checkpoints the template once, then forks every Sandbox from it", async () => {
    execs.length = 0;

    const { result } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;
        const sdk = yield* SpritesSdk;

        yield* Effect.all([provisioner.create("sbx-a"), provisioner.create("sbx-b")], {
          concurrency: 2,
        });

        return { checkpoints: yield* sdk.listCheckpoints("sbx-template") };
      }),
    );

    const onTemplate = execs.filter((call) => call.name === "sbx-template");

    expect(result.checkpoints.map((each) => each.id)).toEqual([templateCheckpoint(AGENT)]);
    expect(onTemplate.map((call) => call.argv[2])).toEqual([
      templateSetup(AGENT),
      fsAgentCheck(AGENT),
    ]);
    expect(execs.filter((call) => call.name !== "sbx-template")).toEqual([]);
  });

  test("forks a suspended template's current checkpoint without listing, waking or building it", async () => {
    execs.length = 0;

    const { result } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;
        const sdk = yield* SpritesSdk;

        // Built earlier; the template has since idled and been suspended.
        yield* sdk.checkpoint("sbx-template", templateCheckpoint(AGENT));
        yield* provisioner.create("sbx-new");

        return {
          info: yield* sdk.get("sbx-new"),
          template: yield* sdk.get("sbx-template"),
        };
      }),
      ["ro-sandbox"],
      { templateStatus: "suspended" },
    );

    expect(result.info.labels).toEqual(["ro-sandbox"]);
    expect(result.template.status).toBe("suspended");
    expect(execs.filter((call) => call.name === "sbx-template")).toEqual([]);
  });

  test("builds a suspended template whose current checkpoint is missing, then forks it", async () => {
    execs.length = 0;

    const fixture = internal(["ro-sandbox"], { templateStatus: "suspended" });
    /** Every fork the provisioner asked for: a failed one still spends creation allowance. */
    const forks: string[] = [];

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sdk = yield* SpritesSdk;

        // The same organisation the test reads, with its forks recorded.
        const counting = SpritesSdk.of({
          ...sdk,
          fork: (name, checkpoint, newName) => {
            forks.push(newName);

            return sdk.fork(name, checkpoint, newName);
          },
        });

        yield* Effect.provide(
          Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-new")),
          fixture.layer(Layer.succeed(SpritesSdk, counting)),
        );

        return {
          info: yield* sdk.get("sbx-new"),
          checkpoints: yield* sdk.listCheckpoints("sbx-template"),
        };
      }).pipe(Effect.provide(fixture.sdk)),
    );

    // One fork that finds no checkpoint, the build, then the fork that succeeds.
    expect(forks).toEqual(["sbx-new", "sbx-new"]);
    expect(result.info.labels).toEqual(["ro-sandbox"]);
    expect(result.checkpoints.map((each) => each.id)).toEqual([templateCheckpoint(AGENT)]);
    expect(execs.flatMap((call) => (call.name === "sbx-template" ? [call.argv[2]] : []))).toEqual([
      templateSetup(AGENT),
      fsAgentCheck(AGENT),
    ]);
  });

  test("prepares a suspended template that has its checkpoint by starting it, building nothing", async () => {
    execs.length = 0;

    const { result } = await withInternal(
      Effect.gen(function* () {
        const sdk = yield* SpritesSdk;

        yield* sdk.checkpoint("sbx-template", templateCheckpoint(AGENT));

        return {
          prepared: yield* (yield* SandboxProvisioner).prepareTemplate,
          template: yield* sdk.get("sbx-template"),
        };
      }),
      ["ro-sandbox"],
      { templateStatus: "suspended" },
    );

    expect(result.prepared).toEqual({ checkpoint: templateCheckpoint(AGENT), built: false });
    // Started, so its checkpoints could be listed.
    expect(result.template.status).toBe("running");
    expect(execs.filter((call) => call.name === "sbx-template")).toEqual([]);
  });

  test("prepares a suspended template without its checkpoint by building it once", async () => {
    execs.length = 0;

    const { result } = await withInternal(
      Effect.gen(function* () {
        const provisioner = yield* SandboxProvisioner;

        return {
          first: yield* provisioner.prepareTemplate,
          second: yield* provisioner.prepareTemplate,
          checkpoints: yield* (yield* SpritesSdk).listCheckpoints("sbx-template"),
        };
      }),
      ["ro-sandbox"],
      { templateStatus: "suspended" },
    );

    expect(result.first).toEqual({ checkpoint: templateCheckpoint(AGENT), built: true });
    expect(result.second).toEqual({ checkpoint: templateCheckpoint(AGENT), built: false });
    expect(result.checkpoints.map((each) => each.id)).toEqual([templateCheckpoint(AGENT)]);
    expect(execs.flatMap((call) => (call.name === "sbx-template" ? [call.argv[2]] : []))).toEqual([
      templateSetup(AGENT),
      fsAgentCheck(AGENT),
    ]);
  });

  test("rebuilds the template when the fs agent pin changes and prunes old checkpoints", async () => {
    const fixture = internal(["ro-sandbox"], { keep: 2 });
    const next: FsAgentPackage = { spec: "fs-agent@1.2.4", version: "1.2.4" };
    const shared = fixture.sdk;

    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const sdk = yield* SpritesSdk;

        // A checkpoint someone else made is never pruned.
        yield* sdk.checkpoint("sbx-template", "v1");
        yield* Effect.provide(
          Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-a")),
          fixture.layer(Layer.succeed(SpritesSdk, sdk)),
        );
        yield* Effect.provide(
          Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-b")),
          fixture.layer(Layer.succeed(SpritesSdk, sdk), next),
        );
        const afterSecond = yield* sdk.listCheckpoints("sbx-template");

        yield* Effect.provide(
          Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-c")),
          fixture.layer(Layer.succeed(SpritesSdk, sdk), { ...next, version: "1.2.5" }),
        );

        return {
          afterSecond: afterSecond.map((each) => each.id),
          afterThird: (yield* sdk.listCheckpoints("sbx-template")).map((each) => each.id),
        };
      }).pipe(Effect.provide(shared)),
    );

    const [first, second, third] = ["1.2.3", "1.2.4", "1.2.5"].map((version) =>
      templateCheckpoint(version === "1.2.3" ? AGENT : { ...next, version }),
    );

    expect(result.afterSecond).toEqual(["v1", first, second]);
    // Two of this Brain's kept, the current one included; the foreign one untouched.
    expect(result.afterThird).toEqual(["v1", second, third]);
  });

  test("refuses a template build whose fs agent is not the Brain's pin, checkpointing nothing", async () => {
    const stale: FsAgentPackage = { spec: "fs-agent@1.2.3-stale", version: "1.2.3-stale" };

    const { result } = await withInternal(
      Effect.gen(function* () {
        const error = yield* (yield* SandboxProvisioner).create("sbx-new").pipe(Effect.flip);

        return { error, checkpoints: yield* (yield* SpritesSdk).listCheckpoints("sbx-template") };
      }),
      ["ro-sandbox"],
      { fsAgent: stale },
    );

    expect(result.error.message).toBe("The fs agent is 1.0.0, not the Brain's pin 1.2.3-stale");
    expect(result.checkpoints).toEqual([]);
  });

  test("refuses to create without the labelled template", async () => {
    const missing = await withInternal(
      Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-new")).pipe(Effect.flip),
      ["ro-sandbox"],
      { template: false },
    );

    const unlabelled = await withInternal(
      Effect.flatMap(SandboxProvisioner, (p) => p.create("sbx-new")).pipe(Effect.flip),
      ["other"],
    );

    expect(missing.result.message).toContain("The Sandbox template sbx-template is missing");
    expect(unlabelled.result.message).toContain("lacks the ro-sandbox label");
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

  test("authorizes only the Brain's public key", async () => {
    execs.length = 0;

    const { directory } = await withInternal(
      Effect.flatMap(SandboxProvisioner, (provisioner) => provisioner.connect("sbx-one")),
    );

    const [call] = execs;
    const publicKey = readFileSync(path.join(directory, "id_ed25519.pub"), "utf8").trim();

    expect(call?.name).toBe("sbx-one");
    expect(call?.argv.slice(0, 2)).toEqual(["bash", "-c"]);
    expect(call?.argv.slice(3)).toEqual(["infra-setup", publicKey]);
    expect(call?.argv.join(" ")).not.toContain("PRIVATE KEY");
    expect(statSync(path.join(directory, "id_ed25519")).mode & 0o077).toBe(0);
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
    expect(() => execFileSync("bash", ["-n"], { input: templateSetup(AGENT) })).not.toThrow();
    expect(() => execFileSync("bash", ["-n"], { input: fsAgentCheck(AGENT) })).not.toThrow();
    expect(() => execFileSync("bash", ["-n"], { input: infraSetup() })).not.toThrow();
    expect(() => execFileSync("bash", ["-n"], { input: SSHD_START })).not.toThrow();
  });

  test("the template carries tools only: no key, sshd config or service", () => {
    const script = templateSetup(AGENT);

    expect(script).toContain("openssh-server");
    // GitButler persists its forge token via a D-Bus secret service, so the template carries
    // both binaries it needs (verified live under dbus-run-session with an unlocked keyring).
    expect(script).toContain("command -v dbus-daemon");
    expect(script).toContain("command -v gnome-keyring-daemon");
    expect(script).toContain('need="$need dbus gnome-keyring"');
    expect(infraSetup()).toContain('need="$need dbus gnome-keyring"');
    expect(script).toContain("'fs-agent@1.2.3'");
    expect(script).not.toMatch(/ssh-keygen|authorized_keys|sshd_config|services create/);
  });

  test("installs pinned Rex into the template, checked, and never starts it or signs it in", () => {
    const script = templateSetup(AGENT);

    expect(script).toContain(`rex_version=${REX.version}`);
    expect(script).toContain(`${REX.sha256}  $rex_deb`);
    expect(script).toContain("sha256sum --check");
    expect(script.indexOf("sha256sum --check")).toBeLessThan(
      script.indexOf('apt-get install -y -qq --no-install-recommends "$rex_deb"'),
    );
    expect(script).not.toMatch(/rex server|systemctl|tailscale|enable-linger/);
    expect(infraSetup()).not.toContain("rex");
  });

  test("names a new template checkpoint when the fs agent changes", () => {
    expect(templateCheckpoint(AGENT)).toMatch(/^ro-[0-9a-f]{16}$/);
    expect(templateCheckpoint({ ...AGENT, version: "1.2.4" })).not.toBe(templateCheckpoint(AGENT));
    expect(templateCheckpoint({ ...AGENT, spec: "/tmp/agent.tgz" })).not.toBe(
      templateCheckpoint(AGENT),
    );
  });

  test("prunes this Brain's oldest template checkpoints, never the current or foreign ones", () => {
    const at = (id: string, second: number) => ({
      id,
      createTime: new Date(second * 1000).toISOString(),
      comment: null,
    });

    const listed = [at("ro-c", 3), at("v1", 0), at("ro-a", 1), at("ro-now", 4), at("ro-b", 2)];

    expect(prunableCheckpoints(listed, "ro-now", 3)).toEqual(["ro-a"]);
    expect(prunableCheckpoints(listed, "ro-now", 1)).toEqual(["ro-a", "ro-b", "ro-c"]);
    expect(prunableCheckpoints(listed, "ro-new", 3)).toEqual(["ro-a", "ro-b"]);
  });

  test("runs the same sshd configuration as the deployment setup", () => {
    const deployment = readFileSync(
      path.resolve(import.meta.dirname, "../../tooling/deploy/setup-sshd.sh"),
      "utf8",
    );

    const heredoc = /cat > "\$config" <<EOF\n([\s\S]*?)\nEOF/.exec(deployment)?.[1];

    expect(heredoc).toBe(SSHD_CONFIG);
  });
});
