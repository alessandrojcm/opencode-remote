import { createHash } from "node:crypto";
import { InvalidKdlError, parse, type Node } from "@bgotink/kdl";
import { Schema, type Types } from "effect";

/**
 * The Blueprint and Project setup contract (docs/blueprints.md, ticket 27): KDL 2 manifests,
 * computed versions and public inputs. Everything here is pure; shell syntax is checked by the
 * `Blueprints` service, which can run `bash -n`.
 */

/** Blueprint IDs double as file names (`blueprints/<id>.kdl`). */
export const BLUEPRINT_ID = /^[a-z0-9][a-z0-9-]*$/;

/** Input and Secret names: uppercase shell-variable identifiers. */
export const VARIABLE_NAME = /^[A-Z_][A-Z0-9_]*$/;

export interface BlueprintInput {
  readonly name: string;
  readonly default?: string | undefined;
  readonly required: boolean;
}

/** A validated Blueprint: its build definition plus display metadata. */
export interface Blueprint {
  readonly id: string;
  readonly schema: 1;
  readonly name: string;
  readonly description?: string | undefined;
  readonly inputs: readonly BlueprintInput[];
  readonly secrets: readonly string[];
  readonly install: string;
}

/** A credential-safe validation diagnostic: where, and what is wrong. */
export interface BlueprintIssue {
  readonly field: string;
  readonly message: string;
}

export type Validated<A> =
  | { readonly ok: true; readonly value: A }
  | { readonly ok: false; readonly issues: readonly BlueprintIssue[] };

const issue = (field: string, message: string): BlueprintIssue => ({ field, message });

/** KDL values are strings, numbers, booleans or null; the manifest accepts only these two. */
const isString = Schema.is(Schema.String);
const isBoolean = Schema.is(Schema.Boolean);

const KNOWN_CHILDREN = new Set(["name", "description", "input", "secret", "install"]);

/** Where a KDL syntax error is, without echoing source text beyond the parser's message. */
function syntaxIssues(error: InvalidKdlError): BlueprintIssue[] {
  const errors = error.errors?.length ? error.errors : [error];

  return errors.map((each) =>
    issue(
      each.start ? `line ${each.start.line}, column ${each.start.column}` : "file",
      `Invalid KDL: ${each.message}`,
    ),
  );
}

/** One string argument, no properties, no children: `name "…"`, `install "…"`, `secret "…"`. */
function single(node: Node, field: string, issues: BlueprintIssue[]) {
  const args = node.getArgumentEntries();

  if (node.getTag() !== null || args.some((entry) => entry.getTag() !== null))
    issues.push(issue(field, "Type annotations are not supported"));

  if (node.hasProperties()) issues.push(issue(field, "Unknown property"));

  if (node.hasChildren()) issues.push(issue(field, "Unexpected children"));

  const value = args[0]?.getValue();

  if (args.length !== 1 || !isString(value)) {
    issues.push(issue(field, "Expected exactly one string value"));

    return undefined;
  }

  return value;
}

/** Duplicate properties are rejected, not last-one-wins. */
function properties(
  node: Node,
  field: string,
  allowed: ReadonlySet<string>,
  issues: BlueprintIssue[],
) {
  const seen = new Set<string>();

  for (const entry of node.getPropertyEntries()) {
    const name = entry.getName() ?? "";

    if (!allowed.has(name)) issues.push(issue(`${field}.${name}`, "Unknown property"));
    else if (seen.has(name)) issues.push(issue(`${field}.${name}`, "Duplicate property"));
    else if (entry.getTag() !== null)
      issues.push(issue(`${field}.${name}`, "Type annotations are not supported"));

    seen.add(name);
  }
}

function input(node: Node, index: number, issues: BlueprintIssue[]): BlueprintInput | undefined {
  const field = `input[${index}]`;
  const args = node.getArgumentEntries();
  const name = args[0]?.getValue();

  if (node.getTag() !== null || args.some((entry) => entry.getTag() !== null))
    issues.push(issue(field, "Type annotations are not supported"));

  if (node.hasChildren()) issues.push(issue(field, "Unexpected children"));

  properties(node, field, new Set(["default", "required"]), issues);

  if (args.length !== 1 || !isString(name)) {
    issues.push(issue(field, "Expected exactly one string name"));

    return undefined;
  }

  if (!VARIABLE_NAME.test(name)) {
    issues.push(issue(`input ${name}`, "Names must be uppercase shell-variable identifiers"));

    return undefined;
  }

  const fallback = node.getProperty("default");
  const required = node.getProperty("required");

  if (fallback !== undefined && !isString(fallback))
    issues.push(issue(`input ${name}.default`, "Input values are strings"));

  if (required !== undefined && !isBoolean(required))
    issues.push(issue(`input ${name}.required`, "Expected #true or #false"));

  // Absent keys stay absent: RPC outputs must be JSON values.
  const declared: Types.Mutable<BlueprintInput> = { name, required: required === true };

  if (isString(fallback)) declared.default = fallback;

  return declared;
}

/**
 * Validates `source` as `blueprints/<id>.kdl`. Validation is not execution: a valid Blueprint
 * can still fail to install.
 */
export function parseBlueprint(id: string, source: string): Validated<Blueprint> {
  if (!BLUEPRINT_ID.test(id))
    return { ok: false, issues: [issue("file", "Blueprint file names must be lowercase IDs")] };

  let nodes: Node[];

  try {
    nodes = parse(source, { as: "document", storeLocations: true }).nodes;
  } catch (error) {
    if (error instanceof InvalidKdlError) return { ok: false, issues: syntaxIssues(error) };

    return { ok: false, issues: [issue("file", "Invalid KDL")] };
  }

  const issues: BlueprintIssue[] = [];

  if (nodes.length !== 1 || nodes[0]?.getName() !== "blueprint")
    return { ok: false, issues: [issue("file", "Expected exactly one blueprint node")] };

  const root = nodes[0];
  const args = root.getArgumentEntries();

  if (root.getTag() !== null) issues.push(issue("blueprint", "Type annotations are not supported"));

  if (args.length !== 1 || !isString(args[0]?.getValue()))
    issues.push(issue("blueprint", "Expected exactly one string ID"));
  else if (args[0].getValue() !== id)
    issues.push(issue("blueprint", `ID does not match the file name ${id}.kdl`));

  properties(root, "blueprint", new Set(["schema"]), issues);

  const schema = root.getProperty("schema");

  if (schema === undefined) issues.push(issue("blueprint.schema", "Missing schema"));
  else if (schema !== 1) issues.push(issue("blueprint.schema", "Unsupported schema; expected 1"));

  const children = root.children?.nodes ?? [];
  const singles = new Map<string, string>();
  const inputs: BlueprintInput[] = [];
  const secrets: string[] = [];

  for (const child of children) {
    const kind = child.getName();

    if (!KNOWN_CHILDREN.has(kind)) {
      issues.push(issue(kind, "Unknown node"));
      continue;
    }

    if (kind === "input") {
      const declared = input(child, inputs.length, issues);

      if (!declared) continue;

      if (inputs.some((each) => each.name === declared.name))
        issues.push(issue(`input ${declared.name}`, "Duplicate input"));
      else inputs.push(declared);

      continue;
    }

    if (kind === "secret") {
      const name = single(child, `secret[${secrets.length}]`, issues);

      if (name === undefined) continue;

      if (!VARIABLE_NAME.test(name))
        issues.push(issue(`secret ${name}`, "Names must be uppercase shell-variable identifiers"));
      else if (secrets.includes(name)) issues.push(issue(`secret ${name}`, "Duplicate secret"));
      else secrets.push(name);

      continue;
    }

    if (singles.has(kind)) {
      issues.push(issue(kind, "Duplicate node"));
      continue;
    }

    const value = single(child, kind, issues);

    if (value !== undefined) singles.set(kind, value);
  }

  for (const required of ["name", "install"])
    if (!singles.has(required) && !children.some((child) => child.getName() === required))
      issues.push(issue(required, "Missing required node"));

  const name = singles.get("name");
  const install = singles.get("install");

  if (issues.length > 0 || name === undefined || install === undefined)
    return { ok: false, issues };

  const blueprint: Types.Mutable<Blueprint> = { id, schema: 1, name, inputs, secrets, install };
  const description = singles.get("description");

  if (description !== undefined) blueprint.description = description;

  return { ok: true, value: blueprint };
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Plain records only: keys in a fixed order, so `JSON.stringify` is canonical. */
const sortedEntries = (record: Readonly<Record<string, string>>) =>
  Object.keys(record)
    .sort()
    .map((key) => [key, record[key]]);

/**
 * The version of a Blueprint: SHA-256 of its validated build definition (schema, installation
 * script, inputs and Secret requirements). Display metadata, declaration order and KDL
 * formatting do not change it.
 */
export function blueprintVersion(blueprint: Blueprint) {
  return sha256(
    JSON.stringify({
      schema: blueprint.schema,
      install: blueprint.install,
      inputs: blueprint.inputs
        .map((each) => ({
          name: each.name,
          default: each.default ?? null,
          required: each.required,
        }))
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
      secrets: [...blueprint.secrets].sort(),
    }),
  );
}

/** A Project's desired setup: Brain-owned, never committed to Git. */
export interface ProjectSetup {
  readonly blueprint: string;
  readonly inputs: Readonly<Record<string, string>>;
  readonly script: string;
}

/** The version of a Project setup: input values and script, independent of the Blueprint's. */
export function setupVersion(setup: ProjectSetup) {
  return sha256(
    JSON.stringify({
      blueprint: setup.blueprint,
      inputs: sortedEntries(setup.inputs),
      script: setup.script,
    }),
  );
}

/**
 * The `BP_<NAME>` values a build passes to installation and Project setup: supplied values or
 * defaults. Unknown names and unresolved required inputs are errors.
 */
export function resolveInputs(
  blueprint: Blueprint,
  supplied: Readonly<Record<string, string>>,
): Validated<Readonly<Record<string, string>>> {
  const issues: BlueprintIssue[] = [];
  const declared = new Map(blueprint.inputs.map((each) => [each.name, each]));

  for (const name of Object.keys(supplied).sort())
    if (!declared.has(name)) issues.push(issue(`input ${name}`, "Unknown input"));

  const values: Record<string, string> = {};

  for (const each of blueprint.inputs) {
    const value = Object.hasOwn(supplied, each.name) ? supplied[each.name] : each.default;

    if (value !== undefined) values[each.name] = value;
    else if (each.required) issues.push(issue(`input ${each.name}`, "Required input has no value"));
  }

  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: values };
}

/** `field: message`, for one-line RPC errors. */
export const describeIssue = ({ field, message }: BlueprintIssue) => `${field}: ${message}`;
