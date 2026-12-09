import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { ConfigProvider, Effect, Exit, FileSystem, Layer, ManagedRuntime, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, test } from "vite-plus/test";
import { BrainSpawner } from "../src/routing/spawner.ts";
import {
  SPRITE_PROXY_PATH,
  SPRITES_INTERNAL_PATH,
  spriteTransports,
  spritesInternalTarget,
} from "../src/routing/sprites-transport.ts";
import {
  BrainProcess,
  SandboxTransports,
  type SandboxTransport,
  type TerminalProgram,
} from "../src/routing/transport.ts";
import { createFakeSsh } from "./fake-ssh.ts";

// The fake ssh is used only here, for the ssh Layer's own contract run.
const fake = createFakeSsh();

/** Variables the Brain "already has": a transport must not resend them to the Sandbox. */
const brainEnv = { KEPT: "same" };

const brain = Layer.mergeAll(
  BrainSpawner.layer,
  BrainProcess.layerTest({ bootId: "boot-test", env: brainEnv }),
  NodeFileSystem.layer,
);

let root = "";

beforeAll(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "transport-")));
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

function write(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function run(transport: SandboxTransport, line: string, stdin?: string) {
  return Effect.gen(function* () {
    const handle = yield* transport.run(
      line,
      stdin === undefined ? {} : { stdin: Stream.make(new TextEncoder().encode(stdin)) },
    );

    const [stdout, code] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(handle.stdout)), handle.exitCode],
      { concurrency: 2 },
    );

    return { stdout, code: Number(code) };
  }).pipe(Effect.scoped);
}

/** Runs a terminal program the way the Brain's pty would, minus the tty. */
function runTerminal(program: TerminalProgram) {
  return execFileSync(program.command, program.args, { encoding: "utf8" });
}

function transportContract(
  name: string,
  layer: Layer.Layer<SandboxTransports, never, BrainSpawner | BrainProcess | FileSystem.FileSystem>,
) {
  describe(`SandboxTransports: ${name}`, () => {
    const runtime = ManagedRuntime.make(layer.pipe(Layer.provide(brain)));
    const transport = () => runtime.runSync(SandboxTransports)("sbx-a");

    afterAll(() => runtime.dispose());

    test("names the Sandbox it reaches", () => {
      expect(transport().sandbox).toBe("sbx-a");
    });

    test("runs a shell line, passing stdin, stdout and the exit code through", async () => {
      expect(await runtime.runPromise(run(transport(), "echo out; exit 3"))).toEqual({
        code: 3,
        stdout: "out\n",
      });
      expect(await runtime.runPromise(run(transport(), "cat", "piped"))).toEqual({
        code: 0,
        stdout: "piped",
      });
    });

    test("opens a terminal in the routed cwd with the login shell or the requested program", () => {
      const cwd = path.join(root, `cwd ${name}`);

      mkdirSync(cwd, { recursive: true });

      expect(runTerminal(transport().terminal({ cwd, command: "pwd" }))).toBe(`${cwd}\n`);
      expect(
        runTerminal(transport().terminal({ cwd, command: "printf", args: ["%s|", "it's", "a b"] })),
      ).toBe("it's|a b|");

      const shell = transport().terminal({ cwd });

      expect(shell.args.at(-1)).toMatch(/exec "\$\{SHELL:-bash\}" -l$/);
    });

    test("sends only the variables the caller changed from the Brain's environment", () => {
      const program = transport().terminal({
        cwd: root,
        command: "sh",
        args: ["-c", 'printf %s "$NEW_VAR:${KEPT-unset}"'],
        env: { NEW_VAR: "x y", KEPT: "same" },
      });

      expect(runTerminal(program)).toBe("x y:unset");
    });

    test("pull leaves the Brain with the Sandbox's copy of a directory", async () => {
      const directory = path.join(root, `pull-${name}`, ".opencode");

      write(path.join(directory, "plugins", "p.ts"), "export default 1;\n");

      await runtime.runPromise(transport().pull(directory));

      expect(readFileSync(path.join(directory, "plugins", "p.ts"), "utf8")).toBe(
        "export default 1;\n",
      );
    });

    test("pull of a directory the Sandbox does not have leaves none on the Brain", async () => {
      const directory = path.join(root, `missing-${name}`, ".opencode");

      await runtime.runPromise(transport().pull(directory));

      expect(existsSync(directory)).toBe(false);
    });
  });
}

transportContract(
  "ssh",
  SandboxTransports.layer(() => ({ command: fake.command })),
);

transportContract("local", SandboxTransports.layerLocal);

transportContract(
  "sprites-internal",
  spriteTransports({
    kind: "sprites-internal",
    directory: "/brain/sandbox-ssh",
    listed: () => undefined,
    provisioned: true,
    command: fake.command,
  }),
);

describe("SandboxTransports: sprites-internal specifics", () => {
  const directory = "/brain/sandbox-ssh";

  const runtime = ManagedRuntime.make(
    spriteTransports({
      kind: "sprites-internal",
      directory,
      listed: (sandbox) => (sandbox === "sbx-listed" ? { command: fake.command } : undefined),
      provisioned: true,
      command: fake.command,
    }).pipe(Layer.provide(brain)),
  );

  const transport = (sandbox: string) => runtime.runSync(SandboxTransports)(sandbox);

  afterAll(() => runtime.dispose());

  test("reaches the Sandbox's sshd service on the internal network", async () => {
    const before = fake.calls().length;

    await runtime.runPromise(run(transport("sbx-a"), "true"));
    await runtime.runPromise(run(transport("sbx-listed"), "true"));

    expect(
      fake
        .calls()
        .slice(before)
        .map((call) => call.host),
    ).toEqual(["sshd--sbx-a.sprite.internal", "sbx-listed"]);
  });

  test("every line and terminal gets the Sprites 2 tool PATH", async () => {
    const before = fake.calls().length;

    await runtime.runPromise(run(transport("sbx-a"), "true"));

    const expected = `export PATH="${[...SPRITES_INTERNAL_PATH, "$PATH"].join(":")}"; true`;

    expect(fake.calls().slice(before)[0]?.line).toBe(expected);
    expect(transport("sbx-a").terminal({ cwd: "/p" }).args.at(-1)).toMatch(
      /^export PATH="\$HOME\/\.local\/bin:\/\.sprite\/bin:\/usr\/local\/share\/mise\/shims:\$PATH"; cd -- /,
    );
  });

  test("ssh resolves to port 2222 with the pinned key per Sandbox name and no proxy or token", () => {
    const target = spritesInternalTarget({ directory }, "sbx-a");

    // `ssh -G` prints the configuration it would use, without connecting.
    const resolved = execFileSync("ssh", ["-G", ...target.options, target.host], {
      encoding: "utf8",
    });

    expect(resolved).toContain("hostname sshd--sbx-a.sprite.internal\n");
    expect(resolved).toContain("port 2222\n");
    expect(resolved).toContain("user sprite\n");
    expect(resolved).toContain("hostkeyalias sbx-a\n");
    expect(resolved).toContain(`userknownhostsfile ${directory}/known_hosts/sbx-a\n`);
    expect(resolved).toContain("stricthostkeychecking true\n");
    expect(resolved).toContain("batchmode yes\n");
    expect(resolved).toContain("controlpersist 60\n");
    expect(resolved).not.toMatch(/^proxycommand /m);
    expect(resolved).not.toMatch(/^proxyjump /m);
    expect(target.options.join(" ")).not.toMatch(/token|sprite proxy/i);
  });

  test("a Sandbox replaced under a new name gets its own pin, never the old one's", () => {
    const old = spritesInternalTarget({ directory }, "sbx-p-1");
    const replacement = spritesInternalTarget({ directory }, "sbx-p-2");

    expect(replacement.options).toContain(`UserKnownHostsFile=${directory}/known_hosts/sbx-p-2`);
    expect(replacement.options).toContain("HostKeyAlias=sbx-p-2");
    expect(replacement.options).not.toContain(
      `UserKnownHostsFile=${directory}/known_hosts/sbx-p-1`,
    );
    expect(old.host).not.toBe(replacement.host);
  });
});

describe("SandboxTransports: sprite-proxy", () => {
  test("keeps routes-file settings and the Sprites 1 tool PATH", async () => {
    const runtime = ManagedRuntime.make(
      spriteTransports({
        kind: "sprite-proxy",
        directory: "/brain/sandbox-ssh",
        listed: () => ({ command: fake.command }),
        provisioned: true,
      }).pipe(Layer.provide(brain)),
    );

    try {
      const before = fake.calls().length;

      await runtime.runPromise(run(runtime.runSync(SandboxTransports)("sbx-a"), "true"));

      expect(fake.calls().slice(before)[0]).toEqual({
        host: "sbx-a",
        line: `export PATH="${[...SPRITE_PROXY_PATH, "$PATH"].join(":")}"; true`,
      });
    } finally {
      await runtime.dispose();
    }
  });
});

describe("SandboxTransports: ssh specifics", () => {
  const runtime = ManagedRuntime.make(
    SandboxTransports.layer((sandbox) =>
      sandbox === "sbx-alias"
        ? { command: fake.command, host: "alias-host" }
        : { command: fake.command },
    ).pipe(Layer.provide(brain)),
  );

  const transport = (sandbox: string) => runtime.runSync(SandboxTransports)(sandbox);

  afterAll(() => runtime.dispose());

  test("runs every line on the Sandbox's host, or the configured alias", async () => {
    const before = fake.calls().length;

    await runtime.runPromise(run(transport("sbx-a"), "true"));
    await runtime.runPromise(run(transport("sbx-alias"), "true"));

    expect(
      fake
        .calls()
        .slice(before)
        .map((call) => call.host),
    ).toEqual(["sbx-a", "alias-host"]);
  });

  test("terminals are an interactive ssh session to the host", () => {
    const shell = transport("sbx-a").terminal({ cwd: "/projects/o/a" });

    expect(shell.command).toBe(fake.command);
    expect(shell.args.slice(0, 2)).toEqual(["-tt", "-o"]);
    expect(shell.args).toContain("LogLevel=ERROR");
    expect(shell.args.at(-2)).toBe("sbx-a");
    expect(shell.args.at(-1)).toMatch(/cd -- '\/projects\/o\/a' && exec "\$\{SHELL:-bash\}" -l$/);
  });

  test("pull copies with rsync over ssh to the Sandbox", async () => {
    const directory = path.join(root, "rsync", ".opencode");
    const before = fake.calls().length;

    write(path.join(directory, "x.ts"), "x\n");
    await runtime.runPromise(transport("sbx-alias").pull(directory));

    expect(
      fake
        .calls()
        .slice(before)
        .some((call) => call.host === "alias-host" && call.line.includes("rsync")),
    ).toBe(true);
  });

  test("a failed copy of a directory the Sandbox still has fails with its stderr", async () => {
    const directory = path.join(root, "unreadable", ".opencode");
    const secret = path.join(directory, "secret.ts");
    const rsync = path.join(fake.bin, "rsync");
    const previousPath = process.env.PATH;

    write(secret, "secret\n");
    // The fake ssh shares a disk with the Brain, so a real rsync can skip an identical
    // unreadable file. Put a failing rsync ahead of PATH to exercise the actual copy process;
    // fake ssh still answers the transport's subsequent remote `test -d` check.
    writeFileSync(
      rsync,
      "#!/bin/sh\nprintf '%s\\n' 'rsync: controlled pull failure' >&2\nexit 23\n",
    );
    chmodSync(rsync, 0o755);
    process.env.PATH = fake.env.PATH;

    try {
      const before = fake.calls().length;
      const exit = await runtime.runPromiseExit(transport("sbx-a").pull(directory));

      expect(Exit.isFailure(exit)).toBe(true);
      expect(String(exit)).toMatch(/SandboxSyncError/);
      expect(String(exit)).toContain("rsync: controlled pull failure");
      expect(
        fake
          .calls()
          .slice(before)
          .some((call) => call.host === "sbx-a" && call.line.endsWith(`; test -d '${directory}'`)),
      ).toBe(true);
      expect(existsSync(secret)).toBe(true);
    } finally {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      rmSync(rsync, { force: true });
    }
  });
});

describe("BrainProcess", () => {
  test("layer reads the Brain's environment through the configuration provider", async () => {
    const env = await Effect.runPromise(
      Effect.gen(function* () {
        return (yield* BrainProcess).env;
      }).pipe(
        Effect.provide(BrainProcess.layer),
        Effect.provide(
          ConfigProvider.layer(
            ConfigProvider.fromEnv({ env: { A_B_C: "1", A_B: "2", PLAIN: "3", N_0: "4" } }),
          ),
        ),
      ),
    );

    expect(env).toEqual({ A_B_C: "1", A_B: "2", PLAIN: "3", N_0: "4" });
  });

  test("layer gives each boot a fresh ID", async () => {
    const bootId = Effect.gen(function* () {
      return (yield* BrainProcess).bootId;
    }).pipe(Effect.provide(BrainProcess.layer));

    const [first, second] = await Effect.runPromise(Effect.all([bootId, bootId]));

    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(first).not.toBe(second);
  });
});
