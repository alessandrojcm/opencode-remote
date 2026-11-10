import { describe, expect, test } from "vite-plus/test";
import {
  blueprintVersion,
  parseBlueprint,
  resolveInputs,
  setupVersion,
  type Blueprint,
} from "../src/lifecycle/blueprint.ts";

/** The contract's own valid example (docs/blueprints.md §1). */
const NODE = `blueprint "node" schema=1 {
    name "Node application"
    description "Node toolchain for application Working copies"
    input "NODE_VERSION" default="26"
    input "APP_MODE" required=#true
    secret "DATABASE_URL"
    install #"""
        mise use --global "node@$BP_NODE_VERSION"
        """#
}
`;

function valid(id: string, source: string): Blueprint {
  const result = parseBlueprint(id, source);

  if (!result.ok) throw new Error(JSON.stringify(result.issues));

  return result.value;
}

function issues(id: string, source: string) {
  const result = parseBlueprint(id, source);

  expect(result.ok).toBe(false);

  return result.ok ? [] : result.issues;
}

describe("parseBlueprint", () => {
  test("accepts the contract's example with its decoded values", () => {
    expect(valid("node", NODE)).toEqual({
      id: "node",
      schema: 1,
      name: "Node application",
      description: "Node toolchain for application Working copies",
      inputs: [
        { name: "NODE_VERSION", default: "26", required: false },
        { name: "APP_MODE", required: true },
      ],
      secrets: ["DATABASE_URL"],
      install: 'mise use --global "node@$BP_NODE_VERSION"',
    });
  });

  test("an empty installation script is valid", () => {
    expect(valid("empty", 'blueprint "empty" schema=1 { name "Empty"; install "" }').install).toBe(
      "",
    );
  });

  test.each([
    [
      "an unsupported schema",
      'blueprint "node" schema=2 { name "Node"; install "" }',
      "blueprint.schema",
    ],
    ["a missing schema", 'blueprint "node" { name "Node"; install "" }', "blueprint.schema"],
    [
      "a numeric input default",
      'blueprint "node" schema=1 { name "Node"; input "NODE_VERSION" default=26; install "" }',
      "input NODE_VERSION.default",
    ],
    [
      "duplicate inputs",
      `blueprint "node" schema=1 { name "Node"; input "NODE_VERSION" default="24"; input "NODE_VERSION" default="26"; install "" }`,
      "input NODE_VERSION",
    ],
    [
      "a duplicate singleton node",
      'blueprint "node" schema=1 { name "A"; name "B"; install "" }',
      "name",
    ],
    [
      "a duplicate property",
      'blueprint "node" schema=1 { name "Node"; input "A" default="x" default="y"; install "" }',
      "input[0].default",
    ],
    [
      "an unknown node",
      'blueprint "node" schema=1 { name "Node"; image "x"; install "" }',
      "image",
    ],
    [
      "an unknown property",
      'blueprint "node" schema=1 { name "Node"; secret "A" value="x"; install "" }',
      "secret[0]",
    ],
    ["a missing install", 'blueprint "node" schema=1 { name "Node" }', "install"],
    ["a missing name", 'blueprint "node" schema=1 { install "" }', "name"],
    ["a mismatched ID", 'blueprint "python" schema=1 { name "P"; install "" }', "blueprint"],
    [
      "an invalid variable name",
      'blueprint "node" schema=1 { name "Node"; input "node-version"; install "" }',
      "input node-version",
    ],
    [
      "a duplicate Secret",
      'blueprint "node" schema=1 { name "Node"; secret "A"; secret "A"; install "" }',
      "secret A",
    ],
    [
      "a non-boolean required flag",
      'blueprint "node" schema=1 { name "N"; input "A" required="yes"; install "" }',
      "input A.required",
    ],
    ["a type annotation", 'blueprint "node" schema=1 { name (t)"N"; install "" }', "name"],
    ["two root nodes", 'blueprint "node" schema=1 { name "N"; install "" }\nother', "file"],
  ])("rejects %s", (_, source, field) => {
    expect(issues("node", source).map((each) => each.field)).toContain(field);
  });

  test("malformed KDL reports where, and v1 syntax is not KDL 2", () => {
    expect(issues("node", 'blueprint "node" schema=1 {')[0]?.field).toMatch(/^line 1, column/);
    expect(
      issues("node", 'blueprint "node" schema=1 { name "N"; input "A" required=true; install "" }'),
    ).not.toEqual([]);
  });

  test("rejects a file name that is not a Blueprint ID", () => {
    expect(issues("Node", 'blueprint "Node" schema=1 { name "N"; install "" }')).toEqual([
      { field: "file", message: "Blueprint file names must be lowercase IDs" },
    ]);
  });
});

describe("blueprintVersion", () => {
  const base = valid("node", NODE);

  test("is a SHA-256 of the build definition", () => {
    expect(blueprintVersion(base)).toMatch(/^[a-f0-9]{64}$/);
  });

  test("ignores comments, formatting, declaration order and display metadata", () => {
    const reformatted = valid(
      "node",
      `// Reordered and reformatted.
blueprint "node" schema=1 {
  install "mise use --global \\"node@$BP_NODE_VERSION\\""
  secret "DATABASE_URL" /* a comment */
  input "APP_MODE" required=#true
  input "NODE_VERSION" default="26"
  name "Renamed"
  description "Changed"
}`,
    );

    expect(blueprintVersion(reformatted)).toBe(blueprintVersion(base));
  });

  test.each([
    ["the script", { install: "true" }],
    ["a default", { inputs: [{ name: "NODE_VERSION", default: "24", required: false }] }],
    ["a required flag", { inputs: [{ name: "APP_MODE", required: false }, base.inputs[0]!] }],
    ["a Secret requirement", { secrets: [] }],
  ])("changes with %s", (_, change) => {
    expect(blueprintVersion({ ...base, ...change })).not.toBe(blueprintVersion(base));
  });
});

describe("Project setup", () => {
  const base = valid("node", NODE);

  test("resolves supplied values over defaults", () => {
    expect(resolveInputs(base, { APP_MODE: "web" })).toEqual({
      ok: true,
      value: { NODE_VERSION: "26", APP_MODE: "web" },
    });
  });

  test("rejects unknown names and unresolved required inputs", () => {
    expect(resolveInputs(base, { OTHER: "x" })).toEqual({
      ok: false,
      issues: [
        { field: "input OTHER", message: "Unknown input" },
        { field: "input APP_MODE", message: "Required input has no value" },
      ],
    });
  });

  test("the setup version follows inputs and script, not their order", () => {
    const setup = { blueprint: "node", inputs: { A: "1", B: "2" }, script: "./setup.sh" };

    expect(setupVersion({ ...setup, inputs: { B: "2", A: "1" } })).toBe(setupVersion(setup));
    expect(setupVersion({ ...setup, inputs: { A: "1", B: "3" } })).not.toBe(setupVersion(setup));
    expect(setupVersion({ ...setup, script: "" })).not.toBe(setupVersion(setup));
  });
});
