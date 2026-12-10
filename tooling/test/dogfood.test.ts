import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import {
  configDirectory,
  activateRuntime,
  activeRuntime,
  ownedState,
  releasesDirectory,
  rollbackRuntime,
  spriteToken,
  deployRuntime,
  ensureSprite,
  loadState,
  home,
  provision,
  prepareOperator,
  quote,
  recoveryInstallDirectory,
  remote,
  runtimeDirectory,
  run,
  settings,
  sshConfiguration,
  stageRuntime,
  verify,
  type Command,
} from "../dogfood/bootstrap.ts";

const roots: string[] = [];
const selected = settings({});
const owner = "12345678-1234-1234-1234-123456789012";
const state = { ...selected, owner };

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "dogfood-test-"));
  roots.push(root);

  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("validates names, credential-free repository URLs and refs before provisioning", () => {
  expect(selected.brain).toBe("brain-dogfood");

  for (const input of [
    { DOGFOOD_BRAIN: "sbx-wrong" },
    { DOGFOOD_SANDBOX: "sbx-okay;echo nope" },
    { DOGFOOD_ORG: "org\nother" },
    { DOGFOOD_REPOSITORY: "https://token@github.com/o/r.git" },
    { DOGFOOD_REPOSITORY: "https://github.com/o/r?token=value" },
    { DOGFOOD_REF: "--all" },
  ])
    expect(() => settings(input)).toThrow();
});

test("private local ownership state survives reruns and rejects changed targets", () => {
  const file = path.join(fixture(), "state.json");
  const original = loadState(file, selected);
  expect(loadState(file, selected).owner).toBe(original.owner);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(() => loadState(file, { ...selected, brain: "brain-other" })).toThrow("disagrees");
  writeFileSync(file, JSON.stringify({ ...original, owner: "malformed" }));
  expect(() => loadState(file, selected)).toThrow("ownership");
});

test("runtime-only deploy requires existing local ownership state", () => {
  const file = path.join(fixture(), "state.json");
  expect(() => loadState(file, selected, false)).toThrow("Existing dogfood ownership state");
  expect(existsSync(file)).toBe(false);
});

test("existing unowned Sprites are not adopted and failed inventory never creates", () => {
  const calls: string[][] = [];

  const command: Command = (_program, args) => {
    calls.push([...args]);

    return args[0] === "list" ? selected.brain : "somebody-else";
  };

  expect(() => ensureSprite(command, selected, selected.brain, owner)).toThrow("unowned");
  expect(calls.some((args) => args[0] === "create")).toBe(false);

  const failed: Command = () => {
    throw new Error("inventory unavailable");
  };

  expect(() => ensureSprite(failed, selected, selected.brain, owner)).toThrow("inventory");
});

test("exact names, not prefix neighbors, determine create versus owned reuse", () => {
  const calls: string[][] = [];

  const command: Command = (_program, args) => {
    calls.push([...args]);

    return args[0] === "list" ? `${selected.brain}-other` : "";
  };

  ensureSprite(command, selected, selected.brain, owner);
  expect(calls.some((args) => args[0] === "create" && args.at(-1) === selected.brain)).toBe(true);
  expect(calls.some((args) => args.includes("destroy"))).toBe(false);
  const existing: Command = (_program, args) => (args[0] === "list" ? selected.brain : owner);
  ensureSprite(existing, selected, selected.brain, owner);
});

test("stdin, not argv, carries credentials; command errors never echo child output", () => {
  const calls: Array<{ args: readonly string[]; input?: string }> = [];

  const command: Command = (_program, args, input) => {
    calls.push({ args, input });

    return "okay";
  };

  remote(command, selected, selected.brain, "cat > private-file", "private-token");
  expect(JSON.stringify(calls[0]?.args)).not.toContain("private-token");
  expect(calls[0]?.input).toBe("private-token");
  expect(calls[0]?.args).not.toContain("--no-stdin");
  expect(() =>
    run(process.execPath, ["-e", "console.error('private-token'); process.exit(1)"]),
  ).toThrow(/^.*failed \(exit 1\); private diagnostic:/);
});

function runtimeFixture() {
  const root = fixture();
  writeFileSync(
    path.join(root, "package.json"),
    JSON.stringify({ engines: { node: "26.12.0" }, packageManager: "pnpm@12.14.0" }),
  );
  writeFileSync(path.join(root, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
  writeFileSync(path.join(root, "pnpm-workspace.yaml"), "packages: []\n");

  for (const workspace of [
    "brain",
    "contracts",
    "sandbox",
    "sprites",
    "sprites-api",
    "fs-agent",
    "worker",
  ]) {
    const directory = path.join(root, workspace);
    mkdirSync(path.join(directory, "src"), { recursive: true });
    writeFileSync(path.join(directory, "src", "private.ts"), "must not ship");
    writeFileSync(
      path.join(directory, "package.json"),
      JSON.stringify({ dependencies: { "@opencode/server": "2.1.2" } }),
    );

    if (
      ["brain", "contracts", "sandbox", "sprites", "sprites-api", "fs-agent"].includes(workspace)
    ) {
      mkdirSync(path.join(directory, "dist"));
      writeFileSync(path.join(directory, "dist", "index.mjs"), "emitted");
    }
  }

  mkdirSync(path.join(root, "brain", "bin"));
  writeFileSync(path.join(root, "brain", "bin", "brain-service"), "service");
  writeFileSync(path.join(root, ".env"), "must not ship");

  return root;
}

test("Brain runtime staging contains emitted code and manifests, never source or local secrets", () => {
  const root = runtimeFixture();
  const staged = path.join(fixture(), "runtime");
  const identity = stageRuntime(root, staged);
  expect(stageRuntime(root, path.join(fixture(), "same"))).toBe(identity);
  expect(readFileSync(path.join(staged, "brain", "dist", "index.mjs"), "utf8")).toBe("emitted");
  expect(readFileSync(path.join(staged, "fs-agent", "dist", "index.mjs"), "utf8")).toBe("emitted");
  expect(existsSync(path.join(staged, "fs-agent", "package.json"))).toBe(true);
  expect(existsSync(path.join(staged, "fs-agent", "src"))).toBe(false);
  expect(existsSync(path.join(staged, "brain", "src"))).toBe(false);
  expect(existsSync(path.join(staged, ".env"))).toBe(false);
  expect(existsSync(path.join(staged, "node_modules"))).toBe(false);
  expect(existsSync(path.join(staged, "worker", "src"))).toBe(false);
});

test("operator SSH sends only a public key and launches the TUI against the embedded server", () => {
  const root = fixture();
  const uploaded: string[] = [];

  const command: Command = (program, args) => {
    if (program === "ssh-keygen") {
      const key = args.at(-1)!;
      writeFileSync(key, "private-key", { mode: 0o600 });
      writeFileSync(`${key}.pub`, "ssh-ed25519 AAAATESTKEY test");
    }

    if (program === "which") return "/usr/local/bin/sprite";

    if (args[0] === "file") uploaded.push(args.at(-2)!);

    return args.at(-1)?.includes(".pub") ? "ssh-ed25519 AAAATESTKEY test" : "";
  };

  prepareOperator(command, selected, root);
  expect(uploaded).toContain(path.join(root, ".dogfood", "operator-key.pub"));
  expect(uploaded).not.toContain(path.join(root, ".dogfood", "operator-key"));
  const launcher = readFileSync(path.join(root, ".dogfood", "dogfood"), "utf8");
  expect(launcher).toContain("--server http://127.0.0.1:4096");
  expect(launcher).not.toContain("--standalone");
  const ssh = readFileSync(path.join(root, ".dogfood", "ssh-config"), "utf8");
  expect(ssh).toContain("StrictHostKeyChecking yes");
  expect(ssh).toContain("HostKeyAlias brain-dogfood");
});

test("bootstrap preserves existing Working copies, pins SSH host keys and never forwards tokens to Sandbox", () => {
  const calls: Array<{ program: string; args: readonly string[]; input?: string }> = [];

  const command: Command = (program, args, input) => {
    calls.push({ program, args, input });

    if (program === "tar") {
      execFileSync(program, args);

      return "";
    }

    if (args[0] === "rev-parse") return "a".repeat(40);

    if (args.at(-1)?.includes(".pub")) return "ssh-ed25519 AAAATESTKEY test";

    return "";
  };

  const result = provision(command, selected, state, runtimeFixture(), "private-token");
  expect(result.digest).toMatch(/^[a-f0-9]{64}$/);
  expect(JSON.stringify(calls.map((call) => call.args))).not.toContain("private-token");
  const secrets = calls.filter((call) => call.input === "private-token");
  expect(secrets).toHaveLength(1);
  expect(secrets[0]?.args).toContain(selected.brain);
  const lines = calls.map((call) => call.args.at(-1) ?? "").join("\n");
  expect(lines).toContain(`if [ ! -e '${selected.directory}' ]; then`);
  expect(lines).not.toContain("git reset");
  expect(lines).not.toContain("destroy");
  expect(lines).toContain("--frozen-lockfile");
  expect(lines).toContain("mv -Tf");
  expect(lines).toContain(`${configDirectory}/known_hosts`);
  // The Control plane's fixed recovery command reaches the active release through this link.
  expect(lines).toContain(`ln -sfn ${runtimeDirectory} ${recoveryInstallDirectory}.next`);
  expect(lines).toContain(`mv -Tf ${recoveryInstallDirectory}.next ${recoveryInstallDirectory}`);
  expect(recoveryInstallDirectory).toBe("/home/sprite/remote-opencode");
});

test("runtime-only deploy targets the owned Brain without touching Sandbox setup or credentials", () => {
  const calls: Array<{ program: string; args: readonly string[]; input?: string }> = [];

  const command: Command = (program, args, input) => {
    calls.push({ program, args, input });

    if (program === "tar") execFileSync(program, args);

    if (args.at(-1) === `cat ${quote(`${configDirectory}/owner`)}`) return owner;

    return "";
  };

  expect(deployRuntime(command, selected, state, runtimeFixture())).toMatch(/^[a-f0-9]{64}$/);
  expect(
    calls
      .filter((call) => call.program === "sprite")
      .every((call) => call.args.includes(selected.brain)),
  ).toBe(true);
  expect(calls.every((call) => call.input === undefined)).toBe(true);
  const lines = calls.map((call) => call.args.join(" ")).join("\n");
  expect(lines).not.toMatch(
    /sandbox-token|brain-password|setup-host|setup-sshd|source\.bundle|routes\.json/,
  );
  expect(lines).toContain("--prod --frozen-lockfile");
  expect(lines.indexOf("await import")).toBeLessThan(lines.indexOf("touch "));
  expect(lines.indexOf("await import")).toBeLessThan(lines.indexOf("ln -sfn"));
});

test("runtime-only deploy rejects an unowned Brain before uploading anything", () => {
  const calls: string[] = [];

  const command: Command = (program) => {
    calls.push(program);

    return "another-owner";
  };

  expect(() => deployRuntime(command, selected, state, "/missing")).toThrow("unowned");
  expect(calls).toEqual(["sprite"]);
});

test.each([false, true])(
  "a missing runtime import cannot activate a release (cached: %s)",
  (cached) => {
    const root = fixture();
    const release = path.join(root, "remote-opencode-releases", "candidate");
    const bin = path.join(root, ".local", "bin");
    const active = path.join(root, "remote-opencode-runtime");
    const old = path.join(root, "old-release");
    mkdirSync(path.join(release, "fs-agent", "dist"), { recursive: true });
    mkdirSync(bin, { recursive: true });
    mkdirSync(old);
    symlinkSync(old, active);
    symlinkSync(process.execPath, path.join(bin, "node"));
    writeFileSync(path.join(release, "fs-agent/dist/index.mjs"), 'import "effect";');

    if (cached) writeFileSync(path.join(release, ".ready"), "");

    for (const program of ["tar", "pnpm", "sha256sum"])
      writeFileSync(path.join(bin, program), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
    let result: ReturnType<typeof spawnSync> | undefined;

    const command: Command = (_program, args) => {
      const line = args.at(-1)!.replaceAll(home, root);
      result = spawnSync("bash", ["-c", line], { encoding: "utf8" });

      return "";
    };

    activateRuntime(command, selected, release, "a".repeat(64));
    expect(result?.status).not.toBe(0);
    expect(String(result?.stderr)).toContain("Cannot find package 'effect'");
    expect(readlinkSync(active)).toBe(old);
    expect(existsSync(`${active}.next`)).toBe(false);
    expect(existsSync(path.join(release, ".ready"))).toBe(cached);
  },
);

test("missing token stops before running any command", () => {
  const command: Command = () => {
    throw new Error("must not run");
  };

  expect(() => provision(command, selected, state, "/missing", "")).toThrow("required");
});

test("verification checks real SSH, absence of Brain checkout and an authenticated routed read", () => {
  let line = "";

  const command: Command = (_program, args) => {
    line = args.at(-1) ?? "";

    return "verified";
  };

  expect(verify(command, selected)).toBe("verified");
  expect(line).toContain("ssh-config");
  expect(line).toContain("test ! -e");
  expect(line).toContain("/api/fs/read/package.json");
  expect(line).toContain("x-opencode-directory");
});

test("shell quoting preserves hostile punctuation as data", () => {
  const value = "a'b; $(echo unsafe)\n";
  expect(execFileSync("sh", ["-c", `printf %s ${quote(value)}`], { encoding: "utf8" })).toBe(value);
});

test("remote setup scripts reject invalid invocations before touching the host", () => {
  for (const [script, args] of [
    ["setup-host.sh", ["wrong-role", "26.12.0", "12.14.0", "2.1.2"]],
    ["setup-host.sh", ["brain", "bad-version", "12.14.0", "2.1.2"]],
    ["setup-sshd.sh", ["relative-directory"]],
  ] as const) {
    const result = spawnSync("bash", [path.resolve("tooling/dogfood", script), ...args], {
      encoding: "utf8",
    });

    expect(result.status).toBe(64);
  }
});

test("Brain Service entrypoint fails closed when its runtime or credential files are absent", () => {
  const result = spawnSync("bash", [path.resolve("tooling/dogfood/start-brain.sh")], {
    encoding: "utf8",
    env: { ...process.env, HOME: fixture() },
  });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Brain bootstrap prerequisite is missing");
});

test("Brain Service entrypoint passes the recorded organisation for Project creation", () => {
  const home = fixture();
  const config = path.join(home, ".config", "remote-opencode-dogfood");
  const bin = path.join(home, "remote-opencode-runtime", "brain", "bin");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin, { recursive: true });

  for (const file of ["routes.json", "brain-password", "sandbox-token"])
    writeFileSync(path.join(config, file), "x");
  writeFileSync(path.join(config, "sprites-org"), "example-org");
  // The entrypoint puts ~/.local/bin first; a no-op mkdir keeps it off this machine's /srv.
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  writeFileSync(path.join(home, ".local", "bin", "mkdir"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(bin, "brain-service"),
    '#!/bin/sh\nprintf "%s|%s" "$BRAIN_SPRITES_ORG" "$BRAIN_SPRITE_CLI"\n',
    { mode: 0o700 },
  );

  const result = spawnSync("bash", [path.resolve("tooling/dogfood/start-brain.sh")], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });

  expect(result.stdout).toBe(`example-org|${home}/.local/bin/sprite`);
});

test("SSH Service startup recreates volatile state and reconciles a stopped definition", () => {
  const root = fixture();
  const bin = path.join(root, "bin");
  const config = path.join(root, "config");
  const log = path.join(root, "services.log");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "sudo"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(bin, "sprite-env"),
    `#!/bin/sh
if [ "$2" = list ]; then
  printf '%s\\n' '[{"name":"sshd","state":{"status":"stopped"}}]'
else
  printf '%s\\n' "$*" >> '${log}'
fi
`,
    { mode: 0o700 },
  );
  execFileSync("bash", [path.resolve("tooling/dogfood/setup-sshd.sh"), config], {
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` },
  });
  const startup = readFileSync(path.join(config, "start-sshd.sh"), "utf8");
  expect(startup).toContain("install -d -m 755 /run/sshd");
  expect(startup).toContain('exec /usr/sbin/sshd -D -e -f "$1"');
  // Every `sprite proxy` connection shares one source address, so penalties would block them all.
  expect(readFileSync(path.join(config, "sshd_config"), "utf8")).toMatch(
    /^PerSourcePenalties no$/m,
  );
  const commands = readFileSync(log, "utf8");
  expect(commands).toContain("services delete sshd");
  expect(commands).not.toContain("services stop sshd");
  expect(commands).toContain(`/bin/bash,${config}/start-sshd.sh,${config}/sshd_config`);
});

const internal = settings({
  DOGFOOD_ORG: "example-sprites-2",
  DOGFOOD_TRANSPORT: "sprites-internal",
});

test("Sprites 2 targets are explicit, and an unknown transport is refused", () => {
  expect(selected.transport).toBe("sprite-proxy");
  expect(internal.transport).toBe("sprites-internal");
  expect(() => settings({ DOGFOOD_TRANSPORT: "native-ssh" })).toThrow();
});

test("Sprites 2 creates each Sprite with the label the org sshd grant joins", () => {
  const calls: string[][] = [];

  const command: Command = (_program, args) => {
    calls.push([...args]);

    return "";
  };

  ensureSprite(command, internal, internal.brain, owner);
  ensureSprite(command, internal, internal.sandbox, owner);
  const creates = calls.filter((args) => args[0] === "create");
  expect(creates[0]).toEqual(expect.arrayContaining(["--label", "remote-opencode-brain"]));
  expect(creates[1]).toEqual(expect.arrayContaining(["--label", "remote-opencode-sandbox"]));
  expect(creates[0]?.at(-1)).toBe(internal.brain);
});

test("Sprites 2 reaches the Sandbox's sshd over the internal network, with no proxy or token", () => {
  const { config } = sshConfiguration(internal, "ssh-ed25519 AAAATESTKEY test");
  expect(config).toContain(`HostName sshd--${internal.sandbox}.sprite.internal`);
  expect(config).toContain(`HostKeyAlias ${internal.sandbox}`);
  expect(config).toContain("ControlPath /tmp/ro-%C");
  expect(config).not.toContain("ProxyCommand");
  expect(sshConfiguration(selected, "k").config).toContain("ProxyCommand");
});

test("Sprites 2 bootstrap keeps the root token local and installs the Brain's child through the admin tool", () => {
  const calls: Array<{ program: string; args: readonly string[]; input?: string }> = [];

  const command: Command = (program, args, input) => {
    calls.push({ program, args, input });

    if (program === "tar") {
      execFileSync(program, args);

      return "";
    }

    if (args[0] === "rev-parse") return "a".repeat(40);

    if (args.at(-1)?.includes(".pub")) return "ssh-ed25519 AAAATESTKEY test";

    if (args.at(-1)?.includes("test -s")) return "absent";

    return "";
  };

  provision(command, internal, { ...internal, owner }, runtimeFixture(), "root-token");
  expect(calls.some((call) => call.input === "root-token")).toBe(false);
  expect(JSON.stringify(calls.map((call) => call.args))).not.toContain("root-token");
  const admin = calls.flatMap((call) => (call.program === "env" ? [call.args.slice(-2)] : []));
  expect(admin).toEqual([
    [expect.stringMatching(/sprites-tokens\.ts$/), "setup"],
    ["rotate", "brain"],
  ]);
  const lines = calls.map((call) => call.args.at(-1) ?? "").join("\n");
  expect(lines).toContain("setup-sshd.sh '/home/sprite/.config/remote-opencode-dogfood' internal");
  expect(lines).toContain("sprite-env services create http ");
  expect(lines).not.toContain("sandbox-proxy");
  // Pushed files are root-owned on Sprites 2 until handed to the Sprite user.
  expect(lines).toContain(`sudo chown sprite:sprite '${configDirectory}/routes.json'`);
});

test("an installed Brain child is not minted again by a rerun", () => {
  const programs: string[][] = [];

  const command: Command = (program, args) => {
    if (program === "env") programs.push([...args]);

    if (program === "tar") execFileSync(program, args);

    if (args[0] === "rev-parse") return "a".repeat(40);

    if (args.at(-1)?.includes(".pub")) return "ssh-ed25519 AAAATESTKEY test";

    if (args.at(-1)?.includes("test -s")) return "present";

    if (args.at(-1)?.includes("/owner")) return owner;

    return "";
  };

  provision(command, internal, { ...internal, owner }, runtimeFixture(), "root-token");
  expect(programs.map((args) => args.at(-1))).toEqual(["setup"]);
});

test("Sprites 2 sshd listens for the internal network as a TCP Sprite service", () => {
  const root = fixture();
  const bin = path.join(root, "bin");
  const config = path.join(root, "config");
  const log = path.join(root, "services.log");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "sudo"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(path.join(bin, "sprite-env"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, {
    mode: 0o700,
  });
  execFileSync("bash", [path.resolve("tooling/dogfood/setup-sshd.sh"), config, "internal"], {
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` },
  });
  expect(readFileSync(path.join(config, "sshd_config"), "utf8")).toMatch(
    /^ListenAddress 0\.0\.0\.0$/m,
  );
  const commands = readFileSync(log, "utf8");
  expect(commands).toContain("services create sshd");
  expect(commands).toContain("--port 2222 --protocol tcp");
  expect(commands).not.toContain("services delete");
});

test("Brain Service entrypoint selects the Sprites 2 transport and keep-awake holds from its recorded file", () => {
  const home = fixture();
  const config = path.join(home, ".config", "remote-opencode-dogfood");
  const bin = path.join(home, "remote-opencode-runtime", "brain", "bin");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin, { recursive: true });

  for (const file of ["routes.json", "brain-password", "sandbox-token"])
    writeFileSync(path.join(config, file), "x");
  writeFileSync(path.join(config, "sandbox-transport"), "sprites-internal");
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  writeFileSync(path.join(home, ".local", "bin", "mkdir"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(bin, "brain-service"),
    '#!/bin/sh\nprintf "%s|%s" "$BRAIN_SANDBOX_TRANSPORT" "$BRAIN_SPRITE_HOLDS"\n',
    { mode: 0o700 },
  );

  const result = spawnSync("bash", [path.resolve("tooling/dogfood/start-brain.sh")], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
  });

  expect(result.stdout).toBe("sprites-internal|keep-awake");
});

test("deploy ownership comes from local state or DOGFOOD_OWNER, which must agree", () => {
  const file = path.join(fixture(), "state.json");
  expect(() => ownedState(file, selected, {})).toThrow("DOGFOOD_OWNER is required");
  expect(() => ownedState(file, selected, { DOGFOOD_OWNER: "not-a-uuid" })).toThrow("ownership");
  expect(ownedState(file, selected, { DOGFOOD_OWNER: owner })).toEqual(state);
  expect(existsSync(file)).toBe(false);
  writeFileSync(file, JSON.stringify(state));
  expect(ownedState(file, selected, {}).owner).toBe(owner);
  expect(() =>
    ownedState(file, selected, { DOGFOOD_OWNER: "87654321-1234-1234-1234-123456789012" }),
  ).toThrow("disagrees");
});

test("a CI deploy token file takes precedence over the root token", () => {
  const file = path.join(fixture(), "token");
  writeFileSync(file, "deploy-child\n");
  expect(spriteToken({ SPRITES_DEPLOY_TOKEN_FILE: file, SPRITES2_ROOT_TOKEN: "root" })).toBe(
    "deploy-child",
  );
  expect(spriteToken({ SPRITES2_TOKEN: "root" })).toBe("root");
  expect(spriteToken({})).toBeUndefined();
  writeFileSync(file, "");
  expect(() => spriteToken({ SPRITES_DEPLOY_TOKEN_FILE: file })).toThrow("empty");
});

/** A fake Brain home: releases with importable runtimes, node and stub tools on PATH. */
function brainHome(releases: readonly string[]) {
  const root = fixture();
  const bin = path.join(root, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, path.join(bin, "node"));
  mkdirSync(path.join(root, "remote-opencode-bootstrap"));
  writeFileSync(path.join(root, "services.log"), "");

  for (const program of ["tar", "pnpm", "sha256sum"])
    writeFileSync(path.join(bin, program), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  // GNU `mv -T` (the Brain is Linux): replace the link itself, never move into its target.
  writeFileSync(
    path.join(bin, "mv"),
    '#!/bin/sh\nif [ "$1" = -Tf ]; then rm -f "$3" && exec /bin/mv "$2" "$3"; fi\nexec /bin/mv "$@"\n',
    { mode: 0o700 },
  );
  writeFileSync(path.join(root, "remote-opencode-bootstrap", "start-brain.sh"), "");
  writeFileSync(
    path.join(bin, "sprite-env"),
    `#!/bin/sh\necho "$@" >> ${quote(path.join(root, "services.log"))}\n`,
    { mode: 0o700 },
  );

  for (const name of releases) {
    const release = path.join(root, "remote-opencode-releases", name);
    mkdirSync(path.join(release, "fs-agent", "dist"), { recursive: true });
    mkdirSync(path.join(release, "brain", "dist"), { recursive: true });
    writeFileSync(path.join(release, "fs-agent/dist/index.mjs"), "");
    writeFileSync(path.join(release, "brain/dist/sandbox-module.mjs"), "");
    writeFileSync(path.join(release, ".ready"), "");
  }

  const command: Command = (_program, args) => {
    const line = args.at(-1)!;

    if (line === `cat ${quote(`${configDirectory}/owner`)}`) return owner;
    const result = spawnSync("bash", ["-c", line.replaceAll(home, root)], { encoding: "utf8" });

    if (result.status !== 0) throw new Error(`remote failed: ${result.stderr}`);

    return result.stdout.trim().replaceAll(root, home);
  };

  const release = (name: string) => path.join(root, "remote-opencode-releases", name);
  const active = () => readlinkSync(path.join(root, "remote-opencode-runtime"));
  const previous = () => readlinkSync(path.join(root, "remote-opencode-runtime.previous"));

  const restarts = () =>
    readFileSync(path.join(root, "services.log"), "utf8").split("restart").length - 1;

  const activate = (name: string) => {
    writeFileSync(path.join(root, "remote-opencode-bootstrap", "runtime.tar.gz"), "");
    activateRuntime(command, internal, `${releasesDirectory}/${name}`, "a".repeat(64));
  };

  return { root, command, release, active, previous, restarts, activate };
}

const first = "1".repeat(64);
const second = "2".repeat(64);
const third = "3".repeat(64);

test("activation records the release it replaces, and rollback swaps back and forth", () => {
  const brain = brainHome([first, second]);
  const { activate } = brain;

  activate(first);
  expect(existsSync(path.join(brain.root, "remote-opencode-runtime.previous"))).toBe(false);
  activate(second);
  expect(brain.active()).toBe(brain.release(second));
  expect(brain.previous()).toBe(brain.release(first));
  // Reactivating the active release keeps the recorded previous one.
  activate(second);
  expect(brain.previous()).toBe(brain.release(first));

  const restarts = brain.restarts();
  expect(rollbackRuntime(brain.command, internal, state, second)).toEqual({
    outcome: "rolled-back",
    from: second,
    to: first,
  });
  expect(brain.active()).toBe(brain.release(first));
  expect(brain.previous()).toBe(brain.release(second));
  expect(brain.restarts()).toBe(restarts + 1);

  // Without a failed digest, it rolls back whatever is active: here, forward again.
  expect(rollbackRuntime(brain.command, internal, state)).toMatchObject({ to: second });
  expect(brain.active()).toBe(brain.release(second));
});

test("rollback leaves the Brain alone when the failed deploy only reactivated the active release", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  brain.activate(second);

  // What CI records before deploying, then the deploy reactivates that same release.
  const replaced = activeRuntime(brain.command, internal, state);
  expect(replaced).toBe(second);
  brain.activate(second);
  expect(brain.previous()).toBe(brain.release(first));
  const restarts = brain.restarts();

  expect(rollbackRuntime(brain.command, internal, state, second, replaced)).toEqual({
    outcome: "unchanged",
    active: second,
  });
  expect(brain.active()).toBe(brain.release(second));
  expect(brain.previous()).toBe(brain.release(first));
  expect(brain.restarts()).toBe(restarts);

  // A deploy that did replace the release still rolls back.
  expect(rollbackRuntime(brain.command, internal, state, second, first)).toMatchObject({
    outcome: "rolled-back",
    to: first,
  });
});

test("the active release is read as a digest, and is absent before the first activation", () => {
  const brain = brainHome([first]);
  expect(activeRuntime(brain.command, internal, state)).toBeUndefined();
  brain.activate(first);
  expect(activeRuntime(brain.command, internal, state)).toBe(first);
  expect(() => rollbackRuntime(brain.command, internal, state, undefined, first)).toThrow(
    "needs the failed release",
  );
  expect(() => rollbackRuntime(brain.command, internal, state, first, "nope")).toThrow("digest");
});

test("the CLI reads the deploy token only for actions that reach a Sprite", () => {
  const environment = {
    ...process.env,
    DOGFOOD_TRANSPORT: "sprites-internal",
    DOGFOOD_ORG: "example-sprites-2",
    SPRITES_DEPLOY_TOKEN_FILE: path.join(fixture(), "not-minted-yet"),
  };

  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [path.resolve("tooling/dogfood.ts"), ...args], {
      encoding: "utf8",
      env: environment,
    });

  expect(cli("plan").status).toBe(0);
  // CI computes the digest before minting; it must not fail on (or record "" for) the missing file.
  const digest = cli("digest");
  expect(digest.stderr).toBe("");
  expect(digest.stdout.trim()).toMatch(/^[a-f0-9]{64}$/);
  // Sprite actions do need it; this fails before any state is read or `sprite` called.
  expect(cli("active").stderr).toContain("ENOENT");
});

test("rollback leaves the Brain alone when the failed release never became active", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  brain.activate(second);
  const restarts = brain.restarts();

  expect(rollbackRuntime(brain.command, internal, state, third)).toEqual({
    outcome: "unchanged",
    active: second,
  });
  expect(brain.active()).toBe(brain.release(second));
  expect(brain.restarts()).toBe(restarts);
});

test("rollback fails without a recorded, ready previous release", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  expect(() => rollbackRuntime(brain.command, internal, state, first)).toThrow("No previous");

  brain.activate(second);
  rmSync(path.join(brain.release(first), ".ready"));
  expect(() => rollbackRuntime(brain.command, internal, state, second)).toThrow("not ready");
  expect(brain.active()).toBe(brain.release(second));
});

test("rollback refuses an unowned Brain and a malformed digest before changing anything", () => {
  const calls: string[] = [];

  const command: Command = (_program, args) => {
    calls.push(args.at(-1)!);

    return "another-owner";
  };

  expect(() => rollbackRuntime(command, internal, state, "nope")).toThrow("digest");
  // An empty failed digest (a lost step output) never means "roll back whatever is active".
  expect(() => rollbackRuntime(command, internal, state, "")).toThrow("digest");
  expect(calls).toEqual([]);
  expect(() => rollbackRuntime(command, internal, state, first)).toThrow("unowned");
  expect(calls).toHaveLength(1);
});
