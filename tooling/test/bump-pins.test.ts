import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, test } from "vite-plus/test";
import {
  bump,
  claudeCodePin,
  MANIFESTS,
  resolveOpenCode,
  SETUP_HOST,
  setClaudeCodePin,
  setOpenCodePins,
  setReleaseAgeExcludes,
  type Registry,
} from "../bump-pins.ts";

/** What the fake registry knows about one `name@version` or `name@tag`, by `npm view` field. */
type View = Readonly<Record<string, string | Readonly<Record<string, string>>>>;

/** One registry entry: what `npm view <spec>` shows. */
const view = (spec: string, fields: View) => [spec, fields] as const;

/** `npm view --json` over `entries`: empty output for an absent field, as npm prints. */
const registry = (entries: Iterable<readonly [string, View]>): Registry => {
  const views = new Map(entries);

  return (spec, field) => {
    const value = views.get(spec)?.[field];

    return value === undefined ? "" : JSON.stringify(value);
  };
};

const release = (version: string, effect = "4.1.0") => [
  view("@opencode/server@latest", { version }),
  view(`@opencode/server@${version}`, {
    version,
    dependencies: { "@opencode/core": version, "@opencode/util": version, effect },
  }),
  view(`@opencode/core@${version}`, {
    dependencies: { "@opencode/schema": version, effect },
    optionalDependencies: { "@opencode/pty": "0.6.1" },
    peerDependencies: { "@anthropic-ai/claude-agent-sdk": "0.3.400" },
  }),
  view(`@opencode/util@${version}`, { dependencies: { "@opencode/schema": version } }),
  view(`@opencode/schema@${version}`, { dependencies: { effect } }),
  view("@opencode/pty@0.6.1", {}),
];

describe("Claude Code pin", () => {
  const script = 'if x; then\n  claude_code_version="2.1.346"\n  npm install\nfi\n';

  test("reads and moves only host setup's pin", () => {
    expect(claudeCodePin(script)).toBe("2.1.346");
    expect(setClaudeCodePin(script, "2.1.355")).toBe(script.replace("2.1.346", "2.1.355"));
  });

  test("the real host setup script has the pin", () => {
    expect(claudeCodePin(readFileSync(SETUP_HOST, "utf8"))).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test("a script without the pin is refused", () => {
    expect(() => setClaudeCodePin("echo hi\n", "2.1.355")).toThrow(/no claude_code_version/);
  });
});

describe("OpenCode pins", () => {
  test("move every @opencode pin and the Claude Agent SDK, and nothing else", () => {
    const manifest = (opencode: string, sdk: string) =>
      `${JSON.stringify(
        {
          name: "x",
          version: "2.5.0",
          dependencies: {
            "@opencode/core": opencode,
            "@anthropic-ai/claude-agent-sdk": sdk,
            effect: "4.1.0",
          },
          devDependencies: { "@opencode/plugin-browser": opencode },
        },
        null,
        2,
      )}\n`;

    expect(
      setOpenCodePins(manifest("2.5.0", "0.3.301"), {
        opencode: "2.6.7",
        claudeAgentSdk: "0.3.400",
      }),
    ).toBe(manifest("2.6.7", "0.3.400"));
  });

  test("resolve a tag to the release, its SDK peer, Effect and @opencode closure", () => {
    expect(resolveOpenCode(registry(release("2.6.7")), "latest", ["@opencode/server"])).toEqual({
      opencode: "2.6.7",
      claudeAgentSdk: "0.3.400",
      effect: "4.1.0",
      packages: [
        "@opencode/core@2.6.7",
        "@opencode/pty@0.6.1",
        "@opencode/schema@2.6.7",
        "@opencode/server@2.6.7",
        "@opencode/util@2.6.7",
      ],
    });
  });

  test("an unknown version is refused", () => {
    expect(() => resolveOpenCode(registry([]), "9.9.9", ["@opencode/server"])).toThrow(
      "npm has no single exact version for @opencode/server@9.9.9",
    );
  });

  test("release-age excludes swap the @opencode entries and keep the rest and comments", () => {
    const workspace = [
      "packages:",
      "  - brain",
      "",
      "# why",
      "minimumReleaseAgeExclude:",
      '  - "@opencode/core@2.5.0"',
      '  - "@opencode/gone@2.5.0"',
      "  - marked@18.1.2",
      "",
      "overrides:",
      "  effect: 4.1.0",
      "",
    ].join("\n");

    expect(setReleaseAgeExcludes(workspace, ["@opencode/core@2.6.7"])).toBe(
      workspace
        .replace('  - "@opencode/core@2.5.0"\n  - "@opencode/gone@2.5.0"\n', "")
        .replace("  - marked", '  - "@opencode/core@2.6.7"\n  - marked'),
    );
  });
});

describe("bump", () => {
  const roots: string[] = [];

  afterAll(() => {
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  });

  /** A checkout with this repository's manifests, workspace file and host setup script. */
  const checkout = () => {
    const root = mkdtempSync(path.join(tmpdir(), "bump-pins-"));

    roots.push(root);

    for (const file of [...MANIFESTS, "pnpm-workspace.yaml", SETUP_HOST]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), readFileSync(file));
    }

    return root;
  };

  const brain = (root: string) =>
    JSON.parse(readFileSync(path.join(root, "brain/package.json"), "utf8"));

  test("an OpenCode bump moves the Brain's pins and the release-age excludes", () => {
    const root = checkout();

    expect(bump(root, "opencode", "latest", registry(release("2.6.7")))).toBe("2.6.7");
    expect(brain(root).dependencies["@opencode/server"]).toBe("2.6.7");
    expect(brain(root).dependencies["@anthropic-ai/claude-agent-sdk"]).toBe("0.3.400");
    expect(readFileSync(path.join(root, "pnpm-workspace.yaml"), "utf8")).toContain(
      '- "@opencode/server@2.6.7"',
    );
  });

  test("a release on another Effect aborts before changing anything", () => {
    const root = checkout();
    const before = readFileSync(path.join(root, "brain/package.json"), "utf8");

    expect(() => bump(root, "opencode", "latest", registry(release("2.6.7", "4.2.0")))).toThrow(
      /pins effect 4\.2\.0, but the repository pins 4\.1\.0/,
    );
    expect(readFileSync(path.join(root, "brain/package.json"), "utf8")).toBe(before);
  });

  test("a Claude Code bump moves only host setup's pin", () => {
    const root = checkout();

    expect(
      bump(
        root,
        "claude-code",
        "latest",
        registry([view("@anthropic-ai/claude-code@latest", { version: "2.1.355" })]),
      ),
    ).toBe("2.1.355");
    expect(claudeCodePin(readFileSync(path.join(root, SETUP_HOST), "utf8"))).toBe("2.1.355");
  });

  test("a version that could carry npm options is refused", () => {
    expect(() => bump(checkout(), "claude-code", "--registry=x", registry([]))).toThrow(
      /exact version/,
    );
  });
});
