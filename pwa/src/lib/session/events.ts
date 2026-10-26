import type { OpenCodeEvent, SessionMessage } from "@opencode/client/effect";

/** A delta is safe only against an already reconciled message/content slot. Missing slots re-fetch. */
export function patchText(messages: readonly SessionMessage.Info[], event: OpenCodeEvent) {
  if (event.type !== "session.text.delta" && event.type !== "session.reasoning.delta")
    return undefined;
  const { assistantMessageID, ordinal, delta } = event.data;
  const message = messages.find((item) => item.id === assistantMessageID);

  if (message?.type !== "assistant") return undefined;
  const part = message.content[ordinal];
  const type = event.type === "session.text.delta" ? "text" : "reasoning";

  if (!part || part.type !== type) return undefined;

  // SDK messages are Struct records, not behavior-bearing class instances.
  return messages.map((item) =>
    item === message
      ? Object.assign({}, message, {
          content: message.content.map((content, index) =>
            index === ordinal ? { ...part, text: part.text + delta } : content,
          ),
        })
      : item,
  );
}
