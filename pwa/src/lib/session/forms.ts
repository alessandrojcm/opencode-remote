import type { Form } from "@opencode/client/effect";

export function initialAnswers(form: Form.Info): Form.Answer {
  return Object.fromEntries(
    form.fields.flatMap((field) => {
      if (field.type === "external") return [];

      if (field.default !== undefined) return [[field.key, field.default]];

      return field.type === "string" ? [[field.key, ""]] : [];
    }),
  );
}

export function answerValue(answers: Form.Answer, key: string) {
  return Object.hasOwn(answers, key) ? answers[key] : undefined;
}

export function activeFields(form: Form.Info, answers: Form.Answer) {
  const active = new Set<string>();

  return form.fields.filter((field) => {
    const enabled =
      !("when" in field) ||
      !field.when ||
      field.when.every((when) => {
        const value = answerValue(answers, when.key);

        if (!active.has(when.key) || value === undefined) return false;

        const equal = Array.isArray(value)
          ? value.includes(String(when.value))
          : value === when.value;

        return when.op === "eq" ? equal : !equal;
      });

    if (enabled) active.add(field.key);

    return enabled;
  });
}

export function formAnswer(form: Form.Info, answers: Form.Answer): Form.Answer {
  return Object.fromEntries(
    activeFields(form, answers).flatMap((field) => {
      const value = answerValue(answers, field.key);

      return field.type === "external" || value === undefined || (value === "" && !field.required)
        ? []
        : [[field.key, value]];
    }),
  );
}

export function safeExternalHref(value: string) {
  if (!URL.canParse(value)) return undefined;
  const url = new URL(value);

  return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
}
