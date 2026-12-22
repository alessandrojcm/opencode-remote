import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  readlinkSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import {
  activateRuntime,
  activeRuntime,
  brainTokenFile,
  deployRuntime,
  home,
  hostSetupDigest,
  hostVersions,
  launcherScript,
  passwordFile,
  prepareTemplate,
  quote,
  releasesDirectory,
  remote,
  removeRecoveryLink,
  rollbackRuntime,
  run,
  runtimeDirectory,
  settings,
  setupBrainHost,
  stageRuntime,
  tryPrepareTemplate,
  verify,
  writeSecretFile,
  type Command,
} from "../deploy/bootstrap.ts";

const roots: string[] = [];
const selected = settings({ organization: "example-sprites-2", brain: "brain-main" });

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "deploy-test-"));
  roots.push(root);

  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("validates the organisation and Brain names before any command uses them", () => {
  for (const input of [
    { organization: "example", brain: "sbx-wrong" },
    { organization: "example", brain: "brain-okay;echo nope" },
    { organization: "org\nother", brain: "brain-main" },
  ])
    expect(() => settings(input)).toThrow();
});

test("stdin, not argv, carries credentials; command errors never echo child output", () => {
  const calls: Array<{ args: readonly string[]; input?: string }> = [];

  const command: Command = (_program, args, input) => {
    calls.push({ args, input });

    return "okay";
  };

  writeSecretFile(command, selected, passwordFile, "private-token");
  expect(JSON.stringify(calls[0]?.args)).not.toContain("private-token");
  expect(calls[0]?.input).toBe("private-token");
  expect(calls[0]?.args).not.toContain("--no-stdin");
  expect(calls[0]?.args.at(-1)).toContain("umask 077");
  expect(() =>
    run(process.execPath, ["-e", "console.error('private-token'); process.exit(1)"]),
  ).toThrow(/^.*failed \(exit 1\); private diagnostic:/);
});

test("a failed secret write leaves the installed file alone", () => {
  const root = fixture();
  const file = path.join(root, "config", "brain-password");
  const bin = path.join(root, "bin");
  mkdirSync(path.dirname(file), { recursive: true });
  mkdirSync(bin);
  writeFileSync(file, "installed");
  // A full disk: `cat` writes part of its input, then fails.
  writeFileSync(path.join(bin, "cat"), "#!/bin/sh\nprintf new\nexit 1\n", { mode: 0o700 });

  const attempt = (line: string) =>
    spawnSync("bash", ["-c", line], {
      encoding: "utf8",
      input: "new-password",
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });

  let result: ReturnType<typeof attempt> | undefined;

  writeSecretFile(
    (_program, args) => {
      result = attempt(args.at(-1)!);

      return "";
    },
    selected,
    file,
    "new-password",
  );

  expect(result?.status).not.toBe(0);
  expect(readFileSync(file, "utf8")).toBe("installed");
  expect(existsSync(`${file}.pending`)).toBe(false);

  // A short write that `cat` reports as success is caught by the length check.
  writeFileSync(path.join(bin, "cat"), "#!/bin/sh\nprintf new\n", { mode: 0o700 });
  writeSecretFile(
    (_program, args) => ((result = attempt(args.at(-1)!)), ""),
    selected,
    file,
    "new-password",
  );
  expect(result?.status).not.toBe(0);
  expect(readFileSync(file, "utf8")).toBe("installed");

  rmSync(path.join(bin, "cat"));
  writeSecretFile(
    (_program, args) => ((result = attempt(args.at(-1)!)), ""),
    selected,
    file,
    "new-password",
  );
  expect(result?.status).toBe(0);
  expect(readFileSync(file, "utf8")).toBe("new-password");
});

test("run adds its environment to the inherited one", () => {
  expect(
    run(
      process.execPath,
      ["-e", "process.stdout.write(process.env.SPRITE_TOKEN + ':' + typeof process.env.PATH)"],
      undefined,
      {
        SPRITE_TOKEN: "child",
      },
    ),
  ).toBe("child:string");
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
    "relay",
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
  mkdirSync(path.join(root, "tooling", "deploy"), { recursive: true });

  for (const script of ["setup-host.sh", "start-brain.sh"])
    writeFileSync(path.join(root, "tooling", "deploy", script), `# ${script}\n`);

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
  // The Fly relay is a manifest only; its sources never ship to the Brain.
  expect(existsSync(path.join(staged, "relay", "package.json"))).toBe(true);
  expect(existsSync(path.join(staged, "relay", "src"))).toBe(false);
});

test("host setup reruns when its scripts or pinned versions change", () => {
  const root = runtimeFixture();
  const versions = hostVersions(root);
  expect(versions).toEqual({ node: "26.12.0", pnpm: "12.14.0", opencode: "2.1.2" });
  const digest = hostSetupDigest(root, versions);
  expect(hostSetupDigest(root, { ...versions, opencode: "2.1.3" })).not.toBe(digest);
  writeFileSync(path.join(root, "tooling", "deploy", "start-brain.sh"), "# changed\n");
  expect(hostSetupDigest(root, versions)).not.toBe(digest);
});

test("host setup installs the toolchains and launcher and writes both secrets through stdin", () => {
  const calls: Array<{ program: string; args: readonly string[]; input?: string }> = [];

  const command: Command = (program, args, input) => {
    calls.push({ program, args, input });

    return "";
  };

  const root = runtimeFixture();

  setupBrainHost(command, selected, root, hostVersions(root), {
    password: "private-password",
    brainToken: "private-token",
  });

  expect(calls.every((call) => call.program === "fly")).toBe(true);
  expect(calls.every((call) => call.args.includes(selected.brain))).toBe(true);
  const argv = JSON.stringify(calls.map((call) => call.args));
  expect(argv).not.toContain("private-password");
  expect(argv).not.toContain("private-token");

  const writes = calls.flatMap((call) =>
    call.input === undefined ? [] : [[call.input, call.args.at(-1)] as const],
  );

  expect(writes).toEqual([
    ["private-password", expect.stringContaining(passwordFile)],
    ["private-token", expect.stringContaining(brainTokenFile)],
  ]);

  const lines = calls.map((call) => call.args.join(" ")).join("\n");
  expect(lines).toContain("setup-host.sh brain '26.12.0' '12.14.0' '2.1.2'");
  expect(lines).toContain(`${home}/.local/bin/opencode-tui`);
  // Pushed files are root-owned on Sprites 2 until handed to the Sprite user.
  expect(lines).toContain(`sudo chown sprite:sprite '${home}/.local/bin/opencode-tui'`);
  expect(lines).not.toMatch(/routes\.json|ssh-config|source\.bundle|sbx-/);
});

test("the TUI launcher opens a Project on the embedded server with the Brain's password", () => {
  const script = launcherScript();
  expect(script).toContain("--server http://127.0.0.1:4096");
  expect(script).toContain(`cat '${passwordFile}'`);
  expect(script).not.toContain("--standalone");
});

test("runtime deploy uploads only the release and the entrypoint, never credentials", () => {
  const calls: Array<{ program: string; args: readonly string[]; input?: string }> = [];

  const command: Command = (program, args, input) => {
    calls.push({ program, args, input });

    if (program === "tar") execFileSync(program, args);

    return "";
  };

  expect(deployRuntime(command, selected, runtimeFixture())).toMatch(/^[a-f0-9]{64}$/);
  expect(
    calls
      .filter((call) => call.program === "fly")
      .every((call) => call.args.includes(selected.brain)),
  ).toBe(true);
  expect(calls.every((call) => call.input === undefined)).toBe(true);
  const lines = calls.map((call) => call.args.join(" ")).join("\n");
  expect(lines).not.toMatch(/sandbox-token|brain-password|setup-host|setup-sshd|routes\.json/);
  expect(lines).toContain("--prod --frozen-lockfile");
  expect(lines).toContain(removeRecoveryLink());
  expect(lines.indexOf("await import")).toBeLessThan(lines.indexOf("touch "));
  expect(lines.indexOf("await import")).toBeLessThan(lines.indexOf("ln -sfn"));
});

test("the runtime archive carries no macOS AppleDouble entries", () => {
  const root = runtimeFixture();
  const marked = path.join(root, "brain", "dist", "index.mjs");
  writeFileSync(marked, "export {};\n");

  // On macOS an extended attribute is what makes bsdtar add a `._index.mjs` entry.
  if (process.platform === "darwin")
    execFileSync("xattr", ["-w", "com.remote-opencode.test", "marked", marked]);

  let entries: string[] = [];
  let environment: Readonly<Record<string, string>> | undefined;

  const command: Command = (program, args, _input, env) => {
    if (program === "tar") {
      environment = env;
      execFileSync(program, args, { env: { ...process.env, ...env } });
      entries = execFileSync("tar", ["-tzf", args[1]!], { encoding: "utf8" }).split("\n");
    }

    return "";
  };

  deployRuntime(command, selected, root);

  expect(environment).toEqual(expect.objectContaining({ COPYFILE_DISABLE: "1" }));
  expect(entries).toContain("./brain/dist/index.mjs");
  expect(entries.filter((entry) => path.basename(entry).startsWith("._"))).toEqual([]);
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
      // Stubs read their stdin: the script pipes into `sha256sum` under `pipefail`, and a stub that
      // exits first can kill the writer with SIGPIPE before the step under test runs.
      writeFileSync(path.join(bin, program), "#!/bin/sh\ncat >/dev/null\nexit 0\n", {
        mode: 0o700,
      });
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

test("verification checks the authenticated API on loopback, reading the password from its file", () => {
  let line = "";

  const command: Command = (_program, args) => {
    line = args.at(-1) ?? "";

    return "verified";
  };

  expect(verify(command, selected)).toBe("verified");
  expect(line).toContain("http://127.0.0.1:4096/api/info");
  expect(line).toContain(passwordFile);
  expect(line).toContain("Authorization");
});

test("template preparation asks the Brain's lifecycle RPC and reports failures instead of throwing", () => {
  let line = "";

  const answering =
    (output: string | Error): Command =>
    (_program, args) => {
      line = args.at(-1) ?? "";

      if (output instanceof Error) throw output;

      return output;
    };

  expect(
    prepareTemplate(
      answering('waiting\nprepared {"ok":true,"checkpoint":"ro-1","built":true}\n'),
      selected,
    ),
  ).toEqual({ outcome: "ready", checkpoint: "ro-1", built: true });
  expect(line).toContain("http://127.0.0.1:4096/api/rpc/brain.lifecycle/prepareTemplate");
  expect(line).toContain("x-opencode-directory");
  expect(line).toContain("/srv/brain");
  expect(line).toContain(passwordFile);
  expect(line).toContain("rpc.unavailable");

  expect(
    tryPrepareTemplate(
      answering(
        'prepared {"ok":false,"error":"The Sandbox template could not be started","issues":[]}',
      ),
      selected,
    ),
  ).toEqual({ outcome: "failed", reason: "The Sandbox template could not be started" });
  expect(tryPrepareTemplate(answering("no report"), selected)).toEqual({
    outcome: "failed",
    reason: "The Brain did not report the template",
  });
  expect(tryPrepareTemplate(answering(new Error("sprite failed (exit 1)")), selected)).toEqual({
    outcome: "failed",
    reason: "sprite failed (exit 1)",
  });
});

test("shell quoting preserves hostile punctuation as data", () => {
  const value = "a'b; $(echo unsafe)\n";
  expect(execFileSync("sh", ["-c", `printf %s ${quote(value)}`], { encoding: "utf8" })).toBe(value);
});

test("only Brain host setup installs the pinned Claude Code CLI, then checks its version", () => {
  // OpenCode's Claude agent provider spawns `claude` as a Brain-local process, so host setup must
  // put the pinned CLI in ~/.local (first on the Brain Service's PATH), letting npm run that
  // package's install script, which copies in the native binary. Sandboxes never get it.
  const lines = readFileSync(path.resolve("tooling/deploy/setup-host.sh"), "utf8").split("\n");
  const start = lines.indexOf('if [[ "$ROLE" == brain ]]; then');
  const end = lines.indexOf("fi", start);

  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const brainOnly = lines.slice(start + 1, end).join("\n");
  const elsewhere = [...lines.slice(0, start), ...lines.slice(end + 1)].join("\n");

  const install = brainOnly.search(
    /npm install --global --prefix "\$local_dir" \\\n\s+--allow-scripts=@anthropic-ai\/claude-code \\\n\s+"@anthropic-ai\/claude-code@\$claude_code_version"\n/,
  );

  const check = brainOnly.indexOf(
    '[[ "$(claude --version)" == "$claude_code_version (Claude Code)" ]] || {',
  );

  expect(brainOnly).toMatch(/^\s+claude_code_version="\d+\.\d+\.\d+"$/m);
  expect(install).toBeGreaterThan(-1);
  expect(check).toBeGreaterThan(install);
  expect(elsewhere).not.toMatch(/claude/i);
});

test("remote setup scripts reject invalid invocations before touching the host", () => {
  for (const [script, args] of [
    ["setup-host.sh", ["wrong-role", "26.12.0", "12.14.0", "2.1.2"]],
    ["setup-host.sh", ["brain", "bad-version", "12.14.0", "2.1.2"]],
    ["setup-sshd.sh", ["relative-directory"]],
  ] as const) {
    const result = spawnSync("bash", [path.resolve("tooling/deploy", script), ...args], {
      encoding: "utf8",
    });

    expect(result.status).toBe(64);
  }
});

test("Brain Service entrypoint fails closed when its runtime or credential files are absent", () => {
  const result = spawnSync("bash", [path.resolve("tooling/deploy/start-brain.sh")], {
    encoding: "utf8",
    env: { ...process.env, HOME: fixture() },
  });

  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Brain bootstrap prerequisite is missing");
});

test("Brain Service entrypoint passes the Brain's token and password files, and no routes", () => {
  const home = fixture();
  const config = path.join(home, ".config", "remote-opencode");
  const bin = path.join(home, "remote-opencode-runtime", "brain", "bin");
  mkdirSync(config, { recursive: true });
  mkdirSync(bin, { recursive: true });

  for (const file of ["brain-password", "sandbox-token"])
    writeFileSync(path.join(config, file), "x");
  // The entrypoint puts ~/.local/bin first; a no-op mkdir keeps it off this machine's /srv.
  mkdirSync(path.join(home, ".local", "bin"), { recursive: true });
  writeFileSync(path.join(home, ".local", "bin", "mkdir"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(
    path.join(bin, "brain-service"),
    '#!/bin/sh\nprintf "%s|%s|%s" "$BRAIN_SANDBOX_TOKEN_FILE" "$BRAIN_PASSWORD_FILE" "${BRAIN_ROUTES:-none}"\n',
    { mode: 0o700 },
  );

  const result = spawnSync("bash", [path.resolve("tooling/deploy/start-brain.sh")], {
    encoding: "utf8",
    env: { ...process.env, HOME: home, BRAIN_ROUTES: "" },
  });

  expect(result.stdout).toBe(`${config}/sandbox-token|${config}/brain-password|none`);
});

test("sshd listens for the internal network as a TCP Sprite service, with volatile state recreated", () => {
  const root = fixture();
  // The script puts ~/.local/bin, then /.sprite/bin, ahead of the caller's PATH. Stubs must sit in
  // the fake HOME's ~/.local/bin: anywhere else, a run on a Sprite (an agent verifying in a
  // Sandbox) reaches the real `sprite-env` and repoints that Sprite's sshd at this temp directory.
  const bin = path.join(root, ".local", "bin");
  const config = path.join(root, "config");
  const log = path.join(root, "services.log");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "sudo"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  writeFileSync(path.join(bin, "sprite-env"), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`, {
    mode: 0o700,
  });

  // Fail before the script runs if `sprite-env` would resolve anywhere but the stub. Resolution
  // replays the script's own PATH export (extracted, not copied) so a PATH-order change in the
  // script fails here instead of reaching the real binary on a Sprite and repointing its sshd
  // at this temp directory — damage done before the log assertion below could fire.
  const pathLine = readFileSync(path.resolve("tooling/deploy/setup-sshd.sh"), "utf8")
    .split("\n")
    .find((line) => line.startsWith("export PATH="));

  expect(pathLine).toBeDefined();

  const resolved = execFileSync("bash", ["-c", `${pathLine}; command -v sprite-env`], {
    encoding: "utf8",
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` },
  }).trim();

  expect(resolved).toBe(path.join(bin, "sprite-env"));
  execFileSync("bash", [path.resolve("tooling/deploy/setup-sshd.sh"), config], {
    env: { ...process.env, HOME: root, PATH: `${bin}:${process.env.PATH}` },
  });
  const sshd = readFileSync(path.join(config, "sshd_config"), "utf8");
  expect(sshd).toMatch(/^ListenAddress 0\.0\.0\.0$/m);
  // Every internal-network connection shares one source address, so penalties would block them all.
  expect(sshd).toMatch(/^PerSourcePenalties no$/m);
  const startup = readFileSync(path.join(config, "start-sshd.sh"), "utf8");
  expect(startup).toContain("install -d -m 755 /run/sshd");
  expect(startup).toContain('exec /usr/sbin/sshd -D -e -f "$1"');
  const commands = readFileSync(log, "utf8");
  expect(commands).toContain("services create sshd");
  expect(commands).toContain("--port 2222 --protocol tcp");
  expect(commands).not.toContain("services delete");
});

/** A fake Brain home: releases with importable runtimes, node and stub tools on PATH. */
function brainHome(releases: readonly string[]) {
  const root = fixture();
  const bin = path.join(root, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  symlinkSync(process.execPath, path.join(bin, "node"));
  mkdirSync(path.join(root, "remote-opencode-bootstrap"));
  writeFileSync(path.join(root, "services.log"), "");

  // Stubs read their stdin, so the piped `sha256sum` check can't SIGPIPE its writer.
  for (const program of ["tar", "pnpm", "sha256sum"])
    writeFileSync(path.join(bin, program), "#!/bin/sh\ncat >/dev/null\nexit 0\n", {
      mode: 0o700,
    });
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
    activateRuntime(command, selected, `${releasesDirectory}/${name}`, "a".repeat(64));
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
  expect(rollbackRuntime(brain.command, selected, second)).toEqual({
    outcome: "rolled-back",
    from: second,
    to: first,
  });
  expect(brain.active()).toBe(brain.release(first));
  expect(brain.previous()).toBe(brain.release(second));
  expect(brain.restarts()).toBe(restarts + 1);

  // Without a failed digest, it rolls back whatever is active: here, forward again.
  expect(rollbackRuntime(brain.command, selected)).toMatchObject({ to: second });
  expect(brain.active()).toBe(brain.release(second));
});

test("rollback leaves the Brain alone when the failed deploy only reactivated the active release", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  brain.activate(second);

  // What the release action records before deploying, then the deploy reactivates that release.
  const replaced = activeRuntime(brain.command, selected);
  expect(replaced).toBe(second);
  brain.activate(second);
  expect(brain.previous()).toBe(brain.release(first));
  const restarts = brain.restarts();

  expect(rollbackRuntime(brain.command, selected, second, replaced)).toEqual({
    outcome: "unchanged",
    active: second,
  });
  expect(brain.active()).toBe(brain.release(second));
  expect(brain.previous()).toBe(brain.release(first));
  expect(brain.restarts()).toBe(restarts);

  // A deploy that did replace the release still rolls back.
  expect(rollbackRuntime(brain.command, selected, second, first)).toMatchObject({
    outcome: "rolled-back",
    to: first,
  });
});

test("the active release is read as a digest, and is absent before the first activation", () => {
  const brain = brainHome([first]);
  expect(activeRuntime(brain.command, selected)).toBeUndefined();
  brain.activate(first);
  expect(activeRuntime(brain.command, selected)).toBe(first);
  expect(() => rollbackRuntime(brain.command, selected, undefined, first)).toThrow(
    "needs the failed release",
  );
  expect(() => rollbackRuntime(brain.command, selected, first, "nope")).toThrow("digest");
});

test("the operator CLI computes the digest without a token and needs one to reach the Brain", () => {
  const environment = { ...process.env, SPRITES2_ROOT_TOKEN: "", SPRITES2_TOKEN: "" };

  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [path.resolve("tooling/deploy.ts"), ...args], {
      encoding: "utf8",
      env: environment,
    });

  expect(cli().stderr).toContain("Usage: node tooling/deploy.ts");
  const digest = cli("digest");
  expect(digest.stderr).toBe("");
  expect(digest.stdout.trim()).toMatch(/^[a-f0-9]{64}$/);
  expect(cli("active").stderr).toContain("root token is required");
  // Three cold Node starts take over 13 s when the whole suite runs beside them.
}, 60_000);

test("rollback leaves the Brain alone when the failed release never became active", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  brain.activate(second);
  const restarts = brain.restarts();

  expect(rollbackRuntime(brain.command, selected, third)).toEqual({
    outcome: "unchanged",
    active: second,
  });
  expect(brain.active()).toBe(brain.release(second));
  expect(brain.restarts()).toBe(restarts);
});

test("rollback fails without a recorded, ready previous release", () => {
  const brain = brainHome([first, second]);
  brain.activate(first);
  expect(() => rollbackRuntime(brain.command, selected, first)).toThrow("No previous");

  brain.activate(second);
  rmSync(path.join(brain.release(first), ".ready"));
  expect(() => rollbackRuntime(brain.command, selected, second)).toThrow("not ready");
  expect(brain.active()).toBe(brain.release(second));
});

test("rollback refuses a malformed digest before running anything", () => {
  const calls: string[] = [];

  const command: Command = (_program, args) => {
    calls.push(args.at(-1)!);

    return "";
  };

  expect(() => rollbackRuntime(command, selected, "nope")).toThrow("digest");
  // An empty failed digest (a lost step output) never means "roll back whatever is active".
  expect(() => rollbackRuntime(command, selected, "")).toThrow("digest");
  expect(calls).toEqual([]);
});

test("activation removes Config recovery's old ~/remote-opencode link, never a real directory", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "deploy-recovery-link-"));

  try {
    const link = path.join(root, "remote-opencode");
    const run = () => execFileSync("bash", ["-euc", removeRecoveryLink(root)]);

    // Absent: nothing to do.
    run();
    symlinkSync(path.join(root, "runtime"), link);
    run();
    expect(existsSync(link)).toBe(false);
    expect(() => readlinkSync(link)).toThrow();

    mkdirSync(link);
    writeFileSync(path.join(link, "kept"), "");
    run();
    expect(existsSync(path.join(link, "kept"))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("remote runs one bash command on the Brain, with stdin closed unless input is given", () => {
  const calls: Array<readonly string[]> = [];

  const command: Command = (program, args) => {
    expect(program).toBe("fly");
    calls.push(args);

    return "";
  };

  remote(command, selected, "true");
  remote(command, selected, "cat", "input");
  expect(calls[1]).toContain("--stdin");
  expect(calls[1]).not.toContain("--no-stdin");
  expect(calls[0]).toEqual([
    "sprites",
    "exec",
    "-o",
    selected.organization,
    "-s",
    selected.brain,
    "--no-port-forward",
    "--no-stdin",
    "--",
    "bash",
    "-c",
    "true",
  ]);
  expect(runtimeDirectory).toBe(`${home}/remote-opencode-runtime`);
});
