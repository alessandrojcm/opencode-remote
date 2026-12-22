import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { Effect, Layer } from "effect";
import { scratchStack, toEffect } from "@alchemy.run/test/Core";
import { InMemoryService, State } from "alchemy/State";
import { expect, test } from "vite-plus/test";
import { parse } from "yaml";
import { PublishFsAgent } from "../../infra/fs-agent-release.run.ts";
import {
  approvalLinkScanner,
  checkPublished,
  FS_AGENT_NAME,
  packFsAgent,
  publicationWait,
  publishFsAgent,
  waitForPublication,
  type FsAgentArtifact,
} from "../fs-agent-release.ts";
import { pinFsAgent } from "../pin-fs-agent.ts";

const artifact: FsAgentArtifact = {
  name: FS_AGENT_NAME,
  version: "1.2.3",
  integrity: "sha512-fixture",
  tarball: "/not-a-real-tarball.tgz",
};

interface RegistryReply {
  readonly name?: string | number;
  readonly version?: string;
  readonly dist?: { readonly integrity: string };
}

type WebOtpRegistryReply =
  | RegistryReply
  | { readonly token: string }
  | { readonly authUrl: string; readonly doneUrl: string };

async function registryFixture(
  status: number,
  body: RegistryReply,
  run: (url: string) => Promise<void>,
) {
  const server = createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // SAFETY: the listening event above follows a TCP listen on 127.0.0.1, not a Unix socket.
  const address = server.address() as AddressInfo;

  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

async function registrySequenceFixture(
  replies: ReadonlyArray<{ readonly status: number; readonly body: RegistryReply }>,
  run: (url: string) => Promise<void>,
): Promise<number> {
  let calls = 0;

  const server = createServer((_request, response) => {
    const reply = replies[Math.min(calls++, replies.length - 1)]!;
    response.writeHead(reply.status, { "content-type": "application/json" });
    response.end(JSON.stringify(reply.body));
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // SAFETY: the listening event above follows a TCP listen on 127.0.0.1, not a Unix socket.
  const address = server.address() as AddressInfo;

  try {
    await run(`http://127.0.0.1:${address.port}`);

    return calls;
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

async function webOtpRegistryFixture(
  artifact: FsAgentArtifact,
  run: (url: string) => Promise<void>,
): Promise<{ readonly publishes: number; readonly retriedWithOtp: boolean }> {
  let published = false;
  let publishes = 0;
  let retriedWithOtp = false;

  const server = createServer((request, response) => {
    const origin = `http://${request.headers.host}`;
    const url = new URL(request.url ?? "/", origin);

    const reply = (
      status: number,
      body: WebOtpRegistryReply,
      headers: Record<string, string> = {},
    ) => {
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(JSON.stringify(body));
    };

    if (request.method === "GET" && url.pathname === "/done") {
      reply(200, { token: "approved-by-fixture" });

      return;
    }

    if (request.method === "PUT") {
      publishes++;

      if (request.headers["npm-otp"] !== "approved-by-fixture") {
        reply(
          401,
          { authUrl: `${origin}/auth/cli/approve`, doneUrl: `${origin}/done` },
          { "www-authenticate": "OTP" },
        );
      } else {
        retriedWithOtp = true;
        published = true;
        reply(201, {});
      }

      return;
    }

    if (request.method === "GET") {
      reply(
        published ? 200 : 404,
        published
          ? {
              name: artifact.name,
              version: artifact.version,
              dist: { integrity: artifact.integrity },
            }
          : {},
      );

      return;
    }

    reply(404, {});
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // SAFETY: the listening event above follows a TCP listen on 127.0.0.1, not a Unix socket.
  const address = server.address() as AddressInfo;

  try {
    await run(`http://127.0.0.1:${address.port}`);

    return { publishes, retriedWithOtp };
  } finally {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
}

async function runInPty(command: string, args: string[], env: NodeJS.ProcessEnv) {
  // BSD `script` accepts a command argv; util-linux requires its `-c` command
  // string and `-e` propagates the command's exit status.
  const scriptArgs =
    process.platform === "darwin"
      ? ["-q", "/dev/null", command, ...args]
      : [
          "-q",
          "-e",
          "-c",
          [command, ...args]
            .map((argument) => `'${argument.replaceAll("'", "'\"'\"'")}'`)
            .join(" "),
          "/dev/null",
        ];
  // `script` makes the terminal seen by npm. Python gives `script` a terminal too
  // when this test runner's own stdio is a pipe.

  const child = spawn(
    "python3",
    [
      "-c",
      "import os, pty, sys; raise SystemExit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))",
      "script",
      ...scriptArgs,
    ],
    { env },
  );

  let output = "";
  child.stdout.on("data", (chunk: Buffer) => (output += chunk));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk));

  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });

  return { code, output };
}

test("only registry 404 means an unpublished fs agent", async () => {
  await registryFixture(404, {}, async (url) => {
    await expect(checkPublished(artifact, url)).resolves.toBe(false);
  });

  for (const status of [401, 403, 429, 500])
    await registryFixture(status, {}, async (url) => {
      await expect(checkPublished(artifact, url)).rejects.toThrow(`HTTP ${status}`);
    });
});

test("requires the exact published name, version and artifact integrity", async () => {
  const published = {
    name: artifact.name,
    version: artifact.version,
    dist: { integrity: artifact.integrity },
  };

  await registryFixture(200, published, async (url) => {
    await expect(checkPublished(artifact, url)).resolves.toBe(true);
  });

  for (const bad of [
    { ...published, name: "unexpected-package" },
    { ...published, version: "1.2.4" },
    { ...published, dist: { integrity: "sha512-other" } },
  ])
    await registryFixture(200, bad, async (url) => {
      await expect(checkPublished(artifact, url)).rejects.toThrow("bump the fs agent version");
    });

  await registryFixture(200, { name: 123 }, async (url) => {
    await expect(checkPublished(artifact, url)).rejects.toThrow();
  });
});

test("waits for an npm publication to become visible", async () => {
  const calls = await registrySequenceFixture(
    [
      { status: 404, body: {} },
      { status: 404, body: {} },
      {
        status: 200,
        body: {
          name: artifact.name,
          version: artifact.version,
          dist: { integrity: artifact.integrity },
        },
      },
    ],
    async (url) => {
      await expect(waitForPublication(artifact, url, { attempts: 3, intervalMs: 0 })).resolves.toBe(
        true,
      );
    },
  );

  expect(calls).toBe(3);
});

test("fails clearly when npm publication processing exceeds its visibility budget", async () => {
  const calls = await registrySequenceFixture([{ status: 404, body: {} }], async (url) => {
    await expect(waitForPublication(artifact, url, { attempts: 3, intervalMs: 0 })).rejects.toThrow(
      "was not visible after 3 checks",
    );
  });

  expect(calls).toBe(3);
});

test("does not retry npm registry or integrity failures while awaiting visibility", async () => {
  for (const reply of [
    { status: 401, body: {} },
    { status: 500, body: {} },
    {
      status: 200,
      body: { name: artifact.name, version: artifact.version, dist: { integrity: "sha512-other" } },
    },
  ]) {
    const calls = await registrySequenceFixture([reply], async (url) => {
      await expect(
        waitForPublication(artifact, url, { attempts: 3, intervalMs: 0 }),
      ).rejects.toThrow();
    });

    expect(calls).toBe(1);
  }
});

test("Alchemy plans one publish Action and no infrastructure resources", async () => {
  const options = {
    providers: Layer.empty,
    state: Layer.succeed(State, InMemoryService({})),
    stage: "test_fs_agent_release",
    sidecar: false,
  };

  const scratch = scratchStack(options, "fs-agent-release");
  const plan = await Effect.runPromise(toEffect(scratch.plan(PublishFsAgent(artifact)), options));

  expect(Object.keys(plan.resources)).toEqual([]);
  expect(Object.keys(plan.actions)).toEqual(["PublishFsAgent"]);
});

test("packs reproducibly and rejects a tarball changed after planning before any registry call", async () => {
  const first = await packFsAgent(process.cwd());
  const second = await packFsAgent(process.cwd());

  expect(second.integrity).toBe(first.integrity);
  expect(second.name).toBe(FS_AGENT_NAME);
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-altered-"));

  try {
    const tarball = resolve(root, "agent.tgz");
    writeFileSync(tarball, "changed bytes");
    await expect(publishFsAgent({ ...first, tarball })).rejects.toThrow("changed after planning");
  } finally {
    rmSync(root, { recursive: true });
  }
}, 30000);

test("publication retries accept an identical existing version without npm authentication", async () => {
  const packed = await packFsAgent(process.cwd());

  const published = {
    name: packed.name,
    version: packed.version,
    dist: { integrity: packed.integrity },
  };

  await registryFixture(200, published, async (url) => {
    await expect(publishFsAgent(packed, url)).resolves.toBe(`${packed.name}@${packed.version}`);
    await expect(publishFsAgent(packed, url)).resolves.toBe(`${packed.name}@${packed.version}`);
  });
});

test("npm publication keeps terminal input and surfaces its live 2FA error", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-publish-pty-"));

  try {
    const bin = resolve(root, "bin");
    mkdirSync(bin);
    const tarball = resolve(root, "agent.tgz");
    writeFileSync(tarball, "packed tarball");
    writeFileSync(
      resolve(bin, "npm"),
      `#!/usr/bin/env node
process.stderr.write("npm ERR! code EOTP\\nnpm ERR! Open https://npmjs.com/auth/cli/test\\n");
process.stdout.write(JSON.stringify({ stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, stderr: process.stderr.isTTY }) + "\\n");
process.exitCode = 42;
`,
    );
    chmodSync(resolve(bin, "npm"), 0o755);

    const helper = resolve(root, "publish-helper.mts");
    writeFileSync(
      helper,
      `import { publishFsAgent } from ${JSON.stringify(pathToFileURL(resolve("tooling/fs-agent-release.ts")).href)};
try {
  await publishFsAgent({
    name: ${JSON.stringify(FS_AGENT_NAME)},
    version: "1.2.3",
    integrity: process.argv[2],
    tarball: process.argv[3],
  }, process.argv[4], { approvalLinkFile: process.argv[5], openApprovalLink: undefined });
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
`,
    );
    const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
    let result: Awaited<ReturnType<typeof runInPty>> | undefined;

    await registryFixture(404, {}, async (url) => {
      const linkFile = resolve(root, "npm-approval-link");

      result = await runInPty(process.execPath, [helper, integrity, tarball, url, linkFile], {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
      });
    });

    expect(result?.code).toBe(1);
    expect(result?.output).toContain("npm ERR! code EOTP");
    expect(result?.output).toContain('"stdin":true');
    expect(result?.output).toContain("npm publish failed with exit code 42");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("approval links are found whole across chunk boundaries and terminal styling, once each", () => {
  const scan = approvalLinkScanner();

  expect(
    scan("Authenticate your account at:\n\u001B[36mhttps://www.npmjs.com/auth/cli/ab"),
  ).toEqual([]);
  expect(scan("c-123\u001B[39m\nPress ENTER")).toEqual(["https://www.npmjs.com/auth/cli/abc-123"]);
  expect(scan(" again https://www.npmjs.com/auth/cli/abc-123\n")).toEqual([]);
  expect(scan("next https://www.npmjs.com/auth/cli/def-456 \n")).toEqual([
    "https://www.npmjs.com/auth/cli/def-456",
  ]);
});

test("npm web authorization links flow through the Alchemy-rendered parent streams", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-publish-renderer-"));
  const linkFile = resolve(root, "state", "npm-approval-link");

  try {
    const bin = resolve(root, "bin");
    mkdirSync(bin);
    const tarball = resolve(root, "agent.tgz");
    writeFileSync(tarball, "packed tarball");
    writeFileSync(
      resolve(bin, "npm"),
      `#!/usr/bin/env node
process.stdout.write("Authorize this publish at https://npmjs.com/auth/cli/visible\\n");
process.stdout.write(JSON.stringify({ stdin: process.stdin.isTTY, stdout: process.stdout.isTTY, stderr: process.stderr.isTTY }) + "\\n");
`,
    );
    chmodSync(resolve(bin, "npm"), 0o755);
    // An expired link from an earlier run must never be what the owner reads.
    mkdirSync(resolve(root, "state"));
    writeFileSync(linkFile, "https://npmjs.com/auth/cli/stale\n");

    const helper = resolve(root, "publish-helper.mts");
    writeFileSync(
      helper,
      `import { appendFileSync } from "node:fs";
import { publishFsAgent } from ${JSON.stringify(pathToFileURL(resolve("tooling/fs-agent-release.ts")).href)};
const write = process.stdout.write.bind(process.stdout);
let rendered = "";
process.stdout.write = ((chunk: string | Uint8Array) => {
  rendered += String(chunk);
  return true;
}) as typeof process.stdout.write;
try {
  await publishFsAgent({
    name: ${JSON.stringify(FS_AGENT_NAME)},
    version: "1.2.3",
    integrity: process.argv[2],
    tarball: process.argv[3],
  }, process.argv[4], {
    approvalLinkFile: process.argv[5],
    openApprovalLink: (link: string) => appendFileSync(process.argv[5] + ".opened", link + "\\n"),
  });
  write(JSON.stringify({ rendered }) + "\\n");
} catch (error) {
  write(JSON.stringify({ rendered, error: error instanceof Error ? error.message : String(error) }) + "\\n");
  process.exitCode = 1;
}
`,
    );
    const integrity = `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`;
    let result: Awaited<ReturnType<typeof runInPty>> | undefined;

    await registrySequenceFixture(
      [
        { status: 404, body: {} },
        {
          status: 200,
          body: {
            name: FS_AGENT_NAME,
            version: "1.2.3",
            dist: { integrity },
          },
        },
      ],
      async (url) => {
        result = await runInPty(process.execPath, [helper, integrity, tarball, url, linkFile], {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
        });
      },
    );

    expect(result?.code).toBe(0);
    // SAFETY: the helper writes this fixed object shape after a successful publication.
    const report = JSON.parse(result?.output ?? "") as { readonly rendered: string };
    expect(report.rendered).toContain("https://npmjs.com/auth/cli/visible");
    expect(report.rendered).toContain('"stdin":true,"stdout":true,"stderr":true');
    // The renderer wraps long lines, so the whole link is also kept in a file.
    expect(readFileSync(linkFile, "utf8")).toBe("https://npmjs.com/auth/cli/visible\n");
    expect(statSync(linkFile).mode & 0o777).toBe(0o600);
    // The renderer also redraws over the link, so the owner's browser gets it directly.
    expect(readFileSync(`${linkFile}.opened`, "utf8")).toBe("https://npmjs.com/auth/cli/visible\n");
    expect(report.rendered).toContain("npm approval opened in your browser; link also in: cat ");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("the real npm CLI completes a web OTP retry from a PTY while its link is renderer-visible", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-publish-web-otp-"));
  const linkFile = resolve(root, "npm-approval-link");

  try {
    const packageRoot = resolve(root, "package");
    mkdirSync(packageRoot);
    writeFileSync(
      resolve(packageRoot, "package.json"),
      JSON.stringify({ name: "tty-regression-publish", version: "1.2.3" }),
    );
    writeFileSync(resolve(packageRoot, "index.js"), "export {};\n");

    const packed = spawnSync("npm", ["pack", "--json", "--pack-destination", root], {
      cwd: packageRoot,
      encoding: "utf8",
    });

    expect(packed.status, packed.stdout + packed.stderr).toBe(0);
    // SAFETY: npm pack --json produced the only tarball in this fixture directory.
    const pack = (JSON.parse(packed.stdout) as ReadonlyArray<{ readonly filename: string }>)[0];

    if (pack === undefined) throw new Error("npm pack did not create a fixture tarball");

    const tarball = resolve(root, pack.filename);

    const webOtpArtifact = {
      name: "tty-regression-publish",
      version: "1.2.3",
      tarball,
      integrity: `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`,
    } as const satisfies FsAgentArtifact;

    const helper = resolve(root, "publish-helper.mts");
    writeFileSync(
      helper,
      `import { publishFsAgent } from ${JSON.stringify(pathToFileURL(resolve("tooling/fs-agent-release.ts")).href)};
const write = process.stdout.write.bind(process.stdout);
let rendered = "";
process.stdout.write = ((chunk: string | Uint8Array) => {
  rendered += String(chunk);
  return true;
}) as typeof process.stdout.write;
try {
  await publishFsAgent(JSON.parse(process.argv[2]), process.argv[3], {
    approvalLinkFile: process.argv[4],
    openApprovalLink: undefined,
  });
  write(JSON.stringify({ rendered }) + "\\n");
} catch (error) {
  write(JSON.stringify({ rendered, error: error instanceof Error ? error.message : String(error) }) + "\\n");
  process.exitCode = 1;
}
`,
    );
    let result: Awaited<ReturnType<typeof runInPty>> | undefined;

    const registry = await webOtpRegistryFixture(webOtpArtifact, async (url) => {
      const registryKey = new URL(url).host;
      writeFileSync(resolve(root, "npmrc"), `//${registryKey}/:_authToken=fixture-token\n`);
      result = await runInPty(
        process.execPath,
        [helper, JSON.stringify(webOtpArtifact), url, linkFile],
        { ...process.env, HOME: root, NPM_CONFIG_USERCONFIG: resolve(root, "npmrc") },
      );
    });

    expect(result?.code, result?.output).toBe(0);
    // SAFETY: the helper writes this fixed object shape after a successful publication.
    const report = JSON.parse(result?.output ?? "") as { readonly rendered: string };
    expect(report.rendered).toContain("/auth/cli/approve");
    expect(readFileSync(linkFile, "utf8")).toMatch(/^http:\/\/\S+\/auth\/cli\/approve\n$/);
    expect(registry).toEqual({ publishes: 2, retriedWithOtp: true });
  } finally {
    rmSync(root, { recursive: true });
  }
}, 30000);

test("the publication gate refuses a drifting Brain pin before packing or contacting npm", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-pin-"));

  try {
    mkdirSync(resolve(root, "brain"));
    mkdirSync(resolve(root, "fs-agent"));
    writeFileSync(
      resolve(root, "fs-agent/package.json"),
      JSON.stringify({ name: FS_AGENT_NAME, version: "0.1.0" }),
    );
    writeFileSync(
      resolve(root, "brain/package.json"),
      JSON.stringify({ dependencies: { [FS_AGENT_NAME]: "workspace:*" } }),
    );
    await expect(packFsAgent(root)).rejects.toThrow("Brain fs agent pin must exactly match");
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("packing refuses an fs agent bin that lost its executable mode", async () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-mode-"));

  try {
    mkdirSync(resolve(root, "brain"));
    mkdirSync(resolve(root, "fs-agent/dist"), { recursive: true });
    writeFileSync(
      resolve(root, "fs-agent/package.json"),
      JSON.stringify({
        name: FS_AGENT_NAME,
        version: "0.1.0",
        bin: { agent: "./dist/agent.mjs" },
        files: ["dist"],
      }),
    );
    writeFileSync(
      resolve(root, "brain/package.json"),
      JSON.stringify({ dependencies: { [FS_AGENT_NAME]: "workspace:0.1.0" } }),
    );
    const bin = resolve(root, "fs-agent/dist/agent.mjs");
    writeFileSync(bin, "#!/usr/bin/env node\n");

    chmodSync(bin, 0o644);
    await expect(packFsAgent(root)).rejects.toThrow("dist/agent.mjs is not executable");

    chmodSync(bin, 0o755);
    await expect(packFsAgent(root)).resolves.toMatchObject({ version: "0.1.0" });
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("Changesets bumps only the public package and the version step updates the private Brain pin", () => {
  const root = mkdtempSync(resolve(tmpdir(), "fs-agent-version-"));

  try {
    for (const directory of ["fs-agent", "brain", ".changeset"])
      mkdirSync(resolve(root, directory));

    writeFileSync(
      resolve(root, "package.json"),
      JSON.stringify({ private: true, packageManager: "pnpm@12.14.0" }),
    );
    writeFileSync(resolve(root, "pnpm-workspace.yaml"), "packages:\n  - fs-agent\n  - brain\n");
    writeFileSync(
      resolve(root, "fs-agent/package.json"),
      JSON.stringify({ name: FS_AGENT_NAME, version: "0.1.0" }),
    );
    writeFileSync(
      resolve(root, "brain/package.json"),
      JSON.stringify({
        name: "@remote-opencode/brain",
        version: "0.0.0",
        private: true,
        description: "keep this metadata",
        dependencies: { [FS_AGENT_NAME]: "workspace:0.1.0" },
      }),
    );
    writeFileSync(resolve(root, ".changeset/config.json"), readFileSync(".changeset/config.json"));
    writeFileSync(
      resolve(root, ".changeset/fix.md"),
      `---\n"${FS_AGENT_NAME}": patch\n---\n\nFix file reads.\n`,
    );

    const result = spawnSync(
      process.execPath,
      [resolve("node_modules/@changesets/cli/bin.js"), "version"],
      { cwd: root, encoding: "utf8" },
    );

    expect(result.status, result.stdout + result.stderr).toBe(0);
    pinFsAgent(root);
    const agent = JSON.parse(readFileSync(resolve(root, "fs-agent/package.json"), "utf8"));
    const brain = JSON.parse(readFileSync(resolve(root, "brain/package.json"), "utf8"));

    expect(agent.version).toBe("0.1.1");
    expect(brain.version).toBe("0.0.0");
    expect(brain.description).toBe("keep this metadata");
    expect(brain.dependencies[FS_AGENT_NAME]).toBe("workspace:0.1.1");
    expect(readFileSync(resolve(root, "fs-agent/CHANGELOG.md"), "utf8")).toContain(
      "Fix file reads.",
    );
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("the release workflow separates verification and GitHub writes from npm OIDC", () => {
  const workflow = parse(readFileSync(".github/workflows/fs-agent-release.yml", "utf8"));

  expect(workflow.on.push.branches).toEqual(["main"]);
  expect(workflow.permissions).toEqual({});
  expect(workflow.jobs.build.permissions).toEqual({
    contents: "read",
    "pull-requests": "read",
    checks: "read",
  });
  expect(workflow.jobs.version.permissions).toEqual({
    contents: "write",
    "pull-requests": "write",
    actions: "write",
  });
  expect(workflow.jobs.publish.permissions).toEqual({ contents: "read", "id-token": "write" });
  expect(workflow.jobs.publish.needs).toEqual(["select-mode", "build"]);
  expect(workflow.jobs.publish.if).toBe("needs.select-mode.outputs.mode == 'publish'");
  expect(workflow.jobs.build.if).toBe("needs.select-mode.outputs.mode != 'version'");
  expect(workflow.jobs.publish.steps.at(-1).run).toBe("pnpm run fs-agent:check-published");
  expect(JSON.stringify(workflow)).not.toContain("NPM_TOKEN");
  // A release job named `verify` would satisfy the required check of the same name on main.
  expect(Object.keys(workflow.jobs)).not.toContain("verify");
});

test("the release build fully verifies any commit its pull request did not", () => {
  const workflow = parse(readFileSync(".github/workflows/fs-agent-release.yml", "utf8"));
  const steps: Array<{ id?: string; if?: string; run?: string }> = workflow.jobs.build.steps;
  const index = (run: string) => steps.findIndex((step) => step.run === run);
  const build = steps[index("pnpm --filter @alessandrojcm/remote-opencode-fs-agent build")];
  const verify = steps[index("pnpm run verify")];

  expect(steps[0]?.id).toBe("gate");
  expect(steps[0]?.run).toContain("/commits/$SHA/pulls");
  expect(steps[0]?.run).toContain(".merge_commit_sha == ");
  // A merged pull request is not enough: its head must have passed check.yml's `verify`.
  expect(steps[0]?.run).toContain("/commits/$pr_head/check-runs?check_name=verify");
  expect(steps[0]?.run).toContain('.app.slug == "github-actions"');
  expect(steps[0]?.run).toContain('.conclusion == "success"');
  expect(build?.if).toBe("steps.gate.outputs.verified == 'true'");
  expect(verify?.if).toBe("steps.gate.outputs.verified != 'true'");
  expect(index("pnpm run fs-agent:check-published")).toBeGreaterThan(index("pnpm run verify"));
  expect(index("pnpm run fs-agent:check-published")).toBeGreaterThan(
    index("pnpm --filter @alessandrojcm/remote-opencode-fs-agent build"),
  );
});

test("the version job runs check.yml on the release PR it opened", () => {
  const workflow = parse(readFileSync(".github/workflows/fs-agent-release.yml", "utf8"));

  const steps: Array<{ id?: string; uses?: string; if?: string; run?: string }> =
    workflow.jobs.version.steps;

  const version = steps.findIndex((step) => step.uses === "changesets/action/version@v2");
  const dispatch = steps.findIndex((step) => step.run?.includes("gh workflow run check.yml"));

  expect(steps[version]?.id).toBe("changesets");
  expect(dispatch).toBeGreaterThan(version);
  expect(steps[dispatch]?.if).toBe("steps.changesets.outputs.pr-number != ''");
  expect(steps[dispatch]?.run).toContain('--ref "$branch"');

  const check = parse(readFileSync(".github/workflows/check.yml", "utf8"));

  expect(Object.keys(check.on)).toContain("workflow_dispatch");
});

test("the release artifact carries the verified build as a mode-preserving tar", () => {
  const workflow = parse(readFileSync(".github/workflows/fs-agent-release.yml", "utf8"));

  const upload = workflow.jobs.build.steps.find(
    (step: { uses?: string }) => step.uses === "actions/upload-artifact@v4",
  );

  const runs = (job: string) =>
    workflow.jobs[job].steps.map((step: { run?: string }) => step.run ?? "").join("\n");

  expect(upload.with.path).toBe("fs-agent-dist.tar");
  expect(runs("build")).toContain("tar -cf fs-agent-dist.tar -C fs-agent dist");
  expect(runs("publish")).toContain("tar -xf fs-agent-dist.tar -C fs-agent");
});

test("a CI deploy can wait a bounded time for a publication that has not appeared yet", () => {
  expect(publicationWait({})).toBeUndefined();
  expect(publicationWait({ FS_AGENT_PUBLISH_WAIT_MINUTES: "30" })).toEqual({
    attempts: 60,
    intervalMs: 30_000,
  });

  for (const invalid of ["0", "-1", "1.5", "121", "soon"])
    expect(() => publicationWait({ FS_AGENT_PUBLISH_WAIT_MINUTES: invalid })).toThrow("minutes");
});
