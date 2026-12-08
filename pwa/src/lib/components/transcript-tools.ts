import { Option, Schema } from "effect";
import type { SessionMessage } from "@opencode/client/effect";

export type AssistantTool = Extract<SessionMessage.Assistant["content"][number], { type: "tool" }>;

export interface ToolInputDisplay {
  readonly label: string;
  readonly value: string;
}

const bashInput = Schema.Struct({ command: Schema.String });

const filePathInput = Schema.Struct({
  filePath: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});

const searchInput = Schema.Struct({
  pattern: Schema.optional(Schema.String),
  path: Schema.optional(Schema.String),
});

const webSearchInput = Schema.Struct({ query: Schema.String });
const webFetchInput = Schema.Struct({ url: Schema.String });

const skillInput = Schema.Struct({
  skill: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
});

const taskInput = Schema.Struct({
  description: Schema.optional(Schema.String),
  subagent_type: Schema.optional(Schema.String),
});

// Tool metadata is a JSON extension point. Decode only the file/patch projection this UI owns.
const toolDiffs = Schema.Struct({
  files: Schema.Array(Schema.Struct({ file: Schema.String, patch: Schema.String })),
});

export function toolFileDiffs(tool: AssistantTool) {
  if (tool.state.status === "streaming" || !tool.state.metadata) return [];

  return (
    Option.getOrUndefined(Schema.decodeUnknownOption(toolDiffs)(tool.state.metadata))?.files ?? []
  );
}

const genericScalar = Schema.Union([Schema.String, Schema.Number, Schema.Boolean]);

const genericInputFields = [
  "filePath",
  "path",
  "file",
  "command",
  "query",
  "url",
  "pattern",
  "description",
  "skill",
  "name",
] as const;

const knownTitles = new Map([
  ["apply_patch", "Apply patch"],
  ["bash", "Run command"],
  ["edit", "Edit file"],
  ["glob", "Find files"],
  ["grep", "Search files"],
  ["read", "Read file"],
  ["skill", "Use skill"],
  ["task", "Delegate task"],
  ["todowrite", "Update tasks"],
  ["webfetch", "Fetch webpage"],
  ["websearch", "Search the web"],
  ["write", "Write file"],
]);

const knownLanguages = new Map([
  ["bash", "bash"],
  ["cjs", "javascript"],
  ["css", "css"],
  ["go", "go"],
  ["h", "c"],
  ["html", "html"],
  ["java", "java"],
  ["js", "javascript"],
  ["json", "json"],
  ["jsx", "jsx"],
  ["md", "markdown"],
  ["mjs", "javascript"],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["sh", "bash"],
  ["sql", "sql"],
  ["svelte", "svelte"],
  ["ts", "typescript"],
  ["tsx", "tsx"],
  ["xml", "xml"],
  ["yaml", "yaml"],
  ["yml", "yaml"],
]);

type JsonObject = typeof Schema.JsonObject.Type;

function decodeInput(tool: AssistantTool): JsonObject | undefined {
  if (tool.state.status === "streaming") return undefined;

  return Option.getOrUndefined(Schema.decodeUnknownOption(Schema.JsonObject)(tool.state.input));
}

function entries(fields: ReadonlyArray<readonly [string, string | undefined]>): ToolInputDisplay[] {
  return fields.flatMap(([label, value]) =>
    value?.trim() ? [{ label, value: concise(value, 320) }] : [],
  );
}

function knownInput(toolName: string, input: JsonObject): ToolInputDisplay[] | undefined {
  switch (toolName) {
    case "bash": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(bashInput)(input));

      return parsed ? entries([["command", parsed.command]]) : [];
    }

    case "read":
    case "edit":
    case "write": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(filePathInput)(input));

      return parsed
        ? entries([
            ["filePath", parsed.filePath],
            ["path", parsed.path],
          ])
        : [];
    }

    case "glob":
    case "grep": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(searchInput)(input));

      return parsed
        ? entries([
            ["pattern", parsed.pattern],
            ["path", parsed.path],
          ])
        : [];
    }

    case "websearch": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(webSearchInput)(input));

      return parsed ? entries([["query", parsed.query]]) : [];
    }

    case "webfetch": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(webFetchInput)(input));

      return parsed ? entries([["url", parsed.url]]) : [];
    }

    case "skill": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(skillInput)(input));

      return parsed
        ? entries([
            ["skill", parsed.skill],
            ["name", parsed.name],
          ])
        : [];
    }

    case "task": {
      const parsed = Option.getOrUndefined(Schema.decodeUnknownOption(taskInput)(input));

      return parsed
        ? entries([
            ["description", parsed.description],
            ["subagent_type", parsed.subagent_type],
          ])
        : [];
    }

    default:
      return undefined;
  }
}

function genericInput(input: JsonObject): ToolInputDisplay[] {
  return genericInputFields.flatMap((key) => {
    const value = Option.getOrUndefined(Schema.decodeUnknownOption(genericScalar)(input[key]));

    return value === undefined ? [] : entries([[key, String(value)]]);
  });
}

function concise(value: string, limit = 100): string {
  const singleLine = value.replace(/\s+/g, " ").trim();

  return singleLine.length > limit ? `${singleLine.slice(0, limit - 1)}…` : singleLine;
}

function projectInput(tool: AssistantTool): ToolInputDisplay[] {
  const input = decodeInput(tool);

  if (!input) return [];

  const known = knownInput(tool.name, input);

  return (known ?? genericInput(input)).slice(0, 3);
}

export function toolTitle(name: string): string {
  return (
    knownTitles.get(name) ??
    name.replace(/[_-]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
  );
}

export function toolStatusLabel(status: AssistantTool["state"]["status"]): string {
  switch (status) {
    case "streaming":
      return "Preparing";
    case "running":
      return "Running";
    case "completed":
      return "Completed";
    case "error":
      return "Failed";
  }
}

export function toolSummary(tool: AssistantTool, inputs = projectInput(tool)): string {
  const state = tool.state;
  const value = inputs[0]?.value;

  if (value) return concise(value, 96);

  if (state.status === "streaming" && state.input.trim()) return "Preparing tool call…";

  if (state.status === "error") return concise(state.error.message, 96);

  if (tool.name === "skill") return "Invoking a skill";

  return toolStatusLabel(state.status);
}

export function toolInputEntries(tool: AssistantTool): ToolInputDisplay[] {
  return projectInput(tool);
}

export function assistantCopyText(message: SessionMessage.Assistant): string {
  return message.content
    .filter(
      (part): part is Extract<SessionMessage.Assistant["content"][number], { type: "text" }> =>
        part.type === "text",
    )
    .map((part) => part.text)
    .join("\n\n");
}

export function codeFence(text: string, language: string): string {
  const longestRun = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  const safeLanguage = /^[a-zA-Z0-9_+.-]+$/.test(language) ? language : "text";

  return `${fence}${safeLanguage}\n${text}\n${fence}`;
}

export function languageForPath(path: string): string {
  const extension = path.split(".").pop()?.toLowerCase();

  return extension ? (knownLanguages.get(extension) ?? "text") : "text";
}
