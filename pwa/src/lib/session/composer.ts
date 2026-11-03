import type { SessionCommandInput, SessionPromptInput } from "@opencode/client/effect/api";

export type ComposerTrigger =
  | {
      readonly kind: "command";
      readonly start: number;
      readonly end: number;
      readonly query: string;
    }
  | {
      readonly kind: "context";
      readonly start: number;
      readonly end: number;
      readonly query: string;
    };

export type SlashCommand = { readonly name: string; readonly text: string };

export const MAX_GATEWAY_BODY_BYTES = 1_048_576;
export const MAX_INLINE_FILE_BYTES = 700 * 1_024;

type PromptFile = NonNullable<SessionPromptInput["files"]>[number];

const TEXT_FILE_TYPES = new Map([
  [".csv", "text/csv"],
  [".css", "text/css"],
  [".html", "text/html"],
  [".js", "text/javascript"],
  [".jsx", "text/javascript"],
  [".json", "application/json"],
  [".md", "text/markdown"],
  [".mdx", "text/markdown"],
  [".py", "text/x-python"],
  [".sh", "text/x-shellscript"],
  [".sql", "application/sql"],
  [".toml", "application/toml"],
  [".ts", "text/typescript"],
  [".tsx", "text/typescript"],
  [".txt", "text/plain"],
  [".xml", "application/xml"],
  [".yaml", "application/yaml"],
  [".yml", "application/yaml"],
]);

export function composerTrigger(value: string, caret: number): ComposerTrigger | undefined {
  const beforeCaret = value.slice(0, caret);
  const command = beforeCaret.match(/^\/([^\s]*)$/);

  if (command) {
    const query = command[1] ?? "";

    return { kind: "command", start: 0, end: caret, query };
  }

  const context = beforeCaret.match(/(?:^|\s)@([^\s@]*)$/);

  if (!context) return;
  const query = context[1] ?? "";

  return { kind: "context", start: caret - query.length - 1, end: caret, query };
}

export function parseSlashCommand(value: string): SlashCommand | undefined {
  const text = value.trim();
  const match = text.match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/);

  if (!match) return;

  return { name: match[1]!, text: (match[2] ?? "").trim() };
}

export function fileAttachmentUri(directory: string, path: string): string {
  const absolute = `${directory.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;

  return `file://${absolute.split("/").map(encodeURIComponent).join("/")}`;
}

export function replaceTrigger(value: string, trigger: ComposerTrigger, replacement: string) {
  return `${value.slice(0, trigger.start)}${replacement}${value.slice(trigger.end)}`;
}

export function serializedRequestBodyBytes(
  input: SessionPromptInput | SessionCommandInput,
): number {
  return new TextEncoder().encode(JSON.stringify(input)).byteLength;
}

// effect-boundary: browser File.arrayBuffer and base64 conversion for a user-selected attachment
export async function inlineFileAttachment(file: File): Promise<PromptFile> {
  const extension = file.name.slice(file.name.lastIndexOf(".")).toLocaleLowerCase();
  const suppliedMime = file.type.toLocaleLowerCase();

  const mime =
    suppliedMime.startsWith("image/") || suppliedMime.startsWith("text/")
      ? suppliedMime
      : TEXT_FILE_TYPES.get(extension);

  if (!mime) throw new Error("Choose an image or a supported text file.");

  if (file.size > MAX_INLINE_FILE_BYTES)
    throw new Error(
      "Each attached file must be 700 KiB or smaller to fit the 1 MiB request limit.",
    );

  const bytes = new Uint8Array(await file.arrayBuffer());
  const binaryChunks: string[] = [];
  const chunkSize = 0x8000;

  for (let offset = 0; offset < bytes.length; offset += chunkSize)
    binaryChunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));

  const dataUri = `data:${mime};base64,${btoa(binaryChunks.join(""))}`;

  return { uri: dataUri, name: file.name };
}
