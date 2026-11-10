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
  SSHD_CONFIG,
  SandboxProvisioner,
  sandboxSshConfig,
} from "../src/lifecycle/provisioner.ts";

const root = realpathSync(mkdtempSync(path.join(tmpdir(), "provisioner-")));

afterAll(() => rmSync(root, { recursive: true, force: true }));

const HOST_KEY = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIHostKeyForTests root@sbx";

/** Every Sprites exec the production layer made, by Sprite. */
const execs: { readonly name: string; readonly argv: readonly string[] }[] = [];

const answer = (name: string, argv: readonly string[]): ExecResult => {
  execs.push({ name, argv });

  return name === "sbx-broken"
    ? { stdout: "", stderr: "apt failed", exitCode: 100 }
    : { stdout: `installing…\n${HOST_KEY}\n`, stderr: "", exitCode: 0 };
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

const run = <A, E>(
  layer: Layer.Layer<SandboxProvisioner>,
  effect: Effect.Effect<A, E, SandboxProvisioner>,
) => Effect.runPromise(effect.pipe(Effect.provide(layer)));

const contract: readonly [string, () => Layer.Layer<SandboxProvisioner>][] = [
  ["layer", () => production().layer],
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

describe("infrastructure setup script", () => {
  test("is valid bash", () => {
    expect(() => execFileSync("bash", ["-n"], { input: INFRA_SETUP })).not.toThrow();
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
