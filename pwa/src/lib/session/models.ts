import type { Model } from "@opencode/client/effect";

export function modelKey(model?: Model.Ref) {
  return model
    ? `${model.providerID}/${model.id}${model.variant && model.variant !== "default" ? `#${model.variant}` : ""}`
    : "";
}

export function modelOptions(models: readonly Model.Info[]) {
  return models.flatMap((model) => {
    if (!model.enabled) return [];
    const ref: Model.Ref = { providerID: model.providerID, id: model.id };

    return [
      { key: modelKey(ref), label: `${model.name} · ${model.providerID}`, ref },
      ...model.variants.map((variant) => {
        const selected: Model.Ref = {
          providerID: model.providerID,
          id: model.id,
          variant: variant.id,
        };

        return { key: modelKey(selected), label: `${model.name} · ${variant.id}`, ref: selected };
      }),
    ];
  });
}
