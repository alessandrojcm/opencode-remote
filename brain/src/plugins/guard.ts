import path from "node:path";
import { fileURLToPath } from "node:url";
import { Host } from "@opencode/plugin/host";
import { Context, Effect, FileSystem, Layer, Option, Ref } from "effect";
// TypeScript 7 ships no JS compiler API until 7.1; Microsoft's side-by-side package keeps the 6.0
// parser available while `tsc` is 7. Move back to `typescript` once 7.x exposes a parser.
import ts from "@typescript/typescript6";

export interface Finding {
  readonly file: string;
  readonly what: string;
}

const DIRECT_MODULES = new Set([
  "fs",
  "node:fs",
  "fs/promises",
  "node:fs/promises",
  "child_process",
  "node:child_process",
]);

const BUN_APIS = new Set(["$", "spawn", "spawnSync", "file", "write"]);

const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/** The file's type, or `undefined` when it does not exist or cannot be read. */
const fileType = Effect.fn("PluginGuard.fileType")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs.stat(file).pipe(
    Effect.map((info) => info.type),
    Effect.orElseSucceed(() => undefined),
  );
});

/** Node-style resolution of a relative import, including TypeScript's extension rewriting. */
const resolveRelative = Effect.fn("PluginGuard.resolveRelative")(function* (
  specifier: string,
  from: string,
) {
  const base = path.resolve(path.dirname(from), specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, "");

  const candidates = [
    base,
    ...EXTENSIONS.map((extension) => stem + extension),
    ...EXTENSIONS.map((extension) => path.join(base, `index${extension}`)),
  ];

  for (const candidate of candidates) if ((yield* fileType(candidate)) === "File") return candidate;

  return undefined;
});

/** The plugin's server entrypoint, as OpenCode's loader finds it. */
export const pluginEntrypoint = Effect.fn("PluginGuard.pluginEntrypoint")(function* (
  target: string,
) {
  const type = yield* fileType(target);

  if (type === undefined) return undefined;

  if (type !== "Directory") return target;

  const server = yield* Effect.try(() => Host.resolve({ directory: target }).server).pipe(
    Effect.orElseSucceed(() => undefined),
  );

  return server ? fileURLToPath(server) : undefined;
});

function scriptKind(file: string) {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;

  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;

  return /\.[cm]?ts$/.test(file) ? ts.ScriptKind.TS : ts.ScriptKind.JS;
}

function moduleName(node: ts.Node) {
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  )
    return node.moduleSpecifier.text;

  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  ) {
    const [argument] = node.arguments;

    return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
  }

  return undefined;
}

function bunNamedImports(node: ts.Node) {
  if (
    !ts.isImportDeclaration(node) ||
    !ts.isStringLiteral(node.moduleSpecifier) ||
    node.moduleSpecifier.text !== "bun"
  )
    return [];

  const bindings = node.importClause?.namedBindings;

  if (!bindings || !ts.isNamedImports(bindings)) return [];

  return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
}

/** One parsed file's direct host I/O and the relative imports to follow. */
function fileFacts(source: ts.SourceFile) {
  const found: string[] = [];
  const relative: string[] = [];

  const walk = (node: ts.Node) => {
    const specifier = moduleName(node);

    if (specifier !== undefined) {
      if (DIRECT_MODULES.has(specifier)) found.push(`import "${specifier}"`);

      if (specifier.startsWith("./") || specifier.startsWith("../")) relative.push(specifier);
    }

    for (const name of bunNamedImports(node))
      if (BUN_APIS.has(name)) found.push(`import { ${name} } from "bun"`);

    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "Bun" &&
      BUN_APIS.has(node.name.text)
    )
      found.push(`Bun.${node.name.text}`);

    ts.forEachChild(node, walk);
  };

  walk(source);

  return { found, relative };
}

/** Parses a source file; `undefined` when it cannot be read or parsed. */
const parse = Effect.fn("PluginGuard.parse")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(file).pipe(Effect.option);

  if (Option.isNone(text)) return undefined;

  return yield* Effect.try(() =>
    ts.createSourceFile(file, text.value, ts.ScriptTarget.Latest, false, scriptKind(file)),
  ).pipe(Effect.orElseSucceed(() => undefined));
});

/**
 * Scans a plugin's local module graph (relative imports, never `node_modules`) for file and
 * process APIs that would run on the Brain rather than on the Project's Sandbox.
 */
export const scanPlugin = Effect.fn("PluginGuard.scanPlugin")(function* (entrypoint: string) {
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const queue = [entrypoint];

  for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
    if (seen.has(file) || file.split(path.sep).includes("node_modules")) continue;

    seen.add(file);

    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;

    const source = yield* parse(file);

    if (!source) continue;

    const { found, relative } = fileFacts(source);

    for (const what of found)
      if (!findings.some((finding) => finding.file === file && finding.what === what))
        findings.push({ file, what });

    for (const specifier of relative) {
      const resolved = yield* resolveRelative(specifier, file);

      if (resolved) queue.push(resolved);
    }
  }

  return findings;
});

export function warningText(target: string, findings: readonly Finding[]) {
  const where = [...new Set(findings.map((finding) => `${finding.what} in ${finding.file}`))].join(
    "; ",
  );

  return `Plugin ${target} uses direct file or process APIs, which run on the Brain, not on the Project's Sandbox (${where}). Use sandbox(ctx.location.directory) from "@remote-opencode/sandbox" for Project files and processes.`;
}

export interface PluginWarnings {
  /** Scans an absolute plugin target and warns when its findings changed since the last check. */
  readonly check: (target: string) => Effect.Effect<void>;
  /** Every checked plugin target that was flagged, with what for. */
  readonly warnings: Effect.Effect<ReadonlyMap<string, readonly Finding[]>>;
}

interface Checked {
  readonly key: string;
  readonly findings: readonly Finding[];
}

function flagged(
  checked: Readonly<Record<string, Checked>>,
): ReadonlyMap<string, readonly Finding[]> {
  return new Map(
    Object.entries(checked).flatMap(([target, value]) =>
      value.findings.length > 0 ? [[target, value.findings] as const] : [],
    ),
  );
}

/**
 * The guard's bookkeeping over a scan: warns once per change, in a `Ref`. `scan` yields
 * `undefined` for a target with no plugin entrypoint.
 */
const recording = Effect.fn("PluginGuard.recording")(function* (
  scan: (target: string) => Effect.Effect<readonly Finding[] | undefined>,
) {
  const checked = yield* Ref.make<Readonly<Record<string, Checked>>>({});

  return PluginGuard.of({
    check: Effect.fn("PluginGuard.check")(function* (target) {
      const findings = yield* scan(target);

      if (!findings) return;

      const key = JSON.stringify(findings);

      const changed = yield* Ref.modify(checked, (known) =>
        known[target]?.key === key
          ? [false, known]
          : [true, { ...known, [target]: { key, findings } }],
      );

      if (changed && findings.length > 0) yield* Effect.logWarning(warningText(target, findings));
    }),
    warnings: Ref.get(checked).pipe(Effect.map(flagged)),
  });
});

/**
 * Warns rather than blocks: Brain-side use (a Config repo, the plugin's own mirrored
 * `.opencode/` files) is legitimate. It is a static scan, so runtime-built requires, `eval`
 * and I/O inside dependencies are not flagged.
 */
export class PluginGuard extends Context.Service<PluginGuard, PluginWarnings>()(
  "@remote-opencode/PluginGuard",
) {
  /** Scans each plugin's local module graph on the Brain's disk. */
  static readonly layer = Layer.effect(
    PluginGuard,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      return yield* recording((target) =>
        Effect.gen(function* () {
          const entrypoint = yield* pluginEntrypoint(target);

          return entrypoint === undefined ? undefined : yield* scanPlugin(entrypoint);
        }).pipe(Effect.provideService(FileSystem.FileSystem, fs)),
      );
    }),
  );

  /**
   * Reads nothing: a target's findings come from `findings`, and any other target is a clean
   * plugin. Checks are recorded and warned about exactly as the scanning guard does.
   */
  static readonly layerTest = (findings: Readonly<Record<string, readonly Finding[]>> = {}) =>
    Layer.effect(
      PluginGuard,
      recording((target) => Effect.succeed(findings[target] ?? [])),
    );
}
